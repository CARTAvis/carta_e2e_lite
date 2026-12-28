import { randomUUID } from 'node:crypto';
import { copyFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '../fixtures';
import {
    fixtureBrowserPath,
    fixtureFolder,
    PlaywrightDevPage,
    waitForSpectralProfiles,
} from '../utilities';
import { cancelledIdOf, decodeRegionAnalysis, icdEvent } from './helpers/icd';
import {
    BackendGate,
    openWorkspace,
    save,
    WorkspaceDatabase,
} from './helpers/workspace';

// The results of regions: the frontend asks for each calculation with one live REGION_ANALYSIS, and
// keeps the complete results. The expected numbers come from the formulas of the fixtures.

type Point = { x: number; y: number };
type Box = { center: Point; size: Point };
/** What the Statistics widget and the Spectral Profiler call the polarization of the mean components. */
const MEAN_OF_COMPONENTS = 'Mean (of components)';

const POINT = 0;
const LINE = 1;
const RECTANGLE = 3;

/** The values of cube.fits in a rectangle: 2^channel (1 + y / 16), but not in the columns 1 and 2. */
function valuesIn({ center, size }: Box, channel: number, scale = 1) {
    const values: number[] = [];
    for (let y = 0; y < 16; y++)
        for (let x = 0; x < 16; x++)
            if (
                Math.abs(x - center.x) <= size.x / 2 &&
                Math.abs(y - center.y) <= size.y / 2
            ) {
                expect(x, 'the rectangle avoids the other columns').not.toBe(1);
                expect(x, 'the rectangle avoids the other columns').not.toBe(2);
                values.push(scale * 2 ** channel * (1 + y / 16));
            }
    return values;
}

function statisticsOf(values: number[]) {
    const sum = values.reduce((a, b) => a + b, 0);
    return {
        NumPixels: values.length,
        Sum: sum,
        Mean: sum / values.length,
        Min: Math.min(...values),
        Max: Math.max(...values),
    };
}

const sameNumber = (a: number, b: number, tolerance = 1e-6) =>
    Math.abs(a - b) <= tolerance * Math.max(Math.abs(a), Math.abs(b));

const statisticsWidget = (page: Page, index = 0) =>
    page.getByTestId(`stats-${index}-content`);

/** The numbers in the table of a Statistics widget, by the name of the statistic. */
async function shownStatistics(page: Page, index = 0) {
    const rows = await statisticsWidget(page, index)
        .getByTestId('statistics-table')
        .locator('tbody tr')
        .evaluateAll((rows) =>
            rows.map((row) =>
                [...row.querySelectorAll('td')].map((c) => c.textContent ?? ''),
            ),
        );
    return Object.fromEntries(
        rows.map(([name, value]) => [name, Number.parseFloat(value)]),
    );
}

async function expectStatistics(
    page: Page,
    expected: () => Promise<Record<string, number>> | Record<string, number>,
    { index = 0, message = 'the statistics' } = {},
) {
    await expect
        .poll(
            async () => {
                const [shown, wanted] = [
                    await shownStatistics(page, index),
                    await expected(),
                ];
                return Object.entries(wanted)
                    .filter(([name, value]) => !sameNumber(shown[name], value))
                    .map(
                        ([name, value]) => `${name} ${shown[name]} != ${value}`,
                    );
            },
            { message },
        )
        .toEqual([]);
}

/** Adds a region to an image, and returns its ID. */
const addRegion = (
    page: Page,
    type: number,
    points: Point[],
    { frame = 0, rotation = 0 } = {},
) =>
    page.evaluate(
        async ({ type, points, frame, rotation }) => {
            const { regionSet } = (window as any).app.frames[frame];
            const region = await regionSet.addRegionAsync(
                type,
                points,
                rotation,
            );
            regionSet.setFocusedRegion(region);
            return region.regionId as number;
        },
        { type, points, frame, rotation },
    );
const addBox = (page: Page, { center, size }: Box) =>
    addRegion(page, RECTANGLE, [center, size]);

const setPoints = (page: Page, regionId: number, points: Point[]) =>
    page.evaluate(
        ({ regionId, points }) =>
            (window as any).app.frames[0].regionSet.regions
                .find((r: any) => r.regionId === regionId)
                .setControlPoints(points),
        { regionId, points },
    );

async function boxOf(page: Page, regionId: number): Promise<Box> {
    return page.evaluate((regionId) => {
        const [center, size] = (
            window as any
        ).app.frames[0].regionSet.regions.find(
            (r: any) => r.regionId === regionId,
        ).controlPoints;
        return {
            center: { x: center.x, y: center.y },
            size: { x: size.x, y: size.y },
        };
    }, regionId);
}

const setPlane = (page: Page, channel: number, stokes?: number) =>
    page.evaluate(
        ({ channel, stokes }) => {
            const frame = (window as any).app.activeFrame;
            frame.setChannels(channel, stokes ?? frame.requiredStokes, true);
        },
        { channel, stokes },
    );

async function openStatistics(
    page: Page,
    carta: PlaywrightDevPage,
    regionId: number,
    index = 0,
) {
    await carta.selectMenuItem('Widgets', 'Statistics Widget');
    await statisticsWidget(page, index)
        .getByTestId('region-dropdown')
        .selectOption(String(regionId));
}

/** Opens the Spectral Profiler, which shows the mean of the focused region. */
async function openSpectrum(page: Page) {
    await page.locator('#SpectralProfilerButton').click();
    await expect(page.getByTestId('spectral-profiler-0-content')).toBeVisible();
}

const shownSpectra = (page: Page) =>
    page.evaluate(
        () =>
            ((window as any).app.widgetsStore.spectralProfileWidgets
                .get('spectral-profiler-0')
                ?.plotData?.data?.map((curve: any[]) =>
                    curve.map((point: any) => point.y),
                ) ?? []) as number[][],
    );

async function expectSpectrum(
    page: Page,
    expected: () => Promise<number[]> | number[],
    message = 'the spectral profile',
) {
    await expect
        .poll(
            async () => {
                const [[shown = []], wanted] = [
                    await shownSpectra(page),
                    await expected(),
                ];
                return (
                    shown.length === wanted.length &&
                    shown.every((v, i) => sameNumber(v, wanted[i]))
                );
            },
            { message },
        )
        .toBe(true);
}

const meanSpectrum = (box: Box) =>
    [0, 1, 2, 3, 4].map((z) => statisticsOf(valuesIn(box, z)).Mean);

async function gated(page: Page) {
    const gate = new BackendGate();
    await gate.install(page);
    gate.keepBodies(icdEvent.regionAnalysis, icdEvent.cancelRequest);
    return gate;
}

/** The analyses of regions that the page asked for since `mark`. The cursor and whole images are left out. */
const requestsSince = (gate: BackendGate, mark: number) =>
    gate
        .trafficSince(mark)
        .filter(
            (m) =>
                m.direction === 'sent' && m.event === icdEvent.regionAnalysis,
        )
        .map((m) => decodeRegionAnalysis(m.body!))
        .filter((r) => r.region && r.region.regionType !== POINT);

const BOX: Box = { center: { x: 10, y: 4 }, size: { x: 4.5, y: 4.5 } };

test.describe('Results of regions', () => {
    test.setTimeout(90_000);
    test.beforeEach(({ page }) => page.setDefaultTimeout(10_000));

    test('Statistics, histogram and spectral profile follow a dragged region, and end with its final shape', async ({
        page,
    }) => {
        const gate = await gated(page);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        const id = await addBox(page, BOX);
        await openStatistics(page, carta, id);
        await carta.dragAndDock(
            page.getByTestId('stats-0-header-title'),
            page.getByTestId('render-config-0-header-title'),
        );
        await openSpectrum(page);
        await carta.dragAndDock(
            page.getByTestId('spectral-profiler-0-header-title'),
            page.getByTestId('spatial-profiler-0-header-title'),
        );
        await carta.selectMenuItem('Widgets', 'Histogram Widget');
        await page
            .locator('.histogram-widget')
            .getByTestId('region-dropdown')
            .selectOption(String(id));
        await carta.dragAndDock(
            page.getByTestId('histogram-0-header-title'),
            page.getByTestId('spatial-profiler-1-header-title'),
        );

        const histogramCount = () =>
            page.evaluate(
                (id) =>
                    [
                        ...((window as any).app.regionHistograms
                            .get(0)
                            ?.get(id)
                            ?.values() ?? []),
                    ].map((h: any) => ({
                        count: h.histogram.bins.reduce(
                            (a: number, b: number) => a + b,
                            0,
                        ),
                        mean: h.histogram.mean,
                    }))[0],
                id,
            );
        /** Compares all results with the shape that the region has now. */
        const expectResults = async (when: string) => {
            const now = async () => valuesIn(await boxOf(page, id), 0);
            await expectStatistics(
                page,
                async () => statisticsOf(await now()),
                { message: `the statistics ${when}` },
            );
            await expectSpectrum(
                page,
                async () => meanSpectrum(await boxOf(page, id)),
                `the spectral profile ${when}`,
            );
            await expect
                .poll(
                    async () => {
                        const { NumPixels, Mean } = statisticsOf(await now());
                        const shown = await histogramCount();
                        return (
                            shown?.count === NumPixels &&
                            sameNumber(shown.mean, Mean, 1e-5)
                        );
                    },
                    { message: `the histogram ${when}` },
                )
                .toBe(true);
        };
        await expectResults('before the drag');

        const canvas = page
            .locator('.region-stage > .konvajs-content > canvas')
            .first();
        const box = (await canvas.boundingBox())!;
        const view = await page.evaluate(() => {
            const { xMin, xMax, yMin, yMax } = (window as any).app.activeFrame
                .requiredFrameView;
            return { xMin, xMax, yMin, yMax };
        });
        const onScreen = ({ x, y }: Point) =>
            [
                box.x + ((x - view.xMin) / (view.xMax - view.xMin)) * box.width,
                box.y +
                    ((view.yMax - y) / (view.yMax - view.yMin)) * box.height,
            ] as const;
        const mark = gate.mark();
        await page.mouse.move(...onScreen(BOX.center));
        await page.mouse.down();
        for (const y of [6.4, 8.4]) {
            await page.mouse.move(...onScreen({ x: 10, y }), { steps: 5 });
            await expect
                .poll(async () => (await boxOf(page, id)).center.y)
                .toBeCloseTo(y, 0);
            await expectResults(`while the region is held at y = ${y}`);
        }
        const drafts = requestsSince(gate, mark);
        expect(drafts.length).toBeGreaterThan(0);
        expect(drafts.every((r) => r.isDraft)).toBe(true);
        await page.mouse.move(...onScreen({ x: 10, y: 10.4 }), { steps: 5 });
        await page.mouse.up();
        await expectResults('after the drop');

        const { center, size } = await boxOf(page, id);
        expect(center.y).toBeCloseTo(10.4, 0);
        for (const kind of ['statistics', 'spectrum', 'histogram'] as const) {
            const last = requestsSince(gate, mark)
                .filter((r) => r.kind === kind)
                .at(-1);
            expect(last, `the last request for the ${kind}`).toMatchObject({
                isDraft: false,
                isLive: true,
                region: { controlPoints: [center, size] },
            });
        }
    });

    test('During playback a caption names the channel of older statistics, and after a stop they are those of the shown channel', async ({
        page,
    }) => {
        const gate = await gated(page);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        const id = await addBox(page, BOX);
        await openStatistics(page, carta, id);
        await expectStatistics(page, () => statisticsOf(valuesIn(BOX, 0)));
        const caption =
            statisticsWidget(page).getByTestId('statistics-channel');
        await expect(caption).toHaveCount(0);

        const statisticsChannel = () =>
            page.evaluate(
                (id) =>
                    (
                        [
                            ...(window as any).app.regionStats
                                .get(0)
                                .get(id)
                                .values(),
                        ][0] as any
                    ).channel as number,
                id,
            );
        await page.getByTestId('animator-0-header-title').click();
        const play = page.getByTestId('animator-play-stop-button');
        const isPlaying = () =>
            page.evaluate(
                () => (window as any).app.animatorStore.isAnimationActive,
            );
        const mark = gate.mark();
        await play.click();
        // The statistics follow the playback.
        await expect.poll(statisticsChannel).toBeGreaterThan(0);
        expect(await isPlaying()).toBe(true);
        // Now the results are late, and the image goes on without them.
        gate.arm(icdEvent.regionAnalysisData);
        await expect(caption).toHaveText(/^Channel \d$/);
        await play.click();
        await expect.poll(isPlaying).toBe(false);
        gate.release();

        const channel = await page.evaluate(
            () => (window as any).app.activeFrame.requiredChannel as number,
        );
        await expectStatistics(page, () =>
            statisticsOf(valuesIn(BOX, channel)),
        );
        expect(await statisticsChannel()).toBe(channel);
        await expect(caption).toHaveCount(0);
        // The analysis is live, so the playback needed no other request.
        expect(requestsSince(gate, mark)).toEqual([]);
    });

    test('Two polarizations of one region are shown at once and follow the channel', async ({
        page,
    }) => {
        const gate = await gated(page);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('iquv.fits');
        const id = await addBox(page, BOX);
        // Q is 2 I and V is 4 I.
        const shown = [
            { label: 'Stokes Q', stokes: 1, scale: 2 },
            { label: 'Stokes V', stokes: 3, scale: 4 },
        ];
        for (const [index, { label }] of shown.entries()) {
            await openStatistics(page, carta, id, index);
            await statisticsWidget(page, index)
                .getByTestId('polarization-dropdown')
                .selectOption({ label });
        }
        const expectBoth = async (channel: number) => {
            for (const [index, { label, scale }] of shown.entries())
                await expectStatistics(
                    page,
                    () => statisticsOf(valuesIn(BOX, channel, scale)),
                    { index, message: `${label} of channel ${channel}` },
                );
        };
        await expectBoth(0);
        const requests = shown.map(({ stokes }) =>
            requestsSince(gate, 0).find(
                (r) =>
                    r.kind === 'statistics' &&
                    'index' in r.plane.stokes &&
                    r.plane.stokes.index === stokes,
            ),
        );
        for (const request of requests)
            expect(request).toMatchObject({ isFollowingStokes: false });
        expect(requests[0]!.analysisId).not.toBe(requests[1]!.analysisId);

        const mark = gate.mark();
        await setPlane(page, 3);
        await expectBoth(3);
        expect(requestsSince(gate, mark)).toEqual([]);
    });

    test('A region of the spatial reference has the statistics of the matched image, also after a move', async ({
        page,
    }) => {
        const gate = await gated(page);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.loadImage('matching-cube.fits', true);
        await page.evaluate(() => {
            const app = (window as any).app;
            app.setSpatialMatchingEnabled(app.frames[1], true);
        });
        // matching-cube.fits is 2 x cube.fits, with a reference RA that is 0.002 deg larger. So a
        // place is 2 cos(30 deg) pixels further to the right in it.
        const shift = 2 * Math.cos(Math.PI / 6);
        const inMatched = ({ center, size }: Box): Box => ({
            center: { x: center.x + shift, y: center.y },
            size,
        });
        const first: Box = { center: { x: 8, y: 5 }, size: { x: 4, y: 5 } };
        const second: Box = { center: { x: 9, y: 9 }, size: { x: 4, y: 5 } };
        const id = await addBox(page, first);
        await openStatistics(page, carta, id);
        await statisticsWidget(page)
            .getByTestId('image-dropdown')
            .selectOption('1');
        await statisticsWidget(page)
            .getByTestId('region-dropdown')
            .selectOption(String(id));
        await expectStatistics(page, () =>
            statisticsOf(valuesIn(inMatched(first), 0, 2)),
        );
        // The shape is in the pixels of the reference, and the plane is that of the matched image.
        expect(
            requestsSince(gate, 0).findLast((r) => r.plane.fileId === 1),
        ).toMatchObject({
            region: {
                referenceFileId: 0,
                controlPoints: [first.center, first.size],
            },
        });
        await setPoints(page, id, [second.center, second.size]);
        await expectStatistics(page, () =>
            statisticsOf(valuesIn(inMatched(second), 0, 2)),
        );
    });

    test('Two lines with different widths have their own profiles, and an earlier width needs no request', async ({
        page,
    }) => {
        const gate = await gated(page);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        // Column 3 is 1 + y / 16. Its neighbors are -2 (1 + y / 16) and 1 + y / 16, so three columns
        // average to 0.
        const points = [
            { x: 3, y: 2 },
            { x: 3, y: 10 },
        ];
        const ids = [
            await addRegion(page, LINE, points),
            await addRegion(page, LINE, points),
        ];
        const setWidth = (id: number, width: number) =>
            page.evaluate(
                ({ id, width }) =>
                    (window as any).app.activeFrame.regionSet.regions
                        .find((r: any) => r.regionId === id)
                        .setLineRegionSampleWidth(width),
                { id, width },
            );
        for (const [index, id] of ids.entries()) {
            await setWidth(id, index ? 3 : 1);
            await page
                .getByTestId(`spatial-profiler-${index}-content`)
                .getByTestId('region-dropdown')
                .selectOption(String(id));
        }
        const profile = (id: number) =>
            page.evaluate((id) => {
                const store = (window as any).app.spatialProfiles.get(
                    `0-${id}`,
                );
                const [shown] = [...(store?.profiles.values() ?? [])] as any[];
                return (Array.from(shown?.values ?? []) as number[]).map(
                    (v) => Math.round(v * 1e5) / 1e5,
                );
            }, id);
        // CARTA orders the samples of a line from its end to its start.
        const narrow = [10, 9, 8, 7, 6, 5, 4, 3, 2].map((y) => 1 + y / 16);
        const wide = narrow.map(() => 0);
        await expect.poll(() => profile(ids[0])).toEqual(narrow);
        await expect
            .poll(async () => (await profile(ids[1])).map(Math.abs))
            .toEqual(wide);

        await setWidth(ids[0], 3);
        await expect
            .poll(async () => (await profile(ids[0])).map(Math.abs))
            .toEqual(wide);
        const mark = gate.mark();
        await setWidth(ids[0], 1);
        await expect.poll(() => profile(ids[0])).toEqual(narrow);
        expect(requestsSince(gate, mark)).toEqual([]);
    });

    test('Offers the polarization of the mean components beside the mean polarization', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('polarization-means.fits');
        // The two pixels with a polarization, see test_data/create-polarization-means.mjs
        const id = await addBox(page, {
            center: { x: 7.5, y: 8 },
            size: { x: 1.5, y: 0.5 },
        });
        await openStatistics(page, carta, id);
        const polarization = statisticsWidget(page).getByTestId(
            'polarization-dropdown',
        );
        await polarization.selectOption({ label: 'Plinear' });
        await expectStatistics(page, () => ({
            NumPixels: 2,
            Mean: 7,
            [MEAN_OF_COMPONENTS]: 5,
        }));
        // It has no meaning for a Stokes parameter of the file.
        await polarization.selectOption({ label: 'Stokes Q' });
        await expectStatistics(page, () => ({ NumPixels: 2, Mean: 3 }));
        expect(await shownStatistics(page)).not.toHaveProperty([
            MEAN_OF_COMPONENTS,
        ]);

        await openSpectrum(page);
        const profiler = page.getByTestId('spectral-profiler-0-content');
        const choose = async (dropdown: string, name: string) => {
            await profiler
                .getByTestId(`spectral-profiler-${dropdown}-dropdown`)
                .click();
            await page.getByRole('menuitem', { name, exact: true }).click();
            await page.keyboard.press('Escape');
        };
        await choose('polarization', 'Plinear');
        await expectSpectrum(page, () => [7, 14, 21]);
        await choose('statistic', MEAN_OF_COMPONENTS);
        await expectSpectrum(page, () => [5, 10, 15]);
    });
});

test.describe('Kept results of regions', () => {
    test.setTimeout(90_000);
    test.beforeEach(({ page }) => page.setDefaultTimeout(10_000));

    test('An earlier channel, shape or polarization is shown without the backend', async ({
        page,
    }) => {
        const gate = await gated(page);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('iquv.fits');
        const id = await addBox(page, BOX);
        await openStatistics(page, carta, id);
        const moved: Box = { center: { x: 11, y: 9 }, size: BOX.size };
        const expectShown = (box: Box, channel: number, scale = 1) =>
            expectStatistics(page, () =>
                statisticsOf(valuesIn(box, channel, scale)),
            );
        /** Goes back with `change` while no result reaches the page. */
        const goBack = async (
            change: () => Promise<unknown>,
            expectation: () => Promise<void>,
        ) => {
            const mark = gate.mark();
            gate.arm(icdEvent.regionAnalysisData);
            await change();
            await expectation();
            gate.release();
            expect(requestsSince(gate, mark)).toEqual([]);
        };
        await expectShown(BOX, 0);
        await setPlane(page, 2);
        await expectShown(BOX, 2);
        await goBack(
            () => setPlane(page, 0),
            () => expectShown(BOX, 0),
        );

        await setPoints(page, id, [moved.center, moved.size]);
        await expectShown(moved, 0);
        await goBack(
            () => setPoints(page, id, [BOX.center, BOX.size]),
            () => expectShown(BOX, 0),
        );

        // Q is 2 I.
        const polarization = statisticsWidget(page).getByTestId(
            'polarization-dropdown',
        );
        await polarization.selectOption({ label: 'Stokes Q' });
        await expectShown(BOX, 0, 2);
        await goBack(
            () => polarization.selectOption({ label: 'Stokes I' }),
            () => expectShown(BOX, 0),
        );
    });

    test('A complete spectrum gives the statistics of each channel, equal to those of the backend', async ({
        page,
    }) => {
        const gate = await gated(page);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        // Column 2 and the pixel without a value are in the region too.
        const id = await addBox(page, {
            center: { x: 3, y: 3 },
            size: { x: 6.5, y: 6.5 },
        });
        await openStatistics(page, carta, id);
        const allShown = async (channel: number) => {
            await expect
                .poll(() =>
                    page.evaluate(
                        (id) =>
                            (
                                [
                                    ...((window as any).app.regionStats
                                        .get(0)
                                        ?.get(id)
                                        ?.values() ?? []),
                                ][0] as any
                            )?.channel,
                        id,
                    ),
                )
                .toBe(channel);
            return shownStatistics(page);
        };
        await setPlane(page, 3);
        const ofBackend = await allShown(3);
        expect(ofBackend.NumPixels).toBe(48);
        await setPlane(page, 0);
        await allShown(0);

        await openSpectrum(page);
        await waitForSpectralProfiles(page);
        // The statistics come from the spectrum now, so the frontend stops their analysis.
        const statistics = requestsSince(gate, 0).findLast(
            (r) => r.kind === 'statistics',
        )!;
        await expect
            .poll(() =>
                gate.traffic
                    .filter(
                        (m) =>
                            m.direction === 'sent' &&
                            m.event === icdEvent.cancelRequest,
                    )
                    .map((m) => cancelledIdOf(m.body!)),
            )
            .toContain(statistics.requestId);

        const mark = gate.mark();
        gate.arm(icdEvent.regionAnalysisData);
        await setPlane(page, 3);
        const ofSpectrum = await allShown(3);
        gate.release();
        expect(requestsSince(gate, mark)).toEqual([]);
        expect(Object.keys(ofSpectrum)).toEqual(Object.keys(ofBackend));
        for (const [name, value] of Object.entries(ofBackend))
            expect(
                sameNumber(ofSpectrum[name], value, 1e-9),
                `${name}: ${ofSpectrum[name]} from the spectrum, ${value} from the backend`,
            ).toBe(true);
    });

    test('A closed image that is opened again does not get the earlier results', async ({
        page,
    }) => {
        const name = `e2e-reopened-${randomUUID()}.fits`;
        const file = path.join(fixtureFolder, name);
        const carta = new PlaywrightDevPage(page);
        try {
            copyFileSync(path.join(fixtureFolder, 'cube.fits'), file);
            await carta.goto();
            await carta.loadImage(name);
            await openStatistics(page, carta, await addBox(page, BOX));
            await expectStatistics(page, () => statisticsOf(valuesIn(BOX, 0)));
            await page.evaluate(() => {
                const app = (window as any).app;
                return app.closeFile(app.frames[0], false);
            });
            // The same name now has twice the values.
            copyFileSync(path.join(fixtureFolder, 'matching-cube.fits'), file);
            await carta.loadImage(name);
            const id = await addBox(page, BOX);
            await statisticsWidget(page)
                .getByTestId('region-dropdown')
                .selectOption(String(id));
            await expectStatistics(page, () =>
                statisticsOf(valuesIn(BOX, 0, 2)),
            );
        } finally {
            rmSync(file, { force: true });
        }
    });
});

test.describe('IDs of regions', () => {
    test.setTimeout(90_000);
    test.beforeEach(({ page }) => page.setDefaultTimeout(10_000));

    const idsOf = (page: Page) =>
        page.evaluate(() =>
            (window as any).app.frames[0].regionSet.regions
                .slice(1)
                .map((r: any) => r.regionId as number),
        );

    test('Drawn, pasted, imported and restored regions have their final IDs at once', async ({
        page,
    }) => {
        const database = new WorkspaceDatabase();
        await database.install(page);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await page.getByTestId('rectangle-region-shortcut-button').click();
        const canvas = page
            .locator('.region-stage > .konvajs-content > canvas')
            .first();
        const box = (await canvas.boundingBox())!;
        await canvas.dragTo(canvas, {
            sourcePosition: { x: box.width * 0.4, y: box.height * 0.4 },
            targetPosition: { x: box.width * 0.6, y: box.height * 0.6 },
        });
        await expect.poll(() => idsOf(page)).toEqual([1]);

        // Each step reads the IDs in the same task, before the page can get a message.
        const pasted = await page.evaluate(() => {
            const app = (window as any).app;
            app.copySelectedRegion();
            app.pasteRegion();
            return app.frames[0].regionSet.regions
                .slice(1)
                .map((r: any) => r.regionId);
        });
        expect(pasted).toEqual([1, 2]);

        await page.evaluate(
            (directory) =>
                // CARTA.FileType.CRTF
                (window as any).app.importRegion(
                    directory,
                    'match-pixel.crtf',
                    1,
                ),
            fixtureBrowserPath,
        );
        await expect.poll(() => idsOf(page)).toEqual([1, 2, 3, 4]);

        // The IDs of deleted regions are not given to others.
        await page.evaluate(() => {
            const { regionSet } = (window as any).app.frames[0];
            for (const id of [1, 4])
                regionSet.deleteRegion(
                    regionSet.regions.find((r: any) => r.regionId === id),
                );
        });
        await addBox(page, BOX);
        expect(await idsOf(page)).toEqual([2, 3, 5]);

        await save(page, database);
        await openWorkspace(page);
        expect(await idsOf(page)).toEqual([2, 3, 5]);
        await addBox(page, BOX);
        expect(await idsOf(page)).toEqual([2, 3, 5, 6]);
    });
});
