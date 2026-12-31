import { expect, test, type Page } from '../fixtures';
import { fixtureBrowserPath } from '../utilities';
import { call, colorBlobs, openImage } from './helpers/scripting';

// The sources of cat-sources.fits, at chosen pixels of cube.fits. See
// test_data/create-catalogs.mjs. The last source, Src-Far, is off the image.
const sources = [
    { name: 'Src-A', x: 3, y: 4, flux: 1.5 },
    { name: 'Src-B', x: 12, y: 5, flux: 3 },
    { name: 'Src-C', x: 8, y: 11, flux: 4.5 },
    { name: 'Src-D', x: 3, y: 12, flux: 6 },
    { name: 'Src-E', x: 13, y: 13, flux: 7.5 },
    { name: 'Src-Far', x: 60, y: 8, flux: 9 },
];

// The CatalogOverlayShape of a filled circle.
const FILLED_CIRCLE = 2;
const MAGENTA = [255, 0, 255];
const WAIT = { waitMs: 20_000 };
const catalogs = `${fixtureBrowserPath}/catalogs`;

/** How many catalog widgets and dialogs are open. */
const openUi = (page: Page) =>
    page.evaluate(() => {
        const { widgetsStore } = (window as any).app;
        return (
            widgetsStore.floatingWidgets.length +
            document.querySelectorAll('.bp6-dialog, .catalog-overlay').length
        );
    });

/** The magenta markers in a screenshot, after everything is drawn. */
async function markers(page: Page) {
    const { dataUrl, pending } = await call(page, 'screenshot', {
        maxWidth: 0,
    });
    expect(pending).toEqual([]);
    return colorBlobs(page, dataUrl, MAGENTA);
}

/** Expects the markers at the pixels of the sources, for any zoom and place of the image. */
function expectMarkersAt(
    blobs: { x: number; y: number }[],
    expected: { x: number; y: number }[],
) {
    expect(blobs).toHaveLength(expected.length);
    const byX = (a: { x: number; y: number }, b: { x: number; y: number }) =>
        a.x - b.x;
    const drawn = [...blobs].sort(byX);
    const wanted = [...expected].sort(byX);
    const last = wanted.length - 1;
    const zoom = (drawn[last].x - drawn[0].x) / (wanted[last].x - wanted[0].x);
    expect(zoom).toBeGreaterThan(5);
    wanted.forEach((source, i) => {
        for (const axis of ['x', 'y'] as const)
            expect(
                Math.abs(
                    drawn[i][axis] -
                        drawn[0][axis] -
                        zoom * (source[axis] - wanted[0][axis]),
                ),
            ).toBeLessThan(2);
    });
}

test.describe('Scripting Catalogs', () => {
    test.setTimeout(60_000);

    test('Loads, filters, draws, styles, reads and removes a catalog without a widget', async ({
        page,
    }) => {
        const fileId = await openImage(page, 'cube.fits');
        const uiBefore = await openUi(page);
        const loaded = await call(
            page,
            'startLoadCatalog',
            fileId,
            { directory: catalogs, filename: 'cat-sources.fits' },
            WAIT,
        );
        expect(loaded).toMatchObject({
            status: 'done',
            result: {
                imageFileId: fileId,
                type: 'file',
                name: 'cat-sources.fits',
                numRows: 6,
                overlay: null,
                filters: {},
            },
        });
        const { catalogFileId, columns } = loaded.result;
        expect(columns.map(({ name }: any) => name)).toEqual([
            'NAME',
            'RA',
            'DEC',
            'FLUX',
            'MAJOR',
            'KIND',
            'ID',
        ]);
        expect(columns[3]).toMatchObject({
            type: 'Float',
            unit: 'mJy',
            description: 'Peak flux',
        });
        expect(await call(page, 'listCatalogs', fileId)).toEqual([
            await call(page, 'getCatalog', catalogFileId),
        ]);

        // The style comes before the plot, and stays.
        await call(page, 'setCatalogStyle', catalogFileId, {
            color: '#ff00ff',
            shape: FILLED_CIRCLE,
            size: 12,
        });
        expect(await markers(page)).toEqual([]);
        const plotted = await call(
            page,
            'startPlotCatalog',
            catalogFileId,
            {
                xColumn: 'RA',
                yColumn: 'DEC',
                system: 'FK5',
                filters: { FLUX: '3...7.5' },
            },
            WAIT,
        );
        expect(plotted).toMatchObject({
            status: 'done',
            result: {
                numMatchingRows: 4,
                filters: { FLUX: '3...7.5' },
                overlay: { xAxis: 'RA', yAxis: 'DEC', numDrawn: 4 },
            },
        });
        const kept = sources.slice(1, 5);
        expectMarkersAt(await markers(page), kept);

        // The size follows a column. From left to right: D, C, B and E, with 8, 6, 4 and 10.
        await call(page, 'setCatalogStyle', catalogFileId, {
            sizeAxis: { mapColumn: 'MAJOR' },
        });
        const sizes = (await markers(page))
            .sort((a, b) => a.x - b.x)
            .map(({ size }) => size);
        expect(sizes).toHaveLength(4);
        const [d, c, b, e] = sizes;
        expect(b).toBeLessThan(c);
        expect(c).toBeLessThan(d);
        expect(d).toBeLessThan(e);

        // The color follows a column, so the plain color is gone.
        const colored = await call(page, 'setCatalogStyle', catalogFileId, {
            colorAxis: { mapColumn: 'FLUX', colorMap: 'gray' },
        });
        expect(colored.style).toMatchObject({
            color: '#ff00ff',
            colorAxis: { mapColumn: 'FLUX', colorMap: 'gray' },
        });
        expect(await markers(page)).toEqual([]);

        const rows = await call(
            page,
            'startCatalogRows',
            catalogFileId,
            { columns: ['NAME', 'FLUX', 'ID'], start: 1, count: 2 },
            WAIT,
        );
        expect(rows).toMatchObject({
            status: 'done',
            result: { catalogFileId, start: 1, count: 2, total: 4 },
        });
        expect(rows.result.columns).toEqual({
            NAME: [
                expect.stringMatching(/^Src-C/),
                expect.stringMatching(/^Src-D/),
            ],
            FLUX: [4.5, 6],
            ID: [103, 104],
        });

        await call(page, 'setCatalogStyle', catalogFileId, {
            colorAxis: { mapColumn: 'None' },
        });
        expect(await markers(page)).toHaveLength(4);
        await call(page, 'removeCatalog', catalogFileId);
        expect(await markers(page)).toEqual([]);
        expect(await call(page, 'listCatalogs')).toEqual([]);
        expect(await call(page, 'getCatalog', catalogFileId)).toContain(
            '[unknown_catalog]',
        );
        expect(await openUi(page)).toBe(uiBefore);
    });

    test('Filters a catalog without drawing it, and reads rows that the table has not loaded', async ({
        page,
    }) => {
        const fileId = await openImage(page, 'cube.fits');
        const { result } = await call(
            page,
            'startLoadCatalog',
            fileId,
            {
                directory: `${fixtureBrowserPath}/workspaces`,
                filename: 'workspace-stream.vot',
            },
            WAIT,
        );
        expect(result.numRows).toBe(125);
        const read = async (settings: object) => {
            const job = await call(
                page,
                'startCatalogRows',
                result.catalogFileId,
                { columns: ['Name', 'Flux'], ...settings },
                WAIT,
            );
            expect(job.status).toBe('done');
            return job.result;
        };
        // Source i has the flux i + 1. The table starts with 50 rows.
        const late = await read({ start: 118, count: 100 });
        expect(late).toMatchObject({ count: 7, total: 125 });
        expect(late.columns.Flux).toEqual([119, 120, 121, 122, 123, 124, 125]);
        expect(late.columns.Name[6]).toBe('Source-124');

        const filtered = await call(
            page,
            'startCatalogFilter',
            result.catalogFileId,
            { Flux: '> 100' },
            WAIT,
        );
        expect(filtered).toMatchObject({
            status: 'done',
            result: { numMatchingRows: 25, filters: { Flux: '> 100' } },
        });
        expect(await read({ count: 2 })).toMatchObject({
            total: 25,
            columns: { Flux: [101, 102] },
        });
        expect(
            await call(page, 'startCatalogFilter', result.catalogFileId, {
                Flux: 'bright',
            }),
        ).toContain('[invalid_settings]');
        expect(
            await call(page, 'startLoadCatalog', fileId, {
                directory: catalogs,
                filename: '',
            }),
        ).toContain('[invalid_settings]');
        expect(
            await call(
                page,
                'startLoadCatalog',
                fileId,
                { directory: catalogs, filename: 'missing.vot' },
                WAIT,
            ),
        ).toMatchObject({ status: 'failed', code: 'request_failed' });
    });

    test('Queries SIMBAD around an object, draws the result and reads its rows', async ({
        page,
    }) => {
        const fileId = await openImage(page, 'cube.fits');
        const uiBefore = await openUi(page);
        const queries: string[] = [];
        await page.route('**/sim-tap/sync?**', async (route) => {
            const query =
                new URL(route.request().url()).searchParams.get('query') ?? '';
            queries.push(query);
            // Two degrees-exact positions: the pixels (7, 7) and (7, 11) of the image.
            const data = query.includes('FROM ident')
                ? [[180, -30, 'Center']]
                : [
                      [180, -30, 'Center'],
                      [180, -29.996, 'North'],
                  ];
            await route.fulfill({
                headers: { 'access-control-allow-origin': '*' },
                json: {
                    metadata: [
                        { name: 'ra', datatype: 'DOUBLE', unit: 'deg' },
                        { name: 'dec', datatype: 'DOUBLE', unit: 'deg' },
                        { name: 'main_id', datatype: 'CHAR' },
                    ],
                    data,
                },
            });
        });
        const job = await call(
            page,
            'startQueryCatalog',
            fileId,
            {
                database: 'simbad',
                objectName: 'M 31',
                radius: 1,
                radiusUnit: 'arcmin',
                maxObjects: 10,
            },
            WAIT,
        );
        expect(job).toMatchObject({
            status: 'done',
            result: {
                center: { ra: 180, dec: -30 },
                catalogs: [{ type: 'simbad', numRows: 2, imageFileId: fileId }],
            },
        });
        expect(queries[0]).toContain("'M 31'");
        expect(queries[1]).toContain('Top 10 ');
        const { catalogFileId } = job.result.catalogs[0];

        await call(page, 'setCatalogStyle', catalogFileId, {
            color: '#ff00ff',
            shape: FILLED_CIRCLE,
            size: 12,
        });
        expect(
            await call(
                page,
                'startPlotCatalog',
                catalogFileId,
                { xColumn: 'ra', yColumn: 'dec', system: 'ICRS' },
                WAIT,
            ),
        ).toMatchObject({ status: 'done', result: { numMatchingRows: 2 } });
        const drawn = await markers(page);
        expect(drawn).toHaveLength(2);
        expect(Math.abs(drawn[0].x - drawn[1].x)).toBeLessThan(2);
        expect(Math.abs(drawn[0].y - drawn[1].y)).toBeGreaterThan(20);

        expect(
            (
                await call(
                    page,
                    'startCatalogFilter',
                    catalogFileId,
                    { main_id: 'Nor' },
                    WAIT,
                )
            ).result.numMatchingRows,
        ).toBe(1);
        expect(
            (
                await call(
                    page,
                    'startCatalogRows',
                    catalogFileId,
                    { columns: ['main_id', 'dec'] },
                    WAIT,
                )
            ).result.columns,
        ).toEqual({ main_id: ['North'], dec: [-29.996] });
        await call(page, 'removeCatalog', catalogFileId);
        expect(await call(page, 'listCatalogs')).toEqual([]);
        expect(await openUi(page)).toBe(uiBefore);
    });

    test('Finds a VizieR table, loads it, and stops the request of a cancelled query', async ({
        page,
    }) => {
        const fileId = await openImage(page, 'cube.fits');
        const votable = `<?xml version="1.0"?>
            <VOTABLE><RESOURCE name="e2e"><DESCRIPTION>E2E sources</DESCRIPTION><TABLE name="e2e/sources">
            <FIELD name="ra" datatype="double" unit="deg"/>
            <FIELD name="dec" datatype="double" unit="deg"/>
            <FIELD name="main_id" datatype="char" arraysize="*"/>
            <DATA><TABLEDATA>
            <TR><TD>180.004</TD><TD>-30.003</TD><TD>Alpha</TD></TR>
            <TR><TD>179.999</TD><TD>-30</TD><TD>Beta</TD></TR>
            </TABLEDATA></DATA></TABLE></RESOURCE></VOTABLE>`;
        let isAnswering = true;
        let requests = 0;
        const searches: (string | null)[] = [];
        await page.route('**/viz-bin/votable?**', async (route) => {
            const { searchParams } = new URL(route.request().url());
            if (searchParams.has('-source')) requests++;
            else searches.push(searchParams.get('-words'));
            if (isAnswering)
                await route.fulfill({
                    contentType: 'application/xml',
                    headers: { 'access-control-allow-origin': '*' },
                    body: votable,
                });
        });
        const area = {
            center: { ra: 180, dec: -30 },
            radius: 30,
            radiusUnit: 'arcsec',
        };
        const found = await call(
            page,
            'startSearchVizierTables',
            { ...area, keywords: 'E2E' },
            WAIT,
        );
        expect(found.status).toBe('done');
        expect(searches).toEqual(['E2E']);
        expect(found.result.tables).toMatchObject([{ name: 'e2e/sources' }]);

        const query = {
            ...area,
            database: 'vizier',
            tables: [found.result.tables[0].name],
        };
        const job = await call(page, 'startQueryCatalog', fileId, query, WAIT);
        expect(job).toMatchObject({
            status: 'done',
            result: { catalogs: [{ type: 'vizier', numRows: 2 }] },
        });
        expect(requests).toBe(1);

        isAnswering = false;
        const failed = page.waitForEvent('requestfailed', (request) =>
            request.url().includes('viz-bin/votable'),
        );
        const { id } = await call(page, 'startQueryCatalog', fileId, query);
        await expect.poll(() => requests).toBe(2);
        await call(page, 'cancelJob', id);
        await failed;
        expect(await call(page, 'getJob', id)).toMatchObject({
            status: 'cancelled',
        });
        expect(await call(page, 'listCatalogs')).toHaveLength(1);
    });
});
