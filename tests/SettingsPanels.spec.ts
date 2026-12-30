import { expect, test, type Page } from '../fixtures';
import { fixtureBrowserPath, PlaywrightDevPage } from '../utilities';

/** The widgets that have a settings window */
const widgetTypes = [
    'image-view',
    'spatial-profiler',
    'spectral-profiler',
    'histogram',
    'render-config',
    'stokes',
    'catalog-overlay',
    'layer-list',
    'light-curve',
    'animator',
];

/**
 * The widgets whose settings do not fit at the least width of the window. The test of a widget fails when its settings fit again, so
 * that it is removed from here.
 */
const tooNarrow = new Set([
    'image-view',
    'spatial-profiler',
    'spectral-profiler',
    'histogram',
    'render-config',
    'animator',
]);

/** The least distance between the content and the left or right edge of the window, in CSS pixels */
const leastMargin = 15;

async function open(page: Page) {
    await new PlaywrightDevPage(page).goto();
    await page.evaluate(async (folder) => {
        const { app } = window as any;
        app.fileBrowserStore.hideFileBrowser();
        await app.appendFile(
            folder,
            'IRCp10216_sci.spw0.cube.IQUV.manual.pbcor.subimage.fits',
            '',
            false,
            true,
            true,
        );
        await app.appendCatalog(folder + '/catalogs', 'catalog-sky.vot', 50);
    }, fixtureBrowserPath);
}

/** Opens the settings of a widget of this type, and returns the ID and the least width of their window. */
const openSettings = (
    page: Page,
    type: string,
): Promise<{ id: string; minWidth: number }> =>
    page.evaluate((type) => {
        const { widgetsStore } = (window as any).app;
        let id = type;
        if (type !== 'image-view') {
            if (type !== 'catalog-overlay')
                widgetsStore.createFloatingWidgetOfType(type);
            id =
                widgetsStore.floatingWidgets.findLast(
                    (w: any) => w.type === type,
                )?.id ??
                [...(widgetsStore.widgetsMap.get(type)?.keys() ?? [])].at(-1);
            if (!id) throw new Error('No widget ' + type);
        }
        widgetsStore.createFloatingSettingsWidget('Test', id, type);
        const settings = widgetsStore.floatingWidgets.find(
            (w: any) => w.parentId === id && w.type === 'floating-settings',
        );
        settings.setDefaultPosition(50, 50);
        return { id: settings.id, minWidth: settings.minWidth };
    }, type);

/**
 * Returns what is wrong with the layout of an open settings window: the controls and texts that are not whole, and those that are nearer
 * to its left or right edge than `margin`, in CSS pixels. Tabs and texts that end in an ellipsis are left out.
 */
const problemsOf = (
    page: Page,
    id: string,
    margin: number,
): Promise<string[]> =>
    page.getByTestId(`${id}-content`).evaluate((content, margin) => {
        const frame = content.getBoundingClientRect();
        const boxes: { name: string; box: DOMRect; element: Element }[] = [];
        const tabs = (e: Element) => !!e.closest('[role="tablist"]');
        for (const element of content.querySelectorAll(
            'input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), select, textarea, button, .bp6-control-indicator',
        )) {
            if (!tabs(element))
                boxes.push({
                    name: element.tagName.toLowerCase(),
                    box: element.getBoundingClientRect(),
                    element,
                });
        }
        const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            const element = walker.currentNode.parentElement!;
            if (
                !walker.currentNode.textContent!.trim() ||
                tabs(element) ||
                element.closest('option, script, style, svg')
            )
                continue;
            const range = document.createRange();
            range.selectNodeContents(walker.currentNode);
            const isShortened =
                getComputedStyle(element).textOverflow === 'ellipsis';
            boxes.push({
                name: 'text',
                box: (isShortened ? element : range).getBoundingClientRect(),
                element,
            });
        }
        const seen = boxes.filter(
            ({ box, element }) =>
                box.width > 0 &&
                box.height > 0 &&
                element.checkVisibility({ visibilityProperty: true }),
        );
        const nameOf = ({ name, element }: (typeof boxes)[number]) =>
            `${name} "${(element.closest('.bp6-form-group')?.querySelector('.bp6-label')?.textContent || element.textContent || '').trim().slice(0, 40)}"`;
        const isCut = ({ box, element }: (typeof boxes)[number]) => {
            for (
                let e: Element | null = element;
                e && content.contains(e);
                e = e.parentElement
            ) {
                const style = getComputedStyle(e);
                if (
                    e !== element &&
                    style.overflowX !== 'visible' &&
                    style.textOverflow !== 'ellipsis'
                ) {
                    const r = e.getBoundingClientRect();
                    if (box.right > r.right + 0.5 || box.left < r.left - 0.5)
                        return true;
                }
                if (style.textOverflow === 'ellipsis') return false;
            }
            return box.right > frame.right + 0.5 || box.left < frame.left - 0.5;
        };
        const cut = seen.filter(isCut);
        const near = seen.filter(
            (item) =>
                !cut.includes(item) &&
                (item.box.left < frame.left + margin ||
                    item.box.right > frame.right - margin),
        );
        if (!seen.length) return ['nothing is shown'];
        return [
            ...new Set([
                ...cut.map((item) => 'cut: ' + nameOf(item)),
                ...near.map((item) => 'near the edge: ' + nameOf(item)),
            ]),
        ];
    }, margin);

/** Returns the problems of every tab that can be opened. */
async function problemsOfTabs(page: Page, id: string) {
    const content = page.getByTestId(`${id}-content`);
    const problems: string[] = [];
    const tabs = content.locator('[role="tab"]:not([aria-disabled="true"])');
    for (let i = 0; i < Math.max(1, await tabs.count()); i++) {
        let name = '';
        if (await tabs.count()) {
            name = `${await tabs.nth(i).textContent()}: `;
            // Some tabs are scrolled out of view.
            await tabs.nth(i).evaluate((tab: HTMLElement) => tab.click());
            await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true');
        }
        problems.push(
            ...(await problemsOf(page, id, leastMargin)).map(
                (problem) => name + problem,
            ),
        );
    }
    return problems;
}

test('Every widget with settings is tested here', async ({ page }) => {
    await open(page);
    const types = await page.evaluate(
        () => (window as any).app.widgetsStore.constructor.ShowCogWidgets,
    );
    expect([...types].sort()).toEqual([...widgetTypes].sort());
});

for (const type of widgetTypes) {
    test(`The settings of ${type} fit in their window`, async ({ page }) => {
        await open(page);
        const { id, minWidth } = await openSettings(page, type);
        const content = page.getByTestId(`${id}-content`);
        await expect(content).toBeVisible();
        expect(await problemsOfTabs(page, id)).toEqual([]);

        // Drag the right edge far to the left. The window stops at its least width.
        const box = (await content.boundingBox())!;
        await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + 20, box.y + box.height / 2, { steps: 8 });
        await page.mouse.up();
        // The size changes in steps of 25 pixels.
        await expect
            .poll(async () => (await content.boundingBox())!.width)
            .toBeLessThan(minWidth + 25);
        const problems = await problemsOfTabs(page, id);
        if (tooNarrow.has(type)) expect(problems).not.toEqual([]);
        else expect(problems).toEqual([]);
    });
}
