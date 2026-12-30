import { expect, test, type Locator, type Page } from '../fixtures';
import {
    fixtureBrowserPath,
    PlaywrightDevPage,
    previewButton,
    pvCutDropdown,
} from '../utilities';

const WIDGETS: [string | string[], string][] = [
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

const floatingIds = (page: Page, type: string) =>
    page.evaluate(
        (type) =>
            (window as any).app.widgetsStore.floatingWidgets
                .filter((widget: any) => widget.type === type)
                .map((widget: any) => widget.id as string),
        type,
    );

const hasPopout = (page: Page) =>
    page.evaluate(() => (window as any).app.layoutStore.hasPopoutWidget);

/** Pops out a widget: the image viewer by its button, and any other one, which has no button, by the command. */
async function openPopout(page: Page, id: string) {
    const opened = page.waitForEvent('popup');
    const button = page.getByTestId(`${id}-header-popout-button`);
    if (id === 'image-view') {
        await button.click();
    } else {
        await expect(button).toHaveCount(0);
        expect(
            await page.evaluate(
                (id) => (window as any).app.widgetsStore.popOutWidget(id),
                id,
            ),
            id,
        ).toBe(true);
    }
    const popup = await opened;
    await popup.setViewportSize({ width: 900, height: 700 });
    await expect(
        popup.locator('.flexlayout__floating_window_content'),
    ).toBeVisible();
    return popup;
}

/** Opens a floating widget from the menu and pops it out. */
async function popOutWidget(
    page: Page,
    carta: PlaywrightDevPage,
    item: string | string[],
    type: string,
) {
    await carta.selectMenuItem('Widgets', item);
    await expect.poll(() => floatingIds(page, type)).toHaveLength(1);
    const [id] = await floatingIds(page, type);
    const popup = await openPopout(page, id);
    await expect.poll(() => floatingIds(page, type)).toEqual([]);
    return { id, popup };
}

/** Closes a pop-out window with its own close button. */
async function closeWindow(popup: Page, id: string) {
    const closed = popup.waitForEvent('close');
    await popup
        .getByTestId(`${id}-header-close-popout-button`)
        .click()
        // The window can be gone before the click reports back.
        .catch((error) => {
            if (!popup.isClosed()) throw error;
        });
    await closed;
}

/** Shows the settings of a widget in their own window. The user interface has no button for it. */
async function popOutSettings(page: Page, idOrType: string) {
    const opened = page.waitForEvent('popup');
    expect(
        await page.evaluate(
            (idOrType) =>
                (window as any).app.widgetsStore.popOutSettings(idOrType),
            idOrType,
        ),
        idOrType,
    ).toBe(true);
    const popup = await opened;
    await popup.setViewportSize({ width: 500, height: 600 });
    const [id] = await floatingIds(page, 'floating-settings');
    await expect(popup.getByTestId(`${id}-content`)).toBeVisible();
    return { id, popup };
}

const DIALOGS = [
    'about-dialog',
    'online-data-query-dialog',
    'snippet-dialog',
    'contour-dialog',
    'external-page-dialog',
    'file-browser-dialog',
    'file-info-dialog',
    'fitting-dialog',
    'layout-dialog',
    'preference-dialog',
    'region-dialog',
    'stokes-dialog',
    'vector-dialog',
    'workspace-dialog',
];

const showDialog = (page: Page, id: string) =>
    page.evaluate((id) => {
        const { dialogStore, fileBrowserStore } = (window as any).app;
        if (id === 'file-browser-dialog') fileBrowserStore.showFileBrowser(0);
        else dialogStore.showDialog(id, { mode: 2 });
    }, id);

const isDialogOpen = (page: Page, id: string) =>
    page.evaluate((id) => {
        const { dialogStore } = (window as any).app;
        return id === 'workspace-dialog'
            ? dialogStore.workspaceDialogMode !== 0
            : dialogStore.dialogVisible.get(id);
    }, id);

/** Clicks a button that closes its window, which can be gone before the click reports back. */
const clickAndClose = (popup: Page, button: Locator) =>
    button.click().catch((error) => {
        if (!popup.isClosed()) throw error;
    });

async function popOutDialog(page: Page, id: string) {
    const opened = page.waitForEvent('popup');
    // The user interface has no button for it.
    await expect(page.getByTestId(`${id}-header-popout-button`)).toHaveCount(0);
    expect(
        await page.evaluate(
            (id) => (window as any).app.dialogStore.popOutDialog(id),
            id,
        ),
        id,
    ).toBe(true);
    const popup = await opened;
    await popup.setViewportSize({ width: 900, height: 700 });
    await expect(popup.getByTestId(id), id).toBeVisible();
    return popup;
}

/** Checks that a plot fills its container when its window grows and shrinks. */
async function expectPlotToFollow(popup: Page, container: Locator) {
    for (const width of [700, 1100, 800]) {
        await popup.setViewportSize({ width, height: 700 });
        await expect
            .poll(() =>
                container.evaluate((element) => {
                    const canvas = element.querySelector('canvas')!;
                    return Math.abs(canvas.offsetWidth - element.offsetWidth);
                }),
            )
            .toBeLessThan(5);
        expect(
            await container.evaluate((element) => element.offsetWidth),
        ).toBeGreaterThan(width * 0.4);
    }
}

/** Pops out the docked widget of a type, after showing its tab. */
async function popOutDocked(page: Page, type: string) {
    const id = await page.evaluate((type) => {
        const app = (window as any).app;
        app.widgetsStore.selectDockedWidgetTab(type);
        let id = '';
        app.layoutStore.layoutModel.visitNodes((node: any) => {
            if (node.getType() === 'tab' && node.getComponent() === type)
                id = node.getId();
        });
        return id;
    }, type);
    const popup = await openPopout(page, id);
    return { id, popup };
}

async function start(page: Page, image = 'cube.fits') {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage(image);
    return carta;
}

/** Pops out the only floating widget of a type, checks it there, and checks it again after its window closes. */
async function checkPopout(
    page: Page,
    type: string,
    check: (view: Page) => Promise<void>,
) {
    await expect.poll(() => floatingIds(page, type)).toHaveLength(1);
    const [id] = await floatingIds(page, type);
    const popup = await openPopout(page, id);
    await check(popup);
    await popup.close({ runBeforeUnload: true });
    await expect.poll(() => floatingIds(page, type)).toEqual([id]);
    await check(page);
}

/**
 * Stops the animation frames of the main window, as a browser does when the window is hidden. Playwright keeps a
 * minimized window visible.
 */
const stopFrames = (page: Page) =>
    page.evaluate(() => {
        window.requestAnimationFrame = () => 0;
    });

test.describe('Widgets in their own window', () => {
    test('Every widget pops out from floating and returns when its window closes', async ({
        page,
    }) => {
        test.slow();
        const carta = await start(page);
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        for (const [item, type] of WIDGETS) {
            await test.step(type, async () => {
                const { id, popup } = await popOutWidget(
                    page,
                    carta,
                    item,
                    type,
                );
                const content = popup.getByTestId(`${id}-content`);
                await expect(content).toBeVisible();
                await expect(content.locator('*').first()).toBeAttached();
                await closeWindow(popup, id);
                await expect
                    .poll(() => floatingIds(page, type), { message: type })
                    .toEqual([id]);
                await expect.poll(() => hasPopout(page)).toBe(false);
                await expect(
                    page.getByTestId(`${id}-header-title`),
                ).toBeVisible();
                await carta.closeWidget(id);
            });
        }
        expect(errors).toEqual([]);
    });

    test('A docked widget pops out, blocks saving, and docks back in its place', async ({
        page,
    }) => {
        await start(page);
        const place = () =>
            page.evaluate(() => {
                const model = (window as any).app.layoutStore.layoutModel;
                const tabs: string[][] = [];
                model.visitNodes((node: any) => {
                    if (node.getType() === 'tabset')
                        tabs.push(
                            node.getChildren().map((tab: any) => tab.getId()),
                        );
                });
                return tabs;
            });
        const before = await place();
        const { id, popup } = await popOutDocked(page, 'render-config');
        await expect(popup.getByTestId(`${id}-content`)).toBeVisible();
        await expect(page.getByTestId(`${id}-content`)).toHaveCount(0);
        expect(
            await page.evaluate(() => (window as any).app.workspaceSaveBlocker),
        ).toBe(
            'Cannot save workspace while a widget is popped out. Please dock it first.',
        );
        await popup.close({ runBeforeUnload: true });
        await expect(page.getByTestId(`${id}-content`)).toBeVisible();
        expect(await place()).toEqual(before);
    });

    test('The close button of a popped-out image viewer docks it back', async ({
        page,
    }) => {
        await start(page);
        const { id, popup } = await popOutDocked(page, 'image-view');
        await expect(popup.getByTestId('viewer-div')).toBeVisible();
        await closeWindow(popup, id);
        await expect(page.getByTestId('viewer-div')).toBeVisible();
        await expect.poll(() => hasPopout(page)).toBe(false);
        await expect(
            page.getByTestId(`${id}-header-close-popout-button`),
        ).toHaveCount(0);
    });

    test('The other widgets keep their sizes while the image viewer is popped out', async ({
        page,
    }) => {
        await start(page);
        /** The boxes of the docked widgets around the image viewer, by tab ID. */
        const boxes = () =>
            page.evaluate(() => {
                const boxes: Record<string, number[]> = {};
                (window as any).app.layoutStore.layoutModel.visitNodes(
                    (node: any) => {
                        if (
                            node.getType() !== 'tab' ||
                            node.isPoppedOut() ||
                            !node.isVisible() ||
                            node.getId() === 'image-view'
                        )
                            return;
                        const box = document
                            .querySelector(
                                `[data-testid="${node.getId()}-content"]`,
                            )
                            ?.getBoundingClientRect();
                        if (box)
                            boxes[node.getId()] = [
                                box.x,
                                box.y,
                                box.width,
                                box.height,
                            ].map(Math.round);
                    },
                );
                return boxes;
            });
        const before = await boxes();
        expect(Object.keys(before).length).toBeGreaterThan(1);
        const viewer = await page.getByTestId('viewer-div').boundingBox();

        const { id, popup } = await popOutDocked(page, 'image-view');
        await expect(popup.getByTestId('viewer-div')).toBeVisible();
        expect(await boxes()).toEqual(before);
        await expect(page.getByTestId('image-view-placeholder')).toBeVisible();

        await closeWindow(popup, id);
        await expect(page.getByTestId('image-view-placeholder')).toHaveCount(0);
        await expect
            .poll(() => page.getByTestId('viewer-div').boundingBox())
            .toEqual(viewer);
        expect(await boxes()).toEqual(before);
    });

    test('The settings of every widget pop out, go back to the main window, and close with their widget', async ({
        page,
    }) => {
        test.slow();
        const carta = await start(page);
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        const types = [
            'image-view',
            'stokes',
            'histogram',
            'animator',
            'render-config',
            'catalog-overlay',
            'layer-list',
            'spatial-profiler',
            'spectral-profiler',
        ];
        for (const type of types) {
            await test.step(type, async () => {
                const item = WIDGETS.find((widget) => widget[1] === type)?.[0];
                if (item) await carta.selectMenuItem('Widgets', item);
                // The new floating widget, and not a docked one of the same type
                const [widgetId = type] = await floatingIds(page, type);

                const { id, popup } = await popOutSettings(page, widgetId);
                await expect(
                    popup.getByTestId(`${id}-content`).locator('*').first(),
                ).toBeAttached();
                await expect(page.getByTestId(`${id}-content`)).toHaveCount(0);
                await closeWindow(popup, id);
                await expect(page.getByTestId(`${id}-content`)).toBeVisible();

                const again = await popOutSettings(page, widgetId);
                const closed = again.popup.waitForEvent('close');
                if (item) await carta.closeWidget(widgetId);
                else
                    await page.evaluate(
                        (id) =>
                            (
                                window as any
                            ).app.widgetsStore.removeFloatingWidget(id),
                        id,
                    );
                await closed;
                expect(await floatingIds(page, 'floating-settings')).toEqual(
                    [],
                );
            });
        }
        expect(errors).toEqual([]);
    });

    test('Popped-out settings change a popped-out image viewer', async ({
        page,
    }) => {
        await start(page);
        const viewer = await popOutDocked(page, 'image-view');
        const { id, popup } = await popOutSettings(page, 'image-view');
        await popup.getByRole('tab', { name: 'Grid' }).click();
        const grid = popup
            .getByRole('tabpanel', { name: 'Grids', exact: true })
            .locator('.bp6-form-group')
            .filter({
                has: popup.locator('.bp6-label', { hasText: /^WCS grid\s*$/ }),
            })
            .getByRole('checkbox');
        const before = await viewer.popup
            .getByTestId('viewer-div')
            .screenshot();
        await grid.click({ force: true });
        await expect(grid).toBeChecked();
        await expect
            .poll(async () =>
                before.equals(
                    await viewer.popup.getByTestId('viewer-div').screenshot(),
                ),
            )
            .toBe(false);

        await closeWindow(popup, id);
        await expect(page.getByTestId(`${id}-content`)).toBeVisible();
        await page.getByRole('tab', { name: 'Grid' }).click();
        await expect(
            page
                .getByRole('tabpanel', { name: 'Grids', exact: true })
                .getByRole('checkbox')
                .first(),
        ).toBeChecked();
    });

    test('Every dialog pops out, goes back to the main window, and closes with its window', async ({
        page,
    }) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(String(error)));
        await start(page);
        for (const id of DIALOGS) {
            await showDialog(page, id);
            const popup = await popOutDialog(page, id);
            await expect(page.getByTestId(id)).toHaveCount(0);

            let closed = popup.waitForEvent('close');
            await clickAndClose(
                popup,
                popup.getByTestId(`${id}-header-close-popout-button`),
            );
            await closed;
            await expect(page.getByTestId(id), id).toBeVisible();

            const again = await popOutDialog(page, id);
            closed = again.waitForEvent('close');
            if (id === 'contour-dialog') {
                await again.close({ runBeforeUnload: true });
            } else {
                await clickAndClose(
                    again,
                    again.getByTestId(`${id}-header-close-button`),
                );
            }
            await closed;
            await expect(page.getByTestId(id), id).toHaveCount(0);
            expect(await isDialogOpen(page, id), id).toBe(false);
        }
        expect(errors).toEqual([]);
    });

    for (const [id, selector] of [
        ['hotkey-dialog', '.hotkeys-grid'],
        ['share-work-dialog', '.share-workspace-dialog'],
    ]) {
        test(`The modal ${id} moves into its window and back`, async ({
            page,
        }) => {
            await start(page);
            await showDialog(page, id);
            await expect(page.locator(selector)).toBeVisible();
            const opened = page.waitForEvent('popup');
            expect(
                await page.evaluate(
                    (id) => (window as any).app.dialogStore.popOutDialog(id),
                    id,
                ),
            ).toBe(true);
            const popup = await opened;
            await expect(popup.locator(selector)).toBeVisible();
            await expect(page.locator(selector)).toHaveCount(0);
            await clickAndClose(
                popup,
                popup.getByTitle('Put the dialog back in the main window'),
            );
            await expect(page.locator(selector)).toBeVisible();
            expect(await isDialogOpen(page, id)).toBe(true);
        });
    }

    test('Reopening a dialog cancels its pending pop-out', async ({ page }) => {
        await start(page);
        const id = 'preference-dialog';
        await showDialog(page, id);
        await expect(page.getByTestId(id)).toBeVisible();
        const moved = await page.evaluate((id) => {
            const { dialogStore } = (window as any).app;
            const pending = dialogStore.popOutDialog(id);
            dialogStore.hideDialog(id);
            dialogStore.showDialog(id);
            return pending;
        }, id);
        expect(moved).toBe(false);
        await expect(page.getByTestId(id)).toBeVisible();
        await expect.poll(() => page.context().pages().length).toBe(1);
    });

    test('A popped-out file browser opens an image', async ({ page }) => {
        await start(page);
        await showDialog(page, 'file-browser-dialog');
        const popup = await popOutDialog(page, 'file-browser-dialog');
        await popup
            .getByPlaceholder('Filter by filename with fuzzy search')
            .fill('matching-cube');
        await popup
            .getByTestId('file-browser-dialog')
            .getByText('matching-cube.fits', { exact: true })
            .first()
            .click();
        const closed = popup.waitForEvent('close');
        await clickAndClose(
            popup,
            popup.getByRole('button', { name: 'Load', exact: true }),
        );
        await closed;
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.activeFrame?.filename),
            )
            .toBe('matching-cube.fits');
    });

    test('A popped-out contour dialog keeps its settings, draws contours and closes on Escape', async ({
        page,
    }) => {
        await start(page);
        await showDialog(page, 'contour-dialog');
        await page.getByRole('button', { name: 'Generate' }).click();
        const levels = (dialog: Locator) =>
            dialog.locator('.bp6-tag-input .bp6-tag').allTextContents();
        const generated = await levels(page.getByTestId('contour-dialog'));
        expect(generated).toHaveLength(5);

        const popup = await popOutDialog(page, 'contour-dialog');
        const dialog = popup.getByTestId('contour-dialog');
        expect(await levels(dialog)).toEqual(generated);
        await expectPlotToFollow(popup, dialog.locator('.histogram-plot'));
        await dialog.getByRole('button', { name: 'Apply' }).click();
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.activeFrame.contourConfig.isEnabled,
                ),
            )
            .toBe(true);
        // A click in the main window leaves the dialog open.
        await page.getByTestId('viewer-div').click();
        await expect(dialog).toBeVisible();
        await dialog.getByRole('tab', { name: 'Styling' }).click();
        const closed = popup.waitForEvent('close');
        await popup.keyboard.press('Escape').catch((error) => {
            if (!popup.isClosed()) throw error;
        });
        await closed;
        expect(await isDialogOpen(page, 'contour-dialog')).toBe(false);
    });

    test('The windows of dialogs close with the main window', async ({
        page,
    }) => {
        await start(page);
        await showDialog(page, 'preference-dialog');
        const popup = await popOutDialog(page, 'preference-dialog');
        const closed = popup.waitForEvent('close');
        await page.reload();
        await closed;
    });

    test('The plot of a popped-out widget follows the size of its window', async ({
        page,
    }) => {
        await start(page);
        const { popup } = await popOutDocked(page, 'render-config');
        await expectPlotToFollow(
            popup,
            popup.locator('.line-plot-component').first(),
        );
    });

    test('A dropdown closes after a choice, on an outside click and on Escape', async ({
        page,
    }) => {
        await start(page);
        const { popup } = await popOutDocked(page, 'render-config');
        const dropdown = popup.locator('.colormap-select-popover');
        const button = popup.getByTestId('colormap-dropdown');
        const colorMap = () =>
            page.evaluate(
                () => (window as any).app.activeFrame.renderConfig.colorMap,
            );

        await button.click();
        await expect(dropdown).toBeVisible();
        await dropdown.getByText('viridis', { exact: true }).click();
        await expect.poll(colorMap).toBe('viridis');
        await expect(dropdown).toHaveCount(0);

        await button.click();
        await expect(dropdown).toBeVisible();
        await popup.mouse.click(5, 690);
        await expect(dropdown).toHaveCount(0);

        await button.click();
        await expect(dropdown).toBeVisible();
        await popup.keyboard.press('Escape');
        await expect(dropdown).toHaveCount(0);
        expect(await colorMap()).toBe('viridis');
    });

    test('The color picker follows a drag and closes on an outside click', async ({
        page,
    }) => {
        await start(page);
        const { popup } = await popOutDocked(page, 'render-config');
        const nanColor = () =>
            page.evaluate(
                () => (window as any).app.imageViewConfigStore.nanColor,
            );
        await popup.locator('.nan-color-button button').first().click();
        const saturation = popup.locator(
            '.color-picker-popup .w-color-saturation',
        );
        await expect(saturation).toBeVisible();
        const box = (await saturation.boundingBox())!;
        await popup.mouse.move(box.x + 10, box.y + 10);
        await popup.mouse.down();
        await expect.poll(nanColor).toMatch(/^rgb/);
        const pressed = await nanColor();
        await popup.mouse.move(box.x + box.width - 10, box.y + 10, {
            steps: 5,
        });
        await expect.poll(nanColor).not.toBe(pressed);
        await expect(saturation).toBeVisible();
        await popup.mouse.up();
        await page.waitForTimeout(300);
        const released = await nanColor();
        // The picker lets go: a move without a button changes nothing.
        await popup.mouse.move(box.x + 10, box.y + box.height - 10);
        await page.waitForTimeout(300);
        expect(await nanColor()).toBe(released);
        await popup.mouse.click(5, 690);
        await expect(saturation).toHaveCount(0);
    });

    test('Table columns resize, and a selected row copies', async ({
        page,
        context,
    }) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write']);
        const carta = await start(page);
        const { popup } = await popOutWidget(
            page,
            carta,
            ['Info Panels', 'Image List Widget'],
            'layer-list',
        );
        const headers = popup.locator(
            '.bp6-table-column-headers .bp6-table-header',
        );
        const width = async () => (await headers.first().boundingBox())!.width;
        const before = await width();
        const box = (await headers.first().boundingBox())!;
        await popup.mouse.move(box.x + box.width - 2, box.y + 10);
        await popup.mouse.down();
        await popup.mouse.move(box.x + box.width + 58, box.y + 10, {
            steps: 5,
        });
        await popup.mouse.up();
        await expect.poll(width).toBeGreaterThan(before + 40);

        // Select the row by its header, then copy it.
        await popup.bringToFront();
        const row = (await popup
            .locator('.bp6-table-row-headers .bp6-table-header')
            .first()
            .boundingBox())!;
        await popup.mouse.move(row.x + 8, row.y + row.height / 2);
        await popup.mouse.down();
        await popup.mouse.up();
        await expect(
            popup.locator('.bp6-table-selection-region').first(),
        ).toBeAttached();
        await popup.keyboard.press('ControlOrMeta+c');
        await expect
            .poll(() => popup.evaluate(() => navigator.clipboard.readText()))
            .toContain('cube.fits');
    });

    test('Copy takes the highlighted text of the window, not the region', async ({
        page,
        context,
    }) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write']);
        const carta = await start(page);
        await page.evaluate(() => {
            const app = (window as any).app;
            const regionSet = app.activeFrame.regionSet;
            const region = regionSet.addRectangularRegion({ x: 8, y: 8 }, 4, 4);
            regionSet.setFocusedRegion(region);
        });
        const { id, popup } = await popOutWidget(
            page,
            carta,
            ['Info Panels', 'Log Widget'],
            'log',
        );
        await popup.bringToFront();
        const entry = popup
            .getByTestId(`${id}-content`)
            .locator('code')
            .first();
        await entry.click({ clickCount: 3 });
        const selected = await popup.evaluate(() =>
            window.getSelection()!.toString().trim(),
        );
        expect(selected.length).toBeGreaterThan(0);
        await popup.keyboard.press('ControlOrMeta+c');
        await expect
            .poll(() => popup.evaluate(() => navigator.clipboard.readText()))
            .toContain(selected);
        expect(
            await page.evaluate(
                () => (window as any).app.regionClipboard === null,
            ),
        ).toBe(true);
    });

    test('A shortcut acts once with two widgets in one window', async ({
        page,
    }) => {
        await start(page);
        const { id, popup } = await popOutDocked(page, 'render-config');
        // Dock a second widget beside the first, as dragging its tab there does.
        const other = await page.evaluate((id) => {
            const model = (window as any).app.layoutStore.layoutModel;
            let other = '';
            model.visitNodes((node: any) => {
                if (node.getType() !== 'tab') return;
                if (node.getComponent() === 'animator') other = node.getId();
            });
            model.doAction({
                type: 'FlexLayout_MoveNode',
                data: {
                    fromNode: other,
                    toNode: model.getNodeById(id).getParent().getId(),
                    location: 'right',
                    index: -1,
                },
            });
            return other;
        }, id);
        await expect(popup.getByTestId(`${other}-content`)).toBeVisible();
        await expect(popup.getByTestId(`${id}-content`)).toBeVisible();
        const channelOf = () =>
            page.evaluate(() => (window as any).app.activeFrame.channel);
        const channel = await channelOf();
        const shortcut = await page.evaluate(
            () =>
                (window as any).app.modifierString
                    .replace(/ /g, '')
                    .replace(/^\w/, (c: string) => c.toUpperCase()) + 'ArrowUp',
        );
        await popup.bringToFront();
        await popup.locator('body').click({ position: { x: 5, y: 690 } });
        await popup.keyboard.press(shortcut);
        await expect.poll(channelOf).toBe(channel + 1);
        await page.waitForTimeout(500);
        expect(await channelOf()).toBe(channel + 1);
    });

    test('A catalog and its plot pop out and return with their data', async ({
        page,
    }) => {
        await start(page, 'catalogs/catalog-image.fits');

        await page.evaluate(
            (directory) =>
                (window as any).app.appendCatalog(
                    directory,
                    'catalog-sky.vot',
                    50,
                ),
            `${fixtureBrowserPath}/catalogs`,
        );
        await checkPopout(page, 'catalog-overlay', (view) =>
            expect(
                view.getByTestId('catalog-table-filtering-info'),
            ).toContainText('total 5 entries'),
        );

        const catalog = page.locator('.catalog-overlay');
        const choose = async (dropdown: string, item: string) => {
            await catalog.getByTestId(dropdown).click();
            await page
                .getByRole('menuitem', { name: item, exact: true })
                .last()
                .click();
        };
        await choose('catalog-rendering-type-dropdown', 'Histogram');
        await choose('catalog-rendering-column-x-dropdown', 'Flux');
        await catalog.getByTestId('catalog-plot-button').click();
        await checkPopout(page, 'catalog-plot', (view) =>
            expect(
                view
                    .getByTestId('catalog-histogram-plot')
                    .locator('canvas')
                    .first(),
            ).toBeVisible(),
        );
    });

    test('The bias and contrast control follows a drag while the main window is hidden', async ({
        page,
    }) => {
        await start(page);
        const { popup } = await popOutDocked(page, 'render-config');
        await popup.getByRole('button', { name: 'Bias / Contrast' }).click();
        const stage = popup.locator('.bias-contrast-stage');
        await expect(stage).toBeInViewport({ ratio: 1 });
        await stopFrames(page);

        // The point starts at the center: bias 0, contrast 1.
        const box = (await stage.locator('canvas').first().boundingBox())!;
        const [x, y] = [box.x + 65, box.y + 65];
        await popup.mouse.move(x, y);
        await popup.mouse.down();
        await popup.mouse.move(x + 26, y - 13, { steps: 5 });
        const biasContrast = () =>
            page.evaluate(() => {
                const { bias, contrast } = (window as any).app.activeFrame
                    .renderConfig;
                return Math.max(
                    Math.abs(bias - 26 / 65),
                    Math.abs(contrast - 1 - 13 / 65),
                );
            });
        // The board is 130 px wide for a range of 2, so 2 px is 0.03.
        await expect.poll(biasContrast).toBeLessThan(0.04);
        await popup.mouse.up();
        expect(await biasContrast()).toBeLessThan(0.04);
    });

    test('A catalog scatter plot follows the cursor while the main window is hidden', async ({
        page,
    }) => {
        await start(page, 'catalogs/catalog-image.fits');
        await page.evaluate(
            (directory) =>
                (window as any).app.appendCatalog(
                    directory,
                    'catalog-sky.vot',
                    50,
                ),
            `${fixtureBrowserPath}/catalogs`,
        );
        const catalog = page.locator('.catalog-overlay');
        for (const [dropdown, item] of [
            ['catalog-rendering-type-dropdown', '2D scatter'],
            ['catalog-rendering-column-x-dropdown', 'Flux'],
            ['catalog-rendering-column-y-dropdown', 'Size'],
        ]) {
            await catalog.getByTestId(dropdown).click();
            await page
                .getByRole('menuitem', { name: item, exact: true })
                .last()
                .click();
        }
        await catalog.getByTestId('catalog-plot-button').click();
        await expect
            .poll(() => floatingIds(page, 'catalog-plot'))
            .toHaveLength(1);
        const [id] = await floatingIds(page, 'catalog-plot');
        const popup = await openPopout(page, id);
        const plot = popup.getByTestId('catalog-scatter-plot');
        await expect(plot.locator('canvas').first()).toBeVisible();
        await stopFrames(page);

        const info = popup.getByTestId('catalog-plot-info');
        const box = (await plot.boundingBox())!;
        const infoAt = async (fraction: number) => {
            await popup.mouse.move(
                box.x + box.width * fraction,
                box.y + box.height * (1 - fraction),
                { steps: 3 },
            );
            await expect(info).toContainText('Flux');
            return info.innerText();
        };
        // The info shows the source nearest to the cursor.
        const lower = await infoAt(0.2);
        await infoAt(0.8);
        await expect(info).not.toHaveText(lower);
    });

    test('A PV preview pops out and returns with its image', async ({
        page,
    }) => {
        const carta = await start(page);
        await page.evaluate(() =>
            (window as any).app.activeFrame.regionSet.addRegionAsync(1, [
                { x: 4, y: 8 },
                { x: 12, y: 8 },
            ]),
        );
        await carta.selectMenuItem('Widgets', 'PV Generator');
        await pvCutDropdown(page).selectOption({ label: 'Region 1' });
        await previewButton(page).click();
        await checkPopout(page, 'pv-preview', (view) =>
            expect(
                view.locator('.pv-preview-widget canvas').first(),
            ).toBeVisible({ timeout: 10_000 }),
        );
    });
});

test.describe('Windows of their real size', () => {
    // An emulated viewport ignores the calls that resize a window.
    // An undefined scale factor needs a function, or else the one of the project stays, which a null viewport refuses.
    test.use({
        viewport: null,
        deviceScaleFactor: async ({}, use) => use(undefined),
    });

    test('The window of a widget has the shape of the floating widget', async ({
        page,
    }) => {
        await start(page);
        /** Pops out a widget, and compares its area in the window with a size. */
        const expectSize = async (
            id: string,
            width: number,
            height: number,
        ) => {
            const opened = page.waitForEvent('popup');
            await page.evaluate(
                (id) => (window as any).app.widgetsStore.popOutWidget(id),
                id,
            );
            const popup = await opened;
            await expect
                .poll(
                    () =>
                        popup
                            .locator('.flexlayout__tab')
                            .evaluate((tab: HTMLElement) => [
                                tab.offsetWidth,
                                tab.offsetHeight,
                            ]),
                    { message: id },
                )
                .toEqual([width, height]);
            await popup.close({ runBeforeUnload: true });
        };

        // A docked widget takes the default size of the floating one.
        await expectSize('render-config', 650, 225);

        const carta = new PlaywrightDevPage(page);
        await carta.selectMenuItem('Widgets', 'Statistics Widget');
        await expect.poll(() => floatingIds(page, 'stats')).toHaveLength(1);
        const [id] = await floatingIds(page, 'stats');
        await page.evaluate(
            (id) =>
                (window as any).app.widgetsStore.floatingWidgets
                    .find((widget: any) => widget.id === id)
                    .setDefaultSize(450, 300),
            id,
        );
        await expectSize(id, 450, 300);
    });
});
