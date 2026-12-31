import { expect, test, type Page } from '../fixtures';
import { open, PlaywrightDevPage } from '../utilities';

// The noise of test_data/create-clip-rules.mjs is uniform from -1 to 1. Its
// median is 0 and its first quartile is -0.5, so sigma is 0.5 / 0.6745.
const SIGMA = 0.5 / 0.6745;

const clip = (page: Page) =>
    page.evaluate(() => {
        const { renderConfig } = (window as any).app.activeFrame;
        return {
            rule: renderConfig.clipRule,
            isPending: renderConfig.isClipRulePending,
            scaling: renderConfig.scaling,
            min: renderConfig.scaleMinVal,
            max: renderConfig.scaleMaxVal,
        };
    });

const LINEAR = 0;
const ASINH = 9;

async function expectClip(
    page: Page,
    rule: string | null,
    scaling: number,
    min: number,
    max: number,
) {
    await expect
        .poll(async () => {
            const shown = await clip(page);
            return {
                rule: shown.rule,
                isPending: shown.isPending,
                scaling: shown.scaling,
                hasMin: Math.abs(shown.min - min) < 0.02,
                hasMax: Math.abs(shown.max - max) < 0.02 * Math.abs(max),
            };
        })
        .toEqual({
            rule,
            isPending: false,
            scaling,
            hasMin: true,
            hasMax: true,
        });
}

test('Auto and ZScale choose the scaling and the clip range of each channel', async ({
    page,
}) => {
    await open(page, 'clip-rules.fits');
    if (!(await page.getByTestId('render-config-0-content').isVisible()))
        await page.getByTestId('render-config-0-header-title').click();

    // The bright pixel is more than 10 sigma above the noise.
    await page.getByTestId('clip-button-auto').click();
    await expectClip(page, 'auto', ASINH, -1, 100);
    await expect(page.getByTestId('clip-button-auto')).toHaveClass(
        /bp6-active/,
    );

    // The next channel has only the noise.
    await page.evaluate(() => {
        const { activeFrame } = (window as any).app;
        activeFrame.setChannels(1, activeFrame.requiredStokes, true);
    });
    await expectClip(page, 'auto', LINEAR, -1, 1);
    await page.evaluate(() => {
        const { activeFrame } = (window as any).app;
        activeFrame.setChannels(0, activeFrame.requiredStokes, true);
    });
    await expectClip(page, 'auto', ASINH, -1, 100);

    await page.getByTestId('clip-button-zscale').click();
    await expectClip(page, 'zscale', LINEAR, -1, 6.8 * SIGMA);

    // A percentile ends the rule.
    await page.getByTestId('clip-button-100').click();
    await expectClip(page, null, LINEAR, -1, 100);
});

test('A second click on Auto or ZScale brings back the clip range from before', async ({
    page,
}) => {
    await open(page, 'clip-rules.fits');
    if (!(await page.getByTestId('render-config-0-content').isVisible()))
        await page.getByTestId('render-config-0-header-title').click();
    await page.getByTestId('clip-button-100').click();
    await page.getByTestId('clip-button-auto').click();
    await expectClip(page, 'auto', ASINH, -1, 100);
    await page.getByTestId('clip-button-auto').click();
    await expectClip(page, null, LINEAR, -1, 100);
    await expect(page.getByTestId('clip-button-100')).toHaveClass(/bp6-active/);

    // After another channel, the percentile is that of the new channel.
    const setChannel = (channel: number) =>
        page.evaluate((channel) => {
            const { activeFrame } = (window as any).app;
            activeFrame.setChannels(channel, activeFrame.requiredStokes, true);
        }, channel);
    await page.getByTestId('clip-button-auto').click();
    await expectClip(page, 'auto', ASINH, -1, 100);
    await setChannel(1);
    await expectClip(page, 'auto', LINEAR, -1, 1);
    await page.getByTestId('clip-button-auto').click();
    await expectClip(page, null, LINEAR, -1, 1);
    await setChannel(0);
    await expectClip(page, null, LINEAR, -1, 100);

    // Custom keeps the range of ZScale, and says so.
    await page.getByTestId('clip-button-zscale').click();
    await expectClip(page, 'zscale', LINEAR, -1, 6.8 * SIGMA);
    await page.getByTestId('clip-button-custom').click();
    await expectClip(page, null, LINEAR, -1, 6.8 * SIGMA);
    await expect(
        page.getByText('Keep the current range for all channels'),
    ).toBeVisible();
    await setChannel(1);
    await expect
        .poll(() =>
            page.evaluate(() => (window as any).app.activeFrame.shown?.channel),
        )
        .toBe(1);
    await expectClip(page, null, LINEAR, -1, 6.8 * SIGMA);
});

test('A new channel and its clip range are shown together', async ({
    page,
}) => {
    await open(page, 'clip-rules.fits');
    await page.evaluate(() => {
        const { app } = window as any;
        app.activeFrame.renderConfig.setClipRule('auto');
    });
    await expectClip(page, 'auto', ASINH, -1, 100);

    // The bins of the histogram tell the noise of channel 1. Those of channel 0
    // are too wide, so the backend calculates it from the pixels.
    for (const [channel, scaling, min, max] of [
        [1, LINEAR, -1, 1],
        [0, ASINH, -1, 100],
    ]) {
        const { shown, numRequests } = await page.evaluate(async (channel) => {
            const { activeFrame, regionAnalyses } = (window as any).app;
            const { renderConfig } = activeFrame;
            const calculate = regionAnalyses.calculate;
            let numRequests = 0;
            regionAnalyses.calculate = function (wish: { kind: string }) {
                numRequests += wish.kind === 'quantiles' ? 1 : 0;
                return calculate.apply(this, arguments);
            };
            activeFrame.setChannels(channel, 0, true);
            while (activeFrame.shown?.channel !== channel) {
                await new Promise(requestAnimationFrame);
            }
            regionAnalyses.calculate = calculate;
            return {
                numRequests,
                shown: [
                    renderConfig.isClipRulePending,
                    Math.round(renderConfig.scaleMaxVal),
                ],
            };
        }, channel);
        expect({ shown, numRequests }).toEqual({
            shown: [false, max],
            numRequests: 0,
        });
        await expectClip(page, 'auto', scaling, min, max);
    }
});

test('The clip range follows a region, until the region is deleted', async ({
    page,
}) => {
    await open(page, 'clip-rules.fits');
    if (!(await page.getByTestId('render-config-0-content').isVisible()))
        await page.getByTestId('render-config-0-header-title').click();
    // The bright pixel is at (5, 5), and the region is to the right of it.
    await page.evaluate(() =>
        (window as any).app.activeFrame.regionSet.addRegionAsync(
            3,
            [
                { x: 20, y: 16 },
                { x: 22, y: 30 },
            ],
            0,
            'Noise',
        ),
    );
    await page.getByTestId('clip-button-100').click();
    await expectClip(page, null, LINEAR, -1, 100);

    const select = page.getByTestId('histogram-mode-dropdown');
    await select.click();
    await page.getByRole('menuitem', { name: 'Noise' }).click();
    await expect(select).toHaveText('Noise');
    await expectClip(page, null, LINEAR, -1, 1);

    // The region moves over the bright pixel, and back.
    const move = (x: number) =>
        page.evaluate(
            (point) => {
                (window as any).app.activeFrame.regionSet.regions
                    .find((region: any) => region.name === 'Noise')
                    .setCenter(point);
            },
            { x, y: 16 },
        );
    await move(12);
    await expectClip(page, null, LINEAR, -1, 100);
    await page.getByTestId('clip-button-auto').click();
    await expectClip(page, 'auto', ASINH, -1, 100);
    await move(20);
    await expectClip(page, 'auto', LINEAR, -1, 1);

    // A custom range does not follow the region.
    await page.getByTestId('clip-button-100').click();
    await page.getByTestId('clip-max-input').fill('0.5');
    await page.getByTestId('clip-max-input').press('Enter');
    await move(12);
    await expectClip(page, null, LINEAR, -1, 0.5);

    await page.getByTestId('clip-button-100').click();
    await expectClip(page, null, LINEAR, -1, 100);
    await move(20);
    await expectClip(page, null, LINEAR, -1, 1);
    await page.evaluate(() => {
        const { app } = window as any;
        app.deleteRegion(
            app.activeFrame.regionSet.regions.find(
                (region: any) => region.name === 'Noise',
            ),
        );
    });
    await expect(select).toHaveText('Per-channel');
    await expectClip(page, null, LINEAR, -1, 1);
});

test('The Histogram menu goes between a region, the channel and the cube', async ({
    page,
}) => {
    const select = page.getByTestId('histogram-mode-dropdown');
    const choose = async (name: string) => {
        await select.click();
        await page.getByRole('menuitem', { name, exact: true }).click();
        await expect(select).toHaveText(name);
    };
    const addRegion = () =>
        page.evaluate(() =>
            (window as any).app.activeFrame.regionSet.addRegionAsync(
                3,
                [
                    { x: 20, y: 16 },
                    { x: 22, y: 30 },
                ],
                0,
                'Noise',
            ),
        );
    const isCube = () =>
        page.evaluate(
            () =>
                (window as any).app.activeFrame.renderConfig
                    .isUsingCubeHistogram,
        );

    await open(page, 'clip-rules.fits');
    if (!(await page.getByTestId('render-config-0-content').isVisible()))
        await page.getByTestId('render-config-0-header-title').click();
    await addRegion();
    await page.getByTestId('clip-button-100').click();
    await choose('Noise');
    await expectClip(page, null, LINEAR, -1, 1);
    await choose('Per-channel');
    await expectClip(page, null, LINEAR, -1, 100);

    await choose('Noise');
    await select.click();
    await page.getByRole('menuitem', { name: 'Per-cube' }).click();
    await page.getByRole('alertdialog').getByText('OK').click();
    await expect(select).toHaveText('Per-cube');
    await expect.poll(isCube).toBe(true);
    await choose('Noise');
    await expectClip(page, null, LINEAR, -1, 1);
    expect(await isCube()).toBe(false);
    await choose('Per-cube');
    expect(await isCube()).toBe(true);

    // An image of one channel has the menu only with a region.
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('dice_four.fits');
    if (!(await page.getByTestId('render-config-0-content').isVisible()))
        await page.getByTestId('render-config-0-header-title').click();
    await expect(select).toBeHidden();
    await addRegion();
    await expect(select).toHaveText('Image');
    await select.click();
    await expect(page.getByRole('menuitem', { name: 'Per-cube' })).toBeHidden();
    await page.getByRole('menuitem', { name: 'Noise' }).click();
    await expect(select).toHaveText('Noise');
});

test('The buttons of the clip range stay in one row, which the mouse drags', async ({
    page,
}) => {
    await page.setViewportSize({ width: 1150, height: 800 });
    await open(page, 'clip-rules.fits');
    if (!(await page.getByTestId('render-config-0-content').isVisible()))
        await page.getByTestId('render-config-0-header-title').click();
    await page.getByTestId('clip-button-95').click();
    const row = page.locator('.percentile-buttons');
    const buttons = row.getByRole('button');
    await expect(row).toHaveClass(/hidden-right/);
    const tops = await buttons.evaluateAll((all) =>
        all.map((button) => button.getBoundingClientRect().top),
    );
    expect(tops.length).toBe(11);
    expect(new Set(tops).size).toBe(1);

    const last = row.getByRole('button', { name: 'Custom' });
    await expect(last).not.toBeInViewport({ ratio: 0.9 });
    // The drag begins and ends on buttons, and presses none.
    const box = (await page.getByTestId('clip-button-99.5').boundingBox())!;
    await page.mouse.move(box.x + 10, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x - 240, box.y + 10, { steps: 5 });
    await page.mouse.up();
    await expect(row).toHaveClass(/hidden-left/);
    await expect(row).not.toHaveClass(/hidden-right/);
    await expect(last).toBeInViewport({ ratio: 0.9 });
    expect(
        await page.evaluate(
            () =>
                (window as any).app.activeFrame.renderConfig
                    .selectedPercentileVal,
        ),
    ).toBe(95);
    await page.getByTestId('clip-button-99.99').click();
    await expect(page.getByTestId('clip-button-99.99')).toHaveClass(
        /bp6-active/,
    );
});

test('A narrow panel has a menu for the clip range, next to the limits', async ({
    page,
}) => {
    await page.setViewportSize({ width: 690, height: 800 });
    await open(page, 'clip-rules.fits');
    const config = page.getByTestId('render-config-0-content');
    if (!(await config.isVisible()))
        await page.getByTestId('render-config-0-header-title').click();
    const menu = page.getByTestId('clip-range-select');
    await expect(menu).toBeInViewport();
    await expect(page.locator('.percentile-buttons')).toBeHidden();
    const names = await menu.locator('option').allTextContents();
    expect([...names.slice(0, 3), names.at(-1)]).toEqual([
        'Auto',
        'ZScale',
        '90%',
        'Custom',
    ]);
    // It is above the limits that it changes, and as wide as they are.
    const box = (await menu.boundingBox())!;
    const limit = (await page.getByTestId('clip-min-input').boundingBox())!;
    expect(box.y).toBeLessThan(limit.y);
    expect(Math.abs(box.width - limit.width)).toBeLessThan(1);
    expect(Math.abs(box.x - limit.x)).toBeLessThan(1);

    const previous = await clip(page);
    await menu.selectOption('ZScale');
    await expect.poll(async () => (await clip(page)).rule).toBe('zscale');
    await expect
        .poll(async () => (await clip(page)).max)
        .not.toBe(previous.max);
});
