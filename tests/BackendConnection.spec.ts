import { expect, test, type Page, type WebSocketRoute } from '../fixtures';
import {
    activate,
    checkMap,
    clickGenerate,
    control,
    generate,
    getFrames,
    LayoutName,
    open,
    pixel,
    PlaywrightDevPage,
    renderedPixelRgb,
} from '../utilities';

// Fault only this page's transport; never stop the shared backend.
async function connectionFault(page: Page) {
    let client: WebSocketRoute;
    let server: WebSocketRoute;
    let blocked = false;
    let holdMoments = false;
    let holdOpenFile = false;
    let attempts = 0;
    let resumes = 0;
    let held = 0;
    await page.routeWebSocket(
        // The page's only WebSocket goes to this worker's backend.
        (url) => url.hostname === 'localhost',
        (ws) => {
            attempts++;
            if (blocked) {
                ws.close({ code: 1013, reason: 'Injected unavailable server' });
                return;
            }
            client = ws;
            server = ws.connectToServer();
            ws.onMessage((message) => {
                const event =
                    Buffer.isBuffer(message) && message.length >= 8
                        ? message.readUInt16LE(0)
                        : undefined;
                // CARTA EventType: OPEN_FILE=4, RESUME_SESSION=47, MOMENT_CALCULATION=1002.
                if (event === 47) resumes++;
                if (
                    (event === 1002 && holdMoments) ||
                    (event === 4 && holdOpenFile)
                ) {
                    held++;
                    return;
                }
                server.send(message);
            });
        },
    );
    return {
        disconnect() {
            client.close({ code: 1012, reason: 'Injected connection loss' });
            server.close();
        },
        block(value: boolean) {
            blocked = value;
        },
        holdMoments(value: boolean) {
            holdMoments = value;
        },
        holdOpenFile(value: boolean) {
            holdOpenFile = value;
        },
        attempts: () => attempts,
        resumes: () => resumes,
        held: () => held,
    };
}

const retryAlert = (page: Page) => page.getByRole('alertdialog');

async function retry(page: Page) {
    await expect(retryAlert(page)).toContainText(
        'disconnected from the server',
    );
    await retryAlert(page)
        .getByRole('button', { name: 'Retry', exact: true })
        .click();
}

async function resumed(page: Page) {
    await expect(retryAlert(page)).toBeHidden();
    await expect
        .poll(() =>
            page.evaluate(() => {
                const app = (window as any).app;
                return (
                    app.backendService.connectionStatus === 2 &&
                    !app.isResumingSession
                );
            }),
        )
        .toBe(true);
}

async function prepareImage(page: Page) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.resetAllPreferences();
    await carta.loadImage('cube.fits');
    await page.getByTestId('animator-0-header-title').click();
    await page.getByTestId('animator-next-button').click();
    await page.getByTestId('animator-next-button').click();
    await page.evaluate(() => {
        const app = (window as any).app;
        app.preferenceStore.preferences.set('pixelGridVisible', false);
        const config = app.activeFrame.renderConfig;
        config.setColorMap('gray');
        config.setScaling(0);
        config.setCustomScale(1, 2);
    });
    await expect.poll(() => pixel(page, 8, 8, true)).toBeCloseTo(6, 5);
    return carta;
}

async function checkImageAndProfile(page: Page, name: string) {
    for (const widget of [
        'spatial-profiler-0-content',
        'spatial-profiler-1-content',
    ]) {
        await page
            .getByTestId(widget)
            .getByTestId('region-dropdown')
            .selectOption('0');
    }
    await expect.poll(() => pixel(page, 8, 8, true)).toBeCloseTo(6, 5);
    await expect
        .poll(() => renderedPixelRgb(page, 8, 8))
        .toEqual([255, 255, 255, 255]);
    await expect
        .poll(() => renderedPixelRgb(page, 2, 8))
        .toEqual([0, 0, 0, 255]);
    await expect
        .poll(() =>
            page.evaluate(() => {
                const app = (window as any).app;
                const frame = app.activeFrame;
                const profile = app.spatialProfiles.get(
                    `${frame.frameInfo.fileId}-0`,
                );
                return profile?.x === 8 && profile?.y === 8
                    ? Array.from(profile.getProfile('x')?.values ?? [])
                    : [];
            }),
        )
        .toEqual(Array.from({ length: 16 }, (_, x) => (x === 2 ? 0 : 6)));
    await page.mouse.move(0, 0);
    await expect(page.locator('.image-ratio-popup')).toHaveCSS('opacity', '0');
    await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
        `${name}-viewer.png`,
    );
    await expect(
        page.locator('.spatial-profiler-widget .profile-plot').first(),
    ).toHaveScreenshot(`${name}-profile.png`);
}

test.describe('Backend Connection', () => {
    test.setTimeout(90_000);
    test.beforeEach(async ({ page }) => page.setDefaultTimeout(10_000));

    test('Retry restores the image, channel, region and profiler without reloading', async ({
        page,
    }) => {
        const fault = await connectionFault(page);
        await prepareImage(page);
        await page.getByTestId('rectangle-region-shortcut-button').click();
        const canvas = page
            .locator('.region-stage > .konvajs-content > canvas')
            .first();
        const box = (await canvas.boundingBox())!;
        await canvas.dragTo(canvas, {
            sourcePosition: { x: box.width * 0.35, y: box.height * 0.35 },
            targetPosition: { x: box.width * 0.65, y: box.height * 0.65 },
        });
        const regions = () =>
            page.evaluate(() =>
                (window as any).app.activeFrame.regionSet.regions
                    .filter((region: any) => region.regionId > 0)
                    .map((region: any) => ({
                        id: region.regionId,
                        points: region.controlPoints,
                        type: region.regionType,
                    })),
            );
        await expect.poll(regions).toHaveLength(1);
        const originalRegions = await regions();
        let navigations = 0;
        page.on('framenavigated', (frame) => {
            if (frame === page.mainFrame()) navigations++;
        });
        fault.disconnect();
        await expect(retryAlert(page)).toContainText('temporary images');
        await retry(page);
        await expect.poll(fault.resumes).toBe(1);
        await resumed(page);
        expect(navigations).toBe(0);
        await expect.poll(regions).toEqual(originalRegions);
        // Demand fresh channel data after resume instead of accepting cached pixels.
        await page.getByTestId('animator-next-button').click();
        await expect.poll(() => pixel(page, 8, 8, true)).toBeCloseTo(12, 5);
        await page.getByTestId('animator-previous-button').click();
        await checkImageAndProfile(page, 'resumed-session');
    });

    test('Retry clears interrupted generation and temporary maps and allows a new map', async ({
        page,
    }) => {
        const fault = await connectionFault(page);
        await open(page);
        const [temporary] = await generate(page, ['0']);
        await activate(page, 'cube.fits');
        fault.holdMoments(true);
        await clickGenerate(page);
        await expect.poll(fault.held).toBe(1);
        const progress = page.getByRole('dialog', {
            name: /Generating moments/,
        });
        await expect(progress).toBeVisible();
        fault.disconnect();
        await retry(page);
        await expect.poll(fault.resumes).toBe(1);
        await resumed(page);
        await expect(progress).toBeHidden();
        await expect
            .poll(() => getFrames(page))
            .toMatchObject([
                { filename: 'cube.fits', requesting: false, moments: [] },
            ]);
        expect(await getFrames(page)).toHaveLength(1);
        expect(
            (await getFrames(page)).some((frame) => frame.id === temporary.id),
        ).toBe(false);
        await expect(control(page, 'generate-button')).toBeEnabled();
        fault.holdMoments(false);
        const [map] = await generate(page, ['0']);
        await checkMap(page, map, '0');
        const carta = new PlaywrightDevPage(page);
        await carta.applyLayout(LayoutName.Default);
        await expect.poll(() => pixel(page, 8, 8, true)).toBeCloseTo(46.5, 3);
        await page.mouse.move(0, 0);
        await expect(page.locator('.image-ratio-popup')).toHaveCSS(
            'opacity',
            '0',
        );
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'retried-moment-viewer.png',
        );
        await expect(
            page.locator('.spatial-profiler-widget .profile-plot').first(),
        ).toHaveScreenshot('retried-moment-profile.png');
    });

    test('The question to reconnect stays when a waiting request fails, and the session works after it', async ({
        page,
    }) => {
        const fault = await connectionFault(page);
        const carta = await prepareImage(page);
        await page.getByTestId('rectangle-region-shortcut-button').click();
        const canvas = page
            .locator('.region-stage > .konvajs-content > canvas')
            .first();
        const box = (await canvas.boundingBox())!;
        // Around the center, without column 2, which has other values.
        await canvas.dragTo(canvas, {
            sourcePosition: { x: box.width * 0.5, y: box.height * 0.5 },
            targetPosition: { x: box.width * 0.6, y: box.height * 0.7 },
        });
        await carta.selectMenuItem('Widgets', 'Statistics Widget');
        const statistics = page.getByTestId('stats-0-content');
        await statistics.getByTestId('region-dropdown').selectOption('1');
        const mean = async () =>
            Number.parseFloat(
                await statistics
                    .getByTestId('statistics-table')
                    .locator('tbody tr')
                    .filter({ hasText: /^Mean/ })
                    .locator('td')
                    .nth(1)
                    .innerText(),
            );
        await expect.poll(mean).toBeGreaterThan(0);
        const meanOfChannel2 = await mean();

        // The new image never gets an answer from this connection.
        fault.holdOpenFile(true);
        // The File Browser stays open until the image is there, so do not wait for the end.
        const loading = carta.loadImage('iquv.fits', true).catch(() => {});
        await expect.poll(fault.held).toBe(1);
        await loading;
        fault.disconnect();
        const isLoading = () =>
            page.evaluate(() => (window as any).app.isFileLoading);
        await expect.poll(isLoading).toBe(false);
        await expect(retryAlert(page)).toHaveCount(1);
        await expect(retryAlert(page)).toContainText(
            'disconnected from the server',
        );
        expect(await getFrames(page)).toHaveLength(1);

        fault.holdOpenFile(false);
        await retry(page);
        await expect.poll(fault.resumes).toBe(1);
        await resumed(page);

        // The image did not open, so the File Browser is still there.
        await page
            .getByTestId('file-browser-dialog-header-close-button')
            .click();
        await expect(page.getByTestId('file-browser-dialog')).toBeHidden();

        // The channel and the region get new data. Channel 3 has twice the values of channel 2.
        await page.getByTestId('animator-next-button').click();
        await expect.poll(() => pixel(page, 8, 8, true)).toBeCloseTo(12, 5);
        await expect.poll(mean).toBeCloseTo(2 * meanOfChannel2, 6);
        await expect
            .poll(() => renderedPixelRgb(page, 8, 8))
            .toEqual([255, 255, 255, 255]);

        await carta.loadImage('iquv.fits', true);
        await expect
            .poll(async () =>
                (await getFrames(page)).map((frame) => frame.filename),
            )
            .toEqual(['cube.fits', 'iquv.fits']);
        await expect.poll(() => pixel(page, 8, 8, true)).toBeCloseTo(1.5, 5);
    });

    test('Statistics, histogram, spectral and line profiles come back after a reconnect', async ({
        page,
    }) => {
        const fault = await connectionFault(page);
        const carta = await prepareImage(page);
        const [box, line] = await page.evaluate(async () => {
            const { regionSet } = (window as any).app.activeFrame;
            const box = await regionSet.addRegionAsync(3, [
                { x: 10, y: 4 },
                { x: 4.5, y: 4.5 },
            ]);
            const line = await regionSet.addRegionAsync(1, [
                { x: 5, y: 8 },
                { x: 9, y: 8 },
            ]);
            regionSet.setFocusedRegion(box);
            return [box.regionId, line.regionId] as number[];
        });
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

        /** What the session has of the regions. The values of a channel z are 2^z (1 + y / 16). */
        const results = () =>
            page.evaluate(
                ({ box, line }) => {
                    const app = (window as any).app;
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
                    const rounded = (values: any) =>
                        Array.from(values ?? [], (v: any) =>
                            Number(v.toFixed(5)),
                        );
                    return {
                        statistics: [
                            statistics?.channel,
                            // CARTA.StatsType.Mean
                            statistics?.statistics.find(
                                (s: any) => s.statsType === 4,
                            )?.value,
                        ],
                        histogram: [
                            histogram?.channel,
                            histogram?.histogram.bins.reduce(
                                (a: number, b: number) => a + b,
                                0,
                            ),
                        ],
                        spectrum:
                            spectrum?.progress === 1
                                ? rounded(spectrum.values)
                                : null,
                        profile: rounded(profile?.values),
                    };
                },
                { box, line },
            );
        const expected = (channel: number) => ({
            // The rows 2 to 6, so the mean is that of row 4.
            statistics: [channel, 2 ** channel * 1.25],
            histogram: [channel, 25],
            spectrum: [1.25, 2.5, 5, 10, 20],
            profile: Array(5).fill(2 ** channel * 1.5),
        });
        await expect.poll(results).toEqual(expected(2));

        fault.disconnect();
        await expect(retryAlert(page)).toBeVisible();
        // Without the earlier results, only new ones can be shown.
        await page.evaluate(() => {
            const app = (window as any).app;
            app.regionStats.clear();
            app.regionHistograms.clear();
            app.spectralProfiles.clear();
            app.spatialProfiles.clear();
        });
        await retry(page);
        await expect.poll(fault.resumes).toBe(1);
        await resumed(page);
        await expect.poll(results).toEqual(expected(2));
        await page.getByTestId('animator-next-button').click();
        await expect.poll(results).toEqual(expected(3));
    });

    test('An unavailable server keeps Retry usable and recovers when the connection returns', async ({
        page,
    }) => {
        const fault = await connectionFault(page);
        await prepareImage(page);
        fault.block(true);
        fault.disconnect();
        await retry(page);
        await expect.poll(fault.attempts).toBe(2);
        await expect(retryAlert(page)).toContainText(
            'disconnected from the server',
        );
        await expect(
            retryAlert(page).getByRole('button', {
                name: 'Retry',
                exact: true,
            }),
        ).toBeEnabled();
        expect(fault.resumes()).toBe(0);
        expect(await getFrames(page)).toHaveLength(1);
        fault.block(false);
        await retry(page);
        await expect.poll(fault.resumes).toBe(1);
        await resumed(page);
        await page.getByTestId('animator-next-button').click();
        await expect.poll(() => pixel(page, 8, 8, true)).toBeCloseTo(12, 5);
        await page.getByTestId('animator-previous-button').click();
        await checkImageAndProfile(page, 'failed-retry-recovered');
    });
});

test('Starts, reloads and returns to the page without a permissions policy error', async ({
    page,
}) => {
    const violations: string[] = [];
    page.on('console', (message) => {
        if (/permissions policy violation/i.test(message.text()))
            violations.push(message.text());
    });
    const carta = new PlaywrightDevPage(page);
    const isConnected = () =>
        page.evaluate(
            () =>
                (window as any).app?.backendService?.connectionStatus === 2 &&
                (window as any).app.backendService.endToEndPing > 0,
        );
    await carta.goto();
    await page.reload();
    // The ping timer runs every 5 s.
    await expect.poll(isConnected, { timeout: 15_000 }).toBe(true);
    await page.goto('about:blank');
    await page.goBack();
    await expect.poll(isConnected, { timeout: 15_000 }).toBe(true);
    expect(violations).toEqual([]);
});
