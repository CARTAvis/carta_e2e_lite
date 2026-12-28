import { expect, test, type Page, type WebSocketRoute } from '../fixtures';
import {
    activate,
    checkMap,
    control,
    fixtureBrowserPath,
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
                // CARTA EventType: RESUME_SESSION=47, MOMENT_REQUEST=61.
                if (event === 47) resumes++;
                if (event === 61 && holdMoments) {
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
        await control(page, 'generate-button').click();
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

test.describe('Session restore', () => {
    test.setTimeout(90_000);
    test.beforeEach(async ({ page }) => page.setDefaultTimeout(10_000));

    const session = (page: Page) =>
        page.evaluate(() => {
            const app = (window as any).app;
            return {
                files: app.frames.map((f: any) => f.frameInfo.fileInfo.name),
                channel: app.activeFrame?.requiredChannel,
                colorMap: app.activeFrame?.renderConfig.colorMap,
                floatingWidgets: app.widgetsStore.floatingWidgets.map(
                    (widget: any) => widget.type,
                ),
                regions: (app.activeFrame?.regionSet.regions ?? [])
                    .filter((region: any) => region.regionId > 0)
                    .map((region: any) => ({
                        points: region.controlPoints.map((p: any) => [
                            p.x,
                            p.y,
                        ]),
                        type: region.regionType,
                    })),
            };
        });

    async function prepareSession(page: Page) {
        const carta = await prepareImage(page);
        await page.getByTestId('rectangle-region-shortcut-button').click();
        const canvas = page
            .locator('.region-stage > .konvajs-content > canvas')
            .first();
        const box = (await canvas.boundingBox())!;
        await canvas.dragTo(canvas, {
            sourcePosition: { x: box.width * 0.35, y: box.height * 0.35 },
            targetPosition: { x: box.width * 0.65, y: box.height * 0.65 },
        });
        await expect
            .poll(async () => (await session(page)).regions)
            .toHaveLength(1);
        // A widget that the default layout does not float.
        await page.locator('#SpectralProfilerButton').click();
        return carta;
    }

    test('Restores the image, channel, region, widgets and rendering after a reload', async ({
        page,
    }) => {
        await prepareSession(page);
        const before = await session(page);
        expect(before).toMatchObject({
            files: ['cube.fits'],
            channel: 2,
            colorMap: 'gray',
            floatingWidgets: ['spectral-profiler'],
        });

        await page.reload();
        await expect.poll(() => session(page)).toEqual(before);
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.isLoadingWorkspace),
            )
            .toBe(false);
        await expect(page.getByTestId('file-browser-dialog')).toBeHidden();
        await expect.poll(() => pixel(page, 8, 8, true)).toBeCloseTo(6, 5);
        await expect
            .poll(() => renderedPixelRgb(page, 8, 8))
            .toEqual([255, 255, 255, 255]);
        await expect
            .poll(() => renderedPixelRgb(page, 2, 8))
            .toEqual([0, 0, 0, 255]);

        // The backend has the image and the region too: new channel data arrives.
        await page.getByTestId('animator-next-button').click();
        await expect.poll(() => pixel(page, 8, 8, true)).toBeCloseTo(12, 5);

        // A full local storage must not prevent the tab from saving channel 3.
        await page.evaluate(() => {
            const setItem = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
                if (this === localStorage && key === 'autosavedSession') {
                    throw new DOMException('full', 'QuotaExceededError');
                }
                setItem.call(this, key, value);
            };
        });
        await page.reload();
        await expect
            .poll(() => session(page))
            .toEqual({ ...before, channel: 3 });
    });

    test('Opens the last session in a new tab, but not while another tab shows it', async ({
        page,
        context,
    }) => {
        await prepareSession(page);
        const before = await session(page);
        // Hide the tab, as when the user opens another one, so that the session is saved.
        await page.evaluate(() => {
            Object.defineProperty(document, 'visibilityState', {
                configurable: true,
                value: 'hidden',
            });
            document.dispatchEvent(new Event('visibilitychange'));
        });

        const second = await context.newPage();
        await second.goto('/');
        await expect(second.getByTestId('file-browser-dialog')).toBeVisible();
        expect((await session(second)).files).toEqual([]);
        await second.close();
        await page.close();

        // A file in the address opens instead of the last session.
        const named = await context.newPage();
        await named.goto(
            `/?file=${encodeURIComponent(`${fixtureBrowserPath}/cube.fits`)}`,
        );
        await expect
            .poll(() => session(named))
            .toMatchObject({ files: ['cube.fits'], channel: 0, regions: [] });
        // It is closed before it was saved, so the last session is still the first one.
        await named.evaluate(() => (window as any).app.sessionAutosave?.stop());
        await named.close();

        const third = await context.newPage();
        await third.goto('/');
        await expect.poll(() => session(third)).toEqual(before);
        await expect
            .poll(() => renderedPixelRgb(third, 8, 8))
            .toEqual([255, 255, 255, 255]);
    });

    test('Starts empty after the user closed the images', async ({
        page,
        context,
    }) => {
        await prepareSession(page);
        await page.reload();
        await expect
            .poll(async () => (await session(page)).files)
            .toEqual(['cube.fits']);
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.isLoadingWorkspace),
            )
            .toBe(false);
        await page.evaluate(() => (window as any).app.removeAllFrames());

        await page.reload();
        await expect(page.getByTestId('file-browser-dialog')).toBeVisible();
        expect((await session(page)).files).toEqual([]);
        await page.close();
        const second = await context.newPage();
        await second.goto('/');
        await expect(second.getByTestId('file-browser-dialog')).toBeVisible();
        expect((await session(second)).files).toEqual([]);
    });

    test('Asks before it tries a restore again that did not finish', async ({
        page,
    }) => {
        await prepareSession(page);
        const before = await session(page);
        // Leave the page while it restores the session, as a crash does.
        await page.reload();
        await page.waitForFunction(
            () => (window as any).app?.isLoadingWorkspace,
        );
        await page.reload();
        const question = page
            .getByRole('alertdialog')
            .filter({ hasText: 'was not restored completely' });
        await expect(question).toBeVisible();
        expect((await session(page)).files).toEqual([]);
        await question.getByRole('button', { name: 'OK', exact: true }).click();
        await expect.poll(() => session(page)).toEqual(before);
    });
});
