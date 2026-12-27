import { expect, test, type Page } from '../fixtures';
import {
    PlaywrightDevPage,
    expectSettledScreenshot,
    renderedPixelRgb,
    waitForTiles,
} from '../utilities';

const LINEAR = 0;
const LOG = 1;
const ASINH = 9;
const SIGMA = 1e-6;

const rendering = (page: Page) =>
    page.evaluate(() => {
        const config = (window as any).app.activeFrame.renderConfig;
        return {
            scaling: config.scaling,
            min: config.scaleMinVal,
            max: config.scaleMaxVal,
            alpha: config.alphaAsinh,
        };
    });

const autoButton = (page: Page) => page.getByTestId('clip-button-auto');

async function openRenderConfig(page: Page) {
    const content = page.getByTestId('render-config-0-content');
    if (!(await content.isVisible()))
        await page.getByTestId('render-config-0-header-title').click();
    await expect(content).toBeVisible();
    return content;
}

async function setGray(page: Page) {
    await page.evaluate(() =>
        (window as any).app.activeFrame.renderConfig.setColorMap('gray'),
    );
}

async function expectBrightResult(page: Page, peak: number) {
    await expect.poll(async () => (await rendering(page)).scaling).toBe(ASINH);
    const { min, max, alpha } = await rendering(page);
    // 3 sigma below the median, within the error of the estimate
    expect(min / SIGMA).toBeGreaterThan(-3.6);
    expect(min / SIGMA).toBeLessThan(-2.4);
    expect(max).toBeGreaterThan(0.1 * peak);
    expect(max).toBeLessThanOrEqual(1.01 * peak);
    // Asinh is linear up to 3 sigma. Its alpha is not below 1e-6.
    expect((alpha * (max - min)) / SIGMA).toBeGreaterThan(2.4);
    expect((alpha * (max - min)) / SIGMA).toBeLessThan(3.6);
}

test('The preference chooses the scaling and the range of a new image', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.resetAllPreferences();
    try {
        // Off by default: the faint source does not show.
        await carta.loadImage('auto-scaling-bright.fits');
        await setGray(page);
        await waitForTiles(page);
        expect((await rendering(page)).scaling).toBe(LINEAR);
        expect((await renderedPixelRgb(page, 90, 90))[0]).toBeLessThan(10);

        await page.getByTestId('preference-dialog-button').click();
        const dialog = page.locator('.preference-dialog');
        await dialog
            .getByRole('tab', { name: 'Render Configuration', exact: true })
            .click();
        const toggle = page.getByTestId(
            'preference-render-config-auto-scaling-toggle',
        );
        await expect(toggle).not.toBeChecked();
        await toggle.click({ force: true });
        await expect(toggle).toBeChecked();
        await page.getByTestId('preference-dialog-header-close-button').click();

        await carta.loadImage('auto-scaling-bright.fits');
        await expectBrightResult(page, 0.1);
        await setGray(page);
        await waitForTiles(page);
        await expect
            .poll(async () => (await renderedPixelRgb(page, 90, 90))[0])
            .toBeGreaterThan(50);
        await openRenderConfig(page);
        await expect(autoButton(page)).toHaveClass(/bp6-active/);
        await expectSettledScreenshot(
            page,
            page.locator('#raster-canvas').first(),
            'auto-scaling-bright.png',
        );

        // An image without a source is linear, and the noise fills the range.
        await carta.loadImage('auto-scaling-noise.fits');
        await expect
            .poll(async () => (await rendering(page)).max / SIGMA)
            .toBeLessThan(5);
        const noise = await rendering(page);
        expect(noise.scaling).toBe(LINEAR);
        expect(noise.max / SIGMA).toBeGreaterThan(2.5);
        expect(noise.min / SIGMA).toBeLessThan(-2.4);
    } finally {
        await carta.resetAllPreferences();
    }
});

test('The Auto button follows the channel until the user sets the rendering', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('auto-scaling-bright.fits');
    const content = await openRenderConfig(page);
    await expect(autoButton(page)).not.toHaveClass(/bp6-active/);
    await autoButton(page).click();
    await expectBrightResult(page, 0.1);
    await expect(autoButton(page)).toHaveClass(/bp6-active/);
    const first = await rendering(page);

    await carta.setChannel(0, 1);
    await expect
        .poll(async () => (await rendering(page)).max)
        .toBeGreaterThan(1.8 * first.max);
    await expectBrightResult(page, 0.2);

    // A scaling under the pointer is only a preview.
    const scaling = content.getByRole('button', { name: 'Asinh' });
    await scaling.click();
    await page.getByRole('menuitem', { name: 'Log', exact: true }).hover();
    await expect.poll(async () => (await rendering(page)).scaling).toBe(LOG);
    // The button shows the previewed scaling, and closes the menu.
    await content.getByRole('button', { name: 'Log' }).click();
    await expect.poll(async () => (await rendering(page)).scaling).toBe(ASINH);
    await expect(autoButton(page)).toHaveClass(/bp6-active/);

    await page.getByTestId('clip-button-99').click();
    await expect(autoButton(page)).not.toHaveClass(/bp6-active/);
    await expect(page.getByTestId('clip-button-99')).toHaveClass(/bp6-active/);
    expect((await rendering(page)).max).toBeLessThan(0.01);
});

test('Auto scaling keeps the histogram of an open Histogram widget', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('auto-scaling-bright.fits');
    await carta.selectMenuItem('Widgets', 'Histogram Widget');
    await expect(page.locator('.histogram-widget')).toBeVisible();
    const widgetData = () =>
        page.evaluate(() => {
            const app = (window as any).app;
            const { fileId } = app.activeFrame.frameInfo;
            const data = app.regionHistograms.get(fileId)?.get(-1)?.get(0);
            return {
                isFixed: !!data?.config?.fixedBounds,
                binWidth: data?.histograms?.binWidth,
                requirements: app.histogramRequirements
                    ?.get(fileId)
                    ?.get(-1)
                    ?.histograms?.map((h: any) => !!h.fixedBounds),
            };
        });
    await expect
        .poll(async () => (await widgetData()).requirements)
        .toEqual([false]);
    const before = await widgetData();

    await openRenderConfig(page);
    await autoButton(page).click();
    await expectBrightResult(page, 0.1);
    // The widget still has its own requirement, and its own data.
    await expect.poll(widgetData).toEqual(before);
    expect(before.isFixed).toBe(false);
});
