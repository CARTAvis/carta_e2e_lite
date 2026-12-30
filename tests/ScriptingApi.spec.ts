import { expect, test, type Page } from '../fixtures';
import { fixtureBrowserPath, PlaywrightDevPage } from '../utilities';

const catalogs = `${fixtureBrowserPath}/catalogs`;

/** Runs a method of the scripting API in the page. Gives the message of the error when it throws. */
const call = (page: Page, method: string, ...args: unknown[]) =>
    page.evaluate(
        async ({ method, args }) => {
            try {
                return await (window as any).app.scripting[method](...args);
            } catch (error) {
                return (error as Error).message;
            }
        },
        { method, args },
    );

async function openImage(
    page: Page,
    file = 'catalog-image.fits',
    directory = catalogs,
) {
    await new PlaywrightDevPage(page).goto();
    await page.waitForFunction(
        () => (window as any).app?.backendService.connectionStatus === 2,
    );
    return page.evaluate(
        async ({ directory, file }) => {
            const app = (window as any).app;
            const frame = await app.openFile(directory, file);
            return frame.frameInfo.fileId as number;
        },
        { directory, file },
    );
}

/** Counts the pixels of the image viewer that are about the color. */
async function countPixels(page: Page, [r, g, b]: number[]) {
    const image = await page.getByTestId('viewer-div').screenshot();
    return page.evaluate(
        async ({ data, r, g, b }) => {
            const picture = new Image();
            picture.src = `data:image/png;base64,${data}`;
            await picture.decode();
            const canvas = document.createElement('canvas');
            canvas.width = picture.width;
            canvas.height = picture.height;
            const context = canvas.getContext('2d')!;
            context.drawImage(picture, 0, 0);
            const { data: pixels } = context.getImageData(
                0,
                0,
                canvas.width,
                canvas.height,
            );
            let count = 0;
            for (let i = 0; i < pixels.length; i += 4) {
                if (
                    Math.abs(pixels[i] - r) < 40 &&
                    Math.abs(pixels[i + 1] - g) < 40 &&
                    Math.abs(pixels[i + 2] - b) < 40
                )
                    count++;
            }
            return count;
        },
        { data: image.toString('base64'), r, g, b },
    );
}

test.describe('Scripting API', () => {
    test('Runs code and gives its result without changing the snippet editor', async ({
        page,
    }) => {
        await openImage(page);
        const snippet = () =>
            page.evaluate(() =>
                JSON.stringify((window as any).app.snippetStore.activeSnippet),
            );
        const before = await snippet();
        expect(
            await call(
                page,
                'startCode',
                'return {images: app.frames.length, blank: NaN};',
                { waitMs: 5000 },
            ),
        ).toMatchObject({ status: 'done', result: { images: 1, blank: null } });
        expect(
            await call(page, 'startCode', 'return app.activeFrame;', {
                waitMs: 5000,
            }),
        ).toMatchObject({ status: 'failed', code: 'invalid_result' });
        expect(await snippet()).toBe(before);
    });

    test('Draws contours, also when the backend already has the same ones', async ({
        page,
    }) => {
        const fileId = await openImage(page);
        const settings = {
            // The pixels of the image go from 1 to 31.
            levels: [16, 1000],
            smoothingMode: 0,
            color: '#ff00ff',
            thickness: 3,
        };
        expect(await countPixels(page, [255, 0, 255])).toBe(0);
        const first = await call(page, 'startContours', fileId, settings, {
            waitMs: 10000,
        });
        expect(first).toMatchObject({ status: 'done', progress: 1 });
        expect(first.result.levels[0].vertices).toBeGreaterThan(0);
        expect(first.result.levels[1].vertices).toBe(0);
        await expect
            .poll(() => countPixels(page, [255, 0, 255]))
            .toBeGreaterThan(50);

        const again = await call(page, 'startContours', fileId, settings, {
            waitMs: 5000,
        });
        expect(again).toMatchObject({ status: 'done', result: first.result });
    });

    test('Draws a catalog without a catalog widget', async ({ page }) => {
        await openImage(page);
        const catalogId = await page.evaluate(
            (directory) =>
                (window as any).app.appendCatalog(
                    directory,
                    'catalog-sky.vot',
                    50,
                ),
            catalogs,
        );
        // Opening the catalog shows its widget, over the image.
        const widgets = await call(page, 'listWidgets');
        await call(
            page,
            'closeWidget',
            widgets.find((item: any) => item.type === 'catalog-overlay').id,
        );
        await expect(page.locator('.catalog-overlay')).toBeHidden();
        expect(await countPixels(page, [0, 255, 0])).toBe(0);
        const job = await call(
            page,
            'startCatalogOverlay',
            catalogId,
            { color: '#00ff00', size: 20 },
            { waitMs: 10000 },
        );
        expect(job).toMatchObject({
            status: 'done',
            result: {
                xColumn: 'RAJ2000',
                yColumn: 'DEJ2000',
                rows: 5,
                sources: 5,
            },
        });
        await expect
            .poll(() => countPixels(page, [0, 255, 0]))
            .toBeGreaterThan(50);
        expect(
            await call(page, 'startCatalogOverlay', catalogId, {
                xColumn: 'nothing',
            }),
        ).toContain('The catalog has no column "nothing"');
    });

    test('Shows a widget in its own window and closes it', async ({ page }) => {
        await openImage(page);
        const popup = page.waitForEvent('popup');
        const widget = await call(page, 'showWidget', 'stats', {
            place: 'window',
        });
        expect(widget).toMatchObject({ type: 'stats', place: 'window' });
        const statsWindow = await popup;
        await expect(statsWindow.getByText('NumPixels')).toBeVisible();

        expect(
            await call(page, 'showWidget', 'stats', { place: 'floating' }),
        ).toMatchObject({ id: widget.id, place: 'floating' });
        await expect.poll(() => statsWindow.isClosed()).toBe(true);
        await expect(page.getByText('NumPixels')).toBeVisible();

        await call(page, 'closeWidget', widget.id);
        await expect(page.getByText('NumPixels')).toBeHidden();
        expect(
            (await call(page, 'listWidgets')).map((item: any) => item.type),
        ).not.toContain('stats');
    });

    test('Says when the browser blocks the window, and keeps the widget', async ({
        page,
    }) => {
        await openImage(page);
        await page.evaluate(() => (window.open = () => null));
        expect(
            await call(page, 'showWidget', 'stats', { place: 'window' }),
        ).toContain('[window_blocked]');
        expect(await call(page, 'listWidgets')).toContainEqual(
            expect.objectContaining({ type: 'stats', place: 'floating' }),
        );
        await expect(page.getByText('NumPixels')).toBeVisible();
    });

    test('Makes a PV image along a line that the script draws, and removes the line', async ({
        page,
    }) => {
        // The color of a new region.
        const regionColor = [46, 230, 214];
        const fileId = await openImage(
            page,
            'pv-matched-cube.fits',
            fixtureBrowserPath,
        );
        expect(await countPixels(page, regionColor)).toBe(0);
        const line = {
            type: 'line',
            name: 'cut',
            points: [
                { x: 10, y: 20 },
                { x: 90, y: 80 },
            ],
        };
        const region = await call(page, 'addRegion', fileId, line);
        expect(region).toEqual({
            ...line,
            fileId,
            regionId: expect.any(Number),
        });
        const job = await call(
            page,
            'startPv',
            fileId,
            { regionId: region.regionId },
            { waitMs: 10000 },
        );
        expect(job).toMatchObject({ status: 'done' });
        expect(job.result.images).toHaveLength(1);

        await page.evaluate((fileId) => {
            const app = (window as any).app;
            app.updateActiveImageByFrame(app.getFrame(fileId));
        }, fileId);
        await expect
            .poll(() => countPixels(page, regionColor))
            .toBeGreaterThan(50);
        // The coordinate is too large for the message to the backend, which refuses the region.
        expect(
            await call(page, 'addRegion', fileId, {
                type: 'point',
                center: { x: 1e300, y: 1 },
            }),
        ).toContain('[request_failed]');
        expect(await call(page, 'listRegions', fileId)).toEqual([region]);

        await call(page, 'removeRegion', fileId, region.regionId);
        await expect.poll(() => countPixels(page, regionColor)).toBe(0);
        expect(await call(page, 'listRegions', fileId)).toEqual([]);
        expect(
            await call(page, 'startPv', fileId, { regionId: region.regionId }),
        ).toContain('[unsupported_region]');
    });

    test('Draws an ellipse on the spatial reference of a matched cube', async ({
        page,
    }) => {
        const cubeId = await openImage(
            page,
            'pv-matched-cube.fits',
            fixtureBrowserPath,
        );
        const referenceId = await page.evaluate(
            async ({ directory, cubeId }) => {
                const app = (window as any).app;
                const reference = await app.appendFile(
                    directory,
                    'pv-matched-reference.fits',
                );
                await app.setSpatialReference(reference, false);
                await app.setSpatialMatchingEnabled(app.getFrame(cubeId), true);
                return reference.frameInfo.fileId as number;
            },
            { directory: fixtureBrowserPath, cubeId },
        );
        const ellipse = {
            type: 'ellipse',
            name: '',
            center: { x: 325, y: 325 },
            semiAxes: { x: 20, y: 4 },
            rotation: 0,
        };
        const region = await call(page, 'addRegion', cubeId, ellipse);
        expect(region).toMatchObject({ ...ellipse, fileId: referenceId });
        for (const fileId of [cubeId, referenceId])
            expect(await call(page, 'listRegions', fileId)).toEqual([region]);

        // Pixel x of the cube is pixel 300 + x / 2 of the reference, and has the value x. The
        // ellipse covers x 10 to 90. With the semi-axes swapped, it would cover 42 to 58.
        const job = await call(
            page,
            'startRegionStatistics',
            cubeId,
            region.regionId,
            {},
            { waitMs: 10000 },
        );
        expect(job).toMatchObject({ status: 'done' });
        expect(Math.abs(job.result.values.Min - 10)).toBeLessThan(4);
        expect(Math.abs(job.result.values.Max - 90)).toBeLessThan(4);
    });

    test('Plays the channels of a cube and stops', async ({ page }) => {
        await openImage(page, 'cube.fits', fixtureBrowserPath);
        const channel = () =>
            page.evaluate(() => (window as any).app.activeFrame.channel);
        expect(
            await call(page, 'startAnimation', { range: { min: 0, max: 9 } }),
        ).toContain('[invalid_settings]');
        const playing = {
            isPlaying: true,
            mode: 'channel',
            range: { min: 2, max: 4 },
            frameRate: 5,
            step: 1,
            playMode: 'forward',
        };
        expect(
            await call(page, 'startAnimation', {
                mode: 'channel',
                range: { min: 2, max: 4 },
                frameRate: 5,
                step: 1,
                playMode: 'forward',
            }),
        ).toEqual(playing);
        const seen = new Set<number>();
        await expect
            .poll(
                async () => {
                    seen.add(await channel());
                    return [2, 3, 4].every((value) => seen.has(value));
                },
                { intervals: [50] },
            )
            .toBe(true);

        await call(page, 'stopAnimation');
        expect(await call(page, 'getAnimationState')).toEqual({
            ...playing,
            isPlaying: false,
        });
        await expect(page.getByTestId('viewer-div')).toBeVisible();
        // The frames that were on their way arrive, and then the channel stays.
        await page.waitForTimeout(500);
        const stopped = await channel();
        await page.waitForTimeout(1000);
        expect(await channel()).toBe(stopped);
    });

    test('Labels a spectral line at the velocity of the source', async ({
        page,
    }) => {
        await openImage(
            page,
            'gaussian-emission-line.fits',
            fixtureBrowserPath,
        );
        await page.evaluate(() =>
            (window as any).app.activeFrame.updateCursorRegion({ x: 8, y: 8 }),
        );
        await page.locator('#SpectralProfilerButton').click();
        const profiler = page.getByTestId('spectral-profiler-0-content');
        await expect(profiler).toBeVisible();
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (
                            window as any
                        ).app.widgetsStore.spectralProfileWidgets.get(
                            'spectral-profiler-0',
                        )?.plotData?.data?.[0]?.length,
                ),
            )
            .toBe(31);
        const plot = () =>
            profiler
                .locator('.annotation-stage canvas')
                .first()
                .evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
        const before = await plot();
        // The cube has the frequencies from 970 to 1000 MHz. The line at 1010 MHz is above them, and
        // a source at 0.015 c moves it to 1010 * (1 - 0.015) = 994.85 MHz.
        const lines = [{ label: 'E2E line', restFrequency: 1010 }];
        expect(
            await call(page, 'showSpectralLines', 'spectral-profiler-0', lines),
        ).toEqual({ shown: 0, outOfRange: 1 });
        expect(
            await call(
                page,
                'showSpectralLines',
                'spectral-profiler-0',
                lines,
                { velocity: 0.015 * 299792.458 },
            ),
        ).toEqual({ shown: 1, outOfRange: 0 });
        await expect.poll(plot).not.toBe(before);

        await call(page, 'clearSpectralLines', 'spectral-profiler-0');
        await expect.poll(plot).toBe(before);
        expect(
            await call(page, 'showSpectralLines', 'nothing', lines),
        ).toContain('[unknown_widget]');
    });

    test('Filters a catalog and reads its rows', async ({ page }) => {
        await openImage(page);
        const catalogId = await page.evaluate(
            (directory) =>
                (window as any).app.appendCatalog(
                    directory,
                    'catalog-sky.vot',
                    50,
                ),
            catalogs,
        );
        expect(await call(page, 'describeCatalog', catalogId)).toMatchObject({
            name: 'catalog-sky.vot',
            rows: 5,
            filteredRows: 5,
            columns: [
                { name: 'Name', type: 'string' },
                { name: 'RAJ2000', type: 'double', unit: 'deg' },
                { name: 'DEJ2000', type: 'double', unit: 'deg' },
                { name: 'Flux', type: 'double', unit: 'Jy' },
                { name: 'Size', type: 'double', unit: 'pix' },
            ],
        });
        const widget = page.locator('.catalog-overlay');
        await expect(widget.getByText('Alpha')).toBeVisible();
        expect(
            await call(
                page,
                'startCatalogFilter',
                catalogId,
                { Flux: '> 25' },
                { waitMs: 10000 },
            ),
        ).toMatchObject({
            status: 'done',
            result: { rows: 5, filteredRows: 3 },
        });
        await expect(widget.getByText('Gamma')).toBeVisible();
        await expect(widget.getByText('Alpha')).toBeHidden();

        const rows = { columns: ['Name', 'Flux'], start: 1, count: 5 };
        expect(
            await call(page, 'startCatalogRows', catalogId, rows, {
                waitMs: 10000,
            }),
        ).toMatchObject({
            status: 'done',
            result: {
                total: 3,
                rowIndices: [1, 2],
                columns: { Name: ['Delta', 'Outside'], Flux: [40, 50] },
            },
        });
        await widget.getByText('Gamma').click();
        expect(
            await call(
                page,
                'startCatalogRows',
                catalogId,
                { columns: ['Name'], selectedOnly: true },
                { waitMs: 10000 },
            ),
        ).toMatchObject({
            result: { total: 1, columns: { Name: ['Gamma'] } },
        });

        expect(
            await call(page, 'startCatalogFilter', catalogId, {
                Flux: 'bright',
            }),
        ).toContain('[invalid_settings]');
        expect(
            await call(
                page,
                'startCatalogFilter',
                catalogId,
                {},
                {
                    waitMs: 10000,
                },
            ),
        ).toMatchObject({ status: 'done', result: { filteredRows: 5 } });
        await expect(widget.getByText('Alpha')).toBeVisible();
    });

    test('Queries SIMBAD and VizieR while the query dialog stays open', async ({
        page,
    }) => {
        const fileId = await openImage(page);
        const votable = `<?xml version="1.0"?>
        <VOTABLE><RESOURCE name="e2e"><DESCRIPTION>E2E catalog</DESCRIPTION><TABLE name="e2e/sources">
        <DESCRIPTION>E2E sources</DESCRIPTION>
        <FIELD name="_RA" datatype="double" unit="deg"/>
        <FIELD name="_DE" datatype="double" unit="deg"/>
        <DATA><TABLEDATA><TR><TD>180.004</TD><TD>-30.003</TD></TR></TABLEDATA></DATA>
        </TABLE></RESOURCE></VOTABLE>`;
        let isMirrorDown = true;
        await page.route('**/viz-bin/votable?**', (route) => {
            const params = new URL(route.request().url()).searchParams;
            // The position of the object that SIMBAD gives below.
            expect(params.get('-c')).toBe('180 -30');
            return isMirrorDown
                ? route.fulfill({ status: 503, body: 'Mirror unavailable' })
                : route.fulfill({
                      contentType: 'application/xml',
                      headers: { 'access-control-allow-origin': '*' },
                      body: votable,
                  });
        });
        const held: string[] = [];
        await page.route('**/sim-tap/sync?**', async (route) => {
            const query =
                new URL(route.request().url()).searchParams.get('query') ?? '';
            // The query that the test cancels gets no answer.
            if (query.includes('Top 7 ')) {
                held.push(query);
                return;
            }
            const isLookup = query.includes('FROM ident');
            await route.fulfill({
                contentType: 'application/json',
                headers: { 'access-control-allow-origin': '*' },
                body: JSON.stringify({
                    metadata: [
                        { name: 'main_id', datatype: 'CHAR' },
                        { name: 'ra', datatype: 'DOUBLE', unit: 'deg' },
                        { name: 'dec', datatype: 'DOUBLE', unit: 'deg' },
                    ],
                    data: isLookup
                        ? query.includes("'E2E'")
                            ? [['E2E', 180, -30]]
                            : []
                        : [
                              ['Alpha', 180.004, -30.003],
                              ['Beta', 179.999, -30],
                          ],
                }),
            });
        });
        await new PlaywrightDevPage(page).selectMenuItem(
            'View',
            'Online Data Query',
        );
        const dialog = page.getByRole('dialog', { name: 'Online Data Query' });
        await expect(dialog).toBeVisible();
        const wait = { waitMs: 10000 };
        const cone = { object: 'E2E', radius: 1, radiusUnit: 'arcmin' };

        const simbad = await call(page, 'startSimbadQuery', fileId, cone, wait);
        expect(simbad).toMatchObject({
            status: 'done',
            result: {
                center: { ra: 180, dec: -30 },
                catalogs: [{ rows: 2, table: null }],
            },
        });
        const unknown = { ...cone, object: 'nothing' };
        expect(
            await call(page, 'startSimbadQuery', fileId, unknown, wait),
        ).toMatchObject({ status: 'failed', code: 'object_not_found' });

        expect(await call(page, 'startVizierSearch', cone, wait)).toMatchObject(
            { status: 'failed', code: 'request_failed' },
        );
        isMirrorDown = false;
        expect(await call(page, 'startVizierSearch', cone, wait)).toMatchObject(
            {
                status: 'done',
                result: {
                    tables: [
                        { name: 'e2e/sources', description: 'E2E sources' },
                    ],
                },
            },
        );
        const tables = { ...cone, tables: ['e2e/sources'] };
        const vizier = await call(
            page,
            'startVizierQuery',
            fileId,
            tables,
            wait,
        );
        expect(vizier).toMatchObject({
            status: 'done',
            result: { catalogs: [{ rows: 1, table: 'e2e/sources' }] },
        });

        const slow = { ...cone, maxObjects: 7 };
        const { id } = await call(page, 'startSimbadQuery', fileId, slow);
        await expect.poll(() => held.length).toBe(1);
        const aborted = page.waitForEvent('requestfailed');
        await call(page, 'cancelJob', id);
        expect((await aborted).url()).toContain('sim-tap');
        expect(await call(page, 'getJob', id)).toMatchObject({
            status: 'cancelled',
        });
        await expect(dialog).toBeVisible();

        await dialog.getByRole('button', { name: 'Close' }).click();
        expect(await countPixels(page, [0, 255, 0])).toBe(0);
        expect(
            await call(
                page,
                'startCatalogOverlay',
                simbad.result.catalogs[0].catalogId,
                { color: '#00ff00', size: 20 },
                wait,
            ),
        ).toMatchObject({ status: 'done', result: { sources: 2 } });
    });

    test('Loads a HiPS image, and gives the reason when it cannot', async ({
        page,
    }) => {
        const fileId = await openImage(page);
        // Only the download is mocked. The backend opens an image of the fixtures in its place.
        await page.evaluate((directory) => {
            const backend = (window as any).app.backendService;
            const state = ((window as any).hips = {
                requests: [] as any[],
                hold: undefined as Promise<void> | undefined,
                release: () => {},
            });
            backend.requestRemoteFile = async (request: any) => {
                state.requests.push({ ...request });
                if (request.hips === 'E2E/missing')
                    return { success: false, message: 'E2E download failure' };
                const openFileAck = await backend.loadFile(
                    directory,
                    'hips-image.fits',
                    '',
                    request.fileId,
                    false,
                );
                await state.hold;
                return { success: true, openFileAck };
            };
        }, fixtureBrowserPath);
        const settings = {
            survey: 'E2E/HiPS',
            center: { ra: 180, dec: -30 },
            fieldOfView: 0.016,
            size: { width: 16, height: 16 },
        };
        const wait = { waitMs: 10000 };
        const files = () =>
            page.evaluate(() =>
                (window as any).app.frames.map(
                    (frame: any) => frame.frameInfo.fileId,
                ),
            );
        const missing = { ...settings, survey: 'E2E/missing' };
        expect(await call(page, 'startHipsImage', missing, wait)).toMatchObject(
            { status: 'failed', error: 'E2E download failure' },
        );
        expect(await files()).toEqual([fileId]);
        await expect(page.getByText('E2E download failure')).toHaveCount(0);

        const job = await call(page, 'startHipsImage', settings, wait);
        expect(job).toMatchObject({
            status: 'done',
            result: { name: 'hips-image.fits' },
        });
        expect(await files()).toEqual([fileId, job.result.fileId]);
        expect(
            await page.evaluate(() => (window as any).hips.requests[1]),
        ).toMatchObject({
            hips: 'E2E/HiPS',
            ra: 180,
            dec: -30,
            fov: 0.016,
            width: 16,
            height: 16,
            projection: 'TAN',
        });

        // The image of a cancelled job arrives after the cancel, and is not added.
        await page.evaluate(() => {
            const state = (window as any).hips;
            state.hold = new Promise<void>(
                (resolve) => (state.release = resolve),
            );
            const app = (window as any).app;
            const closeFile = app.backendService.closeFile;
            state.closed = [];
            app.backendService.closeFile = (id: number) => {
                state.closed.push(id);
                return closeFile.call(app.backendService, id);
            };
        });
        const { id } = await call(page, 'startHipsImage', settings);
        await call(page, 'cancelJob', id);
        await page.evaluate(() => (window as any).hips.release());
        await expect
            .poll(() => page.evaluate(() => (window as any).hips.closed.length))
            .toBe(1);
        expect(await files()).toEqual([fileId, job.result.fileId]);
        expect(await call(page, 'getJob', id)).toMatchObject({
            status: 'cancelled',
        });
    });

    test('Draws a vector overlay, also when the backend already has the same one', async ({
        page,
    }) => {
        const fileId = await openImage(page, 'iquv.fits', fixtureBrowserPath);
        const wait = { waitMs: 10000 };
        const magenta = [255, 0, 255];
        const settings = {
            angle: 'computed',
            intensity: 'computed',
            pixelAveraging: 4,
            color: '#ff00ff',
            thickness: 3,
            length: { min: 20, max: 60 },
        };
        expect(await countPixels(page, magenta)).toBe(0);
        // 16 x 16 pixels give 4 x 4 vectors.
        expect(
            await call(page, 'startVectorOverlay', fileId, settings, wait),
        ).toMatchObject({ status: 'done', result: { vectors: 16 } });
        await expect.poll(() => countPixels(page, magenta)).toBeGreaterThan(50);

        // Stokes I is 1 + y / 16, and -2 times that in column 2. The mean of a block is 1.59 and 1.84
        // in the upper two rows, and a quarter of that in the first column. So 2 x 3 blocks pass.
        const threshold = { threshold: { value: 1.5, of: 'I' } };
        for (let i = 0; i < 2; i++)
            expect(
                await call(page, 'startVectorOverlay', fileId, threshold, wait),
            ).toMatchObject({
                status: 'done',
                settings: { pixelAveraging: 4, ...threshold },
                result: { vectors: 6 },
            });

        expect(
            await call(page, 'startVectorOverlay', fileId, {
                pixelAveraging: 0,
            }),
        ).toContain('[invalid_settings]');
        const cubeId = await page.evaluate(async (directory) => {
            const app = (window as any).app;
            return (await app.appendFile(directory, 'cube.fits')).frameInfo
                .fileId;
        }, fixtureBrowserPath);
        expect(
            await call(page, 'startVectorOverlay', cubeId, {
                angle: 'computed',
            }),
        ).toContain('[no_linear_stokes]');
    });
});
