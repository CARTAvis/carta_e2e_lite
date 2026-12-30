import { expect, test } from '../fixtures';
import {
    closeDialog,
    dialogs,
    inEachTab,
    layoutProblems,
    makeNarrow,
    openCube,
    openDialog,
    openWidget,
    widgetTypes,
} from './helpers/layout';

/**
 * The widgets whose row of lists does not fit at the least width of the window. The test of a widget fails when its content fits
 * again, so that it is removed from here.
 */
const tooNarrow = new Set([
    'spatial-profiler',
    'spectral-profiler',
    'light-curve',
    'stats',
    'histogram',
    'stokes',
]);

test('Every widget is tested here', async ({ page }) => {
    await openCube(page);
    const types = await page.evaluate(() =>
        [...(window as any).app.widgetsStore.CARTAWidgets.values()].map(
            ({ widgetConfig }: any) => widgetConfig.type,
        ),
    );
    expect(types.sort()).toEqual([...widgetTypes, 'catalog-overlay'].sort());
});

for (const type of widgetTypes) {
    test(`The content of ${type} fits in its window`, async ({ page }) => {
        await openCube(page);
        const { minWidth } = await openWidget(page, type);
        const widget = page.locator('.floating-widget').last();
        const problems = () => inEachTab(widget, () => layoutProblems(widget));
        // Some widgets measure their width first.
        await expect.poll(problems).toEqual([]);

        await makeNarrow(page, widget);
        await expect
            .poll(async () => (await widget.boundingBox())!.width)
            .toBeLessThan(minWidth + 25);
        if (tooNarrow.has(type)) await expect.poll(problems).not.toEqual([]);
        else await expect.poll(problems).toEqual([]);
    });
}

test('The content of each dialog fits, also at its least width', async ({
    page,
}) => {
    test.setTimeout(120_000);
    await openCube(page);
    for (const id of dialogs) {
        const dialog = await openDialog(page, id);
        const problems = () => inEachTab(dialog, () => layoutProblems(dialog));
        await expect.poll(problems, { message: id }).toEqual([]);
        await makeNarrow(page, dialog);
        await expect.poll(problems, { message: `${id}, narrow` }).toEqual([]);
        await closeDialog(page, id);
    }
});
