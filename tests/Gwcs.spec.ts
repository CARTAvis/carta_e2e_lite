import { expect, test, type Page } from '../fixtures';
import { fixtureBrowserPath, PlaywrightDevPage } from '../utilities';

// Small files with the coordinates of the gwcs package. test_data/gwcs/make.py makes them and expected.json, without CARTA.
const folder = `${fixtureBrowserPath}/gwcs`;

const run = <T>(page: Page, code: string) =>
    page.evaluate(
        (code) =>
            new Function('app', `return (async () => ${code})()`)(
                (window as any).app,
            ),
        code,
    ) as Promise<T>;
const settled = (page: Page) =>
    expect
        .poll(() => run(page, 'app.pendingDrawing'), { timeout: 15_000 })
        .toEqual([]);

async function open(page: Page, file: string, hdu: string) {
    await run(page, 'app.fileBrowserStore.hideFileBrowser()');
    await run(
        page,
        `app.appendFile('${folder}', '${file}', '${hdu}', false, true, true).then(() => {})`,
    );
    await settled(page);
}

/** What the user reads below the pointer at a pixel: both coordinates and the value. */
async function readAt(page: Page, x: number, y: number) {
    await run(
        page,
        `{ const f = app.activeFrame; f.setCursorPosition({x: ${x}, y: ${y}}); f.updateCursorRegion({x: ${x}, y: ${y}}); }`,
    );
    const value = () =>
        run<(string | number)[]>(
            page,
            `{ const {cursorInfo: c, cursorValue: v} = app.activeFrame; return [v.position.x, v.position.y, c.infoWCS.x, c.infoWCS.y, v.value]; }`,
        );
    await expect.poll(async () => (await value()).slice(0, 2)).toEqual([x, y]);
    const [, , wcsX, wcsY, pixel] = await value();
    return { x: Number(wcsX), y: Number(wcsY), pixel: Number(pixel) };
}

test.beforeEach(async ({ page }) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
});

test('A Roman file opens with its data, unit, time and coordinates', async ({
    page,
}) => {
    // The browser is open at the start.
    const browser = page.getByTestId('file-browser-dialog');
    await browser.locator('.edit-path-button').click();
    const path = browser.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await path.fill(folder);
    await path.press('Enter');
    const row = browser
        .locator('.filename-cell .cell-text')
        .getByText('roman-like.asdf', { exact: true });
    await row.click();
    await expect(browser.getByText('ASDF', { exact: true })).toBeVisible();
    // The first array of the file is chosen.
    await expect(browser.locator('.header-list')).toContainText('HDU = data');
    // The header is a tree of the metadata of the file, and has no card that CARTA makes.
    await browser.getByRole('tab', { name: 'Header' }).click();
    const list = browser.locator('.header-list');
    const group = browser.getByTestId('header-group-exposure');
    await expect(group).toHaveText('exposure (2)');
    await expect(list).toContainText('telescope = ROMAN');
    await expect(list).not.toContainText('CTYPE1');
    await expect(list).not.toContainText('start_time');
    await group.click();
    await expect(list).toContainText('start_time = 2027-05-01T12:00:00');
    await group.click();
    await expect(list).not.toContainText('start_time');
    // The search opens the group of the text that it finds.
    await browser.getByTestId('file-info').hover();
    await browser
        .locator('.header-search-button button[aria-haspopup]')
        .click();
    await page.locator('.header-search-input input').fill('139.8');
    await expect(page.locator('.header-search-iter')).toHaveText('1 of 1');
    await expect(browser.locator('.info-highlight-selected')).toHaveText(
        '139.8',
    );
    await browser.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(browser).toBeHidden();
    await settled(page);
    expect(
        await run(
            page,
            `{ const f = app.activeFrame; return [f.filename, f.headerUnit, f.isValidWcs, f.obsTimeMjdUtc]; }`,
        ),
    ).toEqual(['roman-like.asdf.HDU_data', 'DN/s', true, 61526.5]);

    for (const [x, y, ra, dec] of [
        [0, 0, 80.50049943237174, 20.248917722919636],
        [40, 12, 80.4995670196115, 20.24984645728031],
        [63, 47, 80.49948783847161, 20.251123926658657],
    ]) {
        const sky = await run<{ x: number; y: number }>(
            page,
            `app.activeFrame.getCursorInfo({x: ${x}, y: ${y}}).posWCS`,
        );
        expect(((sky.x * 180) / Math.PI + 360) % 360).toBeCloseTo(ra, 7);
        expect((sky.y * 180) / Math.PI).toBeCloseTo(dec, 7);
    }
    const source = await readAt(page, 40, 12);
    expect(source.pixel).toBeGreaterThan((await readAt(page, 0, 0)).pixel);
    expect((await readAt(page, 7, 5)).pixel).toBeNaN();
    await open(page, 'roman-like.asdf', 'dq');
    expect((await readAt(page, 7, 5)).pixel).toBe(1);
});

test('The spectrum of a slit has the wavelength of each pixel, also after a change to frequency and in a workspace', async ({
    page,
}) => {
    // Each pixel of WAVELENGTH has its wavelength as its value.
    await open(page, 'one-slit_s2d.fits', '3');
    for (const [y, wavelength] of [
        [0, 12],
        [1, 11.896],
        [15, 9.6],
        [29, 5.736],
    ]) {
        const read = await readAt(page, 7, y);
        expect(read.x, 'the middle of the slit').toBe(0);
        expect(read.y).toBeCloseTo(wavelength, 4);
        expect(read.pixel).toBeCloseTo(wavelength, 4);
    }
    const step = (await readAt(page, 14, 3)).x - (await readAt(page, 13, 3)).x;
    expect(step).toBeCloseTo(0.10182337648444885, 4);

    await run(page, `app.activeFrame.setSpectralCoordinate('Frequency (GHz)')`);
    const frequency = 299792.458 / 12;
    await expect
        .poll(async () => (await readAt(page, 7, 0)).y / frequency)
        .toBeCloseTo(1, 5);

    const name = `e2e-slit-${test.info().workerIndex}-${Date.now()}`;
    try {
        expect(await run(page, `app.saveWorkspace('${name}')`)).toBe(true);
        await new PlaywrightDevPage(page).goto();
        await run(page, `{ await app.loadWorkspace('${name}'); }`);
        await settled(page);
        expect((await readAt(page, 7, 0)).y / frequency).toBeCloseTo(1, 5);
        expect((await readAt(page, 7, 0)).pixel).toBeCloseTo(12, 5);
    } finally {
        await run(page, `{ await app.apiService.clearWorkspace('${name}'); }`);
    }
});

test('Each slit of a file has its own coordinates, and a region measures its spectrum', async ({
    page,
}) => {
    await open(page, 'two-slits_s2d.fits', '1');
    expect((await readAt(page, 0, 5)).x).toBeCloseTo(1, 5);
    expect((await readAt(page, 29, 5)).x).toBeCloseTo(1.7105, 4);
    const line = (await readAt(page, 10, 5)).pixel;
    expect(line).toBeGreaterThan((await readAt(page, 14, 5)).pixel);

    await open(page, 'two-slits_s2d.fits', '4');
    expect((await readAt(page, 0, 4)).x).toBeCloseTo(2, 5);
    expect((await readAt(page, 39, 4)).x).toBeCloseTo(3.2363, 4);

    const brightest = await run<number>(
        page,
        `{ const f = app.activeFrame; const r = f.regionSet.addRectangularRegion({x: 10, y: 4}, 3, 3); f.regionSet.setFocusedRegion(r); const p = await app.regionAnalyses.calculate({kind: 'statistics', frame: f, channel: 0, stokes: 0, region: {shape: r, owner: f}}).result; return p.result.max; }`,
    );
    expect(brightest).toBeCloseTo((await readAt(page, 10, 4)).pixel, 4);
});
