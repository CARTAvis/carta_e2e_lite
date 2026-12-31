import { expect, test, type Page } from '../fixtures';
import { fixtureBrowserPath, PlaywrightDevPage } from '../utilities';

/** From `test_data/create-camera-star.mjs` */
const STAR = { x: 52.3, y: 48.6, sum: 20000, sky: 100, noise: 3, gain: 1.5 };
const RADIUS = 9;

/** Opens an image with circles, the last one active, and then the photometry widget. */
async function openPhotometry(
    page: Page,
    file: string,
    circles: { name: string; x: number; y: number; radius: number }[],
) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await page.evaluate(
        async ([folder, file, circles]) => {
            const { app } = window as any;
            app.fileBrowserStore.hideFileBrowser();
            await app.appendFile(folder, file, '', false, true, true);
            const { regionSet } = app.activeFrame;
            for (const { name, x, y, radius } of circles) {
                const region = regionSet.addEllipticalRegion(
                    { x, y },
                    radius,
                    radius,
                );
                region.setName(name);
                regionSet.setFocusedRegion(region);
            }
            app.widgetsStore.CARTAWidgets.get('Photometry').onClick();
        },
        [fixtureBrowserPath, file, circles] as const,
    );
    await expect(page.locator('.photometry-widget')).toBeVisible();
    return carta;
}

const STAR_CIRCLES = [
    { name: 'Empty', x: 20, y: 20, radius: 12 },
    // A pixel beside the star
    { name: 'Star', x: STAR.x + 1, y: STAR.y, radius: RADIUS },
];

const openSettings = (page: Page) =>
    page.getByTestId(/^photometry-\d+-header-settings-button$/).click();

/** The measurement of the chosen source in the first image, after the last change of the settings */
const measurement = (page: Page) =>
    page.evaluate(() => {
        const [widget] = (
            window as any
        ).app.widgetsStore.photometryWidgets.values();
        const { samples, progress } = widget.source;
        const [{ value, error, unit, isOutdated, point }] = samples;
        return isOutdated || progress !== undefined || value === undefined
            ? undefined
            : { value, error, unit, background: point.aperture?.background };
    });

async function measured(page: Page, check: (value: number) => boolean) {
    await expect
        .poll(async () => check((await measurement(page))?.value ?? NaN))
        .toBe(true);
    return (await measurement(page))!;
}
const isNear = (expected: number, tolerance: number) => (value: number) =>
    Math.abs(value - expected) < tolerance;

/** The circles that the image shows for the measurement: their middle in pixels of the image, their radius, and whether they are dashed */
const drawnCircles = (page: Page) =>
    page.evaluate(() => {
        const { app, Konva } = window as any;
        const lines = Konva.stages.flatMap((stage: any) =>
            stage.find(
                (node: any) =>
                    node.className === 'Line' &&
                    node.closed() &&
                    node.points().length === 120,
            ),
        );
        const [region] = app.activeFrame.regionSet.regions.slice(-1);
        const circles = lines.map((line: any) => {
            const points: number[] = line.points();
            const xs = points.filter((_, i) => i % 2 === 0);
            const ys = points.filter((_, i) => i % 2 === 1);
            return {
                x: (Math.max(...xs) + Math.min(...xs)) / 2,
                width: Math.max(...xs) - Math.min(...xs),
                height: Math.max(...ys) - Math.min(...ys),
                isDashed: !!line.dash()?.length,
            };
        });
        return { circles, radius: region.size.x };
    });

test('A star in an image without a beam is an aperture with a ring, which the image shows', async ({
    page,
}) => {
    await openPhotometry(page, 'camera-star.fits', STAR_CIRCLES);
    const method = page.getByTestId('photometry-method');
    await expect(method.locator('option:checked')).toHaveText(
        'Automatic (aperture)',
    );
    // The noise of the pixels in the circle, and of the median of the ring
    const area = Math.PI * RADIUS ** 2;
    const expected =
        STAR.noise *
        Math.sqrt(area + (Math.PI / 2) * (area / (2.5 ** 2 - 1.5 ** 2)));
    const first = await measured(page, isNear(STAR.sum, 5 * expected));
    expect(first.unit).toBe('DN');
    expect(Math.abs(first.background! - STAR.sky)).toBeLessThan(1);
    expect(first.error! / expected).toBeCloseTo(1, 0);
    await expect(page.getByTestId('photometry-sources-row')).toContainText(
        /StarAperture.*100/,
    );

    // Around the star, and not around the middle of the region
    const { circles } = await drawnCircles(page);
    expect(circles.map(({ isDashed }: any) => isDashed)).toEqual([
        false,
        true,
        true,
    ]);
    const [aperture, inner, outer] = circles;
    expect(aperture.width / aperture.height).toBeCloseTo(1, 2);
    expect(inner.width / aperture.width).toBeCloseTo(1.5, 2);
    expect(outer.width / aperture.width).toBeCloseTo(2.5, 2);
    expect(inner.x).toBeCloseTo(aperture.x, 1);
    const moved = await page.evaluate(() => {
        const [widget] = (
            window as any
        ).app.widgetsStore.photometryWidgets.values();
        return widget.source.samples[0].point.aperture.position;
    });
    expect(Math.hypot(moved.x - STAR.x, moved.y - STAR.y)).toBeLessThan(0.1);

    // The gain of the header is only a hint.
    const warnings = page.getByTestId('photometry-warnings');
    await expect(warnings).toHaveText('1');
    await openSettings(page);
    const hint = page.getByTestId('photometry-gain-hint');
    await expect(hint).toContainText('GAIN = 1.5');
    const gain = page.getByTestId('photometry-gain');
    await expect(gain).toHaveValue('');
    await gain.fill(`${STAR.gain}`);
    await gain.press('Enter');
    await expect(hint).toBeHidden();
    await expect(warnings).toBeHidden();
    await expect
        .poll(async () => (await measurement(page))?.error ?? 0)
        .toBeGreaterThan(2 * first.error!);
    const photons = Math.hypot(first.error!, Math.sqrt(STAR.sum / STAR.gain));
    expect((await measurement(page))!.error! / photons).toBeCloseTo(1, 1);
});

test('The background of an aperture can be a region, or stay in the sum, also after a workspace', async ({
    page,
}) => {
    const name = `e2e-photometry-${test.info().workerIndex}-${Date.now()}`;
    const carta = await openPhotometry(page, 'camera-star.fits', STAR_CIRCLES);
    await measured(page, isNear(STAR.sum, 500));
    await openSettings(page);
    const background = page.getByTestId('photometry-aperture-background');
    await background.selectOption({ label: 'None' });
    const area = Math.PI * RADIUS ** 2;
    await measured(page, isNear(STAR.sum + STAR.sky * area, 500));

    await background.selectOption({ label: 'A region' });
    await expect(page.getByTestId('photometry-status')).toHaveText(
        'Choose the region of the background in the settings.',
    );
    await page
        .getByTestId('photometry-background-region')
        .selectOption({ label: 'Empty' });
    await page
        .getByTestId('photometry-background-statistic')
        .selectOption({ label: 'Mean' });
    const byRegion = await measured(page, isNear(STAR.sum, 500));
    expect(Math.abs(byRegion.background! - STAR.sky)).toBeLessThan(1);

    const run = (code: string) =>
        page.evaluate(
            (code) =>
                new Function('app', `return ${code}`)((window as any).app),
            code,
        );
    try {
        expect(await run(`app.saveWorkspace('${name}')`)).toBe(true);
        await carta.goto();
        await run(`app.loadWorkspace('${name}')`);
        await expect(page.locator('.photometry-widget')).toBeVisible({
            timeout: 20_000,
        });
        expect(await measured(page, isNear(STAR.sum, 500))).toEqual(byRegion);
        await openSettings(page);
        await expect(background).toHaveValue('region');
        await expect(
            page
                .getByTestId('photometry-background-region')
                .locator('option:checked'),
        ).toHaveText('Empty');
    } finally {
        await run(`app.apiService.clearWorkspace('${name}')`);
    }
});

test('An image with a beam has a point source, and a computed polarization says what to measure', async ({
    page,
}) => {
    await openPhotometry(
        page,
        'IRCp10216_sci.spw0.cube.IQUV.manual.pbcor.subimage.fits',
        [{ name: 'Star', x: 11, y: 11, radius: 5 }],
    );
    const method = page.getByTestId('photometry-method');
    await expect(method.locator('option:checked')).toHaveText(
        'Automatic (point source)',
    );
    const reason =
        'The noise of a computed polarization is not around 0, so its brightness would be wrong. Measure Q and U instead.';
    const status = page.getByTestId('photometry-status');
    await page
        .getByTestId('photometry-polarization')
        .selectOption({ label: 'Plinear' });
    await expect(status).toContainText(reason);
    await method.selectOption({ label: 'Aperture' });
    await expect(status).toContainText(reason);
    await page
        .getByTestId('photometry-sources-row')
        .locator('.bp6-icon-warning-sign')
        .hover();
    await expect(page.locator('.photometry-note')).toHaveText(reason);
});

test('The widget docked in the layout keeps its measurement, its settings and the drawing', async ({
    page,
}, testInfo) => {
    await openPhotometry(page, 'camera-star.fits', STAR_CIRCLES);
    const floating = await measured(page, isNear(STAR.sum, 500));
    const box = (await page
        .locator('.flexlayout__tabset')
        .filter({
            has: page.locator('.flexlayout__tab_button', {
                hasText: 'Render Configuration',
            }),
        })
        .boundingBox())!;
    // The user drags the pin onto the middle of the other widget.
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.getByTestId(/^photometry-\d+-header-dock-button$/).hover();
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 20 });
    await page.mouse.move(x + 5, y + 5, { steps: 5 });
    await page.mouse.up();
    await expect(page.locator('.floating-widget')).toHaveCount(0);
    const widget = page.locator('.flexlayout__tab .photometry-widget');
    await expect(widget).toBeVisible();

    expect(await measured(page, isNear(STAR.sum, 500))).toEqual(floating);
    await expect(page.getByTestId('photometry-method')).toBeVisible();
    await expect(page.getByTestId('photometry-status')).toBeVisible();
    expect((await drawnCircles(page)).circles).toHaveLength(3);
    await page.screenshot({ path: testInfo.outputPath('docked.png') });

    await page.getByTestId('photometry-view-images').click();
    await expect(page.getByTestId('photometry-images-row')).toHaveCount(1);
    await page.getByTestId('photometry-method').selectOption('aperture');
    await page.getByTestId(/^photometry-\d+-header-settings-button$/).click();
    const outer = page.getByTestId('photometry-ring-outer');
    await outer.fill('4');
    await outer.press('Enter');
    // The image follows the ring that the user types.
    await expect
        .poll(async () => {
            const [aperture, , ring] = (await drawnCircles(page)).circles;
            return ring && Math.round((100 * ring.width) / aperture.width);
        })
        .toBe(400);
});
