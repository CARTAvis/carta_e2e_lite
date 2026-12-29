import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '../fixtures';
import { PlaywrightDevPage, waitForTiles } from '../utilities';

// Pixel sizes from the headers, in arcsec: CDELT2 * 3600
const PIXEL_ARCSEC: Record<string, number> = {
    'cube.fits': 3.6,
    'match-rotated.fits': 2.88,
    'M17_SWex.fits': 0.39999999999996,
    'view-beam.fits': 3.6,
};
// The bar is a line of this width with a cap at each end, so it is drawn this much longer.
const LINE_WIDTH = 2;
const PADDING = 10;

type Box = { left: number; top: number; right: number; bottom: number };
type Drawn = {
    /** The box of all pixels of the overlay, from the top left of its panel, in CSS pixels */
    box: Box;
    /** The longest horizontal line */
    length: number;
    /** The panel on the page */
    panel: { left: number; top: number; width: number; height: number };
    color: string;
};

const app = <T>(page: Page, code: string) =>
    page.evaluate(
        (code) => new Function('app', `return ${code}`)((window as any).app),
        code,
    ) as Promise<T>;

/** What the stages with the class draw, from the top left panel to the bottom right one. A stage without pixels is left out. */
const drawn = (page: Page, stage: string): Promise<Drawn[]> =>
    page.locator(`.${stage} canvas`).evaluateAll((canvases) => {
        const found = (canvases as HTMLCanvasElement[]).flatMap((canvas) => {
            const rect = canvas.getBoundingClientRect();
            const ratio = canvas.width / rect.width;
            const { data } = canvas
                .getContext('2d')!
                .getImageData(0, 0, canvas.width, canvas.height);
            let [left, top, right, bottom, length] = [
                Infinity,
                Infinity,
                -Infinity,
                -Infinity,
                0,
            ];
            let color = '';
            for (let y = 0; y < canvas.height; y++) {
                let run = 0;
                for (let x = 0; x < canvas.width; x++) {
                    const offset = (y * canvas.width + x) * 4;
                    run = data[offset + 3] > 127 ? run + 1 : 0;
                    if (run) {
                        left = Math.min(left, x);
                        right = Math.max(right, x + 1);
                        top = Math.min(top, y);
                        bottom = Math.max(bottom, y + 1);
                    }
                    if (run > length) {
                        length = run;
                        color = data.slice(offset, offset + 3).join(',');
                    }
                }
            }
            return length
                ? [
                      {
                          box: {
                              left: left / ratio,
                              top: top / ratio,
                              right: right / ratio,
                              bottom: bottom / ratio,
                          },
                          length: length / ratio,
                          panel: {
                              left: rect.left,
                              top: rect.top,
                              width: rect.width,
                              height: rect.height,
                          },
                          color,
                      },
                  ]
                : [];
        });
        return found.sort(
            (a, b) => a.panel.top - b.panel.top || a.panel.left - b.panel.left,
        );
    });

const bars = (page: Page) => drawn(page, 'scale-bar-stage');
const beams = (page: Page) => drawn(page, 'beam-profile-stage');

/** How many screen pixels an arcsec has, from the header and from the part of the image that the panel shows. */
async function pixelsPerArcsec(page: Page, index: number) {
    const view = await app<{ name: string; pixels: number }>(
        page,
        `(() => {
            const frame = app.frames[${index}];
            const shown = frame.spatialReference ?? frame;
            const {xMin, xMax} = shown.requiredFrameView;
            return {name: shown.frameInfo.fileInfo.name, pixels: shown.renderWidth / (xMax - xMin)};
        })()`,
    );
    return view.pixels / PIXEL_ARCSEC[view.name];
}

/** The longest 1, 2 or 5 times a power of ten that is not more than a fifth of the panel, in arcsec */
function automaticLength(panelWidth: number, scale: number) {
    const most = ((panelWidth - 2 * PADDING) * 0.2) / scale;
    // From 1' and 1 degree on, the length is round in that unit.
    const unit = most >= 3600 ? 3600 : most >= 60 ? 60 : most >= 1 ? 1 : 1e-3;
    const power = 10 ** Math.floor(Math.log10(most / unit) + 1e-9);
    const digit = [5, 2, 1].find(
        (d) => d * power <= (most / unit) * (1 + 1e-9),
    )!;
    return digit * power * unit;
}

const setBar = (page: Page, index: number, settings: string) =>
    app(
        page,
        `app.scripting.setScaleBar(app.frames[${index}].frameInfo.fileId, ${settings})`,
    );
const setBeam = (page: Page, index: number, settings: string) =>
    app(
        page,
        `app.scripting.setBeam(app.frames[${index}].frameInfo.fileId, ${settings})`,
    );
const barSettings = (page: Page, index: number) =>
    app<any>(
        page,
        `app.scripting.getScaleBar(app.frames[${index}].frameInfo.fileId).settings`,
    );

const isInside = ({ box, panel }: Drawn) =>
    box.left >= 0 &&
    box.top >= 0 &&
    box.right <= panel.width &&
    box.bottom <= panel.height;
const overlaps = (a: Box, b: Box) =>
    a.left < b.right &&
    b.left < a.right &&
    a.top < b.bottom &&
    b.top < a.bottom;

/** The bar of an image has its length in pixels, is inside its panel and keeps the padding of its corner. */
async function expectBar(
    page: Page,
    bar: Drawn,
    index: number,
    arcsec: number | 'automatic',
    name: string,
) {
    const scale = await pixelsPerArcsec(page, index);
    const length =
        arcsec === 'automatic'
            ? automaticLength(bar.panel.width, scale)
            : arcsec;
    expect(
        Math.abs(bar.length - LINE_WIDTH - length * scale),
        `${name}: ${bar.length - LINE_WIDTH} pixels for ${length} arcsec with ${scale} pixels each`,
    ).toBeLessThanOrEqual(1);
    expect(isInside(bar), `${name} is inside its panel`).toBe(true);
}

async function open(page: Page, files: string[]) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    for (const [index, file] of files.entries())
        await carta.loadImage(file, index > 0);
    return carta;
}

async function grid(page: Page, columns: number, rows: number) {
    await app(
        page,
        `(() => {
            const config = app.imageViewConfigStore;
            config.setMultiPanelEnabled(true);
            config.setMultiPanelMode('fixed');
            config.setPanelColumns(${columns});
            config.setPanelRows(${rows});
        })()`,
    );
}

/** Waits for the number of bars, and until they stay the same. */
async function settled(page: Page, count: number) {
    await page.mouse.move(0, 0);
    let last = '';
    await expect
        .poll(async () => {
            const now = await bars(page);
            const text = JSON.stringify(now);
            const isSame = text === last;
            last = text;
            return isSame ? now.length : -1;
        })
        .toBe(count);
    return bars(page);
}

async function dragBy(page: Page, bar: Drawn, x: number, y: number) {
    const start = {
        x: bar.panel.left + (bar.box.left + bar.box.right) / 2,
        y: bar.panel.top + (bar.box.top + bar.box.bottom) / 2,
    };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + x, start.y + y, { steps: 5 });
    await page.mouse.up();
}

/** Exports the view and returns the length and the row of the longest line with the color, and the width of the picture. */
async function exportedLine(page: Page, scale: number, color: number[]) {
    const download = page.waitForEvent('download');
    await app(page, `app.exportImage(${scale})`);
    const png = readFileSync(await (await download).path()).toString('base64');
    return page.evaluate(
        async ({ png, color }) => {
            const image = new Image();
            image.src = `data:image/png;base64,${png}`;
            await image.decode();
            const canvas = document.createElement('canvas');
            [canvas.width, canvas.height] = [image.width, image.height];
            const context = canvas.getContext('2d')!;
            context.drawImage(image, 0, 0);
            const { data } = context.getImageData(
                0,
                0,
                canvas.width,
                canvas.height,
            );
            let [longest, top] = [0, 0];
            for (let y = 0; y < canvas.height; y++) {
                let run = 0;
                for (let x = 0; x <= canvas.width; x++) {
                    const offset = (y * canvas.width + x) * 4;
                    const isColor =
                        x < canvas.width &&
                        color.every(
                            (value, i) =>
                                Math.abs(data[offset + i] - value) < 60,
                        );
                    if (isColor) run++;
                    else {
                        if (run > longest) [longest, top] = [run, y];
                        run = 0;
                    }
                }
            }
            return { width: canvas.width, longest, top };
        },
        { png, color },
    );
}

test.setTimeout(90_000);

test.describe('Scale bar in several panels', () => {
    test('Images that are not matched have their own lengths, settings and corners', async ({
        page,
    }) => {
        await open(page, ['cube.fits', 'M17_SWex.fits']);
        await grid(page, 2, 1);
        await app(page, 'app.frames[0].setZoom(20)');
        await app(page, 'app.frames[1].setZoom(1.7)');
        await setBar(page, 0, '{isVisible: true}');
        await setBar(page, 1, "{isVisible: true, corner: 'top-left'}");
        const [left, right] = await settled(page, 2);
        await expectBar(page, left, 0, 'automatic', 'cube');
        await expectBar(page, right, 1, 'automatic', 'M17');
        // The padding of the corner is up to the line, and the caps are half a line wider.
        expect(left.panel.width - left.box.right).toBeCloseTo(PADDING - 1, 0);
        expect(right.box.left).toBeCloseTo(PADDING - 1, 0);

        // A panel of another size has another automatic length.
        await grid(page, 1, 1);
        const [wide] = await settled(page, 1);
        expect(wide.panel.width).toBeGreaterThan(left.panel.width * 1.5);
        await expectBar(page, wide, 1, 'automatic', 'M17 in the whole view');

        // A fixed length does not follow the zoom, only its size on the screen does.
        await grid(page, 2, 1);
        await setBar(
            page,
            0,
            "{lengthMode: 'fixed', length: 7, unit: 'arcsec'}",
        );
        for (const zoom of [5, 23.7]) {
            await app(page, `app.frames[0].setZoom(${zoom})`);
            const [bar] = await settled(page, 2);
            await expectBar(page, bar, 0, 7, `7 arcsec at zoom ${zoom}`);
        }
        // The cursor information of the active image covers the top.
        await setBar(page, 1, "{corner: 'bottom-right'}");
        await settled(page, 2);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'two-images.png',
        );
    });

    test('The same length has the same size on images matched with other pixel sizes and a rotation', async ({
        page,
    }) => {
        await open(page, ['cube.fits', 'match-rotated.fits']);
        await grid(page, 2, 1);
        await app(page, 'app.setSpatialMatchingEnabled(app.frames[1], true)');
        await expect
            .poll(() => app(page, '!!app.frames[1].spatialReference'))
            .toBe(true);
        for (const index of [0, 1])
            await setBar(
                page,
                index,
                "{isVisible: true, lengthMode: 'fixed', length: 10, unit: 'arcsec'}",
            );
        for (const zoom of [12, 31.3]) {
            await app(page, `app.frames[0].setZoom(${zoom})`);
            const found = await settled(page, 2);
            await expectBar(page, found[0], 0, 10, `cube at ${zoom}`);
            await expectBar(page, found[1], 1, 10, `rotated at ${zoom}`);
            expect(
                Math.abs(found[0].length - found[1].length),
            ).toBeLessThanOrEqual(1);
        }
        await setBar(page, 0, "{lengthMode: 'auto'}");
        await setBar(page, 1, "{lengthMode: 'auto'}");
        const automatic = await settled(page, 2);
        await expectBar(page, automatic[0], 0, 'automatic', 'cube');
        await expectBar(page, automatic[1], 1, 'automatic', 'rotated');
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'matched-images.png',
        );
    });

    test('The bar keeps its corner in other grids, windows and pages', async ({
        page,
    }) => {
        await open(page, ['cube.fits', 'M17_SWex.fits', 'match-rotated.fits']);
        const corners = ['bottom-left', 'top-right', 'bottom-right'];
        for (const [index, corner] of corners.entries())
            await setBar(
                page,
                index,
                `{isVisible: true, corner: '${corner}', shiftX: 12, shiftY: 7}`,
            );
        const gapsOf = ({ box, panel }: Drawn, corner: string) => [
            corner.endsWith('left') ? box.left : panel.width - box.right,
            corner.startsWith('top') ? box.top : panel.height - box.bottom,
        ];
        const check = async (shown: number[], name: string) => {
            const found = await settled(page, shown.length);
            for (const [place, index] of shown.entries()) {
                await expectBar(
                    page,
                    found[place],
                    index,
                    'automatic',
                    `${name}: image ${index}`,
                );
                const [x, y] = gapsOf(found[place], corners[index]);
                expect(x, `${name}: image ${index}`).toBeCloseTo(
                    PADDING + 12 - 1,
                    0,
                );
                // The label starts some pixels inside its line.
                expect(y).toBeGreaterThanOrEqual(PADDING + 7 - 1);
                expect(y).toBeLessThanOrEqual(PADDING + 7 + 4);
            }
        };
        await grid(page, 2, 2);
        await check([0, 1, 2], '2 by 2');
        await grid(page, 3, 1);
        await check([0, 1, 2], '3 by 1');
        await grid(page, 1, 3);
        await check([0, 1, 2], '1 by 3');
        const size = page.viewportSize()!;
        await page.setViewportSize({ width: 900, height: 620 });
        await check([0, 1, 2], 'a smaller window');
        await page.setViewportSize(size);
        await grid(page, 2, 1);
        // The third image is on a page of its own.
        await app(
            page,
            'app.setActiveImage(app.imageViewConfigStore.imageList[2])',
        );
        await check([2], 'second page');
        await app(
            page,
            'app.setActiveImage(app.imageViewConfigStore.imageList[0])',
        );
        await check([0, 1], 'first page again');
    });

    test('Dragging the bar of a panel that is not the active one moves only that bar', async ({
        page,
    }) => {
        await open(page, ['cube.fits', 'M17_SWex.fits']);
        await grid(page, 2, 1);
        // At a top corner, the bars also move with the cursor information of the active image.
        await setBar(page, 0, "{isVisible: true, corner: 'bottom-left'}");
        await setBar(page, 1, "{isVisible: true, corner: 'bottom-left'}");
        await app(
            page,
            'app.setActiveImage(app.imageViewConfigStore.imageList[1])',
        );
        const before = await settled(page, 2);
        const other = await barSettings(page, 1);
        const center = await app(page, '({...app.frames[0].center})');
        await dragBy(page, before[0], 40, -60);
        const after = await settled(page, 2);
        expect(after[0].box.left - before[0].box.left).toBeCloseTo(40, 0);
        expect(after[0].box.top - before[0].box.top).toBeCloseTo(-60, 0);
        expect(after[1].box).toEqual(before[1].box);
        expect(await barSettings(page, 1)).toEqual(other);
        expect(await app(page, '({...app.frames[0].center})')).toEqual(center);
        expect(await barSettings(page, 0)).toMatchObject({
            corner: 'bottom-left',
            shiftX: 40,
            shiftY: 60,
        });
    });

    test('A PV image, an image without a sky and a color blending have no bar, and the image beside them has one', async ({
        page,
    }) => {
        await open(page, ['cube.fits', 'pv-freq.fits', 'minimal_header1.fits']);
        await app(
            page,
            'app.frames.forEach(f => f.overlayScaleBarSettings.setVisible(true))',
        );
        await grid(page, 2, 2);
        const [bar] = await settled(page, 1);
        await expectBar(page, bar, 0, 'automatic', 'cube');
        for (const index of [1, 2])
            expect(
                await app(
                    page,
                    `app.scripting.getScaleBar(app.frames[${index}].frameInfo.fileId).hiddenReason`,
                ),
            ).toBe('unsupported_image');
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'mixed-panels.png',
        );

        await open(page, ['blend-red.fits', 'blend-green.fits']);
        await app(
            page,
            'app.frames.forEach(f => f.overlayScaleBarSettings.setVisible(true))',
        );
        await app(page, 'app.setSpatialMatchingEnabled(app.frames[1], true)');
        await app(page, 'app.imageViewConfigStore.createColorBlending()');
        await grid(page, 2, 2);
        // The two images have their bars, and the blending, as for the beam, has none.
        await settled(page, 2);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'color-blending.png',
        );
    });
});

test('At a top corner, the bar and the beam are below the cursor information while it is shown, but not in a picture', async ({
    page,
}) => {
    await open(page, ['M17_SWex.fits', 'view-beam.fits']);
    await grid(page, 2, 1);
    for (const index of [0, 1]) {
        await setBar(
            page,
            index,
            "{isVisible: true, corner: 'top-left', color: '#ff00ff'}",
        );
        await setBeam(page, index, "{corner: 'top-right'}");
    }
    const info = page.getByTestId('viewer-cursor-info-bar');
    /** The bottom of the cursor information from the top of a panel, and of each panel the tops of the bar and the beam */
    const places = async () => {
        const [first, second] = await settled(page, 2);
        const ellipses = await beams(page);
        const { bottom } = await info.evaluate((div) =>
            div.getBoundingClientRect().toJSON(),
        );
        return {
            info: bottom - first.panel.top,
            bars: [first, second].map(({ box }) => box.top),
            beams: ellipses.map(({ box }) => box.top),
        };
    };
    const activate = (index: number) =>
        app(
            page,
            `app.setActiveImage(app.imageViewConfigStore.imageList[${index}])`,
        );

    // Only the active image has the information.
    await activate(1);
    await expect(info).toHaveCount(1);
    const second = await places();
    expect(second.info).toBeGreaterThan(15);
    for (const tops of [second.bars, second.beams]) {
        // The label starts some pixels inside its line.
        expect(tops[0]).toBeGreaterThanOrEqual(PADDING - 1);
        expect(tops[0]).toBeLessThanOrEqual(PADDING + 4);
        expect(tops[1] - second.info).toBeGreaterThanOrEqual(PADDING - 1);
        expect(tops[1] - second.info).toBeLessThanOrEqual(PADDING + 4);
    }
    await activate(0);
    await expect
        .poll(async () => (await places()).bars[0])
        .toBeGreaterThan(second.bars[0] + 15);
    const first = await places();
    expect(first.bars[0] - first.info).toBeCloseTo(
        second.bars[1] - second.info,
        0,
    );
    expect(first.bars[1]).toBeCloseTo(second.bars[0], 0);
    await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
        'below-the-cursor-information.png',
    );

    // A drag along the information keeps the bar at its corner.
    const [bar] = await settled(page, 2);
    await dragBy(page, bar, 50, 0);
    expect(await barSettings(page, 0)).toMatchObject({
        corner: 'top-left',
        shiftX: 50,
        shiftY: 0,
    });

    // A picture has no information, so it does not matter whether the screen shows it.
    await setBar(page, 1, '{isVisible: false}');
    await waitForTiles(page);
    const picture = await exportedLine(page, 1, [255, 0, 255]);
    await app(
        page,
        "app.preferenceStore.setPreference('cursorInfoVisible', 'never')",
    );
    await expect(info).toHaveCount(0);
    await expect
        .poll(async () => (await bars(page))[0].box.top)
        .toBeLessThan(first.info);
    expect(await exportedLine(page, 1, [255, 0, 255])).toEqual(picture);
});

test.describe('Scale bar in the channel map', () => {
    const mapOf = async (page: Page, columns: number, rows: number) => {
        await app(
            page,
            `(() => {
                app.channelMapStore.setNumColumns(${columns});
                app.channelMapStore.setNumRows(${rows});
            })()`,
        );
        await expect(page.locator('.channel-map-label-span')).toHaveCount(
            Math.min(
                columns * rows,
                await app<number>(
                    page,
                    'app.activeFrame.frameInfo.fileInfoExtended.depth - app.channelMapStore.startChannel',
                ),
            ),
        );
    };

    test('The bar is in the bottom-left panel or in all, clear of the beam and the channel, with its length', async ({
        page,
    }) => {
        await open(page, ['M17_SWex.fits']);
        await setBar(page, 0, '{isVisible: true}');
        const before = await settled(page, 1);
        const settings = await barSettings(page, 0);
        await app(page, 'app.channelMapStore.setChannelMapEnabled(true)');
        for (const line of ['Channel', 'Frequency', 'Velocity'])
            await app(page, `app.channelMapStore.setShow${line}String(true)`);
        for (const [columns, rows] of [
            [1, 1],
            [2, 2],
            [5, 5],
        ]) {
            const count = columns * rows;
            await mapOf(page, columns, rows);
            for (const mode of ['bottom-left', 'all-panels']) {
                await setBar(page, 0, `{channelMapMode: '${mode}'}`);
                await setBeam(page, 0, `{channelMapMode: '${mode}'}`);
                const shown = mode === 'all-panels' ? count : 1;
                const found = await settled(page, shown);
                const ellipses = await beams(page);
                expect(ellipses).toHaveLength(shown);
                const labels = await page
                    .locator('.channel-map-label-span')
                    // The label is as large as its panel, so take only its text.
                    .evaluateAll((spans) =>
                        spans.flatMap((span) =>
                            [...span.children]
                                .filter((line) => line.textContent)
                                .map((line) => {
                                    const text = document.createRange();
                                    text.selectNodeContents(line);
                                    const { left, top, right, bottom } =
                                        text.getBoundingClientRect();
                                    return { left, top, right, bottom };
                                }),
                        ),
                    );
                expect(labels.length).toBe(count * 3);
                const onPage = ({ box, panel }: Drawn) => ({
                    left: box.left + panel.left,
                    right: box.right + panel.left,
                    top: box.top + panel.top,
                    bottom: box.bottom + panel.top,
                });
                for (const [place, bar] of found.entries()) {
                    const name = `${columns} by ${rows}, ${mode}, panel ${place}`;
                    await expectBar(page, bar, 0, 'automatic', name);
                    expect(
                        overlaps(bar.box, ellipses[place].box),
                        `${name}: the beam`,
                    ).toBe(false);
                    expect(
                        labels.some((label) => overlaps(onPage(bar), label)),
                        `${name}: the channel`,
                    ).toBe(false);
                }
                if (shown === 1 && count > 1) {
                    const [all] = found;
                    const panels = await page
                        .locator('.region-stage canvas')
                        .evaluateAll((canvases) =>
                            canvases.map((c) => {
                                const { left, bottom } =
                                    c.getBoundingClientRect();
                                return { left, bottom };
                            }),
                        );
                    expect(all.panel.left).toBeCloseTo(
                        Math.min(...panels.map((p) => p.left)),
                        0,
                    );
                    expect(all.panel.top + all.panel.height).toBeCloseTo(
                        Math.max(...panels.map((p) => p.bottom)),
                        0,
                    );
                }
            }
            await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
                `channel-map-${columns}-by-${rows}.png`,
            );
        }
        // The map leaves the settings of the image as they were, but for the panels of the map.
        await setBar(page, 0, "{channelMapMode: 'bottom-left'}");
        await app(page, 'app.channelMapStore.setChannelMapEnabled(false)');
        await expect(page.locator('.channel-map-label-span')).toHaveCount(0);
        expect(await barSettings(page, 0)).toEqual(settings);
        const after = await settled(page, 1);
        expect(after[0].panel).toEqual(before[0].panel);
        await expectBar(page, after[0], 0, 'automatic', 'after the map');
    });

    test('In the top row, the bar is below the cursor information while the pointer is on the map', async ({
        page,
    }) => {
        await open(page, ['M17_SWex.fits']);
        await setBar(
            page,
            0,
            "{isVisible: true, channelMapMode: 'all-panels', corner: 'top-right'}",
        );
        await app(page, 'app.channelMapStore.setChannelMapEnabled(true)');
        await mapOf(page, 2, 2);
        const before = await settled(page, 4);
        const info = page.getByTestId('viewer-cursor-info-bar');
        await expect(info).toBeHidden();

        const { panel } = before[3];
        await page.mouse.move(panel.left + 60, panel.top + 60);
        await expect(info).toBeVisible();
        const { height } = (await info.boundingBox())!;
        const tops = async () => (await bars(page)).map(({ box }) => box.top);
        const [upper, lower] = [before[0].box.top, before[2].box.top];
        await expect
            .poll(async () =>
                (await tops()).map((top, i) =>
                    Math.round(top - before[i].box.top),
                ),
            )
            .toEqual([height, height, 0, 0].map(Math.round));
        expect(upper).toBeCloseTo(lower, 0);

        await page.mouse.move(0, 0);
        await expect.poll(tops).toEqual(before.map(({ box }) => box.top));
    });

    test('The bar stays through other channels, and follows the zoom and a drag in all panels', async ({
        page,
    }) => {
        await open(page, ['M17_SWex.fits']);
        await setBar(
            page,
            0,
            "{isVisible: true, channelMapMode: 'all-panels', lengthMode: 'fixed', length: 5, unit: 'arcsec'}",
        );
        await app(page, 'app.channelMapStore.setChannelMapEnabled(true)');
        await mapOf(page, 3, 2);
        const first = await settled(page, 6);
        await app(page, 'app.channelMapStore.setNextPage()');
        expect(await settled(page, 6)).toEqual(first);
        await app(page, 'app.channelMapStore.setStartChannel(20)');
        // Channels 20 to 24, and a panel without a channel
        expect(await settled(page, 5)).toEqual(first.slice(0, 5));
        await app(page, 'app.channelMapStore.setStartChannel(3)');
        for (const change of [
            'app.activeFrame.setZoom(3.3)',
            'app.activeFrame.setCenter(60, 100)',
        ]) {
            await app(page, change);
            for (const [place, bar] of (await settled(page, 6)).entries())
                await expectBar(page, bar, 0, 5, `${change}, panel ${place}`);
        }

        const before = await settled(page, 6);
        await dragBy(page, before[1], -30, -20);
        const after = await settled(page, 6);
        for (const [place, bar] of after.entries()) {
            expect(bar.box.left - before[place].box.left).toBeCloseTo(-30, 0);
            expect(bar.box.top - before[place].box.top).toBeCloseTo(-20, 0);
        }
        expect(await app(page, '({...app.activeFrame.center})')).toEqual({
            x: 60,
            y: 100,
        });
    });
});

test('The beam and the bar in one corner, in both themes, and in pictures at 100% and 200%', async ({
    page,
}) => {
    await open(page, ['M17_SWex.fits', 'view-beam.fits']);
    await grid(page, 2, 1);
    for (const index of [0, 1])
        await setBar(
            page,
            index,
            "{isVisible: true, corner: 'bottom-left', isLabelVisible: true}",
        );
    const [light] = await settled(page, 2);
    await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
        'same-corner-light.png',
    );
    await app(page, 'app.setDarkTheme()');
    await expect
        .poll(async () => (await bars(page))[0].color)
        .not.toBe(light.color);
    await settled(page, 2);
    await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
        'same-corner-dark.png',
    );
    await app(page, 'app.setLightTheme()');

    await setBar(
        page,
        0,
        "{color: '#ff00ff', lengthMode: 'fixed', length: 20, unit: 'arcsec', corner: 'top-right'}",
    );
    await setBar(page, 1, '{isVisible: false}');
    await waitForTiles(page);
    const [screen] = await settled(page, 1);
    await expectBar(page, screen, 0, 20, 'on the screen');
    const widths: number[] = [];
    for (const scale of [1, 2]) {
        const picture = await exportedLine(page, scale, [255, 0, 255]);
        widths.push(picture.width);
        const ratio = await page.evaluate(() => devicePixelRatio);
        expect(
            Math.abs(picture.longest - screen.length * scale * ratio),
            `${picture.longest} pixels at ${scale * 100}%, ${screen.length} on the screen`,
        ).toBeLessThanOrEqual(scale);
    }
    // The panels have fractions of pixels.
    expect(Math.abs(widths[1] - widths[0] * 2)).toBeLessThanOrEqual(1);
    // The screen is as before. Its canvases keep the resolution of the picture until they change, so half pixels can show.
    const { box } = (await settled(page, 1))[0];
    for (const side of ['left', 'top', 'right', 'bottom'] as const)
        expect(Math.abs(box[side] - screen.box[side])).toBeLessThan(1);
});

test('A workspace restores the scale bar of each image, and the corner of the beam', async ({
    page,
}) => {
    const name = `e2e-scale-bar-${test.info().workerIndex}-${Date.now()}`;
    const carta = await open(page, ['M17_SWex.fits', 'cube.fits']);
    await grid(page, 2, 1);
    const settings = {
        isVisible: true,
        lengthMode: 'fixed',
        length: 5000,
        unit: 'au',
        distance: 0.5,
        distanceUnit: 'kpc',
        isLabelVisible: true,
        customLabel: '10 mpc',
        corner: 'bottom-left',
        shiftX: 40,
        shiftY: 30,
        color: '#ff00ff',
        width: LINE_WIDTH,
        fontSize: 18,
        channelMapMode: 'all-panels',
    };
    const placement = {
        corner: 'bottom-right',
        shiftX: 20,
        shiftY: 15,
        channelMapMode: 'all-panels',
    };
    await setBar(page, 0, JSON.stringify(settings));
    await setBeam(page, 0, JSON.stringify(placement));
    const [bar] = await settled(page, 1);
    const [beam] = await beams(page);
    // 5000 au at 500 pc are 10 arcsec.
    await expectBar(page, bar, 0, 10, 'before');

    try {
        expect(await app(page, `app.saveWorkspace('${name}')`)).toBe(true);
        await carta.goto();
        await app(page, `app.loadWorkspace('${name}')`);
        const [restored] = await settled(page, 1);
        expect(await barSettings(page, 0)).toEqual(settings);
        expect(await barSettings(page, 1)).toMatchObject({
            isVisible: false,
            corner: 'bottom-right',
        });
        expect(
            await app(
                page,
                `(({corner, shiftX, shiftY, channelMapMode}) => ({corner, shiftX, shiftY, channelMapMode}))(app.frames[0].overlayBeamSettings)`,
            ),
        ).toEqual(placement);
        await expectBar(page, restored, 0, 10, 'restored');
        expect(restored.box).toEqual(bar.box);
        expect((await beams(page))[0].box).toEqual(beam.box);
    } finally {
        await app(page, `app.apiService.clearWorkspace('${name}')`).catch(
            () => undefined,
        );
    }
});
