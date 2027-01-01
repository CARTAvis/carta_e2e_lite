import { expect, test, type Locator, type Page } from '../fixtures';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
    clickClearOfTooltip,
    activate,
    control as momentControl,
    generate,
    getFrames,
    LayoutName,
    load,
    open as openMoments,
    setSwitch,
    PlaywrightDevPage,
    renderedPixelRgb,
} from '../utilities';
import {
    WorkspaceDatabase,
    BackendGate,
    backendEvent,
    canvasRgbCount,
    catalog,
    finishRestore,
    catalogDirectory,
    catalogFolder,
    catalogState,
    choose,
    closeCatalogSettings,
    closeGridSettings,
    evidence,
    frontendEvent,
    grid,
    gridState,
    imageViews,
    importCatalog,
    multiPanelSwitch,
    openGridSettings,
    openWorkspace,
    panels,
    plotOverlay,
    PreferenceLog,
    save,
    settledScreen,
    expectSameScreen,
    start,
    workspaceDialog,
    workspaceWarnings,
    expectBackendStoresUserData,
    PreferenceStore,
} from './helpers/workspace';
import { decodeMomentCalculation } from './helpers/icd';

const graph = (page: Page, type: string) =>
    page.getByTestId(`catalog-${type}-plot`);
// Chart.js draws catalog points into a WebGL overlay, so read the plotted values from the stores
// the plot component reads: the shown plot settings, sliced to the visible rows.
async function plotValues(page: Page) {
    return page.evaluate(() => {
        const app = (window as any).app;
        const bindings = app.catalogStore.widgetBindings;
        const shown = bindings
            .componentIds()
            .map((id: string) => bindings.displayedForComponent(id))
            .find((state: any) => state?.widgetId !== undefined);
        const widget = app.widgetsStore.catalogPlotWidgets.get(shown.widgetId);
        const profile = app.catalogStore.catalogProfileStores.get(
            shown.catalogFileId,
        );
        // Layer 05 moved the rows into a Row Source; read either shape.
        const rows = profile.rows?.visibleRowCount ?? profile.numVisibleRows;
        if (!widget.yColumnName)
            return {
                x: Array.from(
                    profile.get1DPlotData(widget.xColumnName).wcsData ?? [],
                ).slice(0, rows),
                y: [],
            };
        const coords = profile.get2DPlotData(
            widget.xColumnName,
            widget.yColumnName,
            profile.rows?.data ?? profile.catalogData,
        );
        return {
            x: Array.from(coords.wcsX ?? []).slice(0, rows),
            y: Array.from(coords.wcsY ?? []).slice(0, rows),
        };
    });
}
async function plot(
    page: Page,
    type: 'histogram' | 'scatter',
    x = 'Flux',
    y = 'Size',
) {
    await choose(
        page,
        catalog(page).getByTestId('catalog-rendering-type-dropdown'),
        type === 'histogram' ? 'Histogram' : '2D scatter',
    );
    await choose(
        page,
        catalog(page).getByTestId('catalog-rendering-column-x-dropdown'),
        x,
    );
    if (type === 'scatter')
        await choose(
            page,
            catalog(page).getByTestId('catalog-rendering-column-y-dropdown'),
            y,
        );
    // The mouse can be over a toolbar button whose tooltip covers the plot button.
    await page.mouse.move(0, 0);
    await expect(page.locator('.bp6-tooltip')).toHaveCount(0);
    await catalog(page).getByTestId('catalog-plot-button').click();
    await expect(graph(page, type).locator('canvas').first()).toBeVisible();
}
// Map a data point through the scatter plot's Chart.js chart area, as its click handler does.
async function plotPixel(page: Page, x: number, y: number) {
    return graph(page, 'scatter')
        .locator('canvas')
        .first()
        .evaluate(
            (canvas: any, { x, y }) => {
                let fiber =
                    canvas[
                        Object.keys(canvas).find((key) =>
                            key.startsWith('__reactFiber$'),
                        )!
                    ];
                while (fiber && !fiber.stateNode?.chartArea)
                    fiber = fiber.return;
                if (!fiber) throw new Error('No scatter plot chart area found');
                const { chartArea, props } = fiber.stateNode;
                if (props.xMin === undefined || props.yMin === undefined)
                    throw new Error('The scatter plot has no axis range yet');
                return {
                    x:
                        chartArea.left +
                        ((x - props.xMin) / (props.xMax - props.xMin)) *
                            (chartArea.right - chartArea.left),
                    y:
                        chartArea.bottom -
                        ((y - props.yMin) / (props.yMax - props.yMin)) *
                            (chartArea.bottom - chartArea.top),
                };
            },
            { x, y },
        );
}
// Floating table widgets can cover the plot; bring the plot widget to the front first.
async function raisePlot(page: Page) {
    await page
        .getByText(/^Catalog 2D scatter/)
        .first()
        .click();
}
async function clickPlotPoint(page: Page, x: number, y: number) {
    await raisePlot(page);
    await graph(page, 'scatter')
        .locator('.annotation-stage')
        .click({ position: await plotPixel(page, x, y) });
}
async function selectPlotPoint(page: Page) {
    await clickPlotPoint(page, 30, 8);
    await expect
        .poll(async () => (await catalogState(page))[0]?.selected)
        .toEqual([2]);
}
// Drag a selection box around data points. The drag starts at the box corner inside the chart area,
// since a press outside it is ignored; the far corner may leave the area and is clamped to it.
async function boxSelect(
    page: Page,
    from: [number, number],
    to: [number, number],
) {
    await raisePlot(page);
    const stage = graph(page, 'scatter').locator('.annotation-stage');
    const box = (await stage.boundingBox())!;
    const low = await plotPixel(page, ...from);
    const high = await plotPixel(page, ...to);
    const pad = 6;
    await page.mouse.move(box.x + high.x + pad, box.y + high.y - pad);
    await page.mouse.down();
    await page.mouse.move(box.x + low.x - pad, box.y + low.y + pad, {
        steps: 5,
    });
    await page.mouse.up();
}
async function catalogFileId(page: Page, name: string) {
    return page.evaluate(
        (name) =>
            [
                ...(
                    window as any
                ).app.catalogStore.catalogProfileStores.entries(),
            ].find(
                ([, profile]: any) =>
                    profile.catalogInfo.fileInfo.name === name,
            )?.[0] as number | undefined,
        name,
    );
}
// Which catalog each table and plot widget shows, with the shown plot's columns and fit.
async function widgetState(page: Page) {
    return page.evaluate(() => {
        const app = (window as any).app;
        const bindings = app.catalogStore.widgetBindings;
        return {
            tables: [...app.widgetsStore.catalogWidgets.keys()].map(
                (id: string) => bindings.catalogOf(id),
            ),
            plots: bindings.componentIds().map((id: string) => {
                const shown = bindings.displayedForComponent(id);
                const widget =
                    shown?.widgetId === undefined
                        ? undefined
                        : app.widgetsStore.catalogPlotWidgets.get(
                              shown.widgetId,
                          );
                return {
                    catalog: shown?.catalogFileId,
                    x: widget?.xColumnName,
                    y: widget?.yColumnName,
                    isFittingEnabled: widget?.isFittingEnabled,
                    slope: widget?.isFittingResultVisible
                        ? widget.fitting.slope
                        : undefined,
                };
            }),
        };
    });
}
// The end-of-restore report lists what was not restored as saved. It is modal, so close it.
async function summaryWarning(page: Page, name: string) {
    const report = page.locator('.workspace-restore-report-dialog');
    await expect(report.locator('.bp6-dialog-header')).toContainText(
        `Workspace restore report${name}`,
    );
    await expect.poll(() => workspaceWarnings(page)).not.toEqual([]);
    await report.getByTestId('workspace-restore-report-close-button').click();
    await expect(report).toBeHidden();
}

/** Returns a saved SIMBAD catalog on the first image of a workspace, as a save writes it. */
function simbadCatalog(workspace: any, id: number, radius = 1) {
    return {
        id,
        associatedImageId: workspace.files[0].id,
        source: {
            type: 'simbad',
            center: { x: 180, y: -30 },
            system: 'FK5',
            radius,
            radiusUnits: 'arcmin',
            maxObjects: 5,
        },
        displayConfig: {
            imageOverlay: { xAxis: 'ra', yAxis: 'dec', system: 'FK5' },
        },
    };
}
/** Starts opening a saved workspace from the app, without waiting for the restore to end. */
async function startRestore(page: Page, name = 'roundtrip') {
    await page.evaluate((name) => {
        (window as any).workspaceLoad = (window as any).app.loadWorkspace(name);
    }, name);
}
/**
 * Chooses a file in the file browser that Recovery opened, from a directory relative to the top
 * level folder. A double click chooses the file, as the Choose button does.
 */
async function chooseInBrowser(
    page: Page,
    name: string,
    directoryPath: string,
    { doubleClick = false } = {},
) {
    const browser = page.getByTestId('file-browser-dialog');
    await expect(browser).toBeVisible();
    await browser.locator('.edit-path-button').click();
    const directory = browser.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(directoryPath);
    await directory.press('Enter');
    const file = browser.getByText(name, { exact: true }).first();
    if (doubleClick) {
        await file.dblclick();
    } else {
        await file.click();
        await browser.getByTestId('file-browser-choose-button').click();
    }
    await expect(browser).toBeHidden();
}

function simbadResponse() {
    return {
        metadata: [
            { name: 'ra', datatype: 'DOUBLE', unit: 'deg' },
            { name: 'dec', datatype: 'DOUBLE', unit: 'deg' },
            { name: 'main_id', datatype: 'CHAR' },
        ],
        data: [
            [180.004, -30.003, 'Alpha'],
            [179.999, -30, 'Beta'],
        ],
    };
}

test.beforeAll(async ({ cartaBackend }) => {
    await expectBackendStoresUserData(cartaBackend.url);
});

// One backend is shared with the other specs; workspace storage and remote services are per-page.
test.describe('Workspace', () => {
    test.setTimeout(90_000);
    let database: WorkspaceDatabase;
    let gate: BackendGate;
    test.beforeEach(async ({ page }) => {
        await new PreferenceStore().install(page);
        page.setDefaultTimeout(10_000);
        database = new WorkspaceDatabase();
        await database.install(page);
        gate = new BackendGate();
        await gate.install(page);
        await start(page);
    });
    test.afterEach(() => gate.release());

    test('Keeps the saved zoom and center when a workspace opens at startup with the zoom mode set to fit', async ({
        page,
    }) => {
        const view = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                const frame = app.activeFrame;
                return {
                    zoomMode: app.preferenceStore.zoomMode,
                    zoom: frame?.zoomLevel,
                    center: frame && { x: frame.center.x, y: frame.center.y },
                };
            });
        await page.evaluate(() => {
            const app = (window as any).app;
            app.preferenceStore.setPreference('zoomMode', 'fit');
            app.activeFrame.setZoom(7.5);
            app.activeFrame.setCenter(12, 20);
        });
        const saved = await view();
        expect(saved).toEqual({
            zoomMode: 'fit',
            zoom: 7.5,
            center: { x: 12, y: 20 },
        });
        await save(page, database, 'startup');

        const url = new URL(page.url());
        url.searchParams.set('workspace', 'startup');
        await page.goto(url.toString());
        await page.waitForFunction(
            () =>
                (window as any).app?.activeFrame &&
                (window as any).app.isLoadingWorkspace === false,
        );
        // The image view fits an image to the view when it first gets its size. Make sure that it has done so.
        await expect
            .poll(() => page.evaluate(() => (window as any).app.fullViewWidth))
            .toBeGreaterThan(1);
        await page.waitForTimeout(1000);
        expect(await view()).toEqual(saved);
        expect(await workspaceWarnings(page)).toEqual([]);
    });

    test('Restores images, active image, rendering and embedded layout', async ({
        page,
    }, info) => {
        await load(page, 'catalog-image-shifted.fits', true, catalogFolder);
        await activate(page, 'catalog-image.fits');
        // Author image settings through the supported Snippets UI.
        await new PlaywrightDevPage(page).fillSnippetInput(
            'app.activeFrame.renderConfig.setScaling(0); app.activeFrame.renderConfig.setColorMap("gray"); app.activeFrame.renderConfig.setCustomScale(0, 100);',
        );
        const rgb = await renderedPixelRgb(page, 8, 8);
        expect(rgb[3]).toBe(255);
        for (const component of rgb.slice(0, 3))
            expect(component).toBeCloseTo((17 * 255) / 100, -1);
        const before = (await getFrames(page)).map(({ id, ...frame }) => frame);
        const screen = await settledScreen(page);
        const workspace = await save(page, database);
        expect(workspace.workspaceVersion).toBe(100);
        expect(workspace.files.map((file: any) => file.source.type)).toEqual([
            'file',
            'file',
        ]);
        expect(workspace.layout.docked).toBeTruthy();
        // Widget settings travel in the layout: start() styled the spatial profilers.
        const layoutJson = JSON.stringify(workspace.layout);
        expect(layoutJson).toContain('"primaryLineColor":"#215db0"');
        expect(layoutJson).toContain('"lineWidth":3');
        await load(
            page,
            'catalog-angular-size-image.fits',
            false,
            catalogFolder,
        );
        await openWorkspace(page);
        await expect
            .poll(async () =>
                (await getFrames(page)).map(({ id, ...frame }) => frame),
            )
            .toEqual(before);
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.activeFrame.filename),
            )
            .toBe('catalog-image.fits');
        await expect.poll(() => renderedPixelRgb(page, 8, 8)).toEqual(rgb);
        expect(
            await page.evaluate(() =>
                [
                    ...(
                        window as any
                    ).app.widgetsStore.spatialProfileWidgets.values(),
                ].map((widget: any) => [
                    widget.primaryLineColor,
                    widget.lineWidth,
                ]),
            ),
        ).toEqual([
            ['#215db0', 3],
            ['#215db0', 3],
        ]);
        await evidence(page, info, 'images');
        await expect(page.locator('#raster-canvas').first()).toHaveScreenshot(
            'workspace-images.png',
        );
        await expectSameScreen(page, info, screen);
    });

    test('Leaves out what belongs to another image, and keeps all for a file that was written again', async ({
        page,
    }, info) => {
        await load(page, 'cube.fits');
        await page.evaluate(() => {
            const { activeFrame } = (window as any).app;
            activeFrame.setChannels(3, 0, true);
            activeFrame.regionSet.addRectangularRegion({ x: 5, y: 5 }, 4, 4);
            activeFrame.renderConfig.setCustomScale(2, 7);
        });
        const workspace = await save(page, database);
        expect(workspace.files[0].contents).toMatchObject({
            width: 16,
            height: 16,
            depth: 5,
            unit: 'K',
            skyPositions: expect.any(Array),
        });
        const state = () =>
            page.evaluate(() => {
                const { filename, chosen, regionSet, renderConfig } = (
                    window as any
                ).app.activeFrame;
                return [
                    filename,
                    chosen.channel,
                    regionSet.regions.length,
                    renderConfig.scaleMaxVal === 7,
                ];
            });
        const report = page.locator('.workspace-restore-report-dialog');

        // The file was written again with the same size, coordinates and unit.
        workspace.files[0].contents.fileSize += 2880;
        await startRestore(page);
        expect(await finishRestore(page)).toBe(0);
        await expect(report).toContainText(
            'The file cube.fits has changed since the workspace was saved.',
        );
        await expect.poll(state).toEqual(['cube.fits', 3, 2, true]);

        // An image without the spectral axis has the name now.
        workspace.files[0].source.filename = 'single.fits';
        await startRestore(page);
        expect(await finishRestore(page)).toBe(0);
        await expect(report).toContainText('it has another size');
        await expect.poll(state).toEqual(['single.fits', 0, 1, false]);
        await info.attach('another-image', {
            body: await report.screenshot(),
            contentType: 'image/png',
        });
    });

    test('Restores catalog filters, sorting, row limits and overlay styling', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        const maxRows = catalog(page).locator('.catalog-max-rows input');
        await maxRows.fill('4');
        await maxRows.press('Tab');

        await catalog(page)
            .getByTestId('filterable-table-filter-input-3')
            .first()
            .fill('>=30');
        await catalog(page).getByTestId('catalog-filter-button').click();
        await expect(
            catalog(page).getByTestId('catalog-table-filtering-info'),
        ).toContainText('3 filtered entries');
        await catalog(page)
            .getByTestId('filterable-table-header-3')
            .last()
            .click();
        await catalog(page).getByTestId('catalog-plot-button').click();
        await catalog(page).getByTestId('catalog-size-button').click();
        await page.getByTestId('catalog-settings-size-input').fill('14');
        await page.getByTestId('catalog-settings-size-input').press('Tab');
        await page.getByTestId('catalog-settings-thickness-input').fill('3');
        await page.getByTestId('catalog-settings-thickness-input').press('Tab');
        await closeCatalogSettings(page);
        const screen = await settledScreen(page);
        const workspace = await save(page, database);
        const saved = workspace.catalogs[0];
        expect(saved.tableConfig.columnSettings.Flux.filter).toBe('>=30');
        expect(saved.tableConfig.maxRows).toBe(4);
        expect(saved.tableConfig.sorting.columnName).toBe('Flux');
        expect(saved.displayConfig.size).toBe(14);
        expect(saved.displayConfig.thickness).toBe(3);
        await catalog(page).getByTestId('catalog-reset-button').click();
        await openWorkspace(page);
        const restored = (await catalogState(page))[0];
        expect(restored.table).toMatchObject(saved.tableConfig);
        expect(restored.display).toMatchObject(saved.displayConfig);
        await expect(
            catalog(page).getByTestId('catalog-table-filtering-info'),
        ).toContainText('3 filtered entries');
        await expect
            .poll(() => canvasRgbCount(page, '#catalog-canvas', [0, 163, 150]))
            .toBeGreaterThan(0);
        await evidence(page, info, 'filtered');
        await expectSameScreen(page, info, screen);
    });

    test('Restores size, color and orientation mappings and per-catalog settings tabs', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        await catalog(page).getByTestId('catalog-size-button').click();
        await choose(
            page,
            page.getByTestId('catalog-settings-major-size-column-dropdown'),
            'Size',
        );
        await page.getByTestId('catalog-settings-color-tab-title').click();
        await choose(
            page,
            page.getByTestId('catalog-settings-color-column-dropdown'),
            'Flux',
        );
        await page
            .getByTestId('catalog-settings-orientation-tab-title')
            .click();
        await choose(
            page,
            page.getByTestId('catalog-settings-orientation-column-dropdown'),
            'Size',
        );
        await closeCatalogSettings(page);
        const screen = await settledScreen(page);
        const workspace = await save(page, database);
        expect(workspace.catalogs[0].displayConfig).toMatchObject({
            sizeAxis: { mapColumn: 'Size' },
            colorAxis: { mapColumn: 'Flux' },
            orientationAxis: { mapColumn: 'Size' },
        });
        await openWorkspace(page);
        expect((await catalogState(page))[0].display).toMatchObject(
            workspace.catalogs[0].displayConfig,
        );
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const store = (window as any).app.catalogStore;
                    const display = store.getCatalogDisplayStore(
                        store.activeCatalogFiles[0],
                    );
                    return [
                        Array.from(display.sizeMapData),
                        Array.from(display.colorMapData),
                        Array.from(display.orientationMapData),
                    ];
                }),
            )
            .toEqual([
                [4, 6, 8, 10, 12],
                [10, 20, 30, 40, 50],
                [4, 6, 8, 10, 12],
            ]);
        // Re-saving proves restored widget tabs refer to workspace IDs, even after reopening.
        await expectSameScreen(page, info, screen);
        const resaved = await save(page, database, 'resaved');
        expect(resaved.catalogWidgets).toMatchObject(workspace.catalogWidgets);
        await evidence(page, info, 'mapped');
    });

    for (const type of ['histogram', 'scatter'] as const) {
        test(`Restores ${type} plots with hidden source columns and widget bindings`, async ({
            page,
        }, info) => {
            await importCatalog(page);
            await plotOverlay(page);
            await plot(page, type);
            // The saved table is changed below, so leave the catalog widget out of the screenshots.
            const mask = [catalog(page)];
            const screen = await settledScreen(page, mask);
            const workspace = await save(page, database);
            // Persisted fixture hides plot inputs, while the saved plot still depends on them.
            workspace.catalogs[0].tableConfig.displayedColumns = [
                'Name',
                'RAJ2000',
                'DEJ2000',
            ];
            await openWorkspace(page);
            await expect(
                graph(page, type).locator('canvas').first(),
            ).toBeVisible();
            await expect
                .poll(() => plotValues(page).then((values) => values.x))
                .toEqual([10, 20, 30, 40, 50]);
            if (type === 'scatter')
                expect((await plotValues(page)).y).toEqual([4, 6, 8, 10, 12]);
            expect(
                (await catalogState(page))[0].table.displayedColumns,
            ).toEqual(['Name', 'RAJ2000', 'DEJ2000']);
            await expectSameScreen(page, info, screen, { mask });
            const resaved = await save(page, database, 'plot-resaved');
            expect(resaved.catalogWidgets).toMatchObject(
                workspace.catalogWidgets,
            );
            await expect
                .poll(() =>
                    canvasRgbCount(page, '#catalog-canvas', [0, 163, 150]),
                )
                .toBeGreaterThan(0);
            await info.attach(`${type}-plot`, {
                body: await graph(page, type).screenshot(),
                contentType: 'image/png',
            });
            await evidence(page, info, type);
        });
    }

    test('Restores selected rows by identity and selected-only table and overlay', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        await plot(page, 'scatter');
        await selectPlotPoint(page);
        const selectedOnly = page
            .locator('.bp6-form-group')
            .filter({ hasText: 'Selected only' })
            .locator('input');
        await selectedOnly.locator('xpath=..').click();
        const screen = await settledScreen(page);
        const workspace = await save(page, database);
        expect(workspace.catalogs[0].selection.rowRanges).toHaveLength(1);
        expect(workspace.catalogs[0].selection.isShowingSelectedData).toBe(
            true,
        );
        await openWorkspace(page);
        await expect
            .poll(async () => (await catalogState(page))[0]?.selected)
            .toEqual([2]);
        await expect(selectedOnly).toBeChecked();
        await expect(
            catalog(page).getByTestId('filterable-table-0-0'),
        ).toHaveText('Gamma');
        await expect
            .poll(() => canvasRgbCount(page, '#catalog-canvas', [172, 47, 51]))
            .toBeGreaterThan(0);
        await expectSameScreen(page, info, screen);
        await evidence(page, info, 'selected');
    });

    test('Skips missing images and attached catalogs, and lists them in the end-of-restore report', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        await load(page, 'catalog-image-shifted.fits', true, catalogFolder);
        const workspace = await save(page, database);
        workspace.files[0].source.filename = 'workspace-missing.fits';
        await startRestore(page);
        // The restore pauses after the images. Skipping the image names the catalog that goes with it.
        const recovery = page.getByTestId('workspace-recovery');
        await expect(recovery).toContainText('Opening images');
        const item = recovery.getByTestId('workspace-recovery-item');
        await expect(item).toHaveCount(1);
        await expect(item).toContainText(
            // The item names the image, and gives the reason on the line below.
            /^The image workspace-missing\.fitsFile .*workspace-missing\.fits does not exist/,
        );
        await expect(
            page.getByTestId('workspace-recovery-continue-button'),
        ).toHaveAttribute('aria-disabled', 'true');
        await item.getByTestId('workspace-recovery-skip-button').click();
        await expect(
            item.getByTestId('workspace-recovery-dependents'),
        ).toHaveText(
            'Skipping it also leaves out the catalog catalog-sky.vot.',
        );
        await info.attach('recovery-skip', {
            body: await page.locator('.workspace-restore-dialog').screenshot(),
            contentType: 'image/png',
        });
        await page.getByTestId('workspace-recovery-continue-button').click();
        expect(await finishRestore(page)).toBe(0);
        expect((await getFrames(page)).map((frame) => frame.filename)).toEqual([
            'catalog-image-shifted.fits',
        ]);
        expect(await catalogState(page)).toEqual([]);
        const leftOut = page.getByTestId('workspace-restore-report-left-out');
        await expect(leftOut).toContainText('Not restored');
        await expect(leftOut).toContainText(
            'These items are not in the session.',
        );
        // The catalog is listed under the image that it belongs to, without the reason again.
        const items = leftOut.locator('li.left-out-item');
        // The item names the image with its outcome, and gives the reason on the line below.
        await expect(items.locator(':scope > .issue')).toHaveText([
            /^The image workspace-missing\.fitsSkipped$/,
        ]);
        await expect(items.locator(':scope > .item-reason')).toHaveText([
            /^File .*workspace-missing\.fits does not exist$/,
        ]);
        const consequences = items.getByTestId(
            'workspace-restore-report-consequences',
        );
        await expect(consequences.locator('li')).toHaveText([
            /^The catalog [^:]*$/,
        ]);
        await expect(consequences.locator('.widget-group')).toHaveText([
            /^Catalog widget whose catalog was not restored, now showing [^:]*Catalog$/,
        ]);
        await info.attach('restore-report', {
            body: await page
                .locator('.workspace-restore-report-dialog')
                .screenshot(),
            contentType: 'image/png',
        });
        // The report says why the image could not be opened, so no alert is shown for it.
        await expect(page.getByRole('alertdialog')).toHaveCount(0);
        await summaryWarning(page, 'roundtrip');
        expect((await workspaceWarnings(page)).join('\n')).toContain(
            'workspace-missing.fits',
        );
        await evidence(page, info, 'missing-image');
    });

    test('Shows the images in the systems of their files when the image that was opened last is missing', async ({
        page,
    }) => {
        await load(page, 'conv-galactic.fits');
        await load(page, 'conv-fk4.fits', true);
        await load(page, 'conv-icrs.fits', true);
        const shown = () =>
            page.evaluate(() => {
                const { app } = window as any;
                return app.frames
                    .slice(0, 2)
                    .map((frame: any) => [
                        frame.filename,
                        app.overlaySettings.global.getSystemName(frame),
                        frame.centerWCS.x,
                        frame.centerWCS.y,
                    ]);
            });
        const before = await shown();
        const systems = [
            ['conv-galactic.fits', 'GALACTIC', /^29\.99999/, /^5\.00000/],
            ['conv-fk4.fits', 'FK4', /^9:59:59\.99/, /^20:00:00\.00/],
        ];
        const expected = systems.map((values) =>
            values.map((value) =>
                value instanceof RegExp ? expect.stringMatching(value) : value,
            ),
        );
        expect(before).toEqual(expected);
        const workspace = await save(page, database);
        workspace.files[2].source.filename = 'workspace-missing.fits';
        await startRestore(page);
        const item = page.getByTestId('workspace-recovery-item');
        await expect(item).toContainText('workspace-missing.fits');
        await item.getByTestId('workspace-recovery-skip-button').click();
        await page.getByTestId('workspace-recovery-continue-button').click();
        expect(await finishRestore(page)).toBe(0);
        expect(await shown()).toEqual(before);
    });

    test('Cancels the restore while an image is opening, closes what arrives and shows no alert for a missing image', async ({
        page,
    }, info) => {
        await load(page, 'catalog-image-shifted.fits', true, catalogFolder);
        const workspace = await save(page, database);
        workspace.files[0].source.filename = 'workspace-missing.fits';
        // Hold the answers to opening the images, so the restore waits on them until it is cancelled.
        gate.arm(backendEvent.image);
        await page.evaluate(() => {
            (window as any).workspaceLoad = (window as any).app.loadWorkspace(
                'roundtrip',
            );
        });
        const dialog = page.locator('.workspace-restore-dialog');
        await expect(
            dialog.getByTestId('workspace-restore-stage'),
        ).toContainText('Opening images');
        await expect.poll(() => gate.pending).toBeGreaterThan(0);
        await dialog.getByTestId('workspace-restore-cancel-button').click();
        await expect(dialog).toBeHidden();

        // The answers arrive after Cancel: the error for the missing image, and any image that opened.
        // The load waits for its image, so it ends only then.
        gate.release();
        expect(await page.evaluate(() => (window as any).workspaceLoad)).toBe(
            false,
        );
        await expect
            .poll(() => page.evaluate(() => (window as any).app.isFileLoading))
            .toBe(false);
        await expect
            .poll(() => page.evaluate(() => (window as any).app.frames.length))
            .toBe(0);
        await expect(page.getByRole('alertdialog')).toHaveCount(0);
        await expect(
            page.locator('.workspace-restore-report-dialog'),
        ).toBeHidden();
        await info.attach('restore-cancel-opening', {
            body: await page.screenshot(),
            contentType: 'image/png',
        });
    });

    test('Saves a thumbnail of the whole app, 1024 pixels wide', async ({
        page,
    }) => {
        const workspace = await save(page, database);
        const thumbnail = await page.evaluate(async (source: string) => {
            const image = new Image();
            image.src = source;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const context = canvas.getContext('2d')!;
            context.drawImage(image, 0, 0);
            const app = document.querySelector('.App') as HTMLElement;
            // The menu bar is at the top left of the app, outside the image view.
            const [r, g, b] = context.getImageData(4, 4, 1, 1).data;
            return {
                width: image.naturalWidth,
                height: image.naturalHeight,
                appHeight: Math.round(
                    (1024 * app.clientHeight) / app.clientWidth,
                ),
                menuBrightness: (r + g + b) / 3,
            };
        }, workspace.thumbnail);
        expect(thumbnail.width).toBe(1024);
        expect(
            Math.abs(thumbnail.height - thumbnail.appHeight),
        ).toBeLessThanOrEqual(2);
        expect(thumbnail.menuBrightness).toBeGreaterThan(200);
    });

    test('Keeps valid table rows when a saved overlay mapping is invalid', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        const workspace = await save(page, database);
        workspace.catalogs[0].displayConfig.sizeAxis = {
            mapColumn: 'MissingSize',
        };
        workspace.catalogs[0].tableConfig.columnSettings ??= {};
        workspace.catalogs[0].tableConfig.columnSettings.Flux = {
            filter: '>=30',
            width: 160,
        };
        await openWorkspace(page);
        await expect(
            catalog(page).getByTestId('catalog-table-filtering-info'),
        ).toContainText('3 filtered entries');
        expect(
            (await catalogState(page))[0].table.columnSettings.Flux,
        ).toMatchObject({ filter: '>=30', width: 160 });
        await summaryWarning(page, 'roundtrip');
        expect((await workspaceWarnings(page)).join('\n')).toContain(
            'MissingSize',
        );
        await expect
            .poll(() => canvasRgbCount(page, '#catalog-canvas', [0, 163, 150]))
            .toBe(0);
        await evidence(page, info, 'invalid-mapping');
    });

    test('Disables selected-only mode when a selected row is unavailable', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        await plot(page, 'scatter');
        await selectPlotPoint(page);
        const workspace = await save(page, database);
        const selection = workspace.catalogs[0].selection;
        selection.isShowingSelectedData = true;
        // A row that the catalog does not have.
        selection.rowRanges = [[999999, 999999]];
        await openWorkspace(page);
        expect((await catalogState(page))[0]).toMatchObject({
            selected: [],
            selectedOnly: false,
        });
        await summaryWarning(page, 'roundtrip');
        await expect(
            catalog(page).getByTestId('filterable-table-0-0'),
        ).toHaveText('Alpha');
        await evidence(page, info, 'missing-selection');
    });

    test('Round-trips image arithmetic sources without treating the expression as a filename', async ({
        page,
    }, info) => {
        await new PlaywrightDevPage(page).selectMenuItem(
            'File',
            'Append Image',
        );
        const browser = page.getByTestId('file-browser-dialog');
        await browser
            .getByRole('button', { name: 'Filter', exact: true })
            .click();
        await page
            .getByRole('menuitem', { name: 'Image arithmetic', exact: true })
            .click();
        await browser
            .getByPlaceholder('Enter an image arithmetic expression')
            .fill('"catalog-image.fits" * 2');
        await browser
            .getByRole('button', { name: 'Append expression', exact: true })
            .click();
        await expect(browser).toBeHidden();
        await expect.poll(() => getFrames(page)).toHaveLength(2);
        const screen = await settledScreen(page);
        const workspace = await save(page, database);
        expect(workspace.files[1].source).toMatchObject({
            type: 'lel',
            expression: '"catalog-image.fits" * 2',
        });
        const rgb = await renderedPixelRgb(page, 8, 8);
        await openWorkspace(page);
        await expectSameScreen(page, info, screen);
        const resaved = await save(page, database, 'lel-resaved');
        expect(resaved.files.map((file: any) => file.source)).toEqual(
            workspace.files.map((file: any) => file.source),
        );
        await expect.poll(() => renderedPixelRgb(page, 8, 8)).toEqual(rgb);
        await evidence(page, info, 'lel');
    });

    test('Round-trips polarization hypercube sources and their selected Stokes plane', async ({
        page,
    }, info) => {
        const workspace = await save(page, database);
        const directory = workspace.files[0].source.directory.replace(
            /\/catalogs\/?$/,
            '',
        );
        workspace.files[0].source = {
            type: 'hypercube',
            directory,
            stokesFiles: ['I', 'Q', 'U', 'V'].map((name, index) => ({
                filename: `stokes.${name}.fits`,
                polarizationType: index + 1,
            })),
        };
        // They are those of the image that was saved.
        delete workspace.files[0].contents;
        workspace.files[0].stokes = 2;
        await openWorkspace(page);
        await expect
            .poll(() =>
                page.evaluate(() => [
                    (window as any).app.activeFrame.frameInfo.fileInfoExtended
                        .stokes,
                    (window as any).app.activeFrame.shown?.stokes,
                ]),
            )
            .toEqual([4, 2]);
        await expect
            .poll(() => renderedPixelRgb(page, 8, 8))
            .not.toEqual([0, 0, 0, 0]);
        const rgb = await renderedPixelRgb(page, 8, 8);
        const screen = await settledScreen(page);
        const resaved = await save(page, database, 'hypercube-resaved');
        expect(resaved.files[0].source.type).toBe('hypercube');
        expect(
            resaved.files[0].source.stokesFiles.map(
                (file: any) => file.filename,
            ),
        ).toEqual([
            'stokes.I.fits',
            'stokes.Q.fits',
            'stokes.U.fits',
            'stokes.V.fits',
        ]);
        await openWorkspace(page, 'hypercube-resaved');
        await expect.poll(() => renderedPixelRgb(page, 8, 8)).toEqual(rgb);
        await expectSameScreen(page, info, screen);
        await evidence(page, info, 'hypercube');
    });

    for (const service of ['simbad', 'vizier'] as const) {
        test(`Re-runs a saved ${service} query and restores its overlay`, async ({
            page,
        }, info) => {
            let requests = 0;
            await page.route(
                service === 'simbad'
                    ? '**/sim-tap/sync?**'
                    : '**/viz-bin/votable?**',
                async (route) => {
                    requests++;
                    if (service === 'simbad')
                        await route.fulfill({
                            json: simbadResponse(),
                            headers: { 'access-control-allow-origin': '*' },
                        });
                    else
                        await route.fulfill({
                            contentType: 'text/xml',
                            body: readFileSync(
                                path.join(catalogFolder, 'catalog-sky.vot'),
                                'utf8',
                            ),
                            headers: { 'access-control-allow-origin': '*' },
                        });
                },
            );
            const workspace = await save(page, database);
            workspace.catalogs = [
                {
                    id: 7,
                    associatedImageId: workspace.files[0].id,
                    source: {
                        type: service,
                        center: { x: 180, y: -30 },
                        system: 'FK5',
                        radius: 1,
                        radiusUnits: 'arcmin',
                        maxObjects: 5,
                        ...(service === 'vizier' ? { table: 'e2e' } : {}),
                    },
                    displayConfig: {
                        imageOverlay: {
                            xAxis: service === 'simbad' ? 'ra' : 'RAJ2000',
                            yAxis: service === 'simbad' ? 'dec' : 'DEJ2000',
                            system: 'FK5',
                        },
                    },
                },
            ];
            await openWorkspace(page);
            await expect.poll(() => catalogState(page)).toHaveLength(1);
            await expect
                .poll(() =>
                    canvasRgbCount(page, '#catalog-canvas', [0, 163, 150]),
                )
                .toBeGreaterThan(0);
            const screen = await settledScreen(page);
            const resaved = await save(page, database, 'query-resaved');
            expect(resaved.catalogs[0].source).toEqual(
                workspace.catalogs[0].source,
            );
            expect(resaved.catalogs[0].contentHash).toBeTruthy();
            await openWorkspace(page, 'query-resaved');
            // The Workspace dialog tests the mirror once before it opens the workspace.
            expect(requests).toBe(4);
            expect(await workspaceWarnings(page)).toEqual([]);
            await expectSameScreen(page, info, screen);
            await evidence(page, info, service);
        });
    }

    for (const change of [
        'row count',
        'row content',
        'request failure',
    ] as const) {
        test(`Warns when a restored online catalog has a ${change}`, async ({
            page,
        }, info) => {
            let changed = false;
            await page.route('**/sim-tap/sync?**', async (route) => {
                if (changed && change === 'request failure')
                    return route.fulfill({
                        status: 503,
                        body: 'Mirror unavailable',
                        headers: { 'access-control-allow-origin': '*' },
                    });
                const response = simbadResponse();
                if (changed && change === 'row count') response.data.pop();
                if (changed && change === 'row content')
                    response.data[0][2] = 'Replaced';
                await route.fulfill({
                    json: response,
                    headers: { 'access-control-allow-origin': '*' },
                });
            });
            await new PlaywrightDevPage(page).selectMenuItem(
                'View',
                'Online Data Query',
            );
            await page
                .getByRole('dialog', { name: 'Online Data Query' })
                .getByRole('button', { name: 'Query', exact: true })
                .click();
            await expect(
                catalog(page).getByTestId('catalog-table-filtering-info'),
            ).toContainText('total 2 entries');
            await plotOverlay(page);
            await save(page, database);
            changed = true;
            await openWorkspace(page);
            await summaryWarning(page, 'roundtrip');
            const warnings = (await workspaceWarnings(page)).join('\n');
            expect(warnings).toMatch(
                change === 'row count'
                    ? /now has 1 rows instead of 2/
                    : change === 'row content'
                      ? /returned different data/
                      : /Left out the SIMBAD catalog on .*: its mirror did not answer when the workspace was opened/,
            );
            expect(await catalogState(page)).toHaveLength(
                change === 'request failure' ? 0 : 1,
            );
            await evidence(page, info, 'changed-query');
        });
    }

    test('Waits only once for a SIMBAD mirror that does not respond, and names it for each catalog', async ({
        page,
    }, info) => {
        // The query timeout is counted by the browser, so this test waits the full 60 s once.
        test.setTimeout(180_000);
        let requests = 0;
        let answers = false;
        await page.route('**/sim-tap/sync?**', async (route) => {
            requests++;
            // Hold the request without an answer, like a mirror that accepts it and never replies.
            if (!answers) return;
            await route.fulfill({
                json: simbadResponse(),
                headers: { 'access-control-allow-origin': '*' },
            });
        });
        const workspace = await save(page, database);
        const query = (radius: number) => ({
            associatedImageId: workspace.files[0].id,
            source: {
                type: 'simbad',
                center: { x: 180, y: -30 },
                system: 'FK5',
                radius,
                radiusUnits: 'arcmin',
                maxObjects: 5,
            },
            displayConfig: {
                imageOverlay: { xAxis: 'ra', yAxis: 'dec', system: 'FK5' },
            },
        });
        workspace.catalogs = [
            { id: 7, ...query(1) },
            { id: 8, ...query(2) },
        ];
        await page.evaluate(() => {
            (window as any).workspaceLoad = (window as any).app.loadWorkspace(
                'roundtrip',
            );
        });
        await expect(
            page
                .locator('.workspace-restore-dialog')
                .getByTestId('workspace-restore-stage'),
        ).toContainText('Opening catalogs');
        // After the wait, the restore pauses with both catalogs and the reason for each.
        const recovery = page.getByTestId('workspace-recovery');
        await expect(recovery).toBeVisible({ timeout: 90_000 });
        await expect(
            recovery.getByTestId('workspace-recovery-item'),
        ).toHaveText([
            /did not respond within 60 seconds\. The mirror/,
            /did not respond within 60 seconds to an earlier query\./,
        ]);
        expect(await finishRestore(page)).toBe(1);

        // The second catalog does not wait for the mirror again.
        expect(requests).toBe(1);
        expect(await catalogState(page)).toEqual([]);
        expect(await getFrames(page)).toHaveLength(1);
        const leftOut = page.getByTestId('workspace-restore-report-left-out');
        await expect(leftOut).toContainText('Not restored');
        // The second query did not wait for the mirror, so it is listed under the first one, without the reason again.
        const timedOut = leftOut.locator('li.left-out-item');
        await expect(timedOut.locator(':scope > .issue')).toHaveText([
            /^The SIMBAD catalog on \S+Skipped$/,
        ]);
        await expect(timedOut.locator(':scope > .item-reason')).toHaveText([
            /^Mirror \S+ did not respond within 60 seconds\. The mirror may be unavailable\. Select another mirror site and retry$/,
        ]);
        await expect(
            timedOut
                .getByTestId('workspace-restore-report-consequences')
                .locator('li'),
        ).toHaveText([/^The SIMBAD catalog on \S+$/]);
        await info.attach('restore-report-timeout', {
            body: await page
                .locator('.workspace-restore-report-dialog')
                .screenshot(),
            contentType: 'image/png',
        });
        await expect(page.getByRole('alertdialog')).toHaveCount(0);
        await summaryWarning(page, 'roundtrip');

        // The next restore asks the mirror again, and both catalogs load when it answers.
        answers = true;
        await openWorkspace(page);
        // The Workspace dialog tests the mirror once before the restore asks it for the query.
        expect(requests).toBe(4);
        await expect.poll(() => catalogState(page)).toHaveLength(2);
        await expect
            .poll(() => canvasRgbCount(page, '#catalog-canvas', [0, 163, 150]))
            .toBeGreaterThan(0);
        await evidence(page, info, 'mirror-timeout');
    });

    test('Opens a missing image from the file the user chooses, and saves the new location in the workspace', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        const screen = await settledScreen(page);
        const workspace = await save(page, database);
        workspace.files[0].source.filename = 'workspace-missing.fits';
        const stored = structuredClone(workspace);
        const writes = database.writes;
        const preferences = new PreferenceLog();
        await preferences.install(page);
        await startRestore(page);

        const dialog = page.locator('.workspace-restore-dialog');
        const item = dialog.getByTestId('workspace-recovery-item');
        await expect(item).toContainText('The image workspace-missing.fits');
        // The restore dialog hides while the user chooses the file.
        await item.getByTestId('workspace-recovery-repoint-button').click();
        await expect(dialog).toBeHidden();
        // A double click chooses the file. It does not open the file in place of the session.
        await chooseInBrowser(page, 'catalog-image.fits', catalogDirectory, {
            doubleClick: true,
        });
        expect(await getFrames(page)).toEqual([]);
        await expect(dialog).toBeVisible();
        await expect(
            item.getByTestId('workspace-recovery-location'),
        ).toHaveText(/^Opens catalog-image\.fits in .*\/catalogs$/);
        await info.attach('recovery-repoint', {
            body: await dialog.screenshot(),
            contentType: 'image/png',
        });
        await page.getByTestId('workspace-recovery-continue-button').click();
        expect(await finishRestore(page)).toBe(0);
        // Choosing the file does not change the last used folder of the user's preferences.
        expect(preferences.writes).toEqual([]);

        // The image and its catalog are back, with the overlay drawn.
        expect((await getFrames(page)).map((frame) => frame.filename)).toEqual([
            'catalog-image.fits',
        ]);
        await expect.poll(() => catalogState(page)).toHaveLength(1);
        await expect
            .poll(() => canvasRgbCount(page, '#catalog-canvas', [0, 163, 150]))
            .toBeGreaterThan(0);
        await expect
            .poll(() => renderedPixelRgb(page, 8, 8))
            .not.toEqual([0, 0, 0, 0]);

        // The report offers to save the new location, and changes only that in the workspace.
        const report = page.locator('.workspace-restore-report-dialog');
        await expect(report).toContainText('Opened from new locations');
        await expect(
            report.getByTestId('workspace-restore-report-repointed'),
        ).toContainText(/catalog-image\.fits/);
        await expect(
            report.getByTestId('workspace-restore-report-left-out'),
        ).toHaveCount(0);
        expect(database.writes).toBe(writes);
        const writeBack = report.getByTestId(
            'workspace-restore-report-write-back-button',
        );
        await writeBack.click();
        await expect(writeBack).toHaveText('Saved in workspace');
        await expect(writeBack).toHaveAttribute('aria-disabled', 'true');
        expect(database.writes).toBe(writes + 1);
        const written = database.entries.get('roundtrip');
        expect(written.files[0].source).toEqual({
            type: 'file',
            directory: expect.stringMatching(/catalogs$/),
            filename: 'catalog-image.fits',
        });
        const withoutSources = (saved: any) => ({
            ...saved,
            files: saved.files.map(({ source, ...rest }: any) => rest),
        });
        expect(withoutSources(written)).toEqual(withoutSources(stored));
        await info.attach('report-new-locations', {
            body: await report.screenshot(),
            contentType: 'image/png',
        });
        await report
            .getByTestId('workspace-restore-report-close-button')
            .click();

        // The image opened from its new location looks as it did before the save.
        await expectSameScreen(page, info, screen);

        // The workspace now opens without Recovery or a report.
        expect(await openWorkspace(page)).toBe(0);
        await expect(report).toBeHidden();
        expect((await getFrames(page)).map((frame) => frame.filename)).toEqual([
            'catalog-image.fits',
        ]);
        await evidence(page, info, 'repointed-image');
    });

    test('Puts an image opened from a new file back in its saved place', async ({
        page,
    }, info) => {
        await load(page, 'catalog-image-shifted.fits', true, catalogFolder);
        const screen = await settledScreen(page);
        const workspace = await save(page, database);
        workspace.files[0].source.filename = 'workspace-missing.fits';
        await startRestore(page);

        const item = page
            .locator('.workspace-restore-dialog')
            .getByTestId('workspace-recovery-item');
        await expect(item).toContainText('The image workspace-missing.fits');
        await item.getByTestId('workspace-recovery-repoint-button').click();
        await chooseInBrowser(page, 'catalog-image.fits', catalogDirectory);
        await page.getByTestId('workspace-recovery-continue-button').click();
        expect(await finishRestore(page)).toBe(0);

        // Close the report that lists the new location, and compare the app with the one before the save.
        await page.getByTestId('workspace-restore-report-close-button').click();
        await expectSameScreen(page, info, screen);

        // The first image opens after the second one, and then moves back to the front.
        expect((await getFrames(page)).map((frame) => frame.filename)).toEqual([
            'catalog-image.fits',
            'catalog-image-shifted.fits',
        ]);
    });

    test('Retries a failed SIMBAD query on another mirror, or on the mirror the user chooses', async ({
        page,
    }, info) => {
        const hosts: string[] = [];
        await page.route('**/sim-tap/sync?**', async (route) => {
            hosts.push(new URL(route.request().url()).host);
            if (hosts.length === 1)
                return route.fulfill({
                    status: 503,
                    body: 'Mirror unavailable',
                    headers: { 'access-control-allow-origin': '*' },
                });
            await route.fulfill({
                json: simbadResponse(),
                headers: { 'access-control-allow-origin': '*' },
            });
        });
        const workspace = await save(page, database);
        workspace.catalogs = [simbadCatalog(workspace, 7)];
        await startRestore(page);

        const item = page.getByTestId('workspace-recovery-item');
        await expect(item).toContainText(
            /^The SIMBAD catalog on \S+Request to mirror \S+ failed/,
        );
        await expect(
            item.getByTestId('workspace-recovery-repoint-button'),
        ).toHaveCount(0);
        // The mirror shows under Retry once Retry is chosen, and the user can choose another one there.
        await expect(item.getByTestId('workspace-recovery-mirror')).toHaveCount(
            0,
        );
        await item.getByTestId('workspace-recovery-retry-button').click();
        await expect(
            item.getByTestId('workspace-recovery-mirror'),
        ).toContainText('Retries on');
        // The retry is offered on the other mirror first.
        const mirrorButton = item.getByTestId(
            'workspace-recovery-mirror-select',
        );
        await expect(mirrorButton).not.toContainText(hosts[0]);
        await mirrorButton.click();
        const options = page.locator('.bp6-select-popover').getByRole('option');
        // SIMBAD has three mirrors.
        await expect(options).toHaveCount(3);
        // Wait until the menu has faded in.
        await expect(
            page.locator(
                '.bp6-popover-transition-container.bp6-popover-enter-done',
            ),
        ).toBeVisible();
        await info.attach('recovery-mirror-menu', {
            body: await page.screenshot(),
            contentType: 'image/png',
        });
        // The user chooses the mirror that failed, to try it once more.
        await options.filter({ hasText: hosts[0] }).click();
        await expect(options).toHaveCount(0);
        await expect(mirrorButton).toContainText(hosts[0]);
        await info.attach('recovery-retry', {
            body: await page.locator('.workspace-restore-dialog').screenshot(),
            contentType: 'image/png',
        });
        await page.getByTestId('workspace-recovery-continue-button').click();
        expect(await finishRestore(page)).toBe(0);

        // The retry asks the chosen mirror, and the catalog is drawn.
        expect(hosts).toHaveLength(2);
        expect(hosts[1]).toBe(hosts[0]);
        await expect.poll(() => catalogState(page)).toHaveLength(1);
        await expect
            .poll(() => canvasRgbCount(page, '#catalog-canvas', [0, 163, 150]))
            .toBeGreaterThan(0);
        await expect(
            page.locator('.workspace-restore-report-dialog'),
        ).toBeHidden();
        await evidence(page, info, 'retried-query');
    });

    test('Asks again when the retry fails too, on the mirror that failed longest ago', async ({
        page,
    }, info) => {
        const hosts: string[] = [];
        await page.route('**/sim-tap/sync?**', (route) => {
            hosts.push(new URL(route.request().url()).host);
            return route.fulfill({
                status: 503,
                body: 'Mirror unavailable',
                headers: { 'access-control-allow-origin': '*' },
            });
        });
        const workspace = await save(page, database);
        workspace.catalogs = [simbadCatalog(workspace, 7)];
        await startRestore(page);

        const item = page.getByTestId('workspace-recovery-item');
        const mirrorButton = item.getByTestId(
            'workspace-recovery-mirror-select',
        );
        await expect(item).toContainText(/Request to mirror \S+ failed/);
        expect(hosts).toHaveLength(1);
        await expect(item).toContainText(
            `Request to mirror ${hosts[0]} failed`,
        );
        await item.getByTestId('workspace-recovery-retry-button').click();
        await expect(mirrorButton).not.toContainText(hosts[0]);
        await page.getByTestId('workspace-recovery-continue-button').click();

        // The retry fails on the second mirror. Recovery asks again, with no choice made, and offers the third
        // mirror, which has not failed yet.
        await expect.poll(() => hosts.length).toBe(2);
        expect(hosts[1]).not.toBe(hosts[0]);
        await expect(item).toContainText(
            `Request to mirror ${hosts[1]} failed`,
        );
        await expect(
            page.getByTestId('workspace-recovery-continue-button'),
        ).toHaveClass(/bp6-disabled/);
        await item.getByTestId('workspace-recovery-retry-button').click();
        await expect(mirrorButton).not.toContainText(hosts[0]);
        await expect(mirrorButton).not.toContainText(hosts[1]);
        await page.getByTestId('workspace-recovery-continue-button').click();

        // The third mirror fails too. Every mirror has failed, so Recovery offers the one that failed longest ago.
        await expect.poll(() => hosts.length).toBe(3);
        expect(new Set(hosts).size).toBe(3);
        await expect(item).toContainText(
            `Request to mirror ${hosts[2]} failed`,
        );
        await item.getByTestId('workspace-recovery-retry-button').click();
        await expect(mirrorButton).toContainText(hosts[0]);
        await info.attach('recovery-retry-again', {
            body: await page.locator('.workspace-restore-dialog').screenshot(),
            contentType: 'image/png',
        });
        await page.getByTestId('workspace-recovery-skip-all-button').click();
        expect(await finishRestore(page)).toBe(0);

        // The report gives the reason of the last attempt.
        expect(hosts).toHaveLength(3);
        const leftOut = page.getByTestId('workspace-restore-report-left-out');
        await expect(leftOut.locator('li .issue')).toHaveText([
            /^The SIMBAD catalog on \S+Skipped$/,
        ]);
        await expect(leftOut.locator('li .item-reason')).toContainText(
            `Request to mirror ${hosts[2]} failed`,
        );
    });

    test('Cancels the restore from the file browser that Recovery opened', async ({
        page,
    }) => {
        const workspace = await save(page, database);
        workspace.files[0].source.filename = 'workspace-missing.fits';
        await startRestore(page);
        await page
            .getByTestId('workspace-recovery-item')
            .getByTestId('workspace-recovery-repoint-button')
            .click();
        const browser = page.getByTestId('file-browser-dialog');
        await expect(browser).toBeVisible();
        // A pick offers no image arithmetic, and can stop the restore.
        await expect(browser.getByText('Image arithmetic')).toHaveCount(0);
        await browser.getByTestId('file-browser-cancel-restore-button').click();

        await expect(browser).toBeHidden();
        await expect(page.locator('.workspace-restore-dialog')).toBeHidden();
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.isLoadingWorkspace),
            )
            .toBe(false);
        expect(await getFrames(page)).toEqual([]);
        expect(
            await page.evaluate(
                () => (window as any).app.fileBrowserStore.filePick,
            ),
        ).toBeUndefined();
    });

    test('Skips an online query that the user does not wait for, without Recovery', async ({
        page,
    }, info) => {
        let requests = 0;
        await page.route('**/sim-tap/sync?**', () => {
            // Hold every request without an answer.
            requests++;
        });
        const workspace = await save(page, database);
        workspace.catalogs = [simbadCatalog(workspace, 7)];
        await startRestore(page);

        const step = page.getByTestId('workspace-restore-step');
        // The step names the mirror, and counts down to the time when the query gives up.
        await expect(step).toContainText(/^Waiting for the mirror simbad\./);
        await expect(
            step.getByTestId('workspace-restore-step-countdown'),
        ).toHaveText(/^Gives up in (60|[1-5]?\d)s$/);
        await info.attach('query-step', {
            body: await page.locator('.workspace-restore-dialog').screenshot(),
            contentType: 'image/png',
        });
        await step.getByTestId('workspace-restore-skip-button').click();
        expect(await finishRestore(page)).toBe(0);

        expect(requests).toBe(1);
        expect(await catalogState(page)).toEqual([]);
        expect(await getFrames(page)).toHaveLength(1);
        await expect(page.getByRole('alertdialog')).toHaveCount(0);
        await expect(
            page
                .getByTestId('workspace-restore-report-left-out')
                .locator('li .issue'),
        ).toHaveText([/^The SIMBAD catalog on \S+Skipped$/]);
        await evidence(page, info, 'skipped-query');
    });

    test('Restores the front image before a background-image catalog binds widgets', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        await load(page, 'catalog-image-shifted.fits', true, catalogFolder);
        await importCatalog(page, 'catalog-pixel.vot');
        await activate(page, 'catalog-image.fits');
        const workspace = await save(page, database);
        // Reverse catalog opening order to expose accidental selection of the last opened image.
        workspace.catalogs.reverse();
        await openWorkspace(page);
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.activeFrame.filename),
            )
            .toBe('catalog-image.fits');
        const resaved = await save(page, database, 'background-resaved');
        expect(resaved.selectedFile).toBe(workspace.selectedFile);
        for (const saved of workspace.catalogs)
            expect(
                resaved.catalogs.find((entry: any) => entry.id === saved.id)
                    .associatedImageId,
            ).toBe(saved.associatedImageId);
        expect(resaved.catalogWidgets).toMatchObject(workspace.catalogWidgets);
        await evidence(page, info, 'background-catalog');
    });

    test('Restores the plot that a plot tab keeps for a catalog it does not show', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await importCatalog(page, 'catalog-pixel.vot');
        // The catalog widget shows the pixel catalog, so the new plot tab draws it.
        await plot(page, 'scatter');
        const sky = (await catalogFileId(page, 'catalog-sky.vot'))!;
        const pixel = (await catalogFileId(page, 'catalog-pixel.vot'))!;
        const plotWidget = (testId: string) => page.getByTestId(testId);
        const showOnPlot = (fileId: number, name: string) =>
            choose(
                page,
                plotWidget('catalog-plot-widget-file-dropdown'),
                `${fileId}: ${name}`,
            );
        // Give the tab another plot on the sky catalog: Size against Flux.
        await showOnPlot(sky, 'catalog-sky.vot');
        await choose(
            page,
            plotWidget('catalog-plot-widget-x-dropdown'),
            'Size',
        );
        await choose(
            page,
            plotWidget('catalog-plot-widget-y-dropdown'),
            'Flux',
        );
        await showOnPlot(pixel, 'catalog-pixel.vot');
        const skyValues = await page.evaluate((fileId) => {
            const profile = (
                window as any
            ).app.catalogStore.catalogProfileStores.get(fileId);
            const coords = profile.get2DPlotData(
                'Size',
                'Flux',
                profile.rows.data,
            );
            return { x: Array.from(coords.wcsX), y: Array.from(coords.wcsY) };
        }, sky);

        const workspace = await save(page, database);
        const saved: any = Object.values(workspace.catalogWidgets).find(
            (widget: any) => widget.type === 'catalog-plot',
        );
        const skyId = workspace.catalogs.find(
            (entry: any) => entry.source.filename === 'catalog-sky.vot',
        ).id;
        expect(saved).toMatchObject({
            xColumnName: 'Flux',
            yColumnName: 'Size',
        });
        expect(saved.otherPlots).toEqual({
            [skyId]: expect.objectContaining({
                xColumnName: 'Size',
                yColumnName: 'Flux',
            }),
        });

        await openWorkspace(page);
        expect(await workspaceWarnings(page)).toEqual([]);
        const restoredPixel = (await catalogFileId(page, 'catalog-pixel.vot'))!;
        const restoredSky = (await catalogFileId(page, 'catalog-sky.vot'))!;
        expect((await widgetState(page)).plots).toEqual([
            expect.objectContaining({
                catalog: restoredPixel,
                x: 'Flux',
                y: 'Size',
            }),
        ]);
        await showOnPlot(restoredSky, 'catalog-sky.vot');
        await expect(plotWidget('catalog-plot-widget-x-dropdown')).toHaveText(
            'Size',
        );
        await expect(plotWidget('catalog-plot-widget-y-dropdown')).toHaveText(
            'Flux',
        );
        await expect.poll(() => plotValues(page)).toEqual(skyValues);
        await expect(
            graph(page, 'scatter').locator('canvas').first(),
        ).toBeVisible();
        await evidence(page, info, 'plot-other-catalog');
    });

    test('Falls back to a remaining catalog and preserves plot type after the last close', async ({
        page,
    }, info) => {
        await importCatalog(page);
        const firstId = (await catalogState(page))[0].id;
        await plotOverlay(page);
        await catalog(page).getByTestId('catalog-orientation-button').click();
        await closeCatalogSettings(page);

        await plot(page, 'scatter');
        await importCatalog(page, 'catalog-pixel.vot');
        await catalog(page).getByTestId('catalog-close-button').click();
        await expect.poll(() => catalogState(page)).toHaveLength(1);
        await expect(
            catalog(page).getByTestId('filterable-table-0-0'),
        ).toHaveText('Alpha');
        await catalog(page).getByTestId('catalog-close-button').click();
        await expect.poll(() => catalogState(page)).toEqual([]);
        await expect(
            page.getByText('Catalog 2D scatter', { exact: true }),
        ).toBeVisible();
        await importCatalog(page);
        // The ID of a closed catalog is not used again.
        const newId = (await catalogState(page))[0].id;
        expect(newId).toBeGreaterThan(firstId);
        expect(
            await page.evaluate((id) => {
                const widgets = (window as any).app.widgetsStore.catalogWidgets;
                return [...widgets.values()].map((widget: any) =>
                    widget.settingsTabFor(id),
                );
            }, newId),
        ).toEqual([3]);

        await expect(
            catalog(page).getByTestId('catalog-table-filtering-info'),
        ).toContainText('total 5 entries');
        await plotOverlay(page);
        await evidence(page, info, 'catalog-close');
    });

    test('Deletes the workspaces selected with Shift and Cmd or Ctrl after one confirmation, which lists at most 10 names', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await save(page, database, 'w00');
        const names = Array.from(
            { length: 12 },
            (_, index) => `w${String(index).padStart(2, '0')}`,
        );
        names.slice(1).forEach((name) => database.copy('w00', name));
        await carta.selectMenuItem('File', 'Open Workspace');
        const dialog = workspaceDialog(page);
        const row = (name: string) =>
            dialog.locator('.filename-cell').getByText(name, { exact: true });
        // Sort by name, from A, so that the rows have a known order.
        await dialog.getByTestId('workspace-sort-name').click();
        await row('w00').click();
        await row('w11').click({ modifiers: ['Shift'] });
        await row('w05').click({ modifiers: ['ControlOrMeta'] });

        await expect(dialog.getByTestId('workspace-multi-selected')).toHaveText(
            '11 workspaces selected',
        );
        await expect(
            dialog.getByPlaceholder('Enter workspace name'),
        ).toHaveValue('');
        await expect(
            dialog.getByRole('button', { name: 'Open', exact: true }),
        ).toHaveAttribute('aria-disabled', 'true');

        await dialog
            .getByRole('button', { name: 'Delete', exact: true })
            .click();
        const confirmation = page.getByRole('alertdialog');
        await expect(confirmation).toContainText(
            'Delete these 11 workspaces? This cannot be undone.',
        );
        await expect(confirmation.getByRole('listitem')).toHaveText([
            ...names.filter((name) => name !== 'w05').slice(0, 10),
            'and 1 more',
        ]);
        await confirmation
            .getByRole('button', { name: 'OK', exact: true })
            .click();
        await expect.poll(() => [...database.entries.keys()]).toEqual(['w05']);
        await expect(row('w05')).toBeVisible();
    });

    test('Handles dialog validation, cancel, deletion and failed-save retry', async ({
        page,
    }, info) => {
        const carta = new PlaywrightDevPage(page);
        await carta.selectMenuItem('File', 'Save Workspace');
        const dialog = workspaceDialog(page);
        await expect(
            dialog.getByRole('button', { name: 'Save', exact: true }),
        ).toHaveAttribute('aria-disabled', 'true');
        await expect(
            dialog.getByRole('button', { name: 'Delete', exact: true }),
        ).toHaveAttribute('aria-disabled', 'true');
        await dialog.getByPlaceholder('Enter workspace name').fill('retry');
        database.failWrites = true;
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(page.getByText(/^Error saving workspace\b/)).toBeVisible();
        await expect(dialog).toBeVisible();
        expect(database.writes).toBe(0);
        database.failWrites = false;
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(dialog).toBeHidden();
        await carta.selectMenuItem('File', 'Open Workspace');
        await expect(
            dialog.getByRole('button', { name: 'Open', exact: true }),
        ).toHaveAttribute('aria-disabled', 'true');
        await dialog
            .locator('.filename-cell')
            .getByText('retry', { exact: true })
            .click();
        await dialog
            .getByRole('button', { name: 'Delete', exact: true })
            .click();
        await page
            .getByRole('alertdialog')
            .getByRole('button', { name: 'Cancel' })
            .click();
        expect(database.entries.has('retry')).toBe(true);
        await dialog
            .getByRole('button', { name: 'Delete', exact: true })
            .click();
        await page
            .getByRole('alertdialog')
            .getByRole('button', { name: 'OK', exact: true })
            .click();
        await expect.poll(() => database.entries.size).toBe(0);
        await dialog
            .getByRole('button', { name: 'Close', exact: true })
            .click();
        expect((await getFrames(page))[0].filename).toBe('catalog-image.fits');
        await evidence(page, info, 'dialog');
    });

    for (const loading of ['image', 'catalog', 'rows'] as const) {
        test(`Rejects saving while ${loading} data is loading and recovers after completion`, async ({
            page,
        }, info) => {
            if (loading === 'rows')
                await importCatalog(
                    page,
                    'workspace-stream.vot',
                    125,
                    catalogDirectory.replace(/catalogs$/, 'workspaces'),
                );
            gate.arm(backendEvent[loading]);
            const carta = new PlaywrightDevPage(page);
            if (loading === 'image')
                await carta.fillSnippetInput(
                    `void app.appendFile(${JSON.stringify(catalogDirectory)}, "catalog-image-shifted.fits", "", false, false);`,
                );
            else if (loading === 'catalog')
                await carta.fillSnippetInput(
                    `void app.appendCatalog(${JSON.stringify(catalogDirectory)}, "catalog-sky.vot", 50);`,
                );
            else await catalog(page).getByTestId('catalog-plot-button').click();
            await expect.poll(() => gate.pending).toBeGreaterThan(0);
            if (loading !== 'rows') {
                await page
                    .getByRole('menuitem', { name: 'File', exact: true })
                    .click();
                await expect(
                    page.getByRole('menuitem', {
                        name: 'Save Workspace',
                        exact: true,
                    }),
                ).toHaveAttribute('aria-disabled', 'true');
                await page
                    .getByRole('menuitem', { name: 'File', exact: true })
                    .click();
                await expect(
                    page.getByRole('menuitem', {
                        name: 'Save Workspace',
                        exact: true,
                    }),
                ).toBeHidden();
            }
            expect(
                await page.evaluate(() =>
                    (window as any).app.saveWorkspace('incomplete'),
                ),
            ).toBe(false);
            await expect(page.getByRole('alertdialog')).toContainText(
                loading === 'rows'
                    ? 'catalog data is still loading'
                    : 'file is still loading',
            );
            expect(database.writes).toBe(0);
            await page
                .getByRole('alertdialog')
                .getByRole('button', { name: 'OK' })
                .click();
            gate.release();
            await expect
                .poll(() =>
                    page.evaluate(() => {
                        const app = (window as any).app;
                        return (
                            app.isFileLoading ||
                            app.openingImageCount > 0 ||
                            app.catalogStore.isOpeningCatalog ||
                            app.catalogStore.streamingCatalogNames.length > 0
                        );
                    }),
                )
                .toBe(false);
            await save(page, database, 'completed');
            expect(database.writes).toBe(1);
            await evidence(page, info, 'save-recovery');
        });
    }

    test('Rejects saving while an online query is running', async ({
        page,
    }, info) => {
        let release!: () => void;
        let queried = false;
        const pending = new Promise<void>((resolve) => {
            release = resolve;
        });
        await page.route('**/sim-tap/sync?**', async (route) => {
            queried = true;
            await pending;
            await route.fulfill({
                json: simbadResponse(),
                headers: { 'access-control-allow-origin': '*' },
            });
        });
        const carta = new PlaywrightDevPage(page);
        await carta.selectMenuItem('View', 'Online Data Query');
        await page
            .getByRole('dialog', { name: 'Online Data Query' })
            .getByRole('button', { name: 'Query', exact: true })
            .click();
        await expect.poll(() => queried).toBe(true);
        // The query modal blocks menus. Invoke the same command via the app API to check its guard.
        expect(
            await page.evaluate(() =>
                (window as any).app.saveWorkspace('incomplete'),
            ),
        ).toBe(false);
        await expect(page.getByRole('alertdialog')).toContainText(
            /(?:online catalog query is still running|file is still loading)/,
        );
        expect(database.writes).toBe(0);
        await page
            .getByRole('alertdialog')
            .getByRole('button', { name: 'OK' })
            .click();
        release();
        await expect(
            catalog(page).getByTestId('catalog-table-filtering-info'),
        ).toContainText('total 2 entries');
        await save(page, database, 'completed');
        await evidence(page, info, 'query-guard');
    });

    test('Rejects saving a partly restored workspace', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await save(page, database);
        gate.arm(backendEvent.catalog);
        await page.evaluate(() => {
            (window as any).workspaceLoad = (window as any).app.loadWorkspace(
                'roundtrip',
            );
        });
        await expect.poll(() => gate.pending).toBeGreaterThan(0);
        expect(
            await page.evaluate(() =>
                (window as any).app.saveWorkspace('partial'),
            ),
        ).toBe(false);
        await expect(page.getByRole('alertdialog')).toContainText(
            'workspace is still loading',
        );
        expect(database.writes).toBe(1);
        await page
            .getByRole('alertdialog')
            .getByRole('button', { name: 'OK' })
            .click();
        gate.release();
        expect(await page.evaluate(() => (window as any).workspaceLoad)).toBe(
            true,
        );
        await save(page, database, 'complete');
        expect(database.entries.get('complete').catalogs).toHaveLength(1);
        await evidence(page, info, 'restore-guard');
    });

    for (const late of ['image', 'catalog'] as const) {
        test(`Keeps the latest workspace and removes a superseded late ${late}`, async ({
            page,
        }, info) => {
            if (late === 'catalog') await importCatalog(page);
            await save(page, database, 'older');
            const newer = database.copy('older', 'newer');
            newer.files[0].source.filename = 'catalog-image-shifted.fits';
            newer.catalogs = [];
            newer.catalogWidgets = {};
            delete newer.layout;
            gate.arm(backendEvent[late]);
            await page.evaluate(() => {
                (window as any).oldWorkspaceLoad = (
                    window as any
                ).app.loadWorkspace('older');
            });
            await expect.poll(() => gate.pending).toBeGreaterThan(0);
            // Only the first request should be held. Release forwarding for the newer load while
            // retaining the old response, then explicitly deliver it after the newer session exists.
            gate.disarm();
            expect(
                await page.evaluate(() =>
                    (window as any).app.loadWorkspace('newer'),
                ),
            ).toBe(true);
            gate.release();
            expect(
                await page.evaluate(() => (window as any).oldWorkspaceLoad),
            ).toBe(false);
            expect(
                (await getFrames(page)).map((frame) => frame.filename),
            ).toEqual(['catalog-image-shifted.fits']);
            expect(await catalogState(page)).toEqual([]);
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            (window as any).app.activeWorkspace.files[0].source
                                .filename,
                    ),
                )
                .toBe('catalog-image-shifted.fits');
            await evidence(page, info, 'latest-workspace');
        });
    }

    test('Upgrades a legacy file workspace and rejects an invalid workspace without losing the session', async ({
        page,
    }, info) => {
        const legacy = await save(page, database, 'legacy');
        legacy.workspaceVersion = 1;
        for (const file of legacy.files) {
            Object.assign(file, file.source);
            delete file.source;
            delete file.type;
        }
        delete legacy.catalogs;
        delete legacy.catalogWidgets;
        delete legacy.layout;
        await openWorkspace(page, 'legacy');
        expect((await getFrames(page))[0].filename).toBe('catalog-image.fits');
        database.entries.set('invalid', {
            workspaceVersion: 100,
            frontendVersion: '6.0.0',
            files: [{ id: 0, source: { type: 'unknown' } }],
        });
        await new PlaywrightDevPage(page).selectMenuItem(
            'File',
            'Open Workspace',
        );
        const dialog = workspaceDialog(page);
        await dialog
            .locator('.filename-cell')
            .getByText('invalid', { exact: true })
            .click();
        await dialog.getByRole('button', { name: 'Open', exact: true }).click();
        await expect(
            page.getByText('Could not load workspace "invalid"', {
                exact: true,
            }),
        ).toBeVisible();
        expect((await getFrames(page))[0].filename).toBe('catalog-image.fits');
        await dialog
            .getByRole('button', { name: 'Close', exact: true })
            .click();
        await evidence(page, info, 'legacy');
    });

    test('Restores loaded catalog rows beyond the initial preview without unhiding plot columns', async ({
        page,
    }, info) => {
        await importCatalog(
            page,
            'workspace-stream.vot',
            125,
            catalogDirectory.replace(/catalogs$/, 'workspaces'),
        );
        await plot(page, 'histogram');
        await page.getByTestId('catalog-plot-widget-plot-button').click();
        await expect
            .poll(() => plotValues(page).then((values) => values.x.length))
            .toBe(125);
        // The saved table is changed below, so leave the catalog widget out of the screenshots.
        const mask = [catalog(page)];
        const screen = await settledScreen(page, mask);
        const workspace = await save(page, database);
        expect(workspace.catalogs[0].tableConfig.loadedRows).toBe(125);
        workspace.catalogs[0].tableConfig.displayedColumns = [
            'Name',
            'RAJ2000',
            'DEJ2000',
        ];
        await openWorkspace(page);
        await expect
            .poll(() => plotValues(page).then((values) => values.x))
            .toEqual(Array.from({ length: 125 }, (_, index) => index + 1));
        expect((await catalogState(page))[0].table.loadedRows).toBe(125);
        expect(
            (await catalogState(page))[0].table.displayedColumns,
        ).not.toContain('Flux');
        await expectSameScreen(page, info, screen, { mask });
        await evidence(page, info, 'loaded-rows');
    });

    test('Restores authored overlay colors, shapes and axes independently of plot controls', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        await plot(page, 'scatter');
        const workspace = await save(page, database);
        const display = workspace.catalogs[0].displayConfig;
        expect(display.imageOverlay).toMatchObject({
            xAxis: 'RAJ2000',
            yAxis: 'DEJ2000',
        });
        expect(display).toMatchObject({ xAxis: 'Flux', yAxis: 'Size' });
        Object.assign(display, {
            color: '#ff0000',
            highlightColor: '#0000ff',
            shape: 1,
            size: 12,
            thickness: 3,
        });
        await openWorkspace(page);
        expect((await catalogState(page))[0].display).toMatchObject(display);
        await expect
            .poll(() => canvasRgbCount(page, '#catalog-canvas', [255, 0, 0]))
            .toBeGreaterThan(0);
        await expect
            .poll(() => plotValues(page).then((values) => values.x))
            .toEqual([10, 20, 30, 40, 50]);
        await evidence(page, info, 'authored-overlay');
        await expect(page.locator('#catalog-canvas').first()).toHaveScreenshot(
            'workspace-custom-overlay.png',
        );
    });

    test('Omits an oversized selection entirely and reports one save warning', async ({
        page,
    }, info) => {
        // Every other row is selected, so that each selected row is a run of its own: one run more
        // than a workspace keeps.
        const selectedCount = 100_001;
        const count = selectedCount * 2;
        await page.route('**/sim-tap/sync?**', (route) =>
            route.fulfill({
                json: {
                    metadata: simbadResponse().metadata,
                    data: Array.from({ length: count }, (_, index) => [
                        180.001,
                        -30.001,
                        `Source-${index}`,
                    ]),
                },
                headers: { 'access-control-allow-origin': '*' },
            }),
        );
        const workspace = await save(page, database, 'large-source');
        workspace.catalogs = [
            {
                id: 1,
                associatedImageId: workspace.files[0].id,
                source: {
                    type: 'simbad',
                    center: { x: 180, y: -30 },
                    system: 'FK5',
                    radius: 1,
                    radiusUnits: 'arcmin',
                    maxObjects: count,
                },
            },
        ];
        await openWorkspace(page, 'large-source');
        // Avoid 100,001 DOM clicks: this boundary fixture uses the supported Snippets interface.
        await new PlaywrightDevPage(page).fillSnippetInput(
            `const catalog = app.catalogStore.catalogProfileStores.values().next().value; catalog.setSelectedPointIndices(Array.from({length: ${selectedCount}}, (_, index) => index * 2), false); app.catalogStore.getCatalogDisplayStore(catalog.catalogInfo.fileId).setShowSelectedData(true);`,
        );
        const saved = await save(page, database, 'large-selection');
        expect(saved.catalogs[0].selection).toBeUndefined();
        await expect(
            page.locator('.bp6-toast').filter({
                hasText:
                    'item(s) could not be saved in workspace "large-selection"',
            }),
        ).toHaveCount(1);
        expect((await workspaceWarnings(page)).join('\n')).toContain(
            'runs of consecutive rows',
        );
        await openWorkspace(page, 'large-selection');
        expect((await catalogState(page))[0]).toMatchObject({
            selected: [],
            selectedOnly: false,
        });
        await evidence(page, info, 'large-selection');
    });

    test('Restores image references, regions and color blend membership with stable workspace IDs', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        await load(page, 'catalog-image-shifted.fits', true, catalogFolder);
        await new PlaywrightDevPage(page).fillSnippetInput(`
const first = app.frames[0], second = app.frames[1];
await app.setSpatialReference(first); await app.setSpatialMatchingEnabled(second, true);
app.setRasterScalingReference(first); app.setRasterScalingMatchingEnabled(second, true);
app.updateActiveImageByFrame(first);
const region = await first.regionSet.addRegionAsync(3, [{x: 8, y: 8}, {x: 4, y: 4}]);
region.setName("Workspace region"); region.setColor("#ff00ff");
const blend = app.imageViewConfigStore.createColorBlending();
while (blend.selectedFrames.length) blend.deleteSelectedFrame(0);
blend.addSelectedFrame(second);
blend.setAlpha(0, 0.8); blend.setAlpha(1, 0.25);
app.updateActiveImageByFrame(first);
`);
        const screen = await settledScreen(page);
        const workspace = await save(page, database);
        expect(workspace.files[1].references).toMatchObject({
            spatial: workspace.files[0].id,
            raster: workspace.files[0].id,
        });
        expect(workspace.colorBlendingImages).toHaveLength(1);
        expect(workspace.colorBlendingImages[0]).toMatchObject({
            selectedFrameId: [workspace.files[1].id],
            alpha: [0.8, 0.25],
        });
        expect(workspace.files[0].regionsSet.regions[0]).toMatchObject({
            name: 'Workspace region',
            color: '#ff00ff',
        });
        await openWorkspace(page);
        await expectSameScreen(page, info, screen);
        const resaved = await save(page, database, 'references-resaved');
        expect(resaved.references).toEqual(workspace.references);
        expect(resaved.files.map((file: any) => file.references)).toEqual(
            workspace.files.map((file: any) => file.references),
        );
        expect(resaved.files[0].regionsSet).toEqual(
            workspace.files[0].regionsSet,
        );
        expect(resaved.colorBlendingImages).toEqual(
            workspace.colorBlendingImages,
        );
        expect(resaved.selectedFile).toBe(workspace.selectedFile);
        expect(resaved.catalogWidgets).toMatchObject(workspace.catalogWidgets);
        await expect
            .poll(() => canvasRgbCount(page, '#catalog-canvas', [0, 163, 150]))
            .toBeGreaterThan(0);
        await evidence(page, info, 'references-and-blend');
    });

    test('Finishes opening a workspace whose contour and color blending settings leave out values, and reports a layer that could not be added', async ({
        page,
    }) => {
        await load(page, 'catalog-image.fits', false, catalogFolder);
        await load(page, 'catalog-image-shifted.fits', true, catalogFolder);
        await new PlaywrightDevPage(page).fillSnippetInput(`
const first = app.frames[0], second = app.frames[1];
await app.setSpatialReference(first); await app.setSpatialMatchingEnabled(second, true);
first.contourConfig.setContourConfiguration([0.001, 0.002], 0, 1);
first.contourConfig.setThickness(3);
first.applyContours();
const blend = app.imageViewConfigStore.createColorBlending();
while (blend.selectedFrames.length) blend.deleteSelectedFrame(0);
blend.addSelectedFrame(second);
blend.setAlpha(0, 0.8); blend.setAlpha(1, 0.25);
app.updateActiveImageByFrame(first);
`);
        const workspace = await save(page, database);
        expect(workspace.files[0].contourConfig).toMatchObject({
            thickness: 3,
        });
        expect(workspace.colorBlendingImages[0].alpha).toEqual([0.8, 0.25]);
        const state = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                const blend = app.imageViewConfigStore.colorBlendingImages[0];
                return {
                    frames: app.frames.length,
                    contourVisible: app.frames[0]?.contourConfig.isVisible,
                    thickness: app.frames[0]?.contourConfig.thickness,
                    layers: blend?.selectedFrames.length,
                    alpha: blend ? [...blend.alpha] : undefined,
                };
            });

        // A hand-edited workspace leaves out the levels and the visibility of the contours, and the alphas of the blend.
        const edited = database.copy('roundtrip', 'left-out');
        delete edited.files[0].contourConfig.levels;
        delete edited.files[0].contourConfig.visible;
        delete edited.colorBlendingImages[0].alpha;
        await openWorkspace(page, 'left-out');
        expect(await state()).toEqual({
            frames: 2,
            contourVisible: true,
            thickness: 3,
            layers: 1,
            alpha: [1, 1],
        });
        // Close the end-of-restore report.
        await page.getByTestId('workspace-restore-report-close-button').click();

        // The second image is saved without its spatial match, so it cannot be a layer of the blend.
        const unmatched = database.copy('roundtrip', 'unmatched');
        delete unmatched.files[1].references.spatial;
        await openWorkspace(page, 'unmatched');
        expect(await state()).toMatchObject({
            frames: 2,
            layers: 0,
            alpha: [0.8],
        });
        expect(await workspaceWarnings(page)).toContainEqual(
            expect.stringContaining(
                'Could not add catalog-image-shifted.fits as a layer of the color-blended image 2 in the Image List: it is not matched to the base layer',
            ),
        );
    });

    test('Does not make a color-blended image whose base layer, the spatial reference, was not restored', async ({
        page,
    }, info) => {
        await load(page, 'catalog-image.fits', false, catalogFolder);
        await load(page, 'catalog-image-shifted.fits', true, catalogFolder);
        await new PlaywrightDevPage(page).fillSnippetInput(`
const first = app.frames[0], second = app.frames[1];
await app.setSpatialReference(first); await app.setSpatialMatchingEnabled(second, true);
const blend = app.imageViewConfigStore.createColorBlending();
while (blend.selectedFrames.length) blend.deleteSelectedFrame(0);
blend.addSelectedFrame(second);
app.updateActiveImageByFrame(first);
`);
        const workspace = await save(page, database);
        expect(workspace.references.spatial).toBe(workspace.files[0].id);
        expect(workspace.colorBlendingImages).toHaveLength(1);

        const missing = database.copy('roundtrip', 'missing-base');
        missing.files[0].source.filename = 'workspace-missing.fits';
        await openWorkspace(page, 'missing-base');
        // Without its base layer, the second image would become the base of the blend.
        expect(
            await page.evaluate(() => ({
                frames: (window as any).app.frames.map((f: any) => f.filename),
                blends: (window as any).app.imageViewConfigStore
                    .colorBlendingImages.length,
            })),
        ).toEqual({ frames: ['catalog-image-shifted.fits'], blends: 0 });
        expect(await workspaceWarnings(page)).toContainEqual(
            expect.stringContaining(
                'Could not restore the color-blended image 2 in the Image List: its base layer workspace-missing.fits was not restored',
            ),
        );
        await info.attach('restore-report', {
            body: await page
                .locator('.workspace-restore-report-dialog')
                .screenshot(),
            contentType: 'image/png',
        });
    });

    // Restoring locks the UI with no Cancel, so these act through the UI only before or after a
    // restore and use the app API for anything that must happen while one runs.
    test('Restores the animator showing the step instead of the frame rate', async ({
        page,
    }, info) => {
        await load(page, 'HD163296_13CO_2-1_subimage.fits', false);
        await new PlaywrightDevPage(page).applyLayout(LayoutName.CubeView);
        const mode = page
            .getByTestId('animator-0-content')
            .getByRole('combobox');
        const control = page.getByTestId('animator-control-input');
        await mode.selectOption('Step');
        await control.fill('3');
        await control.press('Tab');
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.animatorStore.step),
            )
            .toBe(3);
        const workspace = await save(page, database);
        expect(workspace.animator).toMatchObject({
            numericInputType: 'Step',
            step: 3,
        });
        // Show the frame rate before the restore, so that the restore has to switch back.
        await mode.selectOption('Frame rate');
        await expect(mode).toHaveValue('Frame rate');
        await openWorkspace(page);
        await expect(mode).toHaveValue('Step');
        await expect(control).toHaveValue('3');
        await evidence(page, info, 'animator-step');
    });

    test('Keeps a frame rate and a step typed with decimals whole, so that the workspace saves them', async ({
        page,
    }, info) => {
        await load(page, 'HD163296_13CO_2-1_subimage.fits', false);
        await new PlaywrightDevPage(page).applyLayout(LayoutName.CubeView);
        const mode = page
            .getByTestId('animator-0-content')
            .getByRole('combobox');
        const control = page.getByTestId('animator-control-input');
        const animator = () =>
            page.evaluate(() => {
                const store = (window as any).app.animatorStore;
                return { frameRate: store.frameRate, step: store.step };
            });
        await control.fill('2.5');
        await control.press('Tab');
        await expect(control).toHaveValue('3');
        await mode.selectOption('Step');
        await control.fill('1.4');
        await control.press('Tab');
        // The input rounds a typed number up.
        await expect(control).toHaveValue('2');
        expect(await animator()).toEqual({ frameRate: 3, step: 2 });
        const workspace = await save(page, database);
        expect(workspace.animator).toMatchObject({ frameRate: 3, step: 2 });
        await evidence(page, info, 'animator-whole-numbers');
    });

    test('Restores the Contour and Vector Overlay settings that are not applied, and keeps both overlays off', async ({
        page,
    }, info) => {
        await load(page, 'iquv.fits', false);
        const overlays = () =>
            page.evaluate(() => {
                const frame = (window as any).app.activeFrame;
                return {
                    contour: frame.contourConfig.isEnabled,
                    contourThickness: frame.contourConfig.thickness,
                    vector: frame.vectorOverlayConfig.isEnabled,
                    vectorThickness: frame.vectorOverlayConfig.thickness,
                };
            });

        // Generate seven levels and change the styling of the contours without applying them.
        const contourDialog = page.getByTestId('contour-dialog');
        await page.getByTestId('contour-dialog-button').click();
        await expect(contourDialog).toBeVisible();
        const numLevels = contourDialog
            .getByText('N', { exact: true })
            .locator('..')
            .getByRole('spinbutton');
        await numLevels.click();
        await numLevels.press('ControlOrMeta+A');
        await numLevels.pressSequentially('7');
        await numLevels.press('Tab');
        await contourDialog.getByRole('button', { name: 'Generate' }).click();
        const levelTags = contourDialog
            .getByTestId('contour-config-level-input-form')
            .locator('.bp6-tag');
        await expect(levelTags).toHaveCount(7);
        const levels = await levelTags.allTextContents();
        await contourDialog
            .getByTestId('contour-dailog-styling-tab-title')
            .click();
        const contourThickness = contourDialog
            .getByRole('tabpanel', { name: 'Styling' })
            .getByTestId('contour-thickness-input');
        await contourThickness.fill('3');
        await contourThickness.press('Tab');
        await contourDialog
            .getByTestId('contour-dailog-level-tab-title')
            .click();

        // Change the vector overlay settings and its styling without applying them.
        const vectorDialog = page.getByTestId('vector-dialog');
        await page.getByTestId('vector-dialog-button').click();
        await expect(vectorDialog).toBeVisible();
        const averaging = vectorDialog.getByTestId(
            'vector-field-averaging-width-input',
        );
        await averaging.fill('8');
        await averaging.press('Enter');
        await vectorDialog
            .getByTestId('vector-field-debiasing-toggle')
            .click({ force: true });
        await vectorDialog.getByTestId('vector-field-styling-tab').click();
        const vectorThickness = vectorDialog.getByTestId(
            'vector-field-line-input',
        );
        await vectorThickness.fill('3');
        await vectorThickness.press('Enter');
        await expect.poll(overlays).toEqual({
            contour: false,
            contourThickness: 3,
            vector: false,
            vectorThickness: 3,
        });

        const workspace = await save(page, database);
        expect(workspace.dialogSettings.contour).toMatchObject({
            levels: levels.map(Number).map(() => expect.any(Number)),
            generator: { numLevels: 7 },
        });
        expect(workspace.dialogSettings.vectorOverlay).toMatchObject({
            pixelAveraging: 8,
            debiasing: true,
        });
        expect(workspace.files[0].unappliedContourConfig.thickness).toBe(3);
        expect(workspace.files[0].unappliedVectorOverlayConfig.thickness).toBe(
            3,
        );
        // A workspace that has the settings as applied would show the overlays.
        expect(workspace.files[0].contourConfig).toBeUndefined();
        expect(workspace.files[0].vectorOverlayConfig).toBeUndefined();

        // Close the dialogs and replace the image, which puts the dialogs back to their defaults.
        await page.getByTestId('contour-dialog-header-close-button').click();
        await page.getByTestId('vector-dialog-header-close-button').click();
        await load(page, 'catalog-image.fits', false, catalogFolder);
        await openWorkspace(page);

        await expect(contourDialog).toBeVisible();
        await expect(levelTags).toHaveText(levels);
        await expect(numLevels).toHaveValue('7');
        await expect(vectorDialog).toBeVisible();
        await expect(vectorThickness).toHaveValue('3');
        await vectorDialog
            .getByTestId('vector-field-configuration-tab')
            .click();
        await expect(averaging).toHaveValue('8');
        await expect(
            vectorDialog.getByTestId('vector-field-debiasing-toggle'),
        ).toBeChecked();
        await expect.poll(overlays).toEqual({
            contour: false,
            contourThickness: 3,
            vector: false,
            vectorThickness: 3,
        });
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.activeFrame.contourStores.size,
                ),
            )
            .toBe(0);

        // The restored levels can be applied as they are.
        await contourDialog.getByTestId('contour-config-apply-button').click();
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const frame = (window as any).app.activeFrame;
                    return [
                        frame.contourConfig.isEnabled,
                        frame.contourConfig.levels.length,
                    ];
                }),
            )
            .toEqual([true, 7]);
        await evidence(page, info, 'unapplied-dialog-settings');
    });

    test('Restores where an analysis dialog was and the tab that it showed', async ({
        page,
    }, info) => {
        const contourDialog = page.getByTestId('contour-dialog');
        await page.getByTestId('contour-dialog-button').click();
        await expect(contourDialog).toBeVisible();
        const header = contourDialog.locator('.bp6-dialog-header');
        // Wait for the opening transition to end. The dialog grows to its size during it.
        await expect(
            page.locator('.bp6-overlay-content').filter({ has: contourDialog }),
        ).toHaveClass(/(appear|enter)-done/);
        const before = (await contourDialog.boundingBox())!;
        const start = (await header.boundingBox())!;
        await page.mouse.move(start.x + 100, start.y + start.height / 2);
        await page.mouse.down();
        await page.mouse.move(start.x + 250, start.y + start.height / 2 + 80, {
            steps: 10,
        });
        await page.mouse.up();
        const moved = (await contourDialog.boundingBox())!;
        expect(moved.x - before.x).toBeCloseTo(150, -1);
        expect(moved.y - before.y).toBeCloseTo(80, -1);
        const styling = contourDialog.getByTestId(
            'contour-dailog-styling-tab-title',
        );
        await styling.click();
        await expect(styling).toHaveAttribute('aria-selected', 'true');

        const workspace = await save(page, database);
        expect(workspace.openDialogs).toContain('contour-dialog');
        expect(workspace.dialogs['contour-dialog']).toMatchObject({
            tab: 'Styling',
            x: expect.any(Number),
            y: expect.any(Number),
        });

        // Close the dialog, so that it opens again in the middle on its first tab.
        await page.getByTestId('contour-dialog-header-close-button').click();
        await expect(contourDialog).toBeHidden();
        await openWorkspace(page);

        await expect(contourDialog).toBeVisible();
        await expect(styling).toHaveAttribute('aria-selected', 'true');
        await expect(
            page.locator('.bp6-overlay-content').filter({ has: contourDialog }),
        ).toHaveClass(/(appear|enter)-done/);
        const restored = (await contourDialog.boundingBox())!;
        expect(Math.abs(restored.x - moved.x)).toBeLessThanOrEqual(2);
        expect(Math.abs(restored.y - moved.y)).toBeLessThanOrEqual(2);
        expect(Math.abs(restored.width - moved.width)).toBeLessThanOrEqual(2);
        expect(Math.abs(restored.height - moved.height)).toBeLessThanOrEqual(2);
        await evidence(page, info, 'dialog-place-and-tab');
    });

    test('Restores the cursor that is not frozen to where it was, while the mouse is outside the image view', async ({
        page,
    }, info) => {
        const image = 'HD163296_13CO_2-1_subimage.fits';
        await load(page, image, false);
        const cursor = () =>
            page.evaluate(() => {
                const position = (window as any).app.activeFrame.cursorInfo
                    ?.posImageSpace;
                return { x: Math.round(position.x), y: Math.round(position.y) };
            });
        const viewer = page.getByTestId('viewer-div');
        const box = (await viewer.boundingBox())!;
        await page.mouse.move(
            box.x + box.width * 0.35,
            box.y + box.height * 0.4,
        );
        let saved = await cursor();
        await expect
            .poll(async () => {
                const current = await cursor();
                const isStill = current.x === saved.x && current.y === saved.y;
                saved = current;
                return isStill;
            })
            .toBe(true);
        expect(
            await page.evaluate(() => (window as any).app.isCursorFrozen),
        ).toBe(false);

        const workspace = await save(page, database);
        expect(workspace.cursor.frozen).toBe(false);
        expect(Math.round(workspace.cursor.position.x)).toBe(saved.x);
        expect(Math.round(workspace.cursor.position.y)).toBe(saved.y);

        // Replace the image, which puts the cursor in the middle of the new one, and keep the mouse off the image view.
        await load(page, 'catalog-image.fits', false, catalogFolder);
        await page.mouse.move(5, 1070);
        expect(await cursor()).not.toEqual(saved);
        await openWorkspace(page);

        await expect.poll(cursor).toEqual(saved);
        await expect(page.getByTestId('viewer-cursor-info-bar')).toContainText(
            `Image: (${saved.x}, ${saved.y})`,
        );
        await expect(
            page.locator('.spatial-profiler-widget').first(),
        ).toContainText(`Image: ${saved.x} px`);
        await evidence(page, info, 'cursor-not-frozen');
    });

    test('Opens the workspace that is clicked in the Workspace dialog when Enter is pressed', async ({
        page,
    }, info) => {
        await save(page, database);
        await load(
            page,
            'catalog-angular-size-image.fits',
            false,
            catalogFolder,
        );
        await new PlaywrightDevPage(page).selectMenuItem(
            'File',
            'Open Workspace',
        );
        const dialog = workspaceDialog(page);
        await dialog
            .locator('.filename-cell')
            .getByText('roundtrip', { exact: true })
            .click();
        // Enter opens the workspace only after the dialog has checked it, as the Open button does.
        await expect(
            dialog.getByRole('button', {
                name: /^Open( without \d+ items?)?$/,
            }),
        ).toBeEnabled({ timeout: 15000 });
        // The click moved the focus from the name field to the list.
        await expect(
            dialog.getByRole('listbox', { name: 'Workspaces' }),
        ).toBeFocused();
        await page.keyboard.press('Enter');
        await finishRestore(page);
        await expect(dialog).toBeHidden();
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.activeFrame.filename),
            )
            .toBe('catalog-image.fits');
        await evidence(page, info, 'open-with-enter');
    });

    test('Shows the open dialogs that a workspace keeps in its thumbnail, and leaves out the Save dialog', async ({
        page,
    }, info) => {
        // Returns the share of pixels in a rectangle of the window that differ between two thumbnails.
        const changedShare = (
            first: string,
            second: string,
            box: { x: number; y: number; width: number; height: number },
        ) =>
            page.evaluate(
                async ({ first, second, box }) => {
                    const pixelsOf = async (url: string) => {
                        const image = new Image();
                        image.src = url;
                        await image.decode();
                        const canvas = document.createElement('canvas');
                        canvas.width = image.width;
                        canvas.height = image.height;
                        const context = canvas.getContext('2d')!;
                        context.drawImage(image, 0, 0);
                        const scale = image.width / window.innerWidth;
                        return context.getImageData(
                            Math.round(box.x * scale),
                            Math.round(box.y * scale),
                            Math.round(box.width * scale),
                            Math.round(box.height * scale),
                        ).data;
                    };
                    const a = await pixelsOf(first);
                    const b = await pixelsOf(second);
                    let changed = 0;
                    for (let i = 0; i < a.length; i += 4) {
                        const difference =
                            Math.abs(a[i] - b[i]) +
                            Math.abs(a[i + 1] - b[i + 1]) +
                            Math.abs(a[i + 2] - b[i + 2]);
                        if (difference > 30) changed++;
                    }
                    return changed / (a.length / 4);
                },
                { first, second, box },
            );

        // The Save dialog is open while the thumbnail is taken, so this thumbnail shows no dialog.
        const plain = (await save(page, database, 'no-dialog')).thumbnail;
        expect(plain).toMatch(/^data:image\//);

        const contourDialog = page.getByTestId('contour-dialog');
        await page.getByTestId('contour-dialog-button').click();
        await expect(
            page.locator('.bp6-overlay-content').filter({ has: contourDialog }),
        ).toHaveClass(/(appear|enter)-done/);
        const box = (await contourDialog.boundingBox())!;
        const withContour = (await save(page, database, 'contour-dialog'))
            .thumbnail;
        // Much of the dialog area changes when the thumbnail shows the dialog.
        expect(await changedShare(plain, withContour, box)).toBeGreaterThan(
            0.4,
        );
        await page.getByTestId('contour-dialog-header-close-button').click();
        await expect(contourDialog).toBeHidden();

        // A workspace keeps the Preferences dialog open too, so the thumbnail shows it.
        await new PlaywrightDevPage(page).selectMenuItem('File', 'Preferences');
        const preferences = page.locator('.preference-dialog');
        await expect(preferences).toBeVisible();
        const preferencesBox = (await preferences.boundingBox())!;
        const withPreferences = (await save(page, database, 'preferences'))
            .thumbnail;
        expect(
            await changedShare(plain, withPreferences, preferencesBox),
        ).toBeGreaterThan(0.5);
        await page
            .locator('[data-dialog-id="preference-dialog"]')
            .getByRole('button', { name: 'Close' })
            .first()
            .click();
        await expect(preferences).toBeHidden();

        // So do the Layout and Snippet dialogs. They are mostly as light as the plots behind them,
        // so fewer of their pixels change.
        for (const id of ['layout-dialog', 'snippet-dialog']) {
            await page.evaluate(
                (id) => (window as any).app.dialogStore.showDialog(id),
                id,
            );
            const shownDialog = page.locator(
                `[data-dialog-id="${id}"] .bp6-dialog`,
            );
            await expect(shownDialog).toBeVisible();
            await expect(
                page.locator(`[data-dialog-id="${id}"] .bp6-overlay-content`),
            ).toHaveClass(/(appear|enter)-done/);
            const dialogBox = (await shownDialog.boundingBox())!;
            const withDialog = (await save(page, database, id)).thumbnail;
            expect(
                await changedShare(plain, withDialog, dialogBox),
                id,
            ).toBeGreaterThan(0.2);
            await page.evaluate(
                (id) => (window as any).app.dialogStore.hideDialog(id),
                id,
            );
            await expect(shownDialog).toBeHidden();
        }
        await evidence(page, info, 'thumbnail-dialogs');
    });

    test.describe('Restore edge cases', () => {
        test('Drops a catalog that cannot be restored and saves the fallback widgets', async ({
            page,
        }, info) => {
            await importCatalog(page);
            await plot(page, 'scatter');
            await importCatalog(page, 'catalog-pixel.vot');
            const sky = (await catalogFileId(page, 'catalog-sky.vot'))!;
            await page.evaluate((sky) => {
                const app = (window as any).app;
                const bindings = app.catalogStore.widgetBindings;
                for (const id of app.widgetsStore.catalogWidgets.keys())
                    bindings.show(id, sky);
            }, sky);
            const workspace = await save(page, database);
            const missing = workspace.catalogs.find(
                (entry: any) => entry.source.filename === 'catalog-sky.vot',
            );
            const remaining = workspace.catalogs.find(
                (entry: any) => entry.source.filename === 'catalog-pixel.vot',
            );
            expect(
                Object.values(workspace.catalogWidgets).map(
                    (widget: any) => widget.catalogId,
                ),
            ).toEqual([missing.id, missing.id]);
            missing.source.filename = 'workspace-missing.vot';
            await openWorkspace(page);
            expect(await catalogState(page)).toHaveLength(1);
            const pixel = await catalogFileId(page, 'catalog-pixel.vot');
            const state = await widgetState(page);
            expect(state.tables).toEqual([pixel]);
            expect(state.plots.map((plot) => plot.catalog)).toEqual([pixel]);
            await summaryWarning(page, 'roundtrip');
            const warnings = (await workspaceWarnings(page)).join('\n');
            expect(warnings).toContain(
                'Left out the catalog workspace-missing.vot: the file was missing when the workspace was opened',
            );
            expect(warnings).toContain(
                'workspace-missing.vot is unavailable; it is showing the catalog catalog-pixel.vot instead',
            );
            const resaved = await save(page, database, 'fallback-resaved');
            expect(
                resaved.catalogs.map((entry: any) => entry.source.filename),
            ).toEqual(['catalog-pixel.vot']);
            expect(
                Object.values(resaved.catalogWidgets).map(
                    (widget: any) => widget.catalogId,
                ),
            ).toEqual([remaining.id, remaining.id]);
            await evidence(page, info, 'missing-catalog');
        });

        test('Puts the first restored image in front when the saved front image is missing', async ({
            page,
        }, info) => {
            await importCatalog(page);
            await load(page, 'catalog-image-shifted.fits', true, catalogFolder);
            await importCatalog(page, 'catalog-pixel.vot');
            await new PlaywrightDevPage(page).fillSnippetInput(`
const blend = app.imageViewConfigStore.createColorBlending();
while (blend.selectedFrames.length) blend.deleteSelectedFrame(0);
blend.addSelectedFrame(app.frames[1]);
`);
            await load(
                page,
                'catalog-angular-size-image.fits',
                true,
                catalogFolder,
            );
            const workspace = await save(page, database);
            const front = workspace.files.find(
                (file: any) => file.id === workspace.selectedFile,
            );
            expect(front.source.filename).toBe(
                'catalog-angular-size-image.fits',
            );
            const savedTable: any = Object.values(
                workspace.catalogWidgets,
            ).find((widget: any) => widget.type === 'catalog-overlay');
            const savedTableFile = workspace.catalogs.find(
                (entry: any) => entry.id === savedTable.catalogId,
            )?.source.filename;
            expect(savedTableFile).toBe('catalog-pixel.vot');
            front.source.filename = 'workspace-missing.fits';
            await openWorkspace(page);
            await summaryWarning(page, 'roundtrip');
            await expect
                .poll(() =>
                    page.evaluate(
                        () => (window as any).app.activeFrame?.filename,
                    ),
                )
                .toBe('catalog-image.fits');
            // Putting the first image in front does not move the restored table off its catalog.
            expect((await widgetState(page)).tables).toEqual([
                await catalogFileId(page, 'catalog-pixel.vot'),
            ]);
            expect(
                await page.evaluate(() => (window as any).app.activeImage.type),
            ).toBe(0);
            await expect
                .poll(() =>
                    page.evaluate(() =>
                        [
                            ...(
                                window as any
                            ).app.catalogStore.catalogProfileStores.values(),
                        ].map(
                            (profile: any) =>
                                profile.rows?.visibleRowCount ??
                                profile.numVisibleRows,
                        ),
                    ),
                )
                .toEqual([5, 5]);
            await expect(
                catalog(page).getByTestId('catalog-table-filtering-info'),
            ).toContainText('total 5 entries');
            const resaved = await save(page, database, 'front-resaved');
            expect(resaved.selectedFile).toBe(workspace.files[0].id);
            expect(resaved.colorBlendingImages).toHaveLength(1);
            await evidence(page, info, 'missing-front');
        });

        test('Starts a plot with defaults when its catalog is missing and reports unusable plot columns', async ({
            page,
        }, info) => {
            await importCatalog(page);
            await plot(page, 'scatter');
            const workspace = await save(page, database);
            const plotEntry: any = Object.values(workspace.catalogWidgets).find(
                (widget: any) => widget.type === 'catalog-plot',
            );
            expect(plotEntry).toMatchObject({
                xColumnName: 'Flux',
                yColumnName: 'Size',
            });
            Object.assign(plotEntry, {
                xColumnName: 'MissingColumn',
                yColumnName: 'Name',
            });
            await openWorkspace(page);
            await summaryWarning(page, 'roundtrip');
            expect((await workspaceWarnings(page)).join('\n')).toMatch(
                /Could not fully restore catalog plot \S+ for the catalog catalog-sky\.vot: column MissingColumn, column Name is unavailable/,
            );
            const restored = (await widgetState(page)).plots[0];
            expect([restored.x, restored.y]).not.toContain('MissingColumn');
            expect([restored.x, restored.y]).not.toContain('Name');

            // A plot whose catalog is missing falls back without its saved columns.
            Object.assign(plotEntry, {
                xColumnName: 'Size',
                yColumnName: 'Flux',
            });
            workspace.catalogs.push({
                ...structuredClone(workspace.catalogs[0]),
                id: workspace.catalogs[0].id + 100,
                source: {
                    ...workspace.catalogs[0].source,
                    filename: 'catalog-pixel.vot',
                },
                displayConfig: undefined,
                selection: undefined,
            });
            workspace.catalogs[0].source.filename = 'workspace-missing.vot';
            await openWorkspace(page);
            const fallback = (await widgetState(page)).plots[0];
            expect(fallback.catalog).toBe(
                await catalogFileId(page, 'catalog-pixel.vot'),
            );
            expect([fallback.x, fallback.y]).not.toEqual(['Size', 'Flux']);
            expect((await workspaceWarnings(page)).join('\n')).toMatch(
                /Could not restore catalog plot \S+: the catalog workspace-missing\.vot is unavailable/,
            );
            await evidence(page, info, 'plot-columns');
        });

        test('Refits a linear fit to the selection and restores it against the restored selection', async ({
            page,
        }, info) => {
            await importCatalog(page, 'catalog-pixel.vot');
            await plot(page, 'scatter', 'Flux', 'xcentroid');
            const fit = page.getByTestId('catalog-plot-widget-fit-button');
            const slope = async () => (await widgetState(page)).plots[0].slope;
            await fit.click();
            await expect.poll(slope).toBeCloseTo(0.51, 5);
            await boxSelect(page, [10, 3], [20, 8]);
            await expect
                .poll(async () => (await catalogState(page))[0].selected)
                .toEqual([0, 1]);
            await expect.poll(slope).toBeCloseTo(0.5, 5);
            await clickPlotPoint(page, 30, 12);
            await expect
                .poll(async () => (await catalogState(page))[0].selected)
                .toEqual([2]);
            await expect.poll(slope).toBeUndefined();
            expect((await widgetState(page)).plots[0].isFittingEnabled).toBe(
                true,
            );
            await boxSelect(page, [10, 3], [30, 12]);
            await expect
                .poll(async () => (await catalogState(page))[0].selected)
                .toEqual([0, 1, 2]);
            await expect.poll(slope).toBeCloseTo(0.45, 5);
            await boxSelect(page, [10, 3], [20, 8]);
            await expect.poll(slope).toBeCloseTo(0.5, 5);
            const screen = await settledScreen(page);
            const workspace = await save(page, database);
            expect(
                Object.values(workspace.catalogWidgets).find(
                    (widget: any) => widget.type === 'catalog-plot',
                ),
            ).toMatchObject({ isFittingEnabled: true });
            await openWorkspace(page);
            await expect
                .poll(async () => (await catalogState(page))[0].selected)
                .toEqual([0, 1]);
            await expect.poll(slope).toBeCloseTo(0.5, 5);
            await expectSameScreen(page, info, screen);
            await evidence(page, info, 'linear-fit');
        });

        test('Keeps saved None overlay axes and does not redraw an overlay a filter took off', async ({
            page,
        }, info) => {
            await importCatalog(page);
            await plotOverlay(page);
            await catalog(page)
                .getByTestId('filterable-table-filter-input-3')
                .first()
                .fill('>=30');
            await catalog(page).getByTestId('catalog-filter-button').click();
            await expect
                .poll(() =>
                    canvasRgbCount(page, '#catalog-canvas', [0, 163, 150]),
                )
                .toBe(0);
            await choose(
                page,
                catalog(page).getByTestId(
                    'catalog-rendering-column-x-dropdown',
                ),
                'DEJ2000',
            );
            const plotButton = catalog(page).getByTestId('catalog-plot-button');
            await expect(plotButton).toHaveText('Plot');
            await expect(plotButton).not.toHaveClass(/bp6-intent-danger/);
            const screen = await settledScreen(page);
            const workspace = await save(page, database);
            expect(
                workspace.catalogs[0].displayConfig.imageOverlay,
            ).toBeUndefined();
            await openWorkspace(page);
            await expect(
                catalog(page).getByTestId('catalog-table-filtering-info'),
            ).toContainText('3 filtered entries');
            // The store says nothing is drawn; the pixel check alone could pass before a late draw.
            expect(
                (await catalogState(page))[0].display.imageOverlay,
            ).toBeUndefined();
            await expect(plotButton).toHaveText('Plot');
            await expect
                .poll(() =>
                    canvasRgbCount(page, '#catalog-canvas', [0, 163, 150]),
                )
                .toBe(0);

            await expectSameScreen(page, info, screen);
            const none = await save(page, database, 'none-axes');
            Object.assign(none.catalogs[0].displayConfig, {
                xAxis: 'None',
                yAxis: 'None',
            });
            await openWorkspace(page, 'none-axes');
            expect((await catalogState(page))[0].display).toMatchObject({
                xAxis: 'None',
                yAxis: 'None',
            });
            await evidence(page, info, 'overlay-axes');
        });

        test('Maps the overlay size to a column the table hides and asks for it on restore', async ({
            page,
        }, info) => {
            await importCatalog(page);
            await catalog(page).getByTestId('catalog-size-button').click();
            await choose(
                page,
                page.getByTestId('catalog-settings-major-size-column-dropdown'),
                'Size',
            );
            await closeCatalogSettings(page);
            await page
                .getByTestId('catalog-header-table-switch-4')
                .locator('xpath=..')
                .click();
            await expect
                .poll(
                    async () =>
                        (await catalogState(page))[0].table.displayedColumns,
                )
                .not.toContain('Size');
            // The columns do not fill the table any more, so empty cells with lines follow them.
            await expect(
                catalog(page)
                    .locator('.catalog-overlay-data-container')
                    .locator('.bp6-table-cell-row-0.bp6-table-cell-ghost')
                    .first(),
            ).toBeAttached();
            await plotOverlay(page);
            const sizeMap = () =>
                page.evaluate(() => {
                    const store = (window as any).app.catalogStore;
                    return Array.from(
                        store.getCatalogDisplayStore(
                            store.activeCatalogFiles[0],
                        ).sizeMapData,
                    );
                });
            await expect.poll(sizeMap).toEqual([4, 6, 8, 10, 12]);
            // Clicking the switch scrolled the column table a little. A workspace does not keep where
            // a table is scrolled, so scroll it back to the top before the screenshot.
            await catalog(page)
                .locator(
                    '.catalog-overlay-column-header-container .bp6-table-quadrant-scroll-container',
                )
                .first()
                .evaluate((element) => (element.scrollTop = 0));
            const screen = await settledScreen(page);
            const workspace = await save(page, database);
            expect(
                workspace.catalogs[0].tableConfig.displayedColumns,
            ).not.toContain('Size');
            await openWorkspace(page);
            await expect.poll(sizeMap).toEqual([4, 6, 8, 10, 12]);
            expect(
                (await catalogState(page))[0].table.displayedColumns,
            ).not.toContain('Size');
            await expectSameScreen(page, info, screen);
            await evidence(page, info, 'hidden-mapped-column');
        });

        test('Loads an online query onto the image that was in front when it was sent', async ({
            page,
        }, info) => {
            let release!: () => void;
            let queried = false;
            const pending = new Promise<void>((resolve) => {
                release = resolve;
            });
            await page.route('**/sim-tap/sync?**', async (route) => {
                queried = true;
                await pending;
                await route.fulfill({
                    json: simbadResponse(),
                    headers: { 'access-control-allow-origin': '*' },
                });
            });
            // A table widget already exists, showing a catalog on the other image.
            await load(page, 'catalog-image-shifted.fits', true, catalogFolder);
            await importCatalog(page, 'catalog-pixel.vot');
            const pixel = (await catalogFileId(page, 'catalog-pixel.vot'))!;
            await activate(page, 'catalog-image.fits');
            const before = await widgetState(page);
            await new PlaywrightDevPage(page).selectMenuItem(
                'View',
                'Online Data Query',
            );
            await page
                .getByRole('dialog', { name: 'Online Data Query' })
                .getByRole('button', { name: 'Query', exact: true })
                .click();
            await expect.poll(() => queried).toBe(true);
            // The query dialog blocks the UI, so bring the other image to the front through the app API.
            await page.evaluate(() => {
                const app = (window as any).app;
                app.updateActiveImageByFrame(app.frames[1]);
            });
            await expect
                .poll(async () => (await widgetState(page)).tables)
                .toEqual([pixel]);
            const inFront = await widgetState(page);
            release();
            const firstImage = await page.evaluate(
                () => (window as any).app.frames[0].frameInfo.fileId,
            );
            await expect.poll(() => catalogState(page)).toHaveLength(2);
            const queriedCatalog = await page.evaluate(
                (pixel) =>
                    [
                        ...(
                            window as any
                        ).app.catalogStore.catalogImageIds.keys(),
                    ].find((id: number) => id !== pixel),
                pixel,
            );
            expect(
                await page.evaluate(
                    (id) =>
                        (window as any).app.catalogStore.catalogImageIds.get(
                            id,
                        ),
                    queriedCatalog,
                ),
            ).toBe(firstImage);
            // No widget on the image in front moves to it, and no table widget opens for it.
            expect(await widgetState(page)).toEqual(inFront);
            const dialog = page.getByRole('dialog', {
                name: 'Online Data Query',
            });
            if (await dialog.isVisible())
                await dialog
                    .getByRole('button', { name: 'Close' })
                    .first()
                    .click();
            // Bringing its image to the front moves the table to it.
            await activate(page, 'catalog-image.fits');
            await expect
                .poll(async () => (await widgetState(page)).tables)
                .toEqual([queriedCatalog]);
            expect(before.tables).not.toEqual([queriedCatalog]);
            await evidence(page, info, 'query-image');
        });

        for (const source of ['file', 'simbad', 'vizier'] as const) {
            test(`Drops a ${source} catalog whose image closes while it loads`, async ({
                page,
            }, info) => {
                let release = () => {};
                const pending = new Promise<void>((resolve) => {
                    release = resolve;
                });
                let queried = false;
                let answered = false;
                const body = readFileSync(
                    path.join(catalogFolder, 'catalog-sky.vot'),
                    'utf8',
                );
                const headers = { 'access-control-allow-origin': '*' };
                await page.route('**/viz-bin/votable?**', async (route) => {
                    // The table list answers at once; the catalog itself is held.
                    if (!route.request().url().includes('-source=')) {
                        await route.fulfill({
                            contentType: 'text/xml',
                            body,
                            headers,
                        });
                        return;
                    }
                    queried = true;
                    await pending;
                    await route.fulfill({
                        contentType: 'text/xml',
                        body,
                        headers,
                    });
                    answered = true;
                });
                await page.route('**/sim-tap/sync?**', async (route) => {
                    queried = true;
                    await pending;
                    await route.fulfill({ json: simbadResponse(), headers });
                    answered = true;
                });
                await load(
                    page,
                    'catalog-image-shifted.fits',
                    true,
                    catalogFolder,
                );
                await activate(page, 'catalog-image.fits');
                if (source === 'file') {
                    gate.arm(backendEvent.catalog);
                    await page.evaluate(
                        (directory) =>
                            void (window as any).app.appendCatalog(
                                directory,
                                'catalog-sky.vot',
                                50,
                            ),
                        catalogDirectory,
                    );
                    await expect.poll(() => gate.pending).toBeGreaterThan(0);
                } else {
                    await new PlaywrightDevPage(page).selectMenuItem(
                        'View',
                        'Online Data Query',
                    );
                    const dialog = page.getByRole('dialog', {
                        name: 'Online Data Query',
                    });
                    if (source === 'vizier') {
                        await choose(
                            page,
                            dialog.getByTestId(
                                'catalog-query-database-select-button',
                            ),
                            'VizieR',
                        );
                        await dialog
                            .getByRole('button', { name: 'Query', exact: true })
                            .click();
                        await dialog
                            .getByPlaceholder('Please select catalog tables')
                            .click();
                        await page
                            .getByRole('menuitem')
                            .filter({ hasText: 'e2e' })
                            .first()
                            .click();
                        await dialog
                            .getByTestId('catalog-query-load-selected-button')
                            .click();
                    } else
                        await dialog
                            .getByRole('button', { name: 'Query', exact: true })
                            .click();
                    await expect.poll(() => queried).toBe(true);
                }
                await page.evaluate(() => {
                    const app = (window as any).app;
                    void app.closeFile(app.frames[0], false);
                });
                await expect
                    .poll(async () => (await getFrames(page)).length)
                    .toBe(1);
                release();
                gate.release();
                if (source === 'file')
                    await expect
                        .poll(() =>
                            page.evaluate(
                                () =>
                                    (window as any).app.catalogStore
                                        .isOpeningCatalog,
                            ),
                        )
                        .toBe(false);
                else {
                    await expect.poll(() => answered).toBe(true);
                    await expect(
                        page.getByTestId('catalog-query-cancel-button'),
                    ).toHaveAttribute('aria-disabled', 'true');
                    await page
                        .getByRole('dialog', { name: 'Online Data Query' })
                        .getByRole('button', { name: 'Close' })
                        .first()
                        .click();
                }
                expect(await catalogState(page)).toEqual([]);
                await save(page, database, 'after-close');
                expect(
                    database.entries.get('after-close').catalogs ?? [],
                ).toEqual([]);
                await evidence(page, info, `${source}-closed-image`);
            });
        }

        test('Moves every table off a closed catalog and a table to the catalog of selected plot points', async ({
            page,
        }, info) => {
            await importCatalog(page);
            await plot(page, 'scatter');
            await importCatalog(page, 'catalog-pixel.vot');
            const sky = (await catalogFileId(page, 'catalog-sky.vot'))!;
            const pixel = (await catalogFileId(page, 'catalog-pixel.vot'))!;
            await page.evaluate((sky) => {
                const app = (window as any).app;
                app.widgetsStore.createFloatingCatalogWidget(sky);
                const bindings = app.catalogStore.widgetBindings;
                for (const id of app.widgetsStore.catalogWidgets.keys())
                    bindings.show(id, sky);
            }, sky);
            expect((await widgetState(page)).tables).toEqual([sky, sky]);
            // Selecting plot points moves a table to the plotted catalog when none shows it.
            await page.evaluate((pixel) => {
                const app = (window as any).app;
                const bindings = app.catalogStore.widgetBindings;
                for (const id of app.widgetsStore.catalogWidgets.keys())
                    bindings.show(id, pixel);
            }, pixel);
            await selectPlotPoint(page);
            await expect
                .poll(async () => (await widgetState(page)).tables)
                .toEqual([sky, pixel]);

            await page.evaluate((sky) => {
                const app = (window as any).app;
                const bindings = app.catalogStore.widgetBindings;
                for (const id of app.widgetsStore.catalogWidgets.keys())
                    bindings.show(id, sky);
            }, sky);
            // The new table widget floats over the first; close the catalog from the one in front.
            await page
                .locator('.catalog-overlay')
                .filter({ has: page.getByTestId('catalog-file-dropdown') })
                .last()
                .getByTestId('catalog-close-button')
                .click();
            await expect
                .poll(async () => (await widgetState(page)).tables)
                .toEqual([pixel, pixel]);

            await evidence(page, info, 'catalog-close-tables');
        });

        test('Keeps a plot off catalogs on other images when its catalog closes', async ({
            page,
        }, info) => {
            await importCatalog(page);
            await plot(page, 'scatter');
            await load(page, 'catalog-image-shifted.fits', true, catalogFolder);
            await importCatalog(page, 'catalog-pixel.vot');
            await activate(page, 'catalog-image.fits');
            await expect
                .poll(async () => (await widgetState(page)).tables)
                .toEqual([await catalogFileId(page, 'catalog-sky.vot')]);
            await catalog(page).getByTestId('catalog-close-button').click();
            await expect.poll(() => catalogState(page)).toHaveLength(1);
            await expect
                .poll(async () =>
                    (await widgetState(page)).plots.map((plot) => plot.catalog),
                )
                .toEqual([undefined]);
            await evidence(page, info, 'catalog-close-fallback');
        });

        test('Saves a layout that names no catalog and ignores plot columns in an older layout', async ({
            page,
        }, info) => {
            await importCatalog(page);
            await plot(page, 'scatter');
            const workspace = await save(page, database);
            const layoutText = JSON.stringify(workspace.layout);
            expect(layoutText).not.toContain('catalog-sky.vot');
            expect(layoutText).not.toContain('settingsTabIdByWorkspaceCatalog');
            const plotSettings: any[] = [];
            JSON.stringify(workspace.layout, (key, value) => {
                if (value?.type === 'component' && value.id === 'catalog-plot')
                    plotSettings.push(value);
                return value;
            });
            expect(plotSettings.length).toBeGreaterThan(0);
            for (const entry of plotSettings) {
                const settings = entry.widgetSettings;
                expect(typeof settings?.widgetId).toBe('string');
                expect(
                    Object.keys(settings).filter(
                        (key) =>
                            ![
                                'widgetId',
                                'plotType',
                                'dragMode',
                                'scatterBorder',
                                'histogramBorder',
                            ].includes(key),
                    ),
                ).toEqual([]);
                Object.assign(settings, {
                    xColumnName: 'Size',
                    yColumnName: 'Flux',
                });
            }
            // Without its catalogWidgets entry the plot has only the older layout's columns to go on.
            for (const [id, widget] of Object.entries(workspace.catalogWidgets))
                if ((widget as any).type === 'catalog-plot')
                    delete workspace.catalogWidgets[id];
            await openWorkspace(page);
            const restored = (await widgetState(page)).plots[0];
            expect(restored).toBeDefined();
            expect([restored.x, restored.y]).not.toEqual(['Size', 'Flux']);
            await evidence(page, info, 'layout-catalog');
        });

        test('Saves only applied filters and shows them in the restored table', async ({
            page,
        }, info) => {
            await importCatalog(page);
            const filter = catalog(page)
                .getByTestId('filterable-table-filter-input-3')
                .first();
            await filter.fill('>=30');
            await catalog(page).getByTestId('catalog-filter-button').click();
            await expect(
                catalog(page).getByTestId('catalog-table-filtering-info'),
            ).toContainText('3 filtered entries');
            // The workspace saves only the applied filter, so take the screenshot before typing another one.
            const screen = await settledScreen(page);
            await filter.fill('>=40');
            const workspace = await save(page, database);
            expect(
                workspace.catalogs[0].tableConfig.columnSettings.Flux.filter,
            ).toBe('>=30');
            await openWorkspace(page);
            await expect(filter).toHaveValue('>=30');
            await expect(
                catalog(page).getByTestId('catalog-table-filtering-info'),
            ).toContainText('3 filtered entries');
            await expectSameScreen(page, info, screen);
            await evidence(page, info, 'applied-filter');
        });
    });

    // Layer 06: a restore applies custom colormap colors and recomputes the cube histogram a saved
    // percentile range came from. The UI is locked while it runs, so mid-restore checks use the app API.
    test.describe('Render settings', () => {
        const renderState = (page: Page) =>
            page.evaluate(() => {
                const config = (window as any).app.activeFrame.renderConfig;
                return {
                    colorMap: config.colorMap,
                    start: config.customColormapHexStart,
                    end: config.customColormapHexEnd,
                    isUsingCubeHistogram: config.isUsingCubeHistogram,
                    progress: config.cubeHistogramProgress,
                    percentile: config.selectedPercentileVal,
                    scaleMin: config.scaleMinVal,
                    scaleMax: config.scaleMaxVal,
                };
            });
        // Pick Per-cube in the render config widget and take a 95% range from the cube histogram.
        async function usePerCube95(page: Page) {
            await page.getByTestId('histogram-mode-dropdown').click();
            await page.getByRole('menuitem', { name: 'Per-cube' }).click();
            // Only images without a precomputed cube histogram warn first.
            await page
                .getByRole('alertdialog')
                .getByRole('button', { name: 'OK' })
                .click({ timeout: 1000 })
                .catch(() => {});
            await expect
                .poll(async () => (await renderState(page)).progress)
                .toBe(1);
            const button = page.getByTestId('clip-button-95');
            if (await button.isVisible()) await button.click();
            else
                await new PlaywrightDevPage(page).fillSnippetInput(
                    'app.activeFrame.renderConfig.setPercentileRank(95);',
                );
            await expect
                .poll(async () => (await renderState(page)).percentile)
                .toBe(95);
        }

        test('Restores both colors of a custom colormap', async ({
            page,
        }, info) => {
            const defaultRgb = await renderedPixelRgb(page, 8, 8);
            // The Color panel picks only the end color; the start keeps its #000000 default.
            await new PlaywrightDevPage(page).fillSnippetInput(
                'const config = app.activeFrame.renderConfig; config.setCustomHexEnd("#00ff00"); config.setColorMap("custom");',
            );
            await expect
                .poll(async () => (await renderState(page)).colorMap)
                .toBe('custom');
            await expect
                .poll(() => renderedPixelRgb(page, 8, 8))
                .not.toEqual(defaultRgb);
            const rgb = await renderedPixelRgb(page, 8, 8);
            const screen = await settledScreen(page);
            const workspace = await save(page, database);
            expect(workspace.files[0].renderConfig).toMatchObject({
                colorMap: 'custom',
                customColormapHexStart: '#000000',
                customColormapHexEnd: '#00ff00',
            });
            await new PlaywrightDevPage(page).fillSnippetInput(
                'const config = app.activeFrame.renderConfig; config.setCustomHexEnd("#ffffff"); config.setColorMap("viridis");',
            );
            await expect
                .poll(() => renderedPixelRgb(page, 8, 8))
                .not.toEqual(rgb);
            await openWorkspace(page);
            expect(await renderState(page)).toMatchObject({
                colorMap: 'custom',
                start: '#000000',
                end: '#00ff00',
            });
            await expect.poll(() => renderedPixelRgb(page, 8, 8)).toEqual(rgb);
            await expectSameScreen(page, info, screen);
            await evidence(page, info, 'custom-colormap');
        });

        test('Recomputes the cube histogram a percentile range came from and shows its progress', async ({
            page,
        }, info) => {
            await load(page, 'HD163296_13CO_2-1_subimage.fits');
            await usePerCube95(page);
            const saved = await renderState(page);
            const screen = await settledScreen(page);
            const workspace = await save(page, database);
            expect(workspace.files[0].renderConfig).toMatchObject({
                useCubeHistogram: true,
            });
            // Hold the results of the analyses so the restore is caught waiting for the cube histogram.
            gate.arm(backendEvent.regionAnalysisData);
            await page.evaluate(() => {
                (window as any).workspaceLoad = (
                    window as any
                ).app.loadWorkspace('roundtrip');
            });
            await expect(
                page.getByText(
                    /^Computing the cube histogram of HD163296_13CO_2-1_subimage\.fits/,
                ),
            ).toBeVisible();
            gate.release();
            expect(
                await page.evaluate(() => (window as any).workspaceLoad),
            ).toBe(true);
            const restored = await renderState(page);
            expect(restored).toMatchObject({
                isUsingCubeHistogram: true,
                progress: 1,
                percentile: 95,
            });
            expect(restored.scaleMin).toBeCloseTo(saved.scaleMin, 6);
            expect(restored.scaleMax).toBeCloseTo(saved.scaleMax, 6);
            expect(await workspaceWarnings(page)).toEqual([]);
            await expectSameScreen(page, info, screen);
            await evidence(page, info, 'cube-histogram');
        });

        test('Recomputes the cube histogram of a background image in its restored Stokes', async ({
            page,
        }, info) => {
            await load(page, 'stokes-varying.fits');
            await new PlaywrightDevPage(page).fillSnippetInput(
                'app.activeFrame.setChannels(0, 1, true);',
            );
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            (window as any).app.activeFrame
                                .requiredPolarizationIndex,
                    ),
                )
                .toBe(1);
            await usePerCube95(page);
            const saved = await renderState(page);
            await load(page, 'cube.fits', true);
            await activate(page, 'cube.fits');
            await save(page, database);
            await openWorkspace(page);
            // Read the Q image while it is still behind the cube, so nothing has asked for its Stokes since.
            const background = () =>
                page.evaluate(() => {
                    const frame = (window as any).app.frames.find(
                        (f: any) => f.filename === 'stokes-varying.fits',
                    );
                    const config = frame.renderConfig;
                    return {
                        stokes: frame.requiredPolarizationIndex,
                        isUsingCubeHistogram: config.isUsingCubeHistogram,
                        progress: config.cubeHistogramProgress,
                        percentile: config.selectedPercentileVal,
                        scaleMin: config.scaleMinVal,
                        scaleMax: config.scaleMaxVal,
                    };
                });
            expect(
                await page.evaluate(
                    () => (window as any).app.activeFrame.filename,
                ),
            ).toBe('cube.fits');
            await expect
                .poll(async () => (await background()).progress)
                .toBe(1);
            const restored = await background();
            expect(restored).toMatchObject({
                stokes: 1,
                isUsingCubeHistogram: true,
                percentile: 95,
            });
            expect(restored.scaleMin).toBeCloseTo(saved.scaleMin, 6);
            expect(restored.scaleMax).toBeCloseTo(saved.scaleMax, 6);
            expect(await workspaceWarnings(page)).toEqual([]);
            await activate(page, 'stokes-varying.fits');
            await evidence(page, info, 'cube-histogram-stokes');
        });

        test('Computes contour levels of a background image from its cube histogram in its restored Stokes', async ({
            page,
        }, info) => {
            const cubeHistogram = () =>
                page.evaluate(() => {
                    const frame = (window as any).app.frames.find(
                        (f: any) => f.filename === 'stokes-varying.fits',
                    );
                    const config = frame.renderConfig;
                    return {
                        stokes: frame.requiredPolarizationIndex,
                        isUsingCubeHistogramContours:
                            config.isUsingCubeHistogramContours,
                        progress: config.cubeHistogramProgress,
                        mean: config.cubeHistogram?.mean,
                        stdDev: config.cubeHistogram?.stdDev,
                    };
                });
            await load(page, 'stokes-varying.fits');
            await new PlaywrightDevPage(page).fillSnippetInput(
                'app.activeFrame.setChannels(0, 1, true);',
            );
            await expect
                .poll(async () => (await cubeHistogram()).stokes)
                .toBe(1);
            await page.getByTestId('contour-dialog-button').click();
            const dialog = page.getByTestId('contour-dialog');
            await dialog.getByRole('button', { name: 'Per-channel' }).click();
            await page.getByRole('menuitem', { name: 'Per-cube' }).click();
            await page
                .getByRole('alertdialog')
                .getByRole('button', { name: 'OK' })
                .click({ timeout: 1000 })
                .catch(() => {});
            await expect
                .poll(async () => (await cubeHistogram()).progress)
                .toBe(1);
            const saved = await cubeHistogram();
            await page
                .getByTestId('contour-dialog-header-close-button')
                .click();
            await load(page, 'cube.fits', true);
            await activate(page, 'cube.fits');
            await save(page, database);
            await openWorkspace(page);
            // Unlock the contour data source from the active image and pick the Q image behind the
            // cube, so nothing has asked for its Stokes since the restore.
            await page.evaluate(() => {
                const app = (window as any).app;
                if (app.isFrameLockedToContour) app.toggleFrameContourLock();
                app.setContourDataSource(
                    app.frames.find(
                        (f: any) => f.filename === 'stokes-varying.fits',
                    ),
                );
            });
            expect(
                await page.evaluate(
                    () => (window as any).app.activeFrame.filename,
                ),
            ).toBe('cube.fits');
            await page.getByTestId('contour-dialog-button').click();
            await expect
                .poll(async () => (await cubeHistogram()).progress)
                .toBe(1);
            const restored = await cubeHistogram();
            expect(restored).toMatchObject({
                stokes: 1,
                isUsingCubeHistogramContours: true,
            });
            expect(restored.mean).toBeCloseTo(saved.mean, 6);
            expect(restored.stdDev).toBeCloseTo(saved.stdDev, 6);
            await evidence(page, info, 'contour-cube-histogram-stokes');
        });

        test('Keeps waiting for a cube histogram past 60 s without progress', async ({
            page,
        }, info) => {
            test.setTimeout(180_000);
            await load(page, 'stokes-varying.fits');
            await usePerCube95(page);
            const saved = await renderState(page);
            await save(page, database);
            // Hold every result of an analysis for longer than 60 s. The restore has no time limit, so it
            // still waits for the cube histogram and does not give up on it.
            gate.arm(backendEvent.regionAnalysisData);
            await page.evaluate(() => {
                (window as any).workspaceLoadDone = false;
                (window as any).workspaceLoad = (window as any).app
                    .loadWorkspace('roundtrip')
                    .finally(() => {
                        (window as any).workspaceLoadDone = true;
                    });
            });
            const progress = page.getByText(
                'Computing the cube histogram of stokes-varying.fits',
            );
            await expect(progress).toBeVisible();
            await page.waitForTimeout(65_000);
            await expect(progress).toBeVisible();
            expect(
                await page.evaluate(() => (window as any).workspaceLoadDone),
            ).toBe(false);
            gate.release();
            expect(
                await page.evaluate(() => (window as any).workspaceLoad),
            ).toBe(true);
            const restored = await renderState(page);
            expect(restored).toMatchObject({
                isUsingCubeHistogram: true,
                progress: 1,
                percentile: 95,
            });
            expect(restored.scaleMin).toBeCloseTo(saved.scaleMin, 6);
            expect(restored.scaleMax).toBeCloseTo(saved.scaleMax, 6);
            expect(await workspaceWarnings(page)).toEqual([]);
            await evidence(page, info, 'cube-histogram-no-time-limit');
        });

        test('Keeps the saved range as a custom one when the user skips the cube histogram', async ({
            page,
        }, info) => {
            await load(page, 'stokes-varying.fits');
            await usePerCube95(page);
            const saved = await renderState(page);
            await save(page, database);
            // Hold the results of the analyses so the restore waits on the cube histogram until it is skipped.
            gate.arm(backendEvent.regionAnalysisData);
            await page.evaluate(() => {
                (window as any).workspaceLoad = (
                    window as any
                ).app.loadWorkspace('roundtrip');
            });
            const progress = page
                .getByTestId('workspace-restore-step')
                .getByText(
                    'Computing the cube histogram of stokes-varying.fits',
                );
            await expect(progress).toBeVisible();
            await page.getByRole('button', { name: 'Skip' }).click();
            expect(
                await page.evaluate(() => (window as any).workspaceLoad),
            ).toBe(true);
            await expect(progress).toBeHidden();
            gate.release();
            const restored = await renderState(page);
            expect(restored).toMatchObject({
                isUsingCubeHistogram: false,
                percentile: -1,
            });
            await expect(
                page.getByTestId('histogram-mode-dropdown'),
            ).toContainText('Per-channel');
            expect(restored.scaleMin).toBeCloseTo(saved.scaleMin, 6);
            expect(restored.scaleMax).toBeCloseTo(saved.scaleMax, 6);
            expect(await workspaceWarnings(page)).toEqual([
                'Skipped computing the cube histogram of stokes-varying.fits; its percentile range is kept as a custom range; select Per-cube to compute it again',
            ]);
            // The image is in the session with a custom range, so the report lists it as changed.
            const changed = page.getByTestId(
                'workspace-restore-report-changed',
            );
            await expect(changed).toContainText('Restored with changes');
            await expect(changed.locator('li')).toHaveText([
                /^Skipped computing the cube histogram of stokes-varying\.fits/,
            ]);
            await expect(
                page.getByTestId('workspace-restore-report-left-out'),
            ).toHaveCount(0);
            await summaryWarning(page, 'roundtrip');
            await evidence(page, info, 'cube-histogram-skip');
        });

        test('Cancels the restore while it waits for a cube histogram, and leaves the session empty', async ({
            page,
        }, info) => {
            await load(page, 'stokes-varying.fits');
            await usePerCube95(page);
            await save(page, database);
            // Hold the results of the analyses so the restore waits on the cube histogram until it is cancelled.
            gate.arm(backendEvent.regionAnalysisData);
            await page.evaluate(() => {
                (window as any).workspaceLoad = (
                    window as any
                ).app.loadWorkspace('roundtrip');
            });
            const dialog = page.locator('.workspace-restore-dialog');
            await expect(dialog).toContainText('Opening workspace "roundtrip"');
            await expect(
                dialog.getByTestId('workspace-restore-stage'),
            ).toHaveText('Finishing the images');
            await expect(
                dialog.getByTestId('workspace-restore-step'),
            ).toContainText(
                'Computing the cube histogram of stokes-varying.fits',
            );
            await dialog.getByTestId('workspace-restore-cancel-button').click();
            expect(
                await page.evaluate(() => (window as any).workspaceLoad),
            ).toBe(false);
            await expect(dialog).toBeHidden();
            await expect(
                page.getByText('Cancelled opening workspace "roundtrip"'),
            ).toBeVisible();
            gate.release();
            await expect
                .poll(() =>
                    page.evaluate(() => (window as any).app.frames.length),
                )
                .toBe(0);
            expect(
                await page.evaluate(
                    () => (window as any).app.isLoadingWorkspace,
                ),
            ).toBe(false);
            expect(await workspaceWarnings(page)).toEqual([]);
            await expect(
                page.locator('.workspace-restore-report-dialog'),
            ).toBeHidden();
            // The session is empty, so attach a screenshot of the whole page instead of the image view.
            await info.attach('restore-cancel', {
                body: await page.screenshot(),
                contentType: 'image/png',
            });
        });
    });

    // Layer 08: profile and analysis widgets keep the image, region, Stokes, zoom and settings they
    // showed, in the workspace's plotWidgets table keyed by a stable widgetId.
    test.describe('Profile and analysis widgets', () => {
        // Look a widget store up by its stable widgetId: docked component IDs change when a layout is applied.
        const widget = <T>(
            page: Page,
            map: string,
            widgetId: string,
            read: (store: any) => T,
        ) =>
            page.evaluate(
                ({ map, widgetId, read }) => {
                    const store = [
                        ...(window as any).app.widgetsStore[map].values(),
                    ].find((candidate: any) => candidate.widgetId === widgetId);
                    return store
                        ? new Function('w', `return (${read})(w)`)(store)
                        : undefined;
                },
                { map, widgetId, read: read.toString() },
            ) as Promise<T>;
        // Add named regions to an image, delete the first so that the IDs have a gap, and return the
        // ID of each region.
        async function addRegions(
            page: Page,
            frameIndex: number,
            regions: {
                type: number;
                points: { x: number; y: number }[];
                name: string;
            }[],
        ) {
            await page.evaluate(
                async ({ frameIndex, regions }) => {
                    const regionSet = (window as any).app.frames[frameIndex]
                        .regionSet;
                    const added = [];
                    for (const region of regions)
                        added.push(
                            await regionSet.addRegionAsync(
                                region.type,
                                region.points,
                                0,
                                region.name,
                            ),
                        );
                    regionSet.deleteRegion(added[0]);
                },
                { frameIndex, regions },
            );
            return page.evaluate(
                (frameIndex) =>
                    Object.fromEntries(
                        (window as any).app.frames[frameIndex].regionSet.regions
                            .filter((region: any) => region.name)
                            .map((region: any) => [
                                region.name,
                                region.regionId,
                            ]),
                    ),
                frameIndex,
            ) as Promise<Record<string, number>>;
        }
        const rectangle = (name: string, x: number) => ({
            type: 3,
            points: [
                { x, y: 8 },
                { x: 4, y: 4 },
            ],
            name,
        });

        test('Keeps stats, histogram and spatial profiler on a background image, regions after a deleted one and their own Stokes', async ({
            page,
        }, info) => {
            await load(page, 'stokes-varying.fits', true);
            const saved = await addRegions(page, 1, [
                rectangle('A', 4),
                rectangle('B', 8),
                rectangle('C', 12),
                {
                    type: 1,
                    points: [
                        { x: 2, y: 2 },
                        { x: 13, y: 13 },
                    ],
                    name: 'L',
                },
            ]);
            expect(Object.keys(saved).sort()).toEqual(['B', 'C', 'L']);
            await page.evaluate(() =>
                (window as any).app.widgetsStore.createFloatingWidgetOfType(
                    'stats',
                ),
            );
            const stats = page.getByTestId('stats-0-content');
            await stats
                .getByTestId('image-dropdown')
                .selectOption({ label: '1: stokes-varying.fits' });
            await stats
                .getByTestId('region-dropdown')
                .selectOption({ label: 'C' });
            await stats.getByTestId('polarization-dropdown').selectOption('Qz');
            await page.evaluate(() =>
                (window as any).app.widgetsStore.createFloatingWidgetOfType(
                    'histogram',
                ),
            );
            const histogram = page.getByTestId('histogram-0-content');
            await histogram
                .getByTestId('image-dropdown')
                .selectOption({ label: '1: stokes-varying.fits' });
            await histogram
                .getByTestId('region-dropdown')
                .selectOption({ label: 'B' });
            await histogram
                .getByTestId('polarization-dropdown')
                .selectOption('Uz');
            const spatialId = (await page.evaluate(
                () =>
                    [
                        ...(
                            window as any
                        ).app.widgetsStore.spatialProfileWidgets.values(),
                    ].find((store: any) => store.coordinate === 'x').widgetId,
            )) as string;
            const spatial = page.locator('.spatial-profiler-widget').first();
            await spatial
                .getByTestId('image-dropdown')
                .selectOption({ label: '1: stokes-varying.fits' });
            await spatial
                .getByTestId('region-dropdown')
                .selectOption({ label: 'L' });
            await spatial
                .getByTestId('polarization-dropdown')
                .selectOption('U');
            await activate(page, 'catalog-image.fits');
            // Author the line width, histogram bounds and bins, and the zooms last: a binding or
            // Stokes change clears a zoom.
            await page.evaluate(
                async ({ spatialId }) => {
                    const app = (window as any).app;
                    const line = app.frames[1].regionSet.regions.find(
                        (region: any) => region.name === 'L',
                    );
                    line.setLineRegionSampleWidth(7);
                    const histogram =
                        app.widgetsStore.histogramWidgets.get('histogram-0');
                    const spatial = [
                        ...app.widgetsStore.spatialProfileWidgets.values(),
                    ].find((store: any) => store.widgetId === spatialId);
                    const settled = () =>
                        histogram.linePlotInitXYBoundaries?.maxXVal >
                            histogram.linePlotInitXYBoundaries?.minXVal &&
                        spatial.linePlotInitXYBoundaries?.maxXVal >
                            spatial.linePlotInitXYBoundaries?.minXVal;
                    for (let i = 0; i < 100 && !settled(); i++)
                        await new Promise((resolve) =>
                            setTimeout(resolve, 100),
                        );
                    histogram.setAutoBounds(false);
                    histogram.setMinPix(histogram.currentMinPix + 0.1);
                    histogram.setAutoBins(false);
                    histogram.setNumBins(12);
                    for (const store of [histogram, spatial]) {
                        const { minXVal, maxXVal } =
                            store.linePlotInitXYBoundaries;
                        const quarter = (maxXVal - minXVal) / 4;
                        store.setXBounds(minXVal + quarter, maxXVal - quarter);
                    }
                },
                { spatialId },
            );
            const before = {
                histogram: await widget(
                    page,
                    'histogramWidgets',
                    'histogram-0',
                    (w) => ({
                        minX: w.minX,
                        maxX: w.maxX,
                        minPix: w.currentMinPix,
                        maxPix: w.currentMaxPix,
                        bins: w.currentNumBins,
                    }),
                ),
                spatial: await widget(
                    page,
                    'spatialProfileWidgets',
                    spatialId,
                    (w) => ({
                        minX: w.minX,
                        maxX: w.maxX,
                    }),
                ),
            };
            expect(before.histogram.minX).toBeDefined();
            expect(before.spatial.minX).toBeDefined();

            const screen = await settledScreen(page);
            const ws = await save(page, database);
            const sv = ws.files.find(
                (file: any) => file.source.filename === 'stokes-varying.fits',
            );
            expect(ws.plotWidgets['stats-0']).toMatchObject({
                type: 'stats',
                imageId: sv.id,
                regions: [{ imageId: sv.id, regionId: saved.C }],
                coordinate: 'Qz',
            });
            expect(ws.plotWidgets['histogram-0']).toMatchObject({
                type: 'histogram',
                imageId: sv.id,
                regions: [{ imageId: sv.id, regionId: saved.B }],
                coordinate: 'Uz',
                minX: before.histogram.minX,
                maxX: before.histogram.maxX,
            });
            expect(ws.plotWidgets['histogram-0'].pixelBounds).toBeDefined();
            expect(ws.plotWidgets[spatialId]).toMatchObject({
                type: 'spatial-profiler',
                stokes: 'U',
                regions: [{ imageId: sv.id, regionId: saved.L }],
            });
            expect(
                sv.regionsSet.regions.find((region: any) => region.name === 'L')
                    .lineRegionSampleWidth,
            ).toBe(7);

            // Point each widget elsewhere, so the restored widgets can only show the saved bindings
            // if they show the stores the layout restored rather than the ones they were mounted with.
            await stats.getByTestId('polarization-dropdown').selectOption('Iz');
            await stats
                .getByTestId('region-dropdown')
                .selectOption({ label: 'B' });
            await histogram
                .getByTestId('polarization-dropdown')
                .selectOption('Vz');
            await spatial
                .getByTestId('polarization-dropdown')
                .selectOption('Q');
            expect(
                await widget(page, 'statsWidgets', 'stats-0', (w) => [
                    w.effectiveRegion?.name,
                    w.coordinate,
                ]),
            ).toEqual(['B', 'Iz']);

            expect(
                await page.evaluate(() =>
                    (window as any).app.loadWorkspace('roundtrip'),
                ),
            ).toBe(true);

            expect(
                await widget(page, 'statsWidgets', 'stats-0', (w) => [
                    w.effectiveFrame?.filename,
                    w.effectiveRegion?.name,
                    w.coordinate,
                ]),
            ).toEqual(['stokes-varying.fits', 'C', 'Qz']);
            const selected = (content: Locator, testId: string) =>
                content.getByTestId(testId).locator('option:checked');
            await expect(
                stats.getByTestId('polarization-dropdown'),
            ).toHaveValue('Qz');
            await expect(selected(stats, 'image-dropdown')).toHaveText(
                '1: stokes-varying.fits',
            );
            await expect(selected(stats, 'region-dropdown')).toHaveText('C');
            await expect(selected(histogram, 'image-dropdown')).toHaveText(
                '1: stokes-varying.fits',
            );
            await expect(selected(histogram, 'region-dropdown')).toHaveText(
                'B',
            );
            // Each widget shows the store the layout restored, not the one it was mounted with.
            await expect(
                page
                    .getByTestId('histogram-0-content')
                    .getByTestId('polarization-dropdown'),
            ).toHaveValue('Uz');
            await expect(
                page
                    .locator('.spatial-profiler-widget')
                    .first()
                    .getByTestId('polarization-dropdown'),
            ).toHaveValue('U');
            await expect(
                selected(
                    page.locator('.spatial-profiler-widget').first(),
                    'region-dropdown',
                ),
            ).toHaveText('L');
            expect(
                await widget(page, 'histogramWidgets', 'histogram-0', (w) => [
                    w.effectiveFrame?.filename,
                    w.effectiveRegion?.name,
                    w.coordinate,
                    w.isCurrentAutoBounds,
                    w.isCurrentAutoBins,
                    w.currentNumBins,
                ]),
            ).toEqual(['stokes-varying.fits', 'B', 'Uz', false, false, 12]);
            expect(
                await widget(page, 'spatialProfileWidgets', spatialId, (w) => [
                    w.effectiveFrame?.filename,
                    w.effectiveRegion?.name,
                    w.effectiveRegion?.lineRegionSampleWidth,
                    w.selectedStokes,
                ]),
            ).toEqual(['stokes-varying.fits', 'L', 7, 'U']);
            // The zooms and pixel bounds survive the first data the widgets receive.
            await expect
                .poll(() =>
                    widget(page, 'histogramWidgets', 'histogram-0', (w) => ({
                        minX: w.minX,
                        maxX: w.maxX,
                        minPix: w.currentMinPix,
                        maxPix: w.currentMaxPix,
                        bins: w.currentNumBins,
                    })),
                )
                .toEqual(before.histogram);
            await expect
                .poll(() =>
                    widget(page, 'spatialProfileWidgets', spatialId, (w) =>
                        w.linePlotInitXYBoundaries?.maxXVal >
                        w.linePlotInitXYBoundaries?.minXVal
                            ? { minX: w.minX, maxX: w.maxX }
                            : undefined,
                    ),
                )
                .toEqual(before.spatial);
            expect(
                await page.evaluate(
                    () => (window as any).app.activeFrame.filename,
                ),
            ).toBe('catalog-image.fits');
            expect(await workspaceWarnings(page)).toEqual([]);
            await expectSameScreen(page, info, screen);
            const resaved = await save(page, database, 'resaved');
            const resavedImage = resaved.files.find(
                (file: any) => file.source.filename === 'stokes-varying.fits',
            );
            expect(resaved.plotWidgets['stats-0'].regions[0].regionId).toBe(
                resavedImage.regionsSet.regions.find(
                    (region: any) => region.name === 'C',
                ).id,
            );
            expect(resaved.plotWidgets['histogram-0'].pixelBounds).toEqual(
                ws.plotWidgets['histogram-0'].pixelBounds,
            );
            await evidence(page, info, 'plot-widget-bindings');
        });

        test('Restores spectral profiler profiles, colours, rest frame, settings and zoom through regions after a deleted one', async ({
            page,
        }, info) => {
            await load(page, 'HD163296_13CO_2-1_subimage.fits', true);
            const saved = await addRegions(page, 1, [
                rectangle('A', 20),
                rectangle('B', 30),
                rectangle('C', 40),
            ]);
            await page.evaluate(() =>
                (window as any).app.widgetsStore.createFloatingWidgetOfType(
                    'spectral-profiler',
                ),
            );
            // Author through the app API: the profiler's dropdowns are popovers that overlap the
            // other floating widgets. The zoom goes last, as region and coordinate changes clear it.
            const before = await page.evaluate(
                async ({ saved }) => {
                    const app = (window as any).app;
                    const frame = app.frames[1];
                    const w = app.widgetsStore.spectralProfileWidgets.get(
                        'spectral-profiler-0',
                    );
                    const selection = w.profileSelectionStore;
                    // A new profiler resets its single region to the active one, so pick the
                    // regions in the Region category and drop anything else it holds.
                    selection.setActiveProfileCategory('Region');
                    selection.selectRegionMultiMode(saved.B);
                    selection.selectRegionMultiMode(saved.C);
                    for (const id of [...selection.selectedRegionIds])
                        if (id !== saved.B && id !== saved.C)
                            selection.removeSelectedRegionMultiMode(id);
                    selection.selectStatSingleMode(5); // RMS
                    frame.setSpectralCoordinate('Radio velocity (km/s)');
                    frame.setSpectralSystem('LSRD');
                    frame.setIntensityUnit('MJy/sr');
                    w.setSecondaryAxisCursorInfoVisible(true);
                    w.setXAxisRestFrameEnabled(true);
                    w.setRestFrameRedshift(0.001);
                    w.smoothingStore.setType('Boxcar');
                    w.setSettingsTabId(2); // Smoothing
                    w.setProfileColor(saved.C, '#ff0000');
                    const settled = () =>
                        w.linePlotInitXYBoundaries.maxXVal >
                        w.linePlotInitXYBoundaries.minXVal;
                    for (let i = 0; i < 150 && !settled(); i++)
                        await new Promise((resolve) =>
                            setTimeout(resolve, 100),
                        );
                    const { minXVal, maxXVal, minYVal, maxYVal } =
                        w.linePlotInitXYBoundaries;
                    w.setXBounds(
                        minXVal + (maxXVal - minXVal) / 4,
                        maxXVal - (maxXVal - minXVal) / 4,
                    );
                    w.setYBounds(
                        minYVal + (maxYVal - minYVal) / 4,
                        maxYVal - (maxYVal - minYVal) / 4,
                    );
                    return {
                        minX: w.minX,
                        maxX: w.maxX,
                        minY: w.minY,
                        maxY: w.maxY,
                    };
                },
                { saved },
            );
            expect(before.maxX).toBeGreaterThan(before.minX);

            const screen = await settledScreen(page);
            const ws = await save(page, database);
            expect(ws.files[1]).toMatchObject({
                spectralCoordinate: 'Radio velocity (km/s)',
                spectralSystem: 'LSRD',
                intensityUnit: 'MJy/sr',
            });
            const savedProfiler = ws.plotWidgets['spectral-profiler-0'];
            expect(savedProfiler).toMatchObject({
                type: 'spectral-profiler',
                profileCategory: 'Region',
                regionIds: [saved.B, saved.C],
                restFrameRedshift: 0.001,
                xAxisRestFrameEnabled: true,
                ...before,
            });
            expect(savedProfiler.profileColors).toContainEqual(
                expect.objectContaining({ key: saved.C, color: '#ff0000' }),
            );
            const layoutText = JSON.stringify(ws.layout);
            expect(layoutText).not.toMatch(/minXVal|maxXVal|minYVal|maxYVal/);
            expect(layoutText).not.toMatch(
                /restFrameRedshift|xAxisRestFrameEnabled/,
            );
            const entries: any[] = [];
            JSON.stringify(ws.layout, (key, value) => {
                if (
                    value?.type === 'component' &&
                    value.id === 'spectral-profiler'
                )
                    entries.push(value);
                return value;
            });
            expect(entries[0].widgetSettings).toMatchObject({
                widgetId: 'spectral-profiler-0',
                secondaryAxisCursorInfoVisible: true,
                settingsTabId: 2,
                smoothing: expect.objectContaining({ type: 'Boxcar' }),
            });

            await openWorkspace(page);
            const restored = await widget(
                page,
                'spectralProfileWidgets',
                'spectral-profiler-0',
                (w) => {
                    const regions = (window as any).app.frames[1].regionSet
                        .regions;
                    const nameOf = (id: number) =>
                        regions.find((region: any) => region.regionId === id)
                            ?.name;
                    const idOf = (name: string) =>
                        regions.find((region: any) => region.name === name)
                            ?.regionId;
                    return {
                        category: w.profileSelectionStore.activeProfileCategory,
                        regions:
                            w.profileSelectionStore.selectedRegionIds.map(
                                nameOf,
                            ),
                        stats: [...w.profileSelectionStore.selectedStatsTypes],
                        color: w.lineColorMap.get(idOf('C')),
                        redshift: w.restFrameRedshift,
                        isXAxisRestFrameEnabled: w.isXAxisRestFrameEnabled,
                        isSecondaryAxisCursorInfoVisible:
                            w.isSecondaryAxisCursorInfoVisible,
                        smoothing: w.smoothingStore.type,
                        settingsTabId: w.settingsTabId,
                        cId: idOf('C'),
                    };
                },
            );
            expect(restored).toEqual({
                category: 'Region',
                regions: ['B', 'C'],
                stats: [5],
                color: '#ff0000',
                redshift: 0.001,
                isXAxisRestFrameEnabled: true,
                isSecondaryAxisCursorInfoVisible: true,
                smoothing: 'Boxcar',
                settingsTabId: 2,
                cId: expect.any(Number),
            });
            // A restored region keeps its saved ID, so that its name stays the same.
            expect(restored.cId).toBe(saved.C);
            expect(
                await page.evaluate(() => {
                    const frame = (window as any).app.frames[1];
                    return [
                        frame.spectralCoordinate,
                        frame.spectralSystem,
                        frame.intensityUnit,
                    ];
                }),
            ).toEqual(['Radio velocity (km/s)', 'LSRD', 'MJy/sr']);
            // The zoom survives the profiles that arrive after the restore.
            await expect
                .poll(
                    () =>
                        widget(
                            page,
                            'spectralProfileWidgets',
                            'spectral-profiler-0',
                            (w) =>
                                w.linePlotInitXYBoundaries.maxXVal >
                                w.linePlotInitXYBoundaries.minXVal
                                    ? {
                                          minX: w.minX,
                                          maxX: w.maxX,
                                          minY: w.minY,
                                          maxY: w.maxY,
                                      }
                                    : undefined,
                        ),
                    { timeout: 20_000 },
                )
                .toEqual(before);
            expect(await workspaceWarnings(page)).toEqual([]);
            await expectSameScreen(page, info, screen);
            await evidence(page, info, 'spectral-profiler');
        });

        // Author the fitting and moment settings of a spectral profiler on HD163296 in radio
        // velocity, for the profile of region B, with the moments made from region B. Region A is deleted, so the IDs have a gap.
        // The spectral coordinate goes first, as a change of it resets the fitting. Fit the
        // profile when it has arrived, so that the workspace saves a fit result.
        async function authorFittingAndMoments(page: Page) {
            await load(page, 'HD163296_13CO_2-1_subimage.fits', true);
            const saved = await addRegions(page, 1, [
                rectangle('A', 20),
                rectangle('B', 30),
            ]);
            await page.evaluate(
                ({ saved }) => {
                    const app = (window as any).app;
                    app.widgetsStore.createFloatingWidgetOfType(
                        'spectral-profiler',
                    );
                    const frame = app.frames[1];
                    frame.setSpectralCoordinate('Radio velocity (km/s)');
                    const w = app.widgetsStore.spectralProfileWidgets.get(
                        'spectral-profiler-0',
                    );
                    // Fit the profile of region B, which the restore numbers again.
                    w.setRegionId(-1, saved.B);
                    const fitting = w.fittingStore;
                    fitting.setFunction(1); // Lorentzian
                    fitting.setContinuum(1); // 1st order
                    fitting.setYIntercept(0.01);
                    fitting.setSlope(0.002);
                    fitting.setLockedSlope(true);
                    fitting.setComponents(2);
                    fitting.components[0].setCenter(5.5);
                    fitting.components[0].setAmp(0.3);
                    fitting.components[0].setFwhm(1.2);
                    fitting.components[0].setLockedCenter(true);
                    fitting.components[1].setCenter(6.5);
                    fitting.components[1].setAmp(0.2);
                    fitting.components[1].setFwhm(0.8);
                    fitting.components[1].setLockedFwhm(true);
                    fitting.setIsAutoDetectWithCont(true);
                    fitting.setEnableResidual(false);
                    w.selectMoment(9); // MAX_OF_THE_SPECTRUM
                    w.deselectMoment(1); // INTEGRATED_OF_THE_SPECTRUM
                    w.selectMomentRegion(saved.B);
                    w.setMomentMask(1); // Include
                    w.setSelectedChannelRange(4, 8);
                    w.setSelectedMaskRange(0.05, 0.5);
                },
                { saved },
            );
            await page.waitForFunction(
                () =>
                    (window as any).app.widgetsStore.spectralProfileWidgets.get(
                        'spectral-profiler-0',
                    ).isFittingProfileComplete,
            );
            await page.evaluate(() =>
                (window as any).app.widgetsStore.spectralProfileWidgets
                    .get('spectral-profiler-0')
                    .fittingStore.fitData(),
            );
            return saved;
        }

        /** Returns the fit result of the spectral profiler: the fitted values, the log and the residual. */
        const fitResult = (page: Page) =>
            widget(
                page,
                'spectralProfileWidgets',
                'spectral-profiler-0',
                (w) => {
                    const fitting = w.fittingStore;
                    return {
                        hasResult: fitting.hasResult,
                        values: [
                            fitting.resultYIntercept,
                            fitting.resultYInterceptError,
                            fitting.resultSlope,
                            ...fitting.components.flatMap((c: any) => [
                                c.resultCenter,
                                c.resultCenterError,
                                c.resultAmp,
                                c.resultAmpError,
                                c.resultFwhm,
                                c.resultFwhmError,
                                c.resultIntegral,
                                c.resultIntegralError,
                            ]),
                        ],
                        log: fitting.resultLog,
                        residual: Array.from(
                            fitting.resultResidual as ArrayLike<number>,
                        ),
                    };
                },
            );

        const fittingAndMoments = (page: Page) =>
            widget(
                page,
                'spectralProfileWidgets',
                'spectral-profiler-0',
                (w) => {
                    const fitting = w.fittingStore;
                    const regions = (window as any).app.frames[1].regionSet
                        .regions;
                    return {
                        function: fitting.function,
                        continuum: fitting.continuum,
                        yIntercept: fitting.yIntercept,
                        slope: fitting.slope,
                        isLockedSlope: fitting.isLockedSlope,
                        components: fitting.components.map((c: any) => [
                            c.center,
                            c.amp,
                            c.fwhm,
                            c.isLockedCenter,
                            c.isLockedFwhm,
                        ]),
                        isAutoDetectWithCont: fitting.isAutoDetectWithCont,
                        isResidualEnabled: fitting.isResidualEnabled,
                        moments: [...w.selectedMoments],
                        momentRegion: regions.find(
                            (region: any) =>
                                region.regionId === w.momentRegionId,
                        )?.name,
                        momentRegionId: w.momentRegionId,
                        mask: w.momentMask,
                        channelRange: [...w.channelValueRange],
                        maskRange: [...w.maskRange],
                    };
                },
            );

        test('Keeps the fitting guesses of the profile at a frozen cursor, and the object name and center of the online query dialog', async ({
            page,
        }, info) => {
            await load(page, 'HD163296_13CO_2-1_subimage.fits', true);
            await page.evaluate(() =>
                (window as any).app.widgetsStore.createFloatingWidgetOfType(
                    'spectral-profiler',
                ),
            );
            // Freeze the cursor on the image, away from the middle where a new image puts it.
            const frozenAt = [30, 40];
            await page.evaluate((position) => {
                const app = (window as any).app;
                const frame = app.activeFrame;
                frame.setCursorPosition({ x: position[0], y: position[1] });
                frame.updateCursorRegion({ x: position[0], y: position[1] });
                app.setCursorFrozen(true);
            }, frozenAt);
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            (
                                window as any
                            ).app.widgetsStore.spectralProfileWidgets.get(
                                'spectral-profiler-0',
                            )?.plotData?.data[0]?.length ?? 0,
                    ),
                )
                .toBeGreaterThan(1);
            await page.evaluate(() => {
                const fitting = (
                    window as any
                ).app.widgetsStore.spectralProfileWidgets.get(
                    'spectral-profiler-0',
                ).fittingStore;
                fitting.setFunction(1); // Lorentzian
                fitting.setContinuum(1); // 1st order
                fitting.setYIntercept(0.01);
                fitting.components[0].setCenter(5.5);
                fitting.components[0].setAmp(0.3);
                fitting.components[0].setFwhm(1.2);
            });
            await new PlaywrightDevPage(page).selectMenuItem(
                'View',
                'Online Data Query',
            );
            const dialog = page.getByRole('dialog', {
                name: 'Online Data Query',
            });
            const objectName = dialog.getByTestId(
                'catalog-query-object-name-input',
            );
            const centerX = dialog.getByTestId('catalog-query-center-x-input');
            // Freezing the cursor put the center of the dialog at the cursor.
            const cursorCenter = await centerX.inputValue();
            await save(page, database);
            // Save the dialog with a center away from the cursor and with an object name.
            const edited = database.copy('roundtrip', 'query');
            edited.onlineCatalogQuery = {
                ...edited.onlineCatalogQuery,
                center: { x: '20', y: '30' },
                objectName: 'M17',
            };

            // Follow the mouse again, so that the restore freezes the cursor again.
            await page.evaluate(() =>
                (window as any).app.setCursorFrozen(false),
            );
            await openWorkspace(page, 'query');

            expect(await workspaceWarnings(page)).toEqual([]);
            const fitting = await widget(
                page,
                'spectralProfileWidgets',
                'spectral-profiler-0',
                (w) => ({
                    function: w.fittingStore.function,
                    yIntercept: w.fittingStore.yIntercept,
                    component: [
                        w.fittingStore.components[0].center,
                        w.fittingStore.components[0].amp,
                        w.fittingStore.components[0].fwhm,
                    ],
                }),
            );
            expect(fitting).toEqual({
                function: 1,
                yIntercept: 0.01,
                component: [5.5, 0.3, 1.2],
            });
            expect(
                await page.evaluate(() => {
                    const app = (window as any).app;
                    const position = app.activeFrame.cursorInfo.posImageSpace;
                    return [
                        app.isCursorFrozen,
                        Math.round(position.x),
                        Math.round(position.y),
                    ];
                }),
            ).toEqual([true, ...frozenAt]);
            await expect(objectName).toHaveValue('M17');
            await expect(centerX).not.toHaveValue(cursorCenter);
            await evidence(page, info, 'frozen-cursor-fitting-and-query');
        });

        test('Restores the spectral profiler fitting guesses, fit result and moment settings through a region after a deleted one', async ({
            page,
        }, info) => {
            const saved = await authorFittingAndMoments(page);
            const fitted = await fitResult(page);
            expect(fitted.hasResult).toBe(true);
            expect(fitted.log).not.toBe('');

            const screen = await settledScreen(page);
            const ws = await save(page, database);
            const savedProfiler = ws.plotWidgets['spectral-profiler-0'];
            expect(savedProfiler.fitting).toEqual({
                function: 1,
                continuum: 1,
                yIntercept: 0.01,
                slope: 0.002,
                yInterceptLocked: false,
                slopeLocked: true,
                components: [
                    {
                        center: 5.5,
                        amp: 0.3,
                        fwhm: 1.2,
                        centerLocked: true,
                        ampLocked: false,
                        fwhmLocked: false,
                    },
                    {
                        center: 6.5,
                        amp: 0.2,
                        fwhm: 0.8,
                        centerLocked: false,
                        ampLocked: false,
                        fwhmLocked: true,
                    },
                ],
                autoDetectWithContinuum: true,
                autoDetectWithFitting: false,
                residualVisible: false,
                xUnit: expect.stringMatching(/^Radio velocity \(km\/s\)/),
                yUnit: expect.any(String),
                // Adding the second component selects it, so the settings show it.
                selectedComponent: 1,
                result: {
                    yIntercept: expect.any(Number),
                    yInterceptError: expect.anything(),
                    slope: expect.any(Number),
                    // The slope is locked, so it has no error. JSON cannot write NaN, so it is null.
                    slopeError: null,
                    components: [expect.any(Object), expect.any(Object)],
                    log: fitted.log,
                },
            });
            expect(savedProfiler.moments).toEqual({
                moments: [9],
                regionId: saved.B,
                channelRange: [4, 8],
                channelUnit: savedProfiler.fitting.xUnit,
                mask: 1,
                maskRange: [0.05, 0.5],
                maskUnit: savedProfiler.fitting.yUnit,
            });
            // The residual has one value for each channel. A restore computes it, so it is not saved.
            expect(JSON.stringify(savedProfiler)).not.toMatch(
                /residual"?:\s*\[/i,
            );

            await openWorkspace(page);
            const restored = await fittingAndMoments(page);
            expect(restored).toEqual({
                function: 1,
                continuum: 1,
                yIntercept: 0.01,
                slope: 0.002,
                isLockedSlope: true,
                components: [
                    [5.5, 0.3, 1.2, true, false],
                    [6.5, 0.2, 0.8, false, true],
                ],
                isAutoDetectWithCont: true,
                isResidualEnabled: false,
                moments: [9],
                momentRegion: 'B',
                momentRegionId: expect.any(Number),
                mask: 1,
                channelRange: [4, 8],
                maskRange: [0.05, 0.5],
            });
            // A restored region keeps its saved ID, so that its name stays the same.
            expect(restored.momentRegionId).toBe(saved.B);
            expect(await workspaceWarnings(page)).toEqual([]);

            // The fit result is shown when the whole profile has arrived. The restore computes the
            // residual from the profile, so it is close to the residual of the fit, not equal.
            await expect
                .poll(async () => (await fitResult(page)).hasResult)
                .toBe(true);
            const restoredResult = await fitResult(page);
            const finiteOrNaN = (values: unknown[]) =>
                values.map((value) =>
                    typeof value === 'number' && isFinite(value) ? value : NaN,
                );
            expect(finiteOrNaN(restoredResult.values)).toEqual(
                finiteOrNaN(fitted.values),
            );
            expect(restoredResult.log).toBe(fitted.log);
            expect(restoredResult.residual).toHaveLength(
                fitted.residual.length,
            );
            restoredResult.residual.forEach((value, index) =>
                expect(value).toBeCloseTo(fitted.residual[index], 9),
            );

            await expectSameScreen(page, info, screen);
            // The settings panel shows the guesses of the component that was selected, the second one.
            await page
                .getByTestId('spectral-profiler-0-header-settings-button')
                .click();
            await page.getByRole('tab', { name: 'Fitting' }).click();
            await expect(
                page.getByTestId('profile-fitting-center-input'),
            ).toHaveValue('6.5');
            await evidence(page, info, 'spectral-fitting');
        });

        test('Sets the fitting guesses to 0 and covers the whole axis when the profile comes back in another spectral coordinate, and says so', async ({
            page,
        }, info) => {
            await authorFittingAndMoments(page);
            const ws = await save(page, database);
            // The image comes back in its default spectral coordinate, not in radio velocity.
            ws.files[1].spectralCoordinate = 'Bogus (km/s)';

            await openWorkspace(page);
            await summaryWarning(page, 'roundtrip');
            const warnings = (await workspaceWarnings(page)).join('\n');
            expect(warnings).toMatch(
                /Could not fully restore the widget spectral-profiler-0: the fitting guesses were made in "Radio velocity \(km\/s\)[^"]*" on the x axis .*\. The guesses are 0, and the fit result is not shown/,
            );
            expect(warnings).toMatch(
                /Could not fully restore the widget spectral-profiler-0: the spectral range of its moments was in "Radio velocity \(km\/s\)[^"]*", but the profile now shows "[^"]+"\. The range covers the whole spectral axis/,
            );
            const restored = await fittingAndMoments(page);
            const bounds = await page.evaluate(() => {
                const bounds = (window as any).app.frames[1].channelValueBounds;
                return [bounds.min, bounds.max];
            });
            // The settings that do not depend on units still come back.
            expect(restored).toMatchObject({
                function: 1,
                continuum: 1,
                yIntercept: 0,
                slope: 0,
                isLockedSlope: true,
                components: [
                    [0, 0, 0, true, false],
                    [0, 0, 0, false, true],
                ],
                moments: [9],
                momentRegion: 'B',
                mask: 1,
                channelRange: bounds,
                maskRange: [0.05, 0.5],
            });
            expect((await fitResult(page)).hasResult).toBe(false);
            await evidence(page, info, 'spectral-fitting-other-units');
        });

        test('Restores the Stokes analysis widget settings, colours, binding and every plot range', async ({
            page,
        }, info) => {
            await load(page, 'stokes-varying.fits', true);
            const saved = await addRegions(page, 1, [
                { type: 0, points: [{ x: 4, y: 4 }], name: 'X' },
                { type: 0, points: [{ x: 8, y: 8 }], name: 'P' },
            ]);
            await page.evaluate(() =>
                (window as any).app.widgetsStore.createFloatingWidgetOfType(
                    'stokes',
                ),
            );
            const content = page.getByTestId('stokes-0-content');
            await content
                .getByTestId('image-dropdown')
                .selectOption({ label: '1: stokes-varying.fits' });
            await content
                .getByTestId('region-dropdown')
                .selectOption({ label: 'P' });
            await expect(content.locator('canvas[role="img"]')).toHaveCount(4);
            const state = (w: any) => {
                const ranges: Record<string, number> = {};
                for (const key of [
                    'sharedMinX',
                    'sharedMaxX',
                    'quMinY',
                    'quMaxY',
                    'polIntensityMinY',
                    'polIntensityMaxY',
                    'polAngleMinY',
                    'polAngleMaxY',
                    'quScatterMinX',
                    'quScatterMaxX',
                    'quScatterMinY',
                    'quScatterMaxY',
                    'quScatterEqualXmin',
                    'quScatterEqualXmax',
                    'quScatterEqualYmin',
                    'quScatterEqualYmax',
                ])
                    ranges[key] = w[key];
                return {
                    region: w.effectiveRegion?.name,
                    colorMap: w.colorMap,
                    colorPixel: Array.from(w.colorPixel.color.slice(0, 12)),
                    isInvertedColorMap: w.isInvertedColorMap,
                    isFractionalPolVisible: w.isFractionalPolVisible,
                    shouldShowReferenceAxes: w.shouldShowReferenceAxes,
                    smoothing: w.smoothingStore.type,
                    settingsTabId: w.settingsTabId,
                    ranges,
                };
            };
            // Settings first, ranges last: a region or fractional-polarization change clears the ranges.
            await page.evaluate(() => {
                const w = (
                    window as any
                ).app.widgetsStore.stokesAnalysisWidgets.get('stokes-0');
                w.setFractionalPolVisible(true);
                w.setColormap('viridis');
                w.setInvertedColorMap(true);
                w.setShowReferenceAxes(false);
                w.smoothingStore.setType('Boxcar');
                w.setSettingsTabId(2);
                w.setSharedXBounds(1, 3);
                w.setQULinePlotYBounds(-0.5, 0.5);
                w.setPolIntensityYBounds(0.1, 0.9);
                w.setPolAngleYBounds(-40, 40);
                w.setQUScatterPlotXYBounds(-0.4, 0.4, -0.3, 0.3);
                w.setQUScatterPlotEqualXYBounds(-0.6, 0.6, -0.6, 0.6);
            });
            const before = await widget(
                page,
                'stokesAnalysisWidgets',
                'stokes-0',
                state,
            );
            expect(before.region).toBe('P');
            expect(
                Object.values(before.ranges).every(
                    (value) => typeof value === 'number',
                ),
            ).toBe(true);

            const screen = await settledScreen(page);
            const ws = await save(page, database);
            const sv = ws.files.find(
                (file: any) => file.source.filename === 'stokes-varying.fits',
            );
            expect(ws.plotWidgets['stokes-0']).toMatchObject({
                type: 'stokes',
                imageId: sv.id,
                regions: [{ imageId: sv.id, regionId: saved.P }],
            });
            const entries: any[] = [];
            JSON.stringify(ws.layout, (key, value) => {
                if (value?.type === 'component' && value.id === 'stokes')
                    entries.push(value);
                return value;
            });
            expect(entries[0].widgetSettings).toMatchObject({
                widgetId: 'stokes-0',
                colorMap: 'viridis',
                invertedColorMap: true,
                fractionalPolVisible: true,
                referenceAxesVisible: false,
                settingsTabId: 2,
            });

            await openWorkspace(page);
            // Wait for the plots' first resize, which used to clear the scatter ranges.
            await expect(
                page
                    .getByTestId('stokes-0-content')
                    .locator('canvas[role="img"]'),
            ).toHaveCount(4);
            await expect
                .poll(() =>
                    widget(page, 'stokesAnalysisWidgets', 'stokes-0', state),
                )
                .toEqual(before);
            expect(await workspaceWarnings(page)).toEqual([]);
            await expectSameScreen(page, info, screen);
            await evidence(page, info, 'stokes-analysis');
        });

        test('Falls back to the active image or region, drops the zoom and reports each widget it could not restore', async ({
            page,
        }, info) => {
            await load(page, 'HD163296_13CO_2-1_subimage.fits', true);
            await addRegions(page, 1, [
                rectangle('A', 20),
                rectangle('B', 30),
                rectangle('C', 40),
            ]);
            await page.evaluate(async () => {
                const app = (window as any).app;
                const widgets = app.widgetsStore;
                widgets.createFloatingWidgetOfType('stats');
                widgets.createFloatingWidgetOfType('histogram');
                widgets.createFloatingWidgetOfType('spectral-profiler');
                const frame = app.frames[1];
                const idOf = (name: string) =>
                    frame.regionSet.regions.find(
                        (region: any) => region.name === name,
                    ).regionId;
                const stats = widgets.statsWidgets.get('stats-0');
                stats.setFileId(app.frames[0].frameInfo.fileId);
                const histogram = widgets.histogramWidgets.get('histogram-0');
                histogram.setFileId(frame.frameInfo.fileId);
                histogram.setRegionId(frame.frameInfo.fileId, idOf('B'));
                const spectral = widgets.spectralProfileWidgets.get(
                    'spectral-profiler-0',
                );
                const selection = spectral.profileSelectionStore;
                selection.setActiveProfileCategory('Region');
                selection.selectRegionMultiMode(idOf('B'));
                selection.selectRegionMultiMode(idOf('C'));
                for (const id of [...selection.selectedRegionIds])
                    if (id !== idOf('B') && id !== idOf('C'))
                        selection.removeSelectedRegionMultiMode(id);
                const settled = () =>
                    histogram.linePlotInitXYBoundaries?.maxXVal >
                        histogram.linePlotInitXYBoundaries?.minXVal &&
                    spectral.linePlotInitXYBoundaries.maxXVal >
                        spectral.linePlotInitXYBoundaries.minXVal;
                for (let i = 0; i < 150 && !settled(); i++)
                    await new Promise((resolve) => setTimeout(resolve, 100));
                histogram.setAutoBounds(false);
                histogram.setMinPix(histogram.currentMinPix + 0.001);
                for (const store of [histogram, spectral]) {
                    const { minXVal, maxXVal } = store.linePlotInitXYBoundaries;
                    store.setXBounds(
                        minXVal + (maxXVal - minXVal) / 4,
                        maxXVal - (maxXVal - minXVal) / 4,
                    );
                }
            });
            const ws = await save(page, database);
            expect(ws.plotWidgets['histogram-0'].pixelBounds).toBeDefined();
            expect(ws.plotWidgets['histogram-0'].minX).toBeDefined();
            expect(ws.plotWidgets['spectral-profiler-0'].minX).toBeDefined();
            ws.files[0].source.filename = 'workspace-missing.fits';
            ws.files[1].regionsSet.regions =
                ws.files[1].regionsSet.regions.filter(
                    (region: any) => region.name !== 'B',
                );
            ws.files[1].spectralCoordinate = 'Bogus (km/s)';

            await openWorkspace(page);
            // The report lists the statistics widget under the image that was left out, and the
            // histogram, whose region is gone, with the items that are restored with changes.
            await expect(
                page
                    .getByTestId('workspace-restore-report-left-out')
                    .locator('.widget-group'),
            ).toHaveText([
                /^Widget that showed it now shows the active imageStatistics/,
            ]);
            await expect(
                page
                    .getByTestId('workspace-restore-report-changed')
                    .locator('.widget-group'),
            ).toHaveText([
                /^Widget whose region was not restored, now showing the active regionHistogram/,
            ]);
            await info.attach('restore-report-widgets', {
                body: await page
                    .locator('.workspace-restore-report-dialog')
                    .screenshot(),
                contentType: 'image/png',
            });
            await summaryWarning(page, 'roundtrip');
            const warnings = (await workspaceWarnings(page)).join('\n');
            expect(
                (await workspaceWarnings(page)).filter((message: string) =>
                    message.startsWith('Could not fully restore the widget'),
                ),
            ).toHaveLength(3);
            for (const message of [
                'Could not fully restore the widget stats-0: the image it showed was not restored, so it shows the active image',
                'Could not fully restore the widget histogram-0: the region it showed was not restored, so it shows the active region',
                'Could not fully restore the widget spectral-profiler-0: some of the regions whose profiles it showed were not restored',
                'Could not show HD163296_13CO_2-1_subimage.fits in the spectral coordinate Bogus (km/s)',
            ])
                expect(warnings).toContain(message);
            expect(
                await widget(page, 'statsWidgets', 'stats-0', (w) => [
                    w.fileId,
                    w.effectiveFrame?.filename,
                ]),
            ).toEqual([-1, 'HD163296_13CO_2-1_subimage.fits']);
            expect(
                await widget(page, 'histogramWidgets', 'histogram-0', (w) => [
                    w.effectiveFrame?.filename,
                    w.isCurrentAutoBounds,
                    w.minX,
                ]),
            ).toEqual(['HD163296_13CO_2-1_subimage.fits', true, undefined]);
            expect(
                await widget(
                    page,
                    'spectralProfileWidgets',
                    'spectral-profiler-0',
                    (w) => {
                        const regions = (window as any).app.activeFrame
                            .regionSet.regions;
                        return [
                            w.profileSelectionStore.selectedRegionIds.map(
                                (id: number) =>
                                    regions.find(
                                        (region: any) => region.regionId === id,
                                    )?.name,
                            ),
                            w.minX,
                        ];
                    },
                ),
            ).toEqual([['C'], undefined]);
            expect(
                await page.evaluate(
                    () => (window as any).app.activeFrame.spectralCoordinate,
                ),
            ).toBeTruthy();
            await evidence(page, info, 'plot-widget-fallback');
        });
    });

    // Layer 09: the image view grid is saved with the preferences of the workspace and restored to the session only.
    test.describe('Image view grid', () => {
        let prefs: PreferenceLog;
        test.beforeEach(async ({ page }) => {
            prefs = new PreferenceLog();
            await prefs.install(page);
            await load(page, 'catalog-image-shifted.fits', true, catalogFolder);
            await load(
                page,
                'catalog-angular-size-image.fits',
                true,
                catalogFolder,
            );
            await activate(page, 'catalog-image.fits');
        });
        // Panel ids in order, with each width as a share of the viewer and the number of panel rows.
        const layoutOf = async (page: Page) => {
            const shown = await panels(page);
            return {
                ids: shown.map((panel) => panel.id),
                widths: shown.map((panel) => Math.round(1 / panel.width)),
                rows: new Set(shown.map((panel) => panel.top)).size,
            };
        };
        // The grid that a workspace saved with its preferences. The layout copy keeps only the WCS overlay and the settings tab.
        const gridOf = (workspace: any) => {
            const view = imageViews(workspace.layout)[0];
            expect(view.widgetSettings.wcsOverlay).toBeDefined();
            expect(view.widgetSettings).not.toHaveProperty('panelColumns');
            const p = workspace.preferences;
            return grid(
                p.imageMultiPanelEnabled,
                p.imagePanelMode,
                p.imagePanelColumns,
                p.imagePanelRows,
            );
        };
        const row = (count: number, columns: number) => ({
            ids: ['0-0', '1-0', '2-0'].slice(0, count),
            widths: Array(count).fill(columns),
            rows: 1,
        });

        test('Restores the multi-panel grid a workspace saved without changing the user default', async ({
            page,
        }, info) => {
            expect((await gridState(page)).preference).toEqual(
                grid(false, 'dynamic', 2, 2),
            );
            await expect.poll(() => layoutOf(page)).toEqual(row(1, 1));

            const settings = await openGridSettings(page);
            await settings.toggle.check({ force: true });
            await settings.mode.selectOption('fixed');
            await settings.moreColumns.click();
            await settings.fewerRows.click();
            await expect(settings.columns).toHaveValue('3');
            await expect(settings.rows).toHaveValue('1');
            const fixed = grid(true, 'fixed', 3, 1);
            await expect
                .poll(async () => {
                    const { session, preference } = await gridState(page);
                    return { session, preference };
                })
                .toEqual({ session: fixed, preference: fixed });
            await expect
                .poll(() => prefs.gridWrites())
                .toEqual([
                    { imageMultiPanelEnabled: true },
                    { imagePanelMode: 'fixed' },
                    { imagePanelColumns: 3 },
                    { imagePanelRows: 1 },
                ]);
            await expect.poll(() => layoutOf(page)).toEqual(row(3, 3));
            await closeGridSettings(page);

            const screen = await settledScreen(page);
            const workspace = await save(page, database);
            expect(imageViews(workspace.layout)).toHaveLength(1);
            expect(gridOf(workspace)).toEqual(fixed);

            // Move the default and the session away from what the workspace saved.
            const again = await openGridSettings(page);
            await again.mode.selectOption('dynamic');
            await again.moreRows.click();
            await expect(again.rows).toHaveValue('2');
            await closeGridSettings(page);
            await multiPanelSwitch(page).click();
            await expect(multiPanelSwitch(page)).toHaveAttribute(
                'title',
                'Switch to multi-panel',
            );
            const changed = grid(false, 'dynamic', 3, 2);
            await expect
                .poll(async () => (await gridState(page)).preference)
                .toEqual(changed);
            await expect.poll(() => layoutOf(page)).toEqual(row(1, 1));
            await expect(
                page.getByTestId('image-view-header-next-page-button'),
            ).toBeEnabled();
            await expect.poll(() => prefs.gridWrites().length).toBe(7);
            prefs.clear();

            await openWorkspace(page);
            await expect
                .poll(() => gridState(page))
                .toEqual({
                    session: fixed,
                    shown: { mode: 'fixed', columns: 3, rows: 1 },
                    preference: changed,
                });
            await expect.poll(() => layoutOf(page)).toEqual(row(3, 3));
            await expect(multiPanelSwitch(page)).toHaveAttribute(
                'title',
                'Switch to single panel',
            );
            expect(prefs.gridWrites()).toEqual([]);
            expect(await workspaceWarnings(page)).toEqual([]);
            await expectSameScreen(page, info, screen);
            await evidence(page, info, 'image-grid');

            // A new session opens with the user's default, not the restored grid.
            const stored = await page.evaluate(() =>
                Object.fromEntries(
                    (window as any).app.preferenceStore.preferences,
                ),
            );
            await page.route(
                '**/database/preferences',
                (route) =>
                    route.request().method() === 'GET'
                        ? route.fulfill({
                              json: { success: true, preferences: stored },
                          })
                        : route.fallback(),
                { times: 1 },
            );
            await page.reload();
            await page.waitForFunction(
                () => (window as any).app?.preferenceStore?.isPreferenceReady,
            );
            expect((await gridState(page)).session).toEqual(changed);
            expect(prefs.gridWrites()).toEqual([]);
        });

        test('Falls back to the user default for each grid setting a workspace saved missing or invalid', async ({
            page,
        }, info) => {
            const settings = await openGridSettings(page);
            await settings.toggle.check({ force: true });
            await settings.moreColumns.click();
            await settings.fewerRows.click();
            await expect(settings.rows).toHaveValue('1');
            const preference = grid(true, 'dynamic', 3, 1);
            await expect
                .poll(async () => (await gridState(page)).session)
                .toEqual(preference);
            await closeGridSettings(page);

            await save(page, database, 'base');
            const variant = (name: string, gridPreferences?: object) => {
                const copy = database.copy('base', name);
                const others = Object.fromEntries(
                    Object.entries(copy.preferences).filter(
                        ([key]) =>
                            ![
                                'imageMultiPanelEnabled',
                                'imagePanelMode',
                                'imagePanelColumns',
                                'imagePanelRows',
                            ].includes(key),
                    ),
                );
                if (gridPreferences)
                    copy.preferences = { ...others, ...gridPreferences };
                else delete copy.preferences;
                // copy() returned the stored entry, so the edit above changed it.
            };
            variant('missing', { imagePanelMode: 'fixed' });
            variant('invalid', {
                imageMultiPanelEnabled: 0,
                imagePanelMode: 'none',
                imagePanelColumns: 2,
                imagePanelRows: '2',
            });
            variant('older');
            // The restore reports the values that it cannot apply, and uses the user's own.
            const rejected =
                'Could not apply 3 preferences (imageMultiPanelEnabled, imagePanelMode, imagePanelRows) for this session: this version does not know the preference or does not accept the saved value. Your own value is used';
            await expect.poll(() => prefs.gridWrites().length).toBe(3);
            prefs.clear();

            // Each restore follows one that set the field differently, so keeping the session would show.
            const cases = [
                ['missing', grid(true, 'fixed', 3, 1), row(3, 3)],
                ['invalid', grid(true, 'dynamic', 2, 1), row(2, 2)],
                ['older', preference, row(3, 3)],
            ] as const;
            for (const [name, session, shown] of cases) {
                await openWorkspace(page, name);
                await expect
                    .poll(
                        async () => {
                            const state = await gridState(page);
                            return {
                                session: state.session,
                                preference: state.preference,
                            };
                        },
                        { message: name },
                    )
                    .toEqual({ session, preference });
                await expect
                    .poll(() => layoutOf(page), { message: name })
                    .toEqual(shown);
                expect(prefs.gridWrites()).toEqual([]);
                // The workspace saved before version 2 has no preferences, so nothing is rejected.
                expect(await workspaceWarnings(page)).toEqual(
                    name === 'invalid' ? [rejected] : [],
                );
                await expect(page.getByRole('alertdialog')).toHaveCount(0);
                if (name === 'invalid') {
                    await page.evaluate(() =>
                        (window as any).app.closeWorkspaceRestoreReport(),
                    );
                    await expect(
                        page.getByTestId('image-view-header-next-page-button'),
                    ).toBeEnabled();
                    const resaved = await save(page, database, 'resaved');
                    expect(gridOf(resaved)).toEqual(session);
                }
            }
            await evidence(page, info, 'image-grid-fallback');
        });

        test('Restores the pixel grid, NaN color, smoothed bias/contrast and cursor info without changing the user default, and follows a default changed after the restore', async ({
            page,
        }, info) => {
            const keys = {
                pixelGridVisible: 'pixelGridVisible',
                pixelGridColor: 'pixelGridColor',
                nanColor: 'nanColorHex',
                smoothedBiasContrast: 'useSmoothedBiasContrast',
                cursorInfoVisible: 'cursorInfoVisible',
            };
            const setDefaults = (values: Record<string, unknown>) =>
                page.evaluate(
                    ([values, keys]) => {
                        const preferenceStore = (window as any).app
                            .preferenceStore;
                        for (const [name, value] of Object.entries(values)) {
                            preferenceStore.setPreference(keys[name], value);
                        }
                    },
                    [values, keys] as const,
                );
            const state = () =>
                page.evaluate(() => {
                    const app = (window as any).app;
                    const config = app.imageViewConfigStore;
                    const preference = app.preferenceStore;
                    return {
                        session: {
                            pixelGridVisible: config.isPixelGridVisible,
                            pixelGridColor: config.pixelGridColor,
                            nanColor: config.nanColor,
                            smoothedBiasContrast:
                                config.shouldUseSmoothedBiasContrast,
                            cursorInfoVisible: config.cursorInfoVisible,
                        },
                        // The stored preferences, without the values that a workspace applied for the session.
                        preference: {
                            pixelGridVisible:
                                preference.preferences.get('pixelGridVisible'),
                            pixelGridColor:
                                preference.preferences.get('pixelGridColor'),
                            nanColor: preference.preferences.get('nanColorHex'),
                            smoothedBiasContrast: preference.preferences.get(
                                'useSmoothedBiasContrast',
                            ),
                            cursorInfoVisible:
                                preference.preferences.get('cursorInfoVisible'),
                        },
                    };
                });
            const displayWrites = () =>
                prefs.writes.filter((write) =>
                    Object.keys(write).some((key) =>
                        Object.values(keys).includes(key),
                    ),
                );
            const saved = {
                pixelGridVisible: true,
                pixelGridColor: 'auto-red',
                nanColor: 'rgba(255, 0, 0, 0.5)',
                smoothedBiasContrast: false,
                cursorInfoVisible: 'never',
            };
            const later = {
                pixelGridVisible: false,
                pixelGridColor: '#00ff00',
                nanColor: '#000000',
                smoothedBiasContrast: true,
                cursorInfoVisible: 'always',
            };
            await setDefaults(saved);
            await expect
                .poll(state)
                .toEqual({ session: saved, preference: saved });
            const workspace = await save(page, database);
            expect(workspace.preferences).toEqual(
                expect.objectContaining(
                    Object.fromEntries(
                        Object.entries(saved).map(([name, value]) => [
                            keys[name as keyof typeof keys],
                            value,
                        ]),
                    ),
                ),
            );

            await setDefaults(later);
            await expect
                .poll(state)
                .toEqual({ session: later, preference: later });
            prefs.clear();

            await openWorkspace(page);
            await expect
                .poll(state)
                .toEqual({ session: saved, preference: later });
            const cursorBar = page.getByTestId('viewer-cursor-info-bar');
            await page.locator('#image-panel-0-0').hover();
            await expect(cursorBar).toHaveCount(0);
            expect(displayWrites()).toEqual([]);
            expect(await workspaceWarnings(page)).toEqual([]);
            await evidence(page, info, 'image-view-display');

            // A change of a default in the Preferences dialog shows at once, also back to the value it had.
            await setDefaults({ nanColor: '#123456' });
            await setDefaults({ nanColor: later.nanColor });
            await expect.poll(state).toEqual({
                session: { ...saved, nanColor: later.nanColor },
                preference: later,
            });
            await setDefaults({ cursorInfoVisible: 'activeImage' });
            await page.locator('#image-panel-0-0').hover();
            await expect(cursorBar).toHaveCount(1);
        });

        test('Edits a restored grid through the settings panel and toolbar as the user default, and keeps it when a preset layout is applied', async ({
            page,
        }, info) => {
            const workspace = await save(page, database);
            // Saved even in single panel mode.
            expect(gridOf(workspace)).toEqual(grid(false, 'dynamic', 2, 2));
            Object.assign(workspace.preferences, {
                imageMultiPanelEnabled: true,
                imagePanelMode: 'fixed',
                imagePanelColumns: 4,
                imagePanelRows: 1,
            });

            await openWorkspace(page);
            await expect
                .poll(async () => {
                    const { session, preference } = await gridState(page);
                    return { session, preference };
                })
                .toEqual({
                    session: grid(true, 'fixed', 4, 1),
                    preference: grid(false, 'dynamic', 2, 2),
                });
            // A fixed grid with more columns than images leaves the last column empty.
            await expect.poll(() => layoutOf(page)).toEqual(row(3, 4));
            expect(prefs.gridWrites()).toEqual([]);

            const settings = await openGridSettings(page);
            await expect(settings.toggle).toBeChecked();
            await expect(settings.mode).toHaveValue('fixed');
            await expect(settings.columns).toHaveValue('4');
            await expect(settings.rows).toHaveValue('1');
            await expect(
                page
                    .locator('.image-view-settings .bp6-form-group')
                    .filter({ has: settings.columns }),
            ).toContainText('(Fixed)');

            await settings.fewerColumns.click();
            await expect(settings.columns).toHaveValue('3');
            await expect
                .poll(async () => {
                    const { session, preference } = await gridState(page);
                    return { session, preference };
                })
                .toEqual({
                    session: grid(true, 'fixed', 3, 1),
                    preference: grid(false, 'dynamic', 3, 2),
                });
            await expect
                .poll(() => prefs.gridWrites())
                .toEqual([{ imagePanelColumns: 3 }]);
            await expect.poll(() => layoutOf(page)).toEqual(row(3, 3));
            await closeGridSettings(page);

            await expect(multiPanelSwitch(page)).toHaveAttribute(
                'title',
                'Switch to single panel',
            );
            await multiPanelSwitch(page).click();
            await expect(multiPanelSwitch(page)).toHaveAttribute(
                'title',
                'Switch to multi-panel',
            );
            await expect.poll(() => layoutOf(page)).toEqual(row(1, 1));
            await expect
                .poll(() => prefs.gridWrites().at(-1))
                .toEqual({ imageMultiPanelEnabled: false });
            await multiPanelSwitch(page).click();
            await expect
                .poll(() => prefs.gridWrites().at(-1))
                .toEqual({ imageMultiPanelEnabled: true });
            await expect
                .poll(async () => {
                    const { session, preference } = await gridState(page);
                    return { session, preference };
                })
                .toEqual({
                    session: grid(true, 'fixed', 3, 1),
                    preference: grid(true, 'dynamic', 3, 2),
                });
            await expect.poll(() => layoutOf(page)).toEqual(row(3, 3));

            // A preset layout saves no grid, so the session keeps the values of the workspace.
            const writes = prefs.gridWrites().length;
            await new PlaywrightDevPage(page).applyLayout(LayoutName.Default);
            await expect
                .poll(() => gridState(page))
                .toEqual({
                    session: grid(true, 'fixed', 3, 1),
                    shown: { mode: 'fixed', columns: 3, rows: 1 },
                    preference: grid(true, 'dynamic', 3, 2),
                });
            await expect.poll(() => layoutOf(page)).toEqual(row(3, 3));
            expect(prefs.gridWrites()).toHaveLength(writes);
            await evidence(page, info, 'image-grid-edit');
        });
    });

    // Layer 15: each image's rest frequency, rest frame, beam overlay and offset coordinates, and region visibility.
    test.describe('Image settings', () => {
        test('Keeps the channel of a cube that is not shown when the opened workspace is saved again', async ({
            page,
        }) => {
            await load(page, 'HD163296_13CO_2-1_subimage.fits', false);
            await page.evaluate(() =>
                (window as any).app.activeFrame.setChannels(20, 0, true),
            );
            await expect
                .poll(() =>
                    page.evaluate(
                        () => (window as any).app.activeFrame.shown?.channel,
                    ),
                )
                .toBe(20);
            // Open another image in front, so that the cube is not shown.
            await load(page, 'catalog-image.fits', true, catalogFolder);
            const workspace = await save(page, database);
            expect(workspace.files[0].channel).toBe(20);

            await openWorkspace(page);
            // The cube is not shown, so it has not got the tiles of channel 20 yet.
            const resaved = await save(page, database, 'resaved');
            expect(resaved.files[0].channel).toBe(20);
        });

        const imageSettings = (page: Page) =>
            page.evaluate(() =>
                (window as any).app.frames.map((frame: any) => {
                    const beam = frame.overlayBeamSettings;
                    return {
                        name: frame.filename,
                        restFrequency: {
                            ...frame.restFreqStore.customRestFreq,
                        },
                        channel: frame.shownChannel,
                        beam: frame.beamProperties
                            ? {
                                  visible: beam.isVisible,
                                  color: beam.color,
                                  type: beam.type,
                                  width: beam.width,
                                  shiftX: beam.shiftX,
                                  shiftY: beam.shiftY,
                              }
                            : null,
                        offset: {
                            on: frame.isOffsetCoord,
                            center: frame.offsetCenter && {
                                ...frame.offsetCenter,
                            },
                            skyRefIs: frame.skyRefIs,
                            matchedTo: frame.spatialReference?.filename,
                        },
                        restFrame: {
                            enabled: frame.isRestFrameEnabled,
                            redshift: frame.restFrameRedshift,
                            shiftMode: frame.restFrameShiftMode,
                            velocityConvention:
                                frame.restFrameVelocityConvention,
                            valid: frame.isRestFrameShiftInputValid,
                        },
                        regions: frame.regionSet.regions
                            .filter((region: any) => region.regionId > 0)
                            .map((region: any) => region.opacity),
                    };
                }),
            );
        const imageList = async (page: Page) => {
            await new PlaywrightDevPage(page).selectMenuItem('Widgets', [
                'Info Panels',
                'Image List Widget',
            ]);
            return page.locator('.layer-list-widget').last();
        };
        // Close the floating image list, so the docked one is the only one again.
        const closeImageList = async (page: Page) => {
            const lists = await page.locator('.layer-list-widget').count();
            await page
                .locator('.floating-widget')
                .filter({ has: page.locator('.layer-list-widget') })
                .locator('[data-testid$="-header-close-button"]')
                .first()
                .click();
            await expect(page.locator('.layer-list-widget')).toHaveCount(
                lists - 1,
            );
        };
        const imageAction = async (page: Page, row: number, action: string) => {
            const list = await imageList(page);
            await list
                .getByTestId(`image-list-${row}-image-name`)
                .click({ button: 'right' });
            await page
                .getByRole('menuitem', { name: action, exact: true })
                .click();
        };
        const closeRestFrequency = async (page: Page) => {
            const panel = page.locator('.layer-list-settings-panel');
            await page
                .locator('.floating-widget')
                .filter({ has: panel })
                .locator('[data-testid$="-header-close-button"]')
                .click();
            await expect(panel).toBeHidden();
            await closeImageList(page);
        };
        const settingsTab = async (page: Page, name: string) => {
            await page.getByTestId('image-view-header-settings-button').click();
            await page
                .locator('.image-view-settings')
                .getByRole('tab', { name, exact: true })
                .click();
            // The tab shown when the panel opens has no accessible name, so take the panel shown.
            return page.locator(
                '.image-view-settings [role="tabpanel"][aria-hidden="false"]',
            );
        };
        const closeSettings = async (page: Page) => {
            await new PlaywrightDevPage(page).closeWidget(
                'image-view-floating-settings',
            );
            await expect(page.locator('.image-view-settings')).toBeHidden();
        };
        // A settings field by its label, which may be followed by whitespace before its info text.
        const field = (panel: Locator, label: RegExp) => {
            const text = new RegExp(
                label.source.replace(/\$$/, '\\s*$'),
                label.flags,
            );
            return panel.locator('.bp6-form-group').filter({
                has: panel
                    .page()
                    .locator('.bp6-label')
                    .filter({ hasText: text }),
            });
        };
        // Pixels drawn in the beam color on the beam overlay, with their bounding box.
        const beamPixels = (page: Page, color: string) =>
            page.evaluate((hex) => {
                const target = [1, 3, 5].map((i) =>
                    parseInt(hex.slice(i, i + 2), 16),
                );
                let count = 0;
                const box = [Infinity, Infinity, -Infinity, -Infinity];
                for (const canvas of document.querySelectorAll<HTMLCanvasElement>(
                    '.beam-profile-stage canvas',
                )) {
                    const { width, height } = canvas;
                    const data = canvas
                        .getContext('2d')!
                        .getImageData(0, 0, width, height).data;
                    for (let i = 0; i < data.length; i += 4) {
                        if (
                            data[i + 3] > 0 &&
                            target.every(
                                (v, c) => Math.abs(data[i + c] - v) <= 3,
                            )
                        ) {
                            const x = (i / 4) % width;
                            const y = Math.floor(i / 4 / width);
                            count++;
                            box[0] = Math.min(box[0], x);
                            box[1] = Math.min(box[1], y);
                            box[2] = Math.max(box[2], x);
                            box[3] = Math.max(box[3], y);
                        }
                    }
                }
                return { count, box };
            }, color);

        test('Restores the spectral matching type, and leaves an image saved unmatched unmatched when the preferences match new images', async ({
            page,
        }, info) => {
            await new PlaywrightDevPage(page).goto();
            await load(page, 'HD163296_13CO_2-1_subimage.fits');
            await load(page, 'HD163296_C18O_2-1_subimage.fits', true);
            const matching = () =>
                page.evaluate(() => {
                    const app = (window as any).app;
                    return {
                        type: app.spectralMatchingType,
                        spectral: app.frames[1].spectralReference?.filename,
                        spatial: app.frames[1].spatialReference?.filename,
                        channel: app.frames[1].chosen.channel,
                    };
                });
            await page.evaluate(() => {
                const app = (window as any).app;
                app.setSpectralMatchingType('FREQ');
                app.setSpectralMatchingEnabled(app.frames[1], true);
                app.frames[0].setChannels(55, 0, true);
            });
            await expect
                .poll(async () => (await matching()).spectral)
                .toBe('HD163296_13CO_2-1_subimage.fits');
            const before = await matching();
            expect(before).toMatchObject({ type: 'FREQ', spatial: undefined });

            const screen = await settledScreen(page);
            const workspace = await save(page, database);
            expect(workspace.spectralMatchingType).toBe('FREQ');

            const setAutoMatching = (value: number) =>
                page.evaluate(
                    (value) =>
                        (window as any).app.preferenceStore.setPreference(
                            'autoWCSMatching',
                            value,
                        ),
                    value,
                );
            // Match new images in space and spectrum, and match by velocity in the session.
            await setAutoMatching(3);
            try {
                await page.evaluate(() =>
                    (window as any).app.setSpectralMatchingType('VRAD'),
                );
                await openWorkspace(page);
                await expect.poll(matching).toEqual(before);
                await expectSameScreen(page, info, screen);
            } finally {
                await setAutoMatching(0);
            }
        });

        test('Puts a generated image back at its place in the image list, between the images that were opened', async ({
            page,
        }, info) => {
            await new PlaywrightDevPage(page).goto();
            await load(page, 'cube.fits');
            await new PlaywrightDevPage(page).fillSnippetInput(
                `const frame=app.frames[0]; const cut=await frame.regionSet.addRegionAsync(1, [{x:3,y:3},{x:12,y:10}], 0, 'PV cut'); await app.requestPV({fileId: frame.frameInfo.fileId, regionId: cut.regionId, width: 3, reverse: false, keep: false}, frame, false);`,
            );
            await expect
                .poll(async () => (await getFrames(page)).length)
                .toBe(2);
            await load(page, 'HD163296_13CO_2-1_subimage.fits', true);
            const order = () =>
                page.evaluate(() =>
                    (window as any).app.imageViewConfigStore.imageNames.slice(),
                );
            const before = await order();
            expect(before).toHaveLength(3);
            expect(before[0]).toBe('cube.fits');
            expect(before[2]).toBe('HD163296_13CO_2-1_subimage.fits');

            const screen = await settledScreen(page);
            const workspace = await save(page, database);
            expect(workspace.generatedImages[0].images[0].imageListIndex).toBe(
                1,
            );

            await openWorkspace(page);
            await expect.poll(order, { timeout: 30_000 }).toEqual(before);
            await expectSameScreen(page, info, screen);
        });

        test('Restores the widget, animator, dialog, selection, blend and cursor settings of the session', async ({
            page,
        }, info) => {
            test.setTimeout(120_000);
            await new PlaywrightDevPage(page).goto();
            await load(page, 'HD163296_13CO_2-1_subimage.fits');
            await load(page, 'HD163296_C18O_2-1_subimage.fits', true);
            await page.evaluate(async () => {
                const app = (window as any).app;
                const widgets = app.widgetsStore;
                widgets.createFloatingWidgetOfType('spectral-profiler');
                widgets.createFloatingWidgetOfType('spectral-line-query');
                widgets.createFloatingWidgetOfType('pv-generator');
                const [first, second] = app.frames;
                // The spectral profiler, its moments and fitting, and the lines a query plotted on it.
                const profiler = [
                    ...widgets.spectralProfileWidgets.values(),
                ][0];
                profiler.setKeep(true);
                profiler.addSpectralLines([
                    { species: 'CO', value: 220398.7, qn: '2-1' },
                ]);
                const query = [...widgets.spectralLineQueryWidgets.values()][0];
                query.setQueryRange([220000, 221000]);
                query.setQueryUnit('MHz');
                query.setIntensityLimitValue(-3);
                const pv = [...widgets.pvGeneratorWidgets.values()][0];
                pv.setWidth(5);
                pv.setXYRebin(2);
                // The animator and the channels it plays of the first image.
                app.animatorStore.setFrameRate(8);
                app.animatorStore.setStep(2);
                app.animatorStore.setPlayMode(2);
                app.animatorStore.setAnimationMode(2);
                first.setAnimationRange([2, 6]);
                // The Contour dialog shows the second image, without following the active image.
                app.toggleFrameContourLock();
                app.setContourDataSource(second);
                // Two regions selected together.
                const a = await first.regionSet.addRegionAsync(
                    3,
                    [
                        { x: 20, y: 20 },
                        { x: 6, y: 6 },
                    ],
                    0,
                    'A',
                );
                const b = await first.regionSet.addRegionAsync(
                    3,
                    [
                        { x: 40, y: 40 },
                        { x: 6, y: 6 },
                    ],
                    0,
                    'B',
                );
                first.regionSet.setSelectionByIds(
                    [a.regionId, b.regionId],
                    a.regionId,
                );
                // A color blend with its contours hidden.
                const blend = app.imageViewConfigStore.createColorBlending();
                blend.toggleContourVisible();
                app.updateActiveImageByFrame(first);
                // The analysis dialogs, with the Contour dialog on top, and a frozen cursor.
                app.dialogStore.showDialog('region-dialog');
                app.dialogStore.showDialog('contour-dialog');
                first.setCursorPosition({ x: 30, y: 31 });
                first.updateCursorRegion({ x: 30, y: 31 });
                app.setCursorFrozen(true);
                // Choose the fitting component last. A change of the profile, such as a new region, clears the fitting.
                profiler.fittingStore.setComponents(2);
                profiler.fittingStore.setSelectedIndex(1);
            });
            const state = () =>
                page.evaluate(() => {
                    const app = (window as any).app;
                    const widgets = app.widgetsStore;
                    const first = app.frames[0];
                    const profiler = [
                        ...widgets.spectralProfileWidgets.values(),
                    ][0];
                    const query = [
                        ...widgets.spectralLineQueryWidgets.values(),
                    ][0];
                    const pv = [...widgets.pvGeneratorWidgets.values()][0];
                    const blend = [
                        ...app.imageViewConfigStore.colorBlendingImageMap.values(),
                    ][0];
                    const regionNames = (ids: number[]) =>
                        ids
                            .map(
                                (id: number) =>
                                    first.regionSet.regions.find(
                                        (r: any) => r.regionId === id,
                                    )?.name,
                            )
                            .sort();
                    return {
                        keep: profiler.shouldKeep,
                        fittingComponent: profiler.fittingStore.selectedIndex,
                        lines: profiler.toWorkspaceConfig({
                            imageIdOf: () => undefined,
                        }).spectralLines,
                        query: [
                            query.queryRange.slice(),
                            query.queryUnit,
                            query.intensityLimitValue,
                        ],
                        pv: [pv.width, pv.xyRebin],
                        animator: [
                            app.animatorStore.frameRate,
                            app.animatorStore.step,
                            app.animatorStore.playMode,
                            app.animatorStore.animationMode,
                            first.animationChannelRange.slice(),
                        ],
                        contourSource: app.isFrameLockedToContour
                            ? 'active'
                            : app.contourDataSource?.filename,
                        selectedRegions: regionNames([
                            ...first.regionSet.selectedRegionIds,
                        ]),
                        blendContoursVisible: blend?.isContourVisible,
                        dialogs: ['region-dialog', 'contour-dialog'].map(
                            (id) => [
                                id,
                                app.dialogStore.dialogVisible.get(id),
                                app.zIndexManager.findIndex(id),
                            ],
                        ),
                        cursor: [
                            app.isCursorFrozen,
                            first.cursorInfo?.posImageSpace?.x,
                            first.cursorInfo?.posImageSpace?.y,
                        ],
                    };
                });
            const before = await state();
            expect(before).toMatchObject({
                keep: true,
                fittingComponent: 1,
                pv: [5, 2],
                animator: [8, 2, 2, 2, [2, 6]],
                contourSource: 'HD163296_C18O_2-1_subimage.fits',
                selectedRegions: ['A', 'B'],
                blendContoursVisible: false,
                cursor: [true, 30, 31],
            });
            const screen = await settledScreen(page);
            await save(page, database);
            // Change the session, so that the restore has to bring each setting back.
            await page.evaluate(() => {
                const app = (window as any).app;
                app.setCursorFrozen(false);
                app.animatorStore.setFrameRate(5);
                app.animatorStore.setStep(1);
                app.animatorStore.setPlayMode(0);
                app.animatorStore.setAnimationMode(0);
                app.toggleFrameContourLock();
                app.dialogStore.hideDialog('region-dialog');
                app.dialogStore.hideDialog('contour-dialog');
            });
            await openWorkspace(page);
            await expect.poll(state, { timeout: 30_000 }).toEqual({
                ...before,
                // A restore opens the dialogs again in their order, so their places in the stack are new.
                dialogs: [
                    ['region-dialog', true, expect.any(Number)],
                    ['contour-dialog', true, expect.any(Number)],
                ],
            });
            const after = await state();
            expect(after.dialogs[1][2]).toBeGreaterThan(
                after.dialogs[0][2] as number,
            );
            await expectSameScreen(page, info, screen);
        });

        test('Keeps a solid region solid when the preferences give new regions a dash', async ({
            page,
        }, info) => {
            await new PlaywrightDevPage(page).goto();
            await load(page, 'cube.fits');
            const setDashPreference = (length: number) =>
                page.evaluate(
                    (length) =>
                        (window as any).app.preferenceStore.setPreference(
                            'regionDashLength',
                            length,
                        ),
                    length,
                );
            await setDashPreference(4);
            try {
                await new PlaywrightDevPage(page).fillSnippetInput(
                    'const set=app.frames[0].regionSet; const solid=await set.addRegionAsync(3, [{x: 4, y: 4}, {x: 2, y: 2}]); solid.setDashLength(0); const dashed=await set.addRegionAsync(3, [{x: 10, y: 10}, {x: 2, y: 2}]); dashed.setDashLength(2);',
                );
                const dashes = () =>
                    page.evaluate(() =>
                        (window as any).app.frames[0].regionSet.regions
                            // Leave out the cursor, region 0.
                            .filter((region: any) => region.regionId > 0)
                            .map((region: any) => region.dashLength),
                    );
                await expect.poll(dashes).toEqual([0, 2]);

                const screen = await settledScreen(page);
                const workspace = await save(page, database);
                expect(
                    workspace.files[0].regionsSet.regions.map(
                        (region: any) => region.dashes,
                    ),
                ).toEqual([[], [2]]);

                await openWorkspace(page);
                await expect.poll(dashes).toEqual([0, 2]);
                await expectSameScreen(page, info, screen);
            } finally {
                await setDashPreference(0);
            }
        });

        test('Restores a rest frequency, the beam overlay and hidden or dimmed regions', async ({
            page,
        }, info) => {
            const carta = new PlaywrightDevPage(page);
            await load(page, 'HD163296_13CO_2-1_subimage.fits');
            await load(page, 'HD163296_C18O_2-1_subimage.fits', true);
            const list = await imageList(page);
            expect(
                await page.evaluate(
                    () => (window as any).app.spectralMatchingType,
                ),
            ).toBe('VRAD');
            await list.getByTestId('image-list-1-matching-z').click();
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            (window as any).app.frames[1].spectralReference
                                ?.filename,
                    ),
                )
                .toBe('HD163296_13CO_2-1_subimage.fits');
            await closeImageList(page);
            await activate(page, 'HD163296_13CO_2-1_subimage.fits');
            await carta.fillSnippetInput(
                'app.frames[0].setChannels(55, 0, true);',
            );
            await expect
                .poll(async () => (await imageSettings(page))[0].channel)
                .toBe(55);
            const channelBefore = (await imageSettings(page))[1].channel;

            await test.step('rest frequency', async () => {
                await imageAction(page, 1, 'Set rest frequency');
                const input = page.getByTestId('rest-freq-input-1');
                await input.fill('219.5635');
                await input.press('Enter');
                await expect(
                    page.getByTestId('rest-freq-unit-dropdown-1'),
                ).toHaveValue('GHz');
                await closeRestFrequency(page);
            });
            await expect
                .poll(async () => (await imageSettings(page))[1].channel)
                .not.toBe(channelBefore);
            const channelCustom = (await imageSettings(page))[1].channel;
            expect(Math.abs(channelCustom - channelBefore)).toBeGreaterThan(5);

            const ids = await page.evaluate(() =>
                (window as any).app.frames.map((frame: any) =>
                    String(frame.id),
                ),
            );
            await test.step('beam', async () => {
                const beam = await settingsTab(page, 'Beam');
                const image = field(beam, /^Image$/).getByRole('combobox');
                await image.selectOption(ids[0]);
                // A swatch saves a named color; a custom one gives the overlay a color to count.
                await carta.fillSnippetInput(
                    'app.frames[0].overlayBeamSettings.setColor("#ff00ff");',
                );
                await field(beam, /^Type$/)
                    .getByRole('combobox')
                    .selectOption('solid');
                for (const [label, value] of [
                    [/^Width/, '3'],
                    [/^Position \(X\)/, '40'],
                    [/^Position \(Y\)/, '30'],
                ] as const) {
                    const input = field(beam, label).getByRole('spinbutton');
                    await input.fill(value);
                    await input.press('Tab');
                }
                await image.selectOption(ids[1]);
                await field(beam, /^Visible$/)
                    .getByRole('checkbox')
                    .uncheck({ force: true });
                await closeSettings(page);
            });
            const saved = await imageSettings(page);
            expect(saved[0].beam).toMatchObject({
                visible: true,
                type: 'solid',
                width: 3,
                shiftX: 40,
                shiftY: 30,
            });
            expect(saved[1].beam!.visible).toBe(false);
            const color = saved[0].beam!.color as string;
            expect(color).toMatch(/^#[0-9a-f]{6}$/i);
            await expect
                .poll(async () => (await beamPixels(page, color)).count)
                .toBeGreaterThan(0);
            const beamBefore = await beamPixels(page, color);

            await test.step('regions', async () => {
                await carta.fillSnippetInput(
                    'for (const center of [30, 60, 45]) await app.frames[0].regionSet.addRegionAsync(3, [{x: center, y: center}, {x: 8, y: 8}]);',
                );
                await page.getByTestId('region-list-0-header-title').click();
                const hide = (row: number) =>
                    page.getByTestId(
                        `region-list-table-row-${row}-visibility-cell`,
                    );
                await hide(2).click();
                await hide(2).click();
                await clickClearOfTooltip(hide(3));
                await expect
                    .poll(async () => (await imageSettings(page))[0].regions)
                    .toEqual([0, 0.5, 1]);
            });

            const screen = await settledScreen(page);
            const workspace = await save(page, database);
            const [first, second] = workspace.files;
            expect(first.restFrequency).toBeUndefined();
            expect(first.restFrame).toBeUndefined();
            expect(first.offsetCoordinates).toBeUndefined();
            expect(first.beam).toEqual({ ...saved[0].beam });
            expect(second.restFrequency).toEqual({
                value: 219.5635,
                unit: 'GHz',
            });
            expect(second.beam.visible).toBe(false);
            expect(
                first.regionsSet.regions.map((region: any) => region.opacity),
            ).toEqual([0, 0.5, undefined]);
            expect('opacity' in first.regionsSet.regions[2]).toBe(false);

            await openWorkspace(page);
            await expect
                .poll(async () =>
                    (await imageSettings(page)).map((image: any) => ({
                        restFrequency: image.restFrequency,
                        beam: image.beam,
                        regions: image.regions,
                    })),
                )
                .toEqual([
                    {
                        restFrequency: { value: 220.39868, unit: 'GHz' },
                        beam: saved[0].beam,
                        regions: [0, 0.5, 1],
                    },
                    {
                        restFrequency: { value: 219.5635, unit: 'GHz' },
                        beam: saved[1].beam,
                        regions: [],
                    },
                ]);
            // The matched channel follows the restored rest frequency, so it was set before matching.
            await expect
                .poll(async () =>
                    (await imageSettings(page)).map(
                        (image: any) => image.channel,
                    ),
                )
                .toEqual([55, channelCustom]);
            expect(await workspaceWarnings(page)).toEqual([]);

            await expectSameScreen(page, info, screen);
            await imageAction(page, 1, 'Set rest frequency');
            await expect(page.getByTestId('rest-freq-input-1')).toHaveValue(
                '219.5635',
            );
            await expect(page.getByTestId('rest-freq-input-0')).toHaveValue(
                '220.39868',
            );
            await closeRestFrequency(page);
            // The restored layout keeps the image list in a tab that is not shown.
            await imageList(page);
            await activate(page, 'HD163296_13CO_2-1_subimage.fits');
            await closeImageList(page);
            await expect
                .poll(() => beamPixels(page, color))
                .toEqual(beamBefore);
            await page.getByTestId('region-list-0-header-title').click();
            const cell = (row: number) =>
                page.getByTestId(
                    `region-list-table-row-${row}-visibility-cell`,
                );
            const iconOpacity = (row: number) =>
                cell(row)
                    .locator('.bp6-icon')
                    .evaluate((icon) => Number(getComputedStyle(icon).opacity));
            await expect(
                cell(2).locator('[data-icon="eye-off"]').first(),
            ).toBeVisible();
            await expect(
                cell(3).locator('[data-icon="eye-open"]').first(),
            ).toBeVisible();
            await expect(
                cell(4).locator('[data-icon="eye-open"]').first(),
            ).toBeVisible();
            expect(await iconOpacity(3)).toBeCloseTo(0.3, 2);
            expect(await iconOpacity(4)).toBe(1);

            const resaved = await save(page, database, 'resaved');
            expect(resaved.files[1].restFrequency).toEqual(
                second.restFrequency,
            );
            expect(resaved.files[0].beam).toEqual(first.beam);
            expect(
                resaved.files[0].regionsSet.regions.map((r: any) => r.opacity),
            ).toEqual([0, 0.5, undefined]);

            // Back on the header value, the rest frequency is not saved.
            await imageAction(page, 1, 'Set rest frequency');
            const input = page.getByTestId('rest-freq-input-1');
            await input.fill('219.56036');
            await input.press('Enter');
            await closeRestFrequency(page);
            const reset = await save(page, database, 'reset');
            expect(reset.files[1].restFrequency).toBeUndefined();
            await evidence(page, info, 'image-settings');
        });

        test('Restores offset coordinates on the reference image and passes them to the image matched to it', async ({
            page,
        }, info) => {
            const carta = new PlaywrightDevPage(page);
            await load(page, 'cube.fits');
            await load(page, 'matching-cube.fits', true);
            const list = await imageList(page);
            await list.getByTestId('image-list-1-matching-xy').click();
            await expect
                .poll(
                    async () => (await imageSettings(page))[1].offset.matchedTo,
                )
                .toBe('cube.fits');
            await closeImageList(page);
            await activate(page, 'cube.fits');
            await carta.fillSnippetInput('app.frames[0].setCenter(5, 5);');

            const viewer = page.getByTestId('viewer-div');
            await viewer.hover();
            await page.getByTestId('overlay-coordinate-button').click();
            await page
                .getByRole('checkbox', { name: 'Offset', exact: true })
                .check({ force: true });
            await page
                .getByRole('button', { name: 'Pole', exact: true })
                .click();
            await page.keyboard.press('Escape');
            await carta.fillSnippetInput(
                'app.frames[0].setOffsetCenter(11, 4);',
            );
            const before = await imageSettings(page);
            expect(before[0].offset).toEqual({
                on: true,
                center: { x: 11, y: 4 },
                skyRefIs: 1,
                matchedTo: undefined,
            });
            expect(before[1].offset.on).toBe(true);
            const secondaryCenter = before[1].offset.center;

            const screen = await settledScreen(page);
            const workspace = await save(page, database);
            expect(workspace.files[0].offsetCoordinates).toEqual({
                center: { x: 11, y: 4 },
                skyRefIs: 1,
                shown: true,
            });
            // A matched image takes the offset of its reference, so its own is not saved.
            expect(workspace.files[1].offsetCoordinates).toBeUndefined();
            expect(workspace.files[1].references.spatial).toBe(
                workspace.files[0].id,
            );
            const edited = database.copy('roundtrip', 'matched-offset');
            edited.files[1].offsetCoordinates = {
                center: { x: 2, y: 2 },
                skyRefIs: 0,
            };

            await openWorkspace(page, 'matched-offset');
            await expect
                .poll(async () =>
                    (await imageSettings(page)).map(
                        (image: any) => image.offset,
                    ),
                )
                .toEqual([
                    before[0].offset,
                    {
                        on: true,
                        center: secondaryCenter,
                        skyRefIs: 1,
                        matchedTo: 'cube.fits',
                    },
                ]);
            expect(await workspaceWarnings(page)).toEqual([]);
            await expectSameScreen(page, info, screen);
            await activate(page, 'cube.fits');
            await viewer.hover();
            await page.getByTestId('overlay-coordinate-button').click();
            await expect(
                page.getByRole('checkbox', { name: 'Offset', exact: true }),
            ).toBeChecked();
            await expect(
                page.getByRole('button', { name: 'Pole', exact: true }),
            ).toHaveClass(/bp6-active/);
            await page.keyboard.press('Escape');
            const panZoom = await settingsTab(page, 'Pan and Zoom');
            await expect(
                field(panZoom, /^Offset coordinates$/).getByRole('checkbox'),
            ).toBeChecked();
            await closeSettings(page);

            const resaved = await save(page, database, 'resaved');
            expect(resaved.files[0].offsetCoordinates).toEqual(
                workspace.files[0].offsetCoordinates,
            );
            expect(resaved.files[1].offsetCoordinates).toBeUndefined();
            await evidence(page, info, 'offset-coordinates');
        });

        test('Restores the rest frame of a PV image and saves a rejected shift as not applied', async ({
            page,
        }, info) => {
            await load(page, 'pv-freq.fits');
            expect(
                await page.evaluate(() => {
                    const frame = (window as any).app.activeFrame;
                    return [
                        frame.isPVImage,
                        frame.isRestFrameSupported,
                        !!frame.beamProperties,
                    ];
                }),
            ).toEqual([true, true, false]);
            const toggle = page.getByTestId(
                'image-view-settings-rest-frame-toggle',
            );
            const mode = page.getByTestId(
                'image-view-settings-rest-frame-shift-mode-dropdown',
            );
            const convention = page.getByTestId(
                'image-view-settings-rest-frame-velocity-convention-dropdown',
            );
            const velocity = page.getByTestId(
                'image-view-settings-rest-frame-radial-velocity-input',
            );
            const redshift = page.getByTestId(
                'image-view-settings-rest-frame-redshift-input',
            );
            const frameState = async () =>
                (await imageSettings(page))[0].restFrame;

            await settingsTab(page, 'Conversion');
            await toggle.locator('..').click();
            await expect(toggle).toBeChecked();
            await mode.selectOption('radial-velocity');
            await convention.selectOption('optical');
            await velocity.fill('1000');
            await velocity.press('Tab');
            await expect
                .poll(async () => (await frameState()).redshift)
                .toBeGreaterThan(0);
            const z = (await frameState()).redshift;
            expect(z).toBeCloseTo(1000 / 299792.458, 6);
            await closeSettings(page);

            const screen = await settledScreen(page);
            const good = await save(page, database, 'rest-frame');
            expect(good.files[0].restFrame).toEqual({
                enabled: true,
                redshift: z,
                shiftMode: 'radial-velocity',
                velocityConvention: 'optical',
            });
            // A PV image draws no beam, even with beam keywords.
            expect(good.files[0].beam).toBeUndefined();
            expect(good.files[0].offsetCoordinates).toBeUndefined();

            await settingsTab(page, 'Conversion');
            await mode.selectOption('redshift');
            await redshift.fill('-2');
            await redshift.press('Tab');
            await expect(
                page
                    .locator('.image-view-settings')
                    .getByText(/Correction is temporarily using z = 0/),
            ).toBeVisible();
            expect(await frameState()).toMatchObject({
                enabled: true,
                valid: false,
            });
            await expect(toggle).toBeChecked();
            await closeSettings(page);
            const rejected = await save(page, database, 'rest-frame-rejected');
            expect(rejected.files[0].restFrame).toEqual({
                enabled: false,
                redshift: z,
                shiftMode: 'redshift',
                velocityConvention: 'optical',
            });

            // The workspace saved before the rejected shift brings back the app as it was then.
            await openWorkspace(page, 'rest-frame');
            await expectSameScreen(page, info, screen);

            // The controls also set the defaults new images start from, so restore a convention they did not choose.
            const relativistic = database.copy(
                'rest-frame',
                'rest-frame-relativistic',
            );
            relativistic.files[0].restFrame.velocityConvention = 'relativistic';
            await openWorkspace(page, 'rest-frame-relativistic');
            await expect.poll(frameState).toEqual({
                enabled: true,
                redshift: z,
                shiftMode: 'radial-velocity',
                velocityConvention: 'relativistic',
                valid: true,
            });
            expect(await workspaceWarnings(page)).toEqual([]);
            await settingsTab(page, 'Conversion');
            await expect(toggle).toBeChecked();
            await expect(mode).toHaveValue('radial-velocity');
            await expect(convention).toHaveValue('relativistic');
            const factor = (1 + z) ** 2;
            expect(Number(await velocity.inputValue())).toBeCloseTo(
                (299792.458 * (factor - 1)) / (factor + 1),
                1,
            );
            await closeSettings(page);
            await info.attach('rest-frame-viewer', {
                body: await page.getByTestId('viewer-div').screenshot(),
                contentType: 'image/png',
            });

            await openWorkspace(page, 'rest-frame-rejected');
            await expect.poll(frameState).toEqual({
                enabled: false,
                redshift: z,
                shiftMode: 'redshift',
                velocityConvention: 'optical',
                valid: true,
            });
            expect(
                await page.evaluate(
                    () => (window as any).app.activeFrame.isRestFrameActive,
                ),
            ).toBe(false);
            await settingsTab(page, 'Conversion');
            await expect(toggle).not.toBeChecked();
            await closeSettings(page);
            expect(await workspaceWarnings(page)).toEqual([]);
        });

        test('Reports saved image settings an image cannot take and restores the rest', async ({
            page,
        }, info) => {
            await load(page, 'cube.fits');
            await load(page, 'HD163296_13CO_2-1_subimage.fits', true);
            await load(page, 'pv-freq.fits', true);
            await new PlaywrightDevPage(page).fillSnippetInput(
                'app.frames[1].overlayBeamSettings.setColor("#00ff00");',
            );
            const workspace = await save(page, database);
            const [cube, cube13co, pv] = workspace.files;
            for (const file of workspace.files)
                expect(file.references.spatial).toBeUndefined();
            expect(cube.beam).toBeUndefined();
            expect(cube.restFrame).toBeUndefined();
            expect(cube13co.beam.color).toBe('#00ff00');
            expect(pv.beam).toBeUndefined();
            expect(pv.restFrame.enabled).toBe(false);

            const edited = database.copy('roundtrip', 'unrestorable');
            const [editedCube, edited13co, editedPv] = edited.files;
            editedCube.beam = {
                visible: true,
                color: '#ff0000',
                type: 'solid',
                width: 2,
                shiftX: 0,
                shiftY: 0,
            };
            editedCube.restFrame = {
                enabled: true,
                redshift: 0.1,
                shiftMode: 'redshift',
                velocityConvention: 'radio',
            };
            editedCube.offsetCoordinates = {
                center: { x: 3, y: 12 },
                skyRefIs: 1,
            };
            // Disabled, so a rest frame the image cannot take is dropped without a report.
            edited13co.restFrame = {
                enabled: false,
                redshift: 0,
                shiftMode: 'redshift',
                velocityConvention: 'radio',
            };
            editedPv.offsetCoordinates = {
                center: { x: 5, y: 5 },
                skyRefIs: 0,
            };

            await openWorkspace(page, 'unrestorable');
            expect(
                (await workspaceWarnings(page)).filter((message: string) =>
                    message.startsWith('Could not'),
                ),
            ).toEqual([
                'Could not show cube.fits with its rest frame or its beam',
                'Could not show pv-freq.fits with offset coordinates',
            ]);
            // Every image is in the session, so nothing is listed as not restored.
            await expect(
                page.getByTestId('workspace-restore-report-changed'),
            ).toContainText(
                'Could not show pv-freq.fits with offset coordinates',
            );
            await expect(
                page.getByTestId('workspace-restore-report-left-out'),
            ).toHaveCount(0);
            await summaryWarning(page, 'unrestorable');
            const restored = await imageSettings(page);
            expect(restored.map((image: any) => image.name)).toEqual([
                'cube.fits',
                'HD163296_13CO_2-1_subimage.fits',
                'pv-freq.fits',
            ]);
            expect(restored[0].beam).toBeNull();
            expect(restored[0].restFrame.enabled).toBe(false);
            expect(restored[0].offset).toEqual({
                on: true,
                center: { x: 3, y: 12 },
                skyRefIs: 1,
                matchedTo: undefined,
            });
            expect(restored[1].beam!.color).toBe('#00ff00');
            expect(restored[1].restFrame.enabled).toBe(false);
            expect(restored[2].offset.on).toBe(false);
            await activate(page, 'cube.fits');
            await evidence(page, info, 'image-settings-fallback');
        });
    });

    // Layer 17: a layout saves how the WCS overlay looks; the workspace saves the custom texts and the switches that show them.
    test.describe('WCS overlay', () => {
        let prefs: PreferenceLog;
        test.beforeEach(async ({ page }) => {
            prefs = new PreferenceLog();
            await prefs.install(page);
        });
        // The preferences that give the overlay its starting look. Restoring or editing the overlay never writes them.
        const overlayPreferences = [
            'astColor',
            'astGridVisible',
            'astLabelsVisible',
            'colorbarVisible',
            'colorbarInteractive',
            'colorbarPosition',
            'colorbarWidth',
            'colorbarTicksDensity',
            'colorbarLabelVisible',
        ];
        const overlayWrites = () =>
            prefs.writes.filter((write) =>
                Object.keys(write).some((key) =>
                    overlayPreferences.includes(key),
                ),
            );
        const overlayState = (page: Page) =>
            page.evaluate(() => {
                const app = (window as any).app;
                return {
                    // A workspace keeps the settings that follow the preferences as they are shown.
                    look: app.overlaySettings.toConfig(true),
                    texts: app.overlaySettings.toTextConfig(),
                    titles: app.frames.map(
                        (frame: any) => frame.titleCustomText,
                    ),
                    colorbarLabels: app.frames.map(
                        (frame: any) => frame.colorbarLabelCustomText,
                    ),
                };
            });
        const settingsTab = async (page: Page, name: string) => {
            if (!(await page.locator('.image-view-settings').isVisible()))
                await page
                    .getByTestId('image-view-header-settings-button')
                    .click();
            await page
                .locator('.image-view-settings')
                .getByRole('tab', { name, exact: true })
                .click();
            return page.locator(
                '.image-view-settings [role="tabpanel"][aria-hidden="false"]',
            );
        };
        const closeSettings = async (page: Page) => {
            await new PlaywrightDevPage(page).closeWidget(
                'image-view-floating-settings',
            );
            await expect(page.locator('.image-view-settings')).toBeHidden();
        };
        const field = (panel: Locator, label: RegExp) =>
            panel.locator('.bp6-form-group').filter({
                has: panel
                    .page()
                    .locator('.bp6-label')
                    .filter({
                        hasText: new RegExp(
                            label.source.replace(/\$$/, '\\s*$'),
                            label.flags,
                        ),
                    }),
            });
        const check = (panel: Locator, label: RegExp, checked = true) =>
            field(panel, label)
                .getByRole('checkbox')
                .setChecked(checked, { force: true });
        // The WCS grid is drawn in this color, so the restored grid can be counted on the overlay canvas.
        const gridPixels = (page: Page) =>
            canvasRgbCount(page, '#overlay-canvas', [255, 0, 255], 3);
        // Whether the colorbar is drawn along the top or bottom of the image, instead of at the side.
        const isColorbarAcross = async (page: Page) => {
            const box = await page
                .locator('.colorbar-stage')
                .first()
                .boundingBox();
            return box!.width > box!.height;
        };

        test('Restores how the WCS overlay looks and its custom title and labels from the workspace, without changing the preferences', async ({
            page,
        }, info) => {
            const carta = new PlaywrightDevPage(page);
            await load(page, 'cube.fits');

            let panel = await settingsTab(page, 'Global');
            await field(panel, /^Coordinate system$/)
                .getByRole('combobox')
                .selectOption('FK5');
            panel = await settingsTab(page, 'Title');
            await check(panel, /^Visible$/);
            await check(panel, /^Custom text$/);
            await field(panel, /^Text \(Current image only\)$/)
                .getByRole('textbox')
                .fill('A restored title');
            panel = await settingsTab(page, 'Ticks');
            await check(panel, /^Draw on all edges$/, false);
            panel = await settingsTab(page, 'Grids');
            await check(panel, /^WCS grid$/);
            await check(panel, /^Custom color$/);
            panel = await settingsTab(page, 'Numbers');
            await check(panel, /^Custom format$/);
            await field(panel, /^Format\s*\(X\)$/)
                .getByRole('combobox')
                .selectOption('dms');
            panel = await settingsTab(page, 'Labels');
            await check(panel, /^Custom text$/);
            await field(panel, /^Label text \(X\)$/)
                .getByRole('textbox')
                .fill('Right ascension');
            await field(panel, /^Label text \(Y\)$/)
                .getByRole('textbox')
                .fill('Declination');
            await closeSettings(page);
            // A swatch saves a named color; a custom one gives the grid a color to count.
            await carta.fillSnippetInput(
                'app.overlaySettings.grid.setColor("#ff00ff");',
            );
            await expect.poll(() => gridPixels(page)).toBeGreaterThan(0);

            // Opening another image resets the settings that follow the preferences.
            await load(page, 'matching-cube.fits', true);
            await activate(page, 'cube.fits');
            // Turn the grid on again, so that the workspace saves it.
            await page.evaluate(() =>
                (window as any).app.overlaySettings.grid.setVisible(true),
            );
            const saved = await overlayState(page);
            expect(saved.look).toMatchObject({
                global: { system: 'FK5' },
                title: { isVisible: true },
                ticks: { shouldDrawAll: false },
                grid: {
                    isVisible: true,
                    hasCustomColor: true,
                    color: '#ff00ff',
                },
                numbers: { hasCustomFormat: true, formatX: 'dms' },
            });
            expect(saved.texts).toEqual({
                labels: {
                    hasCustomText: true,
                    customLabelX: 'Right ascension',
                    customLabelY: 'Declination',
                },
                title: { hasCustomText: true },
                colorbar: { hasLabelCustomText: false },
            });
            expect(saved.titles).toEqual([
                'A restored title',
                'matching-cube.fits',
            ]);

            const screen = await settledScreen(page);
            const workspace = await save(page, database);
            const views = imageViews(workspace.layout);
            expect(views[0].widgetSettings.wcsOverlay).toEqual(saved.look);
            expect(workspace.wcsOverlay).toEqual(saved.texts);
            expect(
                workspace.files.map((file: any) => file.titleCustomText),
            ).toEqual(['A restored title', undefined]);

            // Move the session away from what the workspace saved.
            await carta.fillSnippetInput(
                'app.overlaySettings.applyConfig({}); app.overlaySettings.grid.setVisible(false); app.overlaySettings.applyTextConfig(); app.frames[0].setTitleCustomText("cube.fits");',
            );
            await expect.poll(() => gridPixels(page)).toBe(0);

            await openWorkspace(page);
            await expect.poll(() => overlayState(page)).toEqual(saved);
            await expectSameScreen(page, info, screen);
            await activate(page, 'cube.fits');
            await expect.poll(() => gridPixels(page)).toBeGreaterThan(0);
            expect(overlayWrites()).toEqual([]);
            expect(await workspaceWarnings(page)).toEqual([]);
            await evidence(page, info, 'wcs-overlay');
        });

        test('Restores image coordinates for images that are matched spatially in image coordinates, without a warning', async ({
            page,
        }, info) => {
            await load(page, 'cube.fits');
            await load(page, 'matching-cube.fits', true);
            await new PlaywrightDevPage(page).selectMenuItem('Widgets', [
                'Info Panels',
                'Image List Widget',
            ]);
            await page
                .locator('.layer-list-widget')
                .last()
                .getByTestId('image-list-1-matching-xy')
                .click();
            const matchedTo = () =>
                page.evaluate(
                    () =>
                        (window as any).app.frames[1].spatialReference
                            ?.filename,
                );
            await expect.poll(matchedTo).toBe('cube.fits');

            const workspace = await save(page, database);
            // The settings refuse image coordinates while the images are matched, so write them into the saved layout.
            imageViews(
                workspace.layout,
            )[0].widgetSettings.wcsOverlay.global.system = 'CARTESIAN';

            await openWorkspace(page);
            await expect
                .poll(() =>
                    page.evaluate(
                        () => (window as any).app.overlaySettings.global.system,
                    ),
                )
                .toBe('CARTESIAN');
            expect(await matchedTo()).toBe('cube.fits');
            expect(await workspaceWarnings(page)).toEqual([]);
            await evidence(page, info, 'wcs-overlay-image-coordinates');
        });

        test('Restores each image in the system of its file in AUTO, when the restore loads another image last', async ({
            page,
        }, info) => {
            const systems = () =>
                page.evaluate(() =>
                    (window as any).app.frames.map(
                        (frame: any) => frame.shownSky.system,
                    ),
                );
            await load(page, 'disk_0.fits');
            await load(page, 'dice_four.fits', true);
            await expect.poll(systems).toEqual(['FK5', 'ICRS']);
            // Put the ICRS image first in the list. The restore opens the images in the order of the list, so the FK5 image is loaded last.
            await page.evaluate(() =>
                (window as any).app.reorderFrame(1, 0, 1),
            );
            await expect
                .poll(() =>
                    page.evaluate(() =>
                        (window as any).app.frames.map(
                            (frame: any) => frame.filename,
                        ),
                    ),
                )
                .toEqual(['dice_four.fits', 'disk_0.fits']);
            expect(await systems()).toEqual(['ICRS', 'FK5']);

            const workspace = await save(page, database);
            expect(
                workspace.files.map((file: any) => file.source.filename),
            ).toEqual(['dice_four.fits', 'disk_0.fits']);
            const { global } = imageViews(workspace.layout)[0].widgetSettings
                .wcsOverlay;
            expect(global).toMatchObject({
                system: 'AUTO',
                defaultSystem: 'ICRS',
            });
            expect(global).not.toHaveProperty('defaultEquinox');
            expect(global).not.toHaveProperty('defaultEpoch');
            // Older versions saved these two. Their values are ignored.
            Object.assign(global, {
                defaultEquinox: 'B1875.0',
                defaultEpoch: '9999.5',
            });

            await openWorkspace(page);
            await expect
                .poll(() =>
                    page.evaluate(() =>
                        (window as any).app.frames.map(
                            (frame: any) => frame.filename,
                        ),
                    ),
                )
                .toEqual(['dice_four.fits', 'disk_0.fits']);
            await expect.poll(systems).toEqual(['ICRS', 'FK5']);
            expect(
                await page.evaluate(
                    () => (window as any).app.frames[1].shownSky.equinox,
                ),
            ).toBe('2000.0');
            expect(
                await page.evaluate(
                    () => (window as any).app.overlaySettings.global.system,
                ),
            ).toBe('AUTO');
            expect(await workspaceWarnings(page)).toEqual([]);
            await evidence(page, info, 'wcs-overlay-auto-system');
        });

        test('Leaves the WCS overlay out of a saved layout, and leaves the overlay alone when the layout is applied', async ({
            page,
        }, info) => {
            // Answer the layout save in the browser, so that no layout reaches the shared backend.
            const savedLayouts: any[] = [];
            await page.route('**/database/layout', async (route) => {
                if (route.request().method() !== 'PUT') return route.fallback();
                savedLayouts.push(route.request().postDataJSON());
                await route.fulfill({ json: { success: true } });
            });
            const carta = new PlaywrightDevPage(page);
            await load(page, 'cube.fits');
            await carta.fillSnippetInput(
                'app.overlaySettings.title.setVisible(true);',
            );

            await page
                .getByRole('menuitem', { name: 'View', exact: true })
                .click();
            await page.getByRole('menuitem', { name: 'Layout' }).click();
            const table = page.getByTestId('layout-table');
            await table.getByPlaceholder('New layout name').fill('Overlay E2E');
            await table.getByRole('button', { name: 'Save' }).click();
            await expect.poll(() => savedLayouts.length).toBe(1);
            expect(
                imageViews(savedLayouts[0].layout)[0].widgetSettings
                    ?.wcsOverlay,
            ).toBeUndefined();
            await page.keyboard.press('Escape');
            await page.keyboard.press('Escape');
            await expect(table).toBeHidden();

            const overlay = () =>
                page.evaluate(() => {
                    const settings = (window as any).app.overlaySettings;
                    return {
                        title: settings.title.isVisible,
                        grid: settings.grid.isVisible,
                        color: settings.global.color,
                    };
                });
            await page.evaluate(() => {
                const preferences = (window as any).app.preferenceStore;
                preferences.setPreference('astGridVisible', true);
                preferences.setPreference('astColor', '#00ffff');
            });
            // v6: a preference change does not reach the open session.
            await expect
                .poll(overlay)
                .toEqual({ title: true, grid: false, color: 'auto-blue' });
            await page.evaluate(() => {
                const app = (window as any).app;
                app.overlaySettings.title.setVisible(false);
                app.layoutStore.applyLayout('Overlay E2E');
            });
            // A regular layout leaves the overlay alone.
            await expect
                .poll(overlay)
                .toEqual({ title: false, grid: false, color: 'auto-blue' });
            // v6: the preferences reach the overlay when an image opens.
            await load(page, 'matching-cube.fits', true);
            await expect
                .poll(overlay)
                .toEqual({ title: false, grid: true, color: '#00ffff' });
            await evidence(page, info, 'wcs-overlay-saved-layout');
        });

        test('Leaves the WCS overlay alone when a preset layout is applied', async ({
            page,
        }) => {
            await load(page, 'cube.fits');
            await new PlaywrightDevPage(page).fillSnippetInput(
                'app.overlaySettings.title.setVisible(true); app.overlaySettings.grid.setVisible(true); app.overlaySettings.labels.setCustomText(true);',
            );

            await new PlaywrightDevPage(page).applyLayout(LayoutName.Default);

            await expect
                .poll(() =>
                    page.evaluate(() => {
                        const overlay = (window as any).app.overlaySettings;
                        return {
                            title: overlay.title.isVisible,
                            grid: overlay.grid.isVisible,
                            customLabels: overlay.labels.hasCustomText,
                        };
                    }),
                )
                // A preset layout leaves the overlay, the custom texts and their switches alone.
                .toEqual({ title: true, grid: true, customLabels: true });
            expect(overlayWrites()).toEqual([]);
        });

        test('Uses the user default for each overlay setting a workspace leaves out, not what an earlier workspace showed', async ({
            page,
        }) => {
            await load(page, 'cube.fits');
            const look = () =>
                page.evaluate(() => {
                    const overlay = (window as any).app.overlaySettings;
                    return {
                        color: overlay.global.color,
                        grid: overlay.grid.isVisible,
                        title: overlay.title.isVisible,
                        colorbarPosition: overlay.colorbar.position,
                        colorbarWidth: overlay.colorbar.width,
                    };
                });
            const defaults = await look();
            await new PlaywrightDevPage(page).fillSnippetInput(
                'const o = app.overlaySettings; o.global.setColor("auto-red"); o.grid.setVisible(!o.grid.isVisible); o.title.setVisible(true); o.colorbar.setPosition("top"); o.colorbar.setWidth(30);',
            );
            const shown = {
                color: 'auto-red',
                grid: !defaults.grid,
                title: true,
                colorbarPosition: 'top',
                colorbarWidth: 30,
            };
            await expect.poll(look).toEqual(shown);
            await save(page, database, 'full');

            const settingsOf = (name: string) =>
                imageViews(database.copy('full', name).layout)[0]
                    .widgetSettings;
            const partial = settingsOf('partial');
            delete partial.wcsOverlay.global.color;
            delete partial.wcsOverlay.grid.isVisible;
            delete partial.wcsOverlay.title;
            delete partial.wcsOverlay.colorbar.position;
            delete partial.wcsOverlay.colorbar.width;
            delete settingsOf('none').wcsOverlay;
            prefs.clear();

            // Each workspace opens after the full one, so keeping what the session showed would show.
            for (const name of ['partial', 'none']) {
                await openWorkspace(page, 'full');
                await expect.poll(look, { message: name }).toEqual(shown);
                await openWorkspace(page, name);
                await expect.poll(look, { message: name }).toEqual(defaults);
                expect(await workspaceWarnings(page)).toEqual([]);
            }
            expect(overlayWrites()).toEqual([]);
        });

        test('Restores the colorbar and the custom colorbar label of each image from the workspace', async ({
            page,
        }, info) => {
            const carta = new PlaywrightDevPage(page);
            await load(page, 'cube.fits');
            expect(await isColorbarAcross(page)).toBe(false);

            const panel = await settingsTab(page, 'Colorbar');
            await field(panel, /^Position$/)
                .getByRole('combobox')
                .selectOption('top');
            const width = field(panel, /^Width/).getByRole('spinbutton');
            await width.fill('30');
            await width.press('Tab');
            await check(panel, /^Label$/);
            await check(panel, /^Label custom text$/);
            await field(panel, /^Label text$/)
                .getByRole('textbox')
                .fill('Flux density');
            await closeSettings(page);
            await expect.poll(() => isColorbarAcross(page)).toBe(true);

            const saved = await overlayState(page);
            expect(saved.look.colorbar).toMatchObject({
                position: 'top',
                width: 30,
                isLabelVisible: true,
            });
            expect(saved.texts.colorbar).toEqual({ hasLabelCustomText: true });
            expect(saved.colorbarLabels).toEqual(['Flux density']);

            const screen = await settledScreen(page);
            const workspace = await save(page, database);
            expect(
                imageViews(workspace.layout)[0].widgetSettings.wcsOverlay
                    .colorbar,
            ).toEqual(saved.look.colorbar);
            expect(workspace.files[0].colorbarLabelCustomText).toBe(
                'Flux density',
            );

            await carta.fillSnippetInput(
                'app.overlaySettings.applyConfig({}); app.overlaySettings.colorbar.setPosition("right"); app.overlaySettings.colorbar.setWidth(15); app.overlaySettings.colorbar.setLabelVisible(false); app.overlaySettings.applyTextConfig(); app.frames[0].setColorbarLabelCustomText(app.frames[0].defaultColorbarLabelText);',
            );
            await expect.poll(() => isColorbarAcross(page)).toBe(false);

            await openWorkspace(page);
            await expect.poll(() => overlayState(page)).toEqual(saved);
            await expect.poll(() => isColorbarAcross(page)).toBe(true);
            await expect(page.locator('.colorbar-stage').first()).toBeVisible();
            expect(overlayWrites()).toEqual([]);
            expect(await workspaceWarnings(page)).toEqual([]);
            await expectSameScreen(page, info, screen);
            await evidence(page, info, 'wcs-overlay-colorbar');
        });
    });

    test.describe('Generated images', () => {
        const snippet = (page: Page, code: string) =>
            new PlaywrightDevPage(page).fillSnippetInput(code);
        // CARTA.Moment values, as a workspace saves them.
        const INTEGRATED = 1;
        const MAXIMUM = 9;
        // What a generated image looks like to the user, with its matching named by file.
        async function shown(page: Page) {
            const frames = await getFrames(page);
            return frames.map(
                ({ id, matching, moments, requesting, headers, ...frame }) => ({
                    ...frame,
                    matchedTo: frames.find((other) => other.id === matching)
                        ?.filename,
                }),
            );
        }
        // Where a generated image sits on the image it was made of.
        async function referencePixel(page: Page, filename: string) {
            const frame = (await getFrames(page)).find(
                (f) => f.filename === filename,
            )!;
            const value = (name: string) => {
                const pixel = Number(
                    frame.headers.find((h) => h.name === name)?.value,
                );
                expect(Number.isFinite(pixel), `${filename} ${name}`).toBe(
                    true,
                );
                return pixel;
            };
            return {
                width: frame.width,
                height: frame.height,
                crpix: [value('CRPIX1'), value('CRPIX2')],
            };
        }
        async function displayOf(page: Page, filename: string) {
            return page.evaluate((filename) => {
                const config = (window as any).app.frames.find(
                    (frame: any) => frame.filename === filename,
                ).renderConfig;
                return {
                    colorMap: config.colorMap,
                    scaleMin: config.scaleMinVal,
                    scaleMax: config.scaleMaxVal,
                };
            }, filename);
        }
        const activeImage = (page: Page) =>
            page.evaluate(() => (window as any).app.activeFrame?.filename);
        // What is drawn at the centre of the view an image is shown in, once it is drawn. Read off the
        // canvas rather than with the cursor: no cursor is sent for an image about to be closed.
        async function centreRgb(page: Page, filename: string) {
            await activate(page, filename);
            await page.mouse.move(0, 0);
            const centre = await page.evaluate(() => {
                const frame = (window as any).app.activeFrame;
                const info = (frame.spatialReference ?? frame).frameInfo
                    .fileInfoExtended;
                return {
                    x: Math.floor(info.width / 2),
                    y: Math.floor(info.height / 2),
                };
            });
            await expect
                .poll(
                    async () =>
                        (await renderedPixelRgb(page, centre.x, centre.y))[3],
                )
                .toBe(255);
            return renderedPixelRgb(page, centre.x, centre.y);
        }
        // Start a new session, so whatever comes back is made again by the restore. Reloading rather
        // than closing the images: a cursor the backend takes for a moment image as it closes can
        // bring the backend down.
        async function clearSession(page: Page) {
            await page.mouse.move(0, 0);
            await new PlaywrightDevPage(page).goto();
            await page
                .getByTestId('file-browser-dialog-header-close-button')
                .click();
            expect(await getFrames(page)).toEqual([]);
            // The tests turn on code snippets only in memory, and the reload turns them off. Turn them
            // on again, so that the menu bar looks the same as before the reload.
            await page.evaluate(() =>
                (window as any).app.preferenceStore.preferences.set(
                    'codeSnippetsEnabled',
                    true,
                ),
            );
        }
        const loading = (page: Page) =>
            page.evaluate(() => (window as any).app.isLoadingWorkspace);

        test('Makes moment images again over the restored region, as they were shown', async ({
            page,
        }, info) => {
            await openMoments(page);
            await snippet(
                page,
                `const r=await app.frames[0].regionSet.addRegionAsync(3, [{x:8,y:8},{x:6,y:6}], 0, 'Moment ROI'); app.frames[0].regionSet.setFocusedRegion(r);`,
            );
            await momentControl(page, 'region-dropdown').selectOption({
                label: 'Moment ROI',
            });
            // The plane of the cube when the moments are made, which each request records.
            const cubePlane = await page.evaluate(() => {
                const cube = (window as any).app.frames[0];
                return {
                    channel: cube.chosen.channel,
                    stokes: cube.chosen.stokes,
                };
            });
            const maps = await generate(page, ['-1', '0', '8']);
            const name = (suffix: string) =>
                maps.find((map) => map.filename.endsWith(`.moment.${suffix}`))!
                    .filename;
            const [mean, integrated, maximum] = [
                name('average'),
                name('integrated'),
                name('maximum'),
            ];
            // A second request that keeps the first one's images: the backend numbers its name.
            await setSwitch(page, 'Keep previous moment image(s)', true);
            const [kept] = await generate(page, ['8'], 'cube.fits', true);
            expect(kept.filename).toBe(`${maximum}1`);
            // A closed moment image is not made again.
            await snippet(
                page,
                `app.closeFile(app.frames.find(f => f.filename === ${JSON.stringify(mean)}), false);`,
            );
            await snippet(
                page,
                `const c = app.frames.find(f => f.filename === ${JSON.stringify(maximum)}).renderConfig; c.setColorMap("viridis"); c.setCustomScale(2, 20);`,
            );
            const display = await displayOf(page, maximum);
            expect(display).toEqual({
                colorMap: 'viridis',
                scaleMin: 2,
                scaleMax: 20,
            });
            // The 6×6 rectangle about (8, 8) takes pixels 5 to 11.
            const placement = await referencePixel(page, maximum);
            expect(placement.width).toBe(7);
            expect(placement.height).toBe(7);
            const value = await centreRgb(page, maximum);
            expect(await activeImage(page)).toBe(maximum);
            const before = await shown(page);
            expect(before.map((frame) => frame.filename)).toEqual([
                'cube.fits',
                integrated,
                maximum,
                kept.filename,
            ]);

            const screen = await settledScreen(page);
            const workspace = await save(page, database);
            expect(
                workspace.files.map((file: any) => file.source.filename),
            ).toEqual(['cube.fits']);
            // The settings panel of the spectral profiler is open on the Moments tab.
            expect(workspace.openWidgetSettings).toEqual([
                expect.objectContaining({
                    widgetType: 'spectral-profiler',
                    title: 'Z Profile',
                }),
            ]);
            const regionId = workspace.files[0].regionsSet.regions[0].id;
            const requested = {
                type: 'moment',
                sourceImageId: workspace.files[0].id,
                regionId,
                // The shape that the region had when the moments were made, on the image of the region.
                regionShape: {
                    imageId: workspace.files[0].id,
                    regionType: 3,
                    controlPoints: [
                        { x: 8, y: 8 },
                        { x: 6, y: 6 },
                    ],
                    rotation: 0,
                },
                channelRange: { min: 0, max: 4 },
                mask: 0,
                pixelRange: { min: 0, max: 1 },
                plane: cubePlane,
                // RESTFRQ of cube.fits, in Hz.
                restFreq: 1e9,
            };
            expect(
                workspace.generatedImages.map(({ request }: any) => request),
            ).toEqual([
                { ...requested, moments: [INTEGRATED, MAXIMUM] },
                { ...requested, moments: [MAXIMUM] },
            ]);
            expect(
                workspace.generatedImages.map(({ images }: any) =>
                    images.map((image: any) => [image.name, image.moment]),
                ),
            ).toEqual([
                [
                    [integrated, INTEGRATED],
                    [maximum, MAXIMUM],
                ],
                [[kept.filename, MAXIMUM]],
            ]);
            expect(
                workspace.generatedImages
                    .flatMap(({ images }: any) => images)
                    .some((image: any) => 'source' in image),
            ).toBe(false);

            await clearSession(page);
            const restoreStart = gate.mark();
            gate.keepBodies(frontendEvent.momentCalculation);
            await openWorkspace(page);
            await expect.poll(() => shown(page)).toEqual(before);
            // The image saved in front is in front again.
            expect(await activeImage(page)).toBe(maximum);
            // Cropped to the restored region: the same size at the same place on the cube.
            expect(await referencePixel(page, maximum)).toEqual(placement);
            expect(await displayOf(page, maximum)).toEqual(display);
            await expect
                .poll(() => centreRgb(page, maximum), { timeout: 30_000 })
                .toEqual(value);
            expect(await workspaceWarnings(page)).toEqual([]);
            // Each request names the image and the shape of the region. The region does not need to
            // be known to the backend, so nothing is asked about it first.
            const fileId = await page.evaluate(
                () => (window as any).app.frames[0].frameInfo.fileId,
            );
            const traffic = gate.trafficSince(restoreStart);
            const momentRequests = traffic.filter(
                ({ direction, event }) =>
                    direction === 'sent' &&
                    event === frontendEvent.momentCalculation,
            );
            expect(
                momentRequests.map(({ body }) => {
                    const { region, restFreq, moments, ...request } =
                        decodeMomentCalculation(body!);
                    return {
                        fileId: request.fileId,
                        region,
                        restFreq,
                        moments,
                    };
                }),
            ).toEqual(
                [[INTEGRATED, MAXIMUM], [MAXIMUM]].map((moments) => ({
                    fileId,
                    region: {
                        regionType: 3,
                        controlPoints: [
                            { x: 8, y: 8 },
                            { x: 6, y: 6 },
                        ],
                        rotation: 0,
                        referenceFileId: fileId,
                    },
                    restFreq: 1e9,
                    moments,
                })),
            );

            await expectSameScreen(page, info, screen);
            // With the region gone, its requests are still saved with the shape that the region had.
            await snippet(
                page,
                `app.frames[0].regionSet.deleteRegion(app.frames[0].regionSet.regions.find(r => r.name === 'Moment ROI'));`,
            );
            const afterDelete = await save(page, database, 'after-delete');
            expect(
                afterDelete.generatedImages.map(({ request }: any) => request),
            ).toEqual(
                workspace.generatedImages.map(({ request }: any) => request),
            );
            expect(
                (await workspaceWarnings(page)).filter((warning: string) =>
                    warning.startsWith('Could not save'),
                ),
            ).toEqual([]);
            // Reopened, the moments are made again over the saved shape, though no region is restored.
            await clearSession(page);
            await openWorkspace(page, 'after-delete');
            await expect
                .poll(async () =>
                    (await shown(page)).map((frame) => frame.filename),
                )
                .toEqual(before.map((frame) => frame.filename));
            expect(await referencePixel(page, maximum)).toEqual(placement);
            await expect
                .poll(() => centreRgb(page, maximum), { timeout: 30_000 })
                .toEqual(value);
            // The moment settings of the spectral profiler went back to the active region when the region was deleted.
            expect(await workspaceWarnings(page)).toEqual([]);
        });

        test('Skips making moment images again and restores the rest', async ({
            page,
        }, info) => {
            await openMoments(page);
            await generate(page, ['0']);
            await save(page, database);
            await clearSession(page);

            // Hold the backend's answer, so the restore waits on it.
            gate.arm(backendEvent.momentCalculationAck);
            await new PlaywrightDevPage(page).selectMenuItem(
                'File',
                'Open Workspace',
            );
            const dialog = workspaceDialog(page);
            await dialog
                .locator('.filename-cell')
                .getByText('roundtrip', { exact: true })
                .click();
            await dialog
                .getByRole('button', { name: 'Open', exact: true })
                .click();
            const progress = page.locator('.workspace-restore-dialog');
            await expect(progress).toContainText(
                'Making the moment images of cube.fits',
            );
            // The answer is held, so the backend has made the image before Skip is pressed.
            await expect.poll(() => gate.pending).toBe(1);
            const skip = progress.getByTestId('workspace-restore-skip-button');
            await expect(skip).toHaveText('Skip');
            await skip.click();
            await expect(progress).toBeHidden();
            await expect.poll(() => loading(page)).toBe(false);
            expect(
                (await getFrames(page)).map((frame) => frame.filename),
            ).toEqual(['cube.fits']);
            // The widgets that showed the moment image fall back to the active one, and say so. These are
            // the widgets of the layout `openMoments` arranges, which follow the image in front.
            expect(await workspaceWarnings(page)).toEqual([
                'Skipped making the moment images of cube.fits',
                // The cursor was on the moment image, which was in front.
                'The cursor was not put back where it was, because the image that it was on is not in front',
                'Could not fully restore the widget spatial-profiler-0: the image it showed was not restored, so it shows the active image',
                'Could not fully restore the widget spatial-profiler-1: the image it showed was not restored, so it shows the active image',
                'Could not fully restore the widget render-config-0: the image it showed was not restored, so it shows the active image',
            ]);
            // The report lists the widgets under the skipped request, by their titles.
            const item = page
                .getByTestId('workspace-restore-report-left-out')
                .locator('li.left-out-item');
            await expect(item.locator(':scope > .issue')).toHaveText([
                /^The moment images of cube\.fitsSkipped$/,
            ]);
            await expect(
                item.getByTestId('workspace-restore-report-consequences'),
            ).toContainText(
                'Widgets that followed it as the active image now show another image',
            );
            await expect(item.locator('.widget-titles .bp6-tag')).toHaveText([
                /Profile/,
                /Profile/,
                'Render Configuration',
            ]);
            await expect(
                page.getByTestId('workspace-restore-report-changed'),
            ).toHaveCount(0);
            await info.attach('restore-report-moments', {
                body: await page
                    .locator('.workspace-restore-report-dialog')
                    .screenshot(),
                contentType: 'image/png',
            });

            // The image the backend made for the skipped request is closed there, and never shown.
            const releasedAt = gate.mark();
            gate.release();
            await expect
                .poll(() =>
                    gate
                        .trafficSince(releasedAt)
                        .some(
                            (message) =>
                                message.direction === 'sent' &&
                                message.event === frontendEvent.closeFile,
                        ),
                )
                .toBe(true);
            await expect
                .poll(() =>
                    page.evaluate(() => (window as any).app.isFileLoading),
                )
                .toBe(false);
            expect(
                (await getFrames(page)).map((frame) => frame.filename),
            ).toEqual(['cube.fits']);
            expect(
                await page.evaluate(() =>
                    (window as any).app.logStore.logEntries.some((entry: any) =>
                        entry.message.startsWith(
                            'Loaded file cube.fits.moment',
                        ),
                    ),
                ),
            ).toBe(false);
        });

        test('Fits an image again for the model image it showed, and restores the fit result and the Image Fitting settings', async ({
            page,
        }, info) => {
            test.setTimeout(180_000);
            await new PlaywrightDevPage(page).goto();
            await load(page, 'Gaussian_triple.fits');
            // Fit three components over the whole image, with the initial values generated.
            await snippet(
                page,
                `const s=app.imageFittingStore; s.setSelectedRegionId(-1); s.setComponents(3); s.setSolverType(0); s.fitImage();`,
            );
            await expect
                .poll(
                    () =>
                        page.evaluate(
                            () => (window as any).app.frames[0].fittingResult,
                        ),
                    { timeout: 90_000 },
                )
                .toContain('Component #3:');
            await expect
                .poll(async () => (await getFrames(page)).length)
                .toBe(3);
            const fitted = () =>
                page.evaluate(() => {
                    const app = (window as any).app;
                    const frame = app.frames[0];
                    const store = app.imageFittingStore;
                    return {
                        result: frame.fittingResult,
                        log: frame.fittingLog,
                        ellipses: JSON.parse(
                            JSON.stringify(frame.fittingResultRegionParams),
                        ),
                        model: frame.fittingModelImage?.filename,
                        residual: frame.fittingResidualImage?.filename,
                        settings: store.toWorkspaceConfig(
                            undefined,
                            store.selectedRegionId,
                        ),
                    };
                });
            const before = await fitted();
            expect(before.ellipses).toHaveLength(3);
            // A closed image is not made again.
            await snippet(
                page,
                `app.closeFile(app.frames.find(f => f.filename === ${JSON.stringify(before.residual)}), false);`,
            );
            const images = (await getFrames(page)).map(
                (frame) => frame.filename,
            );
            expect(images).toEqual(['Gaussian_triple.fits', before.model]);

            const screen = await settledScreen(page);
            const workspace = await save(page, database);
            expect(workspace.generatedImages).toEqual([
                {
                    request: expect.objectContaining({
                        type: 'fitting',
                        sourceImageId: workspace.files[0].id,
                        regionId: -1,
                        // The background offset is fixed by default.
                        fixedParams: [...Array(18).fill(false), true],
                        solver: 0,
                    }),
                    images: [
                        expect.objectContaining({
                            name: before.model,
                            fittingImage: 'model',
                        }),
                    ],
                },
            ]);
            // The initial values were generated, so the request saves them as null.
            expect(workspace.generatedImages[0].request.components[0]).toEqual({
                center: { x: null, y: null },
                amp: null,
                fwhm: { x: null, y: null },
                pa: null,
            });
            expect(workspace.files[0].fitResult).toEqual({
                result: before.result,
                log: before.log,
                ellipses: before.ellipses.map((ellipse: any) => ({
                    center: ellipse.points[0],
                    size: ellipse.points[1],
                    rotation: ellipse.rotation,
                })),
            });
            expect(workspace.imageFitting).toEqual(before.settings);

            await clearSession(page);
            await openWorkspace(page);
            await expect
                .poll(
                    async () =>
                        (await getFrames(page)).map((frame) => frame.filename),
                    { timeout: 90_000 },
                )
                .toEqual(images);
            const after = await fitted();
            expect(after).toEqual({ ...before, residual: undefined });
            expect(await workspaceWarnings(page)).toEqual([]);
            // The X and Y profilers can show every top axis label after the open, and every other label before
            // the save. Which labels they show depends on the size that the plot had before, not on the workspace.
            await expectSameScreen(page, info, screen, {
                maxDiffRatio: 0.0015,
            });
            await new PlaywrightDevPage(page).selectMenuItem(
                'View',
                'Image Fitting',
            );
            await expect(
                page.getByTestId('image-fitting-result-tab'),
            ).toContainText('Component #3:');
            await evidence(page, info, 'image-fitting');
        });

        test('Puts a moment image in front again when later requests made other images', async ({
            page,
        }) => {
            await openMoments(page);
            const maps = await generate(page, ['-1', '0']);
            const mean = maps.find((map) =>
                map.filename.endsWith('.moment.average'),
            )!.filename;
            await snippet(
                page,
                `const frame=app.frames[0]; const cut=await frame.regionSet.addRegionAsync(1, [{x:3,y:3},{x:12,y:10}], 0, 'PV cut'); await app.requestPV({fileId: frame.frameInfo.fileId, regionId: cut.regionId, width: 3, reverse: false, keep: false}, frame, false);`,
            );
            await expect
                .poll(async () => (await getFrames(page)).length)
                .toBe(4);
            // The PV image came last. Click the first moment image in the Image List.
            await activate(page, mean);

            await save(page, database);
            await clearSession(page);
            await openWorkspace(page);
            await expect
                .poll(async () => (await getFrames(page)).length, {
                    timeout: 30_000,
                })
                .toBe(4);
            expect(await activeImage(page)).toBe(mean);
            expect(await workspaceWarnings(page)).toEqual([]);
        });

        test('Makes a PV image again along the restored cut, and reports what it cannot make', async ({
            page,
        }, info) => {
            await new PlaywrightDevPage(page).goto();
            await load(page, 'cube.fits');
            // The plane of the cube when the PV image is made, which the request records.
            const cubePlane = await page.evaluate(() => {
                const cube = (window as any).app.frames[0];
                return {
                    channel: cube.chosen.channel,
                    stokes: cube.chosen.stokes,
                };
            });
            await snippet(
                page,
                `const frame=app.frames[0]; const cut=await frame.regionSet.addRegionAsync(1, [{x:3,y:3},{x:12,y:10}], 0, 'PV cut'); await app.requestPV({fileId: frame.frameInfo.fileId, regionId: cut.regionId, width: 3, reverse: false, keep: false}, frame, false);`,
            );
            await expect
                .poll(async () => (await getFrames(page)).length)
                .toBe(2);
            const pv = (await getFrames(page))[1];
            expect(pv.isPVImage).toBe(true);
            const value = await centreRgb(page, pv.filename);
            expect(await activeImage(page)).toBe(pv.filename);
            const before = await shown(page);

            const screen = await settledScreen(page);
            const workspace = await save(page, database);
            const cut = workspace.files[0].regionsSet.regions.find(
                (region: any) => region.name === 'PV cut',
            );
            expect(workspace.generatedImages).toEqual([
                {
                    request: {
                        type: 'pv',
                        sourceImageId: workspace.files[0].id,
                        regionId: cut.id,
                        // The shape that the cut had when the PV image was made. A line is drawn
                        // with a rotation that follows its direction.
                        regionShape: {
                            imageId: workspace.files[0].id,
                            regionType: 1,
                            controlPoints: [
                                { x: 3, y: 3 },
                                { x: 12, y: 10 },
                            ],
                            rotation: expect.any(Number),
                        },
                        width: 3,
                        reverse: false,
                        plane: cubePlane,
                    },
                    images: [
                        expect.objectContaining({
                            id: expect.any(Number),
                            name: pv.filename,
                        }),
                    ],
                },
            ]);

            await clearSession(page);
            await openWorkspace(page);
            await expect.poll(() => shown(page)).toEqual(before);
            expect(await activeImage(page)).toBe(pv.filename);
            await expect
                .poll(() => centreRgb(page, pv.filename), { timeout: 30_000 })
                .toEqual(value);
            expect(await workspaceWarnings(page)).toEqual([]);
            await expectSameScreen(page, info, screen);

            // A cut that was not restored, with the shape that it had: the PV image is made over the shape.
            const shapeOnly = database.copy('roundtrip', 'shape-only');
            shapeOnly.generatedImages[0].request.regionId = 999;
            await clearSession(page);
            await openWorkspace(page, 'shape-only');
            await expect
                .poll(async () =>
                    (await getFrames(page)).map((frame) => frame.filename),
                )
                .toEqual(['cube.fits', pv.filename]);
            await expect
                .poll(() => centreRgb(page, pv.filename), { timeout: 30_000 })
                .toEqual(value);
            expect(await workspaceWarnings(page)).toEqual([]);

            // A cut that was not restored, and a query this version cannot read.
            const broken = database.copy('roundtrip', 'broken');
            broken.generatedImages[0].request.regionId = 999;
            // Without a saved shape, as in a workspace saved before shapes were saved.
            delete broken.generatedImages[0].request.regionShape;
            broken.generatedImages.push({
                request: {
                    type: 'hips',
                    survey: 'CDS/P/DSS2/red',
                    width: 100,
                    height: 100,
                    object: 'M17',
                    fov: 1,
                    coordsys: 'icrs',
                    projection: 'NOPE',
                    rotationAngle: 0,
                },
                images: [{ id: 90, name: 'DSS2.fits' }],
            });
            await clearSession(page);
            await openWorkspace(page, 'broken');
            expect(
                (await getFrames(page)).map((frame) => frame.filename),
            ).toEqual(['cube.fits']);
            // The query is made with the images, so it is reported first.
            const warnings = await workspaceWarnings(page);
            expect(
                warnings.filter((warning: string) =>
                    warning.startsWith('Could not make'),
                ),
            ).toEqual([
                'Could not make the HiPS image of CDS/P/DSS2/red: the query is not one this version can read',
                'Could not make the PV image of cube.fits: the region it is made over was not restored',
            ]);
            expect(
                warnings
                    .filter(
                        (warning: string) =>
                            !warning.startsWith('Could not make') &&
                            // The cursor was on the PV image, which was in front.
                            !warning.startsWith('The cursor was not put back'),
                    )
                    .every((warning: string) =>
                        warning.endsWith('so it shows the active image'),
                    ),
            ).toBe(true);
        });
    });
});
