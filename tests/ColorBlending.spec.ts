import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '../fixtures';
import {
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
    const filter = dialog.getByPlaceholder(
        'Filter by filename with fuzzy search',
    );
    await filter.fill('blend-');
    await filter.press('Enter');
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

    test('A blend whose raster was hidden while too large exports once the view fits', async ({
        page,
    }) => {
        // CARTAvis/carta-frontend#3109: only a raster redraw cleared the
        // too-large state, so a hidden raster kept the export failing.
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto(LayoutName.Default);
        await loadBlend(page, files, 'Load with RGB blending');
        await expectRgb(page, 'redGreen', [255, 255, 0]);

        const view = await page.evaluate(() => {
            const app = (window as any).app;
            const gl = document.createElement('canvas').getContext('webgl2')!;
            const maxRenderbufferSize = gl.getParameter(
                gl.MAX_RENDERBUFFER_SIZE,
            ) as number;
            // Release the probe, next to CARTA's own WebGL contexts
            gl.getExtension('WEBGL_lose_context')?.loseContext();
            return {
                width: app.fullViewWidth as number,
                height: app.fullViewHeight as number,
                maxRenderbufferSize,
            };
        });
        const setViewSize = (width: number, height: number) =>
            page.evaluate(
                ([w, h]) => (window as any).app.setImageViewDimensions(w, h),
                [width, height],
            );
        const exportError = () =>
            page.evaluate(() => {
                try {
                    (window as any).app.getImageDataUrl('white');
                    return null;
                } catch (error) {
                    return (error as Error).message;
                }
            });
        const tooLargeMessage =
            'The image view is too large for the browser to draw the image. Make the image view smaller.';

        await setViewSize(view.maxRenderbufferSize + 1000, 300);
        await expect(
            page.locator('.bp6-toast').filter({ hasText: tooLargeMessage }),
        ).toBeVisible();
        expect(await exportError()).toBe(tooLargeMessage);

        await page.evaluate(() =>
            (window as any).app.activeImage.store.toggleRasterVisible(),
        );
        await expect(page.locator('#raster-canvas')).toHaveCount(0);
        await setViewSize(view.width, view.height);

        // The layers that are left export, at the requested resolution
        expect(await exportError()).toBeNull();
        const [download] = await Promise.all([
            page.waitForEvent('download', { timeout: 30_000 }),
            page.evaluate(() => (window as any).app.exportImage(2)),
        ]);
        const png = await readFile(await download.path());
        // The width and height in the PNG header
        expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([
            Math.floor(view.width * 2),
            Math.floor(view.height * 2),
        ]);

        // The raster draws again when it is shown
        await page.evaluate(() =>
            (window as any).app.activeImage.store.toggleRasterVisible(),
        );
        await expectRgb(page, 'redGreen', [255, 255, 0]);
        expect(await exportError()).toBeNull();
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
});
