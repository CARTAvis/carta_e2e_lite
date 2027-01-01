import { readFileSync } from 'node:fs';

import { expect, test, type Page } from '../fixtures';
import { fixtureBrowserPath, PlaywrightDevPage } from '../utilities';

/**
 * J0423-0120 on ten days. The brightness is that of a source with the shape of the beam at pixel (150, 150) of 2022-01-07, from a program of
 * its own with numpy and astropy: the fit within 1.5 beams, and the error from the noise between 2 and 5 beams. `max` is the largest pixel of a circle of 20 pixels there.
 */
const EPOCHS = [
    { date: '2015-05-24', flux: 0.96071, error: 0.001541, max: 0.9235039 },
    { date: '2015-07-22', flux: 1.147211, error: 0.000415, max: 1.1608959 },
    { date: '2017-07-23', flux: 0.758275, error: 0.000179, max: 0.7581685 },
    { date: '2018-07-13', flux: 2.411593, error: 0.000533, max: 2.4106736 },
    { date: '2019-06-06', flux: 2.149178, error: 0.000276, max: 2.149194 },
    { date: '2020-03-17', flux: 1.826311, error: 0.000744, max: 1.8255513 },
    { date: '2022-01-07', flux: 3.48184, error: 0.000935, max: 3.4816887 },
    { date: '2022-12-24', flux: 2.561083, error: 0.000376, max: 2.5618379 },
    { date: '2024-08-13', flux: 3.504992, error: 0.000828, max: 3.5052781 },
    { date: '2024-10-29', flux: 3.733184, error: 0.00056, max: 3.7296143 },
];
/** The image that has the region */
const REFERENCE = 6;
const fileOf = (date: string) => `J0423-0120_${date}.fits`;

const widget = (page: Page) => page.locator('.light-curve-widget');
const method = (page: Page) => page.getByTestId('photometry-method');

/** What the description behind "Details" says of the selected curve, such as its "Position" */
const detail = (page: Page, name: string) =>
    page.evaluate((name) => {
        const { app } = window as any;
        const [store] = app.widgetsStore.lightCurveWidgets.values();
        return new Map<string, string>(store.details).get(name) ?? '';
    }, name);

/** The points of the first light curve widget: the day, the value and the error of each time, or why there is no value */
const points = (page: Page, curve = 0) =>
    page.evaluate((curve) => {
        const { app } = window as any;
        const [store] = app.widgetsStore.lightCurveWidgets.values();
        return store.curves[curve].source.samples.map(
            ({ element, value, error, unit, problem, isOutdated }: any) => ({
                date: element.isoUtc.slice(0, 10),
                value: isOutdated ? undefined : value,
                error,
                unit,
                problem,
            }),
        ) as {
            date: string;
            value?: number;
            error?: number;
            unit: string;
            problem?: string;
        }[];
    }, curve);

/** Waits until all days have a value, and returns the points. */
async function measured(page: Page, curve = 0) {
    await expect
        .poll(
            async () =>
                (await points(page, curve)).map(({ date, value, problem }) =>
                    value === undefined ? `${date}: ${problem}` : date,
                ),
            { timeout: 20_000 },
        )
        .toEqual(EPOCHS.map(({ date }) => date));
    return points(page, curve);
}

/** Opens the ten images as a time series, with a circle on the source or beside it in one of them, and then the widget from the toolbar. */
async function openCurve(
    page: Page,
    { center = { x: 150, y: 150 }, radius = 20 } = {},
) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await page.evaluate(
        async ([folder, files, reference, center, radius]) => {
            const { app } = window as any;
            app.fileBrowserStore.hideFileBrowser();
            app.widgetsStore.selectDockedWidgetTab('animator');
            for (const file of files)
                await app.appendFile(folder, file, '', false, true, true);
            app.setTimeSeriesMembers(app.frames, true);
            const frame = app.frames[reference];
            app.updateActiveImageByFrame(frame);
            const region = frame.regionSet.addEllipticalRegion(
                center,
                radius,
                radius,
            );
            region.setName('Quasar');
            frame.regionSet.setFocusedRegion(region);
        },
        [
            fixtureBrowserPath + '/time_series',
            EPOCHS.map(({ date }) => fileOf(date)),
            REFERENCE,
            center,
            radius,
        ] as const,
    );
    await page.locator('#LightCurveButton').click();
    await expect(widget(page)).toBeVisible();
    return carta;
}

const openPhotometry = async (page: Page) => {
    await page.getByTestId('light-curve-photometry').click();
    await expect(page.locator('.photometry-widget')).toBeVisible();
};

/** Changes something in the photometry widget, and closes it, because it can cover the curve. The sources stay. */
async function inPhotometry(page: Page, change: () => Promise<unknown>) {
    await openPhotometry(page);
    await change();
    // A tooltip can cover the button to close the widget.
    await page.mouse.move(0, 0);
    await expect(page.locator('.bp6-tooltip')).toBeHidden();
    await page.getByTestId(/^photometry-\d+-header-close-button$/).click();
    await expect(page.locator('.photometry-widget')).toBeHidden();
}

const openPhotometrySettings = (page: Page) =>
    page.getByTestId(/^photometry-\d+-header-settings-button$/).click();

const chooseMethod = (page: Page, label: string) =>
    inPhotometry(page, () => method(page).selectOption({ label }));

const chooseRegion = (page: Page) =>
    inPhotometry(page, () =>
        page.getByTestId('photometry-region').selectOption({ label: 'Quasar' }),
    );

/** Chooses where the source is measured. */
const choosePosition = (page: Page, label: 'Automatic' | 'Region center') =>
    inPhotometry(page, async () => {
        await openPhotometrySettings(page);
        await page.getByTestId('photometry-position').selectOption({ label });
        await page.mouse.move(0, 0);
        await expect(page.locator('.bp6-tooltip')).toBeHidden();
        await page
            .getByTestId(/floating-settings-\d+-header-close-button$/)
            .click();
    });

/** Moves the pointer over the plot until the line below it tells the day. */
async function pointAt(page: Page, date: string) {
    const box = (await widget(page)
        .locator('.light-curve-plot')
        .boundingBox())!;
    const sample = page.getByTestId('light-curve-sample');
    for (let x = box.x + 40; x < box.x + box.width - 5; x += 8) {
        await page.mouse.move(x, box.y + box.height / 3);
        if ((await sample.textContent())?.startsWith(date)) return;
    }
    throw new Error(`No place of the plot tells ${date}`);
}

test.setTimeout(90_000);

test('The light curve of a point source has the brightness and the error of each day, at the same place of the sky', async ({
    page,
}) => {
    await openCurve(page);
    await choosePosition(page, 'Region center');
    await expect
        .poll(() => detail(page, 'Position'))
        .toBe('The center of Quasar');
    const curve = await measured(page);
    // The progress of the curve is not that of the file browser, which hides the regions.
    expect(
        await page.evaluate(
            () => (window as any).app.fileBrowserStore.isLoadingDialogOpen,
        ),
    ).toBe(false);
    EPOCHS.forEach(({ date, flux, error }, i) => {
        expect(curve[i].unit, date).toBe('Jy');
        expect(curve[i].value! / flux, `${date}: brightness`).toBeCloseTo(1, 3);
        // The program and the backend can take other pixels as outliers of the noise.
        expect(
            Math.abs(curve[i].error! / error - 1),
            `${date}: error`,
        ).toBeLessThan(0.1);
    });
    await page.getByTestId('light-curve-details-button').click();
    const details = page.getByTestId('light-curve-details');
    for (const text of [
        'Point source in Quasar',
        'The center of Quasar',
        'From the noise at 2 to 5 beams. The calibration error is not included.',
        '219.548 to 266.325 GHz',
        '10 of 10 have a value.',
        'The images have different frequencies.',
    ])
        await expect(details.getByText(text)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(details).toBeHidden();
    // From the values and errors above, with numpy: the errors are much smaller than the changes.
    const variability = page.getByTestId('light-curve-variability');
    await expect(variability).toContainText(
        /^mean 2\.25 Jy · scatter 48% \(V\) · η 6\.7 × 10⁶$/,
    );
    await page.getByTestId('light-curve-warnings').hover();
    await expect(
        page.getByText('The images have different frequencies.'),
    ).toBeVisible();
});

test('The source is found in a circle beside it, and measured there on all days', async ({
    page,
}) => {
    // 0.47 arcsec from the source. The sharpest image has a beam of 0.02 arcsec.
    await openCurve(page, { center: { x: 155, y: 153 }, radius: 15 });
    const warnings = page.getByTestId('light-curve-warnings');
    await expect
        .poll(() => detail(page, 'Position'))
        .toBe('Automatic: one position for all times, from 10 times');
    const curve = await measured(page);
    // The expected values are of a pixel center, which is 0.1 pixels or less beside the source.
    EPOCHS.forEach(({ date, flux }, i) =>
        expect(
            Math.abs(curve[i].value! / flux - 1),
            `${date}: brightness`,
        ).toBeLessThan(0.003),
    );

    const sharp = EPOCHS.findIndex(({ date }) => date === '2019-06-06');
    await choosePosition(page, 'Region center');
    await expect
        .poll(() => detail(page, 'Position'))
        .toBe('The center of Quasar');
    await expect
        .poll(async () => Math.abs((await points(page))[sharp].value ?? 9))
        .toBeLessThan(0.01);
    // The warning names the days, and the text of a day says it too.
    await warnings.hover();
    await expect(
        page.getByText(
            /^At \d+ times \(20[\d-]+ [\d:.]+, .*\), the source does not look like a single point/,
        ),
    ).toBeVisible();
    const before = await page.evaluate(
        () => (window as any).app.timeSeriesStore.currentIndex,
    );
    const doubtful = await page.evaluate(() => {
        const { widgetsStore, timeSeriesStore } = (window as any).app;
        const [widget] = widgetsStore.lightCurveWidgets.values();
        const isDoubtful = ({ point }: any) =>
            point.pointSource.residualRatio > 1.5 &&
            point.pointSource.residualRatio * point.pointSource.rms >
                0.02 * Math.abs(point.pointSource.peak);
        const index = widget.selectedCurve.source.samples.findIndex(isDoubtful);
        timeSeriesStore.setIndex(index);
        return index;
    });
    expect(doubtful).toBeGreaterThan(-1);
    await page.mouse.move(0, 0);
    await expect(page.getByTestId('light-curve-sample')).toContainText(
        EPOCHS[doubtful].date,
    );
    await expect(page.getByTestId('light-curve-sample')).toContainText(
        'does not look like a single point',
    );
    await page.evaluate(
        (index) => (window as any).app.timeSeriesStore.setIndex(index),
        before,
    );
    await choosePosition(page, 'Automatic');
    await expect.poll(async () => await points(page)).toEqual(curve);

    // Nothing is in this part of the sky.
    await page.evaluate(() => {
        const { app } = window as any;
        app.activeFrame.regionSet.focusedRegion.setCenter({ x: 210, y: 210 });
    });
    await expect
        .poll(() => detail(page, 'Position'))
        .toBe('The center of Quasar');
    // The icon goes away during the measurement. A pointer that stays there does not open its text again.
    await expect(async () => {
        await page.mouse.move(0, 0);
        await warnings.hover({ timeout: 1000 });
        await expect(
            page.getByText('No source in the region is bright enough'),
        ).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
});

test('The pixels of the region give the largest value of each day, and the sum gives the flux density', async ({
    page,
}) => {
    await openCurve(page);
    await chooseMethod(page, 'Maximum');
    let curve = await measured(page);
    EPOCHS.forEach(({ date, max }, i) => {
        expect(curve[i].unit, date).toBe('Jy/beam');
        expect(curve[i].value, date).toBeCloseTo(max, 6);
    });

    await chooseMethod(page, 'Aperture');
    await expect
        .poll(async () => (await points(page))[REFERENCE].unit)
        .toBe('Jy');
    curve = await measured(page);
    // Of images whose beam is much smaller than the circle. The pixels on its edge are hardly brighter than the noise.
    for (const [date, flux] of [
        ['2020-03-17', 1.84901],
        ['2022-01-07', 3.51193],
        ['2024-08-13', 3.50039],
    ] as const) {
        const { value } = curve.find((point) => point.date === date)!;
        expect(Math.abs(value! / flux - 1), date).toBeLessThan(0.01);
    }
});

test('A click on a point shows its image, and the curve stays that of the region', async ({
    page,
}) => {
    await openCurve(page);
    const before = await measured(page);
    await pointAt(page, '2018-07-13');
    await expect(page.getByTestId('light-curve-sample')).toContainText(
        fileOf('2018-07-13'),
    );
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.getByTestId('image-view-header-title')).toHaveText(
        fileOf('2018-07-13'),
    );
    // Longer than the wait of the widget after a change
    await page.waitForTimeout(1000);
    expect(await measured(page)).toEqual(before);
    expect(await detail(page, 'Measured')).toBe('Point source in Quasar');
});

test('The table has all days, also one that is not used, and says how they were measured', async ({
    page,
}) => {
    await openCurve(page);
    const curve = await measured(page);
    await page.getByTestId('light-curve-hide').click();
    await expect(page.getByTestId('light-curve-sample')).toContainText(
        'not used',
    );
    await widget(page).locator('.light-curve-plot').hover();
    const download = page.waitForEvent('download');
    await widget(page).locator('a:has([data-icon="th"])').click();
    const text = readFileSync((await (await download).path())!, 'utf8');
    const lines = text.split('\n').filter((line) => line);
    const comments = lines.filter((line) => line.startsWith('#'));
    const names = comments.at(-1)!.slice(2).split('\t');
    const rows = lines
        .filter((line) => !line.startsWith('#'))
        .map((line) => {
            const cells = line.split('\t');
            return Object.fromEntries(names.map((name, i) => [name, cells[i]]));
        });
    expect(comments.join('\n')).toContain(
        'Position: Automatic: one position for all times, from 10 times',
    );
    expect(
        rows.map(({ image, time_utc, value, error, unit, used }) => [
            image,
            time_utc.slice(0, 10),
            Number(value),
            Number(error),
            unit,
            used,
        ]),
    ).toEqual(
        curve.map(({ date, value, error }, i) => [
            fileOf(date),
            date,
            value,
            error,
            'Jy',
            i === REFERENCE ? '0' : '1',
        ]),
    );
});

test('Photometry lists the days, where one is left out, shown on the image and found by its value', async ({
    page,
}) => {
    await openCurve(page);
    const curve = await measured(page);
    await openPhotometry(page);
    // One source is in the image on the screen.
    const source = page.getByTestId('photometry-sources-row');
    await expect(source).toHaveCount(1);
    await expect(source).toContainText('QuasarPoint source3.4');
    await page.getByTestId('photometry-view-images').click();
    const rows = page.getByTestId('photometry-images-row');
    await expect(rows).toHaveCount(EPOCHS.length);
    await expect(rows.nth(REFERENCE)).toHaveClass(/current/);
    await expect(rows.nth(REFERENCE)).toContainText(
        fileOf(EPOCHS[REFERENCE].date),
    );

    await page.getByRole('button', { name: 'Value' }).click();
    const byValue = curve.toSorted((a, b) => b.value! - a.value!);
    for (const [i, { date }] of byValue.entries())
        await expect(rows.nth(i)).toContainText(date);

    const faintest = byValue.at(-1)!.date;
    // The box itself is transparent, and the drawn one is over it.
    await rows
        .last()
        .getByRole('checkbox', { name: `Use ${faintest}` })
        .uncheck({ force: true });
    // Hiding a day does not go to its image.
    await expect(rows.nth(2)).toHaveClass(/current/);
    await rows.last().getByText(faintest).first().click();
    await expect(rows.last()).toHaveClass(/current/);
    const status = page.getByTestId('photometry-status');
    await expect(status).toHaveText(
        'Quasar · 10 of 10 images have a value, 1 is not used',
    );
    await expect(page.getByTestId('light-curve-sample')).toContainText(
        'not used',
    );
    await rows.last().getByRole('checkbox').check({ force: true });
    await expect(status).toHaveText('Quasar · 10 of 10 images have a value');
    await expect(page.getByTestId('light-curve-sample')).not.toContainText(
        'not used',
    );
});

test('The ring for the noise can be changed, and gives other errors for the same values', async ({
    page,
}) => {
    await openCurve(page);
    const before = await measured(page);
    await openPhotometry(page);
    await openPhotometrySettings(page);
    await page.getByTestId('photometry-noise-outer').fill('10');
    await expect
        .poll(() => detail(page, 'Errors'))
        .toContain('noise at 2 to 10 beams');
    await expect
        .poll(async () => (await points(page))[0].error)
        .not.toBe(before[0].error);
    const after = await measured(page);
    after.forEach(({ value, error }, i) => {
        expect(value! / before[i].value!).toBeCloseTo(1, 3);
        expect(error).toBeGreaterThan(0);
    });
    // The ring cannot begin among the pixels of the fit.
    await page.getByTestId('photometry-noise-inner').fill('1');
    await page.getByTestId('photometry-noise-inner').blur();
    await expect(page.getByTestId('photometry-noise-inner')).toHaveValue('2');
});

test('A nearby source is fitted too, and the pixels of a nearby region are left out', async ({
    page,
}) => {
    // About one beam of these days beside the quasar
    const days = ['2022-01-07', '2024-08-13'];
    /** The largest and the smallest value of these days without its sign, when all days are measured */
    const range = async () => {
        await measured(page);
        const values = (await points(page))
            .filter(({ date }) => days.includes(date))
            .map(({ value }) => Math.abs(value ?? NaN));
        return [Math.min(...values), Math.max(...values)];
    };
    await openCurve(page, { center: { x: 145, y: 150 }, radius: 4 });
    await choosePosition(page, 'Region center');
    await expect.poll(async () => (await range())[0]).toBeGreaterThan(0.5);

    await page.evaluate(() => {
        const { regionSet } = (window as any).app.activeFrame;
        regionSet
            .addRectangularRegion({ x: 190, y: 150 }, 20, 20)
            .setName('Corner');
        // About a quarter of a beam from the quasar
        const point = regionSet.addPointRegion({ x: 151, y: 151 }, false);
        point.setName('Bright one');
        regionSet.setFocusedRegion(point);
    });
    await expect.poll(() => detail(page, 'Measured')).toContain('Bright one');
    await openPhotometry(page);
    await openPhotometrySettings(page);
    const nearby = page.getByTestId('photometry-nearby');
    await expect(nearby).toHaveText('None');
    await nearby.click();
    const menu = page.locator('.photometry-nearby-menu');
    // The curve goes back to the region that was active before.
    await menu.getByText('Bright one').click();
    await expect(nearby).toHaveText('Bright one');
    await expect.poll(() => detail(page, 'Nearby')).toBe('1 source fitted too');
    await expect.poll(async () => (await range())[1]).toBeLessThan(1);
    // With the position from the images, the nearby source is found too.
    expect((await range())[1]).toBeGreaterThan(0.1);
    await page
        .getByTestId('photometry-position')
        .selectOption({ label: 'Automatic' });
    // The coordinates of the days differ by some hundredths of a beam, so a little is left.
    await expect.poll(async () => (await range())[1]).toBeLessThan(0.15);
    await page
        .getByTestId('photometry-position')
        .selectOption({ label: 'Region center' });

    await menu.getByText('Corner').click();
    await expect
        .poll(() => detail(page, 'Nearby'))
        .toContain('1 region left out');
    await measured(page);
    await menu.getByText('Bright one').click();
    await menu.getByText('Corner').click();
    await expect(nearby).toHaveText('None');
    await expect.poll(async () => (await range())[0]).toBeGreaterThan(0.5);
});

test('The table of the times scrolls to the sides with its header, and shows long values in full', async ({
    page,
}) => {
    await openCurve(page);
    await measured(page);
    await openPhotometry(page);
    await page.getByTestId('photometry-view-images').click();
    const panel = page.locator('.photometry-widget');
    // The names of the images are at the right end, so the widget is made narrow.
    await page.evaluate(() => {
        const { floatingWidgets } = (window as any).app.widgetsStore;
        floatingWidgets
            .find(({ type }: any) => type === 'photometry')
            .setDefaultSize(420, 300);
    });
    const row = page.getByTestId('photometry-images-row').first();
    const value = row.getByText('0.9607 ± 0.0015');
    // The value and its error end before the next column.
    const textEnd = await value.evaluate((cell) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return range.getBoundingClientRect().right;
    });
    const signal = row.getByText('623.8');
    expect(textEnd).toBeLessThanOrEqual((await signal.boundingBox())!.x);

    const left = async (name: string) =>
        (await panel
            .locator('.photometry-table-header')
            .getByText(name, { exact: true })
            .boundingBox())!.x;
    const file = row.getByText(fileOf(EPOCHS[0].date));
    const toolbar = method(page);
    const place = await toolbar.boundingBox();
    const before = await left('Image');
    await value.hover();
    await page.mouse.wheel(1000, 0);
    await expect.poll(() => left('Image')).toBeLessThan(before);
    // The end of the name is in the panel now, and the header is above its column.
    const box = (await file.boundingBox())!;
    const area = (await panel.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width);
    expect(Math.abs((await left('Image')) - box.x)).toBeLessThan(1.5);
    expect(await toolbar.boundingBox()).toEqual(place);
});

test('The calibration error of all images, or of one, makes the error bars longer', async ({
    page,
}) => {
    await openCurve(page);
    await measured(page);
    await openPhotometry(page);
    await openPhotometrySettings(page);
    const all = page.getByTestId('photometry-calibration');
    await all.fill('5');
    await all.press('Enter');
    await expect
        .poll(() => detail(page, 'Errors'))
        .toContain('and 5% for the calibration');

    await page
        .getByTestId(/floating-settings-\d+-header-close-button$/)
        .click();
    await page.getByTestId('photometry-view-images').click();
    const rows = page.getByTestId('photometry-images-row');
    const own = rows.first().getByTestId('photometry-image-calibration');
    // The error of the first day is 0.0015 Jy from the noise, and 5% of 0.961 Jy.
    await expect(rows.first()).toContainText('0.961 ± 0.048');
    await expect(own).toHaveAttribute('placeholder', '5');
    await own.fill('20');
    await own.press('Enter');
    await expect(rows.first()).toContainText('0.96 ± 0.19');
    await expect(rows.nth(1)).toContainText('1.146 ± 0.057');
    // What is no percentage does not count, and the row does not open its image.
    await own.fill('many');
    await own.press('Tab');
    await expect(own).toHaveValue('20');
    expect((await points(page))[0].error).toBeCloseTo(EPOCHS[0].error, 5);
    await own.fill('');
    await own.press('Enter');
    await expect(rows.first()).toContainText('0.961 ± 0.048');
});

test('The times are written in a time zone, another scale, or relative to a day of the user', async ({
    page,
}) => {
    await openCurve(page);
    await measured(page);
    const sample = page.getByTestId('light-curve-sample');
    const timeLabel = () =>
        page.evaluate(() => {
            const { app } = window as any;
            const [store] = app.widgetsStore.lightCurveWidgets.values();
            return store.timeLabel;
        });
    await expect(sample).toContainText('2022-01-07 03:09:58');
    await page.getByTestId(/^light-curve-\d+-header-settings-button$/).click();
    await page.getByTestId('light-curve-time-axis-tab').click();

    // Automatic times are in UTC. A time zone is for ISO 8601.
    const format = page.getByTestId('light-curve-time-format');
    await expect(format).toHaveValue('auto');
    await format.selectOption({ label: 'ISO 8601' });
    await page.getByTestId('light-curve-time-zone').selectOption('iana');
    const zone = page.getByTestId('light-curve-iana-time-zone');
    await zone.fill('Asia/Taipei');
    await zone.press('Enter');
    await expect(sample).toContainText('2022-01-07T11:09:58+08:00');
    expect(await timeLabel()).toBe('Time (Asia/Taipei)');
    // Two of the days are in 2022, so they are the same with years only.
    const precision = page.getByTestId('light-curve-iso-time-precision');
    const warning = page.getByText('Some times are written in the same way');
    await expect(warning).toBeHidden();
    await precision.selectOption({ label: 'Years' });
    await expect(sample).toHaveText(/^2022 · /);
    await expect(warning).toBeVisible();
    await precision.selectOption({ label: 'Automatic' });

    // From astropy: Time('2022-01-07T03:09:58.56').utc.mjd is 59586.131928, and TT is 69.184 s later.
    await format.selectOption({ label: 'Modified Julian Date (MJD)' });
    await expect(sample).toContainText('59586.13193');
    await page.getByTestId('light-curve-time-scale').selectOption('TT');
    await expect(sample).toContainText('59586.13273');
    expect(await timeLabel()).toBe('MJD (TT)');

    await page.getByTestId('light-curve-time-scale').selectOption('UTC');
    await format.selectOption({ label: 'Relative' });
    await page
        .getByTestId('light-curve-relative-reference')
        .selectOption('custom');
    const reference = page.getByTestId('light-curve-relative-reference-iso');
    await reference.fill('2022-01-01T00:00:00');
    await reference.press('Enter');
    await page
        .getByTestId('light-curve-relative-time-unit')
        .selectOption('day');
    await expect(sample).toContainText('+6.132 d');
    expect(await timeLabel()).toBe('Time since 2022-01-01 00:00:00 UTC (d)');
});

test('The axis can be logarithmic, with typed limits, and faint days are arrows on it', async ({
    page,
}) => {
    // Nothing is in this part of the sky.
    await openCurve(page, { center: { x: 210, y: 210 }, radius: 6 });
    await choosePosition(page, 'Region center');
    await expect
        .poll(() => detail(page, 'Position'))
        .toBe('The center of Quasar');
    // The place is outside of the images of three days.
    await expect
        .poll(
            async () =>
                (await points(page)).filter(
                    ({ value, problem }) =>
                        value !== undefined || problem?.includes('outside'),
                ).length,
        )
        .toBe(EPOCHS.length);
    const drawn = () =>
        page.evaluate(() => {
            const { app } = window as any;
            const [store] = app.widgetsStore.lightCurveWidgets.values();
            return store
                .pointsOf(store.selectedCurve)
                .map(({ y, isUpperLimit, sample }: any) => [
                    isUpperLimit,
                    y / sample.error,
                ]) as [boolean, number][];
        });
    const variability = page.getByTestId('light-curve-variability');
    // All values are far below 1 Jy.
    await expect(variability).toContainText(/ (m|µ)Jy/);
    const mean = await variability.textContent();
    expect((await drawn()).some(([isUpperLimit]) => isUpperLimit)).toBe(false);

    await page.getByTestId('light-curve-log').click();
    const arrows = (await drawn()).filter(([isUpperLimit]) => isUpperLimit);
    expect(arrows.length).toBeGreaterThan(0);
    for (const [, sigmas] of arrows) expect(sigmas).toBeCloseTo(3);
    // An arrow does not change the mean, which is that of the measured values.
    await expect(variability).toHaveText(mean!);

    await page.getByTestId(/^light-curve-\d+-header-settings-button$/).click();
    await page.getByTestId('light-curve-plot-tab').click();
    await expect(page.getByTestId('light-curve-value-scale')).toHaveValue(
        'logarithmic',
    );
    await expect(page.getByTestId('light-curve-below-limit')).toBeDisabled();
    const start = page.getByTestId('light-curve-arrow-start');
    await start.fill('5');
    await start.blur();
    await expect
        .poll(async () => (await drawn()).find(([is]) => is)?.[1])
        .toBeCloseTo(5);

    // A logarithmic axis cannot begin at 0 or below.
    const lower = page.getByTestId('light-curve-limit-min');
    await lower.fill('-1');
    await lower.press('Enter');
    await expect(lower).toHaveValue('');
    await page.getByTestId('light-curve-value-scale').selectOption('linear');
    await expect(start).toBeHidden();
    await lower.fill('-1');
    await lower.press('Enter');
    await expect(lower).toHaveValue('-1');
    // The upper end has to be above it.
    const upper = page.getByTestId('light-curve-limit-max');
    await upper.fill('-2');
    await upper.press('Enter');
    await expect(upper).toHaveValue('');
});

test('The lines below the plot tell the point under the pointer, of any curve', async ({
    page,
}) => {
    await openCurve(page);
    await measured(page);
    await inPhotometry(page, async () => {
        await page.getByTestId('photometry-add').click();
        await method(page).selectOption({ label: 'Maximum' });
        await measured(page, 1);
        await method(page).selectOption({ label: 'Aperture' });
        await expect
            .poll(async () => (await points(page, 1))[REFERENCE].unit)
            .toBe('Jy');
    });
    await measured(page, 1);
    const sample = page.getByTestId('light-curve-sample');
    const variability = page.getByTestId('light-curve-variability');
    await page.mouse.move(0, 0);
    await expect(sample).toContainText('Quasar, Aperture');
    await expect(variability).toContainText('η');

    // At each time, the pointer is nearer to one curve above, and nearer to the other below.
    const box = (await widget(page)
        .locator('.light-curve-plot')
        .boundingBox())!;
    const found = new Set<string>();
    for (let x = box.x + 70; x < box.x + box.width - 20; x += 40)
        for (let y = box.y + 10; y < box.y + box.height - 55; y += 15) {
            await page.mouse.move(x, y);
            const [, name] = (await sample.textContent())!.split(' · ');
            await expect(variability).toContainText(`${name}: mean`);
            found.add(name);
        }
    expect(Array.from(found).toSorted()).toEqual([
        'Quasar, Aperture',
        'Quasar, Point source',
    ]);
});

test('A keyword of the header divides the curve into bands, which their labels hide and show', async ({
    page,
}) => {
    await openCurve(page);
    await choosePosition(page, 'Region center');
    await expect
        .poll(() => detail(page, 'Position'))
        .toBe('The center of Quasar');
    await measured(page);
    const bands = page.getByTestId('light-curve-band');
    const variability = page.getByTestId('light-curve-variability');
    const sample = page.getByTestId('light-curve-sample');
    // All images are between 211 and 275 GHz, so there is one band.
    await expect(variability).toContainText('mean 2.25 Jy');
    await expect(bands).toHaveCount(0);

    await page.getByTestId(/^light-curve-\d+-header-settings-button$/).click();
    await page.getByTestId('light-curve-plot-tab').click();
    const mode = page.getByTestId('light-curve-band-mode');
    await mode.selectOption({ label: 'Header keyword' });
    // No image has the keyword FILTER.
    await expect(bands).toHaveCount(0);
    const keyword = page.getByTestId('light-curve-band-keyword');
    await expect(keyword).toHaveValue('FILTER');
    await keyword.fill('instrume');
    await keyword.press('Enter');
    await expect(keyword).toHaveValue('INSTRUME');
    await expect(bands).toHaveText(['ALMA', 'No INSTRUME']);

    // A keyword that differs in each image gives many labels. They scroll, and the plot keeps its place.
    await keyword.fill('DATE-OBS');
    await keyword.press('Enter');
    await expect(bands).toHaveCount(EPOCHS.length);
    const heightOf = async (part: string) =>
        (await widget(page).locator(part).boundingBox())!.height;
    expect(await heightOf('.light-curve-plot')).toBeGreaterThan(
        (await widget(page).boundingBox())!.height * 0.4,
    );
    expect(await heightOf('.light-curve-list')).toBeLessThan(
        await widget(page)
            .locator('.light-curve-list')
            .evaluate((list) => list.scrollHeight),
    );
    await keyword.fill('INSTRUME');
    await keyword.press('Enter');
    await expect(bands).toHaveCount(2);
    await mode.hover();
    await page
        .getByTestId(/floating-settings-\d+-header-close-button$/)
        .click();

    // Only 2015-07-22 has no such keyword. The mean is that of the other nine days, from the values above.
    await page.mouse.move(0, 0);
    await expect(sample).toContainText('ALMA');
    await expect(variability).toContainText('ALMA: mean 2.38 Jy');

    const [alma, none] = [bands.first(), bands.last()];
    await alma.click();
    await expect(alma).toHaveAttribute('aria-pressed', 'false');
    const box = (await widget(page)
        .locator('.light-curve-plot')
        .boundingBox())!;
    // Only the day of the other band is left, so the pointer finds it from everywhere.
    for (const x of [0.2, 0.5, 0.8]) {
        await page.mouse.move(box.x + x * box.width, box.y + box.height / 3);
        await expect(sample).toHaveText(/^2015-07-22.* · No INSTRUME · 1\.147/);
        await expect(variability).toHaveText('No INSTRUME: one time only');
    }
    await none.click();
    await expect(widget(page)).toContainText('All bands are hidden');
    await alma.click();
    await expect(alma).toHaveAttribute('aria-pressed', 'true');
    await expect(widget(page)).not.toContainText('All bands are hidden');
    await pointAt(page, '2022-01-07');
});

test('The settings list the mean, the scatter and η of each band of the chosen curve', async ({
    page,
}) => {
    await openCurve(page);
    await choosePosition(page, 'Region center');
    await expect
        .poll(() => detail(page, 'Position'))
        .toBe('The center of Quasar');
    await measured(page);
    await page.getByTestId(/^light-curve-\d+-header-settings-button$/).click();
    const cells = page.getByTestId('light-curve-bands').locator('th, td');
    // The numbers of this test are from the values and errors above, with numpy and scipy.
    await expect(cells).toHaveText([
        ...['Times', 'Mean (Jy)', 'Scatter (V)', 'η'],
        ...['10', '2.25', '48%', '6.7 × 10⁶'],
    ]);
    // Each name tells what its numbers are.
    const tooltip = page.locator('.bp6-tooltip');
    for (const [name, text] of [
        ['Mean (Jy)', 'The mean over the times'],
        ['Scatter (V)', 'The standard deviation divided by the mean'],
        ['η', 'About 1 if the source does not change.'],
    ]) {
        await cells.getByText(name, { exact: true }).hover();
        await expect(tooltip).toContainText(text);
    }
    await page.mouse.move(0, 0);
    await expect(tooltip).toBeHidden();

    await page
        .getByTestId('light-curve-band-mode')
        .selectOption({ label: 'Header keyword' });
    const keyword = page.getByTestId('light-curve-band-keyword');
    await keyword.fill('INSTRUME');
    await keyword.press('Enter');
    const header = ['Band', 'Times', 'Mean (Jy)', 'Scatter (V)', 'η'];
    const without = ['No INSTRUME', '1', '1.15', '–', '–'];
    await expect(cells).toHaveText([
        ...header,
        ...['ALMA', '9', '2.38', '45%', '7.4 × 10⁶'],
        ...without,
    ]);

    // The error of the calibration is 5% of the brightness of the band, not of each value.
    const photometry = (change: string) =>
        page.evaluate((change) => {
            const [{ photometry }] = (
                window as any
            ).app.widgetsStore.lightCurveWidgets.values();
            new Function('photometry', change)(photometry);
        }, change);
    await photometry('photometry.setCalibrationPercent(5)');
    await expect(cells).toHaveText([
        ...header,
        ...['ALMA', '9', '2.38', '45%', '83'],
        ...without,
    ]);
    await photometry(
        'photometry.toggleUsed(photometry.selectedSource.samples[0])',
    );
    await expect(cells).toHaveText([
        ...header,
        ...['ALMA', '8', '2.55', '39%', '62'],
        ...without,
    ]);

    // The second curve has no errors, so it has no η.
    await photometry(
        // The number of the maximum in the protocol
        "photometry.addSource({ chosenMethod: 'statistics', statistic: 9 })",
    );
    await measured(page, 1);
    await expect(cells.nth(4)).not.toHaveText('η');
    await page
        .getByTestId('light-curve-tag')
        .filter({ hasText: 'Point source' })
        .click();
    await expect(cells.nth(4)).toHaveText('η');
});

test('A light curve shows some of the sources, and Photometry measures them in one image too', async ({
    page,
}) => {
    await openCurve(page);
    await measured(page);
    await openPhotometry(page);
    const sources = page.getByTestId('photometry-sources-row');
    const remove = page.getByTestId('photometry-remove');
    await expect(remove).toBeDisabled();
    await page.getByTestId('photometry-add').click();
    await method(page).selectOption({ label: 'Maximum' });
    await expect(sources).toHaveCount(2);
    await expect(sources.last()).toHaveClass(/current/);
    await expect(sources.last()).toContainText('QuasarMaximum3.482');
    await sources.first().click();
    await expect(method(page)).toHaveValue('automatic');

    const tags = page.getByTestId('light-curve-tag');
    const chosen = page.getByTestId('light-curve-sources');
    await expect(tags).toHaveCount(2);
    await expect(chosen).toHaveText('All 2');
    // The widget is below the other one until the user clicks it.
    await page
        .getByTestId(/^light-curve-\d+-header-title$/)
        .click({ position: { x: 20, y: 12 } });
    await tags.last().getByRole('button').click();
    // The curve goes away, and the source stays.
    await expect(tags).toHaveCount(0);
    await expect(chosen).toHaveText('Quasar, Point source');
    await expect(sources).toHaveCount(2);

    // An image without a series is measured, but it has no curve.
    await page.evaluate(() => {
        const { app } = window as any;
        app.setTimeSeriesMembers([...app.frames], false);
    });
    await expect(widget(page)).toContainText('No light curve');
    await expect(sources.last()).toContainText('QuasarMaximum3.482');

    await openPhotometry(page);
    await sources.last().click();
    await remove.click();
    await expect(sources).toHaveCount(1);
    await expect(sources).toContainText('Point source');
});

test('A workspace restores two curves, the day that is not used and the time axis, and measures again', async ({
    page,
}) => {
    const name = `e2e-light-curve-${test.info().workerIndex}-${Date.now()}`;
    const carta = await openCurve(page);
    await choosePosition(page, 'Region center');
    await expect
        .poll(() => detail(page, 'Position'))
        .toBe('The center of Quasar');
    const pointSource = await measured(page);
    await chooseRegion(page);
    await page.getByTestId('light-curve-hide').click();
    await inPhotometry(page, async () => {
        await page.getByTestId('photometry-add').click();
        await expect(page.getByTestId('light-curve-tag')).toHaveCount(2);
        await method(page).selectOption({ label: 'Maximum' });
    });
    const maximum = await measured(page, 1);
    const state = () =>
        page.evaluate(() => {
            const { app } = window as any;
            const [store] = app.widgetsStore.lightCurveWidgets.values();
            return (
                store && [
                    store.curves.map(({ name }: any) => name),
                    store.curves.map(
                        ({ source }: any) => source.isPositionFitted,
                    ),
                    store.curves.indexOf(store.selectedCurve),
                    store.photometry.unusedKeys.size,
                    store.timeFormat,
                    store.numericTimePrecision,
                    store.valueScale,
                    store.detectionLimit,
                    { ...store.typedLimits },
                    [store.bandMode, store.bandKeyword, ...store.hiddenBands],
                ]
            );
        });
    await page.evaluate(() => {
        const [store] = (
            window as any
        ).app.widgetsStore.lightCurveWidgets.values();
        store.setTimeFormat('mjd');
        store.setNumericTimePrecision(3);
        store.setLimits({ min: 0.5 });
        store.setValueScale('logarithmic');
        store.setDetectionLimit(5);
        store.setBandMode('keyword');
        store.setBandKeyword('INSTRUME');
        store.toggleBand(store.bands[0]);
    });
    // The view of the other widget is in the layout of the workspace.
    await openPhotometry(page);
    await page.getByTestId('photometry-view-images').click();
    const saved = await state();
    expect(saved).toEqual([
        ['Quasar, Point source', 'Quasar, Maximum'],
        [false, false],
        1,
        1,
        'mjd',
        3,
        'logarithmic',
        5,
        { min: 0.5, unit: 'Jy/beam' },
        ['keyword', 'INSTRUME', 'value:ALMA'],
    ]);
    const run = (code: string) =>
        page.evaluate(
            (code) =>
                new Function('app', `return ${code}`)((window as any).app),
            code,
        );
    try {
        // The server checks each format before it saves the workspace.
        await run(
            `app.widgetsStore.lightCurveWidgets.values().next().value.setTimeFormat('auto')`,
        );
        expect(await run(`app.saveWorkspace('${name}')`)).toBe(true);
        await run(
            `app.widgetsStore.lightCurveWidgets.values().next().value.setTimeFormat('mjd')`,
        );
        expect(
            await run(`app.saveWorkspace('${name}', {canOverwrite: true})`),
        ).toBe(true);
        await carta.goto();
        await run(`app.loadWorkspace('${name}')`);
        await expect.poll(state, { timeout: 20_000 }).toEqual(saved);
        await expect(page.getByTestId('photometry-status')).toHaveText(
            'Quasar · 10 of 10 images have a value, 1 is not used',
            { timeout: 20_000 },
        );
        expect(await measured(page)).toEqual(pointSource);
        expect(await measured(page, 1)).toEqual(maximum);
    } finally {
        await run(`app.apiService.clearWorkspace('${name}')`);
    }
});

/** Opens the settings of the widget, and fits a model to the curve. */
async function fitModel(page: Page, label: string) {
    await page.getByTestId(/^light-curve-\d+-header-settings-button$/).click();
    await page.getByTestId('light-curve-fit-tab').click();
    await page.getByTestId('light-curve-fit-model').selectOption({ label });
}

test('A line is fitted to the days, drawn with what is left of them, and follows the days that are chosen', async ({
    page,
}) => {
    await openCurve(page);
    await choosePosition(page, 'Region center');
    await expect
        .poll(() => detail(page, 'Position'))
        .toBe('The center of Quasar');
    await measured(page);
    const result = page.getByTestId('light-curve-fit-result');
    await expect(result).toBeHidden();
    await fitModel(page, 'Line');

    // The numbers of this test are from the values, the errors and the dates above, with scipy.
    const rows = page.getByTestId('light-curve-fit-parameter');
    const values = page.getByTestId('light-curve-fit-value');
    await expect(values.nth(0)).toHaveValue('1.60');
    await expect(values.nth(1)).toHaveValue('0.00090');
    await expect(rows.nth(0)).toContainText('± 0.16');
    await expect(rows.nth(1)).toContainText('Slope (Jy/d)± 0.00018');
    await expect(
        page.getByTestId('light-curve-fit-derived').first(),
    ).toContainText('Change (% per year)20.6');
    await expect(page.getByTestId('light-curve-fit-statistics')).toContainText(
        'for 10 points and 2 parameters: ratio 1.8 × 10⁶',
    );
    await expect(page.getByTestId('light-curve-fit-warning')).toContainText(
        'The model does not follow the points within their errors',
    );
    await expect(result).toHaveText(
        'Line · slope 0.00090 ± 0.00018 Jy/d · χ² ratio 1.8 × 10⁶',
    );

    // Without a slope, the line is the weighted mean.
    await values.nth(1).fill('0');
    await values.nth(1).press('Enter');
    await rows.nth(1).getByRole('checkbox').check({ force: true });
    await expect(values.nth(0)).toHaveValue('1.60');
    await page.getByTestId('light-curve-fit-again').click();
    await expect(rows.nth(0)).toContainText('± 0.31');
    await expect(values.nth(1)).toHaveValue('0');
    await rows.nth(1).getByRole('checkbox').uncheck({ force: true });
    await page.getByTestId('light-curve-fit-again').click();
    await expect(values.nth(1)).toHaveValue('0.00090');

    await page.evaluate(() => {
        const [{ photometry }] = (
            window as any
        ).app.widgetsStore.lightCurveWidgets.values();
        photometry.toggleUsed(photometry.selectedSource.samples[0]);
    });
    await expect(result).toHaveText(
        'Line · slope 0.00091 ± 0.00019 Jy/d · χ² ratio 2.0 × 10⁶',
    );

    // The label hides the line and the strip below the plot.
    await page
        .getByTestId(/floating-settings-\d+-header-close-button$/)
        .click();
    const plot = widget(page).locator('.light-curve-plot canvas').first();
    /** The blue pixels of a part of the plot, from the top: those of the points and the line, without the error bars */
    const blue = (from: number, to: number) =>
        plot.evaluate(
            (canvas: HTMLCanvasElement, [from, to]) => {
                const { width, height } = canvas;
                const { data } = canvas
                    .getContext('2d')!
                    .getImageData(
                        0,
                        from * height,
                        width,
                        (to - from) * height,
                    );
                let count = 0;
                for (let i = 0; i < data.length; i += 4)
                    if (data[i + 3] > 200 && data[i + 2] > data[i] + 60)
                        count++;
                return count / (width / canvas.clientWidth) ** 2;
            },
            [from, to],
        );
    const withModel = await blue(0, 1);
    await page.getByTestId('light-curve-model').click();
    await expect.poll(() => blue(0, 1)).toBeLessThan(withModel - 400);
    await page.getByTestId('light-curve-model').click();
    await expect.poll(() => blue(0, 1)).toBeCloseTo(withModel, -2);

    // Between the days, the pointer finds the line.
    const box = (await widget(page)
        .locator('.light-curve-plot')
        .boundingBox())!;
    const sample = page.getByTestId('light-curve-sample');
    await expect
        .poll(async () => {
            for (let y = 10; y < box.height / 2; y += 8) {
                await page.mouse.move(box.x + 0.27 * box.width, box.y + y);
                const text = await sample.textContent();
                if (text?.includes('model')) return text;
            }
        })
        .toMatch(/^201\d-\d\d-\d\d [\d:]+ · model [01]\.\d+ Jy$/);
});

test('A workspace brings back the model with its fixed value, and fits again', async ({
    page,
}) => {
    const name = `e2e-light-curve-fit-${test.info().workerIndex}-${Date.now()}`;
    const carta = await openCurve(page);
    await choosePosition(page, 'Region center');
    await expect
        .poll(() => detail(page, 'Position'))
        .toBe('The center of Quasar');
    await measured(page);
    await chooseRegion(page);
    await fitModel(page, 'Polynomial');
    await page.getByTestId('light-curve-fit-degree').selectOption('3');
    const values = page.getByTestId('light-curve-fit-value');
    await expect(values).toHaveCount(4);
    await values.nth(3).fill('0');
    await values.nth(3).press('Enter');
    await page
        .getByTestId('light-curve-fit-fixed')
        .nth(3)
        .check({ force: true });
    await page.getByTestId('light-curve-fit-again').click();
    const statistics = page.getByTestId('light-curve-fit-statistics');
    await expect(statistics).toContainText('10 points and 3 parameters');
    const table = async () => [
        await page.getByTestId('light-curve-fit-parameter').allTextContents(),
        await values.evaluateAll((inputs) =>
            inputs.map((input) => (input as HTMLInputElement).value),
        ),
        await statistics.textContent(),
    ];
    const saved = await table();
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
        await expect(page.getByTestId('light-curve-model')).toHaveText(
            /Polynomial/,
            { timeout: 20_000 },
        );
        await measured(page);
        const settings = page.locator('.light-curve-settings');
        if (!(await settings.isVisible()))
            await page
                .getByTestId(/^light-curve-\d+-header-settings-button$/)
                .click();
        await page.getByTestId('light-curve-fit-tab').click();
        await expect(statistics).toBeVisible();
        expect(await table()).toEqual(saved);
    } finally {
        await run(`app.apiService.clearWorkspace('${name}')`);
    }
});

test('A power law starts at a time of the user, is compared with others, and comes back with a workspace', async ({
    page,
}) => {
    const name = `e2e-light-curve-power-${test.info().workerIndex}-${Date.now()}`;
    const carta = await openCurve(page);
    await choosePosition(page, 'Region center');
    await expect
        .poll(() => detail(page, 'Position'))
        .toBe('The center of Quasar');
    await measured(page);
    await chooseRegion(page);
    await fitModel(page, 'Power law');
    const settings = page.locator('.light-curve-settings');
    const values = page.getByTestId('light-curve-fit-value');
    await expect(settings).toContainText('Enter the start time');
    await expect(values).toHaveCount(0);

    const start = page.getByTestId('light-curve-fit-start');
    await start.fill('June 2015');
    await start.press('Enter');
    await expect(start).toHaveValue('');
    await start.fill('2015-06-01');
    await start.press('Enter');
    await expect(start).toHaveValue('2015-06-01T00:00:00');
    // The numbers are from the values, the errors and the dates above, with scipy. The first day is before the start.
    await expect(page.getByTestId('light-curve-fit-early')).toHaveText(
        '1 time is not after the start time, and not fitted.',
    );
    await expect(values.nth(1)).toHaveValue('1.58');
    await expect(values.nth(2)).toHaveValue('0.82');
    const rows = page.getByTestId('light-curve-fit-parameter');
    await expect(rows.nth(1)).toContainText('± 0.22');
    await expect(rows.nth(2)).toContainText('± 0.20');
    const isFixed = (place: number) =>
        page.getByTestId('light-curve-fit-fixed').nth(place);
    await expect(isFixed(0)).toBeChecked();

    const model = page.getByTestId('light-curve-fit-model');
    await model.selectOption({ label: 'Broken power law' });
    await expect(isFixed(5)).toBeChecked();
    await expect(values.nth(5)).toHaveValue('5');
    const trials = page.getByTestId('light-curve-fit-trial');
    await expect(trials).toHaveCount(2);
    await isFixed(5).uncheck({ force: true });
    await page.getByTestId('light-curve-fit-again').click();
    await expect(trials).toHaveCount(3);
    await expect(
        trials.filter({ hasText: 'Broken power law, sharpness free' }),
    ).toHaveCount(1);
    await trials
        .getByRole('button', { name: 'Power law', exact: true })
        .click();
    await expect(model).toHaveValue('power-law');
    await expect(values.nth(2)).toHaveValue('0.82');
    // A model of all days cannot be compared with those of nine.
    await model.selectOption({ label: 'Line' });
    await expect(values).toHaveCount(2);
    await expect(trials).toHaveCount(0);
    await model.selectOption({ label: 'Power law' });
    await expect(trials).toHaveCount(3);

    // The first day has no place on a logarithmic time axis.
    await page.getByTestId('light-curve-fit-axes').click();
    await expect(page.getByTestId('light-curve-fit-axes')).toBeHidden();
    const drawn = () =>
        page.evaluate(() => {
            const { app } = window as any;
            const [store] = app.widgetsStore.lightCurveWidgets.values();
            const [line] = store.modelLines;
            const { points } = line ?? { points: [] };
            const slopeAt = (i: number) =>
                Math.log10(points[i + 1].y / points[i].y) /
                (points[i + 1].x - points[i].x);
            return (
                points.length > 900 && [
                    store.pointsOf(store.curves[0]).length,
                    slopeAt(1).toFixed(3),
                    slopeAt(900).toFixed(3),
                ]
            );
        });
    await expect.poll(drawn).toEqual([9, '0.823', '0.823']);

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
        await expect
            .poll(drawn, { timeout: 20_000 })
            .toEqual([9, '0.823', '0.823']);
    } finally {
        await run(`app.apiService.clearWorkspace('${name}')`);
    }
});

test('A power law of all bands together has a spectral index, also with one day in a band', async ({
    page,
}) => {
    await openCurve(page);
    await choosePosition(page, 'Region center');
    await expect
        .poll(() => detail(page, 'Position'))
        .toBe('The center of Quasar');
    await measured(page);
    await chooseRegion(page);
    await fitModel(page, 'Power law');
    const start = page.getByTestId('light-curve-fit-start');
    await start.fill('2015-05-01');
    await start.press('Enter');
    const statistics = page.getByTestId('light-curve-fit-statistics');
    const together = page.getByTestId('light-curve-fit-bands');
    await expect(statistics).toContainText('10 points and 2 parameters');
    await expect(together).toHaveCount(0);

    // The keyword is not in the image of one day, which is a band of its own.
    await page.getByTestId('light-curve-plot-tab').click();
    await page
        .getByTestId('light-curve-band-mode')
        .selectOption({ label: 'Header keyword' });
    await enter(page, 'light-curve-band-keyword', 'INSTRUME');
    await page.getByTestId('light-curve-fit-tab').click();
    await expect(statistics).toContainText('9 points and 2 parameters');
    await together.selectOption({ label: 'All bands together' });
    await expect(statistics).toContainText(
        '10 points and 3 parameters of all bands',
    );
    // The numbers are from the values, the errors, the dates and the frequencies of the images, with scipy.
    const values = page.getByTestId('light-curve-fit-value');
    const rows = page.getByTestId('light-curve-fit-parameter');
    await expect(values).toHaveCount(4);
    await expect(values.nth(1)).toHaveValue('4.1');
    await expect(values.nth(2)).toHaveValue('0.80');
    await expect(rows.nth(2)).toContainText('± 0.19');
    await expect(rows.nth(3)).toContainText('Spectral index');
    await expect(values.nth(3)).toHaveValue('-1.3');
    await expect(rows.nth(3)).toContainText('± 1.4');

    // The band with one day shows the same numbers.
    const band = page.getByTestId('light-curve-fit-band');
    await band.selectOption({ label: 'No INSTRUME' });
    await expect(values.nth(3)).toHaveValue('-1.3');
    // Bands with the same width have a brightness of their own, and one day is too few for that.
    await page
        .getByTestId('light-curve-fit-model')
        .selectOption({ label: 'Exponential' });
    await expect(page.getByTestId('light-curve-fit-warning')).toHaveText(
        'This model needs at least 2 times. The curve has 1.',
    );
    await together.selectOption({ label: 'Each band alone' });
    await expect(page.getByTestId('light-curve-fit-warning')).toHaveText(
        'This model needs at least 5 times. The curve has 1.',
    );
});

/** Opens the curve at the center of the region, with its settings beside it. */
async function openPeriods(page: Page) {
    const carta = await openCurve(page);
    await choosePosition(page, 'Region center');
    await expect
        .poll(() => detail(page, 'Position'))
        .toBe('The center of Quasar');
    await measured(page);
    await chooseRegion(page);
    await page.getByTestId(/^light-curve-\d+-header-settings-button$/).click();
    await page.getByTestId('light-curve-period-tab').click();
    return carta;
}

async function enter(page: Page, testId: string, value: string) {
    const input = page.getByTestId(testId);
    await input.fill(value);
    await input.press('Enter');
}

test('A period is found, the curve is folded at it, and a sine is fitted', async ({
    page,
}) => {
    await openPeriods(page);
    const find = page.getByTestId('light-curve-period-find');
    const peaks = page.getByTestId('light-curve-period-peak');
    const chosen = page.getByTestId('light-curve-period-chosen');
    const sample = page.getByTestId('light-curve-sample');
    await expect(page.getByTestId('light-curve-period-hint')).toContainText(
        'to 3445 d',
    );
    // Nothing is searched before the user asks for it.
    await expect(find).toBeEnabled();
    await expect(peaks).toHaveCount(0);

    await enter(page, 'light-curve-period-shortest', '300');
    await enter(page, 'light-curve-period-longest', '2000');
    await find.click();
    // The numbers of this test are from the values, the errors and the dates above, with astropy and scipy.
    await expect(peaks.first()).toHaveText('16090.85Highest peak');
    await expect(peaks.nth(1)).toContainText('23150.85Half the period');
    await expect(peaks.nth(2)).toContainText('310650.65Near twice the period');
    await expect(page.getByTestId('light-curve-period-statistics')).toHaveText(
        /^Highest peak: false alarm probability below .* · 50 periods tried$/,
    );
    await expect(chosen).toHaveValue('609');

    const download = page.waitForEvent('download');
    await page.getByTestId('light-curve-period-export').click();
    const table = readFileSync((await (await download).path())!, 'utf8');
    // The region that the curve was measured at
    expect(table).toMatch(/^# .*ellipse\[\[/m);

    // The first time is phase 0, and the day of the image has the phase of its cycle.
    await page.getByTestId('light-curve-period-fold').click();
    await expect(sample).toContainText('2022-01-07');
    await expect(sample).toContainText('phase 0.975');
    await expect(widget(page).locator('.light-curve-plot')).toBeVisible();
    // The folded curve follows the chosen period.
    await page.getByTestId('light-curve-period-double').click();
    await expect(chosen).toHaveValue(/^1217/);
    await expect(sample).toContainText('phase 0.988');
    await peaks.first().click();
    await expect(sample).toContainText('phase 0.975');

    await page.getByTestId('light-curve-period-fit').click();
    const values = page.getByTestId('light-curve-fit-value');
    const rows = page.getByTestId('light-curve-fit-parameter');
    await expect(values).toHaveCount(2);
    await expect(values.nth(0)).toHaveValue('2.06');
    await expect(values.nth(1)).toHaveValue('609');
    await expect(rows.nth(0)).toContainText('± 0.21');
    await expect(rows.nth(1)).toContainText('± 13');
    await expect(
        page.getByTestId('light-curve-fit-derived').filter({
            hasText: 'Amplitude of term 1',
        }),
    ).toContainText('1.46');
    // The maximum becomes phase 0, and the button for it goes away.
    const fold = page.getByTestId('light-curve-fit-fold');
    await fold.click();
    await expect(fold).toBeHidden();
    await expect(sample).toContainText(/phase 0\.\d{3}/);
    await expect(sample).not.toContainText('phase 0.975');
    await expect(page.getByTestId('light-curve-fit-not-drawn')).toBeHidden();

    // A line does not repeat, so only what is left of it is drawn.
    const model = page.getByTestId('light-curve-fit-model');
    await model.selectOption({ label: 'Line' });
    await expect(page.getByTestId('light-curve-fit-not-drawn')).toBeVisible();

    // Other points take the peaks away.
    await page.getByTestId('light-curve-period-tab').click();
    await expect(peaks).toHaveCount(5);
    await page.evaluate(() => {
        const { app } = window as any;
        const [store] = app.widgetsStore.lightCurveWidgets.values();
        store.photometry.toggleUsed(store.selectedCurve.source.samples[3]);
    });
    await expect(peaks).toHaveCount(0);
    await expect(find).toBeEnabled();
});

test('Dips are found with a box, and a transit is fitted to them', async ({
    page,
}) => {
    await openPeriods(page);
    const peaks = page.getByTestId('light-curve-period-peak');
    const statistics = page.getByTestId('light-curve-period-statistics');
    const warnings = page.getByTestId('light-curve-period-warning');
    const method = page.getByTestId('light-curve-period-method');
    const fit = page.getByTestId('light-curve-period-fit');
    const terms = page.getByTestId('light-curve-period-terms');
    await enter(page, 'light-curve-period-shortest', '700');
    await enter(page, 'light-curve-period-longest', '1700');
    await expect(terms).toBeVisible();
    await expect(fit).toHaveText('Fit a sine');
    await page.getByTestId('light-curve-period-find').click();
    await expect(statistics).toContainText('false alarm probability');

    // Another method searches again by itself.
    await method.selectOption({ label: 'Box (transits, eclipses)' });
    await expect(statistics).toHaveText(
        /^Highest peak: depth [\d.]+ Jy · length \d+ d · signal [\d.]+ · \d+ periods tried$/,
    );
    await expect(terms).toBeHidden();
    await expect(page.locator('.light-curve-settings')).toContainText(
        'Eclipsing binaries often show at half their period.',
    );
    await expect(fit).toHaveText('Fit a transit');
    await expect(peaks.first()).toContainText('Highest peak');
    const period = Number(
        await page.getByTestId('light-curve-period-chosen').inputValue(),
    );
    await fit.click();
    await expect(page.getByTestId('light-curve-fit-model')).toHaveValue(
        'transit',
    );
    const values = page.getByTestId('light-curve-fit-value');
    await expect(values).toHaveCount(6);
    // The period stays near that of the search.
    await expect
        .poll(async () => Number(await values.nth(5).inputValue()) / period)
        .toBeCloseTo(1, 1);
    await expect(
        page.getByTestId('light-curve-fit-derived').first(),
    ).toContainText('Relative depth');

    // This method needs more times than the curve has.
    await page.getByTestId('light-curve-period-tab').click();
    await method.selectOption({ label: 'Phase dispersion' });
    await expect(warnings).toHaveText(
        'The search needs at least 20 times. The curve has 10.',
    );
    await expect(peaks).toHaveCount(0);
});

test('A workspace brings back the phases, and the range of the search for periods', async ({
    page,
}) => {
    const name = `e2e-light-curve-period-${test.info().workerIndex}-${Date.now()}`;
    const carta = await openPeriods(page);
    await page.getByTestId('light-curve-period-method').selectOption('box');
    await enter(page, 'light-curve-period-shortest', '300');
    await enter(page, 'light-curve-period-chosen', '700');
    await page.getByTestId('light-curve-period-fold').click();
    await page.getByTestId('light-curve-time-axis-tab').click();
    await page.getByTestId('light-curve-fold-unit').selectOption('hour');
    await expect(page.getByTestId('light-curve-fold-period')).toHaveValue(
        '16800',
    );
    await enter(page, 'light-curve-fold-epoch', '2022-01-07');
    await page.getByTestId('light-curve-fold-cycles').selectOption('1');
    const sample = page.getByTestId('light-curve-sample');
    await expect(sample).toContainText('phase 0.000');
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
        await expect(sample).toContainText('phase 0.000', { timeout: 20_000 });
        await measured(page);
        const settings = page.locator('.light-curve-settings');
        if (!(await settings.isVisible()))
            await page
                .getByTestId(/^light-curve-\d+-header-settings-button$/)
                .click();
        await page.getByTestId('light-curve-time-axis-tab').click();
        await expect(page.getByTestId('light-curve-fold-period')).toHaveValue(
            '16800',
        );
        await expect(page.getByTestId('light-curve-fold-cycles')).toHaveValue(
            '1',
        );
        await page.getByTestId('light-curve-period-tab').click();
        await expect(
            page.getByTestId('light-curve-period-shortest'),
        ).toHaveValue('300');
        await expect(page.getByTestId('light-curve-period-method')).toHaveValue(
            'box',
        );
        await expect(page.getByTestId('light-curve-period-chosen')).toHaveValue(
            '700',
        );
    } finally {
        await run(`app.apiService.clearWorkspace('${name}')`);
    }
});
