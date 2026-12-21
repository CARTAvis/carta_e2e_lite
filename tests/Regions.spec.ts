import { expect, test, type Page } from '../fixtures';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fixtureBrowserPath, PlaywrightDevPage } from '../utilities';

async function regionRgbCount(page: Page, rgb: [number, number, number]) {
    return page.evaluate((rgb) => {
        let matches = 0;
        document.querySelectorAll('.region-stage canvas').forEach((canvas) => {
            const context = (canvas as HTMLCanvasElement).getContext('2d');
            if (!context) return;
            const pixels = context.getImageData(
                0,
                0,
                context.canvas.width,
                context.canvas.height,
            ).data;
            for (let i = 0; i < pixels.length; i += 4) {
                if (
                    pixels[i] === rgb[0] &&
                    pixels[i + 1] === rgb[1] &&
                    pixels[i + 2] === rgb[2] &&
                    pixels[i + 3] > 0
                )
                    matches++;
            }
        });
        return matches;
    }, rgb);
}

async function setCoordinateSystem(page: Page, system: 'WCS' | 'IMG') {
    await page.getByTestId('viewer-div').hover();
    await page.getByTestId('overlay-coordinate-button').click();
    await page
        .locator('.bp6-popover-content .bp6-menu-item')
        .filter({ hasText: new RegExp(`^${system}$`) })
        .click();
    await expect
        .poll(() =>
            page.evaluate(
                () => (window as any).app.overlaySettings.isImgCoordinates,
            ),
        )
        .toBe(system === 'IMG');
}

// The Size cell of a Region List row, and whether its text fits without being cut off.
async function regionListSize(page: Page, rowIndex: number) {
    return page
        .getByTestId('region-list-table')
        .getByTestId(`region-list-table-row-${rowIndex}`)
        .locator(':scope > .cell')
        .nth(7)
        .evaluate((cell) => ({
            text: (cell as HTMLElement).innerText.replace(/\s*\n\s*/g, ' | '),
            fits: cell.scrollWidth <= cell.clientWidth,
        }));
}

test.describe('Regions', () => {
    test('Rectangle name and style edits update the viewer and profiler; invalid edits and locked deletion are rejected', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('HD163296_13CO_2-1_subimage.fits');

        const viewer = page.getByTestId('viewer-div');
        const canvas = page
            .locator('.region-stage > .konvajs-content > canvas')
            .first();
        const box = await canvas.boundingBox();
        expect(box).not.toBeNull();
        await page.getByTestId('rectangle-region-shortcut-button').click();
        await canvas.dragTo(canvas, {
            sourcePosition: { x: box!.width * 0.35, y: box!.height * 0.35 },
            targetPosition: { x: box!.width * 0.65, y: box!.height * 0.65 },
        });

        const region = () =>
            page.evaluate(() => {
                const r = (
                    window as any
                ).app.activeFrame.regionSet.regions.find(
                    (r: any) => r.regionId === 1,
                );
                return (
                    r && {
                        name: r.nameString,
                        width: r.size.x,
                        color: r.color,
                        lineWidth: r.lineWidth,
                        opacity: r.opacity,
                        locked: r.isLocked,
                        center: r.center,
                    }
                );
            });
        await expect.poll(region).toMatchObject({ opacity: 1, locked: false });
        await page.getByTestId('region-list-0-header-title').click();
        const list = page.getByTestId('region-list-table');
        const row = list.getByTestId('region-list-table-row-2');
        await expect(row).toContainText('Rectangle');
        await row.click();
        await expect(row).toHaveClass(/active/);
        await expect(list).toHaveScreenshot('region-list-selected.png');
        await expect(viewer.locator('.image-ratio-popup')).toHaveCSS(
            'opacity',
            '0',
        );
        await expect(viewer).toHaveScreenshot('region-created.png');

        await page.locator('#SpectralProfilerButton').click();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        await page
            .getByTestId('spectral-profiler-region-dropdown-region-1')
            .click();
        await expect(
            profiler.getByTestId('spectral-profiler-region-dropdown'),
        ).toContainText('Region 1');
        await page.keyboard.press('Escape');
        const plot = page
            .locator(
                '.spectral-profiler-widget .line-plot-component .annotation-stage canvas',
            )
            .first();
        await expect(plot).toBeVisible();
        await expect(plot).toHaveScreenshot('region-profile.png', {
            maxDiffPixelRatio: 0.02,
        });

        await row.dblclick();
        const dialog = page.locator('.region-dialog');
        await expect(dialog).toBeVisible();
        const name = dialog.getByPlaceholder('Enter a region name');
        await name.fill('Science ROI');
        const imageCoordinates = dialog
            .getByRole('radiogroup')
            .getByText('Image');
        await imageCoordinates.click();
        const width = dialog.getByRole('spinbutton', { name: 'Width' });
        await width.fill('80');
        await width.press('Tab');
        await expect
            .poll(region)
            .toMatchObject({ name: 'Science ROI', width: 80 });
        await expect(dialog.locator('.bp6-dialog-header')).toContainText(
            'Science ROI',
        );
        await expect(row).toContainText('Science ROI');

        await dialog.getByTestId('region-dialog-styling-tab-title').click();
        await dialog.locator('.color-swatch-button').click();
        await page.getByTitle('#FFFFFF').click();
        await page.keyboard.press('Escape');
        const lineWidth = dialog.getByTestId('region-dialog-line-width-input');
        await lineWidth.fill('5');
        await lineWidth.press('Tab');
        await expect
            .poll(region)
            .toMatchObject({ color: '#ffffff', lineWidth: 5 });
        await expect
            .poll(() => regionRgbCount(page, [255, 255, 255]))
            .toBeGreaterThan(0);

        await dialog.getByTestId('region-dialog-config-tab-title').click();

        await width.fill('-5');
        await width.press('Tab');
        await expect.poll(async () => (await region()).width).toBe(80);

        await page.getByTestId('region-dialog-header-close-button').click();
        await expect(viewer).toHaveScreenshot('region-edited.png');
        await expect(plot).toHaveScreenshot('region-profile-edited.png', {
            maxDiffPixelRatio: 0.02,
        });
        await row.dblclick();

        await dialog.getByTestId('region-dialog-focus-button').click();
        await expect
            .poll(async () => {
                const { center } = await region();
                return page
                    .evaluate(() => (window as any).app.activeFrame.center)
                    .then((frameCenter) => ({
                        dx: Math.abs(frameCenter.x - center.x),
                        dy: Math.abs(frameCenter.y - center.y),
                    }));
            })
            .toMatchObject({ dx: 0, dy: 0 });
        await dialog.getByTestId('region-dialog-export-button').click();
        const exportDialog = page.getByTestId('file-browser-dialog');
        await expect(exportDialog).toBeVisible();
        await page
            .getByTestId('file-browser-dialog-header-close-button')
            .click();

        await dialog.getByTestId('region-dialog-lock-button').click();
        await expect.poll(region).toMatchObject({ locked: true });
        await expect(
            dialog.getByTestId('region-dialog-delete-button'),
        ).toBeDisabled();
        await dialog.getByTestId('region-dialog-lock-button').click();
        await dialog.getByTestId('region-dialog-visibility-button').click();
        await expect
            .poll(region)
            .toMatchObject({ opacity: 0.5, locked: false });
        await dialog.getByTestId('region-dialog-visibility-button').click();
        await expect.poll(region).toMatchObject({ opacity: 0 });
        await dialog.getByTestId('region-dialog-visibility-button').click();
        await expect.poll(region).toMatchObject({ opacity: 1 });

        await dialog.getByTestId('region-dialog-delete-button').click();
        await expect.poll(region).toBeFalsy();
        await expect(row).toHaveCount(0);
        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        await expect(
            page.getByTestId('spectral-profiler-region-dropdown-region-1'),
        ).toHaveCount(0);
    });

    test('Rectangle corners refuse a world coordinate outside the projection', async ({
        page,
    }) => {
        // RA---SIN centered at RA 269.09, Dec -21.96. RA 5:56:21 (89.09 deg) at the same Dec is on the far side of
        // the sky. A corner there would move the rectangle center to about -9e307.
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('HD163296_13CO_2-1_subimage.fits');

        const canvas = page
            .locator('.region-stage > .konvajs-content > canvas')
            .first();
        const box = await canvas.boundingBox();
        expect(box).not.toBeNull();
        await page.getByTestId('rectangle-region-shortcut-button').click();
        await canvas.dragTo(canvas, {
            sourcePosition: { x: box!.width * 0.35, y: box!.height * 0.35 },
            targetPosition: { x: box!.width * 0.65, y: box!.height * 0.65 },
        });
        const geometry = () =>
            page.evaluate(() => {
                const r = (
                    window as any
                ).app.activeFrame.regionSet.regions.find(
                    (r: any) => r.regionId === 1,
                );
                return (
                    r && {
                        center: { x: r.center.x, y: r.center.y },
                        size: { x: r.size.x, y: r.size.y },
                    }
                );
            });
        await expect.poll(geometry).toBeTruthy();
        const validGeometry = await geometry();

        await page.getByTestId('region-list-0-header-title').click();
        await page
            .getByTestId('region-list-table')
            .getByTestId('region-list-table-row-2')
            .dblclick();
        const dialog = page.locator('.region-dialog');
        await expect(dialog).toBeVisible();
        await dialog.getByRole('radiogroup').getByText('World').click();
        for (const corner of [/^Bottom-left/, /^Top-right/]) {
            const cornerX = dialog
                .locator('.bp6-form-group')
                .filter({
                    has: page.locator('.bp6-label').filter({ hasText: corner }),
                })
                .getByRole('textbox')
                .first();
            const validX = await cornerX.inputValue();
            expect(validX).toMatch(/^\d+:\d+:\d+\.\d+$/);
            await cornerX.fill('5:56:21');
            await cornerX.press('Tab');
            await expect(cornerX).toHaveValue(validX);
            await expect.poll(geometry).toEqual(validGeometry);
        }
    });

    test('Creates every region shape and cancels an incomplete polygon', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');

        const canvas = page
            .locator('.region-stage > .konvajs-content > canvas')
            .first();
        const box = await canvas.boundingBox();
        expect(box).not.toBeNull();
        const center = { x: box!.width / 2, y: box!.height / 2 };
        const draw = async (type: string) => {
            await page.getByTestId(`${type}-region-shortcut-button`).click();
            if (type === 'point') {
                await canvas.click({ position: center });
            } else if (type === 'polygon' || type === 'polyline') {
                const vertices = [
                    { x: center.x - 100, y: center.y - 70 },
                    { x: center.x + 100, y: center.y - 70 },
                    { x: center.x + 30, y: center.y + 80 },
                ];
                for (const vertex of vertices)
                    await canvas.click({ position: vertex });
                await canvas.dblclick({ position: vertices[2] });
            } else {
                await canvas.dragTo(canvas, {
                    sourcePosition: {
                        x: center.x - 100,
                        y: center.y - 70,
                    },
                    targetPosition: {
                        x: center.x + 100,
                        y: center.y + 70,
                    },
                });
            }
        };

        for (const type of [
            'point',
            'line',
            'rectangle',
            'ellipse',
            'polygon',
            'polyline',
            'annulus',
        ]) {
            await draw(type);
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            (
                                window as any
                            ).app.activeFrame.regionSet.regions.filter(
                                (r: any) => r.regionId > 0 && !r.isTemporary,
                            ).length,
                    ),
                )
                .toBe(
                    [
                        'point',
                        'line',
                        'rectangle',
                        'ellipse',
                        'polygon',
                        'polyline',
                        'annulus',
                    ].indexOf(type) + 1,
                );
        }

        await page.getByTestId('region-list-0-header-title').click();
        const list = page.getByTestId('region-list-table');
        for (const [index, type] of [
            'Point',
            'Line',
            'Rectangle',
            'Ellipse',
            'Polygon',
            'Polyline',
            'Annulus',
        ].entries()) {
            await expect(
                list.getByTestId(`region-list-table-row-${index + 2}`),
            ).toContainText(type);
            await expect(
                list.getByTestId(`region-list-table-row-${index + 2}`),
            ).toContainText(`Region ${index + 1}`);
        }
        await expect
            .poll(() => regionRgbCount(page, [46, 230, 214]))
            .toBeGreaterThan(0);
        // The annulus Size cell shows both the outer and inner axes in full.
        const worldAxis = String.raw`\d+\.\d{4}"`;
        await expect
            .poll(() => regionListSize(page, 8))
            .toEqual({
                text: expect.stringMatching(
                    new RegExp(
                        `^${worldAxis} / ${worldAxis} \\| ${worldAxis} / ${worldAxis}$`,
                    ),
                ),
                fits: true,
            });
        await expect(list).toHaveScreenshot('all-region-shapes-list.png');

        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'all-region-shapes-viewer.png',
        );

        await page.getByTestId('polygon-region-shortcut-button').click();
        await canvas.click({
            position: { x: center.x - 60, y: center.y - 40 },
        });
        await canvas.click({
            position: { x: center.x + 60, y: center.y - 40 },
        });
        await page.keyboard.press('Escape');
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.activeFrame.regionSet.regions
                        .filter((r: any) => r.regionId > 0 || r.isTemporary)
                        .map((r: any) => ({
                            id: r.regionId,
                            temporary: r.isTemporary,
                        })),
                ),
            )
            .toEqual(
                Array.from({ length: 7 }, (_, index) => ({
                    id: index + 1,
                    temporary: false,
                })),
            );

        await page.locator('#SpectralProfilerButton').click();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        await page
            .getByTestId('spectral-profiler-region-dropdown-region-1')
            .click();
        await page.keyboard.press('Escape');
        const profile = page
            .locator(
                '.spectral-profiler-widget .line-plot-component .annotation-stage canvas',
            )
            .first();
        await expect(profile).toBeVisible();
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (
                            window as any
                        ).app.widgetsStore.spectralProfileWidgets.get(
                            'spectral-profiler-0',
                        )?.plotData?.data?.[0]?.length ?? 0,
                ),
            )
            .toBe(5);
        expect(
            await page.evaluate(() =>
                (window as any).app.widgetsStore.spectralProfileWidgets
                    .get('spectral-profiler-0')
                    ?.plotData?.data?.[0]?.every((point: any) =>
                        Number.isFinite(point.y),
                    ),
            ),
        ).toBe(true);
        await expect(profile).toHaveScreenshot(
            'all-region-shapes-profile.png',
            {
                maxDiffPixelRatio: 0.02,
            },
        );

        // In image coordinates, the center and the size are both in pixels.
        await carta.closeWidget('spectral-profiler');
        const listHeader = page.locator('.region-list-widget .row-header');
        await setCoordinateSystem(page, 'IMG');
        await expect(listHeader).toContainText('Pixel Center');
        await expect(listHeader).toContainText('Size (px)');
        const annulusPixels = await page.evaluate(() => {
            const r = (window as any).app.activeFrame.regionSet.regions.find(
                (item: any) => item.regionId === 7,
            );
            return {
                center: `(${r.center.x.toFixed(1)}, ${r.center.y.toFixed(1)})`,
                size: `${r.size.x.toFixed(1)} / ${r.innerSize.x.toFixed(1)} | ${r.size.y.toFixed(1)} / ${r.innerSize.y.toFixed(1)}`,
            };
        });
        await expect(list.getByTestId('region-list-table-row-8')).toContainText(
            annulusPixels.center,
        );
        await expect
            .poll(() => regionListSize(page, 8))
            .toEqual({ text: annulusPixels.size, fits: true });
        await expect
            .poll(async () => (await regionListSize(page, 4)).text)
            .toMatch(/^\(\d+\.\d, \d+\.\d\)$/);
        await setCoordinateSystem(page, 'WCS');
        await expect(listHeader).toContainText('Center');
        await expect(listHeader).not.toContainText('Size (px)');
    });

    test('Region list actions control regions and open import/export flows', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        const canvas = page
            .locator('.region-stage > .konvajs-content > canvas')
            .first();
        await page.getByTestId('point-region-shortcut-button').click();
        await canvas.click({ position: { x: 280, y: 220 } });
        await page.getByTestId('rectangle-region-shortcut-button').click();
        await canvas.dragTo(canvas, {
            sourcePosition: { x: 330, y: 250 },
            targetPosition: { x: 430, y: 350 },
        });

        await page.getByTestId('region-list-0-header-title').click();
        const widget = page.locator('.region-list-widget');
        const list = widget.getByTestId('region-list-table');
        const first = list.getByTestId('region-list-table-row-2');
        const second = list.getByTestId('region-list-table-row-3');
        await expect(first).toContainText('Point');
        await expect(second).toContainText('Rectangle');
        await first.click();
        await expect(first).toHaveClass(/active/);

        const state = (regionId: number) =>
            page.evaluate((regionId) => {
                const region = (
                    window as any
                ).app.activeFrame.regionSet.regions.find(
                    (r: any) => r.regionId === regionId,
                );
                return {
                    opacity: region.opacity,
                    locked: region.isLocked,
                };
            }, regionId);
        await first.locator('.cell').nth(1).click();
        await expect.poll(() => state(1)).toMatchObject({ opacity: 0.5 });
        await first.locator('.cell').nth(1).click();
        await expect.poll(() => state(1)).toMatchObject({ opacity: 0 });
        await first.locator('.cell').nth(1).click();
        await expect.poll(() => state(1)).toMatchObject({ opacity: 1 });
        await second.locator('.cell').nth(0).click();
        await expect.poll(() => state(2)).toMatchObject({ locked: true });
        await second.locator('.cell').nth(0).click();
        await expect.poll(() => state(2)).toMatchObject({ locked: false });

        const headerIcons = list
            .locator('.row-header .cell')
            .first()
            .locator('svg');
        await expect(headerIcons).toHaveCount(2);
        await headerIcons.nth(0).click();
        await expect.poll(() => state(1)).toMatchObject({ locked: true });
        await expect.poll(() => state(2)).toMatchObject({ locked: true });
        await headerIcons.nth(0).click();
        await expect.poll(() => state(1)).toMatchObject({ locked: false });
        await headerIcons.nth(1).click();
        await expect.poll(() => state(1)).toMatchObject({ opacity: 0.5 });
        await expect.poll(() => state(2)).toMatchObject({ opacity: 0.5 });
        await headerIcons.nth(1).click();
        await expect.poll(() => state(1)).toMatchObject({ opacity: 0 });
        await headerIcons.nth(1).click();
        await expect.poll(() => state(1)).toMatchObject({ opacity: 1 });

        const actions = widget.locator('.float .bp6-button');
        await expect(actions).toHaveCount(3);
        for (const index of [0, 1, 2])
            await expect(actions.nth(index)).toBeEnabled();
        for (const index of [1, 2]) {
            await actions.nth(index).click();
            const fileBrowser = page.getByTestId('file-browser-dialog');
            await expect(fileBrowser).toBeVisible();
            await page
                .getByTestId('file-browser-dialog-header-close-button')
                .click();
            await expect(fileBrowser).toBeHidden();
        }
        await first.locator('.cell').nth(3).click();
        const regionExportDialog = page.getByTestId('file-browser-dialog');
        await expect(regionExportDialog).toBeVisible();
        await page
            .getByTestId('file-browser-dialog-header-close-button')
            .click();
        await expect(regionExportDialog).toBeHidden();
        await actions.nth(0).click();
        await expect(
            page.getByText('Are you sure you want to delete all regions?'),
        ).toBeVisible();
        await page.getByRole('button', { name: 'Cancel' }).click();
        await expect.poll(() => state(1)).toMatchObject({ opacity: 1 });

        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'region-list-actions-viewer.png',
        );
        await page.locator('#SpectralProfilerButton').click();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        await page
            .getByTestId('spectral-profiler-region-dropdown-region-1')
            .click();
        await page.keyboard.press('Escape');
        await expect(
            page
                .locator(
                    '.spectral-profiler-widget .line-plot-component .annotation-stage canvas',
                )
                .first(),
        ).toHaveScreenshot('region-list-actions-profile.png', {
            maxDiffPixelRatio: 0.02,
        });
    });

    test('Saves regions to a file and loads them back into the image', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        const formats = [
            {
                fileName: 'regions-roundtrip-e2e.crtf',
                filePath: path.resolve(
                    __dirname,
                    '../test_data/regions-roundtrip-e2e.crtf',
                ),
                snapshot: 'region-load-save-crtf-viewer.png',
            },
            {
                fileName: 'regions-roundtrip-e2e.reg',
                filePath: path.resolve(
                    __dirname,
                    '../test_data/regions-roundtrip-e2e.reg',
                ),
                snapshot: 'region-load-save-ds9-viewer.png',
                ds9: true,
            },
        ];
        const regionDirectory = fixtureBrowserPath;
        for (const format of formats) rmSync(format.filePath, { force: true });

        try {
            await carta.goto();
            await carta.loadImage('cube.fits');

            const canvas = page
                .locator('.region-stage > .konvajs-content > canvas')
                .first();
            await page.getByTestId('rectangle-region-shortcut-button').click();
            await canvas.dragTo(canvas, {
                sourcePosition: { x: 330, y: 250 },
                targetPosition: { x: 430, y: 350 },
            });

            await page.getByTestId('region-list-0-header-title').click();
            const row = page
                .getByTestId('region-list-table')
                .getByTestId('region-list-table-row-2');
            await row.dblclick();
            const regionDialog = page.locator('.region-dialog');
            const regionName = regionDialog.getByPlaceholder(
                'Enter a region name',
            );
            await regionName.fill('Round Trip ROI');
            await regionName.press('Tab');
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            (window as any).app.activeFrame.regionSet.regions[1]
                                .nameString,
                    ),
                )
                .toBe('Round Trip ROI');
            const originalGeometry = await page.evaluate(() => {
                const region = (window as any).app.activeFrame.regionSet
                    .regions[1];
                const rounded = (value: number) =>
                    Math.round(value * 1000) / 1000;
                return {
                    center: {
                        x: rounded(region.center.x),
                        y: rounded(region.center.y),
                    },
                    size: {
                        x: rounded(region.size.x),
                        y: rounded(region.size.y),
                    },
                };
            });
            await page.getByTestId('region-dialog-header-close-button').click();

            const browser = page.getByTestId('file-browser-dialog');
            const directory = browser.getByPlaceholder(
                'Input directory path with respect to the top level folder',
            );
            for (const format of formats) {
                await page.getByRole('menuitem', { name: 'File' }).click();
                await page
                    .getByRole('menuitem', { name: 'Export Regions' })
                    .click();
                await expect(browser).toBeVisible();
                await browser.locator('.edit-path-button').click();
                await directory.fill(regionDirectory);
                await directory.press('Enter');
                if (format.ds9) {
                    await browser
                        .getByTestId('export-region-file-type-dropdown')
                        .click();
                    await page
                        .getByRole('menuitem', { name: 'DS9 region file' })
                        .click();
                }
                await browser
                    .getByPlaceholder('Enter file name')
                    .fill(format.fileName);
                await browser
                    .getByRole('button', { name: 'Export regions' })
                    .click();
                await expect(browser).toBeHidden();
                await expect.poll(() => existsSync(format.filePath)).toBe(true);
                expect(readFileSync(format.filePath, 'utf8')).toContain(
                    'Round Trip ROI',
                );
            }

            await row.dblclick();
            await page.getByTestId('region-dialog-delete-button').click();
            await expect(row).toHaveCount(0);
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            (window as any).app.activeFrame.regionSet.regions
                                .length,
                    ),
                )
                .toBe(1);

            for (const format of formats) {
                await page.getByRole('menuitem', { name: 'File' }).click();
                await page
                    .getByRole('menuitem', { name: 'Import Regions' })
                    .click();
                await expect(browser).toBeVisible();
                await browser.locator('.edit-path-button').click();
                await directory.fill(regionDirectory);
                await directory.press('Enter');
                await browser
                    .getByText(format.fileName, { exact: true })
                    .click();
                await expect(
                    browser.getByRole('button', { name: 'Load region' }),
                ).toBeEnabled();
                await browser
                    .getByRole('button', { name: 'Load region' })
                    .click();
                await expect(browser).toBeHidden();

                await expect
                    .poll(() =>
                        page.evaluate(() => {
                            const regions = (window as any).app.activeFrame
                                .regionSet.regions;
                            return regions
                                .filter((region: any) => region.regionId > 0)
                                .map((region: any) => {
                                    const rounded = (value: number) =>
                                        Math.round(value * 1000) / 1000;
                                    return {
                                        type: region.regionType,
                                        center: {
                                            x: rounded(region.center.x),
                                            y: rounded(region.center.y),
                                        },
                                        size: {
                                            x: rounded(region.size.x),
                                            y: rounded(region.size.y),
                                        },
                                        color: region.color,
                                    };
                                });
                        }),
                    )
                    .toMatchObject([
                        {
                            type: 3,
                            center: originalGeometry.center,
                            size: originalGeometry.size,
                            color: '#2EE6D6',
                        },
                    ]);
                await expect(row).toContainText('Rectangle');
                await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
                    format.snapshot,
                );

                await row.dblclick();
                await page.getByTestId('region-dialog-delete-button').click();
                await expect(row).toHaveCount(0);
            }
        } finally {
            for (const format of formats)
                rmSync(format.filePath, { force: true });
        }
    });

    test('Spatially matched images share region selection and profiler data', async ({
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

        const imageList = page
            .locator('[data-testid^="layer-list-"][data-testid$="-content"]')
            .filter({ has: page.locator('.layer-list-widget') })
            .last();
        const matching = imageList.getByTestId('image-list-0-matching-xy');
        await imageList.getByTestId('image-list-1-image-name').click();
        if (
            await page.evaluate(
                () => !!(window as any).app.frames[1].spatialReference,
            )
        )
            await matching.click();
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.frames[1].spatialReference
                            ?.filename ?? null,
                ),
            )
            .toBeNull();
        await matching.click();
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.frames[1].spatialReference
                            ?.filename ?? null,
                ),
            )
            .toBe('cube.fits');
        await carta.closeWidget('layer-list');
        await carta.closeWidget('region-list');

        const canvas = page
            .locator('.region-stage > .konvajs-content > canvas')
            .last();
        const box = await canvas.boundingBox();
        expect(box).not.toBeNull();
        await page.getByTestId('rectangle-region-shortcut-button').click();
        await canvas.dragTo(canvas, {
            sourcePosition: { x: box!.width * 0.35, y: box!.height * 0.15 },
            targetPosition: { x: box!.width * 0.65, y: box!.height * 0.35 },
        });
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const [reference, matched] = (window as any).app.frames;
                    return {
                        sharedRegionSet:
                            reference.regionSet === matched.regionSet,
                        regions: matched.regionSet.regions.filter(
                            (r: any) => r.regionId > 0 && !r.isTemporary,
                        ).length,
                    };
                }),
            )
            .toMatchObject({ sharedRegionSet: true, regions: 1 });
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'spatially-matched-region-viewer.png',
        );

        await page.locator('#SpectralProfilerButton').click();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        await page
            .getByTestId('spectral-profiler-region-dropdown-region-1')
            .click();
        await page.keyboard.press('Escape');
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (
                            window as any
                        ).app.widgetsStore.spectralProfileWidgets.get(
                            'spectral-profiler-0',
                        )?.plotData?.data?.[0]?.length ?? 0,
                ),
            )
            .toBe(5);
        await expect(
            page
                .locator(
                    '.spectral-profiler-widget .line-plot-component .annotation-stage canvas',
                )
                .first(),
        ).toHaveScreenshot('spatially-matched-region-profile.png', {
            maxDiffPixelRatio: 0.02,
        });
    });

    test('Creates and edits every annotation type in the viewer and region list', async ({
        page,
    }) => {
        test.setTimeout(90_000);
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await createAnnotations(page);
        await expect
            .poll(() => regionRgbCount(page, [255, 186, 1]))
            .toBeGreaterThan(0);

        // An incomplete annotation must leave no temporary object or rendered path.
        const canvas = page.locator('.region-stage canvas').first();
        await page.getByTestId('annotation-shortcut-dropdown').click();
        await page.getByTestId('annotation-shortcut-dropdown-polygon').click();
        await canvas.click({ position: { x: 50, y: 60 } });
        await canvas.click({ position: { x: 90, y: 60 } });
        await page.keyboard.press('Escape');
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (
                            window as any
                        ).app.activeFrame.regionSet.regions.filter(
                            (r: any) => r.isTemporary,
                        ).length,
                ),
            )
            .toBe(0);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'all-annotations-created.png',
        );

        await page.getByTestId('region-list-0-header-title').click();
        const list = page.getByTestId('region-list-table');
        const dialog = page.locator('.region-dialog');
        const formGroup = (label: string) =>
            dialog.locator('.bp6-form-group').filter({
                has: page.getByText(label, { exact: true }),
            });
        const setInput = async (placeholder: string, value: string) => {
            const input = dialog
                .getByPlaceholder(placeholder, { exact: true })
                .filter({ visible: true })
                .first();
            await input.fill(value);
            // Tab can select the next region through CARTA's global shortcut.
            await input.blur();
        };
        for (const [index, annotation] of annotationTypes.entries()) {
            await list
                .locator(':scope > div')
                .last()
                .evaluate((element, index) => {
                    element.scrollTop = index * 35;
                }, index);
            const row = list.getByTestId(`region-list-table-row-${index + 2}`);
            await expect(row).toContainText(annotation.name);
            await row.dblclick();
            await dialog.getByTestId('region-dialog-config-tab-title').click();
            await setInput(
                'Enter an annotation name',
                `Science ${annotation.name}`,
            );
            await expect(dialog.locator('.bp6-dialog-header')).toContainText(
                `Science ${annotation.name}`,
            );
            if (annotation.name === 'Text')
                await setInput('Enter text annotation', 'Signal\nROI');
            if (annotation.name === 'Compass') {
                await setInput('Enter north label', 'North');
                await setInput('Enter east label', 'East');
            }

            await dialog.getByTestId('region-dialog-styling-tab-title').click();
            await dialog.locator('.color-swatch-button').click();
            await page.getByTitle('#FFFFFF').click();
            await page.keyboard.press('Escape');
            const expected: Record<string, unknown> = {
                name: `Science ${annotation.name}`,
                color: '#ffffff',
            };
            if (annotation.name === 'Point') {
                await formGroup('Shape').getByRole('button').click();
                await page
                    .locator('.catalog-select')
                    .getByRole('menuitem')
                    .nth(2)
                    .click();
                await setInput('Point size', '18');
                Object.assign(expected, { pointShape: 2, pointWidth: 18 });
            } else if (annotation.name === 'Text') {
                await setInput('Font size', '18');
                await formGroup('Font style')
                    .locator('select')
                    .selectOption({ label: 'Bold' });
                await formGroup('Text alignment')
                    .locator('select')
                    .selectOption({ label: 'Upper left' });
                Object.assign(expected, {
                    textLabel0: 'Signal\nROI',
                    fontSize: 18,
                    fontStyle: 'Bold',
                    textPosition: 1,
                });
            } else {
                await setInput('Line width', '4');
                await setInput('Dash length', '6');
                Object.assign(expected, { lineWidth: 4, dashLength: 6 });
                if (
                    annotation.name === 'Vector' ||
                    annotation.name === 'Compass'
                ) {
                    await setInput('Length', '16');
                    await setInput('Width', '12');
                    Object.assign(expected, {
                        pointerLength: 16,
                        pointerWidth: 12,
                    });
                }
                if (annotation.name === 'Compass') {
                    await formGroup('Show arrowhead')
                        .locator('select')
                        .selectOption('north');
                    await setInput('North label X offset', '-6');
                    await setInput('East label Y offset', '8');
                    Object.assign(expected, {
                        textLabel0: 'North',
                        textLabel1: 'East',
                        isNorthArrow: true,
                        isEastArrow: false,
                        northTextOffset: { x: -6 },
                        eastTextOffset: { y: 8 },
                    });
                }
                if (annotation.name === 'Ruler') {
                    await setInput('Number of decimals', '1');
                    const auxiliaryLines = formGroup(
                        'Show auxiliary lines',
                    ).getByRole('checkbox');
                    const auxiliaryLabels = formGroup(
                        'Show auxiliary labels',
                    ).getByRole('checkbox');
                    await formGroup('Show auxiliary lines')
                        .locator('.bp6-control-indicator')
                        .click();
                    await expect(auxiliaryLabels).toBeDisabled();
                    await formGroup('Show auxiliary lines')
                        .locator('.bp6-control-indicator')
                        .click();
                    await expect(auxiliaryLines).toBeChecked();
                    await formGroup('Show auxiliary labels')
                        .locator('.bp6-control-indicator')
                        .click();
                    await setInput('Text X offset', '8');
                    Object.assign(expected, {
                        decimals: 1,
                        auxiliaryLineVisible: true,
                        auxiliaryTextVisible: true,
                        textOffset: { x: 8 },
                    });
                }
            }
            await expect
                .poll(() =>
                    page.evaluate(() => {
                        const r = (window as any).app.activeFrame.regionSet
                            .focusedRegion;
                        return {
                            name: r.nameString,
                            color: r.color,
                            lineWidth: r.lineWidth,
                            dashLength: r.dashLength,
                            decimals: r.decimals,
                            ...r.getAnnotationStyles?.(),
                        };
                    }),
                )
                .toMatchObject(expected);
            await page.getByTestId('region-dialog-header-close-button').click();
            await expect(row).toContainText(`Science ${annotation.name}`);
        }
        await expect
            .poll(() => regionRgbCount(page, [255, 255, 255]))
            .toBeGreaterThan(0);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'all-annotations-styled.png',
        );
        await expect
            .poll(() => regionListSize(page, annotationTypes.length + 1))
            .toMatchObject({
                text: expect.stringContaining(' / '),
                fits: true,
            });
        await expect(list).toHaveScreenshot('all-annotations-list.png');

        // Exercise the annotation dialog's lock and visibility actions on the ruler.
        const visibleWhitePixels = await regionRgbCount(page, [255, 255, 255]);
        await list
            .locator(':scope > div')
            .last()
            .evaluate((element) => {
                element.scrollTop = 9 * 35;
            });
        await list.getByTestId('region-list-table-row-11').dblclick();
        await dialog.getByTestId('region-dialog-lock-button').click();
        await expect(
            dialog.getByTestId('region-dialog-delete-button'),
        ).toBeDisabled();
        await dialog.getByTestId('region-dialog-lock-button').click();
        await dialog.getByTestId('region-dialog-visibility-button').click();
        await dialog.getByTestId('region-dialog-visibility-button').click();
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.activeFrame.regionSet.focusedRegion
                            .opacity,
                ),
            )
            .toBe(0);
        await page.getByTestId('region-dialog-header-close-button').click();
        await expect
            .poll(() => regionRgbCount(page, [255, 255, 255]))
            .toBeLessThan(visibleWhitePixels);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'all-annotations-ruler-hidden.png',
        );

        // Text exclusion has a separate expected-failure regression below.
        await list
            .locator(':scope > div')
            .last()
            .evaluate((element) => {
                element.scrollTop = 0;
            });
        await list.getByTestId('region-list-table-row-1').click();
        const canvasBounds = await canvas.boundingBox();
        await canvas.hover({
            position: {
                x: canvasBounds!.width / 2,
                y: canvasBounds!.height / 2,
            },
        });
        await page.locator('#SpectralProfilerButton').click();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        for (const annotation of annotationTypes.filter(
            (a) => a.name !== 'Text',
        )) {
            await expect(
                page.getByRole('menuitem', {
                    name: `Science ${annotation.name}`,
                    exact: true,
                }),
            ).toHaveCount(0);
        }
        await page
            .getByRole('menuitem', { name: 'Cursor', exact: true })
            .click();
        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        await expect(page.locator('.spectral-profiler-dropdown')).toBeHidden();
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const samples = (
                        window as any
                    ).app.widgetsStore.spectralProfileWidgets.get(
                        'spectral-profiler-0',
                    )?.plotData?.data?.[0];
                    return (
                        samples?.length === 5 &&
                        samples.every((sample: any) =>
                            Number.isFinite(sample.y),
                        )
                    );
                }),
            )
            .toBe(true);
        await expect(
            page
                .locator(
                    '.spectral-profiler-widget .line-plot-component .annotation-stage canvas',
                )
                .first(),
        ).toHaveScreenshot('all-annotations-cursor-profile.png', {
            maxDiffPixelRatio: 0.02,
        });
    });

    test('Excludes text annotations from spectral profiler region choices', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await page.getByTestId('annotation-shortcut-dropdown').click();
        await page.getByTestId('annotation-shortcut-dropdown-text').click();
        const canvas = page.locator('.region-stage canvas').first();
        await canvas.dragTo(canvas, {
            sourcePosition: { x: 330, y: 250 },
            targetPosition: { x: 430, y: 350 },
        });
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.activeFrame.regionSet.regions.some(
                        (r: any) => r.regionId === 1 && r.regionType === 15,
                    ),
                ),
            )
            .toBe(true);
        await expect
            .poll(() => regionRgbCount(page, [255, 186, 1]))
            .toBeGreaterThan(0);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'text-annotation-profiler-exclusion.png',
        );
        await page.locator('#SpectralProfilerButton').click();
        await page.getByTestId('spectral-profiler-region-dropdown').click();
        // RegionStore.isClosedRegion includes ANNTEXT, so the profiler currently offers it.
        test.fail(
            true,
            'Text annotations leak into spectral region choices; the backend only accepts data regions',
        );
        await expect(
            page.getByRole('menuitem', { name: 'Annotation 1', exact: true }),
        ).toHaveCount(0);
    });

    test('Saves and reloads all annotation types through CRTF and DS9 dialogs', async ({
        page,
    }) => {
        test.setTimeout(90_000);
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        const formats = [
            { type: 'CRTF', extension: 'crtf' },
            { type: 'DS9', extension: 'reg' },
        ];
        const files = formats.map((format) => ({
            ...format,
            name: `annotations-roundtrip-e2e.${format.extension}`,
            path: path.resolve(
                __dirname,
                `../test_data/annotations-roundtrip-e2e.${format.extension}`,
            ),
        }));
        try {
            for (const file of files) rmSync(file.path, { force: true });
            await carta.goto();
            await carta.loadImage('cube.fits');
            await createAnnotations(page);
            await page.getByTestId('point-region-shortcut-button').click();
            await page
                .locator('.region-stage canvas')
                .first()
                .click({ position: { x: 100, y: 100 } });
            const browser = page.getByTestId('file-browser-dialog');
            const directory = browser.getByPlaceholder(
                'Input directory path with respect to the top level folder',
            );
            for (const file of files) {
                await carta.selectMenuItem('File', 'Export Regions');
                await browser.locator('.edit-path-button').click();
                await directory.fill(fixtureBrowserPath);
                await directory.press('Enter');
                await browser
                    .getByTestId('export-region-file-type-dropdown')
                    .click();
                await page
                    .getByRole('menuitem', { name: `${file.type} region file` })
                    .click();
                const selectAnnotations = browser.getByRole('checkbox', {
                    name: 'Select all annotations',
                    exact: true,
                });
                await browser
                    .getByPlaceholder('Enter file name')
                    .fill(file.name);
                const exportButton = browser.getByRole('button', {
                    name: 'Export regions',
                    exact: true,
                });
                await expect(exportButton).toBeEnabled();
                await browser.getByText('Select all', { exact: true }).click();
                await expect(exportButton).toBeDisabled();
                await browser
                    .getByText('Select all annotations', { exact: true })
                    .click();
                await expect(selectAnnotations).toBeChecked();
                await expect(
                    browser.getByText('Selected 11 / 12 elements.', {
                        exact: true,
                    }),
                ).toBeVisible();
                await exportButton.click();
                await expect(browser).toBeHidden();
                await expect.poll(() => existsSync(file.path)).toBe(true);
            }
            await page.getByTestId('region-list-0-header-title').click();
            const deleteAll = async () => {
                await page
                    .locator('.region-list-widget .float .bp6-button')
                    .first()
                    .click();
                await expect(
                    page.getByText(
                        'Are you sure you want to delete all regions?',
                    ),
                ).toBeVisible();
                await page.keyboard.press('Enter');
                await expect
                    .poll(() =>
                        page.evaluate(
                            () =>
                                (window as any).app.activeFrame.regionSet
                                    .regions.length,
                        ),
                    )
                    .toBe(1);
            };
            await deleteAll();
            for (const file of files) {
                await carta.selectMenuItem('File', 'Import Regions');
                await browser.locator('.edit-path-button').click();
                await directory.fill(fixtureBrowserPath);
                await directory.press('Enter');
                await browser.getByText(file.name, { exact: true }).click();
                await browser
                    .getByRole('button', { name: 'Load region', exact: true })
                    .click();
                await expect(browser).toBeHidden();
                await expect
                    .poll(() =>
                        page.evaluate(() =>
                            (window as any).app.activeFrame.regionSet.regions
                                .filter((r: any) => r.regionId > 0)
                                .map((r: any) => r.regionType)
                                .sort((a: number, b: number) => a - b),
                        ),
                    )
                    .toEqual(
                        annotationTypes
                            .map((a) => a.type)
                            .sort((a, b) => a - b),
                    );
                await expect
                    .poll(() => regionRgbCount(page, [255, 186, 1]))
                    .toBeGreaterThan(0);
                await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
                    `all-annotations-${file.type.toLowerCase()}-imported.png`,
                );
                await deleteAll();
            }
        } finally {
            for (const file of files) rmSync(file.path, { force: true });
        }
    });

    test('Applies shared style and color only to selected regions', async ({
        page,
    }) => {
        test.setTimeout(60_000);
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        const canvas = page.locator('.region-stage canvas').first();
        const box = await canvas.boundingBox();
        expect(box).not.toBeNull();
        for (const [index, type] of [
            'rectangle',
            'ellipse',
            'rectangle',
        ].entries()) {
            const x = box!.width * (0.3 + index * 0.22);
            await page.getByTestId(`${type}-region-shortcut-button`).click();
            await canvas.dragTo(canvas, {
                sourcePosition: { x: x - 40, y: box!.height * 0.35 },
                targetPosition: { x: x + 40, y: box!.height * 0.5 },
            });
        }
        await page.getByTestId('annotation-shortcut-dropdown').click();
        await page.getByTestId('annotation-shortcut-dropdown-point').click();
        await canvas.click({
            position: { x: box!.width * 0.5, y: box!.height * 0.7 },
        });
        const state = () =>
            page.evaluate(() =>
                (window as any).app.activeFrame.regionSet.regions
                    .filter((r: any) => r.regionId > 0)
                    .map((r: any) => ({
                        id: r.regionId,
                        color: r.color,
                        lineWidth: r.lineWidth,
                        dashLength: r.dashLength,
                        controlPoints: r.controlPoints.map((point: any) => ({
                            x: point.x,
                            y: point.y,
                        })),
                        rotation: r.rotation,
                    })),
            );
        await expect
            .poll(async () => (await state()).map((r) => r.id))
            .toEqual([1, 2, 3, 4]);
        const original = await state();
        await page.getByTestId('region-list-0-header-title').click();
        const list = page.getByTestId('region-list-table');
        const row = (id: number) =>
            list.getByTestId(`region-list-table-row-${id + 1}`);
        const dialog = page.locator('.region-dialog');
        const openGroup = async (count: number) => {
            await list.press('Enter');
            await expect(dialog.locator('.bp6-dialog-header')).toContainText(
                `Editing ${count} Regions`,
            );
            await expect(
                dialog.getByTestId('region-dialog-config-tab-title'),
            ).toHaveCount(0);
        };
        const setColor = async (hex: string) => {
            await dialog.locator('.color-swatch-button').click();
            await page.getByTitle(hex).click();
            await page.keyboard.press('Escape');
        };
        const setStyle = async (width: string, dash: string) => {
            for (const [placeholder, value] of [
                ['Line width', width],
                ['Dash length', dash],
            ]) {
                const input = dialog.getByPlaceholder(placeholder, {
                    exact: true,
                });
                await input.fill(value);
                await input.press('Tab');
            }
        };

        await row(1).click();
        await row(2).click({ modifiers: ['ControlOrMeta'] });
        for (const id of [1, 2])
            await expect(row(id)).toHaveClass(/selected|active/);
        for (const id of [3, 4])
            await expect(row(id)).not.toHaveClass(/selected|active/);
        await openGroup(2);
        await setColor('#FFFFFF');
        await setStyle('5', '8');
        await expect.poll(state).toEqual(
            original.map((r) =>
                r.id <= 2
                    ? {
                          ...r,
                          color: '#ffffff',
                          lineWidth: 5,
                          dashLength: 8,
                      }
                    : r,
            ),
        );
        await page.getByTestId('region-dialog-header-close-button').click();
        await expect
            .poll(() => regionRgbCount(page, [255, 255, 255]))
            .toBeGreaterThan(0);
        await expect
            .poll(() => regionRgbCount(page, [46, 230, 214]))
            .toBeGreaterThan(0);
        await expect
            .poll(() => regionRgbCount(page, [255, 186, 1]))
            .toBeGreaterThan(0);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'multi-region-selected-style.png',
        );
        await expect(list).toHaveScreenshot('multi-region-selected-list.png');

        // Reset the range anchor through normal clicks, then select three rows with Shift.
        await row(3).click();
        await row(1).click();
        await row(3).click({ modifiers: ['Shift'] });
        for (const id of [1, 2, 3])
            await expect(row(id)).toHaveClass(/selected|active/);
        await expect(row(4)).not.toHaveClass(/selected|active/);
        await openGroup(3);
        await setColor('#111418');
        await setStyle('3', '2');
        await expect.poll(state).toEqual(
            original.map((r) =>
                r.id <= 3
                    ? {
                          ...r,
                          color: '#111418',
                          lineWidth: 3,
                          dashLength: 2,
                      }
                    : r,
            ),
        );
        await page.getByTestId('region-dialog-header-close-button').click();
        await expect
            .poll(() => regionRgbCount(page, [17, 20, 24]))
            .toBeGreaterThan(0);
        await expect
            .poll(() => regionRgbCount(page, [255, 186, 1]))
            .toBeGreaterThan(0);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'multi-region-range-style.png',
        );

        // A mixed selection exposes only controls shared by regions and point annotations.
        await row(4).click({ modifiers: ['ControlOrMeta'] });
        await openGroup(4);
        await expect(
            dialog.getByPlaceholder('Line width', { exact: true }),
        ).toHaveCount(0);
        await expect(
            dialog.getByPlaceholder('Dash length', { exact: true }),
        ).toHaveCount(0);
        await setColor('#FFFFFF');
        await expect.poll(state).toEqual(
            original.map((r) =>
                r.id <= 3
                    ? {
                          ...r,
                          color: '#ffffff',
                          lineWidth: 3,
                          dashLength: 2,
                      }
                    : { ...r, color: '#ffffff' },
            ),
        );
        await page.getByTestId('region-dialog-header-close-button').click();
        await expect.poll(() => regionRgbCount(page, [255, 186, 1])).toBe(0);
        await expect
            .poll(() => regionRgbCount(page, [255, 255, 255]))
            .toBeGreaterThan(0);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'multi-region-mixed-color.png',
        );

        await row(1).click();
        await page.locator('#SpectralProfilerButton').click();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        await page
            .getByRole('menuitem', { name: 'Region 1', exact: true })
            .click();
        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        await expect(page.locator('.spectral-profiler-dropdown')).toBeHidden();
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const values = (
                        window as any
                    ).app.widgetsStore.spectralProfileWidgets.get(
                        'spectral-profiler-0',
                    )?.plotData?.data?.[0];
                    return (
                        values?.length === 5 &&
                        values.every((point: any) => Number.isFinite(point.y))
                    );
                }),
            )
            .toBe(true);
        await expect(
            page
                .locator('.spectral-profiler-widget .annotation-stage canvas')
                .first(),
        ).toHaveScreenshot('multi-region-profile.png', {
            maxDiffPixelRatio: 0.02,
        });
    });

    test('Annulus name, geometry, and style edits update the viewer, statistics, and profiler', async ({
        page,
    }) => {
        test.setTimeout(60_000);
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('HD163296_13CO_2-1_subimage.fits');

        const viewer = page.getByTestId('viewer-div');
        const canvas = page
            .locator('.region-stage > .konvajs-content > canvas')
            .first();
        const box = await canvas.boundingBox();
        expect(box).not.toBeNull();
        await page.getByTestId('annulus-region-shortcut-button').click();
        await canvas.dragTo(canvas, {
            sourcePosition: { x: box!.width * 0.35, y: box!.height * 0.35 },
            targetPosition: { x: box!.width * 0.65, y: box!.height * 0.65 },
        });

        const region = () =>
            page.evaluate(() => {
                const r = (
                    window as any
                ).app.activeFrame.regionSet.regions.find(
                    (item: any) => item.regionId === 1,
                );
                return (
                    r && {
                        type: r.regionType,
                        name: r.nameString,
                        center: { x: r.center.x, y: r.center.y },
                        size: { x: r.size.x, y: r.size.y },
                        innerSize: { x: r.innerSize.x, y: r.innerSize.y },
                        rotation: r.rotation,
                        color: r.color,
                        lineWidth: r.lineWidth,
                        dashLength: r.dashLength,
                        opacity: r.opacity,
                        locked: r.isLocked,
                        isValid: r.isValid,
                    }
                );
            });
        await expect.poll(region).toMatchObject({
            type: 5,
            opacity: 1,
            locked: false,
            isValid: true,
        });

        await page.getByTestId('region-list-0-header-title').click();
        const list = page.getByTestId('region-list-table');
        const row = list.getByTestId('region-list-table-row-2');
        await expect(row).toContainText('Annulus');
        await expect(row).toContainText('Region 1');
        await expect
            .poll(() => regionRgbCount(page, [46, 230, 214]))
            .toBeGreaterThan(0);
        await expect(viewer.locator('.image-ratio-popup')).toHaveCSS(
            'opacity',
            '0',
        );
        await expect(viewer).toHaveScreenshot('annulus-created.png');

        await row.dblclick();
        const dialog = page.locator('.region-dialog');
        await expect(dialog).toBeVisible();
        const setField = async (testId: string, value: string) => {
            const input = dialog.getByTestId(testId);
            await input.fill(value);
            await input.press('Tab');
        };

        await setField('annulus-name-input', 'Ring ROI');
        await expect(dialog.locator('.bp6-dialog-header')).toContainText(
            'Ring ROI',
        );
        await expect(row).toContainText('Ring ROI');

        await dialog.getByRole('radiogroup').getByText('Image').click();
        await setField('annulus-center-x-input', '45');
        await setField('annulus-center-y-input', '45');
        await setField('annulus-outer-major-input', '20');
        await setField('annulus-outer-minor-input', '12');
        await setField('annulus-inner-major-input', '10');
        await setField('annulus-inner-minor-input', '6');
        await setField('annulus-rotation-input', '35');
        await expect.poll(region).toMatchObject({
            name: 'Ring ROI',
            center: { x: 45, y: 45 },
            size: { x: 20, y: 12 },
            innerSize: { x: 10, y: 6 },
            rotation: 35,
            isValid: true,
        });

        // Inner axes preserve the outer aspect ratio (20:12 -> 15:9).
        await setField('annulus-inner-major-input', '15');
        await expect
            .poll(async () => (await region())?.innerSize)
            .toEqual({ x: 15, y: 9 });
        await setField('annulus-inner-major-input', '10');
        await expect
            .poll(async () => (await region())?.innerSize)
            .toEqual({ x: 10, y: 6 });

        // Inner >= outer clamps strictly below outer; zero/negative values are rejected.
        await setField('annulus-inner-major-input', '25');
        await expect
            .poll(async () => {
                const state = await region();
                return (
                    state &&
                    state.isValid &&
                    state.innerSize.x < state.size.x &&
                    state.innerSize.y < state.size.y
                );
            })
            .toBe(true);
        await setField('annulus-inner-major-input', '10');
        await expect
            .poll(async () => (await region())?.innerSize)
            .toEqual({ x: 10, y: 6 });

        for (const [testId, invalid] of [
            ['annulus-inner-major-input', '0'],
            ['annulus-inner-major-input', '-5'],
            ['annulus-outer-major-input', '0'],
            ['annulus-outer-major-input', '-5'],
        ]) {
            await setField(testId, invalid);
            await expect.poll(region).toMatchObject({
                size: { x: 20, y: 12 },
                innerSize: { x: 10, y: 6 },
            });
        }

        await dialog.getByRole('radiogroup').getByText('World').click();
        await expect(
            dialog.getByTestId('annulus-outer-major-input'),
        ).toHaveValue(/"$/);
        for (const invalid of ['abc', '-1"', '0"']) {
            await setField('annulus-inner-major-input', invalid);
            await expect
                .poll(async () => (await region())?.innerSize)
                .toEqual({ x: 10, y: 6 });
        }

        // A valid world axis converts to pixels with the image's pixel scale, and the inner axes keep their ratio.
        const pixelScale = await page.evaluate(
            () => (window as any).app.activeFrame.pixelUnitSizeArcsec,
        );
        expect(pixelScale.x).toBeCloseTo(pixelScale.y, 6);
        await setField('annulus-outer-major-input', '2"');
        await expect
            .poll(async () => (await region())?.size.x)
            .toBeCloseTo(2 / pixelScale.x, 3);
        const wcsEdited = await region();
        expect(wcsEdited.size.y).toBe(12);
        expect(wcsEdited.innerSize.x).toBeCloseTo(wcsEdited.size.x / 2, 6);
        expect(wcsEdited.innerSize.y).toBeCloseTo(6, 6);
        await expect(
            dialog.getByTestId('annulus-outer-major-input'),
        ).toHaveValue(/^2(\.0+)?"$/);
        await dialog.getByRole('radiogroup').getByText('Image').click();
        await setField('annulus-outer-major-input', '20');
        await setField('annulus-inner-major-input', '10');
        await expect.poll(region).toMatchObject({
            size: { x: 20, y: 12 },
            innerSize: { x: 10, y: 6 },
        });

        await dialog.getByTestId('region-dialog-styling-tab-title').click();
        await dialog.locator('.color-swatch-button').click();
        await page.getByTitle('#FFFFFF').click();
        await page.keyboard.press('Escape');
        await setField('region-dialog-line-width-input', '4');
        await setField('region-dialog-dash-length-input', '4');
        await expect.poll(region).toMatchObject({
            color: '#ffffff',
            lineWidth: 4,
            dashLength: 4,
        });
        await expect
            .poll(() => regionRgbCount(page, [255, 255, 255]))
            .toBeGreaterThan(0);

        await dialog.getByTestId('region-dialog-focus-button').click();
        await expect
            .poll(async () => {
                const current = await region();
                return page
                    .evaluate(() => (window as any).app.activeFrame.center)
                    .then((frameCenter) => ({
                        dx: Math.abs(frameCenter.x - current.center.x),
                        dy: Math.abs(frameCenter.y - current.center.y),
                    }));
            })
            .toMatchObject({ dx: 0, dy: 0 });

        await dialog.getByTestId('region-dialog-lock-button').click();
        await expect.poll(region).toMatchObject({ locked: true });
        await expect(
            dialog.getByTestId('region-dialog-delete-button'),
        ).toBeDisabled();
        await dialog.getByTestId('region-dialog-lock-button').click();
        await dialog.getByTestId('region-dialog-visibility-button').click();
        await dialog.getByTestId('region-dialog-visibility-button').click();
        await expect.poll(region).toMatchObject({ opacity: 0, locked: false });
        await expect.poll(() => regionRgbCount(page, [255, 255, 255])).toBe(0);
        await dialog.getByTestId('region-dialog-visibility-button').click();
        await expect.poll(region).toMatchObject({ opacity: 1 });
        await expect
            .poll(() => regionRgbCount(page, [255, 255, 255]))
            .toBeGreaterThan(0);

        await page.getByTestId('region-dialog-header-close-button').click();
        await expect(viewer.locator('.image-ratio-popup')).toHaveCSS(
            'opacity',
            '0',
        );
        await expect(viewer).toHaveScreenshot('annulus-edited.png');

        // Verify Statistics and Spectral Profiler exact Annulus == Outer - Inner invariant.
        await page.evaluate(async () => {
            const rs = (window as any).app.activeFrame.regionSet;
            await rs.addRegionAsync(
                4,
                [
                    { x: 45, y: 45 },
                    { x: 20, y: 12 },
                ],
                35,
            );
            await rs.addRegionAsync(
                4,
                [
                    { x: 45, y: 45 },
                    { x: 10, y: 6 },
                ],
                35,
            );
        });
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (
                            window as any
                        ).app.activeFrame.regionSet.regions.filter(
                            (r: any) => r.regionId > 0,
                        ).length,
                ),
            )
            .toBe(3);

        await carta.selectMenuItem('Widgets', 'Statistics Widget');
        const statsWidget = page.getByTestId('stats-0-content');
        const statsTable = statsWidget.getByTestId('statistics-table');
        const statsRegion = statsWidget.getByTestId('region-dropdown');
        await expect(statsTable).toBeVisible();
        const readStats = async (regionId: string, previousSum?: number) => {
            await statsRegion.selectOption(regionId);
            const parseRows = async () => {
                const rows = await statsTable.locator('tbody tr').all();
                const values: Record<string, number> = {};
                for (const statsRow of rows) {
                    const key = (
                        await statsRow.locator('td').nth(0).textContent()
                    )?.trim();
                    const raw = (
                        await statsRow.locator('td').nth(1).textContent()
                    )?.trim();
                    if (key && raw) {
                        values[key] = Number.parseFloat(raw);
                    }
                }
                return values;
            };
            await expect
                .poll(
                    async () => {
                        const values = await parseRows();
                        return (
                            values.NumPixels > 0 &&
                            Number.isFinite(values.Sum) &&
                            (previousSum === undefined ||
                                Math.abs(values.Sum - previousSum) > 1e-12)
                        );
                    },
                    { timeout: 5000 },
                )
                .toBe(true);
            return parseRows();
        };
        const annStats = await readStats('1');
        const outStats = await readStats('2', annStats.Sum);
        const inStats = await readStats('3', outStats.Sum);
        expect(annStats.NumPixels).toBe(outStats.NumPixels - inStats.NumPixels);
        expect(
            Math.abs(annStats.Sum - (outStats.Sum - inStats.Sum)),
        ).toBeLessThan(1e-6);

        await page.locator('#SpectralProfilerButton').click();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        await page
            .getByRole('menuitem', { name: 'Ring ROI', exact: true })
            .click();
        await page.keyboard.press('Escape');
        await profiler
            .getByTestId('spectral-profiler-statistic-dropdown')
            .click();
        await page.getByRole('menuitem', { name: 'Sum', exact: true }).click();
        await page.keyboard.press('Escape');

        const readProfileSum = async (regionId: number) => {
            await profiler
                .getByTestId('spectral-profiler-region-dropdown')
                .click();
            const label = regionId === 1 ? 'Ring ROI' : `Region ${regionId}`;
            await page
                .getByRole('menuitem', { name: label, exact: true })
                .click();
            await page.keyboard.press('Escape');
            await expect
                .poll(() =>
                    page.evaluate(() => {
                        const widget = (
                            window as any
                        ).app.widgetsStore.spectralProfileWidgets.get(
                            'spectral-profiler-0',
                        );
                        const pts = widget?.plotData?.data?.[0];
                        return {
                            regionId: widget?.effectiveRegionId,
                            len: pts?.length ?? 0,
                            finite:
                                pts?.every((p: any) => Number.isFinite(p.y)) ??
                                false,
                        };
                    }),
                )
                .toEqual({ regionId, len: 110, finite: true });
            return page.evaluate(() =>
                (window as any).app.widgetsStore.spectralProfileWidgets
                    .get('spectral-profiler-0')
                    .plotData.data[0].map((p: any) => p.y),
            ) as Promise<number[]>;
        };
        const outerSp = await readProfileSum(2);
        const innerSp = await readProfileSum(3);
        const annulusSp = await readProfileSum(1);
        const maxProfileDiff = Math.max(
            ...annulusSp.map((v, i) => Math.abs(v - (outerSp[i] - innerSp[i]))),
        );
        expect(maxProfileDiff).toBeLessThan(1e-5);
        await expect(
            page
                .locator(
                    '.spectral-profiler-widget .line-plot-component .annotation-stage canvas',
                )
                .first(),
        ).toHaveScreenshot('annulus-profile.png', {
            maxDiffPixelRatio: 0.02,
        });

        await row.dblclick();
        await dialog.getByTestId('region-dialog-delete-button').click();
        await expect.poll(region).toBeFalsy();
        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        await expect(
            page.getByRole('menuitem', { name: 'Ring ROI', exact: true }),
        ).toHaveCount(0);
    });

    test('Annulus CRTF and DS9 export/import preserves WCS angle, circular zero rotation, and reports invalid files', async ({
        page,
    }) => {
        test.setTimeout(60_000);
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        const ds9Roundtrip = {
            name: 'annulus-roundtrip-world.reg',
            path: path.resolve(
                __dirname,
                '../test_data/annulus-roundtrip-world.reg',
            ),
        };
        const crtfRoundtrip = {
            name: 'annulus-roundtrip-world.crtf',
            path: path.resolve(
                __dirname,
                '../test_data/annulus-roundtrip-world.crtf',
            ),
        };
        const invalidPartial = {
            name: 'annulus-invalid-partial.reg',
            path: path.resolve(
                __dirname,
                '../test_data/annulus-invalid-partial.reg',
            ),
        };
        const cleanupFiles = [
            ds9Roundtrip.path,
            crtfRoundtrip.path,
            invalidPartial.path,
        ];
        for (const filePath of cleanupFiles) rmSync(filePath, { force: true });

        try {
            await carta.goto();
            await carta.loadImage('HD163296_13CO_2-1_subimage.fits');

            await page.evaluate(async () => {
                const rs = (window as any).app.activeFrame.regionSet;
                const ellipAnn = await rs.addRegionAsync(
                    5,
                    [
                        { x: 45, y: 45 },
                        { x: 20, y: 12 },
                        { x: 10, y: 6 },
                    ],
                    35,
                );
                ellipAnn.setName('EllipRing');
                const matchEllip = await rs.addRegionAsync(
                    4,
                    [
                        { x: 45, y: 45 },
                        { x: 20, y: 12 },
                    ],
                    35,
                );
                matchEllip.setName('MatchEllip');
                const circAnn = await rs.addRegionAsync(
                    5,
                    [
                        { x: 25, y: 65 },
                        { x: 10, y: 10 },
                        { x: 4, y: 4 },
                    ],
                    0,
                );
                circAnn.setName('CircRing');
            });
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            (
                                window as any
                            ).app.activeFrame.regionSet.regions.filter(
                                (r: any) => r.regionId > 0,
                            ).length,
                    ),
                )
                .toBe(3);

            const browser = page.getByTestId('file-browser-dialog');
            const directory = browser.getByPlaceholder(
                'Input directory path with respect to the top level folder',
            );
            const exportFile = async (
                fileName: string,
                formatLabel: 'DS9 region file' | 'CRTF region file',
            ) => {
                await carta.selectMenuItem('File', 'Export Regions');
                await expect(browser).toBeVisible();
                await browser.locator('.edit-path-button').click();
                await directory.fill(fixtureBrowserPath);
                await directory.press('Enter');
                await browser
                    .getByTestId('export-region-file-type-dropdown')
                    .click();
                await page.getByRole('menuitem', { name: formatLabel }).click();
                await browser
                    .getByPlaceholder('Enter file name')
                    .fill(fileName);
                await browser
                    .getByRole('button', { name: 'Export regions' })
                    .click();
                await expect(browser).toBeHidden();
            };

            const importFile = async (fileName: string) => {
                await carta.selectMenuItem('File', 'Import Regions');
                await expect(browser).toBeVisible();
                await browser.locator('.edit-path-button').click();
                await directory.fill(fixtureBrowserPath);
                await directory.press('Enter');
                await browser.getByText(fileName, { exact: true }).click();
                await browser
                    .getByRole('button', { name: 'Load region' })
                    .click();
                await expect(browser).toBeHidden();
            };

            await page.getByTestId('region-list-0-header-title').click();
            const deleteAll = async () => {
                await page
                    .locator('.region-list-widget .float .bp6-button')
                    .first()
                    .click();
                await expect(
                    page.getByText(
                        'Are you sure you want to delete all regions?',
                    ),
                ).toBeVisible();
                await page.keyboard.press('Enter');
                await expect
                    .poll(() =>
                        page.evaluate(
                            () =>
                                (window as any).app.activeFrame.regionSet
                                    .regions.length,
                        ),
                    )
                    .toBe(1);
            };

            // DS9 World export: elliptical annulus angle matches ellipse (~125 deg) and circular uses annulus(...).
            await exportFile(ds9Roundtrip.name, 'DS9 region file');
            await expect.poll(() => existsSync(ds9Roundtrip.path)).toBe(true);
            const ds9Lines = readFileSync(ds9Roundtrip.path, 'utf8').split(
                '\n',
            );
            const ellipAnnLine = ds9Lines.find((l) =>
                l.includes('text={EllipRing}'),
            );
            const matchEllipLine = ds9Lines.find((l) =>
                l.includes('text={MatchEllip}'),
            );
            const circAnnLine = ds9Lines.find((l) =>
                l.includes('text={CircRing}'),
            );
            expect(ellipAnnLine).toBeTruthy();
            expect(matchEllipLine).toBeTruthy();
            expect(circAnnLine?.startsWith('annulus(')).toBe(true);
            const parseDs9Angle = (line: string) =>
                Number(line.match(/,\s*([-\d.]+)\)/)?.[1]);
            expect(parseDs9Angle(matchEllipLine!)).toBeCloseTo(125, 1);
            expect(parseDs9Angle(ellipAnnLine!)).toBeCloseTo(125, 1);

            await deleteAll();
            await importFile(ds9Roundtrip.name);
            await expect
                .poll(() =>
                    page.evaluate(() =>
                        (window as any).app.activeFrame.regionSet.regions
                            .filter((r: any) => r.regionId > 0)
                            .map((r: any) => ({
                                type: r.regionType,
                                name: r.nameString,
                                center: r.center,
                                size: r.size,
                                innerSize: r.innerSize,
                                rotation: r.rotation,
                            })),
                    ),
                )
                .toHaveLength(3);
            const ds9Imported = await page.evaluate(() =>
                (window as any).app.activeFrame.regionSet.regions
                    .filter((r: any) => r.regionId > 0)
                    .map((r: any) => ({
                        type: r.regionType,
                        name: r.nameString,
                        center: r.center,
                        size: r.size,
                        innerSize: r.innerSize,
                        rotation: r.rotation,
                    })),
            );
            const reEllipAnn = ds9Imported.find(
                (r: any) => r.name === 'EllipRing',
            );
            const reCircAnn = ds9Imported.find(
                (r: any) => r.name === 'CircRing',
            );
            expect(reEllipAnn.type).toBe(5);
            expect(reEllipAnn.center.x).toBeCloseTo(45, 2);
            expect(reEllipAnn.center.y).toBeCloseTo(45, 2);
            expect(reEllipAnn.size.x).toBeCloseTo(20, 2);
            expect(reEllipAnn.size.y).toBeCloseTo(12, 2);
            expect(reEllipAnn.innerSize.x).toBeCloseTo(10, 2);
            expect(reEllipAnn.innerSize.y).toBeCloseTo(6, 2);
            expect(reEllipAnn.rotation).toBeCloseTo(35, 1);
            expect(reCircAnn.type).toBe(5);
            expect(reCircAnn.center.x).toBeCloseTo(25, 2);
            expect(reCircAnn.center.y).toBeCloseTo(65, 2);
            expect(reCircAnn.size.x).toBeCloseTo(10, 2);
            expect(reCircAnn.size.y).toBeCloseTo(10, 2);
            expect(reCircAnn.innerSize.x).toBeCloseTo(4, 2);
            expect(reCircAnn.innerSize.y).toBeCloseTo(4, 2);
            expect(reCircAnn.rotation).toBe(0);
            await expect
                .poll(() => regionRgbCount(page, [46, 230, 214]))
                .toBeGreaterThan(0);
            await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
                'annulus-ds9-world-reloaded.png',
            );

            // CRTF export warns and skips elliptical annulus, while circular annulus roundtrips cleanly.
            await exportFile(crtfRoundtrip.name, 'CRTF region file');
            await expect(
                page
                    .locator('.bp6-toast')
                    .filter({
                        hasText: 'Ellipse annulus is not supported in CRTF',
                    })
                    .first(),
            ).toBeVisible();
            await expect.poll(() => existsSync(crtfRoundtrip.path)).toBe(true);
            const crtfText = readFileSync(crtfRoundtrip.path, 'utf8');
            expect(crtfText).toContain('CircRing');
            expect(crtfText).not.toContain('EllipRing');

            await deleteAll();
            await importFile(crtfRoundtrip.name);
            await expect
                .poll(() =>
                    page.evaluate(() =>
                        (window as any).app.activeFrame.regionSet.regions
                            .filter((r: any) => r.regionId > 0)
                            .map((r: any) => ({
                                type: r.regionType,
                                name: r.nameString,
                                size: r.size,
                                innerSize: r.innerSize,
                                rotation: r.rotation,
                            })),
                    ),
                )
                .toHaveLength(2);
            const crtfImported = await page.evaluate(() =>
                (window as any).app.activeFrame.regionSet.regions
                    .filter((item: any) => item.regionId > 0)
                    .map((r: any) => ({
                        type: r.regionType,
                        name: r.nameString,
                        size: r.size,
                        innerSize: r.innerSize,
                        rotation: r.rotation,
                    })),
            );
            expect(crtfImported.some((r: any) => r.name === 'EllipRing')).toBe(
                false,
            );
            const crtfCirc = crtfImported.find(
                (r: any) => r.name === 'CircRing',
            );
            expect(crtfCirc).toBeTruthy();
            expect(crtfCirc.type).toBe(5);
            expect(crtfCirc.size.x).toBeCloseTo(10, 2);
            expect(crtfCirc.innerSize.x).toBeCloseTo(4, 2);
            expect(crtfCirc.rotation).toBe(0);

            // Partial invalid DS9 import loads valid annulus and shows specific warning toast without duplicate generic syntax error.
            writeFileSync(
                invalidPartial.path,
                [
                    '# Region file format: DS9 version 4.1',
                    'image',
                    'annulus(45,45,5,15) # text={ValidRing}',
                    'annulus(45,45,5,10,15) # text={MultiRing}',
                    'ellipse(45,45,5,10,15,20,35) # text={MismatchedRatio}',
                    '',
                ].join('\n'),
            );
            await deleteAll();
            await importFile(invalidPartial.name);
            await expect
                .poll(() =>
                    page.evaluate(() =>
                        (window as any).app.activeFrame.regionSet.regions
                            .filter((r: any) => r.regionId > 0)
                            .map((r: any) => ({
                                type: r.regionType,
                                name: r.nameString,
                                center: r.center,
                                size: r.size,
                                innerSize: r.innerSize,
                            })),
                    ),
                )
                .toEqual([
                    {
                        type: 5,
                        name: 'ValidRing',
                        center: { x: 44, y: 44 },
                        size: { x: 15, y: 15 },
                        innerSize: { x: 5, y: 5 },
                    },
                ]);
            const warningToast = page
                .locator('.bp6-toast')
                .filter({ hasText: 'multiple rings' })
                .first();
            await expect(warningToast).toBeVisible();
            await expect(warningToast).toContainText(
                'different inner/outer axis ratios',
            );
            await expect(warningToast).not.toContainText(
                'Invalid DS9 region syntax',
            );
        } finally {
            for (const filePath of cleanupFiles)
                rmSync(filePath, { force: true });
        }
    });

    test('Spatially matched images, moment map, and canvas handles work with annulus regions', async ({
        page,
    }) => {
        test.setTimeout(60_000);
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.loadImage('matching-cube.fits', true);

        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Image List Widget',
        ]);
        const imageList = page
            .locator('[data-testid^="layer-list-"][data-testid$="-content"]')
            .filter({ has: page.locator('.layer-list-widget') })
            .last();
        const matching = imageList.getByTestId('image-list-0-matching-xy');
        await imageList.getByTestId('image-list-1-image-name').click();
        if (
            await page.evaluate(
                () => !!(window as any).app.frames[1].spatialReference,
            )
        )
            await matching.click();
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.frames[1].spatialReference
                            ?.filename ?? null,
                ),
            )
            .toBeNull();
        await matching.click();
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.frames[1].spatialReference
                            ?.filename ?? null,
                ),
            )
            .toBe('cube.fits');

        await imageList.getByTestId('image-list-0-image-name').click();
        await page.evaluate(async () => {
            const rs = (window as any).app.frames[0].regionSet;
            await rs.addRegionAsync(
                5,
                [
                    { x: 8, y: 8 },
                    { x: 5, y: 3 },
                    { x: 2.5, y: 1.5 },
                ],
                25,
            );
            await rs.addRegionAsync(
                4,
                [
                    { x: 8, y: 8 },
                    { x: 5, y: 3 },
                ],
                25,
            );
            await rs.addRegionAsync(
                4,
                [
                    { x: 8, y: 8 },
                    { x: 2.5, y: 1.5 },
                ],
                25,
            );
            // The two ellipses trace the annulus edges and cover its lines. A colour of its own and a
            // wider line show that the annulus itself is drawn.
            const annulus = rs.regions.find((r: any) => r.regionType === 5);
            annulus.setColor('#ff00ff');
            annulus.setLineWidth(8);
        });
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.frames[1].regionSet.regions.filter(
                            (r: any) => r.regionId > 0,
                        ).length,
                ),
            )
            .toBe(3);

        await imageList.getByTestId('image-list-1-image-name').click();
        await carta.closeWidget('layer-list');
        await carta.closeWidget('region-list');
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.activeFrame.frameInfo.fileInfo.name,
                ),
            )
            .toBe('matching-cube.fits');
        await expect
            .poll(() => regionRgbCount(page, [46, 230, 214]))
            .toBeGreaterThan(0);
        await expect
            .poll(() => regionRgbCount(page, [255, 0, 255]))
            .toBeGreaterThan(0);
        await expect(
            page.getByTestId('viewer-div').locator('.image-ratio-popup'),
        ).toHaveCSS('opacity', '0');
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'annulus-matched-viewer.png',
        );

        await carta.selectMenuItem('Widgets', 'Statistics Widget');
        const statsWidget = page.getByTestId('stats-0-content');
        const statsImage = statsWidget.getByTestId('image-dropdown');
        const statsRegion = statsWidget.getByTestId('region-dropdown');
        const statsTable = statsWidget.getByTestId('statistics-table');
        await expect(statsTable).toBeVisible();

        const readStats = async (
            imageId: string,
            regionId: string,
            previousSum?: number,
        ) => {
            await statsImage.selectOption(imageId);
            await statsRegion.selectOption(regionId);
            const parseRows = async () => {
                const rows = await statsTable.locator('tbody tr').all();
                const values: Record<string, number> = {};
                for (const statsRow of rows) {
                    const key = (
                        await statsRow.locator('td').nth(0).textContent()
                    )?.trim();
                    const raw = (
                        await statsRow.locator('td').nth(1).textContent()
                    )?.trim();
                    if (key && raw) {
                        values[key] = Number.parseFloat(raw);
                    }
                }
                return values;
            };
            await expect
                .poll(
                    async () => {
                        const values = await parseRows();
                        return (
                            values.NumPixels > 0 &&
                            Number.isFinite(values.Sum) &&
                            (previousSum === undefined ||
                                Math.abs(values.Sum - previousSum) > 1e-12)
                        );
                    },
                    { timeout: 5000 },
                )
                .toBe(true);
            return parseRows();
        };

        const matchedAnn = await readStats('1', '1');
        const matchedOut = await readStats('1', '2', matchedAnn.Sum);
        const matchedIn = await readStats('1', '3', matchedOut.Sum);
        expect(matchedAnn.NumPixels).toBe(
            matchedOut.NumPixels - matchedIn.NumPixels,
        );
        expect(
            Math.abs(matchedAnn.Sum - (matchedOut.Sum - matchedIn.Sum)),
        ).toBeLessThan(1e-6);

        const cubeAnn = await readStats('0', '1', matchedIn.Sum);

        // Unmatching copies the regions to matching-cube.fits. The annulus keeps the geometry of the
        // ellipses drawn on its outer and inner edges, which take the same transform.
        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Image List Widget',
        ]);
        const unmatchList = page
            .locator('[data-testid^="layer-list-"][data-testid$="-content"]')
            .filter({ has: page.locator('.layer-list-widget') })
            .last();
        await unmatchList.getByTestId('image-list-1-image-name').click();
        await unmatchList.getByTestId('image-list-0-matching-xy').click();
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.frames[1].spatialReference
                            ?.filename ?? null,
                ),
            )
            .toBeNull();
        await carta.closeWidget('layer-list');
        const copied = await page.evaluate(() =>
            (window as any).app.frames[1].frameRegionSet.regions
                .filter((r: any) => r.regionType === 4 || r.regionType === 5)
                .map((r: any) => ({
                    type: r.regionType,
                    isValid: r.isValid,
                    center: { x: r.center.x, y: r.center.y },
                    size: { x: r.size.x, y: r.size.y },
                    innerSize: r.innerSize
                        ? { x: r.innerSize.x, y: r.innerSize.y }
                        : null,
                    rotation: r.rotation,
                })),
        );
        const copiedAnnulus = copied.find((r: any) => r.type === 5);
        const [copiedInner, copiedOuter] = copied
            .filter((r: any) => r.type === 4)
            .sort((a: any, b: any) => a.size.x - b.size.x);
        expect(copiedAnnulus.isValid).toBe(true);
        // matching-cube.fits is shifted by about two pixels in x.
        expect(Math.abs(copiedAnnulus.center.x - 8)).toBeGreaterThan(1);
        for (const axis of ['x', 'y'] as const) {
            expect(copiedAnnulus.center[axis]).toBeCloseTo(
                copiedOuter.center[axis],
                3,
            );
            expect(copiedAnnulus.size[axis]).toBeCloseTo(
                copiedOuter.size[axis],
                3,
            );
            expect(copiedAnnulus.innerSize[axis]).toBeCloseTo(
                copiedInner.size[axis],
                3,
            );
        }
        expect(copiedAnnulus.rotation).toBeCloseTo(copiedOuter.rotation, 1);
        await expect
            .poll(() => regionRgbCount(page, [255, 0, 255]))
            .toBeGreaterThan(0);

        await page.locator('#SpectralProfilerButton').click();
        await page
            .getByTestId('spectral-profiler-0-content')
            .getByTestId('moment-generator-button')
            .click();
        await page
            .locator('[data-testid="moment-generator-image-dropdown"]:visible')
            .first()
            .selectOption('0');
        await page
            .locator('[data-testid="moment-generator-region-dropdown"]:visible')
            .first()
            .selectOption('1');
        await page
            .locator('[data-testid="moment-generator-generate-button"]:visible')
            .first()
            .click();
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.frames.map(
                        (f: any) => f.frameInfo.fileInfo.name,
                    ),
                ),
            )
            .toContain('cube.fits.moment.integrated');
        const momentFileId = await page.evaluate(() => {
            const frame = (window as any).app.frames.find(
                (f: any) =>
                    f.frameInfo.fileInfo.name === 'cube.fits.moment.integrated',
            );
            return String(frame.frameInfo.fileId);
        });
        const momentImageStats = await readStats(
            momentFileId,
            '-1',
            cubeAnn.Sum,
        );
        expect(momentImageStats.NumPixels).toBe(cubeAnn.NumPixels);

        await page.keyboard.press('Escape');
        await carta.closeWidget('stats');
        await carta.closeWidget('spectral-profiler');

        // Switch back to cube.fits, keep only Region 1 at P.A. 0, and verify interactive canvas handle dragging.
        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Image List Widget',
        ]);
        const listAgain = page
            .locator('[data-testid^="layer-list-"][data-testid$="-content"]')
            .filter({ has: page.locator('.layer-list-widget') })
            .last();
        await listAgain.getByTestId('image-list-0-image-name').click();
        await carta.closeWidget('layer-list');
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.activeFrame.frameInfo.fileInfo.name,
                ),
            )
            .toBe('cube.fits');
        await page.evaluate(() => {
            const rs = (window as any).app.frames[0].regionSet;
            for (const item of rs.regions.filter((r: any) => r.regionId > 1)) {
                rs.deleteRegion(item);
            }
            const r1 = rs.regions.find((r: any) => r.regionId === 1);
            r1.setControlPoints([
                { x: 8, y: 8 },
                { x: 5, y: 3 },
                { x: 2.5, y: 1.5 },
            ]);
            r1.setRotation(0);
        });
        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Region List Widget',
        ]);
        await page
            .getByTestId('region-list-table')
            .getByTestId('region-list-table-row-2')
            .click();
        await carta.closeWidget('region-list');

        const getHandles = () =>
            page.evaluate(() => {
                const frame = (window as any).app.activeFrame;
                const r = frame.regionSet.regions.find(
                    (item: any) => item.regionId === 1,
                );
                const canvas = document.querySelector(
                    '.region-stage > .konvajs-content > canvas',
                )!;
                const rect = canvas.getBoundingClientRect();
                const fv =
                    frame.requiredFrameViewForRegionRender ||
                    frame.currentFrameView;
                const toScreen = (ix: number, iy: number) => ({
                    x:
                        rect.left +
                        ((ix - fv.xMin) / (fv.xMax - fv.xMin)) * rect.width,
                    y:
                        rect.top +
                        ((fv.yMax - iy) / (fv.yMax - fv.yMin)) * rect.height,
                });
                return {
                    innerTop: toScreen(r.center.x, r.center.y + r.innerSize.x),
                    outerTop: toScreen(r.center.x, r.center.y + r.size.x),
                    ringBody: toScreen(
                        r.center.x + (r.innerSize.y + r.size.y) / 2,
                        r.center.y,
                    ),
                };
            });
        const handlesBefore = await getHandles();
        await page.mouse.move(
            handlesBefore.innerTop.x,
            handlesBefore.innerTop.y,
        );
        await page.mouse.down();
        await page.mouse.move(
            handlesBefore.outerTop.x,
            handlesBefore.outerTop.y - 40,
            { steps: 8 },
        );
        await page.mouse.up();
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const r = (
                        window as any
                    ).app.activeFrame.regionSet.regions.find(
                        (item: any) => item.regionId === 1,
                    );
                    return (
                        r?.isValid && {
                            x: Number(r.innerSize.x.toFixed(6)),
                            y: Number(r.innerSize.y.toFixed(6)),
                        }
                    );
                }),
            )
            // Dragged past the outer edge, the inner axes stop at 0.999 of the outer axes (5, 3).
            .toEqual({ x: 4.995, y: 2.997 });

        // Restore comfortable ring width before dragging the ring body to translate the annulus.
        await page.evaluate(() => {
            const r = (window as any).app.activeFrame.regionSet.regions.find(
                (item: any) => item.regionId === 1,
            );
            r.setControlPoints([
                { x: 8, y: 8 },
                { x: 5, y: 3 },
                { x: 2.5, y: 1.5 },
            ]);
        });
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const r = (
                        window as any
                    ).app.activeFrame.regionSet.regions.find(
                        (item: any) => item.regionId === 1,
                    );
                    return {
                        size: { x: r.size.x, y: r.size.y },
                        innerSize: { x: r.innerSize.x, y: r.innerSize.y },
                    };
                }),
            )
            .toEqual({
                size: { x: 5, y: 3 },
                innerSize: { x: 2.5, y: 1.5 },
            });

        const stateBeforeMove = await page.evaluate(() => {
            const r = (window as any).app.activeFrame.regionSet.regions.find(
                (item: any) => item.regionId === 1,
            );
            return {
                center: { x: r.center.x, y: r.center.y },
                size: { x: r.size.x, y: r.size.y },
                innerSize: { x: r.innerSize.x, y: r.innerSize.y },
            };
        });
        const handlesAfterResize = await getHandles();
        await page.mouse.move(
            handlesAfterResize.ringBody.x,
            handlesAfterResize.ringBody.y,
        );
        await page.mouse.down();
        await page.mouse.move(
            handlesAfterResize.ringBody.x + 30,
            handlesAfterResize.ringBody.y - 20,
            { steps: 8 },
        );
        await page.mouse.up();
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const r = (
                        window as any
                    ).app.activeFrame.regionSet.regions.find(
                        (item: any) => item.regionId === 1,
                    );
                    return {
                        center: { x: r.center.x, y: r.center.y },
                        size: { x: r.size.x, y: r.size.y },
                        innerSize: { x: r.innerSize.x, y: r.innerSize.y },
                    };
                }),
            )
            .toMatchObject({
                size: stateBeforeMove.size,
                innerSize: stateBeforeMove.innerSize,
            });
        const centerAfterMove = await page.evaluate(
            () =>
                (window as any).app.activeFrame.regionSet.regions.find(
                    (item: any) => item.regionId === 1,
                ).center,
        );
        expect(centerAfterMove.x).toBeGreaterThan(stateBeforeMove.center.x);
        expect(centerAfterMove.y).toBeGreaterThan(stateBeforeMove.center.y);

        const annulusState = () =>
            page.evaluate(() => {
                const r = (
                    window as any
                ).app.activeFrame.regionSet.regions.find(
                    (item: any) => item.regionId === 1,
                );
                return {
                    isValid: r.isValid,
                    size: { x: r.size.x, y: r.size.y },
                    innerSize: { x: r.innerSize.x, y: r.innerSize.y },
                    rotation: r.rotation,
                };
            });

        // Dragging the top-right corner resizes the outer ellipse; the inner axes keep half of it.
        const corner = await page.evaluate(() => {
            const frame = (window as any).app.activeFrame;
            const r = frame.regionSet.regions.find(
                (item: any) => item.regionId === 1,
            );
            const rect = document
                .querySelector('.region-stage > .konvajs-content > canvas')!
                .getBoundingClientRect();
            const fv =
                frame.requiredFrameViewForRegionRender ||
                frame.currentFrameView;
            const toScreen = (ix: number, iy: number) => ({
                x:
                    rect.left +
                    ((ix - fv.xMin) / (fv.xMax - fv.xMin)) * rect.width,
                y:
                    rect.top +
                    ((fv.yMax - iy) / (fv.yMax - fv.yMin)) * rect.height,
            });
            return {
                topRight: toScreen(
                    r.center.x + r.size.y,
                    r.center.y + r.size.x,
                ),
                top: toScreen(r.center.x, r.center.y + r.size.x),
            };
        });
        const beforeCorner = await annulusState();
        await page.mouse.move(corner.topRight.x, corner.topRight.y);
        await page.mouse.down();
        await page.mouse.move(corner.topRight.x + 30, corner.topRight.y - 30, {
            steps: 8,
        });
        await page.mouse.up();
        await expect
            .poll(async () => (await annulusState()).size.x)
            .toBeGreaterThan(beforeCorner.size.x);
        const afterCorner = await annulusState();
        expect(afterCorner.isValid).toBe(true);
        expect(afterCorner.size.y).toBeGreaterThan(beforeCorner.size.y);
        expect(afterCorner.innerSize.x / afterCorner.size.x).toBeCloseTo(
            0.5,
            6,
        );
        expect(afterCorner.innerSize.y / afterCorner.size.y).toBeCloseTo(
            0.5,
            6,
        );
        expect(afterCorner.rotation).toBe(0);

        // Dragging the rotator, 15 px above the top anchor, turns the annulus without resizing it.
        const top = await page.evaluate(() => {
            const frame = (window as any).app.activeFrame;
            const r = frame.regionSet.regions.find(
                (item: any) => item.regionId === 1,
            );
            const rect = document
                .querySelector('.region-stage > .konvajs-content > canvas')!
                .getBoundingClientRect();
            const fv =
                frame.requiredFrameViewForRegionRender ||
                frame.currentFrameView;
            return {
                center: {
                    x:
                        rect.left +
                        ((r.center.x - fv.xMin) / (fv.xMax - fv.xMin)) *
                            rect.width,
                    y:
                        rect.top +
                        ((fv.yMax - r.center.y) / (fv.yMax - fv.yMin)) *
                            rect.height,
                },
                top: {
                    x:
                        rect.left +
                        ((r.center.x - fv.xMin) / (fv.xMax - fv.xMin)) *
                            rect.width,
                    y:
                        rect.top +
                        ((fv.yMax - (r.center.y + r.size.x)) /
                            (fv.yMax - fv.yMin)) *
                            rect.height,
                },
            };
        });
        const rotator = { x: top.top.x, y: top.top.y - 15 };
        const radius = top.center.y - rotator.y;
        await page.mouse.move(rotator.x, rotator.y);
        await page.mouse.down();
        await page.mouse.move(top.center.x + radius, top.center.y, {
            steps: 8,
        });
        await page.mouse.up();
        await expect
            .poll(async () => Math.abs((await annulusState()).rotation))
            .toBeGreaterThan(30);
        const afterRotation = await annulusState();
        expect(afterRotation.isValid).toBe(true);
        expect(afterRotation.size).toEqual(afterCorner.size);
        expect(afterRotation.innerSize).toEqual(afterCorner.innerSize);
    });

    test('A workspace restores annulus regions and annotations, and leaves out a region the backend refused', async ({
        page,
    }) => {
        test.setTimeout(60_000);
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('HD163296_13CO_2-1_subimage.fits');
        const name = `e2e-annulus-${test.info().workerIndex}-${Date.now()}`;
        const workspaceDialog = (mode: 'Save' | 'Open') =>
            page.getByRole('dialog', {
                name: `${mode} Workspace`,
                exact: true,
            });
        const savedRegions = () =>
            page.evaluate(() =>
                (window as any).app.activeFrame.regionSet.regions
                    .filter((r: any) => r.regionId !== 0)
                    .map((r: any) => ({
                        idSaved: r.regionId > 0,
                        type: r.regionType,
                        name: r.name,
                        color: r.color,
                        rotation: r.rotation,
                        points: r.controlPoints.map((p: any) => ({
                            x: p.x,
                            y: p.y,
                        })),
                    }))
                    .sort((a: any, b: any) => a.type - b.type),
            );
        const expected = [
            {
                idSaved: true,
                type: 5,
                name: 'Saved ring',
                color: '#ff00ff',
                rotation: 35,
                points: [
                    { x: 45, y: 45 },
                    { x: 12, y: 20 },
                    { x: 6, y: 10 },
                ],
            },
            {
                idSaved: true,
                type: 17,
                name: 'Saved annotation ring',
                color: '#00ff00',
                rotation: 20,
                points: [
                    { x: 70, y: 25 },
                    { x: 6, y: 9 },
                    { x: 2, y: 3 },
                ],
            },
        ];

        try {
            await page.evaluate(() => {
                const rs = (window as any).app.activeFrame.regionSet;
                const region = rs.addAnnulusRegion(
                    { x: 45, y: 45 },
                    20,
                    12,
                    10,
                    6,
                );
                region.setName('Saved ring');
                region.setColor('#ff00ff');
                region.setRotation(35);
                const annotation = rs.addAnnAnnulusRegion(
                    { x: 70, y: 25 },
                    9,
                    6,
                    3,
                    2,
                );
                annotation.setName('Saved annotation ring');
                annotation.setColor('#00ff00');
                annotation.setRotation(20);
                // The backend refuses an ellipse with a negative axis, so the region keeps a temporary ID.
                rs.addEllipticalRegion({ x: 30, y: 30 }, -5, 3);
            });
            await expect
                .poll(async () =>
                    (await savedRegions()).map((r: any) => [r.type, r.idSaved]),
                )
                .toEqual([
                    [4, false],
                    [5, true],
                    [17, true],
                ]);
            await expect
                .poll(() => regionRgbCount(page, [255, 0, 255]))
                .toBeGreaterThan(0);

            await carta.selectMenuItem('File', 'Save Workspace');
            await expect(workspaceDialog('Save')).toBeVisible();
            await workspaceDialog('Save')
                .getByPlaceholder('Enter workspace name')
                .fill(name);
            await workspaceDialog('Save')
                .getByRole('button', { name: 'Save', exact: true })
                .click();
            await expect(
                page.getByText('Workspace saved', { exact: true }),
            ).toBeVisible();

            await carta.goto();
            await carta.selectMenuItem('File', 'Open Workspace');
            await expect(workspaceDialog('Open')).toBeVisible();
            await workspaceDialog('Open')
                .getByPlaceholder('Enter workspace name')
                .fill(name);
            await workspaceDialog('Open')
                .getByRole('button', { name: 'Open', exact: true })
                .click();
            await expect(workspaceDialog('Open')).toBeHidden();
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            !(window as any).app.isLoadingWorkspace &&
                            (window as any).app.activeFrame?.frameInfo.fileInfo
                                .name,
                    ),
                )
                .toBe('HD163296_13CO_2-1_subimage.fits');
            await expect.poll(savedRegions).toEqual(expected);
            await expect
                .poll(() => regionRgbCount(page, [255, 0, 255]))
                .toBeGreaterThan(0);
            await expect
                .poll(() => regionRgbCount(page, [0, 255, 0]))
                .toBeGreaterThan(0);
        } finally {
            await page
                .evaluate(
                    (name) =>
                        (window as any).app?.apiService?.clearWorkspace(name),
                    name,
                )
                .catch(() => undefined);
        }
    });
});

const annotationTypes = [
    { name: 'Point', type: 7 },
    { name: 'Line', type: 8 },
    { name: 'Rectangle', type: 10 },
    { name: 'Ellipse', type: 11 },
    { name: 'Polygon', type: 12 },
    { name: 'Polyline', type: 9 },
    { name: 'Vector', type: 13 },
    { name: 'Text', type: 15 },
    { name: 'Compass', type: 16 },
    { name: 'Ruler', type: 14 },
    { name: 'Annulus', type: 17 },
];

async function createAnnotations(page: Page) {
    const canvas = page.locator('.region-stage canvas').first();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    for (const [index, annotation] of annotationTypes.entries()) {
        await page.getByTestId('annotation-shortcut-dropdown').click();
        if (index === 0)
            await expect(
                page.locator('[data-testid^="annotation-shortcut-dropdown-"]'),
            ).toHaveCount(annotationTypes.length);
        await page
            .getByTestId(
                `annotation-shortcut-dropdown-${annotation.name.toLowerCase()}`,
            )
            .click();
        const x = box!.width * (0.12 + (index % 6) * 0.15);
        const y = box!.height * (index < 6 ? 0.3 : 0.65);
        if (annotation.name === 'Point' || annotation.name === 'Compass') {
            await canvas.click({ position: { x, y } });
        } else if (
            annotation.name === 'Polygon' ||
            annotation.name === 'Polyline'
        ) {
            const vertices = [
                { x: x - 40, y: y - 30 },
                { x: x + 40, y: y - 30 },
                { x, y: y + 30 },
            ];
            for (const position of vertices) await canvas.click({ position });
            await canvas.dblclick({ position: vertices[2] });
        } else {
            if (annotation.name === 'Annulus') {
                await page.keyboard.down('Shift');
            }
            await canvas.dragTo(canvas, {
                sourcePosition: { x: x - 45, y: y - 30 },
                targetPosition: { x: x + 45, y: y + 30 },
            });
            if (annotation.name === 'Annulus') {
                await page.keyboard.up('Shift');
            }
        }
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.activeFrame.regionSet.regions
                        .filter((r: any) => r.isAnnotation && !r.isTemporary)
                        .map((r: any) => r.regionType),
                ),
            )
            .toEqual(annotationTypes.slice(0, index + 1).map((a) => a.type));
    }
}
