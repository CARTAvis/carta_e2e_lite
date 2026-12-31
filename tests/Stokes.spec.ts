import path from 'node:path';
import { _electron } from 'playwright';
import { readFile, readdir, copyFile } from 'node:fs/promises';
import {
    expect,
    test,
    type Download,
    type Locator,
    type Page,
} from '../fixtures';
import { PlaywrightDevPage } from '../utilities';

const stokesFiles = [
    'stokes.I.fits',
    'stokes.Q.fits',
    'stokes.U.fits',
    'stokes.V.fits',
];

async function selectStokesFiles(page: Page) {
    const filter = page.getByRole('textbox', {
        name: 'Filter by filename with fuzzy',
    });
    await filter.fill('stokes.');
    await filter.press('Enter');
    await expect
        .poll(() =>
            page.evaluate(
                () => (window as any).app.fileBrowserStore.isLoadingList,
            ),
        )
        .toBe(false);

    for (const filename of stokesFiles) {
        const file = page.getByText(filename, { exact: true });
        await expect(file).toBeVisible();
    }
    for (const [index, filename] of stokesFiles.entries()) {
        await page
            .getByText(filename, { exact: true })
            .click(index ? { modifiers: ['ControlOrMeta'] } : {});
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.fileBrowserStore.selectedFiles
                        .map((file: any) => file.fileInfo.name)
                        .sort(),
                ),
            )
            .toEqual(stokesFiles.slice(0, index + 1).sort());
    }
}

async function stokesDropdown(dialog: Locator, filename: string) {
    const row = dialog
        .locator('[data-testid^="stokes-table-filename-"]')
        .filter({ hasText: filename });
    await expect(row).toHaveCount(1);
    const index = (await row.getAttribute('data-testid'))!.split('-').at(-1);
    return dialog.getByTestId(`stokes-table-dropdown-${index}`);
}

async function stokesPlotState(page: Page) {
    return page.evaluate(() => {
        const app = (window as any).app;
        const frame = app.activeFrame;
        const regionId = frame?.regionSet.focusedRegion?.regionId;
        const profiles = app.spectralProfiles
            .get(frame?.frameInfo.fileId)
            ?.get(regionId);
        const profileValues = (coordinate: string) => {
            const profile = Array.from(
                profiles?.profiles.get(coordinate)?.values() ?? [],
            )[0] as any;
            return Array.from(profile?.values ?? []) as number[];
        };
        const intensity = profileValues('Iz');
        const q = profileValues('Qz');
        const u = profileValues('Uz');
        return {
            qOverI: q.map((value, index) => (value / intensity[index]) * 100),
            uOverI: u.map((value, index) => (value / intensity[index]) * 100),
        };
    });
}

async function stokesPlotColorCounts(page: Page) {
    return page.evaluate(() =>
        Array.from(
            document.querySelectorAll<HTMLCanvasElement>(
                '.stokes-widget canvas[role="img"]',
            ),
        ).map((canvas: HTMLCanvasElement) => {
            const pixels = canvas
                .getContext('2d')!
                .getImageData(0, 0, canvas.width, canvas.height).data;
            let count = 0;
            for (let index = 0; index < pixels.length; index += 4) {
                const red = pixels[index];
                const green = pixels[index + 1];
                const blue = pixels[index + 2];
                if (
                    Math.max(red, green, blue) - Math.min(red, green, blue) >
                    40
                )
                    count++;
            }
            return count;
        }),
    );
}

test.describe('Stokes Analysis exports', () => {
    const executablePath = process.env.CARTA_TEST_ELECTRON;
    if (executablePath) {
        test.use({
            page: async ({}, use, info) => {
                const home = info.outputPath('electron');
                const app = await _electron.launch({
                    executablePath,
                    args: [
                        '--use-angle=swiftshader',
                        '--enable-unsafe-swiftshader',
                        `--user-data-dir=${home}`,
                        path.join(__dirname, 'helpers/electron.cjs'),
                    ],
                    env: { ...process.env, HOME: home } as Record<
                        string,
                        string
                    >,
                    timeout: 15000,
                });
                try {
                    const page = await app.firstWindow();
                    await use(page);
                } finally {
                    await app.evaluate(({ BrowserWindow }) => {
                        for (const window of BrowserWindow.getAllWindows())
                            window.destroy();
                    });
                    await app.close();
                }
            },
        });
    }
    for (const [plotName, selector, pngName, tsvNames] of [
        [
            'quLine',
            '.profile-plot-qu',
            'quLine',
            ['fractional-Q-profile', 'fractional-U-profile'],
        ],
        [
            'piLine',
            '.profile-plot-pi',
            'fractional-PI-profile',
            ['fractional-PI-profile'],
        ],
        [
            'paLine',
            '.profile-plot-pa',
            'fractional-PA-profile',
            ['fractional-PA-profile'],
        ],
        [
            'quScatter',
            '.profile-plot-qvsu',
            'fractional-QU-scatter',
            ['fractional-QU-scatter'],
        ],
    ] as const) {
        test(`${plotName} PNG and TSV exports use complete filenames`, async ({
            page,
            baseURL,
        }, testInfo) => {
            test.setTimeout(60_000);
            page.setDefaultTimeout(10_000);
            const carta = new PlaywrightDevPage(page);
            await carta.goto(undefined, {}, baseURL);
            await carta.setTestPreferences();
            await carta.loadImage(
                'stokes-varying.fits',
                false,
                executablePath ? 20000 : undefined,
            );
            await carta.selectMenuItem('Widgets', 'Stokes Analysis Widget');
            const widget = page.getByTestId('stokes-0-content');
            await widget
                .getByTestId('image-dropdown')
                .selectOption({ index: 0 });
            const regionId = await page.evaluate(async () => {
                const frame = (window as any).app.activeFrame;
                const region = await frame.regionSet.addRegionAsync(0, [
                    { x: 8, y: 8 },
                ]);
                frame.regionSet.setFocusedRegion(region);
                return region.regionId;
            });
            await widget
                .getByTestId('region-dropdown')
                .selectOption(String(regionId));
            await widget
                .locator('.stokes-analysis-toolbar input[type="checkbox"]')
                .check({ force: true });
            await expect
                .poll(() => stokesPlotState(page))
                .toEqual({
                    qOverI: [200, 225, 250, 275, 300],
                    uOverI: [300, 275, 250, 225, 200],
                });
            await expect
                .poll(
                    async () =>
                        (await stokesPlotColorCounts(page)).filter(
                            (count) => count > 0,
                        ).length,
                )
                .toBe(4);
            const plot = widget.locator(selector);
            for (const [extension, icon] of [
                ['png', 'floppy-disk'],
                ['tsv', 'th'],
            ] as const) {
                await test.step(`Export ${extension.toUpperCase()}`, async () => {
                    await plot.hover();
                    const toolbar = plot.locator('.profiler-toolbar');
                    await expect(toolbar).toHaveCSS('opacity', '1');
                    const downloads: Pick<
                        Download,
                        'suggestedFilename' | 'saveAs'
                    >[] = [];
                    const collect = (download: Download) =>
                        downloads.push(download);
                    if (!executablePath) page.on('download', collect);
                    const names: readonly string[] =
                        extension === 'png' ? [pngName] : tsvNames;
                    try {
                        await toolbar
                            .locator('a')
                            .filter({
                                has: page.locator(`[data-icon="${icon}"]`),
                            })
                            .click();
                        if (executablePath) {
                            const folder = testInfo.outputPath('electron');
                            const files = async () =>
                                (await readdir(folder)).filter((name) =>
                                    name.endsWith('.' + extension),
                                );
                            await expect
                                .poll(async () => (await files()).length)
                                .toBe(names.length);
                            for (const name of await files())
                                downloads.push({
                                    suggestedFilename: () => name,
                                    saveAs: (target) =>
                                        copyFile(
                                            path.join(folder, name),
                                            target,
                                        ),
                                });
                        }
                        await expect
                            .poll(() => downloads.length)
                            .toBe(names.length);
                        const contents: string[] = [];
                        for (const [index, download] of downloads.entries()) {
                            const match = download
                                .suggestedFilename()
                                .match(
                                    new RegExp(
                                        `^stokes-varying\\.fits-(${names.join('|')})-\\d{4}(?:-\\d{2}){5}\\.${extension}$`,
                                    ),
                                );
                            expect(
                                match,
                                download.suggestedFilename(),
                            ).not.toBeNull();
                            contents.push(match![1]);
                            const output = testInfo.outputPath(
                                `${plotName}-${index}.${extension}`,
                            );
                            await download.saveAs(output);
                            const data = await readFile(output);
                            if (extension === 'png') {
                                expect(data.subarray(0, 8)).toEqual(
                                    Buffer.from([
                                        137, 80, 78, 71, 13, 10, 26, 10,
                                    ]),
                                );
                            } else {
                                const rows = data
                                    .toString('utf8')
                                    .trim()
                                    .split('\n')
                                    .filter((line) => !line.startsWith('#'));
                                expect(rows).toHaveLength(5);
                                if (plotName === 'quLine') {
                                    const series = rows.map((line) =>
                                        Number(line.split('\t')[1]),
                                    );

                                    // Q/I rises and U/I falls by 25 percentage points per channel.
                                    expect(series).toEqual(
                                        match![1] === 'fractional-Q-profile'
                                            ? [200, 225, 250, 275, 300]
                                            : [300, 275, 250, 225, 200],
                                    );
                                }
                                expect(
                                    rows.every((line) =>
                                        line
                                            .split('\t')
                                            .slice(0, 2)
                                            .every((value) =>
                                                Number.isFinite(Number(value)),
                                            ),
                                    ),
                                ).toBe(true);
                            }
                        }
                        expect(contents.sort()).toEqual([...names].sort());
                    } finally {
                        page.off('download', collect);
                    }
                    await plot.screenshot({
                        path: testInfo.outputPath(
                            `${plotName}-${extension}-rendered.png`,
                        ),
                    });
                    await page.getByTestId('viewer-div').screenshot({
                        path: testInfo.outputPath(
                            `${plotName}-${extension}-viewer.png`,
                        ),
                    });
                });
            }
        });
    }
});

test.describe('Stokes Hypercube', () => {
    test('Merges IQUV inputs and renders every Stokes plane', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        const outputCanvas = page.locator('#raster-canvas').first();

        await carta.goto();
        await selectStokesFiles(page);
        await page.getByRole('button', { name: 'Load as hypercube' }).click();

        const dialog = page.getByTestId('stokes-dialog');
        await expect(dialog).toBeVisible();
        for (const [index, polarization] of [
            'Stokes I',
            'Stokes Q',
            'Stokes U',
            'Stokes V',
        ].entries()) {
            await expect(
                await stokesDropdown(dialog, stokesFiles[index]),
            ).toHaveText(polarization);
        }

        // Duplicate assignments clear the prior row and prevent loading.
        const intensity = await stokesDropdown(dialog, stokesFiles[0]);
        const q = await stokesDropdown(dialog, stokesFiles[1]);
        await intensity.click();
        await page.getByRole('menuitem', { name: 'Stokes Q' }).last().click();
        await expect(q).toHaveText('None');
        await expect(
            dialog.getByTestId('load-hypercube-button'),
        ).toBeDisabled();
        await expect
            .poll(() => page.evaluate(() => (window as any).app.frames.length))
            .toBe(0);
        await intensity.click();
        await page.getByRole('menuitem', { name: 'Stokes I' }).last().click();
        await q.click();
        await page.getByRole('menuitem', { name: 'Stokes Q' }).last().click();
        await expect(dialog.getByTestId('load-hypercube-button')).toBeEnabled();

        await dialog.getByTestId('load-hypercube-button').click();
        await expect(dialog).toBeHidden();
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const frame = (window as any).app.activeFrame;
                    return frame?.polarizationInfo?.join(',');
                }),
            )
            .toBe(
                'Stokes I,Stokes Q,Stokes U,Stokes V,Ptotal,Plinear,PFtotal,PFlinear,Pangle',
            );

        await page
            .getByTestId('animator-0-header-title')
            .getByText('Animator')
            .click();
        const polarizationSlider = page
            .getByTestId('animator-polarization-slider')
            .getByRole('slider');
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.activeFrame
                            .requiredPolarizationInfo,
                ),
            )
            .toBe('Stokes I');
        await expect(outputCanvas).toBeVisible();
        const planes = [
            'Stokes I',
            'Stokes Q',
            'Stokes U',
            'Stokes V',
            'Ptotal',
            'Plinear',
            'PFtotal',
            'PFlinear',
            'Pangle',
        ];
        for (const [index, polarization] of planes.entries()) {
            if (index) await polarizationSlider.press('ArrowRight');
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            (window as any).app.activeFrame
                                .requiredPolarizationInfo,
                    ),
                )
                .toBe(polarization);
            await page.evaluate(() => (window as any).app.waitForImageData());
            await page.mouse.move(0, 0);
            await expect(outputCanvas).toHaveScreenshot(
                `stokes-plane-${polarization.replaceAll(' ', '-')}.png`,
            );
        }
    });

    test('Exercises every Stokes Analysis widget control', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);

        await carta.goto();
        await carta.loadImage('stokes-varying.fits');
        await carta.selectMenuItem('Widgets', 'Stokes Analysis Widget');

        const widget = page.getByTestId('stokes-0-content');
        await expect(widget).toBeVisible();
        await widget.getByTestId('image-dropdown').selectOption({ index: 0 });
        const regionId = await page.evaluate(async () => {
            const frame = (window as any).app.activeFrame;
            const region = await frame.regionSet.addRegionAsync(0, [
                { x: 8, y: 8 },
            ]);
            frame.regionSet.setFocusedRegion(region);
            return region.regionId;
        });
        await widget
            .getByTestId('region-dropdown')
            .selectOption(String(regionId));
        const fractionalPolarization = widget.locator(
            '.stokes-analysis-toolbar input[type="checkbox"]',
        );
        await fractionalPolarization.check({ force: true });
        await expect(fractionalPolarization).toBeChecked();
        await expect
            .poll(() => stokesPlotState(page))
            .toEqual({
                qOverI: [200, 225, 250, 275, 300],
                uOverI: [300, 275, 250, 225, 200],
            });
        const plots = widget.locator('.stokes-widget canvas[role="img"]');
        await expect(plots).toHaveCount(4);
        await expect
            .poll(async () => {
                const colorfulPixels = await stokesPlotColorCounts(page);
                return colorfulPixels.every((count) => count > 0);
            })
            .toBe(true);
        await expect
            .poll(() => widget.locator('.profiler-info').innerText())
            .toContain('Q/I: 2.00e+2, U/I: 3.00e+2, PI/I: 3.61e+2, PA: 28.15');
        await expect(widget.locator('.stokes-widget')).toHaveScreenshot(
            'stokes-fractional-plots.png',
        );
        await fractionalPolarization.uncheck({ force: true });
        await expect(fractionalPolarization).not.toBeChecked();
        await expect(widget.locator('.stokes-widget')).toHaveScreenshot(
            'stokes-absolute-plots.png',
        );
        await fractionalPolarization.check({ force: true });
        await expect(widget.locator('.stokes-widget')).toHaveScreenshot(
            'stokes-fractional-plots.png',
        );

        await page.getByTestId('stokes-0-header-settings-button').click();
        const settings = page.getByTestId(
            'stokes-0-floating-settings-0-content',
        );
        const settingsCloseButton = page.locator(
            '[data-testid^="stokes-0-floating-settings-"][data-testid$="-header-close-button"]',
        );
        await expect(settings).toBeVisible();

        // Conversion settings.
        await settings
            .getByTestId('spectral-profiler-coordinate-dropdown')
            .selectOption('Channel');
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.activeFrame.spectralCoordinate,
                ),
            )
            .toBe('Channel');
        await settingsCloseButton.click();
        await expect(widget.locator('.stokes-widget')).toHaveScreenshot(
            'stokes-channel-plots.png',
        );
        await page.getByTestId('stokes-0-header-settings-button').click();
        await expect(settings).toBeVisible();

        // Line plot styling: both color selectors, line width, point size, and styles.
        await settings.getByRole('tab', { name: 'Line Plot Styling' }).click();
        const linePanel = settings.locator('.line-settings-panel');
        const lineColors = linePanel.locator('button.colorselect');
        await expect(lineColors).toHaveCount(2);
        for (const [index, color] of [
            lineColors.nth(0),
            lineColors.nth(1),
        ].entries()) {
            await color.click();
            await page
                .locator('.bp6-popover.colorselect:visible')
                .getByRole('menuitem')
                .nth(index + 1)
                .click();
        }
        await linePanel
            .getByTestId('profiler-settings-line-width-input')
            .fill('2');
        await linePanel
            .locator('.plot-type-selector .bp6-button')
            .nth(0)
            .click();
        await linePanel
            .locator('.plot-type-selector .bp6-button')
            .nth(1)
            .click();
        await linePanel
            .locator('.plot-type-selector .bp6-button')
            .nth(2)
            .click();
        await linePanel.getByPlaceholder('Point size').fill('3');

        // Scatter plot styling: colormap, inversion, symbols, transparency, and axes.
        await settings
            .getByRole('tab', { name: 'Scatter Plot Styling' })
            .click();
        const scatterPanel = settings.locator('.scatter-settings-panel');
        await scatterPanel.getByTestId('colormap-dropdown').click();
        await page
            .locator('.colormap-select-popover')
            .getByRole('menuitem')
            .filter({ has: page.locator('.colormap-block') })
            .nth(1)
            .click();
        await scatterPanel
            .getByTestId('scatter-plot-invert-colormap-toggle')
            .check({ force: true });
        await scatterPanel.getByPlaceholder('Symbol size').fill('4');
        await scatterPanel.getByPlaceholder('Transparency').fill('0.5');
        await scatterPanel
            .locator('.bp6-form-group')
            .filter({ hasText: 'Equal axes' })
            .locator('input')
            .uncheck({ force: true });
        await scatterPanel
            .locator('.bp6-form-group')
            .filter({ hasText: 'Reference axes' })
            .locator('input')
            .uncheck({ force: true });
        await settingsCloseButton.click();
        await expect(widget.locator('.stokes-widget')).toHaveScreenshot(
            'stokes-styled-plots.png',
        );
        await widget
            .locator('.stokes-analysis-toolbar .profile-buttons a')
            .click();
        await expect(settings).toBeVisible();
        await expect(
            settings.getByRole('tab', { name: 'Smoothing' }),
        ).toHaveAttribute('aria-selected', 'true');

        // Every smoothing method exposed by this widget and its method-specific inputs.
        const smoothing = settings.locator('.smoothing-settings-panel');
        const captureSmoothing = async (name: string) => {
            await settingsCloseButton.click();
            await expect(widget.locator('.stokes-widget')).toHaveScreenshot(
                `stokes-${name}-plots.png`,
            );
            await page.getByTestId('stokes-0-header-settings-button').click();
            await settings.getByRole('tab', { name: 'Smoothing' }).click();
        };
        const smoothingMethod = smoothing.getByTestId(
            'smoothing-settings-method-dropdown',
        );
        await smoothingMethod.selectOption('Boxcar');
        await smoothing
            .getByTestId('smoothing-settings-overlay-toggle')
            .check({ force: true });
        await smoothing
            .getByTestId('smoothing-settings-kernel-input')
            .fill('3');
        await captureSmoothing('boxcar-overlay');
        await smoothing
            .getByTestId('smoothing-settings-overlay-toggle')
            .uncheck({ force: true });
        await captureSmoothing('boxcar-only');
        await smoothing
            .getByTestId('smoothing-settings-overlay-toggle')
            .check({ force: true });
        await smoothingMethod.selectOption('Gaussian');
        await smoothing.getByTestId('smoothing-settings-sigma-input').fill('2');
        await captureSmoothing('gaussian');
        await smoothingMethod.selectOption('Hanning');
        await smoothing
            .getByTestId('smoothing-settings-kernel-input')
            .fill('5');
        await captureSmoothing('hanning');
        await smoothingMethod.selectOption('Binning');
        await smoothing
            .getByTestId('smoothing-settings-binning-width-input')
            .fill('3');
        await captureSmoothing('binning');
        await smoothingMethod.selectOption('Savitzky-Golay');
        await smoothing
            .getByTestId('smoothing-settings-kernel-input')
            .fill('5');
        await smoothing
            .getByTestId('smoothing-settings-fitting-order-input')
            .fill('2');
        await captureSmoothing('savitzky-golay');
        await smoothingMethod.selectOption('None');
        await settingsCloseButton.click();
        await expect(widget.locator('.stokes-widget')).toHaveScreenshot(
            'stokes-styled-plots.png',
        );

        await expect
            .poll(() =>
                page.evaluate(() => {
                    const store = Array.from(
                        (
                            window as any
                        ).app.widgetsStore.stokesAnalysisWidgets.values(),
                    )[0] as any;
                    return {
                        fractional: store.isFractionalPolVisible,
                        lineWidth: store.lineWidth,
                        pointSize: store.linePlotPointSize,
                        plotType: store.plotType,
                        primaryColor: store.primaryLineColor,
                        secondaryColor: store.secondaryLineColor,
                        colorMap: store.colorMap,
                        inverted: store.isInvertedColorMap,
                        symbolSize: store.scatterPlotPointSize,
                        transparency: store.pointTransparency,
                        equalAxes: store.areAxesEqual,
                        referenceAxes: store.shouldShowReferenceAxes,
                        smoothing: store.smoothingStore.type,
                        boxcar: store.smoothingStore.boxcarSize,
                        gaussian: store.smoothingStore.gaussianSigma,
                        hanning: store.smoothingStore.hanningSize,
                        binning: store.smoothingStore.binWidth,
                        savitzkyKernel: store.smoothingStore.savitzkyGolaySize,
                        savitzkyOrder: store.smoothingStore.savitzkyGolayOrder,
                    };
                }),
            )
            .toEqual({
                fractional: true,
                lineWidth: 2,
                pointSize: 3,
                plotType: 'Points',
                primaryColor: 'auto-orange',
                secondaryColor: 'auto-green',
                colorMap: 'Blues',
                inverted: true,
                symbolSize: 4,
                transparency: 0.5,
                equalAxes: false,
                referenceAxes: false,
                smoothing: 'None',
                boxcar: 3,
                gaussian: 2,
                hanning: 5,
                binning: 3,
                savitzkyKernel: 5,
                savitzkyOrder: 2,
            });
    });

    test('Keeps fractional polarization unavailable without Q and U', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('stokes-varying.fits');
        await carta.loadImage('stokes.I.fits', true);
        await carta.selectMenuItem('Widgets', 'Stokes Analysis Widget');

        const widget = page.getByTestId('stokes-0-content');
        const images = widget.getByTestId('image-dropdown');
        const fractionalPolarization = widget.locator(
            '.stokes-analysis-toolbar input[type="checkbox"]',
        );
        await expect(images.locator('option')).toHaveCount(3);
        await images.selectOption({ label: '0: stokes-varying.fits' });
        const regionId = await page.evaluate(async () => {
            const frame = (window as any).app.frames[0];
            const region = await frame.regionSet.addRegionAsync(0, [
                { x: 8, y: 8 },
            ]);
            frame.regionSet.setFocusedRegion(region);
            return region.regionId;
        });
        await widget
            .getByTestId('region-dropdown')
            .selectOption(String(regionId));
        await fractionalPolarization.check({ force: true });
        await expect(widget.locator('.profiler-info')).toContainText(
            'Q/I: 2.00e+2',
        );

        await images.selectOption({ label: '1: stokes.I.fits' });
        await expect(fractionalPolarization).toBeDisabled();
        await expect(fractionalPolarization).not.toBeChecked();
        await expect(widget.locator('.profiler-info')).not.toContainText('Q:');
        await expect(widget.locator('.stokes-widget')).toHaveScreenshot(
            'stokes-unavailable-plots.png',
        );
        await expect(page.locator('#raster-canvas').first()).toBeVisible();

        await images.selectOption({ label: '0: stokes-varying.fits' });
        await widget
            .getByTestId('region-dropdown')
            .selectOption(String(regionId));
        await expect(fractionalPolarization).toBeEnabled();
        await fractionalPolarization.check({ force: true });
        await expect(widget.locator('.stokes-widget')).toHaveScreenshot(
            'stokes-recovered-plots.png',
        );
    });
});

// Inspect the data passed to the rendered scatter, including its actual canvas RGB.
async function smoothedScatter(page: Page) {
    return page
        .locator('.profile-plot-qvsu canvas[role="img"]')
        .evaluate((canvas: HTMLCanvasElement) => {
            let fiber = (canvas as any)[
                Object.keys(canvas).find((key) =>
                    key.startsWith('__reactFiber$'),
                )!
            ];
            while (fiber && !fiber.stateNode?.props?.dataBackgroundColor)
                fiber = fiber.return;
            const props = fiber?.stateNode?.props;
            if (!props) return null;
            const pixels = canvas
                .getContext('2d')!
                .getImageData(0, 0, canvas.width, canvas.height).data;
            const colors = props.dataBackgroundColor as string[];
            const rgbCounts = colors.map((color) => {
                const rgb = color
                    .match(/[\d.]+/g)!
                    .slice(0, 3)
                    .map(Number);
                let count = 0;
                for (let i = 0; i < pixels.length; i += 4) {
                    if (
                        pixels[i] === rgb[0] &&
                        pixels[i + 1] === rgb[1] &&
                        pixels[i + 2] === rgb[2] &&
                        pixels[i + 3]
                    )
                        count++;
                }
                return count;
            });
            return {
                data: props.data,
                colors,
                rgbCounts,
                indicator: props.indicatorInteractionChannel,
                nearest: props.cursorNearestPoint,
            };
        });
}

test.describe('Stokes smoothing channel colors', () => {
    for (const method of ['Boxcar', 'Binning']) {
        test(`${method} preserves scatter colors and source channel mapping`, async ({
            page,
        }, testInfo) => {
            test.setTimeout(90_000);
            page.setDefaultTimeout(10_000);
            const carta = new PlaywrightDevPage(page);
            await carta.goto();
            await carta.setTestPreferences();
            await carta.loadImage('stokes-varying.fits');
            await carta.selectMenuItem('Widgets', 'Stokes Analysis Widget');
            const widget = page.getByTestId('stokes-0-content');
            await widget
                .getByTestId('image-dropdown')
                .selectOption({ index: 0 });
            const regionId = await page.evaluate(async () => {
                const frame = (window as any).app.activeFrame;
                const region = await frame.regionSet.addRegionAsync(0, [
                    { x: 8, y: 8 },
                ]);
                frame.regionSet.setFocusedRegion(region);
                return region.regionId;
            });
            await widget
                .getByTestId('region-dropdown')
                .selectOption(String(regionId));
            await widget
                .locator('.stokes-analysis-toolbar input[type="checkbox"]')
                .check({ force: true });
            await expect
                .poll(() => stokesPlotState(page))
                .toEqual({
                    qOverI: [200, 225, 250, 275, 300],
                    uOverI: [300, 275, 250, 225, 200],
                });
            await widget
                .locator('.stokes-analysis-toolbar input[type="checkbox"]')
                .uncheck({ force: true });
            await page.getByTestId('stokes-0-header-settings-button').click();
            const settings = page.getByTestId(
                'stokes-0-floating-settings-0-content',
            );
            await settings
                .getByTestId('spectral-profiler-coordinate-dropdown')
                .selectOption('Channel');
            await settings
                .getByRole('tab', { name: 'Scatter Plot Styling' })
                .click();
            await settings.getByPlaceholder('Symbol size').fill('6');
            await settings.getByRole('tab', { name: 'Smoothing' }).click();
            await settings
                .getByTestId('smoothing-settings-method-dropdown')
                .selectOption(method);
            await settings
                .getByTestId(
                    method === 'Binning'
                        ? 'smoothing-settings-binning-width-input'
                        : 'smoothing-settings-kernel-input',
                )
                .fill(method === 'Binning' ? '2' : '3');
            await settings
                .getByTestId('smoothing-settings-overlay-toggle')
                .uncheck({ force: true });
            await page
                .locator(
                    '[data-testid^="stokes-0-floating-settings-"][data-testid$="-header-close-button"]',
                )
                .click();
            await expect
                .poll(async () =>
                    (await smoothedScatter(page))?.data.map(
                        (point: any) => point.z,
                    ),
                )
                .toEqual(
                    method === 'Binning' ? [0.5, 2.5, 4] : [0, 1, 2, 3, 4],
                );
            const state = (await smoothedScatter(page))!;
            if (method === 'Binning') {
                expect(
                    state.data.map((point: any) => [point.x, point.y]),
                ).toEqual([
                    [4.875, 6.375],
                    [24, 21],
                    [72, 48],
                ]);
            } else {
                expect(state.data[2].x).toBeCloseTo(18.25, 5);
                expect(state.data[2].y).toBeCloseTo(16.75, 5);
            }
            const endpoints = await page.evaluate(() => {
                const store = Array.from(
                    (
                        window as any
                    ).app.widgetsStore.stokesAnalysisWidgets.values(),
                )[0] as any;
                const { color, size } = store.colorPixel;
                return [size - 1, 0].map(
                    (index) =>
                        `rgba(${color[index * 4]}, ${color[index * 4 + 1]}, ${color[index * 4 + 2]}, 1)`,
                );
            });
            expect([state.colors[0], state.colors.at(-1)]).toEqual(endpoints);
            await expect
                .poll(async () =>
                    (await smoothedScatter(page))?.rgbCounts.every(
                        (count, index) =>
                            !Number.isFinite(state.data[index].x) || count > 0,
                    ),
                )
                .toBe(true);

            // A source channel within a bin must highlight that bin, not the first point.
            await page
                .getByTestId('animator-0-header-title')
                .getByText('Animator')
                .click();
            const channel = page
                .getByTestId('animator-slider')
                .getByRole('slider');
            for (
                let index = 1;
                index <= (method === 'Binning' ? 4 : 3);
                index++
            ) {
                await channel.press('ArrowRight');
                await expect
                    .poll(() =>
                        page.evaluate(
                            () => (window as any).app.activeFrame.channel,
                        ),
                    )
                    .toBe(index);
                const expected =
                    method === 'Binning'
                        ? state.data[Math.floor(index / 2)]
                        : state.data[index];
                await expect
                    .poll(
                        async () =>
                            (await smoothedScatter(page))?.indicator
                                ?.currentChannel,
                    )
                    .toEqual(expected);
            }
            // Hovering a line profile must identify the same source bin in Q/U.
            for (const channelValue of [1, 3]) {
                const position = await widget
                    .locator('.profile-plot-qu canvas[role="img"]')
                    .evaluate((canvas: HTMLCanvasElement, channelValue) => {
                        let fiber = (canvas as any)[
                            Object.keys(canvas).find((key) =>
                                key.startsWith('__reactFiber$'),
                            )!
                        ];
                        while (fiber && !fiber.stateNode?.chartArea)
                            fiber = fiber.return;
                        const { chartArea, props } = fiber.stateNode;
                        const rect = canvas.getBoundingClientRect();
                        return {
                            x:
                                rect.left +
                                chartArea.left +
                                ((channelValue - props.xMin) /
                                    (props.xMax - props.xMin)) *
                                    (chartArea.right - chartArea.left),
                            y:
                                rect.top +
                                (chartArea.top + chartArea.bottom) / 2,
                        };
                    }, channelValue);
                await page.mouse.move(position.x, position.y);
                const expected =
                    state.data[
                        method === 'Binning'
                            ? Math.floor(channelValue / 2)
                            : channelValue
                    ];
                await expect
                    .poll(
                        async () =>
                            (await smoothedScatter(page))?.indicator
                                ?.hoveredChannel,
                    )
                    .toEqual(expected);
            }
            await page.mouse.move(0, 0);
            await expect(widget.locator('.stokes-widget')).toHaveScreenshot(
                `stokes-${method.toLowerCase()}-channel-colors.png`,
            );
            await page.getByTestId('viewer-div').screenshot({
                path: testInfo.outputPath('smoothed-stokes-viewer.png'),
            });
        });
    }
});

async function openFractionalGaps(page: Page) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('stokes-gaps.fits');
    await carta.selectMenuItem('Widgets', 'Stokes Analysis Widget');
    const widget = page.getByTestId('stokes-0-content');
    const id = await page.evaluate(async () => {
        const f = (window as any).app.activeFrame;
        const r = await f.regionSet.addRegionAsync(0, [{ x: 8, y: 8 }]);
        f.regionSet.setFocusedRegion(r);
        return r.regionId;
    });
    await widget.getByTestId('region-dropdown').selectOption(String(id));
    await page.getByTestId('stokes-0-header-settings-button').click();
    await page
        .getByTestId('stokes-0-floating-settings-0-content')
        .getByTestId('spectral-profiler-coordinate-dropdown')
        .selectOption('Channel');
    await carta.closeWidget('stokes-0-floating-settings');
    const fractional = widget.locator(
        '.stokes-analysis-toolbar input[type="checkbox"]',
    );
    const points = async () =>
        (await smoothedScatter(page))?.data.map((p: any) => [p.z, p.x, p.y]);
    const absolute = [
        [0, 3, 4.5],
        [1, 6.75, 8.25],
        [2, 15, 15],
        [3, 33, 27],
        [4, 72, 48],
    ];
    await expect.poll(points).toEqual(absolute);
    await fractional.check({ force: true });
    await expect.poll(async () => (await points())?.[0]).toEqual([0, 200, 300]);
    const result = await points();

    return { widget, fractional, points, absolute, result };
}

test('Fractional scatter leaves gaps for zero and blank intensity', async ({
    page,
}) => {
    const { result } = await openFractionalGaps(page);
    expect(result.filter(([z]: number[]) => z !== 1)).toEqual([
        [0, 200, 300],
        [2, 250, 250],
        [3, NaN, NaN],
        [4, 300, 200],
    ]);
    expect(result).toHaveLength(5);
    // Remove this guard and marker when zero I produces the same gap as blank I.
    const gap = [1, NaN, NaN];
    if (!result[1].slice(1).every(Number.isNaN)) {
        expect(result[1]).toEqual([1, Infinity, Infinity]);
    }
    test.fail(true, 'Fractional Q and U divide by zero at channel 1');
    expect(result[1]).toEqual(gap);
});

test('Fractional scatter retains channel indices across zero and blank intensity', async ({
    page,
}, info) => {
    const { widget, fractional, points, absolute, result } =
        await openFractionalGaps(page);
    expect(result.map(([z]: number[]) => z)).toEqual([0, 1, 2, 3, 4]);
    expect(result[2]).toEqual([2, 250, 250]);
    expect(result[3]).toEqual([3, NaN, NaN]);
    expect(result[4]).toEqual([4, 300, 200]);
    await info.attach('fractional-gaps.png', {
        body: await widget.screenshot(),
        contentType: 'image/png',
    });
    const pos = await widget
        .locator('.profile-plot-qvsu canvas[role="img"]')
        .evaluate((c) => {
            let f = (c as any)[
                Object.keys(c).find((k) => k.startsWith('__reactFiber$'))!
            ];
            while (f && !f.stateNode?.chartArea) f = f.return;
            const { chartArea: a, props: p } = f.stateNode;
            const r = c.getBoundingClientRect();
            return [
                r.left +
                    a.left +
                    ((250 - p.xMin) / (p.xMax - p.xMin)) * (a.right - a.left),
                r.top +
                    a.bottom -
                    ((250 - p.yMin) / (p.yMax - p.yMin)) * (a.bottom - a.top),
            ];
        });
    await page.mouse.move(pos[0], pos[1]);
    await expect
        .poll(async () => (await smoothedScatter(page))?.nearest)
        .toEqual({ x: 250, y: 250 });
    await page.mouse.click(pos[0], pos[1]);
    await expect
        .poll(() =>
            page.evaluate(() => (window as any).app.activeFrame.channel),
        )
        .toBe(2);
    await fractional.uncheck({ force: true });
    await expect.poll(points).toEqual(absolute);
});

test('Load as hypercube waits for the information of every file', async ({
    page,
    baseURL,
}) => {
    // Hold the information of stokes.U.fits after the files are selected.
    const FILE_INFO_RESPONSE = 20;
    const held: Array<() => void> = [];
    let hold = false;
    await page.routeWebSocket(
        new RegExp('localhost:' + new URL(baseURL!).port + '/'),
        (ws) => {
            const server = ws.connectToServer();
            server.onMessage((message) => {
                const data = Buffer.from(message);
                if (
                    hold &&
                    data.readUInt16LE(0) === FILE_INFO_RESPONSE &&
                    data.includes('stokes.U.fits')
                )
                    held.push(() => ws.send(message));
                else ws.send(message);
            });
        },
    );
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await selectStokesFiles(page);
    hold = true;
    await page.getByRole('button', { name: 'Load as hypercube' }).click();
    const dialog = page.getByTestId('stokes-dialog');
    for (const name of ['stokes.I.fits', 'stokes.Q.fits', 'stokes.V.fits'])
        await expect(dialog.getByText(name)).toBeVisible();
    await expect.poll(() => held.length).toBe(1);
    const load = dialog.getByTestId('load-hypercube-button');
    await expect(load).toBeDisabled();

    hold = false;
    held.forEach((send) => send());
    await expect(load).toBeEnabled();
    await load.click();
    await expect(dialog).toBeHidden();
    await expect
        .poll(() =>
            page.evaluate(() =>
                (window as any).app.activeFrame?.polarizationInfo
                    ?.slice(0, 4)
                    .join(','),
            ),
        )
        .toBe('Stokes I,Stokes Q,Stokes U,Stokes V');
});
