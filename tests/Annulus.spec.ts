import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '../fixtures';
import {
    fixtureBrowserPath,
    PlaywrightDevPage,
    waitForTiles,
} from '../utilities';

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

test.describe('Annulus regions', () => {
    test('A single click makes an annulus around the clicked place, and a drag from its center makes a circular one', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await waitForTiles(page);
        const canvas = page
            .locator('.region-stage > .konvajs-content > canvas')
            .first();
        const box = (await canvas.boundingBox())!;
        const view = await page.evaluate(
            () => (window as any).app.activeFrame.requiredFrameView,
        );
        const placeOf = (x: number, y: number) => ({
            x: box.x + ((x - view.xMin) / (view.xMax - view.xMin)) * box.width,
            y: box.y + ((view.yMax - y) / (view.yMax - view.yMin)) * box.height,
        });
        const last = () =>
            page.evaluate(() => {
                const region = (
                    window as any
                ).app.activeFrame.regionSet.regions.at(-1);
                return {
                    type: region.regionType,
                    isTemporary: region.isTemporary,
                    isValid: region.isValid,
                    center: region.center,
                    size: region.size,
                    innerSize: region.innerSize,
                    rotation: region.rotation,
                };
            });

        await page.getByTestId('annulus-region-shortcut-button').click();
        const clicked = placeOf(5, 9);
        await page.mouse.click(clicked.x, clicked.y);
        await expect
            .poll(last)
            .toMatchObject({ type: 5, isTemporary: false, isValid: true });
        const byClick = await last();
        expect(byClick.center.x).toBeCloseTo(5, 1);
        expect(byClick.center.y).toBeCloseTo(9, 1);
        expect(byClick.innerSize).toEqual({
            x: byClick.size.x / 2,
            y: byClick.size.y / 2,
        });

        await page.getByTestId('annulus-region-shortcut-button').click();
        const [from, to] = [placeOf(10, 6), placeOf(13, 8)];
        await page.keyboard.down('Shift');
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 5 });
        await page.mouse.up();
        await page.keyboard.up('Shift');
        await expect
            .poll(async () => (await last()).center.x)
            .toBeGreaterThan(9);
        const byDrag = await last();
        expect(byDrag).toMatchObject({ type: 5, isValid: true, rotation: 0 });
        expect(byDrag.size.x).toBeCloseTo(byDrag.size.y, 6);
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

        // The tooltip of the button can cover the next one.
        await page.mouse.move(0, 0);
        await expect(
            page.locator('.bp6-tooltip').filter({ hasText: 'Focus' }),
        ).toHaveCount(0);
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

    test('Annulus regions come back from CRTF and DS9 files with their axes and angle, a circular one without an angle', async ({
        page,
    }) => {
        test.setTimeout(60_000);
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        // Each run of the test has files of its own.
        const fileOf = (name: string) => {
            const unique = name.replace('.', `-${test.info().workerIndex}.`);
            return {
                name: unique,
                path: path.resolve(__dirname, `../test_data/${unique}`),
            };
        };
        const ds9Roundtrip = fileOf('annulus-roundtrip-world.reg');
        const crtfRoundtrip = fileOf('annulus-roundtrip-world.crtf');
        const invalidPartial = fileOf('annulus-invalid-partial.reg');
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
                    // A circle has no angle, so it must not come back.
                    45,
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

            // CASA has no elliptical annulus, so it is a comment that CARTA reads, and the user is told.
            await exportFile(crtfRoundtrip.name, 'CRTF region file');
            await expect(
                page
                    .locator('.bp6-toast')
                    .filter({
                        hasText: 'Only CARTA can read this shape in CRTF files',
                    })
                    .first(),
            ).toBeVisible();
            await expect.poll(() => existsSync(crtfRoundtrip.path)).toBe(true);
            const crtfText = readFileSync(crtfRoundtrip.path, 'utf8');
            expect(crtfText).toMatch(/^annulus ?\[\[.*CircRing/m);
            expect(crtfText).toMatch(/^# ellipseannulus ?\[\[.*EllipRing/m);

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
                .toHaveLength(3);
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
            const crtfEllip = crtfImported.find(
                (r: any) => r.name === 'EllipRing',
            );
            expect(crtfEllip.type).toBe(5);
            expect(crtfEllip.size.x).toBeCloseTo(20, 2);
            expect(crtfEllip.size.y).toBeCloseTo(12, 2);
            expect(crtfEllip.innerSize.x).toBeCloseTo(10, 2);
            expect(crtfEllip.innerSize.y).toBeCloseTo(6, 2);
            expect(crtfEllip.rotation).toBeCloseTo(35, 1);
            const crtfCirc = crtfImported.find(
                (r: any) => r.name === 'CircRing',
            );
            expect(crtfCirc).toBeTruthy();
            expect(crtfCirc.type).toBe(5);
            expect(crtfCirc.size.x).toBeCloseTo(10, 2);
            expect(crtfCirc.innerSize.x).toBeCloseTo(4, 2);
            expect(crtfCirc.rotation).toBe(0);

            // Several rings of one line become regions of their own. A shape that CARTA does not have gives a message, and the others still come.
            writeFileSync(
                invalidPartial.path,
                [
                    '# Region file format: DS9 version 4.1',
                    'image',
                    'annulus(45,45,5,15) # text={ValidRing}',
                    'annulus(45,45,5,10,15) # text={MultiRing}',
                    'panda(45,45,0,90,1,5,15,1) # text={Panda}',
                    'ellipse(45,45,5,10,15,20,35) # text={DifferentShapes}',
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
                            .map((r: any) => [
                                r.regionType,
                                r.center.x,
                                r.center.y,
                                r.innerSize.x,
                                r.size.x,
                            ]),
                    ),
                )
                .toEqual([
                    [5, 44, 44, 5, 15],
                    [5, 44, 44, 5, 10],
                    [5, 44, 44, 10, 15],
                ]);
            for (const message of [
                'panda is not supported',
                'two ellipses of different shapes is not supported',
            ])
                await expect(
                    page
                        .locator('.bp6-toast')
                        .filter({ hasText: message })
                        .first(),
                ).toBeVisible();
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

    test('A workspace restores annulus regions and annotations', async ({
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
            });
            await expect
                .poll(async () =>
                    (await savedRegions()).map((r: any) => [r.type, r.idSaved]),
                )
                .toEqual([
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
