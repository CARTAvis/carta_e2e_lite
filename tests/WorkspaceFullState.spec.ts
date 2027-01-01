import { expect, test, type Page } from '../fixtures';
import {
    control as momentControl,
    generate,
    load,
    open as openMoments,
    PlaywrightDevPage,
    previewButton,
    previewWidget,
    pvCutDropdown,
} from '../utilities';
import {
    UNKEPT_STATE,
    WorkspaceDatabase,
    importCatalog,
    openWorkspace,
    roundTripAcrossSessions,
    save,
    sessionState,
    start,
    stateDifferences,
    workspaceWarnings,
    expectBackendStoresUserData,
    PreferenceStore,
} from './helpers/workspace';

/**
 * The stored preferences of the user who opens the workspace. Each differs from the default, so a
 * value that the restore takes from the preferences of the opener, not from the workspace, shows.
 */
const OPENER_PREFERENCES = {
    regionColor: '#00ff00',
    regionLineWidth: 4,
    annotationColor: '#ff00ff',
    colormap: 'viridis',
    scaling: 2,
    percentile: 95,
    nanColorHex: '#ff0000',
    contourColor: '#00ffff',
    contourThickness: 3,
    astColor: 'auto-red',
    astGridVisible: false,
    astLabelsVisible: false,
    colorbarVisible: false,
    beamColor: '#ffff00',
    wcsType: 'degrees',
    zoomMode: 'full',
    autoWCSMatching: 3,
    pixelGridVisible: true,
};

// Each test builds a session, saves it, opens it in a new session of a user with other
// preferences, and compares what the stores hold before and after. A value that no test names
// shows here too.
test.beforeAll(async ({ cartaBackend }) => {
    await expectBackendStoresUserData(cartaBackend.url);
});

test.describe('Workspace full state', () => {
    test.setTimeout(120_000);
    let database: WorkspaceDatabase;
    test.beforeEach(async ({ page }) => {
        await new PreferenceStore().install(page);
        page.setDefaultTimeout(10_000);
        database = new WorkspaceDatabase();
        await database.install(page);
        await new PlaywrightDevPage(page).goto();
    });

    /** Runs code in the app. */
    const run = (page: Page, code: string) =>
        page.evaluate(`(async () => { const app = window.app; ${code} })()`);

    /** Opens two matched images, and changes their render settings, view, contours and regions. */
    const buildMatchedImages = async (page: Page) => {
        await load(page, 'cube.fits');
        await load(page, 'matching-cube.fits', true);
        await run(
            page,
            `const [first, second] = app.frames;
            await app.setSpatialMatchingEnabled(second, true);
            app.setSpectralMatchingEnabled(second, true);
            first.renderConfig.setColorMap('magma');
            first.renderConfig.setScaling(3);
            first.renderConfig.setGamma(1.5);
            first.renderConfig.setCustomScale(1, 5);
            second.renderConfig.setColorMap('cubehelix');
            second.renderConfig.setInverted(true);
            first.setZoom(3, true);
            first.setChannels(2, 0, true);
            const region = await first.regionSet.addRegionAsync(3, [{x: 5, y: 5}, {x: 4, y: 3}], 30, 'Box');
            region.setColor('#123456');
            region.setLineWidth(3);
            region.setDashLength(2);
            await first.regionSet.addRegionAsync(4, [{x: 8, y: 8}, {x: 2, y: 3}], 0, 'Ellipse');
            first.renderConfig.setClipRegion(first.regionSet.regions.find(region => region.name === 'Ellipse').regionId);
            const contour = first.contourConfig;
            contour.setContourConfiguration([1, 2, 3], 0, 1);
            contour.setColor('#ff8800');
            first.applyContours();
            app.updateActiveImageByFrame(first);`,
        );
        // Compare the session once the histogram of the new channel is there.
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.frames[0].shown?.channel,
                ),
            )
            .toBe(2);
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        !!(window as any).app.frames[0].renderConfig
                            .clipRegionHistogram,
                ),
            )
            .toBe(true);
    };

    test('Gives back two matched images with their render settings, view, contours and regions', async ({
        page,
    }) => {
        await buildMatchedImages(page);
        expect(
            await roundTripAcrossSessions(page, database, {
                preferences: OPENER_PREFERENCES,
            }),
        ).toEqual([]);
    });

    test('Gives back a color blend in front, and a catalog with its styles and table settings', async ({
        page,
    }) => {
        await start(page);
        await importCatalog(page);
        await load(page, 'HD163296_13CO_2-1_subimage.fits', true);
        await load(page, 'HD163296_C18O_2-1_subimage.fits', true);
        await run(
            page,
            `const display = [...app.catalogStore.catalogProfileStores.keys()].map(id => app.catalogStore.getCatalogDisplayStore(id))[0];
            display.setCatalogColor('#ff8800');
            display.setCatalogSize(12);
            const [, second, third] = app.frames;
            third.renderConfig.setColorMap('viridis');
            const blend = app.imageViewConfigStore.createColorBlending();
            blend.setTitleCustomText('Two lines');`,
        );
        expect(
            await roundTripAcrossSessions(page, database, {
                preferences: OPENER_PREFERENCES,
            }),
        ).toEqual([]);
    });

    test('Gives back floating widgets that were moved, with their plot settings', async ({
        page,
    }) => {
        await load(page, 'cube.fits');
        await run(
            page,
            `app.widgetsStore.createFloatingSpectralProfilerWidget();
            app.widgetsStore.createFloatingHistogramWidget();
            app.widgetsStore.createFloatingStatsWidget();
            const spectral = [...app.widgetsStore.spectralProfileWidgets.values()].at(-1);
            spectral.setLineWidth(2);
            spectral.setMeanRmsVisible(true);
            spectral.setPlotType('Points');
            [...app.widgetsStore.histogramWidgets.values()].at(-1).setMeanRmsVisible(true);`,
        );
        // Move the spectral profiler by its title, as the user does.
        const id = await page.evaluate(
            () =>
                (window as any).app.widgetsStore.floatingWidgets.findLast(
                    (widget: any) => widget.type === 'spectral-profiler',
                ).id,
        );
        const title = page.getByTestId(`${id}-header-title`);
        const box = (await title.boundingBox())!;
        await page.mouse.move(box.x + 20, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + 220, box.y + 150, { steps: 10 });
        await page.mouse.up();
        expect(
            await roundTripAcrossSessions(page, database, {
                preferences: OPENER_PREFERENCES,
            }),
        ).toEqual([]);
    });

    /** Returns the folders of the images and the PV previews. A generated image has no folder. */
    const folders = (page: Page) =>
        page.evaluate(() => {
            const app = (window as any).app;
            const previews = [...app.widgetsStore.pvGeneratorWidgets.values()]
                .map((generator: any) => generator.previewFrame)
                .filter(Boolean);
            return [...app.frames, ...previews].map((frame: any) => [
                frame.filename,
                frame.frameInfo.directory,
            ]);
        });

    /** Checks that the source image keeps its folder, and the `count` images made from it have none. */
    const expectGeneratedFolders = async (page: Page, count: number) => {
        const [source, ...generated] = await folders(page);
        expect(source[1]).not.toBe('');
        expect(generated.map(([, folder]) => folder)).toEqual(
            Array(count).fill(''),
        );
    };

    /** Waits until the app shows `count` images, and nothing is being made. */
    const waitForImages = (page: Page, count: number) =>
        expect
            .poll(() =>
                page.evaluate(() => {
                    const app = (window as any).app;
                    return app.frames.some(
                        (frame: any) =>
                            frame.isRequestingMoments || frame.isRequestingPV,
                    )
                        ? -1
                        : app.frames.length;
                }),
            )
            .toBe(count);

    test('Gives back moment images made over a region, with their render settings and the moment settings', async ({
        page,
    }) => {
        // Make the moment images through the moment generator, as the user does.
        await openMoments(page);
        await run(
            page,
            `const frame = app.frames[0];
            const region = await frame.regionSet.addRegionAsync(3, [{x: 8, y: 8}, {x: 6, y: 6}], 0, 'Moment ROI');
            frame.regionSet.setFocusedRegion(region);`,
        );
        await momentControl(page, 'region-dropdown').selectOption({
            label: 'Moment ROI',
        });
        await generate(page, ['0', '8']);
        await run(
            page,
            `const maximum = app.frames.find(frame => frame.filename.endsWith('.moment.maximum'));
            maximum.renderConfig.setColorMap('viridis');
            maximum.renderConfig.setCustomScale(2, 20);
            maximum.setZoom(2, true);
            app.updateActiveImageByFrame(maximum);`,
        );
        expect(
            await roundTripAcrossSessions(page, database, {
                preferences: OPENER_PREFERENCES,
            }),
        ).toEqual([]);
        await expectGeneratedFolders(page, 2);
    });

    test('Gives back a PV image made over a line, with its render settings and the PV generator settings', async ({
        page,
    }) => {
        await load(page, 'HD163296_13CO_2-1_subimage.fits');
        await run(
            page,
            `const frame = app.frames[0];
            app.widgetsStore.createFloatingWidgetOfType('pv-generator');
            const pv = [...app.widgetsStore.pvGeneratorWidgets.values()][0];
            const values = [...frame.channelValues].sort((a, b) => a - b);
            pv.setSpectralRange({min: values[3], max: values[10]});
            pv.setWidth(3);
            const cut = await frame.regionSet.addRegionAsync(1, [{x: 5, y: 5}, {x: 30, y: 25}], 0, 'PV cut');
            cut.setColor('#ff8800');
            pv.setRegionId(frame.frameInfo.fileId, cut.regionId);
            await app.requestPV({fileId: frame.frameInfo.fileId, regionId: cut.regionId, width: 3, spectralRange: {min: 3, max: 10}, reverse: false, keep: false}, frame, false);`,
        );
        await waitForImages(page, 2);
        await run(
            page,
            `const image = app.frames.find(frame => frame.isPVImage);
            image.renderConfig.setColorMap('magma');
            image.renderConfig.setPercentileRank(99);
            app.updateActiveImageByFrame(image);`,
        );
        expect(
            await roundTripAcrossSessions(page, database, {
                preferences: OPENER_PREFERENCES,
            }),
        ).toEqual([]);
        await expectGeneratedFolders(page, 1);
    });

    test('Gives back a PV preview with its render settings, and the line region it was made from', async ({
        page,
    }) => {
        await load(page, 'HD163296_13CO_2-1_subimage.fits');
        await page.getByTestId('line-region-shortcut-button').click();
        await page.locator('.region-stage > .konvajs-content > canvas').click({
            position: { x: 359, y: 242 },
        });
        await new PlaywrightDevPage(page).selectMenuItem(
            'Widgets',
            'PV Generator',
        );
        await pvCutDropdown(page).selectOption({ label: 'Region 1' });
        await previewButton(page).click();
        await expect(previewWidget(page)).toBeVisible({ timeout: 30_000 });
        await run(
            page,
            `const pv = [...app.widgetsStore.pvGeneratorWidgets.values()][0];
            pv.previewFrame.renderConfig.setColorMap('magma');
            pv.previewFrame.renderConfig.setPercentileRank(99);
            app.updateActiveImageByFrame(app.frames[0]);`,
        );
        expect(
            await roundTripAcrossSessions(page, database, {
                preferences: OPENER_PREFERENCES,
            }),
        ).toEqual([]);
        await expectGeneratedFolders(page, 1);
    });

    test('Gives back the same session over a session that changed the settings of the whole app', async ({
        page,
    }) => {
        await buildMatchedImages(page);
        await save(page, database, 'full-state');
        await openWorkspace(page, 'full-state');
        const fresh = await sessionState(page);
        // Change what a workspace sets for the whole app, and leave more images and widgets open.
        await load(page, 'iquv.fits', true);
        await run(
            page,
            `app.setCursorFrozen(!app.isCursorFrozen);
            app.toggleCursorMirror();
            app.toggleToolbarExpanded();
            app.animatorStore.setFrameRate(12);
            app.animatorStore.setPlayMode(1);
            app.overlaySettings.grid.setVisible(!app.overlaySettings.grid.isVisible);
            app.overlaySettings.title.setVisible(true);
            app.overlaySettings.global.setColor('auto-green');
            app.imageViewConfigStore.setMultiPanelEnabled(true);
            app.widgetsStore.createFloatingStatsWidget();
            app.dialogStore.showDialog('about-dialog');`,
        );
        expect(await openWorkspace(page, 'full-state', { fresh: false })).toBe(
            0,
        );
        expect(await workspaceWarnings(page)).toEqual([]);
        expect(
            stateDifferences(fresh, await sessionState(page), [
                ...UNKEPT_STATE,
                // The page does not use the IDs of the closed regions again. `openWorkspace` has checked that
                // everything names the regions with their new IDs.
                /\.regions\.\d+(\.regionId)?$/,
                /\.clipRegionId$/,
            ]),
        ).toEqual([]);
    });

    test('Sees a value that differs in a store inside a widget after the open', async ({
        page,
    }) => {
        await load(page, 'cube.fits');
        await run(
            page,
            `app.widgetsStore.createFloatingSpectralProfilerWidget();
            [...app.widgetsStore.spectralProfileWidgets.values()].at(-1).smoothingStore.setBoxcarSize(4);`,
        );
        const before = await sessionState(page);
        await save(page, database, 'control');
        expect(await openWorkspace(page, 'control')).toBe(0);
        // The comparison must see a change that no workspace makes, deep inside a widget.
        await run(
            page,
            `[...app.widgetsStore.spectralProfileWidgets.values()].at(-1).smoothingStore.setBoxcarSize(6);`,
        );
        const differences = stateDifferences(
            before,
            await sessionState(page),
            UNKEPT_STATE,
        );
        expect(differences).toEqual([
            expect.stringMatching(/\.smoothingStore\.boxcarSize: 4 -> 6$/),
        ]);
    });
});
