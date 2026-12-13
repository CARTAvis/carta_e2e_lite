import { expect, test, type Page } from '../fixtures';
import { load, PlaywrightDevPage } from '../utilities';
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
 * Where a level crosses the image away from column 2: in channel 3 of Q, the value is
 * 22 (1 + y/16), so the level L is at y = 16 (L/22 - 1).
 */
const rowOf = (level: number) => 16 * (level / (8 * (2 + CHANNEL / 4)) - 1);
/**
 * How far from the row of a level its line may be drawn, in image pixels. The drawn line of this
 * test sits 0.12 pixels below the row that linear interpolation gives (1.26 for 1.37), for a reason
 * not found yet. The rows of the cube and the channel levels are 4.9 pixels apart.
 */
const ROW_TOLERANCE = 0.2;
/** How far each channel of the drawn line color may be from the contour color: the line edges are blended. */
const COLOR_TOLERANCE = 25;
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
 * Counts drawn contour pixels in a band of `halfHeight` image pixels around each image row `y`, over
 * the columns from x = 6 to x = 14, away from column 2 and from the NaN pixel.
 */
async function contourRows(
    page: Page,
    rows: number[],
    halfHeight = ROW_TOLERANCE,
) {
    return page.evaluate(
        ({ rows, halfHeight }) => {
            const view = (window as any).app.activeFrame.requiredFrameView;
            const canvas = document.querySelector(
                '#contour-canvas',
            ) as HTMLCanvasElement;
            const copy = document.createElement('canvas');
            copy.width = canvas.width;
            copy.height = canvas.height;
            const context = copy.getContext('2d')!;
            context.drawImage(canvas, 0, 0);
            const { data, width, height } = context.getImageData(
                0,
                0,
                copy.width,
                copy.height,
            );
            const toX = (x: number) =>
                Math.round(((x - view.xMin) / (view.xMax - view.xMin)) * width);
            const toY = (y: number) =>
                Math.round(
                    (1 - (y - view.yMin) / (view.yMax - view.yMin)) * height,
                );
            return rows.map((y) => {
                let count = 0;
                for (
                    let py = Math.max(0, toY(y + halfHeight));
                    py <= Math.min(height - 1, toY(y - halfHeight));
                    py++
                )
                    for (let px = toX(6); px <= toX(14); px++)
                        if (data[(py * width + px) * 4 + 3]) count++;
                return count;
            });
        },
        { rows, halfHeight },
    );
}

/**
 * Returns the mean RGB of the most opaque contour pixels (at least 80% of the largest alpha) in the
 * band of rows around image row `y`, over the same columns as `contourRows`. The 1 px line is
 * antialiased, so few of its pixels are fully opaque.
 */
async function contourColor(page: Page, y: number) {
    return page.evaluate(
        ({ y, halfHeight }) => {
            const view = (window as any).app.activeFrame.requiredFrameView;
            const canvas = document.querySelector(
                '#contour-canvas',
            ) as HTMLCanvasElement;
            const copy = document.createElement('canvas');
            copy.width = canvas.width;
            copy.height = canvas.height;
            const context = copy.getContext('2d')!;
            context.drawImage(canvas, 0, 0);
            const { data, width, height } = context.getImageData(
                0,
                0,
                copy.width,
                copy.height,
            );
            const toX = (x: number) =>
                Math.round(((x - view.xMin) / (view.xMax - view.xMin)) * width);
            const toY = (y: number) =>
                Math.round(
                    (1 - (y - view.yMin) / (view.yMax - view.yMin)) * height,
                );
            const band: number[] = [];
            for (
                let py = Math.max(0, toY(y + halfHeight));
                py <= Math.min(height - 1, toY(y - halfHeight));
                py++
            )
                for (let px = toX(6); px <= toX(14); px++)
                    band.push((py * width + px) * 4);
            const maxAlpha = Math.max(0, ...band.map((i) => data[i + 3]));
            const sum = [0, 0, 0];
            let count = 0;
            for (const i of band) {
                if (!maxAlpha || data[i + 3] < 0.8 * maxAlpha) continue;
                for (let c = 0; c < 3; c++) sum[c] += data[i + c];
                count++;
            }
            return count ? sum.map((v) => Math.round(v / count)) : null;
        },
        { y, halfHeight: ROW_TOLERANCE },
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
    // The contour is drawn at the row of the cube level, not at the row of the channel level.
    await expect
        .poll(async () => (await contourRows(page, [rowOf(cubeMeanQ)]))[0] > 0)
        .toBe(true);
    expect(await contourRows(page, [rowOf(channelMeanQ)]), report).toEqual([0]);
    // The line is drawn in the color of the contour settings.
    const drawn = await contourColor(page, rowOf(cubeMeanQ));
    const { r, g, b } = state.color;
    expect(drawn, report).not.toBeNull();
    drawn!.forEach((value, i) =>
        expect(
            Math.abs(value - [r, g, b][i]),
            `the drawn color ${drawn} against ${[r, g, b]}`,
        ).toBeLessThanOrEqual(COLOR_TOLERANCE),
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
                        };
                    },
                );
                expect(atEnd).toMatchObject({
                    file: STOKES_FILE,
                    channel: CHANNEL,
                    stokes: Q,
                    contoursUseCube: true,
                    rasterUsesCube: false,
                    enabled: true,
                });
                // The levels must be the saved ones when the restore ends, not levels made later.
                expect(atEnd.levels).toEqual(before.levels);
                await recorder.stage('restore-end', atEnd);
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

/** Whether the vector canvas has a drawn pixel at the center of each image pixel, as a 16x16 mask. */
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
        return Array.from({ length: 16 }, (_, y) =>
            Array.from({ length: 16 }, (_, x) => {
                const px = Math.round(
                    ((x - view.xMin) / (view.xMax - view.xMin)) * width,
                );
                const py = Math.round(
                    (1 - (y - view.yMin) / (view.yMax - view.yMin)) * height,
                );
                return data[(py * width + px) * 4 + 3] > 0;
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
        source: app.vectorOverlayDataSource?.filename ?? null,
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
        dialogOpen:
            app.dialogStore.dialogVisible.get('vector-overlay-dialog') ?? null,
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
    const expected = blockMask(channel);
    await expect
        .poll(() => drawnBlocks(page), {
            message: `the blocks of channel ${channel}`,
        })
        .toEqual(expected);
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
                        return {
                            file: frame?.filename,
                            channel: frame?.requiredChannel,
                            enabled: frame?.vectorOverlayConfig.isEnabled,
                            visible: frame?.vectorOverlayConfig.isVisible,
                            intensitySource:
                                frame?.vectorOverlayConfig.intensitySource,
                            angularSource:
                                frame?.vectorOverlayConfig.angularSource,
                            threshold: frame?.vectorOverlayConfig.threshold,
                            dialogOpen: !!document.querySelector(
                                '[data-testid="vector-dialog"]',
                            ),
                        };
                    },
                );
                expect(atEnd).toMatchObject({
                    file: CUBE,
                    channel: VECTOR_CHANNEL,
                    enabled: true,
                    angularSource: -1,
                    intensitySource: 0,
                    visible: true,
                    threshold: THRESHOLD,
                    dialogOpen: true,
                });
                await recorder.stage('restore-end', atEnd);
                expect(await readApp(page, readVectors)).toMatchObject(
                    configured,
                );
                // The dialog is open again on the configuration of the overlay.
                await expect(vectorDialog(page)).toBeVisible();
                await expect(
                    vectorDialog(page).getByTestId(
                        'vector-field-angular-source-dropdown',
                    ),
                ).toHaveValue('-1');
                await expect(
                    vectorDialog(page).getByTestId(
                        'vector-field-threshold-input',
                    ),
                ).toHaveValue(String(THRESHOLD));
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
            );
            await page.getByTestId('animator-next-button').click();
            await expectBlocks(page, VECTOR_CHANNEL);
            expect(await readApp(page, readVectors)).toMatchObject(configured);
            await recorder.stage(
                'back',
                await readApp(page, readVectors),
                crops(),
            );
        });
    }
});
