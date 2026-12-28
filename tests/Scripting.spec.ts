import { expect, test, type Page } from '../fixtures';
import { getFrames, pixel, PlaywrightDevPage } from '../utilities';
import { BackendLink, isEvent, reconnect } from './helpers/connection';
import {
    answerTo,
    cancelledIdOf,
    decodeMessage,
    eventOf,
    field,
    icdError,
    icdEvent,
    intField,
    outcomeField,
    requestIdOf,
} from './helpers/icd';

// A script, such as one of carta-python, controls the session of a page over HTTP. The backend sends
// each request to the page, and the page works on it with jobs that change nothing that the user sees.

/** `CARTA.RegionType` */
const LINE = 1;
const RECTANGLE = 3;
/** `CARTA.Moment` */
const INTEGRATED = 1;
const MAXIMUM = 9;

/** The answer of the server to a script. */
interface Answer {
    success: boolean;
    message?: string;
    code?: string;
    notes?: string[];
    response?: any;
}

/** Sends the requests of a script to the session of a page. */
async function scriptOf(page: Page, url: string) {
    const sessionId = await page.evaluate(
        () => (window as any).app.backendService.sessionId as number,
    );
    const send = async (
        action: string,
        parameters: unknown[] = [],
        { path = 'scripting', session = sessionId } = {},
    ) => {
        const response = await page.request.post(
            `${url}/api/scripting/action`,
            {
                data: {
                    session_id: session,
                    path,
                    action,
                    parameters,
                    async: false,
                },
            },
        );
        return {
            status: response.status(),
            answer: (await response.json()) as Answer,
        };
    };
    /** Calls a method that has to work, and returns what it returns. */
    const call = async (action: string, ...parameters: unknown[]) => {
        const { answer } = await send(action, parameters);
        expect(answer, `the answer to ${action}`).toMatchObject({
            success: true,
        });
        return answer.response;
    };
    /** Starts a job and waits until it ends. */
    const run = async (action: string, ...parameters: unknown[]) => {
        const job = await call(action, ...parameters, { waitMs: 10_000 });
        expect(job, `the job of ${action}`).toMatchObject({
            status: 'done',
            progress: 1,
            error: null,
            code: null,
            errorCode: null,
        });
        return job;
    };
    return { send, call, run };
}

/** What the user sees of the images and the widgets. */
const seen = (page: Page) =>
    page.evaluate(() => {
        const { app } = window as any;
        const plain = (value: any): any =>
            value instanceof Map || typeof value?.entries === 'function'
                ? Array.from(value.entries(), ([key, v]: any) => [
                      key,
                      plain(v),
                  ])
                : value;
        return {
            active: app.activeFrame.filename,
            images: app.frames.map((f: any) => ({
                name: f.filename,
                channel: f.channel,
                requiredChannel: f.requiredChannel,
                stokes: f.stokes,
                regions: f.regionSet.regions.map((r: any) => [
                    r.regionId,
                    r.controlPoints.map(({ x, y }: any) => [x, y]),
                ]),
            })),
            widgets: [
                app.widgetsStore.statsWidgets.size,
                app.widgetsStore.histogramWidgets.size,
                app.widgetsStore.spatialProfileWidgets.size,
                app.widgetsStore.spectralProfileWidgets.size,
            ],
            statistics: JSON.stringify(
                plain(app.regionStats).map(([id, regions]: any) => [
                    id,
                    regions.map(([region, planes]: any) => [
                        region,
                        planes.map(([plane, data]: any) => [
                            plane,
                            data.channel,
                            data.statistics?.map(
                                ({ statsType, value }: any) => [
                                    statsType,
                                    `${value}`,
                                ],
                            ),
                        ]),
                    ]),
                ]),
            ),
        };
    });

test.describe('Scripting', () => {
    test.setTimeout(120_000);
    let link: BackendLink;
    test.beforeEach(async ({ page }) => {
        page.setDefaultTimeout(10_000);
        link = new BackendLink();
        await link.install(page);
    });

    async function openImage(page: Page, name = 'cube.fits') {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage(name);
        return carta;
    }
    const addRegion = (
        page: Page,
        type: number,
        points: { x: number; y: number }[],
    ) =>
        page.evaluate(
            async ({ type, points }) => {
                const { regionSet } = (window as any).app.frames[0];
                const region = await regionSet.addRegionAsync(type, points);
                regionSet.setFocusedRegion(region);
                return region.regionId as number;
            },
            { type, points },
        );

    // The rows 2 to 6 of five columns without column 2. A channel z has the values 2^z (1 + y / 16).
    const boxPoints = [
        { x: 10, y: 4 },
        { x: 4.5, y: 4.5 },
    ];
    const linePoints = [
        { x: 5, y: 8 },
        { x: 9, y: 8 },
    ];

    test('The analysis jobs give the values of the widgets, also of a channel and a shape that nothing shows', async ({
        page,
        cartaBackend,
    }) => {
        const carta = await openImage(page);
        await page.evaluate(() => {
            const [frame] = (window as any).app.frames;
            frame.setChannels(1, 0, true);
        });
        const box = await addRegion(page, RECTANGLE, boxPoints);
        const line = await addRegion(page, LINE, linePoints);
        await page.evaluate((box) => {
            const { regionSet } = (window as any).app.frames[0];
            regionSet.setFocusedRegion(
                regionSet.regions.find((r: any) => r.regionId === box),
            );
        }, box);
        await page
            .getByTestId('spatial-profiler-0-content')
            .getByTestId('region-dropdown')
            .selectOption(String(line));
        await carta.selectMenuItem('Widgets', 'Statistics Widget');
        await page
            .getByTestId('stats-0-content')
            .getByTestId('region-dropdown')
            .selectOption(String(box));
        await carta.selectMenuItem('Widgets', 'Histogram Widget');
        await page
            .locator('.histogram-widget')
            .getByTestId('region-dropdown')
            .selectOption(String(box));
        await page.locator('#SpectralProfilerButton').click();
        /** What the widgets show of the regions. */
        const shown = () =>
            page.evaluate(
                ({ box, line }) => {
                    const { app } = window as any;
                    const first = (map: any) => [...(map?.values() ?? [])][0];
                    const statistics = first(app.regionStats.get(0)?.get(box));
                    const histogram = first(
                        app.regionHistograms.get(0)?.get(box),
                    );
                    const spectrum = first(
                        first(app.spectralProfiles.get(0)?.get(box)?.profiles),
                    );
                    const profile = first(
                        app.spatialProfiles.get(`0-${line}`)?.profiles,
                    );
                    return {
                        channels: [statistics?.channel, histogram?.channel],
                        // CARTA.StatsType: Sum, Mean, RMS, Sigma, Min, Max
                        statistics: [2, 4, 5, 6, 8, 9].map(
                            (type) =>
                                statistics?.statistics.find(
                                    (s: any) => s.statsType === type,
                                )?.value as number,
                        ),
                        histogram: {
                            binWidth: histogram?.histogram.binWidth as number,
                            firstBinCenter: histogram?.histogram
                                .firstBinCenter as number,
                            bins: [
                                ...(histogram?.histogram.bins ?? []),
                            ] as number[],
                        },
                        spectrum:
                            spectrum?.progress === 1
                                ? (Array.from(spectrum.values) as number[])
                                : [],
                        profile: Array.from(profile?.values ?? []) as number[],
                    };
                },
                { box, line },
            );
        await expect
            .poll(async () => {
                const { channels, spectrum, profile } = await shown();
                return [channels, spectrum.length, profile];
            })
            .toEqual([[1, 1], 5, Array(5).fill(3)]);
        const widgets = await shown();
        const before = await seen(page);
        const script = await scriptOf(page, cartaBackend.url);

        // Without a channel: the one that the image shows
        const statistics = await script.run('startRegionStatistics', 0, box, {
            quantiles: true,
        });
        expect(statistics.result).toMatchObject({
            fileId: 0,
            regionId: box,
            channel: 1,
        });
        const { values } = statistics.result;
        expect(
            ['Sum', 'Mean', 'RMS', 'Sigma', 'Min', 'Max'].map(
                (name) => values[name],
            ),
        ).toEqual(widgets.statistics);
        expect(values.Median).toBeCloseTo(2.5, 6);
        const histogram = await script.run('startHistogram', 0, box, {});
        expect(histogram.result).toMatchObject({
            channel: 1,
            ...widgets.histogram,
        });
        const spectrum = await script.run('startSpectralProfile', 0, box, {});
        expect(spectrum.result).toMatchObject({
            statistic: 'Mean',
            channels: [0, 1, 2, 3, 4],
            y: widgets.spectrum,
        });
        const profile = await script.run('startSpatialProfile', 0, line, {});
        expect(profile.result.y).toEqual(widgets.profile);

        // Another channel, and a shape that is no region of the session. The mean is that of row 4.
        const shape = { regionType: RECTANGLE, controlPoints: boxPoints };
        const other = await script.run('startRegionStatistics', 0, null, {
            channel: 3,
            shape,
        });
        expect(other.result).toMatchObject({ regionId: null, channel: 3 });
        expect(other.result.values).toMatchObject({
            NumPixels: 25,
            Min: 9,
            Max: 11,
            Mean: 10,
        });
        const otherHistogram = await script.run('startHistogram', 0, null, {
            channel: 3,
            shape,
            bins: 5,
            bounds: [8.75, 11.25],
        });
        expect(otherHistogram.result).toMatchObject({
            binWidth: 0.5,
            firstBinCenter: 9,
            bins: [5, 5, 5, 5, 5],
        });
        const part = await script.run('startSpectralProfile', 0, null, {
            shape,
            statistic: 'Max',
            channels: { min: 3, max: 1 },
        });
        expect(part.result).toMatchObject({
            channels: [1, 2, 3],
            y: [2.75, 5.5, 11],
        });
        const otherProfile = await script.run('startSpatialProfile', 0, null, {
            channel: 4,
            width: 1,
            shape: { regionType: LINE, controlPoints: linePoints },
        });
        expect(otherProfile.result).toMatchObject({
            xType: 'Offset',
            width: 1,
            y: Array(5).fill(24),
        });

        expect(await seen(page)).toEqual(before);
        expect(await shown()).toEqual(widgets);
        expect(
            (await script.call('listJobs')).map(({ kind, status }: any) => [
                kind,
                status,
            ]),
        ).toEqual(
            [
                'regionStatistics',
                'histogram',
                'spectralProfile',
                'spatialProfile',
                'regionStatistics',
                'histogram',
                'spectralProfile',
                'spatialProfile',
            ].map((kind) => [kind, 'done']),
        );
    });

    test('Moment images, a PV image and a fit come from the plane that the script names', async ({
        page,
        cartaBackend,
    }) => {
        // Each plane has a Gaussian at (15, 15) with the amplitude 10 + 20 stokes + 2 channel.
        await openImage(page, 'generation-planes.fits');
        const cut = await addRegion(page, LINE, [
            { x: 5, y: 15 },
            { x: 25, y: 15 },
        ]);
        const script = await scriptOf(page, cartaBackend.url);
        const fitting = await script.run('startImageFitting', 0, -1, {
            count: 1,
            channel: 1,
            stokes: 'Q',
            createModelImage: true,
        });
        expect(fitting.result).toMatchObject({
            channel: 1,
            stokes: 'Q',
            residualImage: null,
        });
        const [{ values }] = fitting.result.components;
        expect(values.amplitude).toBeCloseTo(32, 2);
        expect(values.center.x).toBeCloseTo(15, 3);
        expect(values.center.y).toBeCloseTo(15, 3);
        const moments = await script.run('startMoments', 0, {
            moments: [INTEGRATED, MAXIMUM],
            channels: { min: 0, max: 1 },
            stokes: 'U',
        });
        expect(moments.result).toMatchObject({
            images: [{ moment: INTEGRATED }, { moment: MAXIMUM }],
            failedMoments: [],
            isImageBusy: false,
        });
        const pv = await script.run('startPv', 0, {
            regionId: cut,
            width: 1,
            reverse: false,
            stokes: 'Q',
        });
        const made = [
            fitting.result.modelImage,
            ...moments.result.images.map(({ fileId }: any) => fileId),
            pv.result.images[0].fileId,
        ];
        expect((await getFrames(page)).map(({ id }) => id)).toEqual([
            0,
            ...made,
        ]);

        const valueAt = async (id: number, x: number, y: number) => {
            await page.evaluate((id) => {
                const { app } = window as any;
                app.updateActiveImageByFrame(app.getFrame(id));
            }, id);
            return (await pixel(page, x, y, true)) as number;
        };
        expect(await valueAt(made[0], 15, 15)).toBeCloseTo(32, 2);
        expect(await valueAt(made[2], 15, 15)).toBeCloseTo(52, 3);
        // The offset along the cut and the channel
        expect(await valueAt(made[3], 10, 2)).toBeCloseTo(34, 1);
        // The source still shows its first plane.
        expect(
            await page.evaluate(() => {
                const [frame] = (window as any).app.frames;
                return [frame.requiredChannel, frame.requiredStokes];
            }),
        ).toEqual([0, 0]);
    });

    test('The answers say with a code what went wrong', async ({
        page,
        cartaBackend,
    }) => {
        await openImage(page);
        const script = await scriptOf(page, cartaBackend.url);
        const failure = async (...request: Parameters<typeof script.send>) => {
            const { status, answer } = await script.send(...request);
            expect(answer.message, 'the message').toBeTruthy();
            // The code is not in the message, which people read.
            expect(answer.message).not.toContain('ERROR_');
            return [status, answer.success, answer.code];
        };
        expect(await failure('startNothing')).toEqual([
            200,
            false,
            'ERROR_INVALID_REQUEST',
        ]);
        expect(await failure('describe', [], { path: 'nothing' })).toEqual([
            200,
            false,
            'ERROR_INVALID_REQUEST',
        ]);
        for (const method of ['getJob', 'cancelJob', 'deleteJob'])
            expect(await failure(method, [99])).toEqual([
                200,
                false,
                'ERROR_NOT_FOUND',
            ]);
        expect(await failure('startHistogram', [7, -1])).toEqual([
            200,
            false,
            'ERROR_NOT_FOUND',
        ]);
        expect(await failure('startHistogram', [0, 5])).toEqual([
            200,
            false,
            'ERROR_INVALID_REQUEST',
        ]);
        expect(
            await failure('startRegionStatistics', [0, -1, { channel: 5 }]),
        ).toEqual([200, false, 'ERROR_INVALID_REQUEST']);
        expect(await failure('describe', [], { session: 999_999 })).toEqual([
            404,
            false,
            'ERROR_NOT_FOUND',
        ]);
        expect(await script.call('listJobs')).toEqual([]);
        expect(await script.call('describe')).toMatchObject({
            apiVersion: 2,
        });
    });

    test('A cancel, a closed image and a lost connection end a job, each with its code', async ({
        page,
        cartaBackend,
    }) => {
        const carta = await openImage(page);
        await carta.loadImage('iquv.fits', true);
        const script = await scriptOf(page, cartaBackend.url);
        const isMoment = isEvent(icdEvent.momentCalculation);
        const start = async (fileId: number) => {
            const { length } = link.sentNow(isMoment);
            const job = await script.call('startMoments', fileId, {
                moments: [MAXIMUM],
            });
            expect(job).toMatchObject({ status: 'running', errorCode: null });
            await expect
                .poll(() => link.sentNow(isMoment).length)
                .toBe(length + 1);
            return job.id as number;
        };
        const isCancelled = (request: Buffer) =>
            link
                .sentNow(isEvent(icdEvent.cancelRequest))
                .some((m) => cancelledIdOf(m) === requestIdOf(request));
        link.hold(isMoment);

        const cancelled = await start(0);
        await script.call('cancelJob', cancelled);
        expect(await script.call('getJob', cancelled)).toMatchObject({
            status: 'cancelled',
            code: null,
            errorCode: 'ERROR_CANCELLED',
            result: { images: [] },
        });
        await expect
            .poll(() => isCancelled(link.sentNow(isMoment)[0]))
            .toBe(true);

        // The image is free for another job when the backend has answered. No image comes of it.
        expect(await script.call('getJob', cancelled)).toMatchObject({
            result: { isImageBusy: true },
        });
        link.release();
        await expect
            .poll(() => script.call('getJob', cancelled))
            .toMatchObject({ result: { isImageBusy: false } });
        expect(await getFrames(page)).toHaveLength(2);
        link.hold(isMoment);

        const closed = await start(1);
        await page.evaluate(async () => {
            const { app } = window as any;
            await app.closeFile(app.getFrame(1), false);
        });
        await expect
            .poll(() => script.call('getJob', closed))
            .toMatchObject({
                status: 'failed',
                code: 'image_closed',
                errorCode: 'ERROR_CANCELLED',
                error: 'the image was closed',
            });
        expect((await getFrames(page)).map(({ filename }) => filename)).toEqual(
            ['cube.fits'],
        );

        // The session has the same ID on the next connection, and the page still knows its jobs.
        const lost = await start(0);
        await reconnect(page, link);
        expect(await script.call('getJob', lost)).toMatchObject({
            status: 'failed',
            code: 'connection_lost',
            errorCode: 'ERROR_CANCELLED',
        });
        // An ended job can be removed.
        await script.call('deleteJob', cancelled);
        expect(
            (await script.call('listJobs')).map(({ id }: any) => id),
        ).toEqual([closed, lost]);
    });

    test('A moment that cannot be made is named beside the images of the others', async ({
        page,
        cartaBackend,
    }) => {
        await openImage(page);
        const script = await scriptOf(page, cartaBackend.url);
        // The second image of the answer becomes an error.
        link.changeReceived = (message) => {
            if (eventOf(message) !== icdEvent.momentCalculationAck)
                return message;
            return answerTo(
                message,
                icdEvent.momentCalculationAck,
                outcomeField(1),
                field(2, decodeMessage(message).bytes(2)),
                field(
                    2,
                    field(1, intField(1, INTEGRATED)),
                    outcomeField(2, icdError.internal, 'Injected failure'),
                ),
            );
        };
        const job = await script.run('startMoments', 0, {
            moments: [MAXIMUM, INTEGRATED],
        });
        expect(job.result).toMatchObject({
            images: [{ moment: MAXIMUM }],
            failedMoments: [
                {
                    moment: INTEGRATED,
                    error: 'Injected failure',
                    errorCode: 'ERROR_INTERNAL',
                },
            ],
        });
        expect(job.notes.join()).toContain('Injected failure');
        await expect.poll(async () => (await getFrames(page)).length).toBe(2);
    });
});
