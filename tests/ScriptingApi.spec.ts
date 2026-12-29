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
});
