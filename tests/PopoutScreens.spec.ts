import { expect, test, type Page } from '../fixtures';
import { PlaywrightDevPage } from '../utilities';

// Two screens beside each other, of which the second one is larger. The browser options apply to a whole file.
test.use({
    viewport: null,
    deviceScaleFactor: async ({}, use) => use(undefined),
    launchOptions: {
        args: ['--screen-info={0,0 1280x800}{1280,0 1920x1080}'],
    },
});

const floatingSettingsIds = (page: Page) =>
    page.evaluate(() =>
        (window as any).app.widgetsStore.floatingWidgets
            .filter((widget: any) => widget.type === 'floating-settings')
            .map((widget: any) => widget.id as string),
    );

async function start(page: Page) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
}

test.describe('Two screens', () => {
    /** Returns the screen where the middle of a window is: 1 or 2. */
    const screenOf = (view: Page) =>
        view.evaluate(() =>
            window.screenX + window.outerWidth / 2 < 1280 ? 1 : 2,
        );

    /** Moves a window, as a user drags it. A page cannot move a window to another screen. */
    async function moveWindow(view: Page, left: number, top: number) {
        const session = await view.context().newCDPSession(view);
        const { windowId } = await session.send('Browser.getWindowForTarget');
        await session.send('Browser.setWindowBounds', {
            windowId,
            bounds: { left, top },
        });
        await expect.poll(() => view.evaluate(() => window.screenX)).toBe(left);
    }

    async function popOut(page: Page, id: string) {
        const opened = page.waitForEvent('popup');
        await page.evaluate(
            (id) => (window as any).app.widgetsStore.popOutWidget(id),
            id,
        );
        const popup = await opened;
        await expect(
            popup.locator('.flexlayout__floating_window_content'),
        ).toBeVisible();
        return popup;
    }

    test('Windows open on the screen of the main window', async ({ page }) => {
        await start(page);
        for (const [screen, left] of [
            [1, 0],
            // Partly past the right edge of the first screen
            [1, 500],
            [2, 1300],
        ]) {
            await moveWindow(page, left, 20);
            for (const id of ['image-view', 'render-config']) {
                const popup = await popOut(page, id);
                // The size and the place change for a moment after the window opens.
                await page.waitForTimeout(1000);
                const place = `${id}, main window at ${left}`;
                expect(await screenOf(popup), place).toBe(screen);
                expect(
                    await popup.evaluate(() => {
                        const { availLeft, availTop, availWidth, availHeight } =
                            window.screen as any;
                        return (
                            window.screenX >= availLeft &&
                            window.screenY >= availTop &&
                            window.screenX + window.outerWidth <=
                                availLeft + availWidth &&
                            window.screenY + window.outerHeight <=
                                availTop + availHeight
                        );
                    }),
                    place,
                ).toBe(true);
                await popup.close({ runBeforeUnload: true });
                await expect
                    .poll(() =>
                        page.evaluate(
                            () =>
                                (window as any).app.layoutStore.hasPopoutWidget,
                        ),
                    )
                    .toBe(false);
            }
        }
    });

    test('The settings follow a widget to another screen and back', async ({
        page,
    }) => {
        await start(page);
        await moveWindow(page, 0, 0);
        const popup = await popOut(page, 'render-config');
        const settingsButton = popup.locator(
            '[data-testid^="render-config"][data-testid$="-header-settings-button"]',
        );
        const panels = () => floatingSettingsIds(page);

        // On the same screen, the panel floats in the main window.
        await settingsButton.click();
        await expect.poll(panels).toHaveLength(1);
        const [id] = await panels();
        await expect(page.getByTestId(`${id}-content`)).toBeVisible();

        // On another screen, the button moves the panel beside the widget.
        await moveWindow(popup, 1500, 100);
        const opened = popup.waitForEvent('popup');
        await settingsButton.click();
        const settings = await opened;
        await expect(settings.getByTestId(`${id}-content`)).toBeVisible();
        await expect(page.getByTestId(`${id}-content`)).toHaveCount(0);
        expect(await screenOf(settings)).toBe(2);

        // Its close button closes it.
        const closed = settings.waitForEvent('close');
        await settings
            .getByTestId(`${id}-header-close-popout-button`)
            .click()
            .catch((error) => {
                if (!settings.isClosed()) throw error;
            });
        await closed;
        await expect.poll(panels).toHaveLength(0);

        // The panel goes back to the main window with the widget.
        const openedAgain = popup.waitForEvent('popup');
        await settingsButton.click();
        const settingsAgain = await openedAgain;
        await expect(
            settingsAgain.locator('.floating-settings-content'),
        ).toBeVisible();
        const closedAgain = settingsAgain.waitForEvent('close');
        await popup.close({ runBeforeUnload: true });
        await closedAgain;
        await expect(page.locator('.floating-settings-content')).toBeVisible();
    });
});
