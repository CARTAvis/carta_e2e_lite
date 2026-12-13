import { expect, test, type Page } from '../fixtures';
import { load, PlaywrightDevPage } from '../utilities';
import { newSession } from './helpers/workspace';
import {
    FLOW_PATHS,
    FlowRecorder,
    openUntouched,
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
                raster: { top: rasterAt(8, 15), bottom: rasterAt(2, 0) },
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
    // The raster keeps the clip of the channel: its range is inside the values of channel 3.
    expect(state.rasterRange[0], report).toBeGreaterThanOrEqual(2.75);
    expect(state.rasterRange[1], report).toBeLessThanOrEqual(
        22 * (1 + 15 / 16),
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
    return state;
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
                expect(JSON.stringify(workspace.files[0])).toContain(
                    '"levels"',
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
            await expect(
                dialog
                    .getByTestId('contour-config-level-input-form')
                    .locator('.bp6-tag'),
            ).toHaveCount(1);
            // Opening the dialog changes neither the levels nor the drawing.
            expect(opened.levels).toEqual(firstObservation.levels);
            await page.mouse.move(0, 0);
            expect((await expectCubeContours(page)).color).toEqual(
                before.color,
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

/**
 * Reads what the vector canvas draws at each image pixel, as a 16x16 grid. A block is at least
 * `lengthMin` = 10 and at most `lengthMax` = 30 screen pixels wide, centered on the pixel, and a
 * pixel of the image is about 44 screen pixels wide. So a pixel holds a `block` when its center
 * and the four points 4 screen pixels away are drawn, and the four points 18 screen pixels away are
 * not. It holds `none` when none of the nine points is drawn. Anything else is `partial`, such as
 * a single drawn pixel.
 */
async function drawnBlocks(page: Page) {
    return page.evaluate(() => {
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
        const drawn = (px: number, py: number) =>
            px >= 0 &&
            py >= 0 &&
            px < width &&
            py < height &&
            data[(py * width + px) * 4 + 3] > 0;
        const around = (px: number, py: number, d: number) => [
            drawn(px - d, py),
            drawn(px + d, py),
            drawn(px, py - d),
            drawn(px, py + d),
        ];
        return Array.from({ length: 16 }, (_, y) =>
            Array.from({ length: 16 }, (_, x) => {
                // Screen pixel p covers [p, p + 1). Image pixel centers are on whole numbers.
                const px = Math.floor(
                    ((x - view.xMin) / (view.xMax - view.xMin)) * width,
                );
                const py = Math.floor(
                    (1 - (y - view.yMin) / (view.yMax - view.yMin)) * height,
                );
                const inside = [drawn(px, py), ...around(px, py, 4)];
                const outside = around(px, py, 18);
                if (inside.every(Boolean) && !outside.some(Boolean))
                    return 'block';
                if (![...inside, ...outside].some(Boolean)) return 'none';
                return 'partial';
            }),
        );
    });
}

function readVectors(app: any) {
    const frame = app.activeFrame;
    const config = frame.vectorOverlayConfig;
    return {
        file: frame.filename,
        channel: frame.requiredChannel,
        hasStokes: frame.hasStokes,
        enabled: config.isEnabled,
        visible: config.isVisible,
        angularSource: config.angularSource,
        intensitySource: config.intensitySource,
        pixelAveraging: config.pixelAveraging,
        thresholdEnabled: config.isThresholdEnabled,
        threshold: config.threshold,
        lengthMin: config.lengthMin,
        lengthMax: config.lengthMax,
        progress: frame.vectorOverlayStore.progress,
        vertices: frame.vectorOverlayStore.tiles.reduce(
            (n: number, tile: any) => n + tile.numVertices,
            0,
        ),
        dialogOpen: app.dialogStore.dialogVisible.get('vector-dialog') ?? false,
    };
}
const vectorDialog = (page: Page) => page.getByTestId('vector-dialog');

async function buildVectorScene(page: Page) {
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
    await dialog.getByTestId('vector-field-apply-button').click();
    await expect
        .poll(async () => (await readApp(page, readVectors)).progress, {
            timeout: 30_000,
        })
        .toBe(1);
    await page.mouse.move(0, 0);
}

async function expectBlocks(page: Page, channel: number) {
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
}

/**
 * Checks what the Vector Overlay dialog shows, not only what the store holds: the dialog reads the
 * active image and keeps its own copy of the sources.
 */
async function expectVectorDialog(page: Page) {
    const dialog = vectorDialog(page);
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('vector-field-configuration-tab').click();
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

    for (const path of FLOW_PATHS) {
        test(`W5 ${path} | Intensity-only vectors of a cube without Stokes follow the channel`, async ({
            page,
        }, info) => {
            const recorder = new FlowRecorder(page, info, path);
            // The fixture gives blocks in channel 2 and none in channel 1, and the blocks are not the whole image.
            expect(countOf(blockMask(VECTOR_CHANNEL))).toBe(8 * 15);
            expect(countOf(blockMask(OTHER_CHANNEL))).toBe(0);
            await buildVectorScene(page);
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
            await expectBlocks(page, VECTOR_CHANNEL);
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
                expect(JSON.stringify(workspace.files[0])).toContain('vector');
                const { atEnd } = await openUntouched(
                    page,
                    'w5',
                    (app: any) => {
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
                            dialogOpen:
                                app.dialogStore.dialogVisible.get(
                                    'vector-dialog',
                                ) ?? false,
                        };
                    },
                );
                await recorder.stage('restore-end', atEnd);
                expect(atEnd).toEqual({ ...configured, dialogOpen: true });
                expect(await readApp(page, readVectors)).toMatchObject(
                    configured,
                );
                // The dialog is open again, and shows the configuration of the overlay.
                await expectVectorDialog(page);
                await expectBlocks(page, VECTOR_CHANNEL);
            }
            await recorder.stage(
                'first-observation',
                await readApp(page, readVectors),
                crops(),
            );

            // First action: the previous channel, which has no pixel above the threshold, then back.
            // The Animator is a tab behind the Image List in the default layout.
            await page
                .locator('.flexlayout__tab_button', { hasText: 'Animator' })
                .click();
            await page.getByTestId('animator-previous-button').click();
            await expectBlocks(page, OTHER_CHANNEL);
            await recorder.stage(
                'other-channel',
                await readApp(page, readVectors),
                crops(),
                ['viewer'],
            );
            await page.getByTestId('animator-next-button').click();
            await expectBlocks(page, VECTOR_CHANNEL);
            expect(await readApp(page, readVectors)).toMatchObject(configured);
            await expectVectorDialog(page);
            await recorder.stage(
                'back',
                await readApp(page, readVectors),
                crops(),
            );
        });
    }

    // A Vector Overlay dialog that is open before the restore must show the settings that the
    // restore applies to the new image. Before 3720bc2319, it showed the defaults of the image.
    test('W5 side | An open Vector Overlay dialog shows the settings that a restore applies', async ({
        page,
    }) => {
        await buildVectorScene(page);
        await saveThroughUi(page, flow.database, 'w5-open');
        await newSession(page);
        await load(page, CUBE);
        await page.getByTestId('vector-dialog-button').click();
        await expect(vectorDialog(page)).toBeVisible();
        await expect(
            vectorDialog(page).getByTestId('vector-field-threshold-toggle'),
        ).not.toBeChecked();
        await openUntouched(page, 'w5-open', () => 0, { inNewSession: false });
        await expectBlocks(page, VECTOR_CHANNEL);
        await expectVectorDialog(page);
    });
});
