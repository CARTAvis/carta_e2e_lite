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

const turnOn = (panel: Locator, label: RegExp) =>
    field(panel, label).getByRole('checkbox').setChecked(true, { force: true });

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

/**
 * Checks that the Statistics widget reads the whole image `layer` while the blending stays in
 * front: first its source, then the NumPixels, Mean, Min and Max that it shows, with their units.
 */
async function expectStatistics(
    page: Page,
    widget: Locator,
    layer: (typeof M16)[number],
) {
    await expect
        .poll(() => readApp(page, readStatistics))
        .toMatchObject({
            front: COLOR_BLENDING,
            image: layer.file,
            // RegionId.IMAGE: the whole image.
            region: -1,
        });
    const cell = (row: string) =>
        widget
            .getByTestId('statistics-table')
            .locator('tbody tr')
            .filter({ has: page.getByRole('cell', { name: row, exact: true }) })
            .locator('td')
            .nth(1);
    // A value such as "2.451211669922e-1 MJy/sr".
    const read = async (row: string) => {
        const [number, ...unit] = (await cell(row).innerText())
            .trim()
            .split(/\s+/);
        return { value: Number(number), unit: unit.join(' ') };
    };
    await expect
        .poll(() => read('NumPixels'))
        .toEqual({ value: layer.numPixels, unit: 'pixel(s)' });
    for (const [row, value] of [
        ['Mean', layer.mean],
        ['Min', layer.min],
        ['Max', layer.max],
    ] as const)
        await expect
            .poll(
                async () => {
                    // A value within the tolerance reads as the expected one, so that a failure
                    // prints the value that the widget shows.
                    const shown = await read(row);
                    return {
                        value:
                            Math.abs(shown.value - value) <= STATISTIC_TOLERANCE
                                ? value
                                : shown.value,
                        unit: shown.unit,
                    };
                },
                { message: `${row} of ${layer.file}` },
            )
            .toEqual({ value, unit: 'MJy/sr' });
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
        expect(expected.layers[2].colorMap).toBe('tab10');
        const crops = () => [
            { name: 'viewer', locator: page.getByTestId('viewer-div') },
            { name: 'layers', locator: config },
        ];
        await recorder.stage('before-save', expected, crops());
        const before = await settledScreen(page);

        const name = saved.newName();
        const { workspace, put } = await saveToBackend(
            page,
            name,
            cartaBackend.home,
        );
        // The image of each workspace image ID, read from the file, not from the app.
        const files = new Map<number, any>(
            workspace.files.map((file: any) => [file.id, file]),
        );
        // A file source without an HDU opens at the first image HDU, as the app shows with an empty HDU.
        const image = (id: number) => {
            const file = files.get(id);
            return file && `${file.source.filename}:${file.source.hdu ?? ''}`;
        };
        expect(workspace.colorBlendingImages).toHaveLength(1);
        const blend = workspace.colorBlendingImages[0];
        const onDisk = {
            blendIndex: blend.imageListIndex,
            selectedColorBlending: workspace.selectedColorBlending,
            spatial: image(workspace.references.spatial),
            selectedFile: image(workspace.selectedFile),
            layers: blend.selectedFrameId.map(image),
            alpha: blend.alpha,
            colorMaps: [
                workspace.references.spatial,
                ...blend.selectedFrameId,
            ].map((id: number) => files.get(id)?.renderConfig?.colorMap),
            // The place of each image in the Image List, by its file.
            listPlaces: Object.fromEntries(
                workspace.files.map((file: any) => [
                    file.source.filename,
                    file.imageListIndex,
                ]),
            ),
        };
        await recorder.stage('saved', { put, onDisk });
        expect(onDisk).toEqual({
            blendIndex: 3,
            selectedColorBlending: 3,
            spatial: images[0],
            selectedFile: images[0],
            layers: images.slice(1),
            alpha: [1, 0.5, 1],
            colorMaps: expected.layers.map((layer: any) => layer.colorMap),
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
        );
        await recorder.stage('restore-end', { atEnd, requests });
        // The restore ends with the blending in front, made of the saved images, and without the
        // image that was open before.
        expect(atEnd).toEqual(expected);
        // Wait for the tiles, and only read the app.
        await expect.poll(() => readApp(page, readBlending)).toEqual(expected);
        await waitForTiles(page);
        await recorder.stage(
            'first-observation',
            await readApp(page, readBlending),
            crops(),
        );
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
        await expect(imageChoice).toHaveValue('-1');
        await expectStatistics(page, widget, M16[0]);
        await recorder.stage(
            'statistics-active',
            await readApp(page, readStatistics),
            [{ name: 'statistics', locator: widget }],
        );
        await imageChoice.selectOption({ label: `1: ${M16[1].file}` });
        await expectStatistics(page, widget, M16[1]);
        await recorder.stage(
            'statistics-second-layer',
            await readApp(page, readStatistics),
            [{ name: 'statistics', locator: widget }],
        );
        await imageChoice.selectOption('-1');
        await expectStatistics(page, widget, M16[0]);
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
