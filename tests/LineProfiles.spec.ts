import { expect, test, type Page } from '../fixtures';
import { PlaywrightDevPage } from '../utilities';

// cube.fits channel 0: pixel (x, y) = 1 + y/16, except column x = 2 which is
// -2 * (1 + y/16). Row 8 is therefore 1.5 everywhere except -3 at x = 2.
const row8 = (x: number) => (x === 2 ? -3 : 1.5);
const cube = (x: number, y: number) => (x === 2 ? -2 : 1) * (1 + y / 16);

// Region 1: horizontal line (0, 8) -> (6, 8).
// Region 2: polyline (3, 2) -> (3, 10) -> (10, 10).
async function setup(page: Page) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    await page.evaluate(async () => {
        const regionSet = (window as any).app.activeFrame.regionSet;
        await regionSet.addRegionAsync(1, [
            { x: 0, y: 8 },
            { x: 6, y: 8 },
        ]);
        await regionSet.addRegionAsync(2, [
            { x: 3, y: 2 },
            { x: 3, y: 10 },
            { x: 10, y: 10 },
        ]);
    });
    await page.locator('#SpatialProfilerButton').click();
    return carta;
}

const widget = (page: Page) => page.getByTestId('spatial-profiler-0-content');

async function profile(page: Page, regionId: number) {
    return page.evaluate((id) => {
        const app = (window as any).app;
        const store = app.spatialProfiles.get(
            `${app.activeFrame.frameInfo.fileId}-${id}`,
        );
        if (!store) return [];
        const entries = Array.from(store.profiles.values()) as any[];
        return entries.length
            ? (Array.from(entries[0].values ?? []) as number[]).map(
                  (v) => Math.round(v * 1e6) / 1e6,
              )
            : [];
    }, regionId);
}

async function selectRegion(page: Page, label: string) {
    await widget(page).getByTestId('region-dropdown').selectOption({ label });
    await expect(
        page.getByTestId('spatial-profiler-0-header-title'),
    ).toContainText(label.replace('Region ', 'Region #'));
}

async function setWidth(page: Page, width: number) {
    await page.getByTestId('spatial-profiler-0-header-settings-button').click();
    const settings = page.getByTestId(
        'spatial-profiler-0-floating-settings-0-content',
    );
    await page.getByRole('tab', { name: 'Computation' }).click();
    const input = settings.getByRole('spinbutton');
    await input.fill(String(width));
    await input.press('Enter');
    return { settings, input };
}

test.describe('Line and polyline spatial profiles', () => {
    test.setTimeout(60_000);

    test('Line and polyline regions plot their sampled pixels and expose the width control', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        await setup(page);

        // A line samples one value per pixel. CARTA orders line samples from
        // the end point back to the start point (x = 6 ... 0).
        await selectRegion(page, 'Region 1');
        const { settings, input } = await setWidth(page, 1);
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.activeFrame.regionSet.regions.find(
                            (r: any) => r.regionId === 1,
                        ).lineRegionSampleWidth,
                ),
            )
            .toBe(1);
        const line = [6, 5, 4, 3, 2, 1, 0].map(row8);
        await expect.poll(() => profile(page, 1)).toEqual(line);

        // Width is limited to 1..20; out-of-range input is rejected.
        for (const invalid of ['0', '21']) {
            await input.fill(invalid);
            await input.press('Enter');
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            (
                                window as any
                            ).app.activeFrame.regionSet.regions.find(
                                (r: any) => r.regionId === 1,
                            ).lineRegionSampleWidth,
                    ),
                )
                .toBe(1);
        }
        await page
            .getByTestId(
                'spatial-profiler-0-floating-settings-0-header-close-button',
            )
            .click();
        await expect(settings).toBeHidden();
        const plot = widget(page).locator('.profile-plot');
        await expect(plot).toHaveScreenshot('line-profile-width-1.png', {
            maxDiffPixelRatio: 0.02,
        });

        // A polyline samples its segments in order: up column 3, then along row 10.
        await selectRegion(page, 'Region 2');
        await setWidth(page, 1);
        const polyline = [
            ...[2, 3, 4, 5, 6, 7, 8, 9, 10].map((y) => cube(3, y)),
            ...[4, 5, 6, 7, 8, 9, 10].map((x) => cube(x, 10)),
        ].map((v) => Math.round(v * 1e6) / 1e6);
        await expect.poll(() => profile(page, 2)).toEqual(polyline);
        await page
            .getByTestId(
                'spatial-profiler-0-floating-settings-0-header-close-button',
            )
            .click();
        await expect(plot).toHaveScreenshot('polyline-profile-width-1.png', {
            maxDiffPixelRatio: 0.02,
        });

        // Width is stored per region: the line keeps 1 after the polyline
        // change, and a new polyline starts at the default of 3.
        await selectRegion(page, 'Region 1');
        await page
            .getByTestId('spatial-profiler-0-header-settings-button')
            .click();
        await page.getByRole('tab', { name: 'Computation' }).click();
        await expect(
            page
                .getByTestId('spatial-profiler-0-floating-settings-0-content')
                .getByRole('spinbutton'),
        ).toHaveValue('1');
        expect(
            await page.evaluate(async () => {
                const regionSet = (window as any).app.activeFrame.regionSet;
                const region = await regionSet.addRegionAsync(2, [
                    { x: 1, y: 1 },
                    { x: 5, y: 5 },
                    { x: 9, y: 1 },
                ]);
                return region.lineRegionSampleWidth;
            }),
        ).toBe(3);
    });

    test('Line width averages pixels across the line', async ({ page }) => {
        // Known backend defect: LineBoxRegions::GetFixedPixelRegions builds each
        // sample box as (line_width, height) rotated by the line angle, so the
        // width lies along the line. Width 3 then blurs the -3 at x = 2 into
        // its neighbours along row 8 ([1.5, 1.5, 1.5, 0, 0, 0, 1.5]) instead of
        // averaging rows 7-9, which keeps -3. Remove test.fail when fixed.
        test.fail();
        page.setDefaultTimeout(10_000);
        await setup(page);
        await selectRegion(page, 'Region 1');
        await setWidth(page, 3);
        // Rows 7, 8, 9 average to row 8 because values are linear in y.
        await expect
            .poll(() => profile(page, 1))
            .toEqual([6, 5, 4, 3, 2, 1, 0].map(row8));
    });
});

test('Mean/RMS of a smoothed line profile covers the zoomed samples only', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    // The line runs along column 5, so its samples are 1 + y/16 for y = 8 ... 0.
    await page.evaluate(async () => {
        const { regionSet } = (window as any).app.activeFrame;
        const region = await regionSet.addRegionAsync(1, [
            { x: 5, y: 0 },
            { x: 5, y: 8 },
        ]);
        region.setLineRegionSampleWidth(1);
    });
    await page.locator('#SpatialProfilerButton').click();
    await selectRegion(page, 'Region 1');
    const samples = [8, 7, 6, 5, 4, 3, 2, 1, 0].map((y) => cube(5, y));
    await expect.poll(() => profile(page, 1)).toEqual(samples);

    // A boxcar keeps the samples of a straight slope. Zoom to y = 4, 3, 2.
    await page.evaluate(() => {
        const store = (
            window as any
        ).app.widgetsStore.spatialProfileWidgets.get('spatial-profiler-0');
        store.smoothingStore.setType('Boxcar');
        store.smoothingStore.setBoxcarSize(3);
        store.setMeanRmsVisible(true);
    });
    const x = await page.evaluate(() => {
        const { app } = window as any;
        const [profile] = app.spatialProfiles
            .get(`${app.activeFrame.frameInfo.fileId}-1`)
            .profiles.values();
        const { crpix, cdelt } = profile.lineAxis;
        return [4, 6].map((index) => (index - crpix) * cdelt);
    });
    await page.evaluate(
        ([min, max]) =>
            (window as any).app.widgetsStore.spatialProfileWidgets
                .get('spatial-profiler-0')
                .setXBounds(Math.min(min, max), Math.max(min, max)),
        x,
    );
    // The mean is 1 + 3/16, and the RMS is sqrt(2/3)/16.
    await expect(widget(page)).toContainText('Mean/RMS: 1.19 / 5.1e-2');
});
