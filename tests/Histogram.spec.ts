import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '../fixtures';
import { LayoutName, PlaywrightDevPage } from '../utilities';
import {
    WorkspaceDatabase,
    save,
    openWorkspace,
    PreferenceStore,
} from './helpers/workspace';

test('Histogram widget follows the image channel', async ({
    page,
}, testInfo) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    await carta.applyLayout(LayoutName.Default);
    await carta.selectMenuItem('Widgets', 'Histogram Widget');

    const widget = page.locator('.histogram-widget');
    const plot = widget.locator('.histogram-plot');
    await expect(plot).toBeVisible();

    const histogram = () =>
        page.evaluate(() => {
            const app = (window as any).app;
            const frame = app.activeFrame;
            // Frontends with the fix of carta-frontend#3257 keep a histogram
            // for each configuration.
            const stored = app.regionHistograms
                .get(frame.frameInfo.fileId)
                ?.get(-1)
                ?.get(frame.requiredStokes);
            const data = (
                stored?.get?.(
                    app.widgetsStore.histogramWidgets.get('histogram-0')
                        .configKey,
                ) ?? stored
            )?.histograms;
            return {
                channel: frame.channel,
                binCount: data?.bins?.length,
                count: data?.bins?.reduce(
                    (sum: number, n: number) => sum + n,
                    0,
                ),
                firstBinCenter: data?.firstBinCenter,
                binWidth: data?.binWidth,
                bins: data?.bins ? Array.from(data.bins) : [],
            };
        });
    const checkBins = async (scale: number) => {
        const data = await histogram();
        expect(data.binWidth).toBeGreaterThan(0);
        const expected = Array<number>(data.binCount).fill(0);
        const lowerEdge = data.firstBinCenter - data.binWidth / 2;
        for (let y = 0; y < 16; y++) {
            for (let x = 0; x < 16; x++) {
                if (x === 1 && y === 1) continue;
                const value =
                    (x === 2 ? (scale === 1 ? -2 : 2) : scale) * (1 + y / 16);
                const bin = Math.min(
                    expected.length - 1,
                    Math.floor((value - lowerEdge) / data.binWidth),
                );
                expect(bin).toBeGreaterThanOrEqual(0);
                expected[bin]++;
            }
        }
        expect(data.bins).toEqual(expected);
    };
    await expect
        .poll(histogram)
        .toMatchObject({ channel: 0, binCount: 16, count: 255 });
    await checkBins(1);
    await page.evaluate(() => {
        const frame = (window as any).app.activeFrame;
        frame.setCursorPosition({ x: 8, y: 8 });
        frame.updateCursorRegion({ x: 8, y: 8 });
    });
    await expect(page.getByTestId('viewer-cursor-info-bar')).toContainText(
        'Velocity: 0.0000 km/s',
    );
    await expect(page.getByTestId('x-profiler-info')).toContainText('Data:');
    const firstProfile = await page
        .getByTestId('x-profiler-info')
        .textContent();
    const firstPlot = await plot.screenshot();

    await page.getByTestId('animator-0-header-title').click();
    await page.getByTestId('animator-last-button').click();
    await expect
        .poll(histogram)
        .toMatchObject({ channel: 4, binCount: 16, count: 255 });
    await expect
        .poll(async () => (await histogram()).firstBinCenter)
        .toBeGreaterThan(0);
    await checkBins(16);
    await testInfo.attach('histogram-last-channel.png', {
        body: await plot.screenshot(),
        contentType: 'image/png',
    });
    expect((await histogram()).firstBinCenter).toBeGreaterThan(0);
    await expect(page.getByTestId('viewer-cursor-info-bar')).toContainText(
        'Velocity: 4.0000 km/s',
    );
    await expect(page.getByTestId('x-profiler-info')).toContainText('Data:');
    expect(await page.getByTestId('x-profiler-info').textContent()).not.toBe(
        firstProfile,
    );
    expect((await plot.screenshot()).equals(firstPlot)).toBe(false);

    await page.getByTestId('histogram-0-header-settings-button').click();
    const settings = page.locator('.histogram-settings-panel');
    await expect(settings).toBeVisible();
    await settings
        .locator('.bp6-form-group')
        .filter({ hasText: 'Auto pixel bounds' })
        .locator('.bp6-control-indicator')
        .click();
    const min = settings
        .locator('.bp6-form-group')
        .filter({ hasText: 'X min' })
        .getByRole('spinbutton');
    const max = settings
        .locator('.bp6-form-group')
        .filter({ hasText: 'X max' })
        .getByRole('spinbutton');
    const boundsState = () =>
        page.evaluate(() => {
            const store = (window as any).app.widgetsStore.histogramWidgets.get(
                'histogram-0',
            );
            return {
                canGenerate: store.isAbleToGenerate,
                fixedBounds: store.isFixedBounds,
                min: store.minPix,
                max: store.maxPix,
            };
        });
    const validBounds = await boundsState();
    await min.fill(await max.inputValue());
    await min.press('Tab');
    await expect
        .poll(boundsState)
        .toEqual({ ...validBounds, canGenerate: false });

    await max.fill('10');
    await min.fill('2');
    await min.press('Tab');
    await expect
        .poll(boundsState)
        .toEqual({ canGenerate: true, fixedBounds: true, min: 2, max: 10 });
    await expect.poll(histogram).toMatchObject({ channel: 4, count: 16 });
    await settings.getByRole('button', { name: 'Reset config' }).click();
    await expect.poll(histogram).toMatchObject({ channel: 4, count: 255 });
});

async function openRegressionHistogram(page: Page) {
    page.setDefaultTimeout(10_000);
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.setTestPreferences();
    await carta.loadImage('cube.fits');
    await carta.applyLayout(LayoutName.Default);
    await carta.selectMenuItem('Widgets', 'Histogram Widget');
    const plot = page.locator('.histogram-widget .histogram-plot');
    await expect(plot.locator('canvas[role="img"]')).toBeVisible();
    await expect
        .poll(() =>
            page.evaluate(() => {
                const app = (window as any).app;
                const stored = app.regionHistograms
                    .get(app.activeFrame.frameInfo.fileId)
                    ?.get(-1)
                    ?.get(app.activeFrame.requiredStokes);
                return (stored?.get?.('bins:auto;bounds:auto') ?? stored)
                    ?.histograms?.bins?.length;
            }),
        )
        .toBe(16);
    return { carta, plot };
}

async function greenHistogramMarkers(page: Page, png?: string) {
    return page.evaluate(async (png) => {
        let source: HTMLCanvasElement | HTMLImageElement;
        if (png) {
            const image = new Image();
            image.src = `data:image/png;base64,${png}`;
            await image.decode();
            source = image;
        } else {
            source = document.querySelector<HTMLCanvasElement>(
                '.histogram-widget .annotation-stage canvas',
            )!;
        }
        const canvas = document.createElement('canvas');
        canvas.width = source.width;
        canvas.height = source.height;
        const context = canvas.getContext('2d')!;
        context.drawImage(source, 0, 0);
        const rgba = context.getImageData(
            0,
            0,
            canvas.width,
            canvas.height,
        ).data;
        let left = canvas.width,
            right = -1,
            top = canvas.height,
            bottom = -1,
            count = 0;
        let lineLeft = canvas.width,
            lineRight = -1,
            lineTop = canvas.height,
            lineBottom = -1;
        for (let y = 0; y < canvas.height; y++)
            for (let x = 0; x < canvas.width; x++) {
                const i = (y * canvas.width + x) * 4;
                if (
                    rgba[i + 3] &&
                    rgba[i + 1] - rgba[i] > 10 &&
                    rgba[i + 1] - rgba[i + 2] > 3
                ) {
                    count++;
                    left = Math.min(left, x);
                    right = Math.max(right, x);
                    top = Math.min(top, y);
                    bottom = Math.max(bottom, y);
                    if (
                        rgba[i + 3] > 150 &&
                        rgba[i + 1] - rgba[i] > 30 &&
                        rgba[i + 1] - rgba[i + 2] > 15
                    ) {
                        lineLeft = Math.min(lineLeft, x);
                        lineRight = Math.max(lineRight, x);
                        lineTop = Math.min(lineTop, y);
                        lineBottom = Math.max(lineBottom, y);
                    }
                }
            }
        return {
            count,
            left,
            right,
            top,
            bottom,
            lineLeft,
            lineRight,
            lineTop,
            lineBottom,
        };
    }, png);
}

test('Histogram mean/RMS markers render vertically, export, refresh and hide', async ({
    page,
}, testInfo) => {
    test.setTimeout(90_000);
    const { carta, plot } = await openRegressionHistogram(page);
    await expect
        .poll(() => greenHistogramMarkers(page).then((value) => value.count))
        .toBe(0);
    await page.getByTestId('histogram-0-header-settings-button').click();
    await page.getByRole('tab', { name: 'Styling', exact: true }).click();
    const toggle = page
        .locator('.histogram-settings-panel .bp6-form-group')
        .filter({ hasText: 'Show mean/RMS' })
        .getByRole('checkbox');
    await expect(toggle).not.toBeChecked();
    await toggle.check({ force: true });
    await carta.closeWidget('histogram-0-floating-settings');
    await expect(page.locator('.histogram-settings-panel')).toBeHidden();
    await page.mouse.move(0, 0);
    await expect
        .poll(() => greenHistogramMarkers(page).then((value) => value.count))
        .toBeGreaterThan(0);
    const onscreen = await greenHistogramMarkers(page);
    expect(onscreen.right - onscreen.left).toBeGreaterThan(10);
    expect(onscreen.lineBottom - onscreen.lineTop).toBeGreaterThan(20);
    expect(onscreen.lineRight - onscreen.lineLeft).toBeLessThanOrEqual(3);
    await expect(plot).toHaveScreenshot('histogram-mean-rms-visible.png');
    await plot.hover();
    const pending = page.waitForEvent('download');
    await plot
        .locator('.profiler-toolbar a')
        .filter({ has: page.locator('[data-icon="floppy-disk"]') })
        .click();
    const download = await pending;
    const output = testInfo.outputPath('histogram-mean-rms-export.png');
    await download.saveAs(output);
    const exported = await greenHistogramMarkers(
        page,
        (await readFile(output)).toString('base64'),
    );
    for (const key of [
        'left',
        'right',
        'top',
        'bottom',
        'lineLeft',
        'lineRight',
    ] as const) {
        expect(
            Math.abs(exported[key] - onscreen[key]),
            key,
        ).toBeLessThanOrEqual(3);
    }
    // Excluding the mean and its entire RMS band must also exclude them from PNG.
    await page.evaluate(() =>
        (window as any).app.widgetsStore.histogramWidgets
            .get('histogram-0')
            .setXBounds(-4, -3),
    );
    await page.mouse.move(0, 0);
    await expect
        .poll(() => greenHistogramMarkers(page).then((value) => value.count))
        .toBe(0);
    await plot.hover();
    const clippedPending = page.waitForEvent('download');
    await plot
        .locator('.profiler-toolbar a')
        .filter({ has: page.locator('[data-icon="floppy-disk"]') })
        .click();
    const clipped = await clippedPending;
    expect(
        (
            await greenHistogramMarkers(
                page,
                (await readFile((await clipped.path())!)).toString('base64'),
            )
        ).count,
    ).toBe(0);
    await page.evaluate(() =>
        (window as any).app.widgetsStore.histogramWidgets
            .get('histogram-0')
            .clearXYBounds(),
    );
    await page.getByTestId('animator-0-header-title').click();
    await page.getByTestId('animator-last-button').click();
    await expect
        .poll(() =>
            page.evaluate(() => {
                const app = (window as any).app;
                const stored = app.regionHistograms
                    .get(app.activeFrame.frameInfo.fileId)
                    ?.get(-1)
                    ?.get(app.activeFrame.requiredStokes);
                return (stored?.get?.('bins:auto;bounds:auto') ?? stored)
                    ?.histograms?.mean;
            }),
        )
        .toBeGreaterThan(10);
    await expect
        .poll(() => greenHistogramMarkers(page).then((value) => value.count))
        .toBeGreaterThan(0);
    await page.getByTestId('histogram-0-header-settings-button').click();
    await page.getByRole('tab', { name: 'Styling', exact: true }).click();
    await expect(toggle).toBeChecked();
    await toggle.uncheck({ force: true });
    await carta.closeWidget('histogram-0-floating-settings');
    await expect(page.locator('.histogram-settings-panel')).toBeHidden();
    await page.mouse.move(0, 0);
    await expect
        .poll(() => greenHistogramMarkers(page).then((value) => value.count))
        .toBe(0);
    await expect(plot).toHaveScreenshot('histogram-mean-rms-hidden.png');
    await page.getByTestId('viewer-div').screenshot({
        path: testInfo.outputPath('histogram-marker-channel-viewer.png'),
    });
});

test('Histogram exports zero-centered and single selected bins', async ({
    page,
}, testInfo) => {
    test.setTimeout(60_000);
    const { plot } = await openRegressionHistogram(page);
    await page.evaluate(() => {
        const store = (window as any).app.widgetsStore.histogramWidgets.get(
            'histogram-0',
        );
        store.setAutoBounds(false);
        store.setMinPix(-1);
        store.setMaxPix(31);
        store.setAutoBins(false);
        store.setNumBins(16);
    });
    await expect
        .poll(() =>
            page.evaluate(() => {
                const app = (window as any).app;
                const stored = app.regionHistograms
                    .get(app.activeFrame.frameInfo.fileId)
                    ?.get(-1)
                    ?.get(app.activeFrame.requiredStokes);
                const histogram = (
                    stored?.get?.(
                        app.widgetsStore.histogramWidgets.get('histogram-0')
                            .configKey,
                    ) ?? stored
                )?.histograms;
                return {
                    center: histogram?.firstBinCenter,
                    width: histogram?.binWidth,
                    bins: histogram?.bins?.length,
                };
            }),
        )
        .toEqual({ center: 0, width: 2, bins: 16 });
    const exportRows = async () => {
        await plot.hover();
        const pending = page.waitForEvent('download');
        await plot
            .locator('.profiler-toolbar a')
            .filter({ has: page.locator('[data-icon="th"]') })
            .click();
        const download = await pending;
        return (await readFile((await download.path())!, 'utf8'))
            .trim()
            .split('\n')
            .filter((line) => !line.startsWith('#'))
            .map((line) => line.split('\t').map(Number));
    };
    const rows = await exportRows();
    expect(rows).toHaveLength(16);
    expect(rows[0][0]).toBe(0);
    // Channel 0 of cube.fits has no value from -1 to 1, and 239 values from 1 to 3. The plot has a
    // log scale, but the export gives the counts.
    expect(rows[0][1]).toBe(0);
    expect(rows[1]).toEqual([2, 239]);
    expect(new Set(rows.map((row) => row[0])).size).toBe(16);
    await page.mouse.move(0, 0);
    await expect(plot).toHaveScreenshot('histogram-zero-first-bin.png');
    await page.evaluate(() =>
        (window as any).app.widgetsStore.histogramWidgets
            .get('histogram-0')
            .setXBounds(0, 0),
    );
    expect(await exportRows()).toEqual([rows[0]]);
    await page.mouse.move(0, 0);
    await plot.screenshot({
        path: testInfo.outputPath('histogram-single-selected-bin.png'),
    });
    await page.getByTestId('viewer-div').screenshot({
        path: testInfo.outputPath('histogram-zero-bin-viewer.png'),
    });
});

test('Histogram with a log scale has ticks when it is zoomed in below 1', async ({
    page,
}) => {
    const { plot } = await openRegressionHistogram(page);
    await page.evaluate(() => {
        const widget = (window as any).app.widgetsStore.histogramWidgets.get(
            'histogram-0',
        );
        widget.setLogScale(true);
        widget.setYBounds(0.05, 0.9);
    });
    await page.mouse.move(0, 0);
    await expect(plot).toHaveScreenshot('histogram-log-ticks-below-one.png');

    // Capture the labels Chart.js draws when the range contains no round tick.
    const labels = await plot
        .locator('canvas[role="img"]')
        .evaluateHandle((element) => {
            const context = (element as HTMLCanvasElement).getContext('2d')!;
            const drawn: string[] = [];
            const draw = context.fillText.bind(context);
            context.fillText = (text, ...args) => {
                drawn.push(text);
                draw(text, ...args);
            };
            (window as any).app.widgetsStore.histogramWidgets
                .get('histogram-0')
                .setYBounds(0.51, 0.59);
            return drawn;
        });
    await expect
        .poll(() => labels.jsonValue())
        .toEqual(expect.arrayContaining(['5.10e-1', '5.90e-1']));
});

test('Manual histogram bins survive opening settings after a fresh workspace restore', async ({
    page,
    baseURL,
}, info) => {
    test.setTimeout(60000);
    const database = new WorkspaceDatabase();
    await database.install(page);
    await new PreferenceStore().install(page);
    // Delay REGION_HISTOGRAM_DATA until the saved widget has been created.
    const histogramData = 23;
    let hold = false;
    const delayed: Array<() => void> = [];
    await page.routeWebSocket(
        new RegExp('localhost:' + new URL(baseURL!).port + '/'),
        (ws) => {
            const backend = ws.connectToServer();
            backend.onMessage((data) => {
                if (
                    hold &&
                    Buffer.isBuffer(data) &&
                    data.length >= 8 &&
                    data.readUInt16LE(0) === histogramData
                )
                    delayed.push(() => ws.send(data));
                else ws.send(data);
            });
        },
    );
    const { carta, plot } = await openRegressionHistogram(page);
    const settings = page.getByTestId('histogram-0-header-settings-button');
    await settings.click();
    const panel = page.locator('.histogram-settings-panel');
    await panel
        .locator('.bp6-form-group')
        .filter({ hasText: 'Auto bins' })
        .locator('.bp6-control-indicator')
        .click();
    const bins = panel.getByRole('slider');
    await expect(bins).toHaveAttribute('aria-valuenow', '16');
    await bins.press('ArrowLeft');
    await expect(bins).toHaveAttribute('aria-valuenow', '15');
    await carta.closeWidget('histogram-0-floating-settings');
    await save(page, database);

    hold = true;
    const releaseAfterCreation = async () => {
        await expect.poll(() => delayed.length).toBeGreaterThan(0);
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app?.widgetsStore.histogramWidgets.size,
                ),
            )
            .toBe(1);
        hold = false;
        delayed.forEach((send) => send());
    };
    const [recoveries] = await Promise.all([
        openWorkspace(page, 'roundtrip', { checkSave: false }),
        releaseAfterCreation(),
    ]);
    expect(recoveries).toBe(0);
    await expect(plot).toBeVisible();
    await expect
        .poll(() =>
            page.evaluate(
                () =>
                    (window as any).app.widgetsStore.histogramWidgets.get(
                        'histogram-0',
                    ).currentNumBins,
            ),
        )
        .toBe(15);
    await info.attach('restored-histogram.png', {
        body: await plot.screenshot(),
        contentType: 'image/png',
    });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await settings.click();
    await expect
        .poll(async () => errors.length > 0 || (await bins.isVisible()))
        .toBe(true);
    expect(errors).toEqual([]);
    await expect(bins).toHaveAttribute('aria-valuenow', '15');
});

test('Histogram widgets with different bins both follow the channel', async ({
    page,
}) => {
    const { carta } = await openRegressionHistogram(page);
    await carta.selectMenuItem('Widgets', 'Histogram Widget');
    await expect(page.locator('.histogram-widget')).toHaveCount(2);
    await page.evaluate(() => {
        const store = (window as any).app.widgetsStore.histogramWidgets.get(
            'histogram-1',
        );
        store.setAutoBins(false);
        store.setNumBins(12);
    });

    // What the plots show: every finite pixel of the channel, in 16 and 12 bins.
    const shown = () =>
        page.evaluate(() =>
            ['histogram-0', 'histogram-1'].map((id) => {
                const app = (window as any).app;
                const widget = app.widgetsStore.histogramWidgets.get(id);
                const stored = app.regionHistograms
                    .get(app.activeFrame.frameInfo.fileId)
                    ?.get(-1)
                    ?.get(app.activeFrame.requiredStokes);
                const data = stored?.get?.(widget.configKey) ?? stored;
                const bins = Array.from<number>(data?.histograms?.bins ?? []);
                return {
                    channel: data?.channel,
                    bins,
                    pixels: bins.reduce((sum, n) => sum + n, 0),
                };
            }),
        );
    for (const channel of [0, 3, 1]) {
        await page.evaluate(
            (channel) => (window as any).app.activeFrame.setChannel(channel),
            channel,
        );
        // cube.fits has one NaN and a distinct spectral line in column 2.
        const values = Array.from({ length: 256 }, (_, i) => {
            const x = i % 16,
                y = Math.floor(i / 16);
            return x === 1 && y === 1
                ? NaN
                : (x === 2 ? channel - 2 : 2 ** channel) * (1 + y / 16);
        }).filter(Number.isFinite);
        const min = Math.min(...values),
            max = Math.max(...values);
        const expected = [16, 12].map((count) => {
            const bins = Array(count).fill(0);
            for (const value of values)
                bins[
                    Math.min(
                        count - 1,
                        Math.floor(((value - min) * count) / (max - min)),
                    )
                ]++;
            return { channel, bins, pixels: 255 };
        });
        await expect.poll(shown).toEqual(expected);
        await expect(
            page.locator('.histogram-widget canvas[role="img"]'),
        ).toHaveCount(2);
    }
    for (const [i, plot] of (
        await page.locator('.histogram-widget .histogram-plot').all()
    ).entries()) {
        await test.info().attach(`histogram-${i}.png`, {
            body: await plot.screenshot(),
            contentType: 'image/png',
        });
    }
});

for (const [file, scale] of [
    ['cube.fits', 1],
    ['faint.fits', 1e-6],
] as const) {
    test(
        'Manual pixel bounds ignore histogram zoom on ' + file,
        async ({ page }) => {
            const carta = new PlaywrightDevPage(page);
            await carta.goto();
            await carta.loadImage(file);
            await carta.selectMenuItem('Widgets', 'Histogram Widget');
            await expect(
                page.locator('.histogram-widget canvas[role="img"]'),
            ).toBeVisible();
            const state = () =>
                page.evaluate(() => {
                    const app = (window as any).app,
                        f = app.activeFrame,
                        w =
                            app.widgetsStore.histogramWidgets.get(
                                'histogram-0',
                            );
                    const all = app.regionHistograms
                        .get(f.frameInfo.fileId)
                        ?.get(-1)
                        ?.get(f.requiredStokes);
                    const h = (all?.get?.(w.configKey) ?? all)?.histograms;
                    return {
                        bounds: [w.minPix, w.maxPix],
                        bins: Array.from(h?.bins ?? []),
                        width: h?.binWidth,
                        first: h?.firstBinCenter,
                    };
                });
            await expect.poll(async () => (await state()).bins.length).toBe(16);
            await page.evaluate(
                (s) =>
                    (window as any).app.widgetsStore.histogramWidgets
                        .get('histogram-0')
                        .setXBounds(s, 1.25 * s),
                scale,
            );
            await page
                .getByTestId('histogram-0-header-settings-button')
                .click();
            const field = (name: string) =>
                page
                    .locator('.histogram-settings-panel .bp6-form-group')
                    .filter({ hasText: name });
            await field('Auto pixel bounds')
                .locator('.bp6-control-indicator')
                .click();
            const min = field('X min').getByRole('spinbutton'),
                max = field('X max').getByRole('spinbutton');
            // The bounds are the first and last centers of 16 bins across the data range.
            const half = (1.9375 + 3.875) / 32;
            expect(Number(await min.inputValue()) / scale).toBeCloseTo(
                -3.875 + half,
                4,
            );
            expect(Number(await max.inputValue()) / scale).toBeCloseTo(
                1.9375 - half,
                4,
            );
            await min.fill(String(-scale));
            await min.press('Tab');
            await max.fill(String(1.5 * scale));
            await max.press('Tab');
            await expect
                .poll(async () => (await state()).bounds)
                .toEqual([-scale, 1.5 * scale]);
            await expect
                .poll(async () => (await state()).width / scale)
                .toBeCloseTo(2.5 / 16, 6);
            const data = await state();
            expect(data.first / scale).toBeCloseTo(-1 + 1.25 / 16, 6);
            const bins = Array(16).fill(0);
            for (let y = 0; y <= 8; y++) {
                const i = Math.min(
                    15,
                    Math.floor(
                        (Math.fround((1 + y / 16) * scale) + scale) /
                            ((2.5 * scale) / 16),
                    ),
                );
                // The backend includes the upper edge, rounded to float32 like the input pixels.
                bins[i] += y === 1 ? 14 : 15;
            }
            expect(data.bins).toEqual(bins);
        },
    );
}
