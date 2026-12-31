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
        const problems = (canScroll = false) =>
            inEachTab(widget, () => layoutProblems(widget, { canScroll }));
        // Some widgets measure their width first.
        await expect.poll(() => problems()).toEqual([]);

        await makeNarrow(page, widget);
        await expect
            .poll(async () => (await widget.boundingBox())!.width)
            .toBeLessThan(minWidth + 25);
        await expect.poll(() => problems(true)).toEqual([]);
    });
}

test('The content of each dialog fits, also at its least width', async ({
    page,
}) => {
    test.setTimeout(120_000);
    await openCube(page);
    for (const id of dialogs) {
        const dialog = await openDialog(page, id);
        const problems = (canScroll = false) =>
            inEachTab(dialog, () => layoutProblems(dialog, { canScroll }));
        await expect.poll(() => problems(), { message: id }).toEqual([]);
        await makeNarrow(page, dialog);
        await expect
            .poll(() => problems(true), { message: `${id}, narrow` })
            .toEqual([]);
        await closeDialog(page, id);
    }
});
