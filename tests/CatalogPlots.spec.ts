import { expect, test, type Locator, type Page } from '../fixtures';
import expected from '../test_data/catalogs/plots/expected.json';
import { fixtureBrowserPath, PlaywrightDevPage } from '../utilities';

// 200 sources. The table reads 50 of them first, and the others are brighter. astropy writes the file, and NumPy gives the expected
// values, with make.py in the folder.
const catalogs = `${fixtureBrowserPath}/catalogs`;

const catalog = (page: Page) =>
    page
        .locator('.catalog-overlay')
        .filter({ has: page.getByTestId('catalog-file-dropdown') });
const plot = (page: Page) => page.locator('.catalog-plot').last();
const rowsText = (page: Page) => plot(page).getByTestId('catalog-plot-rows');

async function choose(page: Page, dropdown: Locator, option: string) {
    await dropdown.click();
    await page
        .getByRole('menuitem', { name: option, exact: true })
        .last()
        .click();
}

/** Opens a plot with the widget, as a user does. */
async function openPlot(page: Page, type: string, x: string, y?: string) {
    const widget = catalog(page);
    await choose(
        page,
        widget.getByTestId('catalog-rendering-type-dropdown'),
        type,
    );
    await choose(
        page,
        widget.getByTestId('catalog-rendering-column-x-dropdown'),
        x,
    );
    if (y)
        await choose(
            page,
            widget.getByTestId('catalog-rendering-column-y-dropdown'),
            y,
        );
    await widget.getByRole('button', { name: 'Plot', exact: true }).click();
    await expect(plot(page)).toBeVisible();
}

/** The results of the plot that was opened last */
const resultsOf = (page: Page) =>
    page.evaluate(() => {
        const { catalogPlotWidgets } = (window as any).app.widgetsStore;
        const { statistic, fitting } = [...catalogPlotWidgets.values()].at(-1);
        return { statistic, fitting };
    });
const statistic = async (page: Page) => (await resultsOf(page)).statistic;

test.describe('The rows of catalog plots', () => {
    test.beforeEach(async ({ page }) => {
        await new PlaywrightDevPage(page).goto();
        await page.evaluate(async (folder) => {
            const { app } = window as any;
            app.fileBrowserStore.hideFileBrowser();
            await app.appendFile(folder, 'catalog-image.fits', '', false);
            await app.appendCatalog(`${folder}/plots`, 'two-halves.vot', 50);
        }, catalogs);
        await expect(
            catalog(page).getByText('Showing 1 to 50 of total 200 entries'),
        ).toBeVisible();
    });

    test('A histogram and its statistic have every row, and follow the row limit, the order and a filter', async ({
        page,
    }) => {
        await openPlot(page, 'Histogram', 'flux');
        await choose(
            page,
            plot(page).getByTestId('catalog-plot-widget-stat-dropdown'),
            'flux',
        );
        await expect.poll(async () => (await statistic(page))?.count).toBe(200);
        const all = await statistic(page);
        for (const key of ['mean', 'std', 'min', 'max'] as const)
            expect(all[key]).toBeCloseTo(expected[key], 9);
        await expect(rowsText(page)).toHaveText('200 rows');
        // The plot does not fill the table.
        await expect(
            catalog(page).getByText('Showing 1 to 50 of total 200 entries'),
        ).toBeVisible();

        const limit = catalog(page).locator('.catalog-max-rows input');
        await limit.fill('100');
        await limit.press('Enter');
        await expect(rowsText(page)).toHaveText('First 100 of 200 rows');
        await expect
            .poll(async () => (await statistic(page)).mean)
            .toBeCloseTo(expected.meanOfFirst100, 9);

        // The plot window covers the table.
        const title = (await page
            .locator('.floating-title')
            .last()
            .boundingBox())!;
        await page.mouse.move(title.x + 100, title.y + 8);
        await page.mouse.down();
        await page.mouse.move(title.x + 800, title.y + 8, { steps: 5 });
        await page.mouse.up();

        // Upward, and then downward
        const header = catalog(page)
            .getByTestId('filterable-table-header-3')
            .last();
        await header.click();
        await expect(rowsText(page)).toHaveText(
            'First 100 of 200 rows, sorted by flux',
        );
        await header.click();
        await expect
            .poll(async () => (await statistic(page)).mean)
            .toBeCloseTo(expected.meanOfBrightest100, 9);

        await limit.fill('200');
        await limit.press('Enter');
        const filter = catalog(page)
            .getByTestId('filterable-table-filter-input-3')
            .last();
        await filter.fill('> 6');
        await filter.press('Enter');
        await expect(rowsText(page)).toHaveText(
            `${expected.numAbove6} filtered rows`,
        );
        await expect
            .poll(async () => (await statistic(page)).mean)
            .toBeCloseTo(expected.meanAbove6, 9);
    });

    test('A scatter plot fits every row, and shows selected rows that the table has not read', async ({
        page,
    }, testInfo) => {
        await openPlot(page, '2D scatter', 'flux', 'size');
        await expect(rowsText(page)).toHaveText('200 rows');
        await rowsText(page).locator('span').last().hover();
        await expect(
            page.getByText('3 rows have no value and are not drawn'),
        ).toBeVisible();

        await plot(page).getByTestId('catalog-plot-widget-fit-button').click();
        await expect
            .poll(() => resultsOf(page).then(({ fitting }) => fitting?.slope))
            .toBeCloseTo(expected.slope, 9);
        expect((await resultsOf(page)).fitting.intercept).toBeCloseTo(
            expected.intercept,
            9,
        );

        // A box around the points at the right, which are not among the first 50 rows
        const area = plot(page).locator('.annotation-stage canvas').first();
        const box = (await area.boundingBox())!;
        await page.mouse.move(box.x + box.width * 0.5, box.y + 30);
        await page.mouse.down();
        await page.mouse.move(
            box.x + box.width * 0.9,
            box.y + box.height * 0.5,
        );
        await page.mouse.move(
            box.x + box.width * 0.99,
            box.y + box.height * 0.97,
            { steps: 4 },
        );
        await page.mouse.up();
        const selected = () =>
            page.evaluate(() => {
                const { catalogProfileStores } = (window as any).app
                    .catalogStore;
                return [...catalogProfileStores.values()][0]
                    .selectedPointIndices as number[];
            });
        await expect
            .poll(async () => (await selected()).length)
            .toBeGreaterThan(0);
        const rows = await selected();
        expect(Math.min(...rows)).toBeGreaterThanOrEqual(50);

        // A script gets them with their values. The ID of a source is its row in the file.
        const read = await page.evaluate(async () => {
            const { catalogStore, scripting } = (window as any).app;
            return scripting.getCatalogRows(
                catalogStore.activeCatalogFiles[0],
                {
                    isSelectedOnly: true,
                    columns: ['id'],
                },
            );
        });
        expect(read.rows).toEqual(rows.toSorted((a, b) => a - b));
        expect(read.columns[0].values.map(Number)).toEqual(read.rows);

        await plot(page)
            .getByTestId('catalog-plot-selected-only-switch')
            .locator('..')
            .click();
        await expect(rowsText(page)).toHaveText(`${rows.length} selected rows`);
        await expect(
            catalog(page).getByTestId('filterable-table-0-0'),
        ).toHaveText(String(rows[0]));
        await expect(
            catalog(page).getByTestId('filterable-table-1-0'),
        ).toHaveText(String(rows[1]));
        await testInfo.attach('selected-rows.png', {
            body: await page.screenshot(),
            contentType: 'image/png',
        });
    });
});
