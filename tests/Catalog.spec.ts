import { readFile } from 'node:fs/promises';
import {
    expect,
    test,
    type Locator,
    type Page,
    type TestInfo,
} from '../fixtures';
import {
    clickClearOfTooltip,
    fixtureBrowserPath,
    LayoutName,
    PlaywrightDevPage,
} from '../utilities';

const imageDirectory =
    process.env.CATALOG_IMAGE_DIRECTORY ?? `${fixtureBrowserPath}/catalogs`;
const catalogDirectory = process.env.CATALOG_TABLE_DIRECTORY ?? imageDirectory;
const fileBrowser = (page: Page) => page.locator('.file-browser-dialog');
const catalogWidget = (page: Page) =>
    page
        .locator('.catalog-overlay')
        .filter({ has: page.getByTestId('catalog-file-dropdown') });

async function pickFile(
    page: Page,
    name: string,
    directory: string,
    list: 'fileList' | 'catalogFileList',
    action: string,
    closesDialog = true,
) {
    const dialog = fileBrowser(page);
    await expect(dialog).toBeVisible();
    await dialog.locator('.edit-path-button').click();
    const input = dialog.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await input.fill(directory);
    await input.press('Enter');
    await expect
        .poll(() =>
            page.evaluate(
                ({ list, directory, name }) => {
                    const files = (window as any).app?.fileBrowserStore?.[list];
                    return (
                        !(window as any).app.fileBrowserStore.isLoadingList &&
                        files?.directory === directory &&
                        files.files?.some((file: any) => file.name === name)
                    );
                },
                { list, directory, name },
            ),
        )
        .toBe(true);
    const filter = dialog.getByRole('textbox', {
        name: 'Filter by filename with fuzzy',
    });
    const target = dialog.getByText(name, { exact: true }).first();
    // A breadcrumb refresh can clear the input after the store lists the file.
    await expect(async () => {
        await filter.fill(name);
        await expect(target).toBeVisible({ timeout: 1500 });
    }).toPass({ timeout: 6000 });
    await target.click();
    await dialog.getByRole('button', { name: action, exact: true }).click();
    if (closesDialog) await expect(dialog).toBeHidden();
}

async function openImage(page: Page, name = 'catalog-image.fits') {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await expect(fileBrowser(page)).toBeVisible();
    const usage = page.getByRole('button', {
        name: 'No, do not send usage data',
    });
    if (await usage.isVisible()) await usage.click();
    const alert = page
        .getByRole('alertdialog')
        .getByRole('button', { name: 'OK' });
    if (await alert.isVisible()) await alert.click();
    await pickFile(page, name, imageDirectory, 'fileList', 'Load');
    await carta.applyLayout(LayoutName.Default);
    await expect(page.getByTestId('x-profiler-info')).toBeVisible();
    await expectCanvasInk(page, '#raster-canvas');
    return carta;
}

async function openCatalog(page: Page, name: string, expectedEntries = 5) {
    await new PlaywrightDevPage(page).selectMenuItem('File', 'Import Catalog');
    await pickFile(
        page,
        name,
        catalogDirectory,
        'catalogFileList',
        'Load catalog',
    );
    const catalog = catalogWidget(page);
    await expectCatalogInfo(catalog, `total ${expectedEntries} entries`);
    return catalog;
}

async function ink(page: Page, selector: string) {
    return page.evaluate((selector) => {
        const source = document.querySelector<HTMLCanvasElement>(selector);
        if (!source?.width || !source.height) return 0;
        const copy = document.createElement('canvas');
        copy.width = source.width;
        copy.height = source.height;
        const context = copy.getContext('2d')!;
        context.drawImage(source, 0, 0);
        const rgba = context.getImageData(0, 0, copy.width, copy.height).data;
        let visible = 0;
        for (let offset = 3; offset < rgba.length; offset += 4)
            if (rgba[offset]) visible++;
        return visible;
    }, selector);
}

async function imagePosToCanvasCss(page: Page, imageX: number, imageY: number) {
    return page.evaluate(
        ({ imageX, imageY }) => {
            const canvas =
                document.querySelector<HTMLCanvasElement>('#catalog-canvas')!;
            const bounds = canvas.getBoundingClientRect();
            const view = (window as any).app.activeFrame.requiredFrameView;
            return {
                x:
                    ((imageX - view.xMin) / (view.xMax - view.xMin)) *
                    bounds.width,
                y:
                    ((view.yMax - imageY) / (view.yMax - view.yMin)) *
                    bounds.height,
            };
        },
        { imageX, imageY },
    );
}

async function sourceRegionInk(
    page: Page,
    imageX: number,
    imageY: number,
    imageRadius = 6,
) {
    return page.evaluate(
        ({ imageX, imageY, imageRadius }) => {
            const source =
                document.querySelector<HTMLCanvasElement>('#catalog-canvas');
            if (!source?.width || !source.height) return 0;
            const view = (window as any).app.activeFrame.requiredFrameView;
            const scaleX = source.width / (view.xMax - view.xMin);
            const scaleY = source.height / (view.yMax - view.yMin);
            const centerX = (imageX - view.xMin) * scaleX;
            const centerY = (view.yMax - imageY) * scaleY;
            const x0 = Math.max(0, Math.floor(centerX - imageRadius * scaleX));
            const x1 = Math.min(
                source.width,
                Math.ceil(centerX + imageRadius * scaleX),
            );
            const y0 = Math.max(0, Math.floor(centerY - imageRadius * scaleY));
            const y1 = Math.min(
                source.height,
                Math.ceil(centerY + imageRadius * scaleY),
            );
            const copy = document.createElement('canvas');
            copy.width = source.width;
            copy.height = source.height;
            const context = copy.getContext('2d')!;
            context.drawImage(source, 0, 0);
            const rgba = context.getImageData(
                x0,
                y0,
                Math.max(1, x1 - x0),
                Math.max(1, y1 - y0),
            ).data;
            let visible = 0;
            for (let offset = 3; offset < rgba.length; offset += 4)
                if (rgba[offset]) visible++;
            return visible;
        },
        { imageX, imageY, imageRadius },
    );
}

async function visibleSources(page: Page, imageSize = 16) {
    return page.evaluate((imageSize) => {
        const store = (window as any).app.catalogStore;
        const ids = store.activeCatalogFiles;
        const points = store.catalogGLData.get(ids[ids.length - 1]);
        const x = points.x as Float32Array;
        const y = points.y as Float32Array;
        return Array.from(x).filter(
            (value, i) =>
                value >= 0 &&
                value < imageSize &&
                y[i] >= 0 &&
                y[i] < imageSize,
        ).length;
    }, imageSize);
}

async function expectCanvasInk(page: Page, selector: string) {
    await expect.poll(() => ink(page, selector)).toBeGreaterThan(0);
}

async function rgbPixelCount(
    page: Page,
    selector: string,
    rgb: [number, number, number],
) {
    return page.evaluate(
        ({ selector, rgb }) => {
            const source = document.querySelector<HTMLCanvasElement>(selector);
            if (!source?.width || !source.height) return 0;
            const copy = document.createElement('canvas');
            copy.width = source.width;
            copy.height = source.height;
            const context = copy.getContext('2d')!;
            context.drawImage(source, 0, 0);
            const rgba = context.getImageData(
                0,
                0,
                copy.width,
                copy.height,
            ).data;
            let count = 0;
            for (let offset = 0; offset < rgba.length; offset += 4)
                if (
                    rgba[offset] === rgb[0] &&
                    rgba[offset + 1] === rgb[1] &&
                    rgba[offset + 2] === rgb[2] &&
                    rgba[offset + 3] > 0
                )
                    count++;
            return count;
        },
        { selector, rgb },
    );
}

async function expectCanvasRgb(
    page: Page,
    selector: string,
    rgb: [number, number, number],
) {
    await expect
        .poll(() => rgbPixelCount(page, selector, rgb))
        .toBeGreaterThan(0);
}

async function expectCatalogInfo(catalog: Locator, text: string) {
    await expect(
        catalog.getByTestId('catalog-table-filtering-info'),
    ).toContainText(text);
}

async function plotOverlay(
    page: Page,
    catalog: Locator,
    expectedSources: number,
    imageSize = 16,
) {
    await catalog.getByTestId('catalog-plot-button').click();
    await expect
        .poll(() => visibleSources(page, imageSize))
        .toBe(expectedSources);
    if (expectedSources > 0) {
        await expectCanvasInk(page, '#catalog-canvas');
        await expectCanvasRgb(page, '#catalog-canvas', [0, 163, 150]);
    }
}

async function plotChart(
    page: Page,
    catalog: Locator,
    type: 'histogram' | 'scatter',
) {
    await clickClearOfTooltip(catalog.getByTestId('catalog-plot-button'));
    await expect(
        page.getByTestId(`catalog-${type}-plot`).locator('canvas').first(),
    ).toBeVisible();
}

async function checkPlotToolbar(
    page: Page,
    plot: Locator,
    type: 'histogram' | 'scatter',
    testInfo: TestInfo,
) {
    const toolbar = plot.locator('.profiler-toolbar');
    await page.mouse.move(0, 0);
    await expect(toolbar).toHaveCSS('opacity', '0');
    await plot.hover();
    await expect(toolbar).toHaveCSS('opacity', '1');
    const buttons = toolbar.locator('a');
    await expect(buttons).toHaveCount(type === 'histogram' ? 2 : 5);
    for (const button of await buttons.all()) {
        await expect(button).toBeVisible();
        await expect(button).toBeEnabled();
    }
    if (type === 'scatter') {
        for (const name of ['Lasso select', 'Zoom', 'Box select']) {
            const button = toolbar.getByRole('button', { name, exact: true });
            await clickClearOfTooltip(button);
            await expect(button).toHaveClass(/bp6-active/);
        }
    }
    const imageDownload = page.waitForEvent('download');
    await clickClearOfTooltip(
        toolbar
            .locator('a')
            .filter({ has: page.locator('[data-icon="floppy-disk"]') }),
    );
    const image = await imageDownload;
    const content =
        type === 'histogram' ? 'histogram-Flux' : 'scatter-Flux-Size';
    expect(image.suggestedFilename()).toMatch(
        new RegExp(`^catalog-${content}-\\d{4}(?:-\\d{2}){5}\\.png$`),
    );
    await image.saveAs(testInfo.outputPath(`${type}-export.png`));
    await page.mouse.move(0, 0);
    await expect(toolbar).toHaveCSS('opacity', '0');
    await plot.hover();
    await expect(toolbar).toHaveCSS('opacity', '1');
}

async function exportedPlotBins(
    page: Page,
    plot: Locator,
    type: 'histogram' | 'scatter',
    columns = type === 'histogram' ? 'Flux' : 'Flux-Size',
) {
    const downloadPromise = page.waitForEvent('download');
    await plot
        .locator('.profiler-toolbar a')
        .filter({ has: page.locator('[data-icon="th"]') })
        .click();
    const download = await downloadPromise;
    const content = `${type}-${columns}`;
    expect(download.suggestedFilename()).toMatch(
        new RegExp(`^catalog-${content}-\\d{4}(?:-\\d{2}){5}\\.tsv$`),
    );
    const data = await readFile((await download.path())!, 'utf8');
    return data
        .trim()
        .split('\n')
        .filter((line) => !line.startsWith('#'))
        .map((line) => line.split('\t').map(Number));
}

async function selectedSourceIndices(page: Page) {
    return page.evaluate(() => {
        const catalogStore = (window as any).app.catalogStore;
        const ids = catalogStore.activeCatalogFiles;
        return Array.from(
            catalogStore.catalogProfileStores.get(ids[ids.length - 1])
                .selectedPointIndices,
        );
    });
}

async function overlayGeometry(page: Page) {
    return page.evaluate(() => {
        const catalogStore = (window as any).app.catalogStore;
        const ids = catalogStore.activeCatalogFiles;
        const display = catalogStore.getCatalogDisplayStore(
            ids[ids.length - 1],
        );
        const values = (array: Float32Array) =>
            Array.from(array, (value) =>
                Number.isFinite(value) ? value : null,
            );
        return {
            majorInput: values(display.sizeMapData),
            minorInput: values(display.sizeMinorMapData),
            angleInput: values(display.orientationMapData),
            major: values(display.sizeArray()),
            minor: values(display.sizeMinorArray()),
            angles: values(display.orientationArray()),
        };
    });
}

async function expectSelectedSources(
    page: Page,
    catalog: Locator,
    indices: number[],
) {
    await expect.poll(() => selectedSourceIndices(page)).toEqual(indices);
    for (const index of indices) {
        await expect(
            catalog
                .getByTestId(`filterable-table-${index}-0`)
                .locator(
                    'xpath=ancestor::div[contains(@class,"bp6-table-cell")][1]',
                ),
        ).toHaveClass(/intent-danger/);
    }
}

async function choose(page: Page, button: Locator, option: string) {
    await button.click();
    await page
        .getByRole('menuitem', { name: option, exact: true })
        .last()
        .click();
}

async function checkViewerAndProfiler(
    page: Page,
    testInfo: TestInfo,
    label: string,
) {
    await expect(page.locator('#raster-canvas').first()).toBeVisible();
    const profile = page.locator('.line-plot-component').first();
    await expect(profile.locator('canvas').first()).toBeVisible();
    await expectCanvasInk(page, '.line-plot-component canvas');
    await page
        .getByTestId('viewer-div')
        .screenshot({ path: testInfo.outputPath(`${label}-viewer.png`) });
    await profile.screenshot({
        path: testInfo.outputPath(`${label}-spatial-profile.png`),
    });
}

test.describe('Catalog Widget', () => {
    test.describe.configure({ mode: 'serial' });
    test.setTimeout(90_000);

    test('Viewer toolbar selects a rendered catalog source', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        const usage = page.getByRole('button', {
            name: 'No, do not send usage data',
        });
        if (await usage.isVisible()) await usage.click();
        const alert = page
            .getByRole('alertdialog')
            .getByRole('button', { name: 'OK' });
        if (await alert.isVisible()) await alert.click();
        await pickFile(
            page,
            'catalog-image.fits',
            imageDirectory,
            'fileList',
            'Load',
        );
        await expectCanvasInk(page, '#raster-canvas');
        const catalog = await openCatalog(page, 'catalog-sky.vot');
        await catalog.getByTestId('catalog-plot-button').click();
        await expectCanvasInk(page, '#catalog-canvas');
        await expectCanvasRgb(page, '#catalog-canvas', [0, 163, 150]);
        await carta.closeWidget('catalog-overlay');

        const viewer = page.getByTestId('viewer-div');
        await viewer.hover();
        const selection = page.getByTestId('toolbar-catalog-selection-button');
        await expect(selection).toBeEnabled();
        await selection.click();
        await expect(selection).toHaveClass(/bp6-active/);
        await page
            .locator('#catalog-canvas')
            .click({ position: { x: 100, y: 100 } });
        await expect.poll(() => selectedSourceIndices(page)).toHaveLength(1);
        await expectCanvasRgb(page, '#catalog-canvas', [172, 47, 51]);
        await page.mouse.move(0, 0);
        await expect(viewer.locator('.image-ratio-popup')).toHaveCSS(
            'opacity',
            '0',
        );
        await expect(viewer).toHaveScreenshot(
            'image-viewer-catalog-selection.png',
            { maxDiffPixelRatio: 0.02 },
        );
    });

    test('Updates the catalog row highlight without scrolling', async ({
        page,
    }, testInfo) => {
        await openImage(page);
        const catalog = await openCatalog(page, 'catalog-sky.vot');
        await plotOverlay(page, catalog, 4);

        const alpha = catalog.getByTestId('filterable-table-0-0');
        const beta = catalog.getByTestId('filterable-table-1-0');
        const highlightedNames = catalog.locator(
            '.bp6-table-cell.bp6-intent-danger [data-testid^="filterable-table-"][data-testid$="-0"]',
        );

        // Unset column widths force Blueprint to redraw the grid on every update,
        // masking stale highlights. Reproduce a table with all columns sized.
        const handles = catalog.locator(
            '.column-filter-table .bp6-table-quadrant-top .bp6-table-column-headers .bp6-table-resize-handle-target',
        );
        await expect(handles).toHaveCount(5);
        for (const handle of await handles.all()) {
            await handle.dblclick({ timeout: 3000 });
        }

        await expect
            .poll(() =>
                page.evaluate(() => {
                    const store = (window as any).app.catalogStore;
                    const id = store.activeCatalogFiles.at(-1);
                    return store.catalogProfileStores.get(id).tableColumnWidths;
                }),
            )
            .toEqual(Array(5).fill(expect.any(Number)));

        // Playwright can scroll a partially visible target into view on click.
        await expect(alpha).toBeInViewport({ ratio: 1 });
        await expect(beta).toBeInViewport({ ratio: 1 });
        await alpha.click();
        await expect.poll(() => selectedSourceIndices(page)).toEqual([0]);
        await expect(highlightedNames).toHaveText(['Alpha']);

        await beta.click();
        await expect.poll(() => selectedSourceIndices(page)).toEqual([1]);
        await expect(highlightedNames).toHaveText(['Beta']);

        await beta.click();
        await expect.poll(() => selectedSourceIndices(page)).toEqual([]);
        await expect(highlightedNames).toHaveCount(0);
        await checkViewerAndProfiler(page, testInfo, 'catalog-row-highlight');
    });

    test('Loads sky sources, filters and sorts the table, and edits overlay styling', async ({
        page,
    }, testInfo) => {
        const carta = await openImage(page);
        const catalog = await openCatalog(page, 'catalog-sky.vot');
        await expect(
            catalog.getByTestId('catalog-rendering-column-x-dropdown'),
        ).toContainText('RAJ2000');
        await expect(
            catalog.getByTestId('catalog-rendering-column-y-dropdown'),
        ).toContainText('DEJ2000');
        await expect(catalog.getByTestId('filterable-table-0-0')).toHaveText(
            'Alpha',
        );
        await expect(catalog.getByTestId('filterable-table-0-3')).toHaveText(
            '10',
        );
        await plotOverlay(page, catalog, 4);

        await catalog
            .getByTestId('filterable-table-filter-input-3')
            .first()
            .fill('>=30');
        await catalog.getByTestId('catalog-filter-button').click();
        await expectCatalogInfo(catalog, '3 filtered entries');
        await catalog.getByTestId('filterable-table-header-3').last().click();
        await expectCatalogInfo(catalog, '3 filtered entries');
        await catalog.getByTestId('catalog-reset-button').click();
        await expectCatalogInfo(catalog, 'total 5 entries');
        await catalog.getByTestId('catalog-plot-button').click();

        const maxRows = catalog.locator('.catalog-max-rows input');
        await maxRows.fill('2');
        await maxRows.press('Tab');
        await expectCatalogInfo(catalog, 'top 2 entries');
        await maxRows.fill('5');
        await maxRows.press('Tab');

        await catalog.getByTestId('catalog-size-button').click();
        const size = page.getByTestId('catalog-settings-size-input');
        await expect(size).toBeVisible();
        await size.fill('14');
        await size.press('Tab');
        const sizeColumn = page.getByTestId(
            'catalog-settings-major-size-column-dropdown',
        );
        await choose(page, sizeColumn, 'Size');
        await expect(sizeColumn).toContainText('Size');
        const sizes = await overlayGeometry(page);
        expect(sizes.majorInput).toEqual([4, 6, 8, 10, 12]);
        expect(sizes.major).toHaveLength(5);
        expect(
            sizes.major.every(
                (value, index, all) =>
                    index === 0 ||
                    (value !== null &&
                        all[index - 1] !== null &&
                        value > all[index - 1]!),
            ),
        ).toBe(true);
        await expectCanvasInk(page, '#catalog-canvas');
        await expectCanvasRgb(page, '#catalog-canvas', [0, 163, 150]);
        await page.getByTestId('catalog-settings-color-tab-title').click();
        await expect(
            page.getByTestId('catalog-settings-color-column-dropdown'),
        ).toBeVisible();
        await choose(
            page,
            page.getByTestId('catalog-settings-color-column-dropdown'),
            'Flux',
        );
        await expect(
            page.getByTestId('catalog-settings-color-column-dropdown'),
        ).toContainText('Flux');
        await page
            .getByTestId('catalog-settings-orientation-tab-title')
            .click();
        await expect(
            page.getByTestId('catalog-settings-orientation-column-dropdown'),
        ).toBeVisible();
        await choose(
            page,
            page.getByTestId('catalog-settings-orientation-column-dropdown'),
            'Size',
        );
        await carta.closeWidget('catalog-overlay-floating-settings');
        await expectCanvasInk(page, '#catalog-canvas');
        await checkViewerAndProfiler(page, testInfo, 'sky-catalog');
    });

    test('Verifies histogram bins and selects catalog rows from a bar', async ({
        page,
    }, testInfo) => {
        await openImage(page);
        const catalog = await openCatalog(page, 'catalog-sky.vot');
        await choose(
            page,
            catalog.getByTestId('catalog-rendering-type-dropdown'),
            'Histogram',
        );
        await choose(
            page,
            catalog.getByTestId('catalog-rendering-column-x-dropdown'),
            'Flux',
        );
        await plotChart(page, catalog, 'histogram');
        const plot = page.getByTestId('catalog-histogram-plot');
        const canvas = plot.locator('canvas');
        const selector = '[data-testid="catalog-histogram-plot"] canvas';
        await expectCanvasRgb(page, selector, [33, 93, 176]);
        await checkPlotToolbar(page, plot, 'histogram', testInfo);
        const bins = await exportedPlotBins(page, plot, 'histogram');
        expect(bins.map((bin) => bin[1])).toEqual([2, 1, 2]);
        for (const [index, bin] of bins.entries()) {
            expect(bin[0]).toBeCloseTo(10 + ((index + 0.5) * 40.04) / 3, 6);
        }
        // Locate the first bar by its rendered RGB, in CSS pixels.
        const position = await canvas.evaluate((canvas: HTMLCanvasElement) => {
            const { width, height } = canvas;
            const rgba = canvas
                .getContext('2d')!
                .getImageData(0, 0, width, height).data;
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    const offset = (y * width + x) * 4;
                    if (
                        rgba[offset] === 33 &&
                        rgba[offset + 1] === 93 &&
                        rgba[offset + 2] === 176 &&
                        rgba[offset + 3] === 255
                    ) {
                        const bounds = canvas.getBoundingClientRect();
                        return {
                            x: ((x + 3) * bounds.width) / width,
                            y: ((y + 3) * bounds.height) / height,
                        };
                    }
                }
            }
            throw new Error('No blue histogram bar was rendered');
        });
        await canvas.click({ position });
        await expectSelectedSources(page, catalog, [0, 1]);
        await page.mouse.move(0, 0);
        await expectCanvasRgb(page, selector, [172, 47, 51]);
        await plot.screenshot({
            path: testInfo.outputPath('histogram-selection.png'),
        });
        await checkViewerAndProfiler(page, testInfo, 'histogram-selection');
    });

    test('Verifies scatter values and selects a catalog row from a point', async ({
        page,
    }, testInfo) => {
        await openImage(page);
        const catalog = await openCatalog(page, 'catalog-sky.vot');
        await choose(
            page,
            catalog.getByTestId('catalog-rendering-type-dropdown'),
            '2D scatter',
        );
        await choose(
            page,
            catalog.getByTestId('catalog-rendering-column-x-dropdown'),
            'Flux',
        );
        await choose(
            page,
            catalog.getByTestId('catalog-rendering-column-y-dropdown'),
            'Size',
        );
        await plotChart(page, catalog, 'scatter');
        const plot = page.getByTestId('catalog-scatter-plot');
        const selector =
            '[data-testid="catalog-scatter-plot"] canvas[data-overlay]';
        await expectCanvasRgb(page, selector, [33, 93, 176]);
        await checkPlotToolbar(page, plot, 'scatter', testInfo);
        expect(await exportedPlotBins(page, plot, 'scatter')).toEqual([
            [10, 4],
            [20, 6],
            [30, 8],
            [40, 10],
            [50, 12],
        ]);
        // The middle source (30, 8) is at the center of the rendered point bounds.
        const position = await plot
            .locator('canvas[data-overlay]')
            .evaluate((canvas: HTMLCanvasElement) => {
                const copy = document.createElement('canvas');
                copy.width = canvas.width;
                copy.height = canvas.height;
                const context = copy.getContext('2d')!;
                context.drawImage(canvas, 0, 0);
                const rgba = context.getImageData(
                    0,
                    0,
                    copy.width,
                    copy.height,
                ).data;
                let left = copy.width,
                    right = 0,
                    top = copy.height,
                    bottom = 0;
                for (let y = 0; y < copy.height; y++) {
                    for (let x = 0; x < copy.width; x++) {
                        const offset = (y * copy.width + x) * 4;
                        if (
                            rgba[offset] === 33 &&
                            rgba[offset + 1] === 93 &&
                            rgba[offset + 2] === 176 &&
                            rgba[offset + 3] === 255
                        ) {
                            left = Math.min(left, x);
                            right = Math.max(right, x);
                            top = Math.min(top, y);
                            bottom = Math.max(bottom, y);
                        }
                    }
                }
                const bounds = canvas.getBoundingClientRect();
                return {
                    x: (((left + right) / 2) * bounds.width) / copy.width,
                    y: (((top + bottom) / 2) * bounds.height) / copy.height,
                };
            });
        await plot.locator('.annotation-stage canvas').click({ position });
        await expectSelectedSources(page, catalog, [2]);
        await page.mouse.move(0, 0);
        await expectCanvasRgb(page, selector, [172, 47, 51]);
        await plot.screenshot({
            path: testInfo.outputPath('scatter-selection.png'),
        });
        await checkViewerAndProfiler(page, testInfo, 'scatter-selection');
    });

    test('Renders angular major and minor axes with position angles and missing values', async ({
        page,
    }, testInfo) => {
        const carta = await openImage(page, 'catalog-angular-size-image.fits');
        const catalog = await openCatalog(page, 'catalog-angular-size.vot', 10);
        await expect(catalog.getByTestId('filterable-table-0-3')).toHaveText(
            '4',
        );
        await expect(catalog.getByTestId('filterable-table-0-4')).toHaveText(
            '2',
        );
        await expect(catalog.getByTestId('filterable-table-0-5')).toHaveText(
            '0',
        );
        await expect(catalog.getByTestId('filterable-table-4-4')).toHaveText(
            'NaN',
        );
        await expect(catalog.getByTestId('filterable-table-7-3')).toHaveText(
            'NaN',
        );
        await plotOverlay(page, catalog, 10, 24);

        await catalog.getByTestId('catalog-size-button').click();
        const settings = page.locator('.catalog-settings');
        await settings
            .getByRole('button', { name: 'Angular size', exact: true })
            .click();
        await settings.getByTestId('catalog-settings-shape-dropdown').click();
        await page.getByTestId('catalog-settings-shape-ellipse-lined').click();

        const majorSizeColumn = settings.getByTestId(
            'catalog-settings-major-size-column-dropdown',
        );
        await choose(page, majorSizeColumn, 'MajorAxis');
        const minorSizeColumn = settings.getByRole('button', {
            name: 'None',
            exact: true,
        });
        await choose(page, minorSizeColumn, 'MinorAxis');
        const sizeTab = settings.getByRole('tabpanel', { name: 'Size' });
        await expect(
            sizeTab.getByRole('button', { name: 'MajorAxis', exact: true }),
        ).toBeVisible();
        await expect(
            sizeTab.getByRole('button', { name: 'MinorAxis', exact: true }),
        ).toBeVisible();
        await page
            .getByTestId('catalog-settings-orientation-tab-title')
            .click();
        const orientationColumn = page.getByTestId(
            'catalog-settings-orientation-column-dropdown',
        );
        await choose(page, orientationColumn, 'PositionAngle');

        await expect(orientationColumn).toContainText('PositionAngle');
        const diameter = await overlayGeometry(page);
        expect(diameter.majorInput).toEqual([
            4,
            8,
            12,
            16,
            10,
            null,
            6,
            null,
            9,
            7,
        ]);
        expect(diameter.minorInput).toEqual([
            2,
            3,
            5,
            8,
            null,
            4,
            3,
            2,
            null,
            3,
        ]);
        expect(diameter.angleInput).toEqual([
            0,
            30,
            75,
            120,
            45,
            90,
            null,
            -30,
            150,
            null,
        ]);
        expect(diameter.major).toEqual(diameter.majorInput);
        expect(diameter.minor).toEqual(diameter.minorInput);
        expect(diameter.angles).toEqual([
            25, 50, 87.5, 125, 62.5, 100, 0, 0, 150, 0,
        ]);
        await expectCanvasInk(page, '#catalog-canvas');
        await expectCanvasRgb(page, '#catalog-canvas', [0, 163, 150]);
        await expect(page.locator('#catalog-canvas')).toHaveScreenshot(
            'catalog-angular-axes.png',
            { maxDiffPixels: 5 },
        );

        await settings.getByRole('tab', { name: 'Size', exact: true }).click();
        await settings
            .getByTestId('catalog-settings-axis-type-radius-button')
            .click();
        await expectCanvasInk(page, '#catalog-canvas');
        await expect(page.locator('#catalog-canvas')).toHaveScreenshot(
            'catalog-angular-axes-radius.png',
            { maxDiffPixels: 5 },
        );
        await settings
            .getByTestId('catalog-settings-axis-type-diameter-button')
            .click();
        // CatalogDisplayStore.test.ts covers the radius-to-diameter factor.
        // Compare with the same settings tab visible as the initial capture.
        await page
            .getByTestId('catalog-settings-orientation-tab-title')
            .click();
        await expect(page.locator('#catalog-canvas')).toHaveScreenshot(
            'catalog-angular-axes.png',
            { maxDiffPixels: 5 },
        );

        await carta.closeWidget('catalog-overlay-floating-settings');
        await expectCanvasInk(page, '#catalog-canvas');
        await checkViewerAndProfiler(page, testInfo, 'angular-size-catalog');
    });

    test('Omits sources with NaN sizes in angular size mode', async ({
        page,
    }, testInfo) => {
        const carta = await openImage(page, 'catalog-angular-size-image.fits');
        let catalog = await openCatalog(page, 'catalog-angular-nan.vot', 3);
        await plotOverlay(page, catalog, 3, 24);

        await catalog.getByTestId('catalog-size-button').click();
        const settings = page.locator('.catalog-settings');
        await settings
            .getByRole('button', { name: 'Angular size', exact: true })
            .click();
        await choose(
            page,
            settings.getByTestId('catalog-settings-major-size-column-dropdown'),
            'MajorAxis',
        );
        await carta.closeWidget('catalog-overlay-floating-settings');
        await carta.closeWidget('catalog-overlay');

        // Valid (5,5) and NaNMinor (19,19) are plotted in circle mode; NaNMajor (19,5) is omitted.
        await expect.poll(() => sourceRegionInk(page, 5, 5)).toBeGreaterThan(0);
        await expect
            .poll(() => sourceRegionInk(page, 19, 19))
            .toBeGreaterThan(0);
        await expect.poll(() => sourceRegionInk(page, 19, 5)).toBe(0);

        const viewer = page.getByTestId('viewer-div');
        await viewer.hover();
        const selection = page.getByTestId('toolbar-catalog-selection-button');
        await expect(selection).toBeEnabled();
        await selection.click();
        await expect(selection).toHaveClass(/bp6-active/);

        // Clicking at NaNMajor's position must not select row 1 because it is not plotted.
        await page
            .locator('#catalog-canvas')
            .click({ position: await imagePosToCanvasCss(page, 19, 5) });
        await expect.poll(() => selectedSourceIndices(page)).toHaveLength(1);
        expect(await selectedSourceIndices(page)).not.toContain(1);

        // Re-open catalog & settings, switch to Ellipse and map MinorAxis.
        await page.locator('#CatalogWidgetButton').click();
        catalog = catalogWidget(page);
        await expect(catalog).toBeVisible();
        await catalog.getByTestId('catalog-size-button').click();
        await settings.getByTestId('catalog-settings-shape-dropdown').click();
        await page.getByTestId('catalog-settings-shape-ellipse-lined').click();
        await choose(
            page,
            settings.getByRole('button', { name: 'None', exact: true }),
            'MinorAxis',
        );
        await carta.closeWidget('catalog-overlay-floating-settings');
        await carta.closeWidget('catalog-overlay');

        // Only Valid (5,5) has finite major & minor; both NaNMajor and NaNMinor are omitted.
        await expect.poll(() => sourceRegionInk(page, 5, 5)).toBeGreaterThan(0);
        await expect.poll(() => sourceRegionInk(page, 19, 5)).toBe(0);
        await expect.poll(() => sourceRegionInk(page, 19, 19)).toBe(0);

        // Clicking at NaNMinor's position selects the only plotted source (row 0), not row 2.
        await page
            .locator('#catalog-canvas')
            .click({ position: await imagePosToCanvasCss(page, 19, 19) });
        await expect.poll(() => selectedSourceIndices(page)).toEqual([0]);

        // Switching back to Custom mode plots all 3 sources again (working variant).
        await page.locator('#CatalogWidgetButton').click();
        catalog = catalogWidget(page);
        await catalog.getByTestId('catalog-size-button').click();
        await settings
            .getByRole('button', { name: 'Custom', exact: true })
            .click();
        await carta.closeWidget('catalog-overlay-floating-settings');
        await carta.closeWidget('catalog-overlay');

        await expect.poll(() => sourceRegionInk(page, 5, 5)).toBeGreaterThan(0);
        await expect
            .poll(() => sourceRegionInk(page, 19, 5))
            .toBeGreaterThan(0);
        await expect
            .poll(() => sourceRegionInk(page, 19, 19))
            .toBeGreaterThan(0);
        await checkViewerAndProfiler(page, testInfo, 'angular-nan-omitted');
    });

    test('Shows, sorts, filters and plots missing integers and logical values', async ({
        page,
    }, testInfo) => {
        // test_data/create-catalogs.mjs writes these rows.
        const count = Array.from({ length: 60 }, (_, i) =>
            i === 1 || i === 55 ? null : ((i * 7) % 60) + 1,
        );
        const carta = await openImage(page);
        const catalog = await openCatalog(page, 'cat-missing-values.fits', 60);
        const cell = (row: number, column: number) =>
            catalog.getByTestId(`filterable-table-${row}-${column}`);
        const [NAME, COUNT, FLAG] = [0, 3, 4];

        await expect(cell(0, COUNT)).toHaveText('1');
        await expect(cell(1, COUNT)).toHaveText('');
        await expect(cell(2, COUNT)).toHaveText('15');
        await expect(cell(0, FLAG)).toHaveText('true');
        await expect(cell(1, FLAG)).toHaveText('false');
        await expect(cell(2, FLAG)).toHaveText('');

        // Plotting loads all rows. All sources have a place, also without a COUNT.
        await plotOverlay(page, catalog, 60);
        const loadedCounts = () =>
            page.evaluate((column) => {
                const store = (window as any).app.catalogStore;
                const rows = store.catalogProfileStores.get(
                    store.activeCatalogFiles.at(-1),
                ).rows;
                return Array.from(
                    rows.data.get(column).data as ArrayLike<number>,
                    (value) => (Number.isFinite(value) ? value : null),
                ).slice(0, rows.visibleRowCount);
            }, COUNT);
        await expect.poll(loadedCounts).toEqual(count);

        // The sizes take the same numbers, with none where one is missing.
        await catalog.getByTestId('catalog-size-button').click();
        const sizeColumn = page.getByTestId(
            'catalog-settings-major-size-column-dropdown',
        );
        await choose(page, sizeColumn, 'COUNT');
        await expect
            .poll(async () => (await overlayGeometry(page)).majorInput)
            .toEqual(count);
        await expectCanvasInk(page, '#catalog-canvas');
        await carta.closeWidget('catalog-overlay-floating-settings');

        // Missing values come last in both directions.
        const header = catalog.getByTestId(`filterable-table-header-${COUNT}`);
        const known = count
            .filter((value) => value !== null)
            .sort((a, b) => a - b);
        for (const sorted of [known, known.toReversed()]) {
            await header.last().click();
            await expect(cell(0, COUNT)).toHaveText(String(sorted[0]));
            await catalog.getByTestId('catalog-plot-button').click();
            await expect.poll(loadedCounts).toEqual([...sorted, null, null]);
        }
        await catalog.getByTestId('catalog-reset-button').click();
        await expectCatalogInfo(catalog, 'total 60 entries');

        // 1 to 9 without the missing 8. The odd rows are false, but one is missing.
        const filter = (column: number) =>
            catalog
                .getByTestId(`filterable-table-filter-input-${column}`)
                .first();
        for (const [column, text, entries] of [
            [COUNT, '<10', 8],
            [FLAG, 'F', 29],
        ] as const) {
            await filter(column).fill(text);
            await catalog.getByTestId('catalog-filter-button').click();
            await expectCatalogInfo(catalog, `${entries} filtered entries`);
            await catalog.getByTestId('catalog-reset-button').click();
            await expectCatalogInfo(catalog, 'total 60 entries');
        }
        await filter(NAME).fill('S55');
        await catalog.getByTestId('catalog-filter-button').click();
        await expectCatalogInfo(catalog, '1 filtered entries');
        await expect(cell(0, NAME)).toHaveText('S55');
        await expect(cell(0, COUNT)).toHaveText('');
        await expect(cell(0, FLAG)).toHaveText('false');
        await catalog.getByTestId('catalog-reset-button').click();
        await expectCatalogInfo(catalog, 'total 60 entries');

        // A histogram of COUNT has only the known numbers. It takes the rows that
        // are loaded, so load all of them again with the overlay.
        await catalog.getByTestId('catalog-plot-button').click();
        await expect.poll(loadedCounts).toEqual(count);
        await choose(
            page,
            catalog.getByTestId('catalog-rendering-type-dropdown'),
            'Histogram',
        );
        await choose(
            page,
            catalog.getByTestId('catalog-rendering-column-x-dropdown'),
            'COUNT',
        );
        await plotChart(page, catalog, 'histogram');
        const plot = page.getByTestId('catalog-histogram-plot');
        const bins = await exportedPlotBins(page, plot, 'histogram', 'COUNT');
        expect(bins.reduce((sum, bin) => sum + bin[1], 0)).toBe(58);
        // The bins start at 1, not at the number that stands for a missing one.
        expect(bins[0][0]).toBeGreaterThan(1);
        await checkViewerAndProfiler(page, testInfo, 'missing-values');
    });

    test('Plots angular ellipses without clip bounds and hides them when a mapped column is empty', async ({
        page,
    }, testInfo) => {
        const carta = await openImage(page, 'catalog-angular-size-image.fits');
        const catalog = await openCatalog(page, 'catalog-angular-nan.vot', 3);
        await plotOverlay(page, catalog, 3, 24);
        const catalogId = await page.evaluate(
            () => (window as any).app.catalogStore.activeCatalogFiles[0],
        );
        await catalog.getByTestId('catalog-size-button').click();
        const settings = page.locator('.catalog-settings');
        await settings
            .getByRole('button', { name: 'Angular size', exact: true })
            .click();
        await settings.getByTestId('catalog-settings-shape-dropdown').click();
        await page.getByTestId('catalog-settings-shape-ellipse-lined').click();
        await choose(
            page,
            settings.getByTestId('catalog-settings-major-size-column-dropdown'),
            'MajorAxis',
        );
        await choose(
            page,
            settings.getByRole('button', { name: 'None', exact: true }),
            'MinorAxis',
        );
        await carta.closeWidget('catalog-overlay-floating-settings');
        await carta.closeWidget('catalog-overlay');

        await expect.poll(() => sourceRegionInk(page, 5, 5)).toBeGreaterThan(0);
        // Exercise the transient store state directly because Angular size has no clip inputs.
        await page.evaluate(async (catalogId) => {
            const display = (
                window as any
            ).app.catalogStore.getCatalogDisplayStore(catalogId);
            display.setSizeColumnMin(undefined, 'clipd');
            display.setSizeColumnMax(undefined, 'clipd');
            display.setSizeMinorColumnMin(undefined, 'clipd');
            display.setSizeMinorColumnMax(undefined, 'clipd');
            await new Promise<void>((resolve) =>
                requestAnimationFrame(() =>
                    requestAnimationFrame(() => resolve()),
                ),
            );
        }, catalogId);
        await expect.poll(() => sourceRegionInk(page, 5, 5)).toBeGreaterThan(0);
        await expect.poll(() => sourceRegionInk(page, 19, 19)).toBe(0);
        await checkViewerAndProfiler(
            page,
            testInfo,
            'angular-size-without-clip-bounds',
        );

        // Removing the column itself still clears its texture and suppresses the draw.
        await page.evaluate((catalogId) => {
            const app = (window as any).app;
            const profile =
                app.catalogStore.catalogProfileStores.get(catalogId);
            profile.rows.data.delete(
                profile.getColumnHeader('MinorAxis').columnIndex,
            );
            app.activeFrame.setZoom(app.activeFrame.zoomLevel * 1.05);
        }, catalogId);
        await expect.poll(() => ink(page, '#catalog-canvas')).toBe(0);
    });

    test('Uses the Custom ellipse area fallback for a constant minor column', async ({
        page,
    }, testInfo) => {
        const carta = await openImage(page, 'catalog-angular-size-image.fits');
        const catalog = await openCatalog(page, 'catalog-angular-nan.vot', 3);
        await plotOverlay(page, catalog, 3, 24);

        await catalog.getByTestId('catalog-size-button').click();
        const settings = page.locator('.catalog-settings');
        await settings.getByTestId('catalog-settings-shape-dropdown').click();
        await page.getByTestId('catalog-settings-shape-ellipse-lined').click();
        const sizeInput = settings.getByTestId('catalog-settings-size-input');
        await sizeInput.fill('36');
        await sizeInput.press('Tab');
        const thickness = settings.getByTestId(
            'catalog-settings-thickness-input',
        );
        await thickness.fill('1');
        await thickness.press('Tab');
        await choose(
            page,
            settings.getByTestId('catalog-settings-major-size-column-dropdown'),
            'MajorAxis',
        );
        await settings.getByRole('tab', { name: 'Minor', exact: true }).click();
        await choose(
            page,
            settings.getByRole('button', { name: 'None', exact: true }).last(),
            'MinorAxis',
        );
        const diameterInk = await sourceRegionInk(page, 5, 5);
        expect(diameterInk).toBeGreaterThan(0);

        // A constant mapped column has no range. With a major size of 36 px,
        // the area fallback gives a minor diameter of 2 * sqrt(36 / pi) px.
        // This is narrower than the diameter fallback's 36 / sqrt(3) px.
        // Allow for feathering and rasterization when comparing ink counts.
        await settings
            .getByRole('button', { name: 'Area', exact: true })
            .click();
        await expect
            .poll(() => sourceRegionInk(page, 5, 5))
            .toBeLessThan(diameterInk * 0.75);
        await expect.poll(() => sourceRegionInk(page, 5, 5)).toBeGreaterThan(0);
        await carta.closeWidget('catalog-overlay-floating-settings');
        await checkViewerAndProfiler(
            page,
            testInfo,
            'custom-ellipse-minor-area',
        );
    });

    test('Skips sources whose angular sizes overflow during conversion when selecting', async ({
        page,
    }, testInfo) => {
        const carta = await openImage(page, 'catalog-angular-size-image.fits');
        const catalog = await openCatalog(
            page,
            'catalog-angular-overflow.vot',
            2,
        );
        await plotOverlay(page, catalog, 2, 24);

        await catalog.getByTestId('catalog-size-button').click();
        const settings = page.locator('.catalog-settings');
        await settings
            .getByRole('button', { name: 'Angular size', exact: true })
            .click();
        await choose(
            page,
            settings.getByTestId('catalog-settings-major-size-column-dropdown'),
            'MajorAxis',
        );
        // The 1 arcsec-per-pixel image converts 0.001 degrees to 3.6 pixels,
        // but 1e38 degrees exceeds the float32 range when converted to pixels.
        await choose(
            page,
            settings.getByRole('button', { name: 'arcsec', exact: true }),
            'deg',
        );
        await carta.closeWidget('catalog-overlay-floating-settings');
        await carta.closeWidget('catalog-overlay');

        await expect.poll(() => sourceRegionInk(page, 5, 5)).toBeGreaterThan(0);
        await expect.poll(() => sourceRegionInk(page, 19, 5)).toBe(0);
        await page.getByTestId('viewer-div').hover();
        const selection = page.getByTestId('toolbar-catalog-selection-button');
        await selection.click();
        await expect(selection).toHaveClass(/bp6-active/);
        await page.locator('#catalog-canvas').click({
            position: await imagePosToCanvasCss(page, 19, 5),
        });
        await expect.poll(() => selectedSourceIndices(page)).toEqual([0]);
        await checkViewerAndProfiler(page, testInfo, 'angular-size-overflow');
    });

    test('Keeps catalog selection in the clicked image when a source is omitted', async ({
        page,
    }, testInfo) => {
        const image = 'catalog-angular-size-image.fits';
        const table = 'catalog-angular-nan.vot';
        const carta = await openImage(page, image);
        const visibleCatalogIds = () =>
            page.evaluate(() => [
                ...(window as any).app.catalogStore.activeCatalogFiles,
            ]);
        const firstCatalog = await openCatalog(page, table, 3);
        await plotOverlay(page, firstCatalog, 3, 24);
        const [shown] = await visibleCatalogIds();
        await firstCatalog.getByTestId('catalog-size-button').click();
        const settings = page.locator('.catalog-settings');
        await settings
            .getByRole('button', { name: 'Angular size', exact: true })
            .click();
        await choose(
            page,
            settings.getByTestId('catalog-settings-major-size-column-dropdown'),
            'MajorAxis',
        );
        await carta.closeWidget('catalog-overlay-floating-settings');
        await carta.closeWidget('catalog-overlay');

        // Open the same image as a second, unmatched frame so the catalog coordinates coincide.
        await page.evaluate(
            ({ directory, image }) =>
                (window as any).app
                    .appendFile(directory, image)
                    .then(() => undefined),
            { directory: imageDirectory, image },
        );
        const otherCatalog = await openCatalog(page, table, 3);
        await plotOverlay(page, otherCatalog, 3, 24);
        const [hidden] = await visibleCatalogIds();
        expect(hidden).not.toBe(shown);
        await carta.closeWidget('catalog-overlay');
        await page.evaluate(() => (window as any).app.setActiveImageByIndex(0));
        await expect.poll(visibleCatalogIds).toEqual([shown]);
        await expect.poll(() => sourceRegionInk(page, 5, 5)).toBeGreaterThan(0);
        await expect.poll(() => sourceRegionInk(page, 19, 5)).toBe(0);

        await page.getByTestId('viewer-div').hover();
        const selection = page.getByTestId('toolbar-catalog-selection-button');
        await selection.click();
        await expect(selection).toHaveClass(/bp6-active/);
        await page.locator('#catalog-canvas').click({
            position: await imagePosToCanvasCss(page, 19, 5),
        });
        await expect.poll(() => selectedSourceIndices(page)).toEqual([0]);
        expect(
            await page.evaluate(
                (catalogId) => [
                    ...(
                        window as any
                    ).app.catalogStore.catalogProfileStores.get(catalogId)
                        .selectedPointIndices,
                ],
                hidden,
            ),
        ).toEqual([]);
        await checkViewerAndProfiler(
            page,
            testInfo,
            'catalog-selection-visible-image',
        );

        await page.evaluate(async (catalogId) => {
            const app = (window as any).app;
            const otherFrame = app.catalogStore.frameOf(catalogId);
            await app.setSpatialReference(app.activeFrame);
            await app.setSpatialMatchingEnabled(otherFrame, true);
        }, hidden);
        await expect.poll(visibleCatalogIds).toEqual([shown, hidden]);
        await expect
            .poll(() => sourceRegionInk(page, 19, 5))
            .toBeGreaterThan(0);
        await page.locator('#catalog-canvas').click({
            position: await imagePosToCanvasCss(page, 19, 5),
        });
        await expect
            .poll(async () =>
                page.evaluate(
                    (catalogId) => [
                        ...(
                            window as any
                        ).app.catalogStore.catalogProfileStores.get(catalogId)
                            .selectedPointIndices,
                    ],
                    hidden,
                ),
            )
            .toEqual([1]);
    });

    test('Handles pixel and invalid coordinates, closes and switches catalogs', async ({
        page,
    }, testInfo) => {
        await openImage(page);
        const catalog = await openCatalog(page, 'catalog-sky.vot');
        await openCatalog(page, 'catalog-pixel.vot');
        await choose(
            page,
            catalog.getByTestId('catalog-rendering-type-dropdown'),
            'Image overlay',
        );
        await expect(
            catalog.getByTestId('catalog-rendering-column-x-dropdown'),
        ).toContainText('xcentroid');
        await expect(
            catalog.getByTestId('catalog-rendering-column-y-dropdown'),
        ).toContainText('ycentroid');
        await plotOverlay(page, catalog, 4);

        await openCatalog(page, 'catalog-invalid.vot');
        await plotOverlay(page, catalog, 3);
        await catalog.getByTestId('catalog-close-button').click();
        await expectCatalogInfo(catalog, 'total 5 entries');
        await catalog.getByTestId('catalog-file-dropdown').click();
        await page.getByRole('menuitem', { name: /catalog-sky\.vot/ }).click();
        await expect(catalog.getByTestId('filterable-table-0-0')).toHaveText(
            'Alpha',
        );
        await expect(
            catalog.getByTestId('catalog-rendering-column-x-dropdown'),
        ).toContainText('RAJ2000');
        await checkViewerAndProfiler(page, testInfo, 'catalog-coordinates');
    });

    test('Keeps sky sources off a shifted image while pixel sources remain visible', async ({
        page,
    }, testInfo) => {
        await openImage(page, 'catalog-image-shifted.fits');
        const catalog = await openCatalog(page, 'catalog-sky.vot');
        await plotOverlay(page, catalog, 0);
        await openCatalog(page, 'catalog-pixel.vot');
        await plotOverlay(page, catalog, 4);
        await checkViewerAndProfiler(page, testInfo, 'shifted-image');
    });

    test('Imports a VOTable with an XML extension and renders its sources', async ({
        page,
    }, testInfo) => {
        const carta = await openImage(page);
        const control = await openCatalog(page, 'catalog-sky.vot');
        await plotOverlay(page, control, 4);
        const reference = await coordinatePoints(page);
        await control.getByTestId('catalog-close-button').click();

        const catalog = await openCatalog(page, 'catalog-sky.xml');
        await catalog.getByTestId('catalog-file-dropdown').click();
        await expect(
            page.getByRole('menuitem', { name: /catalog-sky\.xml/ }),
        ).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(catalog.getByTestId('filterable-table-0-0')).toHaveText(
            'Alpha',
        );
        await plotOverlay(page, catalog, 4);
        expect(await coordinatePoints(page)).toEqual(reference);
        await carta.closeWidget('catalog-overlay');
        await checkViewerAndProfiler(page, testInfo, 'xml-catalog');
    });

    test('Rejects XML without table data and recovers by loading a valid catalog', async ({
        page,
    }, testInfo) => {
        await openImage(page);
        await new PlaywrightDevPage(page).selectMenuItem(
            'File',
            'Import Catalog',
        );
        await pickFile(
            page,
            'catalog-missing-tabledata.xml',
            catalogDirectory,
            'catalogFileList',
            'Load catalog',
            false,
        );
        const alert = page.getByRole('alertdialog');
        await expect(alert).toContainText('Cannot parse table data!');
        await alert.getByRole('button', { name: 'OK' }).click();
        await expect(fileBrowser(page)).toBeVisible();
        expect(
            await page.evaluate(
                () =>
                    (window as any).app.catalogStore.activeCatalogFiles.length,
            ),
        ).toBe(0);
        expect(
            await rgbPixelCount(page, '#catalog-canvas', [0, 163, 150]),
        ).toBe(0);

        await pickFile(
            page,
            'catalog-sky.xml',
            catalogDirectory,
            'catalogFileList',
            'Load catalog',
        );
        const catalog = catalogWidget(page);
        await expectCatalogInfo(catalog, 'total 5 entries');
        await plotOverlay(page, catalog, 4);
        await checkViewerAndProfiler(page, testInfo, 'xml-recovery');
    });
});

// Compare the rendered WCS positions with a decimal-degree control, not a second parser.
async function coordinatePoints(page: Page) {
    return page.evaluate(() => {
        const store = (window as any).app.catalogStore;
        const ids = store.activeCatalogFiles;
        const points = store.catalogGLData.get(ids[ids.length - 1]);
        return Array.from(points.x as Float32Array, (x, index) => ({
            index,
            x,
            y: points.y[index] as number,
        })).filter(({ x, y }) => x >= 0 && x < 16 && y >= 0 && y < 16);
    });
}

test.describe('Catalog coordinate formats', () => {
    test.setTimeout(180_000);

    for (const scenario of [
        {
            name: 'Renders string coordinate formats at the decimal control positions',
            // Syntax/unit combinations live in coordinateFormat.matrix.test.ts.
            // Keep one string and one numeric path through file loading and WCS.
            files: ['01_sexagesimal_colon_units.vot', '11_numeric_radians.vot'],
        },
        {
            name: 'Transforms galactic and ecliptic string coordinates and FK4 equinoxes',
            files: [
                '41_galactic_sexagesimal.vot',
                '43_ecliptic_sexagesimal.vot',
                '44_ecliptic_fk4.vot',
                '45_fk4_b1900.vot',
            ],
        },
        {
            name: 'Finds hidden string coordinates and ignores error column decoys',
            files: [
                '31_coords_past_display_cut_string_nounits.vot',
                '32_decoy_error_columns.vot',
            ],
        },
        {
            name: 'Rejects malformed and out of range rows without moving valid sources',
            files: [
                '21_PARTIAL_out_of_range_lat.vot',
                '22_PARTIAL_unparseable_rows.vot',
            ],
        },
    ]) {
        test(scenario.name, async ({ page }, testInfo) => {
            page.setDefaultTimeout(10_000);
            const carta = await openImage(page, 'catalog-format-image.fits');
            let catalog = await openCatalog(
                page,
                '00_baseline_decimal_deg.vot',
                20,
            );
            await plotOverlay(page, catalog, 20);
            const reference = await coordinatePoints(page);
            await catalog.getByTestId('catalog-close-button').click();
            for (const file of scenario.files) {
                await test.step(file, async () => {
                    catalog = await openCatalog(page, file, 20);
                    const rejected = file.startsWith('21_')
                        ? [1, 8, 16]
                        : file.startsWith('22_')
                          ? [0, 8, 17]
                          : [];
                    await plotOverlay(page, catalog, 20 - rejected.length);
                    const actual = await coordinatePoints(page);
                    expect(actual.map((point) => point.index)).toEqual(
                        reference
                            .filter((point) => !rejected.includes(point.index))
                            .map((point) => point.index),
                    );
                    for (const point of actual) {
                        expect(
                            Math.abs(point.x - reference[point.index].x),
                            `${file} row ${point.index} X`,
                        ).toBeLessThan(0.01);
                        expect(
                            Math.abs(point.y - reference[point.index].y),
                            `${file} row ${point.index} Y`,
                        ).toBeLessThan(0.01);
                    }
                });
                if (file !== scenario.files.at(-1))
                    await catalog.getByTestId('catalog-close-button').click();
            }
            await carta.closeWidget('catalog-overlay');
            await checkViewerAndProfiler(page, testInfo, 'coordinate-formats');
            await expect(page.locator('#catalog-canvas')).toHaveScreenshot(
                `coordinate-overlay-${scenario.files[0].split('_')[0]}.png`,
            );
        });
    }

    test('Clears string axes when switching to numeric histogram and scatter plots', async ({
        page,
    }, testInfo) => {
        page.setDefaultTimeout(10_000);
        const carta = await openImage(page, 'catalog-format-image.fits');
        const catalog = await openCatalog(
            page,
            '01_sexagesimal_colon_units.vot',
            20,
        );
        await plotOverlay(page, catalog, 20);
        for (const [type, plot] of [
            ['Histogram', 'histogram'],
            ['2D scatter', 'scatter'],
        ] as const) {
            if (plot === 'scatter') {
                await choose(
                    page,
                    catalog.getByTestId('catalog-rendering-type-dropdown'),
                    'Image overlay',
                );
                await choose(
                    page,
                    catalog.getByTestId('catalog-rendering-column-x-dropdown'),
                    'RAJ2000',
                );
                await choose(
                    page,
                    catalog.getByTestId('catalog-rendering-column-y-dropdown'),
                    'DEJ2000',
                );
            }
            await choose(
                page,
                catalog.getByTestId('catalog-rendering-type-dropdown'),
                type,
            );
            const x = catalog.getByTestId(
                'catalog-rendering-column-x-dropdown',
            );
            await expect(x).toContainText('None');
            await expect(
                catalog.getByTestId('catalog-plot-button'),
            ).toBeDisabled();
            await x.click();
            await expect(
                page.getByRole('menuitem', { name: 'RAJ2000', exact: true }),
            ).toHaveCount(0);
            await expect(
                page.getByRole('menuitem', { name: 'DEJ2000', exact: true }),
            ).toHaveCount(0);
            await page
                .getByRole('menuitem', { name: 'Jmag', exact: true })
                .last()
                .click();
            if (plot === 'scatter')
                await choose(
                    page,
                    catalog.getByTestId('catalog-rendering-column-y-dropdown'),
                    'Hmag',
                );
            await plotChart(page, catalog, plot);
            const canvas = page
                .getByTestId(`catalog-${plot}-plot`)
                .locator('canvas')
                .first();
            await expectCanvasInk(
                page,
                `[data-testid="catalog-${plot}-plot"] canvas`,
            );
            await expectCanvasRgb(
                page,
                `[data-testid="catalog-${plot}-plot"] canvas${plot === 'scatter' ? '[data-overlay]' : ''}`,
                [33, 93, 176],
            );
            await page.getByTestId(`catalog-${plot}-plot`).hover();
            const values = await exportedPlotBins(
                page,
                page.getByTestId(`catalog-${plot}-plot`),
                plot,
                plot === 'histogram' ? 'Jmag' : 'Jmag-Hmag',
            );
            if (plot === 'histogram') {
                expect(values.reduce((total, bin) => total + bin[1], 0)).toBe(
                    20,
                );
            } else {
                expect(values).toHaveLength(20);
                expect(values[0]).toEqual([14.517, 13.824]);
                expect(values[19]).toEqual([17.385, 16.271]);
            }
            await canvas.screenshot({
                path: testInfo.outputPath(`${plot}-numeric.png`),
            });
        }
        await carta.closeWidget('catalog-overlay');
        await checkViewerAndProfiler(page, testInfo, 'numeric-plot-transition');
    });
    test('Allows manual correction of swapped and anonymous coordinate columns', async ({
        page,
    }, testInfo) => {
        const carta = await openImage(page, 'catalog-format-image.fits');
        let catalog = await openCatalog(
            page,
            '00_baseline_decimal_deg.vot',
            20,
        );
        await plotOverlay(page, catalog, 20);
        const reference = await coordinatePoints(page);
        await catalog.getByTestId('catalog-close-button').click();
        for (const [file, x, y] of [
            ['33_swapped_names.vot', 'DEJ2000', 'RAJ2000'],
            ['34_no_coordinate_names.vot', 'col_a', 'col_b'],
        ]) {
            catalog = await openCatalog(page, file, 20);
            if (file.startsWith('34_'))
                await expect(
                    catalog.getByTestId('catalog-plot-button'),
                ).toBeDisabled();
            await choose(
                page,
                catalog.getByTestId('catalog-rendering-column-x-dropdown'),
                x,
            );
            await choose(
                page,
                catalog.getByTestId('catalog-rendering-column-y-dropdown'),
                y,
            );
            await plotOverlay(page, catalog, 20);
            expect(await coordinatePoints(page)).toEqual(reference);
            if (file.startsWith('33_'))
                await catalog.getByTestId('catalog-close-button').click();
        }
        await carta.closeWidget('catalog-overlay');
        await checkViewerAndProfiler(
            page,
            testInfo,
            'manual-coordinate-columns',
        );
    });

    test('Recognizes unitless string coordinates after an initially blank streamed chunk', async ({
        page,
    }, testInfo) => {
        const carta = await openImage(page, 'catalog-format-image.fits');
        const control = await openCatalog(
            page,
            '00_baseline_decimal_deg.vot',
            20,
        );
        await plotOverlay(page, control, 20);
        const reference = await coordinatePoints(page);
        await control.getByTestId('catalog-close-button').click();
        const catalog = await openCatalog(
            page,
            '60_stream_late_string_format.vot',
            1200,
        );
        await plotOverlay(page, catalog, 1140);
        const points = await coordinatePoints(page);
        expect(points.every((point) => point.index >= 60)).toBe(true);
        for (const point of points) {
            expect(
                reference.some(
                    (control) =>
                        Math.abs(control.x - point.x) < 0.01 &&
                        Math.abs(control.y - point.y) < 0.01,
                ),
            ).toBe(true);
        }
        await expectCatalogInfo(catalog, 'total 1200 entries');
        await carta.closeWidget('catalog-overlay');
        await checkViewerAndProfiler(page, testInfo, 'streamed-coordinates');
    });
});

test('Malformed numeric comparisons cannot be applied to a catalog', async ({
    page,
}) => {
    await openImage(page);
    const catalog = await openCatalog(page, 'catalog-sky.vot');
    const input = catalog
        .getByTestId('filterable-table-filter-input-3')
        .first();
    const apply = catalog.getByTestId('catalog-filter-button');
    for (const filter of ['1>2', '> 1 2', '>1e999']) {
        await input.fill('>=30');
        await expect(apply).toBeEnabled();
        await input.fill(filter);
        await expect(apply).toBeDisabled();
    }
    await input.fill('>=3e1');
    await apply.click();
    await expectCatalogInfo(catalog, '3 filtered entries');
});

test.describe('Numbers with more digits than a float has', () => {
    // test_data/create-64bit.mjs writes these rows. All large IDs are the same number as a 64-bit float.
    const [NAME, ID] = [0, 3];
    const ids: Record<string, string> = {
        Second: '5853498713190525697',
        Small: '42',
        Third: '5853498713190525698',
        First: '5853498713190525696',
        Negative: '-5853498713190525697',
    };

    /** Checks the names and the IDs of the rows that the table shows, from the first row on. */
    async function expectRows(catalog: Locator, names: string[]) {
        for (const [row, name] of names.entries()) {
            await expect(
                catalog.getByTestId(`filterable-table-${row}-${NAME}`),
            ).toHaveText(name);
            await expect(
                catalog.getByTestId(`filterable-table-${row}-${ID}`),
            ).toHaveText(ids[name]);
        }
        await expect(
            catalog.getByTestId(`filterable-table-${names.length}-${NAME}`),
        ).toHaveCount(0);
    }

    test('The table shows all digits of 64-bit IDs, and sorts by them', async ({
        page,
    }) => {
        await openImage(page);
        const catalog = await openCatalog(page, 'catalog-64bit.vot');
        await expectRows(catalog, Object.keys(ids));
        const ascending = ['Negative', 'Small', 'First', 'Second', 'Third'];
        const header = catalog
            .getByTestId(`filterable-table-header-${ID}`)
            .last();
        await header.click();
        await expectRows(catalog, ascending);
        await header.click();
        await expectRows(catalog, ascending.toReversed());
    });

    test('A filter compares all digits of 64-bit IDs', async ({ page }) => {
        await openImage(page);
        const catalog = await openCatalog(page, 'catalog-64bit.vot');
        const input = catalog
            .getByTestId(`filterable-table-filter-input-${ID}`)
            .first();
        for (const [filter, names] of [
            ['== 5853498713190525697', ['Second']],
            ['!= 5853498713190525697', ['Small', 'Third', 'First', 'Negative']],
            ['> 5853498713190525696', ['Second', 'Third']],
            ['<= -5853498713190525697', ['Negative']],
            [
                '5853498713190525696 ... 5853498713190525697',
                ['Second', 'First'],
            ],
            ['== 42', ['Small']],
        ] as const) {
            await input.fill(filter);
            await catalog.getByTestId('catalog-filter-button').click();
            await expectCatalogInfo(
                catalog,
                `${names.length} filtered entries`,
            );
            await expectRows(catalog, [...names]);
            await catalog.getByTestId('catalog-reset-button').click();
            await expectCatalogInfo(catalog, 'total 5 entries');
        }
    });

    test('Dates that differ by a minute get different colors, sizes and angles', async ({
        page,
    }) => {
        const carta = await openImage(page);
        const catalog = await openCatalog(page, 'catalog-64bit.vot');
        await plotOverlay(page, catalog, 5);
        await catalog.getByTestId('catalog-color-button').click();
        await choose(
            page,
            page.getByTestId('catalog-settings-color-column-dropdown'),
            'Date',
        );
        // Filled circles, whose gray goes from black for the first date to white for the last one.
        await page.evaluate(() => {
            const store = (window as any).app.catalogStore;
            const display = store.getCatalogDisplayStore(
                store.activeCatalogFiles.at(-1),
            );
            display.setCatalogShape(2);
            display.setCatalogSize(20);
            display.setColorMap('gray');
        });
        const grays = async () => {
            const levels: number[] = [];
            for (const [x, y] of [
                [3, 4],
                [12, 4],
                [8, 8],
                [3, 12],
                [12, 12],
            ]) {
                const point = await imagePosToCanvasCss(page, x, y);
                levels.push(
                    await page.evaluate(({ x, y }) => {
                        const source =
                            document.querySelector<HTMLCanvasElement>(
                                '#catalog-canvas',
                            )!;
                        const copy = document.createElement('canvas');
                        copy.width = copy.height = 1;
                        const context = copy.getContext('2d')!;
                        const ratio =
                            source.width / source.getBoundingClientRect().width;
                        context.drawImage(source, -x * ratio, -y * ratio);
                        const [r, g, b, a] = context.getImageData(
                            0,
                            0,
                            1,
                            1,
                        ).data;
                        return a === 255 && r === g && g === b ? r : NaN;
                    }, point),
                );
            }
            return levels;
        };
        // The dates are evenly spaced. The colors of a map are steps, so a level can be off by one or two.
        await expect(async () => {
            const levels = await grays();
            for (const [i, level] of levels.entries())
                expect(Math.abs(level - (255 * i) / 4)).toBeLessThanOrEqual(2);
        }).toPass({ timeout: 10_000 });

        await page.getByRole('tab', { name: 'Size', exact: true }).click();
        await choose(
            page,
            page.getByTestId('catalog-settings-major-size-column-dropdown'),
            'Date',
        );
        await page
            .getByTestId('catalog-settings-orientation-tab-title')
            .click();
        await choose(
            page,
            page.getByTestId('catalog-settings-orientation-column-dropdown'),
            'Date',
        );
        const { major, angles } = await overlayGeometry(page);
        for (const values of [major, angles]) {
            expect(values).toHaveLength(5);
            for (let i = 1; i < 5; i++)
                expect(values[i]).toBeGreaterThan(values[i - 1]!);
        }
        await carta.closeWidget('catalog-overlay-floating-settings');
    });
});
