import { expect, test, type Page } from '../fixtures';
import {
    getFrames,
    pixel,
    PlaywrightDevPage,
    renderedPixelRgb,
} from '../utilities';
import {
    answerTo,
    decodeFrameSync,
    decodeImageView,
    decodeMessage,
    type DecodedMessage,
    doubleField,
    eventOf,
    field,
    fixedIntField,
    icdError,
    icdEvent,
    intField,
    outcomeField,
} from './helpers/icd';
import { BackendGate } from './helpers/workspace';

// The backend sends an image in frames: the tiles, the histogram, the contours and the vectors of one
// channel belong together. The frontend shows a frame when all of it is there.
//
// The values of cube.fits and of Stokes I of iquv.fits are 2^channel (1 + y / 16) in most columns.
// They tell the channel of what is on the screen, so the tests do not trust the number that the app shows.

const CHANNELS = [0, 1, 2, 3, 4];
/** A contour at this level needs the channel: it crosses the middle of the image only there. */
const levelOf = (channel: number) => 1.5 * 2 ** channel;

/** What the session shows of the images, with the channel that the data itself tells. */
type Shown = {
    channels: number[];
    /** The highest level with a contour names the channel. -1 without contours. */
    contours: number | null;
    /** The largest vector is 1.844 x 2^channel. -1 without vectors. */
    vectors: number | null;
};

/** Reads `Shown` in the page. Contours and vectors are of the first image. */
const readShown = (page: Page) =>
    page.evaluate(() => (window as any).__readShown() as Shown);

async function installReader(page: Page) {
    await page.evaluate(
        ({ levels }) => {
            const w = window as any;
            w.__readShown = () => {
                const { frames } = w.app;
                const [first] = frames;
                const hasContours = first.contourConfig.isEnabled;
                const drawn = levels.map(
                    (level) =>
                        (first.contourStores.get(level)?.vertexCount ?? 0) > 0,
                );
                const longest = first.vectorOverlayStore.intensityMax;
                return {
                    channels: frames.map((f: any) => f.channel),
                    contours: hasContours ? drawn.lastIndexOf(true) : null,
                    vectors: first.vectorOverlayConfig.isEnabled
                        ? longest === undefined
                            ? -1
                            : Math.round(Math.log2(longest / 1.844)) + 0
                        : null,
                };
            };
            /** Records what is shown in each frame of the browser until `__stopWatch`. */
            w.__watch = () => {
                const seen: unknown[] = [];
                let isOn = true;
                const look = () => {
                    if (!isOn) return;
                    seen.push(w.__readShown());
                    requestAnimationFrame(look);
                };
                look();
                w.__stopWatch = () => {
                    isOn = false;
                    return seen;
                };
            };
        },
        { levels: CHANNELS.map(levelOf) },
    );
}
const startWatch = (page: Page) =>
    page.evaluate(() => (window as any).__watch());
const stopWatch = (page: Page) =>
    page.evaluate(() => (window as any).__stopWatch() as Shown[]);

/** Contours of the first image at the level of each channel. */
const applyContours = (page: Page) =>
    page.evaluate((levels) => {
        const [frame] = (window as any).app.frames;
        // No smoothing, which moves the contours
        frame.contourConfig.setContourConfiguration(levels, 0, 1);
        frame.applyContours();
    }, CHANNELS.map(levelOf));
/** Vectors of the first image, with the pixel values as their lengths. */
const applyVectors = (page: Page) =>
    page.evaluate(() => (window as any).app.frames[0].applyVectorOverlay());

const setChannel = (page: Page, channel: number) =>
    page.evaluate((channel) => {
        const [frame] = (window as any).app.frames;
        frame.setChannels(channel, frame.requiredStokes, true);
    }, channel);

const allAt = (channel: number, images = 1): Shown => ({
    channels: Array(images).fill(channel),
    contours: channel,
    vectors: channel,
});

const playButton = (page: Page) =>
    page.getByTestId('animator-play-stop-button');
const isPlaying = (page: Page) =>
    page.evaluate(() => (window as any).app.animatorStore.isAnimationActive);
async function openAnimator(page: Page, frameRate = 5) {
    await page.getByTestId('animator-0-header-title').click();
    await page.evaluate(
        (rate) => (window as any).app.animatorStore.setFrameRate(rate),
        frameRate,
    );
}
async function play(page: Page) {
    await playButton(page).click();
    await expect.poll(() => isPlaying(page)).toBe(true);
}
async function stop(page: Page) {
    await playButton(page).click();
    await expect.poll(() => isPlaying(page)).toBe(false);
}

/** How often the shown channel changed, and whether it went back to an earlier one, as in a loop. */
function stepsOf(seen: Shown[]) {
    const channels = seen.map((s) => s.channels[0]);
    const steps = channels.filter((c, i) => i > 0 && c !== channels[i - 1]);
    return {
        count: steps.length,
        channels: [...new Set(channels)].sort(),
        hasLooped: channels.some((c, i) => i > 0 && c < channels[i - 1]),
    };
}

/** Waits until the first image has changed its channel `count` times since the watch began. */
const waitForSteps = (page: Page, count: number) =>
    page.evaluate(
        (count) =>
            new Promise<void>((resolve, reject) => {
                const { app } = window as any;
                let [last, steps] = [app.frames[0].channel, 0];
                const end = performance.now() + 15_000;
                const look = () => {
                    if (app.frames[0].channel !== last) {
                        last = app.frames[0].channel;
                        steps++;
                    }
                    if (steps >= count) resolve();
                    else if (performance.now() > end)
                        reject(
                            new Error(
                                `the playback stopped after ${steps} of ${count} steps`,
                            ),
                        );
                    else requestAnimationFrame(look);
                };
                look();
            }),
        count,
    );

/** The gray level that the canvas has at a pixel, with 0 to 32 K from black to white. */
async function useGray(page: Page) {
    await page.evaluate(() => {
        const { app } = window as any;
        app.preferenceStore.preferences.set('pixelGridVisible', false);
        for (const frame of app.frames) {
            frame.renderConfig.setColorMap('gray');
            frame.renderConfig.setScaling(0);
            frame.renderConfig.setCustomScale(0, 32);
        }
    });
}
const grayOf = (value: number) => Math.round((value / 32) * 255);
/** Waits until the picture itself is of a channel. */
const expectPicture = (page: Page, channel: number) =>
    expect
        .poll(async () => (await renderedPixelRgb(page, 12, 8))[0], {
            message: `the picture of channel ${channel}`,
        })
        .toBeCloseTo(grayOf(levelOf(channel)), -0.5);

test.describe('Playback in frames', () => {
    test.setTimeout(120_000);
    test.beforeEach(({ page }) => page.setDefaultTimeout(10_000));

    async function openMatched(page: Page) {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.loadImage('iquv.fits', true);
        await page.evaluate(async () => {
            const { app } = window as any;
            await app.setSpatialMatchingEnabled(app.frames[1], true);
            app.setSpectralMatchingEnabled(app.frames[1], true);
            app.updateActiveImageByFrame(app.frames[0]);
            app.imageViewConfigStore.setMultiPanelMode('fixed');
            app.imageViewConfigStore.setPanelColumns(2);
            app.imageViewConfigStore.setPanelRows(1);
            app.imageViewConfigStore.setMultiPanelEnabled(true);
        });
        await useGray(page);
        await installReader(page);
        await applyContours(page);
        await applyVectors(page);
        await expect.poll(() => readShown(page)).toEqual(allAt(0, 2));
        await openAnimator(page);
        return carta;
    }
    const expectTogether = (seen: Shown[], when: string) =>
        expect(
            seen.filter(
                ({ channels, contours, vectors }) =>
                    new Set([...channels, contours, vectors]).size > 1,
            ),
            `the moments ${when} with parts of different channels`,
        ).toEqual([]);

    test('Matched images, contours and vectors always show the same channel, in a loop, while the view moves, and after a new start', async ({
        page,
    }) => {
        await openMatched(page);
        await startWatch(page);
        await play(page);
        await waitForSteps(page, 8);
        const looped = await stopWatch(page);
        expect(stepsOf(looped)).toMatchObject({
            channels: CHANNELS,
            hasLooped: true,
        });
        expectTogether(looped, 'in the loop');

        // Zoom with the wheel and move the image by code while it plays.
        await startWatch(page);
        const viewer = (await page.getByTestId('viewer-div').boundingBox())!;
        await page.mouse.move(
            viewer.x + viewer.width / 4,
            viewer.y + viewer.height / 2,
        );
        for (let i = 0; i < 6; i++) {
            await page.mouse.wheel(0, i % 2 ? 240 : -240);
            await page.evaluate((i) => {
                const [frame] = (window as any).app.frames;
                frame.setCenter(7.5 + (i % 3), 7.5 - (i % 2));
            }, i);
            await waitForSteps(page, 1);
        }
        const moved = await stopWatch(page);
        expect(stepsOf(moved).count).toBeGreaterThanOrEqual(6);
        expectTogether(moved, 'while the view moved');

        await stop(page);
        const channel = await page.evaluate(
            () => (window as any).app.frames[0].requiredChannel as number,
        );
        await expect.poll(() => readShown(page)).toEqual(allAt(channel, 2));
        await expectPicture(page, channel);

        await startWatch(page);
        await play(page);
        await waitForSteps(page, 6);
        const again = await stopWatch(page);
        expectTogether(again, 'after a new start');
        await stop(page);
        const last = await page.evaluate(
            () => (window as any).app.frames[0].requiredChannel as number,
        );
        await expect.poll(() => readShown(page)).toEqual(allAt(last, 2));
        await expectPicture(page, last);
    });

    test('Goes on while no part of the images is in view, and shows them when they are back', async ({
        page,
    }) => {
        await openMatched(page);
        const setCenter = (x: number, y: number) =>
            page.evaluate(
                ({ x, y }) =>
                    (window as any).app.frames[0].setCenter(x, y, false),
                { x, y },
            );
        await play(page);
        await setCenter(5000, 5000);
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.frames[0].requiredTiles[0].length,
                ),
            )
            .toBe(0);
        // More steps than the backend sends ahead of an answer
        await waitForSteps(page, 15);
        await setCenter(7.5, 7.5);
        await waitForSteps(page, 3);
        await stop(page);
        const channel = await page.evaluate(
            () => (window as any).app.frames[0].requiredChannel as number,
        );
        await expect.poll(() => readShown(page)).toEqual(allAt(channel, 2));
        await expectPicture(page, channel);
    });
});

test.describe('A channel that cannot be read', () => {
    test.setTimeout(90_000);
    test.beforeEach(({ page }) => page.setDefaultTimeout(10_000));

    // test_data/create-broken-channel.mjs damages the compressed data of channel 2.
    const FILE = 'broken-channel.fits';
    const IMAGE = 'broken-channel.fits.HDU_1';
    const BROKEN = 2;
    async function openBroken(page: Page) {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage(FILE);
        await useGray(page);
        await installReader(page);
        await expectPicture(page, 0);
    }
    const message = (page: Page) =>
        page.locator('.bp6-toast').filter({
            hasText: `Channel ${BROKEN} of ${IMAGE} cannot be shown`,
        });

    test('Is empty with a message, and the next channel works', async ({
        page,
    }) => {
        await openBroken(page);
        await setChannel(page, BROKEN);
        await expect(message(page)).toBeVisible();
        await expect
            .poll(async () => (await readShown(page)).channels)
            .toEqual([BROKEN]);
        // Nothing of the earlier channel stays on the canvas.
        await expect
            .poll(async () => (await renderedPixelRgb(page, 12, 8))[3])
            .toBe(0);
        for (const channel of [3, 1]) {
            await setChannel(page, channel);
            await expectPicture(page, channel);
            expect(await pixel(page, 12, 8, true)).toBeCloseTo(
                levelOf(channel),
                4,
            );
        }
        // Another try gives the message again.
        const count = () =>
            page.evaluate(
                (text) =>
                    (window as any).app.logStore.logEntries.filter((e: any) =>
                        e.message.startsWith(text),
                    ).length,
                `Channel ${BROKEN} of ${IMAGE} cannot be shown`,
            );
        expect(await count()).toBe(1);
        await setChannel(page, BROKEN);
        await expect.poll(count).toBe(2);
        await setChannel(page, 4);
        await expectPicture(page, 4);
    });

    test('Does not stop the playback', async ({ page }) => {
        await openBroken(page);
        await openAnimator(page);
        await startWatch(page);
        await play(page);
        await waitForSteps(page, 15);
        await stop(page);
        const seen = await stopWatch(page);
        expect(stepsOf(seen)).toMatchObject({
            channels: CHANNELS,
            hasLooped: true,
        });
        // One message for each frame would cover the screen.
        await expect(message(page)).toHaveCount(0);
        await setChannel(page, 3);
        await expectPicture(page, 3);
    });
});

test.describe('Contours and vectors that fail', () => {
    test.setTimeout(90_000);
    test.beforeEach(({ page }) => page.setDefaultTimeout(10_000));

    const FAILURE = 'Injected failure';
    /**
     * Fails the results of a channel: its first part comes as it is, and then a part that says that the
     * calculation failed comes in place of the others.
     */
    async function failResults(page: Page, baseURL: string, event: number) {
        const state = { channel: -1, failed: 0 };
        await page.routeWebSocket(
            new RegExp(`localhost:${new URL(baseURL).port}/`),
            (ws) => {
                const server = ws.connectToServer();
                ws.onMessage((message) => server.send(message));
                server.onMessage((message) => {
                    ws.send(message);
                    const bytes = Buffer.from(message as Buffer);
                    if (eventOf(bytes) !== event) return;
                    const failure = failureAfter(bytes, state.channel);
                    if (failure) {
                        state.failed++;
                        ws.send(failure);
                    }
                });
            },
        );
        return state;
    }

    async function openCube(page: Page) {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await useGray(page);
        await installReader(page);
    }

    for (const { name, event, apply, shown } of [
        {
            name: 'contours',
            event: icdEvent.contourImageData,
            apply: applyContours,
            shown: async (page: Page) => (await readShown(page)).contours,
        },
        {
            name: 'vector overlay',
            event: icdEvent.vectorOverlayTileData,
            apply: applyVectors,
            shown: async (page: Page) => (await readShown(page)).vectors,
        },
    ])
        test(`Failed parts of the ${name} remove all of it, and the next channel has it again`, async ({
            page,
            baseURL,
        }) => {
            const results = await failResults(page, baseURL!, event);
            await openCube(page);
            await apply(page);
            await expect.poll(() => shown(page)).toBe(0);

            results.channel = 1;
            await setChannel(page, 1);
            await expect.poll(() => results.failed).toBeGreaterThan(0);
            await expectPicture(page, 1);
            await expect.poll(() => shown(page)).toBe(-1);
            // The user finds the reason in the log.
            await expect
                .poll(() =>
                    page.evaluate(() =>
                        (window as any).app.logStore.logEntries.map(
                            (e: any) => e.message,
                        ),
                    ),
                )
                .toContain(`The ${name} of cube.fits failed: ${FAILURE}`);

            results.channel = -1;
            await setChannel(page, 2);
            await expect.poll(() => shown(page)).toBe(2);
        });

    /** The message that follows the parts of `channel` in a message, and says that they failed. */
    function failureAfter(message: Buffer, channel: number) {
        const result = decodeMessage(message);
        // Contours have a part for each level, and vectors have one.
        const isContour = eventOf(message) === icdEvent.contourImageData;
        const failedPart = (part: DecodedMessage) =>
            field(
                1000,
                field(1, part.bytes(1)),
                fixedIntField(2, part.int(2) + 1),
                intField(3, 1),
                outcomeField(4, icdError.internal, FAILURE),
                fixedIntField(5, part.int(5)),
            );
        const isOfChannel = (part: DecodedMessage) =>
            part.message(1).int(2) === channel;
        const body = isContour
            ? result
                  .messages(6)
                  .filter((set) => isOfChannel(set.message(1000)))
                  .map((set) =>
                      field(
                          6,
                          doubleField(1, set.double(1)),
                          failedPart(set.message(1000)),
                      ),
                  )
            : isOfChannel(result.message(1000))
              ? [failedPart(result.message(1000))]
              : [];
        return body.length
            ? answerTo(
                  message,
                  eventOf(message),
                  fixedIntField(1, result.int(1)),
                  ...body,
              )
            : undefined;
    }
});

test.describe('Tiles that are here already', () => {
    test.setTimeout(60_000);
    test.beforeEach(({ page }) => page.setDefaultTimeout(10_000));

    test('Quick changes of the channel end with the last one', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await useGray(page);
        await installReader(page);
        await applyContours(page);
        await applyVectors(page);
        await expect.poll(() => readShown(page)).toEqual(allAt(0));
        for (const last of [3, 1, 4]) {
            await page.evaluate((last) => {
                const [frame] = (window as any).app.frames;
                for (const channel of [2, 0, 4, 1, 3, last])
                    frame.setChannels(channel, 0, true);
            }, last);
            await expect.poll(() => readShown(page)).toEqual(allAt(last));
            await expectPicture(page, last);
        }
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.tileService.remainingTiles,
                ),
            )
            .toBe(0);
    });

    test('Going back to a channel asks for no tiles, and every frame of the backend ends', async ({
        page,
    }) => {
        const gate = new BackendGate();
        await gate.install(page);
        gate.keepBodies(icdEvent.setImageView, icdEvent.frameSync);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await useGray(page);
        await expectPicture(page, 0);
        for (const channel of [1, 2]) {
            await setChannel(page, channel);
            await expectPicture(page, channel);
        }
        const mark = gate.mark();
        for (const channel of [1, 0, 2]) {
            await setChannel(page, channel);
            await expectPicture(page, channel);
            expect(await pixel(page, 12, 8, true)).toBeCloseTo(
                levelOf(channel),
                4,
            );
        }
        const views = gate
            .trafficSince(mark)
            .filter(
                (m) =>
                    m.direction === 'sent' && m.event === icdEvent.setImageView,
            )
            .map((m) => decodeImageView(m.body!));
        expect(
            views.filter((v) => v.newPlane).map((v) => v.newPlane!.channel),
        ).toEqual([1, 0, 2]);
        expect(views.flatMap((v) => v.newTiles)).toEqual([]);

        await expect
            .poll(() => {
                const open = new Set<number>();
                for (const m of gate.traffic) {
                    if (m.event !== icdEvent.frameSync) continue;
                    const { frameId, isEnd } = decodeFrameSync(m.body!);
                    if (isEnd) open.delete(frameId);
                    else open.add(frameId);
                }
                return [...open];
            })
            .toEqual([]);
        expect(await getFrames(page)).toHaveLength(1);
    });
});
