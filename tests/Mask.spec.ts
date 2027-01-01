import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '../fixtures';
import { fixtureFolder, load, PlaywrightDevPage } from '../utilities';
import { BackendLink, reconnect, restored } from './helpers/connection';
import {
    openWorkspace,
    save,
    WorkspaceDatabase,
    workspaceWarnings,
} from './helpers/workspace';

// In channel 0 of cube.fits, a pixel is (1 + y / 16), or -2 times that for x = 2. The
// pixel (1, 1) is NaN. So 1.5 is exactly the value of the row y = 8.
const LIMIT = 1.5;
const ALL = 255;
const KEPT = 8 * 15;

/** The number of pixels with a value that the image view has for the shown plane, and the smallest one. */
const drawnPixels = (page: Page, index = 0, channel?: number) =>
    page.evaluate(
        ({ index, channel }) => {
            const { app } = window as any;
            const frame = app.frames[index];
            const { fileId } = frame.frameInfo;
            const plane = {
                fileId,
                channel: channel ?? frame.shownChannel,
                stokes: frame.shownStokes,
            };
            // The whole image is one tile.
            const [tile] = frame.requiredTiles[0].map((t: any) => t.encode());
            // The page gives the pixels to the GPU, so read them back.
            const { tileService } = app;
            const drawn = tileService.getTile(tile, plane, true);
            const values: number[] = [];
            if (drawn && !drawn.data) {
                const { gl } = tileService;
                const { texture, offset } =
                    tileService.getTileTextureParameters(drawn);
                const pixels = new Float32Array(drawn.width * drawn.height * 4);
                const framebuffer = gl.createFramebuffer();
                gl.getExtension('EXT_color_buffer_float');
                gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
                gl.framebufferTexture2D(
                    gl.FRAMEBUFFER,
                    gl.COLOR_ATTACHMENT0,
                    gl.TEXTURE_2D,
                    texture,
                    0,
                );
                gl.readPixels(
                    offset.x,
                    offset.y,
                    drawn.width,
                    drawn.height,
                    gl.RGBA,
                    gl.FLOAT,
                    pixels,
                );
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                gl.deleteFramebuffer(framebuffer);
                for (let i = 0; i < pixels.length; i += 4)
                    // The shaders take the most negative number for NaN.
                    if (pixels[i] > -1e38) values.push(pixels[i]);
            }
            return {
                count: values.length,
                min: Number(Math.min(...values).toFixed(1)),
            };
        },
        { index, channel },
    );

const histogramCount = (page: Page) =>
    page.evaluate(() =>
        (window as any).app.frames[0].renderConfig.histogram.bins.reduce(
            (sum: number, count: number) => sum + count,
            0,
        ),
    );

const masks = (page: Page, index = 0) =>
    page.evaluate(
        (index) =>
            (window as any).app.frames[index].chosen.pixels.masks.map(
                ({ min, max, isInsideHidden }: any) => ({
                    min: min ?? null,
                    max: max ?? null,
                    isInsideHidden,
                }),
            ),
        index,
    );

async function openMaskTab(page: Page) {
    await page.getByTestId('viewer-div').first().hover();
    await page.evaluate(() => {
        const { app } = window as any;
        app.maskEditor.open(app.activeFrame);
    });
    await expect(page.getByTestId('image-mask-min')).toBeVisible();
}

async function applyMask(page: Page, min: string, max = '') {
    await page.getByTestId('image-mask-min').fill(min);
    await page.getByTestId('image-mask-max').fill(max);
    await page.getByTestId('image-mask-apply').click();
}

const setMask = (page: Page, min: number) =>
    page.evaluate(async (min) => {
        const { app } = window as any;
        await app.applyMasks(app.frames[0], [
            { stokes: 0, min, isInsideHidden: false },
        ]);
    }, min);

/** Makes an image of the maximum over all channels. */
const makeMaximum = (page: Page) =>
    page.evaluate(async () => {
        const { app } = window as any;
        const frame = app.frames[0];
        await app.requestMoment(
            {
                fileId: frame.frameInfo.fileId,
                moments: [9],
                regionId: -1,
                spectralRange: { min: 0, max: 0 },
                mask: 0,
                pixelRange: { min: 0, max: 1 },
                keep: true,
                restFreq: 1e9,
            },
            frame,
        );
    });

test.beforeEach(async ({ page }) => {
    await new PlaywrightDevPage(page).goto();
});

test('A mask hides pixels in the image and in the histogram', async ({
    page,
}) => {
    await load(page, 'cube.fits');
    await expect
        .poll(() => drawnPixels(page))
        .toEqual({ count: ALL, min: -3.9 });
    await openMaskTab(page);
    // The button needs a limit.
    await expect(page.getByTestId('image-mask-apply')).toHaveAttribute(
        'disabled',
    );
    await expect(page.getByTestId('image-list-mask-button')).toHaveCount(0);

    // The pixels of exactly the limit stay.
    await applyMask(page, `${LIMIT}`);
    await expect
        .poll(() => drawnPixels(page))
        .toEqual({ count: KEPT, min: LIMIT });
    await expect.poll(() => histogramCount(page)).toBe(KEPT);
    await expect(page.getByTestId('image-list-mask-button')).toBeVisible();
    await page.getByTestId('image-list-mask-button').hover();
    await expect(page.getByText('Hides pixels below 1.5 K')).toBeVisible();

    // The next channel has the mask too: twice the values, so all but the column x = 2.
    await page.evaluate(() => (window as any).app.frames[0].setChannel(1));
    await expect
        .poll(() => drawnPixels(page))
        .toEqual({ count: 15 * 16 - 1, min: 2 });
    await page.evaluate(() => (window as any).app.frames[0].setChannel(0));

    // The same pixels, hidden instead.
    await page.getByTestId('image-mask-hides').selectOption('inside');
    await page.getByTestId('image-mask-apply').click();
    await expect
        .poll(() => drawnPixels(page))
        .toEqual({ count: ALL - KEPT, min: -3.9 });

    await page.getByTestId('image-mask-remove').click();
    await expect
        .poll(() => drawnPixels(page))
        .toEqual({ count: ALL, min: -3.9 });
    await expect(page.getByTestId('image-list-mask-button')).toHaveCount(0);
    await expect(page.getByTestId('image-mask-min')).toHaveValue('');
});

test('A drag in the histogram gives the range, and its edge means no limit', async ({
    page,
}) => {
    await load(page, 'cube.fits');
    await openMaskTab(page);
    await page.getByTestId('image-mask-select').click();
    const plot = page.locator('.histogram-plot canvas').first();
    const box = (await plot.boundingBox())!;
    // The settings float above the histogram.
    await page.evaluate(() => {
        const { app } = window as any;
        app.widgetsStore.floatingWidgets.forEach((widget: any) =>
            widget.setDefaultPosition?.(0, 0),
        );
    });
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 2, y, { steps: 5 });
    await page.mouse.up();

    await expect(page.getByTestId('image-mask-min')).not.toHaveValue('');
    await expect(page.getByTestId('image-mask-max')).toHaveValue('');
    const min = Number(await page.getByTestId('image-mask-min').inputValue());
    expect(min).toBeGreaterThan(-3);
    expect(min).toBeLessThan(1);
    // Only Apply changes the image, and the drag did not move the clip range.
    expect(await masks(page)).toEqual([]);
    await page.getByTestId('image-mask-apply').click();
    await expect.poll(() => masks(page)).toHaveLength(1);
});

test('A drag in a histogram that is zoomed in gives limits close to its end', async ({
    page,
}) => {
    await load(page, 'cube.fits');
    await openMaskTab(page);
    // The settings float above the histogram. The plot shows the first hundredth of it.
    const [low, high] = await page.evaluate(() => {
        const { app } = window as any;
        app.widgetsStore.floatingWidgets.forEach((widget: any) =>
            widget.setDefaultPosition?.(0, 0),
        );
        const { min, max } = app.activeFrame.renderConfig.histogramMin
            ? {
                  min: app.activeFrame.renderConfig.histogramMin,
                  max: app.activeFrame.renderConfig.histogramMax,
              }
            : { min: 0, max: 0 };
        const end = min + (max - min) / 100;
        [...app.widgetsStore.renderConfigWidgets.values()].forEach(
            (store: any) => store.setXBounds(min, end),
        );
        return [min, end];
    });
    expect(high).toBeGreaterThan(low);
    await page.getByTestId('image-mask-select').click();
    const box = (await page
        .locator('.histogram-plot canvas')
        .first()
        .boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * 0.4, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.8, y, { steps: 5 });
    await page.mouse.up();
    const limit = async (name: string) =>
        Number(await page.getByTestId(`image-mask-${name}`).inputValue());
    await expect(page.getByTestId('image-mask-min')).not.toHaveValue('');
    expect(await limit('min')).toBeGreaterThan(low);
    expect(await limit('max')).toBeGreaterThan(await limit('min'));
    expect(await limit('max')).toBeLessThan(high);
});

test('A workspace keeps the mask, and makes a moment image with the mask that it was made with', async ({
    page,
    context,
}) => {
    const database = new WorkspaceDatabase();
    await database.install(context);
    await page.reload();
    await load(page, 'cube.fits');
    // One without a mask, and one with it.
    await makeMaximum(page);
    await setMask(page, LIMIT);
    await makeMaximum(page);
    await setMask(page, 1.75);
    const before = [ALL, KEPT, 4 * 15];
    const counts = async () => {
        const result = [];
        for (const index of [1, 2, 0]) {
            await page.evaluate((index) => {
                const { app } = window as any;
                app.updateActiveImageByFrame(app.frames[index]);
            }, index);
            await expect
                .poll(async () => (await drawnPixels(page, index)).count)
                .toBeGreaterThan(0);
            result.push((await drawnPixels(page, index)).count);
        }
        return result;
    };
    expect(await counts()).toEqual(before);

    await save(page, database, 'masked');
    expect(await openWorkspace(page, 'masked')).toBe(0);
    expect(await workspaceWarnings(page)).toEqual([]);
    expect(await masks(page)).toEqual([
        { min: 1.75, max: null, isInsideHidden: false },
    ]);
    expect(await counts()).toEqual(before);
});

test('A mask is there again after a lost connection', async ({ page }) => {
    const link = new BackendLink();
    await link.install(page);
    await page.reload();
    await load(page, 'cube.fits');
    await setMask(page, LIMIT);
    await expect
        .poll(() => drawnPixels(page))
        .toEqual({ count: KEPT, min: LIMIT });
    await reconnect(page, link);
    await restored(page, link);
    // Another channel comes from the new connection.
    await page.evaluate(() => (window as any).app.frames[0].setChannel(1));
    await expect
        .poll(() => drawnPixels(page))
        .toEqual({ count: 15 * 16 - 1, min: 2 });
});

test('A mask counts in every panel of an open channel map', async ({
    page,
}) => {
    await load(page, 'cube.fits');
    await page.evaluate(() =>
        (window as any).app.channelMapStore.setChannelMapEnabled(true),
    );
    const counts = () =>
        Promise.all(
            [0, 1, 2, 3].map(
                async (channel) => (await drawnPixels(page, 0, channel)).count,
            ),
        );
    await expect.poll(counts).toEqual([ALL, ALL, ALL, ALL]);
    // The values double with each channel, except for x = 2: -1 and 0 in the channels 1 and 2, and 1 in the channel 3.
    await setMask(page, LIMIT);
    await expect
        .poll(counts)
        .toEqual([KEPT, 15 * 16 - 1, 15 * 16 - 1, 15 * 16 - 1 + 8]);
});

test('A mask that is applied during playback stops it, and counts for the shown channel', async ({
    page,
}) => {
    await load(page, 'cube.fits');
    await openMaskTab(page);
    await page.getByTestId('image-mask-min').fill('100');
    const isPlaying = () =>
        page.evaluate(
            () => (window as any).app.animatorStore.isAnimationActive,
        );
    await page.evaluate(() =>
        (window as any).app.animatorStore.startAnimation(),
    );
    await expect.poll(isPlaying).toBe(true);
    await page.getByTestId('image-mask-apply').click();
    await expect.poll(isPlaying).toBe(false);
    // No pixel is as large as 100.
    await expect.poll(async () => (await drawnPixels(page)).count).toBe(0);
    await page.getByTestId('image-mask-remove').click();
    await expect.poll(async () => (await drawnPixels(page)).count).toBe(ALL);
});

for (const isMaskIgnored of [false, true])
    test(`The dialog saves an image ${isMaskIgnored ? 'without' : 'with'} its mask`, async ({
        page,
    }) => {
        await load(page, 'cube.fits');
        await setMask(page, LIMIT);
        const carta = new PlaywrightDevPage(page);
        await carta.selectMenuItem('File', 'Save Image');
        const dialog = page.getByTestId('file-browser-dialog');
        const name = `mask-saved-${isMaskIgnored}.fits`;
        const file = path.join(fixtureFolder, name);
        try {
            await dialog.getByPlaceholder('Enter file name').fill(name);
            if (isMaskIgnored)
                await dialog
                    .locator('label')
                    .filter({ hasText: 'Save without the mask' })
                    .click();
            await dialog
                .getByRole('button', { name: 'Save', exact: true })
                .click();
            await expect(dialog).toBeHidden();
            const data = readFileSync(file);
            // The five channels are the last 5 x 16 x 16 numbers before the padding of the last block.
            const start = data.length - Math.ceil((5 * 256 * 4) / 2880) * 2880;
            const values = Array.from({ length: 256 }, (_, i) =>
                data.readFloatBE(start + 4 * i),
            );
            expect(values.filter((value) => !Number.isNaN(value))).toHaveLength(
                isMaskIgnored ? ALL : KEPT,
            );
        } finally {
            rmSync(file, { force: true });
        }
    });
