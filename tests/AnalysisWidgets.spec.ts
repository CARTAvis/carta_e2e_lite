import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '../fixtures';
import {
    activate,
    control,
    generate,
    open as openMoments,
    panel as momentPanel,
    pixel,
    PlaywrightDevPage,
    range,
    renderedPixelRgb,
    waitForChannelHistogram,
    waitForPaint,
} from '../utilities';

// Fixture formulas (see test_data/create.mjs and test_data/create-analysis.mjs).
// cube.fits / stokes-varying.fits: spectrum[z] * (1 + y/16) * stokesFactor,
// spectrum = [1, 2, 4, 8, 16] or [-2, -1, 0, 1, 2] at x = 2; (1, 1) is NaN.
// stokes-varying.fits factors: I = 1, Q = 2 + z/4, U = 3 - z/4, V = 4.
// ana-cube.hdf5: 3 * spectrum[z] * (1 + y/16), with the same NaN pixel.
const spectrum = (x: number) =>
    x === 2 ? [-2, -1, 0, 1, 2] : [1, 2, 4, 8, 16];
const stokesFactor = [
    () => 1,
    (z: number) => 2 + z / 4,
    (z: number) => 3 - z / 4,
    () => 4,
];
const cubeValue = (x: number, y: number, z: number, stokes = 0) =>
    x === 1 && y === 1
        ? NaN
        : spectrum(x)[z] * (1 + y / 16) * stokesFactor[stokes](z);
const hdf5Value = (x: number, y: number, z: number) => 3 * cubeValue(x, y, z);

function pixels(
    value: (x: number, y: number, z: number) => number,
    channels: number[],
    xs = [...Array(16).keys()],
    ys = [...Array(16).keys()],
) {
    return channels.flatMap((z) =>
        ys.flatMap((y) => xs.map((x) => value(x, y, z))),
    );
}

// CARTA's binning rule (backend ImageStats/Histogram.cc and the IDIA schema):
// width = (max - min) / n, bin = clamp(floor((v - min) / width), 0, n - 1).
function expectedHistogram(values: number[], bins: number) {
    const finite = values.filter((v) => Number.isFinite(v));
    const min = Math.min(...finite);
    const max = Math.max(...finite);
    const width = (max - min) / bins;
    const counts = Array<number>(bins).fill(0);
    for (const v of finite)
        counts[Math.min(bins - 1, Math.floor((v - min) / width))]++;
    const mean = finite.reduce((s, v) => s + v, 0) / finite.length;
    return { counts, firstBinCenter: min + width / 2, binWidth: width, mean };
}

function expectHistogram(
    actual: any,
    expected: ReturnType<typeof expectedHistogram>,
) {
    expect(actual?.bins).toEqual(expected.counts);
    // Bounds travel as float32 min/max, so allow float32 rounding.
    expect(actual.firstBinCenter).toBeCloseTo(expected.firstBinCenter, 5);
    expect(actual.binWidth).toBeCloseTo(expected.binWidth, 5);
    expect(actual.mean).toBeCloseTo(expected.mean, 4);
}

async function regionHistogram(
    page: Page,
    file: string,
    regionId: number,
    stokes: number,
) {
    return page.evaluate(
        ({ file, regionId, stokes }) => {
            const app = (window as any).app;
            const frame = app.frames.find((f: any) => f.filename === file);
            const stored = app.regionHistograms
                .get(frame?.frameInfo.fileId)
                ?.get(regionId)
                ?.get(stokes);
            // Frontends with the fix of carta-frontend#3257 keep a histogram
            // for each configuration.
            const data = stored?.get?.('bins:auto;bounds:auto') ?? stored;
            const h = data?.histograms;
            return h
                ? {
                      channel: data.channel,
                      bins: Array.from(h.bins as number[]),
                      firstBinCenter: h.firstBinCenter,
                      binWidth: h.binWidth,
                      mean: h.mean,
                  }
                : null;
        },
        { file, regionId, stokes },
    );
}

// What the Histogram widget is currently plotting.
async function widgetHistogram(page: Page) {
    return page.evaluate(() => {
        const app = (window as any).app;
        const store = app.widgetsStore.histogramWidgets.get('histogram-0');
        const frame = store.effectiveFrame;
        return {
            file: frame?.filename,
            region: store.effectiveRegionId,
            coordinate: store.coordinate,
            polarization: store.effectivePolarization,
        };
    });
}

async function renderHistogram(page: Page) {
    return page.evaluate(() => {
        const config = (window as any).app.activeFrame.renderConfig;
        const h = config.histogram;
        return {
            cube: config.isUsingCubeHistogram,
            progress: config.cubeHistogramProgress,
            bins: h?.bins ? Array.from(h.bins as number[]) : [],
            firstBinCenter: h?.firstBinCenter,
            binWidth: h?.binWidth,
            mean: h?.mean,
        };
    });
}

// The "Connected" toast fades a few seconds after start-up; keep it out of PNGs.
const noToast = (page: Page) =>
    expect(page.locator('.bp6-toast')).toHaveCount(0, { timeout: 10_000 });

const histogramSelect = (widget: Locator, label: string) =>
    widget
        .locator('.bp6-form-group')
        .filter({ hasText: label })
        .locator('select')
        .first();

test.describe('Histogram Selection', () => {
    test('Histogram widget shows the chosen image, region and polarization', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.loadImage('stokes-varying.fits', true);
        const regionId = await page.evaluate(async () => {
            const frame = (window as any).app.activeFrame;
            // Pixels x = 6..10, y = 4..13: a 5 x 10 box gives int(sqrt(50)) = 7
            // bins, and no pixel value falls exactly on an inner bin edge.
            const region = await frame.regionSet.addRegionAsync(3, [
                { x: 8, y: 8.5 },
                { x: 5, y: 10 },
            ]);
            return region.regionId;
        });
        await carta.selectMenuItem('Widgets', 'Histogram Widget');
        const widget = page.locator('.histogram-widget');
        const image = widget.getByTestId('image-dropdown');
        const region = widget.getByTestId('region-dropdown');
        const polarization = histogramSelect(widget, 'Polarization');
        const plot = widget.locator('.histogram-plot');

        // Pin the non-active cube.fits: its full-image channel-0 histogram is shown.
        await image.selectOption({ label: '0: cube.fits' });
        await region.selectOption({ label: 'Image' });
        await expect(polarization).toBeDisabled();
        await expect
            .poll(() => widgetHistogram(page))
            .toMatchObject({
                file: 'cube.fits',
                region: -1,
            });
        const cubeExpected = expectedHistogram(pixels(cubeValue, [0]), 16);
        await expect
            .poll(
                async () =>
                    (await regionHistogram(page, 'cube.fits', -1, 0))?.bins,
            )
            .toEqual(cubeExpected.counts);
        expectHistogram(
            await regionHistogram(page, 'cube.fits', -1, 0),
            cubeExpected,
        );
        expect(
            await page.evaluate(() => (window as any).app.activeFrame.filename),
        ).toBe('stokes-varying.fits');
        await page.mouse.move(0, 0);
        await noToast(page);
        await expect(plot).toHaveScreenshot('histogram-pinned-cube.png');

        // Region 1 of the Stokes cube, Stokes I, then Q and U through the
        // Polarization control. Stokes Q and U scale the same pixels, so only
        // the bin centres and widths move.
        await image.selectOption({ label: '1: stokes-varying.fits' });
        await expect(polarization).toBeEnabled();
        await region.selectOption({ label: 'Region 1' });
        const xs = [6, 7, 8, 9, 10];
        const ys = [4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
        for (const [stokes, option] of [
            [0, 'Stokes I'],
            [1, 'Stokes Q'],
            [2, 'Stokes U'],
        ] as const) {
            await polarization.selectOption({ label: option });
            const expected = expectedHistogram(
                pixels((x, y, z) => cubeValue(x, y, z, stokes), [0], xs, ys),
                7,
            );
            await expect
                .poll(
                    async () =>
                        (
                            await regionHistogram(
                                page,
                                'stokes-varying.fits',
                                regionId,
                                stokes,
                            )
                        )?.bins,
                )
                .toEqual(expected.counts);
            expectHistogram(
                await regionHistogram(
                    page,
                    'stokes-varying.fits',
                    regionId,
                    stokes,
                ),
                expected,
            );
            expect(await widgetHistogram(page)).toMatchObject({
                file: 'stokes-varying.fits',
                region: regionId,
                polarization: stokes + 1,
            });
        }
        await page.mouse.move(0, 0);
        await noToast(page);
        await expect(plot).toHaveScreenshot('histogram-region-stokes-u.png');

        // "Current" follows the viewer's Stokes plane (V = 4x the I values).
        await polarization.selectOption({ label: 'Current' });
        await page.getByTestId('animator-0-header-title').click();
        await page
            .getByTestId('animator-polarization-slider')
            .getByText('Stokes V', { exact: true })
            .click();
        const stokesV = expectedHistogram(
            pixels((x, y, z) => cubeValue(x, y, z, 3), [0], xs, ys),
            7,
        );
        await expect
            .poll(
                async () =>
                    (
                        await regionHistogram(
                            page,
                            'stokes-varying.fits',
                            regionId,
                            3,
                        )
                    )?.bins,
            )
            .toEqual(stokesV.counts);
        expect(await widgetHistogram(page)).toMatchObject({
            coordinate: 'z',
            polarization: 4,
        });

        // Deleting the selected region leaves no stale histogram selection.
        await page.evaluate((id) => {
            const frame = (window as any).app.activeFrame;
            frame.regionSet.deleteRegion(frame.regionSet.regionMap.get(id));
        }, regionId);
        await expect(region.locator('option')).toHaveText(['Active', 'Image']);
    });
});

async function openRenderConfig(page: Page) {
    const content = page.getByTestId('render-config-0-content');
    if (!(await content.isVisible()))
        await page.getByTestId('render-config-0-header-title').click();
    await expect(content).toBeVisible();
    // Gray and linear scaling make the rendered level a direct function of
    // the clip bounds: level = 255 * (v - low) / (high - low). The 99% clip
    // bounds come from the histogram, so they follow Per-channel/Per-cube.
    await page.evaluate(() =>
        (window as any).app.activeFrame.renderConfig.setColorMap('gray'),
    );
    await content.getByTestId('clip-button-99').click();
    return content;
}

// Percentile of a histogram, treating counts as uniform inside each bin.
function percentile(
    histogram: ReturnType<typeof expectedHistogram>,
    rank: number,
) {
    const total = histogram.counts.reduce((s, n) => s + n, 0);
    const target = (rank / 100) * total;
    let cumulative = 0;
    const low = histogram.firstBinCenter - histogram.binWidth / 2;
    for (let i = 0; i < histogram.counts.length; i++) {
        const next = cumulative + histogram.counts[i];
        if (next >= target)
            return (
                low +
                histogram.binWidth *
                    (i + (target - cumulative) / histogram.counts[i])
            );
        cumulative = next;
    }
    return low + histogram.binWidth * histogram.counts.length;
}

async function chooseHistogram(
    page: Page,
    content: Locator,
    mode: 'Per-cube' | 'Per-channel',
) {
    await content.getByTestId('histogram-mode-dropdown').click();
    await page.getByRole('menuitem', { name: mode, exact: true }).click();
}

// Checks the 99% clip bounds in the store, then the rendered gray level of
// pixel (x, y) with value v.
async function expectClipAndGray(
    page: Page,
    histogram: ReturnType<typeof expectedHistogram>,
    x: number,
    y: number,
    v: number,
) {
    const low = percentile(histogram, 1);
    const high = percentile(histogram, 99);
    await expect
        .poll(() =>
            page.evaluate(() => {
                const c = (window as any).app.activeFrame.renderConfig;
                return [c.scaleMinVal, c.scaleMaxVal];
            }),
        )
        .toEqual([expect.closeTo(low, 4), expect.closeTo(high, 4)]);
    const level = Math.min(255, Math.max(0, (255 * (v - low)) / (high - low)));
    // The gray colormap texture and canvas rounding move levels by 1-2 counts.
    await expect
        .poll(async () => {
            const [r, g, b] = await renderedPixelRgb(page, x, y);
            return Math.max(
                Math.abs(r - level),
                Math.abs(g - level),
                Math.abs(b - level),
            );
        })
        .toBeLessThanOrEqual(3);
}

test('Gamma keyboard steps preserve the precision of the rendered scaling parameter', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    const warnings: string[] = [];
    page.on('console', (message) => {
        if (
            message
                .text()
                .includes('[Blueprint] <NumericInput> controlled value')
        ) {
            warnings.push(message.text());
        }
    });
    const content = await openRenderConfig(page);
    await content.getByRole('button', { name: 'Linear' }).click();
    await page.getByRole('menuitem', { name: 'Gamma' }).click();
    const input = content
        .locator('.scaling-parameter-control')
        .getByRole('spinbutton');
    await input.fill('0.123456');
    await input.press('ArrowUp');
    expect.soft(warnings).toEqual([]);
    await expect(input).toHaveValue('0.223456');
    await input.blur();
    await expect
        .poll(() =>
            page.evaluate(
                () => (window as any).app.activeFrame.renderConfig.gamma,
            ),
        )
        .toBe(0.223456);

    const histogram = expectedHistogram(pixels(cubeValue, [0]), 16);
    const low = percentile(histogram, 1);
    const high = percentile(histogram, 99);
    const gray = 255 * ((cubeValue(2, 5, 0) - low) / (high - low)) ** 0.223456;
    await expect
        .poll(async () => {
            const [r, g, b] = await renderedPixelRgb(page, 2, 5);
            return Math.max(
                ...[r, g, b].map((channel) => Math.abs(channel - gray)),
            );
        })
        .toBeLessThanOrEqual(3);

    // Alt+Arrow keeps the gamma minor step of 0.01, not the finer step that
    // the input needs to show all the digits.
    await input.press('Alt+ArrowUp');
    await expect(input).toHaveValue('0.233456');
    await input.blur();
    await expect
        .poll(() =>
            page.evaluate(
                () => (window as any).app.activeFrame.renderConfig.gamma,
            ),
        )
        .toBe(0.233456);
    expect(warnings).toEqual([]);
});

test.describe('Cube Histograms', () => {
    test('Stokes cube histograms are computed per Stokes plane and drive the clip range', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('stokes-varying.fits');
        const content = await openRenderConfig(page);
        const mode = content.getByTestId('histogram-mode-dropdown');
        await expect(mode).toHaveText('Per-channel');
        const viewer = page.getByTestId('viewer-div');
        const all = [0, 1, 2, 3, 4];

        // Per-channel Stokes I: channel 0 only, pixel (8, 8) = 1.5.
        const channelI = pixels(cubeValue, [0]);
        await expect
            .poll(async () => (await renderHistogram(page)).bins)
            .toEqual(expectedHistogram(channelI, 16).counts);
        await expectClipAndGray(
            page,
            expectedHistogram(channelI, 16),
            8,
            8,
            1.5,
        );

        // FITS has no precomputed cube statistics: CARTA warns first, and
        // Cancel keeps the per-channel histogram.
        await chooseHistogram(page, content, 'Per-cube');
        const warning = page.getByRole('alertdialog');
        await expect(warning).toContainText(
            'Calculating a cube histogram may take a long time',
        );
        await warning.getByRole('button', { name: 'Cancel' }).click();
        await expect(mode).toHaveText('Per-channel');
        expect((await renderHistogram(page)).cube).toBe(false);

        for (const [stokes, plane] of [
            [0, 'Stokes I'],
            [1, 'Stokes Q'],
            [2, 'Stokes U'],
        ] as const) {
            if (stokes > 0) {
                await page.getByTestId('animator-0-header-title').click();
                await page
                    .getByTestId('animator-polarization-slider')
                    .getByText(plane, { exact: true })
                    .click();
                // Changing Stokes falls back to the per-channel histogram.
                await page.getByTestId('render-config-0-header-title').click();
                await expect(mode).toHaveText('Per-channel');
                await waitForChannelHistogram(page, stokes);
                // The clip percentile is stored per Stokes plane (99.9% default).
                await content.getByTestId('clip-button-99').click();
            }
            await chooseHistogram(page, content, 'Per-cube');
            await warning.getByRole('button', { name: 'OK' }).click();
            await expect(mode).toHaveText('Per-cube');
            const values = pixels((x, y, z) => cubeValue(x, y, z, stokes), all);
            const expected = expectedHistogram(values, 16);
            await expect
                .poll(async () => {
                    const h = await renderHistogram(page);
                    return h.progress === 1 ? h.bins : null;
                })
                .toEqual(expected.counts);
            expectHistogram(await renderHistogram(page), expected);
            // All 5 channels x 255 finite pixels are counted once.
            expect(expected.counts.reduce((s, n) => s + n, 0)).toBe(1275);
            await page.mouse.move(0, 0);
            await expectClipAndGray(
                page,
                expected,
                8,
                8,
                cubeValue(8, 8, 0, stokes),
            );
        }
        await noToast(page);
        await expect(content.locator('.histogram-plot')).toHaveScreenshot(
            'cube-histogram-stokes-u.png',
        );
        await noToast(page);
        await expect(viewer).toHaveScreenshot(
            'cube-histogram-stokes-u-viewer.png',
        );

        // Back to per-channel: the clip range shrinks to channel 0 of Stokes U.
        await chooseHistogram(page, content, 'Per-channel');
        await expect(mode).toHaveText('Per-channel');
        const channelU = pixels((x, y, z) => cubeValue(x, y, z, 2), [0]);
        await expect
            .poll(async () => (await renderHistogram(page)).bins)
            .toEqual(expectedHistogram(channelU, 16).counts);
        await expectClipAndGray(
            page,
            expectedHistogram(channelU, 16),
            8,
            8,
            cubeValue(8, 8, 0, 2),
        );
        // The cached cube histogram is reused without a second warning.
        await chooseHistogram(page, content, 'Per-cube');
        await expect(warning).toBeHidden();
        await expect(mode).toHaveText('Per-cube');
    });

    test('HDF5 cube uses its precomputed channel and cube histograms without a warning', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('ana-cube.hdf5');
        const content = await openRenderConfig(page);
        const mode = content.getByTestId('histogram-mode-dropdown');
        expect(
            await page.evaluate(() => {
                const frame = (window as any).app.activeFrame;
                return {
                    channels: frame.frameInfo.fileInfoExtended.depth,
                    // CARTA.FileFeatureFlags.CUBE_HISTOGRAMS = 4
                    cubeHistograms:
                        (frame.frameInfo.fileFeatureFlags & 4) !== 0,
                };
            }),
        ).toEqual({ channels: 5, cubeHistograms: true });

        // Each channel histogram matches the formula, including the NaN pixel.
        for (const channel of [0, 3]) {
            if (channel) await carta.setChannel(0, channel);
            const expected = expectedHistogram(
                pixels(hdf5Value, [channel]),
                16,
            );
            await expect
                .poll(async () => (await renderHistogram(page)).bins)
                .toEqual(expected.counts);
            expectHistogram(await renderHistogram(page), expected);
        }

        await chooseHistogram(page, content, 'Per-cube');
        await expect(page.getByRole('alertdialog')).toBeHidden();
        await expect(mode).toHaveText('Per-cube');
        const values = pixels(hdf5Value, [0, 1, 2, 3, 4]);
        const expected = expectedHistogram(values, 16);
        await expect
            .poll(async () => {
                const h = await renderHistogram(page);
                return h.progress === 1 ? h.bins : null;
            })
            .toEqual(expected.counts);
        expectHistogram(await renderHistogram(page), expected);
        // Channel 3 pixel (8, 8) = 3 * 8 * 1.5 = 36 against the cube bounds.
        await page.mouse.move(0, 0);
        await expectClipAndGray(page, expected, 8, 8, 36);
        await noToast(page);
        await expect(content.locator('.histogram-plot')).toHaveScreenshot(
            'cube-histogram-hdf5.png',
        );

        // The Histogram widget shows the same per-channel data for this HDF5.
        await carta.selectMenuItem('Widgets', 'Histogram Widget');
        await expect
            .poll(
                async () =>
                    (await regionHistogram(page, 'ana-cube.hdf5', -1, 0))
                        ?.channel,
            )
            .toBe(3);
        expect(
            (await regionHistogram(page, 'ana-cube.hdf5', -1, 0))?.bins,
        ).toEqual(expectedHistogram(pixels(hdf5Value, [3]), 16).counts);
    });
});

test.describe('Clip Range', () => {
    test('100% clip spans the data minimum to maximum', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        const content = await openRenderConfig(page);
        await content.getByTestId('clip-button-100').click();
        const channel0 = pixels(cubeValue, [0]).filter(Number.isFinite);
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const c = (window as any).app.activeFrame.renderConfig;
                    return [c.scaleMinVal, c.scaleMaxVal];
                }),
            )
            .toEqual([
                expect.closeTo(Math.min(...channel0), 5),
                expect.closeTo(Math.max(...channel0), 5),
            ]);
    });
});

// ------------------------------------------------------------ spectral profiles

async function spectralPlot(page: Page) {
    return page.evaluate(() => {
        const widget = (
            window as any
        ).app.widgetsStore.spectralProfileWidgets.get('spectral-profiler-0');
        const ys = (curve: any[]) =>
            curve.map((point: any) =>
                Number.isFinite(point.y) ? point.y : null,
            );
        return {
            raw: (widget.plotData?.data ?? []).map(ys),
            smoothed: (widget.plotData?.smoothedData ?? []).map(ys),
            labels: (widget.plotData?.labels ?? []).map((l: any) => l.plot),
        };
    });
}

// gaussian-emission-line.fits: source(x, y) * (1 + 6 exp(-((z - 15) / 3)^2 / 2)),
// source = exp(-((x - 8)^2 + (y - 8)^2) / (2 * 3.2^2)), 31 channels, float32.
const emission = (x: number, y: number) =>
    Array.from({ length: 31 }, (_, z) =>
        Math.fround(
            Math.exp(-(((x - 8) / 3.2) ** 2 + ((y - 8) / 3.2) ** 2) / 2) *
                (1 + 6 * Math.exp(-0.5 * ((z - 15) / 3) ** 2)),
        ),
    );

// GSL wrapper (carta-frontend wasm_src/gsl_wrapper/gsl_wrapper.cc): an odd
// kernel K averages the K neighbours with weights w; the (K - 1) / 2 points at
// each end are NaN. Boxcar weights are 1, Hanning weights are
// 0.5 * (1 - cos(2 pi (i + 1) / (K + 1))).
function smooth(values: number[], weights: number[]) {
    const h = (weights.length - 1) / 2;
    const total = weights.reduce((s, w) => s + w, 0);
    return values.map((_, i) =>
        i < h || i >= values.length - h
            ? null
            : weights.reduce((s, w, j) => s + w * values[i - h + j], 0) / total,
    );
}

function expectCurves(
    actual: (number | null)[][],
    expected: (number | null)[][],
) {
    expect(actual).toHaveLength(expected.length);
    actual.forEach((curve, c) => {
        expect(curve).toHaveLength(expected[c].length);
        curve.forEach((v, i) => {
            if (expected[c][i] === null)
                expect(v, `curve ${c} point ${i}`).toBeNull();
            else
                expect(v, `curve ${c} point ${i}`).toBeCloseTo(
                    expected[c][i]!,
                    5,
                );
        });
    });
}

async function curveColors(page: Page) {
    // Count pixels of the first two profile colours (blue, orange) on the plot.
    return page
        .getByTestId('spectral-profiler-0-content')
        .evaluate((element) => {
            const colors = (window as any).app.isDarkTheme
                ? [
                      [76, 144, 240],
                      [236, 154, 60],
                  ]
                : [
                      [33, 93, 176],
                      [147, 86, 16],
                  ];
            const counts = [0, 0];
            for (const canvas of element.querySelectorAll('canvas')) {
                const context = canvas.getContext('2d');
                if (!context || !canvas.width || !canvas.height) continue;
                const rgba = context.getImageData(
                    0,
                    0,
                    canvas.width,
                    canvas.height,
                ).data;
                for (let i = 0; i < rgba.length; i += 4)
                    colors.forEach((rgb, index) => {
                        if (
                            rgba[i + 3] > 0 &&
                            rgb.every(
                                (value, j) =>
                                    Math.abs(rgba[i + j] - value) <= 2,
                            )
                        )
                            counts[index]++;
                    });
            }
            return counts;
        });
}

test.describe('Spectral Profile Smoothing', () => {
    test('Smoothing applies to every overlaid region profile', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('gaussian-emission-line.fits');
        await page.evaluate(async () => {
            const frame = (window as any).app.activeFrame;
            const first = await frame.regionSet.addRegionAsync(0, [
                { x: 8, y: 8 },
            ]);
            await frame.regionSet.addRegionAsync(0, [{ x: 4, y: 8 }]);
            frame.regionSet.setFocusedRegion(first);
        });
        await page.locator('#SpectralProfilerButton').click();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        const regions = profiler.getByTestId(
            'spectral-profiler-region-dropdown',
        );
        await regions.click();
        await page
            .getByRole('menuitem', { name: 'Region 1', exact: true })
            .press('Enter');
        await page.keyboard.press('Escape');
        const regionMode = profiler.getByRole('checkbox', {
            name: 'Region',
            exact: true,
        });
        await regionMode.locator('..').click();
        await expect(regionMode).toBeChecked();
        await regions.click();
        await page
            .getByRole('menuitem', { name: 'Region 2', exact: true })
            .click();
        await page.keyboard.press('Escape');
        const raw = [emission(8, 8), emission(4, 8)];
        await expect
            .poll(async () => (await spectralPlot(page)).raw.length)
            .toBe(2);
        expectCurves((await spectralPlot(page)).raw, raw);
        expect((await spectralPlot(page)).smoothed).toEqual([[], []]);

        await page
            .getByTestId('spectral-profiler-0-header-settings-button')
            .click();
        await page.getByRole('tab', { name: 'Smoothing' }).click();
        await page
            .getByTestId('smoothing-settings-method-dropdown')
            .selectOption('Boxcar');
        const kernel = page.getByTestId('smoothing-settings-kernel-input');
        await kernel.fill('3');
        await kernel.press('Tab');
        await expect(kernel).toHaveValue('3');
        const boxcar = raw.map((curve) => smooth(curve, [1, 1, 1]));
        await expect
            .poll(async () => (await spectralPlot(page)).smoothed.length)
            .toBe(2);
        expectCurves((await spectralPlot(page)).smoothed, boxcar);
        // Raw curves stay in the store; without Overlay only smoothed lines draw.
        expectCurves((await spectralPlot(page)).raw, raw);
        await carta.closeWidget('spectral-profiler-0-floating-settings');
        await page.mouse.move(0, 0);
        await expect
            .poll(async () => (await curveColors(page)).every((n) => n > 10))
            .toBe(true);
        const plot = profiler.locator('.line-plot-component');
        await noToast(page);
        await expect(plot).toHaveScreenshot('smoothing-two-regions-boxcar.png');
        const smoothOnly = await curveColors(page);

        // Overlay draws the raw curves too, so both colours gain pixels.
        await page
            .getByTestId('spectral-profiler-0-header-settings-button')
            .click();
        await page.getByRole('tab', { name: 'Smoothing' }).click();
        await page
            .getByTestId('smoothing-settings-overlay-toggle')
            .locator('..')
            .click();
        await expect(
            page.getByTestId('smoothing-settings-overlay-toggle'),
        ).toBeChecked();
        // Hanning, kernel 5: weights 0.25, 0.75, 1, 0.75, 0.25.
        await page
            .getByTestId('smoothing-settings-method-dropdown')
            .selectOption('Hanning');
        await kernel.fill('5');
        await kernel.press('Tab');
        await expect(kernel).toHaveValue('5');
        const weights = [1, 2, 3, 4, 5].map(
            (i) => 0.5 * (1 - Math.cos((2 * Math.PI * i) / 6)),
        );
        const hanning = raw.map((curve) => smooth(curve, weights));
        await expect
            .poll(async () => (await spectralPlot(page)).smoothed[0]?.[2])
            .toBeCloseTo(hanning[0][2]!, 5);
        expectCurves((await spectralPlot(page)).smoothed, hanning);
        await carta.closeWidget('spectral-profiler-0-floating-settings');
        await page.mouse.move(0, 0);
        await expect
            .poll(async () => {
                const counts = await curveColors(page);
                return counts.every((n, i) => n > smoothOnly[i]);
            })
            .toBe(true);
        await noToast(page);
        await expect(plot).toHaveScreenshot(
            'smoothing-two-regions-hanning-overlay.png',
        );

        // Removing a region drops its smoothed curve as well.
        await regions.click();
        await page
            .getByRole('menuitem', { name: 'Region 2', exact: true })
            .click();
        await page.keyboard.press('Escape');
        await expect
            .poll(async () => (await spectralPlot(page)).smoothed.length)
            .toBe(1);
        expectCurves((await spectralPlot(page)).smoothed, [hanning[0]]);
    });
});

// ---------------------------------------------------------- spectral line query

const C_KMS = 299792.458;
// Rest frequencies (MHz) at radio velocities 1 and 2 km/s for RESTFRQ = 1 GHz.
const restLines = [1000 * (1 - 1 / C_KMS), 1000 * (1 - 2 / C_KMS)];
const radioVelocity = (mhz: number) => C_KMS * (1 - mhz / 1000);

async function markerColumns(page: Page) {
    // Centres of the vertical line-ID markers on the profiler annotation layer.
    return page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>(
            '.spectral-profiler-widget .annotation-stage canvas',
        );
        if (!canvas?.width || !canvas.height) return [];
        const rgb = (window as any).app.isDarkTheme
            ? [50, 164, 103]
            : [28, 110, 66];
        const data = canvas
            .getContext('2d')!
            .getImageData(0, 0, canvas.width, canvas.height).data;
        const columns: number[] = [];
        for (let x = 0; x < canvas.width; x++) {
            let count = 0;
            for (let y = 0; y < canvas.height; y++) {
                const i = (y * canvas.width + x) * 4;
                if (
                    data[i] === rgb[0] &&
                    data[i + 1] === rgb[1] &&
                    data[i + 2] === rgb[2] &&
                    data[i + 3] > 0
                )
                    count++;
            }
            if (count > 0.3 * canvas.height) columns.push(x);
        }
        const centres: number[] = [];
        let start = -1;
        columns.forEach((x, i) => {
            if (start < 0) start = x;
            if (columns[i + 1] !== x + 1) {
                centres.push((start + x) / 2 / devicePixelRatio);
                start = -1;
            }
        });
        return centres;
    });
}

async function openLineQuery(page: Page) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    await page.evaluate(() => {
        const frame = (window as any).app.activeFrame;
        frame.setCursorPosition({ x: 8, y: 8 });
        frame.updateCursorRegion({ x: 8, y: 8 });
    });
    await carta.selectMenuItem('Widgets', ['Profiles', 'Spectral Profiler']);
    await page
        .getByTestId('spectral-profiler-0-header-settings-button')
        .click();
    await page
        .getByRole('tabpanel', { name: 'Conversion' })
        .getByTestId('spectral-profiler-coordinate-dropdown')
        .selectOption({ label: 'Radio velocity (km/s)' });
    await carta.closeWidget('spectral-profiler-0-floating-settings');
    await carta.selectMenuItem('Widgets', 'Spectral Line Query');
    const query = page.locator('.spectral-line-query-widget');
    // Move the floating query widget off the profiler plot.
    await page
        .locator(
            '[data-testid^="spectral-line-query-"][data-testid$="-header-title"]',
        )
        .first()
        .hover({ position: { x: 20, y: 10 } });
    await page.mouse.down();
    await page.mouse.move(700, 560, { steps: 8 });
    await page.mouse.up();
    await page
        .getByTestId('spectral-line-query-mode-dropdown')
        .selectOption('Range');
    await page
        .getByTestId('spectral-line-query-unit-dropdown')
        .selectOption('MHz');
    const from = page.getByTestId('spectral-line-query-from-input');
    const to = page.getByTestId('spectral-line-query-to-input');
    await from.fill('999.98');
    await from.press('Tab');
    await to.fill('1000.01');
    await to.press('Tab');
    return { query, carta };
}

test.describe('Spectral Line Query', () => {
    test('Column display and frequency shift controls move the plotted lines', async ({
        page,
    }) => {
        await page.route('https://splatalogue.online/**', (route) =>
            route.fulfill({
                json: restLines.map((mhz, i) => ({
                    species_id: i + 1,
                    name: `Mock ${i + 1}`,
                    chemical_name: `Mock chemical ${i + 1}`,
                    orderedFreq: String(mhz),
                    resolved_QNs: `${i + 1}-0`,
                    linelist: 'Mock',
                })),
            }),
        );
        const { query, carta } = await openLineQuery(page);
        await query.getByRole('button', { name: 'Query', exact: true }).click();
        await expect(
            page.getByTestId('spectral-line-query-result-info'),
        ).toContainText('Showing 2 line(s)');
        const store = () =>
            page.evaluate(() => {
                const s = (
                    window as any
                ).app.widgetsStore.spectralLineQueryWidgets
                    .values()
                    .next().value;
                return {
                    displayed: s.displayedColumnHeaders.map((h: any) => h.name),
                    shifted: Array.from(s.filterResult.get(3)?.data ?? []),
                    disabled: s.isRedshiftInputDisabled,
                };
            });
        const lines = () =>
            page.evaluate(() =>
                (window as any).app.widgetsStore
                    .getSpectralWidgetStoreByID('spectral-profiler-0')
                    .transformedSpectralLines.map((l: any) => l.value),
            );
        const resultHeaders = query.locator(
            '.result-table .bp6-table-column-name-text',
        );

        // Column configuration: hide Chemical Name and Rest Frequency, then restore one.
        expect((await store()).displayed).toContain('Chemical Name');
        const chemicalHeaders = resultHeaders.filter({
            hasText: 'Chemical Name',
        });
        // Blueprint renders the header in several table quadrants.
        await expect.poll(() => chemicalHeaders.count()).toBeGreaterThan(0);
        const shownCount = await chemicalHeaders.count();
        for (const row of [2, 4]) {
            const toggle = query.getByTestId(
                `catalog-header-table-switch-${row}`,
            );
            await toggle.scrollIntoViewIfNeeded();
            await toggle.locator('..').click();
            await expect(toggle).not.toBeChecked();
        }
        await expect
            .poll(async () => (await store()).displayed)
            .not.toContain('Chemical Name');
        expect((await store()).displayed).not.toContain('Rest Frequency');
        expect((await store()).displayed).toContain('Shifted Frequency');
        await expect(chemicalHeaders).toHaveCount(0);
        const chemical = query.getByTestId('catalog-header-table-switch-2');
        await chemical.locator('..').click();
        await expect(chemical).toBeChecked();
        await expect(chemicalHeaders).toHaveCount(shownCount);

        // Plot both lines at zero shift.
        await query
            .getByTestId('filterable-table-header-checkbox')
            .last()
            .locator('..')
            .click();
        await query.getByRole('button', { name: 'Plot', exact: true }).click();
        await expect
            .poll(lines)
            .toEqual(
                restLines.map((mhz) => expect.closeTo(radioVelocity(mhz), 6)),
            );
        await page.mouse.move(0, 0);
        await expect
            .poll(async () => (await markerColumns(page)).length)
            .toBe(2);
        const [p1, p2] = await markerColumns(page);
        const pixelsPerKms = p2 - p1; // the two lines are 1 km/s apart

        const shiftInput = page.getByTestId(
            'spectral-line-query-frequency-shift-input',
        );
        const shiftType = page.getByTestId(
            'spectral-line-query-frequency-shift-reference',
        );
        const replot = async () => {
            await query
                .getByRole('button', { name: 'Plot', exact: true })
                .click();
            await page.mouse.move(0, 0);
        };
        const expectShift = async (factor: number) => {
            await expect
                .poll(async () => (await store()).shifted)
                .toEqual(
                    restLines.map((mhz) => expect.closeTo(mhz * factor, 9)),
                );
            await replot();
            const velocities = restLines.map((mhz) =>
                radioVelocity(mhz * factor),
            );
            await expect
                .poll(lines)
                .toEqual(velocities.map((v) => expect.closeTo(v, 6)));
            // Marker pixels move by the same amount on the linear velocity axis.
            await expect
                .poll(async () =>
                    (await markerColumns(page)).map(
                        (p, i) =>
                            Math.abs(
                                p - (p1 + pixelsPerKms * (velocities[i] - 1)),
                            ) <= 1.5,
                    ),
                )
                .toEqual([true, true]);
        };

        // Radio velocity 1 km/s: f_obs = f_rest (1 - v / c).
        await shiftInput.fill('1');
        await shiftInput.press('Enter');
        await expectShift(1 - 1 / C_KMS);
        await noToast(page);
        await expect(
            page
                .locator('.spectral-profiler-widget .line-plot-component')
                .first(),
        ).toHaveScreenshot('line-query-velocity-shift.png');
        // A velocity at or above c is rejected and the last valid value kept.
        await shiftInput.fill(String(C_KMS));
        await shiftInput.press('Enter');
        await expect(shiftInput).toHaveValue('1');
        // Redshift z = 5e-6: f_obs = f_rest / (1 + z).
        await shiftType.selectOption('Redshift');
        await shiftInput.fill('0.000005');
        await shiftInput.press('Enter');
        await expectShift(1 / (1 + 5e-6));
        await shiftInput.fill('-1');
        await shiftInput.press('Enter');
        await expect(shiftInput).toHaveValue('0.000005');

        // With the profiler's rest-frame X axis on, the query shift is disabled
        // and lines sit at their rest frequencies on the rest-frame axis.
        await page
            .getByTestId('spectral-profiler-0-header-settings-button')
            .click();
        const conversion = page.getByRole('tabpanel', { name: 'Conversion' });
        await conversion
            .getByTestId('spectral-profiler-coordinate-dropdown')
            .selectOption({ label: 'Frequency (GHz)' });
        await page
            .getByTestId('spectral-profiler-x-axis-rest-frame-toggle')
            .locator('..')
            .click();
        await page
            .getByTestId('spectral-profiler-shift-mode-dropdown')
            .selectOption({ label: 'Redshift (z)' });
        const redshift = page.getByTestId('spectral-profiler-redshift-input');
        // z = 5e-6 keeps both rest frequencies inside the rest-frame axis.
        await redshift.fill('0.000005');
        await redshift.press('Tab');
        await carta.closeWidget('spectral-profiler-0-floating-settings');
        await expect.poll(async () => (await store()).disabled).toBe(true);
        await expect(shiftInput).toBeDisabled();
        await expect(shiftType).toBeDisabled();
        await expect(shiftInput).toHaveValue('0');
        await expect
            .poll(async () => (await store()).shifted)
            .toEqual(restLines.map((mhz) => expect.closeTo(mhz, 9)));
        await replot();
        await expect
            .poll(lines)
            .toEqual(restLines.map((mhz) => expect.closeTo(mhz / 1000, 9)));
        await expect
            .poll(async () => (await markerColumns(page)).length)
            .toBe(2);
    });
});

// -------------------------------------------------------------------- moments

test.describe('Moment Generator', () => {
    test.setTimeout(90_000);

    test('HDF5 cube moments honour a region and an include or exclude mask', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        await openMoments(page, 'ana-cube.hdf5');
        await new PlaywrightDevPage(page).fillSnippetInput(
            `const r=await app.frames[0].regionSet.addRegionAsync(3, [{x:8,y:8},{x:5,y:5}], 0, 'Mask ROI'); app.frames[0].regionSet.setFocusedRegion(r);`,
        );
        await control(page, 'region-dropdown').selectOption({
            label: 'Mask ROI',
        });
        // Pixels x, y = 6..10. Pixel (8, 8) has 4.5, 9, 18, 36, 72 K at 0..4 km/s;
        // pixel (8, 6) has 4.125, 8.25, 16.5, 33, 66 K.
        const spectrumAt = (y: number) =>
            [0, 1, 2, 3, 4].map((z) => hdf5Value(8, y, z));
        const moments = (values: number[], keep: (v: number) => boolean) => {
            const used = values.map((v, z) => [v, z]).filter(([v]) => keep(v));
            const m0 = used.reduce((s, [v]) => s + v, 0);
            return [m0, used.reduce((s, [v, z]) => s + v * z, 0) / m0];
        };
        for (const [mode, keep] of [
            ['Include', (v: number) => v >= 10 && v <= 100],
            ['Exclude', (v: number) => v < 10 || v > 100],
        ] as const) {
            await control(page, 'mask-dropdown').selectOption({ label: mode });
            await range(page, 'mask', 10, 100);
            const maps = await generate(page, ['0', '1'], 'ana-cube.hdf5');
            for (const [index, suffix] of [
                [0, 'integrated'],
                [1, 'weighted_coord'],
            ] as const) {
                const map = maps.find((m) =>
                    m.filename.includes(`.moment.${suffix}`),
                )!;
                expect([map.width, map.height]).toEqual([5, 5]);
                await activate(page, map.filename);
                // Map pixel (2, 2) is source (8, 8); (2, 0) is source (8, 6).
                for (const [y, mapY] of [
                    [8, 2],
                    [6, 0],
                ]) {
                    expect(
                        await pixel(page, 2, mapY),
                        `${mode} ${suffix} y=${y}`,
                    ).toBeCloseTo(moments(spectrumAt(y), keep)[index], 3);
                }
            }
            await activate(page, 'ana-cube.hdf5');
        }
    });

    test('Rest-frame spectral range selects the matching observed channels', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        await openMoments(page, 'cube.fits');
        const settings = page.getByTestId(
            'spectral-profiler-0-floating-settings-0-content',
        );
        await settings
            .getByRole('tab', { name: 'Conversion', exact: true })
            .click();
        await settings
            .getByRole('tabpanel', { name: 'Conversion' })
            .getByTestId('spectral-profiler-coordinate-dropdown')
            .selectOption({ label: 'Frequency (GHz)' });
        await page
            .getByTestId('spectral-profiler-x-axis-rest-frame-toggle')
            .locator('..')
            .click();
        await page
            .getByTestId('spectral-profiler-shift-mode-dropdown')
            .selectOption({ label: 'Redshift (z)' });
        const redshift = page.getByTestId('spectral-profiler-redshift-input');
        await redshift.fill('1');
        await redshift.press('Tab');
        await settings
            .getByRole('tab', { name: 'Moments', exact: true })
            .click();
        await expect(control(page, 'spectral-range-info')).toContainText(
            '(rest frame)',
        );
        // Channel n is observed at 1 - n / c GHz (c in km/s); with z = 1 its
        // rest-frame frequency is 2 (1 - n / c). The full range shows doubled.
        const restGHz = (n: number) => 2 * (1 - n / C_KMS);
        const from = control(page, 'spectral-range-from-input');
        const to = control(page, 'spectral-range-to-input');
        const shown = [
            Number(await from.inputValue()),
            Number(await to.inputValue()),
        ].sort((a, b) => a - b);
        expect(shown[0]).toBeCloseTo(restGHz(4), 6);
        expect(shown[1]).toBeCloseTo(restGHz(0), 6);
        // Select channels 1..3 in rest-frame GHz.
        await range(page, 'spectral', restGHz(1), restGHz(3));
        const maps = await generate(page, ['0', '1'], 'cube.fits');
        // Pixel (8, 8) has 3, 6, 12 K in channels 1..3 at 1..3 km/s. The moment
        // request carries no redshift, so moment 1 is the observed radio velocity.
        const expected: Record<string, number> = {
            integrated: 3 + 6 + 12,
            weighted_coord: (3 * 1 + 6 * 2 + 12 * 3) / 21,
        };
        for (const [suffix, value] of Object.entries(expected)) {
            const map = maps.find((m) =>
                m.filename.includes(`.moment.${suffix}`),
            )!;
            await activate(page, map.filename);
            expect(await pixel(page, 8, 8), suffix).toBeCloseTo(value, 3);
        }
    });
});

test('Blank and flat planes recover contrast after percentile and bin edits', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('conv-blank-rows.fits');
    await carta.selectMenuItem('Widgets', 'Histogram Widget');
    await page.evaluate(() => {
        const app = (window as any).app;
        app.preferenceStore.preferences.set('pixelGridVisible', false);
        const c = app.activeFrame.renderConfig;
        c.setColorMap('gray');
        c.setScaling(0);
    });
    for (const channel of [0, 1, 2, 3]) {
        await page.evaluate((channel) => {
            const app = (window as any).app;
            app.activeFrame.setChannel(channel);
            const w = app.widgetsStore.histogramWidgets.get('histogram-0');
            w.setAutoBins(false);
            w.setNumBins(10 + channel);
        }, channel);
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.activeFrame.channel),
            )
            .toBe(channel);
        const v = await pixel(page, 8, 8, true);
        const state = () =>
            page.evaluate(() => {
                const c = (window as any).app.activeFrame.renderConfig;
                return [
                    c.scaleMinVal,
                    c.scaleMaxVal,
                    c.channelHistogram?.bins?.reduce(
                        (a: number, b: number) => a + b,
                        0,
                    ),
                ];
            });
        await page.evaluate(
            (channel) =>
                (window as any).app.activeFrame.renderConfig.setPercentileRank(
                    channel < 2 ? 95 : 100,
                ),
            channel,
        );
        if (channel === 0) expect(v).toBeNaN();
        else expect(v).toBe(channel === 1 ? 0 : 16 + 100 * (channel - 2));
        await expect.poll(state).toEqual(
            [
                [0, 1, 0],
                [0, 0, 256],
                [0, 61, 240],
                [100, 161, 240],
            ][channel],
        );
        if (channel >= 2)
            await expect
                .poll(() =>
                    page.evaluate(() => {
                        const app = (window as any).app,
                            f = app.activeFrame;
                        const w =
                            app.widgetsStore.histogramWidgets.get(
                                'histogram-0',
                            );
                        const stored = app.regionHistograms
                            .get(f.frameInfo.fileId)
                            ?.get(-1)
                            ?.get(f.requiredStokes);
                        const data = stored?.get?.(w.configKey) ?? stored;
                        return [data?.channel, data?.histograms?.bins.length];
                    }),
                )
                .toEqual([channel, 10 + channel]);
        // Default blank color #137CBD. Linear gray scales the sample 16/61.
        await expect
            .poll(() => renderedPixelRgb(page, 8, 7))
            .toEqual(channel === 1 ? [0, 0, 0, 255] : [19, 124, 189, 255]);
        if (channel >= 2) {
            await expect
                .poll(() => renderedPixelRgb(page, 8, 8))
                .toEqual([67, 67, 67, 255]);
            // The gray lookup table can round the white endpoint down one level.
            await expect
                .poll(async () =>
                    Math.min(...(await renderedPixelRgb(page, 5, 6))),
                )
                .toBeGreaterThanOrEqual(254);
        }
    }
});

test('Empty histogram tail resets without changing raster clipping', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    const content = await openRenderConfig(page);
    const canvas = content.locator('.histogram-plot canvas[role="img"]');
    await expect(canvas).toBeVisible();
    const axes = () =>
        canvas.evaluate((element) => {
            let fiber = (element as any)[
                Object.keys(element).find((k) => k.startsWith('__reactFiber$'))!
            ];
            while (fiber && !fiber.stateNode?.plotRef) fiber = fiber.return;
            const { x, y } = fiber.stateNode.plotRef.scales;
            return [x.min, x.max, y.min, y.max];
        });
    const clip = () =>
        page.evaluate(() => {
            const c = (window as any).app.activeFrame.renderConfig;
            return [c.scaleMinVal, c.scaleMaxVal];
        });
    const plottedCount = () =>
        canvas.evaluate((element) => {
            let fiber = (element as any)[
                Object.keys(element).find((k) => k.startsWith('__reactFiber$'))!
            ];
            while (
                fiber &&
                !fiber.stateNode?.props?.multiPlotPropsMap?.has('histogram')
            )
                fiber = fiber.return;
            const data =
                fiber.stateNode.props.multiPlotPropsMap.get('histogram').data;
            return data.reduce((sum: number, p: any) => sum + p.y, 0);
        });
    await expect.poll(async () => (await axes())[0]).toBeLessThan(-3);
    await page.evaluate(() =>
        (window as any).app.activeFrame.renderConfig.setCustomScale(0, 3),
    );
    await expect
        .poll(async () =>
            Math.abs((await renderedPixelRgb(page, 8, 8))[0] - 127.5),
        )
        .toBeLessThan(1);
    const before = await axes();
    const limits = await clip();
    const rgb = await renderedPixelRgb(page, 8, 8);
    // Channel zero has no pixels between the negative stripe and +1 K.
    await page.evaluate(() =>
        (window as any).app.widgetsStore.renderConfigWidgets
            .get('render-config-0')
            .setXBounds(-1, 0.5),
    );
    await expect
        .poll(async () => (await axes()).slice(0, 2))
        .toEqual([-1, 0.5]);
    await expect.poll(plottedCount).toBe(0);
    const [, , lo, hi] = await axes();
    expect([lo, hi].every(Number.isFinite)).toBe(true);
    expect(hi).toBeGreaterThan(lo);
    expect(await clip()).toEqual(limits);
    await canvas.dblclick({ force: true });
    await expect.poll(axes).toEqual(before);
    await expect.poll(plottedCount).toBe(255);
    expect(await clip()).toEqual(limits);
    expect(await renderedPixelRgb(page, 8, 8)).toEqual(rgb);
    await content.getByTestId('clip-button-100').click();
    await expect.poll(clip).toEqual([-3.875, 1.9375]);
    await expect.poll(() => renderedPixelRgb(page, 8, 8)).not.toEqual(rgb);
});

test('Solid spectral query markers span the exported PNG and clear on the next export', async ({
    page,
}, info) => {
    await page.route('https://splatalogue.online/**', (route) =>
        route.fulfill({
            json: restLines.map((mhz, i) => ({
                species_id: i + 1,
                name: 'Line ' + i,
                chemical_name: 'Line ' + i,
                orderedFreq: String(mhz),
                resolved_QNs: '1-0',
                linelist: 'Mock',
            })),
        }),
    );
    const { query } = await openLineQuery(page);
    const button = (name: string) =>
        query.getByRole('button', { name, exact: true });
    await button('Query').click();
    await expect(
        page.getByTestId('spectral-line-query-result-info'),
    ).toContainText('Showing 2 line(s)');
    await query
        .getByTestId('filterable-table-header-checkbox')
        .last()
        .locator('..')
        .click();
    await button('Plot').click();
    await expect.poll(async () => (await markerColumns(page)).length).toBe(2);
    const columns = await markerColumns(page);
    // A dashed mean is drawn before the solid query lines in the PNG.
    await page.evaluate(() =>
        (window as any).app.widgetsStore
            .getSpectralWidgetStoreByID('spectral-profiler-0')
            .setMeanRmsVisible(true),
    );
    const plot = page
        .locator('.spectral-profiler-widget .line-plot-component')
        .first();
    const coverage = async (base64?: string) =>
        page.evaluate(
            async ({ base64, columns }) => {
                const screen = document.querySelector(
                    '.spectral-profiler-widget .annotation-stage canvas',
                ) as HTMLCanvasElement;
                let c = screen;
                if (base64) {
                    const img = new Image();
                    img.src = 'data:image/png;base64,' + base64;
                    await img.decode();
                    c = document.createElement('canvas');
                    c.width = img.width;
                    c.height = img.height;
                    c.getContext('2d')!.drawImage(img, 0, 0);
                }
                const data = c
                    .getContext('2d')!
                    .getImageData(0, 0, c.width, c.height).data;
                // Allow antialiasing over a neutral background. A dashed line leaves gaps in this central band.
                return columns.map((x) => {
                    let hit = 0,
                        total = 0;
                    for (
                        let y = Math.floor(c.height * 0.25);
                        y < c.height * 0.7;
                        y++
                    ) {
                        total++;
                        for (let dx = -2; dx <= 2; dx++) {
                            const j =
                                4 *
                                (y * c.width +
                                    Math.round(x * devicePixelRatio) +
                                    dx);
                            if (
                                data[j + 3] > 0 &&
                                data[j + 1] > data[j] + 20 &&
                                data[j + 1] > data[j + 2] + 10
                            ) {
                                hit++;
                                break;
                            }
                        }
                    }
                    return hit / total;
                });
            },
            { base64, columns },
        );
    await expect
        .poll(() =>
            plot.locator('canvas[role="img"]').evaluate((canvas) => {
                let fiber = (canvas as any)[
                    Object.keys(canvas).find((k) =>
                        k.startsWith('__reactFiber$'),
                    )!
                ];
                while (fiber && !fiber.stateNode?.props?.markers)
                    fiber = fiber.return;
                return fiber?.stateNode.props.markers.some(
                    (m: any) => m.id === 'marker-mean',
                );
            }),
        )
        .toBe(true);
    const onScreen = await coverage();
    const exportCoverage = async (name: string) => {
        await plot.hover();
        const pending = page.waitForEvent('download');
        await plot
            .locator('.profiler-toolbar a')
            .filter({ has: page.locator('[data-icon="floppy-disk"]') })
            .click();
        const bytes = await readFile((await (await pending).path())!);
        await info.attach(name, { body: bytes, contentType: 'image/png' });
        return coverage(bytes.toString('base64'));
    };
    const marked = await exportCoverage('lines.png');
    await button('Clear plot').click();
    await expect.poll(() => markerColumns(page)).toEqual([]);
    const cleared = await exportCoverage('cleared.png');

    for (const i of [0, 1]) {
        expect(onScreen[i]).toBeGreaterThan(0.95);
        expect(marked[i]).toBeGreaterThan(0.95);
        expect(cleared[i]).toBeLessThan(0.05);
    }
});

test('A replaced spectral line query ignores an older reply', async ({
    page,
}) => {
    let old: (() => Promise<void>) | undefined;
    let requests = 0;
    await page.route('https://splatalogue.online/**', async (route) => {
        const i = requests++;
        const name = i ? 'New molecule' : 'Old molecule';
        const reply = () =>
            route.fulfill({
                json: [
                    {
                        species_id: i + 1,
                        name,
                        chemical_name: name,
                        orderedFreq: String(restLines[i]),
                        resolved_QNs: '1-0',
                        linelist: 'Mock',
                    },
                ],
            });
        if (!i) old = reply;
        else await reply();
    });
    const { query } = await openLineQuery(page);
    // The loading overlay blocks pointer input. Use the same widget's query action
    // for both ranges so the test can wait for the exact completion of each request.
    const run = (range: number[]) =>
        page.evaluateHandle((range) => {
            const w = (window as any).app.widgetsStore.spectralLineQueryWidgets
                .values()
                .next().value;
            w.setQueryRange(range);
            return { request: w.query() };
        }, range);
    const first = await run([999.995, 999.999]);
    await expect.poll(() => !!old).toBe(true);
    const replacement = await run([999.992, 999.994]);
    await replacement.evaluate(({ request }) => request);
    await expect(query).toContainText('New molecule');
    await query
        .getByTestId('filterable-table-header-checkbox')
        .last()
        .locator('..')
        .click();
    await query.getByRole('button', { name: 'Plot', exact: true }).click();
    const lines = () =>
        page.evaluate(() =>
            (window as any).app.widgetsStore
                .getSpectralWidgetStoreByID('spectral-profiler-0')
                .transformedSpectralLines.map((l: any) => [l.species, l.value]),
        );
    const expected = [['New molecule', expect.closeTo(2, 6)]];
    await expect.poll(lines).toEqual(expected);
    await expect.poll(async () => (await markerColumns(page)).length).toBe(1);
    const positions = await markerColumns(page);
    await old!();
    await first.evaluate(({ request }) => request);
    await waitForPaint(page);
    expect(await lines()).toEqual(expected);
    expect(await markerColumns(page)).toEqual(positions);
    // Remove the stale-row guard and marker once superseded replies are ignored.
    const row = query.getByText(/^(New|Old) molecule$/).first();
    await expect(row).toHaveText(/^(New|Old) molecule$/);
    test.fail(
        true,
        'The late reply replaces the new table row while its marker stays correct',
    );
    await expect(query).toContainText('New molecule', { timeout: 1000 });
    await expect(query).not.toContainText('Old molecule');
});

// carta-frontend #3329: the step between the colorbar numbers was too small to change them, so the
// loop that lists them filled the memory and the image viewer stopped with an error.
test('An extremely narrow clip range still shows the image', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    const content = await openRenderConfig(page);
    // 1.0000000000000004 is two steps of a double above 1.
    for (const [input, value] of [
        ['clip-min-input', '1'],
        ['clip-max-input', '1.0000000000000004'],
    ]) {
        await content.getByTestId(input).fill(value);
        await content.getByTestId(input).press('Enter');
    }
    await expect
        .poll(() =>
            page.evaluate(() => {
                const { scaleMinVal, scaleMaxVal } = (window as any).app
                    .activeFrame.renderConfig;
                return [scaleMinVal, scaleMaxVal];
            }),
        )
        .toEqual([1, 1.0000000000000004]);
    await expect(page.getByText('Error rendering component')).toHaveCount(0);
    // The middle of cube.fits is 1.5, above the clip range, so gray shows it white.
    await expect
        .poll(() =>
            page
                .locator('#raster-canvas')
                .first()
                .evaluate((source: HTMLCanvasElement) => {
                    const copy = document.createElement('canvas');
                    copy.width = source.width;
                    copy.height = source.height;
                    const context = copy.getContext('2d')!;
                    context.drawImage(source, 0, 0);
                    return Array.from(
                        context.getImageData(
                            Math.floor(copy.width / 2),
                            Math.floor(copy.height / 2),
                            1,
                            1,
                        ).data,
                    );
                }),
        )
        .toEqual([255, 255, 255, 255]);
});
