import { expect, test, type Page } from '../fixtures';
import { pixel, PlaywrightDevPage } from '../utilities';
import { BackendLink, isEvent, reconnect } from './helpers/connection';
import { decodeFrameSync, decodeImageView, icdEvent } from './helpers/icd';
import { openAnimator, play, stop, useGray } from './helpers/shownPlanes';

// Three planes of an image can differ for a moment: the one that the user chose, the one that the
// backend was asked for, and the one on the screen. These tests hold the answers of the backend, so
// that the moment lasts, and change the image in it.

type Plane = { channel: number; stokes: number };
const I = 0;
const U = 2;
const plane = (channel: number, stokes = I): Plane => ({ channel, stokes });

/** iquv.fits has 2^channel (1 + y / 16) times 1, 2, 3 and 4 for I, Q, U and V. This factor tells the plane of the data. */
const factorOf = ({ channel, stokes }: Plane) => 2 ** channel * (stokes + 1);
const POINT = { x: 12, y: 8 };
const VALUE = 1 + POINT.y / 16;

/** The factors that the picture and the histogram have. 0 where the picture has no value. */
type Look = { picture: number; histogram: number };
const lookOf = (shown: Plane): Look => ({
    picture: factorOf(shown),
    histogram: factorOf(shown),
});

async function openImage(page: Page) {
    const link = new BackendLink();
    await link.install(page);
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('iquv.fits');
    await useGray(page);
    await expect
        .poll(() =>
            page.evaluate(
                () => !!(window as any).app.frames[0].renderConfig.histogram,
            ),
        )
        .toBe(true);
    await page.evaluate(
        ({ point, value }) => {
            const w = window as any;
            // Each Stokes has its own range, and `useGray` sets that of Stokes I.
            const { renderConfig } = w.app.frames[0];
            const { stokesIndex } = renderConfig;
            for (const stokes of [1, 2, 3, stokesIndex]) {
                renderConfig.setStokesIndex(stokes);
                renderConfig.setCustomScale(0, 32);
            }
            w.look = () => {
                const frame = w.app.frames[0];
                const canvas =
                    document.querySelector<HTMLCanvasElement>(
                        '#raster-canvas',
                    )!;
                const view = frame.requiredFrameView;
                const [r, g] = canvas
                    .getContext('2d')!
                    .getImageData(
                        ((point.x - view.xMin) / (view.xMax - view.xMin)) *
                            canvas.width,
                        ((view.yMax - point.y) / (view.yMax - view.yMin)) *
                            canvas.height,
                        1,
                        1,
                    ).data;
                const { firstBinCenter, binWidth, bins } =
                    frame.renderConfig.histogram;
                const max = firstBinCenter + (bins.length - 0.5) * binWidth;
                return {
                    // The gray goes from 0 to 32. Pixels without a value are blue.
                    picture: r === g ? Math.round((r / 255) * (32 / value)) : 0,
                    // The largest value is in the last row.
                    histogram: Math.round(max / (1 + 15 / 16)),
                };
            };
        },
        { point: POINT, value: VALUE },
    );
    await expect.poll(() => look(page)).toEqual(lookOf(plane(0)));
    return link;
}

const look = (page: Page) =>
    page.evaluate(() => (window as any).look() as Look);

/** Records what is on the screen in each frame of the browser, without repeats. Returns a function that ends it. */
async function watch<T = Look>(page: Page) {
    await page.evaluate(() => {
        const w = window as any;
        const seen: unknown[] = [];
        let last = '';
        let isOn = true;
        const next = () => {
            if (!isOn) return;
            const now = w.look();
            if (JSON.stringify(now) !== last) seen.push(now);
            last = JSON.stringify(now);
            requestAnimationFrame(next);
        };
        next();
        w.endWatch = () => {
            isOn = false;
            return seen;
        };
    });
    return () => page.evaluate(() => (window as any).endWatch() as T[]);
}

const choose = (page: Page, { channel, stokes }: Plane) =>
    page.evaluate(
        ({ channel, stokes }) =>
            (window as any).app.frames[0].setChannels(channel, stokes, true),
        { channel, stokes },
    );

/** The planes of the first image that the page asked for on the last connection. */
const askedPlanes = (link: BackendLink) =>
    link
        .sentNow(isEvent(icdEvent.setImageView))
        .map(decodeImageView)
        .filter(({ fileId }, _, [first]) => fileId === first.fileId)
        .flatMap(({ newPlane }) =>
            newPlane ? [plane(newPlane.channel, newPlane.stokes.index)] : [],
        );

/** Chooses a plane, and waits until the backend is asked for it. */
async function chooseAndAsk(page: Page, link: BackendLink, wanted: Plane) {
    const count = askedPlanes(link).length;
    await choose(page, wanted);
    await expect
        .poll(() => askedPlanes(link).slice(count).map(factorOf))
        .toEqual([factorOf(wanted)]);
}

/** Waits until the whole frame of a plane is held. Returns how many answers are held then. */
async function heldFrame(link: BackendLink, wanted: Plane) {
    const isEnd = (body: Buffer) => {
        if (!isEvent(icdEvent.frameSync)(body)) return false;
        const { isEnd, planes } = decodeFrameSync(body);
        return (
            isEnd &&
            planes.some(
                ({ plane: { channel, stokes } }) =>
                    channel === wanted.channel &&
                    stokes.index === wanted.stokes,
            )
        );
    };
    await expect.poll(() => link.heldBodies.some(isEnd)).toBe(true);
    return link.numHeldAnswers;
}

/** Checks the screen, and that the backend is at the same plane: it gives the value at the cursor. */
async function expectShown(page: Page, shown: Plane) {
    await expect.poll(() => look(page)).toEqual(lookOf(shown));
    await pixel(page, 0, 0, true);
    expect(await pixel(page, POINT.x, POINT.y, true)).toBeCloseTo(
        VALUE * factorOf(shown),
        4,
    );
}

test.describe('The plane on the screen while another one is chosen', () => {
    test.setTimeout(60_000);
    test.beforeEach(({ page }) => page.setDefaultTimeout(10_000));

    for (const { name, first, second } of [
        { name: 'channel', first: plane(1), second: plane(3) },
        { name: 'channel and Stokes', first: plane(1, U), second: plane(3) },
    ]) {
        test(`Going back before the next ${name} arrives never shows it`, async ({
            page,
        }) => {
            const link = await openImage(page);
            const endWatch = await watch(page);
            link.holdAnswers();
            await chooseAndAsk(page, link, first);
            const numLate = await heldFrame(link, first);
            // The backend has to go back too, although the screen still shows the old plane.
            await chooseAndAsk(page, link, plane(0));
            await heldFrame(link, plane(0));
            link.releaseFirstAnswers(numLate);
            await page.waitForTimeout(300);
            expect(await look(page)).toEqual(lookOf(plane(0)));
            link.releaseAnswers();
            await expectShown(page, plane(0));
            expect(await endWatch()).toEqual([lookOf(plane(0))]);

            // The late answer does no harm when the plane is chosen again.
            await choose(page, first);
            await expectShown(page, first);
        });

        test(`Another choice before the next ${name} arrives shows only the last one`, async ({
            page,
        }) => {
            const link = await openImage(page);
            const endWatch = await watch(page);
            link.holdAnswers();
            await chooseAndAsk(page, link, first);
            const numLate = await heldFrame(link, first);
            await chooseAndAsk(page, link, second);
            await heldFrame(link, second);
            link.releaseFirstAnswers(numLate);
            await page.waitForTimeout(300);
            expect((await look(page)).histogram).toBe(1);
            link.releaseAnswers();
            await expectShown(page, second);
            const seen = (await endWatch()).map(({ picture }) => picture);
            expect([...new Set(seen)]).toEqual([1, factorOf(second)]);
        });
    }

    test('Another Stokes of the same channel replaces the picture without a gap', async ({
        page,
    }) => {
        const link = await openImage(page);
        for (const [from, to] of [
            [plane(0), plane(0, 1)],
            [plane(0, 1), plane(0, U)],
        ]) {
            await expect.poll(() => look(page)).toEqual(lookOf(from));
            const endWatch = await watch(page);
            link.holdAnswers();
            await chooseAndAsk(page, link, to);
            await heldFrame(link, to);
            // The view draws again while the plane is on its way.
            await page.evaluate(() =>
                (window as any).app.frames[0].renderConfig.setBias(0.001),
            );
            await page.waitForTimeout(300);
            link.releaseAnswers();
            await expectShown(page, to);
            const seen = (await endWatch()).map(({ picture }) => picture);
            expect([...new Set(seen)]).toEqual([factorOf(from), factorOf(to)]);
        }
    });

    test('First, Last and a playback keep a choice that was not asked for yet', async ({
        page,
    }) => {
        await openImage(page);
        await openAnimator(page);
        // The backend is asked for the first choice at once, and for a second one up to 0.5 s later. Press the button before that.
        const chooseThenPress = (
            mode: 'CHANNEL' | 'STOKES',
            chosen: Plane,
            button: string,
        ) =>
            page.evaluate(
                ({ mode, chosen, button }) => {
                    const { app } = window as any;
                    app.animatorStore.setAnimationMode(
                        { CHANNEL: 0, STOKES: 1 }[mode],
                    );
                    const [frame] = app.frames;
                    frame.setChannels(2, 3, true);
                    frame.setChannels(chosen.channel, chosen.stokes, true);
                    document
                        .querySelector<HTMLElement>(
                            `[data-testid="${button}"]`,
                        )!
                        .click();
                },
                { mode, chosen, button },
            );

        await chooseThenPress('CHANNEL', plane(0), 'animator-last-button');
        await expectShown(page, plane(4));
        await chooseThenPress('CHANNEL', plane(4, U), 'animator-first-button');
        await expectShown(page, plane(0, U));
        await chooseThenPress('STOKES', plane(3, 1), 'animator-first-button');
        await expectShown(page, plane(3));

        await chooseThenPress('STOKES', plane(1), 'animator-play-stop-button');
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.frames[0].shownStokes !== 0,
                ),
            )
            .toBe(true);
        expect(
            await page.evaluate(
                () => (window as any).app.frames[0].shownChannel,
            ),
        ).toBe(1);
        await stop(page);
    });

    test('A mask that comes before the next channel counts for it, and for the channels that were shown', async ({
        page,
    }) => {
        const link = await openImage(page);
        await choose(page, plane(2));
        await expectShown(page, plane(2));
        await choose(page, plane(0));
        await expectShown(page, plane(0));

        link.holdAnswers();
        await chooseAndAsk(page, link, plane(1));
        const sent = link.sent.length;
        // Hides the values below 4, so all of the channels 0 and 1.
        await page.evaluate(() => {
            const { app } = window as any;
            const [frame] = app.frames;
            void app.applyMasks(frame, [
                { stokes: 0, min: 4, isInsideHidden: false },
            ]);
        });
        await expect.poll(() => link.sent.length).toBeGreaterThan(sent);
        link.releaseAnswers();
        await expect.poll(async () => (await look(page)).picture).toBe(0);
        // The tiles of the channels 0 and 2 are from before the mask.
        await choose(page, plane(2));
        await expectShown(page, plane(2));
        await choose(page, plane(0));
        await expect.poll(async () => (await look(page)).picture).toBe(0);
    });

    test('A playback that stops while channels are on their way ends with the chosen one', async ({
        page,
    }) => {
        const link = await openImage(page);
        await openAnimator(page, 10);
        for (let i = 0; i < 3; i++) {
            await play(page);
            await expect
                .poll(async () => (await look(page)).picture)
                .not.toBe(1);
            link.holdAnswers();
            await expect.poll(() => link.numHeldAnswers).toBeGreaterThan(3);
            await stop(page);
            link.releaseAnswers();
            const channel = await page.evaluate(
                () => (window as any).app.frames[0].requiredChannel as number,
            );
            await expectShown(page, plane(channel));
            await choose(page, plane(0));
            await expectShown(page, plane(0));
        }
    });

    test('A channel that a lost connection interrupts is shown after the reconnect', async ({
        page,
    }) => {
        const link = await openImage(page);
        link.holdAnswers();
        await chooseAndAsk(page, link, plane(3));
        await expect.poll(() => link.numHeldAnswers).toBeGreaterThan(0);
        await reconnect(page, link);
        await expectShown(page, plane(3));
        await choose(page, plane(1));
        await expectShown(page, plane(1));
    });

    test('A blend never mixes channels that its matched layers were not at together', async ({
        page,
    }) => {
        // In test_data/create-map-layers.mjs, the first layer has 1 to 6 in its channels, and the second one,
        // whose channels are wider, has 4 and 8. The third layer has no channels.
        const link = new BackendLink();
        await link.install(page);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        for (const [i, file] of [
            'map-base.fits',
            'map-wide.fits',
            'map-flat.fits',
        ].entries())
            await carta.loadImage(file, i > 0);
        await page.evaluate(async () => {
            const w = window as any;
            const { app } = w;
            app.preferenceStore.preferences.set('pixelGridVisible', false);
            for (const frame of app.frames.slice(1))
                await app.setSpatialMatchingEnabled(frame, true);
            app.setSpectralMatchingEnabled(app.frames[1], true);
            app.frames.forEach(({ renderConfig }: any, i: number) => {
                renderConfig.setColorMap(['Red', 'Green', 'Blue'][i]);
                renderConfig.setScaling(0);
                renderConfig.setCustomScale(0, 10);
            });
            app.frames[0].setChannels(1, 0, true);
            app.imageViewConfigStore.createColorBlending();
            w.look = () => {
                const canvas =
                    document.querySelector<HTMLCanvasElement>(
                        '#raster-canvas',
                    )!;
                const { data } = canvas
                    .getContext('2d')!
                    .getImageData(canvas.width / 2, canvas.height / 2, 1, 1);
                return [...data.slice(0, 3)]
                    .map((c) => Math.round((c / 255) * 10))
                    .join(' ');
            };
        });
        const colors = () => page.evaluate(() => (window as any).look());
        await expect.poll(colors).toBe('2 4 5');
        let before = '2 4 5';
        for (const [first, last, after] of [
            [3, 1, '2 4 5'],
            [2, 4, '5 8 5'],
            [2, 1, '2 4 5'],
        ] as const) {
            const endWatch = await watch<string>(page);
            link.holdAnswers();
            // The page asks for the planes of the matched layers together.
            await chooseAndAsk(page, link, plane(first));
            await chooseAndAsk(page, link, plane(last));
            link.releaseAnswers();
            await expect.poll(colors).toBe(after);
            const seen = await endWatch();
            // A layer whose histogram comes later is not drawn for a moment.
            const parts = (all: string) => {
                const [red, green, blue] = all.split(' ');
                return [all, `0 ${green} ${blue}`, `${red} 0 ${blue}`];
            };
            const allowed = [
                ...parts(before),
                ...parts(after),
                `0 0 ${after.split(' ')[2]}`,
            ];
            expect(seen.filter((c) => !allowed.includes(c))).toEqual([]);
            before = after;
        }
    });
});
