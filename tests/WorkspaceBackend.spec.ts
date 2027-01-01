import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '../fixtures';
import {
    fixtureBrowserPath,
    load,
    PlaywrightDevPage,
    waitForTiles,
} from '../utilities';
import {
    canvasRgbCount,
    expectBackendStoresUserData,
    expectSameScreen,
    openWorkspace,
    settledScreen,
    workspaceDialog,
    workspaceSaveButton,
    PreferenceStore,
} from './helpers/workspace';
import {
    openFromBackend,
    SavedNames,
    saveToBackend,
    stored,
    storedNames,
    workspaceFolder,
} from './helpers/workspaceBackend';
import { FlowRecorder, readApp } from './helpers/workspaceFlow';

// These tests save workspaces to the backend, as the tester does, and do not mock the
// /database/workspace requests. Each workspace has a new name, and each test deletes the
// workspaces that it saved.

const saved = new SavedNames();
const newName = () => saved.newName();

async function saveWorkspace(page: Page, name: string) {
    await new PlaywrightDevPage(page).selectMenuItem('File', 'Save Workspace');
    const dialog = workspaceDialog(page);
    await expect(dialog).toBeVisible();
    await dialog.getByPlaceholder('Enter workspace name').fill(name);
    await workspaceSaveButton(dialog).click();
}

/** Starts a new session in the same page, so that nothing from before the reload is left. */
async function newSession(page: Page) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.setTestPreferences();
}

async function drawRectangle(page: Page) {
    await page.getByTestId('rectangle-region-shortcut-button').click();
    const canvas = page
        .locator('.region-stage > .konvajs-content > canvas')
        .first();
    const box = (await canvas.boundingBox())!;
    await canvas.dragTo(canvas, {
        sourcePosition: { x: box.width * 0.3, y: box.height * 0.3 },
        targetPosition: { x: box.width * 0.5, y: box.height * 0.5 },
    });
    await expect
        .poll(() =>
            page.evaluate(
                () =>
                    (window as any).app.activeFrame.regionSet.regions.filter(
                        (region: any) => region.regionId > 0,
                    ).length,
            ),
        )
        .toBe(1);
}

/** Appends an HDU of a file with the File Info HDU list, as a user does. */
async function appendHdu(page: Page, file: string, hdu: string) {
    const carta = new PlaywrightDevPage(page);
    await carta.selectMenuItem('File', 'Append Image');
    const browser = page.getByTestId('file-browser-dialog');
    // The browser opens in the folder used last, which another test can change.
    await browser.locator('.edit-path-button').click();
    const directory = browser.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(fixtureBrowserPath);
    await directory.press('Enter');
    const filter = browser.getByRole('textbox', {
        name: 'Filter by filename with fuzzy',
    });
    await filter.fill(file);
    await filter.press('Enter');
    await browser
        .getByTestId('file-list')
        .getByText(file, { exact: true })
        .click();
    await expect(browser.getByText(`= ${file}`)).toBeVisible();
    const hduList = browser.locator('.file-info-panel-top select');
    await expect(hduList).toBeVisible();
    await hduList.selectOption({ label: hdu });
    const append = browser.getByRole('button', { name: 'Append' });
    await expect(append).toBeEnabled();
    await append.click();
    await expect(browser).toBeHidden();
    await expect
        .poll(() => page.evaluate(() => (window as any).app.frames.length))
        .toBe(2);
}

async function applyContours(page: Page, level: string, thickness: string) {
    await page.getByTestId('contour-dialog-button').click();
    const dialog = page.getByTestId('contour-dialog');
    const levels = dialog
        .getByTestId('contour-config-level-input-form')
        .locator('input');
    await levels.fill(level);
    await levels.press('Enter');
    await dialog.getByTestId('contour-dailog-styling-tab-title').click();
    const width = dialog.getByTestId('contour-thickness-input');
    await width.fill(thickness);
    await width.press('Enter');
    await dialog.getByTestId('contour-config-apply-button').click();
    await new PlaywrightDevPage(page).closeDialog('contour-dialog');
    await expect
        .poll(() =>
            page.evaluate(
                () => (window as any).app.activeFrame.contourProgress,
            ),
        )
        .toBe(1);
}

async function applyVectorOverlay(page: Page, threshold: string) {
    await page.getByTestId('vector-dialog-button').click();
    const dialog = page.getByTestId('vector-dialog');
    await dialog
        .getByTestId('vector-field-threshold-toggle')
        .click({ force: true });
    const input = dialog.getByTestId('vector-field-threshold-input');
    await input.fill(threshold);
    await input.press('Enter');
    await dialog.getByTestId('vector-field-apply-button').click();
    await new PlaywrightDevPage(page).closeDialog('vector-dialog');
    await expect
        .poll(
            () =>
                page.evaluate(
                    () =>
                        (window as any).app.activeFrame.vectorOverlayStore
                            .progress,
                ),
            { timeout: 30_000 },
        )
        .toBe(1);
}

/** Selects a colormap with the keyboard, so that hover previews do not move the menu under the pointer. */
async function chooseColormap(
    page: Page,
    dropdown: ReturnType<Page['locator']>,
    name: string,
) {
    await dropdown.click();
    const item = page.getByRole('menuitem', { name, exact: true });
    await item.focus();
    await item.press('Enter');
    await expect(item).toBeHidden();
    await page.mouse.move(0, 0);
}

async function settingsTab(page: Page, name: string) {
    if (!(await page.locator('.image-view-settings').isVisible()))
        await page.getByTestId('image-view-header-settings-button').click();
    await page
        .locator('.image-view-settings')
        .getByRole('tab', { name, exact: true })
        .click();
    return page.locator(
        '.image-view-settings [role="tabpanel"][aria-hidden="false"]',
    );
}

const field = (panel: Locator, label: RegExp) =>
    panel.locator('.bp6-form-group').filter({
        has: panel
            .page()
            .locator('.bp6-label')
            .filter({
                hasText: new RegExp(
                    label.source.replace(/\$$/, '\\s*$'),
                    label.flags,
                ),
            }),
    });

// A click can get lost while the panel is laid out again after a text was typed, so it is repeated.
const turnOn = async (panel: Locator, label: RegExp) => {
    const checkbox = field(panel, label).getByRole('checkbox');
    await expect(async () => {
        if (!(await checkbox.isChecked()))
            await checkbox.click({ force: true });
        await expect(checkbox).toBeChecked({ timeout: 1000 });
    }).toPass({ timeout: 10_000 });
};

/**
 * Picks the swatch at `index` in a color list, as the tester does, and returns the color that the
 * swatch shows, as [r, g, b].
 */
async function chooseSwatch(panel: Locator, label: RegExp, index: number) {
    const page = panel.page();
    const button = field(panel, label).locator('button.colorselect');
    await button.click();
    await page.locator('.colorselect .bp6-menu-item').nth(index).click();
    await expect(page.locator('.colorselect .bp6-menu-item')).toHaveCount(0);
    const color = await button
        .locator('.dropdown-color')
        .evaluate((block) => getComputedStyle(block).backgroundColor);
    return color.match(/\d+/g)!.slice(0, 3).map(Number);
}

/** `ImageType.COLOR_BLENDING` of the frontend. */
const COLOR_BLENDING = 1;

/**
 * The three images of W6a, in the order the user selects them, and the statistics of each whole
 * image. The values come from the files (fits-stats.mjs of the W6 evidence): 256 × 256 pixels of
 * BITPIX 16 with BSCALE 0.0001, all finite. They are not read from CARTA.
 */
const M16 = [
    {
        file: 'm16_f0444w.fits',
        numPixels: 65536,
        mean: 0.24512116699218736,
        min: -0.0218,
        max: 1.0055,
    },
    {
        file: 'm16_f0770w.fits',
        numPixels: 65536,
        mean: 0.3064019073486299,
        min: -0.0272,
        max: 1.2569,
    },
    {
        file: 'm16_f1130w.fits',
        numPixels: 65536,
        mean: 0.3676818283081071,
        min: -0.0326,
        max: 1.5083,
    },
];
/**
 * The tolerance of a statistic. The widget prints 13 significant digits. 0.000001 is far below the
 * smallest difference between the layers, 0.0054 (the Min of the first two).
 */
const STATISTIC_TOLERANCE = 0.000001;

/**
 * The image in front and the blending that it shows. Images are named `<file>:<HDU>`, so that a
 * place in a list is never taken for an image.
 */
function readBlending(app: any) {
    const name = (frame: any) =>
        frame ? `${frame.filename}:${frame.frameInfo.hdu}` : null;
    const active = app.activeImage;
    const blend = active?.type === 1 ? active.store : null;
    return {
        front: active
            ? { type: active.type, name: active.store.filename }
            : null,
        blendings: app.imageViewConfigStore.colorBlendingImages.length,
        imageList: [...app.imageViewConfigStore.imageNames],
        frames: app.frames.map(name),
        activeFrame: name(app.activeFrame),
        base: name(blend?.baseFrame),
        layers: (blend?.frames ?? []).map((frame: any) => ({
            image: name(frame),
            colorMap: frame.renderConfig.colorMap,
        })),
        alpha: blend ? [...blend.alpha] : [],
    };
}

/** The source of the Statistics widget: its image, its region, and the image in front. */
function readStatistics(app: any) {
    const widget = [...app.widgetsStore.statsWidgets.values()][0];
    return {
        front: app.activeImage?.type,
        imageChoice: widget?.fileId,
        image: widget?.effectiveFrame?.filename,
        region: widget?.effectiveRegionId,
    };
}

/** The colormaps of the three layers: Red and Green, which a blending gives its first two, and tab10. */
const BLENDING_COLORMAPS = ['Red', 'Green', 'tab10'];
/** The value of Active in the image list of a widget (`ACTIVE_FILE_ID` of the frontend). */
const ACTIVE_IMAGE = -1;

/**
 * The image panel at `index` in the Image List, with two columns (the test preferences). Its id
 * is `image-panel-<column>-<row>`.
 */
const panel = (page: Page, index: number) =>
    page.locator(`#image-panel-${index % 2}-${Math.floor(index / 2)}`);

type Box = { x: number; y: number; width: number; height: number };
/**
 * The box of the raster canvas of each of the four panels, in CSS pixels. A panel without a canvas
 * fails the test.
 */
async function rasterBoxes(page: Page) {
    const boxes: Box[] = [];
    for (let index = 0; index < 4; index++) {
        const box = await panel(page, index)
            .locator('.raster-canvas')
            .boundingBox();
        expect(box, `the raster of panel ${index}`).not.toBeNull();
        boxes.push(box!);
    }
    return boxes;
}

/**
 * The share of the pixels that differ between two places of screenshots, by more than 24 in a
 * color channel. Only the middle half of each box is compared, in width and in height: the image
 * fills it, while the white margins beside the image are the same in every panel. The boxes must
 * have the same size. The screenshots are decoded in a blank page, so the app does not change.
 */
async function differingShare(
    page: Page,
    a: { png: Buffer; box: Box },
    b: { png: Buffer; box: Box },
) {
    expect(
        [Math.round(a.box.width), Math.round(a.box.height)],
        'the two rasters have the same size',
    ).toEqual([Math.round(b.box.width), Math.round(b.box.height)]);
    const blank = await page.context().newPage();
    try {
        return await blank.evaluate(
            async ({ a, b }) => {
                const pixels = async ({
                    png,
                    box,
                }: {
                    png: string;
                    box: Box;
                }) => {
                    const bytes = Uint8Array.from(atob(png), (c) =>
                        c.charCodeAt(0),
                    );
                    const bitmap = await createImageBitmap(
                        new Blob([bytes], { type: 'image/png' }),
                    );
                    const x = Math.round(box.x + box.width / 4);
                    const y = Math.round(box.y + box.height / 4);
                    const width = Math.round(box.width / 2);
                    const height = Math.round(box.height / 2);
                    const canvas = new OffscreenCanvas(width, height);
                    const context = canvas.getContext('2d')!;
                    context.drawImage(
                        bitmap,
                        x,
                        y,
                        width,
                        height,
                        0,
                        0,
                        width,
                        height,
                    );
                    return context.getImageData(0, 0, width, height).data;
                };
                const first = await pixels(a);
                const second = await pixels(b);
                let differ = 0;
                for (let i = 0; i < first.length; i += 4)
                    if (
                        [0, 1, 2].some(
                            (c) => Math.abs(first[i + c] - second[i + c]) > 24,
                        )
                    )
                        differ++;
                return differ / (first.length / 4);
            },
            {
                a: { png: a.png.toString('base64'), box: a.box },
                b: { png: b.png.toString('base64'), box: b.box },
            },
        );
    } finally {
        await blank.close();
    }
}

/**
 * The least share of the image area of the blending panel that must differ from each layer's own
 * panel. The blend adds the three layers, so it differs from each of them almost everywhere. The
 * passing runs give 1 against the Red and the Green layer, and 0.915 against the tab10 layer,
 * whose blue background the blend keeps at the edge of the image. A panel that shows one layer,
 * such as the base image only, differs from that layer's panel by 0.
 */
const BLENDED_SHARE = 0.8;
/**
 * The largest share of the blending panel that may change between the save and the open. The
 * passing runs give 0: the panel is drawn from the same data in the same place.
 */
const SAME_PICTURE_SHARE = 0.0015;

/**
 * Checks, on the screenshot `png`, that the blending panel shows the blend: its image area differs
 * from that of each layer panel, shows many colors, and is the sum of the layers at their alpha
 * (see `blendAgainstLayers`). `boxes` are the rasters when the screenshot was taken.
 */
async function expectBlendedPicture(
    page: Page,
    png: Buffer,
    boxes: Box[],
    when: string,
) {
    const shares: number[] = [];
    for (let layer = 0; layer < 3; layer++)
        shares.push(
            await differingShare(
                page,
                { png, box: boxes[3] },
                { png, box: boxes[layer] },
            ),
        );
    test.info().annotations.push({
        type: 'blending-against-layers',
        description: `${when}: ${shares.join(', ')}`,
    });
    expect(
        shares.map((share) => share >= BLENDED_SHARE),
        `${when}, the share of the blending panel that differs from the panel of each layer: ${shares.join(', ')}`,
    ).toEqual([true, true, true]);
    const blend = await blendAgainstLayers(page, png, boxes);
    test.info().annotations.push({
        type: 'blending-formula',
        description: `${when}: ${JSON.stringify(blend)}`,
    });
    expect(
        {
            colors: blend.colors >= BLENDED_COLORS,
            layerColors: blend.layerColors.map((n) => n >= LAYER_COLORS),
            wrong: blend.wrong,
        },
        `${when}, the blending panel against the sum of the layers: ${JSON.stringify(blend)}`,
    ).toEqual({ colors: true, layerColors: [true, true, true], wrong: 0 });
}

/**
 * The least number of colors that the image area of the blending panel must show. The passing runs
 * show 161. An empty or single-color panel shows 1.
 */
const BLENDED_COLORS = 20;
/**
 * The least number of colors that the image area of each layer panel must show, so that the sum
 * is not taken over empty panels. The passing runs show 236, 236 and 10: tab10 has ten colors.
 */
const LAYER_COLORS = 5;
/**
 * The largest difference in a color channel between the blending panel and the sum of the
 * layers. Layer 2 adds half of its value, so a sum can end in .5, which the canvas may round either
 * way. The passing runs differ by 0.
 */
const BLEND_TOLERANCE = 1;

/**
 * Compares the image area of the blending panel, the middle half of its raster, with the blend of
 * the same places of the three layer panels in the screenshot `png`. The frontend draws a blend
 * with the canvas `lighter` composition, each layer at its alpha: [1, 0.5, 1] here. Inside the
 * images, which are matched and opaque, each channel is then min(255, round(layer 1 + 0.5 × layer
 * 2 + layer 3)). Returns the number of pixels compared, how many differ by more than
 * `BLEND_TOLERANCE`, the largest difference, and how many colors each panel shows there.
 */
async function blendAgainstLayers(page: Page, png: Buffer, boxes: Box[]) {
    const size = boxes.map((box) => [
        Math.round(box.width),
        Math.round(box.height),
    ]);
    expect(
        size.every(([w, h]) => w === size[3][0] && h === size[3][1]),
        `the four rasters have the same size: ${JSON.stringify(size)}`,
    ).toBe(true);
    const blank = await page.context().newPage();
    try {
        return await blank.evaluate(
            async ({ png, boxes, alpha, tolerance }) => {
                const bytes = Uint8Array.from(atob(png), (c) =>
                    c.charCodeAt(0),
                );
                const bitmap = await createImageBitmap(
                    new Blob([bytes], { type: 'image/png' }),
                );
                const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
                const context = canvas.getContext('2d')!;
                context.drawImage(bitmap, 0, 0);
                const width = Math.round(boxes[3].width / 2);
                const height = Math.round(boxes[3].height / 2);
                // Each panel is read at the same place as the blending panel, moved by the whole
                // pixels between the panels, so that no panel is a pixel off from the others.
                const x = Math.round(boxes[3].x + boxes[3].width / 4);
                const y = Math.round(boxes[3].y + boxes[3].height / 4);
                const areas = boxes.map(
                    (box) =>
                        context.getImageData(
                            x + Math.round(box.x - boxes[3].x),
                            y + Math.round(box.y - boxes[3].y),
                            width,
                            height,
                        ).data,
                );
                const colors = areas.map((data) => {
                    const seen = new Set<number>();
                    for (let i = 0; i < data.length; i += 4)
                        seen.add(
                            (data[i] << 16) | (data[i + 1] << 8) | data[i + 2],
                        );
                    return seen.size;
                });
                let wrong = 0;
                let largest = 0;
                for (let i = 0; i < areas[3].length; i += 4) {
                    let isWrong = false;
                    for (let c = 0; c < 3; c++) {
                        const sum = Math.min(
                            255,
                            Math.round(
                                alpha[0] * areas[0][i + c] +
                                    alpha[1] * areas[1][i + c] +
                                    alpha[2] * areas[2][i + c],
                            ),
                        );
                        const error = Math.abs(areas[3][i + c] - sum);
                        largest = Math.max(largest, error);
                        if (error > tolerance) isWrong = true;
                    }
                    if (isWrong) wrong++;
                }
                return {
                    pixels: width * height,
                    wrong,
                    largest,
                    colors: colors[3],
                    layerColors: colors.slice(0, 3),
                };
            },
            {
                png: png.toString('base64'),
                boxes,
                alpha: [1, 0.5, 1],
                tolerance: BLEND_TOLERANCE,
            },
        );
    } finally {
        await blank.close();
    }
}

/**
 * The fields of a saved W6a workspace that the test checks. Each workspace image ID is read back
 * to its file and HDU, in the file itself. A file source without an HDU opens at the first image
 * HDU, which the app shows as an empty HDU.
 */
function summarizeBlending(workspace: any) {
    const files = new Map<number, any>(
        (workspace?.files ?? []).map((file: any) => [file.id, file]),
    );
    const image = (id: number) => {
        const file = files.get(id);
        return file && `${file.source.filename}:${file.source.hdu ?? ''}`;
    };
    const blends = workspace?.colorBlendingImages ?? [];
    const blend = blends.length === 1 ? blends[0] : undefined;
    return {
        version: workspace?.workspaceVersion,
        blendIndex: blend?.imageListIndex ?? `${blends.length} blendings`,
        selectedColorBlending: workspace?.selectedColorBlending,
        spatial: image(workspace?.references?.spatial),
        selectedFile: image(workspace?.selectedFile),
        layers: blend?.selectedFrameId?.map(image),
        alpha: blend?.alpha,
        colorMaps: [
            workspace?.references?.spatial,
            ...(blend?.selectedFrameId ?? []),
        ].map((id: number) => files.get(id)?.renderConfig?.colorMap),
        // The place of each image in the Image List, by its file.
        listPlaces: Object.fromEntries(
            [...files.values()].map((file: any) => [
                file.source.filename,
                file.imageListIndex,
            ]),
        ),
    };
}

/**
 * Checks that the Statistics widget reads the whole image `layer` while the blending stays in
 * front, and that its image list holds `choice`: Active, or the file ID of the image chosen in it.
 * The source, the choice and the NumPixels, Mean, Min and Max with their units are read in the same
 * sample, and must all be right in it.
 */
async function expectStatistics(
    page: Page,
    widget: Locator,
    layer: (typeof M16)[number],
    choice: number,
) {
    const cell = (row: string) =>
        widget
            .getByTestId('statistics-table')
            .locator('tbody tr')
            .filter({ has: page.getByRole('cell', { name: row, exact: true }) })
            .locator('td')
            .nth(1);
    // A value such as "2.451211669922e-1 MJy/sr". A value within `tolerance` reads as the expected
    // one, so that a failure prints the value that the widget shows.
    const read = async (
        row: string,
        value: number,
        tolerance = STATISTIC_TOLERANCE,
    ) => {
        const text = (await cell(row).count())
            ? await cell(row).innerText()
            : '';
        const [number, ...unit] = text.trim().split(/\s+/);
        const shown = Number(number);
        return {
            value: Math.abs(shown - value) <= tolerance ? value : shown,
            unit: unit.join(' '),
        };
    };
    const sample = async () => ({
        source: await readApp(page, readStatistics),
        listed: await widget.getByTestId('image-dropdown').inputValue(),
        // A count of pixels must be exact.
        NumPixels: await read('NumPixels', layer.numPixels, 0),
        Mean: await read('Mean', layer.mean),
        Min: await read('Min', layer.min),
        Max: await read('Max', layer.max),
    });
    await expect
        .poll(sample, { message: `the Statistics of ${layer.file}` })
        .toEqual({
            source: {
                front: COLOR_BLENDING,
                imageChoice: choice,
                image: layer.file,
                // RegionId.IMAGE: the whole image.
                region: -1,
            },
            listed: String(choice),
            NumPixels: { value: layer.numPixels, unit: 'pixel(s)' },
            Mean: { value: layer.mean, unit: 'MJy/sr' },
            Min: { value: layer.min, unit: 'MJy/sr' },
            Max: { value: layer.max, unit: 'MJy/sr' },
        });
}

test.beforeAll(async ({ cartaBackend }) => {
    await expectBackendStoresUserData(cartaBackend.url);
});

test.describe('Workspace saved to the backend', () => {
    test.beforeEach(async ({ page }) => {
        await new PreferenceStore().install(page);
        await newSession(page);
    });

    test.afterEach(async ({ cartaBackend }, info) => {
        // Delete the workspaces of the test also when it failed, and keep its own failure.
        const failures = await saved.deleteAll(cartaBackend);
        if (failures.length)
            await info.attach('cleanup-failures', {
                body: failures.join('\n'),
                contentType: 'text/plain',
            });
        expect(failures, 'the workspaces of the test are deleted').toEqual([]);
    });

    test('Restores contours, a vector overlay, a region and an appended HDU matched in XY after a reload over another image', async ({
        page,
        cartaBackend,
    }, info) => {
        // The comparison of the screens alone can take 15 s.
        test.setTimeout(60_000);
        await load(page, 'hdu-coverage.fits');
        await drawRectangle(page);
        await appendHdu(page, 'hdu-coverage.fits', '1: coverage');
        const imageList = page.locator('.layer-list-widget').first();
        await imageList.getByTestId('image-list-0-matching-xy').click();
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.frames[0].secondarySpatialImages
                            .length,
                ),
            )
            .toBe(1);
        await applyContours(page, '10', '5');
        await applyVectorOverlay(page, '16.5');
        const frames = () =>
            page.evaluate(() => {
                const frames = (window as any).app.frames;
                return frames.map((frame: any) => ({
                    file: frame.filename,
                    hdu: frame.frameInfo.hdu,
                    regions: frame.regionSet.regions.filter(
                        (region: any) => region.regionId > 0,
                    ).length,
                    contours: frame.contourConfig.levels,
                    contourThickness: frame.contourConfig.thickness,
                    vectorThreshold: frame.vectorOverlayConfig.threshold,
                    // File IDs change in a restore, so compare the place in the image list.
                    spatialReference: frames.indexOf(frame.spatialReference),
                }));
            });
        const expected = await frames();
        expect(expected.map(({ hdu }: any) => hdu)).toEqual(['0', '1']);
        const before = await settledScreen(page);

        const name = newName();
        await saveWorkspace(page, name);
        await expect(workspaceDialog(page)).toBeHidden();
        expect(storedNames(cartaBackend.home)).toContain(name);

        // Start again, and open another image first, so that the restore replaces a session
        // that is not the saved one.
        await newSession(page);
        await load(page, 'cube.fits');
        expect(await openWorkspace(page, name)).toBe(0);
        await expect.poll(frames).toEqual(expected);
        // The X and Y profilers can show every top axis label after the open, and every other label before
        // the save. Which labels they show depends on the size that the plot had before, not on the workspace.
        await expectSameScreen(page, info, before, { maxDiffRatio: 0.0015 });
    });

    test('W6a | RGB blending restored in front, and Statistics reads the base image, then the second layer', async ({
        page,
        cartaBackend,
    }, info) => {
        test.setTimeout(150_000);
        const recorder = new FlowRecorder(page, info, 'restore');
        const browser = page.getByTestId('file-browser-dialog');
        const filter = browser.getByRole('textbox', {
            name: 'Filter by filename with fuzzy',
        });
        await filter.fill('m16_f');
        await filter.press('Enter');
        await browser.getByText(M16[0].file, { exact: true }).click();
        for (const { file } of M16.slice(1))
            await browser
                .getByText(file, { exact: true })
                .click({ modifiers: ['ControlOrMeta'] });
        await browser
            .getByRole('button', { name: 'Load with RGB blending' })
            .click();
        await expect(browser).toBeHidden();
        const config = page.locator('.color-blending-config');
        await expect(config).toBeVisible();
        await chooseColormap(
            page,
            config.getByTestId('colormap-dropdown').nth(2),
            'tab10',
        );
        const alpha = config.locator('.alpha-input input').nth(1);
        await alpha.fill('0.5');
        await alpha.press('Enter');
        // Leave the input, so that its focus ring and its tooltip are not in the screenshot.
        await alpha.blur();
        await expect(page.locator('.bp6-tooltip')).toHaveCount(0);
        await expect
            .poll(() => readApp(page, readBlending))
            .toMatchObject({ alpha: [1, 0.5, 1] });
        const expected = await readApp(page, readBlending);
        // An empty HDU: the files are opened at their first image HDU, as the file browser does.
        const images = M16.map(({ file }) => `${file}:`);
        expect(expected).toMatchObject({
            front: { type: COLOR_BLENDING, name: 'Color Blending 1' },
            blendings: 1,
            base: images[0],
            activeFrame: images[0],
            frames: images,
            imageList: [...M16.map(({ file }) => file), 'Color Blending 1'],
        });
        expect(expected.layers.map((layer: any) => layer.image)).toEqual(
            images,
        );
        // Red and Green are the colormaps that a blending gives its first two layers. tab10 is the
        // one chosen for layer 3.
        expect(expected.layers.map((layer: any) => layer.colorMap)).toEqual(
            BLENDING_COLORMAPS,
        );
        const crops = () => [
            { name: 'viewer', locator: page.getByTestId('viewer-div') },
            { name: 'blending', locator: panel(page, 3) },
            { name: 'layers', locator: config },
        ];
        // Wait until the tiles are drawn, as after the open, and only read the app.
        await waitForTiles(page);
        const boxesBefore = await rasterBoxes(page);
        await recorder.stage('before-save', expected, crops());
        const shotBefore = readFileSync(
            info.outputPath('before-save-viewport.png'),
        );
        await expectBlendedPicture(
            page,
            shotBefore,
            boxesBefore,
            'before the save',
        );
        const before = await settledScreen(page);

        const name = saved.newName();
        const { workspace, put } = await saveToBackend(
            page,
            name,
            cartaBackend.home,
        );
        const onDisk = summarizeBlending(workspace);
        await recorder.stage('saved', { put, onDisk });
        expect(onDisk).toEqual({
            version: 100,
            blendIndex: 3,
            selectedColorBlending: 3,
            spatial: images[0],
            selectedFile: images[0],
            layers: images.slice(1),
            alpha: [1, 0.5, 1],
            colorMaps: BLENDING_COLORMAPS,
            listPlaces: Object.fromEntries(M16.map(({ file }, i) => [file, i])),
        });

        // Start again, and open another image first, so that the restore replaces a session that
        // is not the saved one.
        await newSession(page);
        await load(page, 'cube.fits');
        expect(await readApp(page, readBlending)).toMatchObject({
            front: { type: 0, name: 'cube.fits' },
            blendings: 0,
            frames: ['cube.fits:0'],
        });
        const { atEnd, requests } = await openFromBackend(
            page,
            name,
            cartaBackend.home,
            readBlending,
            { summarize: summarizeBlending, saved: onDisk },
        );
        await recorder.stage('restore-end', { atEnd, requests });
        // The restore ends with the blending in front, made of the saved images, and without the
        // image that was open before.
        expect(atEnd).toEqual(expected);
        // Wait for the tiles, and only read the app.
        await expect.poll(() => readApp(page, readBlending)).toEqual(expected);
        await waitForTiles(page);
        const boxesFirst = await rasterBoxes(page);
        await recorder.stage(
            'first-observation',
            await readApp(page, readBlending),
            crops(),
        );
        // Check the picture of the first observation, before anything moves the mouse or the
        // cursor: the blending panel shows the blend, and the same blend as before the save.
        const shotFirst = readFileSync(
            info.outputPath('first-observation-viewport.png'),
        );
        await expectBlendedPicture(
            page,
            shotFirst,
            boxesFirst,
            'after the open',
        );
        const sameBlend = await differingShare(
            page,
            { png: shotBefore, box: boxesBefore[3] },
            { png: shotFirst, box: boxesFirst[3] },
        );
        info.annotations.push({
            type: 'blending-panel-difference',
            description: `before the save and after the open: ${sameBlend}`,
        });
        expect(
            sameBlend,
            'the share of the blending panel that changed between the save and the open',
        ).toBeLessThanOrEqual(SAME_PICTURE_SHARE);
        // The X and Y profilers can show every top axis label after the open, and every other label before
        // the save. Which labels they show depends on the size that the plot had before, not on the workspace.
        await expectSameScreen(page, info, before, { maxDiffRatio: 0.0015 });

        // First action: the Statistics widget. With the image Active and no region, it reads the
        // whole base image, while the blending stays in front.
        await new PlaywrightDevPage(page).selectMenuItem(
            'Widgets',
            'Statistics Widget',
        );
        const widget = page.getByTestId('stats-0-content');
        const imageChoice = widget.getByTestId('image-dropdown');
        await expectStatistics(page, widget, M16[0], ACTIVE_IMAGE);
        await recorder.stage(
            'statistics-active',
            await readApp(page, readStatistics),
            [{ name: 'statistics', locator: widget }],
        );
        // The runtime file ID of the second layer, found by its file and HDU.
        const second = await page.evaluate(
            (file) =>
                (window as any).app.frames.find(
                    (frame: any) =>
                        frame.filename === file && frame.frameInfo.hdu === '',
                )?.frameInfo.fileId,
            M16[1].file,
        );
        expect(second, `the file ID of ${M16[1].file}`).toEqual(
            expect.any(Number),
        );
        await imageChoice.selectOption({ label: `1: ${M16[1].file}` });
        await expectStatistics(page, widget, M16[1], second);
        await recorder.stage(
            'statistics-second-layer',
            await readApp(page, readStatistics),
            [{ name: 'statistics', locator: widget }],
        );
        await imageChoice.selectOption(String(ACTIVE_IMAGE));
        await expectStatistics(page, widget, M16[0], ACTIVE_IMAGE);
        await recorder.stage(
            'statistics-active-again',
            await readApp(page, readStatistics),
            [{ name: 'statistics', locator: widget }],
        );
        expect(await readApp(page, readBlending)).toEqual(expected);
    });

    test('Asks before replacing a workspace of the same name, and deletes it from the dialog', async ({
        page,
        cartaBackend,
    }) => {
        await load(page, 'cube.fits');
        const name = newName();
        await saveWorkspace(page, name);
        await expect(workspaceDialog(page)).toBeHidden();
        const colorMap = async () =>
            stored(cartaBackend.home, name)?.files?.[0]?.renderConfig?.colorMap;
        const first = await colorMap();
        expect(first).toBeTruthy();

        const renderConfig = page.locator('.render-config-container').first();
        await chooseColormap(
            page,
            renderConfig.getByTestId('colormap-dropdown'),
            'viridis',
        );
        const alert = page.getByRole('alertdialog');

        // Cancel keeps the saved workspace.
        await saveWorkspace(page, name);
        await expect(alert).toContainText(
            `A workspace named "${name}" already exists. Saving replaces it.`,
        );
        await alert
            .getByRole('button', { name: 'Cancel', exact: true })
            .click();
        await expect(alert).toBeHidden();
        expect(await colorMap()).toBe(first);

        // OK replaces it.
        await workspaceSaveButton(workspaceDialog(page)).click();
        await alert.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(workspaceDialog(page)).toBeHidden();
        await expect.poll(colorMap).toBe('viridis');

        // Delete it from the Open Workspace dialog.
        await new PlaywrightDevPage(page).selectMenuItem(
            'File',
            'Open Workspace',
        );
        const dialog = workspaceDialog(page);
        await dialog
            .locator('.filename-cell')
            .getByText(name, { exact: true })
            .click();
        await dialog
            .getByRole('button', { name: 'Delete', exact: true })
            .click();
        await alert.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(
            dialog.locator('.filename-cell').getByText(name, { exact: true }),
        ).toBeHidden();
        await expect
            .poll(() => storedNames(cartaBackend.home))
            .not.toContain(name);
        saved.names.delete(name);
    });

    test('Replaces a workspace whose name differs only in case after a question that names it, on a disk that takes both for the same', async ({
        page,
        cartaBackend,
    }) => {
        await load(page, 'cube.fits');
        const name = newName();
        await saveWorkspace(page, name);
        await expect(workspaceDialog(page)).toBeHidden();
        const folder = workspaceFolder(cartaBackend.home);
        test.skip(
            !existsSync(path.join(folder, `${name.toUpperCase()}.json`)),
            'This disk takes both for different names.',
        );

        const other = name.toUpperCase();
        saved.names.add(other);
        await saveWorkspace(page, other);
        const alert = page.getByRole('alertdialog');
        await expect(alert).toContainText(name);
        await expect(alert).toContainText('Saving replaces it.');
        await alert.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(workspaceDialog(page)).toBeHidden();
        await expect
            .poll(() => storedNames(cartaBackend.home))
            .toContain(other);
        expect(storedNames(cartaBackend.home)).not.toContain(name);
        // Both are the same file now.
        saved.names.delete(name);
    });

    test('Restores the colors, texts and beam set in Image View Settings, and draws each element in its color', async ({
        page,
    }, info) => {
        // The settings take many steps in the dialog.
        test.setTimeout(120_000);
        await load(page, 'HD163296_13CO_2-1_subimage.fits');
        const colors: Record<string, number[]> = {};
        let panel = await settingsTab(page, 'Title');
        await turnOn(panel, /^Visible$/);
        await turnOn(panel, /^Custom text$/);
        await field(panel, /^Text \(Current image only\)$/)
            .getByRole('textbox')
            .fill('Restored title');
        await turnOn(panel, /^Custom color$/);
        colors.title = await chooseSwatch(panel, /^Color$/, 3);
        panel = await settingsTab(page, 'Ticks');
        await turnOn(panel, /^Custom color$/);
        colors.ticks = await chooseSwatch(panel, /^Color$/, 1);
        panel = await settingsTab(page, 'Grids');
        await turnOn(panel, /^WCS grid$/);
        await turnOn(panel, /^Custom color$/);
        colors.grid = await chooseSwatch(panel, /^Color$/, 2);
        panel = await settingsTab(page, 'Border');
        await turnOn(panel, /^Custom color$/);
        colors.border = await chooseSwatch(panel, /^Color$/, 4);
        panel = await settingsTab(page, 'Numbers');
        await turnOn(panel, /^Custom color$/);
        colors.numbers = await chooseSwatch(panel, /^Color$/, 5);
        panel = await settingsTab(page, 'Labels');
        await turnOn(panel, /^Custom text$/);
        await field(panel, /^Label text \(X\)$/)
            .getByRole('textbox')
            .fill('ABCDE');
        await field(panel, /^Label text \(Y\)$/)
            .getByRole('textbox')
            .fill('XYZ');
        await turnOn(panel, /^Custom color$/);
        colors.labels = await chooseSwatch(panel, /^Color$/, 6);
        panel = await settingsTab(page, 'Colorbar');
        await turnOn(panel, /^Label$/);
        await turnOn(panel, /^Label custom text$/);
        await field(panel, /^Label text$/)
            .getByRole('textbox')
            .fill('Velocity');
        await turnOn(panel, /^Numbers custom color$/);
        colors.colorbarNumbers = await chooseSwatch(
            panel,
            /^Numbers color$/,
            9,
        );
        panel = await settingsTab(page, 'Beam');
        colors.beam = await chooseSwatch(panel, /^Color$/, 13);
        await field(panel, /^Type$/)
            .locator('select')
            .selectOption('solid');
        const width = field(panel, /^Width\s*\(px\)$/).locator('input');
        await width.fill('3');
        await width.press('Enter');
        await new PlaywrightDevPage(page).closeWidget(
            'image-view-floating-settings',
        );
        await expect(page.locator('.image-view-settings')).toBeHidden();

        // Count the pixels of each color on the canvas that draws it. The swatches differ, so each
        // count belongs to one element.
        const canvases: Record<string, string> = {
            title: '#overlay-canvas',
            ticks: '#overlay-canvas',
            grid: '#overlay-canvas',
            border: '#overlay-canvas',
            numbers: '#overlay-canvas',
            labels: '#overlay-canvas',
            colorbarNumbers: '.colorbar-stage canvas',
            beam: '.beam-profile-stage canvas',
        };
        const counts = async () => {
            const result: Record<string, number> = {};
            for (const [name, selector] of Object.entries(canvases))
                result[name] = await canvasRgbCount(
                    page,
                    selector,
                    colors[name],
                    3,
                );
            return result;
        };
        const settings = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                const frame = app.activeFrame;
                const beam = frame.overlayBeamSettings;
                return {
                    look: app.overlaySettings.toConfig(true),
                    texts: app.overlaySettings.toTextConfig(),
                    title: frame.titleCustomText,
                    colorbarLabel: frame.colorbarLabelCustomText,
                    beam: {
                        color: beam.color,
                        type: beam.type,
                        width: beam.width,
                    },
                };
            });
        const expected = await settings();
        expect(expected.beam).toMatchObject({ type: 'solid', width: 3 });
        const drawn = await counts();
        info.annotations.push({
            type: 'color-pixels',
            description: JSON.stringify(drawn),
        });
        for (const [name, count] of Object.entries(drawn))
            expect(count, `pixels of the ${name} color`).toBeGreaterThan(0);
        const before = await settledScreen(page);

        const name = newName();
        await saveWorkspace(page, name);
        await expect(workspaceDialog(page)).toBeHidden();

        await newSession(page);
        await load(page, 'cube.fits');
        expect(await openWorkspace(page, name)).toBe(0);
        await expect.poll(settings).toEqual(expected);
        await expect.poll(counts).toEqual(drawn);
        // The X and Y profilers can show every top axis label after the open, and every other label before
        // the save. Which labels they show depends on the size that the plot had before, not on the workspace.
        await expectSameScreen(page, info, before, { maxDiffRatio: 0.0015 });
    });
});
