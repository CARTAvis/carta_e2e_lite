import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import { expect, test, type Page } from '../fixtures';
import { fixtureBrowserPath, PlaywrightDevPage } from '../utilities';

// CARTA.PointAnnotationShape
const CROSS = 6;
const CROSSHAIR = 8;
const LOWER_LEFT = 11;

async function open(page: Page, files: string[]) {
    await new PlaywrightDevPage(page).goto();
    await page.evaluate(
        async ([folder, files]) => {
            const { app } = window as any;
            app.fileBrowserStore.hideFileBrowser();
            for (const file of files)
                await app.appendFile(folder, file, '', false, true, true);
            app.frames
                .slice(1)
                .forEach((frame: any) =>
                    app.setSpatialMatchingEnabled(frame, true),
                );
            app.updateActiveImageByFrame(app.frames[0]);
            app.frames[0].setZoom(8);
        },
        [fixtureBrowserPath, files] as const,
    );
}

/** Adds a point annotation at the center of the image, and returns its ID. */
const addPoint = (page: Page, style = {}) =>
    page.evaluate((style) => {
        const { app } = window as any;
        const frame = app.frames[0];
        const { width, height } = frame.frameInfo.fileInfoExtended;
        const region = frame.regionSet.addAnnPointRegion({
            x: Math.floor(width / 2),
            y: Math.floor(height / 2),
        });
        region.setColor('#00ff00');
        app.scripting.setRegionStyle(
            frame.frameInfo.fileId,
            region.regionId,
            style,
        );
        frame.regionSet.clearSelection();
        return region.regionId as number;
    }, style);

/** The styles of the annotations of the first image */
const styles = (page: Page) =>
    page.evaluate(() =>
        (window as any).app.frames[0].regionSet.regions
            .filter((region: any) => region.regionId > 0)
            .map((region: any) => ({
                shape: region.pointShape,
                width: region.pointWidth,
                gap: region.pointGap,
                lineWidth: region.lineWidth,
                color: region.color.toLowerCase(),
            })),
    );

/**
 * Where the green lines are around the annotation, in CSS pixels to the right and downward from its center: the farthest and the nearest
 * pixel in each of the four directions. It is null in a direction without a line. `others` counts the green pixels elsewhere.
 */
const lines = (page: Page) =>
    page.evaluate(() => {
        const { app } = window as any;
        const canvases = Array.from(
            document.querySelectorAll<HTMLCanvasElement>(
                '.region-stage canvas',
            ),
        ).filter(({ width, height }) => width && height);
        const found: [number, number][] = [];
        for (const canvas of canvases) {
            const { width, height } = canvas;
            const scale = width / canvas.getBoundingClientRect().width;
            const { data } = canvas
                .getContext('2d')!
                .getImageData(0, 0, width, height);
            for (let i = 0; i < width * height; i++)
                if (
                    data[4 * i + 1] > 200 &&
                    data[4 * i] < 60 &&
                    data[4 * i + 3] > 200
                )
                    found.push([
                        (i % width) / scale,
                        Math.floor(i / width) / scale,
                    ]);
        }
        const frame = app.activeFrame;
        const view = frame.requiredFrameView;
        const box = canvases[0].getBoundingClientRect();
        const { width: imageWidth, height: imageHeight } =
            app.frames[0].frameInfo.fileInfoExtended;
        const [x, y] = [
            Math.floor(imageWidth / 2),
            Math.floor(imageHeight / 2),
        ];
        const center = [
            ((x - view.xMin) / (view.xMax - view.xMin)) * box.width,
            ((view.yMax - y) / (view.yMax - view.yMin)) * box.height,
        ];
        const at = (isMeant: (x: number, y: number) => number | false) => {
            const distances = found.flatMap(([px, py]) => {
                const distance = isMeant(px - center[0], py - center[1]);
                return distance === false ? [] : [distance];
            });
            return distances.length
                ? [
                      Math.round(Math.min(...distances)),
                      Math.round(Math.max(...distances)),
                  ]
                : null;
        };
        const near = 3;
        return {
            up: at((x, y) => Math.abs(x) < near && y < 0 && -y),
            right: at((x, y) => Math.abs(y) < near && x > 0 && x),
            down: at((x, y) => Math.abs(x) < near && y > 0 && y),
            left: at((x, y) => Math.abs(y) < near && x < 0 && -x),
            others: found.filter(
                ([px, py]) =>
                    Math.abs(px - center[0]) >= near &&
                    Math.abs(py - center[1]) >= near,
            ).length,
        };
    });

test.describe('Crosshair annotations', () => {
    test('The dialog offers them, with a size that fits, a gap and a corner', async ({
        page,
    }) => {
        await open(page, ['beam-plain.fits']);
        await addPoint(page);
        await page.evaluate(() => {
            const { app } = window as any;
            const [region] = app.frames[0].regionSet.regions.slice(-1);
            app.frames[0].regionSet.selectSingleRegion(region);
            app.dialogStore.showDialog('region-dialog');
        });
        await page.getByText('Styling', { exact: true }).click();
        const shape = page.getByTestId('region-dialog-point-shape-button');
        await shape.click();
        await page
            .getByTestId(`region-dialog-point-shape-button-option-${CROSSHAIR}`)
            .click();
        // The menu gives the focus back to its button when it closes.
        await expect(shape).toBeFocused();
        const size = page.getByTestId('region-dialog-point-size-input');
        await expect(size).toHaveValue('80');
        await size.press('ArrowDown');
        await expect(size).toHaveValue('75');
        await size.press('ArrowUp');
        await expect(size).toHaveValue('80');
        const gap = page.getByTestId('region-dialog-point-gap-input');
        await expect(gap).toHaveValue('33');
        await gap.press('ArrowUp');
        await expect(gap).toHaveValue('38');
        await gap.fill('50');
        await gap.press('Enter');
        const corner = page.getByTestId('region-dialog-point-corner-select');
        await expect(corner).toBeHidden();
        await shape.click();
        await page
            .getByTestId(
                `region-dialog-point-shape-button-option-${CROSSHAIR + 1}`,
            )
            .click();
        await corner.selectOption({ label: 'Lower left' });
        expect(await styles(page)).toEqual([
            {
                shape: LOWER_LEFT,
                width: 80,
                gap: 50,
                lineWidth: 2,
                color: '#00ff00',
            },
        ]);
    });

    test('The lines stay out of the middle and along the sides of the screen, also in a turned image', async ({
        page,
    }) => {
        await open(page, ['beam-plain.fits', 'beam-turned.fits']);
        const id = await addPoint(page, {
            pointShape: CROSSHAIR,
            pointGap: 50,
        });
        const near = (value: number) => ({
            asymmetricMatch: (got: number) => Math.abs(got - value) <= 2,
        });
        const line = [near(20), near(40)];
        for (const index of [0, 1]) {
            await page.evaluate((index) => {
                const { app } = window as any;
                app.updateActiveImageByFrame(app.frames[index]);
            }, index);
            await expect
                .poll(async () => (await lines(page)).up)
                .not.toBeNull();
            // The place in the other image is not that of this one, so only the first has known distances.
            if (index === 0)
                expect(await lines(page)).toEqual({
                    up: line,
                    right: line,
                    down: line,
                    left: line,
                    others: 0,
                });
        }
        await page.evaluate(
            ([id, pointShape]) => {
                const { app } = window as any;
                app.updateActiveImageByFrame(app.frames[0]);
                app.scripting.setRegionStyle(
                    app.frames[0].frameInfo.fileId,
                    id,
                    { pointShape },
                );
            },
            [id, LOWER_LEFT] as const,
        );
        await expect
            .poll(() => lines(page))
            .toEqual({
                up: null,
                right: null,
                down: line,
                left: line,
                others: 0,
            });
    });

    test('The pointer moves them by a line, and the space between the lines is free', async ({
        page,
    }) => {
        await open(page, ['beam-plain.fits']);
        await addPoint(page, { pointShape: CROSSHAIR });
        const state = () =>
            page.evaluate(() => {
                const frame = (window as any).app.frames[0];
                const { x, y } = frame.regionSet.regions.at(-1).center;
                return [x, y, frame.center.x, frame.center.y].map(Math.round);
            });
        const drag = async (dx: number, dy: number) => {
            const start = await page.evaluate(() => {
                const frame = (window as any).app.frames[0];
                const view = frame.requiredFrameView;
                const { x, y } = frame.regionSet.regions.at(-1).center;
                const box = document
                    .querySelector('.region-stage')!
                    .getBoundingClientRect();
                return [
                    box.x +
                        ((x - view.xMin) / (view.xMax - view.xMin)) * box.width,
                    box.y +
                        ((view.yMax - y) / (view.yMax - view.yMin)) *
                            box.height,
                ];
            });
            await page.mouse.move(start[0] + dx, start[1] + dy);
            await page.mouse.down();
            await page.mouse.move(start[0] + dx + 24, start[1] + dy, {
                steps: 4,
            });
            await page.mouse.up();
        };
        const [x, y, viewX, viewY] = await state();
        await drag(0, -30);
        await expect.poll(state).toEqual([x + 3, y, viewX, viewY]);
        await page.evaluate(() =>
            (window as any).app.frames[0].regionSet.clearSelection(),
        );
        // The image moves, and the crosshair stays where it is in the image.
        await drag(25, 25);
        await expect.poll(state).toEqual([x + 3, y, viewX - 3, viewY]);
    });

    test('Region files keep them, and other programs read a cross', async ({
        page,
    }, info) => {
        const name = `crosshair-${info.workerIndex}-${info.repeatEachIndex}`;
        const folder = path.resolve(__dirname, '../test_data', name);
        mkdirSync(folder, { recursive: true });
        try {
            await open(page, ['beam-plain.fits']);
            await addPoint(page, {
                pointShape: LOWER_LEFT,
                pointWidth: 100,
                pointGap: 60,
                lineWidth: 3,
            });
            await addPoint(page, { pointShape: CROSS, pointWidth: 12 });
            const before = await styles(page);
            for (const fileType of ['DS9', 'CRTF']) {
                const filename = `crosshair-${fileType}`;
                await page.evaluate(
                    async ([directory, filename, fileType]) => {
                        const { app } = window as any;
                        const { fileId } = app.frames[0].frameInfo;
                        await app.scripting.exportRegions(fileId, {
                            directory,
                            filename,
                            fileType,
                        });
                        app.frames[0].regionSet.regions
                            .filter((region: any) => region.regionId > 0)
                            .forEach((region: any) => app.deleteRegion(region));
                        await app.importRegion(
                            directory,
                            filename,
                            fileType === 'CRTF' ? 1 : 2,
                        );
                    },
                    [
                        `${fixtureBrowserPath}/${name}`,
                        filename,
                        fileType,
                    ] as const,
                );
                await expect.poll(() => styles(page)).toEqual(before);
                expect(
                    readFileSync(path.join(folder, filename), 'utf8'),
                ).toMatch(fileType === 'CRTF' ? /symbol/ : /point=cross/);
            }
        } finally {
            rmSync(folder, { recursive: true, force: true });
        }
    });
});

test('The analysis widgets do not ask for results of a selected annotation', async ({
    page,
}) => {
    await open(page, ['stokes-unnamed.fits']);
    const asked = await page.evaluate(async () => {
        const { app } = window as any;
        for (const type of [
            'stats',
            'histogram',
            'spatial-profiler',
            'spectral-profiler',
            'stokes',
        ])
            app.widgetsStore.createFloatingWidgetOfType(type);
        const wait = () => new Promise((resolve) => setTimeout(resolve, 700));
        await wait();
        const asked: number[] = [];
        const send = app.backendService.sendRegionAnalysis;
        app.backendService.sendRegionAnalysis = function (message: any) {
            asked.push(message.region?.regionType ?? -1);
            return send.call(this, message);
        };
        const { regionSet } = app.activeFrame;
        const center = { x: 4, y: 4 };
        const ends = [
            { x: 2, y: 2 },
            { x: 5, y: 5 },
        ];
        const annotations = [
            regionSet.addAnnPointRegion(center),
            regionSet.addAnnLineRegion(ends),
            regionSet.addAnnRectangularRegion(center, 4, 4),
            regionSet.addAnnTextRegion(center, 4, 4),
        ];
        for (const annotation of annotations) {
            regionSet.setFocusedRegion(annotation);
            await wait();
        }
        const askedForAnnotations = [...asked];
        // The widgets do follow a region.
        regionSet.setFocusedRegion(
            regionSet.addRectangularRegion(center, 4, 4),
        );
        await wait();
        return [askedForAnnotations, asked.length > askedForAnnotations.length];
    });
    // A widget can ask again for the image or the cursor.
    const ANNOTATIONS_START = 7;
    const [types, isFollowingRegion] = asked as [number[], boolean];
    expect(types.filter((type) => type >= ANNOTATIONS_START)).toEqual([]);
    expect(isFollowingRegion).toBe(true);
});
