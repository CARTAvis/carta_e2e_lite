import { expect, test, type Page, type TestInfo } from '../fixtures';
import {
    generate,
    getFrames,
    open as openMoments,
    pixel,
    PlaywrightDevPage,
    waitForTiles,
} from '../utilities';
import {
    expectBackendStoresUserData,
    newSession,
    openWorkspace,
} from './helpers/workspace';
import { SavedNames, saveToBackend } from './helpers/workspaceBackend';

// W7e: the channel and the Stokes that an image generation used, after a save and a restore.
// A moment, PV or fitting request uses the channel and the Stokes that its source image shows when
// the request is sent. The workspace saves neither, so a restore makes the image again from the
// plane that the source image shows when it was saved. The fixture names each plane by the
// amplitude of its Gaussian (see test_data/create-generation-planes.mjs).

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
                return { channel: frame.channel, stokes: frame.requiredStokes };
            }, FILE),
        )
        .toEqual(plane);
    await waitForTiles(page);
}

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
        'Background      = 0.000000 (Jy/pixel) (fixed)',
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

                await newSession(page);
                expect(await openWorkspace(page, name, { fresh: false })).toBe(
                    0,
                );
                const names = (await getFrames(page)).map((f) => f.filename);
                expect(names, 'the images after the restore').toContain(image);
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
                if (!isControl) {
                    // CARTA defect (review #1): MomentRequest, PvRequest and FittingRequest carry no
                    // Stokes, and FittingRequest no channel. The backend uses the plane that the
                    // source shows, and the workspace saves neither, so a restore makes the image
                    // from the plane of the saved source. Remove test.fail when the requests carry
                    // the plane (see notes/carta-workspace-generation-plane-design-2026-12-14.md).
                    test.fail();
                }
                expect(
                    after,
                    `the value of ${image} after the restore (${planeOf(after, generation)})`,
                ).toBeCloseTo(before, 2);
            });
        }
    }
});
