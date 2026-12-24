import { expect, test, type Page } from '../fixtures';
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

async function openPopout(page: Page, buttonId: string) {
    const opened = page.waitForEvent('popup');
    await page.getByTestId(buttonId).click();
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
    const popup = await openPopout(page, `${id}-header-popout-button`);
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
    const popup = await openPopout(page, `${id}-header-popout-button`);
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
    const popup = await openPopout(page, `${id}-header-popout-button`);
    await check(popup);
    await popup.close({ runBeforeUnload: true });
    await expect.poll(() => floatingIds(page, type)).toEqual([id]);
    await check(page);
}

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
