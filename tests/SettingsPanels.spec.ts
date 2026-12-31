import { expect, test, type Page } from '../fixtures';
import {
    inEachTab,
    layoutProblems,
    makeNarrow,
    openCube,
} from './helpers/layout';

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
    'photometry',
    'animator',
];

/** The least distance between the content and the left or right edge of the window, in CSS pixels */
const leastMargin = 15;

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

test('Every widget with settings is tested here', async ({ page }) => {
    await openCube(page);
    const types = await page.evaluate(
        () => (window as any).app.widgetsStore.constructor.ShowCogWidgets,
    );
    expect([...types].sort()).toEqual([...widgetTypes].sort());
});

for (const type of widgetTypes) {
    test(`The settings of ${type} fit in their window`, async ({ page }) => {
        await openCube(page);
        const { id, minWidth } = await openSettings(page, type);
        const content = page.getByTestId(`${id}-content`);
        await expect(content).toBeVisible();
        expect(
            await inEachTab(content, () =>
                layoutProblems(content, { margin: leastMargin }),
            ),
        ).toEqual([]);

        // Drag the right edge far to the left. The window stops at its least width. Content that does not fit there can be scrolled to.
        await makeNarrow(page, content);
        // The size changes in steps of 25 pixels.
        await expect
            .poll(async () => (await content.boundingBox())!.width)
            .toBeLessThan(minWidth + 25);
        await expect
            .poll(() =>
                inEachTab(content, () =>
                    layoutProblems(content, { canScroll: true }),
                ),
            )
            .toEqual([]);
    });
}
