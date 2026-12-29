import { expect, test, type Locator, type Page } from '../fixtures';
import {
    filterFiles,
    fixtureBrowserPath,
    getFrames,
    LayoutName,
    PlaywrightDevPage,
    renderedPixelRgb,
} from '../utilities';

// test_data/create-blending.mjs masks (1 inside, 0 outside):
//   red: x < 8, green: y < 8, blue: 4 <= x < 12, extra: y >= 12.
const files = ['blend-red.fits', 'blend-green.fits', 'blend-blue.fits'];
const samples = {
    redGreen: [2, 2], // red + green
    redOnly: [2, 10], // red
    redBlue: [6, 10], // red + blue
    all: [6, 2], // red + green + blue
    greenBlue: [10, 2], // green + blue
    none: [14, 10], // no layer
    extraOnly: [14, 14], // only blend-extra
} as const;
type Sample = keyof typeof samples;

const browser = (page: Page) => page.getByTestId('file-browser-dialog');

async function rgbAt(page: Page, sample: Sample) {
    const [x, y] = samples[sample];
    return (await renderedPixelRgb(page, x, y)).slice(0, 3);
}

async function expectRgb(page: Page, sample: Sample, rgb: number[]) {
    await expect
        .poll(() => rgbAt(page, sample), { timeout: 10_000 })
        .toEqual(rgb);
}

async function loadBlend(page: Page, names: string[], button: string) {
    const dialog = browser(page);
    await dialog.locator('.edit-path-button').click();
    const directory = dialog.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(fixtureBrowserPath);
    await directory.press('Enter');
    await filterFiles(dialog, 'blend-');
    for (const [index, name] of names.entries())
        await dialog
            .locator('.filename-cell .cell-text')
            .getByText(name, { exact: true })
            .click(index ? { modifiers: ['ControlOrMeta'] } : {});
    await dialog.getByRole('button', { name: button, exact: true }).click();
    await expect(dialog).toBeHidden();
}

// The image-ratio popup shows briefly after the viewer is resized.
async function settleViewer(page: Page) {
    await page.mouse.move(0, 0);
    await expect
        .poll(() =>
            page
                .getByTestId('viewer-div')
                .locator('.image-ratio-popup')
                .evaluateAll((nodes) =>
                    nodes.every((n) => getComputedStyle(n).opacity === '0'),
                ),
        )
        .toBe(true);
}

async function blendState(page: Page) {
    return page.evaluate(() => {
        const image = (window as any).app.activeImage;
        const store = image?.store;
        return {
            isBlending: image?.type === 1 || !!store?.selectedFrames,
            base: store?.baseFrame?.filename,
            layers: store?.selectedFrames?.map((f: any) => f.filename) ?? [],
            alpha: store?.alpha ? Array.from(store.alpha) : [],
            colormaps: store?.frames?.map((f: any) => f.renderConfig.colorMap),
        };
    });
}

const config = (page: Page) => page.locator('.color-blending-config');

// Image List rows include the blend itself, so look rows up by name.
async function imageListButton(list: Locator, name: string, button: string) {
    const cells = list.locator(
        '[data-testid^="image-list-"][data-testid$="-image-name"]',
    );
    const ids = await cells.evaluateAll((nodes) =>
        nodes.map((node) => [
            node.getAttribute('data-testid'),
            node.textContent,
        ]),
    );
    const match = ids.find(([, text]) => text?.trim() === name);
    if (!match) throw new Error(`No Image List row for ${name}`);
    const index = match[0]!.split('-')[2];
    if (button === 'raster')
        return list
            .locator(`.bp6-table-cell-row-${index}`)
            .getByRole('button', { name: 'R', exact: true });
    return list.getByTestId(`image-list-${index}-${button}`);
}

async function openRenderConfig(page: Page) {
    const tab = page.getByText('Render Configuration', { exact: true }).first();
    await tab.click();
    await expect(config(page)).toBeVisible();
}

test.describe('Color Blending', () => {
    test.setTimeout(90_000);

    test('Load with RGB blending renders each mask in its primary color', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto(LayoutName.Default);
        await loadBlend(page, files, 'Load with RGB blending');

        await expect
            .poll(() => getFrames(page).then((f) => f.map((x) => x.filename)))
            .toEqual(files);
        // Every frame is spatially matched to the first one for blending.
        const frames = await getFrames(page);
        expect(frames.slice(1).map((f) => f.matching)).toEqual([
            frames[0].id,
            frames[0].id,
        ]);
        await expect
            .poll(() => blendState(page))
            .toMatchObject({
                isBlending: true,
                base: files[0],
                layers: files.slice(1),
                alpha: [1, 1, 1],
                colormaps: ['Red', 'Green', 'Blue'],
            });

        await expectRgb(page, 'redGreen', [255, 255, 0]);
        await expectRgb(page, 'redOnly', [255, 0, 0]);
        await expectRgb(page, 'redBlue', [255, 0, 255]);
        await expectRgb(page, 'all', [255, 255, 255]);
        await expectRgb(page, 'greenBlue', [0, 255, 255]);
        await expectRgb(page, 'none', [0, 0, 0]);

        await openRenderConfig(page);
        await expect(config(page).locator('.layer-config')).toHaveCount(3);
        await expect(config(page).locator('.image-text')).toHaveText(files[0]);
        await expect(
            config(page).locator('select.image-column, .image-column select'),
        ).toHaveCount(2);
        await settleViewer(page);
        await expect(page.locator('#raster-canvas').first()).toHaveScreenshot(
            'rgb-blend-raster.png',
        );

        // The CMY set recolors the same layers.
        await config(page)
            .getByRole('button', { name: /Apply color set/ })
            .click();
        await page.getByRole('menuitem', { name: 'CMY' }).click();
        await expect
            .poll(() => blendState(page))
            .toMatchObject({
                colormaps: ['Magenta', 'Yellow', 'Cyan'],
            });
        // Magenta (255,0,255) + yellow (255,255,0) saturate to white; cyan alone.
        await expectRgb(page, 'redGreen', [255, 255, 255]);
        await expectRgb(page, 'redOnly', [255, 0, 255]);
        await expectRgb(page, 'greenBlue', [255, 255, 255]);
        await expectRgb(page, 'none', [0, 0, 0]);
    });

    test('Layers can be added, faded, reassigned and removed', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto(LayoutName.Default);
        await loadBlend(
            page,
            [...files, 'blend-extra.fits'].slice(0, 2),
            'Load with RGB blending',
        );
        // Two layers take the first and last colors of the RGB set.
        await expect
            .poll(() => blendState(page))
            .toMatchObject({
                base: files[0],
                layers: [files[1]],
                colormaps: ['Red', 'Blue'],
            });
        await expectRgb(page, 'redGreen', [255, 0, 255]);
        await expectRgb(page, 'greenBlue', [0, 0, 255]);

        // Append and match the blue mask, then add it as a layer.
        await carta.loadImage('blend-blue.fits', true);
        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Image List Widget',
        ]);
        const imageList = page.locator('.layer-list-widget').last();
        await (
            await imageListButton(imageList, 'blend-blue.fits', 'matching-xy')
        ).click();
        await expect
            .poll(() => getFrames(page).then((f) => f[2].matching))
            .not.toBeNull();
        await imageList
            .getByText('Color Blending', { exact: false })
            .first()
            .click();
        await openRenderConfig(page);
        const addLayer = config(page).getByRole('button', {
            name: /Add layer/,
        });
        await expect(addLayer).toBeEnabled();
        await addLayer.click();
        await page.getByRole('menuitem', { name: 'blend-blue.fits' }).click();
        await expect(config(page).locator('.layer-config')).toHaveCount(3);
        await expect(addLayer).toBeDisabled();
        await expect
            .poll(() => blendState(page))
            .toMatchObject({
                layers: [files[1], files[2]],
            });
        // A new layer keeps the image's own colormap; give it Blue.
        await config(page)
            .getByRole('button', { name: /Apply color set/ })
            .click();
        await page.getByRole('menuitem', { name: 'RGB' }).click();
        await expectRgb(page, 'all', [255, 255, 255]);
        await expectRgb(page, 'greenBlue', [0, 255, 255]);

        // Alpha 0 removes the green contribution; 0.5 halves it.
        const alpha = config(page).locator('.alpha-input input');
        await expect(alpha).toHaveCount(3);
        await alpha.nth(1).fill('0');
        await alpha.nth(1).press('Enter');
        await expect
            .poll(() => blendState(page))
            .toMatchObject({
                alpha: [1, 0, 1],
            });
        await expectRgb(page, 'redGreen', [255, 0, 0]);
        await expectRgb(page, 'greenBlue', [0, 0, 255]);
        await alpha.nth(1).fill('0.5');
        await alpha.nth(1).press('Enter');
        await expect
            .poll(async () => (await rgbAt(page, 'greenBlue'))[1])
            .toBeGreaterThan(100);
        expect((await rgbAt(page, 'greenBlue'))[1]).toBeLessThan(155);
        // Out-of-range alpha is rejected and the previous value is kept.
        await alpha.nth(1).fill('3');
        await alpha.nth(1).press('Enter');
        await expect
            .poll(() => blendState(page))
            .toMatchObject({
                alpha: [1, 0.5, 1],
            });
        await alpha.nth(1).fill('1');
        await alpha.nth(1).press('Enter');
        await expect
            .poll(() => blendState(page))
            .toMatchObject({
                alpha: [1, 1, 1],
            });
        await expectRgb(page, 'greenBlue', [0, 255, 255]);

        // Reassign layer 3 to the extra mask once it is matched.
        await carta.loadImage('blend-extra.fits', true);
        await expect(
            imageList.getByText('blend-extra.fits', { exact: true }),
        ).toBeVisible();
        await (
            await imageListButton(imageList, 'blend-extra.fits', 'matching-xy')
        ).click();
        await expect
            .poll(() => getFrames(page).then((f) => f[3]?.matching))
            .not.toBeNull();
        await imageList
            .getByText('Color Blending', { exact: false })
            .first()
            .click();
        await openRenderConfig(page);
        const layerSelect = config(page).locator('.layer-config select').nth(1);
        await layerSelect.selectOption({ label: 'blend-extra.fits' });
        await expect
            .poll(() => blendState(page))
            .toMatchObject({
                layers: [files[1], 'blend-extra.fits'],
            });
        // The reassigned layer keeps its own colormap (inferno's bright end)
        // until a color set is applied again.
        await expectRgb(page, 'extraOnly', [252, 254, 164]);
        await config(page)
            .getByRole('button', { name: /Apply color set/ })
            .click();
        await page.getByRole('menuitem', { name: 'RGB' }).click();
        await expectRgb(page, 'extraOnly', [0, 0, 255]);
        await expectRgb(page, 'greenBlue', [0, 255, 0]);

        // Remove layer 2 (green); the extra layer remains.
        await config(page)
            .locator('.layer-config')
            .nth(1)
            .locator('[data-icon="small-cross"]')
            .click();
        await expect(config(page).locator('.layer-config')).toHaveCount(2);
        await expect
            .poll(() => blendState(page))
            .toMatchObject({
                layers: ['blend-extra.fits'],
            });
        await expectRgb(page, 'redGreen', [255, 0, 0]);
        await settleViewer(page);
        await expect(page.locator('#raster-canvas').first()).toHaveScreenshot(
            'blend-after-layer-edits.png',
            // The anti-aliasing of text differs a little between machines.
            { maxDiffPixels: 5 },
        );

        // Hiding the blended raster in the Image List clears the canvas.
        const blendRow = imageList
            .locator('[data-testid^="image-list-"][data-testid$="-image-name"]')
            .filter({ hasText: /Color Blending/ });
        await expect(blendRow).toHaveCount(1);
        const rasterToggle = await imageListButton(
            imageList,
            'Color Blending 1',
            'raster',
        );
        await expect(rasterToggle).toHaveCount(1);
        await rasterToggle.click();
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.activeImage.store.isRasterVisible,
                ),
            )
            .toBe(false);
        // The blended raster view is unmounted while hidden.
        await expect(page.locator('#raster-canvas')).toHaveCount(0);
        await rasterToggle.click();
        await expectRgb(page, 'redGreen', [255, 0, 0]);
    });

    test('A pixel without a value adds no color, and has the NaN color only if no layer has a value', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto(LayoutName.Default);
        await loadBlend(page, files, 'Load with RGB blending');
        await expectRgb(page, 'all', [255, 255, 255]);
        await expectRgb(page, 'none', [0, 0, 0]);

        // The pixels with the value 0 have no value now.
        await page.evaluate(async () => {
            const { app } = window as any;
            for (const frame of app.frames)
                await app.applyMasks(frame, [
                    { stokes: 0, min: 0.5, isInsideHidden: false },
                ]);
        });
        const NAN = [0x13, 0x7c, 0xbd];
        await expectRgb(page, 'none', NAN);
        await expectRgb(page, 'all', [255, 255, 255]);
        await expectRgb(page, 'redGreen', [255, 255, 0]);
        await expectRgb(page, 'redOnly', [255, 0, 0]);
        await expectRgb(page, 'greenBlue', [0, 255, 255]);

        // The NaN color does not depend on the alpha of a layer, and a layer with the alpha 0 does not count.
        const setAlpha = (layer: number, alpha: number) =>
            page.evaluate(
                ([layer, alpha]) =>
                    (window as any).app.activeImage.store.setAlpha(
                        layer,
                        alpha,
                    ),
                [layer, alpha],
            );
        await setAlpha(0, 0.5);
        await expect
            .poll(async () => (await rgbAt(page, 'redOnly'))[0])
            .toBeLessThan(135);
        expect((await rgbAt(page, 'redOnly')).slice(1)).toEqual([0, 0]);
        await expectRgb(page, 'none', NAN);
        await setAlpha(0, 0);
        await expectRgb(page, 'redOnly', NAN);
        await expectRgb(page, 'greenBlue', [0, 255, 255]);

        // One image alone has the NaN color, as before.
        await page.evaluate(() => {
            const { app } = window as any;
            app.updateActiveImageByFrame(app.frames[0]);
        });
        await expectRgb(page, 'redOnly', [255, 0, 0]);
        await expectRgb(page, 'greenBlue', NAN);
    });

    test('File menu creates a blend from matched images and needs an image', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto(LayoutName.Default);
        await page
            .getByTestId('file-browser-dialog-header-close-button')
            .or(browser(page).getByRole('button', { name: 'Close' }).first())
            .first()
            .click();
        await expect(browser(page)).toBeHidden();
        await carta.openMenu('File');
        await expect(
            page.getByRole('menuitem', { name: 'Multi-Color Blending' }),
        ).toHaveClass(/disabled/);
        // Open Image is enabled in the same menu.
        await page
            .getByRole('menuitem', { name: 'Open Image' })
            .first()
            .click();
        await expect(browser(page)).toBeVisible();
        await loadBlend(page, files, 'Load selected');
        await expect.poll(() => getFrames(page)).toHaveLength(3);
        // Without spatial matching only the base frame is available.
        await carta.selectMenuItem('File', 'Multi-Color Blending');
        await expect
            .poll(() => blendState(page))
            .toMatchObject({
                isBlending: true,
                layers: [],
            });
        await openRenderConfig(page);
        await expect(
            config(page).getByRole('button', { name: /Add layer/ }),
        ).toBeDisabled();

        // Four selected files load with the Rainbow set (multi-color).
        await carta.selectMenuItem('File', 'Open Image');
        await loadBlend(
            page,
            [...files, 'blend-extra.fits'],
            'Load with multi-color blending',
        );
        await expect
            .poll(() => blendState(page))
            .toMatchObject({
                base: files[0],
                layers: [files[1], files[2], 'blend-extra.fits'],
            });
        // The Rainbow set gives every layer a different color.
        const layerColors = await page.evaluate(() =>
            (window as any).app.activeImage.store.frames.map((f: any) =>
                f.renderConfig.colorMap === 'custom'
                    ? f.renderConfig.customColormapHexEnd
                    : f.renderConfig.colorMap,
            ),
        );
        expect(layerColors).toHaveLength(4);
        expect(new Set(layerColors).size).toBe(4);
        await expect
            .poll(async () => (await rgbAt(page, 'none')).every((v) => v === 0))
            .toBe(true);
        await expect
            .poll(async () => (await rgbAt(page, 'redOnly')).some((v) => v > 0))
            .toBe(true);
    });

    test('Data source dropdowns can switch from a blend to its base image', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto(LayoutName.Default);
        await loadBlend(page, files, 'Load with RGB blending');
        await expect
            .poll(() => blendState(page))
            .toMatchObject({ base: files[0] });

        const active = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                return app.activeImage?.store?.selectedFrames
                    ? 'blend'
                    : app.activeFrame?.filename;
            });
        const baseId = await page.evaluate(() =>
            String((window as any).app.activeImage.store.baseFrame.id),
        );

        for (const [button, dropdown] of [
            ['contour-dialog-button', 'contour-data-source-dropdown'],
            ['vector-dialog-button', 'vector-field-data-source-dropdown'],
        ]) {
            await page.evaluate(() => {
                const app = (window as any).app;
                // The Contour dialog keeps its own source: make it the base image first.
                app.updateActiveImageByFrame(app.frames[0]);
                const blend = app.imageViewConfigStore.colorBlendingImages[0];
                app.setActiveImageById(1, blend.id);
            });
            await expect.poll(active).toBe('blend');

            await page.getByTestId(button).click();
            const source = page.getByTestId(dropdown);
            await expect(source.locator('option:checked')).toHaveText(
                `0: ${files[0]}`,
            );
            // A native select reports no change when its selected option is picked
            // again, so the base image must not be the selected option. selectOption()
            // sends a change event anyway, so check the value too.
            await expect(source).not.toHaveValue(baseId);
            await source.selectOption(baseId);
            await expect.poll(active).toBe(files[0]);
            await expect(source).toHaveValue(baseId);
            await page.keyboard.press('Escape');
            await expect(source).toBeHidden();
        }
    });
});

test.describe('A color blending in the channel map', () => {
    test.setTimeout(90_000);
    const app = (page: Page, code: string) =>
        page.evaluate(
            (code) =>
                new Function('app', `return ${code}`)((window as any).app),
            code,
        );
    /** The red, green and blue in the middle of each panel, as fractions of the full color */
    const panels = (page: Page): Promise<number[][]> =>
        page.evaluate(() => {
            const { channelMapStore: map } = (window as any).app;
            const canvas = document.querySelector(
                '#raster-canvas',
            ) as HTMLCanvasElement;
            const context = canvas.getContext('2d')!;
            return map.channelArray.map((_: number, i: number) => {
                const x = ((i % map.numColumns) + 0.5) / map.numColumns;
                const y = (Math.floor(i / map.numColumns) + 0.5) / map.numRows;
                const [r, g, b] = context.getImageData(
                    Math.round(x * canvas.width),
                    Math.round(y * canvas.height),
                    1,
                    1,
                ).data;
                return [r, g, b].map((v) => Math.round((v / 255) * 20) / 20);
            });
        });
    /** What create-map-layers.mjs says for each channel of map-base.fits. The scale goes from 0 to 10. */
    const BASE = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6];
    const WIDE = [0, 0.4, 0.4, 0.8, 0.8, 0];
    const FLAT = 0.5;

    async function openBlending(page: Page) {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        for (const [i, file] of [
            'map-base.fits',
            'map-wide.fits',
            'map-flat.fits',
        ].entries())
            await carta.loadImage(file, i > 0);
        await page.evaluate(async () => {
            const { app } = window as any;
            app.preferenceStore.preferences.set('pixelGridVisible', false);
            for (const frame of app.frames.slice(1))
                await app.setSpatialMatchingEnabled(frame, true);
            app.setSpectralMatchingEnabled(app.frames[1], true);
            app.frames.forEach((frame: any, i: number) => {
                const { renderConfig } = frame;
                renderConfig.setColorMap(['Red', 'Green', 'Blue'][i]);
                renderConfig.setScaling(0);
                renderConfig.setCustomScale(0, 10);
            });
            app.imageViewConfigStore.createColorBlending();
            app.channelMapStore.setNumColumns(3);
            app.channelMapStore.setNumRows(2);
        });
        await page.getByTestId('image-view-header-channel-map-button').click();
        return carta;
    }

    test('Each panel has all layers: the nearest channel of a matched one, and the one of any other', async ({
        page,
    }) => {
        await openBlending(page);
        const expectPanels = (
            channels: number[],
            { wide = true, flat = 1 } = {},
        ) =>
            expect
                .poll(() => panels(page))
                .toEqual(
                    channels.map((channel) => [
                        BASE[channel],
                        wide ? WIDE[channel] : 0,
                        FLAT * flat,
                    ]),
                );
        await expectPanels([0, 1, 2, 3, 4, 5]);
        await expect(page.getByTestId('viewer-cursor-info-bar')).toHaveCount(0);
        await page.mouse.move(0, 0);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'blended-channel-map.png',
        );

        // Hidden layers go from all panels, and come back.
        const wide = 'app.frames[1].renderConfig';
        await app(page, `${wide}.setVisible(false)`);
        await expectPanels([0, 1, 2, 3, 4, 5], { wide: false });
        await app(page, `${wide}.setVisible(true)`);
        await expectPanels([0, 1, 2, 3, 4, 5]);
        await app(page, 'app.activeImage.store.setAlpha(2, 0.5)');
        await expect
            .poll(async () => (await panels(page)).map(([, , b]) => b))
            .toEqual(BASE.map(() => 0.25));
        await app(page, 'app.activeImage.store.setAlpha(2, 1)');

        // Another start channel, every second channel, and the last page
        await app(page, 'app.channelMapStore.setNumRows(1)');
        await expectPanels([0, 1, 2]);
        await app(page, 'app.channelMapStore.setStartChannel(4)');
        await expectPanels([4, 5]);
        await app(page, 'app.channelMapStore.setStartChannel(1)');
        await app(page, 'app.channelMapStore.setChannelStep(2)');
        await expectPanels([1, 3, 5]);

        // Not matched any more, the layer shows its own channel in all panels.
        await app(page, 'app.setSpectralMatchingEnabled(app.frames[1], false)');
        await app(page, 'app.frames[1].setChannels(1, 0, false)');
        await expect
            .poll(async () => (await panels(page)).map(([, g]) => g))
            .toEqual([0.8, 0.8, 0.8]);
    });

    test('A layer without a value in a channel adds no color to its panel', async ({
        page,
    }) => {
        await openBlending(page);
        await expect
            .poll(async () => (await panels(page)).map(([r]) => r))
            .toEqual(BASE);
        // The base has no value in the first three channels, and the flat image none at all.
        await page.evaluate(async () => {
            const { app } = window as any;
            for (const [frame, min] of [
                [app.frames[0], 3.5],
                [app.frames[2], 6],
            ])
                await app.applyMasks(frame, [
                    { stokes: 0, min, isInsideHidden: false },
                ]);
        });
        // The wide cube is not in the first panel, so that one has the NaN color.
        await expect
            .poll(() => panels(page))
            .toEqual([
                [0.05, 0.5, 0.75],
                ...[1, 2, 3, 4, 5].map((channel) => [
                    channel > 2 ? BASE[channel] : 0,
                    WIDE[channel],
                    0,
                ]),
            ]);
    });

    test('The map of one image and the normal view are right after a blending, and none waits for tiles', async ({
        page,
    }) => {
        await openBlending(page);
        const reds = async () => (await panels(page)).map(([r]) => r);
        await expect.poll(reds).toEqual(BASE);
        const remaining = () => app(page, 'app.tileService.remainingTiles');
        await expect.poll(remaining).toBe(0);

        await app(
            page,
            'app.setActiveImage(app.imageViewConfigStore.imageList[0])',
        );
        await expect
            .poll(() => panels(page))
            .toEqual(BASE.map((red) => [red, 0, 0]));
        await app(
            page,
            'app.setActiveImage(app.imageViewConfigStore.imageList.at(-1))',
        );
        await expect
            .poll(async () => (await panels(page)).map(([, g]) => g))
            .toEqual(WIDE);

        await app(page, 'app.frames[0].setChannels(3, 0, true)');
        await page.getByTestId('image-view-header-channel-map-button').click();
        await app(
            page,
            '(app.channelMapStore.setNumColumns(1), app.channelMapStore.setNumRows(1), app.imageViewConfigStore.setMultiPanelEnabled(false))',
        );
        await expect
            .poll(async () => (await panels(page))[0])
            .toEqual([BASE[3], WIDE[3], FLAT]);
        await expect.poll(remaining).toBe(0);
    });
});
