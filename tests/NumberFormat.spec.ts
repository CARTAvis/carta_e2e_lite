import { expect, test, type Page } from '../fixtures';
import { LayoutName, PlaywrightDevPage } from '../utilities';

async function moveCursorToPixel(page: Page, x: number, y: number) {
    const canvas = page
        .locator('.region-stage > .konvajs-content > canvas')
        .first();
    const box = (await canvas.boundingBox())!;
    const view = await page.evaluate(
        () => (window as any).app.activeFrame.requiredFrameView,
    );
    await page.mouse.move(
        box.x + ((x - view.xMin) / (view.xMax - view.xMin)) * box.width,
        box.y + ((view.yMax - y) / (view.yMax - view.yMin)) * box.height,
    );
}

// The preferences are kept in the test, so that parallel tests do not share them.
test.beforeEach(async ({ page }) => {
    const saved: Record<string, unknown> = {
        telemetryConsentShown: true,
        telemetryMode: 'none',
    };
    await page.route('**/database/preferences', async (route) => {
        const request = route.request();
        if (request.method() === 'PUT')
            Object.assign(saved, request.postDataJSON());
        await route.fulfill({
            json: { success: true, preferences: { ...saved } },
        });
    });
});

async function choose(page: Page, choices: Record<string, string>) {
    await page.getByTestId('preference-dialog-button').click();
    const dialog = page.getByRole('dialog', {
        name: 'Preferences',
        exact: true,
    });
    for (const [testId, value] of Object.entries(choices))
        await dialog.getByTestId(testId).selectOption(value);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toBeHidden();
}

test('The preferences change the digits and the notation of all shown values at once', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('dates-64bit.fits');
    await carta.applyLayout(LayoutName.Default);
    await carta.selectMenuItem('Widgets', 'Statistics Widget');
    const bar = page.getByTestId('viewer-cursor-info-bar');
    const profile = page.getByTestId('x-profiler-info');
    const mean = page
        .getByTestId('stats-0-content')
        .getByTestId('statistics-table')
        .locator('tbody tr')
        .filter({ has: page.getByRole('cell', { name: 'Mean', exact: true }) })
        .locator('td')
        .nth(1);
    // The mean of the dates 59000.500 to 59000.755 in steps of 0.001 d.
    const expectShown = async (value: string, meanValue: string) => {
        await moveCursorToPixel(page, 8, 8);
        await expect(bar).toContainText(`Value:  ${value} d`);
        await expect(profile).toContainText(`Image: 8 px, ${value}`);
        await expect(mean).toHaveText(`${meanValue} d`);
    };
    await expectShown('59000.636', '59000.6275');
    await choose(page, {
        'number-notation-select': 'scientific',
    });
    await expectShown('5.9000636e+4', '5.90006275e+4');
    await choose(page, { 'number-digits-select': '3' });
    await expectShown('5.90e+4', '5.90e+4');
    await choose(page, {
        'number-notation-select': 'decimal',
        'number-digits-select': '6',
    });
    await expectShown('59000.6', '59000.6');

    // The preferences are of the user, and stay after a reload.
    await page.reload();
    await expect
        .poll(() =>
            page.evaluate(() => {
                const store = (window as any).app?.preferenceStore;
                return [store?.numberNotation, store?.numberDigits];
            }),
        )
        .toEqual(['decimal', 6]);
});

test('Coordinates have more digits, and change between degrees and sexagesimal', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('HD163296_13CO_2-1_subimage.fits');
    await moveCursorToPixel(page, 100, 100);
    const bar = page.getByTestId('viewer-cursor-info-bar');
    const coordinates = async () => {
        const text = (await bar.innerText()).replace(/\s+/g, ' ');
        return {
            wcs: text.match(/WCS: \(([^,]*), ([^)]*)\)/)!.slice(1),
            image: text.match(/Image: \(([^,]*), ([^)]*)\)/)!.slice(1),
        };
    };
    const decimals = (text: string) => text.split('.')[1]?.length ?? 0;
    await expect(bar).toContainText('WCS: (');
    const before = await coordinates();
    expect(before.wcs[0]).toMatch(/^\d+:\d+:/);
    expect(before.image.map(decimals)).toEqual([0, 0]);

    await choose(page, { 'coordinate-digits-select': '2' });
    await expect
        .poll(async () => (await coordinates()).wcs.map(decimals))
        .toEqual(before.wcs.map((text) => decimals(text) + 2));
    expect((await coordinates()).image.map(decimals)).toEqual([2, 2]);

    const setFormat = async (format: string) => {
        await page.getByTestId('overlay-coordinate-button').click();
        await page.getByTestId(`coordinate-format-${format}`).click();
        await moveCursorToPixel(page, 100, 100);
    };
    await setFormat('degrees');
    await expect
        .poll(async () => Number((await coordinates()).wcs[0]))
        .toBeCloseTo(269.0886, 1);
    await setFormat('sexagesimal');
    await expect
        .poll(async () => (await coordinates()).wcs[0])
        .toMatch(/^17:56:/);
});

test('Offset coordinates do not offer a number format, because their unit follows the view', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('HD163296_13CO_2-1_subimage.fits');
    const button = page.getByTestId('overlay-coordinate-button');
    const formats = ['degrees', 'sexagesimal'].map((format) =>
        page.getByTestId(`coordinate-format-${format}`),
    );
    const offset = page.locator('.offset-switch');
    await button.click();
    for (const format of formats)
        await expect(format).not.toHaveClass(/bp6-disabled/);
    await offset.click();
    for (const format of formats) {
        await expect(format).toHaveClass(/bp6-disabled/);
        await expect(format.locator('.bp6-icon-tick')).toHaveCount(0);
    }
    await offset.click();
    for (const format of formats)
        await expect(format).not.toHaveClass(/bp6-disabled/);
    await expect(formats[1].locator('.bp6-icon-tick')).toHaveCount(1);
});
