import { test, expect, type Locator, type Page } from '../fixtures';
import { PlaywrightDevPage, pixel } from '../utilities';

test('Auto-fits Gaussian_triple.fits', async ({ page }) => {
    test.setTimeout(90_000);
    page.setDefaultTimeout(10_000);
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.setTestPreferences();
    await carta.loadImage('Gaussian_triple.fits');
    await carta.selectMenuItem('View', 'Image Fitting');

    const dialog = page.locator('.fitting-dialog');
    await dialog
        .locator('.bp6-form-group')
        .filter({ hasText: 'Region' })
        .locator('select')
        .selectOption({ label: 'Image' });
    const components = page.getByTestId('image-fitting-component-input');
    await components.fill('3');
    await components.press('Tab');
    await expect(components).toHaveValue('3');
    await expect(dialog.getByRole('checkbox', { name: 'Auto' })).toBeChecked();
    await page.getByTestId('image-fitting-fit-button').click();

    const result = page.getByTestId('image-fitting-result-tab');
    await expect(result).toContainText('Component #3:', { timeout: 60_000 });
    await expect(result).not.toContainText('Component #4:');
    const text = await result.innerText();
    const amplitudes = [...text.matchAll(/Amplitude\s*=\s*([\d.]+)/g)].map(
        (match) => Number(match[1]),
    );
    const fluxes = [...text.matchAll(/Integrated flux\s*=\s*([\d.]+)/g)].map(
        (match) => Number(match[1]),
    );
    expect(amplitudes).toHaveLength(3);
    expect(fluxes).toHaveLength(3);
    [0.0081, 0.0094, 0.0075].forEach((expected, index) =>
        expect(amplitudes[index]).toBeCloseTo(expected, 3),
    );
    [1.16, 1.84, 1.49].forEach((expected, index) =>
        expect(fluxes[index]).toBeCloseTo(expected, 1),
    );
    await expect(result).toContainText(
        'Background      = 0.000000 (Jy/pixel) (fixed)',
    );
    await page.getByRole('tab', { name: 'Full Log' }).click();
    await expect(page.getByTestId('image-fitting-full-log-tab')).toContainText(
        'Gaussian_triple.fits',
    );
    const [model, residual] = await page.evaluate(() => {
        const frame = (window as any).app.activeFrame;
        return [
            frame.fittingModelImage.filename,
            frame.fittingResidualImage.filename,
        ];
    });
    await carta.closeDialog('fitting-dialog');
    await page.getByTestId('image-view-header-multipanel-view-switch').click();
    for (const [name, screenshot, expectedRgb] of [
        [model, 'gaussian-triple-model.png', [252, 254, 164, 255]],
        [residual, 'gaussian-triple-residual.png', [99, 20, 110, 255]],
    ] as const) {
        await carta.selectMenuItem('View', ['Images', name]);
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            name,
        );
        const canvas = page.locator('.image-panel-div #raster-canvas').first();
        await expect(
            page.locator('.image-panel-div #overlay-canvas').first(),
        ).toHaveScreenshot(screenshot, { scale: 'css' });
        const rgb = await canvas.evaluate((element: HTMLCanvasElement) => {
            const x = Math.floor(element.width / 2);
            const y = Math.floor(element.height / 2);
            return [...element.getContext('2d')!.getImageData(x, y, 1, 1).data];
        });
        expect(rgb).toEqual(expectedRgb);
    }

    const spatial = page.getByTestId('spatial-profiler-0-content');
    const profileImage = spatial.getByTestId('image-dropdown');
    await expect(profileImage).toContainText(model);
    await profileImage.selectOption({ label: `1: ${model}` });
    await page.evaluate(async () => {
        const frame = (window as any).app.frames.find(
            (f: any) => f.filename === 'Gaussian_triple.fits',
        ).fittingModelImage;
        await frame.regionSet.addRegionAsync(0, [{ x: 128, y: 128 }]);
    });
    await spatial
        .getByTestId('region-dropdown')
        .selectOption({ label: 'Region 1' });
    const modelProfile = () =>
        page.evaluate(() => {
            const app = (window as any).app;
            const model = app.frames.find(
                (frame: any) => frame.filename === 'Gaussian_triple.fits',
            ).fittingModelImage;
            return Array.from(
                app.spatialProfiles
                    .get(`${model.frameInfo.fileId}-1`)
                    ?.getProfile('x')?.values ?? [],
            ) as number[];
        });
    await expect.poll(modelProfile).toHaveLength(256);
    const values = await modelProfile();
    expect(values[128]).toBeCloseTo(0.01, 3);
    expect(values.indexOf(Math.max(...values))).toBe(128);
    await expect(spatial.locator('.profile-plot')).toHaveScreenshot(
        'gaussian-triple-model-profile.png',
    );
});

test('Image fitting validates inputs and displays the fitted images', async ({
    page,
}) => {
    test.setTimeout(90_000);
    page.setDefaultTimeout(10_000);
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.setTestPreferences();
    await carta.loadImage('dice_four.fits');
    await carta.selectMenuItem('View', 'Image Fitting');

    const dialog = page.locator('.fitting-dialog');
    const fit = page.getByTestId('image-fitting-fit-button');
    await expect(dialog).toBeVisible();
    await dialog
        .locator('.bp6-form-group')
        .filter({ hasText: 'Region' })
        .locator('select')
        .selectOption({ label: 'Image' });
    await page.getByTestId('image-fitting-component-input').fill('4');
    await page.getByTestId('image-fitting-component-input').press('Tab');
    await expect(page.getByTestId('image-fitting-component-input')).toHaveValue(
        '4',
    );

    await dialog.locator('.auto-switch').click();
    await expect(
        dialog.getByRole('checkbox', { name: 'Auto' }),
    ).not.toBeChecked();
    await expect(fit).toBeDisabled();
    await dialog.locator('.auto-switch').click();
    await expect(dialog.getByRole('checkbox', { name: 'Auto' })).toBeChecked();
    await expect(fit).toBeEnabled();
    await fit.click();

    const result = page.getByTestId('image-fitting-result-tab');
    await expect(result).toContainText('Component #4:', { timeout: 60_000 });
    await expect(result).toContainText('Background');
    await page.getByRole('tab', { name: 'Full Log' }).click();
    await expect(page.getByTestId('image-fitting-full-log-tab')).toContainText(
        'dice_four.fits',
    );

    await expect
        .poll(() =>
            page.evaluate(() => {
                const frame = (window as any).app.frames.find(
                    (f: any) => f.filename === 'dice_four.fits',
                );
                return [
                    frame?.fittingModelImage?.filename,
                    frame?.fittingResidualImage?.filename,
                ];
            }),
        )
        .toEqual([expect.any(String), expect.any(String)]);
    const [model, residual] = await page.evaluate(() => {
        const frame = (window as any).app.frames.find(
            (f: any) => f.filename === 'dice_four.fits',
        );
        return [
            frame.fittingModelImage.filename,
            frame.fittingResidualImage.filename,
        ];
    });
    await carta.closeDialog('fitting-dialog');

    for (const [name, screenshot] of [
        [model, 'image-fitting-model.png'],
        [residual, 'image-fitting-residual.png'],
    ]) {
        await carta.selectMenuItem('View', ['Images', name]);
        await expect(
            page.getByTestId('image-view-header-title').first(),
        ).toContainText(name);
        await expect(
            page.locator('.image-panel-div #overlay-canvas').first(),
        ).toHaveScreenshot(screenshot, { scale: 'css' });
    }

    const spatial = page.getByTestId('spatial-profiler-0-content');
    const profileImage = spatial.getByTestId('image-dropdown');
    await expect(profileImage).toContainText(model);
    await expect(profileImage).toContainText(residual);
    await profileImage.selectOption({ label: `1: ${model}` });
    await page.evaluate(async () => {
        const frame = (window as any).app.frames.find(
            (f: any) => f.filename === 'dice_four.fits',
        ).fittingModelImage;
        await frame.regionSet.addRegionAsync(0, [{ x: 25, y: 75 }]);
    });
    await spatial
        .getByTestId('region-dropdown')
        .selectOption({ label: 'Region 1' });
    await expect
        .poll(() =>
            page.evaluate(() => {
                const app = (window as any).app;
                const frame = app.frames.find(
                    (f: any) => f.filename === 'dice_four.fits',
                ).fittingModelImage;
                return (
                    app.spatialProfiles
                        .get(`${frame.frameInfo.fileId}-1`)
                        ?.getProfile('x')?.values?.length ?? 0
                );
            }),
        )
        .toBeGreaterThan(0);
    await expect(spatial.locator('.profile-plot')).toHaveScreenshot(
        'image-fitting-model-profile.png',
    );
});

// test_data/create-fitting.mjs: G1 (20, 20) amplitude 10, FWHM 4 x 8 px and
// G2 (44, 42) amplitude 5, FWHM 5 x 5 px on a background of 1, plus |noise| <= 0.005.
// Pixels are 1 arcsec, so FWHM in px equals FWHM in arcsec.
const fittingDialog = (page: Page) => page.locator('.fitting-dialog');
const fitButton = (page: Page) => page.getByTestId('image-fitting-fit-button');
const fittingResult = (page: Page) =>
    page.getByTestId('image-fitting-result-tab');

function formGroup(page: Page, label: string) {
    return fittingDialog(page)
        .locator('.bp6-form-group')
        .filter({
            has: page.locator('label', { hasText: new RegExp(`^${label}`) }),
        })
        .first();
}

async function openFitting(
    page: Page,
    carta: PlaywrightDevPage,
    file = 'gaussian-pair.fits',
) {
    await carta.goto();
    await carta.setTestPreferences();
    await carta.loadImage(file);
    await carta.selectMenuItem('View', 'Image Fitting');
    await expect(fittingDialog(page)).toBeVisible();
    for (const name of ['Model', 'Residual']) {
        const toggle = fittingDialog(page).getByRole('checkbox', { name });
        if (await toggle.isChecked()) await toggle.uncheck({ force: true });
    }
}

async function addRectangle(
    page: Page,
    x: number,
    y: number,
    w: number,
    h: number,
) {
    await page.evaluate(
        async ({ x, y, w, h }) => {
            const frame = (window as any).app.activeFrame;
            await frame.regionSet.addRegionAsync(3, [
                { x, y },
                { x: w, y: h },
            ]);
        },
        { x, y, w, h },
    );
}

async function setNumber(input: Locator, value: number | string) {
    await input.fill(String(value));
    await input.press('Enter');
}

async function setComponents(page: Page, count: number) {
    const input = page.getByTestId('image-fitting-component-input');
    await input.fill(String(count));
    await input.press('Tab');
    await expect
        .poll(() =>
            page.evaluate(
                () => (window as any).app.imageFittingStore.components.length,
            ),
        )
        .toBe(count);
}

// Pixel-space results per component, sorted by center X.
async function fittedComponents(page: Page) {
    const params = await page.evaluate(() =>
        (window as any).app.activeFrame.fittingResultRegionParams.map(
            (p: any) => ({
                x: p.points[0].x,
                y: p.points[0].y,
                // Ellipse points hold semi-axes, i.e. FWHM / 2.
                fwhm: [2 * p.points[1].x, 2 * p.points[1].y].sort(
                    (a, b) => a - b,
                ),
            }),
        ),
    );
    return params.sort((a: any, b: any) => a.x - b.x);
}

function resultNumbers(text: string, label: string) {
    return [
        ...text.matchAll(new RegExp(`${label}\\s*=\\s*([-\\d.]+)`, 'g')),
    ].map((m) => Number(m[1]));
}

function expectNear(actual: number, expected: number, tolerance: number) {
    expect(Math.abs(actual - expected)).toBeLessThan(tolerance);
}

async function fitAndWait(page: Page) {
    await expect(fitButton(page)).toBeEnabled();
    await page.evaluate(() =>
        (window as any).app.activeFrame.setFittingResultRegionParams([]),
    );
    await fitButton(page).click();
    await expect
        .poll(
            () =>
                page.evaluate(
                    () =>
                        !(window as any).app.imageFittingStore.isFitting &&
                        (window as any).app.activeFrame
                            .fittingResultRegionParams.length > 0,
                ),
            { timeout: 30_000 },
        )
        .toBe(true);
    await expect(fittingResult(page)).toContainText('Component #1:');
    return fittingResult(page).innerText();
}

async function expectLog(page: Page, text: string) {
    await page.getByRole('tab', { name: 'Full Log' }).click();
    await expect(page.getByTestId('image-fitting-full-log-tab')).toContainText(
        text,
    );
    await page.getByRole('tab', { name: 'Fitting Result' }).click();
}

test.describe('Image fitting controls', () => {
    test.setTimeout(120_000);

    test('Image, region and field-of-view sources fit the Gaussians they contain', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await openFitting(page, carta);
        await addRectangle(page, 44, 42, 16, 16); // G2 only
        const region = formGroup(page, 'Region').locator('select');
        await expect(region.locator('option')).toHaveText([
            'Field of view',
            'Image',
            'Region 1',
        ]);
        // The background is fixed at 0 by default; this image has 1.
        await setNumber(fittingDialog(page).getByPlaceholder('Offset'), 1);

        await region.selectOption({ label: 'Image' });
        await setComponents(page, 2);
        let text = await fitAndWait(page);
        const [g1, g2] = await fittedComponents(page);
        expectNear(g1.x, 20, 0.01);
        expectNear(g1.y, 20, 0.01);
        expectNear(g1.fwhm[0], 4, 0.05);
        expectNear(g1.fwhm[1], 8, 0.05);
        expectNear(g2.x, 44, 0.01);
        expectNear(g2.y, 42, 0.01);
        expectNear(g2.fwhm[0], 5, 0.05);
        const amplitudes = resultNumbers(text, 'Amplitude').sort(
            (a, b) => b - a,
        );
        expectNear(amplitudes[0], 10, 0.15);
        expectNear(amplitudes[1], 5, 0.1);
        // Smart angular units: FWHM in px at 1 arcsec/px.
        expect(text).toMatch(/FWHM Major Axis = [\d.]+ ± [\d.]+ \(arcsec\)/);
        expect(text).toContain('Background      = 1.000000 (Jy/pixel) (fixed)');
        await expectLog(page, 'Region: entire image');

        await region.selectOption({ label: 'Region 1' });
        await setComponents(page, 1);
        text = await fitAndWait(page);
        let [component] = await fittedComponents(page);
        expectNear(component.x, 44, 0.01);
        expectNear(component.y, 42, 0.01);
        expectNear(resultNumbers(text, 'Amplitude')[0], 5, 0.1);
        await expectLog(page, 'Region: Region 1');

        // Zoom onto G1 so the field of view excludes G2.
        await page.evaluate(() => {
            const frame = (window as any).app.activeFrame;
            frame.setCenter(20, 20);
            frame.setZoom(30);
        });
        await region.selectOption({ label: 'Field of view' });
        text = await fitAndWait(page);
        [component] = await fittedComponents(page);
        expectNear(component.x, 20, 0.01);
        expectNear(component.y, 20, 0.01);
        expectNear(resultNumbers(text, 'Amplitude')[0], 10, 0.15);
        await expectLog(page, 'Region: field of view');

        // The circle button turns the fitted component into an ellipse region.
        await fittingResult(page).hover();
        await fittingResult(page).locator('[data-icon="circle"]').click();
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.activeFrame.regionSet.regions
                        .filter((r: any) =>
                            r.name?.startsWith('Fitting result'),
                        )
                        .map((r: any) => ({
                            name: r.name,
                            type: r.regionType,
                            x: Math.round(r.center.x),
                            y: Math.round(r.center.y),
                        })),
                ),
            )
            .toEqual([
                { name: 'Fitting result: Component #1', type: 4, x: 20, y: 20 },
            ]);
        await carta.closeDialog('fitting-dialog');
        await page.evaluate(() => {
            const frame = (window as any).app.activeFrame;
            frame.setCenter(32, 32);
            frame.setZoom(10);
        });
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
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'gaussian-pair-fitted-ellipse.png',
            { maxDiffPixelRatio: 0.02 },
        );
    });

    test('Locked parameters, solver, background, components and Clear', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await openFitting(page, carta);
        await addRectangle(page, 20, 20, 20, 24); // G1 only
        await formGroup(page, 'Region')
            .locator('select')
            .selectOption({ label: 'Region 1' });
        await setNumber(fittingDialog(page).getByPlaceholder('Offset'), 1);
        await fittingDialog(page).locator('.auto-switch').click();
        await expect(
            fittingDialog(page).getByRole('checkbox', { name: 'Auto' }),
        ).not.toBeChecked();
        await expect(fitButton(page)).toBeDisabled();

        // Start near G1, then fix Center X at 21 and the amplitude at 8.
        const field = (name: string) =>
            fittingDialog(page).getByPlaceholder(name, { exact: true });
        for (const [name, value] of [
            ['Center X', 21],
            ['Center Y', 19],
            ['Amplitude', 8],
            ['Major axis', 5],
            ['Minor axis', 7],
            ['Position angle', 0],
        ] as const)
            await setNumber(field(name), value);
        const lock = (name: string) =>
            page.getByTestId(`image-fitting-${name}-lock-button`);
        await lock('center-x').click();
        await lock('amplitude').click();
        await expect(
            lock('amplitude').locator('[data-icon="lock"]'),
        ).toBeVisible();
        await expect(
            lock('center-y').locator('[data-icon="unlock"]'),
        ).toBeVisible();
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.imageFittingStore.fixedParamsNum,
                ),
            )
            .toBe(2);
        let text = await fitAndWait(page);
        expect(text).toContain('Amplitude       = 8.000000 (Jy/pixel) (fixed)');
        expect(text).toMatch(/Center X\s+= \S+ \(fixed\)/);
        expect(text).toMatch(/Center Y\s+= \S+ ± /);
        let [component] = await fittedComponents(page);
        expect(component.x).toBeCloseTo(21, 6);
        expectNear(component.y, 20, 0.2);

        // Unlock both and switch solver: the true parameters are recovered.
        await lock('center-x').click();
        await lock('amplitude').click();
        const solver = formGroup(page, 'Solver').locator('select');
        await expect(solver.locator('option')).toHaveText([
            'QR',
            'Cholesky',
            'SVD',
        ]);
        await solver.selectOption({ label: 'SVD' });
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.imageFittingStore.fixedParamsNum,
                ),
            )
            .toBe(0);
        text = await fitAndWait(page);
        expect(text).not.toContain('(fixed)\nCenter Y');
        expectNear(resultNumbers(text, 'Amplitude')[0], 10, 0.15);
        [component] = await fittedComponents(page);
        expectNear(component.x, 20, 0.01);
        expectNear(component.y, 20, 0.01);

        // A second component shows its slider; the trash button removes it.
        await setComponents(page, 2);
        const slider = fittingDialog(page).locator('.components-slider');
        await expect(slider).toBeVisible();
        await slider.locator('[data-icon="trash"]').click();
        await expect(
            page.getByTestId('image-fitting-component-input'),
        ).toHaveValue('1');
        await expect(slider).toBeHidden();

        // Clear resets the initial values so a manual fit is disabled again.
        await fittingDialog(page)
            .getByRole('button', { name: 'Clear' })
            .click();
        await expect(field('Center X')).toHaveValue('');
        await expect(field('Amplitude')).toHaveValue('');
        await expect(fitButton(page)).toBeDisabled();
    });

    test('An unlocked background offset is fitted', async ({ page }) => {
        // Known backend defect: ImageFitter::FuncF stores the residual in a
        // float (data_i = data - offset), so the finite-difference step on the
        // offset is lost and the offset never leaves its initial value (error
        // reported as 0). Remove test.fail when the offset is fitted.
        test.fail();
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await openFitting(page, carta);
        await addRectangle(page, 20, 20, 20, 24); // G1 only
        await formGroup(page, 'Region')
            .locator('select')
            .selectOption({ label: 'Region 1' });
        await formGroup(page, 'Background').locator('.lock-button').click();
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.imageFittingStore
                            .isBackgroundOffsetFixed,
                ),
            )
            .toBe(false);
        await setNumber(fittingDialog(page).getByPlaceholder('Offset'), 0.5);
        const text = await fitAndWait(page);
        expect(text).toMatch(/Background\s+= [\d.]+ ± [\d.]+/);
        expectNear(resultNumbers(text, 'Background')[0], 1, 0.02);
        expectNear(resultNumbers(text, 'Amplitude')[0], 10, 0.15);
    });

    // Hold the first FITTING_REQUEST (79). Optionally stream a FITTING_PROGRESS
    // (83) like the backend does, and answer STOP_FITTING (84) with a failed
    // FITTING_RESPONSE (80), as the backend does after cancelling.
    async function holdFitting(
        page: Page,
        baseURL: string,
        sendProgress: boolean,
    ) {
        const state = { held: undefined as Buffer | undefined, stops: 0 };
        const port = new URL(baseURL).port;
        await page.routeWebSocket(new RegExp(`localhost:${port}/`), (ws) => {
            const server = ws.connectToServer();
            ws.onMessage((message) => {
                const bytes = Buffer.isBuffer(message)
                    ? message
                    : Buffer.from(message);
                const type = bytes.length >= 8 ? bytes.readUInt16LE(0) : -1;
                if (type === 79 && !state.held) {
                    state.held = Buffer.from(bytes.subarray(0, 8));
                    if (sendProgress) {
                        const header = Buffer.from(state.held);
                        header.writeUInt16LE(83, 0);
                        // FittingProgress { file_id: 0 (sfixed32), progress: 0.25 (float) }
                        const body = Buffer.alloc(10);
                        body.writeUInt8(0x0d, 0);
                        body.writeInt32LE(0, 1);
                        body.writeUInt8(0x15, 5);
                        body.writeFloatLE(0.25, 6);
                        ws.send(Buffer.concat([header, body]));
                    }
                    return;
                }
                if (type === 84 && state.held && state.stops++ === 0) {
                    const header = Buffer.from(state.held);
                    header.writeUInt16LE(80, 0);
                    const text = Buffer.from('task cancelled');
                    ws.send(
                        Buffer.concat([
                            header,
                            Buffer.from([0x12, text.length]),
                            text,
                        ]),
                    );
                    return;
                }
                server.send(message);
            });
        });
        return state;
    }

    async function cancelAndRetry(page: Page, state: { stops: number }) {
        const carta = new PlaywrightDevPage(page);
        await openFitting(page, carta);
        await formGroup(page, 'Region')
            .locator('select')
            .selectOption({ label: 'Image' });
        await setNumber(fittingDialog(page).getByPlaceholder('Offset'), 1);
        await setComponents(page, 2);
        const framesBefore = await page.evaluate(
            () => (window as any).app.frames.length,
        );

        await fitButton(page).click();
        const progress = page
            .locator('.bp6-dialog')
            .filter({ hasText: 'Image fitting processing' });
        await expect(progress).toBeVisible();
        await progress.getByRole('button', { name: 'Cancel' }).click();
        await expect(progress).toBeHidden();
        expect(state.stops).toBe(1);
        await expect(
            page.locator('.bp6-toast').filter({ hasText: 'task cancelled' }),
        ).toBeVisible();
        await expect(fittingResult(page)).not.toContainText('Component #1:');
        expect(await fittedComponents(page)).toEqual([]);
        expect(
            await page.evaluate(() => (window as any).app.frames.length),
        ).toBe(framesBefore);

        // The next request goes to the real backend and completes.
        const text = await fitAndWait(page);
        expect(resultNumbers(text, 'Amplitude')).toHaveLength(2);
        const [g1, g2] = await fittedComponents(page);
        expectNear(g1.x, 20, 0.01);
        expectNear(g2.x, 44, 0.01);
    }

    test('Cancelling a fit after a progress update leaves no result and a retry succeeds', async ({
        page,
        baseURL,
    }) => {
        page.setDefaultTimeout(10_000);
        const state = await holdFitting(page, baseURL!, true);
        await cancelAndRetry(page, state);
    });

    test('Cancelling the first fit before any progress update stops it', async ({
        page,
        baseURL,
    }) => {
        // Known frontend defect: ImageFittingStore.progress has no initial value,
        // so cancelFitting's `progress < 1.0` check is false until the first
        // FITTING_PROGRESS arrives and STOP_FITTING is never sent. Remove
        // test.fail when progress is initialized.
        test.fail();
        page.setDefaultTimeout(5_000);
        const state = await holdFitting(page, baseURL!, false);
        await cancelAndRetry(page, state);
    });
});

test('Angular widths follow the fitted axes on rectangular pixels', async ({
    page,
}) => {
    await openFitting(
        page,
        new PlaywrightDevPage(page),
        'gaussian-rectangular.fits',
    );
    await formGroup(page, 'Region')
        .locator('select')
        .selectOption({ label: 'Image' });
    const text = await fitAndWait(page);
    const [g1] = await fittedComponents(page);
    // Allow 0.05 px for solver precision, as for the square-pixel pair.
    expectNear(g1.fwhm[0], 10, 0.05);
    expectNear(g1.fwhm[1], 20, 0.05);
    const widths = ['Major', 'Minor'].map((axis) => {
        const label = 'FWHM ' + axis + ' Axis';
        expect(
            text.split('\n').find((line) => line.startsWith(label)),
        ).toContain('(arcsec)');
        return resultNumbers(text, label)[0];
    });
    // 10 px * 1 arcsec/px and 20 px * 0.5 arcsec/px.
    for (const width of widths) expectNear(width, 10, 0.05);

    // The log lists the widths in px on their own, as they do not pair up with the axes on the sky.
    await page.getByRole('tab', { name: 'Full Log' }).click();
    const log = await page
        .getByTestId('image-fitting-full-log-tab')
        .innerText();
    const [along, across] = ['along', 'across'].map((direction) =>
        Number(
            log.match(
                new RegExp(`FWHM ${direction} PA\\s*= (\\S+) ± \\S+ \\(px\\)`),
            )?.[1],
        ),
    );
    expectNear(Math.min(along, across), 10, 0.05);
    expectNear(Math.max(along, across), 20, 0.05);
});

test('Automatic initial values ignore the locks of the manual ones', async ({
    page,
}) => {
    test.setTimeout(90000);
    const carta = new PlaywrightDevPage(page);
    const setup = async () => {
        await openFitting(page, carta, 'gaussian-rectangular.fits');
        await formGroup(page, 'Region')
            .locator('select')
            .selectOption({ label: 'Image' });
        for (const name of ['Model', 'Residual'])
            await fittingDialog(page)
                .getByRole('checkbox', { name })
                .check({ force: true });
    };
    const sample = async () => {
        await fitAndWait(page);
        await expect
            .poll(() => page.evaluate(() => (window as any).app.frames.length))
            .toBe(3);
        const names = await page.evaluate(() => {
            const f = (window as any).app.activeFrame;
            return [
                f.fittingModelImage.filename,
                f.fittingResidualImage.filename,
            ];
        });
        await carta.closeDialog('fitting-dialog');
        const values: number[] = [];
        for (const name of names) {
            await carta.selectMenuItem('View', ['Images', name]);
            await expect
                .poll(() =>
                    page.evaluate(
                        () => (window as any).app.activeFrame.filename,
                    ),
                )
                .toBe(name);
            for (const [x, y] of [
                [60, 50],
                [65, 50],
                [60, 60],
            ])
                values.push(await pixel(page, x, y, true));
        }
        return values;
    };
    await setup();
    const fresh = await sample();
    // Peak and two half-maximum samples of the analytic Gaussian.
    for (const [i, v] of [2, 1, 1, 0, 0, 0].entries())
        expect(fresh[i]).toBeCloseTo(v, 3);
    await setup();
    const fit = page.getByTestId('image-fitting-fit-button');
    await expect(fit).toBeEnabled();
    const auto = page.locator('.fitting-dialog .auto-switch');
    await auto.click();
    await page.evaluate(() => {
        const [component] = (window as any).app.imageFittingStore.components;
        component.setCenterX(32);
        component.setCenterY(32);
        component.setAmplitude(10);
        component.setFwhmX(10);
        component.setFwhmY(20);
        component.setPa(0);
    });
    await expect(fit).toBeEnabled();
    for (const name of [
        'center-x',
        'center-y',
        'amplitude',
        'fwhm-x',
        'fwhm-y',
        'pa',
    ])
        await page.getByTestId(`image-fitting-${name}-lock-button`).click();
    await expect(fit).toBeDisabled();
    await auto.click();
    await expect(fit).toBeEnabled();
    const recovered = await sample();
    for (const [i, v] of fresh.entries())
        expect(recovered[i]).toBeCloseTo(v, 5);
});

// carta-frontend #3327: the appended image measured its pixels on the image coordinates, which gave
// 206265 arcsec per pixel.
test('An image appended while image coordinates are shown keeps its angular sizes', async ({
    page,
}) => {
    test.setTimeout(90_000);
    page.setDefaultTimeout(10_000);
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.setTestPreferences();
    await carta.loadImage('single.fits');
    await page.getByTestId('viewer-div').hover();
    await page.getByTestId('overlay-coordinate-button').click();
    await page.getByRole('menuitem', { name: 'IMG', exact: true }).click();
    await expect
        .poll(() =>
            page.evaluate(
                () => (window as any).app.overlaySettings.isImgCoordinates,
            ),
        )
        .toBe(true);

    await carta.loadImage('gaussian-pair.fits', true);
    await expect
        .poll(() =>
            page.evaluate(
                () => (window as any).app.activeFrame.frameInfo.fileInfo.name,
            ),
        )
        .toBe('gaussian-pair.fits');
    await carta.selectMenuItem('View', 'Image Fitting');
    await formGroup(page, 'Region')
        .locator('select')
        .selectOption({ label: 'Image' });
    await setNumber(fittingDialog(page).getByPlaceholder('Offset'), 1);
    await setComponents(page, 2);
    const text = await fitAndWait(page);

    // A pixel is 1 arcsec. G1 is 4 x 8 pixels and G2 is 5 x 5 pixels.
    const widths = [
        ...text.matchAll(/FWHM M\w+ Axis = ([\d.]+) ± [\d.]+ \(arcsec\)/g),
    ]
        .map((match) => Number(match[1]))
        .sort((a, b) => a - b);
    expect(widths).toHaveLength(4);
    [4, 5, 5, 8].forEach((expected, index) =>
        expectNear(widths[index], expected, 0.05),
    );
});
