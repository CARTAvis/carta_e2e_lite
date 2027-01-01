import { expect, test, type Locator, type Page } from '../fixtures';
import {
    copyFileSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
    expectSettledScreenshot,
    fixtureBrowserPath,
    fixtureFolder,
    getFrames,
    PlaywrightDevPage,
    pixel,
    renderedRgb,
} from '../utilities';

// cube.fits pixel (x, y) in channel 0 is (1 + y / 16); stokes.Q.fits is twice that.
const cubeValue = (y: number, scale = 1) => scale * (1 + y / 16);
// multi-hdu.fits HDU 1 (RAMP) pixel (x, y) is 10 + x + 16 * y.
const rampValue = (x: number, y: number) => 10 + x + 16 * y;

const browser = (page: Page) => page.getByTestId('file-browser-dialog');
const entries = (page: Page) =>
    browser(page).locator('.filename-cell .cell-text, .folder-cell .cell-text');
// The default sort is by date, so compare listed names without their order.
async function expectNames(page: Page, names: string[]) {
    await expect
        .poll(async () => (await entries(page).allTextContents()).sort())
        .toEqual([...names].sort());
}
const pathInputPlaceholder =
    'Input directory path with respect to the top level folder';
const filterPlaceholders = {
    'Fuzzy search': 'Filter by filename with fuzzy search',
    'Unix pattern': 'Filter by filename using unix-style pattern',
    'Regular expression': 'Filter by filename using regular expression',
} as const;
type FilterMode = keyof typeof filterPlaceholders;

async function openDirectory(page: Page, directory: string) {
    await browser(page).locator('.edit-path-button').click();
    const input = browser(page).getByPlaceholder(pathInputPlaceholder);
    await input.fill(directory);
    await input.press('Enter');
    await expect(input).toBeHidden();
}

async function setFilterMode(page: Page, mode: FilterMode) {
    const dialog = browser(page);
    await dialog
        .getByRole('button', {
            name: /Fuzzy search|Unix pattern|Regular expression/,
        })
        .click();
    await page.getByRole('menuitem', { name: mode, exact: true }).click();
    await expect(
        dialog.getByPlaceholder(filterPlaceholders[mode]),
    ).toBeVisible();
    await expect
        .poll(() =>
            page.evaluate(
                () => (window as any).app.preferenceStore.fileFilteringType,
            ),
        )
        .toBe(
            {
                'Fuzzy search': 'fuzzy',
                'Unix pattern': 'unix',
                'Regular expression': 'regex',
            }[mode],
        );
}

async function filterBy(page: Page, mode: FilterMode, text: string) {
    const input = browser(page).getByPlaceholder(filterPlaceholders[mode]);
    await input.fill(text);
    await input.press('Enter');
}

async function selectFile(page: Page, name: string, modifier = false) {
    await browser(page)
        .locator('.filename-cell .cell-text')
        .getByText(name, { exact: true })
        .click(modifier ? { modifiers: ['ControlOrMeta'] } : {});
}

async function setInputMode(
    page: Page,
    mode: 'List filtering' | 'Image arithmetic',
) {
    await browser(page)
        .getByRole('button', { name: /^(Filter|Image arithmetic)$/ })
        .click();
    await page.getByRole('menuitem', { name: mode, exact: true }).click();
}

// The image-ratio popup shows briefly after the viewer is resized.
async function settleViewer(page: Page) {
    await page.mouse.move(0, 0);
    await expect
        .poll(() =>
            page
                .getByTestId('viewer-div')
                .locator('.image-ratio-popup')
                .evaluateAll((nodes) =>
                    nodes.every((n) => getComputedStyle(n).opacity === '0'),
                ),
        )
        .toBe(true);
}

async function viewerIsRendered(page: Page) {
    await expect
        .poll(async () => (await renderedRgb(page))[3], { timeout: 10_000 })
        .toBeGreaterThan(0);
}

// FITS cards of the primary HDU, as the Header tab lists them (without END).
function primaryHeaderCards(file: string) {
    const data = readFileSync(path.join(fixtureFolder, file));
    const cards: string[] = [];
    for (let offset = 0; ; offset += 80) {
        const card = data.toString('ascii', offset, offset + 80);
        if (card.slice(0, 8).trim() === 'END') break;
        cards.push(card);
    }
    return cards;
}

function makeFilterDirectory() {
    const root = mkdtempSync(path.join(path.dirname(fixtureFolder), 'filter-'));
    const files = [
        'alpha-one.fits',
        'alpha-two.fits',
        'beta-one.fits',
        'gamma10.fits',
    ];
    for (const name of files)
        copyFileSync(
            path.join(fixtureFolder, 'cube.fits'),
            path.join(root, name),
        );
    mkdirSync(path.join(root, 'nested-alpha'));
    copyFileSync(
        path.join(fixtureFolder, 'single.fits'),
        path.join(root, 'nested-alpha', 'inner.fits'),
    );
    return {
        root,
        browserPath: `${path.posix.dirname(fixtureBrowserPath)}/${path.basename(root)}`,
        files,
    };
}

test.describe('File Browser', () => {
    test.setTimeout(90_000);

    test('Fuzzy, unix and regex filters list the expected rows and load a match', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const directory = makeFilterDirectory();
        const carta = new PlaywrightDevPage(page);
        try {
            await carta.goto();
            await openDirectory(page, directory.browserPath);
            await expectNames(page, ['nested-alpha', ...directory.files]);

            // Fuzzy matching keeps the folder and both alpha files.
            await filterBy(page, 'Fuzzy search', 'alpha');
            await expectNames(page, [
                'nested-alpha',
                'alpha-one.fits',
                'alpha-two.fits',
            ]);

            // Changing the mode clears the filter text and persists the preference.
            await setFilterMode(page, 'Unix pattern');
            await expect(
                browser(page).getByPlaceholder(
                    filterPlaceholders['Unix pattern'],
                ),
            ).toHaveValue('');
            await expect(entries(page)).toHaveCount(5);
            await filterBy(page, 'Unix pattern', '*-one.fits');
            await expectNames(page, ['alpha-one.fits', 'beta-one.fits']);
            // Unix patterns are anchored and case-insensitive.
            await filterBy(page, 'Unix pattern', 'ALPHA-T*.FITS');
            await expectNames(page, ['alpha-two.fits']);
            await filterBy(page, 'Unix pattern', 'alpha');
            await expect(
                browser(page).getByText('No results', { exact: true }),
            ).toBeVisible();

            await setFilterMode(page, 'Regular expression');
            await filterBy(page, 'Regular expression', '^(beta|gamma)');
            await expectNames(page, ['beta-one.fits', 'gamma10.fits']);
            // Regular expressions are case-sensitive.
            await filterBy(page, 'Regular expression', 'ALPHA');
            await expect(
                browser(page).getByText('No results', { exact: true }),
            ).toBeVisible();
            await expect(
                browser(page).getByRole('button', {
                    name: 'Load',
                    exact: true,
                }),
            ).toBeDisabled();
            // An invalid expression is ignored rather than hiding every row.
            await filterBy(page, 'Regular expression', '(');
            await expect(entries(page)).toHaveCount(5);

            await filterBy(page, 'Regular expression', '\\d+\\.fits$');
            await expectNames(page, ['gamma10.fits']);
            await selectFile(page, 'gamma10.fits');
            await browser(page)
                .getByRole('button', { name: 'Load', exact: true })
                .click();
            await expect(browser(page)).toBeHidden();
            await expect
                .poll(() => getFrames(page))
                .toMatchObject([{ filename: 'gamma10.fits', channels: 5 }]);
            await viewerIsRendered(page);
            expect(await pixel(page, 8, 8)).toBeCloseTo(cubeValue(8), 5);
        } finally {
            // Other specs type into the fuzzy filter by its placeholder.
            await page
                .evaluate(() =>
                    (window as any).app?.preferenceStore?.setPreference(
                        'fileFilteringType',
                        'fuzzy',
                    ),
                )
                .catch(() => undefined);
            rmSync(directory.root, { recursive: true, force: true });
        }
    });

    test('Path input, breadcrumbs and refresh navigate the listing', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const directory = makeFilterDirectory();
        const carta = new PlaywrightDevPage(page);
        try {
            await carta.goto();
            const dialog = browser(page);
            await openDirectory(page, directory.browserPath);
            await expect(entries(page)).toHaveCount(5);
            const crumbs = dialog.locator('.folder-breadcrumb');
            await expect(crumbs.last()).toHaveText(
                path.basename(directory.root),
            );

            // A trailing slash is accepted and the input shows the current path.
            await dialog.locator('.edit-path-button').click();
            const input = dialog.getByPlaceholder(pathInputPlaceholder);
            await expect(input).toHaveValue(
                new RegExp(`${path.basename(directory.root)}$`),
            );
            await input.fill(`${directory.browserPath}/nested-alpha/`);
            await input.press('Enter');
            await expectNames(page, ['inner.fits']);
            await expect(crumbs.last()).toHaveText('nested-alpha');

            // The parent breadcrumb returns to the generated folder.
            await crumbs.nth((await crumbs.count()) - 2).click();
            await expect(entries(page)).toHaveCount(5);

            // Refresh picks up a file added after the listing was fetched.
            copyFileSync(
                path.join(fixtureFolder, 'cube.fits'),
                path.join(directory.root, 'delta-new.fits'),
            );
            await expect(entries(page)).toHaveCount(5);
            await dialog
                .locator('.file-path')
                .locator('[data-icon="repeat"]')
                .click();
            await expectNames(page, [
                'nested-alpha',
                ...directory.files,
                'delta-new.fits',
            ]);

            // Folder click navigates; the loaded image comes from that folder.
            await dialog.getByText('nested-alpha', { exact: true }).click();
            await expect(entries(page)).toHaveText(['inner.fits']);
            await selectFile(page, 'inner.fits');
            await dialog
                .getByRole('button', { name: 'Load', exact: true })
                .click();
            await expect(dialog).toBeHidden();
            await expect
                .poll(() => getFrames(page))
                .toMatchObject([{ filename: 'inner.fits', channels: 1 }]);
            await viewerIsRendered(page);
        } finally {
            rmSync(directory.root, { recursive: true, force: true });
        }
    });

    test('Header search counts, cycles and clears matches', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        const dialog = browser(page);
        await openDirectory(page, fixtureBrowserPath);
        await filterBy(page, 'Fuzzy search', 'cube.fits');
        await selectFile(page, 'cube.fits');
        await dialog.getByRole('tab', { name: 'Header' }).click();
        await expect(dialog.getByTestId('header-entry-0')).toContainText(
            'SIMPLE',
        );

        const cards = primaryHeaderCards('cube.fits');
        const count = (text: string) =>
            cards.filter((card) => card.toLowerCase().includes(text)).length;
        expect(count('naxis')).toBe(4);
        expect(count('crval')).toBe(3);

        await dialog.getByTestId('file-info').hover();
        await dialog
            .locator('.header-search-button button[aria-haspopup]')
            .click();
        const search = page.locator('.header-search-input input');
        const iterator = page.locator('.header-search-iter');
        const [previous, next] = [
            page.locator('.header-search button').first(),
            page.locator('.header-search button').last(),
        ];

        await search.fill('naxis');
        await expect(iterator).toHaveText(`1 of ${count('naxis')}`);
        const highlights = dialog.locator(
            '.header-list .info-highlight, .header-list .info-highlight-selected',
        );
        // A highlight can span name and value elements, so join the spans.
        await expect
            .poll(async () =>
                (await highlights.allTextContents()).join('').toLowerCase(),
            )
            .toBe('naxis'.repeat(count('naxis')));
        const selected = dialog.locator(
            '.header-list .info-highlight-selected',
        );
        await expect
            .poll(async () =>
                (await selected.allTextContents()).join('').toLowerCase(),
            )
            .toBe('naxis');
        await next.click();
        await expect(iterator).toHaveText(`2 of ${count('naxis')}`);
        await previous.click();
        await previous.click();
        // Previous wraps from the first match to the last.
        await expect(iterator).toHaveText(
            `${count('naxis')} of ${count('naxis')}`,
        );
        await next.click();
        await expect(iterator).toHaveText(`1 of ${count('naxis')}`);

        // Search is case-insensitive and recounts as the text changes.
        await search.fill('CRVAL');
        await expect(iterator).toHaveText(`1 of ${count('crval')}`);

        await search.fill('no-such-header-text');
        await expect(iterator).toHaveText('0 of 0');
        await expect(previous).toBeDisabled();
        await expect(next).toBeDisabled();

        // The table button exports every header card as text.
        const download = page.waitForEvent('download');
        await dialog.locator('.header-search-button [data-icon="th"]').click();
        const file = await download;
        expect(file.suggestedFilename()).toMatch(/^cube\.fits-Header/);
        const exported = readFileSync(await file.path(), 'utf8')
            .trim()
            .split('\n');
        expect(exported[0]).toBe('# cube.fits');
        expect(exported.slice(1).map((line) => line.split(' = ')[0])).toEqual(
            cards.map((card) => card.slice(0, 8).trim()),
        );
        expect(exported).toContain('NAXIS3 = 5');

        // The header search does not change the selected file or its info.
        await dialog.getByRole('tab', { name: 'File Information' }).click();
        await expect(dialog.locator('.header-list')).toContainText(
            'Shape = [16, 16, 5]',
        );
    });

    test('The copied header has one line for each card, and the box has the same height for each tab', async ({
        page,
        context,
    }) => {
        page.setDefaultTimeout(10_000);
        await context.grantPermissions(['clipboard-read', 'clipboard-write']);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        const dialog = browser(page);
        await openDirectory(page, fixtureBrowserPath);
        await filterBy(page, 'Fuzzy search', 'cube.fits');
        await selectFile(page, 'cube.fits');
        const list = dialog.locator('.header-list');
        const copied = async (from: Locator, to: Locator) => {
            // A drag that starts on selected text would move the text.
            await page.evaluate(() => getSelection()?.removeAllRanges());
            const [start, end] = [
                await from.boundingBox(),
                await to.boundingBox(),
            ];
            await page.mouse.move(start!.x + 1, start!.y + start!.height / 2);
            await page.mouse.down();
            await page.mouse.move(
                end!.x + end!.width - 1,
                end!.y + end!.height / 2,
                { steps: 5 },
            );
            await page.mouse.up();
            await page.keyboard.press('ControlOrMeta+c');
            return page.evaluate(() => navigator.clipboard.readText());
        };

        await expect(list).toContainText('Shape = [16, 16, 5]');
        const few = (await list.boundingBox())!.height;
        await dialog.getByRole('tab', { name: 'Header' }).click();
        await expect(dialog.getByTestId('header-entry-0')).toContainText(
            'SIMPLE',
        );
        expect.soft((await list.boundingBox())!.height).toBe(few);

        const row = (i: number) => dialog.getByTestId(`header-entry-${i}`);
        const text = await copied(
            row(0).locator('.header-name'),
            row(3).locator('.header-value'),
        );
        expect(text.split('\n').map((line) => line.split(' = ')[0])).toEqual(
            primaryHeaderCards('cube.fits')
                .slice(0, 4)
                .map((card) => card.slice(0, 8).trim()),
        );
        // A part of one row stays as it is.
        const name = row(1).locator('.header-name');
        expect(await copied(name, name)).toBe('BITPIX');
    });

    test('The images that cannot be opened are listed with the reason, and the others open', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const root = mkdtempSync(
            path.join(path.dirname(fixtureFolder), 'damaged-'),
        );
        try {
            // The header of the second image is whole, but its pixels are cut off.
            const whole = readFileSync(
                path.join(fixtureFolder, 'multi-hdu.fits'),
            );
            writeFileSync(
                path.join(root, 'damaged.fits'),
                whole.subarray(0, whole.length - 2880 + 100),
            );
            const carta = new PlaywrightDevPage(page);
            await carta.goto();
            const dialog = browser(page);
            await openDirectory(
                page,
                `${path.posix.dirname(fixtureBrowserPath)}/${path.basename(root)}`,
            );
            await selectFile(page, 'damaged.fits');

            const list = dialog.getByTestId('unreadable-images');
            const line = list.getByRole('button', {
                name: '1 image of the file cannot be opened',
            });
            await expect(line).toHaveAttribute('aria-expanded', 'false');
            await expect(list).not.toContainText('damaged');
            await line.press('Enter');
            await expect(line).toHaveAttribute('aria-expanded', 'true');
            await expect(list).toContainText(
                'The data is incomplete or damaged',
            );
            // The exact reason of the backend
            await list.getByText('1', { exact: true }).focus();
            await expect(page.locator('.unreadable-reason')).toHaveText(
                /.{10}/,
            );
            await expect(dialog.locator('.file-info select')).toHaveCount(0);
            await dialog.getByRole('tab', { name: 'Header' }).click();
            await expect(list).toBeHidden();
            await dialog
                .getByRole('button', { name: 'Load', exact: true })
                .click();
            await expect(dialog).toBeHidden();
            await expect
                .poll(async () => (await getFrames(page)).length)
                .toBe(1);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test('HDU selector loads and appends the chosen extension', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        const dialog = browser(page);
        await openDirectory(page, fixtureBrowserPath);
        await filterBy(page, 'Fuzzy search', 'multi-hdu.fits');
        await selectFile(page, 'multi-hdu.fits');

        const hdu = dialog.locator('.file-info select');
        await expect(hdu.locator('option')).toHaveText(['0', '1: RAMP']);
        await expect(dialog.locator('.header-list')).toContainText(
            'Shape = [16, 16, 5]',
        );
        await hdu.selectOption('1');
        await expect(dialog.locator('.header-list')).toContainText(
            'Shape = [16, 16]',
        );
        await dialog.getByRole('tab', { name: 'Header' }).click();
        await expect(dialog.locator('.header-list')).toContainText(
            'EXTNAME = RAMP',
        );
        await dialog.getByRole('button', { name: 'Load', exact: true }).click();
        await expect(dialog).toBeHidden();
        await expect
            .poll(() => getFrames(page))
            .toMatchObject([
                {
                    filename: 'multi-hdu.fits.HDU_1_RAMP',
                    width: 16,
                    height: 16,
                    channels: 1,
                },
            ]);
        await viewerIsRendered(page);
        expect(await pixel(page, 8, 8)).toBeCloseTo(rampValue(8, 8), 5);
        expect(await pixel(page, 3, 12)).toBeCloseTo(rampValue(3, 12), 5);
        await settleViewer(page);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'multi-hdu-ramp-viewer.png',
            { maxDiffPixelRatio: 0.02 },
        );

        // Append the primary HDU of the same file next to the extension.
        await carta.selectMenuItem('File', 'Append Image');
        await expect(dialog).toBeVisible();
        await openDirectory(page, fixtureBrowserPath);
        await filterBy(page, 'Fuzzy search', 'multi-hdu.fits');
        await expectNames(page, ['multi-hdu.fits']);
        await selectFile(page, 'multi-hdu.fits');
        await dialog.getByRole('tab', { name: 'File Information' }).click();
        await expect(hdu).toBeVisible();
        await hdu.selectOption('0');
        await expect(dialog.locator('.header-list')).toContainText(
            'Shape = [16, 16, 5]',
        );
        await dialog
            .getByRole('button', { name: 'Append', exact: true })
            .click();
        await expect(dialog).toBeHidden();
        await expect
            .poll(() => getFrames(page))
            .toMatchObject([
                { filename: 'multi-hdu.fits.HDU_1_RAMP', channels: 1 },
                { filename: 'multi-hdu.fits', channels: 5 },
            ]);
        expect(await pixel(page, 8, 8)).toBeCloseTo(cubeValue(8), 5);
    });

    test('Batch spatial matching keeps the reference image fitted', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto(undefined, {
            imageMultiPanelEnabled: true,
            autoWCSMatching: 1,
        });
        await openDirectory(page, fixtureBrowserPath);
        await filterBy(page, 'Fuzzy search', 'match-wide-');
        await selectFile(page, 'match-wide-car.fits');
        await selectFile(page, 'match-wide-ait.fits', true);
        await browser(page)
            .getByRole('button', { name: 'Load selected', exact: true })
            .click();
        await expect(browser(page)).toBeHidden();
        await page.waitForFunction(() => {
            const app = (window as any).app;
            return (
                !app.isLoadingMultipleFiles &&
                app.frames.length === 2 &&
                app.frames[1].spatialReference === app.frames[0]
            );
        });
        // Both images are 16 x 16, but their sky centers differ by 10 degrees.
        const view = await page.evaluate(() => {
            const app = (window as any).app;
            const ref = app.frames[0];
            return {
                file: ref.filename,
                center: ref.center,
                size: (ref.zoomLevel * 16) / app.pixelRatio,
                extent: Math.min(ref.renderWidth, ref.renderHeight),
            };
        });
        expect(view.file).toBe('match-wide-car.fits');
        expect(view.center).toEqual({ x: 7.5, y: 7.5 });
        expect(view.size).toBeCloseTo(view.extent);
        await viewerIsRendered(page);
        await settleViewer(page);
        await expectSettledScreenshot(
            page,
            page.locator('#raster-canvas').first(),
            'batch-spatial-reference.png',
        );
    });

    test('Multiple selected files load together and offer combined actions', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        const dialog = browser(page);
        await openDirectory(page, fixtureBrowserPath);
        await filterBy(page, 'Fuzzy search', 'stokes.');
        await selectFile(page, 'stokes.I.fits');
        await expect(
            dialog.getByRole('button', { name: 'Load', exact: true }),
        ).toBeEnabled();
        await selectFile(page, 'stokes.Q.fits', true);
        const loadSelected = dialog.getByRole('button', {
            name: 'Load selected',
            exact: true,
        });
        await expect(loadSelected).toBeEnabled();
        for (const name of [
            'Load as hypercube',
            'Load as time series',
            'Load with RGB blending',
        ])
            await expect(
                dialog.getByRole('button', { name, exact: true }),
            ).toBeVisible();

        // Four selected files switch blending to multi-color; five hide hypercube.
        await selectFile(page, 'stokes.U.fits', true);
        await selectFile(page, 'stokes.V.fits', true);
        await expect(
            dialog.getByRole('button', {
                name: 'Load with multi-color blending',
                exact: true,
            }),
        ).toBeVisible();
        await expect(
            dialog.getByRole('button', {
                name: 'Load as hypercube',
                exact: true,
            }),
        ).toBeVisible();

        // Deselect back to two files and load them as separate frames.
        await selectFile(page, 'stokes.U.fits', true);
        await selectFile(page, 'stokes.V.fits', true);
        await expect(
            dialog.getByRole('button', {
                name: 'Load with RGB blending',
                exact: true,
            }),
        ).toBeVisible();
        await loadSelected.click();
        await expect(dialog).toBeHidden();
        await expect
            .poll(() =>
                getFrames(page).then((frames) =>
                    frames.map((frame) => frame.filename).sort(),
                ),
            )
            .toEqual(['stokes.I.fits', 'stokes.Q.fits']);
        await viewerIsRendered(page);
        const active = await page.evaluate(
            () => (window as any).app.activeFrame.filename,
        );
        expect(await pixel(page, 8, 8)).toBeCloseTo(
            cubeValue(8, active === 'stokes.Q.fits' ? 2 : 1),
            5,
        );
    });

    test('Image arithmetic composes an expression by click and loads its sum', async ({
        page,
    }) => {
        page.setDefaultTimeout(15_000);
        // Image arithmetic clears the filter, so use a short listing.
        const root = mkdtempSync(
            path.join(path.dirname(fixtureFolder), 'lel-'),
        );
        for (const name of ['cube.fits', 'single.fits', 'stokes.Q.fits'])
            copyFileSync(path.join(fixtureFolder, name), path.join(root, name));
        const carta = new PlaywrightDevPage(page);
        try {
            await carta.goto();
            const dialog = browser(page);
            await openDirectory(
                page,
                `${path.posix.dirname(fixtureBrowserPath)}/${path.basename(root)}`,
            );
            await filterBy(page, 'Fuzzy search', 'stokes.Q.fits');
            await expectNames(page, ['stokes.Q.fits']);

            await setInputMode(page, 'Image arithmetic');
            const expression = dialog.getByPlaceholder(
                'Enter an image arithmetic expression',
            );
            await expect(expression).toHaveValue('');
            // The filter is cleared, so every fixture is clickable.
            await selectFile(page, 'cube.fits');
            await expect(expression).toHaveValue('"cube.fits"');
            await expect(expression).toBeFocused();
            // Clicking another file without an operator replaces the operand.
            await selectFile(page, 'single.fits');
            await expect(expression).toHaveValue('"single.fits"');
            await expression.fill('"cube.fits"');
            await expression.press('End');
            await page.keyboard.type('+');
            await selectFile(page, 'stokes.Q.fits');
            await expect(expression).toHaveValue('"cube.fits"+"stokes.Q.fits"');
            const load = dialog.getByRole('button', {
                name: 'Load expression',
                exact: true,
            });
            await expect(load).toBeEnabled();

            // An incomplete expression is rejected without adding a frame.
            await expression.fill('"cube.fits"+');
            await load.click();
            await expect(dialog).toBeVisible();
            await expect(
                page
                    .locator('.bp6-alert, .bp6-toast')
                    .filter({ hasText: /error|fail|invalid/i })
                    .first(),
            ).toBeVisible();
            expect(await getFrames(page)).toEqual([]);
            const alertButton = page
                .locator('.bp6-alert')
                .getByRole('button')
                .first();
            if (await alertButton.isVisible().catch(() => false))
                await alertButton.click();

            // Enter loads a valid expression.
            await expression.fill('"cube.fits"+"stokes.Q.fits"');
            await expression.press('Enter');
            await expect(dialog).toBeHidden();
            await expect
                .poll(() => getFrames(page))
                .toMatchObject([
                    {
                        filename: '"cube.fits"+"stokes.Q.fits"',
                        width: 16,
                        height: 16,
                        channels: 5,
                    },
                ]);
            await expect(
                page.getByTestId('image-view-header-title'),
            ).toContainText('"cube.fits"+"stokes.Q.fits"');
            await viewerIsRendered(page);
            expect(await pixel(page, 8, 8)).toBeCloseTo(
                cubeValue(8) + cubeValue(8, 2),
                5,
            );
            // The NaN at (1, 1) propagates through the sum.
            expect(await pixel(page, 1, 1)).toBeNaN();
            await settleViewer(page);
            await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
                'image-arithmetic-sum-viewer.png',
                { maxDiffPixelRatio: 0.02 },
            );

            // List filtering restores the filter input.
            await carta.selectMenuItem('File', 'Append Image');
            await expect(dialog).toBeVisible();
            await setInputMode(page, 'Image arithmetic');
            await expression.fill('"cube.fits"*3');
            await dialog
                .getByRole('button', { name: 'Append expression', exact: true })
                .click();
            await expect(dialog).toBeHidden();
            await expect.poll(() => getFrames(page)).toHaveLength(2);
            expect(await pixel(page, 8, 8)).toBeCloseTo(3 * cubeValue(8), 5);
            await carta.selectMenuItem('File', 'Append Image');
            await setInputMode(page, 'List filtering');
            await expect(
                dialog.getByPlaceholder(filterPlaceholders['Fuzzy search']),
            ).toBeVisible();
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
