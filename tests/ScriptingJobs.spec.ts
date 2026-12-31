import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '../fixtures';
import {
    fixtureBrowserPath,
    fixtureFolder,
    LayoutName,
    PlaywrightDevPage,
    renderedPixelRgb,
    waitForPaint,
} from '../utilities';
import { call, colorBlobs, openImage } from './helpers/scripting';

// cube.fits, 16 x 16 pixels and 5 channels. Channel c is 1, 2, 4, 8 or 16 times
// 1 + y/16, except the column x = 2, which is -2, -1, 0, 1 or 2 times that.
// Pixel (1, 1) is NaN.
const cube = (x: number, y: number, channel = 0) =>
    x === 1 && y === 1
        ? NaN
        : (x === 2 ? channel - 2 : 2 ** channel) * (1 + y / 16);

/** The CARTA.RegionType of the regions that the tests add. */
const RegionType = { line: 1, polyline: 2, rectangle: 3 };

/** Adds a region, and gives its ID. */
const addRegion = (
    page: Page,
    type: number,
    points: { x: number; y: number }[],
) =>
    page.evaluate(
        async ({ type, points }) => {
            const region = await (
                window as any
            ).app.activeFrame.regionSet.addRegionAsync(type, points);
            return region.regionId as number;
        },
        { type, points },
    );

async function setChannel(page: Page, channel: number) {
    await page.evaluate((channel) => {
        const frame = (window as any).app.activeFrame;
        frame.setChannels(channel, frame.requiredStokes, true);
    }, channel);
    await expect
        .poll(() =>
            page.evaluate(() => (window as any).app.activeFrame.channel),
        )
        .toBe(channel);
}

/** Holds the messages of a type from the backend until `release` is called. */
async function holdMessages(page: Page, baseURL: string, held: number) {
    const waiting: (() => void)[] = [];
    let isHolding = true;
    await page.routeWebSocket(
        new RegExp(`localhost:${new URL(baseURL).port}/`),
        (ws) => {
            const server = ws.connectToServer();
            ws.onMessage((message) => server.send(message));
            server.onMessage((message) => {
                const bytes = Buffer.from(message as Buffer);
                if (
                    isHolding &&
                    bytes.length >= 8 &&
                    bytes.readUInt16LE(0) === held
                )
                    waiting.push(() => ws.send(message));
                else ws.send(message);
            });
        },
    );
    return {
        count: () => waiting.length,
        hold: () => {
            isHolding = true;
        },
        release: () => {
            isHolding = false;
            waiting.splice(0).forEach((send) => send());
        },
    };
}

const RASTER_TILE_DATA = 32;
const VECTOR_OVERLAY_TILE_DATA = 82;

/** Draws vectors of the intensity in every pixel. */
const drawVectors = (page: Page) =>
    page.evaluate(() => {
        const frame = (window as any).app.activeFrame;
        frame.vectorOverlayConfig.setVectorOverlayConfiguration(
            1,
            -1,
            4,
            false,
            false,
            0,
            false,
            0,
            0,
            1,
        );
        frame.applyVectorOverlay();
    });

/** The pixels of a FITS file with 32-bit floats, in the order of the file, and the size of its axes. */
function readFits(file: string) {
    const bytes = readFileSync(file);
    let end = 0;
    while (bytes.toString('latin1', end, end + 80).trim() !== 'END') end += 80;
    const header = bytes.toString('latin1', 0, end);
    const card = (key: string) =>
        Number(
            new RegExp(`(?:^|.{80})*?${key.padEnd(8)}=\\s*(\\S+)`).exec(
                header,
            )?.[1],
        );
    expect(card('BITPIX')).toBe(-32);
    const size = Array.from({ length: card('NAXIS') }, (_, i) =>
        card(`NAXIS${i + 1}`),
    );
    const start = Math.ceil((end + 80) / 2880) * 2880;
    const count = size.reduce((product, length) => product * length, 1);
    return {
        size,
        pixels: Array.from({ length: count }, (_, i) =>
            bytes.readFloatBE(start + 4 * i),
        ),
    };
}

test.describe('Scripting Jobs', () => {
    test.setTimeout(60_000);

    test('Gets the profile of a line and the histogram of a region in the shown channel', async ({
        page,
    }) => {
        const fileId = await openImage(page, 'cube.fits');
        const lineId = await addRegion(page, RegionType.line, [
            { x: 0, y: 8 },
            { x: 6, y: 8 },
        ]);
        // A width of one pixel, so that the profile is the row itself.
        await page.evaluate((id) => {
            const { regions } = (window as any).app.activeFrame.regionSet;
            regions
                .find((region: any) => region.regionId === id)
                .setLineRegionSampleWidth(1);
        }, lineId);
        // The pixels 1 to 5 in x and 4 to 10 in y.
        const rectangleId = await addRegion(page, RegionType.rectangle, [
            { x: 3, y: 7 },
            { x: 4, y: 6 },
        ]);

        for (const channel of [0, 3]) {
            if (channel) await setChannel(page, channel);
            const line = await call(
                page,
                'startSpatialProfile',
                fileId,
                lineId,
                {},
                { waitMs: 10_000 },
            );
            expect(line).toMatchObject({
                status: 'done',
                result: { channel, width: 1, xType: 'Offset', yUnit: 'K' },
            });
            // CARTA orders the samples of a line from its end to its start.
            expect(line.result.y).toEqual(
                [6, 5, 4, 3, 2, 1, 0].map((x) => cube(x, 8, channel)),
            );

            const values: number[] = [];
            for (let y = 4; y <= 10; y++)
                for (let x = 1; x <= 5; x++) values.push(cube(x, y, channel));
            // No value is on the edge of a bin.
            const bounds = [-4.01, 15.99];
            const histogram = await call(
                page,
                'startHistogram',
                fileId,
                rectangleId,
                { bins: 8, bounds },
                { waitMs: 10_000 },
            );
            expect(histogram).toMatchObject({
                status: 'done',
                result: { channel, regionId: rectangleId, unit: 'K' },
            });
            expect(histogram.result.binWidth).toBeCloseTo(2.5, 5);
            const bins = new Array(8).fill(0);
            values.forEach(
                (value) => bins[Math.floor((value - bounds[0]) / 2.5)]++,
            );
            expect(histogram.result.bins).toEqual(bins);
            expect(histogram.result.mean).toBeCloseTo(
                values.reduce((sum, value) => sum + value) / values.length,
                5,
            );
        }

        expect(
            await call(page, 'startSpatialProfile', fileId, rectangleId),
        ).toContain('[unsupported_region]');
        expect(
            await call(page, 'startHistogram', fileId, -1, { channel: 0 }),
        ).toContain('[channel_not_shown]');
    });

    test('Saves a part of a cube and does not replace a file by default', async ({
        page,
    }) => {
        const fileId = await openImage(page, 'cube.fits');
        // The pixels 1 to 5 in x and 4 to 10 in y.
        const regionId = await addRegion(page, RegionType.rectangle, [
            { x: 3, y: 7 },
            { x: 4, y: 6 },
        ]);
        const folder = mkdtempSync(path.join(fixtureFolder, 'save-'));
        const settings = {
            directory: `${fixtureBrowserPath.slice(1)}/${path.basename(folder)}`,
            filename: 'part.fits',
        };
        const save = (more: object) =>
            call(
                page,
                'startSaveFile',
                fileId,
                { ...settings, ...more },
                { waitMs: 20_000 },
            );
        const partOf = (channels: number[]) =>
            channels.flatMap((channel) =>
                [4, 5, 6, 7, 8, 9, 10].flatMap((y) =>
                    [1, 2, 3, 4, 5].map((x) => cube(x, y, channel)),
                ),
            );
        const output = path.join(folder, settings.filename);
        try {
            expect(await save({ regionId, channels: [1, 3] })).toMatchObject({
                status: 'done',
                result: { fileId, filename: 'part.fits' },
            });
            const part = readFits(output);
            expect(part.size.slice(0, 3)).toEqual([5, 7, 3]);
            expect(part.pixels).toEqual(partOf([1, 2, 3]));

            expect(await save({ regionId, channels: [4, 4] })).toMatchObject({
                status: 'failed',
                code: 'file_exists',
            });
            expect(readFits(output)).toEqual(part);

            expect(
                await save({ regionId, channels: [4, 4], overwrite: true }),
            ).toMatchObject({ status: 'done' });
            expect(readFits(output).pixels).toEqual(partOf([4]));

            expect(await save({ filename: '../part.fits' })).toContain(
                '[invalid_settings]',
            );
        } finally {
            rmSync(folder, { recursive: true });
        }
    });

    test('Fits two Gaussians, adds their residual image and keeps the active image', async ({
        page,
    }) => {
        const fileId = await openImage(page, 'gaussian-pair.fits');
        const job = await call(
            page,
            'startImageFitting',
            fileId,
            -1,
            {
                components: [
                    {
                        center: { x: 19, y: 21 },
                        amplitude: 8,
                        fwhm: { x: 7, y: 5 },
                        pa: 0,
                    },
                    {
                        center: { x: 45, y: 41 },
                        amplitude: 4,
                        fwhm: { x: 6, y: 5 },
                        pa: 0,
                    },
                ],
                offset: 1,
                createResidualImage: true,
            },
            { waitMs: 30_000 },
        );
        expect(job).toMatchObject({ status: 'done', result: { fileId } });
        const [first, second] = job.result.components.map(
            (component: any) => component.values,
        );
        // The noise of the image is at most 0.005, so the fit is much closer than these tolerances.
        expect(first.center.x).toBeCloseTo(20, 1);
        expect(first.center.y).toBeCloseTo(20, 1);
        expect(first.amplitude).toBeCloseTo(10, 1);
        // The major axis is along y.
        expect(first.fwhm.x).toBeCloseTo(8, 1);
        expect(first.fwhm.y).toBeCloseTo(4, 1);
        expect(second.center.x).toBeCloseTo(44, 1);
        expect(second.center.y).toBeCloseTo(42, 1);
        expect(second.amplitude).toBeCloseTo(5, 1);
        expect(second.fwhm.x).toBeCloseTo(5, 1);

        const residualId = job.result.residualImage;
        expect(job.result.modelImage).toBeNull();
        expect(
            await page.evaluate(() => {
                const app = (window as any).app;
                return {
                    files: app.frames.map((f: any) => f.filename),
                    active: app.activeFrame.frameInfo.fileId,
                };
            }),
        ).toEqual({
            files: ['gaussian-pair.fits', 'gaussian-pair_residual.fits'],
            active: fileId,
        });
        // What the fit leaves is the noise.
        const residual = await call(
            page,
            'startHistogram',
            residualId,
            -1,
            {},
            { waitMs: 10_000 },
        );
        expect(residual.status).toBe('done');
        expect(Math.abs(residual.result.mean)).toBeLessThan(0.005);
        expect(residual.result.stdDev).toBeLessThan(0.005);
        await expect(page.locator('.bp6-dialog')).toHaveCount(0);
    });

    test('Searches spectral lines, and stops the request of a cancelled search', async ({
        page,
    }) => {
        const mode = { isHeld: false };
        await page.route('https://splatalogue.online/**', async (route) => {
            // A held request never gets an answer.
            if (mode.isHeld) return;
            await route.fulfill({
                json: [86754.288, 86846.96].map((mhz, i) => ({
                    species_id: i + 1,
                    name: `Species ${i}`,
                    chemical_name: `Molecule ${i}`,
                    orderedFreq: String(mhz),
                    resolved_QNs: '1-0',
                    linelist: 'Mock',
                })),
            });
        });
        await new PlaywrightDevPage(page).goto();
        const settings = { frequencyMin: 86700, frequencyMax: 86900 };

        const found = await call(page, 'startLineSearch', settings, {
            waitMs: 10_000,
        });
        expect(found).toMatchObject({
            status: 'done',
            result: { numRows: 2, truncated: false },
        });
        expect(
            found.result.rows.map((row: any) => [
                row.species,
                row.restFrequency,
                row.resolvedQNs,
            ]),
        ).toEqual([
            ['Species 0', 86754.288, '1-0'],
            ['Species 1', 86846.96, '1-0'],
        ]);

        mode.isHeld = true;
        const sent = page.waitForRequest('https://splatalogue.online/**');
        const stopped = page.waitForEvent('requestfailed', (request) =>
            request.url().startsWith('https://splatalogue.online/'),
        );
        const held = await call(page, 'startLineSearch', settings);
        expect(held.status).toBe('running');
        await sent;
        await call(page, 'cancelJob', held.id);
        await stopped;
        expect(await call(page, 'getJob', held.id)).toMatchObject({
            status: 'cancelled',
            result: null,
        });

        expect(
            await call(page, 'startLineSearch', {
                frequencyMin: 2,
                frequencyMax: 1,
            }),
        ).toContain('[invalid_settings]');
    });

    test('Smooths and fits the spectral profile of an image', async ({
        page,
    }) => {
        // The spectrum of pixel (8, 8) is 1 + 6 exp(-((c - 15) / 3)^2 / 2) in the 31 channels c.
        const fileId = await openImage(page, 'gaussian-emission-line.fits');
        const spectrum = (c: number) =>
            1 + 6 * Math.exp(-(((c - 15) / 3) ** 2) / 2);
        const regionId = await addRegion(page, 0, [{ x: 8, y: 8 }]);
        const job = await call(
            page,
            'startSpectralProfile',
            fileId,
            regionId,
            {},
            { waitMs: 10_000 },
        );
        expect(job.status).toBe('done');
        const y: number[] = job.result.y;
        expect(y).toHaveLength(31);
        y.forEach((value, c) => expect(value).toBeCloseTo(spectrum(c), 5));
        const x = y.map((_, c) => c);

        const fit = await call(
            page,
            'fitProfile',
            // A missing sample is left out of the fit.
            { x, y: y.map((value, c) => (c === 12 ? null : value)) },
            {
                components: [{ center: 13, amplitude: 4, fwhm: 5 }],
                continuum: { order: 'constant', yIntercept: 0.5 },
            },
        );
        const [line] = fit.components;
        expect(line.center.value ?? line.center).toBeCloseTo(15, 3);
        expect(line.amplitude.value ?? line.amplitude).toBeCloseTo(6, 3);
        // The FWHM of a Gaussian is 2 sqrt(2 ln 2) times its sigma.
        expect(line.fwhm.value ?? line.fwhm).toBeCloseTo(
            3 * 2 * Math.sqrt(2 * Math.log(2)),
            3,
        );
        expect(fit.continuum.yIntercept).toBeCloseTo(1, 3);

        const smoothed = await call(
            page,
            'smoothProfile',
            { x, y },
            { method: 'hanning', hanningSize: 3 },
        );
        // The weights of a Hanning kernel of three channels are 1/4, 1/2 and 1/4.
        for (const c of [5, 12, 15, 20])
            expect(smoothed.y[c]).toBeCloseTo(
                spectrum(c - 1) / 4 + spectrum(c) / 2 + spectrum(c + 1) / 4,
                5,
            );
        await expect(page.locator('.spectral-profiler-widget')).toHaveCount(0);
    });

    test('Previews a PV image that follows its line, and makes it again from a workspace', async ({
        page,
    }) => {
        // A pixel is 100 times the channel plus x.
        // The preview is compressed. The default quality gives samples that are up to 1 off.
        const preferences = { imageCompressionQuality: 24 };
        const fileId = await openImage(
            page,
            'pv-matched-cube.fits',
            preferences,
        );
        const regionId = await addRegion(page, RegionType.line, [
            { x: 20, y: 50 },
            { x: 40, y: 50 },
        ]);
        /**
         * Checks each sample of the preview against the cube, for the channels 1 to 3. The preview has
         * one row for each channel, and goes from the end of the line, `to`, back to its start.
         */
        const expectPreview = async (from: number, to: number) => {
            const rows = await page.evaluate(() => {
                const [frame] = (
                    window as any
                ).app.previewFrames.values() as any[];
                const { width, height } = frame.frameInfo.fileInfoExtended;
                const data = Array.from(
                    frame.previewPVRasterData as Float32Array,
                );
                return Array.from({ length: height }, (_, row) =>
                    data.slice(row * width, (row + 1) * width),
                );
            });
            expect(rows).toHaveLength(3);
            rows.forEach((row, index) => {
                expect(row).toHaveLength(to - from + 1);
                row.forEach((value, i) =>
                    expect(value).toBeCloseTo(100 * (index + 1) + to - i, 2),
                );
            });
        };

        const started = await call(
            page,
            'startPvPreview',
            fileId,
            { regionId, width: 1, channels: { min: 1, max: 3 } },
            { waitMs: 20_000 },
        );
        expect(started).toMatchObject({
            status: 'done',
            result: { isRunning: true, width: 21, height: 3 },
        });
        const { previewId } = started.result;
        await expect(page.locator('.pv-preview-widget')).toBeVisible();
        await expect(page.locator('.pv-generator-panel')).toHaveCount(0);
        await expectPreview(20, 40);

        const saved = await call(page, 'exportWorkspace');
        expect(saved.issues).toEqual([]);

        // The preview follows the line.
        await page.evaluate((id) => {
            const { regions } = (window as any).app.activeFrame.regionSet;
            regions
                .find((region: any) => region.regionId === id)
                .setControlPoint(1, { x: 60, y: 50 });
        }, regionId);
        await expect
            .poll(() => call(page, 'getPvPreview', previewId))
            .toMatchObject({ width: 41, isUpdating: false });
        await expectPreview(20, 60);

        await call(page, 'stopPvPreview', previewId);
        await expect(page.locator('.pv-preview-widget')).toHaveCount(0);
        expect(await call(page, 'listPvPreviews')).toEqual([]);

        // A fresh session makes the preview again, as it was saved.
        await new PlaywrightDevPage(page).goto(LayoutName.Default, preferences);
        await page.waitForFunction(
            () => (window as any).app?.backendService.connectionStatus === 2,
        );
        expect(
            await call(
                page,
                'startImportWorkspace',
                saved.workspace,
                {},
                { waitMs: 30_000 },
            ),
        ).toMatchObject({ status: 'done', result: { issues: [] } });
        const restored = await call(page, 'listPvPreviews');
        expect(restored).toMatchObject([
            {
                isRunning: true,
                width: 21,
                height: 3,
                settings: { width: 1, channelRange: { min: 1, max: 3 } },
            },
        ]);
        await expect(page.locator('.pv-preview-widget')).toBeVisible();
        await expectPreview(20, 40);
        await call(page, 'stopPvPreview', restored[0].previewId);
        await expect(page.locator('.pv-preview-widget')).toHaveCount(0);
    });

    test('Previews a PV image along a polyline', async ({ page }) => {
        const fileId = await openImage(page, 'pv-matched-cube.fits', {
            imageCompressionQuality: 24,
        });
        const regionId = await addRegion(page, RegionType.polyline, [
            { x: 20, y: 50 },
            { x: 40, y: 50 },
            { x: 40, y: 70 },
        ]);
        const started = await call(
            page,
            'startPvPreview',
            fileId,
            { regionId, width: 1, channels: { min: 1, max: 3 } },
            { waitMs: 20_000 },
        );
        expect(started).toMatchObject({
            status: 'done',
            result: { height: 3 },
        });
        // One sample for each pixel of the path, from its start: x goes from 20 to 40, then stays.
        const columns = Array.from({ length: 41 }, (_, i) =>
            Math.min(20 + i, 40),
        );
        const samples = await page.evaluate(() => {
            const [frame] = (window as any).app.previewFrames.values() as any[];
            return Array.from(frame.previewPVRasterData as Float32Array);
        });
        expect(samples).toHaveLength(3 * columns.length);
        [100, 200, 300].forEach((base, row) =>
            columns.forEach((x, i) =>
                expect(samples[row * columns.length + i]).toBeCloseTo(
                    base + x,
                    2,
                ),
            ),
        );
        await call(page, 'stopPvPreview', started.result.previewId);
    });

    test('Exports the image after its vectors are drawn', async ({
        page,
        baseURL,
    }) => {
        const vectors = await holdMessages(
            page,
            baseURL!,
            VECTOR_OVERLAY_TILE_DATA,
        );
        await openImage(page, 'cube.fits');
        await drawVectors(page);
        await expect.poll(vectors.count).toBeGreaterThan(0);

        let isExported = false;
        const exported = page
            .waitForEvent('download', { timeout: 40_000 })
            .then(() => (isExported = true));
        await page.locator('.region-stage').first().hover();
        await page.getByTestId('export-image-view-button').click();
        await page.getByRole('menuitem', { name: 'Normal (100%)' }).click();
        // An export that does not wait takes about 1 s.
        await page.waitForTimeout(4_000);
        expect(isExported, 'exported before the vectors came').toBe(false);

        vectors.release();
        await exported;
        expect(
            await page.evaluate(
                () =>
                    (window as any).app.activeFrame.vectorOverlayStore.progress,
            ),
        ).toBe(1);
    });

    test('Says what is not drawn yet when the time runs out', async ({
        page,
        baseURL,
    }) => {
        const vectors = await holdMessages(
            page,
            baseURL!,
            VECTOR_OVERLAY_TILE_DATA,
        );
        await openImage(page, 'cube.fits');
        expect(await call(page, 'waitForDrawn', { timeoutMs: 10_000 })).toEqual(
            { isComplete: true, pending: [] },
        );

        await drawVectors(page);
        await expect.poll(vectors.count).toBeGreaterThan(0);
        expect(
            await call(page, 'waitForDrawn', { timeoutMs: 2_000 }),
        ).toMatchObject({ isComplete: false, pending: ['vectorOverlay'] });

        vectors.release();
        expect(await call(page, 'waitForDrawn', { timeoutMs: 10_000 })).toEqual(
            { isComplete: true, pending: [] },
        );
    });

    test('Waits for the tiles of a channel map', async ({ page, baseURL }) => {
        const tiles = await holdMessages(page, baseURL!, RASTER_TILE_DATA);
        tiles.release();
        await openImage(page, 'cube.fits');
        expect(await call(page, 'waitForDrawn', { timeoutMs: 10_000 })).toEqual(
            { isComplete: true, pending: [] },
        );

        tiles.hold();
        await page.evaluate(() =>
            (window as any).app.channelMapStore.setChannelMapEnabled(true),
        );
        await expect.poll(tiles.count).toBeGreaterThan(0);
        expect(
            await call(page, 'waitForDrawn', { timeoutMs: 2_000 }),
        ).toMatchObject({ isComplete: false, pending: ['tiles'] });

        tiles.release();
        expect(await call(page, 'waitForDrawn', { timeoutMs: 10_000 })).toEqual(
            { isComplete: true, pending: [] },
        );
    });

    test('Reads the value of a pixel of an image that is matched to another image', async ({
        page,
    }) => {
        const reference = await openImage(page, 'cube.fits');
        // Its pixels are 20 + 4 x, and it is rotated and scaled against the reference.
        const matched = await page.evaluate(async (directory) => {
            const app = (window as any).app;
            const frame = await app.appendFile(directory, 'match-rotated.fits');
            await app.setSpatialMatchingEnabled(frame, true);
            return frame.frameInfo.fileId as number;
        }, fixtureBrowserPath);
        const regions = () =>
            page.evaluate(() =>
                (window as any).app.frames.map((frame: any) => ({
                    isMatched: !!frame.spatialReference,
                    regions: frame.regionSet.regions.length,
                })),
            );
        const before = await regions();
        expect(before.map((frame: any) => frame.isMatched)).toEqual([
            false,
            true,
        ]);

        for (const [x, y] of [
            [0, 0],
            [3, 10],
            [12, 5],
        ]) {
            expect(
                await call(page, 'getPixelValue', matched, x, y),
            ).toMatchObject({ fileId: matched, x, y, value: 20 + 4 * x });
            expect(
                await call(page, 'getPixelValue', reference, x, y),
            ).toMatchObject({ fileId: reference, value: cube(x, y) });
        }
        expect(await regions()).toEqual(before);
    });

    test('Looks at an alert without marking it as read, and puts the dialog setting back', async ({
        page,
    }) => {
        await openImage(page, 'cube.fits');
        expect(await call(page, 'getAlertsShown')).toBe(true);
        await call(page, 'setAlertsShown', false);
        expect(await call(page, 'getAlertsShown')).toBe(false);
        await call(page, 'alerts');
        await page.evaluate(
            (directory) =>
                (window as any).app
                    .appendFile(directory, 'missing.fits')
                    .catch(() => undefined),
            fixtureBrowserPath,
        );
        const texts = async (options?: object) =>
            (await call(page, 'alerts', options)).notices
                .filter((notice: any) => notice.kind === 'alert')
                .map((notice: any) => notice.text);
        const missing = [expect.stringContaining('missing.fits')];
        await expect.poll(() => texts({ peek: true })).toEqual(missing);
        // A second client still gets the alert, once.
        expect(await texts({ peek: true })).toEqual(missing);
        expect(await texts()).toEqual(missing);
        expect(await texts()).toEqual([]);
        await call(page, 'setAlertsShown', true);
        expect(await call(page, 'getAlertsShown')).toBe(true);
    });

    test('Gets the images of a histogram and a spectral profile', async ({
        page,
    }) => {
        await openImage(page, 'cube.fits');
        expect(await call(page, 'getPlotImage', 'histogram-0')).toContain(
            '[unknown_plot]',
        );
        await page.evaluate(() => {
            const { activeFrame, widgetsStore } = (window as any).app;
            // The profiler shows the profile at the cursor.
            activeFrame.updateCursorRegion({ x: 8, y: 8 });
            widgetsStore.createFloatingWidgetOfType('histogram');
            widgetsStore.createFloatingWidgetOfType('spectral-profiler');
        });
        const plots = async () =>
            (await call(page, 'listPlots')).filter((plot: any) =>
                /^(histogram|spectral-profiler)-/.test(plot.plotId),
            );
        await expect
            .poll(async () => (await plots()).map((plot: any) => plot.isDrawn))
            .toEqual([true, true]);

        /** The size of an image, and how many colors it has. */
        const read = (dataUrl: string) =>
            page.evaluate(async (dataUrl) => {
                const image = new Image();
                image.src = dataUrl;
                await image.decode();
                const canvas = document.createElement('canvas');
                canvas.width = image.width;
                canvas.height = image.height;
                const context = canvas.getContext('2d')!;
                context.drawImage(image, 0, 0);
                const { data } = context.getImageData(
                    0,
                    0,
                    image.width,
                    image.height,
                );
                return {
                    width: image.width,
                    height: image.height,
                    colors: new Set(new Uint32Array(data.buffer)).size,
                };
            }, dataUrl);
        for (const { plotId } of await plots()) {
            const { dataUrl, width, height } = await call(
                page,
                'getPlotImage',
                plotId,
            );
            expect(dataUrl).toMatch(/^data:image\/png;base64,/);
            const image = await read(dataUrl);
            expect(image).toMatchObject({ width, height });
            expect(image.width).toBeGreaterThan(200);
            // The background, the line, the axes and the text.
            expect(image.colors).toBeGreaterThan(5);
        }

        // The image is what the plot shows, so another channel gives another histogram.
        const histogram = (await plots()).find((plot: any) =>
            plot.plotId.startsWith('histogram'),
        ).plotId;
        const before = (await call(page, 'getPlotImage', histogram)).dataUrl;
        await setChannel(page, 3);
        await expect
            .poll(async () => {
                const image = await call(page, 'getPlotImage', histogram);
                return image.dataUrl !== before;
            })
            .toBe(true);
    });

    test('Applies the settings of the image and the axes in one call each', async ({
        page,
    }) => {
        await openImage(page, 'cube.fits');
        await page.evaluate(() => {
            const { activeFrame: frame, overlaySettings } = (window as any).app;
            frame.renderConfig.applyConfig({
                ...frame.renderConfig.toConfig(),
                colorMap: 'gray',
                scaleMin: [0],
                scaleMax: [1],
                selectedPercentile: [-1],
            });
            const config = overlaySettings.toConfig();
            overlaySettings.applyConfig({
                ...config,
                grid: { ...config.grid, isVisible: false },
            });
            frame.contourConfig.applyConfig({
                levels: [1.5],
                smoothingMode: 0,
                colormapEnabled: false,
                color: { r: 255, g: 0, b: 255, a: 1 },
                thickness: 4,
            });
            frame.applyContours();
        });
        await call(page, 'waitForDrawn', { timeoutMs: 10_000 });
        // Every pixel from y = 0 is at least 1, so the clip makes it white.
        expect((await renderedPixelRgb(page, 10, 3)).slice(0, 3)).toEqual([
            255, 255, 255,
        ]);
        // The value is 1.5 at y = 8.
        expect(
            await page.evaluate(() => {
                const frame = (window as any).app.activeFrame;
                return {
                    grid: (window as any).app.overlaySettings.grid.isVisible,
                    levels: [...frame.contourStores.keys()],
                };
            }),
        ).toEqual({ grid: false, levels: [1.5] });
        const { dataUrl } = await call(page, 'screenshot', { maxWidth: 0 });
        expect((await colorBlobs(page, dataUrl, [255, 0, 255])).length).toBe(
            // The column x = 2 is negative, so the contour has a part on each side of it.
            2,
        );
    });

    test('Takes a screenshot with a region that was just added', async ({
        page,
    }) => {
        await openImage(page, 'cube.fits');
        await call(page, 'waitForDrawn', { timeoutMs: 10_000 });
        // A color that the color map and the axes do not have.
        const magenta = [255, 0, 255];
        const count = async () => {
            const { dataUrl } = await call(page, 'screenshot', { maxWidth: 0 });
            return page.evaluate(
                async ({ dataUrl, rgb }) => {
                    const image = new Image();
                    image.src = dataUrl;
                    await image.decode();
                    const canvas = document.createElement('canvas');
                    canvas.width = image.width;
                    canvas.height = image.height;
                    const context = canvas.getContext('2d')!;
                    context.drawImage(image, 0, 0);
                    const { data } = context.getImageData(
                        0,
                        0,
                        image.width,
                        image.height,
                    );
                    let pixels = 0;
                    for (let i = 0; i < data.length; i += 4)
                        if (rgb.every((c, k) => Math.abs(data[i + k] - c) < 10))
                            pixels++;
                    return pixels;
                },
                { dataUrl: dataUrl as string, rgb: magenta },
            );
        };
        expect(await count()).toBe(0);
        await page.evaluate(async (type) => {
            const { regionSet } = (window as any).app.activeFrame;
            const region = await regionSet.addRegionAsync(type, [
                { x: 8, y: 8 },
                { x: 6, y: 6 },
            ]);
            region.setColor('#ff00ff');
        }, RegionType.rectangle);
        // The outline is hundreds of pixels long.
        expect(await count()).toBeGreaterThan(200);
    });

    test('Reads the value of a pixel in a polarization that is not shown', async ({
        page,
    }) => {
        const fileId = await openImage(page, 'stokes-varying.fits');
        // Pixel (8, 8) is 3 in Q and 4.5 in U in the first channel. The image shows I.
        for (const [stokes, value] of [
            ['Q', 3],
            ['U', 4.5],
        ])
            expect(
                await call(page, 'getPixelValue', fileId, 8, 8, { stokes }),
            ).toMatchObject({ stokes, value, channel: 0 });
        expect(await call(page, 'getPixelValue', fileId, 8, 8)).toMatchObject({
            stokes: 'I',
        });
    });

    test('Reads the value of a pixel without moving the cursor', async ({
        page,
    }) => {
        const fileId = await openImage(page, 'cube.fits');
        const state = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                const { regionSet, cursorInfo } = app.activeFrame;
                return {
                    cursor: cursorInfo.posImageSpace,
                    regions: regionSet.regions.map((r: any) => r.regionId),
                    profiles: [...app.spatialProfiles.keys()],
                };
            });
        await call(page, 'waitForDrawn', { timeoutMs: 10_000 });
        const before = await state();
        for (const channel of [0, 3]) {
            if (channel) await setChannel(page, channel);
            for (const [x, y] of [
                [2, 8],
                [15, 0],
                [0, 15],
            ])
                expect(await call(page, 'getPixelValue', fileId, x, y)).toEqual(
                    {
                        fileId,
                        x,
                        y,
                        channel,
                        stokes: null,
                        value: cube(x, y, channel),
                        unit: 'K',
                    },
                );
        }
        expect(await call(page, 'getPixelValue', fileId, 1, 1)).toMatchObject({
            value: null,
        });
        expect(await call(page, 'getPixelValue', fileId, 16, 0)).toContain(
            '[invalid_settings]',
        );
        expect(await state()).toEqual(before);
        expect(await call(page, 'devicePixelRatio')).toBe(
            await page.evaluate(() => window.devicePixelRatio),
        );
    });

    test('Reads an alert, and keeps its dialog closed when alerts are off', async ({
        page,
    }) => {
        await openImage(page, 'cube.fits');
        const dialog = page.getByRole('alertdialog');
        const openMissing = () =>
            page.evaluate(
                (directory) =>
                    (window as any).app
                        .appendFile(directory, 'missing.fits')
                        .catch(() => undefined),
                fixtureBrowserPath,
            );
        const alerts = async (afterId: number) =>
            (await call(page, 'alerts', { afterId })).notices.filter(
                (notice: any) => notice.kind === 'alert',
            );

        const { lastId } = await call(page, 'alerts');
        void openMissing();
        await expect(dialog).toContainText('missing.fits');
        expect(await alerts(lastId)).toMatchObject([
            { level: 'error', isShown: true },
        ]);
        // The alert was read above, so only `afterId` gives it again.
        expect(await alerts(lastId)).toHaveLength(1);
        await dialog.getByRole('button').first().click();
        await expect(dialog).toHaveCount(0);

        await call(page, 'setAlertsShown', false);
        const before = (await call(page, 'alerts')).lastId;
        await openMissing();
        await expect
            .poll(() => alerts(before))
            .toMatchObject([
                {
                    level: 'error',
                    isShown: false,
                    text: expect.stringContaining('missing.fits'),
                },
            ]);
        await expect(dialog).toHaveCount(0);
        // The image that was open still works.
        await setChannel(page, 2);
        expect(await call(page, 'waitForDrawn', { timeoutMs: 10_000 })).toEqual(
            { isComplete: true, pending: [] },
        );
    });

    test('Saves a workspace, opens it in a fresh session and deletes it', async ({
        page,
    }) => {
        await openImage(page, 'cube.fits');
        const name = `scripting-${Date.now()}`;
        await setChannel(page, 3);
        await addRegion(page, RegionType.rectangle, [
            { x: 3, y: 7 },
            { x: 4, y: 6 },
        ]);
        await call(page, 'waitForDrawn', { timeoutMs: 10_000 });
        const rgb = await renderedPixelRgb(page, 12, 12);

        expect(await call(page, 'saveWorkspace', name)).toEqual({
            name,
            issues: [],
        });
        try {
            await new PlaywrightDevPage(page).goto();
            await page.waitForFunction(
                () =>
                    (window as any).app?.backendService.connectionStatus === 2,
            );
            expect(await call(page, 'listWorkspaces')).toContainEqual(
                expect.objectContaining({ name }),
            );
            expect(
                await call(
                    page,
                    'startLoadWorkspace',
                    name,
                    {},
                    { waitMs: 30_000 },
                ),
            ).toMatchObject({ status: 'done', result: { name, issues: [] } });
            expect(
                await page.evaluate(() => {
                    const frame = (window as any).app.activeFrame;
                    return {
                        file: frame.filename,
                        channel: frame.channel,
                        points: frame.regionSet.regions[1].controlPoints.map(
                            ({ x, y }: any) => [x, y],
                        ),
                    };
                }),
            ).toEqual({
                file: 'cube.fits',
                channel: 3,
                points: [
                    [3, 7],
                    [4, 6],
                ],
            });
            await call(page, 'waitForDrawn', { timeoutMs: 10_000 });
            expect(await renderedPixelRgb(page, 12, 12)).toEqual(rgb);
        } finally {
            await call(page, 'deleteWorkspace', name);
        }
        expect(await call(page, 'deleteWorkspace', name)).toContain(
            '[workspace_not_found]',
        );
        expect(await call(page, 'startLoadWorkspace', name)).toContain(
            '[workspace_not_found]',
        );
        expect(
            await call(page, 'startImportWorkspace', { files: 1 }),
        ).toContain('[invalid_workspace]');
    });

    test('Takes a screenshot of the image after a channel change', async ({
        page,
    }) => {
        await openImage(page, 'cube.fits');
        /** The size of a screenshot, and the color at its center. */
        const screenshot = async (options: object) => {
            const { dataUrl, pending } = await call(
                page,
                'screenshot',
                options,
            );
            expect(pending).toEqual([]);
            return page.evaluate(async (dataUrl) => {
                const image = new Image();
                image.src = dataUrl;
                await image.decode();
                const canvas = document.createElement('canvas');
                canvas.width = image.width;
                canvas.height = image.height;
                const context = canvas.getContext('2d')!;
                context.drawImage(image, 0, 0);
                return {
                    type: dataUrl.slice(5, dataUrl.indexOf(';')),
                    width: image.width,
                    rgb: [
                        ...context.getImageData(
                            image.width >> 1,
                            image.height >> 1,
                            1,
                            1,
                        ).data,
                    ].slice(0, 3),
                };
            }, dataUrl as string);
        };
        // The same clip for every channel, so that the brighter channel has another color.
        await page.evaluate(() =>
            (window as any).app.activeFrame.renderConfig.setCustomScale(0, 32),
        );
        const first = await screenshot({ maxWidth: 400 });
        expect(first).toMatchObject({ type: 'image/png', width: 400 });

        await page.evaluate(() => {
            const frame = (window as any).app.activeFrame;
            frame.setChannels(4, frame.requiredStokes, true);
        });
        const second = await screenshot({ maxWidth: 400 });
        expect(second.rgb).not.toEqual(first.rgb);
        await waitForPaint(page);

        expect(
            await screenshot({ wholeApp: true, format: 'jpeg', maxWidth: 800 }),
        ).toMatchObject({ type: 'image/jpeg', width: 800 });
    });
});
