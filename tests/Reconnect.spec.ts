import {
    copyFileSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '../fixtures';
import {
    fixtureBrowserPath,
    fixtureFolder,
    getFrames,
    load,
    PlaywrightDevPage,
    previewButton,
    pvCutDropdown,
} from '../utilities';
import {
    BackendLink,
    freshValueAt,
    isEvent,
    reconnect,
    restored,
    restoreDialog,
    retry,
    retryAlert,
} from './helpers/connection';
import {
    allAt,
    applyContours,
    applyVectors,
    expectPicture,
    installReader,
    isPlaying,
    levelOf,
    openAnimator,
    openMatched,
    play,
    readShown,
    setChannel,
    stop,
    useGray,
    waitForSteps,
} from './helpers/shownPlanes';
import {
    answerTo,
    cancelledIdOf,
    decodeImageView,
    decodeMessage,
    eventOf,
    field,
    fixedIntField,
    icdEvent,
    outcomeField,
    requestIdOf,
} from './helpers/icd';
import {
    catalog,
    catalogState,
    expectSameScreen,
    importCatalog,
    save,
    settledScreen,
    start,
    WorkspaceDatabase,
    workspaceDialog,
    workspaceWarnings,
} from './helpers/workspace';

// After a lost connection, the backend knows nothing of the session. The frontend keeps its images,
// regions and widgets, opens the files again and makes the generated images again, with the same file
// IDs. The connection of the page is cut, and the backend goes on.

const openFile = isEvent(icdEvent.openFile);
const momentRequest = isEvent(icdEvent.momentCalculation);
const remoteFileRequest = { sent: 88, received: 89 };
const closeFile = 13;
const openFileAck = 21;
const catalogFilterRequest = 57;

/** `CARTA.Moment` */
const INTEGRATED = 1;
const MAXIMUM = 9;

async function openFiles(page: Page, ...names: string[]) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    for (const [index, name] of names.entries())
        await carta.loadImage(name, index > 0);
    return carta;
}

const names = async (page: Page) =>
    (await getFrames(page)).map(({ filename }) => filename);
const idsAndNames = async (page: Page) =>
    (await getFrames(page)).map(({ id, filename }) => ({ id, filename }));

/** Makes moment images of an image without the dialog. */
async function makeMoments(
    page: Page,
    source: string,
    moments: number[],
    regionId = -1,
) {
    const count = (await getFrames(page)).length + moments.length;
    await page.evaluate(
        async ({ source, moments, regionId }) => {
            const { app } = window as any;
            const frame = app.frames.find((f: any) => f.filename === source);
            await app.requestMoment(
                {
                    fileId: frame.frameInfo.fileId,
                    moments,
                    regionId,
                    spectralRange: { min: 0, max: frame.numChannels - 1 },
                    mask: 0,
                    pixelRange: { min: 0, max: 1 },
                    keep: false,
                    restFreq: 1e9,
                },
                frame,
            );
        },
        { source, moments, regionId },
    );
    await expect.poll(() => names(page)).toHaveLength(count);
}

async function closeImage(page: Page, name: string) {
    await page.evaluate(async (name) => {
        const { app } = window as any;
        await app.closeFile(
            app.frames.find((f: any) => f.filename === name),
            false,
        );
    }, name);
    await expect.poll(() => names(page)).not.toContain(name);
}

/** The question about what a reconnect could not restore. */
const recoveryDialog = (page: Page) =>
    page.locator('.workspace-restore-dialog');

/** Chooses a file for the item of the question after a reconnect. */
async function chooseInBrowser(page: Page, name: string, folder: string) {
    await recoveryDialog(page)
        .getByTestId('workspace-recovery-repoint-button')
        .click();
    // The question would cover the file browser.
    await expect(recoveryDialog(page)).toBeHidden();
    const browser = page.getByTestId('file-browser-dialog');
    await browser.locator('.edit-path-button').click();
    const directory = browser.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(folder);
    await directory.press('Enter');
    await browser.getByText(name, { exact: true }).first().click();
    await browser.getByTestId('file-browser-choose-button').click();
    await expect(browser).toBeHidden();
    await expect(recoveryDialog(page)).toBeVisible();
}

/** What the log says of the network, such as what a reconnect could not restore. */
const networkWarnings = (page: Page) =>
    page.evaluate(() =>
        (window as any).app.logStore.logEntries
            .map(({ message }: any) => message as string)
            .filter((message: string) => /after the reconnect/.test(message)),
    );

/** What the user has set of the images, and their regions. */
const settingsOf = (page: Page) =>
    page.evaluate(() =>
        (window as any).app.frames.map((f: any) => ({
            id: f.frameInfo.fileId,
            name: f.filename,
            channel: f.shownChannel,
            stokes: f.shownStokes,
            zoom: f.zoomLevel,
            center: { x: f.center.x, y: f.center.y },
            colorMap: f.renderConfig.colorMap,
            scale: [f.renderConfig.scaleMinVal, f.renderConfig.scaleMaxVal],
            spatialReference: f.spatialReference?.frameInfo.fileId ?? null,
            spectralReference: f.spectralReference?.frameInfo.fileId ?? null,
            regions: f.regionSet.regions
                .filter((r: any) => r.regionId > 0)
                .map((r: any) => ({
                    id: r.regionId,
                    type: r.regionType,
                    points: r.controlPoints.map(({ x, y }: any) => ({ x, y })),
                    rotation: r.rotation,
                })),
        })),
    );

test.describe('Restore of the session after a reconnect', () => {
    test.setTimeout(120_000);
    let link: BackendLink;
    test.beforeEach(async ({ page }) => {
        page.setDefaultTimeout(10_000);
        link = new BackendLink();
        await link.install(page);
    });

    test('Matched images with regions, contours, vectors and widgets look as before, and show other channels', async ({
        page,
    }, info) => {
        const carta = await openMatched(page);
        await setChannel(page, 2);
        await expect.poll(() => readShown(page)).toEqual(allAt(2, 2));
        const region = await page.evaluate(async () => {
            const { app } = window as any;
            const [first, second] = app.frames;
            const region = await first.regionSet.addRegionAsync(
                3,
                [
                    { x: 10, y: 4 },
                    { x: 4.5, y: 4.5 },
                ],
                20,
                'ROI',
            );
            second.renderConfig.setColorMap('viridis');
            first.setZoom(first.zoomLevel * 1.5);
            return region.regionId as number;
        });
        await carta.selectMenuItem('Widgets', 'Statistics Widget');
        await page
            .getByTestId('stats-0-content')
            .getByTestId('region-dropdown')
            .selectOption(String(region));
        const mean = async () =>
            Number.parseFloat(
                await page
                    .getByTestId('stats-0-content')
                    .getByTestId('statistics-table')
                    .locator('tbody tr')
                    .filter({ hasText: /^Mean/ })
                    .locator('td')
                    .nth(1)
                    .innerText(),
            );
        await expect.poll(mean).toBeGreaterThan(0);
        const meanBefore = await mean();
        const settings = await settingsOf(page);
        const before = await settledScreen(page);

        await reconnect(page, link);
        expect(await settingsOf(page)).toEqual(settings);
        await expectSameScreen(page, info, before);
        expect(await mean()).toBe(meanBefore);

        // The matched image, the contours and the vectors follow, with data of the new connection.
        await setChannel(page, 3);
        await expect.poll(() => readShown(page)).toEqual(allAt(3, 2));
        await expect.poll(mean).toBeCloseTo(2 * meanBefore, 5);
        expect(await networkWarnings(page)).toEqual([]);
        await expect(retryAlert(page)).toHaveCount(0);
    });

    test('A cube of Stokes files, a HiPS image and an expression come back', async ({
        page,
    }) => {
        // The HiPS server is not asked. The backend opens a fixture for the request, and its answer
        // goes to the page as the answer to the HiPS request.
        const remote = new Map<number, Buffer>();
        link.changeSent = (message) => {
            if (eventOf(message) !== remoteFileRequest.sent) return message;
            remote.set(requestIdOf(message), message);
            return answerTo(
                message,
                icdEvent.openFile,
                field(1, fixtureBrowserPath),
                field(2, 'hips-image.fits'),
                fixedIntField(4, decodeMessage(message).int(1)),
            );
        };
        link.changeReceived = (message) => {
            const request = remote.get(requestIdOf(message));
            return request && eventOf(message) === openFileAck
                ? answerTo(
                      request,
                      remoteFileRequest.received,
                      field(3, message.subarray(8)),
                      outcomeField(1000),
                  )
                : message;
        };
        await new PlaywrightDevPage(page).goto();
        await page.evaluate(async (directory) => {
            const { app } = window as any;
            const files = ['I', 'Q', 'U', 'V'].map((stokes, i) => ({
                directory,
                file: `stokes.${stokes}.fits`,
                hdu: '',
                // CARTA.PolarizationType
                polarizationType: i + 1,
            }));
            await app.loadConcatStokes(files, directory, '');
            app.fileBrowserStore.hideFileBrowser();
        }, fixtureBrowserPath);
        await expect.poll(() => names(page)).toHaveLength(1);
        const [cube] = await names(page);
        await page.evaluate(async () => {
            const { app } = window as any;
            await app.loadRemoteFile({
                hips: 'E2E/HiPS',
                object: 'M 31',
                width: 16,
                height: 16,
                fov: 0.016,
                coordsys: 'icrs',
                projection: 'TAN',
                rotationAngle: 0,
            });
        });
        await expect.poll(() => names(page)).toHaveLength(2);
        const hips = (await names(page))[1];
        await page.evaluate(
            (directory) =>
                (window as any).app.appendFile(
                    directory,
                    '"cube.fits" * 3',
                    '',
                    true,
                ),
            fixtureBrowserPath,
        );
        await expect.poll(() => names(page)).toHaveLength(3);
        const expression = (await names(page))[2];
        const before = await idsAndNames(page);
        const showStokes = (stokes: number) =>
            page.evaluate(
                ({ cube, stokes }) => {
                    const frame = (window as any).app.frames.find(
                        (f: any) => f.filename === cube,
                    );
                    frame.setChannels(0, stokes, true);
                },
                { cube, stokes },
            );
        await showStokes(1);
        const q = await freshValueAt(page, link, cube, 3, 3);
        expect(await freshValueAt(page, link, hips, 8, 8)).toBe(137);
        expect(await freshValueAt(page, link, expression, 8, 8)).toBe(4.5);

        await reconnect(page, link);
        expect(await networkWarnings(page)).toEqual([]);
        expect(await idsAndNames(page)).toEqual(before);
        expect(remote.size).toBe(2);
        expect(await freshValueAt(page, link, hips, 8, 8)).toBe(137);
        expect(await freshValueAt(page, link, expression, 8, 8)).toBe(4.5);
        expect(await freshValueAt(page, link, cube, 3, 3)).toBe(q);
        await showStokes(0);
        expect(await freshValueAt(page, link, cube, 3, 3)).not.toBe(q);
    });

    test('Generated images of closed sources have the same values, also over two steps', async ({
        page,
    }) => {
        await openFiles(page, 'cube.fits', 'matching-cube.fits');
        // A moment image over a region of another image. Both images are closed later.
        const region = await page.evaluate(async () => {
            const { app } = window as any;
            const [reference, source] = app.frames;
            await app.setSpatialReference(reference, false);
            await app.setSpatialMatchingEnabled(source, true);
            const region = await reference.regionSet.addRegionAsync(
                3,
                [
                    { x: 9, y: 8 },
                    { x: 6, y: 4 },
                ],
                30,
                'ROI',
            );
            return region.regionId as number;
        });
        await makeMoments(page, 'matching-cube.fits', [MAXIMUM], region);
        const overRegion = 'matching-cube.fits.moment.maximum';
        // Two moments of one request, one of them closed
        await makeMoments(page, 'cube.fits', [INTEGRATED, MAXIMUM]);
        const [integrated, maximum] = ['integrated', 'maximum'].map(
            (moment) => `cube.fits.moment.${moment}`,
        );
        // The model of a fit of the closed one
        await page.evaluate(async (maximum) => {
            const { app } = window as any;
            const source = app.frames.find((f: any) => f.filename === maximum);
            app.updateActiveImageByFrame(source);
            await app.requestFitting({
                fileId: source.frameInfo.fileId,
                initialValues: [
                    {
                        center: { x: 8, y: 8 },
                        amp: 24,
                        fwhm: { x: 8, y: 8 },
                        pa: 0,
                    },
                ],
                fixedParams: [true, true, false, true, true, true, true],
                regionId: -1,
                fovInfo: null,
                createModelImage: true,
                createResidualImage: true,
                offset: 1,
                solver: 2,
            });
        }, maximum);
        await expect.poll(() => names(page)).toHaveLength(7);
        const [model, residual] = (await names(page)).slice(-2);
        await page.evaluate(async () => {
            const { app } = window as any;
            const [cube] = app.frames;
            const line = await cube.regionSet.addRegionAsync(1, [
                { x: 3, y: 2 },
                { x: 13, y: 12 },
            ]);
            await app.requestPV(
                {
                    fileId: cube.frameInfo.fileId,
                    regionId: line.regionId,
                    width: 3,
                    reverse: false,
                    keep: false,
                },
                cube,
                false,
            );
        });
        await expect.poll(() => names(page)).toHaveLength(8);
        const pv = (await names(page))[7];
        for (const name of ['cube.fits', 'matching-cube.fits', maximum])
            await closeImage(page, name);
        const images = await idsAndNames(page);
        expect(images.map(({ filename }) => filename)).toEqual([
            overRegion,
            integrated,
            model,
            residual,
            pv,
        ]);
        const valuesOf = async () => {
            const values: Record<string, number[]> = {};
            for (const { filename } of images)
                values[filename] = [
                    await freshValueAt(page, link, filename, 3, 3),
                    await freshValueAt(page, link, filename, 5, 2),
                ];
            return values;
        };
        const before = await valuesOf();
        // The channels have 1, 2, 4, 8 and 16 K times 1 + y / 16.
        expect(before[integrated][0]).toBeCloseTo(31 * (1 + 3 / 16), 3);

        // The second time, too, although the sources were only there for the restore.
        for (const connection of [2, 3]) {
            await reconnect(page, link);
            expect(link.connections).toBe(connection);
            expect(await networkWarnings(page)).toEqual([]);
            expect(await idsAndNames(page)).toEqual(images);
            expect(await valuesOf()).toEqual(before);
            // The images that nobody sees are closed again: two files and a moment image.
            const closed = link
                .sentNow(isEvent(closeFile))
                .map((message) => decodeMessage(message).int(1));
            expect(closed).toHaveLength(3);
            for (const { id } of images) expect(closed).not.toContain(id);
        }
    });

    test.describe('A file that is gone', () => {
        let folder: string;
        test.beforeEach(() => {
            folder = mkdtempSync(path.join(fixtureFolder, 'reconnect-'));
        });
        test.afterEach(() => rmSync(folder, { recursive: true, force: true }));

        const map = 'iquv.fits.moment.maximum';
        const goneMap = 'gone.fits.moment.maximum';
        const recoveryItem = (page: Page) =>
            recoveryDialog(page).getByTestId('workspace-recovery-item');
        const continueButton = (page: Page) =>
            recoveryDialog(page).getByTestId(
                'workspace-recovery-continue-button',
            );

        /** Opens two files with a moment image of each, and deletes one file while the connection is lost. */
        async function loseFile(page: Page) {
            copyFileSync(
                path.join(fixtureFolder, 'cube.fits'),
                path.join(folder, 'gone.fits'),
            );
            await openFiles(page, 'iquv.fits');
            await load(page, 'gone.fits', true, folder);
            await makeMoments(page, 'gone.fits', [MAXIMUM]);
            await makeMoments(page, 'iquv.fits', [MAXIMUM]);
            link.disconnect();
            await expect(retryAlert(page)).toBeVisible();
            rmSync(path.join(folder, 'gone.fits'));
            await retry(page);
            await expect(recoveryItem(page)).toHaveCount(1);
            await expect(recoveryItem(page)).toContainText(
                'The image gone.fits',
            );
            await expect(continueButton(page)).toHaveAttribute(
                'aria-disabled',
                'true',
            );
        }

        test('closes with the image that was made from it when the user skips it', async ({
            page,
        }) => {
            await loseFile(page);
            await recoveryItem(page)
                .getByTestId('workspace-recovery-skip-button')
                .click();
            await expect(
                recoveryItem(page).getByTestId('workspace-recovery-dependents'),
            ).toHaveText(`Skipping it also closes ${goneMap}.`);
            await continueButton(page).click();
            await restored(page, link);
            await expect(recoveryDialog(page)).toBeHidden();
            await expect(retryAlert(page)).toHaveCount(0);
            expect(await networkWarnings(page)).toEqual([]);
            expect(await names(page)).toEqual(['iquv.fits', map]);

            await setChannel(page, 2);
            expect(await freshValueAt(page, link, 'iquv.fits', 8, 8)).toBe(6);
            expect(await freshValueAt(page, link, map, 8, 8)).toBe(24);
        });

        test('is replaced by one with other pixels, and nothing of the old pixels stays', async ({
            page,
        }) => {
            const cube = readFileSync(path.join(fixtureFolder, 'cube.fits'));
            await loseFile(page);
            // The same header, and every pixel is 100 more. The pixels are big-endian 32 bit numbers after the header.
            const pixels = Buffer.from(cube);
            const start = 2880;
            for (let i = 0; i < 16 * 16 * 5; i++) {
                const place = start + 4 * i;
                pixels.writeFloatBE(pixels.readFloatBE(place) + 100, place);
            }
            writeFileSync(path.join(folder, 'moved.fits'), pixels);
            await chooseInBrowser(
                page,
                'moved.fits',
                `${fixtureBrowserPath}/${path.basename(folder)}`,
            );
            await continueButton(page).click();
            await restored(page, link);
            expect(await freshValueAt(page, link, 'moved.fits', 8, 8)).toBe(
                101.5,
            );
            // The page had all tiles of the image. It asks for them again, and draws nothing else.
            const { id } = (await getFrames(page)).find(
                ({ filename }) => filename === 'moved.fits',
            )!;
            expect(
                link
                    .sentNow(isEvent(icdEvent.setImageView))
                    .map(decodeImageView)
                    .some((view) => view.fileId === id && view.newTiles.length),
            ).toBe(true);
            expect(await freshValueAt(page, link, goneMap, 8, 8)).toBe(124);
        });

        test('can be opened again, or from a new place, with what was made from it', async ({
            page,
        }) => {
            await loseFile(page);
            const before = await idsAndNames(page);
            // The file is still not there, so the same question comes again.
            await recoveryItem(page)
                .getByTestId('workspace-recovery-retry-button')
                .click();
            await continueButton(page).click();
            await expect(continueButton(page)).toHaveAttribute(
                'aria-disabled',
                'true',
            );

            // A file of another size is refused.
            const newFolder = `${fixtureBrowserPath}/${path.basename(folder)}`;
            for (const [source, name] of [
                ['blend-red.fits', 'small.fits'],
                ['cube.fits', 'moved.fits'],
            ])
                copyFileSync(
                    path.join(fixtureFolder, source),
                    path.join(folder, name),
                );
            await chooseInBrowser(page, 'small.fits', newFolder);
            await continueButton(page).click();
            await expect(recoveryItem(page)).toContainText(
                'small.fits has another size',
            );

            await chooseInBrowser(page, 'moved.fits', newFolder);
            await expect(
                recoveryItem(page).getByTestId('workspace-recovery-location'),
            ).toContainText('Opens moved.fits');
            await continueButton(page).click();
            await restored(page, link);
            await expect(recoveryDialog(page)).toBeHidden();
            // The image keeps its ID and takes the name of its file.
            expect(await idsAndNames(page)).toEqual(
                before.map(({ id, filename }) => ({
                    id,
                    filename:
                        filename === 'gone.fits' ? 'moved.fits' : filename,
                })),
            );
            expect(await freshValueAt(page, link, 'moved.fits', 8, 8)).toBe(
                1.5,
            );
            expect(await freshValueAt(page, link, goneMap, 8, 8)).toBe(24);

            // The next reconnect opens the new file without a question.
            await reconnect(page, link);
            expect(await freshValueAt(page, link, 'moved.fits', 8, 8)).toBe(
                1.5,
            );
        });
    });

    test('A cancel keeps what is there, and stops and closes the rest', async ({
        page,
    }) => {
        await openFiles(page, 'cube.fits', 'iquv.fits');
        await makeMoments(page, 'cube.fits', [MAXIMUM]);
        link.disconnect();
        link.hold(momentRequest);
        await retry(page);
        await expect.poll(() => link.held).toBe(1);
        const dialog = restoreDialog(page);
        await expect(dialog).toContainText('Making cube.fits.moment.maximum');
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await restored(page, link);
        await expect(dialog).toBeHidden();
        await expect(
            page
                .locator('.bp6-toast')
                .filter({ hasText: 'Not restored after the reconnect' }),
        ).toContainText('cube.fits.moment.maximum (cancelled)');
        await expect(retryAlert(page)).toHaveCount(0);
        const [request] = link.sentNow(momentRequest);
        expect(
            link.sentNow(isEvent(icdEvent.cancelRequest)).map(cancelledIdOf),
        ).toContain(requestIdOf(request));
        expect(await names(page)).toEqual(['cube.fits', 'iquv.fits']);

        link.release();
        expect(await freshValueAt(page, link, 'cube.fits', 8, 8)).toBe(1.5);
        expect(await freshValueAt(page, link, 'iquv.fits', 8, 8)).toBe(1.5);
        // The user can make the image again.
        await makeMoments(page, 'cube.fits', [MAXIMUM]);
        const map = (await names(page))[2];
        expect(await freshValueAt(page, link, map, 8, 8)).toBe(24);
    });

    test('A second loss in the middle starts the restore again from the same session', async ({
        page,
    }) => {
        await openFiles(page, 'cube.fits', 'iquv.fits');
        await makeMoments(page, 'cube.fits', [MAXIMUM]);
        await setChannel(page, 2);
        await closeImage(page, 'iquv.fits');
        const images = await idsAndNames(page);
        link.disconnect();
        link.hold(momentRequest);
        await retry(page);
        await expect.poll(() => link.held).toBe(1);
        await expect(restoreDialog(page)).toBeVisible();

        link.disconnect();
        await expect(retryAlert(page)).toHaveCount(1);
        await expect(restoreDialog(page)).toBeHidden();
        expect(await idsAndNames(page)).toEqual(images);
        await retry(page);
        await restored(page, link, 3);
        expect(await networkWarnings(page)).toEqual([]);
        expect(await idsAndNames(page)).toEqual(images);
        expect(await freshValueAt(page, link, 'cube.fits', 8, 8)).toBe(6);
        expect(await freshValueAt(page, link, images[1].filename, 8, 8)).toBe(
            24,
        );
    });

    test('Changes of a connection that is lost without a word are there after the reconnect', async ({
        page,
    }) => {
        await openFiles(page, 'cube.fits');
        await useGray(page);
        await installReader(page);
        await applyContours(page);
        await applyVectors(page);
        await expect.poll(() => readShown(page)).toEqual(allAt(0));
        // The connection is open, but nothing gets through. So the picture waits for the new channel.
        link.silence();
        await setChannel(page, 3);
        await page.waitForTimeout(1000);
        expect(await readShown(page)).toMatchObject({
            contours: 0,
            vectors: 0,
        });
        await expectPicture(page, 0);

        await reconnect(page, link);
        await expect.poll(() => readShown(page)).toEqual(allAt(3));
        await expectPicture(page, 3);
        expect(await freshValueAt(page, link, 'cube.fits', 8, 8)).toBe(
            levelOf(3),
        );
    });

    test('A loss during the playback of matched images stops it, and it can start again', async ({
        page,
    }) => {
        await openMatched(page);
        await play(page);
        await waitForSteps(page, 3);
        link.disconnect();
        await expect(retryAlert(page)).toBeVisible();
        await retry(page);
        await restored(page, link);
        expect(await isPlaying(page)).toBe(false);
        // All parts are of the channel at which the playback stopped, and stay there.
        const channel = await page.evaluate(
            () => (window as any).app.frames[0].requiredChannel as number,
        );
        await expect.poll(() => readShown(page)).toEqual(allAt(channel, 2));
        await page.waitForTimeout(1000);
        expect(await readShown(page)).toEqual(allAt(channel, 2));

        await play(page);
        await waitForSteps(page, 6);
        await stop(page);
        const { channels } = await readShown(page);
        await expect.poll(() => readShown(page)).toEqual(allAt(channels[0], 2));
    });

    test('A PV preview comes back with its image', async ({ page }) => {
        await openFiles(page, 'cube.fits');
        await page.evaluate(async () => {
            const { app } = window as any;
            await app.activeFrame.regionSet.addRegionAsync(1, [
                { x: 5, y: 8 },
                { x: 12, y: 8 },
            ]);
        });
        await new PlaywrightDevPage(page).selectMenuItem(
            'Widgets',
            'PV Generator',
        );
        const cuts = pvCutDropdown(page).locator('option');
        await pvCutDropdown(page).selectOption({
            label: (await cuts.allInnerTexts()).find((t) => /Region/.test(t))!,
        });
        const preview = () =>
            page.evaluate(() => {
                const [generator] = (
                    window as any
                ).app.widgetsStore.pvGeneratorWidgets.values();
                const data = generator?.previewFrame?.previewPVRasterData;
                return data ? (Array.from(data) as number[]) : [];
            });
        await previewButton(page).click();
        await expect
            .poll(async () => (await preview()).length)
            .toBeGreaterThan(0);
        const before = await preview();
        await reconnect(page, link);
        await expect
            .poll(
                () =>
                    link.received.filter(
                        ({ connection, body }) =>
                            connection === 2 &&
                            eventOf(body) === icdEvent.pvPreviewImage,
                    ).length,
            )
            .toBeGreaterThan(0);
        await expect.poll(preview).toEqual(before);
    });

    test('A workspace that was loading is stopped with a message, and what is open works', async ({
        page,
    }) => {
        const database = new WorkspaceDatabase();
        await database.install(page);
        await openFiles(page, 'cube.fits');
        await makeMoments(page, 'cube.fits', [MAXIMUM]);
        await save(page, database, 'lost');
        await page.evaluate(() => (window as any).app.removeAllFrames());
        await expect.poll(() => names(page)).toEqual([]);

        link.hold(momentRequest);
        await new PlaywrightDevPage(page).selectMenuItem(
            'File',
            'Open Workspace',
        );
        const dialog = workspaceDialog(page);
        await dialog
            .locator('.filename-cell')
            .getByText('lost', { exact: true })
            .click();
        await dialog.getByRole('button', { name: 'Open', exact: true }).click();
        await expect.poll(() => link.held, { timeout: 20_000 }).toBe(1);
        link.disconnect();
        await expect(retryAlert(page)).toHaveCount(1);
        expect(await workspaceWarnings(page)).toContainEqual(
            expect.stringMatching(
                /Opening workspace "lost" was stopped, because the connection to the server was lost/,
            ),
        );
        await retry(page);
        await restored(page, link);
        expect(await names(page)).toEqual(['cube.fits']);
        expect(await freshValueAt(page, link, 'cube.fits', 8, 8)).toBe(1.5);

        // The dialog is still there, so the user can open the workspace again.
        await dialog.getByRole('button', { name: 'Open', exact: true }).click();
        await expect(dialog).toBeHidden({ timeout: 20_000 });
        const images = await names(page);
        expect(images).toHaveLength(2);
        expect(await freshValueAt(page, link, images[1], 8, 8)).toBe(24);
    });

    test('A catalog gets the rows that the loss interrupted, with its filter', async ({
        page,
    }) => {
        await start(page);
        await importCatalog(page);
        const widget = catalog(page);
        await widget
            .getByTestId('filterable-table-filter-input-3')
            .first()
            .fill('>=30');
        link.hold(isEvent(catalogFilterRequest));
        await widget.getByTestId('catalog-filter-button').click();
        await expect.poll(() => link.held).toBeGreaterThan(0);
        await reconnect(page, link);
        await expect(
            widget.getByTestId('catalog-table-filtering-info'),
        ).toContainText('3 filtered entries');
        // Sizes 30, 40 and 50 are left. The filter stays, and can be taken away.
        await expect(widget.getByTestId('filterable-table-0-3')).toHaveText(
            '30',
        );
        await widget.getByTestId('catalog-reset-button').click();
        await expect(
            widget.getByTestId('catalog-table-filtering-info'),
        ).toContainText('total 5 entries');
        await expect(widget.getByTestId('filterable-table-0-3')).toHaveText(
            '10',
        );
        expect(await catalogState(page)).toHaveLength(1);
    });
});
