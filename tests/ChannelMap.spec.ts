import { test, expect, type Locator, type Page } from '../fixtures';
import { PlaywrightDevPage } from '../utilities';
import { BackendLink, isEvent, reconnect } from './helpers/connection';
import { icdEvent } from './helpers/icd';
import { BackendGate } from './helpers/workspace';

const widget = (page: Page) => page.locator('.channel-map-control-containers');
const field = (page: Page, label: string) =>
    widget(page).locator('.bp6-form-group').filter({ hasText: label });
const labels = (page: Page) => page.locator('.channel-map-label-span');
const startChannel = (page: Page) =>
    widget(page).getByRole('spinbutton', { name: 'Start channel' });
const spinButtons = (page: Page, label: string) =>
    field(page, label).locator('.bp6-button-group.bp6-vertical button');

async function setNumber(input: Locator, value: number) {
    await input.fill(String(value));
    await input.press('Enter');
    await input.press('Tab');
}

async function expectChannels(page: Page, channels: number[]) {
    await expect(labels(page)).toHaveText(channels.map(String));
    // Channel selection is debounced; labels alone can precede the histogram.
    await expect
        .poll(() =>
            page.evaluate((channels) => {
                const frame = (window as any).app.activeFrame;
                return (
                    channels.includes(frame.channel) &&
                    frame.requiredChannel === frame.channel &&
                    frame.renderConfig.histChannel === frame.channel
                );
            }, channels),
        )
        .toBe(true);
}

// Per channel of the first image: how many of its tiles are not here yet, and whether every tile that
// the view needs is in the GPU cache, which the panel is drawn from.
const channelTiles = (page: Page, channels: number[]) =>
    page.evaluate((channels) => {
        const app = (window as any).app;
        const service = app.tileService;
        const frame = app.frames[0];
        const { fileId } = frame.frameInfo;
        const { stokes } = frame;
        const [tiles] = frame.requiredTiles;
        return channels.map((channel) => {
            const key = `${fileId}_${stokes}_${channel}`;
            return {
                pending:
                    (service.owedTiles.get(key)?.size ?? 0) +
                    (service.decompressingTiles.get(key)?.size ?? 0),
                cached: tiles.every((tile: any) =>
                    service.getTile(
                        tile.encode(),
                        { fileId, channel, stokes },
                        true,
                    ),
                ),
            };
        });
    }, channels);

// A panel is drawn once its channel's tiles are cached.
async function waitForChannelTiles(page: Page, channels: number[]) {
    await expect
        .poll(async () =>
            (await channelTiles(page, channels)).every(
                (c) => c.cached && !c.pending,
            ),
        )
        .toBe(true);
}

async function toggle(page: Page, label: string) {
    await field(page, label).locator('.bp6-control-indicator').first().click();
}

async function openMap(page: Page) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    await carta.selectMenuItem('Widgets', 'Channel Map Control');
    await toggle(page, 'Enable channel map mode');
    await expect(labels(page)).toHaveCount(4);
    return carta;
}

test.describe('Channel Map Widget', () => {
    test.setTimeout(90000);
    test.beforeEach(async ({ page }) => page.setDefaultTimeout(10000));

    test('Shows an empty state without an image', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await page
            .getByTestId('file-browser-dialog-header-close-button')
            .click();
        await carta.selectMenuItem('Widgets', 'Channel Map Control');

        await expect(widget(page)).toContainText('No file loaded');
        await expect(
            page.getByTestId('channel-map-control-0-header-title'),
        ).toBeVisible();
    });

    test('Navigates channels and pages, resizes the grid, and rejects invalid input', async ({
        page,
    }) => {
        const carta = await openMap(page);
        await toggle(page, 'Show channel string');
        const columns = widget(page).getByRole('spinbutton', {
            name: 'Number of columns',
        });
        const rows = widget(page).getByRole('spinbutton', {
            name: 'Number of rows',
        });
        await expect(columns).toHaveValue('2');
        await expect(rows).toHaveValue('2');
        await setNumber(rows, 1);
        await expectChannels(page, [0, 1]);
        await spinButtons(page, 'Number of rows').first().click();
        await expectChannels(page, [0, 1, 2, 3]);
        await spinButtons(page, 'Number of rows').last().click();
        await expectChannels(page, [0, 1]);

        const buttons = widget(page).locator(
            '.channel-map-channel-control-buttons button',
        );
        await expect(buttons).toHaveCount(4);
        await buttons.nth(0).click(); // previous page at the lower bound
        await expect(startChannel(page)).toHaveValue('0');
        await buttons.nth(1).click(); // previous channel at the lower bound
        await expect(startChannel(page)).toHaveValue('0');
        await buttons.nth(2).click();
        await expectChannels(page, [1, 2]);
        await buttons.nth(3).click();
        await expectChannels(page, [3, 4]);
        await buttons.nth(2).click();
        await expectChannels(page, [4]);
        await buttons.nth(3).click(); // no channel beyond the cube
        await expect(startChannel(page)).toHaveValue('4');
        await buttons.nth(1).click();
        await buttons.nth(0).click();
        await expectChannels(page, [1, 2]);

        await setNumber(startChannel(page), 99);
        await expectChannels(page, [1, 2]);
        await setNumber(startChannel(page), 0);
        await spinButtons(page, 'Start channel').first().click();
        await expectChannels(page, [1, 2]);
        await spinButtons(page, 'Start channel').last().click();
        await expectChannels(page, [0, 1]);
        // At 0 the button is disabled, so the browser does not tell it that the mouse is released. After 0.3 s it would step down again.
        await page.waitForTimeout(500);
        const slider = field(page, 'Start channel').getByRole('slider');
        await slider.focus();
        await slider.press('Home');
        await slider.press('ArrowRight');
        await slider.press('ArrowRight');
        await expectChannels(page, [2, 3]);
        await slider.press('ArrowLeft');
        await slider.press('ArrowLeft');
        await expect(startChannel(page)).toHaveValue('0');
        await setNumber(columns, 1);
        await expectChannels(page, [0]);
        await spinButtons(page, 'Number of columns').first().click();
        await expectChannels(page, [0, 1]);
        await spinButtons(page, 'Number of columns').last().click();
        await expectChannels(page, [0]);
        await carta.closeWidget('channel-map-control');
        await page.mouse.move(0, 0);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'ChannelMap-Navigation.png',
        );
    });

    test('Renders label styling and keeps the selected channel in the spectral profile', async ({
        page,
    }) => {
        const carta = await openMap(page);
        await page.evaluate(async () => {
            await (window as any).app.activeFrame.regionSet.addRegionAsync(0, [
                { x: 8, y: 8 },
            ]);
        });
        await expect(startChannel(page)).toHaveValue('0');
        await toggle(page, 'Show channel string');
        await toggle(page, 'Show frequency string');
        await toggle(page, 'Show velocity string');
        await setNumber(startChannel(page), 1);
        await expect(labels(page)).toHaveCount(4);
        await expect(labels(page).first()).toContainText('1');
        await expect(labels(page).first()).toContainText('MHz');
        await expect(labels(page).first()).toContainText('km/s');

        await field(page, 'Show frequency string')
            .getByText('Show unit')
            .click();
        await field(page, 'Show velocity string')
            .getByText('Show unit')
            .click();
        await expect(labels(page).first()).not.toContainText('MHz');
        await expect(labels(page).first()).not.toContainText('km/s');

        await setNumber(
            widget(page).getByRole('spinbutton', { name: 'Font size' }),
            18,
        );
        await expect(labels(page).first()).toHaveCSS('font-size', '18px');
        await spinButtons(page, 'Font').first().click();
        await expect(labels(page).first()).toHaveCSS('font-size', '19px');
        await spinButtons(page, 'Font').last().click();
        await expect(labels(page).first()).toHaveCSS('font-size', '18px');
        await field(page, 'Font').locator('button').first().click();
        await page.locator('.fontselect [role="menuitem"]').nth(1).click();
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.channelMapStore.font),
            )
            .toBe(1);
        await toggle(page, 'Custom color');
        await expect(field(page, 'Color').last()).toBeVisible();
        await field(page, 'Color').last().locator('button.colorselect').click();
        await page.locator('.colorselect [role="menuitem"]').nth(1).click();
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.channelMapStore.color),
            )
            .not.toBe('auto-light_gray');
        await field(page, 'Color').last().locator('button.colorselect').click();
        await page.locator('.colorselect .custom-color button').click();
        await expect(page.locator('.color-picker-popup')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(labels(page).first()).toHaveCSS(
            'border-color',
            'rgb(255, 0, 0)',
        );

        await carta.closeWidget('channel-map-control');
        await page.mouse.move(0, 0);
        const rgb = await page
            .locator('#raster-canvas')
            .first()
            .evaluate((source: HTMLCanvasElement) => {
                const copy = document.createElement('canvas');
                copy.width = source.width;
                copy.height = source.height;
                const context = copy.getContext('2d')!;
                context.drawImage(source, 0, 0);
                return [0.25, 0.75].map((x) =>
                    Array.from(
                        context.getImageData(
                            Math.floor(copy.width * x),
                            Math.floor(copy.height * 0.25),
                            1,
                            1,
                        ).data,
                    ),
                );
            });
        for (const [sample, ranges] of [
            [
                rgb[0],
                [
                    [225, 255],
                    [150, 200],
                    [0, 60],
                    [255, 255],
                ],
            ],
            [
                rgb[1],
                [
                    [225, 255],
                    [220, 255],
                    [120, 190],
                    [255, 255],
                ],
            ],
        ] as const) {
            sample.forEach((value, channel) => {
                expect(value).toBeGreaterThanOrEqual(ranges[channel][0]);
                expect(value).toBeLessThanOrEqual(ranges[channel][1]);
            });
        }
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'ChannelMap-Configured.png',
        );

        await labels(page).nth(2).click({ force: true });
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.activeFrame.channel),
            )
            .toBe(3);
        await expect(labels(page).nth(2)).toHaveCSS(
            'border-color',
            'rgb(255, 0, 0)',
        );
        await page.locator('#SpectralProfilerButton').click();
        await page
            .getByTestId('spectral-profiler-0-content')
            .getByTestId('spectral-profiler-region-dropdown')
            .click();
        await page
            .getByTestId('spectral-profiler-region-dropdown-region-1')
            .click();
        await page.keyboard.press('Escape');
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const app = (window as any).app;
                    const profile = app.spectralProfiles
                        .get(app.activeFrame.frameInfo.fileId)
                        ?.get(1);
                    return Array.from(profile?.profiles?.values() ?? []).some(
                        (series: any) =>
                            Array.from(series.values()).some(
                                (curve: any) => curve.values?.length === 5,
                            ),
                    );
                }),
            )
            .toBe(true);
        const profile = page.locator(
            '.floating-content > .spectral-profiler-widget .line-plot-component',
        );
        await expect(profile).toBeVisible();
        const values = await page.evaluate(() => {
            const app = (window as any).app;
            const profile = app.spectralProfiles
                .get(app.activeFrame.frameInfo.fileId)
                ?.get(1);
            return Array.from(profile?.profiles?.values() ?? []).flatMap(
                (series: any) =>
                    Array.from(series.values()).flatMap((curve: any) =>
                        Array.from(curve.values ?? []),
                    ),
            );
        });
        expect(values).toEqual([1.5, 3, 6, 12, 24]);
        await expect(profile).toHaveScreenshot(
            'ChannelMap-SpectralProfile.png',
        );

        await page.getByTestId('image-view-header-channel-map-button').click();
        await expect(labels(page)).toHaveCount(0);
        await carta.closeWidget('spectral-profiler');
        await page.mouse.move(0, 0);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'ChannelMap-Disabled.png',
        );
    });

    test('Switches the displayed image and handles a single-channel cube', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.loadImage('single.fits', true);
        await carta.selectMenuItem('Widgets', 'Channel Map Control');
        await toggle(page, 'Enable channel map mode');
        const image = widget(page).getByTestId('image-dropdown');
        await expect(image.locator('option')).toHaveCount(2);
        await image.selectOption({ label: '0: cube.fits' });
        await expect(labels(page)).toHaveCount(4);
        await waitForChannelTiles(page, [0, 1, 2, 3]);
        await image.selectOption({ label: '1: single.fits' });
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            'single.fits',
        );
        await expect(labels(page)).toHaveCount(0);
        await expect(
            field(page, 'Start channel').getByRole('slider'),
        ).toBeDisabled();
        await expect(startChannel(page)).toHaveValue('0');
        await setNumber(startChannel(page), 99);
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.channelMapStore.startChannel,
                ),
            )
            .toBe(0);
        await setNumber(startChannel(page), 0);
        await image.selectOption({ label: '0: cube.fits' });
        await expect(labels(page)).toHaveCount(4);
        await waitForChannelTiles(page, [0, 1, 2, 3]);
        await carta.closeWidget('channel-map-control');
        await page.locator('.root-menu').hover({ position: { x: 1, y: 1 } });
        await expect(page.locator('#raster-canvas').first()).toHaveScreenshot(
            'ChannelMap-SourceRestored.png',
        );
    });

    test('Has the tiles of an image that was switched away before they arrived', async ({
        page,
        baseURL,
    }) => {
        // Hold the tiles and the frames that they belong to until released.
        let holding = false;
        const held: (string | Buffer)[] = [];
        let release = () => {};
        const cartaPort = new URL(baseURL!).port;
        await page.routeWebSocket(
            new RegExp(`localhost:${cartaPort}/`),
            (ws) => {
                const server = ws.connectToServer();
                server.onMessage((message) => {
                    const type = Buffer.isBuffer(message)
                        ? message.readUInt16LE(0)
                        : -1;
                    if (
                        holding &&
                        (type === icdEvent.rasterTileData ||
                            type === icdEvent.frameSync)
                    )
                        held.push(message);
                    else ws.send(message);
                });
                release = () => {
                    holding = false;
                    held.splice(0).forEach((message) => ws.send(message));
                };
            },
        );
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.loadImage('single.fits', true);
        await carta.selectMenuItem('Widgets', 'Channel Map Control');
        await toggle(page, 'Enable channel map mode');
        const image = widget(page).getByTestId('image-dropdown');
        await expect(image.locator('option')).toHaveCount(2);
        // Show cube.fits, but keep its channel tiles in flight until the
        // displayed image has changed to single.fits.
        holding = true;
        await image.selectOption({ label: '0: cube.fits' });
        await expect(labels(page)).toHaveCount(4);
        await expect.poll(() => held.length).toBeGreaterThan(0);
        await image.selectOption({ label: '1: single.fits' });
        await expect(labels(page)).toHaveCount(0);
        release();
        // The backend dropped what it had not sent, or its tiles are kept. The map asks for the others.
        await image.selectOption({ label: '0: cube.fits' });
        await expect(labels(page)).toHaveCount(4);
        await waitForChannelTiles(page, [0, 1, 2, 3]);
        await carta.closeWidget('channel-map-control');
        await page.locator('.root-menu').hover({ position: { x: 1, y: 1 } });
        await expect(page.locator('#raster-canvas').first()).toHaveScreenshot(
            'ChannelMap-SourceRestored.png',
        );
    });
});

test.describe('Panels of the channel map', () => {
    test.setTimeout(90_000);
    test.beforeEach(({ page }) => page.setDefaultTimeout(10_000));

    /** The gray level in the middle of each panel, or -1 where nothing is drawn. */
    const panels = (page: Page) =>
        page.evaluate(() => {
            const { channelMapStore: map } = (window as any).app;
            const canvas = document.querySelector(
                '#raster-canvas',
            ) as HTMLCanvasElement;
            const context = canvas.getContext('2d')!;
            const [width, height] = [
                canvas.width / map.numColumns,
                canvas.height / map.numRows,
            ];
            return map.channelArray.map((_: number, i: number) => {
                const x = (i % map.numColumns) + 0.5;
                const y = Math.floor(i / map.numColumns) + 0.5;
                const [red, , , alpha] = context.getImageData(
                    Math.round(x * width),
                    Math.round(y * height),
                    1,
                    1,
                ).data;
                return alpha ? red : -1;
            }) as number[];
        });
    /** iquv.fits has 2^channel (1 + y / 16) times 1, 2, 3 and 4 for I, Q, U and V. The middle is in row 7 or 8. */
    async function expectPanels(page: Page, what: string) {
        await expect
            .poll(
                async () => {
                    const { channels, scale } = await page.evaluate(() => {
                        const { app } = window as any;
                        return {
                            channels: [
                                ...app.channelMapStore.channelArray,
                            ] as number[],
                            scale: app.activeFrame.requiredStokes + 1,
                        };
                    });
                    const shown = await panels(page);
                    return channels
                        .map((channel, i) => ({
                            channel,
                            gray: shown[i],
                            wanted: ((scale * 2 ** channel * 1.47) / 128) * 255,
                        }))
                        .filter(
                            ({ gray, wanted }) =>
                                Math.abs(gray - wanted) > 1 + 0.04 * wanted,
                        );
                },
                { message: `the panels ${what}` },
            )
            .toEqual([]);
        expect((await panels(page)).length).toBeGreaterThan(0);
    }

    for (const [name, choose] of [
        ['a percentile', (r: any) => r.setPercentileRank(100)],
        ['the automatic range', (r: any) => r.setClipRule('auto')],
        ['a custom range', (r: any) => r.setCustomScale(0, 128)],
    ] as const)
        test(`A new page is drawn once, with ${name}`, async ({ page }) => {
            const carta = new PlaywrightDevPage(page);
            await carta.goto();
            await carta.loadImage('iquv.fits');
            await page.evaluate((choose) => {
                const { app } = window as any;
                const { renderConfig } = app.activeFrame;
                renderConfig.setColorMap('gray');
                new Function('r', `(${choose})(r)`)(renderConfig);
                app.channelMapStore.setNumRows(1);
                app.channelMapStore.setChannelMapEnabled(true);
            }, choose.toString());
            await waitForChannelTiles(page, [0, 1]);
            // The grays of the panels after each change, from the last page to the new one
            const pictures = await page.evaluate(async () => {
                const { app } = window as any;
                const canvas = document.querySelector(
                    '#raster-canvas',
                ) as HTMLCanvasElement;
                const picture = () => {
                    const context = canvas.getContext('2d')!;
                    return [0.25, 0.75].map((x) => {
                        const { data } = context.getImageData(
                            Math.round(x * canvas.width),
                            Math.round(canvas.height / 2),
                            1,
                            1,
                        );
                        return data[3] ? data[0] : -1;
                    });
                };
                const frames = async (duration: number) => {
                    const pictures: number[][] = [];
                    const end = performance.now() + duration;
                    while (performance.now() < end) {
                        await new Promise(requestAnimationFrame);
                        const next = picture();
                        if (String(next) !== String(pictures.at(-1)))
                            pictures.push(next);
                    }
                    return pictures;
                };
                await frames(1000);
                app.channelMapStore.setNextPage();
                return frames(1500);
            });
            const [first, last] = [pictures[0], pictures.at(-1)!];
            expect(last).not.toEqual(first);
            expect(last).not.toContain(-1);
            // Tiles can come one after the other, but the color of a panel does not change again.
            for (const picture of pictures.slice(1))
                picture.forEach((gray, panel) =>
                    expect([-1, last[panel]]).toContain(gray),
                );
        });

    test('Shows every nth channel, asks for no channel between them, and goes from panel to panel', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('iquv.fits');
        await page.evaluate(() => {
            const { app } = window as any;
            app.preferenceStore.preferences.set('pixelGridVisible', false);
            const { renderConfig } = app.activeFrame;
            renderConfig.setColorMap('gray');
            renderConfig.setScaling(0);
            renderConfig.setCustomScale(0, 128);
            app.channelMapStore.setNumRows(1);
        });
        await carta.selectMenuItem('Widgets', 'Channel Map Control');
        await toggle(page, 'Enable channel map mode');
        await toggle(page, 'Show channel string');
        const step = widget(page).getByRole('spinbutton', {
            name: 'Channel step',
        });
        await expect(step).toHaveValue('1');
        await expect(labels(page)).toHaveText(['0', '1']);
        await expectPanels(page, 'of consecutive channels');

        await setNumber(step, 3);
        await expect(labels(page)).toHaveText(['0', '3']);
        await expectPanels(page, 'of every third channel');
        await waitForChannelTiles(page, [0, 3]);
        expect(
            (await channelTiles(page, [2])).map(({ cached }) => cached),
        ).toEqual([false]);

        // The image goes to the channel of the next panel, and the map stays where it is.
        await page.getByText('Animator', { exact: true }).first().click();
        const channel = () =>
            page.evaluate(
                () => (window as any).app.activeFrame.requiredChannel,
            );
        await page.getByTestId('animator-next-button').click();
        await expect.poll(channel).toBe(3);
        await page.getByTestId('animator-previous-button').click();
        await expect.poll(channel).toBe(0);
        const modifier = await page.evaluate(() =>
            (window as any).app.modifierString.replace(/[\s+]/g, ''),
        );
        const key = { alt: 'Alt', ctrl: 'Control', cmd: 'Meta' }[
            modifier as string
        ];
        await page.keyboard.press(`${key ?? 'Alt'}+ArrowUp`);
        await expect.poll(channel).toBe(3);
        await expect(labels(page)).toHaveText(['0', '3']);

        // The image has channels 0 to 4.
        await setNumber(step, 9);
        await expect(labels(page)).toHaveText(['0', '3']);
        await setNumber(step, 2);
        await expect(labels(page)).toHaveText(['0', '2']);
        const buttons = widget(page).locator(
            '.channel-map-channel-control-buttons button',
        );
        await buttons.nth(3).click(); // next page
        await expect(labels(page)).toHaveText(['4']);
        await expectPanels(page, 'of the last page');
        await buttons.nth(1).click(); // previous channel
        await expect(labels(page)).toHaveText(['2', '4']);
        await buttons.nth(0).click(); // previous page
        await expect(labels(page)).toHaveText(['0', '2']);
        await expectPanels(page, 'of the first page');

        // A step is only for the map.
        expect(
            await page.evaluate(() => (window as any).app.animatorStore.step),
        ).toBe(1);
        // The image goes to a channel of the first page a moment after the map.
        await expect.poll(channel).toBeLessThan(3);
        await toggle(page, 'Enable channel map mode');
        await expect(labels(page)).toHaveCount(0);
        const before = await channel();
        await page.getByTestId('animator-next-button').click();
        await expect.poll(channel).toBe(before + 1);
    });

    test('Turning on the map during a loop stops the playback, and all panels are drawn', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('iquv.fits');
        await page.evaluate(() => {
            const { app } = window as any;
            app.preferenceStore.preferences.set('pixelGridVisible', false);
            const { renderConfig } = app.activeFrame;
            renderConfig.setColorMap('gray');
            renderConfig.setScaling(0);
            renderConfig.setCustomScale(0, 128);
        });
        const channel = () =>
            page.evaluate(() => (window as any).app.activeFrame.channel);
        await page.getByText('Animator', { exact: true }).first().click();
        const play = page.getByTestId('animator-play-stop-button');
        await play.click();
        await expect.poll(channel).toBeGreaterThan(0);
        await expect(play.locator('.bp6-icon-stop')).toBeVisible();

        await page.getByTestId('image-view-header-channel-map-button').click();
        await expectPanels(page, 'of a map during a loop');
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.tileService.remainingTiles,
                ),
            )
            .toBe(0);
        // The button shows that the playback has stopped. A map has none.
        await expect(play.locator('.bp6-icon-play')).toBeVisible();
        await expect(play).toBeDisabled();
        // The image stays at the channel where it stopped.
        const stopped = await channel();
        await page.waitForTimeout(1000);
        expect(await channel()).toBe(stopped);

        await page.getByTestId('image-view-header-channel-map-button').click();
        await expect(labels(page)).toHaveCount(0);
        await play.click();
        await expect.poll(channel).not.toBe(stopped);
        await play.click();
        await expect(play.locator('.bp6-icon-play')).toBeVisible();
    });

    test('No panel stays empty after scrolling, zooming, another channel, another Stokes, and closing and opening the map', async ({
        page,
    }) => {
        const gate = new BackendGate();
        await gate.install(page);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('iquv.fits');
        await page.evaluate(() => {
            const { app } = window as any;
            app.preferenceStore.preferences.set('pixelGridVisible', false);
            const { renderConfig } = app.activeFrame;
            renderConfig.setColorMap('gray');
            renderConfig.setScaling(0);
        });
        /** Each Stokes has its own limits. */
        const useScale = () =>
            page.evaluate(() =>
                (window as any).app.activeFrame.renderConfig.setCustomScale(
                    0,
                    128,
                ),
            );
        await useScale();
        const button = page.getByTestId('image-view-header-channel-map-button');
        const onMap = (
            action: 'setNextChannel' | 'setPrevChannel' | 'setNextPage',
        ) =>
            page.evaluate(
                (action) => (window as any).app.channelMapStore[action](),
                action,
            );
        await button.click();
        await expectPanels(page, 'of the new map');

        await onMap('setNextChannel');
        await expectPanels(page, 'one channel further');
        // Faster than the backend answers
        for (const action of [
            'setPrevChannel',
            'setNextChannel',
            'setNextPage',
            'setPrevChannel',
        ] as const)
            await onMap(action);
        await expectPanels(page, 'after quick steps');

        for (const zoom of [60, 10, 20])
            await page.evaluate(
                (zoom) => (window as any).app.activeFrame.setZoom(zoom, true),
                zoom,
            );
        await expectPanels(page, 'after zooming');

        await page.evaluate(() => {
            const frame = (window as any).app.activeFrame;
            frame.setChannels(2, frame.requiredStokes, true);
        });
        await expectPanels(page, 'after another channel of the image');

        // Until the tiles of the new Stokes are here, the panels are empty and do not show the old one.
        gate.arm(icdEvent.rasterTileData);
        await page.evaluate(() => {
            const frame = (window as any).app.activeFrame;
            frame.setChannels(frame.requiredChannel, 3, true);
        });
        await expect.poll(() => gate.pending).toBeGreaterThan(0);
        await useScale();
        await expect
            .poll(async () => [...new Set(await panels(page))])
            .toEqual([-1]);
        gate.release();
        await useScale();
        await expectPanels(page, 'of Stokes V');

        await button.click();
        await expect(labels(page)).toHaveCount(0);
        await button.click();
        await expectPanels(page, 'after closing and opening the map');

        // An export waits for the tiles, so it ends only if none is missing.
        const download = page.waitForEvent('download', { timeout: 15_000 });
        await page.evaluate(() => (window as any).app.exportImage(1));
        expect((await download).suggestedFilename()).toMatch(/\.png$/);
        expect(
            await page.evaluate(
                () => (window as any).app.tileService.remainingTiles,
            ),
        ).toBe(0);
    });
});

test('Goes on after a reconnect, with the page that is shown and the next one', async ({
    page,
}) => {
    page.setDefaultTimeout(10_000);
    const link = new BackendLink();
    await link.install(page);
    await openMap(page);
    await waitForChannelTiles(page, [0, 1, 2, 3]);
    await reconnect(page, link);
    await expect(labels(page)).toHaveCount(4);
    await expect
        .poll(() => link.sentNow(isEvent(icdEvent.setChannelMapView)).length)
        .toBeGreaterThan(0);
    await waitForChannelTiles(page, [0, 1, 2, 3]);
    // Channel 4 has never been asked for before.
    await setNumber(startChannel(page), 1);
    await waitForChannelTiles(page, [1, 2, 3, 4]);
    await expect
        .poll(() =>
            page.evaluate(
                () => (window as any).app.activeFrame.renderConfig.histChannel,
            ),
        )
        .toBeGreaterThan(0);
});

test('Has all tiles after a reconnect with another Stokes, also those that the loss interrupted', async ({
    page,
}) => {
    page.setDefaultTimeout(10_000);
    const link = new BackendLink();
    await link.install(page);
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('iquv.fits');
    await carta.selectMenuItem('Widgets', 'Channel Map Control');
    await toggle(page, 'Enable channel map mode');
    await waitForChannelTiles(page, [0, 1, 2, 3]);
    link.hold(isEvent(icdEvent.setChannelMapView));
    await page.evaluate(() =>
        (window as any).app.activeFrame.setChannels(0, 1, true),
    );
    await expect.poll(() => link.held).toBeGreaterThan(0);
    await reconnect(page, link);
    expect((await channelTiles(page, [0])).length).toBe(1);
    await waitForChannelTiles(page, [0, 1, 2, 3]);
    await expect
        .poll(() =>
            page.evaluate(() => (window as any).app.tileService.remainingTiles),
        )
        .toBe(0);
});

test('Returning to the first page cancels a pending channel change', async ({
    page,
}) => {
    await openMap(page);
    await toggle(page, 'Show channel string');
    await expectChannels(page, [0, 1, 2, 3]);
    await page.evaluate(async () => {
        const map = (window as any).app.channelMapStore;
        map.setNextPage();
        map.setPrevPage();
        // Cross the 200 ms debounce before checking for a stale request.
        await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(
        await page.evaluate(
            () => (window as any).app.activeFrame.requiredChannel,
        ),
    ).toBe(0);
    await expectChannels(page, [0, 1, 2, 3]);
});
