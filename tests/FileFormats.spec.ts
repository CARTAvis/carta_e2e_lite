import { expect, test, type Page } from '../fixtures';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
    checkMap,
    fixtureBrowserPath,
    fixtureFolder,
    generate,
    getFrames,
    open as openMomentGenerator,
    PlaywrightDevPage,
    pixel,
    renderedPixelRgb,
    renderedRgb,
} from '../utilities';

// fmt-ramp.fits (and its .gz/.fz copies), fmt-sci-*.fits: pixel (x, y, z) =
// (z + 1) * (x + 16 * y + 1) / 16, see test_data/create-formats.mjs.
// The first pixel of a FITS header is 1, and that of CARTA is 0.
const fromZero = (pixel: number | string) =>
    Number((Number(pixel) - 1).toFixed(6));

const rampValue = (x: number, y: number, z: number) =>
    ((z + 1) * (x + 16 * y + 1)) / 16;
// fmt-complex.image (test_data/create-casa-formats.py): amplitude 1 + x/4,
// phase (y - 7.5) * pi / 8 radians.
const complexValue = (x: number, y: number) => {
    const amplitude = 1 + x / 4;
    const phase = ((y - 7.5) * Math.PI) / 8;
    return {
        AMPLITUDE: amplitude,
        PHASE: phase,
        REAL: amplitude * Math.cos(phase),
        IMAG: amplitude * Math.sin(phase),
    };
};
// cube.fits (copied into fmt-casa-cube.image, which the PV/UV fixtures are cut
// from): channel z, pixel (x, y) = s[z] * (1 + y/16) with s = [1, 2, 4, 8, 16]
// and s = [-2, -1, 0, 1, 2] in column 2; pixel (1, 1) is NaN.
const cubeValue = (x: number, y: number, z: number) =>
    (x === 2 ? [-2, -1, 0, 1, 2][z] : [1, 2, 4, 8, 16][z]) * (1 + y / 16);
const SPEED_OF_LIGHT_KMS = 299792.458;
const ARCSEC_PER_RAD = (180 / Math.PI) * 3600;

const browser = (page: Page) => page.getByTestId('file-browser-dialog');
const infoList = (page: Page) => browser(page).locator('.header-list');

async function openFolder(page: Page, folder = fixtureBrowserPath) {
    const dialog = browser(page);
    await dialog.locator('.edit-path-button').click();
    const input = dialog.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await input.fill(folder);
    await input.press('Enter');
    await expect(input).toBeHidden();
}

// Select a file in the open File Browser and wait for its file info or error.
async function selectFile(page: Page, name: string) {
    const dialog = browser(page);
    const filter = dialog.getByPlaceholder(
        'Filter by filename with fuzzy search',
    );
    await filter.fill(name);
    await filter.press('Enter');
    await dialog
        .locator('.filename-cell .cell-text')
        .getByText(name, { exact: true })
        .click();
    await expect
        .poll(() =>
            page.evaluate((name) => {
                const store = (window as any).app.fileBrowserStore;
                if (store.isLoadingInfo || store.selectedFile?.name !== name)
                    return false;
                return Boolean(
                    store.responseErrorMessage || store.fileInfoExtended,
                );
            }, name),
        )
        .toBe(true);
}

async function startBrowser(page: Page) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await openFolder(page);
    return carta;
}

// File Information tab entries from the store, keyed by name.
async function computedEntries(page: Page) {
    return page.evaluate(() =>
        Object.fromEntries(
            (
                (window as any).app.fileBrowserStore.fileInfoExtended
                    ?.computedEntries ?? []
            ).map((entry: any) => [entry.name, entry.value]),
        ),
    ) as Promise<Record<string, string>>;
}

async function headerEntries(page: Page) {
    return page.evaluate(() =>
        (
            (window as any).app.fileBrowserStore.fileInfoExtended
                ?.headerEntries ?? []
        ).map((entry: any) => ({
            name: entry.name,
            value: entry.value,
            numericValue: entry.numericValue,
            comment: entry.comment,
        })),
    ) as Promise<
        Array<{
            name: string;
            value: string;
            numericValue?: number;
            comment?: string;
        }>
    >;
}

// Numbers in a file-info value such as `[1.0000, 1.0020] (GHz)`.
const numbers = (text: string | undefined) =>
    (text?.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi) ?? []).map(Number);

async function waitForRender(page: Page) {
    await expect
        .poll(async () => (await renderedRgb(page))[3], { timeout: 10_000 })
        .toBeGreaterThan(0);
}

// The image-ratio popup shows briefly after the viewer is resized.
async function viewerScreenshot(page: Page, name: string) {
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
    await expect(page.getByTestId('viewer-div')).toHaveScreenshot(name, {
        maxDiffPixelRatio: 0.02,
    });
}

async function loadSelected(page: Page, name: string, frameName = name) {
    await browser(page)
        .getByRole('button', { name: 'Load', exact: true })
        .click();
    await expect(browser(page)).toBeHidden();
    await expect
        .poll(async () => (await getFrames(page)).map((f) => f.filename))
        .toEqual([frameName]);
    await waitForRender(page);
}

async function setChannel(page: Page, channel: number) {
    await page.evaluate(
        (channel) => (window as any).app.activeFrame.setChannel(channel),
        channel,
    );
    await expect
        .poll(() =>
            page.evaluate(
                () => (window as any).app.activeFrame.requiredChannel,
            ),
        )
        .toBe(channel);
}

// Header numbers of fmt-ramp.fits (create-formats.mjs).
const ramp = {
    crval3: 1e9,
    cdelt3: 1e6,
    restfrq: 1e9,
    channels: 3,
    cdeltDeg: 0.001,
};
const radioVelocity = (frequency: number) =>
    SPEED_OF_LIGHT_KMS * (1 - frequency / ramp.restfrq);

function expectRampInfo(info: Record<string, string>) {
    const increment = Number((ramp.cdeltDeg * 3600).toFixed(6));
    expect(info).toMatchObject({
        'Data type': 'float',
        Shape: '[16, 16, 3] (RA, DEC, FREQ)',
        'Number of channels': String(ramp.channels),
        'Coordinate type': 'Right Ascension, Declination',
        Projection: 'SIN',
        'Image reference pixels': '[7, 7] (from 0)',
        'Image reference coords': '[12:00:00.0000, -030.00.00.0000]',
        'Image ref coords (deg)': '[180 deg, -30 deg]',
        'Pixel increment': `-${increment}", ${increment}"`,
        'Pixel unit': 'K',
        'Spectral frame': 'LSRK',
    });
}

function expectRampSpectralRange(info: Record<string, string>) {
    const first = ramp.crval3;
    const last = ramp.crval3 + (ramp.channels - 1) * ramp.cdelt3;
    const [f0, f1] = numbers(info['Frequency range']);
    expect(f0).toBeCloseTo(first / 1e9, 4);
    expect(f1).toBeCloseTo(last / 1e9, 4);
    const [v0, v1] = numbers(info['Velocity range']);
    expect(v0).toBeCloseTo(radioVelocity(first), 3);
    expect(v1).toBeCloseTo(radioVelocity(last), 3);
}

// Statistics of the whole fmt-ramp plane z (all 256 pixels are finite).
function rampStatistics(z: number) {
    const values = Array.from({ length: 256 }, (_, i) =>
        rampValue(i % 16, Math.floor(i / 16), z),
    );
    const n = values.length;
    const sum = values.reduce((a, b) => a + b, 0);
    const sumSq = values.reduce((a, b) => a + b * b, 0);
    return {
        NumPixels: n,
        Sum: sum,
        Mean: sum / n,
        StdDev: Math.sqrt((sumSq - (sum * sum) / n) / (n - 1)),
        Min: Math.min(...values),
        Max: Math.max(...values),
        RMS: Math.sqrt(sumSq / n),
        SumSq: sumSq,
    };
}

// .gz is read through CompressedFits (file info from headers only); .fz
// through cfitsio tile decompression in CartaFitsImage.
const compressed = [
    { name: 'fmt-ramp.fits.gz', hdu: '0' },
    { name: 'fmt-ramp.fits.fz', hdu: '1' },
] as const;

test.describe('Compressed FITS', () => {
    test.setTimeout(90_000);

    for (const { name, hdu } of compressed) {
        test(`${name} file info matches the uncompressed header`, async ({
            page,
        }) => {
            await startBrowser(page);
            await selectFile(page, name);
            const info = await computedEntries(page);
            expectRampInfo(info);
            expect(info.HDU).toBe(hdu);
            expect(info['Celestial frame']).toBe('FK5, J2000');
            // The gzip name entry and spectral range are expected failures below.
            if (name.endsWith('.fz')) {
                expect(info.Name).toBe(name);
                expectRampSpectralRange(info);
            }
            await expect(infoList(page)).toContainText(
                'Shape = [16, 16, 3] (RA, DEC, FREQ)',
            );
            await browser(page).getByRole('tab', { name: 'Header' }).click();
            await expect(infoList(page)).toContainText('NAXIS3 = 3');
            const headers = await headerEntries(page);
            const numeric = (key: string) =>
                headers.find((h) => h.name === key)?.numericValue;
            expect(numeric('NAXIS3')).toBe(3);
            expect(numeric('CRVAL3')).toBe(ramp.crval3);
            expect(numeric('CDELT3')).toBe(ramp.cdelt3);
            expect(numeric('CDELT1')).toBe(-ramp.cdeltDeg);
            // Tile-compression keywords (ZIMAGE, ZCMPTYPE, ...) are hidden.
            expect(headers.filter((h) => /^Z[A-Z]/.test(h.name))).toEqual([]);
        });
    }

    test('Infinite pixels look like pixels without a value', async ({
        page,
    }) => {
        // Only in carta-backend: they are sent as they are. The compression of
        // the tiles then makes a finite number of them, which gets a color.
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('fmt-infinite.fits');
        for (const [x, y] of [
            [4, 12],
            [12, 12],
            [4, 4],
        ])
            expect(await pixel(page, x, y)).toBeNaN();
        expect(await pixel(page, 12, 4)).toBeCloseTo(rampValue(12, 4, 0), 5);
        await expect
            .poll(async () => (await renderedPixelRgb(page, 12, 4))[3])
            .toBe(255);
        const missing = await renderedPixelRgb(page, 4, 4);
        expect(await renderedPixelRgb(page, 12, 4)).not.toEqual(missing);
        expect(await renderedPixelRgb(page, 4, 12)).toEqual(missing);
        expect(await renderedPixelRgb(page, 12, 12)).toEqual(missing);
    });

    test('A reference point that TAN cannot show is not used', async ({
        page,
    }) => {
        // PV1_1 = PV1_2 = 0 would put all positions 90 degrees away. The
        // frontend does not use these cards, so the backend must not either.
        const carta = await startBrowser(page);
        await selectFile(page, 'fmt-tan-reference.fits');
        const entries = await computedEntries(page);
        expect(entries['DEC range']).toMatch(/^\[-30\.00\..*, -29\.59\./);
        await carta.goto();
        await carta.loadImage('fmt-tan-reference.fits');
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.logStore.logEntries.map(
                        (entry: any) => entry.message,
                    ),
                ),
            )
            .toContainEqual(
                expect.stringContaining(
                    'The reference point in the header (PV1_1, PV1_2) is not possible in the projection TAN.',
                ),
            );
    });

    test('Gzip FITS file info names the file', async ({ page }) => {
        // Only in carta-backend: FileExtInfoLoader::AddInitialComputedEntries
        // (carta-backend src/FileList/FileExtInfoLoader.cc:579) adds the entry
        // as "Has Name" instead of "Name" for .gz files.
        await startBrowser(page);
        await selectFile(page, 'fmt-ramp.fits.gz');
        expect(await computedEntries(page)).toHaveProperty(
            'Name',
            'fmt-ramp.fits.gz',
        );
    });

    test('Gzip FITS file info reports the header frequency range', async ({
        page,
    }) => {
        // Only in carta-backend: for .gz files the spectral coordinate is built in
        // FileExtInfoLoader::AddComputedEntriesFromHeaders with the 1-based
        // CRPIX3 passed as casacore's 0-based reference pixel (carta-backend
        // src/FileList/FileExtInfoLoader.cc:1125), so the range starts one
        // channel early: [0.9990, 1.0010] GHz instead of [1.0000, 1.0020] GHz.
        // The direction coordinate subtracts 1 (line 1083) and .fz is right.
        await startBrowser(page);
        await selectFile(page, 'fmt-ramp.fits.gz');
        expectRampSpectralRange(await computedEntries(page));
    });

    for (const { name, hdu } of compressed) {
        test(`${name} loads its pixels and statistics`, async ({ page }) => {
            const carta = await startBrowser(page);
            await selectFile(page, name);
            // A frame from a non-primary HDU is named <file>.HDU_<n>.
            const frameName = hdu === '0' ? name : `${name}.HDU_${hdu}`;
            await loadSelected(page, name, frameName);
            expect(await getFrames(page)).toMatchObject([
                { filename: frameName, width: 16, height: 16, channels: 3 },
            ]);
            expect(await pixel(page, 0, 0)).toBe(rampValue(0, 0, 0));
            expect(await pixel(page, 13, 4)).toBe(rampValue(13, 4, 0));
            expect(
                await page.evaluate(() =>
                    Array.from(
                        (window as any).app.activeFrame.channelInfo.values,
                    ),
                ),
            ).toEqual([0, 1, 2].map((z) => ramp.crval3 + z * ramp.cdelt3));

            await carta.selectMenuItem('Widgets', 'Statistics Widget');
            const table = page
                .getByTestId('stats-0-content')
                .getByTestId('statistics-table');
            const cell = (row: string) =>
                table
                    .locator('tbody tr')
                    .filter({
                        has: page.getByRole('cell', {
                            name: row,
                            exact: true,
                        }),
                    })
                    .locator('td')
                    .nth(1);
            for (const z of [0, 2]) {
                await setChannel(page, z);
                // requiredChannel changes before the channel's tiles arrive,
                // so wait for the pixel value of the new channel.
                await expect
                    .poll(() => pixel(page, 13, 4))
                    .toBe(rampValue(13, 4, z));
                for (const [row, value] of Object.entries(rampStatistics(z))) {
                    await expect
                        .poll(async () =>
                            Number.parseFloat(await cell(row).innerText()),
                        )
                        .toBeCloseTo(value, 6);
                }
            }
            await expect(cell('Sum')).toContainText(' K');
        });
    }
});

test.describe('FITS Header Parsing', () => {
    test.setTimeout(60_000);

    test('Exponent notation and empty values reach file info and WCS', async ({
        page,
    }) => {
        await startBrowser(page);
        await selectFile(page, 'fmt-sci-notation.fits');
        const info = await computedEntries(page);
        // CDELT1 = -5e-05 deg and CDELT2 = 5.0E-05 deg are 0.18 arcsec.
        expect(info).toMatchObject({
            Shape: '[16, 16, 3] (GLON, GLAT, FREQ)',
            'Coordinate type': 'Longitude, Latitude',
            'Image ref coords (deg)': '[44.5 deg, 0.25 deg]',
            'Pixel increment': '-0.18", 0.18"',
            'Celestial frame': 'GALACTIC',
        });
        const [f0, f1] = numbers(info['Frequency range']);
        expect(f0).toBeCloseTo(1.5, 4);
        expect(f1).toBeCloseTo(1.502, 4);

        const headers = await headerEntries(page);
        const entry = (key: string) => headers.find((h) => h.name === key);
        expect(entry('CRVAL1')?.numericValue).toBe(44.5);
        expect(entry('CRVAL2')?.numericValue).toBe(0.25);
        expect(entry('CDELT1')?.numericValue).toBe(-5e-5);
        expect(entry('CDELT2')?.numericValue).toBe(5e-5);
        expect(entry('CRVAL3')?.numericValue).toBe(1.5e9);
        expect(entry('CDELT3')?.numericValue).toBe(1e6);
        expect(entry('RESTFRQ')?.numericValue).toBe(1.5e9);
        // The empty-string card keeps its key with an empty value.
        expect(entry('OBJECT')).toMatchObject({ value: '' });
        expect(entry('OBSERVER')).toBeDefined();
        await browser(page).getByRole('tab', { name: 'Header' }).click();
        await expect(infoList(page)).toContainText(
            'CRVAL3 = 1.500000000000E+09',
        );

        // The empty keys do not break the WCS (robot "empty header key").
        await loadSelected(page, 'fmt-sci-notation.fits');
        const wcs = await page.evaluate(() => {
            const frame = (window as any).app.activeFrame;
            const deg = (p: any) => ({
                x: (p.x * 180) / Math.PI,
                y: (p.y * 180) / Math.PI,
            });
            return {
                valid: frame.isValidWcs,
                reference: deg(frame.getCursorInfo({ x: 7, y: 7 }).posWCS),
                right: deg(frame.getCursorInfo({ x: 8, y: 7 }).posWCS),
                up: deg(frame.getCursorInfo({ x: 7, y: 8 }).posWCS),
                channels: Array.from(frame.channelInfo.values),
            };
        });
        expect(wcs.valid).toBe(true);
        // CRPIX 8 (1-based) is pixel 7; one pixel is 5e-5 deg.
        expect(wcs.reference.x).toBeCloseTo(44.5, 9);
        expect(wcs.reference.y).toBeCloseTo(0.25, 9);
        expect(wcs.right.x - wcs.reference.x).toBeCloseTo(-5e-5, 9);
        expect(wcs.up.y - wcs.reference.y).toBeCloseTo(5e-5, 9);
        expect(wcs.channels).toEqual([1.5e9, 1.501e9, 1.502e9]);
        expect(await pixel(page, 5, 9)).toBe(rampValue(5, 9, 0));
    });

    test('Undefined-value header card shows an empty value', async ({
        page,
    }) => {
        // Only in carta-backend: FileExtInfoLoader::AddEntriesFromHeaderStrings
        // (carta-backend src/FileList/FileExtInfoLoader.cc:295) takes
        // substr(0, slash_pos - 1); for `OBSERVER= / undefined value` the
        // slash is at 0, the length wraps to npos and the comment becomes the
        // value ("/ undefined value").
        await startBrowser(page);
        await selectFile(page, 'fmt-sci-notation.fits');
        const observer = (await headerEntries(page)).find(
            (h) => h.name === 'OBSERVER',
        );
        expect(observer).toMatchObject({
            value: '',
            comment: 'undefined value',
        });
    });

    test('FORTRAN D exponents in header cards are parsed', async ({ page }) => {
        // Only in carta-backend: FileExtInfoLoader::AddNumericHeaderEntry
        // (carta-backend src/FileList/FileExtInfoLoader.cc:393) converts with
        // std::stod, which stops at the D exponent that the FITS standard
        // allows: 4.45D+01 becomes 4.45, -5.0D-05 becomes -5, 1.5D+09 becomes
        // 1.5, and file info shows -18000" pixels.
        await startBrowser(page);
        await selectFile(page, 'fmt-sci-d-exponent.fits');
        const headers = await headerEntries(page);
        const numeric = (key: string) =>
            headers.find((h) => h.name === key)?.numericValue;
        expect({
            CRVAL1: numeric('CRVAL1'),
            CDELT1: numeric('CDELT1'),
            CRVAL3: numeric('CRVAL3'),
            RESTFRQ: numeric('RESTFRQ'),
        }).toEqual({
            CRVAL1: 44.5,
            CDELT1: -5e-5,
            CRVAL3: 1.5e9,
            RESTFRQ: 1.5e9,
        });
        expect((await computedEntries(page))['Pixel increment']).toBe(
            '-0.18", 0.18"',
        );
    });
});

test.describe('CASA Images', () => {
    test.setTimeout(90_000);

    test('Complex image loads as amplitude, phase, real and imaginary', async ({
        page,
    }) => {
        const name = 'fmt-complex.image';
        const carta = await startBrowser(page);
        const dialog = browser(page);
        await selectFile(page, name);
        expect(await computedEntries(page)).toMatchObject({
            Name: name,
            'Data type': 'Complex',
            Shape: '[16, 16, 1] (RA, DEC, FREQ)',
            'Pixel unit': 'Jy/beam',
        });
        // Complex images replace Load with a "Load as" menu.
        await expect(
            dialog.getByRole('button', { name: 'Load', exact: true }),
        ).toHaveCount(0);
        await dialog.getByRole('button', { name: 'Load as' }).click();
        await expect(
            page.locator('.bp6-popover-content').getByRole('menuitem'),
        ).toHaveText(['Amplitude', 'Phase', 'Real', 'Imaginary']);
        await page.keyboard.press('Escape');

        const points = [
            [3, 2],
            [12, 13],
            [0, 7],
        ] as const;
        for (const [label, expression] of [
            ['Amplitude', 'AMPLITUDE'],
            ['Phase', 'PHASE'],
            ['Real', 'REAL'],
            ['Imaginary', 'IMAG'],
        ] as const) {
            if (!(await dialog.isVisible())) {
                await carta.selectMenuItem('File', 'Open Image');
                await openFolder(page);
                await selectFile(page, name);
            }
            await dialog.getByRole('button', { name: 'Load as' }).click();
            await page
                .getByRole('menuitem', { name: label, exact: true })
                .click();
            await expect(dialog).toBeHidden();
            await expect
                .poll(async () =>
                    (await getFrames(page)).map((f) => f.filename),
                )
                .toEqual([`${expression}("${name}")`]);
            await waitForRender(page);
            for (const [x, y] of points)
                expect(await pixel(page, x, y)).toBeCloseTo(
                    complexValue(x, y)[expression],
                    5,
                );
            // Phase runs along y and amplitude along x.
            if (expression === 'PHASE' || expression === 'AMPLITUDE')
                await viewerScreenshot(
                    page,
                    `complex-${expression.toLowerCase()}-viewer.png`,
                );
        }

        // Append as adds the chosen component next to the open image.
        await carta.selectMenuItem('File', 'Append Image');
        await openFolder(page);
        await selectFile(page, name);
        await dialog.getByRole('button', { name: 'Append as' }).click();
        await page.getByRole('menuitem', { name: 'Real', exact: true }).click();
        await expect(dialog).toBeHidden();
        await expect
            .poll(async () => (await getFrames(page)).map((f) => f.filename))
            .toEqual([`IMAG("${name}")`, `REAL("${name}")`]);
        await waitForRender(page);
        expect(await pixel(page, 12, 13)).toBeCloseTo(
            complexValue(12, 13).REAL,
            5,
        );
    });

    test('Integer image reports an unsupported data type and the browser recovers', async ({
        page,
    }) => {
        // casacore's ImageOpener cannot open Int or Bool PagedImages, so CARTA
        // refuses them (the robot integer and boolean cases are "Not yet
        // supported").
        await startBrowser(page);
        await selectFile(page, 'fmt-int.image');
        const dialog = browser(page);
        await expect(dialog.getByText('Cannot open file!')).toBeVisible();
        await expect(
            dialog.getByText(/Image data type not supported\./),
        ).toBeVisible();
        await expect(
            dialog.getByRole('button', { name: 'Load', exact: true }),
        ).toBeDisabled();
        await selectFile(page, 'fmt-casa-cube.image');
        expect((await computedEntries(page))['Data type']).toBe('float');
        await loadSelected(page, 'fmt-casa-cube.image');
        expect(await pixel(page, 4, 9)).toBeCloseTo(cubeValue(4, 9, 0), 6);
    });

    test('CASA PV image file info and pixels follow the cut', async ({
        page,
    }) => {
        // ia.pv cut row 8 from x = 2 to 13 of fmt-casa-cube.image: 12 pixels,
        // 0.001 deg apart, offset 0 at pixel index 5 (casatools).
        await startBrowser(page);
        await selectFile(page, 'fmt-casa-pv.image');
        const info = await computedEntries(page);
        expect(info).toMatchObject({
            Shape: '[12, 5] (OFFSET, FREQ)',
            'Number of channels': '5',
            'Coordinate type': 'Offset, Frequency',
            'Image reference pixels': '[5, 0] (from 0)',
            'Pixel unit': 'K',
        });
        expect(numbers(info['Pixel increment'])[0]).toBeCloseTo(3.6, 4);
        expect(numbers(info['Image reference coords'])).toEqual([0, 1e9]);
        await loadSelected(page, 'fmt-casa-pv.image');
        expect(
            await page.evaluate(
                () => (window as any).app.activeFrame.isPVImage,
            ),
        ).toBe(true);
        expect((await getFrames(page))[0]).toMatchObject({
            width: 12,
            height: 5,
            channels: 1,
        });
        // PV pixel (i, z) is cube pixel (2 + i, 8) in channel z.
        for (const [i, z] of [
            [0, 0],
            [0, 4],
            [5, 1],
            [11, 3],
        ] as const)
            expect(await pixel(page, i, z)).toBeCloseTo(
                cubeValue(2 + i, 8, z),
                5,
            );
    });

    test('CASA UV image file info and amplitudes follow the FFT', async ({
        page,
    }) => {
        // fmt-casa-uv.image is |FFT| of cube.fits channel 0 (masked NaN = 0).
        const plane = Array.from({ length: 16 }, (_, y) =>
            Array.from({ length: 16 }, (_, x) =>
                x === 1 && y === 1 ? 0 : cubeValue(x, y, 0),
            ),
        );
        const amplitude = (u: number, v: number) => {
            let re = 0;
            let im = 0;
            for (let y = 0; y < 16; y++)
                for (let x = 0; x < 16; x++) {
                    const angle = (-2 * Math.PI * (u * x + v * y)) / 16;
                    re += plane[y][x] * Math.cos(angle);
                    im += plane[y][x] * Math.sin(angle);
                }
            return Math.hypot(re, im);
        };
        // One uv cell is 1 / (16 * 0.001 deg in radians) wavelengths.
        const cell = 1 / ((16 * 0.001 * Math.PI) / 180);
        await startBrowser(page);
        await selectFile(page, 'fmt-casa-uv.image');
        const info = await computedEntries(page);
        expect(info).toMatchObject({
            Shape: '[16, 16] (UU, VV)',
            'Coordinate type': 'UU, VV',
            'Image reference pixels': '[8, 8] (from 0)',
            'Image reference coords': '[0 lambda, 0 lambda]',
        });
        const [du, dv] = numbers(info['Pixel increment']);
        expect(du).toBeCloseTo(-cell, 1);
        expect(dv).toBeCloseTo(cell, 1);
        await loadSelected(page, 'fmt-casa-uv.image');
        expect(
            await page.evaluate(
                () => (window as any).app.activeFrame.isUVImage,
            ),
        ).toBe(true);
        // Pixel 8 (0-based) is the zero-spacing cell.
        for (const [u, v] of [
            [0, 0],
            [1, 0],
            [0, 1],
            [-3, 2],
        ] as const)
            expect(await pixel(page, 8 + u, 8 + v)).toBeCloseTo(
                amplitude(u, v),
                3,
            );
        await viewerScreenshot(page, 'casa-uv-viewer.png');
    });
});

// MIRIAD header items: a 16-byte record (15-char name, item size byte), then a
// 4-byte type (1 text, 2 int, 4 real, 5 double), doubles aligned to 8 bytes,
// each item padded to 16 bytes.
function readMiriadHeader(dir: string) {
    const data = readFileSync(path.join(dir, 'header'));
    const items: Record<string, string | number> = {};
    for (let offset = 0; offset + 16 <= data.length;) {
        const name = data
            .toString('latin1', offset, offset + 15)
            .replace(/\0[\s\S]*$/, '');
        const size = data[offset + 15];
        const body = offset + 16;
        const type = data.readInt32BE(body);
        if (type === 1)
            items[name] = data
                .toString('latin1', body + 4, body + size)
                .replace(/[\0\xff][\s\S]*$/, '');
        else if (type === 2) items[name] = data.readInt32BE(body + 4);
        else if (type === 4) items[name] = data.readFloatBE(body + 4);
        else if (type === 5) items[name] = data.readDoubleBE(body + 8);
        offset = body + Math.ceil(size / 16) * 16;
    }
    return items;
}

test.describe('MIRIAD', () => {
    test.setTimeout(60_000);

    test('MIRIAD image file info matches its header items and pixels load', async ({
        page,
    }) => {
        const name = 'fmt-Gaussian_SE_CAR.miriad';
        const dir = path.join(fixtureFolder, name);
        const h = readMiriadHeader(dir);
        const deg = (rad: number) => (rad * 180) / Math.PI;
        // The image item is a 4-byte header, then big-endian float32, x fastest.
        const image = readFileSync(path.join(dir, 'image'));
        const value = (x: number, y: number) =>
            image.readFloatBE(4 + 4 * (y * Number(h.naxis1) + x));
        const ctype = (axis: number) => String(h[`ctype${axis}`]).split('-')[0];

        await startBrowser(page);
        await selectFile(page, name);
        const info = await computedEntries(page);
        expect(info).toMatchObject({
            Name: name,
            'Data type': 'float',
            Shape: `[${h.naxis1}, ${h.naxis2}, ${h.naxis3}, ${h.naxis4}] (${[1, 2, 3, 4].map(ctype).join(', ')})`,
            'Number of channels': String(h.naxis3),
            'Number of polarizations': String(h.naxis4),
            Projection: String(h.ctype1).slice(-3),
            'Image reference pixels': `[${fromZero(h.crpix1)}, ${fromZero(h.crpix2)}] (from 0)`,
            'Pixel unit': h.bunit,
            'Celestial frame': `FK5, J${Number(h.epoch).toFixed(0)}`,
            'Stokes coverage': '[I]',
        });
        const [ra, dec] = numbers(info['Image ref coords (deg)']);
        expect(ra).toBeCloseTo(deg(Number(h.crval1)), 6);
        expect(dec).toBeCloseTo(deg(Number(h.crval2)), 6);
        const [dx, dy] = numbers(info['Pixel increment']);
        expect(dx).toBeCloseTo(Number(h.cdelt1) * ARCSEC_PER_RAD, 6);
        expect(dy).toBeCloseTo(Number(h.cdelt2) * ARCSEC_PER_RAD, 6);
        // MIRIAD stores frequencies in GHz.
        expect(numbers(info.Frequency)[0]).toBeCloseTo(Number(h.crval3), 4);

        await loadSelected(page, name);
        expect((await getFrames(page))[0]).toMatchObject({
            width: h.naxis1,
            height: h.naxis2,
            channels: 1,
            unit: h.bunit,
        });
        for (const [x, y] of [
            [200, 200],
            [210, 190],
            [150, 260],
        ] as const)
            expect(await pixel(page, x, y, true)).toBeCloseTo(value(x, y), 6);
        await viewerScreenshot(page, 'miriad-viewer.png');
    });
});

// Header cards of a generated FITS fixture (primary HDU).
function fitsCards(file: string) {
    const data = readFileSync(path.join(fixtureFolder, file));
    const cards: Record<string, string | number> = {};
    for (let offset = 0; ; offset += 80) {
        const card = data.toString('ascii', offset, offset + 80);
        const key = card.slice(0, 8).trim();
        if (key === 'END') break;
        const raw = card.slice(10).split('/')[0].trim();
        cards[key] = raw.startsWith("'")
            ? raw.slice(1, raw.lastIndexOf("'")).trim()
            : Number(raw);
    }
    return cards;
}

test.describe('File Information', () => {
    test.setTimeout(60_000);

    test('FITS PV image file info lists offset and frequency axes', async ({
        page,
    }) => {
        const c = fitsCards('wcs-pv-clean.fits');
        await startBrowser(page);
        await selectFile(page, 'wcs-pv-clean.fits');
        const info = await computedEntries(page);
        expect(info).toMatchObject({
            Shape: `[${c.NAXIS1}, ${c.NAXIS2}] (${c.CTYPE1}, ${c.CTYPE2})`,
            'Number of channels': String(c.NAXIS2),
            'Coordinate type': `${c.CTYPE1}, ${c.CTYPE2}`,
            'Image reference pixels': `[${fromZero(c.CRPIX1)}, ${fromZero(c.CRPIX2)}] (from 0)`,
            'Pixel unit': c.BUNIT,
            'Spectral frame': c.SPECSYS,
        });
        expect(numbers(info['Image reference coords'])).toEqual([
            Number(c.CRVAL1),
            Number(c.CRVAL2),
        ]);
        expect(numbers(info['Pixel increment'])).toEqual([
            Number(c.CDELT1),
            Number(c.CDELT2),
        ]);
        const last =
            Number(c.CRVAL2) +
            (Number(c.NAXIS2) - Number(c.CRPIX2)) * Number(c.CDELT2);
        const [f0, f1] = numbers(info['Frequency range']);
        expect(f0).toBeCloseTo(Number(c.CRVAL2) / 1e9, 4);
        expect(f1).toBeCloseTo(last / 1e9, 4);
        await expect(infoList(page)).toContainText(
            `Coordinate type = ${c.CTYPE1}, ${c.CTYPE2}`,
        );
        await loadSelected(page, 'wcs-pv-clean.fits');
        expect(
            await page.evaluate(
                () => (window as any).app.activeFrame.isPVImage,
            ),
        ).toBe(true);
    });

    test('Stokes cube file info lists four polarizations', async ({ page }) => {
        const c = fitsCards('iquv.fits');
        // FITS Stokes codes 1..4 are I, Q, U, V.
        const stokes = Array.from(
            { length: Number(c.NAXIS4) },
            (_, i) =>
                ['I', 'Q', 'U', 'V'][
                    Number(c.CRVAL4) - 1 + i * Number(c.CDELT4)
                ],
        );
        await startBrowser(page);
        await selectFile(page, 'iquv.fits');
        expect(await computedEntries(page)).toMatchObject({
            Shape: `[${c.NAXIS1}, ${c.NAXIS2}, ${c.NAXIS3}, ${c.NAXIS4}] (RA, DEC, FREQ, STOKES)`,
            'Number of channels': String(c.NAXIS3),
            'Number of polarizations': String(c.NAXIS4),
            'Stokes coverage': `[${stokes.join(', ')}]`,
        });
        await expect(infoList(page)).toContainText(
            'Stokes coverage = [I, Q, U, V]',
        );
    });

    test('Axis-swapped cube file info puts the spectral axis first', async ({
        page,
    }) => {
        const c = fitsCards('wcs-swapped-clean.fits');
        await startBrowser(page);
        await selectFile(page, 'wcs-swapped-clean.fits');
        const info = await computedEntries(page);
        expect(info).toMatchObject({
            Shape: `[${c.NAXIS1}, ${c.NAXIS2}, ${c.NAXIS3}] (FREQ, RA, DEC)`,
            'Number of channels': String(c.NAXIS1),
            'Coordinate type': 'FREQ, Right Ascension',
            'Image reference pixels': `[${fromZero(c.CRPIX1)}, ${fromZero(c.CRPIX2)}] (from 0)`,
        });
        const [df, dra] = numbers(info['Pixel increment']);
        expect(df).toBeCloseTo(Number(c.CDELT1), 2);
        expect(dra).toBeCloseTo(Number(c.CDELT2) * 3600, 6);
        await expect(infoList(page)).toContainText(
            'Shape = [5, 16, 16] (FREQ, RA, DEC)',
        );
    });
});

test.describe('Non-FITS Moments', () => {
    test.setTimeout(90_000);

    test('Moment 0 of a CASA cube matches the channel sum', async ({
        page,
    }) => {
        // fmt-casa-cube.image holds the cube.fits pixels read by the CASA
        // loader; with Channel coordinates moment 0 is the channel sum.
        await openMomentGenerator(page, 'fmt-casa-cube.image');
        const [map] = await generate(page, ['0'], 'fmt-casa-cube.image');
        expect(map.filename).toBe('fmt-casa-cube.image.moment.integrated');
        await checkMap(page, map, '0');
    });
});
