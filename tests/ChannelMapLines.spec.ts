import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '../fixtures';
import { PlaywrightDevPage } from '../utilities';
import { BackendLink, reconnect } from './helpers/connection';
import { expectSameScreen, settledScreen } from './helpers/workspace';

const app = <T>(page: Page, code: string) =>
    page.evaluate(
        (code) => new Function('app', `return ${code}`)((window as any).app),
        code,
    ) as Promise<T>;

type Place = { x: number; y: number };
const RED = [255, 0, 0];
const GREEN = [0, 255, 0];

/**
 * The places of the pixels with a color in each panel of the map, in pixels of the displayed image that count from 0, and how many
 * screen pixels one of them has.
 */
const placesOf = (page: Page, canvasName: string, color: number[]) =>
    page.evaluate(
        ([canvasName, color]) => {
            const { channelMapStore: map } = (window as any).app;
            const frame = map.displayedFrame;
            const canvas = document.querySelector(
                `.${canvasName}`,
            ) as HTMLCanvasElement;
            const ratio =
                canvas.width / frame.channelMapOuterOverlayStore.renderWidth;
            const { renderWidth, renderHeight, gapX, gapY } =
                frame.channelMapInnerOverlayStore;
            const [width, height] = [renderWidth * ratio, renderHeight * ratio];
            const { xMin, xMax, yMin, yMax } = frame.requiredFrameView;
            const context = canvas.getContext('2d')!;
            const panels = map.channelArray.map((_: number, i: number) => {
                const left = Math.round(
                    (i % map.numColumns) * (renderWidth + gapX) * ratio,
                );
                const top = Math.round(
                    Math.floor(i / map.numColumns) *
                        (renderHeight + gapY) *
                        ratio,
                );
                const { data } = context.getImageData(left, top, width, height);
                const places: { x: number; y: number }[] = [];
                for (let j = 0; j < height; j++)
                    for (let k = 0; k < width; k++) {
                        const at = (j * width + k) * 4;
                        if (
                            data[at + 3] > 200 &&
                            (color as number[]).every(
                                (value, c) =>
                                    Math.abs(data[at + c] - value) < 40,
                            )
                        )
                            places.push({
                                x: xMin + ((k + 0.5) / width) * (xMax - xMin),
                                y: yMax - ((j + 0.5) / height) * (yMax - yMin),
                            });
                    }
                return places;
            });
            return { panels, scale: width / (xMax - xMin) };
        },
        [canvasName, color] as const,
    ) as Promise<{ panels: Place[][]; scale: number }>;

/** The contour of map-steps.fits in a channel */
const STEPS =
    (channel: number) =>
    ({ x }: Place) =>
        x - (3.5 + channel);
/** The one of map-steps-turned.fits, in the pixels of map-steps.fits. Its pixels have half the size, and both have pixel 7 at the same place. */
const TURNED =
    (channel: number) =>
    ({ x, y }: Place) => {
        const [cos, sin] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
        const u = 2 * (cos * (x - 7) + sin * (y - 7)) + 15.5;
        return (u - (11.5 + 4 * channel)) / 2;
    };
/** The channel of map-steps-turned.fits for each channel of map-steps.fits */
const TURNED_CHANNELS = [-1, 0, 0, 1, 1, -1];

/** Each panel has its line, and nothing of the color is more than 2 screen pixels away from it. */
async function expectLines(
    page: Page,
    color: number[],
    lines: (((place: Place) => number) | undefined)[],
    what: string,
) {
    await expect
        .poll(
            async () => {
                const { panels, scale } = await placesOf(
                    page,
                    'contour-canvas',
                    color,
                );
                return panels.map((places, i) => {
                    const line = lines[i];
                    if (!line) return places.length ? 'a line' : 'ok';
                    if (places.length < 50) return `${places.length} pixels`;
                    const furthest = Math.max(
                        ...places.map((place) => Math.abs(line(place))),
                    );
                    return furthest * scale <= 2
                        ? 'ok'
                        : `${furthest * scale} pixels away`;
                });
            },
            { message: what },
        )
        .toEqual(lines.map(() => 'ok'));
}

async function openMap(page: Page, files: string[], columns = 3, rows = 2) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    for (const [i, file] of files.entries()) await carta.loadImage(file, i > 0);
    await page.evaluate(
        async ([columns, rows]) => {
            const { app } = window as any;
            app.preferenceStore.preferences.set('pixelGridVisible', false);
            for (const frame of app.frames.slice(1))
                await app.setSpatialMatchingEnabled(frame, true);
            app.channelMapStore.setNumColumns(columns);
            app.channelMapStore.setNumRows(rows);
            app.setActiveImage(app.imageViewConfigStore.imageList[0]);
        },
        [columns, rows] as const,
    );
    return carta;
}

/** Draws the contours at 0.5 of an image. */
const draw = (page: Page, index: number, [r, g, b]: number[], levels = [0.5]) =>
    page.evaluate(
        ({ index, color, levels }) => {
            const frame = (window as any).app.frames[index];
            frame.contourConfig.setContourConfiguration(levels, 0, 1);
            frame.contourConfig.setColor(color);
            frame.contourConfig.setThickness(2);
            frame.applyContours();
        },
        { index, color: { r, g, b, a: 1 }, levels },
    );

const mapButton = (page: Page) =>
    page.getByTestId('image-view-header-channel-map-button');
/** Turns on the map, with all of the displayed image in each panel. */
async function showMap(page: Page) {
    await mapButton(page).click();
    await app(page, 'app.channelMapStore.displayedFrame.fitZoom()');
}
const pending = (page: Page) => app<string[]>(page, 'app.pendingDrawing');

test.setTimeout(90_000);

test('Each panel has the contours of its own channel, also after paging, a step, new levels, and a zoom', async ({
    page,
}) => {
    await openMap(page, ['map-steps.fits']);
    await draw(page, 0, RED);
    await showMap(page);
    const lines = (channels: number[]) => channels.map(STEPS);
    await expectLines(page, RED, lines([0, 1, 2, 3, 4, 5]), 'at first');
    await expect.poll(() => pending(page)).toEqual([]);
    await page.mouse.move(0, 0);
    await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
        'contours-of-each-channel.png',
    );

    await app(page, 'app.channelMapStore.setNumRows(1)');
    await expectLines(page, RED, lines([0, 1, 2]), 'in one row');
    await app(page, 'app.channelMapStore.setNextPage()');
    await expectLines(page, RED, lines([3, 4, 5]), 'on the next page');
    await app(page, 'app.channelMapStore.setStartChannel(1)');
    await app(page, 'app.channelMapStore.setChannelStep(2)');
    await expectLines(page, RED, lines([1, 3, 5]), 'of every second channel');
    await app(page, 'app.activeFrame.setZoom(app.activeFrame.zoomLevel * 1.2)');
    await expectLines(page, RED, lines([1, 3, 5]), 'after a zoom');

    // Between the pixel with 0 and the one with 1, a level of 0.25 is a quarter of a pixel further left than one of 0.5.
    await draw(page, 0, RED, [0.25]);
    await expectLines(
        page,
        RED,
        [1, 3, 5].map(
            (channel) =>
                ({ x }: Place) =>
                    x - (3.25 + channel),
        ),
        'with another level',
    );
    await expect.poll(() => pending(page)).toEqual([]);

    await app(page, 'app.frames[0].clearContours()');
    await expectLines(page, RED, [undefined, undefined, undefined], 'cleared');
    await draw(page, 0, RED);
    await expectLines(page, RED, lines([1, 3, 5]), 'drawn while the map is on');

    // The normal view has the contours of the channel that it shows.
    await app(page, 'app.frames[0].setChannels(3, 0, true)');
    await mapButton(page).click();
    await app(page, 'app.channelMapStore.setNumColumns(1)');
    await expectLines(page, RED, lines([3]), 'in the normal view');
});

test('Contours of a matched image with smaller pixels, a rotation and wider channels are at their place on the sky', async ({
    page,
}) => {
    await openMap(page, ['map-steps.fits', 'map-steps-turned.fits']);
    await draw(page, 1, GREEN);
    await showMap(page);
    // Without spectral matching, the image has its own channel in all panels.
    await expectLines(page, GREEN, Array(6).fill(TURNED(0)), 'not matched');

    await app(page, 'app.setSpectralMatchingEnabled(app.frames[1], true)');
    await draw(page, 0, RED);
    const matched = TURNED_CHANNELS.map((channel) =>
        channel < 0 ? undefined : TURNED(channel),
    );
    await expectLines(page, GREEN, matched, 'matched');
    await expectLines(page, RED, [0, 1, 2, 3, 4, 5].map(STEPS), 'its own');
    await expect.poll(() => pending(page)).toEqual([]);
    await page.mouse.move(0, 0);
    await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
        'contours-of-a-matched-image.png',
    );

    // The other way: the turned image is displayed, and has only 2 channels.
    await app(
        page,
        'app.setActiveImage(app.imageViewConfigStore.imageList[1])',
    );
    await expect
        .poll(() =>
            app(page, 'app.channelMapStore.displayedFrame.frameInfo.fileId'),
        )
        .toBe(1);
    await expect
        .poll(async () =>
            (await placesOf(page, 'contour-canvas', GREEN)).panels.map(
                (places) => places.length > 50,
            ),
        )
        .toEqual([true, true]);
});

test('A color blending has the contours of its layers, and hides them with its button', async ({
    page,
}) => {
    await openMap(page, ['map-steps.fits', 'map-steps-turned.fits']);
    await app(page, 'app.setSpectralMatchingEnabled(app.frames[1], true)');
    await app(page, 'app.imageViewConfigStore.createColorBlending()');
    await draw(page, 0, RED);
    await draw(page, 1, GREEN);
    await showMap(page);
    const matched = TURNED_CHANNELS.map((channel) =>
        channel < 0 ? undefined : TURNED(channel),
    );
    await expectLines(page, RED, [0, 1, 2, 3, 4, 5].map(STEPS), 'base');
    await expectLines(page, GREEN, matched, 'layer');
    await app(page, 'app.activeImage.store.toggleContourVisible()');
    await expectLines(page, RED, Array(6).fill(undefined), 'hidden');
    await app(page, 'app.activeImage.store.toggleContourVisible()');
    await expectLines(page, RED, [0, 1, 2, 3, 4, 5].map(STEPS), 'shown again');
});

test('The vectors have one scale in all panels, and their size follows the intensity of the channel', async ({
    page,
}) => {
    await openMap(page, ['map-base.fits']);
    await page.evaluate(() => {
        const frame = (window as any).app.frames[0];
        const config = frame.vectorOverlayConfig;
        // Squares without an angle, one for 4 x 4 pixels, from 4 to 24 pixels on the screen
        config.setVectorOverlayConfiguration(
            -1,
            0,
            4,
            false,
            false,
            0,
            false,
            0,
            0,
        );
        config.setColor({ r: 255, g: 0, b: 0, a: 1 });
        config.setLengthRange(4, 24);
        frame.applyVectorOverlay();
    });
    await showMap(page);
    /** The number of red pixels of one square, as the length of its side */
    const sides = async () => {
        const { panels } = await placesOf(page, 'vector-overlay-canvas', RED);
        return panels.map((places) => {
            // The square of the pixels 8 to 11
            const own = places.filter(
                ({ x, y }) => x > 7.5 && x < 11.5 && y > 7.5 && y < 11.5,
            );
            return Math.sqrt(own.length);
        });
    };
    // The channels have the intensities 1 to 6.
    await expect
        .poll(async () =>
            (await sides()).map((side, i) => Math.abs(side - (4 + 4 * i)) < 2),
        )
        .toEqual(Array(6).fill(true));
    await expect.poll(() => pending(page)).toEqual([]);
    await page.mouse.move(0, 0);
    await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
        'vectors-of-each-channel.png',
    );
    await app(page, 'app.frames[0].clearVectorOverlay()');
    await expect.poll(sides).toEqual(Array(6).fill(0));
});

test('The lines come again after a reconnect', async ({ page }) => {
    const link = new BackendLink();
    await link.install(page);
    await openMap(page, ['map-steps.fits']);
    await draw(page, 0, RED);
    await showMap(page);
    const lines = [0, 1, 2, 3, 4, 5].map(STEPS);
    await expectLines(page, RED, lines, 'before');
    await reconnect(page, link);
    await expectLines(page, RED, lines, 'after');
    await expect.poll(() => pending(page)).toEqual([]);
});

test('An exported picture has the lines of all panels', async ({ page }) => {
    await openMap(page, ['map-steps.fits']);
    await draw(page, 0, RED);
    await showMap(page);
    // Without waiting for the lines, because the export has to do that.
    const download = page.waitForEvent('download');
    await app(page, 'app.exportImage(1)');
    const png = readFileSync(await (await download).path()).toString('base64');
    const columns = await page.evaluate(async (png) => {
        const image = new Image();
        image.src = `data:image/png;base64,${png}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        [canvas.width, canvas.height] = [image.width, image.height];
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 0, 0);
        // A quarter of the height is in the upper row of panels, and three quarters in the lower one.
        return [0.25, 0.7].map((row) => {
            const { data } = context.getImageData(
                0,
                Math.round(row * image.height),
                image.width,
                1,
            );
            let count = 0;
            let isInLine = false;
            for (let x = 0; x < image.width; x++) {
                const [r, g, b] = data.slice(4 * x, 4 * x + 3);
                const isRed = r > 215 && g < 40 && b < 40;
                if (isRed && !isInLine) count++;
                isInLine = isRed;
            }
            return count;
        });
    }, png);
    expect(columns).toEqual([3, 3]);
});

const mapState = (page: Page) =>
    app(
        page,
        `(({channelMapStore: map, activeFrame}) => ({
            isOn: map.isChannelMapEnabled, channels: map.channelArray, grid: [map.numColumns, map.numRows], step: map.channelStep,
            labels: [map.shouldShowChannelString, map.shouldShowFrequencyString, map.shouldShowVelocityString],
            units: [map.shouldShowFrequencyStringUnit, map.shouldShowVelocityStringUnit],
            text: [map.font, map.fontSize, map.hasCustomColor, map.color],
            channel: activeFrame?.requiredChannel
        }))(app)`,
    );

test('A workspace restores the channel map with its lines, and one without a map has the normal view', async ({
    page,
}) => {
    const id = `${test.info().workerIndex}-${Date.now()}`;
    const [name, plain] = [`e2e-map-${id}`, `e2e-no-map-${id}`];
    const carta = await openMap(page, ['map-steps.fits']);
    await draw(page, 0, RED);
    const normal = await mapState(page);
    try {
        await app(page, 'app.channelMapStore.setNumColumns(2)');
        await app(page, 'app.channelMapStore.setNumRows(2)');
        expect(await app(page, `app.saveWorkspace('${plain}')`)).toBe(true);

        await page.evaluate(() => {
            const { channelMapStore: map } = (window as any).app;
            map.setNumColumns(3);
            map.setNumRows(1);
            map.setChannelStep(2);
            map.setShowChannelString(true);
            map.setShowFrequencyString(true);
            map.setShowFrequencyStringUnit(false);
            map.setFont(2);
            map.setFontSize(18);
            map.setCustomColor(true);
            map.setColor('#00ff00');
        });
        await showMap(page);
        // The selected channel is not that of the first panel.
        await app(page, 'app.channelMapStore.setStartChannel(1)');
        await app(page, 'app.activeFrame.setChannels(3, 0, true)');
        await app(
            page,
            'app.activeFrame.setZoom(app.activeFrame.zoomLevel * 1.2)',
        );
        const lines = [1, 3, 5].map(STEPS);
        await expectLines(page, RED, lines, 'before');
        const saved = await mapState(page);
        expect(saved).toMatchObject({
            isOn: true,
            channels: [1, 3, 5],
            channel: 3,
        });
        expect(await app(page, `app.saveWorkspace('${name}')`)).toBe(true);
        const before = await settledScreen(page);

        await carta.goto();
        await app(page, `app.loadWorkspace('${name}')`);
        await expectLines(page, RED, lines, 'restored');
        expect(await mapState(page)).toEqual(saved);
        await expectSameScreen(page, test.info(), before);
        expect(await mapState(page), 'after a while').toEqual(saved);

        await app(page, `app.loadWorkspace('${plain}')`);
        expect(await mapState(page)).toMatchObject({
            isOn: false,
            grid: [2, 2],
            step: 1,
            labels: [false, false, false],
            text: (normal as any).text,
        });
        await expect(page.locator('.channel-map-label-span')).toHaveCount(0);
    } finally {
        for (const workspace of [name, plain])
            await app(
                page,
                `app.apiService.clearWorkspace('${workspace}')`,
            ).catch(() => undefined);
    }
});

test('A workspace whose image has fewer channels now shows the nearest ones, and its report says so', async ({
    page,
}) => {
    const name = `e2e-map-short-${test.info().workerIndex}-${Date.now()}`;
    const carta = await openMap(page, ['map-steps.fits'], 2, 1);
    await showMap(page);
    try {
        expect(await app(page, `app.saveWorkspace('${name}')`)).toBe(true);
        await page.evaluate(async (name) => {
            const { apiService } = (window as any).app;
            const workspace = await apiService.getWorkspace(name);
            Object.assign(workspace.channelMap, {
                startChannel: 20,
                channelStep: 9,
            });
            await apiService.setWorkspace(name, workspace, true);
        }, name);
        await carta.goto();
        await app(page, `app.loadWorkspace('${name}')`);
        expect(await mapState(page)).toMatchObject({
            isOn: true,
            channels: [5],
            step: 5,
        });
        await expect(
            page.getByText(
                'map-steps.fits has no channel 20, so the channel map starts at channel 5',
            ),
        ).toBeVisible();
        await expect(
            page.getByText(
                'The channel map of map-steps.fits cannot have a step of 9 channels, so it has a step of 5',
            ),
        ).toBeVisible();
    } finally {
        await app(page, `app.apiService.clearWorkspace('${name}')`).catch(
            () => undefined,
        );
    }
});
