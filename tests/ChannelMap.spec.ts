import { test, expect, type Locator, type Page } from '../fixtures';
import { PlaywrightDevPage } from '../utilities';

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

// Per channel of cube.fits (file 0, Stokes I): whether the backend ended its
// tile stream, how many tiles are still requested, and whether every tile the
// view needs is in the GPU cache, which the panel is drawn from.
const channelTiles = (page: Page, channels: number[]) =>
    page.evaluate((channels) => {
        const app = (window as any).app;
        const service = app.tileService;
        const frame = app.frames[0];
        const [tiles] = frame.requiredTiles;
        return channels.map((channel) => {
            const key = `${frame.frameInfo.fileId}_${frame.stokes}_${channel}`;
            return {
                streamed: service.completedChannels.get(key) === true,
                pending: service.pendingRequests.get(key)?.size ?? 0,
                cached: tiles.every((tile: any) =>
                    service.getTile(
                        tile.encode(),
                        frame.frameInfo.fileId,
                        channel,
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

async function openMap(page: Page, file = 'cube.fits') {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage(file);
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
        await carta.loadImage('cube.fits');
        await toggle(page, 'Enable channel map mode');
        await toggle(page, 'Show channel string');
        await widget(page)
            .locator('.channel-map-channel-control-buttons button')
            .last()
            .click();
        await expectChannels(page, [4]);
        await page.evaluate(() => (window as any).app.closeCurrentFile(false));
        await expect(widget(page)).toContainText('No file loaded');
        await expect(labels(page)).toHaveCount(0);
        await carta.loadImage('faint.fits');
        if (
            !(await widget(page)
                .locator('input[type=checkbox]')
                .first()
                .isChecked())
        )
            await toggle(page, 'Enable channel map mode');
        await expectChannels(page, [0, 1, 2, 3]);
        await expect(startChannel(page)).toHaveValue('0');
        await waitForChannelTiles(page, [0, 1, 2, 3]);
        await page.evaluate(() => {
            const app = (window as any).app;
            app.preferenceStore.preferences.set('pixelGridVisible', false);
            const c = app.activeFrame.renderConfig;
            c.setColorMap('gray');
            c.setScaling(0);
            c.setCustomScale(0, 12e-6);
        });
        const centers = () =>
            page
                .locator('#raster-canvas')
                .first()
                .evaluate((source: HTMLCanvasElement) => {
                    const copy = document.createElement('canvas');
                    copy.width = source.width;
                    copy.height = source.height;
                    const ctx = copy.getContext('2d')!;
                    ctx.drawImage(source, 0, 0);
                    return [0, 1, 2, 3].map((i) =>
                        Array.from(
                            ctx.getImageData(
                                Math.floor(copy.width * (i % 2 ? 0.75 : 0.25)),
                                Math.floor(copy.height * (i < 2 ? 0.25 : 0.75)),
                                1,
                                1,
                            ).data,
                        ),
                    );
                });
        // The central raster pixel falls on row 7 or 8 depending on panel rounding.
        // Under a 0–12 microkelvin clip the four panels double in brightness.
        await expect
            .poll(async () =>
                (await centers()).map(([r, g, b, a], i) => {
                    const unit = (255 * 2 ** i) / 12;
                    return (
                        a === 255 &&
                        r === g &&
                        g === b &&
                        r >= Math.floor(1.4375 * unit) - 1 &&
                        r <= Math.ceil(1.5 * unit) + 1
                    );
                }),
            )
            .toEqual([true, true, true, true]);
        await test.info().attach('shorter-map.png', {
            body: await page.getByTestId('viewer-div').screenshot(),
            contentType: 'image/png',
        });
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
        // Tiles that arrive after the switch are dropped and never requested
        // again (see the next test), so let channels 0-3 arrive first.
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
        await page.locator('.root-menu').hover();
        await expect(page.locator('#raster-canvas').first()).toHaveScreenshot(
            'ChannelMap-SourceRestored.png',
        );
    });

    test('Requests the tiles again when the image is switched back before they arrive', async ({
        page,
        baseURL,
    }) => {
        // CARTA defect: TileService.handleStreamedTiles (TileService.ts:598)
        // drops a tile whose channel is not in the displayed image's channel
        // array, but leaves it in pendingRequests. getRequiredRequestTiles
        // (TileService.ts:242) then skips the "pending" tile when the image
        // is shown again, so its panel stays blank. Remove test.fail when
        // switching back requests the dropped tiles again.
        test.fail();
        // Hold raster tiles and their sync messages until released.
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
                    // RASTER_TILE_DATA = 32, RASTER_TILE_SYNC = 49
                    if (holding && (type === 32 || type === 49))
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
        // The released streams of cube.fits end while single.fits is shown.
        await expect
            .poll(async () =>
                (await channelTiles(page, [1, 2, 3])).every(
                    (c) => c.streamed || c.cached,
                ),
            )
            .toBe(true);
        await image.selectOption({ label: '0: cube.fits' });
        await expect(labels(page)).toHaveCount(4);
        await waitForChannelTiles(page, [0, 1, 2, 3]);
        await carta.closeWidget('channel-map-control');
        await page.locator('.root-menu').hover();
        await expect(page.locator('#raster-canvas').first()).toHaveScreenshot(
            'ChannelMap-SourceRestored.png',
        );
    });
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

test('Velocity cube labels follow channel map pages in both units', async ({
    page,
}) => {
    await openMap(page, 'conv-intensity-ms.fits');
    await setNumber(
        widget(page).getByRole('spinbutton', { name: 'Number of rows' }),
        1,
    );
    await toggle(page, 'Show channel string');
    await toggle(page, 'Show frequency string');

    await toggle(page, 'Show velocity string');
    for (const start of [0, 2]) {
        if (start)
            await widget(page)
                .locator('.channel-map-channel-control-buttons button')
                .last()
                .click();
        await expect(startChannel(page)).toHaveValue(String(start));

        for (const i of [0, 1]) {
            const velocity = 1000 + 100 * (start + i);
            const ghz = 102 * (1 - velocity / 299792.458);
            const label = labels(page).nth(i);
            await expect(label).toContainText('km/s');

            await expect(label).toHaveText(
                `${start + i}${ghz.toFixed(4)} GHz${velocity.toFixed(4)} km/s`,
            );
        }
    }
});
