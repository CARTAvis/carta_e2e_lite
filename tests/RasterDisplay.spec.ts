import { readFile } from 'node:fs/promises';

import { expect, test, type Page } from '../fixtures';
import {
    load,
    PlaywrightDevPage,
    renderedPixelRgb,
    waitForTiles,
} from '../utilities';

/** The first channel of the colors of a row of the ramp */
const redsOfRamp = async (page: Page) => {
    const reds: number[] = [];
    for (let x = 0; x < 32; x++)
        reds.push((await renderedPixelRgb(page, x, 16))[0]);
    return reds;
};

async function showRenderConfig(page: Page) {
    if (!(await page.getByTestId('render-config-0-content').isVisible()))
        await page.getByTestId('render-config-0-header-title').click();
}

test('Divides a colormap into steps, in the image and in the colorbar', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('units-jy.fits');
    await showRenderConfig(page);
    await page.evaluate(() => {
        const { renderConfig } = (window as any).app.activeFrame;
        renderConfig.setColorMap('gray');
        renderConfig.setCustomScale(0, 1);
    });
    const input = page.getByTestId('render-config-num-colors-input');
    await input.scrollIntoViewIfNeeded();
    await expect(input).toHaveValue('');
    await expect
        .poll(async () => new Set(await redsOfRamp(page)).size)
        .toBeGreaterThan(20);

    // The image and the menu show the steps before Enter.
    await input.fill('4');
    await expect(
        page
            .getByTestId('render-config-0-content')
            .locator('.colormap-steps > div'),
    ).toHaveCount(4);
    // Eight of the 32 columns have each color.
    const steps = [0, 85, 170, 255].flatMap((red) => Array(8).fill(red));
    await expect.poll(() => redsOfRamp(page)).toEqual(steps);
    const barColors = await page.evaluate(() => [
        ...new Set(
            (window as any).app.activeFrame.renderConfig.colorscaleArray.filter(
                (value: unknown) => typeof value === 'string',
            ),
        ),
    ]);
    expect(barColors).toHaveLength(4);

    // A wrong number is put back.
    await input.fill('100');
    await input.press('Enter');
    await expect(input).toHaveValue('4');
    await expect.poll(() => redsOfRamp(page)).toEqual(steps);

    await input.fill('');
    await input.press('Enter');
    await expect
        .poll(async () => new Set(await redsOfRamp(page)).size)
        .toBeGreaterThan(20);
});

test('Matches the raster scaling between units, and refuses units without a conversion', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('units-jy.fits');
    await load(page, 'units-k.fits', true);
    await load(page, 'units-count.fits', true);
    const ranges = () =>
        page.evaluate(() =>
            (window as any).app.frames.map(({ renderConfig }: any) => [
                renderConfig.scaleMinVal,
                renderConfig.scaleMaxVal,
            ]),
        );
    const [, , countRange] = await ranges();
    await page.evaluate(() => {
        const { app } = window as any;
        app.setRasterScalingReference(app.frames[0]);
        app.frames[0].renderConfig.setCustomScale(0.25, 0.75);
    });
    await page.getByText('Image List', { exact: true }).first().click();

    const kelvin = page.getByTestId('image-list-1-matching-r');
    await kelvin.hover();
    await expect(
        page.getByText('The clip range is converted from Jy/beam to K'),
    ).toBeVisible();
    await kelvin.click();
    await expect
        .poll(async () => (await ranges())[1][0] / 30.55)
        .toBeCloseTo(0.25, 3);
    expect((await ranges())[1][1] / 30.55).toBeCloseTo(0.75, 3);

    // The tooltip of the row above covers the button.
    await page.mouse.move(0, 0);
    const count = page.getByTestId('image-list-2-matching-r');
    await count.hover();
    await expect(
        page.getByText(
            'Cannot match: there is no conversion from Jy/beam to count',
        ),
    ).toBeVisible();
    await expect(count).toHaveAttribute('aria-disabled', 'true');
    // "Match all" leaves it out.
    await kelvin.click();
    await page.getByTestId('image-list-0-matching-r').click();
    await expect
        .poll(() =>
            page.evaluate(() =>
                (window as any).app.frames.map(
                    (frame: any) => !!frame.rasterScalingReference,
                ),
            ),
        )
        .toEqual([false, true, false]);
    expect((await ranges())[2]).toEqual(countRange);

    // A range of the matched image goes back to the reference.
    await page.evaluate(() =>
        (window as any).app.frames[1].renderConfig.setCustomScale(0, 30.55),
    );
    expect((await ranges())[0][1]).toBeCloseTo(1, 3);
});

test('Shows a colorbar beside the QU plot, also in the exported picture', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('stokes-varying.fits');
    await carta.selectMenuItem('Widgets', 'Stokes Analysis Widget');
    const widget = page.getByTestId('stokes-0-content');
    const colorbar = widget.getByTestId('stokes-scatter-colorbar');
    await expect(colorbar).toBeVisible();
    const numColors = () =>
        colorbar.evaluate((canvas: HTMLCanvasElement) => {
            const { data } = canvas
                .getContext('2d')!
                .getImageData(3, 0, 1, canvas.height);
            const colors = new Set<string>();
            for (let i = 0; i < data.length; i += 4)
                if (data[i + 3]) colors.add(data.slice(i, i + 3).join());
            return colors.size;
        });
    await expect.poll(numColors).toBeGreaterThan(20);

    // The exported picture has room for the colorbar at its right.
    const plot = widget.locator('.profile-plot-scatter');
    const extraWidth = async () => {
        await plot.hover();
        const [download] = await Promise.all([
            page.waitForEvent('download'),
            plot
                .locator('.profiler-toolbar a')
                .filter({ has: page.locator('[data-icon="floppy-disk"]') })
                .click(),
        ]);
        const picture = await readFile(await download.path());
        const width = await plot
            .locator('canvas[role="img"]')
            .evaluate((canvas: HTMLCanvasElement) => canvas.width);
        return picture.readUInt32BE(16) - width;
    };
    expect(await extraWidth()).toBeGreaterThan(50);

    await page.evaluate(() =>
        [
            ...(window as any).app.widgetsStore.stokesAnalysisWidgets.values(),
        ][0].setColorbarVisible(false),
    );
    await expect(colorbar).toBeHidden();
    expect(await extraWidth()).toBe(0);
});

test('Shows the pixel values on a logarithmic axis, and moves the clip lines on it', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    // Noise from -1 to 1, and one pixel of 100
    await carta.loadImage('clip-rules.fits');
    await showRenderConfig(page);
    await page.getByTestId('clip-button-100').click();
    const range = () =>
        page.evaluate(() => {
            const { renderConfig } = (window as any).app.activeFrame;
            return [renderConfig.scaleMinVal, renderConfig.scaleMaxVal];
        });
    const [min, max] = await range();
    expect(max).toBeCloseTo(100, 0);

    await page.getByTestId('render-config-0-header-settings-button').click();
    await page.getByTestId('log-scale-x-toggle').click({ force: true });
    const settings = page.getByTestId('log-scale-x-toggle');
    await expect(settings).toBeChecked();
    const bins = () =>
        page.evaluate(() => {
            const app = (window as any).app;
            const { fileId } = app.activeFrame.frameInfo;
            return [...app.regionHistograms.get(fileId).get(-1).keys()].filter(
                (key: string) => key.includes('asinh'),
            ).length;
        });
    await expect.poll(bins).toBe(1);
    // The axis does not change the colors.
    expect(await range()).toEqual([min, max]);

    // The middle of the axis is a small value. On a linear axis it is about 50.
    const plot = page.getByTestId('render-config-0-histogram-plot');
    const box = (await plot.boundingBox())!;
    await plot.click({ position: { x: box.width / 2, y: box.height / 3 } });
    await expect.poll(async () => (await range())[0]).toBeGreaterThan(1);
    expect((await range())[0]).toBeLessThan(15);
    expect((await range())[1]).toBe(max);
});

test('Shows the steps of a colormap in each channel of a channel map', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    await page.evaluate(() => {
        const { app } = window as any;
        app.preferenceStore.preferences.set('pixelGridVisible', false);
        app.activeFrame.renderConfig.setColorMap('viridis');
        app.activeFrame.renderConfig.setCustomScale(-4, 20);
        app.activeFrame.renderConfig.setNumColors(3);
        app.channelMapStore.setChannelMapEnabled(true);
    });
    await expect(page.locator('.channel-map-label-span').first()).toBeVisible();
    await waitForTiles(page);
    await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
        'channel-map-steps.png',
    );
});
