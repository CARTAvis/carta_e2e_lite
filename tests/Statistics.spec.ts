import { readFile } from 'node:fs/promises';

import { test, expect, type Locator, type Page } from '../fixtures';
import {
    PlaywrightDevPage,
    pixel,
    open,
    control,
    waitForPaint,
} from '../utilities';

async function checkDerivedStatistics(table: Locator, scale = 1) {
    const samples = Array.from({ length: 256 }, (_, index) => {
        const x = index % 16;
        const y = Math.floor(index / 16);
        return x === 1 && y === 1
            ? NaN
            : (x === 2 ? -2 : 1) * (1 + y / 16) * scale;
    }).filter(Number.isFinite);
    const sum = samples.reduce((total, value) => total + value, 0);
    const sumSq = samples.reduce((total, value) => total + value ** 2, 0);
    const expected = {
        RMS: Math.sqrt(sumSq / samples.length),
        StdDev: Math.sqrt(
            (sumSq - sum ** 2 / samples.length) / (samples.length - 1),
        ),
        SumSq: sumSq,
        Extrema: Math.min(...samples),
        FluxDensity: sum * 3.6 ** 2,
    };
    for (const [name, value] of Object.entries(expected)) {
        const cell = table
            .locator('tbody tr')
            .filter({
                has: table.page().getByRole('cell', { name, exact: true }),
            })
            .locator('td')
            .nth(1);
        await expect
            .poll(async () => Number.parseFloat(await cell.innerText()))
            .toBeCloseTo(value, 7);
    }
    // With Kelvin units CARTA integrates over the 3.6-arcsecond pixels,
    // rather than applying a Jy/beam conversion.
}

async function createFullImageRegion(page: Page, filename: string) {
    await expect(
        page.locator('.region-stage > .konvajs-content > canvas').last(),
    ).toBeVisible();
    await expect
        .poll(() =>
            page.evaluate(
                (name) =>
                    (window as any).app.frames.some(
                        (frame: any) => frame.filename === name,
                    ),
                filename,
            ),
        )
        .toBe(true);
    await page.evaluate(async (name) => {
        const frame = (window as any).app.frames.find(
            (candidate: any) => candidate.filename === name,
        );
        // addRegionAsync uses a rectangle center and size; these coordinates
        // cover the full 16x16 mock image deterministically.
        await frame.regionSet.addRegionAsync(3, [
            { x: 8, y: 8 },
            { x: 16, y: 16 },
        ]);
    }, filename);
}

async function createPartialImageRegion(page: Page, canvas: Locator) {
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();

    await page.getByTestId('rectangle-region-shortcut-button').click();
    await canvas.dragTo(canvas, {
        sourcePosition: { x: box!.width * 0.25, y: box!.height * 0.25 },
        targetPosition: { x: box!.width * 0.75, y: box!.height * 0.75 },
    });
}

test.describe('Statistics Widget', () => {
    test('Shows values for regions from multiple images', async ({
        page,
    }, testInfo) => {
        const carta = new PlaywrightDevPage(page);

        await carta.goto();
        await carta.loadImage('cube.fits');
        await createFullImageRegion(page, 'cube.fits');

        await carta.loadImage('iquv.fits', true);
        await createFullImageRegion(page, 'iquv.fits');

        await carta.selectMenuItem('Widgets', 'Statistics Widget');
        const widget = page.getByTestId('stats-0-content');
        const table = widget.getByTestId('statistics-table');
        const image = widget.getByTestId('image-dropdown');
        const region = widget.getByTestId('region-dropdown');

        await expect(table).toBeVisible();
        await expect(table.locator('tbody tr')).toHaveCount(10);

        const value = (name: string) =>
            table
                .locator('tbody tr')
                .filter({ hasText: new RegExp(`^${name}`) })
                .locator('td')
                .nth(1);

        await image.selectOption('0');
        await region.selectOption('1');
        await expect(value('NumPixels')).toHaveText(
            '2.550000000000e+2 pixel(s)',
        );
        await expect(value('Sum')).toHaveText('3.044375000000e+2 K');
        await expect(value('Mean')).toHaveText('1.193872549020e+0 K');
        await expect(value('Min')).toHaveText('-3.875000000000e+0 K');
        await expect(value('Max')).toHaveText('1.937500000000e+0 K');
        await checkDerivedStatistics(table);

        await image.selectOption('1');
        await region.selectOption('2');
        await expect(value('NumPixels')).toHaveText(
            '2.550000000000e+2 pixel(s)',
        );
        await expect(value('Sum')).toHaveText('3.044375000000e+2 K');

        const stokes = widget.getByTestId('polarization-dropdown');
        await stokes.selectOption({ label: 'Stokes Q' });
        await expect(value('Sum')).toHaveText('6.088750000000e+2 K');
        await expect(value('Mean')).toHaveText('2.387745098039e+0 K');
        await expect(value('Min')).toHaveText('-7.750000000000e+0 K');
        await expect(value('Max')).toHaveText('3.875000000000e+0 K');
        await checkDerivedStatistics(table, 2);
        // A widget's pinned Stokes selection must not change the viewer plane.
        expect(await pixel(page, 8, 8, true)).toBeCloseTo(1.5, 5);
        await testInfo.attach('statistics-stokes-q.png', {
            body: await page.screenshot(),
            contentType: 'image/png',
        });
    });

    test('Shows values for a non-full image region', async ({
        page,
    }, testInfo) => {
        const carta = new PlaywrightDevPage(page);

        await carta.goto();
        await carta.loadImage('cube.fits');
        const canvas = page
            .locator('.region-stage > .konvajs-content > canvas')
            .first();
        await createPartialImageRegion(page, canvas);

        await carta.selectMenuItem('Widgets', 'Statistics Widget');
        const widget = page.getByTestId('stats-0-content');
        const table = widget.getByTestId('statistics-table');
        const region = widget.getByTestId('region-dropdown');

        await expect(table).toBeVisible();
        await region.selectOption('1');
        await expect(region).toHaveValue('1');
        const value = (name: string) =>
            table
                .locator('tbody tr')
                .filter({ hasText: new RegExp(`^${name}`) })
                .locator('td')
                .nth(1);

        await expect(value('NumPixels')).toHaveText(
            '1.680000000000e+2 pixel(s)',
        );
        await expect(value('Sum')).toHaveText('2.103750000000e+2 K');
        await expect(value('Mean')).toHaveText('1.252232142857e+0 K');
        await expect(value('Min')).toHaveText('-3.875000000000e+0 K');
        await expect(value('Max')).toHaveText('1.937500000000e+0 K');
        expect(await pixel(page, 8, 8, true)).toBeCloseTo(1.5, 5);
        await testInfo.attach('statistics-partial-region.png', {
            body: await page.screenshot(),
            contentType: 'image/png',
        });
    });
});

// iquv.fits: I, Q, U, V = 1, 2, 3, 4 x v, where at channel z
// v(x, y) = spectrum(x)[z] * (1 + y/16), spectrum = [-2,-1,0,1,2] for column
// x = 2 and [1,2,4,8,16] elsewhere, with a NaN at (1, 1).
function computedSamples(component: string, channel: number) {
    const values: number[] = [];
    for (let y = 0; y < 16; y++)
        for (let x = 0; x < 16; x++) {
            if (x === 1 && y === 1) continue;
            const spectrum = x === 2 ? [-2, -1, 0, 1, 2] : [1, 2, 4, 8, 16];
            const v = spectrum[channel] * (1 + y / 16);
            const [i, q, u, w] = [v, 2 * v, 3 * v, 4 * v];
            const total = Math.sqrt(q * q + u * u + w * w);
            const linear = Math.sqrt(q * q + u * u);
            const value = {
                Ptotal: total,
                Plinear: linear,
                PFtotal: (100 * total) / i,
                PFlinear: (100 * linear) / i,
                Pangle: (0.5 * Math.atan2(u, q) * 180) / Math.PI,
            }[component]!;
            if (Number.isFinite(value)) values.push(value);
        }
    const sum = values.reduce((a, b) => a + b, 0);
    return {
        values,
        Sum: sum,
        Mean: sum / values.length,
        Min: Math.min(...values),
        Max: Math.max(...values),
    };
}

function statsValue(table: Locator, name: string) {
    return table
        .locator('tbody tr')
        .filter({ hasText: new RegExp(`^${name}`) })
        .locator('td')
        .nth(1);
}

// Within 1e-6 relative: the backend computes in float32.
async function expectStats(table: Locator, expected: Record<string, number>) {
    for (const name of ['Sum', 'Mean', 'Min', 'Max']) {
        const want = expected[name];
        await expect
            .poll(async () =>
                Math.abs(
                    Number.parseFloat(
                        await statsValue(table, name).innerText(),
                    ) - want,
                ),
            )
            .toBeLessThan(Math.max(1e-9, Math.abs(want) * 1e-6));
    }
}

test.describe('Statistics table borders', () => {
    for (const colorScheme of ['light', 'dark'] as const) {
        test.describe(colorScheme, () => {
            test.use({ colorScheme });

            test(`Column dividers are visible in the ${colorScheme} theme`, async ({
                page,
            }, testInfo) => {
                const carta = new PlaywrightDevPage(page);
                await carta.goto();
                await carta.loadImage('cube.fits');
                await createFullImageRegion(page, 'cube.fits');
                await carta.selectMenuItem('Widgets', 'Statistics Widget');
                const table = page
                    .getByTestId('stats-0-content')
                    .getByTestId('statistics-table');
                await expect(table.locator('tbody tr')).toHaveCount(10);
                expect(
                    await page.evaluate(() => (window as any).app.isDarkTheme),
                ).toBe(colorScheme === 'dark');
                await testInfo.attach(`statistics-table-${colorScheme}.png`, {
                    body: await table.screenshot(),
                    contentType: 'image/png',
                });

                for (const [section, cell] of [
                    ['thead', 'th'],
                    ['tbody', 'td'],
                ]) {
                    const colors = await table
                        .locator(section)
                        .evaluate((element, tag) => {
                            const valueCell = element.querySelectorAll(tag)[1];
                            const style = getComputedStyle(valueCell);
                            return {
                                background:
                                    getComputedStyle(element).backgroundColor,
                                divider: style.borderLeftColor,
                                rightEdge: style.borderRightColor,
                            };
                        }, cell);
                    expect(colors.divider).not.toBe(colors.background);
                    expect(colors.rightEdge).toBe(colors.divider);
                }
            });
        });
    }
});

test.describe('Computed polarization statistics', () => {
    test.setTimeout(60_000);

    test('Every computed component matches its Q, U and V formula', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('iquv.fits');
        await createFullImageRegion(page, 'iquv.fits');
        await carta.selectMenuItem('Widgets', 'Statistics Widget');
        const widget = page.getByTestId('stats-0-content');
        const table = widget.getByTestId('statistics-table');
        await widget.getByTestId('region-dropdown').selectOption('1');
        const stokes = widget.getByTestId('polarization-dropdown');
        await expect(stokes.locator('option')).toHaveText([
            'Current',
            'Stokes I',
            'Stokes Q',
            'Stokes U',
            'Stokes V',
            'Ptotal',
            'Plinear',
            'PFtotal',
            'PFlinear',
            'Pangle',
        ]);
        for (const [component, unit] of [
            ['Ptotal', 'K'],
            ['Plinear', 'K'],
            ['PFtotal', '%'],
            ['PFlinear', '%'],
            ['Pangle', 'deg'],
        ] as const) {
            await stokes.selectOption({ label: component });
            const expected = computedSamples(component, 0);
            await expect(statsValue(table, 'NumPixels')).toHaveText(
                '2.550000000000e+2 pixel(s)',
            );
            await expectStats(table, expected);
            await expect(statsValue(table, 'Mean')).toContainText(unit);
        }
        // The viewer stays on Stokes I while the widget shows Pangle.
        expect(await pixel(page, 8, 8, true)).toBeCloseTo(1.5, 5);
    });

    test('Statistics and histogram are recomputed after animating other planes', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('iquv.fits');
        await createFullImageRegion(page, 'iquv.fits');
        await carta.selectMenuItem('Widgets', 'Statistics Widget');
        const widget = page.getByTestId('stats-0-content');
        const table = widget.getByTestId('statistics-table');
        await widget.getByTestId('region-dropdown').selectOption('1');
        await expect(widget.getByTestId('polarization-dropdown')).toHaveValue(
            'z',
        );
        const setPlane = (stokes: string, channel: number) =>
            page.evaluate(
                ({ stokes, channel }) => {
                    const frame = (window as any).app.activeFrame;
                    // Real planes use their index; computed ones their enum.
                    const index = frame.polarizationInfo.indexOf(stokes);
                    frame.setChannels(
                        channel,
                        index < frame.frameInfo.fileInfoExtended.stokes
                            ? index
                            : frame.polarizations[index],
                        true,
                    );
                },
                { stokes, channel },
            );

        // Visit Stokes V on every channel, then Ptotal on channel 3: the
        // widget must show Ptotal(3), not a cached plane.
        for (const channel of [0, 1, 2, 3, 4]) {
            await setPlane('Stokes V', channel);
            await expect
                .poll(() =>
                    page.evaluate(
                        () => (window as any).app.activeFrame.channel,
                    ),
                )
                .toBe(channel);
        }
        await setPlane('Stokes V', 0);
        await setPlane('Ptotal', 3);
        await expectStats(table, computedSamples('Ptotal', 3));
        await setPlane('Plinear', 3);
        await expectStats(table, computedSamples('Plinear', 3));
        await setPlane('Ptotal', 1);
        await expectStats(table, computedSamples('Ptotal', 1));

        // Pangle on channel 0 has two values: 28.155 deg on 239 pixels and
        // -61.845 deg on the 16 pixels of column 2.
        await carta.selectMenuItem('Widgets', 'Histogram Widget');
        await setPlane('Pangle', 0);
        const histogram = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                const frame = app.activeFrame;
                const index = frame.requiredPolarizationIndex;
                const key =
                    index >= frame.frameInfo.fileInfoExtended.stokes
                        ? frame.polarizations[index]
                        : index;
                const stored = app.regionHistograms
                    .get(frame.frameInfo.fileId)
                    ?.get(-1)
                    ?.get(key);
                const data = (stored?.get?.('bins:auto;bounds:auto') ?? stored)
                    ?.histograms;
                return data ? (Array.from(data.bins) as number[]) : [];
            });
        await expect
            .poll(async () => {
                const bins = await histogram();
                return bins.length
                    ? [
                          bins[0],
                          bins[bins.length - 1],
                          bins.slice(1, -1).reduce((a, b) => a + b, 0),
                      ]
                    : [];
            })
            .toEqual([16, 239, 0]);
        await expectStats(table, computedSamples('Pangle', 0));
        await expect(
            page.locator('.histogram-widget .histogram-plot'),
        ).toHaveScreenshot('pangle-histogram.png', { maxDiffPixelRatio: 0.02 });
    });
});

// cube.fits at channel z: spectrum(x)[z] * (1 + y/16), spectrum = [-2,-1,0,1,2]
// for column x = 2 and [1,2,4,8,16] elsewhere, with a NaN at (1, 1).
function cubeSamples(channel: number) {
    const values: number[] = [];
    for (let y = 0; y < 16; y++)
        for (let x = 0; x < 16; x++) {
            if (x === 1 && y === 1) continue;
            const spectrum = x === 2 ? [-2, -1, 0, 1, 2] : [1, 2, 4, 8, 16];
            values.push(spectrum[channel] * (1 + y / 16));
        }
    return values;
}

// Quantile conventions differ between the nearest-rank and interpolated
// definitions only between two different neighbours. The fixture puts every
// quantile on a plateau of equal values, so both definitions agree; assert
// that instead of depending on the backend's convention.
function quantile(values: number[], q: number) {
    const sorted = [...values].sort((a, b) => a - b);
    const position = q * (sorted.length - 1);
    const [low, high] = [Math.floor(position), Math.ceil(position)];
    expect(sorted[low]).toBe(sorted[high]);
    expect(sorted[Math.ceil(q * sorted.length) - 1]).toBe(sorted[low]);
    return sorted[low];
}

function extraStatistics(values: number[]) {
    const median = quantile(values, 0.5);
    const q1 = quantile(values, 0.25);
    const q3 = quantile(values, 0.75);
    return {
        Median: median,
        Q1: q1,
        Q3: q3,
        'Quartile (Q3-Q1)': q3 - q1,
        MedAbsDevMed: quantile(
            values.map((value) => Math.abs(value - median)),
            0.5,
        ),
    };
}

const EXTRA_NAMES = ['Median', 'Q1', 'Q3', 'Quartile (Q3-Q1)', 'MedAbsDevMed'];
// CARTA.StatsType of EXTRA_NAMES: Median, Q1, Q3, Quartile, MedAbsDevMed.
const ALL_EXTRA_TYPES = [19, 22, 23, 21, 20];
// Preferences enables the four quantiles together, and MedAbsDevMed alone.
const QUANTILE_GROUP = 'Median, Q1, Q3, Quartile (Q3-Q1)';
const QUANTILE_NAMES = EXTRA_NAMES.slice(0, 4);
const QUANTILE_TYPES = ALL_EXTRA_TYPES.slice(0, 4);
const BASIC_NAMES = [
    'NumPixels',
    'Sum',
    'FluxDensity',
    'Mean',
    'StdDev',
    'Min',
    'Max',
    'Extrema',
    'RMS',
    'SumSq',
];

// Match the name cell exactly: "Quartile (Q3-Q1)" is not a safe RegExp.
const extraValue = (table: Locator, name: string) =>
    table
        .locator('tbody tr')
        .filter({
            has: table.page().getByRole('cell', { name, exact: true }),
        })
        .locator('td')
        .nth(1);

const preferenceDialog = (page: Page) =>
    page.getByRole('dialog', { name: 'Preferences', exact: true });

async function openStatisticsPreferences(page: Page) {
    await page.getByTestId('preference-dialog-button').click();
    const dialog = preferenceDialog(page);
    await expect(dialog).toBeVisible();
    const tab = dialog.getByRole('tab', { name: 'Statistics', exact: true });
    await expect(tab).toBeVisible();
    await tab.click();
    return dialog;
}

async function closePreferences(page: Page) {
    await page.getByTestId('preference-dialog-header-close-button').click();
    await expect(preferenceDialog(page)).toBeHidden();
}

// Blueprint hides the checkbox input behind its label.
async function toggle(dialog: Locator, name: string) {
    await dialog
        .getByRole('checkbox', { name, exact: true })
        .locator('..')
        .click();
}

async function storedStatistics(page: Page) {
    return page.evaluate(() =>
        (window as any).app.preferenceStore.preferences.get('statistics'),
    );
}

// Within 1e-6 relative, or 1e-9 absolute for zero: the backend computes in
// float32 and prints 13 significant digits.
function isClose(actual: number, expected: number) {
    return (
        Math.abs(actual - expected) <= Math.max(1e-9, Math.abs(expected) * 1e-6)
    );
}

async function expectExtraStatistics(
    table: Locator,
    expected: Record<string, number>,
    unit: string,
) {
    for (const [name, value] of Object.entries(expected)) {
        await expect
            .poll(
                async () => {
                    const text = (
                        await extraValue(table, name).innerText()
                    ).trim();
                    return (
                        text.endsWith(` ${unit}`) &&
                        isClose(Number.parseFloat(text), value)
                    );
                },
                { message: `${name} is ${value} ${unit}` },
            )
            .toBe(true);
    }
}

async function enableAllExtraStatistics(page: Page) {
    const dialog = await openStatisticsPreferences(page);
    await toggle(dialog.getByRole('tabpanel'), QUANTILE_GROUP);
    await toggle(dialog.getByRole('tabpanel'), 'MedAbsDevMed');
    await expect.poll(() => storedStatistics(page)).toEqual(ALL_EXTRA_TYPES);
    await closePreferences(page);
}

async function focusRegion(page: Page, regionId: number) {
    await page.evaluate((regionId) => {
        const frame = (window as any).app.activeFrame;
        frame.regionSet.setFocusedRegion(
            frame.regionSet.regions.find(
                (region: any) => region.regionId === regionId,
            ),
        );
    }, regionId);
}

const spectralPlot = (page: Page) =>
    page.evaluate(() => {
        const plotData = (
            window as any
        ).app.widgetsStore.spectralProfileWidgets.get(
            'spectral-profiler-0',
        ).plotData;
        return {
            curves: plotData?.data?.map((curve: any[]) =>
                curve.map((point: any) => point.y),
            ) as number[][] | undefined,
            colors: plotData?.colors as (string | undefined)[] | undefined,
        };
    });

// The plotted curves, in any order, equal the expected ones.
async function expectCurves(page: Page, expected: number[][]) {
    await expect
        .poll(async () => {
            const curves = (await spectralPlot(page)).curves ?? [];
            const unmatched = [...curves];
            for (const want of expected) {
                const index = unmatched.findIndex(
                    (curve) =>
                        curve.length === want.length &&
                        curve.every((y, i) => isClose(y, want[i])),
                );
                if (index < 0) return false;
                unmatched.splice(index, 1);
            }
            return unmatched.length === 0;
        })
        .toBe(true);
}

async function chooseProfileItem(
    page: Page,
    dropdown: Locator,
    names: string[],
) {
    await dropdown.click();
    for (const name of names)
        await page.getByRole('menuitem', { name, exact: true }).click();
    await page.keyboard.press('Escape');
    await page.mouse.move(0, 0);
}

test.describe('Extra statistics quantities', () => {
    test.setTimeout(60_000);

    test('Statistics widget shows, exports and hides the quantities enabled in Preferences', async ({
        page,
    }, testInfo) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.resetAllPreferences();
        try {
            await carta.loadImage('cube.fits');
            await createFullImageRegion(page, 'cube.fits');
            await carta.selectMenuItem('Widgets', 'Statistics Widget');
            const widget = page.getByTestId('stats-0-content');
            const table = widget.getByTestId('statistics-table');
            await widget.getByTestId('region-dropdown').selectOption('1');
            const names = () =>
                table.locator('tbody tr td:first-child').allInnerTexts();

            // Off by default: only the basic quantities are listed.
            await expect.poll(names).toEqual(BASIC_NAMES);

            const dialog = await openStatisticsPreferences(page);
            const tabPanel = dialog.getByRole('tabpanel');
            // Two entries, both off: the quantiles together, and MedAbsDevMed.
            const checkboxes = tabPanel.getByRole('checkbox');
            await expect(checkboxes).toHaveCount(2);
            await expect(tabPanel.locator('label.bp6-checkbox')).toHaveText([
                QUANTILE_GROUP,
                'MedAbsDevMed',
            ]);
            for (const name of [QUANTILE_GROUP, 'MedAbsDevMed'])
                await expect(
                    tabPanel.getByRole('checkbox', { name, exact: true }),
                ).not.toBeChecked();

            // MedAbsDevMed: its row appears after the basic ones.
            await toggle(tabPanel, 'MedAbsDevMed');
            await expect.poll(names).toEqual([...BASIC_NAMES, 'MedAbsDevMed']);
            await expect.poll(() => storedStatistics(page)).toEqual([20]);

            // The quantile entry adds all four quantile rows.
            await toggle(tabPanel, QUANTILE_GROUP);
            await expect(
                tabPanel.getByRole('checkbox', {
                    name: QUANTILE_GROUP,
                    exact: true,
                }),
            ).toBeChecked();
            await expect.poll(names).toEqual([...BASIC_NAMES, ...EXTRA_NAMES]);
            // Only the extra quantities are saved, as CARTA.StatsType values.
            expect(await storedStatistics(page)).toEqual(ALL_EXTRA_TYPES);

            const expected = extraStatistics(cubeSamples(0));
            for (const [name, value] of Object.entries(expected)) {
                await expect
                    .poll(async () =>
                        (await extraValue(table, name).innerText()).trim(),
                    )
                    .toBe(`${value.toExponential(12)} K`);
            }

            // The TSV export lists the same rows as the table. The dialog
            // covers the widget, whose toolbar shows only on hover.
            await closePreferences(page);
            await table.hover();
            const pending = page.waitForEvent('download');
            await widget
                .locator('.stats-export-data a')
                .filter({ has: page.locator('[data-icon="th"]') })
                .click();
            const download = await pending;
            const exported = (await readFile((await download.path())!))
                .toString()
                .split('\n')
                .filter((line) => line && !line.startsWith('#'))
                .map((line) => line.split('\t'));
            expect(exported.map((row) => row[0].trim())).toEqual([
                ...BASIC_NAMES,
                ...EXTRA_NAMES,
            ]);
            for (const [name, value] of Object.entries(expected)) {
                const row = exported.find((cells) => cells[0].trim() === name)!;
                expect(Number.parseFloat(row[1])).toBe(
                    Number.parseFloat(value.toExponential(12)),
                );
                expect(row[2]).toBe('K');
            }

            // Turning the quantile entry off removes its four rows only.
            await openStatisticsPreferences(page);
            await toggle(tabPanel, QUANTILE_GROUP);
            await expect.poll(names).toEqual([...BASIC_NAMES, 'MedAbsDevMed']);
            await expect.poll(() => storedStatistics(page)).toEqual([20]);
            await toggle(tabPanel, QUANTILE_GROUP);
            await expect.poll(names).toEqual([...BASIC_NAMES, ...EXTRA_NAMES]);
            await testInfo.attach('statistics-extra-quantities.png', {
                body: await page.screenshot(),
                contentType: 'image/png',
            });

            // Restore defaults on the tab turns every extra quantity off.
            await dialog
                .getByRole('button', { name: 'Restore defaults' })
                .click();
            await expect.poll(() => storedStatistics(page)).toBeUndefined();
            for (const name of [QUANTILE_GROUP, 'MedAbsDevMed'])
                await expect(
                    tabPanel.getByRole('checkbox', { name, exact: true }),
                ).not.toBeChecked();
            await expect.poll(names).toEqual(BASIC_NAMES);
            await closePreferences(page);
        } finally {
            await carta.resetAllPreferences();
        }
    });

    test('Spectral Profiler offers the enabled quantities and falls back to Mean', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.resetAllPreferences();
        try {
            await carta.loadImage('cube.fits');
            await createFullImageRegion(page, 'cube.fits');
            await page.evaluate(() => {
                const frame = (window as any).app.activeFrame;
                frame.regionSet.setFocusedRegion(
                    frame.regionSet.regions.find(
                        (region: any) => region.regionId === 1,
                    ),
                );
            });
            await page.locator('#SpectralProfilerButton').click();
            const profiler = page.getByTestId('spectral-profiler-0-content');
            const statistic = profiler.getByTestId(
                'spectral-profiler-statistic-dropdown',
            );
            const series = () =>
                page.evaluate(() =>
                    (window as any).app.widgetsStore.spectralProfileWidgets
                        .get('spectral-profiler-0')
                        .plotData?.data?.map((curve: any[]) =>
                            curve.map((point: any) => point.y),
                        ),
                );
            const channels = [0, 1, 2, 3, 4];
            const spectrum = (name: string) =>
                channels.map(
                    (channel) =>
                        (extraStatistics(cubeSamples(channel)) as any)[name],
                );
            const mean = channels.map((channel) => {
                const values = cubeSamples(channel);
                return values.reduce((a, b) => a + b, 0) / values.length;
            });
            const expectSeries = async (expected: number[][]) =>
                expect
                    .poll(async () => {
                        const actual: number[][] | undefined = await series();
                        return (
                            actual?.length === expected.length &&
                            actual.every(
                                (curve, i) =>
                                    curve.length === expected[i].length &&
                                    curve.every(
                                        // float32 backend: 1e-6 relative.
                                        (y, j) =>
                                            Math.abs(y - expected[i][j]) <=
                                            Math.abs(expected[i][j]) * 1e-6,
                                    ),
                            )
                        );
                    })
                    .toBe(true);
            await expect(statistic).toHaveText('Mean');
            await expectSeries([mean]);

            // Disabled quantities are listed, cannot be chosen, and say why.
            await statistic.click();
            for (const name of EXTRA_NAMES)
                await expect(
                    page.getByRole('menuitem', { name, exact: true }),
                ).toHaveAttribute('aria-disabled', 'true');
            const disabledMedian = page.getByRole('menuitem', {
                name: 'Median',
                exact: true,
            });
            await disabledMedian.hover({
                force: true,
                position: { x: 8, y: 10 },
            });
            await expect(
                page.locator('.bp6-tooltip', {
                    hasText:
                        'Enable this quantity in Preferences → Statistics.',
                }),
            ).toBeVisible();
            await disabledMedian.click({ force: true });
            await page.keyboard.press('Escape');
            await expect(statistic).toHaveText('Mean');

            let dialog = await openStatisticsPreferences(page);
            await toggle(dialog.getByRole('tabpanel'), QUANTILE_GROUP);
            await closePreferences(page);

            // The quantile entry enables all four quantiles, not MedAbsDevMed.
            await statistic.click();
            for (const name of QUANTILE_NAMES)
                await expect(
                    page.getByRole('menuitem', { name, exact: true }),
                ).not.toHaveAttribute('aria-disabled', 'true');
            await expect(
                page.getByRole('menuitem', {
                    name: 'MedAbsDevMed',
                    exact: true,
                }),
            ).toHaveAttribute('aria-disabled', 'true');
            await page
                .getByRole('menuitem', { name: 'Median', exact: true })
                .click();
            await page.keyboard.press('Escape');
            await expect(statistic).toHaveText('Median');
            await expectSeries([spectrum('Median')]);
            // Median differs from Mean on every channel of this fixture.
            expect(
                spectrum('Median').every(
                    (value, i) => Math.abs(value - mean[i]) > 0.1,
                ),
            ).toBe(true);

            // Multi-statistic mode overlays Median and Quartile.
            const statisticMode = profiler.getByRole('checkbox', {
                name: 'Statistic',
                exact: true,
            });
            await statisticMode.locator('..').click();
            await expect(statisticMode).toBeChecked();
            await statistic.click();
            await page
                .getByRole('menuitem', {
                    name: 'Quartile (Q3-Q1)',
                    exact: true,
                })
                .click();
            await page.keyboard.press('Escape');
            await page.mouse.move(0, 0);
            await expect(statistic).toContainText('Median,Quartile (Q3-Q1)');
            await expectSeries([
                spectrum('Median'),
                spectrum('Quartile (Q3-Q1)'),
            ]);
            await expect(
                profiler.locator('.line-plot-component'),
            ).toHaveScreenshot('spectral-extra-statistics-overlay.png');

            // Enable MedAbsDevMed and add it to the overlay.
            dialog = await openStatisticsPreferences(page);
            await toggle(dialog.getByRole('tabpanel'), 'MedAbsDevMed');
            await closePreferences(page);
            await statistic.click();
            await page
                .getByRole('menuitem', { name: 'MedAbsDevMed', exact: true })
                .click();
            await page.keyboard.press('Escape');
            await page.mouse.move(0, 0);
            await expectSeries([
                spectrum('Median'),
                spectrum('Quartile (Q3-Q1)'),
                spectrum('MedAbsDevMed'),
            ]);

            // Disabling the quantiles keeps MedAbsDevMed; disabling it too
            // falls back to Mean.
            dialog = await openStatisticsPreferences(page);
            await toggle(dialog.getByRole('tabpanel'), QUANTILE_GROUP);
            await expect(statistic).toHaveText('MedAbsDevMed');
            await expectSeries([spectrum('MedAbsDevMed')]);
            await toggle(dialog.getByRole('tabpanel'), 'MedAbsDevMed');
            await closePreferences(page);
            await expect(statistic).toHaveText('Mean');
            await expectSeries([mean]);
        } finally {
            await carta.resetAllPreferences();
        }
    });
    test('The extra statistics selection survives a reload', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.resetAllPreferences();
        try {
            let dialog = await openStatisticsPreferences(page);
            await toggle(dialog.getByRole('tabpanel'), QUANTILE_GROUP);
            await expect
                .poll(() => storedStatistics(page))
                .toEqual(QUANTILE_TYPES);
            await closePreferences(page);

            // Reload: goto() answers only the first preferences request, so
            // the selection now comes back from the backend.
            await page.reload();
            await page.waitForFunction(
                () => (window as any).app?.preferenceStore?.isPreferenceReady,
            );
            expect(await storedStatistics(page)).toEqual(QUANTILE_TYPES);
            dialog = await openStatisticsPreferences(page);
            const tabPanel = dialog.getByRole('tabpanel');
            await expect(
                tabPanel.getByRole('checkbox', {
                    name: QUANTILE_GROUP,
                    exact: true,
                }),
            ).toBeChecked();
            await expect(
                tabPanel.getByRole('checkbox', {
                    name: 'MedAbsDevMed',
                    exact: true,
                }),
            ).not.toBeChecked();
            await closePreferences(page);

            await carta.loadImage('cube.fits');
            await createFullImageRegion(page, 'cube.fits');
            await carta.selectMenuItem('Widgets', 'Statistics Widget');
            const widget = page.getByTestId('stats-0-content');
            const table = widget.getByTestId('statistics-table');
            await widget.getByTestId('region-dropdown').selectOption('1');
            await expect
                .poll(() =>
                    table.locator('tbody tr td:first-child').allInnerTexts(),
                )
                .toEqual([...BASIC_NAMES, ...QUANTILE_NAMES]);
        } finally {
            await carta.resetAllPreferences();
        }
    });

    test('Spectral Profiler plots Q1, Q3 and MedAbsDevMed, and the Mean fallback keeps the primary color', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.resetAllPreferences();
        try {
            await carta.loadImage('cube.fits');
            await createFullImageRegion(page, 'cube.fits');
            await focusRegion(page, 1);
            await enableAllExtraStatistics(page);
            await page.locator('#SpectralProfilerButton').click();
            const profiler = page.getByTestId('spectral-profiler-0-content');
            const statistic = profiler.getByTestId(
                'spectral-profiler-statistic-dropdown',
            );
            const channels = [0, 1, 2, 3, 4];
            const spectrum = (name: string) =>
                channels.map(
                    (channel) =>
                        (extraStatistics(cubeSamples(channel)) as any)[name],
                );
            const mean = channels.map((channel) => {
                const values = cubeSamples(channel);
                return values.reduce((a, b) => a + b, 0) / values.length;
            });
            await expectCurves(page, [mean]);

            // Entering the statistic mode gives Mean the primary color.
            const statisticMode = profiler.getByRole('checkbox', {
                name: 'Statistic',
                exact: true,
            });
            await statisticMode.locator('..').click();
            await expect(statisticMode).toBeChecked();
            await expect
                .poll(async () => (await spectralPlot(page)).colors?.length)
                .toBe(1);
            const primaryColor = (await spectralPlot(page)).colors![0];
            expect(primaryColor).toBeTruthy();

            // Add Q1, Q3 and MedAbsDevMed, then drop Mean.
            await chooseProfileItem(page, statistic, [
                'Q1',
                'Q3',
                'MedAbsDevMed',
                'Mean',
            ]);
            await expect(statistic).toContainText('Q1,Q3,MedAbsDevMed');
            await expectCurves(page, [
                spectrum('Q1'),
                spectrum('Q3'),
                spectrum('MedAbsDevMed'),
            ]);
            // The three quantities differ on every channel of this fixture.
            for (const [a, b] of [
                ['Q1', 'Q3'],
                ['Q1', 'MedAbsDevMed'],
                ['Q3', 'MedAbsDevMed'],
            ])
                expect(
                    spectrum(a).every((value, i) => value !== spectrum(b)[i]),
                ).toBe(true);
            const colors = (await spectralPlot(page)).colors ?? [];
            expect(new Set(colors).size).toBe(3);

            // Turning every extra quantity off leaves Mean, in the primary
            // color, as when the statistic mode was entered.
            const dialog = await openStatisticsPreferences(page);
            await dialog
                .getByRole('button', { name: 'Restore defaults' })
                .click();
            await closePreferences(page);
            await expect(statistic).toHaveText('Mean');
            await expectCurves(page, [mean]);
            expect((await spectralPlot(page)).colors).toEqual([primaryColor]);
        } finally {
            await carta.resetAllPreferences();
        }
    });

    test('Extra quantities follow the Stokes and computed polarization components', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.resetAllPreferences();
        try {
            await carta.loadImage('iquv.fits');
            await createFullImageRegion(page, 'iquv.fits');
            await enableAllExtraStatistics(page);
            const samples = (component: string, channel: number) =>
                component === 'Stokes Q'
                    ? cubeSamples(channel).map((value) => 2 * value)
                    : computedSamples(component, channel).values;

            // Statistics widget, channel 0. PFtotal is the same on every
            // pixel, so its spread quantities are 0.
            await carta.selectMenuItem('Widgets', 'Statistics Widget');
            const widget = page.getByTestId('stats-0-content');
            const table = widget.getByTestId('statistics-table');
            await widget.getByTestId('region-dropdown').selectOption('1');
            const stokes = widget.getByTestId('polarization-dropdown');
            for (const [component, unit] of [
                ['Stokes Q', 'K'],
                ['Ptotal', 'K'],
                ['Plinear', 'K'],
                ['PFtotal', '%'],
            ] as const) {
                await stokes.selectOption({ label: component });
                await expectExtraStatistics(
                    table,
                    extraStatistics(samples(component, 0)),
                    unit,
                );
            }

            // Spectral Profiler: Median and MedAbsDevMed of Ptotal per channel.
            await focusRegion(page, 1);
            await page.locator('#SpectralProfilerButton').click();
            const profiler = page.getByTestId('spectral-profiler-0-content');
            await chooseProfileItem(
                page,
                profiler.getByTestId('spectral-profiler-polarization-dropdown'),
                ['Ptotal'],
            );
            const statisticMode = profiler.getByRole('checkbox', {
                name: 'Statistic',
                exact: true,
            });
            await statisticMode.locator('..').click();
            await expect(statisticMode).toBeChecked();
            await chooseProfileItem(
                page,
                profiler.getByTestId('spectral-profiler-statistic-dropdown'),
                ['Median', 'MedAbsDevMed', 'Mean'],
            );
            const spectrum = (name: string) =>
                [0, 1, 2, 3, 4].map(
                    (channel) =>
                        (extraStatistics(samples('Ptotal', channel)) as any)[
                            name
                        ],
                );
            await expectCurves(page, [
                spectrum('Median'),
                spectrum('MedAbsDevMed'),
            ]);
        } finally {
            await carta.resetAllPreferences();
        }
    });
});

for (const scenario of ['settled', 'rapid', 'delayed']) {
    const delayed = scenario === 'delayed';
    const rapid = scenario === 'rapid';
    test(
        delayed
            ? 'A late region statistics reply cannot replace the image table or TSV'
            : rapid
              ? 'Replacing a statistics region within one requirements interval uses the new mean'
              : 'Deleting the only statistics and moments region allows a new selection',
        async ({ page }) => {
            // Put deletion and reselection in one requirements interval
            // without relying on the speed of the browser or backend.
            if (rapid)
                await page.addInitScript(() => {
                    const schedule = window.setInterval.bind(window);
                    window.setInterval = ((
                        callback: TimerHandler,
                        delay?: number,
                        ...args: any[]
                    ) => {
                        if (typeof callback !== 'function')
                            return schedule(callback, delay, ...args);
                        return schedule(
                            function (this: Window, ...values: any[]) {
                                const w = window as any;
                                if (
                                    w.pauseRequirements &&
                                    callback === w.app?.recalculateRequirements
                                )
                                    return;
                                return callback.apply(this, values);
                            },
                            delay,
                            ...args,
                        );
                    }) as typeof window.setInterval;
                });
            let release: (() => void) | undefined;
            if (delayed)
                await page.routeWebSocket(
                    (url) => url.hostname === 'localhost',
                    (ws) => {
                        const server = ws.connectToServer();
                        server.onMessage((message) => {
                            // REGION_STATS_DATA, field 2 is the signed fixed-width region ID.
                            if (
                                Buffer.isBuffer(message) &&
                                message.length >= 13 &&
                                message.readUInt16LE(0) === 27 &&
                                message.readInt32LE(
                                    message[8] === 0x0d ? 14 : 9,
                                ) === 1
                            ) {
                                release = () => ws.send(message);
                                return;
                            }
                            ws.send(message);
                        });
                    },
                );
            const carta = new PlaywrightDevPage(page);
            if (delayed) {
                await carta.goto();
                await carta.loadImage('cube.fits');
            } else await open(page);
            await carta.selectMenuItem('Widgets', 'Statistics Widget');
            const widget = page.getByTestId('stats-0-content');
            const table = widget.getByTestId('statistics-table');
            const source = widget.getByTestId('region-dropdown');
            const add = async (y: number) =>
                page.evaluate(async (y) => {
                    const set = (window as any).app.activeFrame.regionSet;
                    const region = await set.addRegionAsync(3, [
                        { x: 8, y },
                        { x: 3, y: 3 },
                    ]);
                    return String(region.regionId);
                }, y);
            // Prime the full-image result before the region subscription.
            await expect
                .poll(async () =>
                    parseFloat(
                        await statsValue(table, 'NumPixels').innerText(),
                    ),
                )
                .toBe(255);
            const first = await add(4);
            await source.selectOption(first);
            if (delayed) await expect.poll(() => !!release).toBe(true);
            else {
                await control(page, 'region-dropdown').selectOption(first);
                await expect(statsValue(table, 'Mean')).toContainText('1.25');
            }
            await page.evaluate((rapid) => {
                const w = window as any;
                w.pauseRequirements = rapid;
                w.app.deleteRegion(w.app.activeFrame.regionSet.regions[1]);
            }, rapid);
            await expect(source).toHaveValue('-3');
            const values = cubeSamples(0);
            const mean = values.reduce((a, b) => a + b, 0) / values.length;
            const check = async () => {
                await expect
                    .poll(async () =>
                        parseFloat(
                            await statsValue(table, 'NumPixels').innerText(),
                        ),
                    )
                    .toBe(255);
                await expect
                    .poll(async () =>
                        parseFloat(await statsValue(table, 'Mean').innerText()),
                    )
                    .toBeCloseTo(mean, 6);
            };
            await check();
            if (delayed) {
                release!();
                await waitForPaint(page);
                await check();
                await table.hover();
                const pending = page.waitForEvent('download');
                await widget
                    .locator('.stats-export-data a')
                    .filter({ has: page.locator('[data-icon="th"]') })
                    .click();
                const lines = (
                    await readFile((await (await pending).path())!, 'utf8')
                ).split('\n');
                const value = (name: string) =>
                    parseFloat(
                        lines
                            .find((line) => line.startsWith(name))!
                            .split('\t')[1],
                    );
                expect(value('NumPixels')).toBe(255);
                expect(value('Mean')).toBeCloseTo(mean, 6);
            } else {
                await expect(control(page, 'region-dropdown')).toHaveValue(
                    '-3',
                );
                await expect(control(page, 'generate-button')).toBeEnabled();
                if (!rapid)
                    await expect
                        .poll(() =>
                            page.evaluate((id) => {
                                const app = (window as any).app;
                                return !app.statsRequirementsOf(
                                    app.activeFrame.frameInfo.fileId,
                                    Number(id),
                                )?.statsConfigs.length;
                            }, first),
                        )
                        .toBe(true);
                const second = await add(12);
                await source.selectOption(second);
                await control(page, 'region-dropdown').selectOption(second);
                await expect(source).toHaveValue(second);
                await expect(control(page, 'region-dropdown')).toHaveValue(
                    second,
                );
                const center = await page.evaluate(
                    () =>
                        (window as any).app.activeFrame.regionSet.regions[1]
                            .center.y,
                );
                expect(center).toBe(12);
                const regionMean = async () =>
                    parseFloat(await statsValue(table, 'Mean').innerText());
                await expect(control(page, 'generate-button')).toBeEnabled();
                if (!rapid) {
                    await expect.poll(regionMean).toBe(1.75);
                    return;
                }
                await page.evaluate(() => {
                    const w = window as any;
                    w.pauseRequirements = false;
                    w.app.recalculateRequirements();
                });
                // AppStore.recalculateStatsRequirements compares the IDs
                // on consecutive ticks. Reusing an ID can hide a new region.
                await expect
                    .poll(regionMean)
                    .toBe(1.75)
                    .catch(async (error) => {
                        if (first !== second || (await regionMean()) !== 1.25)
                            throw error;
                        expect(
                            parseFloat(
                                await statsValue(
                                    table,
                                    'NumPixels',
                                ).innerText(),
                            ),
                        ).toBe(9);
                    });
                // Remove once replacing a region within one tick refreshes its data.
                test.fail(
                    true,
                    'The replacement inherits the previous 1.25 K mean',
                );
                expect(await regionMean()).toBe(1.75);
            }
        },
    );
}

test('Blank statistics become one finite zero in the table and TSV', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    // Channel 2 has NaN at (1,1) and an exact zero at (2,1).
    await page.evaluate(() => (window as any).app.activeFrame.setChannel(2));
    await expect
        .poll(() =>
            page.evaluate(() => (window as any).app.activeFrame.channel),
        )
        .toBe(2);
    await carta.selectMenuItem('Widgets', 'Statistics Widget');
    const widget = page.getByTestId('stats-0-content');
    const table = widget.getByTestId('statistics-table');
    const id = await page.evaluate(
        async () =>
            (
                await (window as any).app.activeFrame.regionSet.addRegionAsync(
                    3,
                    [
                        { x: 1, y: 1 },
                        { x: 1, y: 1 },
                    ],
                )
            ).regionId,
    );
    await widget.getByTestId('region-dropdown').selectOption(String(id));
    for (const count of [0, 1]) {
        if (count)
            await page.evaluate(() =>
                (
                    window as any
                ).app.activeFrame.regionSet.regions[1].setControlPoints([
                    { x: 1.5, y: 1 },
                    { x: 2, y: 1 },
                ]),
            );
        await expect
            .poll(async () =>
                parseFloat(await statsValue(table, 'NumPixels').innerText()),
            )
            .toBe(count);
        await expect(statsValue(table, 'Mean')).toContainText(
            count ? /^0(?:\.0+)?(?:e[+-]?0+)?\s*K/i : /NaN/i,
        );
        await table.hover();
        const pending = page.waitForEvent('download');
        await widget
            .locator('.stats-export-data a')
            .filter({ has: page.locator('[data-icon="th"]') })
            .click();
        const lines = (
            await readFile((await (await pending).path())!, 'utf8')
        ).split('\n');
        const value = (key: string) =>
            lines.find((l) => l.split('\t')[0].trim() === key)!.split('\t')[1];
        expect(Number(value('NumPixels'))).toBe(count);
        expect(value('Mean')).toMatch(
            count ? /^0(?:\.0+)?(?:e[+-]?0+)?$/i : /^NaN$/i,
        );
    }
});
