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
import {
    CHANNELS,
    levelOf,
    type Shown,
    readShown,
    installReader,
    startWatch,
    stepsOf,
    stopWatch,
    applyContours,
    applyVectors,
    setChannel,
    allAt,
    openAnimator,
    play,
    stop,
    waitForSteps,
    useGray,
    expectPicture,
    openMatched,
} from './helpers/shownPlanes';
import { BackendGate } from './helpers/workspace';

// The backend sends an image in frames: the tiles, the histogram, the contours and the vectors of one
// channel belong together. The frontend shows a frame when all of it is there.
//
test.describe('Playback in frames', () => {
    test.setTimeout(120_000);
    test.beforeEach(({ page }) => page.setDefaultTimeout(10_000));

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
