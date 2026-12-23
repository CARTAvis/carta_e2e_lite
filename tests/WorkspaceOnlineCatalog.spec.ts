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

/**
 * Whether the image overlay of the catalog is drawn, and how many points it draws. In these tests
 * the overlay of the queried catalog is not drawn, on FE 7e5155923e as on 7113ad3db8, so it is only
 * recorded. The unit tests of CatalogStore check that a column change clears or keeps it.
 */
const overlayState = (page: Page) =>
    page.evaluate(() => {
        const store = (window as any).app.catalogStore;
        const fileId = [...store.catalogProfileStores.keys()][0];
        return {
            isDrawn:
                store.catalogDisplayStores.get(fileId)
                    ?.hasPlottedImageOverlay ?? false,
            count: store.catalogCounts.get(fileId) ?? 0,
        };
    });

/** Selects a source of the catalog, by its ID. */
async function select(page: Page, id: string) {
    await page.evaluate(
        (index) => {
            const catalog = [
                ...(
                    window as any
                ).app.catalogStore.catalogProfileStores.values(),
            ][0];
            catalog.setSelectedPointIndices([index], false);
        },
        SOURCES.findIndex((s) => s.id === id),
    );
    await expect
        .poll(async () => (await catalogState(page)).selected)
        .toEqual([SOURCES.findIndex((s) => s.id === id)]);
}

/** Waits until the filter info of the table stops changing. */
async function settled(page: Page) {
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
}

/** What the table shows and selects, the typed filter of f1, and whether Apply can be clicked. */
async function snapshot(page: Page) {
    const state = await catalogState(page);
    const f1 = (await displayedColumns(page)).indexOf('f1');
    return {
        columns: state.columns,
        ids: await shownIds(page),
        selected: state.selected,
        f1Filter: await catalog(page)
            .getByTestId(`filterable-table-filter-input-${f1}`)
            .first()
            .inputValue(),
        isApplyEnabled:
            (await apply(page).getAttribute('aria-disabled')) !== 'true',
    };
}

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

    // Review F2: a column that is shown or hidden filters the rows with the applied filters only.
    // A filter that is typed but not applied changes nothing until Apply.

    test('W7d | Showing a column while a filter is typed but not applied keeps the rows, the selection and the typed filter', async ({
        page,
    }, info) => {
        await routeSimbad(page);
        await queryCatalog(page);
        await setShown(page, 'f2', false);
        await setFilter(page, 'f1', '>=3');
        await select(page, 'C');
        const before = await snapshot(page);
        await attachJson(info, 'before', {
            ...before,
            overlay: await overlayState(page),
        });
        expect(before.ids, 'no filter is applied yet').toEqual([
            'A',
            'B',
            'C',
            'D',
            'E',
        ]);

        await setShown(page, 'f2', true);
        await settled(page);

        const after = await snapshot(page);
        await attachJson(info, 'after', {
            ...after,
            overlay: await overlayState(page),
        });
        expect(after.columns).toEqual(['ra', 'dec', 'main_id', 'f1', 'f2']);
        expect({ ...after, columns: before.columns }).toEqual(before);
    });

    test('W7d | Hiding a column with an applied filter drops only that filter while another filter is typed, and showing it again brings it back', async ({
        page,
    }, info) => {
        await routeSimbad(page);
        await queryCatalog(page);
        await setFilter(page, 'f2', '>=3');
        await apply(page).click();
        await filteredInfo(page, 3);
        await select(page, 'C');
        await setFilter(page, 'f1', '>=3');
        const before = await snapshot(page);
        await attachJson(info, 'before', before);
        expect(before.ids, 'f2 >= 3 is applied').toEqual(
            kept((s) => s.f2 >= 3),
        );

        await setShown(page, 'f2', false);
        await settled(page);
        const hidden = await snapshot(page);
        await attachJson(info, 'hidden', hidden);
        // The applied filter of f2 is dropped, and the typed filter of f1 is not applied.
        expect(hidden.ids).toEqual(['A', 'B', 'C', 'D', 'E']);
        expect(hidden.selected, 'the selection is cleared').toEqual([]);
        expect(hidden.f1Filter, 'the typed filter is kept').toBe('>=3');
        expect(hidden.isApplyEnabled, 'Apply can still be clicked').toBe(true);
        await attachJson(info, 'overlay', await overlayState(page));

        await setShown(page, 'f2', true);
        await settled(page);
        const shown = await snapshot(page);
        await attachJson(info, 'shown', shown);
        expect(shown.ids, 'the applied filter of f2 is used again').toEqual(
            kept((s) => s.f2 >= 3),
        );
        expect(shown.f1Filter).toBe('>=3');
        expect(shown.isApplyEnabled).toBe(true);
    });
});
