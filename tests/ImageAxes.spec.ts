import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import { expect, test, type Page } from '../fixtures';
import {
    fixtureBrowserPath,
    fixtureFolder,
    PlaywrightDevPage,
} from '../utilities';
import { BackendLink, isEvent } from './helpers/connection';
import { icdEvent } from './helpers/icd';

// Each value of these images tells its place: x + 10 y + 100 channel + 1000 time + 10000 energy (test_data/create-axes.mjs).
type Selection = {
    x: number;
    y: number;
    channel?: number;
    positions?: { axis: number; index: number }[];
};
const [RA, DEC, FREQ, TIME, ENERGY] = [0, 1, 2, 3, 4];

const app = <T>(page: Page, code: string) =>
    page.evaluate(
        (code) => new Function('app', `return ${code}`)((window as any).app),
        code,
    ) as Promise<T>;
const pending = (page: Page) => app<string[]>(page, 'app.pendingDrawing');
const settled = (page: Page) =>
    expect.poll(() => pending(page), { timeout: 15_000 }).toEqual([]);

/** Opens an image beside the others, with chosen axes or the usual ones, and returns its name. */
async function open(page: Page, file: string, axes?: Selection) {
    const name = await page.evaluate(
        async ([folder, file, axes]) => {
            const { app } = window as any;
            const frame = await app.appendFile(
                folder,
                file,
                '',
                false,
                true,
                true,
                axes,
            );
            return frame.filename as string;
        },
        [fixtureBrowserPath, file, axes] as const,
    );
    await settled(page);
    return name;
}

/** The value at a pixel of the active image, from the backend. The cursor comes from another pixel, so that an old value does not count. */
async function valueAt(page: Page, x: number, y: number) {
    const move = (x: number, y: number) =>
        page.evaluate(
            ({ x, y }) => {
                const frame = (window as any).app.activeFrame;
                frame.setCursorPosition({ x, y });
                frame.updateCursorRegion({ x, y });
            },
            { x, y },
        );
    const read = () =>
        page.evaluate(() => {
            const { value, position } =
                (window as any).app.activeFrame.cursorValue ?? {};
            return position && [position.x, position.y, value];
        });
    await move(0, 0);
    await expect.poll(async () => (await read())?.slice(0, 2)).toEqual([0, 0]);
    await move(x, y);
    await expect.poll(async () => (await read())?.slice(0, 2)).toEqual([x, y]);
    return (await read())![2];
}
const expectValue = (page: Page, x: number, y: number, value: number) =>
    expect
        .poll(() => valueAt(page, x, y), { timeout: 10_000 })
        .toBeCloseTo(value, 2);

/** The lowest and the highest value of the shown plane, which come with its tiles. */
const range = (page: Page) =>
    app<number[]>(
        page,
        '[app.activeFrame.renderConfig.histogramMin, app.activeFrame.renderConfig.histogramMax]',
    );
const setAxis = (page: Page, axis: number, index: number) =>
    page.evaluate(
        ([axis, index]) => {
            const { app } = window as any;
            return app.goToAxisPosition(app.activeFrame, axis, index);
        },
        [axis, index] as const,
    );
const show = (page: Page, index: number) =>
    page.evaluate((index) => {
        const { app } = window as any;
        app.updateActiveImageByFrame(app.frames[index]);
    }, index);

/**
 * Plays, and returns the places of an axis of the first image with the lowest value of the plane, in the order in which they are shown.
 * They are taken when the frame of a plane is complete, so none is missed on a busy machine.
 */
async function play(page: Page, axis: number, steps: number) {
    await page.evaluate((axis) => {
        const w = window as any;
        const [frame] = w.app.frames;
        w.__places = [];
        w.__frames = w.app.tileService.frameStream.subscribe(() => {
            // Until the plane is complete, the screen still has the last place.
            if (!frame.isChosenPlaneShown) return;
            const place = frame.backendPixels.axisPositions.get(axis);
            if (w.__places.at(-1)?.[0] !== place)
                w.__places.push([place, frame.renderConfig.histogramMin]);
        });
        w.app.animatorStore.setFrameRate(10);
    }, axis);
    await page.getByTestId('animator-play-stop-button').click();
    await expect
        .poll(() => page.evaluate(() => (window as any).__places.length), {
            timeout: 15_000,
        })
        .toBeGreaterThan(steps);
    await page.getByTestId('animator-play-stop-button').click();
    return page.evaluate(() => {
        (window as any).__frames.unsubscribe();
        return (window as any).__places as [number, number][];
    });
}

const start = async (page: Page) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await page.evaluate(() => {
        const { app } = window as any;
        app.fileBrowserStore.hideFileBrowser();
        app.widgetsStore.selectDockedWidgetTab('animator');
    });
    return carta;
};

/** Keeps the texts that the canvases draw, such as the numbers and titles of the axes. */
const recordTexts = (page: Page) =>
    page.addInitScript(() => {
        const texts = new Set<string>();
        (window as any).drawnTexts = texts;
        const { fillText } = CanvasRenderingContext2D.prototype;
        CanvasRenderingContext2D.prototype.fillText = function (...args) {
            texts.add(args[0]);
            return fillText.apply(this, args);
        };
    });
const drawnTexts = (page: Page) =>
    page.evaluate(() => Array.from<string>((window as any).drawnTexts));

test.setTimeout(90_000);

test('The times of a cube have a slider, are played in their order, and come from the cache when they are shown again', async ({
    page,
}) => {
    const link = new BackendLink();
    await link.install(page);
    await start(page);
    await open(page, 'axes-times.fits');
    const slider = page.getByTestId('animator-time-series-slider');
    await expect(slider).toContainText('axes-times.fits');
    await expectValue(page, 3, 2, 23);

    const tilesSent = () =>
        link.received.filter(({ body }) =>
            isEvent(icdEvent.rasterTileData)(body),
        ).length;
    const goTo = async (time: number, channel = 0) => {
        await app(page, `app.timeSeriesStore.setIndex(${time})`);
        const low = 1000 * time + 100 * channel;
        await expect.poll(() => range(page)).toEqual([low, low + 77]);
        await settled(page);
    };
    await goTo(2);
    await expectValue(page, 3, 2, 2023);
    await goTo(1);
    const before = tilesSent();
    expect(before).toBeGreaterThan(0);
    await goTo(0);
    await goTo(2);
    expect(tilesSent(), 'tiles for times that were shown before').toBe(before);
    await expectValue(page, 3, 2, 2023);

    // The channel stays with another time.
    await app(page, 'app.activeFrame.setChannel(3)');
    await expectValue(page, 3, 2, 2323);
    await goTo(4, 3);
    await expectValue(page, 3, 2, 4323);

    await page.getByTestId('animator-time-series-mode').check({ force: true });
    const places = await play(page, TIME, 7);
    places.slice(1).forEach(([time, low], i) => {
        expect(time).toBe((places[i][0] + 1) % 5);
        expect(low, `the picture of time ${time}`).toBe(1000 * time + 300);
    });
});

test('A time series has the times of a cube, with another image between two of them', async ({
    page,
}) => {
    await start(page);
    await open(page, 'axes-times.fits');
    await open(page, 'axes-between.fits');
    await page.evaluate(() => {
        const { app } = window as any;
        app.imageViewConfigStore.setMultiPanelEnabled(false);
        app.setTimeSeriesMembers(app.frames, true);
    });
    const elements = () =>
        app<string[]>(
            page,
            'app.timeSeriesStore.elements.map((e) => e.isoUtc.slice(11, 16))',
        );
    expect(await elements()).toEqual([
        '00:00',
        '01:00',
        '01:30',
        '02:00',
        '03:00',
        '04:00',
    ]);
    await expect(page.getByTestId('animator-time-series-slider')).toContainText(
        'Time series',
    );
    const expected: [string, number][] = [
        ['axes-times.fits', 23],
        ['axes-times.fits', 1023],
        ['axes-between.fits', 5],
        ['axes-times.fits', 2023],
    ];
    for (const [index, [name, value]] of expected.entries()) {
        await app(page, `app.timeSeriesStore.setIndex(${index})`);
        await expect(page.getByTestId('image-view-header-title')).toHaveText(
            name,
        );
        await settled(page);
        await expectValue(page, 3, 2, value);
    }
});

test('With a slow server, a cube of a series becomes active only together with its new time, also in another panel', async ({
    page,
}) => {
    const link = new BackendLink();
    await link.install(page);
    await start(page);
    await open(page, 'axes-times.fits');
    await open(page, 'axes-between.fits');
    await page.evaluate(() => {
        const { app } = window as any;
        const { imageViewConfigStore: view } = app;
        view.setMultiPanelMode('fixed');
        view.setPanelColumns(2);
        view.setPanelRows(1);
        view.setMultiPanelEnabled(true);
        app.setTimeSeriesMembers(app.frames, true);
    });
    await settled(page);
    const state = () =>
        page.evaluate(() => {
            const { app } = window as any;
            const [cube] = app.frames;
            return [
                app.activeFrame.filename,
                app.timeSeriesStore.currentIndex,
                cube.renderConfig.histogramMin,
            ];
        });
    // The image between two times is active, and the cube beside it has its first time.
    await expect.poll(state).toEqual(['axes-between.fits', 2, 0]);

    link.hold(isEvent(icdEvent.setAxisPositions));
    await page.getByTestId('animator-time-series-mode').check({ force: true });
    await page.getByTestId('animator-next-button').click();
    await expect.poll(() => link.held).toBe(1);
    await page.waitForTimeout(500);
    expect(await state()).toEqual(['axes-between.fits', 2, 0]);

    // Nothing in between, such as the cube with its old time
    await page.evaluate(() => {
        const w = window as any;
        const [cube] = w.app.frames;
        w.__states = new Set();
        const look = () => {
            w.__states.add(
                `${w.app.activeFrame === cube} ${cube.renderConfig.histogramMin}`,
            );
            w.__look = requestAnimationFrame(look);
        };
        look();
    });
    link.release();
    await expect.poll(state).toEqual(['axes-times.fits', 3, 2000]);
    const states = await page.evaluate(() => {
        cancelAnimationFrame((window as any).__look);
        return [...(window as any).__states];
    });
    expect(states).toEqual(['false 0', 'true 2000']);
    await expectValue(page, 3, 2, 2023);
});

test('The dialog opens the waterfall of a cube, whose sky axes have sliders', async ({
    page,
}) => {
    const carta = await start(page);
    await carta.selectMenuItem('File', 'Open Image');
    const browser = page.getByTestId('file-browser-dialog');
    // The list draws only some of its files, so it has to be short.
    const filter = browser.getByPlaceholder(
        'Filter by filename with fuzzy search',
    );
    await filter.fill('axes-');
    await filter.press('Enter');
    await browser.getByText('axes-between.fits', { exact: true }).click();
    const button = page.getByTestId('file-browser-axes-button');
    await expect(
        browser.getByRole('button', { name: 'Load', exact: true }),
    ).toBeEnabled();
    await expect(button).toBeHidden();
    await browser.getByText('axes-times.fits', { exact: true }).click();
    await button.click();
    await page
        .getByRole('button', { name: 'Waterfall (frequency and time)' })
        .click();
    const dec = page.getByTestId(`axes-dialog-row-${DEC}`);
    await expect(dec.getByRole('combobox')).toHaveValue('fixed');
    await expect(dec.getByRole('combobox')).toContainText('Slider');
    await dec.getByRole('spinbutton').fill('2');
    await dec.getByRole('spinbutton').press('Tab');
    await expect(page.getByTestId('axes-dialog-summary')).toHaveText(
        'Shows FREQ by TIME (4 × 5), without channels, at RA 4 and DEC 2.',
    );
    await page.getByTestId('axes-dialog-open-button').click();
    await expect(page.getByTestId('image-view-header-title')).toHaveText(
        'axes-times.fits (FREQ by TIME)',
    );
    await settled(page);
    await expectValue(page, 1, 2, 2124);
    expect(
        await app(page, 'app.activeFrame.cursorInfo.infoWCS'),
        'the frequency in GHz, and the date of the time',
    ).toEqual({ x: '1.001', y: '2020-05-31 02:00:00' });

    await expect(page.getByTestId(`animator-axis-slider-${RA}`)).toBeVisible();
    await setAxis(page, RA, 6);
    await settled(page);
    await expectValue(page, 1, 2, 2126);
    await page.mouse.move(0, 0);
    await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
        'waterfall.png',
    );
});

test('A day begins at 00:00:00 on the time axis, not at 24:00:00 of the day before', async ({
    page,
}) => {
    await recordTexts(page);
    await start(page);
    await open(page, 'axes-midnight.fits', { x: FREQ, y: TIME });
    const dates = async () =>
        (await drawnTexts(page)).filter((text) =>
            /^\d{4}-\d\d-\d\d/.test(text),
        );
    await expect.poll(dates).toContain('2020-05-31T00:00:00');
    expect((await dates()).filter((date) => /[ T]24:/.test(date))).toEqual([]);
});

const PLANES: {
    name: string;
    file: string;
    axes?: Selection;
    title: string;
}[] = [
    { name: 'a PV image', file: 'pv-freq.fits', title: 'Radio velocity' },
    {
        name: 'a cube with DEC as its channels',
        file: 'axes-turned.fits',
        title: 'Right ascension',
    },
    {
        name: 'a waterfall',
        file: 'axes-times.fits',
        axes: { x: FREQ, y: TIME },
        title: 'Time (UTC)',
    },
    {
        name: 'a plane of RA and frequency',
        file: 'axes-times.fits',
        axes: { x: RA, y: FREQ },
        title: 'Frequency',
    },
    { name: 'a UV image', file: 'fmt-casa-uv.image', title: 'lambda' },
];

for (const hasSkyImage of [true, false]) {
    test(`Image shows the pixels of every kind of image, ${hasSkyImage ? 'beside a sky image' : 'without a sky image'}`, async ({
        page,
    }) => {
        await recordTexts(page);
        await start(page);
        // One panel, so that the texts are those of the active image
        await app(page, 'app.imageViewConfigStore.setMultiPanelEnabled(false)');
        const button = page.getByTestId('overlay-coordinate-button');
        const item = (name: string) =>
            page
                .locator('.bp6-popover-content .bp6-menu-item')
                .filter({ hasText: new RegExp(`^${name}$`) });
        const choose = async (name: string) => {
            await page.getByTestId('viewer-div').hover();
            await button.click();
            await item(name).click();
        };
        const system = () => app(page, 'app.overlaySettings.global.system');
        const cursorText = (text: RegExp) =>
            page.locator('.cursor-info-item').filter({ hasText: text });
        const texts = async () => (await drawnTexts(page)).join('\n');
        /** Draws the image again, so that only its present texts count. */
        const redraw = async () => {
            await page.evaluate(() => (window as any).drawnTexts.clear());
            await app(
                page,
                'app.overlaySettings.numbers.setFontSize(app.overlaySettings.numbers.fontSize === 12 ? 13 : 12)',
            );
        };
        if (hasSkyImage) {
            await open(page, 'axes-between.fits');
            await choose('FK5');
            await expect(button).toHaveText('FK5');
        }
        const usual = hasSkyImage ? 'FK5' : 'AUTO';

        for (const { name, file, axes, title } of PLANES) {
            await test.step(name, async () => {
                await open(page, file, axes);
                await app(
                    page,
                    'app.activeFrame.setCursorPosition({x: 1, y: 2})',
                );
                await expect(button).toHaveText('WCS');
                await expect(cursorText(/^WCS: \(/)).toBeVisible();
                await redraw();
                await expect.poll(texts).toContain(title);

                await page.getByTestId('viewer-div').hover();
                await button.click();
                for (const sky of ['FK5', 'FK4', 'GAL', 'ECL', 'ICRS']) {
                    await expect(item(sky)).toHaveClass(/bp6-disabled/);
                }
                for (const format of ['degrees', 'sexagesimal']) {
                    await expect(
                        page.getByTestId(`coordinate-format-${format}`),
                    ).toHaveClass(/bp6-disabled/);
                }
                await item('WCS').click();
                expect(await system()).toBe(usual);

                await choose('IMG');
                await expect(button).toHaveText('IMG');
                await redraw();
                await expect.poll(texts).toContain('X coordinate (pixel)');
                const drawn = await texts();
                expect(drawn).toContain('Y coordinate (pixel)');
                expect(drawn).not.toContain(title);
                expect(drawn, 'no dates or angles').not.toMatch(/\d[-:]\d/);
                const download = page.waitForEvent('download');
                await page.evaluate(() =>
                    (window as any).app.exportSvgImage(1),
                );
                const svg = readFileSync(await (await download).path(), 'utf8');
                expect(svg).toContain('X coordinate (pixel)');
                expect(svg).not.toContain(title);
                await app(
                    page,
                    'app.activeFrame.setCursorPosition({x: 2, y: 3})',
                );
                await expect(cursorText(/^Image: \(2/)).toBeVisible();
                await expect(cursorText(/^WCS: \(/)).toHaveCount(0);

                await choose('WCS');
                expect(await system()).toBe(usual);
                await expect(cursorText(/^WCS: \(/)).toBeVisible();
                await redraw();
                await expect.poll(texts).toContain(title);
                expect(await texts()).not.toContain('X coordinate (pixel)');
            });
        }

        await page.getByTestId('image-view-header-settings-button').click();
        const settings = page.getByRole('tabpanel', {
            name: 'Global',
            exact: true,
        });
        await page.getByRole('tab', { name: 'Global', exact: true }).click();
        const select = settings
            .locator('.bp6-form-group')
            .filter({ hasText: 'Coordinate system' })
            .getByRole('combobox');
        await expect(select).toBeEnabled();
        await expect(select).toHaveValue('AUTO');
        await expect(
            select.getByRole('option', { disabled: false }),
        ).toHaveText(['Auto', 'Image']);
        await select.selectOption('Image');
        await expect(button).toHaveText('IMG');
        await select.selectOption('Auto');
        expect(await system()).toBe(usual);
        if (hasSkyImage) {
            await show(page, 0);
            await expect(button).toHaveText('FK5');
            await expect(select).toHaveValue('FK5');
            await expect(
                select.getByRole('option', { disabled: true }),
            ).toHaveCount(0);
        }
    });
}

test('A time axis without a date has the values of the file on the screen', async ({
    page,
}) => {
    await start(page);
    await open(page, 'axes-undated.fits', { x: FREQ, y: TIME });
    await expectValue(page, 1, 2, 2100);
    expect(await app(page, 'app.activeFrame.cursorInfo.infoWCS')).toEqual({
        x: '1.001',
        y: '7200',
    });
});

test('The save dialog takes a range of the times and the place of a slider', async ({
    page,
}) => {
    const carta = await start(page);
    await open(page, 'axes-energy.fits');
    await setAxis(page, ENERGY, 2);
    await settled(page);
    await carta.selectMenuItem('File', 'Save Image');
    const dialog = page.getByTestId('file-browser-dialog');
    const name = 'axes-saved.fits';
    const file = path.join(fixtureFolder, name);
    rmSync(file, { force: true });
    try {
        const from = dialog.getByRole('textbox', { name: 'TIME from' });
        const to = dialog.getByRole('textbox', { name: 'TIME to' });
        const save = dialog.getByRole('button', { name: 'Save', exact: true });
        await expect(from).toHaveValue('2020-05-31 00:00:00');
        await expect(to).toHaveValue('2020-05-31 02:00:00');
        // The nearest time
        await from.fill('2020-05-31 00:50');
        await from.press('Enter');
        await expect(from).toHaveValue('2020-05-31 01:00:00');
        await to.fill('2020-05-31');
        await to.press('Enter');
        await expect(to).toHaveValue('2020-05-31 00:00:00');
        await expect(save).toHaveAttribute('aria-disabled', 'true');
        await to.press('ArrowUp');
        await to.press('ArrowUp');
        await expect(to).toHaveValue('2020-05-31 02:00:00');

        await dialog
            .getByTestId(`save-axis-range-${ENERGY}`)
            .getByText('Current')
            .click();
        for (const end of ['from', 'to'])
            await expect(
                dialog.getByRole('textbox', { name: `ENERGY ${end}` }),
            ).toHaveValue('1.5');
        await dialog.getByPlaceholder('Enter file name').fill(name);
        await save.click();
        await expect(dialog).toBeHidden();
        const header = readFileSync(file).toString('latin1', 0, 2880);
        const lengths = Array.from(header.matchAll(/NAXIS\d *= *(\d+)/g));
        expect(lengths.map(([, length]) => Number(length))).toEqual([
            8, 8, 4, 2, 1,
        ]);

        await open(page, name);
        await expectValue(page, 3, 2, 21023);
        await setAxis(page, TIME, 1);
        await settled(page);
        await expectValue(page, 3, 2, 22023);
    } finally {
        rmSync(file, { force: true });
    }
});

test('A turned cube opens as in the file, and its notice opens the sky beside it', async ({
    page,
}) => {
    await start(page);
    expect(await open(page, 'axes-turned.fits')).toBe('axes-turned.fits');
    await expectValue(page, 1, 3, 103);
    await expect(
        page.getByText(
            'axes-turned.fits shows FREQ by RA over DEC, as in the file.',
        ),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Open sky (RA and DEC)' }).click();
    await expect
        .poll(() => app(page, 'app.imageViewConfigStore.imageNames'))
        .toEqual([
            'axes-turned.fits',
            'axes-turned.fits (RA by DEC over FREQ)',
        ]);
    await settled(page);
    await app(page, 'app.activeFrame.setChannel(2)');
    await expectValue(page, 3, 5, 253);
    expect(await app(page, 'app.activeFrame.isValidWcs')).toBe(true);

    // The usual images have no notice.
    await open(page, 'axes-times.fits');
    await expect(page.getByText(/axes-times.fits shows/)).toHaveCount(0);
});

test('An axis of energies has a slider, and is played until another image becomes active', async ({
    page,
}) => {
    await start(page);
    await open(page, 'axes-energy.fits');
    await open(page, 'axes-between.fits');
    await show(page, 0);
    const slider = page.getByTestId(`animator-axis-slider-${ENERGY}`);
    await expect(slider).toContainText('0.5 keV');
    await setAxis(page, ENERGY, 2);
    await expect(slider).toContainText('1.5 keV');
    await setAxis(page, TIME, 1);
    await settled(page);
    await expectValue(page, 3, 2, 21023);

    await slider.locator('.bp6-control-indicator').click();
    const places = await play(page, ENERGY, 5);
    places.slice(1).forEach(([energy, low], i) => {
        expect(energy).toBe((places[i][0] + 1) % 3);
        expect(low, `the picture of energy ${energy}`).toBe(
            10000 * energy + 1000,
        );
    });

    await page.getByTestId('animator-play-stop-button').click();
    await show(page, 1);
    await expect(slider).toBeHidden();
    expect(await app(page, 'app.animatorStore.isAnimationActive')).toBe(false);
    await show(page, 0);
    await expect(slider.getByRole('radio')).toBeChecked();
});

test('With time as channels, the channel map has a time in each panel, and the profile is a light curve', async ({
    page,
}) => {
    await start(page);
    const name = await open(page, 'axes-times.fits', {
        x: RA,
        y: DEC,
        channel: TIME,
        positions: [{ axis: FREQ, index: 1 }],
    });
    expect(name).toBe('axes-times.fits (RA by DEC over TIME)');
    await app(page, 'app.activeFrame.setChannel(3)');
    await expectValue(page, 3, 2, 3123);
    await expect(page.getByTestId('animator-slider')).toContainText('Time');
    await expect(page.getByTestId('animator-slider')).toContainText(
        '2020-05-31T03:00:00',
    );

    await page.locator('#SpectralProfilerButton').click();
    await expectValue(page, 3, 2, 3123);
    await expect(
        page.locator('.spectral-profiler-widget').first(),
    ).toContainText('2020-05-31T03:00:00 UTC');

    await page.evaluate(() => {
        const { channelMapStore: map } = (window as any).app;
        map.setNumColumns(3);
        map.setNumRows(2);
        map.setShowFrequencyString(true);
        map.setChannelMapEnabled(true);
        map.setStartChannel(0);
    });
    await expect(page.locator('.channel-map-label-span')).toHaveText(
        [0, 1, 2, 3, 4].map((hour) => `2020-05-31T0${hour}:00:00`),
    );
    await settled(page);
});

test('A light curve in K uses the frequency on the slider', async ({
    page,
}) => {
    await start(page);
    await open(page, 'axes-beam.fits', { x: RA, y: DEC, channel: TIME });
    await page.locator('#SpectralProfilerButton').click();
    await expectValue(page, 3, 2, 23);
    await page
        .getByTestId('spectral-profiler-0-header-settings-button')
        .click();
    await page
        .getByTestId('spectral-profiler-settings-intensity-unit-dropdown')
        .selectOption('K');
    const curve = () =>
        app<number[]>(
            page,
            "Array.from(app.widgetsStore.spectralProfileWidgets.get('spectral-profiler-0').plotData.data[0], ({ y }) => Number(y.toPrecision(6)))",
        );
    // 1.222e6 / (GHz^2 arcsec^2) K for 1 Jy/beam, with a beam of 36 arcsec
    const inKelvin = (channel: number) =>
        [0, 1, 2, 3, 4].map((time) => {
            const value = 23 + 100 * channel + 1000 * time;
            const factor = 1.222e6 / ((1 + 0.001 * channel) ** 2 * 36 ** 2);
            return Number((value * factor).toPrecision(6));
        });
    await expect.poll(curve).toEqual(inKelvin(0));
    await setAxis(page, FREQ, 3);
    await settled(page);
    await expect.poll(curve).toEqual(inKelvin(3));
});

test('After a reconnect, the images have their axes, and the places that were chosen in the meantime', async ({
    page,
}) => {
    const link = new BackendLink();
    await link.install(page);
    await start(page);
    await open(page, 'axes-turned.fits', { x: 1, y: 2, channel: 0 });
    await open(page, 'axes-energy.fits');
    await setAxis(page, ENERGY, 1);
    await open(page, 'axes-times.fits', {
        x: FREQ,
        y: TIME,
        positions: [
            { axis: RA, index: 3 },
            { axis: DEC, index: 2 },
        ],
    });
    await show(page, 1);
    link.disconnect();
    await expect
        .poll(() => app(page, 'app.isImageAvailable(app.frames[1])'))
        .toBe(false);
    await setAxis(page, TIME, 2);
    await page.getByRole('button', { name: 'Retry' }).first().click();
    await expect
        .poll(
            () =>
                app(
                    page,
                    '!app.isResumingSession && app.frames.every((f) => app.isImageAvailable(f))',
                ),
            { timeout: 20_000 },
        )
        .toBe(true);
    for (const [index, value] of [
        [0, 23],
        [1, 12023],
        [2, 3223],
    ]) {
        await show(page, index);
        await settled(page);
        await expectValue(
            page,
            index === 2 ? 2 : 3,
            index === 2 ? 3 : 2,
            value,
        );
    }
});

test('A workspace on the server restores the axes, their places, the channel map, the played axis, and a moment of another place', async ({
    page,
}) => {
    const name = `e2e-axes-${test.info().workerIndex}-${Date.now()}`;
    const carta = await start(page);
    await open(page, 'axes-energy.fits');
    await setAxis(page, TIME, 1);
    await setAxis(page, ENERGY, 2);
    await page.evaluate(async () => {
        const { app } = window as any;
        const [frame] = app.frames;
        frame.regionSet.addRectangularRegion({ x: 3, y: 3 }, 2, 2);
        const request = {
            fileId: frame.frameInfo.fileId,
            moments: [0],
            axis: 3,
            regionId: -1,
            spectralRange: { min: 0, max: 3 },
            mask: 0,
            pixelRange: { min: 0, max: 0 },
            keep: false,
        };
        await app.requestMoment(request, frame);
        app.updateActiveImageByFrame(frame);
    });
    await setAxis(page, ENERGY, 1);
    await open(page, 'axes-times.fits', {
        x: FREQ,
        y: TIME,
        positions: [
            { axis: RA, index: 3 },
            { axis: DEC, index: 2 },
        ],
    });
    await open(page, 'axes-turned.fits', { x: 1, y: 2, channel: 0 });
    await show(page, 0);
    await page
        .getByTestId(`animator-axis-slider-${ENERGY}`)
        .locator('.bp6-control-indicator')
        .click();
    await page.evaluate(() => {
        const { channelMapStore: map } = (window as any).app;
        map.setNumRows(1);
        map.setChannelMapEnabled(true);
        map.setStartChannel(1);
    });
    // The image goes to a channel of the map a moment later.
    await expect
        .poll(() => app(page, 'app.activeFrame.chosen.channel'))
        .toBe(1);
    await settled(page);
    const state = () =>
        page.evaluate(() => {
            const { app } = window as any;
            const { channelMapStore: map, animatorStore: animator } = app;
            return {
                images: app.frames
                    .map((f: any) => [
                        f.filename,
                        [...f.backendPixels.axisPositions].join(),
                        f.regionSet.regions.length,
                    ])
                    .sort(),
                map: [map.isChannelMapEnabled, map.channelArray],
                animator: [animator.animationMode, animator.animatedAxisName],
                active: app.activeFrame?.filename,
            };
        });
    const saved = await state();
    expect(saved).toMatchObject({
        map: [true, [1, 2]],
        animator: [4, 'ENERGY'],
        active: 'axes-energy.fits',
    });
    try {
        expect(await app(page, `app.saveWorkspace('${name}')`)).toBe(true);
        await carta.goto();
        await app(page, `app.loadWorkspace('${name}')`);
        await expect.poll(state, { timeout: 15_000 }).toEqual(saved);
        await app(page, 'app.channelMapStore.setChannelMapEnabled(false)');
        for (const [file, x, y, value] of [
            ['axes-energy.fits', 3, 2, 11123],
            // Of all channels at energy 2
            ['axes-energy.fits.moment.average', 3, 2, 21173],
            ['axes-times.fits (FREQ by TIME)', 1, 2, 2123],
            ['axes-turned.fits (RA by DEC over FREQ)', 3, 2, 23],
        ] as const) {
            await page.evaluate((file) => {
                const { app } = window as any;
                app.updateActiveImageByFrame(
                    app.frames.find((f: any) => f.filename === file),
                );
            }, file);
            await settled(page);
            await expectValue(page, x, y, value);
        }
    } finally {
        await app(page, `app.apiService.clearWorkspace('${name}')`).catch(
            () => undefined,
        );
    }
});
