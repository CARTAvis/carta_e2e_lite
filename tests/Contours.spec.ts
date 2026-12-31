import { readFile } from 'node:fs/promises';
import type { TestInfo } from '@playwright/test';
import { expect, test, type Page } from '../fixtures';
import { PlaywrightDevPage } from '../utilities';

const dialog = (page: Page) => page.getByTestId('contour-dialog');
const tags = (page: Page) =>
    dialog(page)
        .getByTestId('contour-config-level-input-form')
        .locator('.bp6-tag');
const levelValues = async (page: Page) =>
    (await tags(page).allTextContents()).map(Number);
const viewer = (page: Page) => page.locator('#contour-canvas');
const contourPixels = (page: Page) =>
    viewer(page).evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
const whiteContourPixels = (page: Page) =>
    viewer(page).evaluate((canvas: HTMLCanvasElement) => {
        const pixels = canvas
            .getContext('2d')!
            .getImageData(0, 0, canvas.width, canvas.height).data;
        let count = 0;
        for (let i = 0; i < pixels.length; i += 4) {
            if (
                pixels[i] === 255 &&
                pixels[i + 1] === 255 &&
                pixels[i + 2] === 255 &&
                pixels[i + 3] > 0
            )
                count++;
        }
        return count;
    });
async function closeDialog(page: Page) {
    await page.getByTestId('contour-dialog-header-close-button').click();
    await expect(dialog(page)).toBeHidden();
}
async function openDialog(page: Page) {
    await page.getByTestId('contour-dialog-button').click();
    await expect(dialog(page)).toBeVisible();
}
const parameter = (page: Page, name: string) =>
    dialog(page)
        .getByText(name, { exact: true })
        .locator('..')
        .getByRole('spinbutton');
async function setParameter(page: Page, name: string, value: string) {
    const input = parameter(page, name);
    await input.click();
    await input.press('ControlOrMeta+A');
    await input.pressSequentially(value);
    await input.press('Tab');
}
const contour = (page: Page, index = 0) =>
    page.evaluate((index) => {
        const frame = (window as any).app.frames[index];
        return {
            enabled: frame.contourConfig.isEnabled,
            levels: [...frame.contourConfig.levels],
            smoothingMode: frame.contourConfig.smoothingMode,
            smoothingFactor: frame.contourConfig.smoothingFactor,
            dashMode: frame.contourConfig.dashMode,
            progress: frame.contourProgress,
            vertices: [...frame.contourStores.values()].reduce(
                (n: number, store: any) => n + store.vertexCount,
                0,
            ),
            negativeVertices: [...frame.contourStores.entries()]
                .filter(([level]: [number, any]) => level < 0)
                .reduce(
                    (n: number, [, store]: [number, any]) =>
                        n + store.vertexCount,
                    0,
                ),
        };
    }, index);

async function loadCube(page: Page) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('HD163296_13CO_2-1_subimage.fits');
    await page.evaluate(() => (window as any).app.frames[0].setChannel(24));
    await expect
        .poll(() => page.evaluate(() => (window as any).app.frames[0].channel))
        .toBe(24);
}

async function waitForContours(page: Page, count: number, index = 0) {
    await expect
        .poll(() => contour(page, index))
        .toMatchObject({ enabled: true, progress: 1 });
    const state = await contour(page, index);
    expect(state.levels).toHaveLength(count);
    expect(state.vertices).toBeGreaterThan(0);
}

// contour-dashes.fits from test_data/create-contour-dashes.mjs: pixel (x, y)
// holds y, so the level 11.5 is a straight line across the image.
// contour-dashes-matched.fits covers the same sky with pixels half as wide.
const dashImage = { width: 96, height: 24, level: 11.5 };

type Dashes = { dash: number; period: number; count: number };

// Measures the dashes of the green contour along the row of an image where it
// covers the most pixels. A pixel is part of the contour when it is clearly
// greener than gray, so the gray raster under it never counts. A line one
// pixel thick is drawn at half opacity, so any opacity counts. The first and
// last dashes can be cut by the ends of the line, so only the dashes between
// them are measured. Lengths are divided by `scale`, the device pixels per
// screen pixel of the image.
async function measureDashes(
    page: Page,
    source: { png: string } | { selector: string },
    scale: number,
): Promise<Dashes> {
    const runs = await page.evaluate(async (source) => {
        let canvas: HTMLCanvasElement;
        if ('png' in source) {
            const image = new Image();
            image.src = `data:image/png;base64,${source.png}`;
            await image.decode();
            canvas = document.createElement('canvas');
            canvas.width = image.width;
            canvas.height = image.height;
            canvas.getContext('2d')!.drawImage(image, 0, 0);
        } else {
            const viewer = document.querySelector(
                source.selector,
            ) as HTMLCanvasElement;
            canvas = document.createElement('canvas');
            canvas.width = viewer.width;
            canvas.height = viewer.height;
            canvas.getContext('2d')!.drawImage(viewer, 0, 0);
        }
        const { width, height } = canvas;
        const data = canvas
            .getContext('2d')!
            .getImageData(0, 0, width, height).data;
        const isContour = (x: number, y: number) => {
            const i = 4 * (y * width + x);
            const [r, g, b, a] = [
                data[i],
                data[i + 1],
                data[i + 2],
                data[i + 3],
            ];
            return a > 0 && g - r > 20 && g - b > 10;
        };
        let bestRow = 0;
        let bestCount = -1;
        for (let y = 0; y < height; y++) {
            let count = 0;
            for (let x = 0; x < width; x++) if (isContour(x, y)) count++;
            if (count > bestCount) [bestRow, bestCount] = [y, count];
        }
        const runs: Array<[number, number]> = [];
        let start = -1;
        for (let x = 0; x <= width; x++) {
            const on = x < width && isContour(x, bestRow);
            if (on && start < 0) start = x;
            if (!on && start >= 0) {
                runs.push([start, x - start]);
                start = -1;
            }
        }
        return runs;
    }, source);
    const inner = runs.slice(1, -1);
    const median = (values: number[]) => {
        const sorted = [...values].sort((a, b) => a - b);
        return sorted[Math.floor(sorted.length / 2)];
    };
    return {
        dash: median(inner.map(([, length]) => length)) / scale,
        period:
            median(inner.slice(1).map(([start], i) => start - inner[i][0])) /
            scale,
        count: inner.length,
    };
}

// Shows the dash fixtures without colors that measureDashes could count, with
// the first image centered at zoom 4.
async function showDashImage(page: Page) {
    await page.evaluate(({ width, height }) => {
        const app = (window as any).app;
        app.overlaySettings.grid.setVisible(false);
        app.frames.forEach((frame: any) =>
            frame.renderConfig.setColorMap('gray'),
        );
        app.frames[0].setZoom(4);
        app.frames[0].setCenter(width / 2, height / 2);
    }, dashImage);
    await expect
        .poll(() =>
            page.evaluate(() => (window as any).app.frames[0].zoomLevel),
        )
        .toBe(4);
}

// Applies one dashed contour to the active image, which is frame `index`.
async function applyDashedContour(page: Page, index = 0) {
    await openDialog(page);
    const input = dialog(page)
        .getByTestId('contour-config-level-input-form')
        .locator('input');
    await input.fill(String(dashImage.level));
    await input.press('Enter');
    await expect(tags(page)).toHaveCount(1);
    await dialog(page).getByTestId('contour-dailog-styling-tab-title').click();
    const style = dialog(page).getByRole('tabpanel', { name: 'Styling' });
    await style
        .getByRole('button', { name: /^(None|Negative only|Dashed)$/ })
        .click();
    await page.getByRole('menuitem', { name: 'Dashed', exact: true }).click();
    await expect(
        style.getByRole('button', { name: 'Dashed', exact: true }),
    ).toBeVisible();
    await dialog(page).getByTestId('contour-config-apply-button').click();
    await waitForContours(page, 1, index);
    await closeDialog(page);
    expect(await contour(page, index)).toMatchObject({
        levels: [dashImage.level],
        dashMode: 'Dashed',
    });
}

// Exports the image view at every resolution, and checks that the dashes in
// each PNG are those of the screen.
async function expectExportsKeepDashes(page: Page, testInfo: TestInfo) {
    const devicePixelRatio = await page.evaluate(() => window.devicePixelRatio);
    // Wait until the screen shows the dashed line.
    await expect
        .poll(
            async () =>
                (
                    await measureDashes(
                        page,
                        { selector: '#contour-canvas' },
                        devicePixelRatio,
                    )
                ).count,
        )
        .toBeGreaterThanOrEqual(4);
    const screen = await measureDashes(
        page,
        { selector: '#contour-canvas' },
        devicePixelRatio,
    );
    // The line is about 380 screen pixels long, so it
    // holds several whole dashes, each shorter than its period.
    expect(screen.dash).toBeGreaterThan(0);
    expect(screen.dash).toBeLessThan(screen.period);

    for (const [label, ratio] of [
        ['Normal (100%)', 1],
        ['High (200%)', 2],
        ['Highest (400%)', 4],
    ] as const) {
        await page.getByTestId('export-image-view-button').click();
        const download = page.waitForEvent('download');
        await page.getByRole('menuitem', { name: label }).click();
        const path = testInfo.outputPath(`contour-dashes-${ratio}.png`);
        await (await download).saveAs(path);
        const png = (await readFile(path)).toString('base64');
        const exported = await measureDashes(
            page,
            { png },
            devicePixelRatio * ratio,
        );
        // An anti-aliased dash end adds up to one device pixel at each
        // end, which is at most 2 screen pixels at 100%.
        expect(exported.count, label).toBeGreaterThanOrEqual(4);
        expect(
            Math.abs(exported.dash - screen.dash),
            `${label} dash ${exported.dash} vs screen ${screen.dash}`,
        ).toBeLessThanOrEqual(2);
        expect(
            Math.abs(exported.period - screen.period),
            `${label} period ${exported.period} vs screen ${screen.period}`,
        ).toBeLessThanOrEqual(1);
    }
}

test.describe('Contours', () => {
    test('All generators update levels from the channel histogram', async ({
        page,
    }) => {
        await loadCube(page);
        await page.getByTestId('contour-dialog-button').click();
        await expect(dialog(page)).toBeVisible();
        await expect(
            dialog(page).getByRole('button', { name: 'Per-channel' }),
        ).toBeVisible();
        await expect(
            dialog(page).locator('.histogram-plot canvas').first(),
        ).toHaveScreenshot('contour-channel-24-histogram.png');

        await dialog(page).getByRole('button', { name: 'Generate' }).click();
        await expect(tags(page)).toHaveCount(5);
        const startStep = await levelValues(page);
        expect(startStep[0]).toBeCloseTo(
            parseFloat(await parameter(page, 'Start').inputValue()),
            2,
        );
        expect(startStep[1] - startStep[0]).toBeCloseTo(
            parseFloat(await parameter(page, 'Step').inputValue()),
            2,
        );
        await setParameter(page, 'N', '8');
        await dialog(page).getByRole('button', { name: 'Generate' }).click();
        await expect(tags(page)).toHaveCount(8);

        await dialog(page)
            .getByRole('button', { name: 'start-step-multiplier' })
            .click();
        await page.getByRole('menuitem', { name: 'min-max-scaling' }).click();
        await setParameter(page, 'N', '4');
        await dialog(page).getByRole('button', { name: 'Generate' }).click();
        await expect(tags(page)).toHaveCount(4);
        const minMax = await levelValues(page);
        expect(minMax[0]).toBeCloseTo(
            parseFloat(await parameter(page, 'Min').inputValue()),
            2,
        );
        expect(minMax[3]).toBeCloseTo(
            parseFloat(await parameter(page, 'Max').inputValue()),
            2,
        );
        await dialog(page).getByTestId('contour-config-apply-button').click();
        await waitForContours(page, 4);

        await dialog(page)
            .getByRole('button', { name: 'min-max-scaling' })
            .click();
        await page
            .getByRole('menuitem', { name: 'percentages-ref.value' })
            .click();
        await setParameter(page, 'N', '4');
        await dialog(page).getByRole('button', { name: 'Generate' }).click();
        await expect(tags(page)).toHaveCount(4);
        const percentages = await levelValues(page);
        const reference = parseFloat(
            await parameter(page, 'Reference').inputValue(),
        );
        expect(percentages[0]).toBeCloseTo(reference * 0.2, 2);
        expect(percentages[3]).toBeCloseTo(reference, 2);

        await dialog(page)
            .getByRole('button', { name: 'percentages-ref.value' })
            .click();
        await page.getByRole('menuitem', { name: 'mean-sigma-list' }).click();
        await dialog(page).getByRole('button', { name: 'Generate' }).click();
        await expect(tags(page)).toHaveCount(5);
        const sigmaLevels = await levelValues(page);
        const mean = parseFloat(await parameter(page, 'Mean').inputValue());
        const sigma = parseFloat(await parameter(page, 'Sigma').inputValue());
        expect(sigmaLevels[0]).toBeCloseTo(mean - 5 * sigma, 2);
        expect(sigmaLevels[4]).toBeCloseTo(mean + 17 * sigma, 2);
        await closeDialog(page);
        await expect(viewer(page)).toHaveScreenshot('contour-generated.png');
    });

    test('Min-max scaling changes generated levels and the viewer', async ({
        page,
    }) => {
        await loadCube(page);
        await openDialog(page);
        await dialog(page)
            .getByRole('button', { name: 'start-step-multiplier' })
            .click();
        await page.getByRole('menuitem', { name: 'min-max-scaling' }).click();
        await setParameter(page, 'Min', '0');
        await setParameter(page, 'Max', '0.2');
        await setParameter(page, 'N', '5');

        // Reference levels for five samples over 0..0.2, calculated independently.
        const modes = [
            { name: 'Linear', expected: [0, 0.05, 0.1, 0.15, 0.2] },
            {
                name: 'Log',
                alpha: '9',
                expected: [0, 0.102377, 0.148073, 0.17786, 0.2],
            },
            {
                name: 'Square root',
                expected: [0, 0.1, 0.141421, 0.173205, 0.2],
            },
            { name: 'Squared', expected: [0, 0.0125, 0.05, 0.1125, 0.2] },
            {
                name: 'Gamma',
                gamma: '1.5',
                expected: [0, 0.025, 0.070711, 0.129904, 0.2],
            },
            {
                name: 'Power',
                alpha: '4',
                expected: [0, 0.027614, 0.066667, 0.121895, 0.2],
            },
            {
                name: 'Sinh',
                alpha: '0.5',
                expected: [0, 0.028735, 0.064805, 0.117417, 0.2],
            },
            {
                name: 'Asinh',
                alpha: '0.1',
                expected: [0, 0.10988, 0.154254, 0.180938, 0.2],
            },
        ];
        let selected = 'Linear';
        let linearPixels = '';
        for (const mode of modes) {
            if (mode.name !== selected) {
                await dialog(page)
                    .getByRole('button', { name: selected, exact: true })
                    .click();
                await page
                    .getByRole('menuitem', { name: mode.name, exact: true })
                    .click();
                selected = mode.name;
            }
            if ('alpha' in mode && mode.alpha)
                await setParameter(page, 'Alpha', mode.alpha);
            if ('gamma' in mode && mode.gamma)
                await setParameter(page, 'Gamma', mode.gamma);
            await dialog(page)
                .getByRole('button', { name: 'Generate' })
                .click();
            await expect(tags(page)).toHaveCount(5);
            const displayed = await levelValues(page);
            mode.expected.forEach((expected, index) => {
                expect(Math.abs(displayed[index] - expected)).toBeLessThan(
                    0.006,
                );
            });

            const previousPixels =
                mode.name === 'Asinh' ? await contourPixels(page) : '';
            await dialog(page)
                .getByTestId('contour-config-apply-button')
                .click();
            await waitForContours(page, 5);
            await expect
                .poll(async () => {
                    const applied = (await contour(page)).levels;
                    return Math.max(
                        ...applied.map((value, index) =>
                            Math.abs(value - mode.expected[index]),
                        ),
                    );
                })
                .toBeLessThan(0.00001);
            if (mode.name === 'Linear')
                linearPixels = await contourPixels(page);
            if (mode.name === 'Asinh')
                await expect
                    .poll(() => contourPixels(page))
                    .not.toBe(previousPixels);
            if (mode.name === 'Log') {
                await parameter(page, 'Alpha').fill('-1');
                await parameter(page, 'Alpha').press('Tab');
                expect(
                    Number(await parameter(page, 'Alpha').inputValue()),
                ).toBeCloseTo(0.1);
                await dialog(page)
                    .getByRole('button', { name: 'Reset alpha to default' })
                    .click();
                expect(
                    Number(await parameter(page, 'Alpha').inputValue()),
                ).toBe(1000);
            }
            if (mode.name === 'Gamma') {
                await dialog(page)
                    .getByRole('button', { name: 'Reset gamma to default' })
                    .click();
                expect(
                    Number(await parameter(page, 'Gamma').inputValue()),
                ).toBeCloseTo(0.3);
            }
        }
        await expect.poll(() => contourPixels(page)).not.toBe(linearPixels);
        await closeDialog(page);
        await expect(viewer(page)).toHaveScreenshot(
            'contour-scaling-asinh.png',
        );
    });

    test('Apply renders; invalid levels are ignored; Clear removes contours', async ({
        page,
    }) => {
        await loadCube(page);
        await page.getByTestId('contour-dialog-button').click();
        const apply = dialog(page).getByTestId('contour-config-apply-button');
        const clear = dialog(page).getByRole('button', { name: 'Clear' });
        const input = dialog(page)
            .getByTestId('contour-config-level-input-form')
            .locator('input');
        await expect(apply).toBeDisabled();
        await expect(clear).toBeDisabled();
        await input.fill('not-a-number');
        await input.press('Enter');
        await expect(tags(page)).toHaveCount(0);
        await expect(apply).toBeDisabled();
        expect(await contour(page)).toMatchObject({
            enabled: false,
            vertices: 0,
        });

        for (const value of ['0.04', '0.1']) {
            await input.fill(value);
            await input.press('Enter');
        }
        await expect(tags(page)).toHaveCount(2);
        await dialog(page)
            .getByTestId('contour-dailog-config-tab-title')
            .click();
        await dialog(page)
            .getByRole('tabpanel', { name: 'Configuration' })
            .locator('select')
            .selectOption('0');
        await dialog(page).getByPlaceholder('Smoothing factor').fill('3');
        await apply.click();
        await waitForContours(page, 2);
        expect(await contour(page)).toMatchObject({
            levels: [0.04, 0.1],
            smoothingMode: 0,
            smoothingFactor: 3,
        });
        await expect(apply).toBeDisabled();
        await expect(clear).toBeEnabled();
        await closeDialog(page);
        await expect(viewer(page)).toHaveScreenshot('contour-applied.png');
        await openDialog(page);

        await clear.click();
        await expect
            .poll(() => contour(page))
            .toMatchObject({ enabled: false, progress: -1, vertices: 0 });
        await expect(apply).toBeEnabled();
        await closeDialog(page);
        await expect(viewer(page)).toHaveScreenshot('contour-cleared.png');
        await openDialog(page);
        await apply.click();
        await waitForContours(page, 2);
    });

    test('Styling changes rendered color and dash mode', async ({ page }) => {
        await loadCube(page);
        await openDialog(page);
        const input = dialog(page)
            .getByTestId('contour-config-level-input-form')
            .locator('input');
        for (const level of [
            '-0.0221',
            '0.0412',
            '0.0566',
            '0.0828',
            '0.11',
            '0.14',
            '0.19',
            '0.21',
        ]) {
            await input.fill(level);
            await input.press('Enter');
        }
        await expect(tags(page)).toHaveCount(8);
        await dialog(page)
            .getByTestId('contour-dailog-config-tab-title')
            .click();
        await dialog(page)
            .getByRole('tabpanel', { name: 'Configuration' })
            .locator('select')
            .selectOption('2');
        await dialog(page).getByPlaceholder('Smoothing factor').fill('4');
        await dialog(page).getByTestId('contour-config-apply-button').click();
        await waitForContours(page, 8);
        expect((await contour(page)).negativeVertices).toBeGreaterThan(0);
        await dialog(page)
            .getByTestId('contour-dailog-styling-tab-title')
            .click();
        const style = dialog(page).getByRole('tabpanel', { name: 'Styling' });
        await expect(style.getByTestId('contour-thickness-input')).toHaveValue(
            '1',
        );
        await style
            .getByTestId('contour-thickness-input-increment-button')
            .click();
        await expect(style.getByTestId('contour-thickness-input')).toHaveValue(
            '1.5',
        );
        await style.getByTestId('contour-thickness-input').fill('3');
        await expect(
            style.getByRole('button', { name: 'Negative only' }),
        ).toBeVisible();
        await style.locator('.color-swatch-button').click();
        await page.getByTitle('#FFFFFF').click();
        await page.keyboard.press('Escape');
        await closeDialog(page);
        expect((await contour(page)).dashMode).toBe('Negative only');
        await expect(viewer(page)).toHaveScreenshot(
            'contour-white-negative-only.png',
        );
        const negativeOnlyPixels = await contourPixels(page);

        await openDialog(page);
        await dialog(page)
            .getByTestId('contour-dailog-styling-tab-title')
            .click();
        await style.getByRole('button', { name: 'Negative only' }).click();
        await page.getByRole('menuitem', { name: 'None', exact: true }).click();
        await expect(
            style.getByRole('button', { name: 'None', exact: true }),
        ).toBeVisible();
        await closeDialog(page);
        expect((await contour(page)).dashMode).toBe('None');
        await expect(viewer(page)).toHaveScreenshot('contour-white-solid.png');
        const solidPixels = await contourPixels(page);
        expect(solidPixels).not.toBe(negativeOnlyPixels);

        await openDialog(page);
        await dialog(page)
            .getByTestId('contour-dailog-styling-tab-title')
            .click();
        await style.getByRole('button', { name: 'None', exact: true }).click();
        await page
            .getByRole('menuitem', { name: 'Dashed', exact: true })
            .click();
        await expect(
            style.getByRole('button', { name: 'Dashed' }),
        ).toBeVisible();
        await closeDialog(page);
        expect((await contour(page)).dashMode).toBe('Dashed');
        await expect(viewer(page)).toHaveScreenshot('contour-white-dashed.png');
        expect(await contourPixels(page)).not.toBe(solidPixels);
        await expect.poll(() => whiteContourPixels(page)).toBeGreaterThan(0);

        await openDialog(page);
        await dialog(page)
            .getByTestId('contour-dailog-styling-tab-title')
            .click();
        await style.locator('select').selectOption('1');
        await style.getByTestId('colormap-dropdown').click();
        await page.getByRole('menuitem', { name: 'tab10' }).click();
        await style
            .getByTestId('contour-invert-colormap-toggle')
            .locator('..')
            .locator('.bp6-control-indicator')
            .click();
        await expect(
            style.getByTestId('contour-invert-colormap-toggle'),
        ).toBeChecked();
        await style.getByRole('spinbutton', { name: 'Bias' }).fill('-0.1');
        await style.getByRole('spinbutton', { name: 'Contrast' }).fill('1.1');
        await expect(
            style.getByRole('spinbutton', { name: 'Bias' }),
        ).toHaveValue('-0.1');
        await expect(
            style.getByRole('spinbutton', { name: 'Contrast' }),
        ).toHaveValue('1.1');
        await closeDialog(page);
        await expect(viewer(page)).toHaveScreenshot('contour-mapped.png');
        expect((await contour(page)).vertices).toBeGreaterThan(0);
    });

    test('Spatial matching projects contours onto the reference viewer', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.loadImage('matching-cube.fits', true);
        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Image List Widget',
        ]);
        const imageList = page.locator('.layer-list-widget').last();
        const matching = imageList.getByTestId('image-list-0-matching-xy');
        const target = imageList.getByTestId('image-list-1-image-name');
        const state = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                const [reference, target] = app.frames;
                return {
                    active: app.activeFrame?.filename,
                    source: app.contourDataSource?.filename,
                    locked: app.isFrameLockedToContour,
                    spatial: target.spatialReference?.filename ?? null,
                    transform: !!target.spatialTransform,
                    visible: target.contourConfig.isVisible,
                    onReference: app.contourFrames
                        .get(reference)
                        ?.map((frame: any) => frame.filename),
                };
            });

        if ((await state()).spatial) await matching.click();
        await expect.poll(state).toMatchObject({ spatial: null });
        await target.click();
        await expect
            .poll(state)
            .toMatchObject({ active: 'matching-cube.fits' });
        await openDialog(page);
        const source = dialog(page).getByTestId('contour-data-source-dropdown');
        await source.selectOption({ label: '0: cube.fits' });
        await expect.poll(state).toMatchObject({
            active: 'cube.fits',
            source: 'cube.fits',
            locked: true,
        });
        await dialog(page).locator('.source-menu .lock-button').click();
        await expect.poll(state).toMatchObject({ locked: false });
        await source.selectOption({ label: '1: matching-cube.fits' });
        await expect.poll(state).toMatchObject({
            active: 'cube.fits',
            source: 'matching-cube.fits',
        });
        await dialog(page)
            .getByTestId('contour-dailog-styling-tab-title')
            .click();
        await dialog(page).locator('.color-swatch-button').click();
        await page.getByTitle('#FFFFFF').click();
        await page.keyboard.press('Escape');
        await dialog(page)
            .getByTestId('contour-dailog-level-tab-title')
            .click();
        const input = dialog(page)
            .getByTestId('contour-config-level-input-form')
            .locator('input');
        for (const level of ['0', '3']) {
            await input.fill(level);
            await input.press('Enter');
        }
        await dialog(page).getByTestId('contour-config-apply-button').click();
        await waitForContours(page, 2, 1);
        await closeDialog(page);
        await expect.poll(state).toMatchObject({ active: 'cube.fits' });
        await expect.poll(state).toMatchObject({ onReference: [] });
        const unmatchedPixels = await contourPixels(page);
        await matching.click();
        await expect.poll(state).toMatchObject({
            spatial: 'cube.fits',
            transform: true,
            onReference: ['matching-cube.fits'],
        });
        await expect.poll(() => contourPixels(page)).not.toBe(unmatchedPixels);
        expect(await whiteContourPixels(page)).toBeGreaterThan(0);
        await carta.closeWidget('layer-list');
        await page.mouse.move(0, 0);
        await expect(page.locator('.image-toolbar').first()).toHaveCSS(
            'opacity',
            '0',
        );
        await expect(viewer(page)).toHaveScreenshot(
            'contour-spatial-matched.png',
        );

        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Image List Widget',
        ]);
        const reopened = page.locator('.layer-list-widget').last();
        const visibility = reopened.getByRole('button', {
            name: 'C',
            exact: true,
        });
        await visibility.click();
        await expect.poll(state).toMatchObject({
            visible: false,
            onReference: [],
        });
        await expect.poll(() => contourPixels(page)).toBe(unmatchedPixels);
        await visibility.click();
        await expect.poll(state).toMatchObject({
            visible: true,
            onReference: ['matching-cube.fits'],
        });
        await expect.poll(() => contourPixels(page)).not.toBe(unmatchedPixels);
        await reopened.getByTestId('image-list-0-matching-xy').click();
        await expect.poll(state).toMatchObject({
            spatial: null,
            onReference: [],
        });
        await expect.poll(() => contourPixels(page)).toBe(unmatchedPixels);
        await reopened.getByTestId('image-list-1-image-name').click();
        await expect
            .poll(state)
            .toMatchObject({ active: 'matching-cube.fits' });
        expect((await contour(page, 1)).vertices).toBeGreaterThan(0);
        await carta.closeWidget('layer-list');
        await page.mouse.move(0, 0);
        await expect(page.locator('.image-toolbar').first()).toHaveCSS(
            'opacity',
            '0',
        );
        await expect(viewer(page)).toHaveScreenshot('contour-spatial-own.png');
    });

    test('Spectral matching updates contour channel without spatial overlay', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.loadImage('matching-cube.fits', true);
        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Image List Widget',
        ]);
        const imageList = page.locator('.layer-list-widget').last();
        const spatial = imageList.getByTestId('image-list-0-matching-xy');
        const spectral = imageList.getByTestId('image-list-0-matching-z');
        const reference = imageList.getByTestId('image-list-0-image-name');
        const target = imageList.getByTestId('image-list-1-image-name');
        const state = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                const [reference, target] = app.frames;
                return {
                    active: app.activeFrame?.filename,
                    referenceChannel: reference.channel,
                    targetChannel: target.channel,
                    spatial: target.spatialReference?.filename ?? null,
                    spectral: target.spectralReference?.filename ?? null,
                    onReference: app.contourFrames
                        .get(reference)
                        ?.map((frame: any) => frame.filename),
                };
            });
        if ((await state()).spatial) await spatial.click();
        if ((await state()).spectral) await spectral.click();
        await expect
            .poll(state)
            .toMatchObject({ spatial: null, spectral: null });
        await target.click();
        await openDialog(page);
        await dialog(page)
            .getByTestId('contour-dailog-styling-tab-title')
            .click();
        await dialog(page).locator('.color-swatch-button').click();
        await page.getByTitle('#FFFFFF').click();
        await page.keyboard.press('Escape');
        await dialog(page)
            .getByTestId('contour-dailog-level-tab-title')
            .click();
        const input = dialog(page)
            .getByTestId('contour-config-level-input-form')
            .locator('input');
        for (const level of ['0', '3', '10', '12']) {
            await input.fill(level);
            await input.press('Enter');
        }
        await dialog(page).getByTestId('contour-config-apply-button').click();
        await waitForContours(page, 4, 1);
        await closeDialog(page);
        const channelZeroPixels = await contourPixels(page);
        await reference.click();
        await expect.poll(state).toMatchObject({
            active: 'cube.fits',
            onReference: [],
        });
        const referencePixels = await contourPixels(page);

        await spectral.click();
        await expect.poll(state).toMatchObject({
            spatial: null,
            spectral: 'cube.fits',
            onReference: [],
        });
        await page.evaluate(() => (window as any).app.frames[0].setChannel(4));
        await expect.poll(state).toMatchObject({
            referenceChannel: 4,
            targetChannel: 2,
            onReference: [],
        });
        await expect.poll(() => contourPixels(page)).toBe(referencePixels);
        await target.click();
        await expect
            .poll(state)
            .toMatchObject({ active: 'matching-cube.fits' });
        await expect
            .poll(() => contourPixels(page))
            .not.toBe(channelZeroPixels);
        await expect.poll(() => whiteContourPixels(page)).toBeGreaterThan(0);
        await carta.closeWidget('layer-list');
        await page.mouse.move(0, 0);
        await expect(page.locator('.image-toolbar').first()).toHaveCSS(
            'opacity',
            '0',
        );
        await expect(viewer(page)).toHaveScreenshot(
            'contour-spectral-channel-2.png',
        );
        const matchedPixels = await contourPixels(page);

        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Image List Widget',
        ]);
        const reopened = page.locator('.layer-list-widget').last();
        await reopened.getByTestId('image-list-0-matching-z').click();
        await expect.poll(state).toMatchObject({ spectral: null });
        await reopened.getByTestId('image-list-0-image-name').click();
        await page.evaluate(() => (window as any).app.frames[0].setChannel(3));
        await expect.poll(state).toMatchObject({
            referenceChannel: 3,
            targetChannel: 2,
        });
        await reopened.getByTestId('image-list-1-image-name').click();
        await expect
            .poll(state)
            .toMatchObject({ active: 'matching-cube.fits' });
        await expect.poll(() => contourPixels(page)).toBe(matchedPixels);
    });

    test('Spatial and spectral matching project contours together', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.loadImage('matching-cube.fits', true);
        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Image List Widget',
        ]);
        const imageList = page.locator('.layer-list-widget').last();
        const spatial = imageList.getByTestId('image-list-0-matching-xy');
        const spectral = imageList.getByTestId('image-list-0-matching-z');
        const reference = imageList.getByTestId('image-list-0-image-name');
        const target = imageList.getByTestId('image-list-1-image-name');
        const state = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                const [reference, target] = app.frames;
                return {
                    active: app.activeFrame?.filename,
                    referenceChannel: reference.channel,
                    targetChannel: target.channel,
                    spatial: target.spatialReference?.filename ?? null,
                    spectral: target.spectralReference?.filename ?? null,
                    onReference: app.contourFrames
                        .get(reference)
                        ?.map((frame: any) => frame.filename),
                };
            });

        if ((await state()).spatial) await spatial.click();
        if ((await state()).spectral) await spectral.click();
        await expect
            .poll(state)
            .toMatchObject({ spatial: null, spectral: null });
        await target.click();
        await openDialog(page);
        await dialog(page)
            .getByTestId('contour-dailog-styling-tab-title')
            .click();
        await dialog(page).locator('.color-swatch-button').click();
        await page.getByTitle('#FFFFFF').click();
        await page.keyboard.press('Escape');
        await dialog(page)
            .getByTestId('contour-dailog-level-tab-title')
            .click();
        const input = dialog(page)
            .getByTestId('contour-config-level-input-form')
            .locator('input');
        for (const level of ['0', '3', '10', '12']) {
            await input.fill(level);
            await input.press('Enter');
        }
        await dialog(page).getByTestId('contour-config-apply-button').click();
        await waitForContours(page, 4, 1);
        await closeDialog(page);
        await reference.click();
        await expect.poll(state).toMatchObject({
            active: 'cube.fits',
            onReference: [],
        });
        const unmatchedPixels = await contourPixels(page);

        await spatial.click();
        await expect.poll(state).toMatchObject({
            spatial: 'cube.fits',
            spectral: null,
            onReference: ['matching-cube.fits'],
        });
        await spectral.click();
        await expect.poll(state).toMatchObject({
            spatial: 'cube.fits',
            spectral: 'cube.fits',
            onReference: ['matching-cube.fits'],
            referenceChannel: 0,
            targetChannel: 0,
        });

        await page.evaluate(() => (window as any).app.frames[0].setChannel(4));
        await expect.poll(state).toMatchObject({
            spatial: 'cube.fits',
            spectral: 'cube.fits',
            referenceChannel: 4,
            targetChannel: 2,
            onReference: ['matching-cube.fits'],
        });
        await expect.poll(() => contourPixels(page)).not.toBe(unmatchedPixels);
        await expect.poll(() => whiteContourPixels(page)).toBeGreaterThan(0);
        await carta.closeWidget('layer-list');
        await page.mouse.move(0, 0);
        await expect(page.locator('.image-toolbar').first()).toHaveCSS(
            'opacity',
            '0',
        );
        await expect(viewer(page)).toHaveScreenshot(
            'contour-spatial-spectral-matched.png',
        );

        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Image List Widget',
        ]);
        const reopened = page.locator('.layer-list-widget').last();
        await reopened.getByTestId('image-list-0-matching-z').click();
        await expect.poll(state).toMatchObject({
            spatial: 'cube.fits',
            spectral: null,
            targetChannel: 2,
            onReference: ['matching-cube.fits'],
        });
        await expect.poll(() => whiteContourPixels(page)).toBeGreaterThan(0);
        await reopened.getByTestId('image-list-0-matching-xy').click();
        await expect.poll(state).toMatchObject({
            spatial: null,
            spectral: null,
            onReference: [],
        });
        await expect.poll(() => contourPixels(page)).toBe(unmatchedPixels);
        await reopened.getByTestId('image-list-1-image-name').click();
        await expect
            .poll(state)
            .toMatchObject({ active: 'matching-cube.fits', targetChannel: 2 });
        expect((await contour(page, 1)).vertices).toBeGreaterThan(0);
    });

    test('Cube histogram, level removal, and smoothing update the viewer', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await openDialog(page);
        const histogram = dialog(page).getByRole('button', {
            name: 'Per-channel',
        });
        await histogram.click();
        await page.getByRole('menuitem', { name: 'Per-cube' }).click();
        const warning = page.getByText(
            'Calculating a cube histogram may take a long time',
            {
                exact: false,
            },
        );
        await expect(warning).toBeVisible();
        await page.getByRole('button', { name: 'Cancel' }).click();
        await expect(histogram).toBeVisible();
        await histogram.click();
        await page.getByRole('menuitem', { name: 'Per-cube' }).click();
        await page
            .getByRole('alertdialog')
            .getByRole('button', { name: 'OK' })
            .click();
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const config = (window as any).app.frames[0].renderConfig;
                    return [
                        config.isUsingCubeHistogramContours,
                        config.cubeHistogramProgress,
                    ];
                }),
            )
            .toEqual([true, 1]);
        // The plot's save and table buttons show only while the mouse is over
        // it, and the snapshot includes them.
        await dialog(page).locator('.histogram-plot').hover();
        await expect(
            dialog(page).locator('.histogram-plot canvas').first(),
        ).toHaveScreenshot('contour-cube-histogram.png');
        await dialog(page).getByRole('button', { name: 'Per-cube' }).click();
        await page.getByRole('menuitem', { name: 'Per-channel' }).click();

        const input = dialog(page)
            .getByTestId('contour-config-level-input-form')
            .locator('input');
        for (const level of ['0', '1.5', '3']) {
            await input.fill(level);
            await input.press('Enter');
        }
        await expect(tags(page)).toHaveCount(3);
        await tags(page)
            .last()
            .getByRole('button', { name: 'Remove tag' })
            .click();
        await expect(tags(page)).toHaveCount(2);
        await dialog(page)
            .getByTestId('contour-dailog-config-tab-title')
            .click();
        const smoothing = dialog(page)
            .getByRole('tabpanel', { name: 'Configuration' })
            .locator('select');
        await smoothing.selectOption('1');
        await dialog(page).getByPlaceholder('Smoothing factor').fill('3');
        await dialog(page).getByTestId('contour-config-apply-button').click();
        await waitForContours(page, 2);
        expect(await contour(page)).toMatchObject({
            levels: [0, 1.5],
            smoothingMode: 1,
            smoothingFactor: 3,
        });
        await closeDialog(page);
        await expect(viewer(page)).toHaveScreenshot('contour-block.png');
        const blockPixels = await contourPixels(page);

        await openDialog(page);
        await dialog(page)
            .getByTestId('contour-dailog-config-tab-title')
            .click();
        await smoothing.selectOption('2');
        await dialog(page).getByTestId('contour-config-apply-button').click();
        await expect
            .poll(() => contour(page))
            .toMatchObject({ smoothingMode: 2, progress: 1 });
        await closeDialog(page);
        await expect.poll(() => contourPixels(page)).not.toBe(blockPixels);
        await expect(viewer(page)).toHaveScreenshot('contour-gaussian.png');
    });

    test('Exports keep the dashes of the screen at every resolution', async ({
        page,
    }, testInfo) => {
        // Issue CARTAvis/carta-frontend#3152: the dash length was scaled by the
        // export resolution twice, through the zoom level and the pixel ratio.
        // At zoom 4 the 200% export drew dashes twice as long as the screen,
        // and the 400% export drew them 4/3 as long.
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('contour-dashes.fits');
        await showDashImage(page);
        await applyDashedContour(page);
        await expectExportsKeepDashes(page, testInfo);
    });

    test('Exports of a spatially matched image keep the dashes of the screen', async ({
        page,
    }, testInfo) => {
        // The dashes of a matched image follow the zoom of its reference, which
        // an export scales too (CARTAvis/carta-frontend#3152).
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('contour-dashes.fits');
        await carta.loadImage('contour-dashes-matched.fits', true);
        await showDashImage(page);

        const state = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                const matched = app.frames[1];
                return {
                    active: app.activeFrame?.filename,
                    reference: matched.spatialReference?.filename ?? null,
                    referenceZoom: matched.spatialReference?.zoomLevel,
                    scale: matched.spatialTransform?.scale,
                };
            });
        if (!(await state()).reference) {
            await carta.selectMenuItem('Widgets', [
                'Info Panels',
                'Image List Widget',
            ]);
            const imageList = page.locator('.layer-list-widget').last();
            await imageList.getByTestId('image-list-1-matching-xy').click();
            await imageList.getByTestId('image-list-1-image-name').click();
            await carta.closeWidget('layer-list');
        }
        const matched = {
            active: 'contour-dashes-matched.fits',
            reference: 'contour-dashes.fits',
            referenceZoom: 4,
            // Its pixels are half as wide as those of the reference.
            scale: expect.closeTo(0.5, 3),
        };
        await expect.poll(state).toEqual(matched);

        await applyDashedContour(page, 1);
        await expectExportsKeepDashes(page, testInfo);
    });

    test('Data source dropdown lists images as index: filename and switches source', async ({
        page,
    }, testInfo) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.loadImage('matching-cube.fits', true);
        await openDialog(page);

        const state = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                return {
                    active: app.activeFrame?.filename,
                    source: app.contourDataSource?.filename,
                    locked: app.isFrameLockedToContour,
                };
            });

        const source = dialog(page)
            .locator('.source-menu')
            .getByRole('combobox');
        await expect(source).toBeVisible();
        await expect(source).toHaveAttribute(
            'data-testid',
            'contour-data-source-dropdown',
        );
        await expect(source.locator('option')).toHaveText([
            '0: cube.fits',
            '1: matching-cube.fits',
        ]);
        await expect(source.locator('option:checked')).toHaveText(
            '1: matching-cube.fits',
        );

        await source.selectOption({ label: '0: cube.fits' });
        await expect.poll(state).toMatchObject({
            active: 'cube.fits',
            source: 'cube.fits',
            locked: true,
        });

        await dialog(page).locator('.source-menu .lock-button').click();
        await expect.poll(state).toMatchObject({ locked: false });
        await source.selectOption({ label: '1: matching-cube.fits' });
        await expect.poll(state).toMatchObject({
            active: 'cube.fits',
            source: 'matching-cube.fits',
        });

        await testInfo.attach('contour-data-source-dropdown', {
            body: await dialog(page).screenshot(),
            contentType: 'image/png',
        });
    });
});

test('The histogram export of the dialog names the image and the channel', async ({
    page,
}, testInfo) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    await page.evaluate(() => (window as any).app.frames[0].setChannel(2));
    await expect
        .poll(() => page.evaluate(() => (window as any).app.frames[0].channel))
        .toBe(2);
    await carta.loadImage('matching-cube.fits', true);
    await openDialog(page);
    const source = dialog(page).getByTestId('contour-data-source-dropdown');
    await expect(source.locator('option:checked')).toHaveText(
        '1: matching-cube.fits',
    );
    await dialog(page).locator('.source-menu .lock-button').click();
    await source.selectOption({ label: '0: cube.fits' });
    const plot = dialog(page).locator('.line-plot-component').first();
    await plot.hover();
    const downloading = page.waitForEvent('download');
    await plot.locator('[data-icon="th"]').click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(
        /^cube\.fits-channel-2-histogram-.*\.tsv$/,
    );
    const file = testInfo.outputPath('histogram.tsv');
    await download.saveAs(file);
    const rows = (await readFile(file, 'utf8')).trim().split('\n');
    // Channel 2 has 16 zeroes in column 2 and 15 samples per row
    // of 4*(1+y/16), except for one NaN in row 1. Two rows per bin.
    const counts = [16, 0, 0, 0, 0, 0, 0, 0, 29, 30, 30, 30, 30, 30, 30, 30];
    expect(
        rows
            .filter((row) => !row.startsWith('#'))
            .map((row) => row.split('\t').map(Number)),
    ).toEqual(counts.map((count, i) => [((i + 0.5) * 7.75) / 16, count]));
    expect(rows[0]).toBe('# cube.fits channel 2 histogram');
});

test('SVG closes the Gaussian contour seam and leaves the edge contour open', async ({
    page,
}, testInfo) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    test.skip(
        !(await page.evaluate(
            () => typeof (window as any).app.exportSvgImage === 'function',
        )),
        'Requires SVG image export',
    );
    for (const [file, level, closed] of [
        ['gaussian-rectangular.fits', 1, true],
        ['contour-dashes.fits', 11.5, false],
    ] as const) {
        await carta.loadImage(file);
        await page.evaluate(async (level) => {
            const app = (window as any).app;
            const frame = app.activeFrame;
            app.setContourDataSource(frame);
            const config = frame.contourConfig;
            config.setContourConfiguration([level], 0, 1);
            config.setColormapEnabled(false);
            config.setColor('#00ff00');
            await frame.applyContours();
        }, level);
        await waitForContours(page, 1);
        const downloading = page.waitForEvent('download');
        await page.evaluate(() => (window as any).app.exportSvgImage(1));
        const output = testInfo.outputPath(file + '.svg');
        await (await downloading).saveAs(output);
        const svg = await readFile(output, 'utf8');
        const paths = Array.from(
            svg.matchAll(/<path[^>]*\sd="([^"]*)"[^>]*>/g),
        ).filter(([path]) => /rgba?\(0, 255, 0/.test(path));
        expect(paths).toHaveLength(1);
        const d = paths[0][1];
        const points = Array.from(
            d.matchAll(/[ML]([-\d.]+),([-\d.]+)/g),
            (m) => [Number(m[1]), Number(m[2])],
        );
        expect(points.length).toBeGreaterThan(10);
        const [x, y] = points[0];
        const [u, v] = points.at(-1)!;
        if (closed) expect(Math.hypot(x - u, y - v)).toBeLessThan(1);
        else {
            expect(Math.abs(x - u)).toBeGreaterThan(100);
            expect(points.every((p) => p[1] === y)).toBe(true);
        }
        expect(/[zZ]\s*$/.test(d)).toBe(closed);
    }
});
