import { writeFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '../fixtures';
import { load, PlaywrightDevPage } from '../utilities';
import { BackendGate, newSession, type GateMessage } from './helpers/workspace';
import {
    vectorEvent,
    vectorMessages,
    vectorProblems,
    vectorSummary,
    type VectorStage,
} from './helpers/vectorTraffic';
import {
    FLOW_PATHS,
    FlowRecorder,
    openUntouched,
    expectSaved,
    readApp,
    saveThroughUi,
    useFlowPage,
} from './helpers/workspaceFlow';

// stokes-varying.fits, as test_data/create.mjs writes it: 16x16, 5 channels, Stokes I Q U V. The
// value at (x, y, z) of Stokes s is spectrum[z] (1 + y/16) f_s(z), where spectrum is
// [1, 2, 4, 8, 16] but [-2, -1, 0, 1, 2] in column 2, and f is 1 for I, 2 + z/4 for Q and
// 3 - z/4 for U. Pixel (1, 1) is NaN.
const STOKES_FILE = 'stokes-varying.fits';
function stokesValue(x: number, y: number, z: number, stokes: number) {
    if (x === 1 && y === 1) return NaN;
    const spectrum = x === 2 ? [-2, -1, 0, 1, 2] : [1, 2, 4, 8, 16];
    const factor = [1, 2 + z / 4, 3 - z / 4, 4][stokes];
    return spectrum[z] * (1 + y / 16) * factor;
}
function meanOf(values: number[]) {
    const finite = values.filter(Number.isFinite);
    return finite.reduce((a, b) => a + b, 0) / finite.length;
}
const pixelsOf = (stokes: number, channels: number[]) =>
    channels.flatMap((z) =>
        Array.from({ length: 256 }, (_, i) =>
            stokesValue(i % 16, Math.floor(i / 16), z, stokes),
        ),
    );
const Q = 1;
const CHANNEL = 3;
/** The level that Mean-sigma with a sigma list of [0] gives from each histogram. */
const cubeMeanQ = meanOf(pixelsOf(Q, [0, 1, 2, 3, 4]));
const channelMeanQ = meanOf(pixelsOf(Q, [CHANNEL]));
const cubeMeanI = meanOf(pixelsOf(0, [0, 1, 2, 3, 4]));
/**
 * Where the line of a level is drawn away from column 2. In channel 3 of Q, the value is
 * 22 (1 + y/16), so the level L crosses at y = 16 (L/22 - 1). The backend rounds each contour
 * vertex to the nearest 1/4 pixel, the default contour rounding factor (Session.cc, with
 * RoundAndEncodeVertices). So the cube level, at 1.37, is drawn at 1.25.
 */
const CONTOUR_ROUNDING = 4;
const rowOf = (level: number) =>
    Math.round(16 * (level / (8 * (2 + CHANNEL / 4)) - 1) * CONTOUR_ROUNDING) /
    CONTOUR_ROUNDING;
/**
 * How far from its row the middle of a line may be, in image pixels. A screen pixel is 0.023 image
 * pixels here, and the middle of the 1 pixel line is found within a screen pixel. The rows of the
 * cube and the channel levels are 5 pixels apart.
 */
const ROW_TOLERANCE = 0.05;
/** The image columns where the line is read: away from column 2, which is below the level. */
const LINE_COLUMNS = [4, 6, 8, 10, 12, 14];
/** How far each channel of the drawn line color may be from the contour color: the line edges are blended. */
const COLOR_TOLERANCE = 25;
/**
 * The two ends of Inferno, the default color map, as matplotlib gives them, cut to whole numbers.
 * Pixel (8, 15) of channel 3 of Q is the largest value, and pixel (2, 0) is the smallest, so the
 * per-channel clip of 99.9% draws them at the two ends. A per-cube clip would not.
 */
const INFERNO_ENDS = { top: [252, 254, 164], bottom: [0, 0, 3] };
/**
 * The values of channel 3 of Q, and how far the clip of the raster may be inside them. The clip is
 * the 99.9th percentile of 256 pixels, so it can cut off no more than a sliver: 1% of the range.
 */
const CHANNEL_VALUES = pixelsOf(Q, [CHANNEL]).filter(Number.isFinite);
const CHANNEL_MIN = Math.min(...CHANNEL_VALUES);
const CHANNEL_MAX = Math.max(...CHANNEL_VALUES);
const CLIP_TOLERANCE = 0.01 * (CHANNEL_MAX - CHANNEL_MIN);
/** The tolerance of a raster pixel color: the color map texture is read with interpolation. */
const RASTER_TOLERANCE = 2;
/** The relative tolerance of a mean: the backend may count it in single precision. */
const MEAN_TOLERANCE = 1e-4;

const contourDialog = (page: Page) => page.getByTestId('contour-dialog');

function readContours(app: any) {
    const frame = app.frames.find(
        (f: any) => f.filename === 'stokes-varying.fits',
    );
    const config = frame.renderConfig;
    return {
        channel: frame.requiredChannel,
        stokes: frame.requiredPolarizationIndex,
        rasterUsesCube: config.isUsingCubeHistogram,
        rasterChannelMean: config.channelHistogram?.mean ?? null,
        rasterRange: [config.scaleMinVal, config.scaleMaxVal],
        colorMap: config.colorMap,
        contoursUseCube: config.isUsingCubeHistogramContours,
        cubeHistogramMean: config.cubeHistogram?.mean ?? null,
        cubeHistogramProgress: config.cubeHistogramProgress,
        levels: [...frame.contourConfig.levels],
        smoothingMode: frame.contourConfig.smoothingMode,
        enabled: frame.contourConfig.isEnabled,
        visible: frame.contourConfig.isVisible,
        color: frame.contourConfig.color,
        progress: frame.contourProgress,
        vertices: [...frame.contourStores.values()].reduce(
            (n: number, store: any) => n + store.vertexCount,
            0,
        ),
    };
}

/**
 * Reads the contour and the raster canvases in one frame, and measures the contour line of the
 * level at `row`, and of the level at `emptyRow`, which must not be drawn:
 * - `middles`: at each column of `LINE_COLUMNS`, the alpha-weighted middle of the line in image
 *   pixels, read between y = -0.5 and y = 4;
 * - `gaps`: the screen columns from x = 3.5 to x = 15, the last pixel center, with no line pixel within 0.15 image
 *   pixels of `row`, so that a broken line shows;
 * - `stray`: line pixels from x = 3.5 to x = 15.5 and y = 3 to y = 15.5, where nothing is drawn;
 * - `empty`: line pixels within `ROW_TOLERANCE` of `emptyRow`;
 * - `color`: the mean RGB of the line pixels near `row` with at least 80% of their largest alpha,
 *   since the 1 pixel line is antialiased and few of its pixels are fully opaque;
 * - `raster`: the raster color at the image pixels (8, 15) and (2, 0).
 */
async function readContourFrame(page: Page, row: number, emptyRow: number) {
    return page.evaluate(
        ({ row, emptyRow, columns, halfHeight }) => {
            const view = (window as any).app.activeFrame.requiredFrameView;
            const read = (id: string) => {
                const source = document.querySelector(id) as HTMLCanvasElement;
                const copy = document.createElement('canvas');
                copy.width = source.width;
                copy.height = source.height;
                const context = copy.getContext('2d')!;
                context.drawImage(source, 0, 0);
                return context.getImageData(0, 0, copy.width, copy.height);
            };
            const contour = read('#contour-canvas');
            const raster = read('#raster-canvas');
            const { width, height, data } = contour;
            // Screen pixel p covers [p, p + 1). Image pixel centers are on whole numbers.
            const toX = (x: number) =>
                Math.floor(((x - view.xMin) / (view.xMax - view.xMin)) * width);
            const toY = (y: number) =>
                Math.floor(
                    (1 - (y - view.yMin) / (view.yMax - view.yMin)) * height,
                );
            const imageY = (py: number) =>
                view.yMin + (1 - (py + 0.5) / height) * (view.yMax - view.yMin);
            const alpha = (px: number, py: number) =>
                data[(py * width + px) * 4 + 3];
            const middles = columns.map((x: number) => {
                let sum = 0;
                let weight = 0;
                for (
                    let py = toY(4);
                    py <= Math.min(height - 1, toY(-0.5));
                    py++
                ) {
                    const a = alpha(toX(x), py);
                    sum += imageY(py) * a;
                    weight += a;
                }
                return weight ? sum / weight : null;
            });
            const count = (x0: number, x1: number, y0: number, y1: number) => {
                let n = 0;
                for (
                    let py = Math.max(0, toY(y1));
                    py <= Math.min(height - 1, toY(y0));
                    py++
                )
                    for (let px = toX(x0); px <= toX(x1); px++)
                        if (alpha(px, py)) n++;
                return n;
            };
            let gaps = 0;
            for (let px = toX(3.5); px <= toX(15); px++) {
                let found = false;
                for (let py = toY(row + 0.15); py <= toY(row - 0.15); py++)
                    if (alpha(px, py)) found = true;
                if (!found) gaps++;
            }
            const band: number[] = [];
            for (
                let py = toY(row + halfHeight);
                py <= toY(row - halfHeight);
                py++
            )
                for (let px = toX(3.5); px <= toX(15); px++)
                    band.push((py * width + px) * 4);
            const maxAlpha = Math.max(0, ...band.map((i) => data[i + 3]));
            const sum = [0, 0, 0];
            let opaque = 0;
            for (const i of band) {
                if (!maxAlpha || data[i + 3] < 0.8 * maxAlpha) continue;
                for (let c = 0; c < 3; c++) sum[c] += data[i + c];
                opaque++;
            }
            const rasterAt = (x: number, y: number) => {
                const i = (toY(y) * raster.width + toX(x)) * 4;
                return [...raster.data.slice(i, i + 3)];
            };
            return {
                middles,
                gaps,
                stray: count(3.5, 15.5, 3, 15.5),
                empty: count(
                    3.5,
                    15,
                    emptyRow - halfHeight,
                    emptyRow + halfHeight,
                ),
                color: opaque ? sum.map((v) => Math.round(v / opaque)) : null,
                raster: {
                    top: rasterAt(8, 15),
                    bottom: rasterAt(2, 0),
                    middle: rasterAt(8, 7),
                },
            };
        },
        { row, emptyRow, columns: LINE_COLUMNS, halfHeight: ROW_TOLERANCE },
    );
}

/** Builds the scene of W4: Q channel 3 with a per-channel raster and per-cube Mean-sigma contours, the dialog closed. */
async function buildContourScene(page: Page) {
    await new PlaywrightDevPage(page).goto();
    await load(page, STOKES_FILE);
    await page.evaluate(
        ({ channel, stokes }) =>
            (window as any).app.activeFrame.setChannels(channel, stokes, true),
        { channel: CHANNEL, stokes: Q },
    );
    await expect
        .poll(async () => (await readApp(page, readContours)).rasterChannelMean)
        .not.toBeNull();
    await page.getByTestId('contour-dialog-button').click();
    const dialog = contourDialog(page);
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Per-channel' }).click();
    await page.getByRole('menuitem', { name: 'Per-cube' }).click();
    await page
        .getByRole('alertdialog')
        .getByRole('button', { name: 'OK' })
        .click({ timeout: 1000 })
        .catch(() => {});
    await expect
        .poll(
            async () =>
                (await readApp(page, readContours)).cubeHistogramProgress,
        )
        .toBe(1);
    await dialog.getByRole('button', { name: 'start-step-multiplier' }).click();
    await page.getByRole('menuitem', { name: 'mean-sigma-list' }).click();
    // Replace the sigma list with one level at the mean.
    const sigmaList = dialog.locator('.contour-generator-panel .bp6-tag-input');
    while ((await sigmaList.locator('.bp6-tag').count()) > 0)
        await sigmaList.locator('.bp6-tag-remove').first().click();
    await sigmaList.locator('input').fill('0');
    await sigmaList.locator('input').press('Enter');
    await dialog.getByRole('button', { name: 'Generate' }).click();
    // No smoothing: a smoothed 16x16 image loses its edge rows, and the level would not cross where the formula says.
    await dialog.getByTestId('contour-dailog-config-tab-title').click();
    await dialog
        .locator('.contour-config-panel select')
        .first()
        .selectOption('0');
    await dialog.getByTestId('contour-config-apply-button').click();
    await expect
        .poll(async () => {
            const state = await readApp(page, readContours);
            return state.progress === 1 && state.vertices > 0;
        })
        .toBe(true);
    // Draw the line in white, not in the default green, so that a restore that drops the color shows.
    await dialog.getByTestId('contour-dailog-styling-tab-title').click();
    await dialog
        .getByRole('tabpanel', { name: 'Styling' })
        .locator('.color-swatch-button')
        .click();
    await page.getByTitle('#FFFFFF').click();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    await page.getByTestId('contour-dialog-header-close-button').click();
    await expect(dialog).toBeHidden();
    await page.mouse.move(0, 0);
}

/** The checks of W4 before the first action: levels, raster source, drawn rows, color and visibility. */
async function expectCubeContours(page: Page) {
    const state = await readApp(page, readContours);
    const report = JSON.stringify({
        state,
        cubeMeanQ,
        channelMeanQ,
        cubeMeanI,
    });
    expect(state, report).toMatchObject({
        channel: CHANNEL,
        stokes: Q,
        rasterUsesCube: false,
        contoursUseCube: true,
        enabled: true,
        visible: true,
        smoothingMode: 0,
        color: { r: 255, g: 255, b: 255, a: 1 },
        colorMap: 'inferno',
    });
    expect(state.levels, report).toHaveLength(1);
    expect(Math.abs(state.levels[0] / cubeMeanQ - 1), report).toBeLessThan(
        MEAN_TOLERANCE,
    );
    // The raster keeps the histogram of the channel.
    expect(
        Math.abs(state.rasterChannelMean! / channelMeanQ - 1),
        report,
    ).toBeLessThan(MEAN_TOLERANCE);
    // The raster keeps the clip of the channel: its range is the values of channel 3, within the clip.
    expect(state.rasterRange[0], report).toBeGreaterThanOrEqual(CHANNEL_MIN);
    expect(state.rasterRange[0], report).toBeLessThanOrEqual(
        CHANNEL_MIN + CLIP_TOLERANCE,
    );
    expect(state.rasterRange[1], report).toBeLessThanOrEqual(CHANNEL_MAX);
    expect(state.rasterRange[1], report).toBeGreaterThanOrEqual(
        CHANNEL_MAX - CLIP_TOLERANCE,
    );
    // One frame: the line of the cube level, unbroken, and nothing at the channel level.
    await expect
        .poll(
            async () =>
                (
                    await readContourFrame(
                        page,
                        rowOf(cubeMeanQ),
                        rowOf(channelMeanQ),
                    )
                ).gaps,
        )
        .toBe(0);
    const frame = await readContourFrame(
        page,
        rowOf(cubeMeanQ),
        rowOf(channelMeanQ),
    );
    const frameReport = JSON.stringify({ frame, row: rowOf(cubeMeanQ) });
    for (const middle of frame.middles)
        expect(
            Math.abs(middle! - rowOf(cubeMeanQ)),
            `the middle of the line: ${frameReport}`,
        ).toBeLessThanOrEqual(ROW_TOLERANCE);
    expect(
        { gaps: frame.gaps, stray: frame.stray, empty: frame.empty },
        frameReport,
    ).toEqual({ gaps: 0, stray: 0, empty: 0 });
    // The line is drawn in the color of the contour settings.
    const { r, g, b } = state.color;
    expect(frame.color, frameReport).not.toBeNull();
    frame.color!.forEach((value, k) =>
        expect(
            Math.abs(value - [r, g, b][k]),
            `the drawn color ${frame.color} against ${[r, g, b]}`,
        ).toBeLessThanOrEqual(COLOR_TOLERANCE),
    );
    // The raster draws the largest and the smallest pixel at the two ends of its color map.
    for (const end of ['top', 'bottom'] as const)
        frame.raster[end].forEach((value, k) =>
            expect(
                Math.abs(value - INFERNO_ENDS[end][k]),
                `the raster ${end}: ${frameReport}`,
            ).toBeLessThanOrEqual(RASTER_TOLERANCE),
        );
    return { ...state, rasterMiddle: frame.raster.middle };
}

/**
 * Checks that two looks at W4 draw the raster the same way: the same clip, and the same color at
 * pixel (8, 7), whose value is about 72% up the scale, away from both ends.
 */
function expectSameRaster(
    first: { rasterRange: number[]; rasterMiddle: number[] },
    second: { rasterRange: number[]; rasterMiddle: number[] },
    label: string,
) {
    expect(second.rasterRange, `the raster range ${label}`).toEqual(
        first.rasterRange,
    );
    second.rasterMiddle.forEach((value, k) =>
        expect(
            Math.abs(value - first.rasterMiddle[k]),
            `the raster at (8, 7) ${label}: ${first.rasterMiddle} and ${second.rasterMiddle}`,
        ).toBeLessThanOrEqual(RASTER_TOLERANCE),
    );
}

/**
 * Reads the histogram that the Contour dialog draws: for each column of its canvas, the highest
 * pixel of the blue step line. A drawn distribution has the line at several heights.
 */
async function histogramHeights(dialog: Locator) {
    return dialog
        .locator('.histogram-plot canvas')
        .first()
        .evaluate((source: HTMLCanvasElement) => {
            const canvas = document.createElement('canvas');
            canvas.width = source.width;
            canvas.height = source.height;
            const context = canvas.getContext('2d')!;
            context.drawImage(source, 0, 0);
            const { data, width, height } = context.getImageData(
                0,
                0,
                canvas.width,
                canvas.height,
            );
            const heights: number[] = [];
            for (let x = 0; x < width; x++)
                for (let y = 0; y < height; y++) {
                    const [r, g, b, a] = data.slice(
                        (y * width + x) * 4,
                        (y * width + x) * 4 + 4,
                    );
                    if (a > 128 && b > 120 && b > r + 60 && b > g + 30) {
                        heights.push(y);
                        break;
                    }
                }
            return heights;
        });
}

test.describe('Workspace Rendering Flow', () => {
    test.setTimeout(120_000);
    const flow = useFlowPage();

    for (const path of FLOW_PATHS) {
        test(`W4 ${path} | Per-cube contours stay on a per-channel raster and the dialog opens without redrawing them`, async ({
            page,
        }, info) => {
            const recorder = new FlowRecorder(page, info, path);
            // The three levels that the fixture gives must be told apart in channel 3 of Q.
            expect(rowOf(cubeMeanQ)).toBeGreaterThan(1);
            expect(rowOf(channelMeanQ) - rowOf(cubeMeanQ)).toBeGreaterThan(3);
            expect(rowOf(cubeMeanI)).toBeLessThan(0);
            await buildContourScene(page);
            const crops = () => [
                { name: 'viewer', locator: page.getByTestId('viewer-div') },
            ];
            const before = await expectCubeContours(page);
            await recorder.stage('before-save', before, crops());

            if (path === 'restore') {
                const workspace = await saveThroughUi(
                    page,
                    flow.database,
                    'w4',
                );
                const file = workspace.files[0];
                expect(file.contourConfig.levels).toHaveLength(1);
                expect(
                    Math.abs(file.contourConfig.levels[0] / cubeMeanQ - 1),
                    'the saved level',
                ).toBeLessThan(MEAN_TOLERANCE);
                // A new contour configuration is visible. Smoothing defaults to a Gaussian blur and the color to green.
                expectSaved(
                    file.contourConfig,
                    {
                        smoothingMode: 0,
                        color: { r: 255, g: 255, b: 255, a: 1 },
                        visible: true,
                    },
                    { visible: true },
                    'contourConfig',
                );
                // A new render configuration uses the histogram of the channel for both.
                expectSaved(
                    file.renderConfig,
                    { useCubeHistogramContours: true, useCubeHistogram: false },
                    { useCubeHistogram: false },
                    'renderConfig',
                );
                const { atEnd } = await openUntouched(
                    page,
                    'w4',
                    (app: any) => {
                        const frame = app.frames[0];
                        return {
                            file: frame?.filename,
                            channel: frame?.requiredChannel,
                            stokes: frame?.requiredPolarizationIndex,
                            levels: frame
                                ? [...frame.contourConfig.levels]
                                : [],
                            contoursUseCube:
                                frame?.renderConfig
                                    .isUsingCubeHistogramContours,
                            rasterUsesCube:
                                frame?.renderConfig.isUsingCubeHistogram,
                            enabled: frame?.contourConfig.isEnabled,
                            visible: frame?.contourConfig.isVisible,
                            smoothingMode: frame?.contourConfig.smoothingMode,
                            color: frame?.contourConfig.color,
                        };
                    },
                );
                await recorder.stage('restore-end', atEnd);
                expect(atEnd).toMatchObject({
                    file: STOKES_FILE,
                    channel: CHANNEL,
                    stokes: Q,
                    contoursUseCube: true,
                    rasterUsesCube: false,
                    enabled: true,
                    visible: true,
                    smoothingMode: 0,
                    color: { r: 255, g: 255, b: 255, a: 1 },
                });
                // The levels must be the saved ones when the restore ends, not levels made later.
                expect(atEnd.levels).toHaveLength(1);
                expect(Math.abs(atEnd.levels[0] / cubeMeanQ - 1)).toBeLessThan(
                    MEAN_TOLERANCE,
                );
                await expect
                    .poll(
                        async () => {
                            const state = await readApp(page, readContours);
                            return state.progress === 1 && state.vertices > 0;
                        },
                        { timeout: 20_000 },
                    )
                    .toBe(true);
                expect((await expectCubeContours(page)).color).toEqual(
                    before.color,
                );
            }
            const observed = await expectCubeContours(page);
            if (path === 'restore')
                expectSameRaster(
                    before,
                    observed,
                    'before the save and after the restore',
                );
            const firstObservation = await readApp(page, readContours);
            await recorder.stage(
                'first-observation',
                firstObservation,
                crops(),
                ['viewer'],
            );

            // First action: open the Contour dialog. It shows Per-cube and the histogram of the cube of Q.
            await page.getByTestId('contour-dialog-button').click();
            const dialog = contourDialog(page);
            await expect(dialog).toBeVisible();
            await expect(
                dialog.getByRole('button', { name: 'Per-cube' }),
            ).toBeVisible();
            await expect(
                dialog.locator('.histogram-plot canvas').first(),
            ).toBeVisible();
            await expect
                .poll(
                    async () =>
                        (await readApp(page, readContours))
                            .cubeHistogramProgress,
                    { timeout: 20_000 },
                )
                .toBe(1);
            const opened = await readApp(page, readContours);
            expect(
                Math.abs(opened.cubeHistogramMean! / cubeMeanQ - 1),
            ).toBeLessThan(MEAN_TOLERANCE);
            // The level tag shows the level, rounded to two decimals.
            const tags = dialog
                .getByTestId('contour-config-level-input-form')
                .locator('.bp6-tag');
            await expect(tags).toHaveCount(1);
            const tagValue = Number(
                (await tags.first().innerText()).replace(/[^0-9.eE+-]/g, ''),
            );
            expect(
                Math.abs(tagValue - cubeMeanQ),
                `the level tag ${tagValue} against ${cubeMeanQ}`,
            ).toBeLessThanOrEqual(0.005);
            // The histogram is drawn: its line is at several heights across the plot.
            await expect
                .poll(async () => {
                    const heights = await histogramHeights(dialog);
                    return {
                        columns: heights.length > 100,
                        levels:
                            new Set(heights.map((y) => Math.round(y / 3)))
                                .size >= 4,
                    };
                })
                .toEqual({ columns: true, levels: true });
            // Opening the dialog changes neither the levels nor the drawing.
            expect(opened.levels).toEqual(firstObservation.levels);
            await page.mouse.move(0, 0);
            const afterOpen = await expectCubeContours(page);
            expect(afterOpen.color).toEqual(before.color);
            expectSameRaster(
                observed,
                afterOpen,
                'before and after the dialog opens',
            );
            await recorder.stage('after-open', opened, [
                ...crops(),
                { name: 'dialog', locator: dialog },
            ]);
        });
    }
});

// W5: an intensity-only vector overlay on cube.fits, a cube with five channels and no Stokes axis.
// test_data/create.mjs writes the value at (x, y, z) as spectrum[z] (1 + y/16), where spectrum is
// [1, 2, 4, 8, 16] but [-2, -1, 0, 1, 2] in column 2. Pixel (1, 1) is NaN.
const CUBE = 'cube.fits';
const cubeValue = (x: number, y: number, z: number) =>
    x === 1 && y === 1
        ? NaN
        : (x === 2 ? [-2, -1, 0, 1, 2] : [1, 2, 4, 8, 16])[z] * (1 + y / 16);
/** The threshold of the overlay. Channel 2 crosses it at y = 8; channel 1 never reaches it. */
const THRESHOLD = 6;
const VECTOR_CHANNEL = 2;
const OTHER_CHANNEL = 1;
/** The pixels that get a block in channel `z`: averaging width 1, intensity at or above the threshold. */
const blockMask = (z: number) =>
    Array.from({ length: 16 }, (_, y) =>
        Array.from({ length: 16 }, (_, x) => cubeValue(x, y, z) >= THRESHOLD),
    );
const countOf = (mask: boolean[][]) => mask.flat().filter(Boolean).length;

/** The color of a block: the default vector overlay color of the preferences, Blueprint GREEN3. */
const VECTOR_RGB = [35, 133, 81];
/**
 * The tolerance of the color of a block, in each channel. The inside of a block is drawn solid, so
 * it reads back within 1 of its color. The nearest other color in the viewer, the gray of the
 * image, differs by more than 40 in a channel.
 */
const VECTOR_COLOR_TOLERANCE = 3;
/**
 * The side of the block of a pixel, in screen pixels. The vertex shader maps the intensity linearly
 * from [intensityMin, intensityMax] = [6, 7.75] onto [lengthMin, lengthMax] = [10, 30]. In channel
 * 2 the intensity of row y is 4 (1 + y / 16).
 */
const blockSide = (y: number) =>
    10 + (20 * (cubeValue(8, y, VECTOR_CHANNEL) - 6)) / (7.75 - 6);
/** Anti-aliasing adds at most one screen pixel at each end of a side that is counted at half alpha. */
const SIDE_TOLERANCE = 2;
/** Rows with the smallest, a middle and the largest block. */
const SIDE_ROWS = [8, 11, 15];

/**
 * Reads what the vector canvas draws at each image pixel, as a 16x16 grid. A block is at least
 * `lengthMin` = 10 and at most `lengthMax` = 30 screen pixels wide, centered on the pixel, and a
 * pixel of the image is about 44 screen pixels wide. So a pixel holds a `block` when its center,
 * the four points 4 screen pixels away and the four diagonal points 3 screen pixels away are drawn
 * opaque in the color of the overlay, and the four points 18 screen pixels away are not drawn. It
 * holds `none` when none of these points is drawn. Anything else is `partial`, such as a single
 * pixel, a cross or a block of another color.
 */
async function drawnBlocks(page: Page) {
    return page.evaluate(
        ({ rgb, tolerance }) => {
            const view = (window as any).app.activeFrame.requiredFrameView;
            const source = document.querySelector(
                '#vector-overlay-canvas',
            ) as HTMLCanvasElement;
            const canvas = document.createElement('canvas');
            canvas.width = source.width;
            canvas.height = source.height;
            const context = canvas.getContext('2d')!;
            context.drawImage(source, 0, 0);
            const { data, width, height } = context.getImageData(
                0,
                0,
                canvas.width,
                canvas.height,
            );
            const at = (px: number, py: number) =>
                px >= 0 && py >= 0 && px < width && py < height
                    ? data.slice(
                          (py * width + px) * 4,
                          (py * width + px) * 4 + 4,
                      )
                    : [0, 0, 0, 0];
            const drawn = (px: number, py: number) => at(px, py)[3] > 0;
            const solid = (px: number, py: number) => {
                const pixel = at(px, py);
                return (
                    pixel[3] === 255 &&
                    rgb.every((c, k) => Math.abs(pixel[k] - c) <= tolerance)
                );
            };
            return Array.from({ length: 16 }, (_, y) =>
                Array.from({ length: 16 }, (_, x) => {
                    // Screen pixel p covers [p, p + 1). Image pixel centers are on whole numbers.
                    const px = Math.floor(
                        ((x - view.xMin) / (view.xMax - view.xMin)) * width,
                    );
                    const py = Math.floor(
                        (1 - (y - view.yMin) / (view.yMax - view.yMin)) *
                            height,
                    );
                    const inside = [
                        [0, 0],
                        [4, 0],
                        [-4, 0],
                        [0, 4],
                        [0, -4],
                        [3, 3],
                        [3, -3],
                        [-3, 3],
                        [-3, -3],
                    ].map(([dx, dy]) => [px + dx, py + dy]);
                    const outside = [
                        [18, 0],
                        [-18, 0],
                        [0, 18],
                        [0, -18],
                    ].map(([dx, dy]) => [px + dx, py + dy]);
                    if (
                        inside.every(([qx, qy]) => solid(qx, qy)) &&
                        !outside.some(([qx, qy]) => drawn(qx, qy))
                    )
                        return 'block';
                    if (
                        ![...inside, ...outside].some(([qx, qy]) =>
                            drawn(qx, qy),
                        )
                    )
                        return 'none';
                    return 'partial';
                }),
            );
        },
        { rgb: VECTOR_RGB, tolerance: VECTOR_COLOR_TOLERANCE },
    );
}

/** The width and the height of the drawn block at image pixel (x, y), counted at half alpha or more. */
async function blockSize(page: Page, x: number, y: number) {
    return page.evaluate(
        ({ x, y }) => {
            const view = (window as any).app.activeFrame.requiredFrameView;
            const source = document.querySelector(
                '#vector-overlay-canvas',
            ) as HTMLCanvasElement;
            const canvas = document.createElement('canvas');
            canvas.width = source.width;
            canvas.height = source.height;
            const context = canvas.getContext('2d')!;
            context.drawImage(source, 0, 0);
            const { data, width, height } = context.getImageData(
                0,
                0,
                canvas.width,
                canvas.height,
            );
            const px = Math.floor(
                ((x - view.xMin) / (view.xMax - view.xMin)) * width,
            );
            const py = Math.floor(
                (1 - (y - view.yMin) / (view.yMax - view.yMin)) * height,
            );
            const run = (dx: number, dy: number) => {
                let n = 0;
                for (let k = 1; k < 40; k++) {
                    const qx = px + dx * k;
                    const qy = py + dy * k;
                    if (data[(qy * width + qx) * 4 + 3] < 128) break;
                    n++;
                }
                return n;
            };
            return {
                width: run(-1, 0) + 1 + run(1, 0),
                height: run(0, -1) + 1 + run(0, 1),
            };
        },
        { x, y },
    );
}

/**
 * The intensity that a complete response for channel `z` carries at each pixel: the value of the
 * cube, or null below the threshold.
 */
const expectedIntensity = (z: number) =>
    Array.from({ length: 256 }, (_, index) => {
        const value = cubeValue(index % 16, Math.floor(index / 16), z);
        return value >= THRESHOLD ? value : null;
    });

/** The one tile of `cube.fits`, as the backend writes it. */
const VECTOR_TILE = { x: 0, y: 0, width: 16, height: 16, layer: -1, mip: 1 };

/** The settings that each vector overlay request of W5 must carry. */
const VECTOR_SETTINGS = {
    smoothingFactor: 1,
    threshold: THRESHOLD,
    stokesIntensity: 0,
    stokesAngle: -1,
    compressionType: 0,
};

/**
 * The vector overlay traffic of one stage: the gate of the page, where the stage starts, and the
 * action of the stage (see `VectorStage`).
 */
type Traffic = {
    gate: BackendGate;
    since: number;
    action: VectorStage['action'];
};
const startTraffic = (
    gate: BackendGate,
    action: VectorStage['action'],
): Traffic => ({ gate, since: gate.mark(), action });

/**
 * The problems of the vector overlay traffic for a stage on `channel`: see `vectorProblems`. The
 * file ID is read from the session, because a restore over an open session gives the image another
 * ID.
 */
async function trafficProblems(page: Page, traffic: Traffic, channel: number) {
    const fileId = await page.evaluate(
        () => (window as any).app.activeFrame.frameInfo.fileId,
    );
    return vectorProblems(vectorMessages(traffic.gate.traffic), {
        action: traffic.action,
        since: traffic.since,
        fileId,
        channel,
        settings: VECTOR_SETTINGS,
        expected: expectedIntensity,
        tile: VECTOR_TILE,
    });
}

/**
 * Checks the vector overlay traffic of a stage. With `wait`, it first waits for a response to the
 * stage. Then every response so far must be right.
 */
async function expectVectorTraffic(
    page: Page,
    traffic: Traffic,
    channel: number,
    wait: boolean,
) {
    const label = `the vector overlay traffic of channel ${channel}`;
    if (wait)
        await expect
            .poll(
                async () =>
                    (await trafficProblems(page, traffic, channel)).filter(
                        (problem) => problem.startsWith('no response'),
                    ),
                { message: label },
            )
            .toEqual([]);
    expect(await trafficProblems(page, traffic, channel), label).toEqual([]);
}

/**
 * Checks the vector overlay of channel `channel` once its data is complete: the store, every
 * response received so far, and what the canvas draws.
 */
async function expectBlocks(page: Page, channel: number, traffic: Traffic) {
    await expect
        .poll(
            async () => {
                const state = await readApp(page, readVectors);
                return state.channel === channel && state.progress === 1;
            },
            { timeout: 30_000 },
        )
        .toBe(true);
    const expected = blockMask(channel).map((row) =>
        row.map((block) => (block ? 'block' : 'none')),
    );
    await expect
        .poll(() => drawnBlocks(page), {
            message: `the blocks of channel ${channel}`,
        })
        .toEqual(expected);
    expect((await readApp(page, readVectors)).vertices, 'vertices').toBe(
        countOf(blockMask(channel)),
    );
    await expectVectorTraffic(page, traffic, channel, true);
    if (countOf(blockMask(channel)) > 0)
        for (const y of SIDE_ROWS) {
            const size = await blockSize(page, 8, y);
            for (const side of [size.width, size.height])
                expect(
                    Math.abs(side - blockSide(y)),
                    `the side of the block at (8, ${y}): ${JSON.stringify(size)}`,
                ).toBeLessThanOrEqual(SIDE_TOLERANCE);
        }
}

/** The checks of `expectBlocks`, read once, without waiting for the data or the canvas. */
async function expectBlocksNow(page: Page, channel: number, traffic: Traffic) {
    const state = await readApp(page, readVectors);
    expect([state.channel, state.progress, state.vertices]).toEqual([
        channel,
        1,
        countOf(blockMask(channel)),
    ]);
    expect(await drawnBlocks(page), `the blocks of channel ${channel}`).toEqual(
        blockMask(channel).map((row) =>
            row.map((block) => (block ? 'block' : 'none')),
        ),
    );
    await expectVectorTraffic(page, traffic, channel, false);
}

function readVectors(app: any) {
    const frame = app.activeFrame;
    const config = frame?.vectorOverlayConfig;
    return {
        file: frame?.filename,
        channel: frame?.requiredChannel,
        hasStokes: frame?.hasStokes,
        enabled: config?.isEnabled,
        visible: config?.isVisible,
        angularSource: config?.angularSource,
        intensitySource: config?.intensitySource,
        pixelAveraging: config?.pixelAveraging,
        thresholdEnabled: config?.isThresholdEnabled,
        threshold: config?.threshold,
        lengthMin: config?.lengthMin,
        lengthMax: config?.lengthMax,
        progress: frame?.vectorOverlayStore.progress,
        vertices: frame?.vectorOverlayStore.tiles.reduce(
            (n: number, tile: any) => n + tile.numVertices,
            0,
        ),
        dialogOpen: app.dialogStore.dialogVisible.get('vector-dialog') ?? false,
    };
}
const vectorDialog = (page: Page) => page.getByTestId('vector-dialog');

/** Builds the W5 scene. Returns the traffic of the Apply of the overlay. */
async function buildVectorScene(page: Page, gate: BackendGate) {
    await new PlaywrightDevPage(page).goto();
    await load(page, CUBE);
    await page.evaluate(
        (channel) => (window as any).app.activeFrame.setChannel(channel),
        VECTOR_CHANNEL,
    );
    await page.getByTestId('vector-dialog-button').click();
    const dialog = vectorDialog(page);
    await expect(dialog).toBeVisible();
    await dialog
        .getByTestId('vector-field-angular-source-dropdown')
        .selectOption({ label: 'None' });
    await dialog
        .getByTestId('vector-field-intensity-source-dropdown')
        .selectOption({ label: 'Current image' });
    await dialog.getByTestId('vector-field-averaging-width-input').fill('1');
    await dialog
        .getByTestId('vector-field-averaging-width-input')
        .press('Enter');
    if (
        !(await dialog.getByTestId('vector-field-threshold-toggle').isChecked())
    )
        await dialog
            .getByTestId('vector-field-threshold-toggle')
            .click({ force: true });
    await dialog
        .getByTestId('vector-field-threshold-input')
        .fill(String(THRESHOLD));
    await dialog.getByTestId('vector-field-threshold-input').press('Enter');
    // Blocks of 10 to 30 screen pixels fit in a pixel of the image, which is about 44 screen pixels wide.
    await dialog.getByTestId('vector-field-styling-tab').click();
    await dialog.getByTestId('vector-field-line-length-max-input').fill('30');
    await dialog
        .getByTestId('vector-field-line-length-max-input')
        .press('Enter');
    await dialog.locator('.parameter-length input').first().fill('10');
    await dialog.locator('.parameter-length input').first().press('Enter');
    await dialog.getByTestId('vector-field-configuration-tab').click();
    const applied = startTraffic(gate, 'apply');
    await dialog.getByTestId('vector-field-apply-button').click();
    await expect
        .poll(async () => (await readApp(page, readVectors)).progress, {
            timeout: 30_000,
        })
        .toBe(1);
    await page.mouse.move(0, 0);
    return applied;
}

/**
 * Checks what the Vector Overlay dialog shows, not only what the store holds: the dialog reads the
 * active image and keeps its own copy of the sources.
 */
async function expectVectorDialog(page: Page) {
    const dialog = vectorDialog(page);
    await expect(dialog).toBeVisible();
    // Read only: a click on the tab could hide a wrong tab or redraw the dialog.
    await expect(
        dialog.getByRole('tab', { name: 'Configuration' }),
    ).toHaveAttribute('aria-selected', 'true');
    for (const [id, value, label] of [
        ['vector-field-angular-source-dropdown', '-1', 'None'],
        ['vector-field-intensity-source-dropdown', '0', 'Current image'],
    ]) {
        const select = dialog.getByTestId(id);
        await expect(select, id).toHaveValue(value);
        expect(
            await select.evaluate(
                (element: HTMLSelectElement) =>
                    element.selectedOptions[0]?.textContent,
            ),
            id,
        ).toBe(label);
    }
    await expect(
        dialog.getByTestId('vector-field-averaging-width-input'),
    ).toHaveValue('1');
    await expect(
        dialog.getByTestId('vector-field-threshold-toggle'),
    ).toBeChecked();
    await expect(
        dialog.getByTestId('vector-field-threshold-input'),
    ).toHaveValue(String(THRESHOLD));
}

test.describe('Workspace Vector Flow', () => {
    test.setTimeout(120_000);
    const flow = useFlowPage();
    test.beforeEach(() => flow.gate.keepBodies(...Object.values(vectorEvent)));
    // A failed test keeps each vector overlay message, the store and what the canvas draws.
    test.afterEach(async ({ page }, info) => {
        if (info.status === info.expectedStatus) return;
        const read = (f: () => unknown) => {
            try {
                return f();
            } catch (error) {
                return String(error);
            }
        };
        const body = {
            messages: read(() =>
                vectorSummary(
                    vectorMessages(flow.gate.traffic, { lenient: true }),
                    expectedIntensity,
                ),
            ),
            store: await readApp(page, readVectors).catch(String),
            canvas: await drawnBlocks(page)
                .then((rows) =>
                    rows.map((row) =>
                        row
                            .map((cell) =>
                                cell === 'block'
                                    ? '#'
                                    : cell === 'none'
                                      ? '.'
                                      : '?',
                            )
                            .join(''),
                    ),
                )
                .catch(String),
        };
        const file = info.outputPath('vector-traffic.json');
        writeFileSync(file, JSON.stringify(body, null, 2));
        await info
            .attach('vector-traffic', {
                path: file,
                contentType: 'application/json',
            })
            .catch(() => undefined);
    });

    for (const path of FLOW_PATHS) {
        test(`W5 ${path} | Intensity-only vectors of a cube without Stokes follow the channel`, async ({
            page,
        }, info) => {
            const recorder = new FlowRecorder(page, info, path);
            // The fixture gives blocks in channel 2 and none in channel 1, and the blocks are not the whole image.
            expect(countOf(blockMask(VECTOR_CHANNEL))).toBe(8 * 15);
            expect(countOf(blockMask(OTHER_CHANNEL))).toBe(0);
            const applied = await buildVectorScene(page, flow.gate);
            const configured = {
                file: CUBE,
                channel: VECTOR_CHANNEL,
                hasStokes: false,
                enabled: true,
                angularSource: -1,
                intensitySource: 0,
                visible: true,
                pixelAveraging: 1,
                thresholdEnabled: true,
                threshold: THRESHOLD,
                lengthMin: 10,
                lengthMax: 30,
            };
            expect(await readApp(page, readVectors)).toMatchObject(configured);
            await expectVectorDialog(page);
            await expectBlocks(page, VECTOR_CHANNEL, applied);
            let shown = applied;
            const crops = () => [
                { name: 'viewer', locator: page.getByTestId('viewer-div') },
                { name: 'dialog', locator: vectorDialog(page) },
            ];
            await recorder.stage(
                'before-save',
                await readApp(page, readVectors),
                crops(),
            );

            if (path === 'restore') {
                const workspace = await saveThroughUi(
                    page,
                    flow.database,
                    'w5',
                );
                // For a cube without linear Stokes, a new overlay takes its intensity from the current
                // image and is visible (VectorOverlayConfigStore). The other fields differ from the defaults.
                expectSaved(
                    workspace.files[0].vectorOverlayConfig,
                    {
                        angularSource: -1,
                        intensitySource: 0,
                        pixelAveraging: 1,
                        thresholdEnabled: true,
                        threshold: THRESHOLD,
                        visible: true,
                        lengthMin: 10,
                        lengthMax: 30,
                    },
                    { intensitySource: 0, visible: true },
                    'vectorOverlayConfig',
                );
                shown = startTraffic(flow.gate, 'open');
                const { atEnd } = await openUntouched(page, 'w5', readVectors);
                await recorder.stage('restore-end', atEnd);
                // The data comes later: only the settings are checked at the end of the restore.
                const { progress, vertices, ...settings } = atEnd;
                expect(settings).toEqual({ ...configured, dialogOpen: true });
                expect(await readApp(page, readVectors)).toMatchObject(
                    configured,
                );
                // The dialog is open again, and shows the configuration of the overlay.
                await expectVectorDialog(page);
                await expectBlocks(page, VECTOR_CHANNEL, shown);
            }
            await recorder.stage(
                'first-observation',
                await readApp(page, readVectors),
                crops(),
                ['viewer'],
            );
            // Right before the first action, read once more without waiting: a response that came
            // after the first look must not have changed the store or the canvas.
            await expectBlocksNow(page, VECTOR_CHANNEL, shown);

            // First action: the previous channel, which has no pixel above the threshold, then back.
            // The Animator is a tab behind the Image List in the default layout.
            await page
                .locator('.flexlayout__tab_button', { hasText: 'Animator' })
                .click();
            const previous = startTraffic(flow.gate, 'channel');
            await page.getByTestId('animator-previous-button').click();
            await expectBlocks(page, OTHER_CHANNEL, previous);
            await recorder.stage(
                'other-channel',
                await readApp(page, readVectors),
                crops(),
                ['viewer'],
            );
            const next = startTraffic(flow.gate, 'channel');
            await page.getByTestId('animator-next-button').click();
            await expectBlocks(page, VECTOR_CHANNEL, next);
            expect(await readApp(page, readVectors)).toMatchObject(configured);
            await expectVectorDialog(page);
            await recorder.stage(
                'back',
                await readApp(page, readVectors),
                crops(),
            );
            // After the last screenshot: nothing that came since changed the overlay.
            await expectBlocksNow(page, VECTOR_CHANNEL, next);
        });
    }

    // A Vector Overlay dialog that is open before the restore must show the settings that the
    // restore applies to the new image. Before 3720bc2319, it showed the defaults of the image.
    test('W5 side | An open Vector Overlay dialog shows the settings that a restore applies', async ({
        page,
    }) => {
        await buildVectorScene(page, flow.gate);
        await saveThroughUi(page, flow.database, 'w5-open');
        await newSession(page);
        await load(page, CUBE);
        await page.getByTestId('vector-dialog-button').click();
        await expect(vectorDialog(page)).toBeVisible();
        await expect(
            vectorDialog(page).getByTestId('vector-field-threshold-toggle'),
        ).not.toBeChecked();
        const opened = startTraffic(flow.gate, 'open');
        await openUntouched(page, 'w5-open', () => 0, { inNewSession: false });
        await expectBlocks(page, VECTOR_CHANNEL, opened);
        await expectVectorDialog(page);
        // After the last check of the dialog: nothing that came since changed the overlay.
        await expectBlocksNow(page, VECTOR_CHANNEL, opened);
    });
});

// The checks of the vector overlay traffic, on messages that the test builds: the W5 restore as it
// goes (Apply on connection 1; Open, Previous and Next on connection 2), and changes of it that the
// checks must catch. No page or backend is used.
test.describe('Vector traffic check', () => {
    type Field = [
        number,
        'int32' | 'double' | 'varint' | 'bytes',
        number | Buffer,
    ];
    const varint = (n: number) => {
        const out: number[] = [];
        do {
            out.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0));
            n = Math.floor(n / 128);
        } while (n > 0);
        return Buffer.from(out);
    };
    const encode = (fields: Field[]) =>
        Buffer.concat(
            fields.map(([field, type, value]) => {
                if (type === 'int32') {
                    const b = Buffer.alloc(4);
                    b.writeInt32LE(value as number);
                    return Buffer.concat([varint(field * 8 + 5), b]);
                }
                if (type === 'double') {
                    const b = Buffer.alloc(8);
                    b.writeDoubleLE(value as number);
                    return Buffer.concat([varint(field * 8 + 1), b]);
                }
                if (type === 'varint')
                    return Buffer.concat([
                        varint(field * 8),
                        varint(value as number),
                    ]);
                const b = value as Buffer;
                return Buffer.concat([
                    varint(field * 8 + 2),
                    varint(b.length),
                    b,
                ]);
            }),
        );
    const message = (
        direction: 'sent' | 'received',
        event: number,
        connection: number,
        fields: Field[],
    ): GateMessage => {
        const head = Buffer.alloc(8);
        head.writeUInt16LE(event, 0);
        head.writeUInt16LE(30, 2);
        return {
            direction,
            event,
            connection,
            body: Buffer.concat([head, encode(fields)]),
        };
    };
    const open = (c: number) =>
        message('sent', vectorEvent.openFile, c, [[4, 'int32', 0]]);
    const channel = (c: number, z: number) =>
        message('sent', vectorEvent.setImageView, c, [
            [1, 'int32', 0],
            [
                2,
                'bytes',
                encode([
                    [1, 'int32', 0],
                    [2, 'int32', z],
                ]),
            ],
        ]);
    const parameters = (c: number, threshold = THRESHOLD) =>
        message('sent', vectorEvent.setVectorOverlayParameters, c, [
            [1, 'int32', 0],
            [4, 'int32', 1],
            [6, 'double', threshold],
            [11, 'int32', -1],
        ]);
    const tile = (values: number[]) =>
        encode([
            [1, 'int32', -1],
            [4, 'int32', 16],
            [5, 'int32', 16],
            [6, 'bytes', Buffer.from(new Float32Array(values).buffer)],
            [8, 'int32', 1],
        ]);
    const cubeTile = (z: number) => expectedIntensity(z).map((v) => v ?? NaN);
    const response = (
        c: number,
        z: number,
        {
            file = 0,
            label = z,
            sources = [0, -1],
            progress = 1,
            values = cubeTile(z),
        } = {},
    ) =>
        message('received', vectorEvent.vectorOverlayTileData, c, [
            [1, 'int32', file],
            [2, 'int32', label],
            [3, 'int32', sources[0]],
            [4, 'int32', sources[1]],
            [7, 'bytes', tile(values)],
            [8, 'bytes', tile(values)],
            [9, 'double', progress],
        ]);
    // The four stages, each as its requests and then its responses.
    type Stage = {
        action: VectorStage['action'];
        channel: number;
        requests: GateMessage[];
        responses: GateMessage[];
    };
    const restore = (): Stage[] => [
        {
            action: 'apply',
            channel: 2,
            requests: [open(1), channel(1, 2), parameters(1)],
            responses: [response(1, 2)],
        },
        {
            action: 'open',
            channel: 2,
            requests: [open(2), channel(2, 2), parameters(2)],
            responses: [response(2, 2), response(2, 2)],
        },
        {
            action: 'channel',
            channel: 1,
            requests: [channel(2, 1)],
            responses: [response(2, 1)],
        },
        {
            action: 'channel',
            channel: 2,
            requests: [channel(2, 2)],
            responses: [response(2, 2)],
        },
    ];
    /** The problems of each stage, read before the next stage starts, as the test reads them. */
    const problemsOf = (stages: Stage[]) => {
        const traffic: GateMessage[] = [];
        const out: string[] = [];
        for (const stage of stages) {
            const since = traffic.length;
            traffic.push(...stage.requests, ...stage.responses);
            out.push(
                ...vectorProblems(vectorMessages(traffic), {
                    action: stage.action,
                    since,
                    fileId: 0,
                    channel: stage.channel,
                    settings: VECTOR_SETTINGS,
                    expected: expectedIntensity,
                    tile: VECTOR_TILE,
                }).map(
                    (problem) => `${stage.action} ${stage.channel}: ${problem}`,
                ),
            );
        }
        return out;
    };
    const nan = Array(256).fill(NaN);
    const cases: [string, (stages: Stage[]) => void, RegExp | null][] = [
        ['the restore as it goes', () => {}, null],
        [
            'a right response twice',
            (s) => s[3].responses.push(response(2, 2)),
            null,
        ],
        [
            'the Open sends its vector request first',
            (s) => (s[1].requests = [open(2), parameters(2), channel(2, 2)]),
            null,
        ],
        [
            'an all-NaN response after the right one',
            (s) => s[1].responses.push(response(2, 2, { values: nan })),
            /intensity is not that of channel 2/,
        ],
        [
            'an all-NaN response before the right one',
            (s) => s[1].responses.unshift(response(2, 2, { values: nan })),
            /intensity is not that of channel 2/,
        ],
        [
            'channel 1 labelled 0',
            (s) => (s[2].responses = [response(2, 1, { label: 0 })]),
            /never asked for channel 0/,
        ],
        [
            'channel 1 labelled 99',
            (s) => (s[2].responses = [response(2, 1, { label: 99 })]),
            /never asked for channel 99/,
        ],
        [
            'an extra response for file 999',
            (s) => s[3].responses.push(response(2, 2, { file: 999 })),
            /image 2\/999\/0.*never asked for a vector overlay/,
        ],
        [
            'sources swapped',
            (s) => (s[2].responses = [response(2, 1, { sources: [-1, 0] })]),
            /never asked for these sources/,
        ],
        [
            'no response for channel 1',
            (s) => (s[2].responses = []),
            /channel 1: no response/,
        ],
        [
            'progress 0',
            (s) => (s[3].responses = [response(2, 2, { progress: 0 })]),
            /progress 0/,
        ],
        [
            'Infinity for a NaN',
            (s) =>
                (s[3].responses = [
                    response(2, 2, {
                        values: cubeTile(2).map((v, i) =>
                            i === 0 ? Infinity : v,
                        ),
                    }),
                ]),
            /infinite intensity at 0/,
        ],
        [
            'the Open without its channel request',
            (s) => (s[1].requests = [open(2), parameters(2)]),
            /sent no channel request for channel 2/,
        ],
        [
            'the Open without its vector request',
            (s) => (s[1].requests = [open(2), channel(2, 2)]),
            /sent no vector overlay request/,
        ],
        [
            'the Open answered only by the Apply response, before its requests',
            (s) => {
                s[1].requests.unshift(response(1, 2));
                s[1].responses = [];
            },
            /open 2: no response/,
        ],
        [
            'the Open asks for threshold 7, is answered, then asks for 6',
            (s) => {
                s[1].requests = [open(2), channel(2, 2), parameters(2, 7)];
                s[1].responses = [response(2, 2), parameters(2)];
            },
            /open 2: no response/,
        ],
        [
            'a response on connection 1 after the Open',
            (s) => s[1].responses.push(response(1, 2)),
            null,
        ],
        // The Open is answered, and then asks for something else and back, in the same stage.
        [
            'the Open is answered, then asks for threshold 7 and 6 again, with no response',
            (s) => s[1].responses.push(parameters(2, 7), parameters(2)),
            /open 2: no response/,
        ],
        [
            'the Open is answered, then asks for channel 1 and 2 again, with no response',
            (s) => s[1].responses.push(channel(2, 1), channel(2, 2)),
            /open 2: no response/,
        ],
        [
            'the Open is answered, then asks for threshold 7 and 6 again, and is answered',
            (s) =>
                s[1].responses.push(
                    parameters(2, 7),
                    parameters(2),
                    response(2, 2),
                ),
            null,
        ],
        [
            'the Open is answered, then asks for channel 1 and 2 again, and is answered',
            (s) =>
                s[1].responses.push(
                    channel(2, 1),
                    channel(2, 2),
                    response(2, 2),
                ),
            null,
        ],
        [
            'the Open is answered, then sends the same requests again, with no response',
            (s) => s[1].responses.push(channel(2, 2), parameters(2)),
            null,
        ],
        [
            'the Open is answered, then connection 1 asks for threshold 7',
            (s) => s[1].responses.push(parameters(1, 7)),
            null,
        ],
        // The file is opened twice on the same connection. The second opening is a new image.
        [
            'the file opened again on the same connection, with its requests',
            (s) =>
                s[1].requests.unshift(
                    open(2),
                    channel(2, 2),
                    parameters(2),
                    response(2, 2),
                ),
            null,
        ],
        [
            'the file opened again on the same connection, without its channel request',
            (s) =>
                (s[1].requests = [
                    open(2),
                    channel(2, 2),
                    parameters(2),
                    response(2, 2),
                    open(2),
                    parameters(2),
                ]),
            /open 2: image 2\/0\/2: the stage sent no channel request for channel 2/,
        ],
        [
            'the file opened again on the same connection, without its vector request',
            (s) =>
                (s[1].requests = [
                    open(2),
                    channel(2, 2),
                    parameters(2),
                    response(2, 2),
                    open(2),
                    channel(2, 2),
                ]),
            /open 2: image 2\/0\/2: the stage sent no vector overlay request/,
        ],
    ];
    for (const [name, change, caught] of cases)
        test(`${caught ? 'catches' : 'accepts'}: ${name}`, () => {
            const stages = restore();
            change(stages);
            const problems = problemsOf(stages);
            if (caught)
                expect(
                    problems.some((p) => caught.test(p)),
                    problems.join('\n'),
                ).toBe(true);
            else expect(problems).toEqual([]);
        });
    test('keeps the error of a response cut short, and the other messages in the summary', () => {
        const traffic = restore().flatMap((s) => [
            ...s.requests,
            ...s.responses,
        ]);
        const cut = traffic.findIndex(
            (m) => m.event === vectorEvent.vectorOverlayTileData,
        );
        traffic[cut] = {
            ...traffic[cut],
            body: traffic[cut].body!.subarray(0, traffic[cut].body!.length - 3),
        };
        expect(() => vectorMessages(traffic)).toThrow(
            `message ${cut} (event 82) does not parse`,
        );
        const summary = vectorSummary(
            vectorMessages(traffic, { lenient: true }),
            expectedIntensity,
        );
        expect(summary[3]).toContain(
            `${cut} message ${cut} (event 82) does not parse`,
        );
        expect(summary.length).toBe(
            traffic.filter((m) => m.event !== vectorEvent.registerViewer)
                .length,
        );
        expect(summary.at(-1)).toContain('received channel 2');
    });
});
