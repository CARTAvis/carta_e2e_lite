import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import { expect, test, type Page } from '../fixtures';
import {
    backendArgumentsFor,
    backendExecutable,
    basePort,
    externalBackendUrl,
} from '../scripts/carta-backend';
import { PlaywrightDevPage } from '../utilities';

// A number of JavaScript cannot hold these. Rows 1 and 2 have a flux above 1.
const IDS = [
    '4295806720038400001',
    '4295806720038400002',
    '4295806720038400003',
];

const ERROR_NO_PERMISSION = 3; // CARTA.ErrorCode

const fixtureDirectory = path.resolve(__dirname, '../test_data');
const browser = (page: Page) => page.getByTestId('file-browser-dialog');

/** Shows a table of a script, whose rows CARTA holds in the browser. */
async function showTable(page: Page) {
    await page.evaluate(async (ids) => {
        const { scripting, activeFrame } = (window as any).app;
        const { catalogId } = await scripting.addCatalogTable(
            activeFrame.frameInfo.fileId,
            {
                name: 'My sources',
                columns: [
                    { name: 'ID', type: 'integer', values: ids },
                    {
                        name: 'Flux',
                        type: 'number',
                        unit: 'mJy',
                        values: [0.5, 1.5, null],
                    },
                ],
            },
        );
        scripting.showCatalogTable(catalogId);
        scripting.selectCatalogRows(catalogId, [1]);
    }, IDS);
    await expect(page.getByTestId('catalog-save-button')).toBeVisible();
}

async function choose(page: Page, item: string) {
    await page.getByTestId('catalog-save-button').click();
    await page.getByTestId(`catalog-save-${item}`).click();
}

async function openFolder(page: Page, folder: string) {
    const dialog = browser(page);
    await expect(dialog).toBeVisible();
    await dialog.locator('.edit-path-button').click();
    const input = dialog.locator('.directory-path-input input');
    await input.fill(folder);
    await input.press('Enter');
    await expect(dialog.locator('.path-breadcrumbs')).toContainText(
        path.basename(folder),
    );
}

const idsIn = (text: string) =>
    Array.from(text.matchAll(/<TR><TD>(\d+)</g), (match) => match[1]);

test.describe('Saving a catalog', () => {
    // The top-level folder of the backend, as scripts/carta-backend.ts sets it.
    const topLevelFolder =
        process.env.CARTA_TOP_LEVEL_FOLDER ??
        path.resolve(__dirname, '../../..');
    let folder: string;
    let serverFolder: string;

    test.beforeEach(async ({ page }, testInfo) => {
        folder = path.join(
            fixtureDirectory,
            `saved-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`,
        );
        mkdirSync(folder, { recursive: true });
        serverFolder = path.relative(topLevelFolder, folder);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
    });

    test.afterEach(() => rmSync(folder, { recursive: true, force: true }));

    test('Downloads the chosen rows, with every digit of a large ID', async ({
        page,
    }) => {
        await showTable(page);
        await page.getByTestId('catalog-save-button').click();
        await expect(page.getByText('This computer')).toBeVisible();
        await expect(
            page.getByRole('heading', { name: 'CARTA server' }),
        ).toBeVisible();
        const [download] = await Promise.all([
            page.waitForEvent('download'),
            page.getByTestId('catalog-save-computer-selected').click(),
        ]);
        expect(download.suggestedFilename()).toBe('My_sources.vot');
        const text = readFileSync(await download.path(), 'utf8');
        expect(idsIn(text)).toEqual([IDS[1]]);
        expect(text).toContain('datatype="long"');
        await expect(browser(page)).toBeHidden();
    });

    test('Saves on the server, asks before it replaces a file, and opens the file again', async ({
        page,
    }) => {
        await showTable(page);
        await choose(page, 'server-all');
        await openFolder(page, serverFolder);
        await expect(page.getByTestId('catalog-save-description')).toHaveText(
            'Save all 3 rows of My sources',
        );
        const input = page.getByTestId('catalog-save-filename-input');
        await expect(input).toHaveValue('My_sources.vot');
        // The name gets the ending of a VOTable.
        await input.fill('sources');
        await page.getByTestId('catalog-save-dialog-button').click();
        await expect(
            page.getByText('Saved 3 rows to sources.vot'),
        ).toBeVisible();
        await expect(browser(page)).toBeHidden();
        const file = path.join(folder, 'sources.vot');
        expect(idsIn(readFileSync(file, 'utf8'))).toEqual(IDS);

        // Another save of the same name changes nothing until the user agrees. The browser is in the same folder.
        await choose(page, 'server-selected');
        await expect(page.getByTestId('catalog-save-description')).toHaveText(
            'Save 1 selected row of My sources',
        );
        await browser(page).getByText('sources.vot', { exact: true }).click();
        await expect(input).toHaveValue('sources.vot');
        const alert = page.getByRole('alertdialog');
        await page.getByTestId('catalog-save-dialog-button').click();
        await expect(alert).toContainText('This file exists.');
        await alert.getByRole('button', { name: 'Cancel' }).click();
        await expect(alert).toBeHidden();
        expect(idsIn(readFileSync(file, 'utf8'))).toEqual(IDS);
        await page.getByTestId('catalog-save-dialog-button').click();
        await alert.getByRole('button', { name: 'Yes' }).click();
        await expect(browser(page)).toBeHidden();
        expect(idsIn(readFileSync(file, 'utf8'))).toEqual([IDS[1]]);

        // CARTA opens the file with the exact ID, and offers no Save for a file.
        const carta = new PlaywrightDevPage(page);
        await carta.selectMenuItem('File', 'Import Catalog');
        await browser(page).getByText('sources.vot', { exact: true }).click();
        await browser(page)
            .getByRole('button', { name: 'Load catalog' })
            .click();
        await expect(browser(page)).toBeHidden();
        await expect(page.getByTestId('catalog-save-button')).toBeDisabled();
        await expect(
            page.getByText(IDS[1], { exact: true }).first(),
        ).toBeVisible();
    });

    test('Says why the server does not save, and keeps the dialog', async ({
        page,
    }) => {
        await showTable(page);
        await choose(page, 'server-all');
        await openFolder(page, serverFolder);
        rmSync(folder, { recursive: true });
        await page.getByTestId('catalog-save-dialog-button').click();
        await expect(page.getByText(/folder does not exist/)).toBeVisible();
        await expect(browser(page)).toBeVisible();
        expect(existsSync(folder)).toBe(false);
    });

    test('Shows one group when the backend opened the browser on the same computer', async ({
        page,
    }) => {
        await page.goto('/?local=1');
        await expect(page).not.toHaveURL(/local=/);
        const carta = new PlaywrightDevPage(page);
        const itemsAfter = async (step: () => Promise<unknown>) => {
            await step();
            await page.waitForFunction(
                () =>
                    (window as any).app?.preferenceStore?.isPreferenceReady &&
                    (window as any).app.backendService.connectionStatus === 2,
            );
            await carta.loadImage('cube.fits');
            await showTable(page);
            await page.getByTestId('catalog-save-button').click();
            await expect(
                page.getByTestId('catalog-save-server-all'),
            ).toBeVisible();
            return page.getByTestId(/^catalog-save-computer-/).count();
        };
        expect(await itemsAfter(async () => {})).toBe(0);
        // The tab remembers it after a reload. Another tab with the same address does not.
        expect(await itemsAfter(() => page.reload())).toBe(0);
        const other = await page.context().newPage();
        await other.goto(page.url());
        await other.waitForFunction(
            () => (window as any).app?.preferenceStore?.isPreferenceReady,
        );
        expect(
            await other.evaluate(() =>
                sessionStorage.getItem('serverOnSameComputer'),
            ),
        ).toBeNull();
        await other.close();
    });
});

test.describe('Saving a catalog on a read-only server', () => {
    test.skip(!!externalBackendUrl, 'Needs a backend with its own options');

    test('Is off in the menu, and refused by the server', async ({
        page,
    }, testInfo) => {
        const port = basePort + 40 + testInfo.parallelIndex;
        const home = testInfo.outputPath('home');
        mkdirSync(home, { recursive: true });
        const backend = spawn(
            backendExecutable,
            [...backendArgumentsFor(port, home), '--read_only_mode'],
            {
                env: { ...process.env, HOME: home, USERPROFILE: home },
                stdio: 'ignore',
            },
        );
        try {
            const url = `http://localhost:${port}/`;
            await expect(async () => {
                expect((await fetch(url)).ok).toBe(true);
            }).toPass();
            await page.route('**/database/preferences', (route) =>
                route.fulfill({
                    json: {
                        success: true,
                        preferences: {
                            telemetryMode: 'none',
                            telemetryConsentShown: true,
                        },
                    },
                }),
            );
            await page.goto(url);
            await page.waitForFunction(
                () => (window as any).app?.preferenceStore?.isPreferenceReady,
            );
            await new PlaywrightDevPage(page).loadImage('cube.fits');
            await showTable(page);
            await page.getByTestId('catalog-save-button').click();
            await expect(
                page.getByText('CARTA server (read-only)'),
            ).toBeVisible();
            await expect(
                page.getByTestId('catalog-save-server-all'),
            ).toHaveAttribute('aria-disabled', 'true');
            await expect(
                page.getByTestId('catalog-save-computer-all'),
            ).not.toHaveAttribute('aria-disabled', 'true');
            // The server refuses it too, whatever the client shows.
            const code = await page.evaluate(() =>
                (window as any).app.backendService
                    .saveCatalogFile(
                        '',
                        'a.vot',
                        1,
                        new Uint8Array([60]),
                        false,
                    )
                    .then(
                        () => 0,
                        (err: { code: number }) => err.code,
                    ),
            );
            expect(code).toBe(ERROR_NO_PERMISSION);
        } finally {
            backend.kill();
        }
    });
});
