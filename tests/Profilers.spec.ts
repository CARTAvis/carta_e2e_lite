import { readFile } from 'node:fs/promises';
import { test, expect, type Locator, type Page } from '../fixtures';
import {
    PlaywrightDevPage,
    LayoutName,
    fixtureRelativePath,
    waitForPaint,
    waitForSpatialProfile,
    waitForSpectralProfiles,
} from '../utilities';

/** Clicks an export button of a plot, and returns the downloaded file. */
async function exportPlot(page: Page, plot: Locator, icon: string) {
    await plot.hover();
    const toolbar = plot.locator('.profiler-toolbar');
    await expect(toolbar).toHaveCSS('opacity', '1');
    const pending = page.waitForEvent('download');
    await toolbar
        .locator('a')
        .filter({ has: page.locator(`[data-icon="${icon}"]`) })
        .click();
    return readFile(await (await pending).path());
}

for (const [axis, widget] of [
    ['X', 'spatial-profiler-0'],
    ['Y', 'spatial-profiler-1'],
    ['Z', 'spectral-profiler-0'],
] as const) {
    test(`${axis} profiler PNG and TSV exports use complete filenames`, async ({
        page,
    }, testInfo) => {
        test.setTimeout(60_000);
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.setTestPreferences();
        await carta.loadImage('cube.fits');
        if (axis === 'Z') {
            await carta.selectMenuItem('Widgets', [
                'Profiles',
                'Spectral Profiler',
            ]);
        }
        await page.mouse.move(0, 0);
        await page.evaluate(() => {
            const frame = (window as any).app.activeFrame;
            frame.setCursorPosition({ x: 8, y: 8 });
            frame.updateCursorRegion({ x: 8, y: 8 });
        });
        const profiler = page.getByTestId(`${widget}-content`);
        const plot = profiler.locator('.line-plot-component');
        await expect(plot).toBeVisible();
        await expect
            .poll(() =>
                page.evaluate(
                    ({ axis, widget }) => {
                        const app = (window as any).app;
                        if (axis === 'Z')
                            return (
                                app.widgetsStore.spectralProfileWidgets.get(
                                    widget,
                                )?.plotData?.data?.[0]?.length ?? 0
                            );
                        return (
                            app.spatialProfiles
                                .get(`${app.activeFrame.frameInfo.fileId}-0`)
                                ?.getProfile(axis.toLowerCase())?.values
                                ?.length ?? 0
                        );
                    },
                    { axis, widget },
                ),
            )
            .toBe(axis === 'Z' ? 5 : 16);
        for (const [extension, icon] of [
            ['png', 'floppy-disk'],
            ['tsv', 'th'],
        ] as const) {
            await test.step(`Export ${extension.toUpperCase()}`, async () => {
                await plot.hover();
                const toolbar = plot.locator('.profiler-toolbar');
                await expect(toolbar).toHaveCSS('opacity', '1');
                const pending = page.waitForEvent('download');
                await toolbar
                    .locator('a')
                    .filter({ has: page.locator(`[data-icon="${icon}"]`) })
                    .click();
                const download = await pending;
                const content =
                    axis !== 'Z'
                        ? `${axis}-profile`
                        : 'Z-profile-Cursor-Statistic_Sum-Coordinate_Current';
                const output = testInfo.outputPath(
                    `${axis}-profile.${extension}`,
                );
                await download.saveAs(output);
                const data = await readFile(output);
                if (extension === 'png') {
                    expect(data.subarray(0, 8)).toEqual(
                        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
                    );
                } else {
                    const rows = data
                        .toString('utf8')
                        .trim()
                        .split('\n')
                        .filter((line) => !line.startsWith('#'));
                    expect(rows).toHaveLength(axis === 'Z' ? 5 : 16);
                    expect(
                        rows.some((line) =>
                            Number.isFinite(Number(line.split('\t')[1])),
                        ),
                    ).toBe(true);
                }
                await plot.screenshot({
                    path: testInfo.outputPath(
                        `${axis}-profile-${extension}-rendered.png`,
                    ),
                });
                await page.getByTestId('viewer-div').screenshot({
                    path: testInfo.outputPath(
                        `${axis}-profile-${extension}-viewer.png`,
                    ),
                });
                expect(download.suggestedFilename()).toMatch(
                    new RegExp(
                        `^cube\\.fits-${content}-\\d{4}(?:-\\d{2}){5}\\.${extension}$`,
                    ),
                );
            });
        }
    });
}

test('Spectral line query retries and plots a known frequency', async ({
    page,
}, testInfo) => {
    let requests = 0;
    await page.route('https://splatalogue.online/**', async (route) => {
        requests++;
        if (requests === 1) {
            await route.fulfill({
                status: 503,
                body: 'Injected query failure',
            });
            return;
        }
        await route.fulfill({
            json: [
                {
                    species_id: 1,
                    name: 'Mock molecule',
                    chemical_name: 'Mock molecule',
                    orderedFreq: '999.993328718096',
                    resolved_QNs: '1-0',
                    linelist: 'Mock',
                },
            ],
        });
    });
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    await carta.selectMenuItem('Widgets', ['Profiles', 'Spectral Profiler']);
    await page
        .getByTestId('spectral-profiler-0-header-settings-button')
        .click();
    await page
        .getByRole('tabpanel', { name: 'Conversion' })
        .getByTestId('spectral-profiler-coordinate-dropdown')
        .selectOption({ label: 'Radio velocity (km/s)' });
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
        const frame = (window as any).app.activeFrame;
        frame.setCursorPosition({ x: 8, y: 8 });
        frame.updateCursorRegion({ x: 8, y: 8 });
    });
    await carta.selectMenuItem('Widgets', 'Spectral Line Query');
    const query = page.locator('.spectral-line-query-widget');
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
    await query.getByRole('button', { name: 'Query', exact: true }).click();
    const alert = page.getByRole('alertdialog');
    await expect(alert).toBeVisible();
    await alert.getByRole('button', { name: 'OK', exact: true }).click();
    await query.getByRole('button', { name: 'Query', exact: true }).click();
    await expect(
        page.getByTestId('spectral-line-query-result-info'),
    ).toContainText('1');
    expect(requests).toBe(2);
    await query
        .getByTestId('filterable-table-filter-input-1')
        .last()
        .fill('Missing molecule');
    await query
        .getByRole('button', { name: 'Apply filter', exact: true })
        .click();
    await expect(
        page.getByTestId('spectral-line-query-result-info'),
    ).toContainText('Showing 0 filtered line(s)');
    await query
        .getByRole('button', { name: 'Reset filter', exact: true })
        .click();
    await expect(
        page.getByTestId('spectral-line-query-result-info'),
    ).toContainText('Showing 1 line(s)');
    await query
        .getByTestId('filterable-table-header-checkbox')
        .last()
        .locator('..')
        .click();
    await query.getByRole('button', { name: 'Plot', exact: true }).click();
    const lines = () =>
        page.evaluate(
            () =>
                (window as any).app.widgetsStore.getSpectralWidgetStoreByID(
                    'spectral-profiler-0',
                ).transformedSpectralLines,
        );
    await expect.poll(lines).toMatchObject([
        {
            species: 'Mock molecule',
            value: expect.closeTo(2, 3),
            qn: '1-0',
        },
    ]);
    const plot = page
        .locator('.spectral-profiler-widget .line-plot-component')
        .first();
    const markerPixels = () =>
        page.evaluate(() => {
            const canvas = document.querySelector<HTMLCanvasElement>(
                '.spectral-profiler-widget .annotation-stage canvas',
            );
            if (!canvas?.width || !canvas.height) return 0;
            const rgb = (window as any).app.isDarkTheme
                ? [50, 164, 103]
                : [28, 110, 66];
            const rgba = canvas
                .getContext('2d')!
                .getImageData(0, 0, canvas.width, canvas.height).data;
            let count = 0;
            for (let i = 0; i < rgba.length; i += 4) {
                if (
                    rgba[i] === rgb[0] &&
                    rgba[i + 1] === rgb[1] &&
                    rgba[i + 2] === rgb[2] &&
                    rgba[i + 3] > 0
                )
                    count++;
            }
            return count;
        });
    await expect.poll(markerPixels).toBeGreaterThan(0);
    await testInfo.attach('spectral-line-query-plotted.png', {
        body: await plot.screenshot(),
        contentType: 'image/png',
    });
    await query
        .getByRole('button', { name: 'Clear plot', exact: true })
        .click();
    await expect.poll(lines).toEqual([]);
    await expect.poll(markerPixels).toBe(0);
    await testInfo.attach('spectral-line-query-cleared.png', {
        body: await plot.screenshot(),
        contentType: 'image/png',
    });
});

async function waitForSpectralProfile(page: Page, filename: string) {
    await expect
        .poll(
            () =>
                page.evaluate((name) => {
                    const app = (window as any).app;
                    const frame = app.frames
                        .filter((candidate: any) => candidate.filename === name)
                        .at(-1);
                    const profile = app.spectralProfiles
                        .get(frame?.frameInfo.fileId)
                        ?.get(1);
                    return Array.from(profile?.profiles?.values() ?? []).some(
                        (series: any) =>
                            Array.from(series.values()).some(
                                (curve: any) =>
                                    Array.from(curve.values ?? []).length > 1,
                            ),
                    );
                }, filename),
            { timeout: 15_000 },
        )
        .toBe(true);
}

async function openPointSpectralProfiler(
    page: Page,
    carta: PlaywrightDevPage,
    layout: LayoutName = LayoutName.CubeAnalysis,
) {
    await carta.goto(layout);
    await carta.loadImage('HD163296_13CO_2-1_subimage.fits');
    await page.getByTestId('point-region-shortcut-button').click();
    await page.locator('.region-stage > .konvajs-content > canvas').click({
        position: { x: 320, y: 100 },
    });
    await page.locator('#SpectralProfilerButton').click();
    const profiler = page.getByTestId('spectral-profiler-0-content');
    await profiler.getByTestId('spectral-profiler-region-dropdown').click();
    await page
        .getByTestId('spectral-profiler-region-dropdown-region-1')
        .click();
    await waitForSpectralProfile(page, 'HD163296_13CO_2-1_subimage.fits');
    return profiler;
}

async function openMatchingCubes(page: Page, carta: PlaywrightDevPage) {
    await carta.goto();
    await carta.loadImage('cube.fits');
    await carta.loadImage('matching-cube.fits', true);
    await carta.selectMenuItem('Widgets', ['Info Panels', 'Image List Widget']);
    const imageList = page
        .locator('[data-testid^="layer-list-"][data-testid$="-content"]')
        .filter({ has: page.locator('.layer-list-widget') })
        .last();
    for (const [type, reference] of [
        ['xy', 'spatialReference'],
        ['z', 'spectralReference'],
    ]) {
        if (
            await page.evaluate(
                (key) => Boolean((window as any).app.frames[1][key]),
                reference,
            )
        ) {
            await imageList
                .getByTestId(`image-list-0-matching-${type}`)
                .click();
        }
    }
    return imageList;
}

test.describe('Spatial Profilers', () => {
    test('Spatial widget', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);

        // Boot up CARTA application
        await carta.goto();
        await carta.setTestPreferences();

        // Load test data and create regions on the first image
        await carta.loadImage('HD163296_13CO_2-1_subimage.fits');

        await page.getByTestId('point-region-shortcut-button').click();
        await page.locator('.region-stage > .konvajs-content > canvas').click({
            position: {
                x: 307,
                y: 130,
            },
        });
        await page.getByTestId('rectangle-region-shortcut-button').click();
        await page.locator('.region-stage > .konvajs-content > canvas').click({
            position: {
                x: 507,
                y: 303,
            },
        });
        await page.getByTestId('line-region-shortcut-button').click();
        await page.locator('.region-stage > .konvajs-content > canvas').click({
            position: {
                x: 359,
                y: 242,
            },
        });

        // Show appended images in separate panels so the second image canvas is addressable.
        await carta.setMultiPanelLayout(1, 2);

        // Append another image to the current image and create a region on the new image
        await carta.loadImage('disk_0.fits', true);

        await page.getByTestId('point-region-shortcut-button').click();
        await page
            .locator('.region-stage > .konvajs-content > canvas')
            .last()
            .click({
                position: {
                    x: 153,
                    y: 148,
                },
            });

        // Set layout to "Default" and check toolbar
        await carta.applyLayout(LayoutName.Default);
        await expect(page.locator('#root')).toMatchAriaSnapshot(`
          - text: "X Profile: Region #4"
          - img
          - button ""
          - button ""
          - button ""
          - button "Maximise":
            - img
          `);

        // Open a floating spatial profiler widget
        await page.locator('#SpatialProfilerButton').click();

        // Check the spatial profiler widget content
        await expect(
            page.getByTestId('spatial-profiler-2-header-title'),
        ).toContainText('X Profile: Region #4');
        await expect(page.getByTestId('spatial-profiler-2-content'))
            .toMatchAriaSnapshot(`
          - text: Image
          - combobox:
            - option "Active" [selected]
            - 'option "0: HD163296_13CO_2-1_subimage.fits"'
            - 'option "1: disk_0.fits"'
          - img "Open dropdown"
          `);
        await expect(page.getByTestId('spatial-profiler-2-content'))
            .toMatchAriaSnapshot(`
          - text: Region
          - combobox:
            - option "Active" [selected]
            - option "Cursor"
            - option "Region 4"
          - img "Open dropdown"
          `);

        // Switch images and check the region content
        await page
            .getByTestId('spatial-profiler-2-content')
            .getByTestId('image-dropdown')
            .selectOption('0');
        await expect(page.getByTestId('spatial-profiler-2-content'))
            .toMatchAriaSnapshot(`
          - text: Region
          - combobox:
            - option "Active" [selected]
            - option "Cursor"
            - option "Region 1"
            - option "Region 3"
          - img "Open dropdown"
          `);

        // Switch regions and take screenshots
        await page
            .getByTestId('spatial-profiler-2-content')
            .getByTestId('region-dropdown')
            .selectOption('1');
        await waitForSpatialProfile(page, 'x', 1, 0);
        await carta.screenShot(
            page
                .getByTestId('spatial-profiler-2-content')
                .locator(
                    '.profile-plot > .line-plot-component > .annotation-stage > .konvajs-content > canvas',
                ),
            'HD163296_13CO_2-1_subimage_x_region1.png',
        );

        // Switch profile direction to Y and check the title
        await page
            .getByTestId('spatial-profiler-2-header-settings-button')
            .click();
        await page
            .locator(
                '.line-settings-panel > div > .bp6-form-content > .bp6-html-select > select',
            )
            .selectOption('y');
        await page.locator('div:nth-child(3) > .bp6-icon > svg').click();
        await expect(
            page.getByTestId('spatial-profiler-2-header-title'),
        ).toContainText('Y Profile: Region #1');

        // Switch regions and take screenshots
        await page
            .getByTestId('spatial-profiler-2-content')
            .getByTestId('region-dropdown')
            .selectOption('3');
        await carta.screenShot(
            page
                .getByTestId('spatial-profiler-2-content')
                .locator(
                    '.profile-plot > .line-plot-component > .annotation-stage > .konvajs-content > canvas',
                ),
            'HD163296_13CO_2-1_subimage_x_region3.png',
        );
    });

    test('Spatial widget settings', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);

        // 1. Boot up CARTA application
        await carta.goto();

        // 2. Load test data cube
        await carta.loadImage('HD163296_13CO_2-1_subimage.fits');

        // 3. set layout to "Default"
        await carta.applyLayout(LayoutName.Default);

        await page
            .getByTestId('spatial-profiler-0-header-settings-button')
            .click();
        await expect(
            page.getByTestId(
                'spatial-profiler-0-floating-settings-0-header-title',
            ),
        ).toBeVisible();
        await page
            .locator(
                '.floating-content > .scroll-shadow > .scroll-shadow-cover',
            )
            .click();

        await expect(
            page.getByTestId('spatial-profiler-0-floating-settings-0-content'),
        ).toMatchAriaSnapshot(`
          - tablist:
            - tab "Styling" [expanded] [selected]
            - tab "Smoothing"
            - tab "Computation"
          - tabpanel "Styling":
            - text: Coordinate
            - combobox:
              - option "X" [selected]
              - option "Y"
            - img "Open dropdown"
            - text: Line color ( Primary )
            - combobox:
              - button
            - text: Line width (px)
            - group:
              - spinbutton "Line width"
              - button "increment"
              - button "decrement"
            - text: Point size (px)
            - group:
              - spinbutton "Point size" [disabled]
              - button "increment" [disabled]
              - button "decrement" [disabled]
            - text: Show WCS axis
            - checkbox [checked]
            - text: Show mean/RMS
            - checkbox
            - text: Only visible in single profile Line style
            - button
            - button
            - button
            - text: ""
            - group:
              - spinbutton: "0"
            - text: ""
            - group:
              - spinbutton: "0"
            - text: ""
            - group:
              - spinbutton: "0"
            - text: ""
            - group:
              - spinbutton: "0"
            - text: Reset range
            - button "Reset range" [disabled]
        `);
        await page.getByRole('tab', { name: 'Smoothing' }).click();

        await expect(
            page.getByTestId('spatial-profiler-0-floating-settings-0-content'),
        ).toMatchAriaSnapshot(`
          - tablist:
            - tab "Styling"
            - tab "Smoothing" [expanded] [selected]
            - tab "Computation"
          - tabpanel "Smoothing":
            - text: ""
            - combobox:
              - option "None" [selected]
              - option "Boxcar"
              - option "Gaussian"
              - option "Hanning"
              - option "Binning"
              - option "Savitzky-Golay"
              - option "Decimation"
            - img "Open dropdown"
          `);
        await page.getByRole('tab', { name: 'Computation' }).click();
        await expect(
            page.getByTestId('spatial-profiler-0-floating-settings-0-content'),
        ).toMatchAriaSnapshot(`
          - tablist:
            - tab "Styling"
            - tab "Smoothing"
            - tab "Computation" [expanded] [selected]
          - tabpanel "Computation":
            - text: ""
            - group:
              - spinbutton: "3"
              - button "increment"
              - button "decrement"
          `);
    });

    test('Spatial profile smoothing', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);

        // Boot up CARTA application
        await carta.goto();

        // Load test data and create regions on the image
        await carta.loadImage('HD163296_13CO_2-1_subimage.fits');
        await carta.applyLayout(LayoutName.Default);

        await page.getByTestId('point-region-shortcut-button').click();
        await page.locator('.region-stage > .konvajs-content > canvas').click({
            position: {
                x: 300,
                y: 130,
            },
        });

        // Open spatial profiler settings
        await page.locator('#SpatialProfilerButton').click();
        await page
            .getByTestId('spatial-profiler-0-header-settings-button')
            .click();

        // Wait for the region's profile and the chosen smoothing before each
        // screenshot; under load the plot can still show the previous state.
        const settle = async (type: string) => {
            await waitForSpatialProfile(page);
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            (
                                window as any
                            ).app.widgetsStore.spatialProfileWidgets.get(
                                'spatial-profiler-0',
                            )?.smoothingStore.type,
                    ),
                )
                .toBe(type);
            await waitForPaint(page);
        };

        // Select Boxcar smoothing and take a screenshot
        await page.getByRole('tab', { name: 'Smoothing' }).click();
        await page
            .getByTestId('smoothing-settings-method-dropdown')
            .selectOption('Boxcar');
        await settle('Boxcar');
        await carta.screenShot(
            page.locator(
                '[data-testid="spatial-profiler-0-content"] .profile-plot > .line-plot-component > .annotation-stage > .konvajs-content > canvas',
            ),
            'HD163296_13CO_2-1_subimage_x_region1_boxcar.png',
        );

        // Select Gaussian smoothing and scatter plot and take a screenshot
        await page
            .getByTestId('smoothing-settings-method-dropdown')
            .selectOption('Gaussian');
        await page
            .locator(
                'div:nth-child(3) > .bp6-form-content > .bp6-button-group > span:nth-child(3) > .bp6-button',
            )
            .click();
        await settle('Gaussian');
        await carta.screenShot(
            page.locator(
                '[data-testid="spatial-profiler-0-content"] .profile-plot > .line-plot-component > .annotation-stage > .konvajs-content > canvas',
            ),
            'HD163296_13CO_2-1_subimage_x_region1_gaussian_scatter.png',
        );

        // Select Binning smoothing and take a screenshot
        await page
            .getByTestId('smoothing-settings-method-dropdown')
            .selectOption('Binning');
        await page
            .getByTestId(
                'smoothing-settings-binning-width-input-increment-button',
            )
            .click();
        await page
            .getByTestId(
                'smoothing-settings-binning-width-input-increment-button',
            )
            .click();
        await page
            .locator(
                'div:nth-child(3) > .bp6-form-content > .bp6-button-group > span > .bp6-button',
            )
            .first()
            .click();
        await page
            .locator(
                '.smoothing-settings-panel > div:nth-child(6) > .bp6-form-content > .bp6-control > .bp6-control-indicator',
            )
            .click();
        await settle('Binning');
        await carta.screenShot(
            page.locator(
                '[data-testid="spatial-profiler-0-content"] .profile-plot > .line-plot-component > .annotation-stage > .konvajs-content > canvas',
            ),
            'HD163296_13CO_2-1_subimage_x_region1_binning.png',
        );
    });

    test('Spatial profile top WCS axis labels leave space between them', async ({
        page,
    }) => {
        // carta-frontend #3123: PlotContainerComponent.tsx skipLinearLongTicks ran in
        // afterTickToLabelConversion and measured the tick spacing with getPixelForValue,
        // which still used the axis width of the previous layout pass. The top axis then
        // kept every label of the default-layout spatial profiler, and they touched.
        // Labels only a few pixels apart also read as one string, so each gap is at
        // least a fifth of the label width.
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('HD163296_13CO_2-1_subimage.fits');
        await carta.applyLayout(LayoutName.Default);

        await page.getByTestId('point-region-shortcut-button').click();
        await page.locator('.region-stage > .konvajs-content > canvas').click({
            position: { x: 300, y: 130 },
        });
        await page.locator('#SpatialProfilerButton').click();

        const profiler = page.getByTestId('spatial-profiler-0-content');
        await expect
            .poll(async () => (await topAxisLabels(page))?.plotWidth)
            .toBeGreaterThan(700);
        const wide = (await topAxisLabels(page))!;
        expect(wide.labels.length).toBeGreaterThanOrEqual(2);
        expectSpacedWcsLabels(wide.labels);
        // The Y profile's top axis, whose 9 labels once stood about 7 px apart.
        await expect
            .poll(async () => (await topAxisLabels(page, 1, Y_LABEL))?.labels)
            .toBeTruthy();
        const wideY = (await topAxisLabels(page, 1, Y_LABEL))!;
        expect(wideY.labels.length).toBeGreaterThanOrEqual(2);
        expectSpacedWcsLabels(wideY.labels, Y_LABEL);
        await carta.screenShot(
            profiler.locator('.profile-plot > .line-plot-component'),
            'HD163296_13CO_2-1_subimage_x_top_axis.png',
        );

        // A slightly narrower window keeps the same labels. Chart.js autoSkip,
        // which keeps ticks from the left, used to pick them here instead and
        // drop the rightmost label.
        await page.setViewportSize({ width: 1880, height: 1080 });
        await expect
            .poll(async () => (await topAxisLabels(page))?.plotWidth)
            .toBeLessThan(wide.plotWidth);
        const narrower = (await topAxisLabels(page))!;
        expect(narrower.labels.map((label) => label.text)).toEqual(
            wide.labels.map((label) => label.text),
        );
        expectSpacedWcsLabels(narrower.labels);

        // At this width, the docked profiler may still crowd two labels after
        // Chart.js has fitted the axes.
        await page.setViewportSize({ width: 600, height: 1080 });
        await expect
            .poll(async () => {
                const axis = await topAxisLabels(page);
                return axis && axis.plotWidth < 250 && axis.xSpan < wide.xSpan;
            })
            .toBe(true);
        expectSpacedWcsLabels((await topAxisLabels(page))!.labels);
    });
});

const X_LABEL = '^17:56:21\\.\\d{3}$';
const Y_LABEL = '^-21:57:\\d{2}\\.\\d{2}$';

function expectSpacedWcsLabels(
    labels: { text: string; x: number; width: number }[],
    pattern = X_LABEL,
) {
    expect(labels.length).toBeGreaterThan(0);
    for (const { text } of labels) {
        expect(text).toMatch(new RegExp(pattern));
    }
    for (let i = 1; i < labels.length; i++) {
        const gap =
            labels[i].x -
            labels[i - 1].x -
            (labels[i].width + labels[i - 1].width) / 2;
        expect(
            gap,
            `space between ${labels[i - 1].text} and ${labels[i].text}`,
        ).toBeGreaterThanOrEqual(
            Math.max(labels[i].width, labels[i - 1].width) / 5,
        );
    }
}

// The top axis labels of a spatial profiler, with their final centres and their
// widths in the axis font. Null until the profile is drawn with labels that
// match the pattern.
async function topAxisLabels(page: Page, profiler = 0, pattern = X_LABEL) {
    return page
        .locator(
            `[data-testid="spatial-profiler-${profiler}-content"] .profile-plot canvas[role="img"]`,
        )
        .evaluate((canvas: HTMLCanvasElement, pattern: string) => {
            let fiber = (canvas as any)[
                Object.keys(canvas).find((key) =>
                    key.startsWith('__reactFiber$'),
                )!
            ];
            while (fiber && !fiber.stateNode?.plotRef) fiber = fiber.return;
            const chart = fiber?.stateNode?.plotRef;
            const scale = chart?.scales?.['x-secondary'];
            if (
                !scale?.ticks?.length ||
                !chart.data.datasets[0]?.data?.length
            ) {
                return null;
            }
            const ctx = chart.ctx as CanvasRenderingContext2D;
            ctx.save();
            const labels = scale
                .getLabelItems()
                .map(({ label, font, options }) => {
                    ctx.font = font.string;
                    return {
                        text: String(label),
                        x: options.translation[0],
                        width: ctx.measureText(String(label)).width,
                    };
                });
            ctx.restore();
            if (
                !labels.length ||
                !labels.every(({ text }) => new RegExp(pattern).test(text))
            ) {
                return null;
            }
            return {
                plotWidth: chart.width,
                xSpan: scale.max - scale.min,
                labels,
            };
        }, pattern);
}

test.describe('Spectral Profilers', () => {
    test('Spectral widget', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);

        // Boot up CARTA application
        await carta.goto();

        // Load test data and create regions on the first image
        await carta.loadImage('HD163296_13CO_2-1_subimage.fits');
        await page.getByTestId('point-region-shortcut-button').click();
        await page.locator('.region-stage > .konvajs-content > canvas').click({
            position: {
                x: 320,
                y: 100,
            },
        });
        await page.getByTestId('rectangle-region-shortcut-button').click();
        await page.locator('.region-stage > .konvajs-content > canvas').click({
            position: {
                x: 500,
                y: 300,
            },
        });

        // Append another image to the current image and create a region on the new image
        await carta.loadImage(
            'IRCp10216_sci.spw0.cube.IQUV.manual.pbcor.subimage.fits',
            true,
        );
        await page.getByTestId('rectangle-region-shortcut-button').click();
        const secondImageCanvas = page.locator(
            'div:nth-child(9) > .region-stage > .konvajs-content > canvas',
        );
        await secondImageCanvas.dragTo(secondImageCanvas, {
            sourcePosition: { x: 150, y: 180 },
            targetPosition: { x: 300, y: 300 },
        });
        await page.getByTestId('ellipse-region-shortcut-button').click();
        await page
            .locator(
                'div:nth-child(9) > .region-stage > .konvajs-content > canvas',
            )
            .click({
                position: {
                    x: 180,
                    y: 235,
                },
            });

        // apply cube view layout and check the toolbar
        await carta.applyLayout(LayoutName.CubeView);

        // Open a floating spectral profiler widget
        await page.locator('#SpectralProfilerButton').click();

        await expect(page.getByTestId('spectral-profiler-0-content'))
            .toMatchAriaSnapshot(`
              - checkbox "Image"
              - text: Image
              - button "Active"
              - checkbox "Region"
              - text: Region
              - button "Active"
              - checkbox "Statistic"
              - text: Statistic
              - button "Mean"
              - checkbox "Polarization"
              - text: Polarization
              - button "Current"
              - button:
                - img
              - button:
                - img
              - button:
                - img: z
              - img
              - button
              - button
              - separator "horizontal divider 1"
              - text: "/Data: \\\\(\\\\d+\\\\.\\\\d+ GHz, 4\\\\.34e-3\\\\)/"
            `);

        await page
            .getByTestId('spectral-profiler-1-content')
            .getByTestId('spectral-profiler-image-dropdown')
            .click();
        await expect(
            page
                .getByRole('menu')
                .filter({ hasText: 'Active0: HD163296_13CO_2-' }),
        ).toMatchAriaSnapshot(`
          - menu:
            - menuitem "Active"
            - 'menuitem "0: HD163296_13CO_2-1_subimage.fits"'
            - 'menuitem "1: IRCp10216_sci.spw0.cube.IQUV.manual.pbcor.subimage.fits"'
        `);

        await page
            .getByTestId('spectral-profiler-1-content')
            .getByTestId('spectral-profiler-region-dropdown')
            .click();
        await expect(page.getByText('ActiveCursorRegion 3Region'))
            .toMatchAriaSnapshot(`
          - menu:
            - menuitem "Active"
            - menuitem "Cursor"
            - menuitem "Region 3"
            - menuitem "Region 4"
        `);
        await page
            .getByTestId('spectral-profiler-1-content')
            .getByTestId('spectral-profiler-statistic-dropdown')
            .click();
        await expect(
            page.getByText('SumFluxDensityMeanRMSStdDevSumSqMinMaxExtrema'),
        ).toMatchAriaSnapshot(`
          - menu:
            - menuitem "Sum"
            - menuitem "FluxDensity"
            - menuitem "Mean"
            - menuitem "RMS"
            - menuitem "StdDev"
            - menuitem "SumSq"
            - menuitem "Min"
            - menuitem "Max"
            - menuitem "Extrema"
        `);

        // A statistic change must alter the rendered series, not just the menu label.
        await page.getByRole('menuitem', { name: 'Mean', exact: true }).click();
        const spectralWidget = page.getByTestId('spectral-profiler-1-content');
        await spectralWidget
            .getByTestId('spectral-profiler-region-dropdown')
            .click();
        await page
            .getByTestId('spectral-profiler-region-dropdown-region-3')
            .click();
        const profileValues = () =>
            page.evaluate(() =>
                (window as any).app.widgetsStore.spectralProfileWidgets
                    .get('spectral-profiler-1')
                    ?.plotData?.data[0]?.map((point: any) => point.y),
            );
        await expect
            .poll(async () => (await profileValues())?.length)
            .toBeGreaterThan(1);
        const meanValues = await profileValues();
        await spectralWidget
            .getByTestId('spectral-profiler-statistic-dropdown')
            .click();
        await page.getByRole('menuitem', { name: 'RMS', exact: true }).click();
        await expect(
            spectralWidget.getByTestId('spectral-profiler-statistic-dropdown'),
        ).toContainText('RMS');
        await expect
            .poll(async () => {
                const rmsValues = await profileValues();
                return (
                    rmsValues?.length === meanValues?.length &&
                    rmsValues.some(
                        (value: number, index: number) =>
                            Number.isFinite(value) &&
                            Math.abs(value - meanValues[index]) > 1e-6,
                    )
                );
            })
            .toBe(true);
        await page.keyboard.press('Escape');
        const rmsCanvas = spectralWidget.locator(
            '.line-plot-component .annotation-stage canvas',
        );
        const plotColor = await page.evaluate(
            () =>
                (window as any).app.widgetsStore.spectralProfileWidgets.get(
                    'spectral-profiler-1',
                )?.primaryLineColor,
        );
        expect(plotColor).toBe('auto-blue');
        // A pointer over the plot shows its save and export buttons.
        await page.mouse.move(0, 0);
        await waitForSpectralProfiles(page);
        await expect(rmsCanvas).toHaveScreenshot('spectral-region3-rms.png');

        await page
            .getByTestId('spectral-profiler-1-content')
            .getByTestId('spectral-profiler-image-dropdown')
            .click();
        await page
            .getByTestId(
                'spectral-profiler-image-dropdown-0:-hd163296_13co_2-1_subimage.fits',
            )
            .click();
        await page
            .getByTestId('spectral-profiler-1-content')
            .getByTestId('spectral-profiler-region-dropdown')
            .click();
        await expect(page.getByText('ActiveCursorRegion 1Region'))
            .toMatchAriaSnapshot(`
          - menu:
            - menuitem "Active"
            - menuitem "Cursor"
            - menuitem "Region 1"
            - menuitem "Region 2"
        `);

        // check the setting-tab short cut in the widget
        await page
            .getByTestId('spectral-profiler-1-content')
            .getByTestId('smoothing-button')
            .click();
        await expect(page.getByRole('tablist')).toMatchAriaSnapshot(`
          - tablist:
            - tab "Conversion"
            - tab "Styling"
            - tab "Smoothing" [expanded] [selected]
            - tab "Moments"
            - tab "Fitting"
          `);
        await page
            .getByTestId('spectral-profiler-1-content')
            .getByTestId('moment-generator-button')
            .click();
        await expect(page.getByRole('tablist')).toMatchAriaSnapshot(`
            - tablist:
              - tab "Conversion"
              - tab "Styling"
              - tab "Smoothing"
              - tab "Moments" [expanded] [selected]
              - tab "Fitting"
            `);
        await page
            .getByTestId('spectral-profiler-1-content')
            .getByTestId('profile-fitting-button')
            .click();
        await expect(page.getByRole('tablist')).toMatchAriaSnapshot(`
            - tablist:
              - tab "Conversion"
              - tab "Styling"
              - tab "Smoothing"
              - tab "Moments"
              - tab "Fitting" [expanded] [selected]
            `);
    });

    test('Spectral widget settings: conversion', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);

        const spectralProfileCanvas = page
            .getByTestId('spectral-profiler-0-content')
            .locator(
                '.line-plot-component > .annotation-stage > .konvajs-content > canvas',
            );
        const spectralProfileInfo = page
            .getByTestId('spectral-profiler-0-content')
            .getByTestId('spectral-profiler-info-0')
            .locator('pre');

        await openPointSpectralProfiler(page, carta);

        // open settings and check tabs
        await page
            .getByTestId('spectral-profiler-0-header-settings-button')
            .click();
        await expect(page.getByRole('tablist')).toMatchAriaSnapshot(`
          - tablist:
            - tab "Conversion" [expanded] [selected]
            - tab "Styling"
            - tab "Smoothing"
            - tab "Moments"
            - tab "Fitting"
          `);

        // check conversion tab content
        await expect(
            page.getByTestId('spectral-profiler-0-floating-settings-0-content'),
        ).toMatchAriaSnapshot(`
          - tablist:
            - tab "Conversion" [expanded] [selected]
            - tab "Styling"
            - tab "Smoothing"
            - tab "Moments"
            - tab "Fitting"
          - tabpanel "Conversion":
            - text: Coordinate
            - combobox:
              - option "Radio velocity (km/s)"
              - option "Radio velocity (m/s)"
              - option "Optical velocity (km/s)"
              - option "Optical velocity (m/s)"
              - option "Frequency (GHz)" [selected]
              - option "Frequency (MHz)"
              - option "Frequency (kHz)"
              - option "Frequency (Hz) (Native WCS)"
              - option "Vacuum wavelength (m)"
              - option "Vacuum wavelength (mm)"
              - option "Vacuum wavelength (um)"
              - option "Vacuum wavelength (nm)"
              - option "Vacuum wavelength (Angstrom)"
              - option "Vacuum wavelength (m^2)"
              - option "Vacuum wavelength (mm^2)"
              - option "Vacuum wavelength (um^2)"
              - option "Vacuum wavelength (nm^2)"
              - option "Vacuum wavelength (Angstrom^2)"
              - option "Air wavelength (m)"
              - option "Air wavelength (mm)"
              - option "Air wavelength (um)"
              - option "Air wavelength (nm)"
              - option "Air wavelength (Angstrom)"
              - option "Air wavelength (m^2)"
              - option "Air wavelength (mm^2)"
              - option "Air wavelength (um^2)"
              - option "Air wavelength (nm^2)"
              - option "Air wavelength (Angstrom^2)"
              - option "Channel"
            - img "Open dropdown"
            - text: ""
            - combobox:
              - option "LSRK" [selected]
              - option "LSRD"
            - img "Open dropdown"
            - text: Intensity unit
            - combobox:
              - option "Jy/beam" [selected]
              - option "mJy/beam"
              - option "uJy/beam"
              - option "MJy/sr"
              - option "Jy/arcsec^2"
              - option "mJy/arcsec^2"
              - option "uJy/arcsec^2"
              - option "K"
              - option "mK"
            - img "Open dropdown"
            - text: Secondary info
            - checkbox
            - text: Rest-frame corrections
            - checkbox "X-axis"
            - text: ""
            - checkbox "Y-axis"
            - text: ""
        `);

        // change coordinate to Frequency (kHz) and check the data value
        await page
            .getByRole('tabpanel', { name: 'Conversion' })
            .getByTestId('spectral-profiler-coordinate-dropdown')
            .selectOption('Frequency (kHz)');
        await expect(spectralProfileInfo).toContainText(
            'Data: (220400864.919 kHz, 6.30e-3)',
        );
        await carta.screenShot(
            spectralProfileCanvas,
            'HD163296_13CO_2-1_subimage_spectral_profile_freq_khz.png',
        );

        // enable secondary info and check the data value
        const conversionPanel = page.getByRole('tabpanel', {
            name: 'Conversion',
        });
        await conversionPanel
            .getByRole('checkbox')
            .first()
            .locator('..')
            .click();
        await expect(spectralProfileInfo).toContainText(
            'Data: (220400864.919 kHz, 220.400865 GHz, 6.30e-3)',
        );
        await conversionPanel
            .getByRole('checkbox')
            .first()
            .locator('..')
            .click();
        for (const axisIndex of [1, 2]) {
            const axisCheckbox = conversionPanel
                .getByRole('checkbox')
                .nth(axisIndex);
            await axisCheckbox.locator('..').click();
            await expect(axisCheckbox).toBeChecked();
            await axisCheckbox.locator('..').click();
        }

        // change coordinate and check the data value and take a screenshot
        await page
            .getByRole('tabpanel', { name: 'Conversion' })
            .getByTestId('spectral-profiler-coordinate-dropdown')
            .selectOption('Radio velocity (km/s)');
        await expect(spectralProfileInfo).toContainText(
            'Data: (-2.972 km/s, 6.30e-3)',
        );
        await page
            .getByRole('tabpanel', { name: 'Conversion' })
            .getByTestId('spectral-profiler-coordinate-dropdown')
            .selectOption('Vacuum wavelength (mm)');
        await expect(spectralProfileInfo).toContainText(
            'Data: (1.36021453 mm, 6.30e-3)',
        );
        await page
            .getByRole('tabpanel', { name: 'Conversion' })
            .getByTestId('spectral-profiler-coordinate-dropdown')
            .selectOption('Air wavelength (nm)');
        await expect(spectralProfileInfo).toContainText(
            'Data: (1359823.42 nm, 6.30e-3)',
        );

        await page
            .getByRole('tabpanel', { name: 'Conversion' })
            .getByTestId('spectral-profiler-coordinate-dropdown')
            .selectOption('Channel');
        await carta.screenShot(
            spectralProfileCanvas,
            'HD163296_13CO_2-1_subimage_spectral_profile_channel.png',
        );

        // change to LSRD and take a screenshot
        await page
            .getByRole('tabpanel', { name: 'Conversion' })
            .getByTestId('spectral-profiler-coordinate-dropdown')
            .selectOption('Frequency (GHz)');
        await conversionPanel.getByRole('combobox').nth(1).selectOption('LSRD');
        await carta.screenShot(
            spectralProfileCanvas,
            'HD163296_13CO_2-1_subimage_spectral_profile_lsrd.png',
        );

        // change intensity unit to MJy/sr and take a screenshot
        await page
            .getByTestId('spectral-profiler-settings-intensity-unit-dropdown')
            .selectOption('MJy/sr');
        await carta.screenShot(
            spectralProfileCanvas,
            'HD163296_13CO_2-1_subimage_spectral_profile_barycent_MJy_sr.png',
        );
    });

    test('Spectral widget settings: styling and smoothing', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);

        const spectralProfileCanvas = page
            .getByTestId('spectral-profiler-0-content')
            .locator(
                '.line-plot-component > .annotation-stage > .konvajs-content > canvas',
            );

        await openPointSpectralProfiler(page, carta);

        // open settings and switch to styling tab
        await page
            .getByTestId('spectral-profiler-0-header-settings-button')
            .click();
        await page.getByRole('tab', { name: 'Styling' }).click();

        await expect(page.getByLabel('Styling')).toMatchAriaSnapshot(`
          - tabpanel "Styling":
            - text: Line color ( Primary )
            - combobox:
              - button
            - text: Line width (px)
            - group:
              - spinbutton "Line width"
              - button "increment"
              - button "decrement"
            - text: Point size (px)
            - group:
              - spinbutton "Point size" [disabled]
              - button "increment" [disabled]
              - button "decrement" [disabled]
            - text: Show mean/RMS
            - checkbox
            - text: Only visible in single profile Line style
            - button
            - button
            - button
            - text: ""
            - group:
              - spinbutton: /\\d+\\.\\d+/
            - text: ""
            - group:
              - spinbutton: /\\d+\\.\\d+/
            - text: ""
            - group:
              - spinbutton: /\\d+\\.\\d+/
            - text: ""
            - group:
              - spinbutton: /\\d+\\.\\d+/
            - text: Reset range
            - button "Reset range" [disabled]
        `);

        // change line color to red and check the data value and take a screenshot
        await page.locator('.bp6-button.colorselect').click();
        await page.locator('li:nth-child(5) > .bp6-menu-item').click();
        await page
            .getByTestId('profiler-settings-line-width-input-increment-button')
            .click();
        await page
            .getByTestId('profiler-settings-line-width-input-increment-button')
            .click();
        await expect(
            page.getByTestId('profiler-settings-line-width-input'),
        ).toHaveValue('2');
        await page
            .locator(
                '.line-settings-panel > div:nth-child(4) > .bp6-form-content > .bp6-control > .bp6-control-indicator',
            )
            .click();
        await carta.screenShot(
            spectralProfileCanvas,
            'HD163296_13CO_2-1_subimage_spectral_profile_styling.png',
        );

        await page
            .locator(
                '.bp6-button-group.plot-type-selector > span:nth-child(3) > .bp6-button',
            )
            .click();

        const pointSize = page.getByRole('spinbutton', { name: 'Point size' });
        await page
            .getByLabel('Styling')
            .getByRole('button', { name: 'increment' })
            .nth(1)
            .click();
        await page
            .getByLabel('Styling')
            .getByRole('button', { name: 'increment' })
            .nth(1)
            .click();
        await expect(pointSize).toHaveValue('2.5');
        await expect(page.getByLabel('Styling')).toMatchAriaSnapshot(`
          - text: Line width (px)
          - group:
            - spinbutton "Line width" [disabled]
            - button "increment" [disabled]
            - button "decrement" [disabled]
          `);
        await carta.screenShot(
            spectralProfileCanvas,
            'HD163296_13CO_2-1_subimage_spectral_profile_scatter.png',
        );

        await page
            .locator(
                '.bp6-button-group.plot-type-selector > span:nth-child(2) > .bp6-button',
            )
            .click();
        const profileRanges = page
            .getByLabel('Styling')
            .getByRole('spinbutton');
        const rangeInputs = [2, 3, 4, 5].map((index) =>
            profileRanges.nth(index),
        );
        const originalRanges = await Promise.all(
            rangeInputs.map((input) => input.inputValue()),
        );
        await rangeInputs[0].fill('220.375');
        await rangeInputs[1].fill('220.395');
        await rangeInputs[2].fill('-0.018');
        await rangeInputs[3].fill('0.08');
        await carta.screenShot(
            spectralProfileCanvas,
            'HD163296_13CO_2-1_subimage_spectral_profile_boundary.png',
        );

        await page.getByRole('button', { name: 'Reset range' }).click();
        for (const [index, input] of rangeInputs.entries())
            await expect(input).toHaveValue(originalRanges[index]);

        await page.getByRole('tab', { name: 'Smoothing' }).click();
        await page
            .getByTestId('smoothing-settings-method-dropdown')
            .selectOption('Hanning');
        await expect(page.getByLabel('Smoothing')).toMatchAriaSnapshot(`
          - text: Method
          - combobox:
            - option "None"
            - option "Boxcar"
            - option "Gaussian"
            - option "Hanning" [selected]
            - option "Binning"
            - option "Savitzky-Golay"
            - option "Decimation"
          - img "Open dropdown"
          - text: Color
          - combobox:
            - button
          - text: Line style
          - button
          - button
          - button
          - text: Line width (px)
          - group:
            - spinbutton "Line width"
            - button "increment"
            - button "decrement"
          - text: Point size (px)
          - group:
            - spinbutton "Point size" [disabled]
            - button "increment" [disabled]
            - button "decrement" [disabled]
          - text: Overlay
          - checkbox
          - text: Kernel
          - group:
            - spinbutton: "3"
            - button "increment"
            - button "decrement" [disabled]
          `);
        await page
            .getByTestId('smoothing-settings-kernel-input-increment-button')
            .click();
        await page
            .getByTestId('smoothing-settings-kernel-input-increment-button')
            .click();
        await expect(
            page.getByTestId('smoothing-settings-kernel-input'),
        ).toHaveValue('7');
        await page
            .locator(
                '.smoothing-settings-panel > div:nth-child(6) > .bp6-form-content > .bp6-control > .bp6-control-indicator',
            )
            .click();
        await carta.screenShot(
            spectralProfileCanvas,
            'HD163296_13CO_2-1_subimage_spectral_profile_smoothing_Hanning.png',
        );

        await page
            .getByTestId('smoothing-settings-method-dropdown')
            .selectOption('Savitzky-Golay');
        await expect(page.getByLabel('Smoothing')).toMatchAriaSnapshot(`
          - text: Order of fitting
          - group:
            - spinbutton: "0"
            - button "increment"
            - button "decrement" [disabled]
          `);
        await page
            .getByTestId(
                'smoothing-settings-fitting-order-input-increment-button',
            )
            .click();
        await page
            .getByTestId(
                'smoothing-settings-fitting-order-input-increment-button',
            )
            .click();
        await expect(
            page.getByTestId('smoothing-settings-fitting-order-input'),
        ).toHaveValue('4');
        await page
            .getByTestId('smoothing-settings-line-width-input-increment-button')
            .click();
        await page
            .getByTestId('smoothing-settings-line-width-input-increment-button')
            .click();
        await expect(
            page.getByTestId('smoothing-settings-line-width-input'),
        ).toHaveValue('3');
        await carta.screenShot(
            spectralProfileCanvas,
            'HD163296_13CO_2-1_subimage_spectral_profile_smoothing_Savitzky-Golay.png',
        );

        await page
            .getByTestId('smoothing-settings-method-dropdown')
            .selectOption('Decimation');
        await page
            .getByTestId(
                'smoothing-settings-decimation-width-input-decrement-button',
            )
            .click();
        await page
            .getByTestId(
                'smoothing-settings-decimation-width-input-increment-button',
            )
            .click();
        await page
            .getByTestId(
                'smoothing-settings-decimation-width-input-increment-button',
            )
            .click();
        await expect(
            page.getByTestId('smoothing-settings-decimation-width-input'),
        ).toHaveValue('4');
        await carta.screenShot(
            spectralProfileCanvas,
            'HD163296_13CO_2-1_subimage_spectral_profile_smoothing_Decimation.png',
        );
    });

    test('Spectral widget settings: fitting', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);

        const spectralProfileCanvas = page
            .getByTestId('spectral-profiler-0-content')
            .locator(
                '.line-plot-component > .annotation-stage > .konvajs-content > canvas',
            );

        // Boot up CARTA application
        await carta.goto();

        // Load test data and create regions on the first image
        await carta.loadImage('HD163296_13CO_2-1_subimage.fits');
        await page.evaluate(async () => {
            const frame = (window as any).app.activeFrame;
            await frame.regionSet.addRegionAsync(0, [{ x: 45, y: 45 }]);
        });
        await page.locator('#SpectralProfilerButton').click();
        await page
            .getByTestId('spectral-profiler-0-content')
            .getByTestId('spectral-profiler-region-dropdown')
            .click();
        await page
            .getByTestId('spectral-profiler-region-dropdown-region-1')
            .click();
        await waitForSpectralProfile(page, 'HD163296_13CO_2-1_subimage.fits');

        // open settings and switch to styling tab
        await page
            .getByTestId('spectral-profiler-0-header-settings-button')
            .click();
        await page.getByRole('tab', { name: 'Fitting' }).click();
        await expect(page.getByLabel('Fitting')).toMatchAriaSnapshot(`
          - tabpanel "Fitting":
            - text: Data source
            - combobox:
              - 'option "0: HD163296_13CO_2-1_subimage.fits" [selected]'
            - img "Open dropdown"
            - text: Profile function
            - combobox:
              - option "Gaussian" [selected]
              - option "Lorentzian"
            - img "Open dropdown"
            - text: Auto detect
            - button
            - checkbox "w/ cont."
            - text: w/ cont.
            - checkbox "Auto fit"
            - text: Auto fit Components
            - group:
              - spinbutton: "1"
              - button "increment"
              - button "decrement" [disabled]
            - text: Center
            - group:
              - textbox: "0"
            - button
            - button
            - text: Amplitude
            - group:
              - textbox: "0"
            - button
            - button
            - text: FWHM
            - group:
              - textbox: "0"
            - button
            - button
            - text: Continuum
            - combobox:
              - option "None" [selected]
              - option "0th order"
              - option "1st order"
            - img "Open dropdown"
            - text: Fitting result
            - button "Reset"
            - button "Fit" [disabled]
            - button "View log" [disabled]
            - checkbox "Residual" [checked]
            - text: Residual
        `);

        await page.getByTestId('profile-fitting-auto-detect-button').click();
        await expect
            .poll(() =>
                page
                    .getByTestId('profile-fitting-center-input')
                    .inputValue()
                    .then(Number),
            )
            .toBeGreaterThan(0);
        await expect
            .poll(() =>
                page
                    .getByTestId('profile-fitting-amplitude-input')
                    .inputValue()
                    .then(Number),
            )
            .toBeGreaterThan(0);
        await expect
            .poll(() =>
                page
                    .getByTestId('profile-fitting-fwhm-input')
                    .inputValue()
                    .then(Number),
            )
            .toBeGreaterThan(0);
        await expect(
            page.getByTestId('profile-fitting-component-input'),
        ).toHaveValue('1');
        await expect(
            page.getByTestId('profile-fitting-center-input'),
        ).not.toHaveValue('0');
        await expect(
            page.getByTestId('profile-fitting-amplitude-input'),
        ).not.toHaveValue('0');
        await expect(
            page.getByTestId('profile-fitting-fwhm-input'),
        ).not.toHaveValue('0');
        await expect(
            page.getByTestId('profile-fitting-fit-button'),
        ).toBeEnabled();
        await carta.screenShot(
            spectralProfileCanvas,
            'HD163296_13CO_2-1_subimage_spectral_profile_fitting_auto_detection.png',
        );
        const fwhmInput = page.getByTestId('profile-fitting-fwhm-input');
        const detectedFwhm = await fwhmInput.inputValue();
        await fwhmInput.fill('0');
        await fwhmInput.press('Tab');
        await expect(
            page.getByTestId('profile-fitting-fit-button'),
        ).toBeDisabled();
        await expect(page.getByTestId('profile-fitting-result')).toBeEmpty();
        await fwhmInput.fill(detectedFwhm);
        await fwhmInput.press('Tab');
        await expect(
            page.getByTestId('profile-fitting-fit-button'),
        ).toBeEnabled();
        // fit
        await page.getByTestId('profile-fitting-fit-button').click();
        await expect(page.getByTestId('profile-fitting-result')).toContainText(
            'Component #1 Center =',
        );
        await expect(page.getByTestId('profile-fitting-result')).toContainText(
            'Amplitude =',
        );
        await expect(page.getByTestId('profile-fitting-result')).toContainText(
            'FWHM =',
        );
        await carta.screenShot(
            spectralProfileCanvas,
            'HD163296_13CO_2-1_subimage_spectral_profile_fitting1.png',
        );
        await expect(page.getByLabel('Fitting')).toMatchAriaSnapshot(`
          - button "Reset"
          - button "Fit"
          - button "View log"
          - checkbox "Residual" [checked]
          - text: Residual
          `);

        await page
            .locator('.component-input > .bp6-html-select > select')
            .selectOption('0');
        await page.getByTestId('profile-fitting-fit-button').click();
        await expect(page.getByLabel('Fitting')).toMatchAriaSnapshot(`
        - text: Y intercept
        - group:
            - textbox: "0"
        - button
        - button
        `);
        await expect(page.getByTestId('profile-fitting-result')).toContainText(
            'Y Intercept =',
        );
        await expect(page.getByTestId('profile-fitting-result')).toContainText(
            'Component #1 Center =',
        );
        await carta.screenShot(
            spectralProfileCanvas,
            'HD163296_13CO_2-1_subimage_spectral_profile_fitting2.png',
        );

        await page.getByTestId('profile-fitting-reset-button').click();
        await expect(page.getByTestId('profile-fitting-result')).toBeEmpty();

        // Auto-fit the same profile from a cleared fitting state.
        const fittingPanel = page.getByRole('tabpanel', { name: 'Fitting' });
        const autoFit = fittingPanel.getByRole('checkbox', {
            name: 'Auto fit',
        });
        await autoFit.locator('..').click();
        await expect(autoFit).toBeChecked();
        await page.getByTestId('profile-fitting-auto-detect-button').click();
        await expect
            .poll(() =>
                page
                    .getByTestId('profile-fitting-center-input')
                    .inputValue()
                    .then(Number),
            )
            .toBeGreaterThan(0);
        await expect(
            page.getByTestId('profile-fitting-component-input'),
        ).toHaveValue('1');
        await expect(page.getByTestId('profile-fitting-result')).toContainText(
            'Component #1 Center =',
        );
        await expect(page.getByTestId('profile-fitting-result')).toContainText(
            'Amplitude =',
        );
        await expect(page.getByTestId('profile-fitting-result')).toContainText(
            'FWHM =',
        );
        await page.mouse.move(0, 0);
        await carta.closeWidget('spectral-profiler-0-floating-settings');
        await carta.screenShot(
            spectralProfileCanvas,
            'HD163296_13CO_2-1_subimage_spectral_profile_auto_fit.png',
        );
        await page.mouse.move(0, 0);
        await page
            .getByTestId('spectral-profiler-0-header-settings-button')
            .click();
        await page.getByRole('tab', { name: 'Fitting' }).click();
        await page.getByTestId('profile-fitting-reset-button').click();
        await expect(page.getByTestId('profile-fitting-result')).toBeEmpty();
        await expect(
            page.getByTestId('profile-fitting-fit-button'),
        ).toBeDisabled();
        await expect(
            page.getByRole('button', { name: 'View log' }),
        ).toBeDisabled();
    });

    test('Fitting data source follows the active image after the first image is closed', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.loadImage('matching-cube.fits', true);
        await carta.loadImage('blend-red.fits', true);
        await page.locator('#SpectralProfilerButton').click();
        await page
            .getByTestId('spectral-profiler-0-header-settings-button')
            .click();
        await page.getByRole('tab', { name: 'Fitting' }).click();
        // The first list of the tab is Data source.
        const source = page
            .getByRole('tabpanel', { name: 'Fitting' })
            .getByRole('combobox')
            .first();
        const activeImage = () =>
            page.evaluate(() => (window as any).app.activeFrame?.filename);

        // After the first image is closed, image IDs differ from list positions.
        await page.evaluate(async () => {
            const app = (window as any).app;
            await app.closeFile(app.frames[0], false);
            app.setActiveImageByIndex(1);
        });
        await expect.poll(activeImage).toBe('blend-red.fits');
        await expect(source.locator('option:checked')).toHaveText(
            /blend-red\.fits$/,
        );

        await source.selectOption({ label: '0: matching-cube.fits' });
        await expect.poll(activeImage).toBe('matching-cube.fits');
        await expect(source.locator('option:checked')).toHaveText(
            '0: matching-cube.fits',
        );
    });

    test('Lorentzian fitting with linear continuum and residual toggle', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('HD163296_13CO_2-1_subimage.fits');
        await page.evaluate(async () => {
            await (window as any).app.activeFrame.regionSet.addRegionAsync(0, [
                { x: 45, y: 45 },
            ]);
        });
        await page.locator('#SpectralProfilerButton').click();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        await page
            .getByTestId('spectral-profiler-region-dropdown-region-1')
            .click();
        await waitForSpectralProfile(page, 'HD163296_13CO_2-1_subimage.fits');

        await page
            .getByTestId('spectral-profiler-0-header-settings-button')
            .click();
        await page.getByRole('tab', { name: 'Fitting' }).click();
        const fitting = page.getByRole('tabpanel', { name: 'Fitting' });
        await fitting
            .getByRole('combobox')
            .nth(1)
            .selectOption({ label: 'Lorentzian' });
        await page.getByTestId('profile-fitting-auto-detect-button').click();
        await expect
            .poll(() =>
                page
                    .getByTestId('profile-fitting-fwhm-input')
                    .inputValue()
                    .then(Number),
            )
            .toBeGreaterThan(0);
        await fitting
            .getByRole('combobox')
            .nth(2)
            .selectOption({ label: '1st order' });
        await expect(
            page.getByTestId('profile-fitting-fit-button'),
        ).toBeEnabled();
        await page.getByTestId('profile-fitting-fit-button').click();
        const result = page.getByTestId('profile-fitting-result');
        await expect(result).toContainText('Y Intercept =');
        await expect(result).toContainText('Slope =');
        await expect(result).toContainText('Component #1 Center =');
        await expect(result).toContainText('FWHM =');
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const fit = (
                        window as any
                    ).app.widgetsStore.spectralProfileWidgets.get(
                        'spectral-profiler-0',
                    ).fittingStore;
                    const data = Array.from(fit.originData.y as number[]);
                    const residual = Array.from(fit.resultResidual as number[]);
                    const rms = (values: number[]) =>
                        Math.sqrt(
                            values.reduce(
                                (sum, value) => sum + value * value,
                                0,
                            ) / values.length,
                        );
                    return {
                        hasResult: fit.hasResult,
                        points: residual.length,
                        improvesFit:
                            residual.length === data.length &&
                            rms(residual) < rms(data),
                    };
                }),
            )
            .toMatchObject({ hasResult: true, improvesFit: true });
        await page.getByRole('button', { name: 'View log' }).click();
        await expect(page.locator('.fitting-log-pre')).toContainText(
            'Lorentzian',
        );
        await page.keyboard.press('Escape');

        const plot = profiler.locator(
            '.line-plot-component .annotation-stage canvas',
        );
        await carta.closeWidget('spectral-profiler-0-floating-settings');
        await expect(plot).toHaveScreenshot(
            'spectral-lorentzian-fit-residual.png',
        );
        await page.mouse.move(0, 0);
        await page
            .getByTestId('spectral-profiler-0-header-settings-button')
            .click();
        await page.getByRole('tab', { name: 'Fitting' }).click();
        const residualSwitch = page.getByRole('checkbox', { name: 'Residual' });
        await residualSwitch.locator('..').click();
        await expect(residualSwitch).not.toBeChecked();
        await carta.closeWidget('spectral-profiler-0-floating-settings');
        await expect(plot).toHaveScreenshot(
            'spectral-lorentzian-fit-no-residual.png',
        );
        await carta.closeWidget('spectral-profiler');
        await expect(page.locator('#raster-canvas').first()).toHaveScreenshot(
            'spectral-lorentzian-fit-viewer.png',
        );
    });

    test('Gaussian fitting recovers a mock emission line', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);
        const filename = 'gaussian-emission-line.fits';
        await carta.goto();
        await carta.loadImage(filename);
        await page.evaluate(async () => {
            const frame = (window as any).app.activeFrame;
            await frame.regionSet.addRegionAsync(0, [{ x: 8, y: 8 }]);
            frame.setCursorPosition({ x: 8, y: 8 });
            frame.updateCursorRegion({ x: 8, y: 8 });
        });
        await page.locator('#SpectralProfilerButton').click();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        await page
            .getByTestId('spectral-profiler-region-dropdown-region-1')
            .click();
        await waitForSpectralProfile(page, filename);

        const profile = await page.evaluate(() => {
            const fitting = (
                window as any
            ).app.widgetsStore.spectralProfileWidgets.get('spectral-profiler-0')
                .fittingStore.fittingData;
            return {
                x: Array.from(fitting.x as number[]),
                y: Array.from(fitting.y as number[]),
            };
        });
        expect(profile.y).toHaveLength(31);
        expect(profile.x[15]).toBeCloseTo(0.985, 6);
        expect(profile.y[0]).toBeCloseTo(1, 4);
        expect(profile.y[12]).toBeCloseTo(1 + 6 * Math.exp(-0.5), 5);
        expect(profile.y[15]).toBeCloseTo(7, 5);
        expect(profile.y[18]).toBeCloseTo(1 + 6 * Math.exp(-0.5), 5);

        await page
            .getByTestId('spectral-profiler-0-header-settings-button')
            .click();
        await page.getByRole('tab', { name: 'Fitting' }).click();
        const fitting = page.getByRole('tabpanel', { name: 'Fitting' });
        await fitting
            .getByRole('combobox')
            .nth(1)
            .selectOption({ label: 'Gaussian' });
        const expectedFwhm = 0.001 * 3 * Math.sqrt(8 * Math.log(2));
        await fitting
            .getByRole('combobox')
            .nth(2)
            .selectOption({ label: '0th order' });
        await page
            .getByTestId('profile-fitting-center-input')
            .fill(String(profile.x[15]));
        await page.getByTestId('profile-fitting-amplitude-input').fill('6');
        await page
            .getByTestId('profile-fitting-fwhm-input')
            .fill(String(expectedFwhm));
        await fitting.getByRole('textbox').last().fill('1');
        await expect(
            page.getByTestId('profile-fitting-fit-button'),
        ).toBeEnabled();
        await page.getByTestId('profile-fitting-fit-button').click();
        const result = page.getByTestId('profile-fitting-result');
        await expect(result).toContainText('Component #1');
        await expect(result).toContainText('Y Intercept =');
        await expect(result).toContainText('Center =');
        await expect(result).toContainText('Amplitude =');
        await expect(result).toContainText('FWHM =');
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const fit = (
                        window as any
                    ).app.widgetsStore.spectralProfileWidgets.get(
                        'spectral-profiler-0',
                    ).fittingStore;
                    const component = fit.components[0];
                    return {
                        hasResult: fit.hasResult,
                        yIntercept: fit.resultYIntercept,
                        center: component.resultCenter,
                        amplitude: component.resultAmp,
                        fwhm: component.resultFwhm,
                        residual: Array.from(fit.resultResidual as number[]),
                    };
                }),
            )
            .toMatchObject({ hasResult: true });

        const fitted = await page.evaluate(() => {
            const fit = (
                window as any
            ).app.widgetsStore.spectralProfileWidgets.get(
                'spectral-profiler-0',
            ).fittingStore;
            const component = fit.components[0];
            const residual = Array.from(fit.resultResidual as number[]);
            return {
                center: component.resultCenter,
                yIntercept: fit.resultYIntercept,
                amplitude: component.resultAmp,
                fwhm: component.resultFwhm,
                residualRms: Math.sqrt(
                    residual.reduce((sum, value) => sum + value * value, 0) /
                        residual.length,
                ),
            };
        });
        expect(fitted.center).toBeCloseTo(0.985, 5);
        expect(fitted.yIntercept).toBeCloseTo(1, 3);
        expect(fitted.amplitude).toBeCloseTo(6, 3);
        expect(fitted.fwhm).toBeCloseTo(expectedFwhm, 5);
        expect(fitted.residualRms).toBeLessThan(0.0001);

        await page.mouse.move(0, 0);
        await carta.closeWidget('spectral-profiler-0-floating-settings');
        const plot = profiler.locator(
            '.line-plot-component .annotation-stage canvas',
        );
        await expect(plot).toHaveScreenshot('gaussian-emission-line-fit.png');

        // The file has a column for each series of the plot.
        const linePlot = profiler.locator('.line-plot-component');
        for (const [isResidualShown, names] of [
            [true, ['x', 'y', 'fittingModel', 'fittingResidual']],
            [false, ['x', 'y', 'fittingModel']],
        ] as const) {
            await page.evaluate(
                (isShown) =>
                    (window as any).app.widgetsStore.spectralProfileWidgets
                        .get('spectral-profiler-0')
                        .fittingStore.setEnableResidual(isShown),
                isResidualShown,
            );
            const rows = (await exportPlot(page, linePlot, 'th'))
                .toString('utf8')
                .trim()
                .split('\n')
                .filter((line) => /^(# x\t|[^#])/.test(line))
                .map((line) => line.replace('# ', '').split('\t'));
            expect(rows).toHaveLength(32);
            expect(rows[0]).toEqual(names);
            expect(new Set(rows.map((row) => row.length))).toEqual(
                new Set([names.length]),
            );
            // The model peaks at 1 + 6 in the middle sample.
            expect(Number(rows[16][2])).toBeCloseTo(7, 3);
        }
        await page.keyboard.press('Escape');
        await page.mouse.move(0, 0);
        await carta.closeWidget('spectral-profiler');
        await expect(page.locator('#raster-canvas').first()).toHaveScreenshot(
            'gaussian-emission-line-viewer.png',
        );
    });

    test('Gaussian smoothing widens a mock emission line by the entered sigma', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        const filename = 'gaussian-emission-line.fits';
        await carta.goto();
        await carta.loadImage(filename);
        await page.evaluate(async () => {
            const frame = (window as any).app.activeFrame;
            await frame.regionSet.addRegionAsync(0, [{ x: 8, y: 8 }]);
        });
        await page.locator('#SpectralProfilerButton').click();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        await page
            .getByTestId('spectral-profiler-region-dropdown-region-1')
            .click();
        await waitForSpectralProfile(page, filename);

        await page
            .getByTestId('spectral-profiler-0-header-settings-button')
            .click();
        await page.getByRole('tab', { name: 'Smoothing' }).click();
        await page
            .getByTestId('smoothing-settings-method-dropdown')
            .selectOption('Gaussian');
        await page.getByTestId('smoothing-settings-sigma-input').fill('3');

        const smoothed = () =>
            page.evaluate(() =>
                Array.from(
                    (window as any).app.widgetsStore.spectralProfileWidgets.get(
                        'spectral-profiler-0',
                    ).fittingStore.fittingData.y as number[],
                ),
            );
        // The line has a sigma of 3 channels, a peak of 6 K and a continuum of 1 K.
        // Smoothing it with a sigma of 3 channels gives a sigma of sqrt(3² + 3²) channels and keeps its area.
        const sigma = Math.sqrt(18);
        const peak = 1 + (6 * 3) / sigma;
        await expect
            .poll(async () => Math.abs(Math.max(...(await smoothed())) - peak))
            .toBeLessThan(0.01);
        // The window covers 4 sigma on each side, so only the 7 channels in the middle of the 31 have a value.
        const values = await smoothed();
        expect(values).toHaveLength(7);
        values.forEach((value, index) => {
            const expected =
                1 + (peak - 1) * Math.exp(-0.5 * ((index - 3) / sigma) ** 2);
            expect(Math.abs(value - expected)).toBeLessThan(0.01);
        });

        // At this sigma the window would wrap to nine channels in a 32-bit integer.
        await page
            .getByTestId('smoothing-settings-sigma-input')
            .fill('536870913');
        // All 31 channels are blank then, and the fitting data leave out blank channels.
        await expect.poll(smoothed).toEqual([]);
    });

    test('Spectral profile connection', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);

        const spectralProfileCanvas = page.locator(
            '.floating-content > .spectral-profiler-widget .line-plot-component > .annotation-stage > .konvajs-content > canvas',
        );
        const imageCanvas = page.getByTestId('viewer-div');

        await openPointSpectralProfiler(page, carta, LayoutName.Default);

        await spectralProfileCanvas.click({
            position: {
                x: 675,
                y: 100,
            },
        });

        // click the spectral profile to select the channel and check if the image viewer is updated accordingly
        await page
            .getByTestId('animator-0-header-title')
            .getByText('Animator')
            .click();
        await expect(
            page.getByTestId('animator-slider').getByRole('slider'),
        ).toContainText('26');
        await expect(
            page.getByTestId('animator-slider-info').locator('pre'),
        ).toContainText('LSRK 220.3945 GHz 5.6618 km/s');

        // check if animator slider is updated when clicking on the spectral profile
        await expect(page.getByTestId('viewer-cursor-info-bar')).toContainText(
            'Frequency (LSRK): 220.3945 GHz;',
        );
        await carta.screenShot(
            imageCanvas,
            'HD163296_13CO_2-1_subimage_spectral_profile_image.png',
        );

        // change channel to 40 and check if the spectral profile follows it
        await carta.setChannel(0, 40);
        await expect(
            page.getByTestId('animator-slider').getByRole('slider'),
        ).toContainText('40');
        await expect(spectralProfileCanvas).toHaveScreenshot(
            'HD163296_13CO_2-1_subimage_spectral_profile_channel40.png',
            { maxDiffPixelRatio: 0.02 },
        );
    });
});

test.describe('Profiler Matching', () => {
    test('Spatial matching moves the viewer cursor and X profile with the reference', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        const imageList = await openMatchingCubes(page, carta);
        await imageList.getByTestId('image-list-0-matching-xy').click();
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.frames[1].spatialReference
                            ?.filename,
                ),
            )
            .toBe('cube.fits');
        await page.locator('#SpatialProfilerButton').click();
        const profiler = page.getByTestId('spatial-profiler-0-content');
        const profileInfo = profiler.getByTestId('x-profiler-info');

        await page.evaluate(() => {
            const reference = (window as any).app.frames[0];
            reference.setCursorPosition({ x: 6, y: 6 });
            reference.updateCursorRegion({ x: 6, y: 6 });
        });
        await expect(profileInfo).toContainText('Data:');
        const initialProfile = await profileInfo.textContent();

        await page.evaluate(() => {
            const reference = (window as any).app.frames[0];
            reference.setCenter(6, 6);
            reference.setCursorPosition({ x: 6, y: 10 });
            reference.updateCursorRegion({ x: 6, y: 10 });
        });
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const target = (window as any).app.frames[1];
                    return target.center.y;
                }),
            )
            .toBeCloseTo(6, 2);
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.frames[1].cursorInfo?.posImageSpace
                            .y,
                ),
            )
            .toBeCloseTo(10, 2);
        await expect(profileInfo).toContainText('Data:');
        await expect(profileInfo).toContainText('3.25');
        await expect
            .poll(() => profileInfo.textContent())
            .not.toBe(initialProfile);
        await expect(
            profiler.locator('.annotation-stage canvas'),
        ).toHaveScreenshot('spatial-matched-x-profile.png');
        await carta.closeWidget('spatial-profiler');
        await carta.closeWidget('layer-list');
        await expect(page.locator('#raster-canvas').first()).toHaveScreenshot(
            'spatial-matched-viewer.png',
        );
    });

    test('Spatially matched images all request downsampled cropped profiles while the cursor moves', async ({
        page,
    }) => {
        // CARTAvis/carta-frontend#3092: moving the cursor flags only the image
        // under it and its spatial reference as moving, so before the fix the
        // other matched images asked for full-resolution (mip 1), full-range
        // profiles. Expected: each matched image asks for its own view mip and
        // bounds (SpatialProfileWidgetStore.getSpatialConfig), and mip 1 again
        // once the cursor stops.
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('profile-large.fits');
        // The file browser cannot reselect the file it just loaded, so append
        // the copies through the scripting API.
        await page.evaluate(async (folder) => {
            const app = (window as any).app;
            await app.appendFile(folder, 'profile-large.fits');
            await app.appendFile(folder, 'profile-large.fits');
            app.imageViewConfigStore.setMultiPanelEnabled(false);
            await app.setSpatialReference(app.frames[0]);
            for (const frame of app.frames.slice(1)) {
                if (!frame.spatialReference)
                    await app.setSpatialMatchingEnabled(frame, true);
            }
        }, `./${fixtureRelativePath}`);
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.frames.map(
                        (f: any) =>
                            f.spatialReference?.frameInfo.fileId ?? null,
                    ),
                ),
            )
            .toEqual([null, 0, 0]);

        // One spatial profiler per image: the docked X and Y profilers show
        // images 0 and 2, a floating one docked with them shows image 1.
        await page
            .getByTestId('spatial-profiler-0-content')
            .getByTestId('image-dropdown')
            .selectOption('0');
        await page
            .getByTestId('spatial-profiler-1-content')
            .getByTestId('image-dropdown')
            .selectOption('2');
        await page.locator('#SpatialProfilerButton').click();
        await page
            .getByTestId('spatial-profiler-2-content')
            .getByTestId('image-dropdown')
            .selectOption('1');
        await carta.dragAndDock(
            page.getByTestId('spatial-profiler-2-header-title'),
            page.getByTestId('spatial-profiler-1-header-title'),
        );
        await expect
            .poll(() =>
                page.evaluate(() =>
                    [
                        ...(
                            window as any
                        ).app.widgetsStore.spatialProfileWidgets.values(),
                    ]
                        .map((w: any) => w.effectiveFrame?.frameInfo.fileId)
                        .sort(),
                ),
            )
            .toEqual([0, 1, 2]);

        // Zoom out so the 1024 x 1024 px image (test_data/create-profiles.mjs)
        // is drawn at less than half scale (mip > 1), and centre the view on
        // its corner so the profile bounds are cropped. Image 1, a matched
        // image, is in the viewer.
        await page.evaluate(() => {
            const app = (window as any).app;
            app.setActiveImageByIndex(1);
            app.frames[0].setZoom(0.6);
            app.frames[0].setCenter(0, 0);
        });
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.frames.every(
                        (f: any) => f.requiredFrameView.mip > 1,
                    ),
                ),
            )
            .toBe(true);
        const views = await page.evaluate(() => {
            const app = (window as any).app;
            const widgets = [
                ...app.widgetsStore.spatialProfileWidgets.values(),
            ];
            const clamp = (x: number, max: number) =>
                Math.min(Math.max(x, 0), max);
            return app.frames.map((f: any) => {
                const v = f.requiredFrameView;
                const fileId = f.frameInfo.fileId;
                const { width, height } = f.frameInfo.fileInfoExtended;
                const coordinates = [
                    ...new Set(
                        widgets
                            .filter(
                                (w: any) =>
                                    w.effectiveFrame?.frameInfo.fileId ===
                                    fileId,
                            )
                            .map((w: any) => w.fullCoordinate),
                    ),
                ].sort();
                return {
                    fileId,
                    coordinates,
                    mip: Math.min(Math.max(v.mip, 1), f.maxMip),
                    x: [
                        Math.floor(clamp(v.xMin, width)),
                        Math.ceil(clamp(v.xMax, width)),
                    ],
                    y: [
                        Math.floor(clamp(v.yMin, height)),
                        Math.ceil(clamp(v.yMax, height)),
                    ],
                };
            });
        });
        for (const view of views) {
            expect(view.coordinates.length).toBeGreaterThan(0);
            expect(view.mip).toBeGreaterThan(1);
            expect(view.x[1]).toBeLessThan(1024);
            expect(view.y[1]).toBeLessThan(1024);
        }

        // Record every SET_SPATIAL_REQUIREMENTS the frontend sends.
        await page.evaluate(() => {
            const w = window as any;
            const backend = w.app.backendService;
            const send = backend.setSpatialRequirements.bind(backend);
            w.spatialRequirements = [];
            backend.setSpatialRequirements = (message: any) => {
                w.spatialRequirements.push(
                    JSON.parse(
                        JSON.stringify({
                            fileId: message.fileId,
                            regionId: message.regionId,
                            profiles: message.spatialProfiles,
                        }),
                    ),
                );
                return send(message);
            };
        });
        const sent = () =>
            page.evaluate(() => (window as any).spatialRequirements);
        const cursorRequirements = async (fileId: number) =>
            (await sent()).filter(
                (r: any) => r.fileId === fileId && r.regionId === 0,
            );

        const viewer = page.getByTestId('viewer-div');
        const box = (await viewer.boundingBox())!;
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        // The view centre is image pixel (0, 0): move up and right over the image.
        await page.mouse.move(cx + 20, cy - 20);
        await page.mouse.move(cx + 120, cy - 120, { steps: 20 });

        for (const view of views) {
            // While moving, each image asks for its own mip and bounds for
            // every profile its widgets show.
            const expectedProfiles = view.coordinates.map(
                (coordinate: 'x' | 'y') => ({
                    coordinate,
                    mip: view.mip,
                    start: view[coordinate][0],
                    end: view[coordinate][1],
                }),
            );
            await expect
                .poll(
                    async () =>
                        (await cursorRequirements(view.fileId)).map((r: any) =>
                            r.profiles
                                .map((p: any) => ({
                                    coordinate: p.coordinate,
                                    mip: p.mip,
                                    start: p.start,
                                    end: p.end,
                                }))
                                .sort((a: any, b: any) =>
                                    a.coordinate.localeCompare(b.coordinate),
                                ),
                        ),
                    {
                        message: `file ${view.fileId} should request downsampled cropped profiles while the cursor moves`,
                        timeout: 2000,
                    },
                )
                .toContainEqual(expectedProfiles);
        }

        // Once the cursor stops, every image asks for full resolution again.
        for (const view of views) {
            await expect
                .poll(async () =>
                    (await cursorRequirements(view.fileId))
                        .at(-1)
                        ?.profiles.map((p: any) => [
                            p.mip,
                            p.start ?? 0,
                            p.end ?? 0,
                        ]),
                )
                .toEqual([[1, 0, 0]]);
        }
    });

    test('Spectral matching moves the viewer channel and spectral marker with the reference', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        const imageList = await openMatchingCubes(page, carta);
        await page.evaluate(() => {
            const target = (window as any).app.frames[1];
            target.setCursorPosition({ x: 8, y: 6 });
            target.updateCursorRegion({ x: 8, y: 6 });
            (window as any).app.frames[0].setChannel(4);
        });
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.frames[1].channel),
            )
            .toBe(0);

        await imageList.getByTestId('image-list-0-matching-z').click();
        await page.locator('#SpectralProfilerButton').click();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const target = (window as any).app.frames[1];
                    return {
                        reference: target.spectralReference?.filename,
                        channel: target.channel,
                    };
                }),
            )
            .toEqual({ reference: 'cube.fits', channel: 2 });
        await expect(page.getByTestId('viewer-cursor-info-bar')).toContainText(
            'Value:  1.1e+1 K',
        );
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.widgetsStore.spectralProfileWidgets
                        .get('spectral-profiler-0')
                        ?.plotData?.data[0]?.map((point: any) => point.y),
                ),
            )
            .toEqual([2.75, 5.5, 11, 22, 44]);
        await expect(
            profiler.locator('.annotation-stage canvas'),
        ).toHaveScreenshot('spectral-matched-profile.png');
        await carta.closeWidget('spectral-profiler');
        await carta.closeWidget('layer-list');
        await expect(page.locator('#raster-canvas').first()).toHaveScreenshot(
            'spectral-matched-viewer.png',
        );
    });
});

async function spectralOverlay(page: Page) {
    return page.evaluate(() => {
        const widget = (
            window as any
        ).app.widgetsStore.spectralProfileWidgets.get('spectral-profiler-0');
        return {
            series: widget.plotData?.data?.map((curve: any[]) =>
                curve.map((point: any) => point.y),
            ),
            coordinates: widget.plotData?.data?.map((curve: any[]) =>
                curve.map((point: any) => point.x),
            ),
            labels: widget.plotData?.labels,
            xLabel: widget.xAxisLabel,
            yLabel: widget.yAxisLabel,
        };
    });
}

async function expectOverlayRgb(page: Page, hasOrange: boolean) {
    await expect
        .poll(() =>
            page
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
                        if (!context || !canvas.width || !canvas.height)
                            continue;
                        const rgba = context.getImageData(
                            0,
                            0,
                            canvas.width,
                            canvas.height,
                        ).data;
                        for (let i = 0; i < rgba.length; i += 4) {
                            colors.forEach((rgb, index) => {
                                if (
                                    rgb.every(
                                        (value, j) =>
                                            Math.abs(rgba[i + j] - value) <= 2,
                                    ) &&
                                    rgba[i + 3] > 0
                                )
                                    counts[index]++;
                            });
                        }
                    }
                    return counts.map((count) => count > 10);
                }),
        )
        .toEqual([true, hasOrange]);
}

test.describe('Spectral profile overlays', () => {
    test('Overlays spectrally matched images and removes an unmatched image', async ({
        page,
    }, testInfo) => {
        const carta = new PlaywrightDevPage(page);
        const imageList = await openMatchingCubes(page, carta);
        await imageList.getByTestId('image-list-0-matching-xy').click();
        await imageList.getByTestId('image-list-0-matching-z').click();
        await page.evaluate(() => {
            const frame = (window as any).app.frames[0];
            frame.setCursorPosition({ x: 8, y: 8 });
            frame.updateCursorRegion({ x: 8, y: 8 });
        });
        await page.locator('#SpectralProfilerButton').click();
        // Keep Image List's matching controls accessible beside the profiler.
        await page
            .getByTestId('spectral-profiler-0-header-title')
            .hover({ position: { x: 20, y: 10 } });
        await page.mouse.down();
        await page.mouse.move(120, 600, { steps: 8 });
        await page.mouse.up();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        await profiler.getByTestId('spectral-profiler-image-dropdown').click();
        await page
            .getByRole('menuitem', { name: '0: cube.fits', exact: true })
            .click();
        await page.keyboard.press('Escape');
        const imageMode = profiler.getByRole('checkbox', {
            name: 'Image',
            exact: true,
        });
        await imageMode.locator('..').click();
        await expect(imageMode).toBeChecked();
        await profiler.getByTestId('spectral-profiler-image-dropdown').click();
        await page
            .getByRole('menuitem', {
                name: '1: matching-cube.fits (matched)',
                exact: true,
            })
            .click();
        await page.keyboard.press('Escape');
        await page.mouse.move(0, 0);
        await expect
            .poll(async () => (await spectralOverlay(page)).series)
            .toEqual([
                [1.5, 3, 6, 12, 24],
                [3, 6, 12, 24, 48],
            ]);
        await expect(
            profiler.getByTestId('spectral-profiler-image-dropdown'),
        ).toContainText(
            '0: cube.fits (matched),1: matching-cube.fits (matched)',
        );
        const overlay = await spectralOverlay(page);
        expect(overlay.labels.map((label: any) => label.image)).toEqual([
            'cube.fits',
            'matching-cube.fits',
        ]);
        for (let image = 0; image < 2; image++) {
            for (let channel = 0; channel < 5; channel++)
                expect(overlay.coordinates[image][channel]).toBeCloseTo(
                    channel + 2 * image,
                    5,
                );
        }
        await expectOverlayRgb(page, true);
        const plot = profiler.locator('.line-plot-component');
        await expect(plot).toHaveScreenshot('spectral-multi-image-overlay.png');

        // Removing spectral matching must not leave a stale second curve.
        await imageList.getByTestId('image-list-0-matching-z').click();
        await page.mouse.move(0, 0);
        await expect
            .poll(async () => (await spectralOverlay(page)).series)
            .toEqual([[1.5, 3, 6, 12, 24]]);
        await expectOverlayRgb(page, false);
        await expect(plot).toHaveScreenshot(
            'spectral-multi-image-unmatched.png',
        );
        await carta.closeWidget('spectral-profiler');
        await carta.closeWidget('layer-list');
        await page.getByTestId('viewer-div').screenshot({
            path: testInfo.outputPath('spectral-multi-image-viewer.png'),
        });
    });

    test('Overlays multiple statistics and handles an unsupported cursor profile', async ({
        page,
    }, testInfo) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await page.evaluate(async () => {
            const frame = (window as any).app.activeFrame;
            // Include integer pixels x=6..10, y=4..12, away from blank pixels.
            const region = await frame.regionSet.addRegionAsync(3, [
                { x: 8, y: 8 },
                { x: 4.5, y: 8.5 },
            ]);
            frame.setCursorPosition({ x: 8, y: 8 });
            frame.updateCursorRegion({ x: 8, y: 8 });
            frame.regionSet.setFocusedRegion(region);
        });
        await page.locator('#SpectralProfilerButton').click();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        const statistic = profiler.getByTestId(
            'spectral-profiler-statistic-dropdown',
        );
        const statisticMode = profiler.getByRole('checkbox', {
            name: 'Statistic',
            exact: true,
        });
        await statisticMode.locator('..').click();
        await expect(statisticMode).toBeChecked();
        await statistic.click();
        await page
            .getByRole('menuitem', { name: 'Max', exact: true })
            .press('Enter');
        await page.keyboard.press('Escape');
        await page.mouse.move(0, 0);
        // The cube is spectrum[channel] * (1 + y/16): mean y=8, max y=12.
        await expect
            .poll(async () => (await spectralOverlay(page)).series)
            .toEqual([
                [1.5, 3, 6, 12, 24],
                [1.75, 3.5, 7, 14, 28],
            ]);
        await expect(statistic).toContainText('Mean,Max');
        expect(
            (await spectralOverlay(page)).labels.map(
                (label: any) => label.plot,
            ),
        ).toEqual([
            expect.stringContaining('Statistic Mean'),
            expect.stringContaining('Statistic Max'),
        ]);
        await expectOverlayRgb(page, true);
        const plot = profiler.locator('.line-plot-component');
        await expect(plot).toHaveScreenshot(
            'spectral-multi-statistic-overlay.png',
        );

        await statistic.click();
        await page
            .getByRole('menuitem', { name: 'Max', exact: true })
            .press('Enter');
        await page
            .getByRole('menuitem', { name: 'Mean', exact: true })
            .press('Enter');
        await page.keyboard.press('Escape');
        await page.mouse.move(0, 0);
        await expect(statistic).toHaveText('Mean');
        await expect
            .poll(async () => (await spectralOverlay(page)).series)
            .toEqual([[1.5, 3, 6, 12, 24]]);
        await expectOverlayRgb(page, false);
        await expect(plot).toHaveScreenshot(
            'spectral-multi-statistic-removed.png',
        );

        // Cursor profiles cannot provide region statistics; return to the rectangle to recover.
        const region = profiler.getByTestId(
            'spectral-profiler-region-dropdown',
        );
        await region.click();
        await page
            .getByRole('menuitem', { name: 'Cursor', exact: true })
            .press('Enter');
        await page.keyboard.press('Escape');
        await expect(statistic).toBeDisabled();
        await expect
            .poll(async () => (await spectralOverlay(page)).labels)
            .toEqual([
                {
                    image: 'cube.fits',
                    plot: 'Cursor, Statistic Sum, Coordinate Current',
                },
            ]);
        await region.click();
        await page
            .getByRole('menuitem', { name: 'Region 1', exact: true })
            .press('Enter');
        await page.keyboard.press('Escape');
        await page.mouse.move(0, 0);
        await expect(statistic).toBeEnabled();
        await expect(statistic).toHaveText('Mean');
        await expect
            .poll(async () => (await spectralOverlay(page)).series)
            .toEqual([[1.5, 3, 6, 12, 24]]);
        expect((await spectralOverlay(page)).labels[0].plot).toContain(
            'Region 1, Statistic Mean',
        );
        await expect(plot).toHaveScreenshot(
            'spectral-multi-statistic-removed.png',
        );
        await carta.closeWidget('spectral-profiler');
        await page.getByTestId('viewer-div').screenshot({
            path: testInfo.outputPath('spectral-multi-statistic-viewer.png'),
        });
    });

    test('Overlays multiple regions and removes a selected region', async ({
        page,
    }, testInfo) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await page.evaluate(async () => {
            const frame = (window as any).app.activeFrame;
            const firstRegion = await frame.regionSet.addRegionAsync(0, [
                { x: 8, y: 4 },
            ]);
            await frame.regionSet.addRegionAsync(0, [{ x: 8, y: 12 }]);
            frame.setCursorPosition({ x: 8, y: 8 });
            frame.updateCursorRegion({ x: 8, y: 8 });
            frame.regionSet.setFocusedRegion(firstRegion);
        });
        await page.locator('#SpectralProfilerButton').click();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        await page
            .getByRole('menuitem', { name: 'Region 1', exact: true })
            .press('Enter');
        await page.keyboard.press('Escape');
        await expect(
            profiler.getByTestId('spectral-profiler-region-dropdown'),
        ).toContainText('Region 1');
        const regionMode = profiler.getByRole('checkbox', {
            name: 'Region',
            exact: true,
        });
        await regionMode.locator('..').click();
        await expect(regionMode).toBeChecked();
        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        await page
            .getByRole('menuitem', { name: 'Region 2', exact: true })
            .click();
        await page.keyboard.press('Escape');
        await page.mouse.move(0, 0);
        await expect
            .poll(async () => (await spectralOverlay(page)).series)
            .toEqual([
                [1.25, 2.5, 5, 10, 20],
                [1.75, 3.5, 7, 14, 28],
            ]);
        await expect(
            profiler.getByTestId('spectral-profiler-region-dropdown'),
        ).toContainText('Region 1,Region 2');
        const overlay = await spectralOverlay(page);
        expect(overlay.labels.map((label: any) => label.plot)).toEqual([
            expect.stringContaining('Region 1'),
            expect.stringContaining('Region 2'),
        ]);
        await expectOverlayRgb(page, true);
        const plot = profiler.locator('.line-plot-component');
        await expect(plot).toHaveScreenshot(
            'spectral-multi-region-overlay.png',
        );

        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        await page
            .getByRole('menuitem', { name: 'Region 2', exact: true })
            .click();
        // The final selected region cannot be deselected to create an empty plot.
        await page
            .getByRole('menuitem', { name: 'Region 1', exact: true })
            .click();
        await page.keyboard.press('Escape');
        await page.mouse.move(0, 0);
        await expect
            .poll(async () => (await spectralOverlay(page)).series)
            .toEqual([[1.25, 2.5, 5, 10, 20]]);
        expect((await spectralOverlay(page)).labels[0].plot).toContain(
            'Region 1',
        );
        await expectOverlayRgb(page, false);
        await expect(plot).toHaveScreenshot(
            'spectral-multi-region-removed.png',
        );
        await carta.closeWidget('spectral-profiler');
        await page.getByTestId('viewer-div').screenshot({
            path: testInfo.outputPath('spectral-multi-region-viewer.png'),
        });
    });
});

async function fluxProfile(page: Page) {
    return page.evaluate(() => {
        const store = (
            window as any
        ).app.widgetsStore.spectralProfileWidgets.get('spectral-profiler-0');
        return {
            values:
                store?.plotData?.data?.[0]?.map((point: any) => point.y) ?? [],
            label: store?.yAxisLabel,
            derived:
                store?.profileSelectionStore.profiles[0]
                    ?.isFluxDensityDerivedFromSum,
            progress: store?.profileSelectionStore.profiles[0]?.data?.progress,
            unavailable:
                store?.profileSelectionStore.profiles[0]?.data?.values === null,
        };
    });
}

async function openFluxProfile(page: Page, file: string) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.setTestPreferences();
    await carta.loadImage(file);
    await carta.applyLayout(LayoutName.CubeAnalysis);
    const regionId = await page.evaluate(async () => {
        const frame = (window as any).app.activeFrame;
        const region = await frame.regionSet.addRegionAsync(3, [
            { x: 8, y: 8 },
            { x: 4, y: 4 },
        ]);
        frame.regionSet.setFocusedRegion(region);
        return region.regionId;
    });
    const widget = page.getByTestId('spectral-profiler-0-content');
    await widget.getByTestId('spectral-profiler-region-dropdown').click();
    await page
        .getByTestId(`spectral-profiler-region-dropdown-region-${regionId}`)
        .click();
    return { carta, widget };
}

test('Spectral rest-frame controls correct coordinates and flux density and restore the observed profile', async ({
    page,
}, testInfo) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto(LayoutName.CubeAnalysis);
    await carta.loadImage('flux-beam.fits');
    await page.evaluate(() => {
        const frame = (window as any).app.activeFrame;
        frame.setCursorPosition({ x: 8, y: 8 });
        frame.updateCursorRegion({ x: 8, y: 8 });
    });
    const profiler = page.getByTestId('spectral-profiler-0-content');
    const plot = profiler.locator('.line-plot-component');
    const nativeValues = [1.5, 3, 6, 12, 24];
    await expect
        .poll(async () => (await spectralOverlay(page)).series)
        .toEqual([nativeValues]);
    const observed = await spectralOverlay(page);
    expect(observed.coordinates[0][0]).toBeCloseTo(1, 6);
    expect(observed.xLabel).toBe('[LSRK] Frequency (GHz)');
    expect(observed.yLabel).toBe('Value (Jy/beam)');
    await page.mouse.move(0, 0);
    await expect(plot).toHaveScreenshot('spectral-rest-frame-observed.png');

    await page
        .getByTestId('spectral-profiler-0-header-settings-button')
        .click();
    await page.getByRole('tab', { name: 'Conversion', exact: true }).click();
    const xToggle = page.getByTestId(
        'spectral-profiler-x-axis-rest-frame-toggle',
    );
    const yToggle = page.getByTestId(
        'spectral-profiler-y-axis-rest-frame-toggle',
    );
    await xToggle.locator('..').click();
    await expect(xToggle).toBeChecked();
    await page
        .getByTestId('spectral-profiler-shift-mode-dropdown')
        .selectOption({ label: 'Redshift (z)' });
    const redshift = page.getByTestId('spectral-profiler-redshift-input');
    await redshift.fill('1');
    await redshift.press('Tab');
    const correctedCoordinates = observed.coordinates[0].map((value: number) =>
        expect.closeTo(value * 2, 6),
    );
    await expect
        .poll(async () => (await spectralOverlay(page)).coordinates)
        .toEqual([correctedCoordinates]);
    expect((await spectralOverlay(page)).series).toEqual([nativeValues]);
    await expect(yToggle).not.toBeChecked();
    await yToggle.locator('..').click();
    await expect(yToggle).toBeChecked();
    const correctedValues = nativeValues.map((value) => value / 2);
    await expect
        .poll(async () => (await spectralOverlay(page)).series)
        .toEqual([correctedValues]);

    // Invalid input must fall back to the observed profile and allow recovery.
    await redshift.fill('-2');
    await redshift.press('Tab');
    await expect(
        page.getByText(/Correction is temporarily using z = 0/),
    ).toBeVisible();
    await expect
        .poll(async () => (await spectralOverlay(page)).series)
        .toEqual([nativeValues]);
    expect((await spectralOverlay(page)).coordinates).toEqual(
        observed.coordinates,
    );
    await redshift.fill('1');
    await redshift.press('Tab');
    await expect(
        page.getByText(/Correction is temporarily using z = 0/),
    ).toBeHidden();
    await expect
        .poll(async () => (await spectralOverlay(page)).series)
        .toEqual([correctedValues]);
    const corrected = await spectralOverlay(page);
    expect(corrected.coordinates).toEqual([correctedCoordinates]);
    expect(corrected.xLabel).toBe('[LSRK] Frequency (GHz) (rest frame)');
    expect(corrected.yLabel).toBe('Value (Jy/beam) (rest frame)');
    await carta.closeWidget('spectral-profiler-0-floating-settings');
    await page.mouse.move(0, 0);
    await expectOverlayRgb(page, false);
    await expect(plot).toHaveScreenshot('spectral-rest-frame-corrected.png');

    await plot.hover();
    const pending = page.waitForEvent('download');
    await plot
        .locator('.profiler-toolbar a')
        .filter({ has: page.locator('[data-icon="th"]') })
        .click();
    const download = await pending;
    const tsv = await readFile((await download.path())!, 'utf8');
    expect(tsv).toContain('x-axis spectral coordinate: rest frame');
    expect(tsv).toContain('F_nu,rest = F_nu,observed / (1 + z)');
    const rows = tsv
        .trim()
        .split('\n')
        .filter((line) => !line.startsWith('#'))
        .map((line) => line.split('\t').map(Number));
    expect(rows).toHaveLength(5);
    rows.forEach(([x, y], index) => {
        expect(x).toBeCloseTo(observed.coordinates[0][index] * 2, 6);
        expect(y).toBeCloseTo(correctedValues[index], 6);
    });

    await page.mouse.move(0, 0);
    await page
        .getByTestId('spectral-profiler-0-header-settings-button')
        .click();
    await xToggle.locator('..').click();
    await expect(xToggle).not.toBeChecked();
    await expect(yToggle).toBeChecked();
    await expect
        .poll(async () => (await spectralOverlay(page)).coordinates)
        .toEqual(observed.coordinates);
    expect((await spectralOverlay(page)).series).toEqual([correctedValues]);
    await yToggle.locator('..').click();
    await expect(yToggle).not.toBeChecked();
    await expect
        .poll(async () => (await spectralOverlay(page)).series)
        .toEqual([nativeValues]);
    expect((await spectralOverlay(page)).xLabel).toBe(observed.xLabel);
    expect((await spectralOverlay(page)).yLabel).toBe(observed.yLabel);
    await expect(redshift).toBeHidden();
    await carta.closeWidget('spectral-profiler-0-floating-settings');
    await page.mouse.move(0, 0);
    await expect(plot).toHaveScreenshot('spectral-rest-frame-observed.png');
    await page.getByTestId('viewer-div').screenshot({
        path: testInfo.outputPath('spectral-rest-frame-viewer.png'),
    });
});

test.describe('Spectral flux density unit conversion', () => {
    for (const source of ['pixel', 'beam', 'k']) {
        test(`Integrates ${source} intensities once after unit conversion`, async ({
            page,
        }, testInfo) => {
            test.setTimeout(90_000);
            page.setDefaultTimeout(10_000);
            const { widget } = await openFluxProfile(
                page,
                `flux-${source}.fits`,
            );
            const statistic = widget.getByTestId(
                'spectral-profiler-statistic-dropdown',
            );
            await statistic.click();
            await page
                .getByRole('menuitem', { name: 'Sum', exact: true })
                .press('Enter');
            await expect
                .poll(async () => (await fluxProfile(page)).values.length)
                .toBe(5);
            const summed = (await fluxProfile(page)).values as number[];
            expect(
                summed.every((value) => Number.isFinite(value) && value > 0),
            ).toBe(true);
            await statistic.click();
            await page
                .getByRole('menuitem', { name: 'FluxDensity', exact: true })
                .press('Enter');
            const pixelArea = 3.6 * 7.2;
            const beamArea = (Math.PI / (4 * Math.log(2))) * 10.8 * 7.2;
            const nativeUnit =
                source === 'pixel'
                    ? 'Jy/pixel'
                    : source === 'beam'
                      ? 'Jy/beam'
                      : 'K';
            const targets =
                source === 'pixel'
                    ? ['Jy/arcsec^2', 'MJy/sr', nativeUnit]
                    : source === 'beam'
                      ? ['Jy/arcsec^2', 'MJy/sr', 'K', nativeUnit]
                      : ['mK', 'Jy/beam', nativeUnit];
            for (const unit of targets) {
                await page
                    .getByTestId('spectral-profiler-0-header-settings-button')
                    .click();
                await page
                    .getByTestId(
                        'spectral-profiler-settings-intensity-unit-dropdown',
                    )
                    .selectOption(unit);
                await page
                    .locator(
                        '[data-testid^="spectral-profiler-0-floating-settings-"][data-testid$="-header-close-button"]',
                    )
                    .click();
                const expected = summed.map((sum, index) => {
                    const frequency = 1e9 * (1 - index / 299792.458);
                    const jyPerKPerSteradian =
                        ((2 * 1.380649e-23 * frequency ** 2) / 299792458 ** 2) *
                        1e26;
                    const pixelSteradians =
                        pixelArea * (Math.PI / (180 * 3600)) ** 2;
                    if (source === 'k')
                        return (
                            sum *
                            (unit === 'Jy/beam'
                                ? jyPerKPerSteradian * pixelSteradians
                                : pixelArea * (unit === 'mK' ? 1000 : 1))
                        );
                    if (source === 'pixel')
                        return sum * (unit === 'MJy/sr' ? 1e-6 : 1);
                    if (unit === 'K')
                        return (
                            (sum /
                                jyPerKPerSteradian /
                                (beamArea * (Math.PI / (180 * 3600)) ** 2)) *
                            pixelArea
                        );
                    return (
                        ((sum * pixelArea) / beamArea) *
                        (unit === 'MJy/sr' ? 1e-6 : 1)
                    );
                });
                // CARTA uses the rounded 1.222e6 Rayleigh–Jeans coefficient.
                const tolerance =
                    (source === 'beam' && unit === 'K') ||
                    (source === 'k' && unit === 'Jy/beam')
                        ? 2e-4
                        : 1e-5;
                await expect
                    .poll(
                        async () => {
                            const { values } = await fluxProfile(page);
                            return (
                                values.length === 5 &&
                                values.every(
                                    (value: number, index: number) =>
                                        Math.abs(value / expected[index] - 1) <
                                        tolerance,
                                )
                            );
                        },
                        { message: `${nativeUnit} to ${unit} integrated flux` },
                    )
                    .toBe(true);
                expect((await fluxProfile(page)).derived).toBe(
                    unit !== nativeUnit && unit !== 'mK',
                );
                if (unit === 'mK')
                    expect((await fluxProfile(page)).label).toContain(
                        'mK*arcsec^2',
                    );
                await page.mouse.move(0, 0);
                await expect(
                    widget.locator('.line-plot-component'),
                ).toHaveScreenshot(
                    `flux-${source}-${unit.replaceAll('/', '-').replaceAll('^', '')}.png`,
                );
            }
            const plot = widget.locator('.line-plot-component');
            await plot.hover();
            const pending = page.waitForEvent('download');
            await plot
                .locator('.profiler-toolbar a')
                .filter({ has: page.locator('[data-icon="th"]') })
                .click();
            const download = await pending;
            const rows = (await readFile((await download.path())!, 'utf8'))
                .trim()
                .split('\n')
                .filter((line) => !line.startsWith('#'))
                .map((line) => Number(line.split('\t')[1]));
            const displayed = (await fluxProfile(page)).values;
            expect(rows).toHaveLength(5);
            rows.forEach((value, index) =>
                expect(value).toBeCloseTo(displayed[index], 4),
            );
            await page.getByTestId('viewer-div').screenshot({
                path: testInfo.outputPath('flux-density-viewer.png'),
            });
        });
    }

    test('Does not substitute backend flux when converted flux lacks pixel metadata', async ({
        page,
    }, testInfo) => {
        test.setTimeout(60_000);
        page.setDefaultTimeout(10_000);
        const { carta, widget } = await openFluxProfile(
            page,
            'flux-no-pixels.fits',
        );
        expect(
            await page.evaluate(
                () => (window as any).app.activeFrame.pixelUnitSizeArcsec,
            ),
        ).toBeNull();
        await widget
            .getByTestId('spectral-profiler-statistic-dropdown')
            .click();
        await page
            .getByRole('menuitem', { name: 'FluxDensity', exact: true })
            .press('Enter');
        await page
            .getByTestId('spectral-profiler-0-header-settings-button')
            .click();
        const units = page.getByTestId(
            'spectral-profiler-settings-intensity-unit-dropdown',
        );
        await units.selectOption('K');
        await page
            .locator(
                '[data-testid^="spectral-profiler-0-floating-settings-"][data-testid$="-header-close-button"]',
            )
            .click();
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const store = (
                        window as any
                    ).app.widgetsStore.spectralProfileWidgets.get(
                        'spectral-profiler-0',
                    );
                    return (
                        store.profileSelectionStore.profiles[0]?.data?.values ??
                        null
                    );
                }),
            )
            .toBeNull();
        await expect
            .poll(async () => (await fluxProfile(page)).derived)
            .toBe(true);
        await expect
            .poll(async () => (await fluxProfile(page)).progress)
            .toBe(1);
        expect((await fluxProfile(page)).unavailable).toBe(true);
        await expect
            .poll(async () => (await fluxProfile(page)).values.length)
            .toBe(0);
        await expect(widget.locator('.line-plot-component')).toHaveScreenshot(
            'flux-missing-pixels.png',
        );
        await page.getByTestId('viewer-div').screenshot({
            path: testInfo.outputPath('flux-missing-pixels-viewer.png'),
        });
        // Loading a calibrated image restores the same profiler after the failure.
        await carta.loadImage('flux-beam.fits', true);
        await widget.getByTestId('spectral-profiler-image-dropdown').click();
        await page
            .getByRole('menuitem', { name: '1: flux-beam.fits', exact: true })
            .press('Enter');
        await page.evaluate(() => {
            const frame = (window as any).app.activeFrame;
            frame.setCursorPosition({ x: 8, y: 8 });
            frame.updateCursorRegion({ x: 8, y: 8 });
        });
        await widget.getByTestId('spectral-profiler-region-dropdown').click();
        await page
            .getByRole('menuitem', { name: 'Cursor', exact: true })
            .press('Enter');
        await expect(
            widget.getByTestId('spectral-profiler-statistic-dropdown'),
        ).toBeDisabled();
        await expect
            .poll(async () => (await fluxProfile(page)).values.length)
            .toBe(5);
        expect((await fluxProfile(page)).values.every(Number.isFinite)).toBe(
            true,
        );
    });
});

for (const mode of ['Steps', 'Lines']) {
    test(`X profiler shows an isolated peak in ${mode} mode`, async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.setTestPreferences();
        await carta.loadImage('isolated-peak.fits');
        await page.mouse.move(0, 0);
        await page.evaluate((mode) => {
            const app = (window as any).app;
            const widget =
                app.widgetsStore.spatialProfileWidgets.get(
                    'spatial-profiler-0',
                );
            widget.setPlotType(mode);
            widget.setPrimaryLineColor('#0066ff');
            widget.setLineWidth(2);
            const pos = { x: 3, y: 8 };
            app.activeFrame.setCursorPosition(pos);
            app.activeFrame.updateCursorRegion(pos);
        }, mode);
        await waitForSpatialProfile(page, 'x', 0);
        const plot = page
            .getByTestId('spatial-profiler-0-content')
            .locator('.line-plot-component');
        const canvas = plot.locator('canvas[role="img"]');
        await expect(canvas).toBeVisible();
        await waitForPaint(page);
        await expect(plot).toHaveScreenshot(`isolated-peak-${mode}.png`);
        const result = await canvas.evaluate((canvas: HTMLCanvasElement) => {
            let fiber = (canvas as any)[
                Object.keys(canvas).find((key) =>
                    key.startsWith('__reactFiber$'),
                )!
            ];
            while (fiber && !fiber.stateNode?.plotRef) fiber = fiber.return;
            const chart = fiber.stateNode.plotRef;
            const { x, y } = chart.scales;
            const ratio = chart.currentDevicePixelRatio;
            // Allow for subpixel placement and antialiased stroke edges.
            function blueAt(px: number, py: number) {
                const rgba = chart.ctx.getImageData(
                    Math.round(x.getPixelForValue(px) * ratio) - 1,
                    Math.round(y.getPixelForValue(py) * ratio) - 1,
                    3,
                    3,
                ).data;
                for (let i = 0; i < rgba.length; i += 4) {
                    if (
                        rgba[i] < 40 &&
                        rgba[i + 1] > 70 &&
                        rgba[i + 1] < 140 &&
                        rgba[i + 2] > 215 &&
                        rgba[i + 3] > 100
                    )
                        return true;
                }
                return false;
            }
            const result = {
                data: chart.data.datasets[0].data.slice(6, 9).map((p) => p.y),
                control: blueAt(12, 4),
                peak: blueAt(7, 5),
                shoulders: [blueAt(6.65, 5), blueAt(7.35, 5)],
                // A line bridging (4, 1) to (7, 5) to (10, 2) would pass
                // through (6, 11/3) and (8, 4). Check those pixels too.
                gaps: [
                    blueAt(6, 5),
                    blueAt(8, 5),
                    blueAt(6, 11 / 3),
                    blueAt(8, 4),
                ],
            };
            // Show the same samples across 16,384 X positions. A subpixel
            // step must remain visible even when zoomed all the way out.
            chart.options.scales.x.min = -8192;
            chart.options.scales.x.max = 8192;
            chart.update('none');
            return { ...result, zoomedOutPeak: blueAt(7, 5) };
        });
        expect(result).toEqual({
            zoomedOutPeak: true,
            data: [NaN, 5, NaN],
            control: true,
            peak: true,
            shoulders: [mode === 'Steps', mode === 'Steps'],
            gaps: [false, false, false, false],
        });
    });
}

test('Point profiles display separate Q and U values for the same region', async ({
    page,
}, info) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('stokes-varying.fits');
    await carta.applyLayout(LayoutName.CubeView);
    const id = await page.evaluate(async () => {
        const frame = (window as any).app.activeFrame;
        const region = await frame.regionSet.addRegionAsync(0, [
            { x: 8, y: 8 },
        ]);
        frame.regionSet.setFocusedRegion(region);
        return region.regionId;
    });
    for (const [i, stokes] of ['Q', 'U'].entries()) {
        const widget = page.getByTestId('spatial-profiler-' + i + '-content');
        await widget.getByTestId('region-dropdown').selectOption(String(id));
        await widget.getByTestId('polarization-dropdown').selectOption(stokes);
    }
    await page.mouse.move(0, 0);
    await waitForSpatialProfile(page, 'Qx', id);
    await waitForSpatialProfile(page, 'Uy', id);
    await waitForPaint(page);
    // Channel 0 at (8,8) has I=1+8/16, Q=2I, U=3I. Both traces
    // already contain the right sample even when the readouts disagree.
    const samples = await page.evaluate((id) => {
        const app = (window as any).app;
        const profile = app.spatialProfiles.get(
            `${app.activeFrame.frameInfo.fileId}-${id}`,
        );
        return ['Qx', 'Uy'].map((key) => profile.getProfile(key).values[8]);
    }, id);
    expect(samples).toEqual([3, 4.5]);
    const labels = [];
    for (const [i, axis] of ['x', 'y'].entries()) {
        const label = page.getByTestId(axis + '-profiler-info').locator('pre');
        await expect(label).toContainText('Image: 8 px');
        const match = (await label.innerText()).match(/8 px, ([^,)]+)/);
        expect(match).not.toBeNull();
        labels.push(Number(match![1]));
        await info.attach(axis + '.png', {
            body: await page
                .getByTestId('spatial-profiler-' + i + '-content')
                .screenshot(),
            contentType: 'image/png',
        });
    }
    expect(labels).toEqual(samples);
});

test('Savitzky-Golay smoothing of a frequency profile uses the fitting order', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    const filename = 'gaussian-line-100ghz.fits';
    await carta.goto();
    await carta.loadImage(filename);
    await page.evaluate(async () => {
        const frame = (window as any).app.activeFrame;
        await frame.regionSet.addRegionAsync(0, [{ x: 8, y: 8 }]);
    });
    await page.locator('#SpectralProfilerButton').click();
    const profiler = page.getByTestId('spectral-profiler-0-content');
    await profiler.getByTestId('spectral-profiler-region-dropdown').click();
    await page
        .getByTestId('spectral-profiler-region-dropdown-region-1')
        .click();
    await waitForSpectralProfile(page, filename);
    await page
        .getByTestId('spectral-profiler-0-header-settings-button')
        .click();
    await page
        .getByTestId('spectral-profiler-coordinate-dropdown')
        .first()
        .selectOption('Frequency (GHz)');
    await page.getByRole('tab', { name: 'Smoothing' }).click();
    await page
        .getByTestId('smoothing-settings-method-dropdown')
        .selectOption('Savitzky-Golay');
    const kernel = page.getByTestId('smoothing-settings-kernel-input');
    await kernel.fill('9');
    await kernel.press('Tab');
    const order = page.getByTestId('smoothing-settings-fitting-order-input');
    // The published weights of a window of nine samples, from its center.
    const weights: Record<number, number[]> = {
        2: [59, 54, 39, 14, -21].map((w) => w / 231),
        4: [179, 135, 30, -55, 15].map((w) => w / 429),
    };
    // The line has a continuum of 1 K, a peak of 6 K and a sigma of 3 channels.
    const line = (offset: number) => 1 + 6 * Math.exp(-(offset ** 2) / 18);
    const peaks: number[] = [];
    for (const fittingOrder of [2, 4]) {
        await order.fill(String(fittingOrder));
        await order.press('Tab');
        // Center the nine-sample window both on the peak and two
        // channels down the asymmetric shoulder of the line.
        const expected = [0, 2].map((offset) =>
            weights[fittingOrder].reduce(
                (sum, w, i) =>
                    sum + w * (line(offset + i) + (i ? line(offset - i) : 0)),
                0,
            ),
        );
        const samples = () =>
            page.evaluate(() => {
                const { x, y } = (
                    window as any
                ).app.widgetsStore.spectralProfileWidgets.get(
                    'spectral-profiler-0',
                ).fittingStore.fittingData;
                const center = Math.floor(x.length / 2);
                return [y[center], y[center + 2]];
            });
        // 0.0005 K allows float32 rounding, well below the order effect.
        await expect
            .poll(samples)
            .toEqual(expected.map((v) => expect.closeTo(v, 3)));
        peaks.push((await samples())[0]);
        await test.info().attach(`order-${fittingOrder}.png`, {
            body: await profiler.screenshot(),
            contentType: 'image/png',
        });
    }
    expect(Math.abs(peaks[0] - peaks[1])).toBeGreaterThan(0.01);
});

test('Spatial profile clears a peak on a blank row and recovers the next row', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('conv-blank-rows.fits');
    await page.evaluate(() => (window as any).app.activeFrame.setChannel(2));
    await expect
        .poll(() =>
            page.evaluate(() => (window as any).app.activeFrame.channel),
        )
        .toBe(2);
    const plot = page
        .getByTestId('spatial-profiler-0-content')
        .locator('.line-plot-component');
    for (const y of [6, 7, 8]) {
        await page.evaluate((y) => {
            const f = (window as any).app.activeFrame;
            const pos = { x: 5, y };
            f.setCursorPosition(pos);
            f.updateCursorRegion(pos);
        }, y);
        const samples = () =>
            page.evaluate((y) => {
                const app = (window as any).app;
                const store = app.spatialProfiles.get(
                    `${app.activeFrame.frameInfo.fileId}-0`,
                );
                return store?.y === y
                    ? Array.from(store.getProfile('x')?.values ?? [])
                    : [];
            }, y);
        await expect
            .poll(samples)
            .toEqual(
                Array.from({ length: 16 }, (_, x) =>
                    y === 7 ? NaN : x + y + (y === 6 && x === 5 ? 50 : 0),
                ),
            );
        await waitForPaint(page);
        await expect(page.getByTestId('x-profiler-info')).toContainText(
            y === 7 ? 'NaN' : y === 6 ? '6.1e+1' : '1.3e+1',
        );
        await test.info().attach(`row-${y}.png`, {
            body: await plot.screenshot(),
            contentType: 'image/png',
        });
    }
});

test('Delayed Q cannot replace a U spectrum, channel marker or TSV', async ({
    page,
}, info) => {
    let hold = true;
    const delayed: Buffer[] = [];
    let release = () => {};
    await page.routeWebSocket(
        (url) => url.hostname === 'localhost',
        (ws) => {
            const server = ws.connectToServer();
            server.onMessage((msg) => {
                // SPECTRAL_PROFILE_DATA carries the coordinate string in each profile.
                if (
                    hold &&
                    Buffer.isBuffer(msg) &&
                    msg.length >= 8 &&
                    msg.readUInt16LE(0) === 26 &&
                    msg.includes(Buffer.from('Qz'))
                ) {
                    delayed.push(msg);
                    release = () => {
                        hold = false;
                        for (const data of delayed) ws.send(data);
                    };
                    return;
                }
                ws.send(msg);
            });
        },
    );
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('stokes-varying.fits');
    await carta.applyLayout(LayoutName.CubeView);
    await page.evaluate(async () => {
        const f = (window as any).app.activeFrame;
        f.setChannel(1);
        const r = await f.regionSet.addRegionAsync(0, [{ x: 8, y: 8 }]);
        f.regionSet.setFocusedRegion(r);
    });
    const widget = page.getByTestId('spectral-profiler-0-content');
    const select = async (s: string) => {
        await widget
            .getByTestId('spectral-profiler-polarization-dropdown')
            .click();
        await page
            .getByRole('menuitem', { name: 'Stokes ' + s, exact: true })
            .click();
        await page.keyboard.press('Escape');
    };
    const plot = widget.locator('.line-plot-component');
    const series = () =>
        page.evaluate(() =>
            (window as any).app.widgetsStore.spectralProfileWidgets
                .get('spectral-profiler-0')
                .plotData?.data.map((row: any[]) => row.map((p) => p.y)),
        );
    await select('Q');
    await expect.poll(() => delayed.length).toBeGreaterThan(0);
    await select('U');
    // I=1.5*2^z, Q/I=2+z/4, U/I=3-z/4 at (8,8).
    const u = [4.5, 8.25, 15, 27, 48],
        q = [3, 6.75, 15, 33, 72];
    await expect.poll(series).toEqual([u]);
    release();
    // Wait for the late Q data to reach the point's profile cache.
    await expect
        .poll(() =>
            page.evaluate(() => {
                const app = (window as any).app;
                const profile = app.spectralProfiles
                    .get(app.activeFrame.frameInfo.fileId)
                    ?.get(1)
                    ?.profiles.get('Qz')
                    ?.values()
                    .next().value;
                return Array.from(profile?.values ?? []);
            }),
        )
        .toEqual(q);
    await waitForPaint(page);
    await expect.poll(series).toEqual([u]);
    const marker = await plot.locator('canvas[role="img"]').evaluate((c) => {
        let f = (c as any)[
            Object.keys(c).find((k) => k.startsWith('__reactFiber$'))!
        ];
        while (f && !f.stateNode?.props?.markers) f = f.return;
        return f.stateNode.props.markers
            .filter((m: any) => m.id === 'marker-channel-current')
            .map((m: any) => m.value);
    });
    // Native GHz frequency at channel one (1 km/s radio velocity).
    expect(marker).toEqual([expect.closeTo(1 - 1 / 299792.458, 9)]);
    await info.attach('u-after-q.png', {
        body: await plot.screenshot(),
        contentType: 'image/png',
    });
    await plot.hover();
    const pending = page.waitForEvent('download');
    await plot
        .locator('.profiler-toolbar a')
        .filter({ has: page.locator('[data-icon="th"]') })
        .click();
    const rows = (await readFile((await (await pending).path())!, 'utf8'))
        .trim()
        .split('\n')
        .filter((l) => !l.startsWith('#'));
    expect(rows.map((l) => Number(l.split('\t')[1]))).toEqual(u);
    await select('Q');
    await expect.poll(series).toEqual([q]);
});

test.describe('Spatial profile values and exports', () => {
    async function openProfile(page: Page, file: string, y: number) {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage(file);
        await page.mouse.move(0, 0);
        await page.evaluate((y) => {
            const frame = (window as any).app.activeFrame;
            frame.setCursorPosition({ x: 8, y });
            frame.updateCursorRegion({ x: 8, y });
        }, y);
        await waitForSpatialProfile(page, 'x', 0);
        return page.getByTestId('spatial-profiler-0-content');
    }

    const callWidget = (page: Page, method: string, ...args: unknown[]) =>
        page.evaluate(
            ({ method, args }) =>
                (window as any).app.widgetsStore.spatialProfileWidgets
                    .get('spatial-profiler-0')
                    [method](...args),
            { method, args },
        );

    test('A blank profile has no mean and RMS', async ({ page }) => {
        const profiler = await openProfile(page, 'conv-blank-rows.fits', 8);
        const info = page.getByTestId('x-profiler-info');
        await callWidget(page, 'setMeanRmsVisible', true);
        const moveTo = (z: number, y: number) =>
            page.evaluate(
                ({ z, y }) => {
                    const frame = (window as any).app.activeFrame;
                    frame.setChannel(z);
                    frame.setCursorPosition({ x: 8, y });
                    frame.updateCursorRegion({ x: 8, y });
                },
                { z, y },
            );
        // Channel 1 is zero, and row 7 of channel 2 is blank.
        await moveTo(1, 8);
        await expect(info).toContainText('Mean/RMS: 0.0 / 0.0');
        await moveTo(2, 7);
        await expect(info).toContainText('Mean/RMS: N/A');
        await expect(profiler).toBeVisible();
    });

    test('A zoomed profile exports no pixel past the edge of the image', async ({
        page,
    }) => {
        // Pixel (x, 8) of cube.fits is 1.5 for x > 2, and the image is 16 pixels wide.
        const profiler = await openProfile(page, 'cube.fits', 8);
        await callWidget(page, 'setXBounds', 12, 16);
        const plot = profiler.locator('.line-plot-component');
        const rows = (await exportPlot(page, plot, 'th'))
            .toString('utf8')
            .trim()
            .split('\n')
            .filter((line) => !line.startsWith('#'))
            .map((line) => line.split('\t').map(Number));
        expect(rows).toEqual([
            [12, 1.5],
            [13, 1.5],
            [14, 1.5],
            [15, 1.5],
        ]);
    });

    test('PNG exports show the mean of a smoothed profile and free their data', async ({
        page,
    }) => {
        await page.addInitScript(() => {
            const urls = new Set<string>();
            (window as any).heldUrls = urls;
            // The data is kept for 40 s. Shorten this to 1 s.
            const timeout = window.setTimeout.bind(window) as any;
            window.setTimeout = ((run: any, delay: number, ...args: any[]) =>
                timeout(run, delay === 40_000 ? 1000 : delay, ...args)) as any;
            const create = URL.createObjectURL.bind(URL);
            const revoke = URL.revokeObjectURL.bind(URL);
            URL.createObjectURL = (data: any) => {
                const url = create(data);
                if (data.type === 'image/png') urls.add(url);
                return url;
            };
            URL.revokeObjectURL = (url) => {
                urls.delete(url);
                revoke(url);
            };
        });
        const profiler = await openProfile(page, 'cube.fits', 8);
        await page.evaluate(() =>
            (window as any).app.widgetsStore.spatialProfileWidgets
                .get('spatial-profiler-0')
                .smoothingStore.setType('Boxcar'),
        );
        const plot = profiler.locator('.line-plot-component');
        const exportPng = async (isMeanVisible: boolean) => {
            await callWidget(page, 'setMeanRmsVisible', isMeanVisible);
            await page.mouse.move(0, 0);
            await waitForPaint(page);
            const png = await exportPlot(page, plot, 'floppy-disk');
            // Counts the green pixels, which only the mean and RMS have.
            return page.evaluate(async (data) => {
                const image = new Image();
                image.src = `data:image/png;base64,${data}`;
                await image.decode();
                const canvas = document.createElement('canvas');
                canvas.width = image.width;
                canvas.height = image.height;
                const ctx = canvas.getContext('2d')!;
                ctx.drawImage(image, 0, 0);
                const rgba = ctx.getImageData(
                    0,
                    0,
                    image.width,
                    image.height,
                ).data;
                let count = 0;
                for (let i = 0; i < rgba.length; i += 4)
                    if (
                        rgba[i + 1] > rgba[i] + 15 &&
                        rgba[i + 1] > rgba[i + 2] + 5
                    )
                        count++;
                return count;
            }, png.toString('base64'));
        };
        expect(await exportPng(false)).toBe(0);
        expect(await exportPng(true)).toBeGreaterThan(100);
        await expect
            .poll(() => page.evaluate(() => (window as any).heldUrls.size))
            .toBe(0);
    });
});

test('A filter of the shifted frequency follows the redshift', async ({
    page,
}) => {
    await page.route('https://splatalogue.online/**', (route) =>
        route.fulfill({
            json: ['1000', '2000'].map((orderedFreq, index) => ({
                species_id: index,
                name: `Molecule ${index}`,
                chemical_name: `Molecule ${index}`,
                orderedFreq,
                resolved_QNs: '1-0',
                linelist: 'Mock',
            })),
        }),
    );
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.selectMenuItem('Widgets', 'Spectral Line Query');
    const query = page.locator('.spectral-line-query-widget');
    await page
        .getByTestId('spectral-line-query-mode-dropdown')
        .selectOption('Range');
    await page
        .getByTestId('spectral-line-query-unit-dropdown')
        .selectOption('MHz');
    for (const [name, value] of [
        ['from', '900'],
        ['to', '2100'],
    ]) {
        const input = page.getByTestId(`spectral-line-query-${name}-input`);
        await input.fill(value);
        await input.press('Tab');
    }
    await query.getByRole('button', { name: 'Query', exact: true }).click();
    const info = page.getByTestId('spectral-line-query-result-info');
    await expect(info).toContainText('Showing 2 line(s)');

    await query
        .getByTestId('filterable-table-filter-input-3')
        .last()
        .fill('< 1500');
    await query
        .getByRole('button', { name: 'Apply filter', exact: true })
        .click();
    await expect(info).toContainText('Showing 1 filtered line(s)');

    // At z = 1 the lines are at 500 and 1000 MHz.
    const shiftType = page.getByTestId(
        'spectral-line-query-frequency-shift-reference',
    );
    await shiftType.selectOption('Redshift');
    const shift = page.getByTestId('spectral-line-query-frequency-shift-input');
    await shift.fill('1');
    await shift.press('Enter');
    await expect(info).toContainText('Showing 2 filtered line(s)');
    await expect(query).toContainText('Molecule 1');
    // At a velocity of 1 km/s they are close to 1000 and 2000 MHz again.
    await shiftType.selectOption('Velocity (km/s)');
    await expect(info).toContainText('Showing 1 filtered line(s)');
    await expect(query).not.toContainText('Molecule 1');
});

// gaussian-emission-line.fits has 31 channels: 1 K plus a 6 K line at channel 15
// with a sigma of 3 channels. The zoom keeps channels 6 to 25, so it starts and
// ends inside a group of 4 channels. The groups start at channel 0.
for (const { method, widthInput, channels } of [
    {
        method: 'Binning',
        widthInput: 'smoothing-settings-binning-width-input',
        // The centers of the groups 4-7, 8-11, ..., 24-27
        channels: [5.5, 9.5, 13.5, 17.5, 21.5, 25.5],
    },
    {
        method: 'Decimation',
        widthInput: 'smoothing-settings-decimation-width-input',
        // The line only rises or only falls in each group, so its minimum and maximum are at the ends
        channels: [4, 7, 8, 11, 12, 15, 16, 19, 20, 23, 24, 27],
    },
    {
        method: 'Hanning',
        widthInput: undefined,
        // The kernel reads channels outside the zoom, so no channel is blank
        channels: Array.from({ length: 20 }, (_, index) => index + 6),
    },
]) {
    test(`TSV export has the fit of every sample of a zoomed profile with ${method} smoothing`, async ({
        page,
    }, info) => {
        const carta = new PlaywrightDevPage(page);
        const filename = 'gaussian-emission-line.fits';
        await carta.goto();
        await carta.loadImage(filename);
        await page.evaluate(async () => {
            const frame = (window as any).app.activeFrame;
            await frame.regionSet.addRegionAsync(0, [{ x: 8, y: 8 }]);
        });
        await page.locator('#SpectralProfilerButton').click();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        await profiler.getByTestId('spectral-profiler-region-dropdown').click();
        await page
            .getByTestId('spectral-profiler-region-dropdown-region-1')
            .click();
        await waitForSpectralProfile(page, filename);
        const plottedX = (key: 'data' | 'smoothedData') =>
            page.evaluate(
                (key) =>
                    (window as any).app.widgetsStore.spectralProfileWidgets
                        .get('spectral-profiler-0')
                        .plotData[key][0].map((point: any) => point.x),
                key,
            ) as Promise<number[]>;
        await expect.poll(async () => (await plottedX('data')).length).toBe(31);
        const x = await plottedX('data');
        const step = (x[30] - x[0]) / 30;

        await page
            .getByTestId('spectral-profiler-0-header-settings-button')
            .click();
        await page.getByRole('tab', { name: 'Smoothing' }).click();
        await page
            .getByTestId('smoothing-settings-method-dropdown')
            .selectOption(method);
        if (widthInput) {
            await page.getByTestId(widthInput).fill('4');
        }

        await page.getByRole('tab', { name: 'Styling' }).click();
        const limits = [x[0] + 5.5 * step, x[0] + 25.5 * step].sort(
            (a, b) => a - b,
        );
        for (const [label, limit] of [
            ['X min', limits[0]],
            ['X max', limits[1]],
        ] as const) {
            const input = page
                .getByRole('tabpanel', { name: 'Styling' })
                .locator('.bp6-form-group')
                .filter({ hasText: label })
                .locator('input');
            await input.fill(limit.toFixed(6));
            await input.press('Enter');
        }
        await expect.poll(async () => (await plottedX('data')).length).toBe(20);
        await expect
            .poll(async () => (await plottedX('smoothedData')).length)
            .toBe(channels.length);

        await page.getByRole('tab', { name: 'Fitting' }).click();
        await page
            .getByRole('tabpanel', { name: 'Fitting' })
            .getByRole('combobox')
            .nth(2)
            .selectOption({ label: '0th order' });
        await page.getByTestId('profile-fitting-center-input').fill('0.985');
        await page.getByTestId('profile-fitting-amplitude-input').fill('6');
        await page.getByTestId('profile-fitting-fwhm-input').fill('0.007');
        await page
            .getByRole('tabpanel', { name: 'Fitting' })
            .getByRole('textbox')
            .last()
            .fill('1');
        await page.getByTestId('profile-fitting-fit-button').click();
        await expect(page.getByTestId('profile-fitting-result')).toContainText(
            'Component #1',
        );
        await carta.closeWidget('spectral-profiler-0-floating-settings');

        const plot = profiler.locator('.line-plot-component');
        await plot.hover();
        await info.attach('zoomed-fit.png', {
            body: await plot.screenshot(),
            contentType: 'image/png',
        });
        const pending = page.waitForEvent('download', (download) =>
            download.suggestedFilename().includes('-smoothed-'),
        );
        await plot
            .locator('.profiler-toolbar a')
            .filter({ has: page.locator('[data-icon="th"]') })
            .click();
        const lines = (await readFile((await (await pending).path())!, 'utf8'))
            .trim()
            .split('\n');
        expect(lines).toContain('# x\ty\tfittingModel\tfittingResidual');
        const rows = lines
            .filter((line) => !line.startsWith('#'))
            .map((line) => line.split('\t').map(Number));
        expect(rows.map((row) => (row[0] - x[0]) / step)).toEqual(
            channels.map((channel) => expect.closeTo(channel, 3)),
        );
        // Every sample has a model and a residual, and they add up to the sample.
        for (const row of rows) {
            expect(row).toHaveLength(4);
            const [, y, model, residual] = row;
            expect(model + residual).toBeCloseTo(y, 5);
        }
    });
}
