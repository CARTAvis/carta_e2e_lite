import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '../fixtures';
import {
    fixtureBrowserPath,
    fixtureFolder,
    getFrames,
    pixel,
    renderedPixelRgb,
    LayoutName,
    PlaywrightDevPage,
} from '../utilities';

for (const [database, cancel] of [
    ['SIMBAD', false],
    ['VizieR', false],
    ['SIMBAD', true],
] as const) {
    const title = cancel
        ? 'SIMBAD ignores a late response after cancellation and plots only the retry'
        : `${database} online catalog query recovers from a failed mirror and plots sources`;
    test(title, async ({ page }, testInfo) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();

        const fileBrowser = page.getByTestId('file-browser-dialog');
        await fileBrowser.locator('.edit-path-button').click();
        const directory = fileBrowser.getByPlaceholder(
            'Input directory path with respect to the top level folder',
        );
        await directory.fill(
            process.env.CATALOG_IMAGE_DIRECTORY ??
                `${fixtureBrowserPath}/catalogs`,
        );
        await directory.press('Enter');
        await carta.loadImage('catalog-image.fits');
        await carta.applyLayout(LayoutName.Default);
        await expect(
            page.getByTestId('spatial-profiler-0-content'),
        ).toBeVisible();

        const votable = `<?xml version="1.0"?>
        <VOTABLE><RESOURCE><TABLE name="e2e/sources">
        <DESCRIPTION>E2E sources</DESCRIPTION>
        <FIELD name="ra" datatype="double" unit="deg"/>
        <FIELD name="dec" datatype="double" unit="deg"/>
        <FIELD name="main_id" datatype="char" arraysize="*"/>
        <DATA><TABLEDATA>
        <TR><TD>180.004</TD><TD>-30.003</TD><TD>Alpha</TD></TR>
        <TR><TD>179.999</TD><TD>-30</TD><TD>Beta</TD></TR>
        </TABLEDATA></DATA></TABLE></RESOURCE></VOTABLE>`;
        let release: (() => Promise<void>) | undefined;
        let discoveries = 0;
        let requests = 0;
        await page.route('**/viz-bin/votable?**', async (route) => {
            const params = new URL(route.request().url()).searchParams;
            expect(params.get('-c.eq')).toBe('J2000');
            if (!params.has('-source')) {
                discoveries++;
                expect(params.get('-words')).toBe('E2E sources');
                await route.fulfill({
                    contentType: 'application/xml',
                    body: votable,
                });
            } else {
                requests++;
                expect(params.get('-source')).toBe('e2e/sources,');
                expect(params.get('-out.max')).toBe('2');
                await route.fulfill({
                    status: requests === 1 ? 503 : 200,
                    contentType: 'application/xml',
                    body: requests === 1 ? 'Mirror unavailable' : votable,
                });
            }
        });
        await page.route('**/sim-tap/sync?**', async (route) => {
            const url = new URL(route.request().url());
            expect(url.searchParams.get('query')).toContain('FROM basic');
            requests++;
            if (cancel && requests === 1) {
                release = () =>
                    route.fulfill({
                        headers: { 'access-control-allow-origin': '*' },
                        json: {
                            metadata: [
                                { name: 'ra', datatype: 'DOUBLE', unit: 'deg' },
                                {
                                    name: 'dec',
                                    datatype: 'DOUBLE',
                                    unit: 'deg',
                                },
                                { name: 'main_id', datatype: 'CHAR' },
                            ],
                            data: [[180, -30, 'Old source']],
                        },
                    });
            } else if (requests === 1) {
                await route.fulfill({
                    status: 503,
                    headers: { 'access-control-allow-origin': '*' },
                    body: 'Mirror unavailable',
                });
            } else {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    headers: { 'access-control-allow-origin': '*' },
                    body: JSON.stringify({
                        metadata: [
                            { name: 'ra', datatype: 'DOUBLE', unit: 'deg' },
                            { name: 'dec', datatype: 'DOUBLE', unit: 'deg' },
                            { name: 'main_id', datatype: 'CHAR' },
                        ],
                        data: [
                            [180.004, -30.003, 'Alpha'],
                            [179.999, -30, 'Beta'],
                        ],
                    }),
                });
            }
        });

        await carta.selectMenuItem('View', 'Online Data Query');
        const dialog = page.getByRole('dialog', { name: 'Online Data Query' });
        const query = dialog.getByRole('button', {
            name: 'Query',
            exact: true,
        });
        if (database === 'VizieR') {
            await dialog
                .getByTestId('catalog-query-database-select-button')
                .click();
            await page
                .getByRole('menuitem', { name: 'VizieR', exact: true })
                .click();
            await dialog
                .getByTestId('catalog-query-keyword-input')
                .fill('E2E sources');
            await dialog
                .getByTestId('catalog-query-max-objects-input')
                .fill('2');
            await dialog
                .getByTestId('catalog-query-max-objects-input')
                .press('Tab');
            await query.click();
            await expect(
                dialog.getByTestId('catalog-query-info'),
            ).toContainText('1');
            await expect(page.locator('.catalog-overlay')).toHaveCount(0);
            const selection = dialog.getByPlaceholder(
                'Please select catalog tables',
            );
            await selection.click();
            await page.getByRole('menuitem', { name: /E2E sources/ }).click();
            await dialog.getByTestId('catalog-query-keyword-input').click();
            await dialog
                .getByTestId('catalog-query-clear-vizier-selection-button')
                .click();
            await expect(
                dialog.getByTestId('catalog-query-load-selected-button'),
            ).toHaveCount(0);
            await selection.click();
            await page.getByRole('menuitem', { name: /E2E sources/ }).click();
            await dialog.getByTestId('catalog-query-keyword-input').click();
            expect(discoveries).toBe(1);
        }
        const submit =
            database === 'VizieR'
                ? dialog.getByTestId('catalog-query-load-selected-button')
                : query;
        await expect(submit).toBeEnabled();
        await submit.click();
        if (cancel) {
            await expect.poll(() => !!release).toBe(true);
            await dialog.getByTestId('catalog-query-cancel-button').click();
        } else
            await expect(
                page.getByText(
                    /(?:Request to mirror .* failed|Request failed with status code 503)/,
                ),
            ).toBeVisible();
        await expect(dialog).toBeVisible();
        await expect(query).toBeEnabled();
        await expect(page.locator('.catalog-overlay')).toHaveCount(0);

        await submit.click();
        await expect(dialog).toBeHidden();
        expect(requests).toBe(2);

        const catalog = page.locator('.catalog-overlay');
        await expect(
            catalog.getByTestId('catalog-table-filtering-info'),
        ).toContainText('total 2 entries');
        await expect(catalog.getByTestId('filterable-table-0-2')).toHaveText(
            'Alpha',
        );
        await expect(
            catalog.getByTestId('catalog-rendering-column-x-dropdown'),
        ).toContainText('ra');
        await expect(
            catalog.getByTestId('catalog-rendering-column-y-dropdown'),
        ).toContainText('dec');
        await catalog.getByTestId('catalog-plot-button').click();
        if (cancel) {
            const ids = () =>
                page.evaluate(() =>
                    Array.from(
                        (window as any).app.catalogStore.activeCatalogFiles,
                    ),
                );
            const current = await ids();
            expect(current).toHaveLength(1);
            await release!();
            await page.getByTestId('viewer-div').screenshot();
            expect(await ids()).toEqual(current);
            await expect(
                catalog.getByTestId('catalog-table-filtering-info'),
            ).toContainText('total 2 entries');
            await expect(
                catalog.getByTestId('filterable-table-0-2'),
            ).toHaveText('Alpha');
            await expect(
                catalog.getByTestId('filterable-table-1-2'),
            ).toHaveText('Beta');
        }
        // Independent SIN projection from the fixture's reference pixel and WCS.
        const radians = Math.PI / 180;
        const expected = [
            [180.004, -30.003],
            [179.999, -30],
        ].map(([ra, dec]) => {
            const delta = (ra - 180) * radians;
            const latitude = dec * radians;
            const reference = -30 * radians;
            return {
                x: 7 - (Math.cos(latitude) * Math.sin(delta)) / radians / 0.001,
                y:
                    7 +
                    (Math.sin(latitude) * Math.cos(reference) -
                        Math.cos(latitude) *
                            Math.sin(reference) *
                            Math.cos(delta)) /
                        radians /
                        0.001,
            };
        });
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const store = (window as any).app.catalogStore;
                    const points = store.catalogGLData.get(
                        store.activeCatalogFiles.at(-1),
                    );
                    return points
                        ? Array.from(points.x as Float32Array, (x, index) => ({
                              x,
                              y: points.y[index],
                          }))
                        : [];
                }),
            )
            // VizieR uses FK5 J2000; the image uses ICRS. Allow 0.05 pixel
            // for the reference-frame bias (about 0.008 pixel in this fixture).
            .toEqual(
                expected.map((point) => ({
                    x: expect.closeTo(point.x, database === 'VizieR' ? 1 : 3),
                    y: expect.closeTo(point.y, database === 'VizieR' ? 1 : 3),
                })),
            );
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const canvas =
                        document.querySelector<HTMLCanvasElement>(
                            '#catalog-canvas',
                        );
                    if (!canvas?.width || !canvas.height) return 0;
                    const copy = document.createElement('canvas');
                    copy.width = canvas.width;
                    copy.height = canvas.height;
                    const context = copy.getContext('2d')!;
                    context.drawImage(canvas, 0, 0);
                    const rgba = context.getImageData(
                        0,
                        0,
                        copy.width,
                        copy.height,
                    ).data;
                    let count = 0;
                    for (let i = 0; i < rgba.length; i += 4) {
                        if (
                            rgba[i] === 0 &&
                            rgba[i + 1] === 163 &&
                            rgba[i + 2] === 150 &&
                            rgba[i + 3] > 0
                        )
                            count++;
                    }
                    return count;
                }),
            )
            .toBeGreaterThan(0);
        await testInfo.attach('online-catalog-sources.png', {
            body: await page.getByTestId('viewer-div').screenshot(),
            contentType: 'image/png',
        });
        await expect(page.locator('#raster-canvas').first()).toBeVisible();
        await expect(page.getByTestId('x-profiler-info')).toBeVisible();
        await expect(
            page
                .locator('.spatial-profiler-widget .profile-plot canvas')
                .first(),
        ).toBeVisible();
    });
}

test('Search radius sends the same SIMBAD circle before and after switching to a larger unit', async ({
    page,
}, testInfo) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    const fileBrowser = page.getByTestId('file-browser-dialog');
    await fileBrowser.locator('.edit-path-button').click();
    const directory = fileBrowser.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(
        process.env.CATALOG_IMAGE_DIRECTORY ?? `${fixtureBrowserPath}/catalogs`,
    );
    await directory.press('Enter');
    await carta.loadImage('catalog-image.fits');

    const sent: string[] = [];
    await page.route('**/sim-tap/sync?**', async (route) => {
        const query =
            new URL(route.request().url()).searchParams.get('query') ?? '';
        // Mirror checks also ask for a row; only the queries carry a circle.
        if (query.includes('CIRCLE')) sent.push(query);
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'access-control-allow-origin': '*' },
            body: JSON.stringify({
                metadata: [
                    { name: 'ra', datatype: 'DOUBLE', unit: 'deg' },
                    { name: 'dec', datatype: 'DOUBLE', unit: 'deg' },
                    { name: 'main_id', datatype: 'CHAR' },
                ],
                data: [[180.004, -30.003, 'Alpha']],
            }),
        });
    });

    await carta.selectMenuItem('View', 'Online Data Query');
    const dialog = page.getByRole('dialog', { name: 'Online Data Query' });
    const units = dialog.getByTestId('catalog-query-radius-units-button');
    const radius = dialog.getByTestId('catalog-query-search-radius-input');
    // Wait for each unit menu to close, so the next one opens on a settled dialog.
    const chooseUnit = async (unit: string) => {
        await units.click();
        const item = page.getByRole('menuitem', { name: unit, exact: true });
        await item.click();
        await expect(item).toBeHidden();
        await expect(units).toHaveText(unit);
    };
    await chooseUnit('arcsec');
    await radius.fill('363.069');
    await radius.press('Enter');
    await expect(radius).toHaveValue('363.069');
    await dialog.getByRole('button', { name: 'Query', exact: true }).click();
    await expect(dialog).toBeHidden();

    await carta.selectMenuItem('View', 'Online Data Query');
    await expect(radius).toHaveValue('363.069');
    // 363.069 / 3600 = 0.10085250, which rounds to 0.100853; multiplying by 1/3600 gave 0.100852.
    await chooseUnit('deg');
    await expect(radius).toHaveValue('0.100853');

    await dialog.getByRole('button', { name: 'Query', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(sent).toHaveLength(2);
    for (const query of sent)
        expect(query).toMatch(/CIRCLE\('ICRS',[^)]*,0\.100853\)/);
    await testInfo.attach('online-query-radius.png', {
        body: await page.getByTestId('viewer-div').screenshot(),
        contentType: 'image/png',
    });
});

test('Filters, sorts, selects and resets an online catalog in memory', async ({
    page,
}, testInfo) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    const fileBrowser = page.getByTestId('file-browser-dialog');
    await fileBrowser.locator('.edit-path-button').click();
    const directory = fileBrowser.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(
        process.env.CATALOG_IMAGE_DIRECTORY ?? `${fixtureBrowserPath}/catalogs`,
    );
    await directory.press('Enter');
    await carta.loadImage('catalog-image.fits');
    await page.route('**/sim-tap/sync?**', (route) =>
        route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'access-control-allow-origin': '*' },
            body: JSON.stringify({
                metadata: [
                    { name: 'ra', datatype: 'DOUBLE', unit: 'deg' },
                    { name: 'dec', datatype: 'DOUBLE', unit: 'deg' },
                    { name: 'main_id', datatype: 'CHAR' },
                ],
                data: [
                    [180.004, -30.003, 'A'],
                    [179.999, -30, 'B'],
                    [180.002, -29.998, 'C'],
                    [179.997, -30.002, 'D'],
                ],
            }),
        }),
    );
    await carta.selectMenuItem('View', 'Online Data Query');
    const dialog = page.getByRole('dialog', { name: 'Online Data Query' });
    await dialog.getByRole('button', { name: 'Query', exact: true }).click();
    await expect(dialog).toBeHidden();

    const catalog = page.locator('.catalog-overlay');
    const info = catalog.getByTestId('catalog-table-filtering-info');
    // The main_id cells top to bottom. A cell's test ID names its data row, not the row it shows in.
    const shownCells = async () => {
        const cells = await catalog
            .locator('[data-testid^="filterable-table-"][data-testid$="-2"]')
            .evaluateAll((elements) =>
                elements
                    .filter((element) =>
                        /^filterable-table-\d+-2$/.test(
                            element.getAttribute('data-testid') ?? '',
                        ),
                    )
                    .map((element) => ({
                        id: element.getAttribute('data-testid')!,
                        top: element.getBoundingClientRect().top,
                        text: element.textContent ?? '',
                    })),
            );
        return cells.sort((a, b) => a.top - b.top);
    };
    const names = async (count: number) =>
        (await shownCells()).slice(0, count).map((cell) => cell.text);
    // The selected table rows, and the rows of the query they show.
    const selected = () =>
        page.evaluate(() => {
            const store = (window as any).app.catalogStore;
            const profile = store.catalogProfileStores.get(
                store.activeCatalogFiles[0],
            );
            const rows = Array.from(profile.selectedPointIndices) as number[];
            const source = profile.rows ?? profile;
            return { rows, queryRows: source.getSortedIndices(rows) };
        });
    await expect(info).toContainText('total 4 entries');
    expect(await names(4)).toEqual(['A', 'B', 'C', 'D']);

    await catalog
        .getByTestId('filterable-table-filter-input-0')
        .first()
        .fill('>=179.998');
    await catalog.getByTestId('catalog-filter-button').click();
    // An online catalog counts the rows a filter keeps as its top rows, as before the Row Source.
    await expect(info).toContainText('of top 3 entries. Total 4 entries');
    await expect.poll(() => names(3)).toEqual(['A', 'B', 'C']);

    const header = catalog.getByTestId('filterable-table-header-0').last();
    await header.click();
    await expect.poll(() => names(3)).toEqual(['B', 'C', 'A']);
    await expect(info).toContainText('of top 3 entries. Total 4 entries');
    // The first shown row is B, the second row of the query.
    await catalog.getByTestId((await shownCells())[0].id).click();
    await expect.poll(selected).toEqual({ rows: [0], queryRows: [1] });
    await catalog.getByTestId('catalog-plot-button').click();
    await expect
        .poll(() =>
            page.evaluate(() => {
                const store = (window as any).app.catalogStore;
                // The overlay draws as many sources as it counts; its buffers keep the catalog's size.
                return store.catalogCounts.get(store.activeCatalogFiles[0]);
            }),
        )
        .toBe(3);
    await header.click();
    await expect.poll(() => names(3)).toEqual(['A', 'C', 'B']);

    await catalog.getByTestId('catalog-reset-button').click();
    await expect(info).toContainText('total 4 entries');
    await expect.poll(() => names(4)).toEqual(['A', 'B', 'C', 'D']);
    await testInfo.attach('online-catalog-table.png', {
        body: await catalog.screenshot(),
        contentType: 'image/png',
    });
});

test('Draws only the online sources a filter keeps when they are not adjacent rows', async ({
    page,
}, testInfo) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    const fileBrowser = page.getByTestId('file-browser-dialog');
    await fileBrowser.locator('.edit-path-button').click();
    const directory = fileBrowser.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(
        process.env.CATALOG_IMAGE_DIRECTORY ?? `${fixtureBrowserPath}/catalogs`,
    );
    await directory.press('Enter');
    await carta.loadImage('catalog-image.fits');
    const rows: [number, number, string][] = [
        [180.004, -30.003, 'A'],
        [179.999, -30, 'B'],
        [180.002, -29.998, 'C'],
        [179.997, -30.002, 'D'],
    ];
    await page.route('**/sim-tap/sync?**', (route) =>
        route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'access-control-allow-origin': '*' },
            body: JSON.stringify({
                metadata: [
                    { name: 'ra', datatype: 'DOUBLE', unit: 'deg' },
                    { name: 'dec', datatype: 'DOUBLE', unit: 'deg' },
                    { name: 'main_id', datatype: 'CHAR' },
                ],
                data: rows,
            }),
        }),
    );
    await carta.selectMenuItem('View', 'Online Data Query');
    const dialog = page.getByRole('dialog', { name: 'Online Data Query' });
    await dialog.getByRole('button', { name: 'Query', exact: true }).click();
    await expect(dialog).toBeHidden();
    const catalog = page.locator('.catalog-overlay');

    // Keep A and C, the first and third rows, and drop B between them.
    await catalog
        .getByTestId('filterable-table-filter-input-0')
        .first()
        .fill('>=180');
    await catalog.getByTestId('catalog-filter-button').click();
    await expect(
        catalog.getByTestId('catalog-table-filtering-info'),
    ).toContainText('of top 2 entries. Total 4 entries');
    await catalog.getByTestId('catalog-plot-button').click();

    // Independent SIN projection from the fixture's reference pixel and WCS.
    const radians = Math.PI / 180;
    const project = ([ra, dec]: [number, number, string]) => {
        const delta = (ra - 180) * radians;
        const latitude = dec * radians;
        const reference = -30 * radians;
        return {
            x: expect.closeTo(
                7 - (Math.cos(latitude) * Math.sin(delta)) / radians / 0.001,
                3,
            ),
            y: expect.closeTo(
                7 +
                    (Math.sin(latitude) * Math.cos(reference) -
                        Math.cos(latitude) *
                            Math.sin(reference) *
                            Math.cos(delta)) /
                        radians /
                        0.001,
                3,
            ),
        };
    };
    const drawn = () =>
        page.evaluate(() => {
            const store = (window as any).app.catalogStore;
            const id = store.activeCatalogFiles[0];
            const points = store.catalogGLData.get(id);
            const count = store.catalogCounts.get(id) ?? 0;
            return Array.from({ length: count }, (_, i) => ({
                x: points.x[i],
                y: points.y[i],
            }));
        });
    await expect.poll(drawn).toEqual([project(rows[0]), project(rows[2])]);

    // Select C in the table: the viewer centres on the source it marks, C and not the B it skipped.
    const shownC = catalog
        .locator('[data-testid^="filterable-table-"][data-testid$="-2"]')
        .filter({ hasText: /^C$/ });
    await shownC.click();
    await expect
        .poll(() =>
            page.evaluate(() => {
                const center = (window as any).app.activeFrame.center;
                return { x: center.x, y: center.y };
            }),
        )
        .toEqual(project(rows[2]));
    await testInfo.attach('online-catalog-filtered-overlay.png', {
        body: await page.getByTestId('viewer-div').screenshot(),
        contentType: 'image/png',
    });
});

test('Exports an online catalog to a VOTable that opens as the same catalog without a query', async ({
    page,
}, testInfo) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    const fileBrowser = page.locator('.file-browser-dialog');
    const openDirectory = async (directory: string) => {
        await fileBrowser.locator('.edit-path-button').click();
        const input = fileBrowser.getByPlaceholder(
            'Input directory path with respect to the top level folder',
        );
        await input.fill(directory);
        await input.press('Enter');
    };
    await openDirectory(
        process.env.CATALOG_IMAGE_DIRECTORY ?? `${fixtureBrowserPath}/catalogs`,
    );
    await carta.loadImage('catalog-image.fits');

    // B has no nbref, and 40000 does not fit in the Int16 that CARTA labels an INT column as.
    const rows: [number, number, string, number | null][] = [
        [180.004, -30.003, 'A & <A>', 40000],
        [179.999, -30, 'B', null],
        [180.002, -29.998, 'C', 3],
        [179.997, -30.002, 'D', 4],
    ];
    let queries = 0;
    await page.route('**/sim-tap/sync?**', (route) => {
        queries++;
        return route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'access-control-allow-origin': '*' },
            body: JSON.stringify({
                metadata: [
                    {
                        name: 'ra',
                        datatype: 'DOUBLE',
                        unit: 'deg',
                        description: 'Right ascension',
                    },
                    { name: 'dec', datatype: 'DOUBLE', unit: 'deg' },
                    { name: 'main_id', datatype: 'CHAR' },
                    { name: 'nbref', datatype: 'INT' },
                    { name: 'source_id', datatype: 'LONG' },
                ],
                // The largest signed 64-bit integer rounds up to 2^63 in JSON.
                data: rows.map((row) => [
                    ...row,
                    Number('9223372036854775807'),
                ]),
            }),
        });
    });
    await carta.selectMenuItem('View', 'Online Data Query');
    const dialog = page.getByRole('dialog', { name: 'Online Data Query' });
    await dialog.getByRole('button', { name: 'Query', exact: true }).click();
    await expect(dialog).toBeHidden();
    const catalog = page.locator('.catalog-overlay');
    const info = catalog.getByTestId('catalog-table-filtering-info');
    await expect(info).toContainText('total 4 entries');

    const exportButton = catalog.getByTestId('catalog-export-button');
    const exportItem = (rowsToExport: string) =>
        page.getByTestId(`catalog-export-${rowsToExport}-rows`);
    const download = async (rowsToExport: string) => {
        const pending = page.waitForEvent('download');
        await exportItem(rowsToExport).click();
        const file = await pending;
        const text = await readFile((await file.path())!, 'utf8');
        await expect(exportItem(rowsToExport)).toBeHidden();
        return {
            file,
            fields: [...text.matchAll(/<FIELD name="([^"]*)"/g)].map(
                (match) => match[1],
            ),
            ras: [...text.matchAll(/<TR><TD>([^<]*)<\/TD>/g)].map((match) =>
                Number(match[1]),
            ),
        };
    };

    const root = mkdtempSync(
        path.join(path.dirname(fixtureFolder), 'catalog-export-'),
    );
    try {
        // Nothing is filtered or selected yet.
        await exportButton.click();
        await expect(exportItem('filtered')).toHaveAttribute(
            'aria-disabled',
            'true',
        );
        await expect(exportItem('selected')).toHaveAttribute(
            'aria-disabled',
            'true',
        );
        const all = await download('all');
        expect(all.file.suggestedFilename()).toMatch(
            /^SIMBAD_ICRS_.*-catalog-[\d-]+\.vot$/,
        );
        // RA_HMS and DEC_DMS are the columns that CARTA adds to a SIMBAD catalog.
        expect(all.fields).toEqual([
            'ra',
            'dec',
            'main_id',
            'nbref',
            'source_id',
            'RA_HMS',
            'DEC_DMS',
        ]);
        const xml = await readFile((await all.file.path())!, 'utf8');
        expect(xml).toContain('<FIELD name="source_id" datatype="char"');
        expect(xml).toContain('<TD>9223372036854775808</TD>');
        expect(all.ras).toEqual(rows.map((row) => row[0]));
        await all.file.saveAs(path.join(root, 'exported.vot'));

        await catalog
            .getByTestId('filterable-table-filter-input-0')
            .first()
            .fill('>=180');
        await catalog.getByTestId('catalog-filter-button').click();
        await expect(info).toContainText('of top 2 entries. Total 4 entries');
        await exportButton.click();
        await page.getByTestId('catalog-export-displayed-columns').click();
        const filtered = await download('filtered');
        expect(filtered.fields).toEqual(['ra', 'dec', 'main_id']);
        expect(filtered.ras).toEqual([180.004, 180.002]);

        await catalog
            .locator('[data-testid^="filterable-table-"][data-testid$="-2"]')
            .filter({ hasText: /^C$/ })
            .click();
        await exportButton.click();
        expect((await download('selected')).ras).toEqual([180.002]);

        // Open the export through the backend, with the online catalog gone.
        await catalog.getByTestId('catalog-close-button').click();
        await expect(info).toHaveCount(0);
        const queriesBefore = queries;
        await carta.selectMenuItem('File', 'Import Catalog');
        await openDirectory(
            `${path.posix.dirname(fixtureBrowserPath)}/${path.basename(root)}`,
        );
        await fileBrowser.getByText('exported.vot', { exact: true }).click();
        await fileBrowser
            .getByRole('button', { name: 'Load catalog', exact: true })
            .click();
        await expect(info).toContainText('total 4 entries');
        await expect(exportButton).toHaveAttribute('aria-disabled', 'true');
        // The table shows only the first columns, so ask for the rest.
        await page.evaluate(() => {
            const store = (window as any).app.catalogStore;
            const id = store.activeCatalogFiles[0];
            for (const name of ['main_id', 'nbref', 'source_id'])
                store.getCatalogDisplayStore(id).setColumnDisplayed(name, true);
        });
        const imported = () =>
            page.evaluate(() => {
                const store = (window as any).app.catalogStore;
                const profile = store.catalogProfileStores.get(
                    store.activeCatalogFiles[0],
                );
                const column = (name: string) => {
                    const header = profile.getColumnHeader(name);
                    return {
                        units: header.units,
                        description: header.description,
                        data: Array.from(
                            profile.rows.data.get(header.columnIndex)?.data ??
                                [],
                            (value) =>
                                Number.isNaN(value) ? 'missing' : value,
                        ),
                    };
                };
                return {
                    system: profile.catalogCoordinateSystem.system,
                    ra: column('ra'),
                    dec: column('dec').data,
                    main_id: column('main_id').data,
                    nbref: column('nbref').data,
                    source_id: column('source_id').data,
                };
            });
        await expect.poll(imported).toEqual({
            system: 'ICRS',
            ra: {
                units: 'deg',
                description: 'Right ascension',
                data: rows.map((row) => row[0]),
            },
            dec: rows.map((row) => row[1]),
            main_id: rows.map((row) => row[2]),
            nbref: rows.map((row) => row[3] ?? 'missing'),
            source_id: rows.map(() => '9223372036854775808'),
        });

        await expect(
            catalog.getByTestId('catalog-rendering-column-x-dropdown'),
        ).toContainText('ra');
        await expect(
            catalog.getByTestId('catalog-rendering-column-y-dropdown'),
        ).toContainText('dec');
        await catalog.getByTestId('catalog-plot-button').click();
        // Independent SIN projection from the fixture's reference pixel and WCS.
        const radians = Math.PI / 180;
        const reference = -30 * radians;
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const store = (window as any).app.catalogStore;
                    const id = store.activeCatalogFiles[0];
                    const points = store.catalogGLData.get(id);
                    return Array.from(
                        { length: store.catalogCounts.get(id) ?? 0 },
                        (_, i) => ({ x: points.x[i], y: points.y[i] }),
                    );
                }),
            )
            .toEqual(
                rows.map(([ra, dec]) => {
                    const delta = (ra - 180) * radians;
                    const latitude = dec * radians;
                    const y =
                        Math.sin(latitude) * Math.cos(reference) -
                        Math.cos(latitude) *
                            Math.sin(reference) *
                            Math.cos(delta);
                    const x = Math.cos(latitude) * Math.sin(delta);
                    return {
                        x: expect.closeTo(7 - x / radians / 0.001, 3),
                        y: expect.closeTo(7 + y / radians / 0.001, 3),
                    };
                }),
            );
        expect(queries).toBe(queriesBefore);
        await testInfo.attach('exported-catalog-reopened.png', {
            body: await page.screenshot(),
            contentType: 'image/png',
        });
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

for (const mode of ['object', 'center'] as const) {
    test(`HiPS query by ${mode} retries a failed download and renders the image`, async ({
        page,
    }, testInfo) => {
        await page.route('**/MocServer/query?**', (route) =>
            route.fulfill({
                contentType: 'application/json',
                body: JSON.stringify(['E2E/HiPS']),
            }),
        );
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.applyLayout(LayoutName.Default);
        const original = await getFrames(page);
        // Mock only the remote download boundary. The success response opens a
        // real 16x16 FITS ramp through the backend and uses CARTA's addFrame path.
        await page.evaluate((directory) => {
            const backend = (window as any).app.backendService;
            (window as any).hipsRequests = [];
            backend.requestRemoteFile = async (request: any) => {
                const requests = (window as any).hipsRequests;
                requests.push({ ...request });
                if (requests.length === 1) {
                    return {
                        success: false,
                        message: 'Injected HiPS download failure',
                    };
                }
                const openFileAck = await backend.loadFile(
                    directory,
                    'hips-image.fits',
                    '',
                    request.fileId,
                    false,
                );
                return { success: true, openFileAck };
            };
        }, fixtureBrowserPath);

        await carta.selectMenuItem('View', 'Online Data Query');
        const dialog = page.getByRole('dialog', { name: 'Online Data Query' });
        await dialog.getByRole('tab', { name: 'HiPS Survey' }).click();
        const panel = dialog.locator('.hips-query-panel');
        const field = (label: string) =>
            panel
                .locator('.bp6-form-group')
                .filter({
                    has: page.locator('.bp6-label', {
                        hasText: new RegExp(`^${label}`),
                    }),
                })
                .locator('input');
        const query = panel.getByRole('button', { name: 'Query', exact: true });
        const survey = panel.locator('.survey-input input');
        await expect(query).toBeDisabled();
        await survey.fill('E2E');
        await page
            .getByRole('option', { name: /E2E\/HiPS/ })
            .first()
            .click();
        await field('Object').fill('M 31');
        await panel.getByPlaceholder('Width').fill('16');
        await panel.getByPlaceholder('Height').fill('16');
        await field('Field of view').fill('0.016');
        await panel
            .getByRole('radio', { name: 'Galactic', exact: true })
            .locator('..')
            .click();
        await panel.locator('select').selectOption('SIN');
        await field('Rotation angle').fill('45');
        await panel.getByRole('button', { name: 'Clear', exact: true }).click();
        await expect(survey).toHaveValue('');
        await expect(field('Object')).toHaveValue('');
        await expect(panel.getByPlaceholder('Width')).toHaveValue('');
        await expect(panel.getByPlaceholder('Height')).toHaveValue('');
        await expect(field('Field of view')).toHaveValue('');
        await expect(
            panel.getByRole('radio', { name: 'ICRS', exact: true }),
        ).toBeChecked();
        await expect(panel.locator('select')).toHaveValue('TAN');
        await expect(field('Rotation angle')).toHaveValue('0');
        await expect(query).toBeDisabled();
        await survey.fill('E2E/HiPS');
        await page
            .getByRole('option', { name: /E2E\/HiPS/ })
            .first()
            .click();
        if (mode === 'object') {
            await field('Object').fill('M 31');
        } else {
            await panel
                .getByRole('radio', { name: 'Query by center' })
                .locator('..')
                .click();
            await panel.getByPlaceholder('X WCS coordinate').fill('180');
            await panel.getByPlaceholder('Y WCS coordinate').fill('-30');
        }
        await panel.getByPlaceholder('Width').fill('16');
        await panel.getByPlaceholder('Height').fill('16');
        await field('Field of view').fill('0.016');
        await field('Rotation angle').click();
        await expect(query).toBeEnabled();
        await panel.getByPlaceholder('Width').fill('4');
        await field('Rotation angle').click();
        await expect(query).toBeDisabled();
        await panel.getByPlaceholder('Width').fill('16');
        await field('Rotation angle').click();
        await expect(query).toBeEnabled();
        await query.click();
        await expect(
            page.getByText(
                'HiPS data query failed: Injected HiPS download failure',
                { exact: true },
            ),
        ).toBeVisible();
        await expect(dialog).toBeHidden();
        expect(await getFrames(page)).toEqual(original);

        await carta.selectMenuItem('View', 'Online Data Query');
        await dialog.getByRole('tab', { name: 'HiPS Survey' }).click();
        // Tab remounting resets the query-mode radio, but retains the inputs.
        if (mode === 'center')
            await panel
                .getByRole('radio', { name: 'Query by center' })
                .locator('..')
                .click();
        await expect(query).toBeEnabled();
        await query.click();
        await expect(dialog).toBeHidden();
        await expect
            .poll(() => getFrames(page))
            .toHaveLength(original.length + 1);
        expect((await getFrames(page)).at(-1)).toMatchObject({
            filename: 'hips-image.fits',
            width: 16,
            height: 16,
            channels: 1,
        });
        const requests = await page.evaluate(
            () => (window as any).hipsRequests,
        );
        expect(requests).toHaveLength(2);
        for (const request of requests) {
            expect(request).toMatchObject({
                hips: 'E2E/HiPS',
                width: 16,
                height: 16,
                fov: 0.016,
                coordsys: 'icrs',
                projection: 'TAN',
                rotationAngle: 0,
                ...(mode === 'object'
                    ? { object: 'M 31' }
                    : { ra: 180, dec: -30 }),
            });
            expect(request).not.toHaveProperty(
                mode === 'object' ? 'ra' : 'object',
            );
        }
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            'hips-image.fits',
        );
        await page.evaluate(() => {
            const config = (window as any).app.activeFrame.renderConfig;
            config.setColorMap('gray');
            config.setScaling(0);
            config.setCustomScale(1, 256);
        });
        expect(await pixel(page, 8, 8)).toBe(137);
        await expect
            .poll(() => renderedPixelRgb(page, 0, 0))
            .toEqual([0, 0, 0, 255]);
        await expect
            .poll(() => renderedPixelRgb(page, 15, 15))
            .toEqual([255, 255, 255, 255]);
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const app = (window as any).app;
                    const profile = app.spatialProfiles.get(
                        `${app.activeFrame.frameInfo.fileId}-0`,
                    );
                    return profile?.y === 8
                        ? Array.from(profile.profiles.get('x')?.values ?? [])
                        : [];
                }),
            )
            .toEqual(Array.from({ length: 16 }, (_, i) => 129 + i));
        await expect(page.getByTestId('x-profiler-info')).toBeVisible();
        await testInfo.attach(`hips-${mode}-viewer.png`, {
            body: await page.getByTestId('viewer-div').screenshot(),
            contentType: 'image/png',
        });
        await testInfo.attach(`hips-${mode}-profile.png`, {
            body: await page
                .locator('.spatial-profiler-widget .profile-plot')
                .first()
                .screenshot(),
            contentType: 'image/png',
        });
    });
}

test('SIMBAD Resolve of an object outside the image projection keeps the center and says so', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();

    const fileBrowser = page.getByTestId('file-browser-dialog');
    await fileBrowser.locator('.edit-path-button').click();
    const directory = fileBrowser.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(
        process.env.CATALOG_IMAGE_DIRECTORY ?? `${fixtureBrowserPath}/catalogs`,
    );
    await directory.press('Enter');
    await carta.loadImage('catalog-image.fits');

    // The image is a SIN projection centered at (180°, −30°), so (0°, +30°) is on the far side of the sky.
    // Its pixel position cannot be computed.
    let lookups = 0;
    await page.route('**/sim-tap/sync?**', async (route) => {
        lookups++;
        const query = new URL(route.request().url()).searchParams.get('query');
        expect(query).toContain("WHERE id = 'Far side'");
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'access-control-allow-origin': '*' },
            body: JSON.stringify({
                metadata: [
                    { name: 'main_id', datatype: 'CHAR' },
                    { name: 'ra', datatype: 'DOUBLE', unit: 'deg' },
                    { name: 'dec', datatype: 'DOUBLE', unit: 'deg' },
                ],
                data: [['Far side', 0, 30]],
            }),
        });
    });

    await carta.selectMenuItem('View', 'Online Data Query');
    const dialog = page.getByRole('dialog', { name: 'Online Data Query' });
    const centerX = dialog.getByTestId('catalog-query-center-x-input');
    const centerY = dialog.getByTestId('catalog-query-center-y-input');
    const info = dialog.getByTestId('catalog-query-info');
    const center = [await centerX.inputValue(), await centerY.inputValue()];
    expect(center[0]).not.toBe('');

    await dialog
        .getByTestId('catalog-query-object-name-input')
        .fill('Far side');
    await dialog.getByTestId('catalog-query-resolve-button').click();

    await expect(info).toHaveText(
        'Far side is outside the image projection. The center coordinates are not changed.',
    );
    expect(lookups).toBe(1);
    await expect(centerX).toHaveValue(center[0]);
    await expect(centerY).toHaveValue(center[1]);

    // Setting the center in another way clears the object name, so the lookup result no longer applies
    await dialog.getByTestId('catalog-query-set-to-viewer-button').click();
    await expect(
        dialog.getByTestId('catalog-query-object-name-input'),
    ).toHaveValue('');
    await expect(info).toHaveText('');
});
