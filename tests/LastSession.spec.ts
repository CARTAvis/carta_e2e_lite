import { expect, test, type BrowserContext, type Page } from '../fixtures';
import { open, PlaywrightDevPage } from '../utilities';

const files = (page: Page) =>
    page.evaluate(() =>
        (window as any).app.frames.map((frame: any) => frame.filename),
    );

/** The copy of the session of this page that the browser has */
const savedSession = (page: Page): Promise<any> =>
    page.evaluate(
        () =>
            new Promise((resolve) => {
                const request = indexedDB.open('carta-sessions');
                request.onsuccess = () => {
                    const all = request.result
                        .transaction('sessions')
                        .objectStore('sessions')
                        .getAll();
                    all.onsuccess = () => {
                        const id = sessionStorage.getItem('cartaSessionId');
                        resolve(all.result.find((s) => s.id === id));
                        request.result.close();
                    };
                };
            }),
    );

/** Opens an image, changes the session, and waits until the browser has a copy with the changes. */
async function makeSession(page: Page, name: string, channel: number) {
    await open(page, name);
    // The other tests do not want the last session.
    await page.evaluate(() =>
        (window as any).app.preferenceStore.setPreference('lastSession', 'ask'),
    );
    await page.evaluate((channel) => {
        const { activeFrame } = (window as any).app;
        activeFrame.setChannels(channel, 0, true);
        activeFrame.regionSet.addRectangularRegion({ x: 5, y: 5 }, 4, 4);
    }, channel);
    await expect
        .poll(async () => (await savedSession(page))?.numRegions, {
            timeout: 15000,
        })
        .toBe(1);
}

async function expectSession(page: Page, name: string, channel: number) {
    await expect.poll(() => files(page), { timeout: 10000 }).toEqual([name]);
    await expect
        .poll(() =>
            page.evaluate(() => {
                const { activeFrame, isLoadingWorkspace } = (window as any).app;
                return [
                    isLoadingWorkspace,
                    activeFrame?.requiredChannel,
                    activeFrame?.regionSet.regions.length,
                ];
            }),
        )
        .toEqual([false, channel, 2]);
}

/** Opens CARTA in another window of the same browser, without what the other tests set up. */
async function openWindow(context: BrowserContext, url: string) {
    const page = await context.newPage();
    await page.goto(url);
    return page;
}

const dialog = (page: Page) => page.getByTestId('last-session-dialog');

/** Opens a session from File > Recently Closed. */
async function reopen(page: Page, name: string) {
    await page.getByText('File', { exact: true }).first().click();
    await page.getByRole('menuitem', { name: 'Recently Closed' }).hover();
    await page.getByRole('menuitem', { name }).click();
}

test.describe('The last session', () => {
    // A copy of a session comes every 5 s, and some tests open several windows.
    test.setTimeout(90_000);

    test('A page that is loaded again starts empty, and its notice brings the session back', async ({
        page,
    }) => {
        await makeSession(page, 'cube.fits', 2);
        await page.reload();
        const notice = page.getByText(
            'Your previous session is still available.',
        );
        await expect(notice).toBeVisible();
        expect(await files(page)).toEqual([]);
        await expect(dialog(page)).toBeHidden();

        // The notice closes with a click, and the menu still has the session.
        await page
            .locator('.bp6-toast', { has: notice })
            .getByRole('button', { name: 'Close' })
            .click();
        await expect(notice).toBeHidden();
        await page.evaluate(() =>
            (window as any).app.fileBrowserStore.hideFileBrowser(),
        );
        await reopen(page, 'cube.fits');
        await expectSession(page, 'cube.fits', 2);
    });

    test('The session comes back with its channel map', async ({ page }) => {
        const map = () =>
            page.evaluate(() => {
                const { channelMapStore } = (window as any).app;
                return [
                    channelMapStore.isChannelMapEnabled,
                    channelMapStore.channelArray,
                ];
            });
        await makeSession(page, 'cube.fits', 2);
        await page.evaluate(() => {
            const { channelMapStore } = (window as any).app;
            channelMapStore.setNumRows(1);
            channelMapStore.setChannelMapEnabled(true);
            channelMapStore.setStartChannel(1);
        });
        expect(await map()).toEqual([true, [1, 2]]);
        await expect
            .poll(() => savedSession(page), { timeout: 15000 })
            .toMatchObject({
                workspace: { channelMap: { enabled: true, startChannel: 1 } },
            });

        await page.reload();
        await expect(
            page.getByText('Your previous session is still available.'),
        ).toBeVisible();
        await page.evaluate(() =>
            (window as any).app.fileBrowserStore.hideFileBrowser(),
        );
        await reopen(page, 'cube.fits');
        await expectSession(page, 'cube.fits', 2);
        expect(await map()).toEqual([true, [1, 2]]);
    });

    test('A new window asks, and lists the sessions that were open', async ({
        page,
        context,
    }) => {
        await makeSession(page, 'cube.fits', 2);
        const address = page.url();
        const second = await openWindow(context, address);
        // The first session is still open in its window.
        await expect
            .poll(() =>
                second.evaluate(
                    () =>
                        (window as any).app?.fileBrowserStore?.isLoadingList !==
                        undefined,
                ),
            )
            .toBe(true);
        await expect(dialog(second)).toBeHidden();
        await makeSession(second, 'single.fits', 0);

        // Both windows close at once, as when the browser closes.
        await Promise.all([page.close(), second.close()]);
        const third = await openWindow(context, address);
        await expect(dialog(third)).toBeVisible();
        const rows = third.getByTestId('last-session-row');
        await expect(rows).toHaveCount(2);
        await expect(rows.filter({ hasText: 'single.fits' })).toHaveCount(1);
        const first = rows.filter({ hasText: 'cube.fits' });
        await expect(first).toContainText('1 image, 1 region');
        await first.click();
        await third.getByTestId('last-session-restore-button').click();
        await expectSession(third, 'cube.fits', 2);
    });

    test('Start new is remembered, and a session that was refused is not offered again', async ({
        page,
        context,
    }) => {
        await makeSession(page, 'cube.fits', 3);
        const address = page.url();
        await page.close();
        const second = await openWindow(context, address);
        await second.getByText('Do not ask again').click();
        await second.getByTestId('last-session-start-new-button').click();
        await expect(dialog(second)).toBeHidden();
        expect(await files(second)).toEqual([]);
        await expect
            .poll(() =>
                second.evaluate(
                    () => (window as any).app.preferenceStore.lastSessionMode,
                ),
            )
            .toBe('never');
        await second.evaluate(() =>
            (window as any).app.preferenceStore.setPreference(
                'lastSession',
                'always',
            ),
        );
        await second.waitForTimeout(500);
        await second.close();

        const third = await openWindow(context, address);
        await expect
            .poll(() =>
                third.evaluate(
                    () =>
                        (window as any).app?.lastSessionStore?.isKeeping ??
                        false,
                ),
            )
            .toBe(true);
        await expect(dialog(third)).toBeHidden();
        expect(await files(third)).toEqual([]);
        await third.evaluate(() =>
            (window as any).app.fileBrowserStore.hideFileBrowser(),
        );
        await reopen(third, 'cube.fits');
        await expectSession(third, 'cube.fits', 3);
    });

    test('A session that ended soon after its restore comes back only after a question', async ({
        page,
        context,
    }) => {
        await makeSession(page, 'cube.fits', 3);
        await page.evaluate(() =>
            (window as any).app.preferenceStore.setPreference(
                'lastSession',
                'always',
            ),
        );
        await page.waitForTimeout(500);
        const address = page.url();
        await page.close();

        const restored = await openWindow(context, address);
        await expectSession(restored, 'cube.fits', 3);
        await expect(dialog(restored)).toBeHidden();
        await expect
            .poll(async () => (await savedSession(restored))?.shouldAsk, {
                timeout: 15000,
            })
            .toBe(true);
        // A page that is closed can still save that it was left, but not one that crashes.
        const crashed = restored.waitForEvent('crash');
        const devTools = await context.newCDPSession(restored);
        devTools.send('Page.crash').catch(() => undefined);
        await crashed;
        await restored.close();

        const next = await openWindow(context, address);
        await expect(dialog(next)).toContainText('cube.fits');
        expect(await files(next)).toEqual([]);
        await next.getByTestId('last-session-restore-button').click();
        await expectSession(next, 'cube.fits', 3);
    });

    test('A window that was closed by mistake opens again in a new window, and the work in the other one stays', async ({
        page,
        context,
    }) => {
        await makeSession(page, 'single.fits', 0);
        const closed = await openWindow(context, page.url());
        await makeSession(closed, 'cube.fits', 2);
        await closed.close();

        const opened = context.waitForEvent('page');
        await reopen(page, 'cube.fits');
        const again = await opened;
        await again.waitForFunction(() => (window as any).app?.frames);
        await expectSession(again, 'cube.fits', 2);
        await expect(dialog(again)).toBeHidden();
        expect(await files(page)).toEqual(['single.fits']);

        // The sessions of open windows are not in the list.
        await page.getByText('File', { exact: true }).first().click();
        await page.getByRole('menuitem', { name: 'Recently Closed' }).hover();
        await expect(page.getByText('No closed sessions')).toBeVisible();
    });

    test('The browser asks before the user leaves a page with images, and not for an empty one', async ({
        page,
    }) => {
        const messages: string[] = [];
        page.on('dialog', async (leave) => {
            messages.push(leave.type());
            await leave.accept();
        });
        // The first start asks about telemetry, in front of the file browser.
        await new PlaywrightDevPage(page).goto();
        await page.goto('/');
        // The browser asks only on a page that the user has used.
        await page.getByTestId('file-browser-dialog').click();
        await page.reload();
        await page.waitForFunction(() => (window as any).app?.fileBrowserStore);
        expect(messages).toEqual([]);

        await open(page, 'cube.fits');
        await page.getByText('File', { exact: true }).first().click();
        await page.reload();
        expect(messages).toEqual(['beforeunload']);
    });

    test.describe('With a sign-in', () => {
        let user = '';

        /** Signs in as the user, as with the token of carta-controller. The server of the tests takes any token. */
        const tokenOf = (username: string) =>
            [{ alg: 'none' }, { username }]
                .map((part) =>
                    Buffer.from(JSON.stringify(part)).toString('base64url'),
                )
                .join('.') + '.';

        test.beforeEach(async ({ context }) => {
            user = 'ann';
            await context.route('**/config', async (route) => {
                const json = await (await route.fetch()).json();
                await route.fulfill({
                    json: {
                        ...json,
                        tokenRefreshAddress: '/api/auth/refresh',
                        logoutAddress: '/signed-out',
                    },
                });
            });
            await context.route('**/api/auth/refresh', (route) =>
                route.fulfill({
                    json: { access_token: tokenOf(user), expires_in: 3600 },
                }),
            );
            // The answer takes a while, as over a network. The page still runs then.
            await context.route('**/signed-out', async (route) => {
                await new Promise((resolve) => setTimeout(resolve, 6000));
                await route.fulfill({
                    contentType: 'text/html',
                    body: 'Signed out',
                });
            });
        });

        /** The owners of all copies in the browser, also of those that CARTA does not show */
        const owners = (page: Page): Promise<string[]> =>
            page.evaluate(
                () =>
                    new Promise((resolve) => {
                        const request = indexedDB.open('carta-sessions');
                        request.onsuccess = () => {
                            const all = request.result
                                .transaction('sessions')
                                .objectStore('sessions')
                                .getAll();
                            all.onsuccess = () => {
                                resolve(all.result.map((s) => s.owner));
                                request.result.close();
                            };
                        };
                    }),
            );

        async function expectNoSessions(page: Page) {
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            (window as any).app?.lastSessionStore?.isKeeping ??
                            false,
                    ),
                )
                .toBe(true);
            await expect(dialog(page)).toBeHidden();
            await page.evaluate(() =>
                (window as any).app.fileBrowserStore.hideFileBrowser(),
            );
            await page.getByText('File', { exact: true }).first().click();
            await page
                .getByRole('menuitem', { name: 'Recently Closed' })
                .hover();
            // The list comes a moment after the menu opens.
            await page.waitForTimeout(1000);
            await expect(page.getByText('No closed sessions')).toBeVisible();
        }

        test('A sign-out keeps the session with its last change for the same user', async ({
            page,
            context,
        }) => {
            await makeSession(page, 'cube.fits', 2);
            const address = page.url();
            await page.evaluate(() =>
                (window as any).app.activeFrame.setChannel(1),
            );
            // The browser asks nothing here, so there is no answer to it.
            await page.getByText('File', { exact: true }).first().click();
            await page.getByRole('menuitem', { name: 'Server' }).hover();
            await page.getByRole('menuitem', { name: 'Logout' }).click();
            await page.waitForURL('**/signed-out');
            await page.close();

            user = 'bob';
            const other = await openWindow(context, address);
            await expectNoSessions(other);
            expect(await owners(other)).toEqual(['ann']);
            await other.close();

            user = 'ann';
            const again = await openWindow(context, address);
            await again.getByTestId('last-session-restore-button').click();
            await expectSession(again, 'cube.fits', 1);
        });

        test('Another user does not see the sessions of a user who did not sign out', async ({
            page,
            context,
        }) => {
            await makeSession(page, 'cube.fits', 2);
            const address = page.url();
            await page.close();

            user = 'bob';
            const other = await openWindow(context, address);
            await expectNoSessions(other);
            expect(await owners(other)).toEqual(['ann']);
            await other.close();

            user = 'ann';
            const again = await openWindow(context, address);
            await expect(dialog(again)).toContainText('cube.fits');
        });
    });
});
