import { expect, test, type Page, type TestInfo } from '../fixtures';
import {
    getFrames,
    load,
    open as openImage,
    pixel,
    waitForTiles,
} from '../utilities';
import {
    expectBackendStoresUserData,
    newSession,
    openWorkspace,
} from './helpers/workspace';
import { SavedNames, saveToBackend } from './helpers/workspaceBackend';

// W8: a PV image of a cube that is spatially matched to an image with other pixel sizes. The cut
// is drawn on the spatial reference, so its points are in the pixels of the reference. The PV
// request checks the cut against the cube (review M1 of #3074). See test_data/create-pv-matched.mjs.

/** The fixtures, as test_data/create-pv-matched.mjs writes them. */
const REFERENCE = 'pv-matched-reference.fits';
const CUBE = 'pv-matched-cube.fits';
/** Pixel p of the cube is pixel 300 + p / 2 of the reference. A cube pixel has the value 100 * channel + x. */
const toCube = (x: number) => (x - 300) * 2;
const cubeValue = (channel: number, x: number) => 100 * channel + x;

/**
 * The cut, in the pixels of the reference: from x 305 to 345 at y 325. Both ends are beyond the 100
 * pixels of the cube in the pixels of the reference. In the pixels of the cube the cut goes from x
 * 10 to 90 at y 50, across the cube.
 */
const CUT = { start: { x: 305, y: 325 }, end: { x: 345, y: 325 } };
/** The pixel of the PV image that is read, as the offset along the cut and the channel. */
const AT = { x: 5, y: 2 };

const saved = new SavedNames();

test.beforeAll(async ({ cartaBackend }) => {
    await expectBackendStoresUserData(cartaBackend.url);
});

test.afterEach(async ({ cartaBackend }, info) => {
    const failures = await saved.deleteAll(cartaBackend);
    if (failures.length)
        await info.attach('cleanup-failures', { body: failures.join('\n') });
    expect(failures, 'the workspaces of the test are deleted').toEqual([]);
});

async function attachJson(info: TestInfo, name: string, body: unknown) {
    await info.attach(name, {
        body: JSON.stringify(body, null, 2),
        contentType: 'application/json',
    });
}

type Matched = { filename: string; matchedTo: string | null };
const byName = (images: Matched[]) =>
    [...images].sort((a, b) => a.filename.localeCompare(b.filename));

/** The images, and the image each one is spatially matched to, by name. */
const matching = (page: Page) =>
    page.evaluate(() =>
        (window as any).app.frames
            .map((f: any) => ({
                filename: f.filename,
                matchedTo: f.spatialReference?.filename ?? null,
            }))
            .sort((a: any, b: any) => a.filename.localeCompare(b.filename)),
    );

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
    await waitForTiles(page);
    return pixel(page, x, y, true) as Promise<number>;
}

test.describe('Workspace PV image of a matched cube', () => {
    test.setTimeout(180_000);

    test('W8 | A PV image of a matched cube along a cut drawn on the spatial reference is made, saved and made again', async ({
        page,
        cartaBackend,
    }, info) => {
        // Open the cube first. The layout that `open` arranges needs an image with channels.
        await openImage(page, CUBE);
        await load(page, REFERENCE, true);
        await waitForTiles(page);
        await page.evaluate(
            async ({ reference, cube }) => {
                const app = (window as any).app;
                const find = (name: string) =>
                    app.frames.find((f: any) => f.filename === name);
                await app.setSpatialReference(find(reference), false);
                await app.setSpatialMatchingEnabled(find(cube), true);
            },
            { reference: REFERENCE, cube: CUBE },
        );
        await expect
            .poll(() => matching(page))
            .toEqual(
                byName([
                    { filename: REFERENCE, matchedTo: null },
                    { filename: CUBE, matchedTo: REFERENCE },
                ]),
            );

        const before = (await getFrames(page)).map((f) => f.filename);
        const made = await page.evaluate(
            async ({ reference, cube, cut }) => {
                const app = (window as any).app;
                const find = (name: string) =>
                    app.frames.find((f: any) => f.filename === name);
                const region = await find(reference).regionSet.addRegionAsync(
                    1,
                    [cut.start, cut.end],
                    0,
                    'W8 cut',
                );
                const frame = find(cube);
                try {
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
                    return { regionId: region.regionId, error: null };
                } catch (err) {
                    return {
                        regionId: region.regionId,
                        error: String((err as Error)?.message ?? err),
                    };
                }
            },
            { reference: REFERENCE, cube: CUBE, cut: CUT },
        );
        await attachJson(info, 'request', made);
        expect(
            made.error,
            'the PV request along a cut that crosses the cube on the sky is accepted',
        ).toBeNull();
        await expect
            .poll(
                async () =>
                    (await getFrames(page)).filter(
                        (f) =>
                            !before.includes(f.filename) &&
                            /pv/i.test(f.filename),
                    ).length,
                { timeout: 30_000 },
            )
            .toBe(1);
        const pv = (await getFrames(page)).find(
            (f) => !before.includes(f.filename) && /pv/i.test(f.filename),
        )!.filename;

        // The cut starts at x 10 of the cube, and goes along x. The values along it are the
        // columns of the cube that it crosses, in the channel that the row of the PV image names.
        const value = await valueAt(page, pv, AT.x, AT.y);
        const first = cubeValue(AT.y, Math.floor(toCube(CUT.start.x)));
        const last = cubeValue(AT.y, Math.ceil(toCube(CUT.end.x)));
        expect(
            value,
            `the value of ${pv} at offset ${AT.x}, channel ${AT.y}, is a column of the cube in channel ${AT.y}`,
        ).toBeGreaterThanOrEqual(first);
        expect(value).toBeLessThanOrEqual(last);

        const name = saved.newName();
        const { workspace } = await saveToBackend(
            page,
            name,
            cartaBackend.home,
        );
        const ids = Object.fromEntries(
            workspace.files.map((f: any) => [f.source?.filename, f.id]),
        );
        const generated = workspace.generatedImages ?? [];
        await attachJson(info, 'saved', {
            files: workspace.files.map((f: any) => ({
                id: f.id,
                source: f.source,
                references: f.references,
            })),
            references: workspace.references,
            generatedImages: generated,
        });
        expect(
            generated.map((g: any) => ({
                type: g.request.type,
                sourceImageId: g.request.sourceImageId,
                images: g.images.map((i: any) => i.name),
            })),
            'the generated images of the workspace',
        ).toEqual([{ type: 'pv', sourceImageId: ids[CUBE], images: [pv] }]);

        await newSession(page);
        expect(
            await openWorkspace(page, name, { fresh: false }),
            'the number of items that the restore report lists',
        ).toBe(0);
        await info.attach('after-restore.png', {
            body: await page.screenshot(),
            contentType: 'image/png',
        });
        expect(
            await matching(page),
            'the images and their matching after the restore',
        ).toEqual(
            byName([
                { filename: REFERENCE, matchedTo: null },
                { filename: CUBE, matchedTo: REFERENCE },
                { filename: pv, matchedTo: null },
            ]),
        );
        expect(
            await valueAt(page, pv, AT.x, AT.y),
            `the value of ${pv} at offset ${AT.x}, channel ${AT.y}, after the restore`,
        ).toBeCloseTo(value, 3);
    });
});
