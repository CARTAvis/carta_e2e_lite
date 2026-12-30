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
    'animator',
];

/**
 * The widgets whose settings do not fit at the least width of the window. The test of a widget fails when its settings fit again, so
 * that it is removed from here.
 */
const tooNarrow = new Set<string>([]);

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
        const problemsOfTabs = () =>
            inEachTab(content, () => layoutProblems(content, leastMargin));
        expect(await problemsOfTabs()).toEqual([]);

        // Drag the right edge far to the left. The window stops at its least width.
        await makeNarrow(page, content);
        // The size changes in steps of 25 pixels.
        await expect
            .poll(async () => (await content.boundingBox())!.width)
            .toBeLessThan(minWidth + 25);
        const problems = await problemsOfTabs();
        if (tooNarrow.has(type)) expect(problems).not.toEqual([]);
        else expect(problems).toEqual([]);
    });
}
