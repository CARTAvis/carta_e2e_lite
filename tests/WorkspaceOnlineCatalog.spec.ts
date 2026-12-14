import { expect, test, type Page, type TestInfo } from '../fixtures';
import { fixtureBrowserPath, PlaywrightDevPage } from '../utilities';
import {
    expectBackendStoresUserData,
    newSession,
    openWorkspace,
} from './helpers/workspace';
import { SavedNames, saveToBackend } from './helpers/workspaceBackend';

// W7d: the filter of an online catalog after a filtered column is hidden, in the session, in the
// saved workspace and after a restore (review #3). The test controls the answer of SIMBAD, so it
// does not use the internet.

const saved = new SavedNames();

/** Five sources. f1 >= 3 keeps A, C and E. f2 >= 3 keeps B, C and E. Both keep C and E. */
const SOURCES = [
    { id: 'A', ra: 180.004, dec: -30.003, f1: 5, f2: 1 },
    { id: 'B', ra: 179.999, dec: -30.0, f1: 1, f2: 5 },
    { id: 'C', ra: 180.002, dec: -29.998, f1: 5, f2: 5 },
    { id: 'D', ra: 179.996, dec: -30.004, f1: 1, f2: 1 },
    { id: 'E', ra: 180.0, dec: -30.002, f1: 4, f2: 4 },
];
const COLUMNS = ['ra', 'dec', 'main_id', 'f1', 'f2'];
const kept = (test: (s: (typeof SOURCES)[number]) => boolean) =>
    SOURCES.filter(test).map((s) => s.id);
const BOTH = kept((s) => s.f1 >= 3 && s.f2 >= 3);
const F2_ONLY = kept((s) => s.f2 >= 3);

test.beforeAll(async ({ cartaBackend }) => {
    await expectBackendStoresUserData(cartaBackend.url);
});

test.afterEach(async ({ cartaBackend }, info) => {
    const failures = await saved.deleteAll(cartaBackend);
    if (failures.length)
        await info.attach('cleanup-failures', { body: failures.join('\n') });
    expect(failures, 'the workspaces of the test are deleted').toEqual([]);
});

/** Answers every SIMBAD query, and every mirror test, with the five sources. */
async function routeSimbad(page: Page) {
    const queries: string[] = [];
    await page.route('**/sim-tap/sync?**', async (route) => {
        queries.push(
            new URL(route.request().url()).searchParams.get('query') ?? '',
        );
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'access-control-allow-origin': '*' },
            body: JSON.stringify({
                metadata: [
                    { name: 'ra', datatype: 'DOUBLE', unit: 'deg' },
                    { name: 'dec', datatype: 'DOUBLE', unit: 'deg' },
                    { name: 'main_id', datatype: 'CHAR' },
                    { name: 'f1', datatype: 'DOUBLE' },
                    { name: 'f2', datatype: 'DOUBLE' },
                ],
                data: SOURCES.map((s) => [s.ra, s.dec, s.id, s.f1, s.f2]),
            }),
        });
    });
    return queries;
}

const catalog = (page: Page) => page.locator('.catalog-overlay');
const apply = (page: Page) =>
    catalog(page).getByTestId('catalog-filter-button');

/**
 * The number of rows that the table shows, from its info line, such as "Showing 1 to 2 of top 2
 * entries. Total 5 entries".
 */
async function shownCount(page: Page) {
    const info = await catalog(page)
        .getByTestId('catalog-table-filtering-info')
        .innerText();
    return Number(info.match(/Showing \d+ to (\d+)/)?.[1] ?? NaN);
}

/** The IDs of the rows that the table shows, in order. The ID is in the main_id column. */
async function shownIds(page: Page) {
    const count = await shownCount(page);
    const column = (await displayedColumns(page)).indexOf('main_id');
    const ids: string[] = [];
    for (let row = 0; row < count; row++)
        ids.push(
            await catalog(page)
                .getByTestId(`filterable-table-${row}-${column}`)
                .innerText(),
        );
    return ids;
}

/** The columns that the table shows, in order. */
const displayedColumns = (page: Page) =>
    page.evaluate(() => {
        const catalog = [
            ...(window as any).app.catalogStore.catalogProfileStores.values(),
        ][0];
        return catalog.displayedColumnHeaders.map((h: any) => h.name);
    });

/** The state of the catalog: what the table shows, and what the store applied. */
const catalogState = (page: Page) =>
    page.evaluate(() => {
        const catalog = [
            ...(window as any).app.catalogStore.catalogProfileStores.values(),
        ][0];
        return {
            columns: catalog.displayedColumnHeaders.map((h: any) => h.name),
            selected: [...catalog.selectedPointIndices],
        };
    });

async function setFilter(page: Page, column: string, filter: string) {
    const index = (await displayedColumns(page)).indexOf(column);
    await catalog(page)
        .getByTestId(`filterable-table-filter-input-${index}`)
        .first()
        .fill(filter);
}

async function setShown(page: Page, column: string, isShown: boolean) {
    const toggle = catalog(page).getByTestId(
        `catalog-header-table-switch-${COLUMNS.indexOf(column)}`,
    );
    if ((await toggle.isChecked()) !== isShown)
        await toggle.click({ force: true });
    await expect(toggle).toBeChecked({ checked: isShown });
}

/** Opens the catalog image and queries SIMBAD through the Online Data Query dialog. */
async function queryCatalog(page: Page) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    const fileBrowser = page.getByTestId('file-browser-dialog');
    await fileBrowser.locator('.edit-path-button').click();
    const directory = fileBrowser.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(`${fixtureBrowserPath}/catalogs`);
    await directory.press('Enter');
    await carta.loadImage('catalog-image.fits');
    await carta.selectMenuItem('View', 'Online Data Query');
    const dialog = page.getByRole('dialog', { name: 'Online Data Query' });
    await dialog.getByRole('button', { name: 'Query', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(
        catalog(page).getByTestId('catalog-table-filtering-info'),
    ).toContainText(/total 5 entries/i);
    // CatalogType.SIMBAD is 1. A file catalog is 2.
    expect(
        await page.evaluate(
            () =>
                [
                    ...(
                        window as any
                    ).app.catalogStore.catalogProfileStores.values(),
                ][0].catalogType,
        ),
        'the catalog comes from an online query',
    ).toBe(1);
    // The table shows the first three columns of an online catalog. Show f1 and f2 too.
    expect(await displayedColumns(page)).toEqual(['ra', 'dec', 'main_id']);
    await setShown(page, 'f1', true);
    await setShown(page, 'f2', true);
    await expect
        .poll(() => displayedColumns(page))
        .toEqual(['ra', 'dec', 'main_id', 'f1', 'f2']);
}

async function attachJson(info: TestInfo, name: string, body: unknown) {
    await info.attach(name, {
        body: JSON.stringify(body, null, 2),
        contentType: 'application/json',
    });
}

const filteredInfo = (page: Page, count: number) =>
    expect.poll(() => shownCount(page)).toBe(count);

test.describe('Workspace online catalog', () => {
    test.setTimeout(120_000);

    test('W7d | Hiding a filtered column of a SIMBAD catalog drops its filter, in the session, in the saved workspace and after a restore', async ({
        page,
        cartaBackend,
    }, info) => {
        const queries = await routeSimbad(page);
        await queryCatalog(page);
        await setFilter(page, 'f1', '>=3');
        await setFilter(page, 'f2', '>=3');
        await apply(page).click();
        await filteredInfo(page, BOTH.length);
        expect(await shownIds(page), 'the rows of both filters').toEqual(BOTH);

        // Hiding a column without a filter changes nothing.
        await setShown(page, 'dec', false);
        await filteredInfo(page, BOTH.length);
        expect(await shownIds(page), 'the rows after dec is hidden').toEqual(
            BOTH,
        );
        await setShown(page, 'dec', true);

        // Hiding f1 drops its filter, without Apply filter.
        await setShown(page, 'f1', false);
        const hidden = {
            state: await catalogState(page),
            info: await catalog(page)
                .getByTestId('catalog-table-filtering-info')
                .innerText(),
        };
        await info.attach('after-hide.png', {
            body: await catalog(page).screenshot(),
            contentType: 'image/png',
        });
        await expect.soft
            .poll(() => shownCount(page), {
                message: 'the number of rows after f1 is hidden',
            })
            .toBe(F2_ONLY.length);
        const afterHide = await shownIds(page);
        expect.soft(afterHide, 'the rows after f1 is hidden').toEqual(F2_ONLY);

        const name = saved.newName();
        const { workspace } = await saveToBackend(
            page,
            name,
            cartaBackend.home,
        );
        const stored = workspace.catalogs?.[0];
        await attachJson(info, 'saved', {
            hidden,
            afterHide,
            catalog: stored,
            queries,
        });
        expect(stored?.source?.type, 'the saved catalog').toBe('simbad');

        await newSession(page);
        expect(await openWorkspace(page, name, { fresh: false })).toBe(0);
        await expect(
            catalog(page).getByTestId('catalog-table-filtering-info'),
        ).toContainText(/total 5 entries/i);
        await info.attach('after-restore.png', {
            body: await catalog(page).screenshot(),
            contentType: 'image/png',
        });
        const restored = {
            state: await catalogState(page),
            info: await catalog(page)
                .getByTestId('catalog-table-filtering-info')
                .innerText(),
            ids: await shownIds(page),
        };
        await attachJson(info, 'restored', restored);
        expect(restored.state.columns, 'the columns after the restore').toEqual(
            ['ra', 'dec', 'main_id', 'f2'],
        );
        expect(restored.ids, 'the rows after the restore').toEqual(F2_ONLY);
    });

    test('W7d | Showing or hiding another column while a filter is typed but not applied (recorded only)', async ({
        page,
    }, info) => {
        await routeSimbad(page);
        await queryCatalog(page);
        await setFilter(page, 'f1', '>=3');
        const typed = {
            state: await catalogState(page),
            ids: await shownIds(page),
            isApplyEnabled:
                (await apply(page).getAttribute('aria-disabled')) !== 'true',
        };
        await setShown(page, 'f2', false);
        // Record the first settled state: the filter info stops changing.
        let previous = '';
        await expect
            .poll(async () => {
                const text = await catalog(page)
                    .getByTestId('catalog-table-filtering-info')
                    .innerText();
                const isSame = text === previous;
                previous = text;
                return isSame;
            })
            .toBe(true);
        const afterToggle = {
            state: await catalogState(page),
            ids: await shownIds(page),
            isApplyEnabled:
                (await apply(page).getAttribute('aria-disabled')) !== 'true',
            overlayCount: await page.evaluate(
                () =>
                    (window as any).app.catalogStore.imageAssociatedCatalogId
                        ?.size,
            ),
        };
        await info.attach('after-toggle.png', {
            body: await catalog(page).screenshot(),
            contentType: 'image/png',
        });
        await attachJson(info, 'observation', { typed, afterToggle });
    });
});
