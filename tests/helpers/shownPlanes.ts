import { expect, type Page } from '../../fixtures';
import { PlaywrightDevPage, renderedPixelRgb } from '../../utilities';

// The values of cube.fits and of Stokes I of iquv.fits are 2^channel (1 + y / 16) in most columns.
// They tell the channel of what is on the screen, so the tests do not trust the number that the app shows.

export const CHANNELS = [0, 1, 2, 3, 4];
/** A contour at this level needs the channel: it crosses the middle of the image only there. */
export const levelOf = (channel: number) => 1.5 * 2 ** channel;

/** What the session shows of the images, with the channel that the data itself tells. */
export type Shown = {
    channels: number[];
    /** The highest level with a contour names the channel. -1 without contours. */
    contours: number | null;
    /** The largest vector is 1.844 x 2^channel. -1 without vectors. */
    vectors: number | null;
};

/** Reads `Shown` in the page. Contours and vectors are of the first image. */
export const readShown = (page: Page) =>
    page.evaluate(() => (window as any).__readShown() as Shown);

export async function installReader(page: Page) {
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
                    channels: frames.map((f: any) => f.shownChannel),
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
export const startWatch = (page: Page) =>
    page.evaluate(() => (window as any).__watch());
export const stopWatch = (page: Page) =>
    page.evaluate(() => (window as any).__stopWatch() as Shown[]);

/** Contours of the first image at the level of each channel. */
export const applyContours = (page: Page) =>
    page.evaluate((levels) => {
        const [frame] = (window as any).app.frames;
        // No smoothing, which moves the contours
        frame.contourConfig.setContourConfiguration(levels, 0, 1);
        frame.applyContours();
    }, CHANNELS.map(levelOf));
/** Vectors of the first image, with the pixel values as their lengths. */
export const applyVectors = (page: Page) =>
    page.evaluate(() => (window as any).app.frames[0].applyVectorOverlay());

export const setChannel = (page: Page, channel: number) =>
    page.evaluate((channel) => {
        const [frame] = (window as any).app.frames;
        frame.setChannels(channel, frame.requiredStokes, true);
    }, channel);

export const allAt = (channel: number, images = 1): Shown => ({
    channels: Array(images).fill(channel),
    contours: channel,
    vectors: channel,
});

export const playButton = (page: Page) =>
    page.getByTestId('animator-play-stop-button');
export const isPlaying = (page: Page) =>
    page.evaluate(() => (window as any).app.animatorStore.isAnimationActive);
export async function openAnimator(page: Page, frameRate = 5) {
    await page.getByTestId('animator-0-header-title').click();
    await page.evaluate(
        (rate) => (window as any).app.animatorStore.setFrameRate(rate),
        frameRate,
    );
}
export async function play(page: Page) {
    await playButton(page).click();
    await expect.poll(() => isPlaying(page)).toBe(true);
}
export async function stop(page: Page) {
    await playButton(page).click();
    await expect.poll(() => isPlaying(page)).toBe(false);
}

/** How often the shown channel changed, and whether it went back to an earlier one, as in a loop. */
export function stepsOf(seen: Shown[]) {
    const channels = seen.map((s) => s.channels[0]);
    const steps = channels.filter((c, i) => i > 0 && c !== channels[i - 1]);
    return {
        count: steps.length,
        channels: [...new Set(channels)].sort(),
        hasLooped: channels.some((c, i) => i > 0 && c < channels[i - 1]),
    };
}

/** Waits until the first image has changed its channel `count` times since the watch began. */
export const waitForSteps = (page: Page, count: number) =>
    page.evaluate(
        (count) =>
            new Promise<void>((resolve, reject) => {
                const { app } = window as any;
                let [last, steps] = [app.frames[0].shownChannel, 0];
                const end = performance.now() + 15_000;
                const look = () => {
                    if (app.frames[0].shownChannel !== last) {
                        last = app.frames[0].shownChannel;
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
export async function useGray(page: Page) {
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
export const grayOf = (value: number) => Math.round((value / 32) * 255);
/** Waits until the picture itself is of a channel. */
export const expectPicture = (page: Page, channel: number) =>
    expect
        .poll(async () => (await renderedPixelRgb(page, 12, 8))[0], {
            message: `the picture of channel ${channel}`,
        })
        .toBeCloseTo(grayOf(levelOf(channel)), -0.5);

/** Opens two matched images side by side, with contours and vectors of the first, and the Animator. */
export async function openMatched(page: Page) {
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
