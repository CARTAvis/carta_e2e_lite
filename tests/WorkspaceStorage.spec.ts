import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '../fixtures';
import { load, PlaywrightDevPage, pixel } from '../utilities';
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
        await newSession(page);
        await load(page, 'cube.fits');
        await saveAs(page, 'kept');
        await expect(workspaceDialog(page)).toBeHidden();
        const before = await browserWorkspaces(page);
        expect(before.kept).toBeDefined();
        await setColormap(page, 'viridis');
        await page.evaluate(() => {
            (window as any).app.activeFrame.setChannel(2);
            // Refuse only workspace writes until the test frees space.
            const setItem = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key: string, value: string) {
                if (key === 'savedWorkspaces')
                    throw new DOMException('full', 'QuotaExceededError');
                return setItem.call(this, key, value);
            };
            (window as any).freeSpace = () => {
                Storage.prototype.setItem = setItem;
            };
        });
        await expect.poll(() => pixel(page, 8, 8, true)).toBeCloseTo(6, 5);
        await saveAs(page, 'too-large');
        await expect(
            page.getByText(
                'Error saving workspace. The browser storage is full.',
                { exact: true },
            ),
        ).toBeVisible();
        await expect(workspaceDialog(page)).toBeVisible();
        expect(await browserWorkspaces(page)).toEqual(before);
        await page.evaluate(() => (window as any).freeSpace());
        await workspaceSaveButton(workspaceDialog(page)).click();
        await expect(workspaceDialog(page)).toBeHidden();
        expect((await browserWorkspaces(page)).kept).toEqual(before.kept);
        await setColormap(page, 'magma');
        await page.evaluate(() =>
            (window as any).app.activeFrame.setChannel(0),
        );
        await openWorkspace(page, 'too-large', { checkSave: false });
        await expect.poll(() => pixel(page, 8, 8, true)).toBeCloseTo(6, 5);
        expect(
            await page.evaluate(
                () => (window as any).app.activeFrame.renderConfig.colorMap,
            ),
        ).toBe('viridis');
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

    test('Says why the server refused a save for each HTTP response', async ({
        page,
    }) => {
        await useDatabaseMode(page, 'readWrite');
        const database = new WorkspaceDatabase();
        await database.install(page);
        await newSession(page);
        await load(page, 'cube.fits');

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
            await test.step('HTTP ' + status, async () => {
                await page.route(
                    '**/database/workspace',
                    (route) =>
                        route.request().method() === 'PUT'
                            ? route.fulfill({ status, json })
                            : route.fallback(),
                    { times: 1 },
                );
                // Start each submission from a newly opened dialog.
                await saveAs(page, 'refused-' + status);
                await expect(page.getByText(text)).toBeVisible();
                await expect(workspaceDialog(page)).toBeVisible();
                expect(database.entries.size).toBe(0);
                await page.keyboard.press('Escape');
                await expect(workspaceDialog(page)).toBeHidden();
            });
        }
    });

    test('Refuses on the backend a workspace that does not match the workspace schema', async ({
        request,
    }) => {
        const put = (workspace: unknown) =>
            request.put('/api/database/workspace', {
                data: { workspaceName: 'e2e-schema', workspace },
            });
        // A file of workspace version 2 needs its source.
        const refused = await put({
            workspaceVersion: 2,
            frontendVersion: '6.1.0',
            files: [{ id: 0 }],
        });
        expect(refused.status()).toBe(400);

        const accepted = await put({
            workspaceVersion: 2,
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
});

test('Controller preserves the last workspace after an oversized replacement', async ({
    page,
    request,
}) => {
    const base = process.env.CARTA_TEST_CONTROLLER_URL;
    const tokenFile = process.env.CARTA_TEST_CONTROLLER_TOKEN_FILE;
    test.skip(
        !base || !tokenFile,
        'Requires an isolated controller and an access token file',
    );
    const limit = Number(
        process.env.CARTA_TEST_CONTROLLER_LIMIT_BYTES ?? 102400,
    );
    const headers = {
        Authorization: 'Bearer ' + readFileSync(tokenFile!, 'utf8').trim(),
    };
    const name = 'size-' + randomUUID();
    const api = new URL('/api/database/', base).href;
    const url = api + 'workspace';
    // Send workspace operations to the real controller while image traffic
    // continues to use this worker's backend.
    await page.route(
        /\/database\/(list\/workspaces|workspace.*)$/,
        async (route) => {
            const req = route.request();
            const path = new URL(req.url()).pathname.split('/database/')[1];
            const response = await request.fetch(api + path, {
                method: req.method(),
                headers: { ...headers, 'Content-Type': 'application/json' },
                data: req.postDataBuffer() ?? undefined,
                maxRedirects: 0,
            });
            await route.fulfill({ response });
        },
    );
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await load(page, 'cube.fits');
    const read = async () => {
        const res = await request.get(url + '/' + name, {
            headers,
            maxRedirects: 0,
        });
        expect(res.status()).toBe(200);
        return (await res.json()).workspace;
    };
    let created = false;
    try {
        await carta.selectMenuItem('File', 'Save Workspace');
        const dialog = workspaceDialog(page);
        await dialog.getByPlaceholder('Enter workspace name').fill(name);
        const saving = page.waitForResponse(
            (r) =>
                r.url().endsWith('/database/workspace') &&
                r.request().method() === 'PUT',
        );
        await workspaceSaveButton(dialog).click();
        const result = await saving;
        created = result.ok();
        expect(result.status(), (await result.text()).slice(0, 200)).toBe(200);
        await expect(dialog).toBeHidden();
        const original = await read();
        const write = async (channel: number, bytes: number) => {
            const workspace = {
                ...original,
                description: '',
                files: original.files.map((f: any) => ({ ...f, channel })),
            };
            const body = { workspaceName: name, workspace };
            // Omit the optional screenshot so the target size is reproducible.
            delete workspace.thumbnail;
            workspace.description = 'x'.repeat(
                bytes - Buffer.byteLength(JSON.stringify(body)),
            );
            const data = JSON.stringify(body);
            expect(Buffer.byteLength(data)).toBe(bytes);
            return (
                await request.put(url, {
                    headers: { ...headers, 'Content-Type': 'application/json' },
                    data,
                    maxRedirects: 0,
                })
            ).status();
        };
        expect(await write(1, limit - 1)).toBe(200);
        const last = await read();
        expect(await write(3, limit + 1)).toBe(413);
        expect(await read()).toEqual(last);
        expect(await openWorkspace(page, name, { checkSave: false })).toBe(0);
        await expect.poll(() => pixel(page, 8, 8, true)).toBeCloseTo(3, 4);
        expect(await write(2, Math.floor(limit / 2))).toBe(200);
        expect(await openWorkspace(page, name, { checkSave: false })).toBe(0);
        await expect.poll(() => pixel(page, 8, 8, true)).toBeCloseTo(6, 4);
    } finally {
        if (created) {
            const removed = await request.delete(url, {
                headers,
                data: { workspaceName: name },
                maxRedirects: 0,
            });
            expect([200, 404]).toContain(removed.status());
        }
    }
});
