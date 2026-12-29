import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { test as base, expect, type Page, type TestInfo } from '../fixtures';
import { PlaywrightDevPage } from '../utilities';

// Measures lines in the PNG, SVG and PDF exports (carta-frontend #1007) and
// compares them with the set sizes and the fixture formulas, not with another
// export, so a fault that all the formats share still fails.
// The fixtures are from test_data/create-export-geometry.mjs.

const FINE = 'export-geometry.fits';
const COARSE = 'export-geometry-binned3.fits';
const CHANNEL = { angle: 0, ramp: 1, parabola: 2, cone: 3 };
const VECTOR_ANGLE = 30;
const FORMATS = ['png', 'svg', 'pdf'] as const;

type Point = { x: number; y: number };
/** Maps a position in export-geometry.fits to export pixels. */
type Panel = { left: number; bottom: number; scale: number };

const test = base.extend<{ carta: PlaywrightDevPage }>({
    carta: async ({ page }, use) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.setTestPreferences();
        await page.evaluate(() => {
            const app = (window as any).app;
            app.imageViewConfigStore.setMultiPanelEnabled(false);
            app.overlaySettings.grid.setVisible(false);
        });
        await use(carta);
    },
});

test.setTimeout(120_000);

async function settle(page: Page) {
    await page.waitForTimeout(500);
    await page.evaluate(() => (window as any).app.waitForImageData?.());
    await page.waitForTimeout(500);
}

async function showChannel(page: Page, channel: number) {
    await page.evaluate((channel) => {
        for (const frame of (window as any).app.frames) {
            // The lines are green and the image is grey.
            frame.renderConfig.setColorMap('greys');
            frame.setChannels(channel, 0, false);
        }
    }, channel);
    await settle(page);
}

async function plotContour(
    page: Page,
    frame: number,
    level: number,
    thickness: number,
    dashMode: 'None' | 'Dashed',
) {
    await page.evaluate(
        async ({ frame, level, thickness, dashMode }) => {
            const app = (window as any).app;
            app.setContourDataSource(app.frames[frame]);
            const config = app.frames[frame].contourConfig;
            config.setContourConfiguration([level], 0, 1);
            config.setColormapEnabled(false);
            config.setColor('#00ff00');
            config.setThickness(thickness);
            config.setDashMode(dashMode);
            await app.contourDataSource.applyContours();
        },
        { frame, level, thickness, dashMode },
    );
    await expect
        .poll(() =>
            page.evaluate((frame) => {
                const stores = [
                    ...(window as any).app.frames[frame].contourStores.values(),
                ] as any[];
                return (
                    stores.length === 1 &&
                    stores[0].progress >= 1 &&
                    stores[0].vertexCount > 0
                );
            }, frame),
        )
        .toBe(true);
}

/** Loads both images side by side, the second matched to the first. */
async function loadMatched(
    page: Page,
    carta: PlaywrightDevPage,
    [reference, matched]: readonly [string, string],
) {
    await carta.loadImage(reference);
    await carta.loadImage(matched, true);
    await carta.setMultiPanelLayout(1, 2);
    await page.evaluate(
        (zoom) => {
            const app = (window as any).app;
            app.setSpatialMatchingEnabled(app.frames[1], true);
            app.frames[0].setZoom(zoom);
        },
        4 * pixelSize(reference),
    );
    expect(
        await page.evaluate(
            () => (window as any).app.frames[1].spatialTransform.scale,
        ),
    ).toBeCloseTo(pixelSize(matched) / pixelSize(reference), 3);
}

const pixelSize = (image: string) => (image === COARSE ? 3 : 1);

/** Where panel `index` draws the sky of `reference` in an export. */
async function panelOf(
    page: Page,
    index: number,
    reference = FINE,
): Promise<Panel> {
    return page.evaluate(
        ({ index, size }) => {
            const app = (window as any).app;
            const first = document
                .getElementById('image-panel-0-0')!
                .getBoundingClientRect();
            const box = document
                .getElementById(`image-panel-${index}-0`)!
                .getBoundingClientRect();
            const frame = app.frames[index];
            const view = app.frames[0].requiredFrameView;
            const padding = frame.overlayStore.padding;
            const scale = frame.renderWidth / (view.xMax - view.xMin) / size;
            const origin = (pixel: number) => size * pixel + (size - 1) / 2;
            return {
                scale,
                left:
                    box.left -
                    first.left +
                    padding.left -
                    origin(view.xMin) * scale,
                bottom:
                    box.top -
                    first.top +
                    padding.top +
                    frame.renderHeight +
                    origin(view.yMin) * scale,
            };
        },
        { index, size: pixelSize(reference) },
    );
}

const at = (panel: Panel, u: number, v: number): Point => ({
    x: panel.left + u * panel.scale,
    y: panel.bottom - v * panel.scale,
});

/** How much green covers each pixel of an export, from 0 to 1. */
class Coverage {
    constructor(
        readonly width: number,
        readonly height: number,
        private readonly data: Buffer,
    ) {}
    get(x: number, y: number) {
        const column = Math.floor(x);
        const row = Math.floor(y);
        if (column < 0 || row < 0 || column >= this.width || row >= this.height)
            return 0;
        return this.data[row * this.width + column] / 255;
    }
}

async function coverageOf(page: Page, png: Buffer) {
    const result = await page.evaluate(async (base64) => {
        const image = new Image();
        image.src = `data:image/png;base64,${base64}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 0, 0);
        const { data } = context.getImageData(
            0,
            0,
            canvas.width,
            canvas.height,
        );
        // Over a grey pixel, green minus red is the share of the line.
        let text = '';
        for (let i = 0; i < data.length; i += 4)
            text += String.fromCharCode(Math.max(0, data[i + 1] - data[i]));
        return { width: canvas.width, height: canvas.height, data: btoa(text) };
    }, png.toString('base64'));
    return new Coverage(
        result.width,
        result.height,
        Buffer.from(result.data, 'base64'),
    );
}

/** Exports the view in each format and returns the coverage of its lines. */
async function exportAll(
    page: Page,
    testInfo: TestInfo,
    name: string,
    resolution = 1,
) {
    const files: Record<string, Buffer> = {};
    for (const format of FORMATS) {
        const path = testInfo.outputPath(`${name}.${format}`);
        const pending = page.waitForEvent('download');
        await page.evaluate(
            ({ format, resolution }) => {
                const app = (window as any).app;
                if (format === 'png') return app.exportImage(resolution);
                if (format === 'svg') return app.exportSvgImage(resolution);
                return app.exportPdfImage(resolution);
            },
            { format, resolution },
        );
        await (await pending).saveAs(path);
        files[format] = await readFile(path);
    }
    const size = {
        width: files.png.readUInt32BE(16),
        height: files.png.readUInt32BE(20),
    };
    const svgPng = await page.evaluate(
        async ({ svg, width, height }) => {
            const url = URL.createObjectURL(
                new Blob([svg], { type: 'image/svg+xml' }),
            );
            const image = new Image();
            image.src = url;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            canvas.getContext('2d')!.drawImage(image, 0, 0, width, height);
            URL.revokeObjectURL(url);
            return canvas.toDataURL('image/png').split(',')[1];
        },
        { svg: files.svg.toString('utf8'), ...size },
    );
    const svgPath = testInfo.outputPath(`${name}-svg.png`);
    await writeFile(svgPath, Buffer.from(svgPng, 'base64'));
    const pdfPrefix = testInfo.outputPath(`${name}-pdf`);
    execFileSync('pdftocairo', [
        '-r',
        '72',
        '-png',
        '-singlefile',
        testInfo.outputPath(`${name}.pdf`),
        pdfPrefix,
    ]);
    return {
        svg: files.svg.toString('utf8'),
        png: await coverageOf(page, files.png),
        svgDrawn: await coverageOf(page, await readFile(svgPath)),
        pdf: await coverageOf(page, await readFile(`${pdfPrefix}.png`)),
    };
}

const drawn = (exported: Awaited<ReturnType<typeof exportAll>>) =>
    [
        ['PNG', exported.png],
        ['SVG', exported.svgDrawn],
        ['PDF', exported.pdf],
    ] as const;

/** The area, center and direction of the ink within `radius` of a point. */
function measureMark(image: Coverage, center: Point, radius: number) {
    let area = 0;
    let sumX = 0;
    let sumY = 0;
    const pixels: [number, number, number][] = [];
    for (let y = Math.floor(center.y - radius); y <= center.y + radius; y++)
        for (
            let x = Math.floor(center.x - radius);
            x <= center.x + radius;
            x++
        ) {
            const ink = image.get(x, y);
            if (!ink) continue;
            pixels.push([x + 0.5, y + 0.5, ink]);
            area += ink;
            sumX += (x + 0.5) * ink;
            sumY += (y + 0.5) * ink;
        }
    const x = sumX / area;
    const y = sumY / area;
    let xx = 0;
    let yy = 0;
    let xy = 0;
    for (const [px, py, ink] of pixels) {
        xx += ink * (px - x) ** 2;
        yy += ink * (py - y) ** 2;
        xy += ink * (px - x) * (py - y);
    }
    // Degrees from up towards the left, as a position angle on the sky.
    const angle =
        90 - (Math.atan2(-2 * xy, xx - yy) / 2) * (180 / Math.PI) + 180;
    return { area, x, y, angle: -(((angle % 180) + 180) % 180) + 180 };
}

const LENGTH = 40;

test.describe('Vector lines keep their set width, length and angle', () => {
    for (const images of [
        [FINE, COARSE],
        [COARSE, FINE],
    ] as const)
        for (const thickness of [1, 2, 4])
            test(`${thickness} px lines of ${images[1]} matched to ${images[0]}`, async ({
                page,
                carta,
            }, testInfo) => {
                await loadMatched(page, carta, images);
                await showChannel(page, CHANNEL.angle);
                await page.evaluate(
                    ({ thickness, length, averaging }) => {
                        const app = (window as any).app;
                        app.frames.forEach((frame: any, index: number) => {
                            const config = frame.vectorOverlayConfig;
                            // Angle from the image, no intensity.
                            config.setVectorOverlayConfiguration(
                                0,
                                -1,
                                averaging[index],
                                false,
                                false,
                                0,
                                false,
                                0,
                                0,
                                1,
                            );
                            config.setColormapEnabled(false);
                            config.setColor('#00ff00');
                            config.setThickness(thickness);
                            config.setLengthRange(length, length);
                            frame.applyVectorOverlay();
                        });
                    },
                    {
                        thickness,
                        length: LENGTH,
                        // One line per 24 x 24 pixels of the fine image.
                        averaging: images.map((name) => 24 / pixelSize(name)),
                    },
                );
                await expect
                    .poll(() =>
                        page.evaluate(() =>
                            (window as any).app.frames.every(
                                (f: any) => f.vectorOverlayStore.progress >= 1,
                            ),
                        ),
                    )
                    .toBe(true);

                // Each panel draws the vectors of both images, in the same
                // places, so show one image's vectors at a time.
                for (const source of [0, 1]) {
                    await page.evaluate((source) => {
                        (window as any).app.frames.forEach(
                            (frame: any, index: number) =>
                                frame.vectorOverlayConfig.setVisible(
                                    index === source,
                                ),
                        );
                    }, source);
                    await settle(page);
                    const exported = await exportAll(
                        page,
                        testInfo,
                        `vectors-${source}`,
                    );
                    for (const index of [0, 1]) {
                        const panel = await panelOf(page, index, images[0]);
                        for (const [format, image] of drawn(exported)) {
                            const label = `${format}: vectors of ${images[source]} in panel ${index}`;
                            const widths: number[] = [];
                            for (let row = 0; row < 4; row++)
                                for (let column = 0; column < 4; column++) {
                                    const center = at(
                                        panel,
                                        24 * column + 11.5,
                                        24 * row + 11.5,
                                    );
                                    const mark = measureMark(
                                        image,
                                        center,
                                        LENGTH / 2 + 8,
                                    );
                                    const place = `${label}, line ${column},${row}`;
                                    widths.push(mark.area / LENGTH);
                                    expect
                                        .soft(
                                            Math.hypot(
                                                mark.x - center.x,
                                                mark.y - center.y,
                                            ),
                                            `${place} distance from its place`,
                                        )
                                        // The export puts a panel on whole pixels.
                                        .toBeLessThan(1.5);
                                    expect
                                        .soft(
                                            Math.abs(mark.angle - VECTOR_ANGLE),
                                            `${place} angle ${mark.angle}`,
                                        )
                                        .toBeLessThan(1);
                                }
                            const mean =
                                widths.reduce((a, b) => a + b) / widths.length;
                            console.log(
                                label,
                                `${thickness} px`,
                                'mean',
                                mean.toFixed(3),
                                'range',
                                Math.min(...widths).toFixed(3),
                                Math.max(...widths).toFixed(3),
                            );
                            // Chrome draws a sloping 1 px SVG line with about 14 %
                            // less ink, so the SVG has a wider limit.
                            // The area is the width times the set length. A
                            // line 1 px too wide is far outside the limit.
                            expect
                                .soft(
                                    Math.abs(mean - thickness),
                                    `${label}: ${mean.toFixed(3)} px wide instead of ${thickness}`,
                                )
                                .toBeLessThan(format === 'SVG' ? 0.25 : 0.1);
                        }
                    }
                }
            });
});

test.describe('Contour lines keep their set width', () => {
    for (const images of [
        [FINE, COARSE],
        [COARSE, FINE],
    ] as const)
        test(`contours of ${images[1]} matched to ${images[0]}`, async ({
            page,
            carta,
        }, testInfo) => {
            await loadMatched(page, carta, images);
            await showChannel(page, CHANNEL.ramp);
            // Straight vertical lines, one of each image.
            const columns = [39.25, 59.25];
            const thickness = 3;
            for (const frame of [0, 1])
                await plotContour(
                    page,
                    frame,
                    -(columns[frame] + 1),
                    thickness,
                    'None',
                );
            await settle(page);
            const exported = await exportAll(page, testInfo, 'contour-width');
            for (const index of [0, 1]) {
                const panel = await panelOf(page, index, images[0]);
                for (const source of [0, 1])
                    for (const [format, image] of drawn(exported)) {
                        const top = Math.ceil(at(panel, 0, 80).y);
                        const bottom = Math.floor(at(panel, 0, 15).y);
                        const { x } = at(panel, columns[source], 0);
                        let sum = 0;
                        for (let y = top; y < bottom; y++)
                            for (let dx = -10; dx <= 10; dx++)
                                sum += image.get(x + dx, y);
                        const width = sum / (bottom - top);
                        const label = `${format}: contour of ${images[source]} in panel ${index}`;
                        console.log(label, width.toFixed(3));
                        expect
                            .soft(
                                Math.abs(width - thickness),
                                `${label}: ${width.toFixed(3)} px wide instead of ${thickness}`,
                            )
                            .toBeLessThan(0.5);
                    }
            }
        });
});

test.describe('Contour dashes and ends', () => {
    // A dash is 12 px and a gap 4 px at 100 % zoom. They grow with the zoom,
    // and shrink by a factor of 3 each time the zoom passes a power of 3.
    const dashes = [
        { zoom: 4, dash: 16, gap: 16 / 3 },
        { zoom: 6, dash: 24, gap: 8 },
    ];

    async function checkDashes(
        page: Page,
        carta: PlaywrightDevPage,
        testInfo: TestInfo,
        { zoom, dash, gap }: (typeof dashes)[number],
        resolution: number,
    ) {
        await carta.loadImage(FINE);
        await showChannel(page, CHANNEL.ramp);
        await carta.setZoom(0, zoom);
        await plotContour(page, 0, -40.25, 3, 'Dashed');
        await settle(page);
        const panel = await panelOf(page, 0);
        const x = at(panel, 39.25, 0).x * resolution;
        const top = Math.ceil(at(panel, 0, 94).y * resolution);
        const bottom = Math.floor(at(panel, 0, 1).y * resolution);
        for (const [format, image] of drawn(
            await exportAll(page, testInfo, 'dashes', resolution),
        )) {
            const runs: { ink: boolean; length: number }[] = [];
            for (let y = top; y < bottom; y++) {
                const ink = image.get(x, y) > 0.5;
                const last = runs.at(-1);
                if (last?.ink === ink) last.length++;
                else runs.push({ ink, length: 1 });
            }
            // The first and last runs are cut.
            const whole = runs.slice(1, -1);
            // In screen pixels.
            const mean = (ink: boolean) => {
                const part = whole.filter((run) => run.ink === ink);
                return (
                    part.reduce((sum, run) => sum + run.length, 0) /
                    part.length /
                    resolution
                );
            };
            console.log(
                format,
                `zoom ${zoom}`,
                `${resolution}00%`,
                JSON.stringify(whole.map((run) => run.length)),
            );
            expect.soft(whole.length, `${format} dashes`).toBeGreaterThan(10);
            expect
                .soft(Math.abs(mean(true) - dash), `${format} dash length`)
                .toBeLessThan(0.75);
            expect
                .soft(Math.abs(mean(false) - gap), `${format} gap length`)
                .toBeLessThan(0.75);
        }
    }

    for (const size of dashes) {
        test(`dashes of a negative contour at zoom ${size.zoom}`, async ({
            page,
            carta,
        }, testInfo) => {
            await checkDashes(page, carta, testInfo, size, 1);
        });

        test(`dashes keep their size in a 200% export at zoom ${size.zoom}`, async ({
            page,
            carta,
        }, testInfo) => {
            // CARTA defect (CARTAvis/carta-frontend#3152):
            // an export multiplies both pixelRatio and the zoom
            // level by its resolution, and ContourViewComponent.tsx (DashLength)
            // and getContourDashLength in imageViewSvgExport.ts use both. At
            // zoom 4, a dash is 32 screen pixels instead of 16, and at zoom 6,
            // 16 instead of 24. Remove test.fail when the dashes of an export
            // match the screen at each resolution.
            test.fail();
            await checkDashes(page, carta, testInfo, size, 2);
        });
    }

    test('a contour that leaves the image stays open', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage(FINE);
        await showChannel(page, CHANNEL.parabola);
        await carta.setZoom(0, 6);
        await plotContour(page, 0, 40, 4, 'None');
        await settle(page);
        const panel = await panelOf(page, 0);
        const exported = await exportAll(page, testInfo, 'open-contour');
        for (const [format, image] of drawn(exported)) {
            for (let u = 14; u <= 82; u += 4) {
                const { x, y } = at(panel, u, 40 + (u - 48) ** 2 / 24);
                expect
                    .soft(image.get(x, y), `${format} contour at u = ${u}`)
                    .toBeGreaterThan(0.5);
            }
            // Both ends are on the top edge. A closing line would run between
            // them, where there is no contour.
            const from = at(panel, 20, 97);
            const to = at(panel, 76, 85);
            let ink = 0;
            for (let y = from.y; y < to.y; y++)
                for (let x = from.x; x < to.x; x++) ink += image.get(x, y);
            expect
                .soft(ink, `${format} ink between the ends of the contour`)
                .toBe(0);
        }
        const paths = Array.from(
            exported.svg.matchAll(/<path[^>]*\sd="([^"]*)"[^>]*>/g),
        ).filter(([path]) => /rgba?\(0, 255, 0/.test(path));
        expect(paths.length, 'contour paths in the SVG').toBe(1);
        expect(paths[0][1], 'the contour path').not.toContain('Z');
    });

    test('a closed contour has no gap', async ({ page, carta }, testInfo) => {
        await carta.loadImage(FINE);
        await showChannel(page, CHANNEL.cone);
        await carta.setZoom(0, 6);
        await plotContour(page, 0, 30, 4, 'None');
        await settle(page);
        const panel = await panelOf(page, 0);
        for (const [format, image] of drawn(
            await exportAll(page, testInfo, 'closed-contour'),
        )) {
            // Along the circle, about two samples per pixel.
            const gaps: number[] = [];
            for (let angle = 0; angle < 360; angle += 0.15) {
                const radians = (angle * Math.PI) / 180;
                let most = 0;
                // The vertices are rounded to 1/4 image pixel, 1.5 px here.
                for (let offset = -0.35; offset <= 0.35; offset += 0.05) {
                    const { x, y } = at(
                        panel,
                        47.2 + (30 + offset) * Math.cos(radians),
                        46.8 + (30 + offset) * Math.sin(radians),
                    );
                    most = Math.max(most, image.get(x, y));
                }
                if (most < 0.75) gaps.push(angle);
            }
            console.log(format, 'gaps', JSON.stringify(gaps));
            expect.soft(gaps, `${format} angles with a gap`).toEqual([]);
        }
    });

    test('a contour covers the grid where they cross', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage(FINE);
        await showChannel(page, CHANNEL.cone);
        await carta.setZoom(0, 6);
        await plotContour(page, 0, 30, 4, 'None');
        await page.evaluate(() => {
            const { grid } = (window as any).app.overlaySettings;
            grid.setCustomColor(true);
            grid.setColor('#ff0000');
            grid.setWidth(4);
        });
        await settle(page);
        const alone = drawn(await exportAll(page, testInfo, 'contour-only'));
        await page.evaluate(() =>
            (window as any).app.overlaySettings.grid.setVisible(true),
        );
        await settle(page);
        const crossed = drawn(await exportAll(page, testInfo, 'with-grid'));
        const panel = await panelOf(page, 0);
        const from = at(panel, 1, 94);
        const to = at(panel, 94, 1);
        for (const [index, [format, contour]] of alone.entries()) {
            const both = crossed[index][1];
            const grid = await page.evaluate(
                async ({ base64, from, to }) => {
                    const image = new Image();
                    image.src = `data:image/png;base64,${base64}`;
                    await image.decode();
                    const canvas = document.createElement('canvas');
                    canvas.width = image.naturalWidth;
                    canvas.height = image.naturalHeight;
                    const context = canvas.getContext('2d')!;
                    context.drawImage(image, 0, 0);
                    const { data } = context.getImageData(
                        from.x,
                        from.y,
                        to.x - from.x,
                        to.y - from.y,
                    );
                    let red = 0;
                    for (let i = 0; i < data.length; i += 4)
                        if (data[i] > 200 && data[i + 1] < 60) red++;
                    return red;
                },
                {
                    base64: (
                        await readFile(
                            testInfo.outputPath(
                                [
                                    'with-grid.png',
                                    'with-grid-svg.png',
                                    'with-grid-pdf.png',
                                ][index],
                            ),
                        )
                    ).toString('base64'),
                    from,
                    to,
                },
            );
            // Without the grid, the order would not be tested.
            expect(grid, `${format} grid pixels`).toBeGreaterThan(1000);
            let covered = 0;
            for (let y = from.y; y < to.y; y++)
                for (let x = from.x; x < to.x; x++)
                    if (contour.get(x, y) > 0.98 && both.get(x, y) < 0.9)
                        covered++;
            console.log(format, 'grid pixels', grid, 'covered', covered);
            expect
                .soft(covered, `${format} contour pixels under the grid`)
                .toBe(0);
        }
    });
});
