import { test, expect, type Page } from '../fixtures';
import {
    averageWidthInput,
    axesOrderSelect,
    coordDropdown,
    cubeSizeLabel,
    generateButton,
    fault,
    generatorCloseBtn,
    getFrames,
    imageDropdown,
    keepSwitch,
    previewButton,
    previewCloseBtn,
    previewRegionSelect,
    previewWidget,
    pvCutDropdown,
    pvPanel,
    PlaywrightDevPage,
    pixel,
    rebinXyInput,
    rebinZInput,
    spectralFromInput,
    spectralToInput,
    waitForPaint,
} from '../utilities';
import {
    changeRegionOfHeldRequest,
    recordedPoints,
    type RegionChange,
} from './helpers/heldRequest';
import {
    answerTo,
    decodeMessage,
    eventOf,
    fixedIntField,
    icdError,
    icdEvent,
    outcomeField,
} from './helpers/icd';
import { BackendGate, frontendEvent } from './helpers/workspace';

type Point = {
    x: number;
    y: number;
};

type Region = {
    regionId: number;
    controlPoints: Point[];
    setControlPoints: (points: Point[], shouldSkipUpdate?: boolean) => void;
};

type CartaWindow = Window & {
    app: {
        activeFrame: {
            regionSet: {
                regions: Region[];
                addRegionAsync: (
                    regionType: number,
                    controlPoints: Point[],
                ) => Promise<void>;
            };
        };
        animatorStore: {
            startAnimation: (frame: number) => void;
            stopAnimation: () => void;
        };
    };
};

async function createLineAndOpenGenerator(page: Page) {
    const carta = new PlaywrightDevPage(page);
    await page.getByTestId('line-region-shortcut-button').click();
    await page.locator('.region-stage > .konvajs-content > canvas').click({
        position: { x: 359, y: 242 },
    });
    await carta.selectMenuItem('Widgets', 'PV Generator');
    await pvCutDropdown(page).selectOption({ label: 'Region 1' });
}

async function moveLineCut(page: Page) {
    await page.evaluate(() => {
        const frame = (window as any).app.frames.find(
            (frame: any) =>
                frame.filename === 'HD163296_13CO_2-1_subimage.fits',
        );
        const line = frame?.regionSet.regions.find(
            (region: any) => region.regionType === 1,
        );
        if (!line) throw new Error('PV preview line region was not found');
        line.setControlPoints(
            line.controlPoints.map((point: Point) => ({
                x: point.x,
                y: point.y + 5,
            })),
        );
    });
}

test.beforeEach(async ({ page }) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.setTestPreferences();
    await carta.loadImage('HD163296_13CO_2-1_subimage.fits');
});

test.afterEach(async ({ page }) => {
    await new PlaywrightDevPage(page).resetAllPreferences();
});

test.describe('PV Backend Failures', () => {
    for (const mode of ['reject', 'disconnect'] as const) {
        test(`Recovers after backend ${mode}`, async ({
            page,
            baseURL,
        }, testInfo) => {
            const injected = await fault(page, mode, baseURL!, 'pv');
            const boot = async () => {
                const carta = new PlaywrightDevPage(page);
                await carta.goto();
                await carta.loadImage('cube.fits');
                await page.evaluate(async () => {
                    await (
                        window as unknown as CartaWindow
                    ).app.activeFrame.regionSet.addRegionAsync(1, [
                        { x: 4, y: 8 },
                        { x: 12, y: 8 },
                    ]);
                });
                await carta.selectMenuItem('Widgets', 'PV Generator');
                await pvCutDropdown(page).selectOption({ label: 'Region 1' });
            };
            await boot();
            await generateButton(page).click();
            await expect.poll(injected.requests).toBe(1);
            expect(await getFrames(page)).toHaveLength(1);
            if (mode === 'disconnect') await boot();
            await expect(generateButton(page)).toBeEnabled();
            await generateButton(page).click();
            await expect(
                page.getByTestId('image-view-header-title'),
            ).toContainText('cube_pv.fits', { timeout: 30_000 });
            const pv = (await getFrames(page)).find(
                (frame) => frame.filename === 'cube_pv.fits',
            );
            expect(pv!.height).toBe(5);
            expect(
                await pixel(page, Math.floor(pv!.width / 2), 0, true),
            ).toBeCloseTo(1.5, 3);
            await testInfo.attach(`pv-${mode}-recovered.png`, {
                body: await page.getByTestId('viewer-div').screenshot(),
                contentType: 'image/png',
            });
        });
    }
});

test.describe('PV Line of a Running Calculation', () => {
    for (const change of [
        {
            kind: 'moved',
            controlPoints: [
                { x: 4, y: 2 },
                { x: 12, y: 2 },
            ],
        },
        { kind: 'deleted' },
    ] as RegionChange[])
        test(`Makes the image along the requested line when the line is ${change.kind} during the calculation`, async ({
            page,
        }) => {
            const gate = new BackendGate();
            await gate.install(page);
            const carta = new PlaywrightDevPage(page);
            await carta.goto();
            await carta.loadImage('cube.fits');
            const requested = [
                { x: 4, y: 8 },
                { x: 12, y: 8 },
            ];
            await page.evaluate(
                (points) =>
                    (window as any).app.activeFrame.regionSet.addRegionAsync(
                        1,
                        points,
                    ),
                requested,
            );
            await carta.selectMenuItem('Widgets', 'PV Generator');
            await pvCutDropdown(page).selectOption({ label: 'Region 1' });
            gate.armSent(frontendEvent.pvCalculation);
            await generateButton(page).click();
            await changeRegionOfHeldRequest(page, gate, change);

            await expect(
                page.getByTestId('image-view-header-title'),
            ).toContainText('cube_pv.fits', { timeout: 30_000 });
            // The last channel of cube.fits is 16 (1 + y / 16). At the moved line it is 18.
            expect(await pixel(page, 4, 4, true)).toBeCloseTo(24, 3);
            expect(await recordedPoints(page, 'cube_pv.fits')).toEqual(
                requested,
            );
        });
});

test.describe('PV Generator Controls and Validation', () => {
    test('Initial state filters unsupported regions', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.selectMenuItem('Widgets', 'PV Generator');
        await expect(
            page.getByTestId('pv-generator-0-header-title'),
        ).toBeVisible();

        // Initially no region exists, PV cut should be "None" (value -4 = RegionId.NONE)
        await expect(pvCutDropdown(page)).toHaveValue('-4');
        await expect(generateButton(page)).toBeDisabled();
        await expect(previewButton(page)).toBeDisabled();

        // Create a rectangle region (type 3) and point region (type 0)
        await page.evaluate(async () => {
            const frame = (window as unknown as CartaWindow).app.activeFrame;
            // 3: RECTANGLE, 0: POINT
            await frame.regionSet.addRegionAsync(3, [
                { x: 150, y: 150 },
                { x: 40, y: 40 },
            ]);
            await frame.regionSet.addRegionAsync(0, [{ x: 200, y: 200 }]);
        });

        // Rectangle and Point regions should NOT be listed in PV cut dropdown
        const options = await pvCutDropdown(page)
            .locator('option')
            .allInnerTexts();
        expect(options).toEqual(['None']);
        await expect(generateButton(page)).toBeDisabled();
        await expect(previewButton(page)).toBeDisabled();
    });

    test('Invalid line geometry disables generation and preview', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        const moveLine = (points: Point[]) =>
            page.evaluate((points) => {
                const regions = (window as unknown as CartaWindow).app
                    .activeFrame.regionSet.regions;
                const line = regions.find((region) => region.regionId === 1);
                if (!line) throw new Error('Line region 1 was not created');
                line.setControlPoints(points, true);
            }, points);

        // Add a valid line region
        await page.evaluate(async () => {
            const frame = (window as unknown as CartaWindow).app.activeFrame;
            await frame.regionSet.addRegionAsync(1, [
                { x: 15, y: 25 },
                { x: 75, y: 65 },
            ]);
        });

        await carta.selectMenuItem('Widgets', 'PV Generator');
        await pvCutDropdown(page).selectOption({ label: 'Region 1' });
        await expect(generateButton(page)).toBeEnabled();
        await expect(previewButton(page)).toBeEnabled();

        // Move line region completely outside image bounds
        await moveLine([
            { x: -500, y: -500 },
            { x: -400, y: -400 },
        ]);

        await expect(generateButton(page)).toBeDisabled();
        await expect(previewButton(page)).toBeDisabled();

        // Move line back inside image bounds
        await moveLine([
            { x: 20, y: 20 },
            { x: 60, y: 60 },
        ]);
        await expect(generateButton(page)).toBeEnabled();
        await expect(previewButton(page)).toBeEnabled();

        // Collapse line into a single pixel (same start and end coordinates)
        await moveLine([
            { x: 40, y: 40 },
            { x: 40, y: 40 },
        ]);
        await expect(generateButton(page)).toBeDisabled();
        await expect(previewButton(page)).toBeDisabled();

        // Restore normal line
        await moveLine([
            { x: 15, y: 25 },
            { x: 75, y: 65 },
        ]);
        await expect(generateButton(page)).toBeEnabled();
        await expect(previewButton(page)).toBeEnabled();
        await carta.closeWidget('pv-generator');
        await page.mouse.move(0, 0);
        const viewer = page.getByTestId('viewer-div');
        await expect(viewer.locator('.image-ratio-popup')).toHaveCSS(
            'opacity',
            '0',
        );
        await expect(viewer).toHaveScreenshot(
            'image-viewer-pv-line-geometry.png',
        );
    });

    test('Polyline supports generation but not preview', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);

        // Add a polyline region (type 2: POLYLINE) with 3 vertices
        await page.evaluate(async () => {
            const frame = (window as unknown as CartaWindow).app.activeFrame;
            await frame.regionSet.addRegionAsync(2, [
                { x: 80, y: 80 },
                { x: 150, y: 180 },
                { x: 220, y: 120 },
            ]);
        });

        await carta.selectMenuItem('Widgets', 'PV Generator');

        // Select the Polyline in PV cut dropdown (first non-None option)
        await pvCutDropdown(page).selectOption({ index: 1 });

        // Generate is enabled for Polyline, but Preview is disabled
        await expect(generateButton(page)).toBeEnabled();
        await expect(previewButton(page)).toBeDisabled();
    });

    test('Animation playback disables generation and preview', async ({
        page,
    }) => {
        await createLineAndOpenGenerator(page);
        await expect(generateButton(page)).toBeEnabled();
        await expect(previewButton(page)).toBeEnabled();

        // Start animation playback
        await page.evaluate(() => {
            (window as unknown as CartaWindow).app.animatorStore.startAnimation(
                0,
            );
        });

        await expect(generateButton(page)).toBeDisabled();
        await expect(previewButton(page)).toBeDisabled();

        // Stop animation playback
        await page.evaluate(() => {
            (
                window as unknown as CartaWindow
            ).app.animatorStore.stopAnimation();
        });

        await expect(generateButton(page)).toBeEnabled();
        await expect(previewButton(page)).toBeEnabled();
    });

    test('Spectral coordinate changes range units', async ({ page }) => {
        await createLineAndOpenGenerator(page);

        // Coordinate: Frequency (MHz)
        await coordDropdown(page).selectOption('Frequency (MHz)');
        await expect(pvPanel(page)).toContainText('(MHz)');

        // Coordinate: Radio velocity (km/s)
        await coordDropdown(page).selectOption('Radio velocity (km/s)');
        await expect(pvPanel(page)).toContainText('(km/s)');

        // Coordinate: Vacuum wavelength (um)
        await coordDropdown(page).selectOption('Vacuum wavelength (um)');
        await expect(pvPanel(page)).toContainText('(um)');

        // Coordinate: Channel (unitless -> null)
        await coordDropdown(page).selectOption('Channel');
        await expect(pvPanel(page)).toContainText('Range (null)');
    });

    test('Invalid spectral range disables generation', async ({ page }) => {
        await createLineAndOpenGenerator(page);
        await coordDropdown(page).selectOption('Channel');

        // Initial valid range
        await expect(generateButton(page)).toBeEnabled();
        await expect(previewButton(page)).toBeEnabled();

        // Set invalid range where From == To (e.g. 20 and 20)
        await spectralFromInput(page).fill('20');
        await spectralFromInput(page).press('Enter');
        await spectralToInput(page).fill('20');
        await spectralToInput(page).press('Enter');
        await expect(generateButton(page)).toBeDisabled();
        await expect(previewButton(page)).toBeDisabled();
        expect((await getFrames(page)).some((frame) => frame.isPVImage)).toBe(
            false,
        );

        // Restore valid subset (From = 5, To = 25)
        await spectralFromInput(page).fill('5');
        await spectralFromInput(page).press('Enter');
        await spectralToInput(page).fill('25');
        await spectralToInput(page).press('Enter');
        await expect(generateButton(page)).toBeEnabled();
        await expect(previewButton(page)).toBeEnabled();
    });

    test('Switching data sources restores the selected cut', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);

        // Add line region to frame 0
        await page.getByTestId('line-region-shortcut-button').click();
        await page.locator('.region-stage > .konvajs-content > canvas').click({
            position: { x: 359, y: 242 },
        });

        // Append a second image
        await carta.loadImage('M17_SWex.fits', true);

        await carta.selectMenuItem('Widgets', 'PV Generator');

        // Verify Data source dropdown contains both images
        const dataSources = await imageDropdown(page)
            .locator('option')
            .allInnerTexts();
        expect(
            dataSources.some((t) =>
                t.includes('HD163296_13CO_2-1_subimage.fits'),
            ),
        ).toBe(true);
        expect(dataSources.some((t) => t.includes('M17_SWex.fits'))).toBe(true);

        // Switch to M17_SWex
        await imageDropdown(page).selectOption({ label: '1: M17_SWex.fits' });

        // Region dropdown should reset to "None" (-4) because M17_SWex has no regions yet
        await expect(pvCutDropdown(page)).toHaveValue('-4');
        await expect(generateButton(page)).toBeDisabled();

        // Switch back to HD163296
        await imageDropdown(page).selectOption({
            label: '0: HD163296_13CO_2-1_subimage.fits',
        });
        // Select Region 1
        await pvCutDropdown(page).selectOption({ label: 'Region 1' });
        await expect(generateButton(page)).toBeEnabled();
    });
});

test.describe('PV Image Generation', () => {
    test.beforeEach(async ({ page }) => {
        await createLineAndOpenGenerator(page);
    });

    test('Generate PV images with multiple spectral coordinates', async ({
        page,
    }) => {
        await generateButton(page).click();
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            'HD163296_13CO_2-1_subimage_pv.fits',
            { timeout: 30_000 },
        );

        await expect
            .poll(
                async () =>
                    (await getFrames(page)).find((frame) => frame.isPVImage)
                        ?.filename,
            )
            .toBe('HD163296_13CO_2-1_subimage_pv.fits');

        await coordDropdown(page).selectOption('Frequency (MHz)');
        await expect(pvPanel(page)).toContainText('(MHz)');
        await generateButton(page).click();
        await expect(page.locator('.task-progress-dialog')).toBeHidden({
            timeout: 30_000,
        });
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            'HD163296_13CO_2-1_subimage_pv.fits',
        );
        await generatorCloseBtn(page).click();
        await page.mouse.move(0, 0);
        const viewer = page.getByTestId('viewer-div');
        await expect(viewer.locator('.image-ratio-popup')).toHaveCSS(
            'opacity',
            '0',
        );
        await expect(viewer).toHaveScreenshot(
            'HD163296_13CO_2-1_subimage_pv_MHz.png',
        );
    });

    test('Average width changes the generated PV pixel values', async ({
        page,
    }, testInfo) => {
        await new PlaywrightDevPage(page).loadImage(
            'gaussian-emission-line.fits',
        );
        await new PlaywrightDevPage(page).selectMenuItem(
            'Widgets',
            'PV Generator',
        );
        await imageDropdown(page).selectOption(
            String((await getFrames(page))[0].id),
        );
        await page.evaluate(async () => {
            await (
                window as unknown as CartaWindow
            ).app.activeFrame.regionSet.addRegionAsync(1, [
                { x: 8, y: 4 },
                { x: 8, y: 12 },
            ]);
        });
        await pvCutDropdown(page).selectOption({ label: 'Region 1' });
        await coordDropdown(page).selectOption('Channel');
        // Retain both products so each averaging width is sampled from its
        // own frame, independently of the replacement lifecycle scenario.
        const keep = pvPanel(page)
            .locator('.bp6-form-group')
            .filter({ hasText: 'Keep previous PV image(s)' })
            .getByRole('checkbox');
        if (!(await keep.isChecked())) await keepSwitch(page).click();
        const peak = 1 + 6 * Math.exp(-0.5 * (15 / 3) ** 2);
        const averaged =
            (peak *
                [-2, -1, 0, 1, 2].reduce(
                    (sum, offset) => sum + Math.exp(-0.5 * (offset / 3.2) ** 2),
                    0,
                )) /
            5;
        for (const [width, expected] of [
            [1, peak],
            [5, averaged],
        ] as const) {
            const previousIds = (await getFrames(page)).map(
                (frame) => frame.id,
            );
            await averageWidthInput(page).fill(String(width));
            await averageWidthInput(page).press('Tab');
            await generateButton(page).click();
            await expect
                .poll(async () =>
                    (await getFrames(page)).some(
                        (frame) =>
                            /^gaussian-emission-line_pv\d*\.fits$/.test(
                                frame.filename,
                            ) && !previousIds.includes(frame.id),
                    ),
                )
                .toBe(true);
            await expect(
                page.getByTestId('image-view-header-title'),
            ).toContainText(/gaussian-emission-line_pv\d*\.fits/, {
                timeout: 30_000,
            });
            const frames = await getFrames(page);
            const pv = frames.find(
                (frame) =>
                    /^gaussian-emission-line_pv\d*\.fits$/.test(
                        frame.filename,
                    ) && !previousIds.includes(frame.id),
            );
            expect(pv).toBeDefined();
            await page
                .getByTestId(`image-list-${frames.indexOf(pv!)}-image-name`)
                .click({ force: true });
            expect(pv!.height).toBe(31);
            // Move off the previously sampled coordinate before returning:
            // replacements can initially retain the previous cursor readout.
            await pixel(page, Math.floor(pv!.width / 2), 1, true);
            await expect
                .poll(() => pixel(page, Math.floor(pv!.width / 2), 0, true))
                .toBeCloseTo(expected, 3);
            await testInfo.attach(`pv-average-width-${width}.png`, {
                body: await page.getByTestId('viewer-div').screenshot(),
                contentType: 'image/png',
            });
        }
    });

    test('Generate a PV image from a spectral subset', async ({ page }) => {
        await coordDropdown(page).selectOption('Channel');
        await spectralFromInput(page).fill('10');
        await spectralFromInput(page).press('Enter');
        await spectralToInput(page).fill('30');
        await spectralToInput(page).press('Enter');

        await generateButton(page).click();
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            'HD163296_13CO_2-1_subimage_pv.fits',
            { timeout: 30_000 },
        );

        // 30 - 10 + 1 = 21 channels
        const frames = await getFrames(page);
        const pv = frames.find(
            (f: { filename: string }) =>
                f.filename === 'HD163296_13CO_2-1_subimage_pv.fits',
        );
        expect(pv).toBeTruthy();
        expect(pv?.height).toBe(21);
    });

    test('Transpose PV image axes', async ({ page }) => {
        await coordDropdown(page).selectOption('Channel');
        await axesOrderSelect(page).selectOption(
            'X-axis: Spectral, Y-axis: Spatial',
        );

        await generateButton(page).click();
        await expect(page.getByText('Generating PV')).toBeHidden({
            timeout: 30_000,
        });

        // This fixture's default line yields three spatial samples.
        await expect
            .poll(
                async () => {
                    const frames = await getFrames(page);
                    const pv = frames.find(
                        (f: { filename: string }) =>
                            f.filename === 'HD163296_13CO_2-1_subimage_pv.fits',
                    );
                    return pv ? { width: pv.width, height: pv.height } : null;
                },
                { timeout: 30_000 },
            )
            .toEqual({ width: 110, height: 3 });
    });

    test('Keep or replace previous PV images', async ({ page }) => {
        // First generation without keep
        await generateButton(page).click();
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            'HD163296_13CO_2-1_subimage_pv.fits',
            { timeout: 30_000 },
        );
        let frames = await getFrames(page);
        expect(
            frames.filter((f: { filename: string | string[] }) =>
                f.filename.includes('_pv'),
            ).length,
        ).toBe(1);

        // Enable Keep switch
        await keepSwitch(page).click();
        await coordDropdown(page).selectOption('Frequency (MHz)');
        await generateButton(page).click();
        await expect
            .poll(
                async () => {
                    const f = await getFrames(page);
                    return f.filter((img: { filename: string | string[] }) =>
                        img.filename.includes('_pv'),
                    ).length;
                },
                { timeout: 30_000 },
            )
            .toBe(2);

        // Disable Keep switch
        await keepSwitch(page).click();
        await coordDropdown(page).selectOption('Channel');
        await generateButton(page).click();
        // Should replace rather than add a 3rd
        await expect
            .poll(
                async () => {
                    const f = await getFrames(page);
                    return f.filter((img: { filename: string | string[] }) =>
                        img.filename.includes('_pv'),
                    ).length;
                },
                { timeout: 30_000 },
            )
            .toBeLessThanOrEqual(2);
    });

    test('Generate a PV image from a polyline', async ({ page }) => {
        // Create a polyline region (type 2: POLYLINE) with 3 points
        await page.evaluate(async () => {
            const frame = (window as unknown as CartaWindow).app.activeFrame;
            // 2: POLYLINE
            await frame.regionSet.addRegionAsync(2, [
                { x: 10, y: 10 },
                { x: 70, y: 35 },
                { x: 40, y: 80 },
            ]);
        });

        // Select the Polyline in PV cut dropdown (second non-None option)
        await pvCutDropdown(page).selectOption({ index: 2 });
        await generateButton(page).click();

        await expect(page.getByTestId('image-view-header-title')).toContainText(
            'HD163296_13CO_2-1_subimage_pv.fits',
            { timeout: 30_000 },
        );
        const frames = await getFrames(page);
        const pv = frames.find(
            (f: { filename: string }) =>
                f.filename === 'HD163296_13CO_2-1_subimage_pv.fits',
        );
        expect(pv).toBeTruthy();
        expect(pv?.isPVImage).toBe(true);
    });

    test('Cancel and retry PV generation', async ({ page, baseURL }) => {
        // The first request is held until it is cancelled, so that the dialog stays.
        const injected = await fault(page, 'cancel', baseURL!, 'pv');
        const carta = new PlaywrightDevPage(page);
        await carta.goto();

        // Load large cube Gaussian_array_wide.fits
        await carta.loadImage('Gaussian_array_wide.fits');

        // Add line region explicitly inside bounds
        await page.evaluate(async () => {
            const frame = (window as unknown as CartaWindow).app.activeFrame;
            await frame.regionSet.addRegionAsync(1, [
                { x: 10, y: 40 },
                { x: 70, y: 40 },
            ]);
        });

        await carta.selectMenuItem('Widgets', 'PV Generator');
        await pvCutDropdown(page).selectOption({ index: 1 });

        // Trigger PV generation
        await generateButton(page).click();

        // Progress dialog should appear
        const cancelBtn = page.getByRole('button', { name: 'Cancel' });
        await expect(page.getByText('Generating PV')).toBeVisible({
            timeout: 5000,
        });
        await expect(cancelBtn).toBeVisible();

        // Cancel the PV request
        await cancelBtn.click();
        await expect.poll(injected.cancels).toBe(1);
        await expect(page.getByText('Generating PV')).toBeHidden({
            timeout: 10_000,
        });

        expect(await getFrames(page)).toHaveLength(1);

        // Re-request PV generation
        await generateButton(page).click();
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            'Gaussian_array_wide_pv.fits',
            { timeout: 60_000 },
        );

        const frames = await getFrames(page);
        expect(
            frames.some((f: { filename: string | string[] }) =>
                f.filename.includes('Gaussian_array_wide_pv.fits'),
            ),
        ).toBe(true);
    });

    test('Rest-frame conversion validates input and updates the viewer', async ({
        page,
    }) => {
        test.setTimeout(90_000);
        page.setDefaultTimeout(10_000);
        await generateButton(page).click();
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            'HD163296_13CO_2-1_subimage_pv.fits',
            { timeout: 30_000 },
        );
        await expect(page.locator('.task-progress-dialog')).toBeHidden({
            timeout: 30_000,
        });

        await page.getByTestId('image-view-header-settings-button').click();
        await page
            .locator('.image-view-settings')
            .getByRole('tab', { name: 'Conversion' })
            .click();
        const toggle = page.getByTestId(
            'image-view-settings-rest-frame-toggle',
        );
        await toggle.locator('..').click();
        await expect(toggle).toBeChecked();
        await page
            .getByTestId('image-view-settings-rest-frame-shift-mode-dropdown')
            .selectOption({ label: 'Redshift (z)' });

        const redshift = page.getByTestId(
            'image-view-settings-rest-frame-redshift-input',
        );
        await redshift.fill('-2');
        await redshift.press('Tab');
        await expect(
            page.getByText(/Correction is temporarily using z = 0/),
        ).toBeVisible();
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.activeFrame
                            .effectiveRestFrameRedshift,
                ),
            )
            .toBe(0);

        await redshift.fill('0.1');
        await redshift.press('Tab');
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.activeFrame
                            .effectiveRestFrameRedshift,
                ),
            )
            .toBeCloseTo(0.1, 3);
        await page
            .getByTestId('image-view-settings-rest-frame-shift-mode-dropdown')
            .selectOption({ label: 'Radial velocity (km/s)' });
        await page
            .getByTestId(
                'image-view-settings-rest-frame-velocity-convention-dropdown',
            )
            .selectOption({ label: 'Optical' });
        const velocity = page.getByTestId(
            'image-view-settings-rest-frame-radial-velocity-input',
        );
        await velocity.fill('1000');
        await velocity.press('Tab');
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.activeFrame
                            .effectiveRestFrameRedshift,
                ),
            )
            .toBeGreaterThan(0);
        await new PlaywrightDevPage(page).closeWidget(
            'image-view-floating-settings',
        );
        await new PlaywrightDevPage(page).closeWidget('pv-generator');
        await page.mouse.move(0, 0);
        const viewer = page.getByTestId('viewer-div');
        await expect(viewer.locator('.image-ratio-popup')).toHaveCSS(
            'opacity',
            '0',
        );
        await expect(viewer).toHaveScreenshot('image-viewer-pv-rest-frame.png');
    });

    test('rest-frame velocity conventions, error reset and toggle off', async ({
        page,
    }) => {
        test.setTimeout(90_000);
        page.setDefaultTimeout(10_000);
        const effectiveZ = () =>
            page.evaluate(
                () =>
                    (window as any).app.activeFrame.effectiveRestFrameRedshift,
            );
        await generateButton(page).click();
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            'HD163296_13CO_2-1_subimage_pv.fits',
            { timeout: 30_000 },
        );
        await expect(page.locator('.task-progress-dialog')).toBeHidden({
            timeout: 30_000,
        });

        await page.getByTestId('image-view-header-settings-button').click();
        await page
            .locator('.image-view-settings')
            .getByRole('tab', { name: 'Conversion' })
            .click();
        const toggle = page.getByTestId(
            'image-view-settings-rest-frame-toggle',
        );
        const modeDropdown = page.getByTestId(
            'image-view-settings-rest-frame-shift-mode-dropdown',
        );
        const convention = page.getByTestId(
            'image-view-settings-rest-frame-velocity-convention-dropdown',
        );
        const redshift = page.getByTestId(
            'image-view-settings-rest-frame-redshift-input',
        );
        const velocity = page.getByTestId(
            'image-view-settings-rest-frame-radial-velocity-input',
        );
        const effective = page.getByTestId(
            'image-view-settings-rest-frame-effective-redshift',
        );

        // Disabled by default: no shift controls rendered
        await expect(toggle).not.toBeChecked();
        await expect(modeDropdown).toBeHidden();
        expect(await effectiveZ()).toBe(0);

        await toggle.locator('..').click();
        await expect(toggle).toBeChecked();

        // Invalid redshift shows an error, switching mode clears it
        await modeDropdown.selectOption({ label: 'Redshift (z)' });
        await redshift.fill('-2');
        await redshift.press('Tab');
        const error = page.getByText(/Correction is temporarily using z = 0/);
        await expect(error).toBeVisible();
        await modeDropdown.selectOption({ label: 'Radial velocity (km/s)' });
        await expect(error).toBeHidden();

        // Effective redshift for 1000 km/s differs per convention
        const c = 299792.458;
        const expected: Record<string, number> = {
            Radio: 1000 / (c - 1000),
            Optical: 1000 / c,
            Relativistic: Math.sqrt((1 + 1000 / c) / (1 - 1000 / c)) - 1,
        };
        for (const [label, z] of Object.entries(expected)) {
            await convention.selectOption({ label });
            await velocity.fill('1000');
            await velocity.press('Tab');
            await expect.poll(effectiveZ).toBeCloseTo(z, 5);
            await expect(effective).toContainText(/^0\.003/);
        }

        // Invalid velocity (>= c) is rejected and falls back to z = 0
        await velocity.fill('400000');
        await velocity.press('Tab');
        await expect(error).toBeVisible();
        await expect.poll(effectiveZ).toBe(0);

        // Toggling off removes the correction and hides the controls
        await toggle.locator('..').click();
        await expect(toggle).not.toBeChecked();
        await expect(modeDropdown).toBeHidden();
        await expect.poll(effectiveZ).toBe(0);
    });
});

test.describe('Failed PV Preview', () => {
    /** Answers the preview requests with an error while `isFailing` is set. */
    async function failPreviews(page: Page, baseURL: string) {
        const state = { isFailing: false, failed: 0 };
        await page.routeWebSocket(
            new RegExp(`localhost:${new URL(baseURL).port}/`),
            (ws) => {
                const server = ws.connectToServer();
                ws.onMessage((message) => {
                    const bytes = Buffer.from(message as Buffer);
                    if (
                        !state.isFailing ||
                        eventOf(bytes) !== icdEvent.pvPreviewRequest
                    ) {
                        server.send(message);
                        return;
                    }
                    state.failed++;
                    ws.send(
                        answerTo(
                            bytes,
                            icdEvent.pvPreviewImage,
                            fixedIntField(1, decodeMessage(bytes).int(1)),
                            outcomeField(
                                2,
                                icdError.internal,
                                'Injected preview failure',
                            ),
                        ),
                    );
                });
            },
        );
        return state;
    }

    /** The pixels of the preview, or null when there is none. */
    const previewPixels = (page: Page) =>
        page.evaluate(() => {
            const frame = [
                ...(window as any).app.previewFrames.values(),
            ][0] as any;
            return frame?.previewPVRasterData
                ? (Array.from(frame.previewPVRasterData) as number[])
                : null;
        });

    for (const { action, repeat, message } of [
        {
            action: 'starting it again',
            repeat: async (page: Page) => {
                // The preview covers the button. Bring the generator to the front.
                await page.getByTestId('pv-generator-0-header-title').click();
                await previewButton(page).click();
            },
            message:
                /Could not make the PV preview: .*Injected preview failure/,
        },
        {
            action: 'moving its line',
            repeat: moveLineCut,
            message:
                /Could not update the PV preview: .*Injected preview failure/,
        },
    ])
        test(`Keeps the earlier preview when ${action} fails, and follows the line after that`, async ({
            page,
            baseURL,
        }) => {
            const previews = await failPreviews(page, baseURL!);
            const carta = new PlaywrightDevPage(page);
            await carta.goto();
            await carta.loadImage('HD163296_13CO_2-1_subimage.fits');
            await createLineAndOpenGenerator(page);
            await previewButton(page).click();
            await expect(previewWidget(page)).toBeVisible({ timeout: 30_000 });
            await expect.poll(() => previewPixels(page)).not.toBeNull();
            const earlier = await previewPixels(page);

            previews.isFailing = true;
            await repeat(page);
            await expect(
                page.locator('.bp6-toast').filter({ hasText: message }),
            ).toBeVisible();
            expect(previews.failed).toBeGreaterThan(0);
            await expect(previewWidget(page)).toBeVisible();
            expect(await previewPixels(page)).toEqual(earlier);

            previews.isFailing = false;
            await moveLineCut(page);
            await expect
                .poll(() => previewPixels(page), { timeout: 30_000 })
                .not.toEqual(earlier);
        });
});

test.describe('PV Preview', () => {
    test.beforeEach(async ({ page }) => {
        await createLineAndOpenGenerator(page);
    });

    for (const transposed of [false, true]) {
        test(`Independent axis zoom survives preview updates (transposed=${transposed})`, async ({
            page,
        }) => {
            if (transposed)
                await axesOrderSelect(page).selectOption(
                    'X-axis: Spectral, Y-axis: Spatial',
                );
            await previewButton(page).click();
            const preview = previewWidget(page);
            await expect(preview).toBeVisible();
            const state = () =>
                page.evaluate(() => {
                    const frame = Array.from(
                        (window as any).app.previewFrames.values(),
                    )[0] as any;
                    return {
                        axis: frame.zoomAxis,
                        zoom: { ...frame.effectiveZoomLevel },
                    };
                });
            const spectral = transposed ? 'x' : 'y';
            await expect.poll(() => state().then((s) => s.axis)).toBe(spectral);
            const before = await state();
            await preview.hover();
            await preview.getByTestId('zoom-in-button').click();
            const expected = {
                ...before.zoom,
                [spectral]: before.zoom[spectral] * 2,
            };
            await expect
                .poll(() => state().then((s) => s.zoom))
                .toEqual(expected);
            const other = transposed ? 'y' : 'x';
            await preview.getByTestId('pv-zoom-axis-button').click();
            await page.getByTestId(`pv-zoom-axis-${other}`).click();
            await preview.getByTestId('zoom-out-button').click();
            expected[other] /= 2;
            await expect.poll(state).toEqual({ axis: other, zoom: expected });
            const raster = preview.locator('#raster-canvas');
            const originalRaster = await raster.evaluate(
                (c: HTMLCanvasElement) => c.toDataURL(),
            );
            // Await a new raster, rather than merely asserting that the source line moved.
            await moveLineCut(page);
            await expect
                .poll(() =>
                    raster.evaluate((c: HTMLCanvasElement) => c.toDataURL()),
                )
                .not.toBe(originalRaster);
            await expect.poll(state).toEqual({ axis: other, zoom: expected });
            await page.mouse.move(0, 0);
            await expect(preview).toHaveScreenshot(
                `pv-preview-independent-zoom-${transposed}.png`,
                {
                    mask: [preview.getByTestId('viewer-cursor-info-bar')],
                    maskColor: '#f5f8fa',
                },
            );
            await page.evaluate(() => {
                const frame = Array.from(
                    (window as any).app.previewFrames.values(),
                )[0] as any;
                frame.renderConfig.setColorMap('gray');
                frame.renderConfig.setCustomScale(-2, -1);
            });
            await expect
                .poll(() =>
                    raster.evaluate((c: HTMLCanvasElement) =>
                        Array.from(
                            c
                                .getContext('2d')!
                                .getImageData(
                                    Math.floor(c.width / 2),
                                    Math.floor(c.height / 2),
                                    1,
                                    1,
                                ).data,
                        ),
                    ),
                )
                .toEqual([255, 255, 255, 255]);
        });
    }

    test('Contour source follows a PV preview when relocked', async ({
        page,
    }) => {
        await previewButton(page).click();
        await expect(previewWidget(page)).toBeVisible();
        const sources = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                return [app.activeFrame?.id, app.contourDataSource?.id];
            });
        await expect.poll(sources).toEqual([-2, 0]);
        await page.getByTestId('contour-dialog-button').click();
        const source = page.getByTestId('contour-data-source-dropdown');
        await expect(source).toHaveValue('0');
        const lock = page.locator('.source-menu .lock-button');
        await lock.click();
        await lock.click();
        await expect.poll(sources).toEqual([-2, -2]);
        await expect(source).toHaveValue('-2');
        await source.selectOption('0');
        await expect.poll(sources).toEqual([0, 0]);
        await expect(source.locator('option')).toHaveCount(1);
    });

    test('Start, move, close and reopen a PV preview', async ({ page }) => {
        // Start preview
        await previewButton(page).click();
        const preview = previewWidget(page);
        await expect(preview).toBeVisible({ timeout: 30_000 });
        await expect(preview.locator('canvas').first()).toBeVisible();
        await expect(preview).toHaveScreenshot(
            'HD163296_13CO_2-1_subimage_pv_preview.png',
        );

        const lineControlPoints = () =>
            page.evaluate(() => {
                const frame = (window as any).app.frames.find(
                    (frame: any) =>
                        frame.filename === 'HD163296_13CO_2-1_subimage.fits',
                );
                const line = frame?.regionSet.regions.find(
                    (region: any) => region.regionType === 1,
                );
                return line?.controlPoints ?? null;
            });
        const originalControlPoints = await lineControlPoints();
        await moveLineCut(page);
        await expect.poll(lineControlPoints).not.toEqual(originalControlPoints);
        await expect(preview).toHaveScreenshot(
            'HD163296_13CO_2-1_subimage_pv_preview_moved.png',
            {
                mask: [preview.getByTestId('viewer-cursor-info-bar')],
                maskColor: '#f5f8fa',
            },
        );

        // Close preview widget via header close button
        await previewCloseBtn(page).click();
        await expect(preview).toBeHidden({ timeout: 5000 });

        // Re-open preview
        await previewButton(page).click();
        await expect(preview).toBeVisible({ timeout: 10_000 });
    });

    test('Region List follows the cursor in the preview', async ({ page }) => {
        await previewButton(page).click();
        const preview = previewWidget(page);
        await expect(preview).toBeVisible({ timeout: 30_000 });
        // Opening the preview puts it in front, so the Region List lists its regions.
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.activeFrame?.isPreview),
            )
            .toBe(true);
        await page.getByTestId('region-list-0-header-title').click();
        const cursorRow = page
            .getByTestId('region-list-table')
            .getByTestId('region-list-table-row-1');
        await expect(cursorRow).toBeVisible();
        const list = page.getByTestId('region-list-table');
        await expect(list.getByText('Center', { exact: true })).toBeVisible();

        const cursor = () =>
            page.evaluate(() => {
                const frame = (window as any).app.activeFrame;
                const { posImageSpace, infoWCS } = frame.cursorInfo;
                const { x, y } = frame.regionSet.regions[0].center;
                return {
                    hovered: {
                        x: Math.round(posImageSpace.x),
                        y: Math.round(posImageSpace.y),
                    },
                    center: { x, y },
                    wcs: { x: infoWCS.x, y: infoWCS.y },
                };
            });
        const infoBar = preview.getByTestId('viewer-cursor-info-bar');
        const stage = preview.locator(
            '.region-stage > .konvajs-content > canvas',
        );
        const box = (await stage.boundingBox())!;
        let previous = await cursor();
        // The preview is a few pixels wide, so the mouse moves along the spectral axis only.
        for (const fy of [0.3, 0.6]) {
            await stage.hover({
                position: { x: box.width * 0.3, y: box.height * fy },
            });
            await expect
                .poll(() => cursor().then((c) => c.hovered))
                .not.toEqual(previous.hovered);
            const current = await cursor();
            expect(current.center).toEqual(current.hovered);
            expect(current.wcs.y).not.toBe(previous.wcs.y);
            // The Region List shows the same world coordinates as the bar under the preview.
            await expect(infoBar).toContainText(
                `WCS: (${current.wcs.x}, ${current.wcs.y})`,
            );
            await expect(cursorRow).toContainText(
                `${current.wcs.x}${current.wcs.y}`,
            );
            previous = current;
        }

        // Move twice and leave the preview within one cursor throttle interval.
        // Keep the preview active so its last position stays visible in the list.
        await page.evaluate(() => {
            const app = (window as any).app;
            const frame = app.activeFrame;
            frame.setCursorPosition({ x: 0, y: 12 });
            frame.setCursorPosition({ x: 0, y: 17 });
            app.setHoveredFrame(app.frames[0]);
        });
        const last = await cursor();
        expect(last.center).toEqual({ x: 0, y: 17 });
        await expect(cursorRow).toContainText(`${last.wcs.x}${last.wcs.y}`);
    });

    test('The preview shows its pixels while the coordinate system is Image', async ({
        page,
    }) => {
        await previewButton(page).click();
        const infoBar = previewWidget(page).getByTestId(
            'viewer-cursor-info-bar',
        );
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.activeFrame?.isPreview),
            )
            .toBe(true);
        await page.evaluate(() =>
            (window as any).app.activeFrame.setCursorPosition({ x: 1, y: 12 }),
        );
        const setSystem = (system: string) =>
            page.evaluate(
                (system) =>
                    (window as any).app.overlaySettings.global.setSystem(
                        system,
                    ),
                system,
            );
        const titles = () =>
            page.evaluate(() => {
                const { app } = window as any;
                return app.overlaySettings.global.styleString(app.activeFrame);
            });
        await expect(infoBar).toContainText('WCS: (');
        await setSystem('CARTESIAN');
        await expect(infoBar).toContainText('Image: (1');
        await expect(infoBar).not.toContainText('WCS: (');
        expect(await titles()).toContain('X coordinate (pixel)');
        await setSystem('AUTO');
        await expect(infoBar).toContainText('WCS: (');
        expect(await titles()).not.toContain('(pixel)');
    });

    test('Restarted preview applies width and axes order', async ({ page }) => {
        await previewButton(page).click();
        const preview = previewWidget(page);
        await expect(preview).toBeVisible({ timeout: 30_000 });
        await previewCloseBtn(page).click();
        await expect(preview).toBeHidden();

        // Change Average Width
        await averageWidthInput(page).fill('6');
        await averageWidthInput(page).press('Tab');
        await expect(averageWidthInput(page)).toHaveValue('6');

        // Swap Axes Order
        await axesOrderSelect(page).selectOption(
            'X-axis: Spectral, Y-axis: Spatial',
        );
        await expect(axesOrderSelect(page)).toHaveValue(
            'X-axis: Spectral, Y-axis: Spatial',
        );

        await previewButton(page).click();
        await expect(preview).toBeVisible({ timeout: 30_000 });
        await expect(preview).toHaveScreenshot('pv_preview_reversed_axes.png');
    });

    test('Rebin controls generate a downsampled preview', async ({
        page,
    }, testInfo) => {
        const carta = new PlaywrightDevPage(page);

        // Reuse the large cube from the cancellation test.
        await carta.loadImage('Gaussian_array_wide.fits');

        // The preference minimum is 0.1 GB. This lightweight mock estimates
        // below 0.01 GB, so it should remain eligible for preview.
        await page.getByTestId('preference-dialog-button').click();
        await page.getByRole('tab', { name: 'Performance' }).click();
        const previewSizeLimit = page.getByRole('spinbutton', {
            name: 'PV preview cube size limit',
        });
        await previewSizeLimit.fill('0.1');
        await previewSizeLimit.press('Enter');
        await expect(previewSizeLimit).toHaveValue('0.1');
        await page.getByTestId('preference-dialog-header-close-button').click();

        await expect
            .poll(async () => (await getFrames(page))[0]?.filename)
            .toBe('Gaussian_array_wide.fits');
        await page.evaluate(async () => {
            await (
                window as unknown as CartaWindow
            ).app.activeFrame.regionSet.addRegionAsync(1, [
                { x: 5, y: 40 },
                { x: 75, y: 40 },
            ]);
        });

        await carta.selectMenuItem('Widgets', 'PV Generator');
        await pvCutDropdown(page).selectOption({ label: 'Region 1' });

        await expect(cubeSizeLabel(page)).toHaveText('0');
        await expect(previewButton(page)).toBeEnabled();

        // Exercise the size guard without storing a huge fixture. Only the
        // frontend's size metadata is enlarged; restore it before requesting data.
        await page.evaluate(() => {
            const frame = (window as any).app.activeFrame;
            frame.frameInfo = {
                ...frame.frameInfo,
                fileInfoExtended: {
                    ...frame.frameInfo.fileInfoExtended,
                    width: 1400,
                    height: 1400,
                },
            };
        });
        await expect(cubeSizeLabel(page)).toHaveText('0.5');
        await expect(previewButton(page)).toBeDisabled();
        await page
            .getByTestId('pv-generator-preview-rebin-xy-input-increment-button')
            .click();
        await expect(rebinXyInput(page)).toHaveValue('2');
        await expect(previewButton(page)).toBeDisabled();
        await page
            .getByTestId('pv-generator-preview-rebin-xy-input-increment-button')
            .click();
        await expect(rebinXyInput(page)).toHaveValue('3');
        await expect(previewButton(page)).toBeEnabled();

        // Increment Z rebin as well.
        await page
            .getByTestId('pv-generator-preview-rebin-z-input-increment-button')
            .click();
        await expect(rebinZInput(page)).toHaveValue('2');
        await expect(previewButton(page)).toBeEnabled();
        await page.evaluate(() => {
            const frame = (window as any).app.activeFrame;
            frame.frameInfo = {
                ...frame.frameInfo,
                fileInfoExtended: {
                    ...frame.frameInfo.fileInfoExtended,
                    width: 80,
                    height: 80,
                },
            };
        });
        await previewButton(page).click();
        const preview = previewWidget(page);
        await expect(preview).toBeVisible({ timeout: 30_000 });
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const store = [
                        ...(
                            window as any
                        ).app.widgetsStore.pvGeneratorWidgets.values(),
                    ][0] as any;
                    const frame = store.previewFrame;
                    return (
                        frame && {
                            height: frame.frameInfo.fileInfoExtended.height,
                            complete:
                                frame.previewPVRasterData.length ===
                                frame.frameInfo.fileInfoExtended.width *
                                    frame.frameInfo.fileInfoExtended.height,
                            finite: Array.from(
                                frame.previewPVRasterData as Float32Array,
                            ).some(Number.isFinite),
                        }
                    );
                }),
            )
            .toMatchObject({ height: 64, complete: true, finite: true });
        await testInfo.attach('pv-rebinned-preview.png', {
            body: await preview.screenshot(),
            contentType: 'image/png',
        });
    });

    test('Generate a preview within a rectangle region', async ({
        page,
    }, testInfo) => {
        const carta = new PlaywrightDevPage(page);

        // Reuse the lightweight wide cube; its estimate remains below the
        // minimum configurable size limit, including when bounded by a region.
        await carta.loadImage('Gaussian_array_wide.fits');

        await page.getByTestId('preference-dialog-button').click();
        await page.getByRole('tab', { name: 'Performance' }).click();
        const previewSizeLimit = page.getByRole('spinbutton', {
            name: 'PV preview cube size limit',
        });
        await previewSizeLimit.fill('0.1');
        await previewSizeLimit.press('Enter');
        await expect(previewSizeLimit).toHaveValue('0.1');
        await page.getByTestId('preference-dialog-header-close-button').click();

        await expect
            .poll(async () => (await getFrames(page))[0]?.filename)
            .toBe('Gaussian_array_wide.fits');
        await page.evaluate(async () => {
            await (
                window as unknown as CartaWindow
            ).app.activeFrame.regionSet.addRegionAsync(1, [
                { x: 5, y: 40 },
                { x: 75, y: 40 },
            ]);
        });

        // Add a small rectangular region around the cut (3: RECTANGLE)
        await page.evaluate(async () => {
            const frame = (window as unknown as CartaWindow).app.activeFrame;
            // Keep the preview region inside the lightweight 80×80 test cube.
            await frame.regionSet.addRegionAsync(3, [
                { x: 40, y: 40 },
                { x: 25, y: 25 },
            ]);
        });

        await carta.selectMenuItem('Widgets', 'PV Generator');
        await pvCutDropdown(page).selectOption({ index: 1 });

        await expect(cubeSizeLabel(page)).toHaveText('0');
        await expect(previewButton(page)).toBeEnabled();

        // Select the rectangle region as "Preview region" (index 1 is the rectangle region)
        await previewRegionSelect(page).selectOption({ index: 1 });

        // Select the rectangle region and confirm preview remains available.
        await expect(previewButton(page)).toBeEnabled();

        // Start preview with bounded subcube
        await previewButton(page).click();
        await expect(previewWidget(page)).toBeVisible({ timeout: 30_000 });
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const store = [
                        ...(
                            window as any
                        ).app.widgetsStore.pvGeneratorWidgets.values(),
                    ][0] as any;
                    const frame = store.previewFrame;
                    const data = frame?.previewPVRasterData as
                        Float32Array | undefined;
                    return (
                        frame &&
                        data && {
                            height: frame.frameInfo.fileInfoExtended.height,
                            complete:
                                data.length ===
                                frame.frameInfo.fileInfoExtended.width *
                                    frame.frameInfo.fileInfoExtended.height,
                            finite: Array.from(data).some(Number.isFinite),
                            regionType: (
                                window as any
                            ).app.frames[0].regionSet.regions.find(
                                (region: any) =>
                                    region.regionId ===
                                    store.effectivePreviewRegionId,
                            )?.regionType,
                            centerFinite: Number.isFinite(
                                data[
                                    Math.floor(
                                        frame.frameInfo.fileInfoExtended.width /
                                            2,
                                    )
                                ],
                            ),
                        }
                    );
                }),
            )
            .toMatchObject({
                height: 128,
                complete: true,
                finite: true,
                regionType: 3,
                centerFinite: true,
            });
        await testInfo.attach('pv-cropped-preview.png', {
            body: await previewWidget(page).screenshot(),
            contentType: 'image/png',
        });
    });

    test('Generate a full PV image while preview remains open', async ({
        page,
    }) => {
        // Start preview
        await previewButton(page).click();
        const preview = previewWidget(page);
        await expect(preview).toBeVisible({ timeout: 30_000 });

        // Check if generateButton is enabled
        await expect(generateButton(page)).toBeEnabled();

        // Generate full resolution PV while preview is active
        await generateButton(page).dispatchEvent('click');

        // Check that full PV frame is created and preview widget is still intact
        await expect
            .poll(
                async () => {
                    const frames = await getFrames(page);
                    return frames.some((f: { filename: string | string[] }) =>
                        f.filename.includes('_pv'),
                    );
                },
                { timeout: 30_000 },
            )
            .toBe(true);

        await expect(preview).toBeVisible();
    });

    test('PV preview renders all slices without repeating adjacent pixels', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);

        const verifyPreviewPixels = async (
            expectedWidth: number,
            expectedHeight: number,
            label: string,
        ) => {
            await expect(rebinXyInput(page)).toHaveValue('1');
            await expect(rebinZInput(page)).toHaveValue('1');
            await previewButton(page).click();
            const preview = previewWidget(page);
            await expect(preview).toBeVisible({ timeout: 30_000 });

            await expect
                .poll(() =>
                    page.evaluate(() => {
                        const frame = Array.from(
                            (window as any).app.previewFrames.values(),
                        )[0] as any;
                        if (!frame?.previewPVRasterData) return null;
                        const { width, height } =
                            frame.frameInfo.fileInfoExtended;
                        return [
                            width,
                            height,
                            frame.previewPVRasterData.length,
                        ];
                    }),
                )
                .toEqual([
                    expectedWidth,
                    expectedHeight,
                    expectedWidth * expectedHeight,
                ]);

            // Switch to linear grayscale so every rendered pixel maps directly
            // from previewPVRasterData using [scaleMinVal, scaleMaxVal].
            await page.evaluate(() => {
                const frame = Array.from(
                    (window as any).app.previewFrames.values(),
                )[0] as any;
                frame.renderConfig.setColorMap('gray');
                frame.renderConfig.setScaling(0);
                frame.renderConfig.setContrast(1);
                frame.renderConfig.setBias(0);
                frame.renderConfig.setInverted(false);
            });
            await expect
                .poll(() =>
                    page.evaluate(() => {
                        const c = document.querySelector(
                            '.pv-preview-widget #raster-canvas',
                        ) as HTMLCanvasElement | null;
                        if (!c) return false;
                        const d = c
                            .getContext('2d')!
                            .getImageData(
                                Math.floor(c.width / 2),
                                Math.floor(c.height / 2),
                                1,
                                1,
                            ).data;
                        return d[3] === 255 && d[0] === d[1] && d[1] === d[2];
                    }),
                )
                .toBe(true);
            await waitForPaint(page);

            const result = await page.evaluate(() => {
                const app = (window as any).app;
                const frame = Array.from(app.previewFrames.values())[0] as any;
                const canvas = document.querySelector(
                    '.pv-preview-widget #raster-canvas',
                ) as HTMLCanvasElement | null;
                if (!canvas) {
                    throw new Error('PV preview raster canvas not found');
                }
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                    throw new Error('PV preview canvas has no 2D context');
                }

                const w = frame.frameInfo.fileInfoExtended.width;
                const h = frame.frameInfo.fileInfoExtended.height;
                const data = frame.previewPVRasterData as Float32Array;
                const minVal = frame.renderConfig.scaleMinVal;
                const maxVal = frame.renderConfig.scaleMaxVal;
                const range = maxVal - minVal;
                if (!Number.isFinite(range) || range <= 0) {
                    throw new Error(
                        `Invalid grayscale range [${minVal}, ${maxVal}]`,
                    );
                }
                const view = frame.requiredFrameView;
                const zoomX = frame.effectiveZoomLevel.x;
                const zoomY = frame.effectiveZoomLevel.y;
                const aspect = frame.aspectRatio;
                const img = ctx.getImageData(
                    0,
                    0,
                    canvas.width,
                    canvas.height,
                ).data;

                // PV preview is stretched to the view; vertex_shader_raster.glsl
                // applies uPixelAspectRatio on X while effectiveZoomLevel is in
                // physical canvas pixels.
                const sampleRgb = (ix: number, iy: number) => {
                    const px = Math.floor((ix - view.xMin) * zoomX * aspect);
                    const py = Math.floor(
                        canvas.height - (iy - view.yMin) * zoomY,
                    );
                    if (
                        px < 0 ||
                        py < 0 ||
                        px >= canvas.width ||
                        py >= canvas.height
                    ) {
                        throw new Error(
                            `Preview pixel (${ix}, ${iy}) falls outside the canvas at (${px}, ${py})`,
                        );
                    }
                    const offset = (py * canvas.width + px) * 4;
                    return [
                        img[offset],
                        img[offset + 1],
                        img[offset + 2],
                        img[offset + 3],
                    ];
                };

                const expectedGray = (val: number) => {
                    const norm = Math.min(
                        1,
                        Math.max(0, (val - minVal) / range),
                    );
                    return Math.round(norm * 255);
                };

                const mismatches: Array<{
                    x: number;
                    y: number;
                    expected: number;
                    actual: number[];
                }> = [];
                let checkedPixels = 0;

                const renderedGray = (ix: number, iy: number) => {
                    return sampleRgb(ix, iy)[0];
                };

                for (let iy = 0; iy < h; iy++) {
                    for (let ix = 0; ix < w; ix++) {
                        const val = data[iy * w + ix];
                        const rgb = sampleRgb(ix, iy);
                        if (!Number.isFinite(val)) continue;
                        checkedPixels++;
                        const expected = expectedGray(val);
                        // 8-bit grayscale colormap LUT quantization allows <= 3 LSB error
                        if (
                            rgb[3] !== 255 ||
                            rgb
                                .slice(0, 3)
                                .some(
                                    (channel) =>
                                        Math.abs(channel - expected) > 3,
                                )
                        ) {
                            mismatches.push({
                                x: ix,
                                y: iy,
                                expected,
                                actual: rgb,
                            });
                        }
                    }
                }

                // Check for repeated adjacent rows (Y) and columns (X) where
                // the underlying data differs clearly (> 5 grayscale levels).
                const repeatedRows: number[] = [];
                for (let iy = 1; iy < h; iy++) {
                    let dataDiffers = false;
                    let maxRenderedDiff = 0;
                    for (let ix = 0; ix < w; ix++) {
                        const vCurr = data[iy * w + ix];
                        const vPrev = data[(iy - 1) * w + ix];
                        if (!Number.isFinite(vCurr) || !Number.isFinite(vPrev))
                            continue;
                        if (
                            Math.abs(
                                expectedGray(vCurr) - expectedGray(vPrev),
                            ) > 5
                        ) {
                            dataDiffers = true;
                        }
                        const gCurr = renderedGray(ix, iy);
                        const gPrev = renderedGray(ix, iy - 1);
                        maxRenderedDiff = Math.max(
                            maxRenderedDiff,
                            Math.abs(gCurr - gPrev),
                        );
                    }
                    if (dataDiffers && maxRenderedDiff === 0) {
                        repeatedRows.push(iy);
                    }
                }

                const repeatedCols: number[] = [];
                for (let ix = 1; ix < w; ix++) {
                    let dataDiffers = false;
                    let maxRenderedDiff = 0;
                    for (let iy = 0; iy < h; iy++) {
                        const vCurr = data[iy * w + ix];
                        const vPrev = data[iy * w + (ix - 1)];
                        if (!Number.isFinite(vCurr) || !Number.isFinite(vPrev))
                            continue;
                        if (
                            Math.abs(
                                expectedGray(vCurr) - expectedGray(vPrev),
                            ) > 5
                        ) {
                            dataDiffers = true;
                        }
                        const gCurr = renderedGray(ix, iy);
                        const gPrev = renderedGray(ix - 1, iy);
                        maxRenderedDiff = Math.max(
                            maxRenderedDiff,
                            Math.abs(gCurr - gPrev),
                        );
                    }
                    if (dataDiffers && maxRenderedDiff === 0) {
                        repeatedCols.push(ix);
                    }
                }

                return {
                    checkedPixels,
                    mismatchCount: mismatches.length,
                    firstMismatches: mismatches.slice(0, 12),
                    repeatedRows,
                    repeatedCols,
                };
            });

            expect(result.checkedPixels, label).toBeGreaterThan(0);
            expect(result.repeatedRows, `${label} repeated rows`).toEqual([]);
            expect(result.repeatedCols, `${label} repeated cols`).toEqual([]);
            expect(
                result.mismatchCount,
                `${label} mismatches: ${JSON.stringify(result.firstMismatches)}`,
            ).toBe(0);
        };

        // 1. 110-channel cube (default orientation: height === 110)
        // HD163296_13CO_2-1_subimage.fits, Region 1, and PV Generator are set up by beforeEach.
        await page.evaluate(() => {
            const frame = (window as any).app.activeFrame;
            const line = frame.regionSet.regions.find(
                (region: any) => region.regionType === 1,
            );
            if (!line)
                throw new Error('Expected Region 1 line from beforeEach');
            line.setControlPoints([
                { x: 15, y: 45 },
                { x: 75, y: 45 },
            ]);
        });
        await verifyPreviewPixels(61, 110, 'HD163296 110ch default');

        await previewCloseBtn(page).click();
        await expect(previewWidget(page)).toBeHidden({ timeout: 5000 });

        // 2. 25-channel cube (default 115x25 and transposed 25x115)
        await carta.loadImage('M17_SWex.fits');
        await expect
            .poll(async () => (await getFrames(page))[0]?.filename)
            .toBe('M17_SWex.fits');
        await page.evaluate(async () => {
            await (
                window as unknown as CartaWindow
            ).app.activeFrame.regionSet.addRegionAsync(1, [
                { x: 30, y: 88 },
                { x: 145, y: 88 },
            ]);
        });
        await carta.selectMenuItem('Widgets', 'PV Generator');
        await pvCutDropdown(page).selectOption({ label: 'Region 1' });
        await verifyPreviewPixels(115, 25, 'M17_SWex 25ch default');

        await previewCloseBtn(page).click();
        await expect(previewWidget(page)).toBeHidden({ timeout: 5000 });
        await axesOrderSelect(page).selectOption(
            'X-axis: Spectral, Y-axis: Spatial',
        );
        await expect(axesOrderSelect(page)).toHaveValue(
            'X-axis: Spectral, Y-axis: Spatial',
        );
        await verifyPreviewPixels(25, 115, 'M17_SWex 25ch transposed');
    });

    test('Image and preview are drawn when the color maps load after them', async ({
        page,
    }) => {
        // carta-frontend #2294: nothing drew them again until the next zoom.
        // The page waits for requests that start with it, so hold the image elements back.
        await page.addInitScript(() => {
            const held: (() => void)[] = [];
            (window as any).loadColorMaps = () =>
                held.forEach((load) => load());
            const src = Object.getOwnPropertyDescriptor(
                HTMLImageElement.prototype,
                'src',
            )!;
            Object.defineProperty(HTMLImageElement.prototype, 'src', {
                ...src,
                set(url: string) {
                    const load = () => src.set!.call(this, url);
                    if (url.includes('allmaps')) held.push(load);
                    else load();
                },
            });
        });
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('HD163296_13CO_2-1_subimage.fits');
        await createLineAndOpenGenerator(page);
        await previewButton(page).click();
        await expect(previewWidget(page)).toBeVisible();
        const rasters = page.locator('#raster-canvas');
        await expect(rasters).toHaveCount(2);
        const drawnRasters = () =>
            rasters.evaluateAll(
                (canvases) =>
                    (canvases as HTMLCanvasElement[]).filter((canvas) => {
                        const { width, height } = canvas;
                        return canvas
                            .getContext('2d')!
                            .getImageData(0, 0, width, height)
                            .data.some((value) => value > 0);
                    }).length,
            );
        await page.mouse.move(0, 0);
        await waitForPaint(page);
        // Let the last tiles and the preview data arrive
        await page.waitForTimeout(1000);
        expect(await drawnRasters()).toBe(0);

        await page.evaluate(() => (window as any).loadColorMaps());

        await expect.poll(drawnRasters).toBe(2);
    });
});
