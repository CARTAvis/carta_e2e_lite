import { expect, test, type Page, type TestInfo } from '../fixtures';
import {
    generate,
    control as momentControl,
    getFrames,
    load,
    open as openMoments,
    pixel,
    PlaywrightDevPage,
    previewButton,
    previewWidget,
    pvCutDropdown,
    waitForTiles,
} from '../utilities';
import {
    expectBackendStoresUserData,
    newSession,
    openWorkspace,
    workspaceWarnings,
} from './helpers/workspace';
import {
    rewriteStored,
    SavedNames,
    saveToBackend,
} from './helpers/workspaceBackend';

// W7e: the channel and the Stokes that an image generation used, after a save and a restore.
// A moment, PV or fitting request names the channel and the Stokes that it uses, and the workspace
// saves them with the request. So a restore makes the image again from the same plane, also when the
// source image shows another one. The fixture names each plane by the amplitude of its Gaussian (see
// test_data/create-generation-planes.mjs).

/** The fixture, as test_data/create-generation-planes.mjs writes it. */
const generationPlanes = {
    file: 'generation-planes.fits',
    channels: 3,
    stokes: ['I', 'Q', 'U'],
    /** The center of the Gaussian, in 0-based pixels. */
    center: { x: 15, y: 15 },
    amplitude: (stokes: number, channel: number) =>
        10 + 20 * stokes + 2 * channel,
};

const saved = new SavedNames();
const FILE = generationPlanes.file;
const { center } = generationPlanes;

test.beforeAll(async ({ cartaBackend }) => {
    await expectBackendStoresUserData(cartaBackend.url);
});

test.afterEach(async ({ cartaBackend }, info) => {
    const failures = await saved.deleteAll(cartaBackend);
    if (failures.length)
        await info.attach('cleanup-failures', { body: failures.join('\n') });
    expect(failures, 'the workspaces of the test are deleted').toEqual([]);
});

/** A plane of the cube, as the channel and the index of its Stokes (0 I, 1 Q, 2 U). */
type Plane = { channel: number; stokes: number };
const label = ({ channel, stokes }: Plane) =>
    `${generationPlanes.stokes[stokes]} channel ${channel}`;
/** The peak of the Gaussian of a plane. The background of the fixture is 0. */
const peak = ({ channel, stokes }: Plane) =>
    generationPlanes.amplitude(stokes, channel);

/** Shows a plane of the source image, and waits until the backend sends it. */
async function showPlane(page: Page, plane: Plane) {
    await page.evaluate(
        ({ file, channel, stokes }) => {
            const app = (window as any).app;
            const frame = app.frames.find((f: any) => f.filename === file);
            app.updateActiveImageByFrame(frame);
            frame.setChannels(channel, stokes, true);
        },
        { file: FILE, ...plane },
    );
    await expect
        .poll(() =>
            page.evaluate((file) => {
                const frame = (window as any).app.frames.find(
                    (f: any) => f.filename === file,
                );
                return {
                    channel: frame.shown?.channel,
                    stokes: frame.requiredStokes,
                };
            }, FILE),
        )
        .toEqual(plane);
    await waitForTiles(page);
}

/** The channel and the Stokes that the source image shows. */
const planeShown = (page: Page) =>
    page.evaluate((file) => {
        const frame = (window as any).app.frames.find(
            (f: any) => f.filename === file,
        );
        return { channel: frame.shown?.channel, stokes: frame.requiredStokes };
    }, FILE);

/** The value of an image at a pixel, read from the cursor of the image. */
async function valueAt(page: Page, filename: string, x: number, y: number) {
    await page.evaluate((filename) => {
        const app = (window as any).app;
        app.updateActiveImageByFrame(
            app.frames.find((f: any) => f.filename === filename),
        );
    }, filename);
    await expect
        .poll(() =>
            page.evaluate(() => (window as any).app.activeFrame.filename),
        )
        .toBe(filename);
    return pixel(page, x, y, true) as Promise<number>;
}

/** Waits until a new image is open, and returns its name. */
async function newImage(page: Page, before: string[], pattern: RegExp) {
    await expect
        .poll(
            async () =>
                (await getFrames(page)).filter(
                    (f) =>
                        !before.includes(f.filename) &&
                        pattern.test(f.filename),
                ).length,
            { timeout: 30_000 },
        )
        .toBe(1);
    return (await getFrames(page)).find(
        (f) => !before.includes(f.filename) && pattern.test(f.filename),
    )!.filename;
}

type Generation = {
    kind: string;
    /** Makes the image from the plane that the source image shows. Returns the name of the image. */
    make: (page: Page) => Promise<string>;
    /** The pixel of the image whose value names the plane it was made from. */
    at: { x: number; y: number };
    /** The value at that pixel, for an image made from a plane. */
    expected: (plane: Plane) => number;
    /** The plane the image is made from, and the plane the source shows when the workspace is saved. */
    from: Plane;
    switchTo: Plane;
};

async function fit(page: Page) {
    const carta = new PlaywrightDevPage(page);
    const dialog = page.locator('.fitting-dialog');
    if (!(await dialog.isVisible()))
        await carta.selectMenuItem('View', 'Image Fitting');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('checkbox', { name: 'Auto' })).toBeChecked();
    const model = dialog.getByRole('checkbox', { name: 'Model' });
    if (!(await model.isChecked())) await model.check({ force: true });
    const residual = dialog.getByRole('checkbox', { name: 'Residual' });
    if (await residual.isChecked()) await residual.uncheck({ force: true });
    const before = (await getFrames(page)).map((f) => f.filename);
    await expect(page.getByTestId('image-fitting-fit-button')).toBeEnabled();
    await page.getByTestId('image-fitting-fit-button').click();
    const name = await newImage(page, before, /model/i);
    // The fit holds the background at 0, as the fixture does.
    await expect(page.getByTestId('image-fitting-result-tab')).toContainText(
        'Background      = 0 (Jy/pixel) (fixed)',
    );
    await carta.closeDialog('fitting-dialog');
    return name;
}

async function moment(page: Page) {
    const before = (await getFrames(page)).map((f) => f.filename);
    await generate(page, ['8'], FILE);
    return newImage(page, before, /\.moment\.maximum$/);
}

/** A horizontal cut through the Gaussian, 10 pixels on each side of it. */
const CUT = {
    start: { x: center.x - 10, y: center.y },
    end: { x: center.x + 10, y: center.y },
};

async function pv(page: Page) {
    const before = (await getFrames(page)).map((f) => f.filename);
    await page.evaluate(
        async ({ file, cut }) => {
            const app = (window as any).app;
            const frame = app.frames.find((f: any) => f.filename === file);
            const region = await frame.regionSet.addRegionAsync(
                1,
                [cut.start, cut.end],
                0,
                'W7e cut',
            );
            await app.requestPV(
                {
                    fileId: frame.frameInfo.fileId,
                    regionId: region.regionId,
                    width: 1,
                    reverse: false,
                    keep: false,
                },
                frame,
                false,
            );
        },
        { file: FILE, cut: CUT },
    );
    return newImage(page, before, /pv/i);
}

const GENERATIONS: Generation[] = [
    {
        kind: 'An image fitting',
        make: fit,
        at: center,
        // The model holds the fitted Gaussian. The fit is of one plane, so the peak of the model
        // is the amplitude of that plane.
        expected: peak,
        from: { channel: 2, stokes: 0 },
        switchTo: { channel: 1, stokes: 0 },
    },
    {
        kind: 'An image fitting',
        make: fit,
        at: center,
        expected: peak,
        from: { channel: 0, stokes: 1 },
        switchTo: { channel: 0, stokes: 2 },
    },
    {
        kind: 'A maximum moment of all channels',
        make: moment,
        at: center,
        // The maximum over the channels is in the last channel, the one with the largest amplitude.
        expected: ({ stokes }) => peak({ channel: 2, stokes }),
        from: { channel: 0, stokes: 1 },
        switchTo: { channel: 0, stokes: 2 },
    },
    {
        kind: 'A PV image of all channels',
        make: pv,
        // The PV image has the offset along the cut as x, and the channel as y.
        at: { x: 10, y: 2 },
        expected: ({ stokes }) => peak({ channel: 2, stokes }),
        from: { channel: 0, stokes: 1 },
        switchTo: { channel: 0, stokes: 2 },
    },
];

/** Names the plane that a value comes from, to show what a restore used. */
function planeOf(value: number, generation: Generation) {
    const planes: Plane[] = [];
    for (let stokes = 0; stokes < generationPlanes.stokes.length; stokes++)
        for (let channel = 0; channel < generationPlanes.channels; channel++)
            planes.push({ channel, stokes });
    const near = planes.filter(
        (plane) => Math.abs(generation.expected(plane) - value) < 0.5,
    );
    // A moment or a PV image of all channels names only the Stokes.
    const names = near.map((plane) =>
        near.length === generationPlanes.channels
            ? `Stokes ${generationPlanes.stokes[plane.stokes]}`
            : label(plane),
    );
    return names.length ? [...new Set(names)].join(' or ') : 'no plane';
}

async function attachJson(info: TestInfo, name: string, body: unknown) {
    await info.attach(name, {
        body: JSON.stringify(body, null, 2),
        contentType: 'application/json',
    });
}

test.describe('Workspace generated images', () => {
    test.setTimeout(180_000);

    for (const generation of GENERATIONS) {
        for (const isControl of [true, false]) {
            const what =
                generation.from.channel !== generation.switchTo.channel
                    ? 'channel'
                    : 'Stokes';
            const title = isControl
                ? `W7e | ${generation.kind} of ${label(generation.from)} is made again from the same plane, when the source still shows it (control)`
                : `W7e | ${generation.kind} of ${label(generation.from)} is made again from that ${what}, after the source shows ${label(generation.switchTo)}`;
            test(title, async ({ page, cartaBackend }, info) => {
                const name = saved.newName();
                await openMoments(page, FILE);
                await showPlane(page, generation.from);
                const image = await generation.make(page);
                const before = await valueAt(
                    page,
                    image,
                    generation.at.x,
                    generation.at.y,
                );
                const expected = generation.expected(generation.from);
                // The image is made from the plane that the source showed. The fixture gives the
                // value, so this does not depend on the code under test.
                expect(
                    before,
                    `the value of ${image} when it is made, from ${label(generation.from)}`,
                ).toBeCloseTo(expected, 0);
                if (!isControl) await showPlane(page, generation.switchTo);
                const { workspace } = await saveToBackend(
                    page,
                    name,
                    cartaBackend.home,
                );
                await attachJson(info, 'saved', {
                    sources: workspace.files.map((f: any) => ({
                        id: f.id,
                        channel: f.channel,
                        stokes: f.stokes,
                    })),
                    generatedImages: workspace.generatedImages,
                });
                // The request records the plane that the image was made from, not the plane that the
                // source shows when the workspace is saved.
                expect(
                    workspace.generatedImages.map((g: any) => g.request.plane),
                    'the plane that the saved request records',
                ).toEqual([generation.from]);

                await newSession(page);
                expect(await openWorkspace(page, name, { fresh: false })).toBe(
                    0,
                );
                const names = (await getFrames(page)).map((f) => f.filename);
                expect(names, 'the images after the restore').toContain(image);
                // The source shows the plane that it showed when the workspace was saved.
                const shown = isControl ? generation.from : generation.switchTo;
                expect(
                    await planeShown(page),
                    `the plane that ${FILE} shows after the restore`,
                ).toEqual(shown);
                const after = await valueAt(
                    page,
                    image,
                    generation.at.x,
                    generation.at.y,
                );
                await attachJson(info, 'values', {
                    image,
                    made: { value: before, plane: label(generation.from) },
                    restored: {
                        value: after,
                        plane: planeOf(after, generation),
                    },
                    expected,
                });
                expect(
                    after,
                    `the value of ${image} after the restore (${planeOf(after, generation)})`,
                ).toBeCloseTo(before, 2);
            });
        }
    }
});

// W7e: the source is the middle of three images, and it still shows the plane of the moment when
// the workspace is saved. The frontend sends the plane that an image shows to the backend only
// while the image is on the screen. In a single panel the source is not on the screen after the
// restore, so only the request itself tells the backend the plane.

const middleCases = [
    {
        multiPanel: false,
        title: 'in a single panel, where the source is not shown',
    },
    {
        multiPanel: true,
        title: 'in multiple panels, where the source is shown (control)',
    },
];

test.describe('Workspace generated images of an image between others', () => {
    test.setTimeout(180_000);

    for (const { multiPanel, title } of middleCases) {
        test(`W7e | A maximum moment of Q of the middle of three images is made again from Q, ${title}`, async ({
            page,
            cartaBackend,
        }, info) => {
            const name = saved.newName();
            const plane = { channel: 0, stokes: 1 };
            await openMoments(page, 'cube.fits');
            await load(page, FILE, true);
            await waitForTiles(page);
            await momentControl(page, 'image-dropdown').selectOption({
                label: `1: ${FILE}`,
            });
            await showPlane(page, plane);
            const moment = await (async () => {
                const before = (await getFrames(page)).map((f) => f.filename);
                await generate(page, ['8'], FILE);
                return newImage(page, before, /\.moment\.maximum$/);
            })();
            const expected = peak({ channel: 2, stokes: plane.stokes });
            const made = await valueAt(page, moment, center.x, center.y);
            expect(made, `the value of ${moment} when it is made`).toBeCloseTo(
                expected,
                0,
            );
            await load(page, 'blend-red.fits', true);
            await waitForTiles(page);
            await page.evaluate(
                (enabled) =>
                    (
                        window as any
                    ).app.imageViewConfigStore.setMultiPanelEnabled(enabled),
                multiPanel,
            );
            await waitForTiles(page);
            const { workspace } = await saveToBackend(
                page,
                name,
                cartaBackend.home,
            );
            await attachJson(info, 'saved', {
                sources: workspace.files.map((f: any) => ({
                    id: f.id,
                    name: f.source?.filename,
                    channel: f.channel,
                    stokes: f.stokes,
                })),
                generatedImages: workspace.generatedImages,
                multiPanel,
            });
            expect(
                workspace.generatedImages.map((g: any) => g.request.plane),
                'the plane that the saved request records',
            ).toEqual([plane]);

            await newSession(page);
            expect(await openWorkspace(page, name, { fresh: false })).toBe(0);
            expect(
                await page.evaluate(
                    () =>
                        (window as any).app.imageViewConfigStore
                            .isMultiPanelEnabled,
                ),
                'multiple panels after the restore',
            ).toBe(multiPanel);
            expect(
                await planeShown(page),
                `the plane that ${FILE} shows after the restore`,
            ).toEqual(plane);
            const after = await valueAt(page, moment, center.x, center.y);
            await attachJson(info, 'values', {
                moment,
                made,
                restored: after,
                expected,
            });
            expect(
                after,
                `the value of ${moment} after the restore`,
            ).toBeCloseTo(made, 2);
        });
    }
});

// W7e: the PV preview of the PV Generator. A workspace saves the request of the preview, and a restore
// asks the backend for the preview again.

/**
 * The Stokes of the plane that a value of the fixture comes from: I 10 to 14, Q 30 to 34, U 50 to 54.
 * The preview can show other channels than a PV image, so only the Stokes is compared.
 */
const stokesOf = (value: number) => Math.round((value - 12) / 20);

/** The largest finite value of the PV preview, once the whole preview is in. */
async function previewPeak(page: Page) {
    let peakValue = NaN;
    await expect
        .poll(
            async () => {
                peakValue = await page.evaluate(() => {
                    const generator = [
                        ...(
                            window as any
                        ).app.widgetsStore.pvGeneratorWidgets.values(),
                    ][0];
                    const frame = generator?.previewFrame;
                    const info = frame?.frameInfo.fileInfoExtended;
                    const data = frame?.previewPVRasterData as
                        Float32Array | undefined;
                    if (
                        !info ||
                        !data ||
                        data.length !== info.width * info.height
                    )
                        return NaN;
                    return Math.max(
                        ...Array.from(data).filter(Number.isFinite),
                    );
                });
                return Number.isFinite(peakValue);
            },
            { timeout: 30_000 },
        )
        .toBe(true);
    return peakValue;
}

test.describe('Workspace PV preview', () => {
    test.setTimeout(180_000);

    test('W7e | A PV preview of Q is made again from Q, after the source shows I', async ({
        page,
        cartaBackend,
    }, info) => {
        const name = saved.newName();
        const from = { channel: 0, stokes: 1 };
        const switchTo = { channel: 0, stokes: 0 };
        await openMoments(page, FILE);
        await showPlane(page, from);
        await page.evaluate(
            async ({ file, cut }) => {
                const app = (window as any).app;
                const frame = app.frames.find((f: any) => f.filename === file);
                await frame.regionSet.addRegionAsync(
                    1,
                    [cut.start, cut.end],
                    0,
                    'W7e cut',
                );
            },
            { file: FILE, cut: CUT },
        );
        await new PlaywrightDevPage(page).selectMenuItem(
            'Widgets',
            'PV Generator',
        );
        const cuts = await pvCutDropdown(page)
            .locator('option')
            .allInnerTexts();
        const cut = cuts.find((text) => /W7e cut|Region/.test(text));
        expect(cut, `a PV cut among ${cuts.join(', ')}`).toBeDefined();
        await pvCutDropdown(page).selectOption({ label: cut! });
        await previewButton(page).click();
        await expect(previewWidget(page)).toBeVisible({ timeout: 30_000 });
        const made = await previewPeak(page);
        expect(
            stokesOf(made),
            `the Stokes of the peak ${made} of the preview of ${label(from)}`,
        ).toBe(from.stokes);
        await showPlane(page, switchTo);
        const { workspace } = await saveToBackend(
            page,
            name,
            cartaBackend.home,
        );
        const generator: any = Object.values(workspace.plotWidgets ?? {}).find(
            (config: any) => config.type === 'pv-generator',
        );
        await attachJson(info, 'saved', {
            sources: workspace.files.map((f: any) => ({
                id: f.id,
                channel: f.channel,
                stokes: f.stokes,
            })),
            preview: generator?.preview?.request,
        });
        expect(
            generator?.preview?.request,
            'the saved preview request',
        ).toBeDefined();
        // The save succeeds with the plane in the preview request, which the schema and the backend
        // accept, and the plane is the one the preview was made from.
        expect(
            generator.preview.request.plane,
            'the plane that the saved preview request records',
        ).toEqual(from);

        await newSession(page);
        expect(await openWorkspace(page, name, { fresh: false })).toBe(0);
        expect(
            await planeShown(page),
            `the plane that ${FILE} shows after the restore`,
        ).toEqual(switchTo);
        await expect(previewWidget(page)).toBeVisible({ timeout: 30_000 });
        const after = await previewPeak(page);
        await attachJson(info, 'values', {
            made,
            restored: after,
            plane: label(from),
        });
        expect(
            stokesOf(after),
            `the Stokes of the peak ${after} of the preview after the restore`,
        ).toBe(from.stokes);
    });
});

// W7c: a moment image of the whole cube that the cube is matched to. The moment does not depend on
// any region of its own image, so the workspace can make it again (review #4).

/** The Layer List of the layout that `openMoments` arranges. */
const layerList = (page: Page) => page.locator('.layer-list-widget').last();

async function chooseInLayerList(page: Page, image: string, action: string) {
    const names = await page.evaluate(() =>
        (window as any).app.frames.map((f: any) => f.filename),
    );
    await layerList(page)
        .getByTestId(`image-list-${names.indexOf(image)}-image-name`)
        .click({ button: 'right' });
    await page.getByRole('menuitem', { name: action, exact: true }).click();
}

/** The images, and the image each one is spatially matched to. */
const matching = (page: Page) =>
    page.evaluate(() => {
        const app = (window as any).app;
        return {
            reference: app.spatialReference?.filename ?? null,
            images: app.frames.map((f: any) => ({
                filename: f.filename,
                matchedTo: f.spatialReference?.filename ?? null,
            })),
        };
    });

/** The value of the maximum moment over all channels at the center, from Stokes I. */
const MOMENT_PEAK = peak({ channel: 2, stokes: 0 });

async function makeWholeImageMoment(page: Page) {
    const moment = await (async () => {
        const before = (await getFrames(page)).map((f) => f.filename);
        await generate(page, ['8'], FILE);
        return newImage(page, before, /\.moment\.maximum$/);
    })();
    expect(
        await valueAt(page, moment, center.x, center.y),
        `the value of ${moment} at the center`,
    ).toBeCloseTo(MOMENT_PEAK, 1);
    return moment;
}

/** Saves the workspace, checks the stored request, and opens the workspace in a new session. */
async function saveAndRestore(
    page: Page,
    home: string,
    info: TestInfo,
    moment: string,
    reference: string,
) {
    const name = saved.newName();
    const before = await matching(page);
    await info.attach('before-save.png', {
        body: await page.screenshot(),
        contentType: 'image/png',
    });
    const { workspace } = await saveToBackend(page, name, home);
    const ids = Object.fromEntries(
        workspace.files.map((f: any) => [f.source?.filename, f.id]),
    );
    const generated = workspace.generatedImages ?? [];
    await attachJson(info, 'saved', {
        files: workspace.files.map((f: any) => ({
            id: f.id,
            source: f.source,
        })),
        references: workspace.references,
        generatedImages: generated,
    });
    // The workspace makes the moment again from the whole cube, and names the moment as the
    // spatial reference.
    expect(
        generated.map((g: any) => ({
            type: g.request.type,
            sourceImageId: g.request.sourceImageId,
            regionId: g.request.regionId,
            moments: g.request.moments,
            images: g.images.map((i: any) => i.name),
        })),
        'the generated images of the workspace',
    ).toEqual([
        {
            type: 'moment',
            sourceImageId: ids[FILE],
            regionId: -1,
            // CARTA.Moment.MAX_VALUE
            moments: [9],
            images: [moment],
        },
    ]);
    const momentId = generated[0].images[0].id;
    expect(workspace.references?.spatial, 'the stored spatial reference').toBe(
        reference === moment ? momentId : ids[reference],
    );

    await newSession(page);
    expect(await openWorkspace(page, name, { fresh: false })).toBe(0);
    await info.attach('after-restore.png', {
        body: await page.screenshot(),
        contentType: 'image/png',
    });
    const after = await matching(page);
    await attachJson(info, 'matching', { before, after });
    expect(after, 'the images and their matching after the restore').toEqual(
        before,
    );
    expect(
        await valueAt(page, moment, center.x, center.y),
        `the value of ${moment} at the center after the restore`,
    ).toBeCloseTo(MOMENT_PEAK, 1);
}

test.describe('Workspace moment as the spatial reference', () => {
    test.setTimeout(180_000);

    test('W7c | A whole-image moment set as the spatial reference in the Layer List is saved and made again, with the cube matched to it', async ({
        page,
        cartaBackend,
    }, info) => {
        await openMoments(page, FILE);
        const moment = await makeWholeImageMoment(page);
        await chooseInLayerList(page, moment, 'Set as spatial reference');
        // The cube is matched to the moment, so the moment is the reference of its own source.
        await expect
            .poll(() => matching(page))
            .toEqual({
                reference: moment,
                images: [
                    { filename: FILE, matchedTo: moment },
                    { filename: moment, matchedTo: null },
                ],
            });
        await saveAndRestore(page, cartaBackend.home, info, moment, moment);
    });

    test('W7c | A whole-image moment that becomes the spatial reference when the old reference closes is saved and made again, with the matching it has', async ({
        page,
        cartaBackend,
    }, info) => {
        // The old reference is the first image. The moment is moved before the cube, so it is the
        // first image after the old reference closes.
        await openMoments(page, 'cube.fits');
        await load(page, FILE, true);
        await waitForTiles(page);
        await momentControl(page, 'image-dropdown').selectOption({
            label: `1: ${FILE}`,
        });
        const moment = await makeWholeImageMoment(page);
        const rows = layerList(page).locator('.bp6-table-row-name');
        await rows.filter({ hasText: /^2$/ }).last().click();
        await rows
            .filter({ hasText: /^2$/ })
            .last()
            .dragTo(rows.filter({ hasText: /^1$/ }).last(), {
                targetPosition: { x: 10, y: 1 },
            });
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.frames.map((f: any) => f.filename),
                ),
            )
            .toEqual(['cube.fits', moment, FILE]);
        // Match the moment and the cube to the old reference, as the user does in the Layer List.
        // The tooltip of a matching button covers the button of the next row. Move the mouse away
        // and wait for the tooltip to close before the next click. Otherwise the mouse can land on
        // the tooltip, which then stays open and takes the click.
        for (const row of [1, 2]) {
            await layerList(page)
                .getByTestId(`image-list-${row}-matching-xy`)
                .click();
            await page.mouse.move(0, 0);
            await expect(page.locator('.bp6-tooltip')).toHaveCount(0);
        }
        await expect
            .poll(() => matching(page))
            .toEqual({
                reference: 'cube.fits',
                images: [
                    { filename: 'cube.fits', matchedTo: null },
                    { filename: moment, matchedTo: 'cube.fits' },
                    { filename: FILE, matchedTo: 'cube.fits' },
                ],
            });
        await chooseInLayerList(page, 'cube.fits', 'Close image');
        // CARTA warns that closing the reference unmatches the images matched to it.
        const alert = page.getByRole('alertdialog');
        await expect(alert).toContainText(
            '2 images that are matched to this image will be unmatched.',
        );
        await alert.getByRole('button', { name: 'OK' }).click();
        await expect
            .poll(() => page.evaluate(() => (window as any).app.frames.length))
            .toBe(2);
        // The first image becomes the reference. The close unmatched the cube, so the cube does not
        // depend on its own moment on this path. The matching is recorded, and the restore must
        // give it back.
        const afterClose = await matching(page);
        await attachJson(info, 'after-close', afterClose);
        expect(afterClose.reference, 'the new spatial reference').toBe(moment);
        await saveAndRestore(page, cartaBackend.home, info, moment, moment);
    });

    test('W7c | A whole-image moment of the spatial reference is saved and made again (control)', async ({
        page,
        cartaBackend,
    }, info) => {
        await openMoments(page, FILE);
        const moment = await makeWholeImageMoment(page);
        await expect
            .poll(() => matching(page))
            .toEqual({
                reference: FILE,
                images: [
                    { filename: FILE, matchedTo: null },
                    { filename: moment, matchedTo: FILE },
                ],
            });
        await saveAndRestore(page, cartaBackend.home, info, moment, FILE);
    });
});

// Images whose source was closed before the save. The workspace names the closed images, and a
// restore opens them only while it makes the shown images again.

/** Closes images, as the user does. */
async function closeImages(page: Page, ...names: string[]) {
    for (const name of names)
        await page.evaluate(async (name) => {
            const app = (window as any).app;
            await app.closeFile(
                app.frames.find((f: any) => f.filename === name),
                false,
            );
        }, name);
}

const openNames = async (page: Page) =>
    (await getFrames(page)).map((f) => f.filename);

/** What a workspace says of the closed images and of the requests. IDs become names. */
function closedImagesOf(workspace: any) {
    const names = new Map<number, string>();
    for (const file of workspace.files)
        names.set(file.id, file.source.filename);
    for (const { images } of workspace.generatedImages)
        for (const image of images) names.set(image.id, image.name);
    return {
        files: workspace.files.map((f: any) => ({
            name: f.source.filename,
            isClosed: f.closed === true,
        })),
        generated: workspace.generatedImages.map(
            ({ request, images }: any) => ({
                type: request.type,
                source: names.get(request.sourceImageId),
                ...(request.regionShape
                    ? { regionOf: names.get(request.regionShape.imageId) }
                    : {}),
                images: images.map((i: any) => ({
                    name: i.name,
                    isClosed: i.closed === true,
                })),
            }),
        ),
    };
}

/**
 * Saves the session, opens it in a new session, and checks that only the images `shown` are open.
 * The restored session must save the same closed images again.
 *
 * @returns what the workspace says of the closed images.
 */
async function reopenWithClosedImages(
    page: Page,
    home: string,
    info: TestInfo,
    shown: string[],
) {
    expect(await openNames(page), 'the images before the save').toEqual(shown);
    const name = saved.newName();
    const { workspace } = await saveToBackend(page, name, home);
    await attachJson(info, 'saved', {
        files: workspace.files,
        generatedImages: workspace.generatedImages,
    });
    await newSession(page);
    expect(await openWorkspace(page, name, { fresh: false })).toBe(0);
    expect(await openNames(page), 'the images after the restore').toEqual(
        shown,
    );
    expect(await workspaceWarnings(page)).toEqual([]);
    const again = await saveToBackend(page, saved.newName(), home);
    expect(
        closedImagesOf(again.workspace),
        'the closed images that the restored session saves',
    ).toEqual(closedImagesOf(workspace));
    return closedImagesOf(workspace);
}

test.describe('Workspace images of closed sources', () => {
    test.setTimeout(180_000);

    for (const generation of GENERATIONS.slice(1))
        test(`${generation.kind} is saved and made again after its source was closed`, async ({
            page,
            cartaBackend,
        }, info) => {
            await openMoments(page, FILE);
            await showPlane(page, generation.from);
            const image = await generation.make(page);
            await closeImages(page, FILE);
            const { x, y } = generation.at;
            const made = await valueAt(page, image, x, y);
            expect(made).toBeCloseTo(generation.expected(generation.from), 0);
            const workspace = await reopenWithClosedImages(
                page,
                cartaBackend.home,
                info,
                [image],
            );
            expect(workspace).toMatchObject({
                files: [{ name: FILE, isClosed: true }],
                generated: [
                    {
                        source: FILE,
                        images: [{ name: image, isClosed: false }],
                    },
                ],
            });
            expect(await valueAt(page, image, x, y)).toBeCloseTo(made, 2);
        });

    test('The fit of a moment image is made again after the moment image and its cube were closed', async ({
        page,
        cartaBackend,
    }, info) => {
        await openMoments(page, FILE);
        await showPlane(page, { channel: 0, stokes: 1 });
        const map = await moment(page);
        await valueAt(page, map, center.x, center.y);
        const model = await fit(page);
        await closeImages(page, map, FILE);
        const made = await valueAt(page, model, center.x, center.y);
        expect(made).toBeCloseTo(peak({ channel: 2, stokes: 1 }), 0);
        const workspace = await reopenWithClosedImages(
            page,
            cartaBackend.home,
            info,
            [model],
        );
        expect(workspace).toEqual({
            files: [{ name: FILE, isClosed: true }],
            generated: [
                {
                    type: 'moment',
                    source: FILE,
                    images: [{ name: map, isClosed: true }],
                },
                {
                    type: 'fitting',
                    source: map,
                    images: [{ name: model, isClosed: false }],
                },
            ],
        });
        expect(await valueAt(page, model, center.x, center.y)).toBeCloseTo(
            made,
            2,
        );
    });

    test('A moment image over a region of another image is made again after both images were closed', async ({
        page,
        cartaBackend,
    }, info) => {
        const [reference, source] = ['cube.fits', 'matching-cube.fits'];
        await openMoments(page, reference);
        await load(page, source, true);
        await waitForTiles(page);
        await page.evaluate(
            async ({ reference, source }) => {
                const app = (window as any).app;
                const find = (name: string) =>
                    app.frames.find((f: any) => f.filename === name);
                await app.setSpatialReference(find(reference), false);
                await app.setSpatialMatchingEnabled(find(source), true);
                const region = await find(reference).regionSet.addRegionAsync(
                    3,
                    [
                        { x: 9, y: 8 },
                        { x: 6, y: 4 },
                    ],
                    30,
                    'ROI',
                );
                await app.requestMoment(
                    {
                        fileId: find(source).frameInfo.fileId,
                        // CARTA.Moment.MAX_VALUE
                        moments: [9],
                        regionId: region.regionId,
                        spectralRange: { min: 0, max: 4 },
                        mask: 0,
                        pixelRange: { min: 0, max: 1 },
                        keep: false,
                        restFreq: 1e9,
                    },
                    find(source),
                );
            },
            { reference, source },
        );
        const map = `${source}.moment.maximum`;
        await expect
            .poll(() => openNames(page), { timeout: 30_000 })
            .toEqual([reference, source, map]);
        await closeImages(page, reference, source);
        const read = async () => {
            const [{ width, height, headers }] = await getFrames(page);
            const middle = [Math.floor(width / 2), Math.floor(height / 2)];
            return {
                width,
                height,
                place: ['CRPIX1', 'CRPIX2'].map((key) =>
                    Number(headers.find((h) => h.name === key)?.value),
                ),
                value: await valueAt(page, map, middle[0], middle[1]),
            };
        };
        const made = await read();
        // The region covers a part of the 16 by 16 pixels.
        expect(made.width).toBeLessThan(10);
        expect(made.height).toBeLessThan(10);
        // The last channel of the source is 32 (1 + y / 16), so the value tells the row.
        const row = Math.floor(made.height / 2) + Math.round(8 - made.place[1]);
        expect(made.value).toBeCloseTo(32 * (1 + row / 16), 3);

        const workspace = await reopenWithClosedImages(
            page,
            cartaBackend.home,
            info,
            [map],
        );
        workspace.files.sort((a: any, b: any) => a.name.localeCompare(b.name));
        expect(workspace).toEqual({
            files: [
                { name: reference, isClosed: true },
                { name: source, isClosed: true },
            ],
            generated: [
                {
                    type: 'moment',
                    source,
                    regionOf: reference,
                    images: [{ name: map, isClosed: false }],
                },
            ],
        });
        const restored = await read();
        expect(restored).toEqual({
            ...made,
            place: made.place.map((pixel) => expect.closeTo(pixel, 6)),
            value: expect.closeTo(made.value, 3),
        });
    });
});

// The coordinate moments depend on the rest frequency. A request records the one that it used.

test.describe('Workspace rest frequency of moment images', () => {
    test.setTimeout(180_000);

    /** In km/s, as RADIO velocities */
    const LIGHT = 299792.458;
    const REQUESTED = 1.0001e9;
    /** Moment 1 of cube.fits at a pixel: channel z is at 1e9 (1 - z / LIGHT) Hz and has the value 2^z. */
    const meanVelocity = (restFreq: number) =>
        [0, 1, 2, 3, 4].reduce(
            (sum, z) =>
                sum +
                (2 ** z / 31) *
                    LIGHT *
                    (1 - (1e9 * (1 - z / LIGHT)) / restFreq),
            0,
        );

    async function makeVelocityMap(page: Page) {
        await openMoments(page, 'cube.fits');
        await setRestFrequency(page, REQUESTED);
        const [map] = await generate(page, ['1']);
        expect(await valueAt(page, map.filename, 8, 8)).toBeCloseTo(
            meanVelocity(REQUESTED),
            2,
        );
        return map.filename;
    }

    const setRestFrequency = (page: Page, restFreq: number) =>
        page.evaluate((restFreq) => {
            const store = (window as any).app.frames[0].restFreqStore;
            store.setCustomUnit('GHz');
            store.setCustomVal(restFreq / 1e9);
        }, restFreq);
    const shownRestFrequency = (page: Page) =>
        page.evaluate(
            () => (window as any).app.frames[0].restFreqStore.restFreqInHz,
        );

    test('A moment image keeps the rest frequency of its request, after the source got another one', async ({
        page,
        cartaBackend,
    }) => {
        const map = await makeVelocityMap(page);
        await setRestFrequency(page, 1.0005e9);
        const name = saved.newName();
        const { workspace } = await saveToBackend(
            page,
            name,
            cartaBackend.home,
        );
        expect(workspace.generatedImages[0].request.restFreq).toBeCloseTo(
            REQUESTED,
            0,
        );
        await newSession(page);
        expect(await openWorkspace(page, name, { fresh: false })).toBe(0);
        expect(await shownRestFrequency(page)).toBeCloseTo(1.0005e9, 0);
        expect(await valueAt(page, map, 8, 8)).toBeCloseTo(
            meanVelocity(REQUESTED),
            2,
        );
    });

    test('A moment image of a workspace of version 2 uses the rest frequency of its source', async ({
        page,
        cartaBackend,
    }) => {
        const map = await makeVelocityMap(page);
        const name = saved.newName();
        await saveToBackend(page, name, cartaBackend.home);
        // Version 2 does not record the rest frequency of a request.
        rewriteStored(cartaBackend.home, name, (workspace) => {
            workspace.workspaceVersion = 2;
            delete workspace.generatedImages[0].request.restFreq;
        });
        await newSession(page);
        expect(await openWorkspace(page, name, { fresh: false })).toBe(0);
        expect(await valueAt(page, map, 8, 8)).toBeCloseTo(
            meanVelocity(REQUESTED),
            2,
        );
        // The next save records it.
        const { workspace } = await saveToBackend(
            page,
            saved.newName(),
            cartaBackend.home,
        );
        expect(workspace.generatedImages[0].request.restFreq).toBeCloseTo(
            REQUESTED,
            0,
        );
    });
});
