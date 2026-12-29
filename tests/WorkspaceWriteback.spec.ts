import {
    expect,
    test,
    type Page,
    type Request,
    type TestInfo,
} from '../fixtures';
import {
    fixtureRelativePath,
    getFrames,
    load,
    PlaywrightDevPage,
    waitForTiles,
} from '../utilities';
import {
    expectBackendStoresUserData,
    finishRestore,
    newSession,
    openWorkspace,
    PreferenceStore,
    workspaceDialog,
    workspaceSaveButton,
} from './helpers/workspace';
import {
    rewriteStored,
    SavedNames,
    saveToBackend,
    stored,
    storedNames,
} from './helpers/workspaceBackend';

// W7a and W7b: the workspace that a read or a write-back reaches, with the worker's real backend.
// The tests save workspaces through the UI and read the files that the backend wrote. A test that
// changes a stored file to make an image missing, or to act as a second writer, says so. The
// synthetic fault cases are named "(synthetic)".

const saved = new SavedNames();

test.beforeAll(async ({ cartaBackend }) => {
    await expectBackendStoresUserData(cartaBackend.url);
});

test.afterEach(async ({ cartaBackend }, info) => {
    const failures = await saved.deleteAll(cartaBackend);
    if (failures.length)
        await info.attach('cleanup-failures', { body: failures.join('\n') });
    expect(failures, 'the workspaces of the test are deleted').toEqual([]);
});

/** Each test saves workspaces under names with one prefix, which no other test or worker uses. */
function prefix() {
    const name = saved.newName();
    saved.names.delete(name);
    return name;
}

/** Registers a name for cleanup before the test saves it, also a name the test only tries. */
function register(...names: string[]) {
    names.forEach((name) => saved.names.add(name));
    return names;
}

/** A request to the workspace API, with the name that the backend decodes from its path. */
type DatabaseRequest = {
    method: string;
    pathname: string;
    search: string;
    /** The last segment of the path, decoded once, as the backend reads it. */
    name: string | undefined;
    /** The name in the body of a PUT. */
    bodyName?: string;
    status?: number;
    /** The name of the workspace that a GET answered with. */
    answered?: string;
    /** The source of each image that a PUT wrote. */
    sources?: unknown[];
};

/** Records the workspace API requests of the page, in order. */
function recordDatabase(page: Page) {
    const requests: DatabaseRequest[] = [];
    const pending: Promise<void>[] = [];
    const onRequest = (request: Request) => {
        const url = new URL(request.url());
        if (!/\/database\/workspace(\/|$)/.test(url.pathname)) return;
        const segment = url.pathname.match(/\/database\/workspace\/(.+)$/)?.[1];
        const entry: DatabaseRequest = {
            method: request.method(),
            pathname: url.pathname,
            search: url.search,
            name:
                segment === undefined
                    ? undefined
                    : decodeURIComponent(segment.replace(/^key\//, '')),
        };
        if (request.method() === 'PUT') {
            const body = request.postDataJSON();
            entry.bodyName = body?.workspaceName;
            entry.sources = body?.workspace?.files?.map((f: any) => f.source);
        }
        requests.push(entry);
        pending.push(
            request.response().then(async (response) => {
                entry.status = response?.status();
                if (entry.method === 'GET')
                    entry.answered = (
                        await response?.json().catch(() => undefined)
                    )?.workspace?.name;
            }),
        );
    };
    page.on('request', onRequest);
    return {
        requests,
        settle: () => Promise.all(pending),
        stop: () => page.off('request', onRequest),
    };
}

/** Saves the images given, each in its own new session, as a workspace of this name. */
async function saveImages(
    page: Page,
    name: string,
    images: string[],
    home: string,
) {
    await newSession(page);
    for (const [i, image] of images.entries()) {
        await load(page, image, i > 0);
        await waitForTiles(page);
    }
    return (await saveToBackend(page, name, home)).workspace;
}

const imageNames = (workspace: any) =>
    workspace.files.map((file: any) => file.source.filename);

/** Selects a workspace in File → Open Workspace and waits until its files are checked. */
async function selectInOpenDialog(page: Page, name: string) {
    await new PlaywrightDevPage(page).selectMenuItem('File', 'Open Workspace');
    const dialog = workspaceDialog(page);
    await dialog
        .locator('.filename-cell')
        .getByText(name, { exact: true })
        .click();
    // The Open button is enabled once the files are checked.
    await expect(
        dialog.getByTestId('workspace-open-button'),
    ).not.toHaveAttribute('aria-disabled', 'true');
    return dialog;
}

/** Chooses a file of the fixture folder in the file browser that Locate or Recovery opened. */
async function chooseFixture(page: Page, file: string) {
    const browser = page.getByTestId('file-browser-dialog');
    await expect(browser).toBeVisible();
    await browser.locator('.edit-path-button').click();
    const directory = browser.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(fixtureRelativePath);
    await directory.press('Enter');
    // The list draws only the rows in view, so filter it to the file first.
    await browser
        .getByPlaceholder('Filter by filename with fuzzy search')
        .fill(file);
    await browser.getByText(file, { exact: true }).first().click();
    await browser.getByTestId('file-browser-choose-button').click();
    await expect(browser).toBeHidden();
}

async function attachJson(info: TestInfo, name: string, body: unknown) {
    await info.attach(name, {
        body: JSON.stringify(body, null, 2),
        contentType: 'application/json',
    });
}

/** The address of the worker backend's user data API, as its /config reports it. */
async function apiAddress(url: string) {
    const config = await (await fetch(`${url}/config`)).json();
    return new URL(config.apiAddress ?? '/api', url).href.replace(/\/$/, '');
}

/**
 * Saves the stored workspace again with `change` applied, through the backend's API, as a second
 * writer in another session does. Returns what the backend stored.
 */
async function saveAsSecondWriter(
    backend: { url: string; home: string },
    name: string,
    change: (w: any) => void,
) {
    const workspace = stored(backend.home, name);
    delete workspace.name;
    change(workspace);
    const response = await fetch(
        `${await apiAddress(backend.url)}/database/workspace`,
        {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ workspaceName: name, workspace }),
        },
    );
    expect(
        { status: response.status, success: (await response.json()).success },
        'the save of the second writer',
    ).toEqual({ status: 200, success: true });
    const after = stored(backend.home, name);
    expect(after.description, 'the mark of the second writer').toBe(
        workspace.description,
    );
    return after;
}

/** The folders that the test data moves the images of a workspace to, where nothing exists. */
const GONE = { a: '/w7-gone-a', b: '/w7-gone-b', c: '/w7-gone-c' };
/** The folder that the second writer moves image B to, where nothing exists either. */
const B2 = '/w7-second-writer-b';
/** The folder of a file that the user chose, as the frontend saves it. */
const FIXTURES = fixtureRelativePath;

/** Saves images A, B and C (and more) as a workspace, and moves the first `missing` of them away. */
async function saveWithMissing(
    page: Page,
    backend: { url: string; home: string },
    name: string,
    missing: number,
) {
    await saveImages(
        page,
        name,
        ['blend-red.fits', 'blend-green.fits', 'blend-blue.fits'],
        backend.home,
    );
    return rewriteStored(backend.home, name, (w) =>
        Object.values(GONE)
            .slice(0, missing)
            .forEach(
                (directory, i) => (w.files[i].source.directory = directory),
            ),
    );
}

const sourceOf = (w: any, i: number) => ({
    directory: w.files[i].source.directory,
    filename: w.files[i].source.filename,
});

/** The rows of the Open Workspace dialog, as "file status". A row also lists details, such as "spatial reference". */
async function fileRows(page: Page) {
    return (
        await workspaceDialog(page)
            .getByTestId('workspace-info-file')
            .allInnerTexts()
    ).map((text) => {
        const name = text.trim().split(/\s/)[0];
        const status = text.match(/New location|Found|Missing|Checking/)?.[0];
        return `${name} ${status}`;
    });
}

/**
 * Waits until the Open Workspace dialog has checked its files. Save changes starts a check in the
 * same task in which it shows its toast or hides its button.
 */
async function waitForChecks(page: Page) {
    await expect(
        workspaceDialog(page)
            .getByTestId('workspace-info-file-status')
            .filter({ hasText: 'Checking' }),
    ).toHaveCount(0);
}

/** Locates a missing file of the Open Workspace dialog, by its row, in the fixture folder. */
async function locate(page: Page, missingFile: string, chosen: string) {
    const row = workspaceDialog(page)
        .getByTestId('workspace-info-file')
        .filter({ hasText: missingFile });
    await row.getByTestId('workspace-info-locate-button').click();
    await chooseFixture(page, chosen);
    await expect(row.getByTestId('workspace-info-file-status')).toHaveText(
        'New location',
    );
}

/** The pairs of names that one wrong read can mix up. The plain pair is the control. */
const NAME_PAIRS = [
    { label: 'a hash', first: 'survey', second: 'survey#2' },
    // Windows allows no question mark in the name of a file.
    ...(process.platform === 'win32'
        ? []
        : [{ label: 'a question mark', first: 'survey', second: 'survey?2' }]),
    { label: 'a literal %23', first: 'a#b', second: 'a%23b' },
    { label: 'plain names (control)', first: 'plain-1', second: 'plain-2' },
];

test.describe('Workspace write-back', () => {
    test.setTimeout(120_000);
    test.beforeEach(async ({ page }) => {
        await new PreferenceStore().install(page);
        page.setDefaultTimeout(15_000);
        await new PlaywrightDevPage(page).goto();
    });

    for (const pair of NAME_PAIRS) {
        test(`W7a | Opening the second of two workspaces whose names differ by ${pair.label} reads the second`, async ({
            page,
            cartaBackend,
        }, info) => {
            const p = prefix();
            const [first, second] = register(
                `${p}-${pair.first}`,
                `${p}-${pair.second}`,
            );
            const one = await saveImages(
                page,
                first,
                ['blend-red.fits'],
                cartaBackend.home,
            );
            const two = await saveImages(
                page,
                second,
                ['blend-green.fits', 'blend-blue.fits'],
                cartaBackend.home,
            );
            // The two files are on the disk under their own names, and hold their own images.
            expect(storedNames(cartaBackend.home)).toEqual(
                expect.arrayContaining([first, second]),
            );
            expect(imageNames(stored(cartaBackend.home, first))).toEqual([
                'blend-red.fits',
            ]);
            expect(imageNames(stored(cartaBackend.home, second))).toEqual([
                'blend-green.fits',
                'blend-blue.fits',
            ]);

            await newSession(page);
            const database = recordDatabase(page);
            const dialog = await selectInOpenDialog(page, second);
            await dialog.getByTestId('workspace-open-button').click();
            await finishRestore(page);
            await database.settle();
            database.stop();
            await attachJson(info, 'requests', database.requests);

            const reads = database.requests.filter((r) => r.method === 'GET');
            expect(reads.length, 'the GETs of the workspace').toBeGreaterThan(
                0,
            );
            // Each read names the second workspace once, with nothing cut off into a query.
            expect(
                reads.map(({ name, search, answered, status }) => ({
                    name,
                    search,
                    answered,
                    status,
                })),
                'what each GET asked for and got',
            ).toEqual(
                reads.map(() => ({
                    name: second,
                    search: '',
                    answered: second,
                    status: 200,
                })),
            );
            expect(
                (await getFrames(page)).map((frame) => frame.filename),
                'the images of the opened workspace',
            ).toEqual(['blend-green.fits', 'blend-blue.fits']);
            // Opening changes neither file.
            expect(stored(cartaBackend.home, first)).toEqual(one);
            expect(stored(cartaBackend.home, second)).toEqual(two);
        });
    }

    test('W7a | A name with a slash is refused, and changes no stored workspace', async ({
        page,
        cartaBackend,
    }, info) => {
        const p = prefix();
        const [plain] = register(`${p}-x`);
        const [slashed] = register(`${p}/x`);
        const before = await saveImages(
            page,
            plain,
            ['blend-red.fits'],
            cartaBackend.home,
        );
        const database = recordDatabase(page);
        await new PlaywrightDevPage(page).selectMenuItem(
            'File',
            'Save Workspace',
        );
        const dialog = workspaceDialog(page);
        await dialog.getByPlaceholder('Enter workspace name').fill(slashed);
        // Save is ready once the dialog has checked the session.
        const button = workspaceSaveButton(dialog);
        await expect(button).toHaveText('Save', { timeout: 15_000 });
        const write = page.waitForResponse(
            (r) =>
                r.request().method() === 'PUT' &&
                new URL(r.url()).pathname.endsWith('/database/workspace'),
        );
        await button.click();
        const response = await write;
        await database.settle();
        database.stop();
        await attachJson(info, 'slash', {
            status: response.status(),
            requests: database.requests,
        });
        expect(
            database.requests
                .filter((r) => r.method === 'PUT')
                .map((r) => r.bodyName),
            'the name of each PUT',
        ).toEqual([slashed]);
        expect(response.status(), 'the PUT of the name with a slash').toBe(400);
        // The server stored nothing under this name, so there is nothing to delete.
        saved.names.delete(slashed);
        await expect(
            page
                .locator('.bp6-toast')
                .filter({ hasText: 'Error saving workspace' }),
        ).toBeVisible();
        await expect(dialog).toBeVisible();
        // Whatever the UI does with the name, no file other than the first one exists, and the
        // first one is not changed.
        expect(storedNames(cartaBackend.home).sort()).toEqual([plain]);
        expect(stored(cartaBackend.home, plain)).toEqual(before);
    });

    test('W7a | Saving a new location in the second of two workspaces named with a hash changes only that workspace', async ({
        page,
        cartaBackend,
    }, info) => {
        const p = prefix();
        const [first, second] = register(`${p}-survey`, `${p}-survey#2`);
        await saveImages(page, first, ['blend-red.fits'], cartaBackend.home);
        await saveImages(
            page,
            second,
            ['blend-green.fits', 'blend-blue.fits'],
            cartaBackend.home,
        );
        // Test data: the first image of each workspace is missing. Locate works in both, so that
        // a wrong read still reaches the write.
        const missing = (w: any) =>
            (w.files[0].source.filename = 'w7-missing.fits');
        const seedFirst = rewriteStored(cartaBackend.home, first, missing);
        const seedSecond = rewriteStored(cartaBackend.home, second, missing);
        await attachJson(info, 'seed', {
            [first]: seedFirst,
            [second]: seedSecond,
        });

        await newSession(page);
        const database = recordDatabase(page);
        const dialog = await selectInOpenDialog(page, second);
        await dialog
            .getByTestId('workspace-info-locate-button')
            .first()
            .click();
        await chooseFixture(page, 'blend-extra.fits');
        const save = dialog.getByTestId('workspace-info-save-button');
        await expect(save).toBeVisible();
        const put = page.waitForRequest((r) => r.method() === 'PUT');
        await save.click();
        await put;
        await expect(save).toBeHidden();
        await database.settle();
        database.stop();
        await attachJson(info, 'requests', database.requests);
        await attachJson(info, 'after', {
            [first]: stored(cartaBackend.home, first),
            [second]: stored(cartaBackend.home, second),
        });

        // The first workspace is not changed.
        expect(stored(cartaBackend.home, first), first).toEqual(seedFirst);
        // The second keeps its own images. Only the chosen source changes. The write keeps the
        // name that the backend added to the workspace it read.
        const { name: writtenName, ...written } = stored(
            cartaBackend.home,
            second,
        );
        expect(imageNames(written), `the images of ${second}`).toEqual([
            'blend-extra.fits',
            'blend-blue.fits',
        ]);
        expect(writtenName, 'the name written into the workspace').toBe(second);
        const withoutFirstSource = (w: any) => ({
            ...w,
            files: w.files.map((f: any, i: number) =>
                i === 0 ? { ...f, source: undefined } : f,
            ),
        });
        expect(withoutFirstSource(written)).toEqual(
            withoutFirstSource(seedSecond),
        );
        const writes = database.requests.filter((r) => r.method === 'PUT');
        expect(writes.map((r) => r.bodyName)).toEqual([second]);

        // A new session opens the second workspace with its own images, and still finds the
        // first one's image missing.
        await newSession(page);
        const reopen = await selectInOpenDialog(page, second);
        await reopen.getByTestId('workspace-open-button').click();
        await finishRestore(page);
        expect(
            (await getFrames(page)).map((frame) => frame.filename),
            `the images of ${second} in a new session`,
        ).toEqual(['blend-extra.fits', 'blend-blue.fits']);
        await newSession(page);
        const other = await selectInOpenDialog(page, first);
        await expect(
            other.getByTestId('workspace-info-file'),
            `the files of ${first}`,
        ).toHaveText([/w7-missing\.fits/]);
        await expect(
            other.getByTestId('workspace-info-locate-button'),
        ).toHaveCount(1);
    });

    for (const synthetic of [false, true]) {
        test(`W7a | ${synthetic ? '(synthetic) A write-back refuses a stored workspace that the server returns under another name' : 'A write-back saves the new location when the server returns the workspace under its name (control)'}`, async ({
            page,
            cartaBackend,
        }, info) => {
            const p = prefix();
            const [name] = register(`${p}-guard`);
            await saveImages(
                page,
                name,
                ['blend-green.fits', 'blend-blue.fits'],
                cartaBackend.home,
            );
            const seed = rewriteStored(
                cartaBackend.home,
                name,
                (w) => (w.files[0].source.filename = 'w7-missing.fits'),
            );
            await newSession(page);
            const dialog = await selectInOpenDialog(page, name);
            await dialog
                .getByTestId('workspace-info-locate-button')
                .first()
                .click();
            await chooseFixture(page, 'blend-extra.fits');
            // From here on, a GET of the workspace answers with the stored workspace under
            // another name. The sources still match, so only the name tells it apart.
            if (synthetic)
                await page.route(
                    (url) => /\/database\/workspace\/[^/]+$/.test(url.pathname),
                    async (route) => {
                        if (route.request().method() !== 'GET')
                            return route.fallback();
                        const response = await route.fetch();
                        const body = JSON.parse(await response.text());
                        body.workspace.name = `${name}-other`;
                        await route.fulfill({ response, json: body });
                    },
                );
            const database = recordDatabase(page);
            const save = dialog.getByTestId('workspace-info-save-button');
            await save.click();
            // The write-back ends with a toast that says it failed, or with the button hidden.
            const failed = page
                .locator('.bp6-toast')
                .filter({ hasText: 'Could not save the new locations' });
            // Wait for either end, and attach the requests before checking which one it was. A
            // write-back that goes wrong still leaves its requests in the report.
            await Promise.race([
                failed.waitFor({ state: 'visible' }).catch(() => undefined),
                save.waitFor({ state: 'hidden' }).catch(() => undefined),
            ]);
            await database.settle();
            database.stop();
            await attachJson(info, 'requests', database.requests);
            if (synthetic) await expect(failed).toBeVisible();
            else await expect(save).toBeHidden();
            const writes = database.requests.filter((r) => r.method === 'PUT');
            if (synthetic) {
                expect(writes, 'the PUTs of the write-back').toEqual([]);
                expect(stored(cartaBackend.home, name)).toEqual(seed);
            } else {
                expect(writes.map((r) => r.bodyName)).toEqual([name]);
                expect(imageNames(stored(cartaBackend.home, name))).toEqual([
                    'blend-extra.fits',
                    'blend-blue.fits',
                ]);
            }
        });
    }

    test('W7b | Save changes in the Open Workspace dialog saves only the new locations that still apply, and says so', async ({
        page,
        cartaBackend,
    }, info) => {
        const [name] = register(`${prefix()}-partial`);
        const seed = await saveWithMissing(page, cartaBackend, name, 3);
        await attachJson(info, 'seed', seed);
        await newSession(page);
        const dialog = await selectInOpenDialog(page, name);
        await locate(page, 'blend-red.fits', 'blend-red.fits');
        await locate(page, 'blend-green.fits', 'blend-green.fits');
        expect(await fileRows(page)).toEqual([
            'blend-red.fits New location',
            'blend-green.fits New location',
            'blend-blue.fits Missing',
        ]);

        // Another session moves image B, and marks its save, before this one saves.
        const second = await saveAsSecondWriter(cartaBackend, name, (w) => {
            w.files[1].source.directory = B2;
            w.description = 'saved by the second writer';
        });
        await attachJson(info, 'second-writer', second);

        const database = recordDatabase(page);
        const save = dialog.getByTestId('workspace-info-save-button');
        await save.click();
        const toast = page.locator('.bp6-toast').filter({ hasText: name });
        await expect(toast).toBeVisible();
        const toastText = await toast.innerText();
        await waitForChecks(page);
        await database.settle();
        database.stop();
        const after = stored(cartaBackend.home, name);
        const rows = await fileRows(page);
        await attachJson(info, 'first-save', {
            toast: toastText,
            rows,
            requests: database.requests,
            stored: after,
        });

        // Only A is saved. B keeps the location of the second writer, and its mark.
        expect(sourceOf(after, 0), 'image A').toEqual({
            directory: FIXTURES,
            filename: 'blend-red.fits',
        });
        expect(sourceOf(after, 1), 'image B').toEqual({
            directory: B2,
            filename: 'blend-green.fits',
        });
        expect(sourceOf(after, 2), 'image C').toEqual(sourceOf(seed, 2));
        expect(after.description).toBe('saved by the second writer');
        // The user is warned that one location was not saved.
        expect(toastText).toMatch(/1 of the new locations was not saved/);
        // B still has its new location to save.
        await expect(save).toBeVisible();
        expect(rows[1], 'image B in the dialog').toBe(
            'blend-green.fits New location',
        );

        // A second Save changes, after the warning. Recorded only: what it should do is a
        // decision of the developer.
        const again = recordDatabase(page);
        await save.click();
        await expect(save).toBeHidden();
        await again.settle();
        again.stop();
        await attachJson(info, 'second-save-observation', {
            requests: again.requests,
            imageB: sourceOf(stored(cartaBackend.home, name), 1),
            description: stored(cartaBackend.home, name).description,
            rows: await fileRows(page),
        });

        // A is found and C is still missing, in the rows checked after the first write.
        expect(rows).toEqual([
            'blend-red.fits Found',
            'blend-green.fits New location',
            'blend-blue.fits Missing',
        ]);
    });

    test('W7b | Save changes saves every new location when no other save came between, and the workspace then opens without Locate (control)', async ({
        page,
        cartaBackend,
    }) => {
        const [name] = register(`${prefix()}-all`);
        await saveWithMissing(page, cartaBackend, name, 2);
        await newSession(page);
        const dialog = await selectInOpenDialog(page, name);
        await locate(page, 'blend-red.fits', 'blend-red.fits');
        await locate(page, 'blend-green.fits', 'blend-green.fits');
        const save = dialog.getByTestId('workspace-info-save-button');
        await save.click();
        await expect(save).toBeHidden();
        // The dialog that saved the files finds them after the write. It closes the group when no
        // file is missing, so open the group again.
        const images = dialog.getByTestId('workspace-info-images');
        await expect(images).toContainText('All found');
        await expect.poll(() => fileRows(page)).toEqual([]);
        await images.click();
        await expect
            .poll(() => fileRows(page))
            .toEqual([
                'blend-red.fits Found',
                'blend-green.fits Found',
                'blend-blue.fits Found',
            ]);
        const after = stored(cartaBackend.home, name);
        expect([sourceOf(after, 0), sourceOf(after, 1)]).toEqual([
            { directory: FIXTURES, filename: 'blend-red.fits' },
            { directory: FIXTURES, filename: 'blend-green.fits' },
        ]);
        await newSession(page);
        await selectInOpenDialog(page, name);
        await expect(
            workspaceDialog(page).getByTestId('workspace-info-locate-button'),
        ).toHaveCount(0);
    });

    test('W7b | Save changes writes nothing and claims no success when every new location is outdated', async ({
        page,
        cartaBackend,
    }, info) => {
        const [name] = register(`${prefix()}-stale`);
        await saveWithMissing(page, cartaBackend, name, 2);
        await newSession(page);
        const dialog = await selectInOpenDialog(page, name);
        await locate(page, 'blend-red.fits', 'blend-red.fits');
        await locate(page, 'blend-green.fits', 'blend-green.fits');
        const second = await saveAsSecondWriter(cartaBackend, name, (w) => {
            w.files[0].source.directory = '/w7-second-writer-a';
            w.files[1].source.directory = B2;
            w.description = 'saved by the second writer';
        });
        const database = recordDatabase(page);
        await dialog.getByTestId('workspace-info-save-button').click();
        const toast = page.locator('.bp6-toast').filter({ hasText: name });
        await expect(toast).toBeVisible();
        await database.settle();
        database.stop();
        const toastText = await toast.innerText();
        await attachJson(info, 'result', {
            toast: toastText,
            requests: database.requests,
        });
        expect(database.requests.filter((r) => r.method === 'PUT')).toEqual([]);
        expect(toastText).toMatch(/were not saved/);
        expect(toastText).not.toMatch(/^Saved/);
        expect(stored(cartaBackend.home, name)).toEqual(second);
    });

    /**
     * Opens the workspace with Recovery, chooses the files of A and B, and continues, so that the
     * restore report offers to save the new locations. Then a second writer moves B.
     */
    async function reportWithConflict(
        page: Page,
        backend: { url: string; home: string },
        name: string,
    ) {
        await saveWithMissing(page, backend, name, 2);
        await newSession(page);
        await page.evaluate((name) => {
            (window as any).workspaceLoad = (window as any).app.loadWorkspace(
                name,
            );
        }, name);
        const dialog = page.locator('.workspace-restore-dialog');
        for (const file of ['blend-red.fits', 'blend-green.fits']) {
            const item = dialog
                .getByTestId('workspace-recovery-item')
                .filter({ hasText: file });
            await item.getByTestId('workspace-recovery-repoint-button').click();
            await chooseFixture(page, file);
            await expect(
                item.getByTestId('workspace-recovery-location'),
            ).toHaveText(new RegExp(`^Opens ${file.replace('.', '\\.')}`));
        }
        await page.getByTestId('workspace-recovery-continue-button').click();
        await finishRestore(page);
        const report = page.locator('.workspace-restore-report-dialog');
        await expect(report).toContainText('Opened from new locations');
        await saveAsSecondWriter(backend, name, (w) => {
            w.files[1].source.directory = B2;
            w.description = 'saved by the second writer';
        });
        return report;
    }

    test('W7b | Save in workspace of the restore report saves only the new locations that still apply, and the toast says so', async ({
        page,
        cartaBackend,
    }, info) => {
        const [name] = register(`${prefix()}-report`);
        const report = await reportWithConflict(page, cartaBackend, name);
        const database = recordDatabase(page);
        await report
            .getByTestId('workspace-restore-report-write-back-button')
            .click();
        const toast = page.locator('.bp6-toast').filter({ hasText: name });
        await expect(toast).toBeVisible();
        const toastText = await toast.innerText();
        await database.settle();
        database.stop();
        const after = stored(cartaBackend.home, name);
        await attachJson(info, 'result', {
            toast: toastText,
            requests: database.requests,
            stored: after,
        });
        await info.attach('report', {
            body: await report.screenshot(),
            contentType: 'image/png',
        });
        expect(sourceOf(after, 0), 'image A').toEqual({
            directory: FIXTURES,
            filename: 'blend-red.fits',
        });
        expect(sourceOf(after, 1), 'image B').toEqual({
            directory: B2,
            filename: 'blend-green.fits',
        });
        expect(after.description).toBe('saved by the second writer');
        // The toast, which closes by itself, warns that one location was not saved.
        expect(toastText).toMatch(/1 of the new locations was not saved/);
        // A new session opens image A from its new location, and asks for image B again.
        await newSession(page);
        await selectInOpenDialog(page, name);
        expect(await fileRows(page)).toEqual([
            'blend-red.fits Found',
            'blend-green.fits Missing',
            'blend-blue.fits Found',
        ]);
    });

    test('W7b | The restore report keeps saying that some new locations were not saved, after a partial write', async ({
        page,
        cartaBackend,
    }, info) => {
        const [name] = register(`${prefix()}-report-text`);
        const report = await reportWithConflict(page, cartaBackend, name);
        const button = report.getByTestId(
            'workspace-restore-report-write-back-button',
        );
        await button.click();
        await expect(
            page.locator('.bp6-toast').filter({ hasText: name }),
        ).toBeVisible();
        await expect(button).toHaveAttribute('aria-disabled', 'true');
        const text = await report.innerText();
        await info.attach('report', {
            body: await report.screenshot(),
            contentType: 'image/png',
        });
        await attachJson(info, 'report-text', {
            button: await button.innerText(),
            text,
        });
        // The second writer changed the location of blend-green.fits, so the write skipped it.
        await expect(button).toHaveText('1 not saved');
        await expect(
            report.getByTestId('workspace-restore-report-write-back-text'),
        ).toHaveText(
            'The stored workspace now names 1 of the 2 new files. 1 was not saved, because the workspace was saved again after this restore.',
        );
        const items = report
            .getByTestId('workspace-restore-report-repointed')
            .locator('.repointed-item');
        await expect(
            items
                .filter({ hasText: 'blend-green.fits' })
                .getByTestId('workspace-restore-report-not-saved'),
        ).toHaveText('Not saved');
        await expect(
            items
                .filter({ hasText: 'blend-red.fits' })
                .getByTestId('workspace-restore-report-not-saved'),
        ).toHaveCount(0);
    });
});

/** Changes a workspace into one that an earlier version saved. */
function asVersion(workspace: any, version: 1 | 2) {
    workspace.workspaceVersion = version;
    if (version === 2) return;
    // Version 1 has only these fields, and the file is not under `source`.
    const fields = [
        'colorBlendingImages',
        'date',
        'description',
        'files',
        'frontendVersion',
        'name',
        'references',
        'selectedFile',
        'thumbnail',
        'workspaceVersion',
    ];
    for (const key of Object.keys(workspace))
        if (!fields.includes(key)) delete workspace[key];
    for (const file of workspace.files) {
        Object.assign(file, file.source);
        delete file.source;
        delete file.type;
    }
}

test.describe('Workspaces of earlier versions', () => {
    test.setTimeout(120_000);

    for (const version of [1, 2] as const) {
        test(`Opens a workspace of version ${version}, and saving it again gives version 100`, async ({
            page,
            cartaBackend,
        }) => {
            const images = ['blend-red.fits', 'blend-green.fits'];
            const [name, again] = register(prefix(), `${prefix()}-again`);
            await saveImages(page, name, images, cartaBackend.home);
            const earlier = rewriteStored(cartaBackend.home, name, (w) =>
                asVersion(w, version),
            );

            await newSession(page);
            expect(await openWorkspace(page, name, { fresh: false })).toBe(0);
            expect((await getFrames(page)).map((f) => f.filename)).toEqual(
                images,
            );
            // Opening the workspace does not change the file.
            expect(stored(cartaBackend.home, name)).toEqual(earlier);

            // `saveToBackend` checks that the new file has version 100.
            const { workspace } = await saveToBackend(
                page,
                again,
                cartaBackend.home,
            );
            expect(imageNames(workspace)).toEqual(images);
            await newSession(page);
            expect(await openWorkspace(page, again, { fresh: false })).toBe(0);
            expect((await getFrames(page)).map((f) => f.filename)).toEqual(
                images,
            );
        });
    }

    for (const place of ['Open Workspace dialog', 'restore report'] as const) {
        test(`The ${place} does not write new locations into a file of version 2, and says so`, async ({
            page,
            cartaBackend,
        }) => {
            const [name] = register(`${prefix()}-old`);
            await saveWithMissing(page, cartaBackend, name, 1);
            const earlier = rewriteStored(cartaBackend.home, name, (w) =>
                asVersion(w, 2),
            );
            await newSession(page);
            let button = workspaceDialog(page).getByTestId(
                'workspace-info-save-button',
            );
            if (place === 'Open Workspace dialog') {
                await selectInOpenDialog(page, name);
                await locate(page, 'blend-red.fits', 'blend-red.fits');
            } else {
                await page.evaluate((name) => {
                    void (window as any).app.loadWorkspace(name);
                }, name);
                const item = page
                    .locator('.workspace-restore-dialog')
                    .getByTestId('workspace-recovery-item')
                    .filter({ hasText: 'blend-red.fits' });
                await item
                    .getByTestId('workspace-recovery-repoint-button')
                    .click();
                await chooseFixture(page, 'blend-red.fits');
                await page
                    .getByTestId('workspace-recovery-continue-button')
                    .click();
                await finishRestore(page);
                button = page.getByTestId(
                    'workspace-restore-report-write-back-button',
                );
            }

            const database = recordDatabase(page);
            await button.click();
            await expect(
                page.locator('.bp6-toast').filter({ hasText: name }),
            ).toContainText(
                `Workspace "${name}" was saved by an earlier version. Save the workspace to keep the new locations in it`,
            );
            await database.settle();
            database.stop();
            expect(
                database.requests.filter(({ method }) => method === 'PUT'),
                'the writes to the workspace',
            ).toEqual([]);
            expect(stored(cartaBackend.home, name)).toEqual(earlier);
        });
    }
});
