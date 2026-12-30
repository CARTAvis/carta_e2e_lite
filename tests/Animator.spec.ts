import { expect, test, type Page } from '../fixtures';
import {
    activate,
    fixtureBrowserPath,
    LayoutName,
    PlaywrightDevPage,
    pixel,
    renderedPixelRgb,
} from '../utilities';

const cube = 'HD163296_13CO_2-1_subimage.fits';
const polarCube = 'IRCp10216_sci.spw0.cube.IQUV.manual.pbcor.subimage.fits';

const currentChannel = (page: Page) =>
    page.evaluate(() => (window as any).app.activeFrame.channel as number);

async function expectChannel(page: Page, channel: number) {
    await expect.poll(() => currentChannel(page)).toBe(channel);
    await expect(
        page.getByTestId('animator-slider').getByRole('slider'),
    ).toHaveText(String(channel));
}

async function playUntil(
    page: Page,
    hasAdvanced: (channel: number) => boolean,
) {
    const play = page.getByTestId('animator-play-stop-button');
    await play.click();
    try {
        await expect
            .poll(async () => hasAdvanced(await currentChannel(page)), {
                timeout: 10_000,
            })
            .toBe(true);
    } finally {
        await play.click();
    }
    await expect
        .poll(() =>
            page.evaluate(
                () => (window as any).app.animatorStore.isAnimationActive,
            ),
        )
        .toBe(false);
}

async function rasterPixels(page: Page) {
    const box = await page.getByTestId('viewer-div').boundingBox();
    expect(box).not.toBeNull();
    return page.screenshot({
        clip: {
            x: box!.x + box!.width * 0.3,
            y: box!.y + box!.height * 0.2,
            width: box!.width * 0.35,
            height: box!.height * 0.2,
        },
    });
}

async function expectRasterChange(page: Page, previous: Buffer) {
    await expect
        .poll(async () => !(await rasterPixels(page)).equals(previous), {
            timeout: 10_000,
        })
        .toBe(true);
    return rasterPixels(page);
}

async function screenshotViewer(page: Page, name: string) {
    const viewer = page.getByTestId('viewer-div');
    await expect(viewer.locator('.image-ratio-popup')).toHaveCSS(
        'opacity',
        '0',
    );
    await expect(viewer).toHaveScreenshot(name, { maxDiffPixels: 2500 });
}

test.describe('Animator', () => {
    test('Channel change updates viewer and spatial/spectral profiles', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage(cube);
        await carta.applyLayout(LayoutName.CubeView);

        await page.getByTestId('point-region-shortcut-button').click();
        const imageCanvas = page.locator(
            '.region-stage > .konvajs-content > canvas',
        );
        const canvasBounds = await imageCanvas.boundingBox();
        expect(canvasBounds).not.toBeNull();
        await imageCanvas.click({
            position: {
                x: canvasBounds!.width / 2,
                y: canvasBounds!.height / 2,
            },
        });
        for (const profiler of [
            'spatial-profiler-0-content',
            'spatial-profiler-1-content',
        ]) {
            await page
                .getByTestId(profiler)
                .getByTestId('region-dropdown')
                .selectOption('1');
        }

        const plot = page.locator(
            '.split-pane-pane > .line-plot-component > .annotation-stage > .konvajs-content > canvas',
        );
        const xInfo = page.getByTestId('x-profiler-info').locator('pre');
        const yInfo = page.getByTestId('y-profiler-info').locator('pre');
        const spectralInfo = page
            .getByTestId('spectral-profiler-info-0')
            .locator('pre');
        const frequency = page.getByTestId('viewer-cursor-info-bar');

        await expectChannel(page, 0);
        await expect(xInfo).toContainText('Data:');
        await expect(yInfo).toContainText('Data:');
        await expect(spectralInfo).toContainText('Data:');
        const firstProfile = await spectralInfo.textContent();
        await page.mouse.move(0, 0);
        await screenshotViewer(page, 'Animator_ChannelChange_1.png');
        await expect(plot).toHaveScreenshot(
            'Animator_ChannelChange_1_SpectralProfiler.png',
            { maxDiffPixels: 500 },
        );

        await page.getByTestId('animator-last-button').click();
        await expectChannel(page, 109);
        await expect(frequency).toContainText('Frequency (LSRK):');
        await expect(spectralInfo).toContainText('Data:');
        await expect
            .poll(() => spectralInfo.textContent())
            .not.toBe(firstProfile);
        await page.mouse.move(0, 0);
        await screenshotViewer(page, 'Animator_ChannelChange_2.png');
        await expect(plot).toHaveScreenshot(
            'Animator_ChannelChange_2_SpectralProfiler.png',
            { maxDiffPixels: 500 },
        );

        await page.getByTestId('animator-first-button').click();
        await expectChannel(page, 0);
        await expect(spectralInfo).toHaveText(firstProfile!);
    });

    test('Image and stokes change updates the rendered plane', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.setTestPreferences();
        await carta.loadImage(cube);
        await carta.loadImage(polarCube, true);
        await page.getByTestId('animator-0-header-title').click();
        await page
            .getByTestId('image-view-header-multipanel-view-switch')
            .click();

        const animator = page.getByTestId('animator-0-content');
        await page.getByText('0', { exact: true }).first().click();
        await expect(animator).toContainText(cube);
        await expect(page.getByTestId('animator-slider-info')).toContainText(
            'LSRK 220.4009 GHz',
        );
        await screenshotViewer(
            page,
            'Animator_ImageAndStokesChange_HD163296_13CO_2-1_subimage.png',
        );

        await page.getByText('1', { exact: true }).click();
        await expect(animator).toContainText(polarCube);
        await expect(page.getByTestId('animator-slider-info')).toContainText(
            /LSRK\s+\d+\.\d+ GHz/,
        );
        let raster = await rasterPixels(page);
        await screenshotViewer(
            page,
            'Animator_ImageAndStokesChange_IQUV_subimage.png',
        );

        const polarization = page.getByTestId('animator-polarization-slider');
        for (const plane of [
            'Stokes Q',
            'Stokes U',
            'Stokes V',
            'Ptotal',
            'Plinear',
            'Pangle',
        ]) {
            await polarization.getByText(plane, { exact: true }).click();
            await expect(polarization.getByRole('slider')).toHaveText(plane);
            await expect(
                page.getByTestId('viewer-cursor-info-bar'),
            ).toContainText(`Polarization: ${plane}`);
            raster = await expectRasterChange(page, raster);
            await screenshotViewer(
                page,
                `Animator_ImageAndStokesChange_IQUV_subimage_${plane.replace(' ', '')}.png`,
            );
        }
    });

    test('Playback controls move through channels and stop cleanly', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage(cube);
        await carta.applyLayout(LayoutName.CubeView);

        const control = page.getByTestId('animator-control-input');
        const mode = page
            .getByTestId('animator-0-content')
            .getByRole('combobox');
        await expectChannel(page, 0);
        await page.getByTestId('animator-next-button').click();
        await expectChannel(page, 1);
        await page.getByTestId('animator-previous-button').click();
        await expectChannel(page, 0);
        await page.getByTestId('animator-last-button').click();
        await expectChannel(page, 109);
        await page.getByTestId('animator-first-button').click();
        await expectChannel(page, 0);
        await screenshotViewer(page, 'Animator_AnimationPlay2.png');

        await page
            .getByTestId('animator-control-input-increment-button')
            .click();
        await expect(control).toHaveValue('6');
        await page
            .getByTestId('animator-control-input-decrement-button')
            .click();
        await expect(control).toHaveValue('5');
        await control.fill('0');
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.animatorStore.frameRate,
                ),
            )
            .toBe(5);
        await control.fill('5');
        await playUntil(page, (channel) => channel > 0);
        await expect(page.getByTestId('viewer-cursor-info-bar')).toContainText(
            'Frequency (LSRK):',
        );

        await mode.selectOption('Step');
        await control.fill('3');
        await page.getByTestId('animator-first-button').click();
        await playUntil(page, (channel) => channel >= 3);
        expect((await currentChannel(page)) % 3).toBe(0);

        await mode.selectOption('Frame rate');
        await page.getByTestId('animator-last-button').click();
        await page.getByTestId('animator-playback-mode-button').click();
        await page.getByRole('menuitem', { name: 'Play backwards' }).click();
        await playUntil(page, (channel) => channel < 109);

        await page.getByTestId('animator-playback-mode-button').click();
        await page.getByRole('menuitem', { name: 'Bouncing' }).click();
        await page.getByTestId('animator-last-button').click();
        await playUntil(page, (channel) => channel < 109);

        await page.getByTestId('animator-playback-mode-button').click();
        await page.getByRole('menuitem', { name: 'Blink' }).click();
        await page.getByTestId('animator-first-button').click();
        await playUntil(page, (channel) => channel === 109);
        await page.getByTestId('animator-first-button').click();
        await expectChannel(page, 0);
    });

    test('Time series navigation loads the expected image data', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        const epochs = [
            { file: 'J0423-0120_2015-05-24.fits', value: 0.9235039 },
            { file: 'J0423-0120_2020-03-17.fits', value: 1.8255513 },
            { file: 'J0423-0120_2024-08-13.fits', value: 3.5052781 },
        ];
        await carta.goto();

        const browser = page.getByTestId('file-browser-dialog');
        await browser.locator('.edit-path-button').click();
        const directory = browser.getByPlaceholder(
            'Input directory path with respect to the top level folder',
        );
        await directory.fill(`${fixtureBrowserPath}/time_series`);
        await directory.press('Enter');
        await browser.getByText(epochs[2].file, { exact: true }).click();
        const loadSeries = browser.getByTestId(
            'file-browser-load-as-time-series-button',
        );
        await expect(loadSeries).toBeHidden();
        for (const epoch of epochs.slice(0, 2)) {
            await browser
                .getByText(epoch.file, { exact: true })
                .click({ modifiers: ['ControlOrMeta'] });
        }
        await expect(loadSeries).toBeEnabled();
        await browser
            .getByTestId('file-browser-load-as-time-series-button')
            .click();
        await expect(browser).toBeHidden();
        await expect(
            page.getByTestId('animator-time-series-mode'),
        ).toBeChecked();
        await page.evaluate(() =>
            (window as any).app.imageViewConfigStore.setMultiPanelEnabled(
                false,
            ),
        );

        const series = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                return {
                    files: app.timeSeriesStore.elements.map(
                        (element: any) => element.frame.filename,
                    ),
                    dates: app.timeSeriesStore.elements.map((element: any) =>
                        element.isoUtc.slice(0, 10),
                    ),
                    index: app.timeSeriesStore.currentIndex,
                    matched: app.frames.map(
                        (frame: any) =>
                            frame.spatialReference?.filename ?? null,
                    ),
                };
            });
        await expect.poll(series).toMatchObject({
            files: epochs.map((epoch) => epoch.file),
            dates: ['2015-05-24', '2020-03-17', '2024-08-13'],
            index: 0,
            matched: [null, epochs[2].file, epochs[2].file],
        });
        await expect(
            page.getByTestId('animator-time-series-slider'),
        ).toBeVisible();
        // Normalize the spatial reference after checking load-order matching,
        // so the existing reviewed viewer/profile baselines remain applicable.
        await page.evaluate(async () => {
            const app = (window as any).app;
            await app.setSpatialReference(app.activeFrame);
            app.activeFrame.fitZoom();
        });
        const plot = page
            .locator('.spatial-profiler-widget .profile-plot')
            .first();
        for (const [index, epoch] of epochs.entries()) {
            await expect
                .poll(() =>
                    page.evaluate(
                        () => (window as any).app.timeSeriesStore.currentIndex,
                    ),
                )
                .toBe(index);
            await expect(
                page.getByTestId('image-view-header-title'),
            ).toContainText(epoch.file);
            await pixel(page, 150, 150);
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            (window as any).app.activeFrame.cursorValue?.value,
                    ),
                )
                .toBeCloseTo(epoch.value, 5);
            await expect(page.getByTestId('x-profiler-info')).toContainText(
                'Data:',
            );
            await page.mouse.move(0, 0);
            await screenshotViewer(page, `Animator_TimeSeries_${index}.png`);
            await expect(plot).toHaveScreenshot(
                `Animator_TimeSeries_Profile_${index}.png`,
                { maxDiffPixelRatio: 0.02 },
            );
            if (index < epochs.length - 1) {
                await page.getByTestId('animator-next-button').click();
            }
        }
        await page.getByTestId('animator-first-button').click();
        await expect.poll(series).toMatchObject({ index: 0 });
        await page.getByTestId('animator-last-button').click();
        await expect.poll(series).toMatchObject({ index: 2 });
        await page.getByTestId('animator-first-button').click();
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            epochs[0].file,
        );
    });

    test('Spectral matching follows animator channel navigation', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.loadImage('matching-cube.fits', true);
        await page.evaluate(() =>
            (window as any).app.imageViewConfigStore.setMultiPanelEnabled(
                false,
            ),
        );
        await carta.applyLayout(LayoutName.Default);

        const imageList = page
            .locator('[data-testid^="layer-list-"][data-testid$="-content"]')
            .filter({ has: page.locator('.layer-list-widget') })
            .last();
        const matching = imageList.getByTestId('image-list-0-matching-z');
        const imageListTab = page.getByTestId('layer-list-0-header-title');
        const animatorTab = page.getByTestId('animator-0-header-title');
        const channels = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                return {
                    active: app.activeFrame?.filename,
                    reference: app.frames[0].channel,
                    target: app.frames[1].channel,
                    matched: app.frames[1].spectralReference?.filename ?? null,
                };
            });

        if ((await channels()).matched) {
            await matching.click();
        }
        await activate(page, 'cube.fits');
        await animatorTab.click();
        await page.getByTestId('animator-last-button').click();
        await expect.poll(channels).toEqual({
            active: 'cube.fits',
            reference: 4,
            target: 0,
            matched: null,
        });

        await imageListTab.click();
        await matching.click();
        await expect.poll(channels).toMatchObject({
            reference: 4,
            target: 2,
            matched: 'cube.fits',
        });
        await animatorTab.click();
        await page.getByTestId('animator-previous-button').click();
        await expect.poll(channels).toMatchObject({ reference: 3, target: 1 });
        await page.getByTestId('animator-next-button').click();
        await expect.poll(channels).toMatchObject({ reference: 4, target: 2 });

        await imageListTab.click();
        await activate(page, 'matching-cube.fits');
        await page.evaluate(() => {
            const target = (window as any).app.frames[1];
            target.setCursorPosition({ x: 8, y: 6 });
            target.updateCursorRegion({ x: 8, y: 6 });
        });
        await expect(page.getByTestId('viewer-cursor-info-bar')).toContainText(
            'Value:  1.1e+1 K',
        );
        await page.mouse.move(0, 0);
        await expect(
            page.getByTestId('viewer-div').locator('#raster-canvas').first(),
        ).toHaveScreenshot('Animator_SpectralMatching_Viewer.png');
        await page.locator('#SpectralProfilerButton').click();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.widgetsStore.spectralProfileWidgets
                        .get('spectral-profiler-0')
                        ?.plotData?.data[0]?.map((point: any) => point.y),
                ),
            )
            .toEqual([2.75, 5.5, 11, 22, 44]);
        await expect(
            profiler.locator('.annotation-stage canvas'),
        ).toHaveScreenshot('Animator_SpectralMatching_Profile.png');

        await matching.click();
        await activate(page, 'cube.fits');
        await animatorTab.click();
        await page.getByTestId('animator-previous-button').click();
        await expect.poll(channels).toMatchObject({
            reference: 3,
            target: 2,
            matched: null,
        });
    });
});

test('The step buttons are off during playback', async ({ page }) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage(cube);
    await carta.applyLayout(LayoutName.CubeView);
    const buttons = ['first', 'previous', 'next', 'last'].map((name) =>
        page.getByTestId(`animator-${name}-button`),
    );
    const play = page.getByTestId('animator-play-stop-button');
    for (const button of buttons) await expect(button).toBeEnabled();
    await play.click();
    await expect.poll(() => currentChannel(page)).toBeGreaterThan(0);
    for (const button of buttons) await expect(button).toBeDisabled();
    await play.click();
    for (const button of buttons) await expect(button).toBeEnabled();
    for (const [button, channel] of [
        [0, 0],
        [2, 1],
        [3, 109],
        [1, 108],
    ]) {
        await buttons[button].click();
        await expectChannel(page, channel);
    }
});

test('Closing a playing cube ignores its delayed tile and paints the next cube', async ({
    page,
}) => {
    let hold = false;
    let release: (() => void) | undefined;
    await page.routeWebSocket(
        (url) => url.hostname === 'localhost',
        (ws) => {
            const server = ws.connectToServer();
            server.onMessage((message) => {
                if (
                    hold &&
                    Buffer.isBuffer(message) &&
                    message.length >= 8 &&
                    message.readUInt16LE(0) === 32
                ) {
                    release ??= () => ws.send(message);
                    return;
                }
                ws.send(message);
            });
        },
    );
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    await pixel(page, 8, 8, true);
    await page.getByTestId('animator-0-header-title').click();
    hold = true;
    await page.getByTestId('animator-play-stop-button').click();
    await expect.poll(() => !!release).toBe(true);
    await page.evaluate(async () => {
        await (window as any).app.closeCurrentFile(false);
    });
    await expect
        .poll(() => page.evaluate(() => (window as any).app.frames.length))
        .toBe(0);
    hold = false;
    release!();
    await carta.loadImage('matching-cube.fits');
    await page.evaluate(() => {
        const app = (window as any).app;
        app.preferenceStore.preferences.set('pixelGridVisible', false);
        const config = app.activeFrame.renderConfig;
        config.setColorMap('gray');
        config.setScaling(0);
        config.setCustomScale(0, 3);
    });
    expect(await pixel(page, 8, 8, true)).toBeCloseTo(3, 5);
    await expect
        .poll(() => renderedPixelRgb(page, 8, 8))
        .toEqual([255, 255, 255, 255]);
    await expect
        .poll(() => renderedPixelRgb(page, 2, 8))
        .toEqual([0, 0, 0, 255]);
    expect(
        await page.evaluate(() => {
            const app = (window as any).app;
            return [
                app.animatorStore.isAnimationActive,
                app.activeFrame.channel,
                app.frames.length,
            ];
        }),
    ).toEqual([false, 0, 1]);
});
