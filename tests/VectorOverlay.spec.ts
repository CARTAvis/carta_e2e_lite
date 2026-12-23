import { expect, test, type Page } from '../fixtures';
import { PlaywrightDevPage, waitForPaint } from '../utilities';

async function waitForVectorOverlay(page: Page) {
    await expect
        .poll(
            () =>
                page.evaluate(
                    () =>
                        (window as any).app.activeFrame.vectorOverlayStore
                            .progress,
                ),
            { timeout: 30000 },
        )
        .toBe(1);
}

async function vectorPixels(page: Page) {
    return page
        .locator('#vector-overlay-canvas')
        .evaluate((canvas: HTMLCanvasElement) => {
            const pixels = canvas
                .getContext('2d')!
                .getImageData(0, 0, canvas.width, canvas.height).data;
            let visible = 0;
            let white = 0;
            let colored = 0;
            for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i + 3] > 0) {
                    visible++;
                    if (
                        pixels[i] === 255 &&
                        pixels[i + 1] === 255 &&
                        pixels[i + 2] === 255
                    )
                        white++;
                    if (
                        pixels[i] !== pixels[i + 1] ||
                        pixels[i + 1] !== pixels[i + 2]
                    )
                        colored++;
                }
            }
            return { visible, white, colored };
        });
}

// Measures the vector canvas against the vector colour. The 2D canvas returns
// colour that is not premultiplied, so a pixel drawn with the right colour at
// any alpha reads back as that colour.
async function vectorCoverage(
    page: Page,
    color: { r: number; g: number; b: number },
) {
    return page
        .locator('#vector-overlay-canvas')
        .evaluate((canvas: HTMLCanvasElement, color) => {
            const { width, height } = canvas;
            const pixels = canvas
                .getContext('2d')!
                .getImageData(0, 0, width, height).data;
            let alphaSum = 0;
            let partial = 0;
            let colorError = 0;
            let gapRows = 0;
            for (let y = 0; y < height; y++) {
                let first = -1;
                let last = -1;
                for (let x = 0; x < width; x++) {
                    const i = 4 * (y * width + x);
                    const a = pixels[i + 3];
                    alphaSum += a / 255;
                    if (a > 0 && a < 255) partial++;
                    // Below alpha 64 the 8-bit premultiplied value rounds
                    // too coarsely to read the colour back.
                    if (a >= 64) {
                        colorError = Math.max(
                            colorError,
                            Math.abs(pixels[i] - color.r),
                            Math.abs(pixels[i + 1] - color.g),
                            Math.abs(pixels[i + 2] - color.b),
                        );
                    }
                    if (a === 255) {
                        if (first < 0) first = x;
                        last = x;
                    }
                }
                for (let x = first + 1; first >= 0 && x < last; x++) {
                    if (pixels[4 * (y * width + x) + 3] < 255) {
                        gapRows++;
                        break;
                    }
                }
            }
            return { alphaSum, partial, colorError, gapRows };
        }, color);
}

async function vectorVertices(page: Page) {
    return page.evaluate(() =>
        (window as any).app.activeFrame.vectorOverlayStore.tiles.reduce(
            (total: number, tile: { numVertices: number }) =>
                total + tile.numVertices,
            0,
        ),
    );
}

async function vectorPng(page: Page) {
    const dataUrl = await page
        .locator('#vector-overlay-canvas')
        .evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL('image/png'));
    return Buffer.from(dataUrl.split(',')[1], 'base64');
}

test.describe('Vector Overlay', () => {
    test('Configures every dialog control and renders the output canvas', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);

        await carta.goto();
        await carta.loadImage('iquv.fits');

        const viewer = page.getByTestId('viewer-div');
        const dialog = page.getByTestId('vector-dialog');
        const vectorCanvas = page.locator('#vector-overlay-canvas');

        const canvasBefore = await viewer.screenshot();

        await page.getByTestId('vector-dialog-button').click();
        await expect(dialog).toBeVisible();
        await expect(vectorCanvas).toBeVisible();
        const overlayBefore = await vectorCanvas.screenshot();

        // Data source and configuration controls.
        await dialog
            .getByTestId('vector-field-data-source-dropdown')
            .selectOption({ label: '0: iquv.fits' });

        await dialog
            .getByTestId('vector-field-angular-source-dropdown')
            .selectOption({ label: 'Current image' });
        await dialog
            .getByTestId('vector-field-intensity-source-dropdown')
            .selectOption({ label: 'Current image' });
        await dialog
            .getByTestId('vector-field-angular-source-dropdown')
            .selectOption({ label: 'Computed PA' });
        await dialog
            .getByTestId('vector-field-intensity-source-dropdown')
            .selectOption({ label: 'Computed PI' });
        await dialog
            .getByTestId('vector-field-averaging-width-input')
            .fill('4');
        await dialog
            .getByTestId('vector-field-averaging-width-input')
            .press('Enter');
        await dialog.getByLabel('Absolute').click({ force: true });
        await dialog.getByLabel('Fractional').click({ force: true });
        await dialog
            .getByTestId('vector-field-threshold-toggle')
            .click({ force: true });
        await dialog
            .getByTestId('vector-field-threshold-option-dropdown')
            .selectOption({ label: 'Stokes I' });
        await dialog.getByTestId('vector-field-threshold-input').fill('0.5');
        await dialog.getByTestId('vector-field-threshold-input').press('Enter');
        await dialog
            .getByTestId('vector-field-debiasing-toggle')
            .click({ force: true });
        await dialog
            .getByTestId('vector-field-stokes-q-error-input')
            .fill('0.1');
        await dialog
            .getByTestId('vector-field-stokes-q-error-input')
            .press('Enter');
        await dialog
            .getByTestId('vector-field-stokes-u-error-input')
            .fill('0.2');
        await dialog
            .getByTestId('vector-field-stokes-u-error-input')
            .press('Enter');

        await expect(
            dialog.getByTestId('vector-field-averaging-width-input'),
        ).toHaveValue('4');
        await expect(dialog.getByLabel('Fractional')).toBeChecked();
        await expect(
            dialog.getByTestId('vector-field-threshold-toggle'),
        ).toBeChecked();
        await expect(
            dialog.getByTestId('vector-field-threshold-option-dropdown'),
        ).toHaveValue('1');
        await expect(
            dialog.getByTestId('vector-field-debiasing-toggle'),
        ).toBeChecked();
        await expect(
            dialog.getByTestId('vector-field-apply-button'),
        ).toBeEnabled();

        // Styling controls, including both constant-color and color-mapped modes.
        await dialog.getByTestId('vector-field-styling-tab').click();
        await dialog.getByTestId('vector-field-line-input').fill('2');
        await dialog.locator('.parameter-intensity input').nth(0).fill('0.1');
        await dialog
            .locator('.parameter-intensity input')
            .nth(0)
            .press('Enter');
        await dialog.locator('.parameter-intensity input').nth(1).fill('10');
        await dialog
            .locator('.parameter-intensity input')
            .nth(1)
            .press('Enter');
        await dialog.locator('.parameter-length input').first().fill('1');
        await dialog.locator('.parameter-length input').first().press('Enter');
        await dialog
            .getByTestId('vector-field-line-length-max-input')
            .fill('12');
        await dialog
            .getByTestId('vector-field-line-length-max-input')
            .press('Enter');
        await dialog
            .getByTestId('vector-field-rotation-offset-input')
            .fill('45');
        await dialog
            .getByTestId('vector-field-rotation-offset-input')
            .press('Enter');

        await dialog
            .getByTestId('vector-field-color-mode-dropdown')
            .selectOption('0');
        const colorButton = dialog
            .locator('.vector-overlay-style-panel .color-swatch-button')
            .first();
        await colorButton.click();
        await page.locator('.color-picker-popup [title]').first().click();
        await page.keyboard.press('Escape');

        await dialog
            .getByTestId('vector-field-color-mode-dropdown')
            .selectOption('1');
        await dialog.getByTestId('colormap-dropdown').click();
        await page
            .locator('.colormap-select-popover')
            .getByRole('menuitem')
            .filter({ has: page.locator('.colormap-block') })
            .nth(1)
            .click();
        await dialog
            .getByTestId('vector-field-invert-colormap-toggle')
            .click({ force: true });
        await dialog.getByRole('spinbutton', { name: 'Bias' }).fill('0.2');
        await dialog.getByRole('spinbutton', { name: 'Contrast' }).fill('1.5');

        await dialog.getByTestId('vector-field-configuration-tab').click();
        await dialog.getByTestId('vector-field-apply-button').click();
        await waitForVectorOverlay(page);

        expect(await vectorVertices(page)).toBeGreaterThan(0);
        await expect
            .poll(() => vectorPixels(page).then((pixels) => pixels.visible))
            .toBeGreaterThan(0);
        expect(
            await page.evaluate(() => {
                const config = (window as any).app.activeFrame
                    .vectorOverlayConfig;
                return {
                    pixelAveraging: config.pixelAveraging,
                    isFractionalIntensity: config.isFractionalIntensity,
                    isThresholdEnabled: config.isThresholdEnabled,
                    threshold: config.threshold,
                    isDebiasing: config.isDebiasing,
                    qError: config.qError,
                    uError: config.uError,
                    thickness: config.thickness,
                    lengthMin: config.lengthMin,
                    lengthMax: config.lengthMax,
                    rotationOffset: config.rotationOffset,
                    isColormapEnabled: config.isColormapEnabled,
                    isColormapInverted: config.isColormapInverted,
                    colormapBias: config.colormapBias,
                    colormapContrast: config.colormapContrast,
                };
            }),
        ).toEqual({
            pixelAveraging: 4,
            isFractionalIntensity: true,
            isThresholdEnabled: true,
            threshold: 0.5,
            isDebiasing: true,
            qError: 0.1,
            uError: 0.2,
            thickness: 2,
            lengthMin: 1,
            lengthMax: 12,
            rotationOffset: 45,
            isColormapEnabled: true,
            isColormapInverted: true,
            colormapBias: 0.2,
            colormapContrast: 1.5,
        });

        const renderedCanvas = await viewer.screenshot();
        expect(renderedCanvas).not.toEqual(canvasBefore);
        expect(await vectorCanvas.screenshot()).not.toEqual(overlayBefore);

        // Exercise angle-only output and the Apply guard for both sources being None.
        await dialog
            .getByTestId('vector-field-intensity-source-dropdown')
            .selectOption({
                label: 'None',
            });
        await dialog.getByTestId('vector-field-apply-button').click();
        await waitForVectorOverlay(page);

        expect(await vectorVertices(page)).toBeGreaterThan(0);
        await expect
            .poll(() => vectorPixels(page).then((pixels) => pixels.visible))
            .toBeGreaterThan(0);

        await dialog
            .getByTestId('vector-field-angular-source-dropdown')
            .selectOption({
                label: 'None',
            });
        await expect(
            dialog.getByTestId('vector-field-apply-button'),
        ).toBeDisabled();
        await dialog
            .getByTestId('vector-field-intensity-source-dropdown')
            .selectOption({ label: 'Computed PI' });
        await dialog.getByTestId('vector-field-apply-button').click();
        await waitForVectorOverlay(page);

        expect(await vectorVertices(page)).toBeGreaterThan(0);
        await expect
            .poll(() => vectorPixels(page).then((pixels) => pixels.visible))
            .toBeGreaterThan(0);

        await dialog.getByTestId('vector-field-clear-button').click();
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.activeFrame.vectorOverlayStore.tiles
                            .length,
                ),
            )
            .toBe(0);
        await expect(
            dialog.getByTestId('vector-field-clear-button'),
        ).toBeDisabled();
        await expect
            .poll(() => vectorPixels(page).then((pixels) => pixels.visible))
            .toBe(0);
    });

    test('Threshold rejects vectors and recovers with white rendered pixels', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('iquv.fits');

        const dialog = page.getByTestId('vector-dialog');
        await page.getByTestId('vector-dialog-button').click();
        await dialog.getByTestId('vector-field-styling-tab').click();
        await dialog
            .getByTestId('vector-field-color-mode-dropdown')
            .selectOption('0');
        await dialog
            .locator('.vector-overlay-style-panel .color-swatch-button')
            .first()
            .click();
        await page.getByTitle('#FFFFFF').click();
        await page.keyboard.press('Escape');
        await dialog.getByTestId('vector-field-configuration-tab').click();

        await dialog.getByTestId('vector-field-apply-button').click();
        await waitForVectorOverlay(page);
        expect(await vectorVertices(page)).toBeGreaterThan(0);
        await expect
            .poll(() => vectorPixels(page).then((pixels) => pixels.white))
            .toBeGreaterThan(0);
        expect(await vectorPng(page)).toMatchSnapshot(
            'vector-overlay-white.png',
        );
        const thinPixels = await vectorPixels(page);
        const whiteCanvas = await vectorPng(page);

        await dialog
            .getByTestId('vector-field-threshold-toggle')
            .click({ force: true });
        await dialog
            .getByTestId('vector-field-threshold-option-dropdown')
            .selectOption({ label: 'Stokes I' });
        await dialog
            .getByTestId('vector-field-threshold-input')
            .fill('1000000');
        await dialog.getByTestId('vector-field-threshold-input').press('Enter');
        await dialog.getByTestId('vector-field-apply-button').click();
        await waitForVectorOverlay(page);
        await expect
            .poll(() => vectorPixels(page).then((pixels) => pixels.visible))
            .toBe(0);
        expect(await vectorVertices(page)).toBe(0);
        expect(await vectorPng(page)).toMatchSnapshot(
            'vector-overlay-empty.png',
        );

        await dialog
            .getByTestId('vector-field-threshold-toggle')
            .click({ force: true });
        await dialog.getByTestId('vector-field-apply-button').click();
        await waitForVectorOverlay(page);
        await expect
            .poll(() => vectorPixels(page).then((pixels) => pixels.white))
            .toBeGreaterThan(0);
        expect(await vectorPng(page)).toMatchSnapshot(
            'vector-overlay-white.png',
        );

        await dialog.getByTestId('vector-field-styling-tab').click();
        await dialog.getByTestId('vector-field-line-input').fill('4');
        await dialog.getByTestId('vector-field-line-input').press('Enter');
        await expect
            .poll(() => vectorPixels(page).then((pixels) => pixels.visible))
            .toBeGreaterThan(thinPixels.visible);
        const thickCanvas = await vectorPng(page);
        expect(thickCanvas).not.toEqual(whiteCanvas);

        await dialog
            .getByTestId('vector-field-rotation-offset-input')
            .fill('45');
        await dialog
            .getByTestId('vector-field-rotation-offset-input')
            .press('Enter');
        await expect.poll(() => vectorPng(page)).not.toEqual(thickCanvas);

        await dialog
            .getByTestId('vector-field-color-mode-dropdown')
            .selectOption('1');
        // Colored vectors appear first in the default colormap; capture them
        // so the comparison below waits for the tab10 colors to replace them.
        await expect
            .poll(() => vectorPixels(page).then((pixels) => pixels.colored))
            .toBeGreaterThan(0);
        const defaultColormapCanvas = await vectorPng(page);
        await dialog.getByTestId('colormap-dropdown').click();
        await page.getByRole('menuitem', { name: 'tab10' }).click();
        await expect
            .poll(() => vectorPng(page))
            .not.toEqual(defaultColormapCanvas);
        expect(await vectorPng(page)).toMatchSnapshot(
            'vector-overlay-mapped.png',
        );

        await page.getByTestId('vector-dialog-header-close-button').click();
        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Image List Widget',
        ]);
        const layerList = page.locator('.layer-list-widget').last();
        const visibility = layerList.getByRole('button', {
            name: 'V',
            exact: true,
        });
        await expect(visibility).toBeVisible();
        await visibility.click();
        await expect
            .poll(() => vectorPixels(page).then((pixels) => pixels.visible))
            .toBe(0);
        expect(await vectorVertices(page)).toBeGreaterThan(0);
        await visibility.click();
        await expect
            .poll(() => vectorPixels(page).then((pixels) => pixels.colored))
            .toBeGreaterThan(0);
    });
    test('Vector edges fade into the background at the set size', async ({
        page,
    }) => {
        // Issue CARTAvis/carta-frontend#3143. Each vector is a rectangle of
        // its set width and length, with an antialiased edge about one CSS
        // pixel wide. Its alpha therefore adds up to its set area, and a pixel
        // at the edge keeps the vector colour as it fades.
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('iquv.fits');

        const dialog = page.getByTestId('vector-dialog');
        await page.getByTestId('vector-dialog-button').click();
        // 16 x 16 pixels averaged in 4 x 4 cells: 16 vectors, at least
        // 100 screen pixels apart, so that 20-pixel vectors never overlap.
        await dialog
            .getByTestId('vector-field-averaging-width-input')
            .fill('4');
        await dialog
            .getByTestId('vector-field-averaging-width-input')
            .press('Enter');
        await dialog.getByTestId('vector-field-styling-tab').click();
        await dialog.getByTestId('vector-field-line-input').fill('4');
        await dialog.getByTestId('vector-field-line-input').press('Enter');
        await dialog
            .getByTestId('vector-field-color-mode-dropdown')
            .selectOption('0');
        await dialog
            .locator('.vector-overlay-style-panel .color-swatch-button')
            .first()
            .click();
        // Blueprint ORANGE3. Every channel is between 0 and 255, so a faded
        // pixel that is too bright or too dark shows in each of them.
        const orange = { r: 0xc8, g: 0x76, b: 0x19 };
        await page.getByTitle('#C87619').click();
        await page.keyboard.press('Escape');
        await dialog.locator('.parameter-length input').first().fill('20');
        await dialog.locator('.parameter-length input').first().press('Enter');
        await dialog
            .getByTestId('vector-field-line-length-max-input')
            .fill('20');
        await dialog
            .getByTestId('vector-field-line-length-max-input')
            .press('Enter');
        await dialog.getByTestId('vector-field-configuration-tab').click();
        // Intensity blocks: squares of the set length, along the image axes.
        await dialog
            .getByTestId('vector-field-angular-source-dropdown')
            .selectOption({ label: 'None' });
        await dialog.getByTestId('vector-field-apply-button').click();
        await waitForVectorOverlay(page);

        const count = await vectorVertices(page);
        const pixelRatio: number = await page.evaluate(
            () => (window as any).app.pixelRatio,
        );
        expect(count).toBe(16);
        // A wrong size is F = pixelRatio wider and longer: 21 x 21 instead of
        // 20 x 20 at pixel ratio 1, 10% more. Sampling a smooth edge at pixel
        // centres and rounding alpha to 8 bits stay well within 2%.
        const blockArea = count * (20 * pixelRatio) ** 2;
        await expect
            .poll(async () =>
                Math.abs(
                    (await vectorCoverage(page, orange)).alphaSum / blockArea -
                        1,
                ),
            )
            .toBeLessThan(0.02);
        const blocks = await vectorCoverage(page, orange);
        expect(blocks.partial).toBeGreaterThan(0);
        // An 8-bit premultiplied colour at alpha 64 reads back within about
        // 2 of the colour; 6 leaves room for rounding in the canvas copies.
        expect(blocks.colorError).toBeLessThanOrEqual(6);

        // Lines: 4 pixels thick and 20 pixels long, at the data angles. A
        // wrong size is 5 x 21 instead of 4 x 20, 31% more.
        await dialog
            .getByTestId('vector-field-angular-source-dropdown')
            .selectOption({ label: 'Computed PA' });
        await dialog
            .getByTestId('vector-field-intensity-source-dropdown')
            .selectOption({ label: 'None' });
        await dialog.getByTestId('vector-field-apply-button').click();
        await waitForVectorOverlay(page);
        expect(await vectorVertices(page)).toBe(16);
        const lineArea = count * 4 * 20 * pixelRatio ** 2;
        const expectLineOpacity = (opacity: number) =>
            expect
                .poll(async () =>
                    Math.abs(
                        (await vectorCoverage(page, orange)).alphaSum /
                            (opacity * lineArea) -
                            1,
                    ),
                )
                .toBeLessThan(0.02);
        await expectLineOpacity(1);
        const lines = await vectorCoverage(page, orange);
        expect(lines.partial).toBeGreaterThan(0);
        expect(lines.colorError).toBeLessThanOrEqual(6);

        // The style dialog hides the alpha control, but the config accepts
        // RGBA colors from scripts and saved workspaces.
        const setOpacity = (a: number) =>
            page.evaluate(
                (color) => {
                    const frame = (window as any).app.activeFrame;
                    frame.vectorOverlayConfig.setColor(color);
                },
                { ...orange, a },
            );
        await setOpacity(0.5);
        await expectLineOpacity(0.5);
        expect(
            (await vectorCoverage(page, orange)).colorError,
        ).toBeLessThanOrEqual(6);
        await setOpacity(0);
        await expect
            .poll(async () => (await vectorPixels(page)).visible)
            .toBe(0);
        expect(await vectorVertices(page)).toBe(count);

        // Saved workspaces can also omit alpha, which defaults to opaque.
        await page.evaluate((color) => {
            const config = (window as any).app.activeFrame.vectorOverlayConfig;
            config.applyConfig({ ...config.toConfig(), color });
        }, orange);
        await expectLineOpacity(1);

        // Lines narrower than the feather width (0.5 px) still integrate to
        // their set area, and zero thickness draws nothing.
        await dialog.getByTestId('vector-field-styling-tab').click();
        await dialog.getByTestId('vector-field-line-input').fill('0.5');
        await dialog.getByTestId('vector-field-line-input').press('Enter');
        const thinLineArea = count * 0.5 * 20 * pixelRatio ** 2;
        await expect
            .poll(async () =>
                Math.abs(
                    (await vectorCoverage(page, orange)).alphaSum /
                        thinLineArea -
                        1,
                ),
            )
            .toBeLessThan(0.02);
        expect(
            (await vectorCoverage(page, orange)).colorError,
        ).toBeLessThanOrEqual(6);

        await page.evaluate(() => {
            (window as any).app.activeFrame.vectorOverlayConfig.setThickness(0);
        });
        await expect
            .poll(async () => (await vectorPixels(page)).visible)
            .toBe(0);
        expect(await vectorVertices(page)).toBe(count);

        await dialog.getByTestId('vector-field-configuration-tab').click();

        // Blocks larger than the space between them overlap, and their union
        // is a rectangle. Where the fading edge of one block lies over another
        // block, the result stays solid: no row of the union has a gap
        // between its solid pixels.
        await dialog
            .getByTestId('vector-field-angular-source-dropdown')
            .selectOption({ label: 'None' });
        await dialog
            .getByTestId('vector-field-intensity-source-dropdown')
            .selectOption({ label: 'Computed PI' });
        await dialog.getByTestId('vector-field-apply-button').click();
        await waitForVectorOverlay(page);
        await dialog.getByTestId('vector-field-styling-tab').click();
        await dialog
            .getByTestId('vector-field-line-length-max-input')
            .fill('400');
        await dialog
            .getByTestId('vector-field-line-length-max-input')
            .press('Enter');
        await dialog.locator('.parameter-length input').first().fill('400');
        await dialog.locator('.parameter-length input').first().press('Enter');
        // 16 blocks of 400 x 400 pixels, more than 100 pixels apart, cover
        // more than 500 x 500 pixels.
        await expect
            .poll(async () => (await vectorCoverage(page, orange)).alphaSum)
            .toBeGreaterThan(500 * 500 * pixelRatio ** 2);
        const overlapping = await vectorCoverage(page, orange);
        expect(overlapping.gapRows).toBe(0);
        expect(overlapping.colorError).toBeLessThanOrEqual(6);
    });

    for (const deviceScaleFactor of [0.75, 1, 1.5, 2]) {
        test.describe(`device scale ${deviceScaleFactor}`, () => {
            test.use({ deviceScaleFactor });

            test('Subpixel blocks keep their area during a half-pixel pan', async ({
                page,
            }) => {
                const carta = new PlaywrightDevPage(page);
                await carta.goto();
                await carta.loadImage('iquv.fits');
                await page.getByTestId('vector-dialog-button').click();
                const dialog = page.getByTestId('vector-dialog');
                const averaging = dialog.getByTestId(
                    'vector-field-averaging-width-input',
                );
                await averaging.fill('4');
                await averaging.press('Enter');
                await dialog
                    .getByTestId('vector-field-angular-source-dropdown')
                    .selectOption({ label: 'None' });
                await dialog.getByTestId('vector-field-apply-button').click();
                await waitForVectorOverlay(page);
                expect(await vectorVertices(page)).toBe(16);

                const white = { r: 255, g: 255, b: 255 };
                await page.evaluate((color) => {
                    const frame = (window as any).app.activeFrame;
                    frame.vectorOverlayConfig.setColor(color);
                    frame.vectorOverlayConfig.setLengthRange(0.5, 0.5);
                    frame.setZoom(24);
                }, white);

                // Integer zoom puts every block at the same device-pixel alignment.
                const expectedArea = 16 * (0.5 * deviceScaleFactor) ** 2;
                // Each block touches at most 2 × 2 samples (3 × 3 at the higher scales).
                // Each sample can round by half an 8-bit alpha step.
                const tolerance =
                    (16 * (deviceScaleFactor <= 1 ? 4 : 9) * 0.5) / 255;
                for (const offset of [0, 0.5]) {
                    await page.evaluate((offset) => {
                        (window as any).app.activeFrame.setCenter(
                            7.5 + offset / 24,
                            7.5 + offset / 24,
                        );
                    }, offset);
                    await waitForPaint(page);
                    const { alphaSum } = await vectorCoverage(page, white);
                    expect(
                        Math.abs(alphaSum - expectedArea),
                    ).toBeLessThanOrEqual(tolerance);
                }
            });
        });
    }

    test('Data source dropdown lists images as index: filename and switches active image', async ({
        page,
    }, testInfo) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('iquv.fits');
        await carta.loadImage('cube.fits', true);

        const dialog = page.getByTestId('vector-dialog');
        await page.getByTestId('vector-dialog-button').click();
        await expect(dialog).toBeVisible();

        const dataSource = dialog
            .locator('.bp6-form-group')
            .filter({ hasText: 'Data source' })
            .getByRole('combobox');
        await expect(dataSource).toBeVisible();
        await expect(dataSource).toHaveAttribute(
            'data-testid',
            'vector-field-data-source-dropdown',
        );
        await expect(dataSource.locator('option')).toHaveText([
            '0: iquv.fits',
            '1: cube.fits',
        ]);
        await expect(dataSource.locator('option:checked')).toHaveText(
            '1: cube.fits',
        );

        await dataSource.selectOption({ label: '0: iquv.fits' });
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.activeFrame?.filename),
            )
            .toBe('iquv.fits');
        await expect(dataSource.locator('option:checked')).toHaveText(
            '0: iquv.fits',
        );

        await testInfo.attach('vector-data-source-dropdown', {
            body: await dialog.screenshot(),
            contentType: 'image/png',
        });
    });
});
