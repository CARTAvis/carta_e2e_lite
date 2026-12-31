import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page } from '../../fixtures';
import { fixtureBrowserPath, PlaywrightDevPage } from '../../utilities';

const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

/** The parts that a user can scroll to the side on purpose: tabs, rows that fade at their end, tables and long texts. */
const scrolledParts =
    '[role="tablist"], [role="grid"], .scrolling-row, .bp6-table-container, .log-entry-list, .file-info, pre, .monaco-editor, .cm-editor, .ace_editor';

/**
 * Returns what is wrong with the layout of a part of the page: the controls and texts that are not whole, the controls that overlap,
 * and those that are nearer to its left or right edge than `margin`, in CSS pixels. `scrolledParts` and texts that end in an ellipsis
 * are left out. With `canScroll`, content may also be out of view at a side that fades out and scrolls.
 */
export const layoutProblems = (
    part: Locator,
    { margin = 0, canScroll = false } = {},
): Promise<string[]> =>
    part.evaluate(
        (content, { margin, canScroll, skipped }) => {
            const frame = content.getBoundingClientRect();
            const boxes: { name: string; box: DOMRect; element: Element }[] =
                [];
            const tabs = (e: Element) => !!e.closest(skipped);
            for (const element of content.querySelectorAll(
                'input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), select, textarea, button, .bp6-button, .bp6-control-indicator',
            )) {
                if (!tabs(element))
                    boxes.push({
                        name: element.tagName.toLowerCase(),
                        box: element.getBoundingClientRect(),
                        element,
                    });
            }
            const walker = document.createTreeWalker(
                content,
                NodeFilter.SHOW_TEXT,
            );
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
                    box: (isShortened
                        ? element
                        : range
                    ).getBoundingClientRect(),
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
                        const isHidden =
                            box.right > r.right + 0.5 ||
                            box.left < r.left - 0.5;
                        // The user can scroll to it, and the side where it is fades out.
                        if (
                            isHidden &&
                            canScroll &&
                            e.scrollWidth > e.clientWidth + 1 &&
                            e.closest('.hidden-left, .hidden-right')
                        )
                            return false;
                        if (isHidden) return true;
                    }
                    if (style.textOverflow === 'ellipsis') return false;
                }
                return (
                    box.right > frame.right + 0.5 || box.left < frame.left - 0.5
                );
            };
            const cut = seen.filter(isCut);
            // Such a list shows its arrow, and little or nothing of its value. A long value may be cut after 60 pixels.
            const context = document.createElement('canvas').getContext('2d')!;
            const small = seen.filter(({ box, element }) => {
                if (!(element instanceof HTMLSelectElement)) return false;
                context.font = getComputedStyle(element).font;
                const value = element.selectedOptions[0]?.text ?? '';
                return (
                    box.width <
                    Math.min(60, context.measureText(value).width + 20)
                );
            });
            // A control may be inside another one, such as the button that clears an input.
            // The part that is scrolled out of view does not cover anything.
            const visibleBox = ({ box, element }: (typeof boxes)[number]) => {
                let { left, right, top, bottom } = box;
                for (let e = element.parentElement; e; e = e.parentElement) {
                    if (getComputedStyle(e).overflowY === 'visible') continue;
                    const r = e.getBoundingClientRect();
                    top = Math.max(top, r.top);
                    bottom = Math.min(bottom, r.bottom);
                    if (e === content) break;
                }
                return new DOMRect(left, top, right - left, bottom - top);
            };
            const controls = seen
                .filter(({ name }) => name !== 'text')
                .map((item) => ({ ...item, box: visibleBox(item) }))
                .filter(({ box }) => box.height > 0);
            const isInside = (a: DOMRect, b: DOMRect) =>
                a.left >= b.left - 1 &&
                a.right <= b.right + 1 &&
                a.top >= b.top - 1 &&
                a.bottom <= b.bottom + 1;
            const covered = controls.filter(({ box: a, element }, i) =>
                controls.some(
                    ({ box: b, element: other }, j) =>
                        i < j &&
                        !element.contains(other) &&
                        !isInside(a, b) &&
                        !isInside(b, a) &&
                        Math.min(a.right, b.right) - Math.max(a.left, b.left) >
                            2 &&
                        Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >
                            2,
                ),
            );
            const near = seen.filter(
                (item) =>
                    !canScroll &&
                    !cut.includes(item) &&
                    (item.box.left < frame.left + margin ||
                        item.box.right > frame.right - margin),
            );
            if (!seen.length) return ['nothing is shown'];
            return [
                ...new Set([
                    ...small.map((item) => 'too small: ' + nameOf(item)),
                    ...cut.map((item) => 'cut: ' + nameOf(item)),
                    ...covered.map((item) => 'overlaps: ' + nameOf(item)),
                    ...near.map((item) => 'near the edge: ' + nameOf(item)),
                ]),
            ];
        },
        { margin, canScroll, skipped: scrolledParts },
    );

/** Returns the texts in the part whose contrast with their background is too low, by the rule of WCAG AA. Disabled controls are left out. */
export async function contrastProblems(
    page: Page,
    selector: string,
): Promise<string[]> {
    if (!(await page.evaluate(() => 'axe' in window)))
        await page.evaluate(axeSource);
    return page.evaluate(async (selector) => {
        const { body } = document;
        // The body of CARTA has no height and hides its overflow. Axe takes all texts for hidden then, and checks none.
        body.style.overflow = 'visible';
        const result = await (window as any).axe.run(
            { include: [selector], exclude: ['.bp6-disabled'] },
            { runOnly: ['color-contrast'] },
        );
        body.style.overflow = '';
        const nodesOf = (results: any[]) =>
            results.flatMap(({ nodes }) => nodes);
        if (!nodesOf([...result.passes, ...result.violations]).length)
            return ['no text was checked'];
        return nodesOf(result.violations).map(({ any, html }: any) => {
            const { contrastRatio, fgColor, bgColor, expectedContrastRatio } =
                any[0].data;
            return `${contrastRatio} < ${expectedContrastRatio}, ${fgColor} on ${bgColor}: ${html.slice(0, 120)}`;
        });
    }, selector);
}

/** Opens a widget of this type in a window of its own, and returns the ID of the window and its least width. */
export const openWidget = (
    page: Page,
    type: string,
): Promise<{ id: string; minWidth: number }> =>
    page.evaluate((type) => {
        const { widgetsStore } = (window as any).app;
        if (type !== 'catalog-overlay')
            widgetsStore.createFloatingWidgetOfType(type);
        const widget = widgetsStore.floatingWidgets.findLast(
            (w: any) => w.type === type,
        );
        widget.setDefaultPosition(50, 50);
        return {
            id: widget.componentId || widget.id,
            minWidth: widget.minWidth,
        };
    }, type);

/** Drags the right edge of a window far to the left. The window stops at its least width. */
export async function makeNarrow(page: Page, part: Locator) {
    const box = (await part.boundingBox())!;
    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 20, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
}

/** Opens CARTA with a cube of four polarizations and a catalog. */
export async function openCube(page: Page) {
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

/** Returns what `check` finds in every tab of the part that can be opened, or once in a part without tabs. */
export async function inEachTab(
    part: Locator,
    check: () => Promise<string[]>,
): Promise<string[]> {
    const found: string[] = [];
    const tabs = part.locator('[role="tab"]:not([aria-disabled="true"])');
    for (let i = 0; i < Math.max(1, await tabs.count()); i++) {
        let name = '';
        if (await tabs.count()) {
            name = `${await tabs.nth(i).textContent()}: `;
            // Some tabs are scrolled out of view.
            await tabs.nth(i).evaluate((tab: HTMLElement) => tab.click());
            await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true');
        }
        found.push(...(await check()).map((problem) => name + problem));
    }
    return found;
}

/** The dialogs that open without other steps. The dialogs for hotkeys and for sharing a workspace are not of the same kind, and the workspace dialog needs a choice first. */
export const dialogs = [
    'about-dialog',
    'contour-dialog',
    'custom-colormap-dialog',
    'file-browser-dialog',
    'file-info-dialog',
    'fitting-dialog',
    'layout-dialog',
    'online-data-query-dialog',
    'preference-dialog',
    'snippet-dialog',
    'vector-dialog',
];

/** Opens a dialog and returns it. */
export async function openDialog(page: Page, id: string): Promise<Locator> {
    await page.evaluate((id) => {
        const { app } = window as any;
        if (id === 'file-browser-dialog')
            app.fileBrowserStore.showFileBrowser(0);
        else app.dialogStore.showDialog(id);
    }, id);
    const dialog = page.getByTestId(id);
    await expect(dialog).toBeVisible();
    // The dialog grows to its size.
    await dialog.evaluate((element) =>
        Promise.all(
            document
                .getAnimations()
                .filter(({ effect }) =>
                    (effect as KeyframeEffect)?.target?.contains(element),
                )
                .map(({ finished }) => finished.catch(() => undefined)),
        ),
    );
    return dialog;
}

export async function closeDialog(page: Page, id: string) {
    await page.evaluate((id) => {
        const { app } = window as any;
        if (id === 'file-browser-dialog')
            app.fileBrowserStore.hideFileBrowser();
        else app.dialogStore.hideDialog(id);
    }, id);
    await expect(page.getByTestId(id)).toHaveCount(0);
}

/** The types of the widgets that open in a window. The table of a catalog opens with its catalog. */
export const widgetTypes = [
    'region-list',
    'log',
    'spatial-profiler',
    'spectral-profiler',
    'light-curve',
    'photometry',
    'stats',
    'histogram',
    'animator',
    'channel-map-control',
    'render-config',
    'stokes',
    'layer-list',
    'spectral-line-query',
    'cursor-info',
    'pv-generator',
];

export const closeWidgets = (page: Page) =>
    page.evaluate(() => {
        const { widgetsStore } = (window as any).app;
        for (const widget of [...widgetsStore.floatingWidgets])
            widgetsStore.removeFloatingWidget(widget.id);
    });
