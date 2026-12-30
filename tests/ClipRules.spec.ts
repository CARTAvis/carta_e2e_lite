import { expect, test, type Page } from '../fixtures';
import { open } from '../utilities';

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

    const select = page.getByTestId('clip-region-dropdown');
    await select.click();
    await page.getByRole('menuitem', { name: 'Noise' }).click();
    await expect(select).toHaveText('Noise');
    await expectClip(page, null, LINEAR, -1, 1);
    await expect(page.getByTestId('histogram-mode-dropdown')).toBeDisabled();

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
    await expect(select).toHaveText('Image');
    await expectClip(page, null, LINEAR, -1, 1);
});
