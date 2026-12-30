import { expect, test } from '../fixtures';
import {
    closeDialog,
    closeWidgets,
    contrastProblems,
    dialogs,
    inEachTab,
    openCube,
    openDialog,
    openWidget,
    widgetTypes,
} from './helpers/layout';

/** The pairs of colors that are known to be hard to read, by theme. A pair that is no longer found is removed from here. */
const known = {
    light: ['#738091 on #edeff2', '#7e7f7f on #fcfdfd'],
    dark: [
        '#215db0 on #1f232a',
        '#8abbff on #566171',
        '#5f6b7c on #1f232a',
        '#737983 on #1f232a',
        '#5f6b7c on #303740',
    ],
};

test('The check finds a text that is hard to read', async ({ page }) => {
    await openCube(page);
    await page.evaluate(() => {
        const text = document.createElement('p');
        text.id = 'hard-to-read';
        text.textContent = 'Hard to read';
        Object.assign(text.style, {
            color: '#999',
            background: '#fff',
            position: 'fixed',
            top: '200px',
            left: '200px',
            zIndex: '9999',
        });
        document.querySelector('#root')!.append(text);
    });
    expect(await contrastProblems(page, '#hard-to-read')).toEqual([
        expect.stringContaining('#999999 on #ffffff'),
    ]);
});

for (const theme of ['light', 'dark'] as const) {
    test(`Texts can be read in the ${theme} theme`, async ({ page }) => {
        test.setTimeout(180_000);
        await openCube(page);
        await closeWidgets(page);
        await page.evaluate((theme) => {
            const { app } = window as any;
            if (theme === 'dark') app.setDarkTheme();
            else app.setLightTheme();
        }, theme);
        await expect(page.locator('#root .bp6-dark').first()).toBeAttached({
            attached: theme === 'dark',
        });
        const problems = (await contrastProblems(page, '#root')).map(
            (problem) => `main window: ${problem}`,
        );
        for (const type of widgetTypes) {
            await openWidget(page, type);
            problems.push(
                ...(
                    await inEachTab(
                        page.locator('.floating-widget').last(),
                        () => contrastProblems(page, '.floating-widget'),
                    )
                ).map((problem) => `${type}: ${problem}`),
            );
            await closeWidgets(page);
        }
        for (const id of dialogs) {
            const dialog = await openDialog(page, id);
            problems.push(
                ...(
                    await inEachTab(dialog, () =>
                        contrastProblems(page, `[data-testid="${id}"]`),
                    )
                ).map((problem) => `${id}: ${problem}`),
            );
            await closeDialog(page, id);
        }
        const isKnown = (problem: string) =>
            known[theme].some((pair) => problem.includes(pair));
        expect(problems.filter((problem) => !isKnown(problem))).toEqual([]);
        expect(
            known[theme].filter(
                (pair) => !problems.some((problem) => problem.includes(pair)),
            ),
        ).toEqual([]);
    });
}
