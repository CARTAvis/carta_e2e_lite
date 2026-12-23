import { expect, test, type Page } from '../fixtures';
import { load, PlaywrightDevPage } from '../utilities';
import {
    WorkspaceDatabase,
    expectSameScreen,
    openWorkspace,
    save,
    MAX_DIFF_RATIO,
    screenDifference,
    settledScreen,
    workspaceWarnings,
    expectBackendStoresUserData,
    PreferenceStore,
} from './helpers/workspace';

// Each test saves a session, changes it, opens the workspace again and checks that the app looks as
// it did before the save. These cover what the round trips in Workspace.spec.ts do not show.
test.beforeAll(async ({ cartaBackend }) => {
    await expectBackendStoresUserData(cartaBackend.url);
});

test.describe('Workspace round trip', () => {
    test.setTimeout(120_000);
    let database: WorkspaceDatabase;
    test.beforeEach(async ({ page }) => {
        await new PreferenceStore().install(page);
        page.setDefaultTimeout(10_000);
        database = new WorkspaceDatabase();
        await database.install(page);
        await new PlaywrightDevPage(page).goto();
    });

    /** Runs a snippet of code in the app. */
    const run = (page: Page, code: string) =>
        page.evaluate(`(async () => { const app = window.app; ${code} })()`);

    test('Restores the contours and the vector overlay drawn on an image', async ({
        page,
    }, info) => {
        await load(page, 'iquv.fits');
        await run(
            page,
            `const frame = app.activeFrame;
            const min = frame.renderConfig.scaleMinVal;
            const max = frame.renderConfig.scaleMaxVal;
            const contour = frame.contourConfig;
            contour.setContourConfiguration([0.25, 0.5, 0.75].map(f => min + f * (max - min)), 0, 1);
            contour.setColor('#ff00ff');
            contour.setThickness(2);
            frame.applyContours();
            const vector = frame.vectorOverlayConfig;
            vector.setVectorOverlayConfiguration(1, 1, 4, false, false, 0, false, 0, 0, 1);
            vector.setColor('#00ff00');
            vector.setThickness(2);
            frame.applyVectorOverlay();`,
        );
        const drawn = () =>
            page.evaluate(() => {
                const frame = (window as any).app.activeFrame;
                return {
                    contours:
                        frame.contourConfig.isEnabled && frame.contourProgress,
                    vectors:
                        frame.vectorOverlayConfig.isEnabled &&
                        frame.vectorOverlayStore.progress,
                };
            });
        await expect
            .poll(drawn, { timeout: 30_000 })
            .toEqual({ contours: 1, vectors: 1 });
        const screen = await settledScreen(page);
        await save(page, database);

        // Take both overlays off, so that the restore has to draw them again.
        await run(
            page,
            'app.activeFrame.clearContours(); app.activeFrame.clearVectorOverlay();',
        );
        await openWorkspace(page);
        await expect
            .poll(drawn, { timeout: 30_000 })
            .toEqual({ contours: 1, vectors: 1 });
        expect(await workspaceWarnings(page)).toEqual([]);
        await expectSameScreen(page, info, screen);
    });

    test('Restores ellipse, polygon, polyline and rotated regions, and text, compass and ruler annotations', async ({
        page,
    }, info) => {
        await load(page, 'cube.fits');
        await run(
            page,
            `const { width, height } = app.activeFrame.frameInfo.fileInfoExtended;
            const set = app.activeFrame.regionSet;
            const at = (fx, fy) => ({ x: fx * width, y: fy * height });
            const size = (fx, fy) => ({ x: fx * width, y: fy * height });
            const add = async (type, points, rotation, name, color) => {
                const region = await set.addRegionAsync(type, points, rotation, name);
                region.setColor(color);
                region.setLineWidth(2);
            };
            await add(4, [at(0.25, 0.7), size(0.12, 0.06)], 30, 'Ellipse', '#ff0000');
            await add(6, [at(0.55, 0.55), at(0.75, 0.6), at(0.65, 0.8)], 0, 'Polygon', '#00ff00');
            await add(2, [at(0.1, 0.1), at(0.3, 0.2), at(0.45, 0.1)], 0, 'Polyline', '#0000ff');
            await add(3, [at(0.75, 0.25), size(0.2, 0.1)], 45, 'Rotated', '#ffff00');
            await add(15, [at(0.3, 0.45), size(0.2, 0.06)], 0, 'Text', '#ff00ff');
            await add(16, [at(0.85, 0.85), size(0.1, 0.1)], 0, 'Compass', '#00ffff');
            await add(14, [at(0.1, 0.9), at(0.4, 0.75)], 0, 'Ruler', '#ffffff');
            set.deselectRegion?.();`,
        );
        const regions = () =>
            page.evaluate(() =>
                (window as any).app.activeFrame.regionSet.regions
                    .filter((region: any) => region.regionId !== 0)
                    .map((region: any) => [
                        region.regionType,
                        region.name,
                        region.color,
                        Math.round(region.rotation),
                    ]),
            );
        const before = await regions();
        expect(before.map(([type]: any[]) => type)).toEqual([
            4, 6, 2, 3, 15, 16, 14,
        ]);
        const screen = await settledScreen(page);
        await save(page, database);

        await run(
            page,
            `const set = app.activeFrame.regionSet;
            for (const region of set.regions.filter(r => r.regionId !== 0)) set.deleteRegion(region);`,
        );
        await openWorkspace(page);
        await expect.poll(regions).toEqual(before);
        expect(await workspaceWarnings(page)).toEqual([]);
        await expectSameScreen(page, info, screen);
    });

    test('Restores the pan and zoom of each image', async ({ page }, info) => {
        await load(page, 'HD163296_13CO_2-1_subimage.fits');
        await load(page, 'HD163296_C18O_2-1_subimage.fits', true);
        // Pan and zoom each image differently, without spatial matching.
        await run(
            page,
            `const [first, second] = app.frames;
            for (const frame of [first, second]) frame.spatialReference && app.setSpatialMatchingEnabled?.(frame, false);
            first.setZoom(4, true);
            first.setCenter(20, 30, false);
            second.setZoom(1.5, true);
            second.setCenter(60, 40, false);
            app.updateActiveImageByFrame(first);`,
        );
        const views = () =>
            page.evaluate(() =>
                (window as any).app.frames.map((frame: any) => [
                    frame.filename,
                    Number(frame.zoomLevel.toFixed(3)),
                    Number(frame.center.x.toFixed(2)),
                    Number(frame.center.y.toFixed(2)),
                ]),
            );
        const before = await views();
        const screen = await settledScreen(page);
        await save(page, database);

        await run(
            page,
            'for (const frame of app.frames) frame.fitZoom(); app.updateActiveImageByFrame(app.frames[1]);',
        );
        await openWorkspace(page);
        await expect.poll(views).toEqual(before);
        expect(await workspaceWarnings(page)).toEqual([]);
        await expectSameScreen(page, info, screen);
    });

    test('Restores log scaling, bias, contrast, an inverted colormap, and gamma scaling on another image', async ({
        page,
    }, info) => {
        await load(page, 'HD163296_13CO_2-1_subimage.fits');
        await load(page, 'HD163296_C18O_2-1_subimage.fits', true);
        await new PlaywrightDevPage(page).fillSnippetInput(
            'app.imageViewConfigStore.setMultiPanelEnabled(true);',
        );
        await run(
            page,
            `const [first, second] = app.frames;
            first.renderConfig.setScaling(1);
            first.renderConfig.setScalingParameter(1, 500);
            first.renderConfig.setColorMap('viridis');
            first.renderConfig.setBiasContrast(0.3, 1.6);
            second.renderConfig.setScaling(5);
            second.renderConfig.setGamma(0.4);
            second.renderConfig.setColorMap('magma');
            second.renderConfig.setInverted(true);`,
        );
        const renders = () =>
            page.evaluate(() =>
                (window as any).app.frames.map((frame: any) =>
                    frame.renderConfig.toConfig(),
                ),
            );
        const before = await renders();
        const screen = await settledScreen(page);
        await save(page, database);

        await run(
            page,
            `for (const frame of app.frames) {
                frame.renderConfig.setScaling(0);
                frame.renderConfig.setColorMap('gray');
                frame.renderConfig.setInverted(false);
                frame.renderConfig.resetBias();
                frame.renderConfig.resetContrast();
            }`,
        );
        await openWorkspace(page);
        await expect.poll(renders).toEqual(before);
        expect(await workspaceWarnings(page)).toEqual([]);
        await expectSameScreen(page, info, screen);
    });

    test('Restores a color blend in front, with its raster hidden and its own title', async ({
        page,
    }, info) => {
        await load(page, 'HD163296_13CO_2-1_subimage.fits');
        await load(page, 'HD163296_C18O_2-1_subimage.fits', true);
        await run(
            page,
            `const [first] = app.frames;
            const min = first.renderConfig.scaleMinVal;
            const max = first.renderConfig.scaleMaxVal;
            first.contourConfig.setContourConfiguration([0.3, 0.6].map(f => min + f * (max - min)), 0, 1);
            first.contourConfig.setColor('#ff00ff');
            first.contourConfig.setThickness(2);
            first.applyContours();
            const blend = app.imageViewConfigStore.createColorBlending();
            blend.toggleRasterVisible();
            blend.setTitleCustomText('Two lines');`,
        );
        const state = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                const blend = [
                    ...app.imageViewConfigStore.colorBlendingImageMap.values(),
                ][0];
                return {
                    front: app.activeImage?.type,
                    raster: blend?.isRasterVisible,
                    contours: blend?.isContourVisible,
                    title: blend?.titleCustomText,
                };
            });
        const before = await state();
        expect(before).toEqual({
            front: 1,
            raster: false,
            contours: true,
            title: 'Two lines',
        });
        const screen = await settledScreen(page);
        await save(page, database);

        await run(page, 'app.updateActiveImageByFrame(app.frames[1]);');
        await openWorkspace(page);
        await expect.poll(state, { timeout: 30_000 }).toEqual(before);
        expect(await workspaceWarnings(page)).toEqual([]);
        await expectSameScreen(page, info, screen);
    });

    test('Restores the zoom of each axis of a PV image', async ({
        page,
    }, info) => {
        await load(page, 'pv-freq.fits');
        await run(
            page,
            `const frame = app.activeFrame;
            frame.setZoomAxis('x');
            frame.setAxisZoom(frame.effectiveZoomLevel.x * 2.5, frame.effectiveZoomLevel.y);`,
        );
        const zoom = () =>
            page.evaluate(() => {
                const frame = (window as any).app.activeFrame;
                return {
                    zoomable: frame.isAxisZoomable,
                    axis: frame.zoomAxis,
                    x: Number(frame.effectiveZoomLevel.x.toFixed(3)),
                    y: Number(frame.effectiveZoomLevel.y.toFixed(3)),
                };
            });
        const before = await zoom();
        expect(before.zoomable).toBe(true);
        expect(before.x).not.toBe(before.y);
        const screen = await settledScreen(page);
        await save(page, database);

        await run(page, 'app.activeFrame.fitZoom();');
        expect(await zoom()).not.toEqual(before);
        await openWorkspace(page);
        await expect.poll(zoom).toEqual(before);
        expect(await workspaceWarnings(page)).toEqual([]);
        await expectSameScreen(page, info, screen);
    });

    test('Restores the styles of annotations and a locked region', async ({
        page,
    }, info) => {
        await load(page, 'cube.fits');
        await run(
            page,
            `const { width, height } = app.activeFrame.frameInfo.fileInfoExtended;
            const set = app.activeFrame.regionSet;
            const at = (fx, fy) => ({ x: fx * width, y: fy * height });
            const text = await set.addRegionAsync(15, [at(0.3, 0.3), at(0.25, 0.08)], 0, 'Text');
            text.setText('Styled');
            text.setFontSize(28);
            text.setFontStyle('bold');
            text.setPosition(1);
            const compass = await set.addRegionAsync(16, [at(0.7, 0.3), at(0.1, 0.1)], 0, 'Compass');
            compass.setLabel('Up', true);
            compass.setLabel('Left', false);
            compass.setPointerWidth(6);
            compass.setNorthArrowhead(false);
            const ruler = await set.addRegionAsync(14, [at(0.1, 0.8), at(0.6, 0.6)], 0, 'Ruler');
            ruler.setFontSize(18);
            ruler.setAuxiliaryLineVisible(false);
            ruler.setDecimals(2);
            const vector = await set.addRegionAsync(13, [at(0.5, 0.5), at(0.8, 0.7)], 0, 'Vector');
            vector.setPointerWidth(9);
            vector.setPointerLength(25);
            const locked = await set.addRegionAsync(3, [at(0.4, 0.75), at(0.1, 0.05)], 0, 'Locked');
            locked.setLocked(true);
            set.deselectRegion?.();`,
        );
        const regions = () =>
            page.evaluate(() =>
                (window as any).app.activeFrame.regionSet.regions
                    .filter((region: any) => region.regionId !== 0)
                    .map((region: any) => ({
                        name: region.name,
                        type: region.regionType,
                        locked: region.isLocked,
                        // Read the decimal places of a ruler apart, so that a save that leaves them out of the styles fails.
                        decimals: region.decimals,
                        // The compass annotation works out its text offsets from the size of its
                        // labels each time it is drawn, so they are left out.
                        styles: region.getAnnotationStyles?.() && {
                            ...region.getAnnotationStyles(),
                            northTextOffset: undefined,
                            eastTextOffset: undefined,
                        },
                    })),
            );
        const before = await regions();
        expect(before.map(({ type }: any) => type)).toEqual([
            15, 16, 14, 13, 3,
        ]);
        expect(before[4].locked).toBe(true);
        expect(before[2].decimals).toBe(2);
        const screen = await settledScreen(page);
        await save(page, database);

        await run(
            page,
            `const set = app.activeFrame.regionSet;
            for (const region of set.regions.filter(r => r.regionId !== 0)) set.deleteRegion(region);`,
        );
        await openWorkspace(page);
        await expect.poll(regions).toEqual(before);
        expect(await workspaceWarnings(page)).toEqual([]);
        await expectSameScreen(page, info, screen);
    });

    test('Restores the split of the docked widgets, the shown tabs, a moved floating widget and a moved settings panel', async ({
        page,
    }, info) => {
        await load(page, 'cube.fits');
        await run(
            page,
            `const model = app.layoutStore.layoutModel;
            const root = model.getRootRow();
            const weights = root.getChildren().map(child => child.getWeight());
            weights[0] *= 1.4;
            model.doAction({ type: 'FlexLayout_AdjustWeights', data: { nodeId: root.getId(), weights } });
            // Show the last tab of each stack that has more than one tab.
            model.visitNodes(node => {
                if (node.getType() === 'tabset' && node.getChildren().length > 1) {
                    const last = node.getChildren()[node.getChildren().length - 1];
                    model.doAction({ type: 'FlexLayout_SelectTab', data: { tabNode: last.getId() } });
                }
            });
            const widgets = app.widgetsStore;
            const profiler = widgets.createFloatingWidgetOfType('spatial-profiler');
            const config = widgets.floatingWidgets.find(w => w.type === 'spatial-profiler');
            config.setDefaultPosition(420, 160);
            config.setDefaultSize(520, 300);
            widgets.createFloatingSettingsWidget(config.title, config.id, config.type);
            const settings = widgets.floatingWidgets.find(w => w.type === 'floating-settings');
            settings.setDefaultPosition(60, 380);
            settings.setDefaultSize(560, 420);`,
        );
        const layout = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                const model = app.layoutStore.layoutModel;
                const shown: string[] = [];
                const weights: number[] = [];
                model.visitNodes((node: any) => {
                    if (node.getType() === 'tabset')
                        shown.push(node.getSelectedNode()?.getComponent());
                    if (node.getType() === 'row')
                        weights.push(
                            ...node
                                .getChildren()
                                .map((child: any) =>
                                    Math.round(child.getWeight()),
                                ),
                        );
                });
                const floating = app.widgetsStore.floatingWidgets.map(
                    (w: any) => [
                        w.type,
                        w.defaultX,
                        w.defaultY,
                        w.defaultWidth,
                        w.defaultHeight,
                    ],
                );
                return { shown, weights, floating };
            });
        const before = await layout();
        expect(before.floating).toEqual([
            ['spatial-profiler', 420, 160, 520, 300],
            ['floating-settings', 60, 380, 560, 420],
        ]);
        const screen = await settledScreen(page);
        await save(page, database);

        await run(
            page,
            `const widgets = app.widgetsStore;
            for (const w of widgets.floatingWidgets.slice()) widgets.removeFloatingWidget(w.id);
            app.layoutStore.applyLayout?.('Default');`,
        );
        await openWorkspace(page);
        await expect.poll(layout, { timeout: 30_000 }).toEqual(before);
        expect(await workspaceWarnings(page)).toEqual([]);
        await expectSameScreen(page, info, screen);
    });

    test('Restores a maximized stack of docked widgets', async ({
        page,
    }, info) => {
        await load(page, 'cube.fits');
        await run(
            page,
            `const model = app.layoutStore.layoutModel;
            let target;
            model.visitNodes(node => {
                if (!target && node.getType() === 'tabset' && node.getChildren().some(tab => tab.getComponent() === 'image-view')) target = node;
            });
            model.doAction({ type: 'FlexLayout_MaximizeToggle', data: { node: target.getId() } });`,
        );
        const maximized = () =>
            page.evaluate(() =>
                (window as any).app.layoutStore.layoutModel
                    .getMaximizedTabset?.()
                    ?.getSelectedNode()
                    ?.getComponent(),
            );
        expect(await maximized()).toBe('image-view');
        const screen = await settledScreen(page);
        await save(page, database);

        await run(
            page,
            `const model = app.layoutStore.layoutModel;
            const tabset = model.getMaximizedTabset();
            model.doAction({ type: 'FlexLayout_MaximizeToggle', data: { node: tabset.getId() } });`,
        );
        expect(await maximized()).toBeUndefined();
        await openWorkspace(page);
        await expect.poll(maximized).toBe('image-view');
        expect(await workspaceWarnings(page)).toEqual([]);
        await expectSameScreen(page, info, screen);
    });

    // Checks that the screenshot comparison sees a small change. Each change is about as small as
    // what a restore changes when it skips one setting. `setup` runs before the first screenshot.
    for (const { change, setup, code } of [
        {
            change: 'one contour level',
            setup: '',
            code: `const frame = app.activeFrame;
            const min = frame.renderConfig.scaleMinVal;
            const max = frame.renderConfig.scaleMaxVal;
            frame.contourConfig.setContourConfiguration([min + 0.9 * (max - min)], 0, 1);
            frame.applyContours();`,
        },
        {
            change: 'a thicker region outline',
            setup: `const { width, height } = app.activeFrame.frameInfo.fileInfoExtended;
            const region = await app.activeFrame.regionSet.addRegionAsync(3, [{ x: 0.6 * width, y: 0.5 * height }, { x: 0.4 * width, y: 0.4 * height }], 0, 'Box');
            region.setLineWidth(1);
            app.activeFrame.regionSet.deselectRegion?.();`,
            code: 'app.activeFrame.regionSet.regions.find(r => r.name === "Box").setLineWidth(3);',
        },
    ]) {
        test(`Sees ${change} in the screenshot comparison`, async ({
            page,
        }) => {
            await load(page, 'cube.fits');
            await run(page, setup);
            const screen = await settledScreen(page);
            await run(page, code);
            expect(await screenDifference(page, screen)).toBeGreaterThan(
                MAX_DIFF_RATIO,
            );
        });
    }
});
