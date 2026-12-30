import { expect, test, type Page } from '../fixtures';
import expected from '../test_data/catalogs/formats/expected.json';
import { fixtureBrowserPath, PlaywrightDevPage } from '../utilities';

// The same table in each format. astropy and pandas write the files, with make.py in the folder.
const catalogs = `${fixtureBrowserPath}/catalogs`;
const FORMATS = [
    { file: 'small.vot', type: 'VOTable', hasUnits: true },
    { file: 'small.fits', type: 'FITS', hasUnits: true },
    { file: 'small.parquet', type: 'Parquet', hasUnits: true },
    { file: 'small.ecsv', type: 'ECSV', hasUnits: true },
    { file: 'small.tbl', type: 'IPAC', hasUnits: true },
    { file: 'small.csv', type: 'CSV', hasUnits: false },
    { file: 'small.tsv', type: 'CSV', hasUnits: false },
    { file: 'small-semicolon.csv', type: 'CSV', hasUnits: false },
    { file: 'small-pandas.parquet', type: 'Parquet', hasUnits: false },
];

const browser = (page: Page) => page.getByTestId('file-browser-dialog');
const catalog = (page: Page) =>
    page
        .locator('.catalog-overlay')
        .filter({ has: page.getByTestId('catalog-file-dropdown') });

/** Shows the folder of the files in the file browser. */
async function browse(page: Page) {
    await new PlaywrightDevPage(page).selectMenuItem('File', 'Import Catalog');
    const dialog = browser(page);
    await expect(dialog).toBeVisible();
    await dialog.locator('.edit-path-button').click();
    const input = dialog.locator('.directory-path-input input');
    await input.fill(`${catalogs}/formats`);
    await input.press('Enter');
    await expect(dialog.getByText('small.vot', { exact: true })).toBeVisible();
    return dialog;
}

async function load(page: Page, file: string) {
    const dialog = await browse(page);
    await dialog.getByText(file, { exact: true }).click();
    await dialog.getByRole('button', { name: 'Load catalog' }).click();
}

/** The places of the sources that are drawn, in pixels of the image */
const drawn = (page: Page) =>
    page.evaluate(() => {
        const { catalogStore } = (window as any).app;
        const points = catalogStore.catalogGLData.get(
            catalogStore.activeCatalogFiles[0],
        );
        return points
            ? Array.from(points.x as Float32Array, (x, i) => [x, points.y[i]])
            : [];
    });

test.describe('Catalog formats', () => {
    test.beforeEach(async ({ page }) => {
        await new PlaywrightDevPage(page).goto();
        await page.evaluate(async (folder) => {
            const { app } = window as any;
            app.fileBrowserStore.hideFileBrowser();
            await app.appendFile(folder, 'catalog-image.fits', '', false);
        }, catalogs);
    });

    test('The file browser names the format of each file', async ({ page }) => {
        const dialog = await browse(page);
        for (const { file, type } of FORMATS)
            await expect(dialog).toContainText(
                new RegExp(`${file}\\s*${type}`),
            );
        await expect(dialog.getByText('make.py')).toBeHidden();
    });

    for (const { file, hasUnits } of FORMATS)
        test(`${file} has the same table, and its sources are drawn at the same places`, async ({
            page,
        }) => {
            await load(page, file);
            const table = catalog(page);
            await expect(
                table.getByText('Showing 1 to 5 of total 5 entries'),
            ).toBeVisible();
            const state = await page.evaluate(() => {
                const { catalogStore } = (window as any).app;
                const store = catalogStore.catalogProfileStores.get(
                    catalogStore.activeCatalogFiles[0],
                );
                return {
                    units: store.catalogHeader.map((header: any) =>
                        header.units?.trim(),
                    ),
                    names: store.catalogHeader.map(
                        (header: any) => header.name,
                    ),
                };
            });
            expect(state.names).toEqual(['name', 'ra', 'dec', 'count', 'flux']);
            expect(state.units).toEqual(
                hasUnits ? ['', 'deg', 'deg', '', 'mJy'] : ['', '', '', '', ''],
            );
            const cells = (row: number) =>
                Promise.all(
                    [0, 3, 4].map((column) =>
                        table
                            .getByTestId(`filterable-table-${row}-${column}`)
                            .innerText(),
                    ),
                );
            await expect.poll(() => cells(1)).toEqual(['B', '-5', '2.5']);
            expect(await cells(2)).toEqual(['', '', 'NaN']);

            await table
                .getByRole('button', { name: 'Plot', exact: true })
                .click();
            await expect
                .poll(async () => (await drawn(page)).length)
                .toBe(expected.x.length);
            (await drawn(page)).forEach(([x, y], i) => {
                expect(x).toBeCloseTo(expected.x[i], 3);
                expect(y).toBeCloseTo(expected.y[i], 3);
            });
        });

    test('Says which columns it cannot show, and shows the others', async ({
        page,
    }) => {
        await load(page, 'array.parquet');
        await expect(page.getByText(/cannot show.*pair/)).toBeVisible();
        await expect(
            catalog(page).getByText('Showing 1 to 1 of total 1 entries'),
        ).toBeVisible();
    });

    test('Refuses a CSV file without the names of the columns, and says why', async ({
        page,
    }) => {
        const dialog = await browse(page);
        await dialog.getByText('no-names.csv', { exact: true }).click();
        await expect(
            dialog.getByText(/first line has to have the names of the columns/),
        ).toBeVisible();
        await expect(
            dialog.getByRole('button', { name: 'Load catalog' }),
        ).toBeDisabled();
    });
});
