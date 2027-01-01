import {
    WorkspaceDatabase,
    PreferenceStore,
    save,
    openWorkspace,
} from './helpers/workspace';
import { expect, test, type Locator, type Page } from '../fixtures';
import { LayoutName, PlaywrightDevPage, pixel } from '../utilities';

test.describe.configure({ mode: 'default' });

test('Workspace save retries and restores the image channel', async ({
    page,
}, testInfo) => {
    // Keep the database isolated: use CARTA's real serializer and loader,
    // but never overwrite a workspace belonging to the developer.
    let saved: Record<string, unknown> | undefined;
    let rejectSave = true;
    const name = 'e2e-channel-workspace';
    await page.route('**/database/list/workspaces', (route) =>
        route.fulfill({
            json: {
                success: true,
                workspaces: saved ? [{ name, date: saved.date }] : [],
            },
        }),
    );
    await page.route(/\/database\/workspace(?:\/.*)?$/, async (route) => {
        if (route.request().method() === 'PUT') {
            if (rejectSave) {
                rejectSave = false;
                await route.fulfill({ status: 500, json: { success: false } });
                return;
            }
            const body = route.request().postDataJSON();
            expect(body.workspaceName).toBe(name);
            saved = body.workspace;
        }
        await route.fulfill({ json: { success: true, workspace: saved } });
    });
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    await page.getByTestId('animator-0-header-title').click();
    await page.getByTestId('animator-last-button').click();
    expect(await pixel(page, 8, 8)).toBeCloseTo(24, 5);
    const originalRgb = await rasterRgb(page);
    await carta.selectMenuItem('File', 'Save Workspace');
    const dialog = page.getByRole('dialog', {
        name: 'Save Workspace',
        exact: true,
    });
    const save = dialog.getByRole('button', { name: 'Save', exact: true });
    await expect(save).toBeDisabled();
    await dialog.getByPlaceholder('Enter workspace name').fill(name);
    await save.click();
    await expect(page.getByText(/^Error saving workspace\b/)).toBeVisible();
    expect(saved).toBeUndefined();
    await expect(save).toBeEnabled();
    await save.click();
    await expect(dialog).toBeHidden();
    expect(saved).toBeDefined();
    await page.getByTestId('animator-first-button').click();
    expect(await pixel(page, 8, 8)).toBeCloseTo(1.5, 5);
    await carta.selectMenuItem('File', 'Open Workspace');
    const openDialog = page.getByRole('dialog', {
        name: 'Open Workspace',
        exact: true,
    });
    await openDialog.getByText(name, { exact: true }).first().click();
    await openDialog.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(openDialog).toBeHidden();
    await expect
        .poll(() =>
            page.evaluate(() => (window as any).app.activeFrame.channel),
        )
        .toBe(4);
    expect(await pixel(page, 8, 8)).toBeCloseTo(24, 5);
    await expect.poll(() => rasterRgb(page)).toEqual(originalRgb);
    await testInfo.attach('workspace-restored-viewer.png', {
        body: await page.getByTestId('viewer-div').screenshot(),
        contentType: 'image/png',
    });
});

const tabGroups = (page: Page) =>
    page
        .locator('.flexlayout__tabset')
        .evaluateAll((sets) =>
            sets.map((set) =>
                Array.from(
                    set.querySelectorAll('.flexlayout__tab_button'),
                    (tab) => tab.textContent?.trim(),
                ),
            ),
        );

const layoutColumns = (page: Page) =>
    page.evaluate(() => {
        const model = (window as any).app.layoutStore.layoutModel.toJson();
        return model.layout.children.map((column: any) =>
            column.type === 'tabset'
                ? column.children.map((tab: any) => tab.component)
                : column.children.flatMap((set: any) =>
                      set.children.map((tab: any) => tab.component),
                  ),
        );
    });

const rasterRgb = (page: Page) =>
    page
        .locator('#raster-canvas')
        .first()
        .evaluate((source: HTMLCanvasElement) => {
            const copy = document.createElement('canvas');
            copy.width = source.width;
            copy.height = source.height;
            const context = copy.getContext('2d')!;
            context.drawImage(source, 0, 0);
            return Array.from(
                context.getImageData(
                    Math.floor(copy.width / 2),
                    Math.floor(copy.height / 2),
                    1,
                    1,
                ).data,
            ).slice(0, 3);
        });

async function boot(page: Page) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await page.getByTestId('file-browser-dialog-header-close-button').click();
    return carta;
}

async function openLayout(page: Page) {
    await page.getByRole('menuitem', { name: 'View' }).click();
    await page.getByRole('menuitem', { name: 'Layout' }).click();
    return page.getByTestId('layout-table');
}

test.describe('Layout', () => {
    test('Preset layouts place the viewer and widgets in the expected groups', async ({
        page,
    }) => {
        const carta = await boot(page);
        const presets = [
            {
                name: LayoutName.Default,
                groups: [
                    ['No image loaded'],
                    ['Render Configuration'],
                    ['X Profile: Cursor'],
                    ['Y Profile: Cursor'],
                    ['Image List', 'Animator', 'Region List'],
                ],
            },
            {
                name: LayoutName.CubeView,
                groups: [
                    ['No image loaded'],
                    [
                        'Animator',
                        'Render Configuration',
                        'Region List',
                        'Image List',
                    ],
                    ['X Profile: Cursor'],
                    ['Y Profile: Cursor'],
                    ['Z Profile'],
                ],
            },
            {
                name: LayoutName.CubeAnalysis,
                groups: [
                    ['No image loaded'],
                    [
                        'Animator',
                        'Render Configuration',
                        'Region List',
                        'Image List',
                    ],
                    ['Z Profile'],
                    ['Statistics'],
                ],
            },
            {
                name: LayoutName.ContinuumAnalysis,
                groups: [
                    ['No image loaded'],
                    [
                        'Render Configuration',
                        'Region List',
                        'Animator',
                        'Image List',
                    ],
                    ['X Profile: Cursor'],
                    ['Y Profile: Cursor'],
                    ['Statistics'],
                ],
            },
        ];

        for (const preset of presets) {
            await carta.applyLayout(preset.name);
            await expect.poll(() => tabGroups(page)).toEqual(preset.groups);
            await expect(
                page.getByTestId('image-view-header-title'),
            ).toContainText('No image loaded');
        }
    });

    test('Docking and a new column preserve the viewer and profiler', async ({
        page,
    }) => {
        const carta = await boot(page);
        await carta.loadImage('cube.fits');
        await carta.applyLayout(LayoutName.CubeView);
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            'cube.fits',
        );
        await expect(page.locator('#raster-canvas').first()).toBeVisible();
        await expect(page.locator('#raster-canvas').first()).toHaveScreenshot(
            'layout-cube-raster.png',
            { maxDiffPixelRatio: 0.015 },
        );
        const rgb = await rasterRgb(page);
        for (const [channel, min, max] of [
            [0, 235, 250],
            [1, 210, 235],
            [2, 65, 105],
        ]) {
            expect(rgb[channel]).toBeGreaterThanOrEqual(min);
            expect(rgb[channel]).toBeLessThanOrEqual(max);
        }

        await carta.dragAndDock(
            page.getByTestId('spectral-profiler-0-header-title'),
            page.getByTestId('spatial-profiler-0-header-title'),
        );
        await expect
            .poll(() => tabGroups(page))
            .toContainEqual(['Z Profile', 'X Profile: Cursor']);
        await page.getByText('Z Profile', { exact: true }).first().click();
        await expect(
            page.getByTestId('spectral-profiler-0-content'),
        ).toBeVisible();
        expect(await pixel(page, 8, 8)).toBeCloseTo(1.5);
        await expect(
            page
                .getByTestId('spectral-profiler-0-content')
                .locator('.line-plot-component'),
        ).toHaveScreenshot('layout-z-profile.png');

        await carta.dragToNewColumn(
            page.getByTestId('spectral-profiler-0-header-title'),
        );
        await expect
            .poll(() => layoutColumns(page))
            .toEqual([
                ['spectral-profiler'],
                [
                    'image-view',
                    'animator',
                    'render-config',
                    'region-list',
                    'layer-list',
                ],
                ['spatial-profiler', 'spatial-profiler'],
            ]);
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            'cube.fits',
        );
        await expect(
            page.getByTestId('spectral-profiler-0-content'),
        ).toBeVisible();
    });

    test('Floating widgets and dialogs move to the front when selected', async ({
        page,
    }, testInfo) => {
        const carta = await boot(page);
        await carta.loadImage('cube.fits');
        await carta.selectMenuItem('Widgets', 'Statistics Widget');
        await carta.selectMenuItem('Widgets', 'Histogram Widget');
        const stats = page.locator('.floating-widget').filter({
            has: page.getByTestId('stats-0-header-title'),
        });
        const histogram = page.locator('.floating-widget').filter({
            has: page.getByTestId('histogram-0-header-title'),
        });
        await expect(stats).toBeVisible();
        await expect(histogram).toBeVisible();

        const moveTo = async (widget: Locator, x: number, y: number) => {
            const box = await widget.boundingBox();
            if (!box) throw new Error('Floating widget is not visible');
            await page.mouse.move(box.x + 40, box.y + 12);
            await page.mouse.down();
            await page.mouse.move(x + 40, y + 12, { steps: 10 });
            await page.mouse.up();
        };
        await moveTo(stats, 650, 280);
        await moveTo(histogram, 600, 340);

        await openLayout(page);
        const dialog = page.getByRole('dialog', { name: 'Layout' });
        await expect(dialog).toBeVisible();
        await expect
            .poll(async () => (await dialog.boundingBox())?.width)
            .toBeGreaterThan(400);
        const boxes = await Promise.all(
            [stats, histogram, dialog].map((item) => item.boundingBox()),
        );
        if (boxes.some((box) => !box)) {
            throw new Error('An overlapping window is not visible');
        }
        const left = Math.max(...boxes.map((box) => box!.x));
        const right = Math.min(...boxes.map((box) => box!.x + box!.width));
        const top = Math.max(...boxes.map((box) => box!.y));
        const bottom = Math.min(...boxes.map((box) => box!.y + box!.height));
        expect(right - left).toBeGreaterThan(20);
        expect(bottom - top).toBeGreaterThan(20);
        const overlap = { x: (left + right) / 2, y: (top + bottom) / 2 };
        const isTopAtOverlap = (window: Locator) =>
            window.evaluate(
                (element, point) =>
                    element.contains(
                        document.elementFromPoint(point.x, point.y),
                    ),
                overlap,
            );

        expect(await isTopAtOverlap(dialog)).toBe(true);
        await page.mouse.click(boxes[0]!.x + 10, boxes[0]!.y + 12);
        await expect.poll(() => isTopAtOverlap(stats)).toBe(true);
        await page.mouse.click(boxes[1]!.x + 10, boxes[1]!.y + 12);
        await expect.poll(() => isTopAtOverlap(histogram)).toBe(true);
        await page.mouse.click(
            boxes[2]!.x + 20,
            boxes[2]!.y + boxes[2]!.height - 20,
        );
        await expect.poll(() => isTopAtOverlap(dialog)).toBe(true);
        await testInfo.attach('floating-window-order.png', {
            body: await page.screenshot(),
            contentType: 'image/png',
        });

        await page.getByTestId('layout-dialog-header-close-button').click();
        await expect.poll(() => isTopAtOverlap(histogram)).toBe(true);
        await histogram.getByTestId('histogram-0-header-close-button').click();
        await expect.poll(() => isTopAtOverlap(stats)).toBe(true);
        expect(await pixel(page, 8, 8)).toBeCloseTo(1.5);
        const rgb = await rasterRgb(page);
        for (const [channel, min, max] of [
            [0, 235, 250],
            [1, 210, 235],
            [2, 65, 105],
        ]) {
            expect(rgb[channel]).toBeGreaterThanOrEqual(min);
            expect(rgb[channel]).toBeLessThanOrEqual(max);
        }
    });

    test('Settings button brings the open settings panel to the front', async ({
        page,
    }, testInfo) => {
        const carta = await boot(page);
        await carta.loadImage('cube.fits');
        const floating = (titleTestId: string) =>
            page.locator('.floating-widget').filter({
                has: page.getByTestId(titleTestId),
            });
        const moveTo = async (widget: Locator, x: number, y: number) => {
            const box = await widget.boundingBox();
            if (!box) throw new Error('Floating widget is not visible');
            await page.mouse.move(box.x + 40, box.y + 12);
            await page.mouse.down();
            await page.mouse.move(x + 40, y + 12, { steps: 10 });
            await page.mouse.up();
        };
        // A point that the settings panel and the Statistics widget dragged
        // 30 px below and right of it share.
        const coverWithStats = async (settings: Locator) => {
            const box = await settings.boundingBox();
            if (!box) throw new Error('Settings panel is not visible');
            await moveTo(stats, box.x + 30, box.y + 30);
            return { x: box.x + 60, y: box.y + 60 };
        };
        const isTopAt = (window: Locator, point: { x: number; y: number }) =>
            window.evaluate(
                (element, p) =>
                    element.contains(document.elementFromPoint(p.x, p.y)),
                point,
            );

        await carta.selectMenuItem('Widgets', 'Statistics Widget');
        const stats = floating('stats-0-header-title');
        await expect(stats).toBeVisible();

        // The cog of the docked image view.
        const imageViewCog = page.getByTestId(
            'image-view-header-settings-button',
        );
        await imageViewCog.click();
        const imageViewSettings = floating(
            'image-view-floating-settings-0-header-title',
        );
        await expect(imageViewSettings).toBeVisible();
        await moveTo(imageViewSettings, 500, 300);
        let point = await coverWithStats(imageViewSettings);
        await expect.poll(() => isTopAt(stats, point)).toBe(true);
        await imageViewCog.click();
        await expect.poll(() => isTopAt(imageViewSettings, point)).toBe(true);
        await expect(
            page
                .locator('.floating-widget')
                .filter({ hasText: 'Image View Settings' }),
        ).toHaveCount(1);
        await page
            .getByTestId('image-view-floating-settings-0-header-close-button')
            .click();
        await expect(imageViewSettings).toHaveCount(0);

        // The cog of a floating widget.
        await carta.selectMenuItem('Widgets', 'Histogram Widget');
        const histogram = floating('histogram-0-header-title');
        await expect(histogram).toBeVisible();
        await moveTo(histogram, 60, 420);
        const histogramCog = histogram.getByTestId(
            'histogram-0-header-settings-button',
        );
        await histogramCog.click();
        const histogramSettings = floating(
            'histogram-0-floating-settings-0-header-title',
        );
        await expect(histogramSettings).toBeVisible();
        await moveTo(histogramSettings, 900, 300);
        point = await coverWithStats(histogramSettings);
        await expect.poll(() => isTopAt(stats, point)).toBe(true);
        await histogramCog.click();
        await expect.poll(() => isTopAt(histogramSettings, point)).toBe(true);
        await expect(
            page
                .locator('.floating-widget')
                .filter({ hasText: 'Histogram Settings' }),
        ).toHaveCount(1);
        await testInfo.attach('settings-panel-in-front.png', {
            body: await page.screenshot(),
            contentType: 'image/png',
        });
        expect(await pixel(page, 8, 8)).toBeCloseTo(1.5);
    });

    test('Saved layout validates names and can be applied, renamed, and deleted', async ({
        page,
    }) => {
        await boot(page);
        const table = await openLayout(page);
        const name = table.getByPlaceholder('New layout name');
        const save = table.getByRole('button', { name: 'Save' });
        const previousRun = table
            .getByRole('row')
            .filter({ hasText: 'Layout E2E' });
        if (await previousRun.count()) {
            await previousRun.getByRole('button').nth(2).click();
            await page.getByRole('button', { name: 'OK' }).click();
            await expect(previousRun).toHaveCount(0);
        }
        for (const preset of [
            'Default',
            'Cube View',
            'Cube Analysis',
            'Continuum Analysis',
        ]) {
            const buttons = table
                .getByRole('row')
                .filter({ hasText: preset })
                .getByRole('button');
            await expect(buttons.nth(1)).toBeDisabled();
            await expect(buttons.nth(2)).toBeDisabled();
        }
        await expect(save).toBeDisabled();
        await name.fill('bad/name');
        await expect(save).toBeDisabled();
        await name.fill('Default');
        await save.click();
        await expect(
            page.getByText('Layout name cannot be the same as system presets.'),
        ).toBeVisible();
        await page.getByRole('button', { name: 'OK' }).click();

        await name.fill('Layout E2E');
        await save.click();
        const row = table.getByRole('row').filter({ hasText: 'Layout E2E' });
        await expect(row).toBeVisible();
        // The row appears before saveLayout finishes and clears the input,
        // so wait for the clear before typing the name again.
        await expect(name).toHaveValue('');
        await name.fill('Layout E2E');
        await save.click();
        await expect(
            page.getByText(
                'Are you sure to overwrite the existing layout Layout E2E?',
            ),
        ).toBeVisible();
        await page.getByRole('button', { name: 'Cancel' }).click();
        await expect(row).toBeVisible();

        await table
            .getByRole('row')
            .filter({ hasText: 'Cube View' })
            .getByRole('button', { name: 'Apply' })
            .click();
        await expect.poll(() => tabGroups(page)).toContainEqual(['Z Profile']);
        await row.getByRole('button', { name: 'Apply' }).click();
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.layoutStore.currentLayoutName,
                ),
            )
            .toBe('Layout E2E');
        await expect
            .poll(() => tabGroups(page))
            .toContainEqual(['Image List', 'Animator', 'Region List']);

        await row.getByRole('button').nth(1).click();
        const rename = table.getByPlaceholder('Layout E2E');
        await rename.fill('bad/name');
        await expect(
            table.getByRole('button', { name: 'Rename' }),
        ).toBeDisabled();
        await rename.fill('Layout E2E renamed');
        await table.getByRole('button', { name: 'Rename' }).click();
        const renamedRow = table
            .getByRole('row')
            .filter({ hasText: 'Layout E2E renamed' });
        await expect(renamedRow).toBeVisible();
        await renamedRow.getByRole('button').nth(2).click();
        await expect(
            page.getByText('Do you delete layout Layout E2E renamed?'),
        ).toBeVisible();
        await page.getByRole('button', { name: 'Cancel' }).click();
        await expect(renamedRow).toBeVisible();
        await renamedRow.getByRole('button').nth(2).click();
        await page.getByRole('button', { name: 'OK' }).click();
        await expect(renamedRow).toHaveCount(0);
    });

    test('A dynamic layout leaves a popped-out image viewer in its window', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        // Only in this page: the saved preferences do not change.
        await page.evaluate(() => {
            const { preferences } = (window as any).app.preferenceStore;
            preferences.set('dynamicLayoutEnable', true);
            preferences.set('dynamicLayout', { 'XY,XY,Z': 'Cube Analysis' });
        });
        await carta.applyLayout(LayoutName.Default);
        const layoutState = () =>
            page.evaluate(() => {
                const { activeFrame, dynamicLayoutStore, layoutStore } = (
                    window as any
                ).app;
                return {
                    file: activeFrame?.filename,
                    matched: dynamicLayoutStore.dynamicLayoutName,
                    applied: layoutStore.currentLayoutName,
                    hasPopout: layoutStore.hasPopoutWidget,
                };
            });

        const opened = page.waitForEvent('popup');
        await page.getByTestId('image-view-header-popout-button').click();
        const popup = await opened;
        await expect(popup.getByTestId('viewer-div')).toBeVisible();
        await carta.loadImage('matching-cube.fits');
        await expect.poll(layoutState).toEqual({
            file: 'matching-cube.fits',
            matched: 'Cube Analysis',
            applied: 'Default',
            hasPopout: true,
        });
        expect(popup.isClosed()).toBe(false);
        await expect(popup.getByTestId('viewer-div')).toBeVisible();

        // Without a pop-out window, the layout of the image is applied.
        await popup.close({ runBeforeUnload: true });
        await expect(page.getByTestId('viewer-div')).toBeVisible();
        await carta.loadImage('cube.fits');
        await expect.poll(layoutState).toEqual({
            file: 'cube.fits',
            matched: 'Cube Analysis',
            applied: 'Cube Analysis',
            hasPopout: false,
        });
    });

    test('Dynamic layouts switch between 2D and 3D images', async ({
        page,
    }) => {
        test.setTimeout(90000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.resetAllPreferences();
        await carta.loadImage('m16_f0444w.fits');
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.activeFrame.dynamicLayout.ctype,
                ),
            )
            .toBe('XY,XY');

        const table = await openLayout(page);
        const oldNames: string[] = await page.evaluate(
            () => (window as any).app.layoutStore.userLayoutNames,
        );
        for (const name of oldNames) {
            const row = table
                .getByRole('cell', { name, exact: true })
                .locator('..');
            await row.getByRole('button').nth(2).click();
            await page
                .getByRole('alertdialog')
                .getByRole('button', { name: 'OK' })
                .click();
            await expect(row).toHaveCount(0);
        }
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.layoutStore.userLayoutNames,
                ),
            )
            .toEqual([]);
        await table
            .getByRole('row', { name: 'Default Apply' })
            .getByRole('button', { name: 'Apply' })
            .click();
        await page.getByTestId('layout-dialog-header-close-button').click();

        await page.getByRole('menuitem', { name: 'File' }).click();
        await page.getByRole('menuitem', { name: 'Preferences' }).click();
        const preferences = page.getByRole('dialog', { name: 'Preferences' });
        await preferences.getByRole('tab', { name: 'Layout' }).click();
        await preferences
            .locator('.bp6-form-group')
            .filter({ hasText: 'Initial layout' })
            .getByRole('combobox')
            .selectOption({ label: 'Default' });
        const dynamicPreference = preferences
            .locator('.bp6-form-group')
            .filter({ hasText: 'Dynamic layout' });
        if (!(await dynamicPreference.getByRole('checkbox').isChecked())) {
            await dynamicPreference.locator('.bp6-control-indicator').click();
        }
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.preferenceStore
                            .isDynamicLayoutEnabled,
                ),
            )
            .toBe(true);
        await preferences.getByRole('button', { name: 'Close' }).click();

        const saveDynamicLayout = async (
            preset: LayoutName,
            name: string,
            ctype: string,
        ) => {
            await carta.applyLayout(preset);
            const layoutTable = await openLayout(page);
            const saveRow = layoutTable.getByRole('row').first();
            await saveRow.getByPlaceholder('New layout name').fill(name);
            await saveRow.locator('.bp6-control-indicator').click();
            await saveRow.getByRole('button', { name: 'Save' }).click();
            await expect
                .poll(() =>
                    page.evaluate(
                        (key) =>
                            (window as any).app.preferenceStore
                                .existLayoutMapping[key],
                        ctype,
                    ),
                )
                .toBe(name);
            await expect(
                layoutTable.getByRole('cell', { name, exact: true }),
            ).toBeVisible();
            await page.getByTestId('layout-dialog-header-close-button').click();
        };

        await saveDynamicLayout(
            LayoutName.ContinuumAnalysis,
            '2D Image',
            'XY,XY',
        );
        await carta.loadImage('cube.fits');
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.activeFrame.dynamicLayout.ctype,
                ),
            )
            .toBe('XY,XY,Z');
        await saveDynamicLayout(LayoutName.CubeAnalysis, '3D Cube', 'XY,XY,Z');
        await openLayout(page);
        await page
            .getByRole('dialog', { name: 'Layout' })
            .getByRole('tab', { name: 'Dynamic Layout' })
            .click();
        const mappedNames = await page
            .getByTestId('dynamic-layout-table')
            .getByRole('combobox')
            .evaluateAll((selects) =>
                selects
                    .map((select) => (select as HTMLSelectElement).value)
                    .sort(),
            );
        expect(mappedNames).toEqual(['2D Image', '3D Cube']);
        await page.getByTestId('layout-dialog-header-close-button').click();

        await carta.loadImage('m16_f0444w.fits');
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.layoutStore.currentLayoutName,
                ),
            )
            .toBe('2D Image');
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            'm16_f0444w.fits',
        );
        await expect(page.getByTestId('stats-0-header-title')).toContainText(
            'Statistics',
        );
        await expect(
            page.getByTestId('spatial-profiler-0-header-title'),
        ).toContainText('X Profile');
        await expect(page.locator('#raster-canvas').first()).toBeVisible();
        await expect(page.locator('#raster-canvas').first()).toHaveScreenshot(
            'dynamic-2d-raster.png',
            { maxDiffPixelRatio: 0.02 },
        );
        const rgb2d = await rasterRgb(page);
        for (const [channel, min, max] of [
            [0, 240, 255],
            [1, 240, 255],
            [2, 140, 190],
        ]) {
            expect(rgb2d[channel]).toBeGreaterThanOrEqual(min);
            expect(rgb2d[channel]).toBeLessThanOrEqual(max);
        }

        await carta.loadImage('cube.fits');
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.layoutStore.currentLayoutName,
                ),
            )
            .toBe('3D Cube');
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            'cube.fits',
        );
        await expect(
            page.getByTestId('spectral-profiler-0-header-title'),
        ).toContainText('Z Profile');
        expect(await pixel(page, 8, 8)).toBeCloseTo(1.5);
        await expect(
            page
                .getByTestId('spectral-profiler-0-content')
                .locator('.line-plot-component'),
        ).toHaveScreenshot('dynamic-3d-profile.png', {
            maxDiffPixelRatio: 0.02,
        });
        const rgb3d = await rasterRgb(page);
        for (const [channel, min, max] of [
            [0, 235, 250],
            [1, 210, 235],
            [2, 65, 105],
        ]) {
            expect(rgb3d[channel]).toBeGreaterThanOrEqual(min);
            expect(rgb3d[channel]).toBeLessThanOrEqual(max);
        }

        await page.reload();
        await expect(page.locator('.root-menu')).toBeVisible();
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.layoutStore.userLayoutNames,
                ),
            )
            .toEqual(['2D Image', '3D Cube']);
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.preferenceStore.existLayoutMapping,
                ),
            )
            .toEqual({
                'XY,XY': '2D Image',
                'XY,XY,Z': '3D Cube',
            });
    });

    test('A pending layout cannot be selected as a dynamic layout', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.resetAllPreferences();
        await page.evaluate(() =>
            (window as any).app.preferenceStore.setPreference(
                'dynamicLayoutEnable',
                true,
            ),
        );
        await carta.loadImage('cube.fits');
        const table = await openLayout(page);
        const layoutName = 'Pending E2E';
        let release!: () => void;
        const pending = new Promise<void>((resolve) => {
            release = resolve;
        });
        await page.route(/\/database\/layout$/, async (route) => {
            if (route.request().method() !== 'PUT') return route.fallback();
            await pending;
            await route.fulfill({ status: 500, json: { success: false } });
        });
        const submitted = page.waitForRequest(
            (request) =>
                request.method() === 'PUT' &&
                request.url().endsWith('/database/layout'),
        );
        await table.getByPlaceholder('New layout name').fill(layoutName);
        await table.getByRole('button', { name: 'Save', exact: true }).click();
        await submitted;
        try {
            await expect(
                table.getByPlaceholder('New layout name'),
            ).toBeDisabled();
            await page.getByRole('tab', { name: 'Dynamic Layout' }).click();
            const dropdown = page
                .getByTestId('dynamic-layout-table')
                .getByRole('combobox');
            await expect(dropdown).toBeVisible();
            expect(
                await dropdown.locator('option').allTextContents(),
            ).not.toContain(layoutName);
        } finally {
            release();
        }
        await expect(page.getByRole('alertdialog')).toContainText(
            'Saving user-defined layout failed!',
        );
    });

    test('Dynamic Layout dropdown follows a saved, renamed or canceled layout', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.resetAllPreferences();
        await page.evaluate(() =>
            (window as any).app.preferenceStore.setPreference(
                'dynamicLayoutEnable',
                true,
            ),
        );
        await carta.loadImage('cube.fits');
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.activeFrame.dynamicLayout.ctype,
                ),
            )
            .toBe('XY,XY,Z');

        const name = 'Dropdown E2E';
        const renamed = 'Dropdown E2E renamed';
        const table = await openLayout(page);
        const dialog = page.getByRole('dialog', { name: 'Layout' });
        const layoutTab = dialog.getByRole('tab', {
            name: 'Layout',
            exact: true,
        });
        const dynamicTab = dialog.getByRole('tab', { name: 'Dynamic Layout' });
        const dropdown = page
            .getByTestId('dynamic-layout-table')
            .getByRole('combobox');

        // Blueprint keeps the panel of a hidden tab, so the dropdown exists
        // before the layout is saved.
        await dynamicTab.click();
        await expect(dropdown).toHaveValue('Initial Layout');

        await layoutTab.click();
        const saveRow = table.getByRole('row').first();
        await saveRow.getByPlaceholder('New layout name').fill(name);
        await saveRow.locator('.bp6-control-indicator').click();
        await saveRow.getByRole('button', { name: 'Save' }).click();
        const row = table.getByRole('row').filter({ hasText: name });
        await expect(row).toBeVisible();
        await dynamicTab.click();
        await expect(dropdown).toHaveValue(name);

        await layoutTab.click();
        await row.getByRole('button').nth(1).click();
        await table.getByPlaceholder(name).fill(renamed);
        await table.getByRole('button', { name: 'Rename' }).click();
        // Both names are in the table until the server has removed the old one.
        await expect(table.getByPlaceholder(name)).toHaveCount(0);
        await dynamicTab.click();
        await expect(dropdown).toHaveValue(renamed);

        const confirmation = page.getByRole('alertdialog');
        await dropdown.selectOption('Initial Layout');
        await confirmation.getByRole('button', { name: 'Cancel' }).click();
        await expect(confirmation).toBeHidden();
        await expect(dropdown).toHaveValue(renamed);

        await dropdown.selectOption('Initial Layout');
        await confirmation.getByRole('button', { name: 'OK' }).click();
        await expect(dropdown).toHaveValue('Initial Layout');
    });

    test('A layout that cannot be saved does not become a dynamic layout', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.resetAllPreferences();
        await page.evaluate(() =>
            (window as any).app.preferenceStore.setPreference(
                'dynamicLayoutEnable',
                true,
            ),
        );
        await carta.loadImage('cube.fits');
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.activeFrame.dynamicLayout.ctype,
                ),
            )
            .toBe('XY,XY,Z');
        const mapping = () =>
            page.evaluate(() => ({
                ...(window as any).app.preferenceStore.existLayoutMapping,
            }));

        const table = await openLayout(page);
        const saveRow = table.getByRole('row').first();
        const name = saveRow.getByPlaceholder('New layout name');
        const saveDynamicLayout = async (layoutName: string) => {
            await name.fill(layoutName);
            await saveRow.locator('.bp6-control-indicator').click();
            await saveRow.getByRole('button', { name: 'Save' }).click();
        };
        const alert = page.getByRole('alertdialog');
        const closeSaveError = async () => {
            await expect(alert).toContainText(
                'Saving user-defined layout failed!',
            );
            // The dialog clears the name when it has finished the save.
            await expect(name).toHaveValue('');
            await alert.getByRole('button', { name: 'OK' }).click();
            await expect(alert).toBeHidden();
        };

        // Save a layout to overwrite later, then change the layout on screen.
        await name.fill('Failed save E2E');
        await saveRow.getByRole('button', { name: 'Save' }).click();
        await expect(name).toHaveValue('');
        await table
            .getByRole('row')
            .filter({ hasText: 'Cube Analysis' })
            .getByRole('button', { name: 'Apply' })
            .click();
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.layoutStore.currentLayoutName,
                ),
            )
            .toBe('Cube Analysis');
        const groups = await tabGroups(page);

        await page.route(/\/database\/layout$/, (route) =>
            route.request().method() === 'PUT'
                ? route.fulfill({ status: 500, json: { success: false } })
                : route.fallback(),
        );

        await saveDynamicLayout('Refused E2E');
        await closeSaveError();
        expect(await mapping()).toEqual({});

        await saveDynamicLayout('Failed save E2E');
        await expect(alert).toContainText('overwrite the existing layout');
        await alert.getByRole('button', { name: 'OK' }).click();
        await closeSaveError();
        expect(await mapping()).toEqual({});
        // The layout on screen is not replaced by the version saved before.
        expect(await tabGroups(page)).toEqual(groups);

        await page.unroute(/\/database\/layout$/);
        await saveDynamicLayout('Failed save E2E');
        await alert.getByRole('button', { name: 'OK' }).click();
        await expect.poll(mapping).toEqual({ 'XY,XY,Z': 'Failed save E2E' });
        expect(await tabGroups(page)).toEqual(groups);
    });
});

test('Menu bar reflects whether an image is loaded', async ({ page }) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    const snippetsEnabled = await page.evaluate(
        () => (window as any).app.preferenceStore.isCodeSnippetsEnabled,
    );
    await page.getByRole('menuitem', { name: 'File' }).click();
    await expect(
        page.getByRole('menuitem', { name: /Open Image/ }),
    ).toBeEnabled();
    await expect(
        page.getByRole('menuitem', { name: /Append Image/ }),
    ).toBeDisabled();
    await expect(
        page.getByRole('menuitem', { name: /Save Image/ }),
    ).toBeDisabled();
    for (const name of [
        /Close Image/,
        'Multi-Color Blending',
        'Import Regions',
        'Export Regions',
        /Import Catalog/,
    ]) {
        await expect(page.getByRole('menuitem', { name })).toBeDisabled();
    }
    for (const name of ['Open Workspace', 'Save Workspace', 'Preferences']) {
        await expect(page.getByRole('menuitem', { name })).toBeEnabled();
    }
    await page.getByRole('menuitem', { name: 'View' }).click();
    for (const name of ['Layout', 'Online Data Query']) {
        await expect(page.getByRole('menuitem', { name })).toBeEnabled();
    }
    if (snippetsEnabled) {
        await expect(
            page.getByRole('menuitem', { name: 'Code Snippets' }),
        ).toBeEnabled();
    } else {
        await expect(
            page.getByRole('menuitem', { name: 'Code Snippets' }),
        ).toHaveCount(0);
    }
    for (const name of [
        'File Header',
        'Contours',
        'Vector Overlay',
        'Image Fitting',
    ]) {
        await expect(page.getByRole('menuitem', { name })).toBeDisabled();
    }

    await carta.loadImage('single.fits');
    await page.getByRole('menuitem', { name: 'File' }).click();
    for (const name of [
        /Append Image/,
        /Save Image/,
        /Close Image/,
        /Import Regions/,
        /Import Catalog/,
        'Multi-Color Blending',
    ]) {
        await expect(page.getByRole('menuitem', { name })).toBeEnabled();
    }
    await page.getByRole('menuitem', { name: 'View' }).click();
    for (const name of [
        'Layout',
        'File Header',
        'Contours',
        'Vector Overlay',
        'Image Fitting',
        'Online Data Query',
    ]) {
        await expect(page.getByRole('menuitem', { name })).toBeEnabled();
    }
    if (snippetsEnabled) {
        await expect(
            page.getByRole('menuitem', { name: 'Code Snippets' }),
        ).toBeEnabled();
    } else {
        await expect(
            page.getByRole('menuitem', { name: 'Code Snippets' }),
        ).toHaveCount(0);
    }
    await page.getByRole('menuitem', { name: 'Widgets' }).click();
    for (const name of [
        'Statistics Widget',
        'Histogram Widget',
        'Animator Widget',
        'Channel Map Control',
        'Render Configuration Widget',
        'Stokes Analysis Widget',
        'Catalog Widget',
        'Spectral Line Query Widget',
        'PV Generator',
    ]) {
        await expect(page.getByRole('menuitem', { name })).toBeEnabled();
    }
    await page.getByRole('menuitem', { name: /Info Panels/ }).hover();
    for (const name of [
        'Region List Widget',
        'Image List Widget',
        'Cursor Info Widget',
        'Log Widget',
    ]) {
        await expect(
            page.getByRole('menuitem', { name, exact: true }),
        ).toBeEnabled();
    }
    await page.getByRole('menuitem', { name: /Profiles/ }).hover();
    for (const name of ['Spatial Profiler', 'Spectral Profiler']) {
        await expect(
            page.getByRole('menuitem', { name, exact: true }),
        ).toBeEnabled();
    }
    await page.getByRole('menuitem', { name: 'Help' }).click();
    for (const name of ['Online Manual', /Controls and Shortcuts/, 'About']) {
        await expect(page.getByRole('menuitem', { name })).toBeEnabled();
    }
});

// Layer 07: each widget menu item creates its widget by type from the registration table.
test('Every widget menu item opens its widget', async ({ page }) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    const shown = (type: string) =>
        page.evaluate(
            (type) =>
                (window as any).app.widgetsStore.floatingWidgets.filter(
                    (widget: any) => widget.type === type,
                ).length,
            type,
        );
    const entries: [string | string[], string][] = [
        ['Statistics Widget', 'stats'],
        ['Histogram Widget', 'histogram'],
        ['Animator Widget', 'animator'],
        ['Render Configuration Widget', 'render-config'],
        ['Stokes Analysis Widget', 'stokes'],
        ['Catalog Widget', 'catalog-overlay'],
        ['Spectral Line Query Widget', 'spectral-line-query'],
        ['PV Generator', 'pv-generator'],
        [['Info Panels', 'Region List Widget'], 'region-list'],
        [['Info Panels', 'Image List Widget'], 'layer-list'],
        [['Info Panels', 'Cursor Info Widget'], 'cursor-info'],
        [['Info Panels', 'Log Widget'], 'log'],
        [['Profiles', 'Spatial Profiler'], 'spatial-profiler'],
        [['Profiles', 'Spectral Profiler'], 'spectral-profiler'],
    ];
    for (const [item, type] of entries) {
        const before = await shown(type);
        await carta.selectMenuItem('Widgets', item);
        await expect
            .poll(() => shown(type), { message: type })
            .toBe(before + 1);
        const id = await page.evaluate(
            (type) =>
                (window as any).app.widgetsStore.floatingWidgets
                    .filter((widget: any) => widget.type === type)
                    .at(-1).id,
            type,
        );
        await expect(
            page.locator(
                `[data-testid^="${id}"][data-testid$="-header-title"]`,
            ),
        ).toBeVisible();
        await carta.closeWidget(id);
        await expect.poll(() => shown(type), { message: type }).toBe(before);
    }
});

test('Failed layout removal keeps the original dynamic mapping', async ({
    page,
}) => {
    await boot(page);
    const table = await openLayout(page);
    const name = table.getByPlaceholder('New layout name');
    await name.fill('Original');
    await table.getByRole('button', { name: 'Save' }).click();
    await expect(name).toHaveValue('');
    await page.evaluate(() =>
        (window as any).app.preferenceStore.setPreference('dynamicLayout', {
            XY: 'Original',
        }),
    );
    await page.route('**/database/layout', (route) =>
        route.request().method() === 'DELETE'
            ? route.fulfill({ json: { success: false } })
            : route.continue(),
    );
    const row = table.getByRole('row').filter({ hasText: 'Original' });
    await row.getByRole('button').nth(1).click();
    await table.getByPlaceholder('Original').fill('Replacement');
    await table.getByRole('button', { name: 'Rename' }).click();
    await expect(
        page.getByText('Renaming user-defined layout failed!'),
    ).toBeVisible();
    await expect(table.getByPlaceholder('Original')).toBeVisible();
    await expect(
        table.getByRole('row').filter({ hasText: 'Replacement' }),
    ).toBeVisible();
    expect(
        await page.evaluate(
            () => (window as any).app.preferenceStore.existLayoutMapping.XY,
        ),
    ).toBe('Original');
});

test('Log severity and tag filters survive clearing the visible rows', async ({
    page,
}) => {
    const db = new WorkspaceDatabase();
    await db.install(page);
    await new PreferenceStore().install(page);
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    await carta.selectMenuItem('Widgets', ['Info Panels', 'Log Widget']);
    const widget = page.locator('.log').last();
    const rows = widget.locator('.log-content');
    const level = widget.locator('.log-level select');
    const warn = widget
        .locator('.tag-list')
        .getByText('p2-warn', { exact: true });
    await level.selectOption({ label: 'Info' });
    await page.evaluate(() => {
        const log = (window as any).app.logStore;
        log.addInfo('Loaded P2', ['p2-info']);
        log.addWarning('Warning P2', ['p2-warn']);
        log.addError('Error P2', ['p2-error']);
    });
    for (const message of ['Loaded P2', 'Warning P2', 'Error P2'])
        await expect(rows).toContainText(message);
    await level.selectOption({ label: 'Warning' });
    await expect(rows).not.toContainText('Loaded P2');
    await warn.click();
    await expect(rows).not.toContainText('Warning P2');
    await expect(rows).toContainText('Error P2');
    await save(page, db);
    await warn.click();
    await level.selectOption({ label: 'Debug' });
    expect(await openWorkspace(page)).toBe(0);
    await expect(level.locator('option:checked')).toHaveText('Warning');
    await widget.locator('.log-footer-right button').click();
    await expect(rows).toContainText('No log entries');
    await page.evaluate(() => {
        const log = (window as any).app.logStore;
        log.addWarning('After clear P2', ['p2-warn']);
        log.addInfo('New info P2', ['p2-info']);
    });
    await expect(level.locator('option:checked')).toHaveText('Warning');
    await expect(widget.locator('.tag-list .tag-hidden')).toHaveText('p2-warn');
    await expect(rows).not.toContainText('After clear P2');
    await warn.click();
    await expect(rows).toContainText('After clear P2');
    await expect(rows).not.toContainText('New info P2');
    await level.selectOption({ label: 'Info' });
    await expect(rows).toContainText('New info P2');
    await expect(rows).not.toContainText('Loaded P2');
});

// carta-frontend #3330: a position of 0 was saved as an empty text, which the layout schema refuses.
test('A layout with a floating widget at the left edge can be saved and applied', async ({
    page,
}) => {
    const carta = await boot(page);
    await carta.loadImage('cube.fits');
    await carta.selectMenuItem('Widgets', 'Histogram Widget');
    const histogram = page.locator('.floating-widget').filter({
        has: page.getByTestId('histogram-0-header-title'),
    });
    const before = (await histogram.boundingBox())!;
    // Pull the left edge of the widget to the left edge of the window.
    await page.mouse.move(before.x + 2, before.y + before.height / 2);
    await page.mouse.down();
    await page.mouse.move(2, before.y + before.height / 2, { steps: 10 });
    await page.mouse.up();
    await expect.poll(async () => (await histogram.boundingBox())!.x).toBe(0);
    const pulled = (await histogram.boundingBox())!;
    expect(pulled.width).toBeGreaterThan(before.width);

    const table = await openLayout(page);
    const name = table.getByPlaceholder('New layout name');
    await name.fill('Left edge');
    await table.getByRole('button', { name: 'Save' }).click();
    const row = table.getByRole('row').filter({ hasText: 'Left edge' });
    await expect(name).toHaveValue('');
    await expect(
        page.getByText('Saving user-defined layout failed!'),
    ).toHaveCount(0);
    await expect(row).toBeVisible();

    await table
        .getByRole('row')
        .filter({ hasText: 'Cube View' })
        .getByRole('button', { name: 'Apply' })
        .click();
    await expect(histogram).toHaveCount(0);
    await row.getByRole('button', { name: 'Apply' }).click();
    await expect.poll(() => histogram.boundingBox()).toEqual(pulled);

    await row.getByRole('button').nth(2).click();
    await page.getByRole('button', { name: 'OK' }).click();
    await expect(row).toHaveCount(0);
});
