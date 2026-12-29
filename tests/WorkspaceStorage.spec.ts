import { expect, test, type Page } from '../fixtures';
import { load, PlaywrightDevPage } from '../utilities';
import {
    newSession,
    openWorkspace,
    PreferenceStore,
    save,
    workspaceDialog,
    WorkspaceDatabase,
    workspaceSaveButton,
} from './helpers/workspace';

// The frontend keeps workspaces where the runtime config says: in the browser with `database: "none"`,
// or on the server with "readOnly" or "readWrite". These tests set the runtime config, and check where
// the workspaces go and what the user is told when a save fails.

type DatabaseMode = 'none' | 'readOnly' | 'readWrite';

/** Serves a runtime config with `database`. The app reads it each time the page loads. */
async function useDatabaseMode(page: Page, database: DatabaseMode) {
    await page.unroute('**/config');
    await page.route('**/config', (route) =>
        route.fulfill({ json: { apiAddress: '/api', database } }),
    );
}

/** The workspaces that the browser keeps, by name. */
const browserWorkspaces = (page: Page) =>
    page.evaluate(() =>
        JSON.parse(localStorage.getItem('savedWorkspaces') ?? '{}'),
    );

async function saveAs(page: Page, name: string) {
    await new PlaywrightDevPage(page).selectMenuItem('File', 'Save Workspace');
    const dialog = workspaceDialog(page);
    await expect(dialog).toBeVisible();
    await dialog.getByPlaceholder('Enter workspace name').fill(name);
    await workspaceSaveButton(dialog).click();
}

async function setColormap(page: Page, colormap: string) {
    await page.evaluate(
        (colormap) =>
            (window as any).app.activeFrame.renderConfig.setColorMap(colormap),
        colormap,
    );
}

test.describe('Workspace storage', () => {
    test.setTimeout(90_000);
    test.beforeEach(async ({ page }) => {
        await new PreferenceStore().install(page);
        page.setDefaultTimeout(10_000);
    });

    test('Keeps workspaces in the browser when the server does not store user data, and replaces and deletes them', async ({
        page,
    }) => {
        await useDatabaseMode(page, 'none');
        const serverRequests: string[] = [];
        page.on('request', (request) => {
            if (request.url().includes('/database/workspace'))
                serverRequests.push(request.url());
        });
        await newSession(page);
        await load(page, 'cube.fits');
        await setColormap(page, 'magma');

        await saveAs(page, 'local');
        await expect(workspaceDialog(page)).toBeHidden();
        const stored = await browserWorkspaces(page);
        expect(Object.keys(stored)).toEqual(['local']);
        expect(stored.local.files[0].renderConfig.colorMap).toBe('magma');

        // Saving under the same name asks first, and replaces the workspace.
        await setColormap(page, 'viridis');
        await saveAs(page, 'local');
        const alert = page.getByRole('alertdialog');
        await expect(alert).toContainText(
            'A workspace named "local" already exists. Saving replaces it.',
        );
        await alert.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(workspaceDialog(page)).toBeHidden();
        await expect
            .poll(
                async () =>
                    (await browserWorkspaces(page)).local?.files[0].renderConfig
                        .colorMap,
            )
            .toBe('viridis');

        // A new session of the same browser opens it.
        expect(await openWorkspace(page, 'local', { checkSave: false })).toBe(
            0,
        );
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.frames.map(
                        (frame: any) =>
                            `${frame.filename} ${frame.renderConfig.colorMap}`,
                    ),
                ),
            )
            .toEqual(['cube.fits viridis']);

        // Delete it from the Open Workspace dialog.
        await new PlaywrightDevPage(page).selectMenuItem(
            'File',
            'Open Workspace',
        );
        const dialog = workspaceDialog(page);
        await dialog
            .locator('.filename-cell')
            .getByText('local', { exact: true })
            .click();
        await dialog
            .getByRole('button', { name: 'Delete', exact: true })
            .click();
        await alert.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(
            dialog
                .locator('.filename-cell')
                .getByText('local', { exact: true }),
        ).toBeHidden();
        expect(await browserWorkspaces(page)).toEqual({});
        expect(serverRequests).toEqual([]);
    });

    test('Says that the browser storage is full when a workspace does not fit', async ({
        page,
    }) => {
        await useDatabaseMode(page, 'none');
        // The browser refuses to store the workspaces, as it does when its storage is full.
        await page.addInitScript(() => {
            const setItem = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key: string, value: string) {
                if (key === 'savedWorkspaces')
                    throw new DOMException('full', 'QuotaExceededError');
                return setItem.call(this, key, value);
            };
        });
        await newSession(page);
        await load(page, 'cube.fits');

        await saveAs(page, 'too-large');
        await expect(
            page.getByText(
                'Error saving workspace. The browser storage is full.',
                { exact: true },
            ),
        ).toBeVisible();
        await expect(workspaceDialog(page)).toBeVisible();
    });

    test('Opens workspaces from a read-only server, and does not offer to save or delete them', async ({
        page,
    }) => {
        // Save a workspace while the server accepts changes.
        await useDatabaseMode(page, 'readWrite');
        const database = new WorkspaceDatabase();
        await database.install(page);
        await newSession(page);
        await load(page, 'cube.fits');
        await setColormap(page, 'magma');
        await save(page, database, 'kept');

        await useDatabaseMode(page, 'readOnly');
        await newSession(page);
        const carta = new PlaywrightDevPage(page);
        await carta.openMenu('File');
        await expect(
            page.getByRole('menuitem', { name: 'Save Workspace' }).first(),
        ).toHaveAttribute('aria-disabled', 'true');
        await page
            .getByRole('menuitem', { name: 'Open Workspace' })
            .first()
            .click();
        const dialog = workspaceDialog(page);
        await dialog
            .locator('.filename-cell')
            .getByText('kept', { exact: true })
            .click();
        await expect(
            dialog.getByRole('button', { name: 'Delete', exact: true }),
        ).toHaveAttribute('aria-disabled', 'true');
        await dialog.getByRole('button', { name: 'Close' }).first().click();
        await expect(dialog).toBeHidden();

        const writes = database.writes;
        expect(
            await openWorkspace(page, 'kept', {
                checkSave: false,
                fresh: false,
            }),
        ).toBe(0);
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.activeFrame?.renderConfig.colorMap,
                ),
            )
            .toBe('magma');
        expect(database.writes).toBe(writes);
    });

    for (const { status, json, text } of [
        {
            status: 413,
            json: { success: false },
            text: /^Error saving workspace\. The workspace is too large for the server \(\d+\.\d MB\)\.$/,
        },
        {
            status: 403,
            json: {
                status: 'error',
                message:
                    'You can store at most 2 workspaces. Delete one, or save over an existing one.',
            },
            text: /^Error saving workspace\. The server refused it: You can store at most 2 workspaces\. Delete one, or save over an existing one\.$/,
        },
        {
            status: 400,
            json: { success: false },
            text: /^Error saving workspace\. The server refused it \(HTTP 400\)\.$/,
        },
    ]) {
        test(`Says why the server refused a save with HTTP ${status}`, async ({
            page,
        }) => {
            await useDatabaseMode(page, 'readWrite');
            const database = new WorkspaceDatabase();
            await database.install(page);
            await page.route('**/database/workspace', (route) =>
                route.request().method() === 'PUT'
                    ? route.fulfill({ status, json })
                    : route.fallback(),
            );
            await newSession(page);
            await load(page, 'cube.fits');

            await saveAs(page, 'refused');
            await expect(page.getByText(text)).toBeVisible();
            await expect(workspaceDialog(page)).toBeVisible();
            expect(database.entries.size).toBe(0);
        });
    }

    test('Refuses on the backend a workspace that does not match the workspace schema', async ({
        request,
    }) => {
        const put = (workspace: unknown) =>
            request.put('/api/database/workspace', {
                data: { workspaceName: 'e2e-schema', workspace },
            });
        // A file of workspace version 100 needs its source.
        const refused = await put({
            workspaceVersion: 100,
            frontendVersion: '6.1.0',
            files: [{ id: 0 }],
        });
        expect(refused.status()).toBe(400);

        const accepted = await put({
            workspaceVersion: 100,
            frontendVersion: '6.1.0',
            files: [],
        });
        expect(accepted.ok()).toBe(true);
        await request.delete('/api/database/workspace', {
            data: { workspaceName: 'e2e-schema' },
        });
    });

    test('Makes a share link for a workspace saved on the server', async ({
        page,
    }) => {
        await useDatabaseMode(page, 'readWrite');
        const database = new WorkspaceDatabase();
        await database.install(page);
        const shared: string[] = [];
        await page.route('**/database/share/workspace/**', (route) => {
            shared.push(new URL(route.request().url()).pathname);
            return route.fulfill({
                json: { success: true, shareKey: 'e2e-share-key' },
            });
        });
        await newSession(page);
        await load(page, 'cube.fits');
        await save(page, database, 'to-share');

        await page.locator('.root-menu .bp6-icon-share').click();
        const dialog = page.locator('.share-workspace-dialog');
        await expect(dialog).toBeVisible();
        await dialog
            .getByRole('button', { name: 'Generate link', exact: true })
            .click();
        await expect(dialog.locator('input')).toHaveValue(
            /\?key=e2e-share-key$/,
        );
        expect(shared).toEqual(['/api/database/share/workspace/to-share']);
    });

    test('Says that a shared workspace cannot be opened when the server does not store user data', async ({
        page,
    }) => {
        await useDatabaseMode(page, 'none');
        await page.goto('/?key=e2e-share-key');
        await expect(
            page.getByText(
                'This server does not keep workspaces, so it cannot open shared workspaces',
                { exact: true },
            ),
        ).toBeVisible();
    });

    test('Names a value that a workspace cannot have, lets the user change it, and keeps the rest of the layout', async ({
        page,
    }) => {
        await useDatabaseMode(page, 'none');
        await new PlaywrightDevPage(page).goto();
        await load(page, 'cube.fits');
        /** No control can set a border of 40 pixels, only a script. */
        await page.evaluate(() => {
            const { overlaySettings } = (window as any).app;
            overlaySettings.border.setWidth(40);
            overlaySettings.title.setFontSize(33);
        });
        await saveAs(page, 'wide');
        const question = page.getByRole('alertdialog');
        await expect(question).toContainText('border.width is 40');
        await expect(question).toContainText('must be <= 30');
        await question.getByRole('button', { name: 'Cancel' }).click();
        await expect(workspaceDialog(page)).toBeVisible();
        expect(await browserWorkspaces(page)).toEqual({});

        await workspaceSaveButton(workspaceDialog(page)).click();
        await question.getByRole('button', { name: 'OK' }).click();
        await expect(workspaceDialog(page)).toBeHidden();
        /** The settings of the overlay in the layout of the saved workspace. */
        const savedOverlay = (borderWidth?: number) =>
            page.evaluate((borderWidth) => {
                const all = JSON.parse(
                    localStorage.getItem('savedWorkspaces')!,
                );
                const settingsOf = (item: any): any =>
                    item?.widgetSettings?.wcsOverlay ??
                    item?.content?.map(settingsOf).find(Boolean);
                const overlay = settingsOf(all.wide.layout.docked);
                if (borderWidth) {
                    overlay.border.width = borderWidth;
                    localStorage.setItem(
                        'savedWorkspaces',
                        JSON.stringify(all),
                    );
                }
                return overlay;
            }, borderWidth);
        const overlay = await savedOverlay();
        expect(overlay.title.fontSize).toBe(33);
        expect(overlay.border).not.toHaveProperty('width');

        // A workspace of an earlier version can have the value. Only the value is left out.
        await savedOverlay(40);
        await openWorkspace(page, 'wide', { checkSave: false });
        const { border, title } = await page.evaluate(() => {
            const { overlaySettings } = (window as any).app;
            return {
                border: overlaySettings.border.width,
                title: overlaySettings.title.fontSize,
            };
        });
        expect([border, title]).toEqual([1, 33]);
    });
});
