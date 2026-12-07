import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { test as base, expect, type Page, type TestInfo } from '../fixtures';
import {
    PlaywrightDevPage,
    fixtureBrowserPath,
    generateButton,
    pvCutDropdown,
} from '../utilities';

// Compares the SVG and PDF exports of the image view with the PNG export.
// The PNG export composites the canvases that the user sees, so it is the
// reference for what is on the screen. The SVG is drawn by the browser at the
// PNG size, and the PDF by pdftocairo at 72 dpi, so that one PDF point is one
// pixel. pdftocairo draws an image at its pixels. pdftoppm resamples it, so
// each image pixel spreads to the next one. Text and lines are anti-aliased differently, so a pixel only counts
// as different when no pixel within `radius` of it in the other image matches.

const test = base.extend<{ carta: PlaywrightDevPage }>({
    carta: async ({ page }, use) => {
        page.setDefaultTimeout(20_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.setTestPreferences();
        // One panel, so that the first panel shows the active image.
        await page.evaluate(() =>
            (window as any).app.widgetsStore.setImageMultiPanelEnabled(false),
        );
        await use(carta);
    },
});

test.setTimeout(120_000);

type Rect = { x: number; y: number; width: number; height: number };

type Comparison = {
    width: number;
    height: number;
    otherWidth: number;
    otherHeight: number;
    different: number;
    total: number;
    ratio: number;
    box: Rect | null;
    diff: string;
};

type Exported = { png: Buffer; other: Buffer; otherPng: Buffer };

async function setVectorFormat(page: Page, format: 'svg' | 'pdf') {
    await page.evaluate(async (value) => {
        const app = (window as any).app;
        await app.preferenceStore.setPreference('vectorGraphicFormat', value);
    }, format);
}

async function download(
    page: Page,
    button: 'PNG' | 'SVG' | 'PDF',
    path: string,
) {
    // Call the functions behind the PNG, SVG and PDF buttons of the export
    // menu. The menu is hard to reach while a widget resizes the viewer.
    const downloadPromise = page.waitForEvent('download');
    await page.evaluate((button) => {
        const app = (window as any).app;
        if (button === 'PNG') app.exportImage(1);
        else if (button === 'SVG') app.exportSvgImage(1);
        else app.exportPdfImage(1);
    }, button);
    const file = await downloadPromise;
    await file.saveAs(path);
    return readFile(path);
}

// Exports the PNG and the SVG or PDF of the same view, and turns the SVG or PDF
// into a PNG for the comparison.
async function exportBoth(
    page: Page,
    testInfo: TestInfo,
    name: string,
    format: 'svg' | 'pdf',
): Promise<Exported> {
    await setVectorFormat(page, format);
    const png = await download(page, 'PNG', testInfo.outputPath(`${name}.png`));
    const otherPath = testInfo.outputPath(`${name}.${format}`);
    const other = await download(
        page,
        format === 'svg' ? 'SVG' : 'PDF',
        otherPath,
    );
    let otherPng: Buffer;
    if (format === 'pdf') {
        const prefix = testInfo.outputPath(`${name}-pdf`);
        execFileSync('pdftocairo', [
            '-r',
            '72',
            '-png',
            '-singlefile',
            otherPath,
            prefix,
        ]);
        otherPng = await readFile(`${prefix}.png`);
    } else {
        otherPng = await rasterizeSvg(page, other.toString('utf8'), png);
        await writeFile(testInfo.outputPath(`${name}-svg.png`), otherPng);
    }
    return { png, other, otherPng };
}

function pngSize(png: Buffer) {
    return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

// Draws the SVG in the browser at the size of the PNG export.
async function rasterizeSvg(page: Page, svg: string, png: Buffer) {
    const { width, height } = pngSize(png);
    const dataUrl = await page.evaluate(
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
            return canvas.toDataURL('image/png');
        },
        { svg, width, height },
    );
    return Buffer.from(dataUrl.split(',')[1], 'base64');
}

// Counts the pixels that differ between two PNGs, inside `area` if given.
async function compare(
    page: Page,
    reference: Buffer,
    other: Buffer,
    options: { tolerance?: number; radius?: number; area?: Rect } = {},
): Promise<Comparison> {
    return page.evaluate(
        async ({ reference, other, tolerance, radius, area }) => {
            const load = async (base64: string) => {
                const image = new Image();
                image.src = `data:image/png;base64,${base64}`;
                await image.decode();
                const canvas = document.createElement('canvas');
                canvas.width = image.naturalWidth;
                canvas.height = image.naturalHeight;
                const context = canvas.getContext('2d')!;
                context.drawImage(image, 0, 0);
                return {
                    width: canvas.width,
                    height: canvas.height,
                    data: context.getImageData(
                        0,
                        0,
                        canvas.width,
                        canvas.height,
                    ).data,
                };
            };
            const a = await load(reference);
            const b = await load(other);
            const width = Math.min(a.width, b.width);
            const height = Math.min(a.height, b.height);
            const close = (i: number, j: number) =>
                Math.abs(a.data[i] - b.data[j]) <= tolerance &&
                Math.abs(a.data[i + 1] - b.data[j + 1]) <= tolerance &&
                Math.abs(a.data[i + 2] - b.data[j + 2]) <= tolerance &&
                Math.abs(a.data[i + 3] - b.data[j + 3]) <= tolerance;
            // A pixel matches when a pixel near it in the other image is close.
            const matches = (x: number, y: number, fromA: boolean) => {
                const i = (y * a.width + x) * 4;
                const j = (y * b.width + x) * 4;
                if (close(i, j)) return true;
                for (let dy = -radius; dy <= radius; dy++) {
                    for (let dx = -radius; dx <= radius; dx++) {
                        const nx = x + dx;
                        const ny = y + dy;
                        if (nx < 0 || ny < 0 || nx >= width || ny >= height)
                            continue;
                        if (fromA) {
                            if (close(i, (ny * b.width + nx) * 4)) return true;
                        } else if (close((ny * a.width + nx) * 4, j)) {
                            return true;
                        }
                    }
                }
                return false;
            };
            const x0 = area ? Math.max(0, area.x) : 0;
            const y0 = area ? Math.max(0, area.y) : 0;
            const x1 = area ? Math.min(width, area.x + area.width) : width;
            const y1 = area ? Math.min(height, area.y + area.height) : height;
            const diffCanvas = document.createElement('canvas');
            diffCanvas.width = width;
            diffCanvas.height = height;
            const diffContext = diffCanvas.getContext('2d')!;
            const diff = diffContext.createImageData(width, height);
            let different = 0;
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            for (let y = y0; y < y1; y++) {
                for (let x = x0; x < x1; x++) {
                    const k = (y * width + x) * 4;
                    const i = (y * a.width + x) * 4;
                    const gray =
                        (a.data[i] + a.data[i + 1] + a.data[i + 2]) / 12;
                    diff.data[k] = gray;
                    diff.data[k + 1] = gray;
                    diff.data[k + 2] = gray;
                    diff.data[k + 3] = 255;
                    if (!matches(x, y, true) || !matches(x, y, false)) {
                        different++;
                        diff.data[k] = 255;
                        diff.data[k + 1] = 0;
                        diff.data[k + 2] = 0;
                        minX = Math.min(minX, x);
                        minY = Math.min(minY, y);
                        maxX = Math.max(maxX, x);
                        maxY = Math.max(maxY, y);
                    }
                }
            }
            diffContext.putImageData(diff, 0, 0);
            const total = (x1 - x0) * (y1 - y0);
            return {
                width: a.width,
                height: a.height,
                otherWidth: b.width,
                otherHeight: b.height,
                different,
                total,
                ratio: different / total,
                box: different
                    ? {
                          x: minX,
                          y: minY,
                          width: maxX - minX + 1,
                          height: maxY - minY + 1,
                      }
                    : null,
                diff: diffCanvas.toDataURL('image/png'),
            };
        },
        {
            reference: reference.toString('base64'),
            other: other.toString('base64'),
            tolerance: options.tolerance ?? 24,
            radius: options.radius ?? 1,
            area: options.area,
        },
    );
}

async function attachDiff(
    testInfo: TestInfo,
    name: string,
    result: Comparison,
) {
    const path = testInfo.outputPath(`${name}-diff.png`);
    await writeFile(path, Buffer.from(result.diff.split(',')[1], 'base64'));
    await testInfo.attach(`${name}-diff`, { path, contentType: 'image/png' });
    const { diff, ...summary } = result;
    console.log(name, JSON.stringify(summary));
}

type Layout = {
    raster: Rect;
    colorbar: Rect | null;
    width: number;
    height: number;
};

// The raster and colorbar areas of the first panel, in export pixels.
async function layout(page: Page): Promise<Layout> {
    return page.evaluate(() => {
        const app = (window as any).app;
        const ratio = app.pixelRatio;
        const panel = document
            .getElementById('image-panel-0-0')!
            .getBoundingClientRect();
        const frame = app.activeFrame;
        const padding = frame.overlayStore.padding;
        const stage = document.querySelector(
            '#image-panel-0-0 .colorbar-stage',
        );
        const box = stage?.getBoundingClientRect();
        return {
            raster: {
                x: Math.round(padding.left * ratio),
                y: Math.round(padding.top * ratio),
                width: Math.round(frame.renderWidth * ratio),
                height: Math.round(frame.renderHeight * ratio),
            },
            colorbar: box
                ? {
                      x: Math.round((box.left - panel.left) * ratio),
                      y: Math.round((box.top - panel.top) * ratio),
                      width: Math.round(box.width * ratio),
                      height: Math.round(box.height * ratio),
                  }
                : null,
            width: Math.round(panel.width * ratio),
            height: Math.round(panel.height * ratio),
        };
    });
}

// The ids of the layer groups of the first panel, in drawing order, and the
// font families of the region text.
async function svgStructure(page: Page, svg: string) {
    return page.evaluate((svg) => {
        const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
        // Ids are made unique as `panel-0-0-<layer>-<n>`.
        const layerName = (id: string | null) =>
            id?.replace(/^panel-0-0-/, '').replace(/-\d+$/, '') ?? '';
        const panel = Array.from(doc.querySelectorAll('g[id]')).find(
            (group) => layerName(group.getAttribute('id')) === 'panel-0-0',
        );
        const layers = Array.from(panel?.children ?? [])
            .map(
                (child) => layerName(child.getAttribute('id')) || child.tagName,
            )
            .filter((id) => id !== 'defs');
        const fonts = Array.from(doc.querySelectorAll('g[id] text'))
            .filter((text) =>
                /regions/.test(
                    layerName(
                        text.closest('g[id*="regions"]')?.getAttribute('id') ??
                            null,
                    ),
                ),
            )
            .map((text) => text.getAttribute('font-family'));
        const hasColorbar = Array.from(doc.querySelectorAll('[id]')).some(
            (element) => layerName(element.getAttribute('id')) === 'colorbar',
        );
        return { layers, fonts, hasColorbar };
    }, svg);
}

// Samples the colorbar gradient down the column with the most colors in the
// reference, and returns the samples of both images.
async function colorbarSamples(
    page: Page,
    reference: Buffer,
    other: Buffer,
    area: Rect,
) {
    return page.evaluate(
        async ({ reference, other, area }) => {
            const load = async (base64: string) => {
                const image = new Image();
                image.src = `data:image/png;base64,${base64}`;
                await image.decode();
                const canvas = document.createElement('canvas');
                canvas.width = image.naturalWidth;
                canvas.height = image.naturalHeight;
                const context = canvas.getContext('2d')!;
                context.drawImage(image, 0, 0);
                return context.getImageData(0, 0, canvas.width, canvas.height);
            };
            const a = await load(reference);
            const b = await load(other);
            const at = (image: ImageData, x: number, y: number) => {
                const i = (y * image.width + x) * 4;
                return Array.from(image.data.slice(i, i + 3));
            };
            let column = area.x;
            let most = 0;
            for (let x = area.x; x < area.x + area.width; x++) {
                const colors = new Set<string>();
                for (let y = area.y; y < area.y + area.height; y++)
                    colors.add(at(a, x, y).join());
                if (colors.size > most) {
                    most = colors.size;
                    column = x;
                }
            }
            // The rows where the gradient changes, without its border.
            const rows: number[] = [];
            for (let y = area.y; y < area.y + area.height; y++) rows.push(y);
            const inside = rows.filter((y) => {
                const [r, g, bl] = at(a, column, y);
                const [r2, g2, b2] = at(a, column + 1, y);
                return (
                    Math.abs(r - r2) + Math.abs(g - g2) + Math.abs(bl - b2) < 12
                );
            });
            const top = inside[Math.floor(inside.length * 0.05)];
            const bottom = inside[Math.floor(inside.length * 0.95)];
            const samples = [];
            for (let k = 0; k <= 8; k++) {
                const y = Math.round(top + ((bottom - top) * k) / 8);
                samples.push({
                    y,
                    reference: at(a, column, y),
                    other: at(b, column, y),
                });
            }
            return { column, samples };
        },
        {
            reference: reference.toString('base64'),
            other: other.toString('base64'),
            area,
        },
    );
}

type Check = {
    name: string;
    area?: Rect;
    tolerance?: number;
    radius?: number;
    maxRatio: number;
};

type SceneResult = {
    format: 'svg' | 'pdf';
    exported: Exported;
    results: Record<string, Comparison>;
};

// Exports the scene as PNG and as SVG and PDF, and compares each area.
async function compareScene(
    page: Page,
    testInfo: TestInfo,
    scene: string,
    checks: (layout: Layout) => Check[],
    formats: Array<'svg' | 'pdf'> = ['svg', 'pdf'],
) {
    const view = await layout(page);
    const scenes: SceneResult[] = [];
    for (const format of formats) {
        const exported = await exportBoth(
            page,
            testInfo,
            `${scene}-${format}`,
            format,
        );
        const results: Record<string, Comparison> = {};
        for (const check of checks(view)) {
            const result = await compare(
                page,
                exported.png,
                exported.otherPng,
                check,
            );
            results[check.name] = result;
            await attachDiff(
                testInfo,
                `${scene}-${format}-${check.name}`,
                result,
            );
            expect
                .soft(
                    result.ratio,
                    `${format.toUpperCase()} ${check.name}: share of pixels unlike the PNG export`,
                )
                .toBeLessThanOrEqual(check.maxRatio);
        }
        expect
            .soft(
                results[Object.keys(results)[0]].otherWidth,
                `${format} width`,
            )
            .toBe(view.width);
        expect
            .soft(
                results[Object.keys(results)[0]].otherHeight,
                `${format} height`,
            )
            .toBe(view.height);
        scenes.push({ format, exported, results });
    }
    return { view, scenes };
}

// The share of pixels that may differ from the PNG export. The limits come
// from the layers that the SVG export already matches: vectors, catalogs and
// the AST grid inside the image differ by at most 0.03 %, from anti-aliasing.
// Text outside the image adds a little more. The PDF has the same limits,
// because it should look like the screen too.
const GRAPHICS_LIMIT = 0.0005;
const VIEW_LIMIT = 0.001;

const wholeView = (maxRatio = VIEW_LIMIT): Check => ({
    name: 'view',
    maxRatio,
});
const rasterArea = (view: Layout, maxRatio = GRAPHICS_LIMIT): Check => ({
    name: 'image',
    area: view.raster,
    maxRatio,
});
const colorbarArea = (view: Layout, maxRatio = VIEW_LIMIT): Check => ({
    name: 'colorbar',
    area: view.colorbar!,
    maxRatio,
});

async function settle(page: Page) {
    await page.waitForTimeout(500);
    await page.evaluate(async () => {
        await (window as any).app.waitForImageData?.();
    });
    await page.waitForTimeout(500);
}

async function applyVectors(page: Page, angle: string, intensity: string) {
    const dialog = page.getByTestId('vector-dialog');
    await page.getByTestId('vector-dialog-button').click();
    await expect(dialog).toBeVisible();
    await dialog
        .getByTestId('vector-field-angular-source-dropdown')
        .selectOption({ label: angle });
    await dialog
        .getByTestId('vector-field-intensity-source-dropdown')
        .selectOption({ label: intensity });
    await dialog.getByTestId('vector-field-styling-tab').click();
    const thickness = dialog.getByTestId('vector-field-line-input');
    await thickness.fill('2');
    await thickness.press('Enter');
    await dialog.getByTestId('vector-field-configuration-tab').click();
    await dialog.getByTestId('vector-field-apply-button').click();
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
    await page.getByTestId('vector-dialog-header-close-button').click();
    await expect(dialog).toBeHidden();
}

test.describe('Vector export matches the screen', () => {
    test('raster colors and the colorbar gradient', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage('M17_SWex.fits');
        await settle(page);
        const { view, scenes } = await compareScene(
            page,
            testInfo,
            'raster',
            (view) => [
                // The raster is embedded as a PNG, so its pixels must be the same.
                {
                    name: 'image',
                    area: view.raster,
                    tolerance: 2,
                    radius: 0,
                    maxRatio: GRAPHICS_LIMIT,
                },
                colorbarArea(view),
                wholeView(),
            ],
        );
        for (const { format, exported } of scenes) {
            const { samples } = await colorbarSamples(
                page,
                exported.png,
                exported.otherPng,
                view.colorbar!,
            );
            console.log(format, 'colorbar', JSON.stringify(samples));
            for (const sample of samples)
                for (let c = 0; c < 3; c++)
                    expect
                        .soft(
                            Math.abs(sample.reference[c] - sample.other[c]),
                            `${format.toUpperCase()} colorbar at y=${sample.y}: ${sample.other} instead of ${sample.reference}`,
                        )
                        .toBeLessThanOrEqual(8);
        }
    });

    test('AST grid, ticks and labels', async ({ page, carta }, testInfo) => {
        await carta.loadImage('M17_SWex.fits');
        await page.evaluate(() =>
            (window as any).app.overlaySettings.grid.setVisible(true),
        );
        await settle(page);
        await compareScene(page, testInfo, 'ast', (view) => [
            wholeView(),
            rasterArea(view),
        ]);
    });

    test('contours are drawn above the AST grid', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage('M17_SWex.fits');
        await page.evaluate(() =>
            (window as any).app.overlaySettings.grid.setVisible(true),
        );
        await carta.plotContour(0, [0.05, 0.1, 0.2, 0.3]);
        await settle(page);
        const { scenes } = await compareScene(
            page,
            testInfo,
            'contours',
            (view) => [rasterArea(view)],
        );
        const structure = await svgStructure(
            page,
            scenes[0].exported.other.toString('utf8'),
        );
        console.log('layers', JSON.stringify(structure.layers));
        const ast = structure.layers.findIndex((id) => id.startsWith('ast'));
        const contours = structure.layers.findIndex((id) =>
            id.startsWith('contour'),
        );
        expect(contours).toBeGreaterThan(-1);
        expect(contours, `layer order ${structure.layers}`).toBeGreaterThan(
            ast,
        );
    });

    for (const [mode, angle, intensity] of [
        ['lines', 'Computed PA', 'Computed PI'],
        ['blocks', 'None', 'Computed PI'],
    ] as const) {
        test(`vector overlay as ${mode}`, async ({ page, carta }, testInfo) => {
            await carta.loadImage(
                'IRCp10216_sci.spw0.cube.IQUV.manual.pbcor.subimage.fits',
            );
            await applyVectors(page, angle, intensity);
            await settle(page);
            await compareScene(page, testInfo, `vectors-${mode}`, (view) => [
                rasterArea(view),
            ]);
        });
    }

    test('color blending has no colorbar', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.selectMenuItem('File', 'Open Image');
        const dialog = page.getByTestId('file-browser-dialog');
        await dialog.locator('.edit-path-button').click();
        const directory = dialog.getByPlaceholder(
            'Input directory path with respect to the top level folder',
        );
        await directory.fill(fixtureBrowserPath);
        await directory.press('Enter');
        const filter = dialog.getByPlaceholder(
            'Filter by filename with fuzzy search',
        );
        await filter.fill('blend-');
        await filter.press('Enter');
        for (const [index, name] of [
            'blend-red.fits',
            'blend-green.fits',
            'blend-blue.fits',
        ].entries())
            await dialog
                .locator('.filename-cell .cell-text')
                .getByText(name, { exact: true })
                .click(index ? { modifiers: ['ControlOrMeta'] } : {});
        await dialog
            .getByRole('button', {
                name: 'Load with RGB blending',
                exact: true,
            })
            .click();
        await expect(dialog).toBeHidden();
        await settle(page);
        const { scenes } = await compareScene(
            page,
            testInfo,
            'blending',
            () => [wholeView()],
        );
        const structure = await svgStructure(
            page,
            scenes[0].exported.other.toString('utf8'),
        );
        expect(structure.hasColorbar).toBe(false);
    });

    test('regions and annotations', async ({ page, carta }, testInfo) => {
        await carta.loadImage('M17_SWex.fits');
        await page.evaluate(async () => {
            const frame = (window as any).app.activeFrame;
            const set = frame.regionSet;
            const width = frame.frameInfo.fileInfoExtended.width;
            const height = frame.frameInfo.fileInfoExtended.height;
            // Positions as fractions of the image size.
            const add = (type: number, points: number[][], rotation = 0) =>
                set.addRegionAsync(
                    type,
                    points.map(([x, y], index) =>
                        // A second point of a box or an ellipse is its size.
                        index === 1 && [3, 4, 10, 11, 15, 16].includes(type)
                            ? { x: x * width, y: y * height }
                            : { x: x * width, y: y * height },
                    ),
                    rotation,
                    '',
                );
            await add(
                3,
                [
                    [0.25, 0.7],
                    [0.2, 0.1],
                ],
                20,
            );
            await add(
                4,
                [
                    [0.7, 0.7],
                    [0.08, 0.15],
                ],
                30,
            );
            await add(6, [
                [0.15, 0.25],
                [0.3, 0.35],
                [0.25, 0.15],
            ]);
            await add(1, [
                [0.45, 0.2],
                [0.65, 0.35],
            ]);
            await add(0, [[0.8, 0.85]]);
            await add(15, [
                [0.5, 0.9],
                [0.3, 0.06],
            ]);
            await add(16, [
                [0.85, 0.3],
                [0.1, 0.1],
            ]);
            await add(14, [
                [0.2, 0.85],
                [0.45, 0.95],
            ]);
            const text = set.regions.find((r: any) => r.regionType === 15);
            text?.setText?.('Text <&> annotation');
        });
        await settle(page);
        const fonts = await page.evaluate(() =>
            (window as any).app.activeFrame.regionSet.regions
                .filter((r: any) => r.font)
                .map((r: any) => `${r.regionType}:${r.font}`),
        );
        const { scenes } = await compareScene(page, testInfo, 'regions', () => [
            wholeView(),
        ]);
        const structure = await svgStructure(
            page,
            scenes[0].exported.other.toString('utf8'),
        );
        console.log(
            'fonts on screen',
            JSON.stringify(fonts),
            'in SVG',
            JSON.stringify(structure.fonts),
        );
    });

    test('catalog overlay', async ({ page, carta }, testInfo) => {
        await carta.loadImage('cube.fits');
        await carta.selectMenuItem('File', 'Import Catalog');
        const dialog = page.getByTestId('file-browser-dialog');
        await dialog.locator('.edit-path-button').click();
        const directory = dialog.getByPlaceholder(
            'Input directory path with respect to the top level folder',
        );
        await directory.fill(`${fixtureBrowserPath}/catalogs`);
        await directory.press('Enter');
        const filter = dialog.getByRole('textbox', {
            name: 'Filter by filename with fuzzy',
        });
        await filter.fill('cat-sources.fits');
        await filter.press('Enter');
        await dialog
            .getByText('cat-sources.fits', { exact: true })
            .first()
            .click();
        await dialog
            .getByRole('button', { name: 'Load catalog', exact: true })
            .click();
        await expect(dialog).toBeHidden();
        await settle(page);
        await compareScene(page, testInfo, 'catalog', (view) => [
            rasterArea(view),
        ]);
    });

    test('PV image axes', async ({ page, carta }, testInfo) => {
        await carta.loadImage('HD163296_13CO_2-1_subimage.fits');
        await page.getByTestId('line-region-shortcut-button').click();
        await page.locator('.region-stage > .konvajs-content > canvas').click({
            position: { x: 359, y: 242 },
        });
        await carta.selectMenuItem('Widgets', 'PV Generator');
        await pvCutDropdown(page).selectOption({ label: 'Region 1' });
        await generateButton(page).click();
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            '_pv.fits',
            { timeout: 30_000 },
        );
        await settle(page);
        await compareScene(page, testInfo, 'pv', () => [wholeView()]);
    });

    test('channel map', async ({ page, carta }, testInfo) => {
        await carta.loadImage('cube.fits');
        await carta.selectMenuItem('Widgets', 'Channel Map Control');
        await page
            .locator('.channel-map-control-containers .bp6-form-group')
            .filter({ hasText: 'Enable channel map mode' })
            .locator('.bp6-control-indicator')
            .first()
            .click();
        await expect(page.locator('.channel-map-label-span')).toHaveCount(4);
        await settle(page);
        await compareScene(page, testInfo, 'channel-map', () => [wholeView()]);
    });

    test('a thick contour has no gap where it closes', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage('M17_SWex.fits');
        await carta.plotContour(0, [0.1, 0.2]);
        await page.evaluate(() => {
            const config = (window as any).app.activeFrame.contourConfig;
            config.setThickness(5);
        });
        await carta.setZoom(0, 4);
        await settle(page);
        await compareScene(page, testInfo, 'thick-contours', (view) => [
            rasterArea(view),
        ]);
    });

    test('catalog markers keep the screen order against contours', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage('cube.fits');
        await carta.plotContour(0, [-0.5, 0, 0.5, 1, 1.5], 0, 1);
        await page.evaluate(() =>
            (window as any).app.activeFrame.contourConfig.setThickness(4),
        );
        await carta.selectMenuItem('File', 'Import Catalog');
        const dialog = page.getByTestId('file-browser-dialog');
        await dialog.locator('.edit-path-button').click();
        const directory = dialog.getByPlaceholder(
            'Input directory path with respect to the top level folder',
        );
        await directory.fill(`${fixtureBrowserPath}/catalogs`);
        await directory.press('Enter');
        const filter = dialog.getByRole('textbox', {
            name: 'Filter by filename with fuzzy',
        });
        await filter.fill('cat-sources.fits');
        await filter.press('Enter');
        await dialog
            .getByText('cat-sources.fits', { exact: true })
            .first()
            .click();
        await dialog
            .getByRole('button', { name: 'Load catalog', exact: true })
            .click();
        await expect(dialog).toBeHidden();
        await settle(page);
        await compareScene(page, testInfo, 'catalog-contours', (view) => [
            rasterArea(view),
        ]);
    });

    test('a hidden coordinate overlay is not exported', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage('M17_SWex.fits');
        await page.evaluate(() =>
            (window as any).app.overlaySettings.setVisible(false),
        );
        await settle(page);
        // The screen then shows no grid, ticks or labels. The PNG export is
        // blank in this state on dev too, so it cannot be the reference here.
        await expect(
            page.locator('#image-panel-0-0 .overlay-canvas'),
        ).toHaveCount(0);
        await setVectorFormat(page, 'svg');
        const svg = await download(
            page,
            'SVG',
            testInfo.outputPath('hidden-overlay.svg'),
        );
        const structure = await svgStructure(page, svg.toString('utf8'));
        expect(structure.layers, `layers ${structure.layers}`).not.toContain(
            'ast-overlay',
        );
    });

    test('the PDF declares an sRGB color profile', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage('M17_SWex.fits');
        await settle(page);
        await setVectorFormat(page, 'pdf');
        const pdf = await download(
            page,
            'PDF',
            testInfo.outputPath('profile.pdf'),
        );
        const text = pdf.toString('latin1');
        // Without a profile, each viewer shows DeviceRGB colors its own way.
        expect(
            /\/OutputIntents|\/ICCBased/.test(text),
            'an OutputIntent or an ICCBased color space',
        ).toBe(true);
    });
});
