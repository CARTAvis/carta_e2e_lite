import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page, type Response } from '../../fixtures';
import { PlaywrightDevPage } from '../../utilities';
import { workspaceDialog, workspaceSaveButton } from './workspace';
import { authHeaders, controllerCall, usesController } from './controllerApi';
import { openUntouched, WORKSPACE_VERSION } from './workspaceFlow';

/** The worker's backend, as the `cartaBackend` fixture gives it. */
type CartaBackend = { url: string; home: string };

// Helpers for tests that save workspaces to the worker's real backend, as the user does. Nothing
// here answers, changes or fills in a /database/workspace request. The tests only watch them.

/** The workspace names that a test saved. Each test deletes its own names, also when it fails. */
export class SavedNames {
    readonly names = new Set<string>();
    /** Returns a new name, which no other test or worker uses. */
    newName() {
        const name = `e2e-${randomUUID().slice(0, 8)}`;
        this.names.add(name);
        return name;
    }
    /**
     * Deletes each saved name through the backend's API, and checks that its file is gone. It does
     * not need the page, so it also runs after the page closed.
     */
    async deleteAll(backend: CartaBackend) {
        const failures: string[] = [];
        for (const name of this.names) {
            try {
                const response = await fetch(
                    `${await apiAddress(backend)}/database/workspace`,
                    {
                        method: 'DELETE',
                        headers: {
                            'Content-Type': 'application/json',
                            ...authHeaders(),
                        },
                        body: JSON.stringify({ workspaceName: name }),
                    },
                );
                if (!response.ok)
                    failures.push(`${name}: HTTP ${response.status}`);
                if (storedNames(backend.home).includes(name))
                    failures.push(`${name}: the file is still there`);
            } catch (error) {
                failures.push(`${name}: ${error}`);
            }
        }
        this.names.clear();
        return failures;
    }
}

/** The address of the backend's user data API, as its /config reports it. */
async function apiAddress(backend: CartaBackend) {
    const config = await (await fetch(`${backend.url}/config`)).json();
    return new URL(config.apiAddress ?? '/api', backend.url).href.replace(
        /\/$/,
        '',
    );
}

// The backend keeps each workspace in a file of the worker's HOME. The tests read the files, so
// that they check what the backend stored, not what the frontend reads back.
export const workspaceFolder = (home: string) =>
    path.join(home, '.carta', 'config', 'workspaces');
export const storedNames = (home: string): string[] =>
    usesController
        ? controllerCall(
              'GET',
              '/api/database/list/workspaces',
          ).body.workspaces.map((w: any) => w.name)
        : existsSync(workspaceFolder(home))
          ? readdirSync(workspaceFolder(home))
                .filter((file) => file.endsWith('.json'))
                .map((file) => file.slice(0, -'.json'.length))
          : [];
export const stored = (home: string, name: string) => {
    if (usesController) {
        const { body } = controllerCall(
            'GET',
            `/api/database/workspace/${encodeURIComponent(name)}`,
        );
        if (!body?.workspace) return undefined;
        // The controller adds these fields when it answers.
        const { id, editable, ...workspace } = body.workspace;
        return workspace;
    }
    const file = path.join(workspaceFolder(home), `${name}.json`);
    return existsSync(file)
        ? JSON.parse(readFileSync(file, 'utf8'))
        : undefined;
};

const isWorkspaceWrite = (response: Response, name: string) => {
    const request = response.request();
    return (
        request.method() === 'PUT' &&
        /\/database\/workspace$/.test(new URL(request.url()).pathname) &&
        request.postDataJSON()?.workspaceName === name
    );
};

/**
 * Saves the session as `name` with File → Save Workspace, and returns the workspace file that the
 * backend wrote. Only a full save passes: the Save button must say "Save", not "Save without N
 * items". The PUT of this name must succeed, and the file must hold the workspace version that the
 * frontend writes.
 */
export async function saveToBackend(page: Page, name: string, home: string) {
    await new PlaywrightDevPage(page).selectMenuItem('File', 'Save Workspace');
    const dialog = workspaceDialog(page);
    await expect(dialog).toBeVisible();
    await dialog.getByPlaceholder('Enter workspace name').fill(name);
    const button = workspaceSaveButton(dialog);
    await expect(button, 'the save leaves no item out').toHaveText('Save', {
        timeout: 15_000,
    });
    const write = page.waitForResponse((r) => isWorkspaceWrite(r, name));
    await button.click();
    const response = await write;
    const body = await response.json().catch(() => undefined);
    expect(
        { status: response.status(), success: body?.success },
        `the PUT of workspace ${name}`,
    ).toEqual({ status: 200, success: true });
    await expect(dialog).toBeHidden();
    const workspace = stored(home, name);
    expect(workspace, `the file of workspace ${name}`).toBeDefined();
    expect(workspace.workspaceVersion, 'the saved workspace version').toBe(
        WORKSPACE_VERSION,
    );
    return { workspace, put: { status: response.status(), body } };
}

/**
 * Opens the workspace `name` from the backend over the session as it is, as `openUntouched` does
 * with `inNewSession` false, and returns what `atEnd` read when the restore ended.
 *
 * It also checks the reads of the open. Each GET of the workspace list must succeed and hold the
 * name. Each GET of the workspace must succeed, carry the name, and give the summary `saved`, which
 * the test checked on the disk right after the save. The file on the disk must still give it after
 * the open. `summarize` picks the fields that the test checks, so that a date or a thumbnail does
 * not count. The dialog may read the workspace more than once. Requests of other methods on these
 * paths are recorded, but are not reads.
 */
export async function openFromBackend<T, S>(
    page: Page,
    name: string,
    home: string,
    atEnd: (app: any) => T,
    { summarize, saved }: { summarize: (workspace: any) => S; saved: S },
) {
    const requests: { method: string; path: string; status: number }[] = [];
    const reads: Promise<{ status: number; body: any }>[] = [];
    const lists: Promise<{ status: number; body: any }>[] = [];
    const answer = (response: Response) =>
        response
            .json()
            .catch(() => undefined)
            .then((body) => ({ status: response.status(), body }));
    const watch = (response: Response) => {
        const pathname = new URL(response.url()).pathname;
        if (!/\/database\/(list\/workspaces|workspace)/.test(pathname)) return;
        const method = response.request().method();
        requests.push({ method, path: pathname, status: response.status() });
        if (method !== 'GET') return;
        if (pathname.endsWith('/database/list/workspaces'))
            lists.push(answer(response));
        if (pathname.endsWith(`/database/workspace/${name}`))
            reads.push(answer(response));
    };
    page.on('response', watch);
    let opened: Awaited<ReturnType<typeof openUntouched<T>>>;
    try {
        opened = await openUntouched(page, name, atEnd, {
            inNewSession: false,
        });
    } finally {
        page.off('response', watch);
    }
    const listed = await Promise.all(lists);
    expect(listed.length, 'GET of the workspace list').toBeGreaterThan(0);
    for (const [i, { status, body }] of listed.entries())
        expect(
            {
                status,
                success: body?.success,
                listsName: !!body?.workspaces?.some(
                    (w: any) => w.name === name,
                ),
            },
            `GET ${i + 1} of the workspace list`,
        ).toEqual({ status: 200, success: true, listsName: true });
    const read = await Promise.all(reads);
    expect(read.length, `GET of workspace ${name}`).toBeGreaterThan(0);
    for (const [i, { status, body }] of read.entries()) {
        const label = `GET ${i + 1} of workspace ${name}`;
        expect(
            { status, success: body?.success, name: body?.workspace?.name },
            label,
        ).toEqual({ status: 200, success: true, name });
        expect(
            summarize(body.workspace),
            `${label} gives what the disk held after the save`,
        ).toEqual(saved);
    }
    expect(
        summarize(stored(home, name)),
        'the file on the disk after the open',
    ).toEqual(saved);
    return { ...opened, requests };
}
