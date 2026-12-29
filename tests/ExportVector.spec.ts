import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { test as base, expect, type Page, type TestInfo } from '../fixtures';
import {
    PlaywrightDevPage,
    fixtureBrowserPath,
    generateButton,
    pvCutDropdown,
} from '../utilities';
import {
    openWorkspace,
    PreferenceStore,
    save,
    WorkspaceDatabase,
} from './helpers/workspace';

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
            (window as any).app.imageViewConfigStore.setMultiPanelEnabled(
                false,
            ),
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
    options: {
        tolerance?: number;
        radius?: number;
        area?: Rect;
        masks?: Rect[];
    } = {},
): Promise<Comparison> {
    return page.evaluate(
        async ({ reference, other, tolerance, radius, area, masks }) => {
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
            const isMasked = (x: number, y: number) =>
                masks.some(
                    (mask) =>
                        x >= mask.x &&
                        x < mask.x + mask.width &&
                        y >= mask.y &&
                        y < mask.y + mask.height,
                );
            let different = 0;
            let masked = 0;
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
                    if (isMasked(x, y)) {
                        // Masked pixels are blue in the diff image.
                        masked++;
                        diff.data[k + 2] = 160;
                        continue;
                    }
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
            const total = (x1 - x0) * (y1 - y0) - masked;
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
            masks: options.masks ?? [],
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
    ends = false,
) {
    return page.evaluate(
        async ({ reference, other, area, ends }) => {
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
            const top = ends
                ? inside[1]
                : inside[Math.floor(inside.length * 0.05)];
            const bottom = ends
                ? inside[inside.length - 2]
                : inside[Math.floor(inside.length * 0.95)];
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
            ends,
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
type TextBox = { text: string; box: Rect };

// Reads the words of a PDF and their boxes, in points, which are pixels here.
function pdfWords(path: string): TextBox[] {
    const html = execFileSync('pdftotext', ['-bbox', path, '-']).toString();
    const unescape = (text: string) =>
        text
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'")
            .replace(/&amp;/g, '&');
    return Array.from(
        html.matchAll(
            /<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g,
        ),
        ([, xMin, yMin, xMax, yMax, text]) => ({
            text: unescape(text),
            box: {
                x: Number(xMin),
                y: Number(yMin),
                width: Number(xMax) - Number(xMin),
                height: Number(yMax) - Number(yMin),
            },
        }),
    );
}

// Reads each text of the SVG export and its box as the browser draws it.
async function svgTexts(page: Page, svg: string): Promise<TextBox[]> {
    return page.evaluate((svg) => {
        const holder = document.createElement('div');
        holder.style.cssText =
            'position: fixed; left: 0; top: 0; visibility: hidden;';
        holder.innerHTML = svg;
        document.body.appendChild(holder);
        const root = holder.querySelector('svg')!;
        // Put a copy of each reused group in place, so that its text has a box.
        root.querySelectorAll('use').forEach((use) => {
            const href =
                use.getAttribute('href') ?? use.getAttribute('xlink:href');
            const source = href && root.querySelector(href);
            if (!source) return;
            const group = document.createElementNS(
                'http://www.w3.org/2000/svg',
                'g',
            );
            group.setAttribute(
                'transform',
                `${use.getAttribute('transform') ?? ''} translate(${use.getAttribute('x') ?? 0},${use.getAttribute('y') ?? 0})`,
            );
            group.appendChild(source.cloneNode(true));
            use.replaceWith(group);
        });
        const origin = root.getBoundingClientRect();
        const texts = Array.from(root.querySelectorAll('text'), (text) => {
            const rect = text.getBoundingClientRect();
            return {
                text: text.textContent ?? '',
                box: {
                    x: rect.x - origin.x,
                    y: rect.y - origin.y,
                    width: rect.width,
                    height: rect.height,
                },
            };
        }).filter((text) => text.text.trim() && text.box.width > 0);
        holder.remove();
        return texts;
    }, svg);
}

function grow(box: Rect, margin: number): Rect {
    return {
        x: Math.floor(box.x - margin),
        y: Math.floor(box.y - margin),
        width: Math.ceil(box.width + 2 * margin),
        height: Math.ceil(box.height + 2 * margin),
    };
}

// The PDF draws text in a base-14 font, and the screen in the browser's font.
// So the pixel checks leave out the text of both, and this check compares the
// words and their places with the SVG instead.
function checkPdfText(words: TextBox[], texts: TextBox[], view: Layout) {
    // A text that the edge of the view cuts is cut in the PDF too, and
    // pdftotext leaves out the part outside the page.
    const isInside = ({ box }: TextBox) =>
        box.x >= 0 &&
        box.y >= 0 &&
        box.x + box.width <= view.width &&
        box.y + box.height <= view.height;
    const cut = texts.filter((text) => !isInside(text));
    words = words.filter(
        ({ box }) =>
            !cut.some((text) => {
                const x = box.x + box.width / 2;
                const y = box.y + box.height / 2;
                return (
                    x >= text.box.x &&
                    x <= text.box.x + text.box.width &&
                    y >= text.box.y &&
                    y <= text.box.y + text.box.height
                );
            }),
    );
    const svgWords = texts.filter(isInside).flatMap(({ text, box }) =>
        text
            .split(/\s+/)
            .filter(Boolean)
            .map((word) => ({ text: word, box })),
    );
    const remaining = [...svgWords];
    const misplaced: string[] = [];
    const extra: string[] = [];
    for (const word of words) {
        const centre = {
            x: word.box.x + word.box.width / 2,
            y: word.box.y + word.box.height / 2,
        };
        const index = remaining.findIndex(({ text, box }) => {
            const margin = Math.max(4, box.width * 0.15);
            return (
                text === word.text &&
                centre.x >= box.x - margin &&
                centre.x <= box.x + box.width + margin &&
                centre.y >= box.y - margin &&
                centre.y <= box.y + box.height + margin
            );
        });
        if (index >= 0) remaining.splice(index, 1);
        else if (svgWords.some(({ text }) => text === word.text))
            misplaced.push(word.text);
        else extra.push(word.text);
    }
    expect.soft(extra, 'PDF words that the SVG does not have').toEqual([]);
    expect.soft(misplaced, 'PDF words away from their SVG text').toEqual([]);
    expect
        .soft(
            remaining.map(({ text }) => text),
            'SVG words missing from the PDF',
        )
        .toEqual([]);
}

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
        let masks: Rect[] = [];
        if (format === 'pdf') {
            const svg =
                scenes.find((scene) => scene.format === 'svg')?.exported
                    .other ??
                (await download(
                    page,
                    'SVG',
                    testInfo.outputPath(`${scene}-text.svg`),
                ));
            const words = pdfWords(testInfo.outputPath(`${scene}-pdf.pdf`));
            const texts = await svgTexts(page, svg.toString('utf8'));
            checkPdfText(words, texts, view);
            masks = [...words, ...texts].map(({ box }) => grow(box, 2));
        }
        const results: Record<string, Comparison> = {};
        for (const check of checks(view)) {
            const result = await compare(
                page,
                exported.png,
                exported.otherPng,
                {
                    ...check,
                    masks,
                },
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
            .toBe(results[Object.keys(results)[0]].width);
        expect
            .soft(
                results[Object.keys(results)[0]].otherHeight,
                `${format} height`,
            )
            .toBe(results[Object.keys(results)[0]].height);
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
// The screen draws contours and catalog markers in shaders, with harder edges
// than the anti-aliasing of an SVG or PDF reader. The edge pixels differ in
// color but not in place, so these checks allow more color difference.
const shaderArea = (view: Layout, maxRatio = GRAPHICS_LIMIT): Check => ({
    ...rasterArea(view, maxRatio),
    tolerance: 64,
});
const colorbarArea = (view: Layout, maxRatio = VIEW_LIMIT): Check => ({
    name: 'colorbar',
    area: view.colorbar!,
    maxRatio,
});

// Imports a catalog over an image and plots its sources: by default,
// catalog-sky.vot over catalog-image.fits, with four of its five sources inside
// the 16 by 16 image.
async function plotCatalog(
    page: Page,
    carta: PlaywrightDevPage,
    {
        image = 'catalog-image.fits',
        catalog = 'catalog-sky.vot',
        sources = 4,
        imageSize = 16,
    } = {},
) {
    await carta.loadImage(`catalogs/${image}`);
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
    await filter.fill(catalog);
    await filter.press('Enter');
    await dialog.getByText(catalog, { exact: true }).first().click();
    await dialog
        .getByRole('button', { name: 'Load catalog', exact: true })
        .click();
    await expect(dialog).toBeHidden();
    await page.getByTestId('catalog-plot-button').click();
    await expect
        .poll(() =>
            page.evaluate((size) => {
                const store = (window as any).app.catalogStore;
                const id = store.activeCatalogFiles.at(-1);
                const { x, y } = store.catalogGLData.get(id) ?? {};
                return Array.from((x ?? []) as Float32Array).filter(
                    (value, i) =>
                        value >= 0 && value < size && y[i] >= 0 && y[i] < size,
                ).length;
            }, imageSize),
        )
        .toBe(sources);
    await carta.closeWidget('catalog-overlay');
}

// Sets the shape of the plotted catalog, with sources 30 px wide by default.
async function setCatalogShape(
    page: Page,
    shape: number,
    size = 30,
    thickness = 2,
) {
    await page.evaluate(
        ({ shape, size, thickness }) => {
            const store = [
                ...(
                    window as any
                ).app.catalogStore.catalogDisplayStores.values(),
            ][0];
            store.setCatalogShape(shape);
            store.setCatalogSize(size);
            store.setThickness(thickness);
        },
        { shape, size, thickness },
    );
}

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

// Plots contours of one image. applyContours works on the contour data source,
// so it is set to that image first.
async function plotContourOf(
    page: Page,
    carta: PlaywrightDevPage,
    frame: number,
    levels: number[],
    smoothMode?: number,
    smoothFactor?: number,
) {
    await page.evaluate((frame) => {
        const app = (window as any).app;
        app.setContourDataSource(app.frames[frame]);
    }, frame);
    await carta.plotContour(frame, levels, smoothMode, smoothFactor);
}

// Finds contour lines in the SVG that look closed but are drawn open. Such a
// line starts and ends inside the image, away from its edges, so it is a loop.
// A loop without `Z` shows a gap or a notch where it closes.
async function openLoops(page: Page, svg: string, view: Layout) {
    return page.evaluate(
        ({ svg, raster }) => {
            const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
            const paths = Array.from(
                doc.querySelectorAll('g[id*="contour"] path'),
            );
            const open: string[] = [];
            let loops = 0;
            const inside = (x: number, y: number) =>
                x > raster.x + 3 &&
                x < raster.x + raster.width - 3 &&
                y > raster.y + 3 &&
                y < raster.y + raster.height - 3;
            for (const path of paths) {
                const d = path.getAttribute('d') ?? '';
                for (const sub of d.split(/(?=M)/)) {
                    const points = Array.from(
                        sub.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g),
                        ([, x, y]) => [Number(x), Number(y)],
                    );
                    if (points.length < 3) continue;
                    const [x0, y0] = points[0];
                    const [x1, y1] = points[points.length - 1];
                    if (/Z\s*$/.test(sub)) {
                        loops++;
                        continue;
                    }
                    if (inside(x0, y0) && inside(x1, y1))
                        open.push(
                            `${points.length} points from ${x0},${y0} to ${x1},${y1}`,
                        );
                }
            }
            return { loops, open };
        },
        { svg, raster: view.raster },
    );
}

// Finds the lines of text in a band of each image and returns how far each
// line of the other image lies from the same line of the reference, across the
// reading direction. A line is a run of rows (or columns, for `vertical`) with
// text ink. The PDF draws text in another font, so the place along the line
// can differ, but the padding across it should not.
async function textLineOffsets(
    page: Page,
    reference: Buffer,
    other: Buffer,
    band: Rect,
    vertical: boolean,
) {
    return page.evaluate(
        async ({ reference, other, band, vertical }) => {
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
            // Ink of the blue text, weighted by how dark it is.
            const profile = (image: ImageData) => {
                const length = vertical ? band.width : band.height;
                const weights = new Array(length).fill(0);
                for (let y = band.y; y < band.y + band.height; y++) {
                    for (let x = band.x; x < band.x + band.width; x++) {
                        const i = (y * image.width + x) * 4;
                        const [r, g, b] = image.data.slice(i, i + 3);
                        // The axis blue has more green than red. The colormap
                        // purples have less, so the colorbar does not count.
                        if (b - r > 40 && g - r > 20)
                            weights[vertical ? x - band.x : y - band.y] +=
                                (255 - r) / 255;
                    }
                }
                return weights;
            };
            const lines = (weights: number[]) => {
                const found: { start: number; centre: number }[] = [];
                let start = -1;
                for (let k = 0; k <= weights.length; k++) {
                    const inked = k < weights.length && weights[k] > 0.5;
                    if (inked && start < 0) start = k;
                    if (!inked && start >= 0) {
                        let sum = 0;
                        let moment = 0;
                        for (let m = start; m < k; m++) {
                            sum += weights[m];
                            moment += m * weights[m];
                        }
                        // Lines of 3 or more pixels are text, not tick marks.
                        if (k - start >= 3)
                            found.push({ start, centre: moment / sum });
                        start = -1;
                    }
                }
                return found;
            };
            const a = lines(profile(await load(reference)));
            const b = lines(profile(await load(other)));
            return a.map((line) => {
                const match = b.reduce(
                    (best, candidate) =>
                        Math.abs(candidate.centre - line.centre) <
                        Math.abs(best.centre - line.centre)
                            ? candidate
                            : best,
                    b[0],
                );
                return match ? match.centre - line.centre : Infinity;
            });
        },
        {
            reference: reference.toString('base64'),
            other: other.toString('base64'),
            band,
            vertical,
        },
    );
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
            (view) => [shaderArea(view)],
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
        expect(ast, 'the grid is in the SVG').toBeGreaterThan(-1);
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

    // The values of CatalogOverlayShape.
    const catalogShapes = {
        box: 1,
        'filled circle': 2,
        circle: 3,
        hexagon: 5,
        rhomb: 7,
        'triangle up': 9,
        ellipse: 11,
        'triangle down': 13,
        'hexagon 2': 15,
        cross: 16,
        x: 18,
        'line segment': 20,
    };
    test('catalog markers of every shape', async ({
        page,
        carta,
    }, testInfo) => {
        test.setTimeout(600_000);
        await plotCatalog(page, carta);
        for (const [name, shape] of Object.entries(catalogShapes)) {
            await setCatalogShape(page, shape);
            await settle(page);
            await compareScene(
                page,
                testInfo,
                `catalog-${name.replace(' ', '-')}`,
                (view) => [shaderArea(view)],
                ['svg'],
            );
        }
        // With a line wider than half the marker, the screen fills the marker. Triangles double
        // the thickness, so a thickness of 10 is wider than the whole 16 px marker.
        for (const name of [
            'box',
            'circle',
            'hexagon',
            'rhomb',
            'triangle up',
            'triangle down',
        ] as const) {
            await setCatalogShape(page, catalogShapes[name], 16, 10);
            await settle(page);
            await compareScene(
                page,
                testInfo,
                `catalog-thick-${name.replace(' ', '-')}`,
                // Solid markers have few edge pixels, so a flipped triangle stands out.
                (view) => [shaderArea(view, 0.0002)],
                ['svg'],
            );
        }
        await setCatalogShape(page, catalogShapes.box);
        await settle(page);
        await compareScene(
            page,
            testInfo,
            'catalog-pdf',
            (view) => [shaderArea(view)],
            ['pdf'],
        );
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

    test('channel map labels stay inside narrow cells', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage('cube.fits');
        await carta.selectMenuItem('Widgets', 'Channel Map Control');
        await page
            .locator('.channel-map-control-containers .bp6-form-group')
            .filter({ hasText: 'Enable channel map mode' })
            .locator('.bp6-control-indicator')
            .first()
            .click();
        const labels = page.locator('.channel-map-label-span');
        await expect(labels).toHaveCount(4);
        await settle(page);
        // Isolate one long label in a narrow viewport without resizing the raster.
        await page.addStyleTag({
            content:
                '.channel-map-label-span[data-narrow] {width: 48px !important; color: #ff00ff !important; font-size: 20px !important;}',
        });
        const right = await labels.first().evaluate((label: HTMLElement) => {
            label.dataset.narrow = 'true';
            label.firstElementChild!.textContent = '12345678901234567890';
            return (
                (label.offsetLeft + label.clientLeft + label.clientWidth) *
                devicePixelRatio
            );
        });
        for (const format of ['svg', 'pdf'] as const) {
            const { png, otherPng } = await exportBoth(
                page,
                testInfo,
                'narrow-' + format,
                format,
            );
            for (const image of [otherPng, png]) {
                const ink = await inkCentroid(page, image, [255, 0, 255]);
                expect(ink.count).toBeGreaterThan(0);
                expect.soft(ink.maxX, format).toBeLessThan(right);
            }
        }
    });

    test('channel map beams of each channel', async ({
        page,
        carta,
    }, testInfo) => {
        // This cube has a different beam in each channel, so the screen draws
        // the beam of each channel in its cell.
        await carta.loadImage('conv-perplane-beam.fits');
        await carta.selectMenuItem('Widgets', 'Channel Map Control');
        await page
            .locator('.channel-map-control-containers .bp6-form-group')
            .filter({ hasText: 'Enable channel map mode' })
            .locator('.bp6-control-indicator')
            .first()
            .click();
        await expect(page.locator('.channel-map-label-span')).not.toHaveCount(
            0,
        );
        expect(
            await page.evaluate(
                () =>
                    (window as any).app.activeFrame
                        .shouldShowBeamForAllChannels,
            ),
        ).toBe(true);
        await settle(page);
        const { scenes } = await compareScene(
            page,
            testInfo,
            'channel-map-beams',
            () => [wholeView()],
            ['svg'],
        );
        const cells = (
            scenes[0].exported.other
                .toString('utf8')
                .match(
                    /<g transform="translate\([^)]*\)" clip-path="url\(#[^)]*beam-cell-clip/g,
                ) ?? []
        ).length;
        expect(cells, 'cells with a beam').toBe(
            await page.locator('.channel-map-label-span').count(),
        );
    });

    test('channel map contours and vectors of each channel', async ({
        page,
        carta,
    }, testInfo) => {
        // See create-map-layers.mjs: the contour is at another place in each channel, and the matched image is turned.
        await carta.loadImage('map-steps.fits');
        await carta.loadImage('map-steps-turned.fits', true);
        await page.evaluate(async () => {
            const { app } = window as any;
            const [steps, turned] = app.frames;
            await app.setSpatialMatchingEnabled(turned, true);
            app.setSpectralMatchingEnabled(turned, true);
            app.setActiveImage(app.imageViewConfigStore.imageList[0]);
            app.imageViewConfigStore.setMultiPanelEnabled(false);
            for (const [frame, color] of [
                [steps, { r: 255, g: 0, b: 0, a: 1 }],
                [turned, { r: 0, g: 160, b: 0, a: 1 }],
            ]) {
                frame.contourConfig.setContourConfiguration([0.5], 0, 1);
                frame.contourConfig.setColor(color);
                frame.contourConfig.setThickness(3);
                frame.applyContours();
            }
            const config = steps.vectorOverlayConfig;
            // Lines with the angle of the pixel value, 0 or 1 degree
            config.setVectorOverlayConfiguration(
                0,
                0,
                4,
                false,
                false,
                0,
                false,
                0,
                0,
            );
            config.setColor({ r: 0, g: 0, b: 255, a: 1 });
            config.setThickness(3);
            config.setLengthRange(10, 30);
            steps.applyVectorOverlay();
            app.channelMapStore.setNumColumns(3);
            app.channelMapStore.setNumRows(2);
            app.channelMapStore.setChannelMapEnabled(true);
            steps.fitZoom();
        });
        await expect(page.locator('.channel-map-label-span')).toHaveCount(6);
        await settle(page);
        const { scenes } = await compareScene(
            page,
            testInfo,
            'channel-map-lines',
            // Many edges of lines on a black image, with other smoothing. Lines that are half a pixel off have a share above 0.009.
            () => [{ ...wholeView(), maxRatio: 0.007 }],
        );
        const svg = scenes[0].exported.other.toString('utf8');
        const cells = (name: string) =>
            (
                svg.match(
                    new RegExp(
                        `<g transform="translate\\([^)]*\\)" clip-path="url\\(#[^)]*${name}-cell-clip`,
                        'g',
                    ),
                ) ?? []
            ).length;
        expect([cells('contours'), cells('vectors')]).toEqual([6, 6]);
        // The matched image has a channel for 4 of the 6 panels.
        const lines = (color: string) =>
            (
                svg.match(new RegExp(`<path[^>]*rgba\\(${color}, 1\\)`, 'g')) ??
                []
            ).length;
        expect([lines('255, 0, 0'), lines('0, 160, 0')]).toEqual([6, 4]);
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
            shaderArea(view),
        ]);
    });

    test('catalog markers keep the screen order against contours', async ({
        page,
        carta,
    }, testInfo) => {
        await plotCatalog(page, carta);
        await setCatalogShape(page, catalogShapes.circle);
        // Five contour levels across the data range of the image.
        await page.evaluate(async () => {
            const app = (window as any).app;
            const { scaleMinVal, scaleMaxVal } = app.activeFrame.renderConfig;
            const levels = [1, 2, 3, 4, 5].map(
                (i) => scaleMinVal + ((scaleMaxVal - scaleMinVal) * i) / 6,
            );
            app.activeFrame.contourConfig.setContourConfiguration(levels, 0, 1);
            app.activeFrame.contourConfig.setThickness(4);
            await app.contourDataSource.applyContours();
        });
        await settle(page);
        await compareScene(page, testInfo, 'catalog-contours', (view) => [
            shaderArea(view),
        ]);
    });

    // In angular size mode, the screen hides a source without a size, and an
    // ellipse without a minor size.
    test('catalog sources that the screen hides are not exported', async ({
        page,
        carta,
    }, testInfo) => {
        await plotCatalog(page, carta, {
            image: 'catalog-angular-size-image.fits',
            catalog: 'catalog-angular-nan.vot',
            sources: 3,
            imageSize: Infinity,
        });
        const plotted = await page.evaluate(() => {
            const display = [
                ...(
                    window as any
                ).app.catalogStore.catalogDisplayStores.values(),
            ][0];
            display.setCatalogDisplayMode('Angular size');
            display.setCatalogShape(11);
            display.setSizeMap('MajorAxis');
            display.setSizeMinorMap('MinorAxis');
            const isPlotted = display.getPlottedSourcePredicate();
            return [0, 1, 2].filter((index) => !isPlotted || isPlotted(index))
                .length;
        });
        expect(plotted, 'sources on the screen').toBe(1);
        await settle(page);
        const svg = await download(
            page,
            'SVG',
            testInfo.outputPath('hidden-sources.svg'),
        );
        expect(
            await page.evaluate(
                (svg) =>
                    new DOMParser()
                        .parseFromString(svg, 'image/svg+xml')
                        .querySelectorAll('g[id*="catalog-overlay"] > *')
                        .length,
                svg.toString('utf8'),
            ),
            'sources in the SVG',
        ).toBe(1);
    });

    test('catalog markers are drawn above contours, as on the screen', async ({
        page,
        carta,
    }, testInfo) => {
        await plotCatalog(page, carta);
        await setCatalogShape(page, catalogShapes.circle);
        await page.evaluate(async () => {
            const app = (window as any).app;
            const display = [
                ...app.catalogStore.catalogDisplayStores.values(),
            ][0];
            display.setCatalogColor('#ff0000');
            display.setThickness(6);
            const frame = app.activeFrame;
            const { scaleMinVal, scaleMaxVal } = frame.renderConfig;
            const levels = [1, 2, 3, 4, 5].map(
                (i) => scaleMinVal + ((scaleMaxVal - scaleMinVal) * i) / 6,
            );
            frame.contourConfig.setContourConfiguration(levels, 0, 1);
            frame.contourConfig.setColormapEnabled(false);
            frame.contourConfig.setColor('#00ff00');
            frame.contourConfig.setThickness(6);
            await app.contourDataSource.applyContours();
        });
        await settle(page);
        const setContoursVisible = (isVisible: boolean) =>
            page.evaluate(
                (isVisible) =>
                    (window as any).app.activeFrame.contourConfig.setVisible(
                        isVisible,
                    ),
                isVisible,
            );
        // The red markers alone, then with the green contours. Where a contour
        // crosses a marker, the screen shows the marker.
        await setContoursVisible(false);
        await settle(page);
        const markers = await exportBoth(page, testInfo, 'markers', 'svg');
        await setContoursVisible(true);
        await settle(page);
        const both = await exportBoth(
            page,
            testInfo,
            'markers-contours',
            'svg',
        );
        for (const [format, alone, together] of [
            ['PNG', markers.png, both.png],
            ['SVG', markers.otherPng, both.otherPng],
        ] as const) {
            const counts = await page.evaluate(
                async ({ alone, together }) => {
                    const load = async (base64: string) => {
                        const image = new Image();
                        image.src = `data:image/png;base64,${base64}`;
                        await image.decode();
                        const canvas = document.createElement('canvas');
                        canvas.width = image.naturalWidth;
                        canvas.height = image.naturalHeight;
                        const context = canvas.getContext('2d')!;
                        context.drawImage(image, 0, 0);
                        return context.getImageData(
                            0,
                            0,
                            canvas.width,
                            canvas.height,
                        ).data;
                    };
                    const a = await load(alone);
                    const b = await load(together);
                    const isRed = (d: Uint8ClampedArray, i: number) =>
                        d[i] > 220 && d[i + 1] < 40 && d[i + 2] < 40;
                    const isGreen = (d: Uint8ClampedArray, i: number) =>
                        d[i] < 40 && d[i + 1] > 220 && d[i + 2] < 40;
                    let marker = 0;
                    let covered = 0;
                    for (let i = 0; i < a.length; i += 4) {
                        if (!isRed(a, i)) continue;
                        marker++;
                        if (isGreen(b, i)) covered++;
                    }
                    return { marker, covered };
                },
                {
                    alone: alone.toString('base64'),
                    together: together.toString('base64'),
                },
            );
            console.log(format, 'marker pixels covered by contours', counts);
            expect(counts.marker, `${format} marker pixels`).toBeGreaterThan(
                500,
            );
            expect
                .soft(counts.covered, `${format} marker pixels under a contour`)
                .toBeLessThanOrEqual(counts.marker * 0.002);
        }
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
        // macOS Preview on a wide-gamut display shows the raster too saturated.
        const profile = text.match(/\/ICCBased (\d+) 0 R/)?.[1];
        expect(profile, 'an ICCBased color space').toBeDefined();
        expect(text, 'an output intent').toMatch(/\/OutputIntents \[\d+ 0 R\]/);
        // macOS Preview ignores the OutputIntent on screen, so the profile
        // must also be the DefaultRGB color space of the page resources, an
        // entry of its own after the images, not an entry among them, where
        // it would name an XObject.
        expect(text).toMatch(
            /\/XObject <<[^>]*>>\s*\/ColorSpace <<\s*\/DefaultRGB \[\/ICCBased \d+ 0 R\]/,
        );
        // The raster names the profile itself too. Its soft mask stays gray.
        const images = Array.from(
            text.matchAll(
                /\/Subtype \/Image[\s\S]*?\/ColorSpace (\[[^\]]*\]|\/\w+)/g,
            ),
            ([, space]) => space,
        );
        expect(images).toContain(`[/ICCBased ${profile} 0 R]`);
        expect(images).not.toContain('/DeviceRGB');
    });

    for (const colormap of ['nipy_spectral', 'RdBu']) {
        test(`both ends of the ${colormap} colorbar`, async ({
            page,
            carta,
        }, testInfo) => {
            await carta.loadImage('M17_SWex.fits');
            await page.evaluate(
                (colormap) =>
                    (window as any).app.activeFrame.renderConfig.setColorMap(
                        colormap,
                    ),
                colormap,
            );
            await settle(page);
            const view = await layout(page);
            for (const format of ['svg', 'pdf'] as const) {
                const exported = await exportBoth(
                    page,
                    testInfo,
                    `colorbar-${colormap}-${format}`,
                    format,
                );
                const { samples } = await colorbarSamples(
                    page,
                    exported.png,
                    exported.otherPng,
                    view.colorbar!,
                    true,
                );
                console.log(format, colormap, JSON.stringify(samples));
                for (const sample of [samples[0], samples.at(-1)!])
                    for (let c = 0; c < 3; c++)
                        expect
                            .soft(
                                Math.abs(sample.reference[c] - sample.other[c]),
                                `${format.toUpperCase()} ${colormap} colorbar end at y=${sample.y}: ${sample.other} instead of ${sample.reference}`,
                            )
                            .toBeLessThanOrEqual(8);
            }
        });
    }

    test('negative contours of two matched images', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage('M17_SWex.fits');
        await carta.loadImage('M17_SWex-channel0-addOneGaussian.fits', true);
        await carta.setMultiPanelLayout(1, 2);
        await page.evaluate(async () => {
            const app = (window as any).app;
            await app.setSpatialMatchingEnabled(app.frames[1], true);
        });
        // Negative levels are dashed on screen by default.
        await plotContourOf(page, carta, 0, [-0.002, 0.02, 0.1]);
        await plotContourOf(page, carta, 1, [-0.002, 0.02, 0.1]);
        await settle(page);
        const counts = await page.evaluate(() =>
            (window as any).app.frames.map(
                (frame: any) => frame.contourStores.size,
            ),
        );
        expect(counts, 'contour levels of each image').toEqual([3, 3]);
        await compareScene(page, testInfo, 'matched-contours', () => [
            { ...wholeView(), tolerance: 64 },
        ]);
    });

    for (const matched of [false, true]) {
        test(`small closed contours have no gap${matched ? ' in a matched panel' : ''}`, async ({
            page,
            carta,
        }, testInfo) => {
            await carta.loadImage('M17_SWex.fits');
            let frame = 0;
            if (matched) {
                await carta.loadImage(
                    'M17_SWex-channel0-addOneGaussian.fits',
                    true,
                );
                await carta.setMultiPanelLayout(1, 2);
                await page.evaluate(async () => {
                    const app = (window as any).app;
                    await app.setSpatialMatchingEnabled(app.frames[1], true);
                });
                frame = 1;
            }
            await plotContourOf(page, carta, frame, [0.15, 0.25, 0.35], 0, 1);
            await page.evaluate((frame) => {
                const config = (window as any).app.frames[frame].contourConfig;
                config.setThickness(4);
            }, frame);
            await carta.setZoom(frame, 3);
            await settle(page);
            await setVectorFormat(page, 'svg');
            const svg = await download(
                page,
                'SVG',
                testInfo.outputPath('small-contours.svg'),
            );
            const view = await layout(page);
            const { loops, open } = await openLoops(
                page,
                svg.toString('utf8'),
                view,
            );
            console.log('loops', loops, 'open', JSON.stringify(open));
            expect(
                loops + open.length,
                'contour lines inside the image',
            ).toBeGreaterThan(0);
            expect(open, 'loops drawn without closing').toEqual([]);
        });
    }

    test('axis and colorbar text keep their padding in the PDF', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage('M17_SWex.fits');
        await settle(page);
        const view = await layout(page);
        const { png, otherPng } = await exportBoth(
            page,
            testInfo,
            'text',
            'pdf',
        );
        const { raster, colorbar } = view;
        const bands: [string, Rect, boolean][] = [
            [
                'x axis',
                {
                    x: raster.x,
                    y: raster.y + raster.height + 2,
                    width: raster.width,
                    height: view.height - raster.y - raster.height - 2,
                },
                false,
            ],
            [
                'y axis',
                {
                    x: 0,
                    y: raster.y,
                    width: raster.x - 2,
                    height: raster.height,
                },
                true,
            ],
            ['colorbar', colorbar!, true],
        ];
        for (const [name, band, vertical] of bands) {
            const offsets = await textLineOffsets(
                page,
                png,
                otherPng,
                band,
                vertical,
            );
            console.log(name, JSON.stringify(offsets.map((o) => o.toFixed(2))));
            expect(offsets.length, `${name} text lines`).toBeGreaterThan(0);
            for (const offset of offsets)
                expect
                    .soft(
                        Math.abs(offset),
                        `${name}: PDF text line ${offset.toFixed(2)} px away from the PNG`,
                    )
                    .toBeLessThanOrEqual(0.5);
        }
    });

    for (const zoom of [0.5, 4]) {
        test(`negative contours keep their dashes at zoom ${zoom}`, async ({
            page,
            carta,
        }, testInfo) => {
            await carta.loadImage('M17_SWex.fits');
            await carta.plotContour(0, [-0.002, 0.02]);
            await carta.setZoom(0, zoom);
            await settle(page);
            await compareScene(
                page,
                testInfo,
                `dashed-contours-${zoom}`,
                (view) => [shaderArea(view)],
            );
        });
    }

    test('negative contours in a matched panel with other pixel sizes', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage('M17_SWex.fits');
        await carta.loadImage('export-M17-binned3.fits', true);
        await carta.setMultiPanelLayout(1, 2);
        await page.evaluate(async () => {
            const app = (window as any).app;
            await app.setSpatialMatchingEnabled(app.frames[1], true);
        });
        // Negative levels are dashed. Each panel shows the contours of both
        // images, and the second panel has 3 times larger pixels.
        await plotContourOf(page, carta, 0, [-0.006, 0.05]);
        await plotContourOf(page, carta, 1, [-0.006, 0.05]);
        await settle(page);
        // The image area of the second panel, in export pixels.
        const second = await page.evaluate(() => {
            const app = (window as any).app;
            const ratio = app.pixelRatio;
            const origin = document
                .getElementById('image-panel-0-0')!
                .getBoundingClientRect();
            const panel = document
                .getElementById('image-panel-1-0')!
                .getBoundingClientRect();
            const frame = app.frames[1];
            const padding = frame.overlayStore.padding;
            return {
                x: Math.round(
                    (panel.left - origin.left + padding.left) * ratio,
                ),
                y: Math.round((panel.top - origin.top + padding.top) * ratio),
                width: Math.round(frame.renderWidth * ratio),
                height: Math.round(frame.renderHeight * ratio),
            };
        });
        await compareScene(page, testInfo, 'pixel-sizes', (view) => [
            { ...shaderArea(view), name: 'first image', maxRatio: 0.0001 },
            {
                name: 'second image',
                area: second,
                tolerance: 64,
                maxRatio: 0.0001,
            },
        ]);
    });

    test('vectors in a matched panel with other pixel sizes keep their size', async ({
        page,
        carta,
    }, testInfo) => {
        // The second panel's image has 3 times smaller pixels than the
        // reference, so its spatial scale is 1/3.
        await carta.loadImage('export-M17-binned3.fits');
        await carta.loadImage('M17_SWex.fits', true);
        await carta.setMultiPanelLayout(1, 2);
        await page.evaluate(async () => {
            const app = (window as any).app;
            await app.setSpatialMatchingEnabled(app.frames[1], true);
            for (const frame of app.frames) {
                frame.renderConfig.setColorMap('greys');
                // Intensity blocks of one fixed length, spaced apart.
                frame.vectorOverlayConfig.setVectorOverlayConfiguration(
                    -1,
                    0,
                    frame.frameInfo.fileInfoExtended.width > 300 ? 24 : 8,
                    false,
                    false,
                    0,
                    false,
                    0,
                    0,
                    1,
                );
                frame.vectorOverlayConfig.setColor('#00ff00');
                frame.vectorOverlayConfig.setLengthRange(10, 10);
                frame.applyVectorOverlay();
            }
        });
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.frames.every(
                        (f: any) => f.vectorOverlayStore.progress >= 1,
                    ),
                ),
            )
            .toBe(true);
        await settle(page);
        expect(
            await page.evaluate(
                () => (window as any).app.frames[1].spatialTransform.scale,
            ),
        ).toBeCloseTo(1 / 3, 2);
        const { png, other } = await exportBoth(
            page,
            testInfo,
            'matched-vectors',
            'svg',
        );

        // The most common width of a block, in each half of the PNG.
        const blockWidths = await page.evaluate(async (b64) => {
            const img = new Image();
            img.src = 'data:image/png;base64,' + b64;
            await img.decode();
            const canvas = document.createElement('canvas');
            canvas.width = img.width;
            canvas.height = img.height;
            const context = canvas.getContext('2d')!;
            context.drawImage(img, 0, 0);
            const data = context.getImageData(0, 0, img.width, img.height).data;
            const half = Math.floor(img.width / 2);
            return [0, half].map((start) => {
                const counts = new Map<number, number>();
                for (let y = 0; y < img.height; y++) {
                    let run = 0;
                    for (let x = start; x <= start + half; x++) {
                        const i = (y * img.width + x) * 4;
                        const isGreen =
                            x < start + half &&
                            data[i + 1] - Math.max(data[i], data[i + 2]) > 120;
                        if (isGreen) run++;
                        else if (run) {
                            counts.set(run, (counts.get(run) ?? 0) + 1);
                            run = 0;
                        }
                    }
                }
                return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
            });
        }, png.toString('base64'));
        expect(blockWidths[0], 'blocks of the reference panel').toBeGreaterThan(
            5,
        );
        expect(
            Math.abs(blockWidths[1] - blockWidths[0]),
            `block widths ${blockWidths.join(' and ')} px`,
        ).toBeLessThanOrEqual(1);

        // In the SVG, every block has the same size.
        const svgWidths = await page.evaluate((text) => {
            const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
            return [
                ...new Set(
                    Array.from(
                        doc.querySelectorAll('g[id*="vector-overlay-"] rect'),
                    ).map((rect) => rect.getAttribute('width')),
                ),
            ];
        }, other.toString('utf8'));
        expect(svgWidths.length, `block widths ${svgWidths.join(', ')}`).toBe(
            1,
        );
        // The shader draws a block one pixel larger than its set length.
        const ratio = await page.evaluate(() => (window as any).app.pixelRatio);
        expect(svgWidths[0]).toBe((11 * ratio).toFixed(2));
    });
});

// The centroid of the pixels of one color, in export pixels.
async function inkCentroid(
    page: Page,
    png: Buffer,
    color: [number, number, number],
    tolerance = 60,
) {
    return page.evaluate(
        async ({ base64, color, tolerance }) => {
            const image = new Image();
            image.src = `data:image/png;base64,${base64}`;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const context = canvas.getContext('2d')!;
            context.drawImage(image, 0, 0);
            const data = context.getImageData(
                0,
                0,
                canvas.width,
                canvas.height,
            ).data;
            let count = 0;
            let maxX = -1;
            let sumX = 0;
            let sumY = 0;
            for (let i = 0; i < data.length; i += 4) {
                if (
                    Math.abs(data[i] - color[0]) <= tolerance &&
                    Math.abs(data[i + 1] - color[1]) <= tolerance &&
                    Math.abs(data[i + 2] - color[2]) <= tolerance
                ) {
                    const pixel = i / 4;
                    count++;
                    maxX = Math.max(maxX, pixel % canvas.width);
                    sumX += pixel % canvas.width;
                    sumY += Math.floor(pixel / canvas.width);
                }
            }
            return { count, maxX, x: sumX / count, y: sumY / count };
        },
        { base64: png.toString('base64'), color, tolerance },
    );
}

// Compares where text of one color is in the PNG export and in the SVG and
// PDF exports, across the text: the direction that its baseline sets. The
// text is the only thing of that color in the view. Along the text, the PDF
// differs a little, because it uses the standard PDF fonts.
async function expectTextWhereThePngHasIt(
    page: Page,
    testInfo: TestInfo,
    name: string,
    color: [number, number, number],
    across: 'x' | 'y',
) {
    for (const format of ['svg', 'pdf'] as const) {
        const { png, otherPng } = await exportBoth(
            page,
            testInfo,
            `${name}-${format}`,
            format,
        );
        const reference = await inkCentroid(page, png, color);
        const other = await inkCentroid(page, otherPng, color);
        console.log(name, format, JSON.stringify({ reference, other }));
        expect(reference.count, `${name} text in the PNG`).toBeGreaterThan(50);
        expect
            .soft(
                Math.abs(other[across] - reference[across]),
                `${format} text ${across}`,
            )
            .toBeLessThanOrEqual(0.5);
    }
}

// Text that the screen draws with Konva: annotations and the colorbar. A
// Retina screen, as the export at two pixels per CSS pixel shows the offset
// most clearly.
test.describe('Konva text is where the screen draws it', () => {
    test.use({ deviceScaleFactor: 2 });

    test('a text annotation', async ({ page, carta }, testInfo) => {
        await carta.loadImage('M17_SWex.fits');
        await page.evaluate(async () => {
            const frame = (window as any).app.activeFrame;
            const width = frame.frameInfo.fileInfoExtended.width;
            const height = frame.frameInfo.fileInfoExtended.height;
            const region = await frame.regionSet.addRegionAsync(
                15,
                [
                    { x: width * 0.5, y: height * 0.25 },
                    { x: width * 0.9, y: height * 0.2 },
                ],
                0,
                '',
            );
            region.setText('ABCDEF');
            region.setFont('Courier');
            region.setFontStyle('bold');
            region.setFontSize(28);
            region.setColor('#00FF00');
        });
        await settle(page);
        await expectTextWhereThePngHasIt(
            page,
            testInfo,
            'annotation',
            [0, 255, 0],
            'y',
        );
    });

    test('colorbar numbers in Times', async ({ page, carta }, testInfo) => {
        await carta.loadImage('M17_SWex.fits');
        await page.evaluate(() => {
            const colorbar = (window as any).app.overlaySettings.colorbar;
            // The fonts of AST.fonts: 4 is Times.
            colorbar.setNumberFont(4);
            colorbar.setNumberFontSize(20);
            colorbar.setNumberCustomColor(true);
            colorbar.setNumberColor('#00FF00');
        });
        await settle(page);
        await expectTextWhereThePngHasIt(
            page,
            testInfo,
            'colorbar',
            [0, 255, 0],
            // The numbers are rotated, so x is across them.
            'x',
        );
    });
});

// The colours of the text of the coordinate overlay and the colorbar in
// 'AST text is where the screen draws it'. Each colour is used by one kind of
// text only, and the image is grey.
const astTextColors: Record<string, [number, number, number]> = {
    title: [255, 0, 0],
    label: [0, 255, 0],
    number: [255, 0, 255],
    colorbar: [0, 255, 255],
};

type InkBox = { x0: number; x1: number; y0: number; y1: number };

// For each text colour, the box of its ink in each region around the raster:
// above, left, below and the colorbar on the right. The word boxes split the
// ink below the raster into words, at gaps of more than 4 pixels per CSS
// pixel, so that a word that moves between the outermost words still counts.
async function astTextBoxes(page: Page, png: Buffer, view: Layout) {
    return page.evaluate(
        async ({ base64, colors, view }) => {
            const image = new Image();
            image.src = `data:image/png;base64,${base64}`;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const context = canvas.getContext('2d')!;
            context.drawImage(image, 0, 0);
            const { width, height } = canvas;
            const data = context.getImageData(0, 0, width, height).data;
            const r = view.raster;
            const colorbarX = view.colorbar?.x ?? width;
            const region = (x: number, y: number) => {
                if (x >= colorbarX) return 'colorbar area';
                if (y < r.y) return 'top';
                if (y >= r.y + r.height) return 'bottom';
                if (x < r.x) return 'left';
                return null;
            };
            const boxes: Record<string, InkBox & { count: number }> = {};
            const columns: Record<string, Set<number>> = {};
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    const where = region(x, y);
                    const i = (y * width + x) * 4;
                    if (!where || data[i + 3] < 128) continue;
                    for (const [name, color] of Object.entries(colors)) {
                        if (
                            Math.abs(data[i] - color[0]) > 70 ||
                            Math.abs(data[i + 1] - color[1]) > 70 ||
                            Math.abs(data[i + 2] - color[2]) > 70
                        )
                            continue;
                        const key = `${name} ${where}`;
                        const box = (boxes[key] ??= {
                            count: 0,
                            x0: x,
                            x1: x,
                            y0: y,
                            y1: y,
                        });
                        box.count++;
                        box.x0 = Math.min(box.x0, x);
                        box.x1 = Math.max(box.x1, x);
                        box.y0 = Math.min(box.y0, y);
                        box.y1 = Math.max(box.y1, y);
                        if (where === 'bottom')
                            (columns[name] ??= new Set()).add(x);
                    }
                }
            }
            const words: Record<string, [number, number][]> = {};
            for (const [name, set] of Object.entries(columns)) {
                const xs = [...set].sort((a, b) => a - b);
                const runs: [number, number][] = [];
                for (const x of xs) {
                    const last = runs.at(-1);
                    if (last && x - last[1] <= 4 * view.ratio) last[1] = x;
                    else runs.push([x, x]);
                }
                words[name] = runs;
            }
            return { boxes, words };
        },
        {
            base64: png.toString('base64'),
            colors: astTextColors,
            view: {
                ...view,
                ratio: await page.evaluate(
                    () => (window as any).app.pixelRatio,
                ),
            },
        },
    );
}

test.describe('AST text is where the screen draws it', () => {
    test.use({ deviceScaleFactor: 2 });

    // AST splits a title at each "%", so the piece after it starts with a
    // space, which SVG drops unless it preserves spaces.
    for (const [suffix, title] of [
        ['', null],
        [' with a custom title split at "%"', 'M17 & <SW> 100% "quoted" x'],
    ] as const) {
        test(`the title, axis labels, numbers and colorbar text${suffix}`, async ({
            page,
            carta,
        }, testInfo) => {
            await carta.loadImage('M17_SWex.fits');
            await page.evaluate((title) => {
                const app = (window as any).app;
                app.activeFrame.renderConfig.setColorMap('greys');
                if (title !== null) {
                    app.activeFrame.setTitleCustomText(title);
                    app.overlaySettings.title.setCustomText(true);
                }
                const overlay = app.overlaySettings;
                overlay.grid.setVisible(false);
                overlay.title.setVisible(true);
                overlay.title.setCustomColor(true);
                overlay.title.setColor('#FF0000');
                overlay.labels.setVisible(true);
                overlay.labels.setCustomColor(true);
                overlay.labels.setColor('#00FF00');
                overlay.numbers.setVisible(true);
                overlay.numbers.setCustomColor(true);
                overlay.numbers.setColor('#FF00FF');
                overlay.colorbar.setVisible(true);
                overlay.colorbar.setNumberCustomColor(true);
                overlay.colorbar.setNumberColor('#00FFFF');
                overlay.colorbar.setLabelVisible(true);
                overlay.colorbar.setLabelCustomColor(true);
                overlay.colorbar.setLabelColor('#00FFFF');
            }, title);
            await settle(page);
            const view = await layout(page);
            // The SVG uses the fonts of the screen. The PDF uses the standard PDF
            // fonts, whose glyphs are a little narrower or wider.
            for (const [format, tolerance] of [
                ['svg', 1],
                ['pdf', 2],
            ] as const) {
                const { png, otherPng } = await exportBoth(
                    page,
                    testInfo,
                    `ast-text-${format}`,
                    format,
                );
                const reference = await astTextBoxes(page, png, view);
                const other = await astTextBoxes(page, otherPng, view);
                console.log(
                    'ast text',
                    format,
                    JSON.stringify({ reference, other }),
                );
                expect(Object.keys(reference.boxes).sort()).toEqual([
                    'colorbar colorbar area',
                    'label bottom',
                    'label left',
                    'number bottom',
                    'number left',
                    'title top',
                ]);
                expect(
                    Object.keys(other.boxes).sort(),
                    `${format} text`,
                ).toEqual(Object.keys(reference.boxes).sort());
                for (const [key, box] of Object.entries(reference.boxes)) {
                    const otherBox = other.boxes[key];
                    for (const edge of ['x0', 'x1', 'y0', 'y1'] as const)
                        expect
                            .soft(
                                Math.abs(otherBox[edge] - box[edge]),
                                `${format} ${key} ${edge}: ${otherBox[edge]} for ${box[edge]}`,
                            )
                            .toBeLessThanOrEqual(tolerance);
                }
                for (const [name, words] of Object.entries(reference.words)) {
                    const otherWords = other.words[name] ?? [];
                    expect
                        .soft(
                            otherWords.length,
                            `${format} ${name} words below the image`,
                        )
                        .toBe(words.length);
                    words.forEach(([start, end], index) => {
                        const [otherStart, otherEnd] = otherWords[index] ?? [
                            NaN,
                            NaN,
                        ];
                        expect
                            .soft(
                                Math.max(
                                    Math.abs(otherStart - start),
                                    Math.abs(otherEnd - end),
                                ),
                                `${format} ${name} word ${index}: ${otherStart}-${otherEnd} for ${start}-${end}`,
                            )
                            .toBeLessThanOrEqual(tolerance);
                    });
                }
            }
        });
    }
});

// The box of the ink of each colour in the whole export.
async function colorInkBoxes(
    page: Page,
    png: Buffer,
    colors: Record<string, [number, number, number]>,
) {
    return page.evaluate(
        async ({ base64, colors }) => {
            const image = new Image();
            image.src = `data:image/png;base64,${base64}`;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const context = canvas.getContext('2d')!;
            context.drawImage(image, 0, 0);
            const { width, height } = canvas;
            const data = context.getImageData(0, 0, width, height).data;
            const boxes: Record<string, InkBox> = {};
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    const i = (y * width + x) * 4;
                    if (data[i + 3] < 128) continue;
                    for (const [name, color] of Object.entries(colors)) {
                        if (
                            Math.abs(data[i] - color[0]) > 50 ||
                            Math.abs(data[i + 1] - color[1]) > 50 ||
                            Math.abs(data[i + 2] - color[2]) > 50
                        )
                            continue;
                        const box = (boxes[name] ??= {
                            x0: x,
                            x1: x,
                            y0: y,
                            y1: y,
                        });
                        box.x0 = Math.min(box.x0, x);
                        box.x1 = Math.max(box.x1, x);
                        box.y0 = Math.min(box.y0, y);
                        box.y1 = Math.max(box.y1, y);
                    }
                }
            }
            return boxes;
        },
        { base64: png.toString('base64'), colors },
    );
}

test.describe('The colorbar is where the screen draws it', () => {
    test.use({ deviceScaleFactor: 2 });

    // The screen moves a bar with a 1 px border by half a pixel, away from the
    // image, and up for a top bar, whose position it mirrors.
    for (const position of ['right', 'top', 'bottom'] as const) {
        test(`a colorbar on the ${position}`, async ({
            page,
            carta,
        }, testInfo) => {
            await carta.loadImage('M17_SWex.fits');
            await page.evaluate((position) => {
                const app = (window as any).app;
                app.activeFrame.renderConfig.setColorMap('greys');
                app.overlaySettings.grid.setVisible(false);
                const colorbar = app.overlaySettings.colorbar;
                colorbar.setVisible(true);
                colorbar.setPosition(position);
                colorbar.setBorderCustomColor(true);
                colorbar.setBorderColor('#0000FF');
                colorbar.setTickCustomColor(true);
                colorbar.setTickColor('#FF8000');
                colorbar.setNumberCustomColor(true);
                colorbar.setNumberColor('#00FFFF');
                colorbar.setLabelVisible(true);
                colorbar.setLabelCustomColor(true);
                colorbar.setLabelColor('#FFFF00');
            }, position);
            await settle(page);
            const colors: Record<string, [number, number, number]> = {
                border: [0, 0, 255],
                ticks: [255, 128, 0],
                numbers: [0, 255, 255],
                label: [255, 255, 0],
            };
            // The border and ticks are lines, drawn on the same pixels. The
            // PDF draws text in the standard PDF fonts.
            const tolerances = {
                svg: { border: 0, ticks: 0, numbers: 1, label: 1 },
                pdf: { border: 0, ticks: 1, numbers: 2, label: 2 },
            };
            for (const format of ['svg', 'pdf'] as const) {
                const { png, otherPng } = await exportBoth(
                    page,
                    testInfo,
                    `colorbar-${position}-${format}`,
                    format,
                );
                const reference = await colorInkBoxes(page, png, colors);
                const other = await colorInkBoxes(page, otherPng, colors);
                console.log(
                    'colorbar',
                    position,
                    format,
                    JSON.stringify({ reference, other }),
                );
                expect(Object.keys(reference).sort()).toEqual(
                    Object.keys(colors).sort(),
                );
                for (const name of Object.keys(colors)) {
                    const box = reference[name];
                    const otherBox = other[name];
                    expect(otherBox, `${format} ${name}`).toBeDefined();
                    for (const edge of ['x0', 'x1', 'y0', 'y1'] as const)
                        expect
                            .soft(
                                Math.abs(otherBox[edge] - box[edge]),
                                `${format} ${name} ${edge}: ${otherBox[edge]} for ${box[edge]}`,
                            )
                            .toBeLessThanOrEqual(
                                tolerances[format][
                                    name as keyof (typeof tolerances)['svg']
                                ],
                            );
                }
            }
        });
    }
});

test.describe('Hidden text is left out, and the layout follows', () => {
    test.use({ deviceScaleFactor: 2 });

    const colors: Record<string, [number, number, number]> = {
        title: [255, 0, 0],
        labels: [0, 255, 0],
        numbers: [255, 0, 255],
        border: [128, 0, 255],
        colorbarBorder: [0, 0, 255],
        colorbarTicks: [255, 128, 0],
        colorbarNumbers: [0, 255, 255],
        colorbarLabel: [255, 255, 0],
    };
    // Lines are on the same pixels. The PDF draws text in the standard PDF
    // fonts.
    const tolerance = (format: 'svg' | 'pdf', name: string) =>
        ['border', 'colorbarBorder'].includes(name)
            ? 0
            : name === 'colorbarTicks'
              ? format === 'svg'
                  ? 0
                  : 1
              : format === 'svg'
                ? 1
                : 2;

    // Hiding text changes the padding around the image, so the image and the
    // colorbar move.
    for (const [name, position, hidden] of [
        ['no axis labels or numbers', 'right', ['labels', 'numbers']],
        [
            'no text, with the colorbar on the top',
            'top',
            ['labels', 'numbers', 'title', 'colorbarNumbers', 'colorbarLabel'],
        ],
    ] as const) {
        test(name, async ({ page, carta }, testInfo) => {
            await carta.loadImage('M17_SWex.fits');
            await page.evaluate(
                ({ position, hidden }) => {
                    const app = (window as any).app;
                    app.activeFrame.renderConfig.setColorMap('greys');
                    const overlay = app.overlaySettings;
                    const shown = (part: string) => !hidden.includes(part);
                    overlay.grid.setVisible(false);
                    overlay.title.setVisible(shown('title'));
                    overlay.title.setCustomColor(true);
                    overlay.title.setColor('#FF0000');
                    overlay.labels.setVisible(shown('labels'));
                    overlay.labels.setCustomColor(true);
                    overlay.labels.setColor('#00FF00');
                    overlay.numbers.setVisible(shown('numbers'));
                    overlay.numbers.setCustomColor(true);
                    overlay.numbers.setColor('#FF00FF');
                    overlay.border.setCustomColor(true);
                    overlay.border.setColor('#8000FF');
                    const colorbar = overlay.colorbar;
                    colorbar.setVisible(true);
                    colorbar.setPosition(position);
                    colorbar.setBorderCustomColor(true);
                    colorbar.setBorderColor('#0000FF');
                    colorbar.setTickCustomColor(true);
                    colorbar.setTickColor('#FF8000');
                    colorbar.setNumberVisible(shown('colorbarNumbers'));
                    colorbar.setNumberCustomColor(true);
                    colorbar.setNumberColor('#00FFFF');
                    colorbar.setLabelVisible(shown('colorbarLabel'));
                    colorbar.setLabelCustomColor(true);
                    colorbar.setLabelColor('#FFFF00');
                },
                { position, hidden: [...hidden] as string[] },
            );
            await settle(page);
            const expected = Object.keys(colors)
                .filter((part) => !(hidden as readonly string[]).includes(part))
                .sort();
            for (const format of ['svg', 'pdf'] as const) {
                const { png, otherPng } = await exportBoth(
                    page,
                    testInfo,
                    `hidden-${position}-${format}`,
                    format,
                );
                const reference = await colorInkBoxes(page, png, colors);
                const other = await colorInkBoxes(page, otherPng, colors);
                console.log(
                    'hidden',
                    name,
                    format,
                    JSON.stringify({ reference, other }),
                );
                expect(Object.keys(reference).sort(), 'PNG parts').toEqual(
                    expected,
                );
                expect(Object.keys(other).sort(), `${format} parts`).toEqual(
                    expected,
                );
                for (const part of expected) {
                    for (const edge of ['x0', 'x1', 'y0', 'y1'] as const)
                        expect
                            .soft(
                                Math.abs(
                                    other[part][edge] - reference[part][edge],
                                ),
                                `${format} ${part} ${edge}: ${other[part][edge]} for ${reference[part][edge]}`,
                            )
                            .toBeLessThanOrEqual(tolerance(format, part));
                }
            }
        });
    }
});

// For each colour, the ink pixels of one PNG with no pixel of that colour
// within `radius` in the other PNG, both ways.
async function unmatchedInk(
    page: Page,
    reference: Buffer,
    other: Buffer,
    colors: Record<string, [number, number, number]>,
    radius: number,
) {
    return page.evaluate(
        async ({ referenceBase64, otherBase64, colors, radius }) => {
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
            const [a, b] = await Promise.all([
                load(referenceBase64),
                load(otherBase64),
            ]);
            const width = Math.min(a.width, b.width);
            const height = Math.min(a.height, b.height);
            const mask = (image: ImageData, color: number[]) => {
                const result = new Uint8Array(width * height);
                for (let y = 0; y < height; y++) {
                    for (let x = 0; x < width; x++) {
                        const i = (y * image.width + x) * 4;
                        const data = image.data;
                        if (
                            data[i + 3] >= 128 &&
                            Math.abs(data[i] - color[0]) <= 50 &&
                            Math.abs(data[i + 1] - color[1]) <= 50 &&
                            Math.abs(data[i + 2] - color[2]) <= 50
                        )
                            result[y * width + x] = 1;
                    }
                }
                return result;
            };
            const unmatched = (from: Uint8Array, to: Uint8Array) => {
                let ink = 0;
                let alone = 0;
                for (let y = 0; y < height; y++) {
                    for (let x = 0; x < width; x++) {
                        if (!from[y * width + x]) continue;
                        ink++;
                        let found = false;
                        for (let dy = -radius; dy <= radius && !found; dy++) {
                            for (
                                let dx = -radius;
                                dx <= radius && !found;
                                dx++
                            ) {
                                const nx = x + dx;
                                const ny = y + dy;
                                found =
                                    nx >= 0 &&
                                    ny >= 0 &&
                                    nx < width &&
                                    ny < height &&
                                    to[ny * width + nx] === 1;
                            }
                        }
                        if (!found) alone++;
                    }
                }
                return { ink, alone };
            };
            const result: Record<
                string,
                {
                    reference: { ink: number; alone: number };
                    other: { ink: number; alone: number };
                }
            > = {};
            for (const [name, color] of Object.entries(colors)) {
                const referenceMask = mask(a, color);
                const otherMask = mask(b, color);
                result[name] = {
                    reference: unmatched(referenceMask, otherMask),
                    other: unmatched(otherMask, referenceMask),
                };
            }
            return result;
        },
        {
            referenceBase64: reference.toString('base64'),
            otherBase64: other.toString('base64'),
            colors,
            radius,
        },
    );
}

test.describe('Hidden text in a channel map is left out, and the layout follows', () => {
    test.use({ deviceScaleFactor: 2 });

    const colors: Record<string, [number, number, number]> = {
        title: [255, 0, 0],
        labels: [0, 255, 0],
        numbers: [255, 0, 255],
        border: [128, 0, 255],
        channelLabels: [0, 120, 0],
        colorbarBorder: [0, 0, 255],
        colorbarTicks: [255, 128, 0],
        colorbarNumbers: [0, 255, 255],
        colorbarLabel: [255, 255, 0],
    };

    // Every ink pixel of each part must have one of the same colour nearby in
    // the other export: within 1 px in the SVG, and 2 px in the PDF, whose
    // standard fonts draw strokes a little thinner. A part that is hidden must
    // be in neither.
    for (const [name, position, hidden] of [
        ['no axis labels or numbers', 'right', ['labels', 'numbers']],
        [
            'no text, with the colorbar on the top',
            'top',
            [
                'labels',
                'numbers',
                'title',
                'channelLabels',
                'colorbarNumbers',
                'colorbarLabel',
            ],
        ],
    ] as const) {
        test(name, async ({ page, carta }, testInfo) => {
            await carta.loadImage('cube.fits');
            await carta.selectMenuItem('Widgets', 'Channel Map Control');
            await page
                .locator('.channel-map-control-containers .bp6-form-group')
                .filter({ hasText: 'Enable channel map mode' })
                .locator('.bp6-control-indicator')
                .first()
                .click();
            await expect(page.locator('.channel-map-label-span')).toHaveCount(
                4,
            );
            await page.evaluate(
                ({ position, hidden }) => {
                    const app = (window as any).app;
                    const shown = (part: string) => !hidden.includes(part);
                    app.activeFrame.renderConfig.setColorMap('greys');
                    const channelMap = app.channelMapStore;
                    channelMap.setShowChannelString(shown('channelLabels'));
                    channelMap.setShowVelocityString(shown('channelLabels'));
                    channelMap.setShowFrequencyString(false);
                    channelMap.setCustomColor(true);
                    channelMap.setColor('#007800');
                    const overlay = app.overlaySettings;
                    overlay.grid.setVisible(false);
                    overlay.title.setVisible(shown('title'));
                    overlay.title.setCustomColor(true);
                    overlay.title.setColor('#FF0000');
                    overlay.labels.setVisible(shown('labels'));
                    overlay.labels.setCustomColor(true);
                    overlay.labels.setColor('#00FF00');
                    overlay.numbers.setVisible(shown('numbers'));
                    overlay.numbers.setCustomColor(true);
                    overlay.numbers.setColor('#FF00FF');
                    overlay.border.setCustomColor(true);
                    overlay.border.setColor('#8000FF');
                    const colorbar = overlay.colorbar;
                    colorbar.setVisible(true);
                    colorbar.setPosition(position);
                    colorbar.setBorderCustomColor(true);
                    colorbar.setBorderColor('#0000FF');
                    colorbar.setTickCustomColor(true);
                    colorbar.setTickColor('#FF8000');
                    colorbar.setNumberVisible(shown('colorbarNumbers'));
                    colorbar.setNumberCustomColor(true);
                    colorbar.setNumberColor('#00FFFF');
                    colorbar.setLabelVisible(shown('colorbarLabel'));
                    colorbar.setLabelCustomColor(true);
                    colorbar.setLabelColor('#FFFF00');
                },
                { position, hidden: [...hidden] as string[] },
            );
            await settle(page);
            for (const [format, radius] of [
                ['svg', 1],
                ['pdf', 2],
            ] as const) {
                const { png, other, otherPng } = await exportBoth(
                    page,
                    testInfo,
                    `channel-map-hidden-${position}-${format}`,
                    format,
                );
                if (format === 'svg') {
                    // Hidden text can be placed outside the page, where it
                    // has no ink, so look for its colour in the SVG itself.
                    const svg = other.toString('utf8').toLowerCase();
                    for (const part of hidden) {
                        const [r, g, b] = colors[part];
                        const hex = `#${[r, g, b].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
                        const rgb = new RegExp(
                            `rgba?\\(\\s*${r}\\s*,\\s*${g}\\s*,\\s*${b}\\b`,
                        );
                        expect
                            .soft(
                                svg.includes(hex) || rgb.test(svg),
                                `${part} (${hex}) in the SVG markup`,
                            )
                            .toBe(false);
                    }
                }
                const ink = await unmatchedInk(
                    page,
                    png,
                    otherPng,
                    colors,
                    radius,
                );
                console.log(
                    'channel map hidden',
                    name,
                    format,
                    JSON.stringify(ink),
                );
                for (const [part, { reference, other }] of Object.entries(
                    ink,
                )) {
                    if ((hidden as readonly string[]).includes(part)) {
                        expect
                            .soft(reference.ink, `${part} in the PNG`)
                            .toBe(0);
                        expect
                            .soft(other.ink, `${part} in the ${format}`)
                            .toBe(0);
                        continue;
                    }
                    expect(reference.ink, `${part} in the PNG`).toBeGreaterThan(
                        0,
                    );
                    // A few pixels of a bold stroke may be thinner in the PDF.
                    const allowance =
                        format === 'svg' ? 0 : Math.ceil(reference.ink * 0.005);
                    expect
                        .soft(
                            reference.alone,
                            `${part} in the PNG with none nearby in the ${format}`,
                        )
                        .toBeLessThanOrEqual(allowance);
                    expect
                        .soft(
                            other.alone,
                            `${part} in the ${format} with none nearby in the PNG`,
                        )
                        .toBeLessThanOrEqual(allowance);
                }
            }
        });
    }
});

// The alpha of each corner pixel of a PNG.
// The event types of the backend messages that the tests hold back.
const VECTOR_OVERLAY_TILE_DATA = 82;
const CONTOUR_IMAGE_DATA = 46;

/**
 * Holds back the backend messages of the given type, from the next page load
 * on, until `release` sends them on. With `isHolding` false, the messages pass
 * until `hold` is called.
 */
async function holdMessages(
    page: Page,
    baseURL: string,
    messageType: number,
    isHolding = true,
) {
    const held: (string | Buffer)[] = [];
    let send: (message: string | Buffer) => void = () => {};
    let holding = isHolding;
    await page.routeWebSocket(
        new RegExp(`localhost:${new URL(baseURL).port}/`),
        (ws) => {
            const server = ws.connectToServer();
            send = (message) => ws.send(message);
            server.onMessage((message) => {
                const type = Buffer.isBuffer(message)
                    ? message.readUInt16LE(0)
                    : -1;
                if (holding && type === messageType) held.push(message);
                else send(message);
            });
        },
    );
    return {
        held: () => held.length,
        hold: () => {
            holding = true;
        },
        release: () => {
            holding = false;
            held.splice(0).forEach((message) => send(message));
        },
    };
}

/**
 * Starts an SVG export while some data is held back, checks that it waits,
 * releases the data, and checks that the export has the same `elements` of the
 * layer as an export made after all the data arrived.
 */
async function expectExportToWait(
    page: Page,
    messages: Awaited<ReturnType<typeof holdMessages>>,
    testInfo: TestInfo,
    name: string,
    {
        elements = 'g[id*="vector-overlay"] line',
        whileWaiting,
    }: {
        elements?: string;
        /** Runs while the export waits for the data. */
        whileWaiting?: () => Promise<void>;
    } = {},
) {
    await setVectorFormat(page, 'svg');
    const downloadPromise = page.waitForEvent('download', {
        timeout: 30_000,
    });
    await page.evaluate(() => {
        (window as any).app.exportSvgImage(1);
    });
    // Nothing is exported while the overlay is incomplete.
    await page.waitForTimeout(3000);
    expect(
        await page.evaluate(() => (window as any).app.isExportingImage),
        'exporting while the data is held back',
    ).toBe(true);
    await whileWaiting?.();

    messages.release();
    const file = await downloadPromise;
    const path = testInfo.outputPath(`${name}.svg`);
    await file.saveAs(path);
    // The export has all the data: the same elements as an export of what is on the screen.
    const after = await download(
        page,
        'SVG',
        testInfo.outputPath(`${name}-complete.svg`),
    );
    const layer = (svg: string) =>
        page.evaluate(
            ({ svg, elements }) =>
                Array.from(
                    new DOMParser()
                        .parseFromString(svg, 'image/svg+xml')
                        .querySelectorAll(elements),
                    (element) => element.outerHTML,
                ),
            { svg, elements },
        );
    const complete = await layer(after.toString('utf8'));
    expect(
        complete.length,
        `${elements} of the complete layer`,
    ).toBeGreaterThan(0);
    const waited = await layer(await readFile(path, 'utf8'));
    expect(waited.length, `${elements} of the export that waited`).toBe(
        complete.length,
    );
    expect(
        waited.join('\n') === complete.join('\n'),
        `${elements} of the export that waited are those of the complete layer`,
    ).toBe(true);
}

// Opens the polarization cube and asks for its vector overlay, without waiting for it.
async function requestVectors(page: Page, carta: PlaywrightDevPage) {
    await carta.loadImage(
        'IRCp10216_sci.spw0.cube.IQUV.manual.pbcor.subimage.fits',
    );
    const dialog = page.getByTestId('vector-dialog');
    await page.getByTestId('vector-dialog-button').click();
    await expect(dialog).toBeVisible();
    await dialog
        .getByTestId('vector-field-angular-source-dropdown')
        .selectOption({ label: 'Computed PA' });
    await dialog
        .getByTestId('vector-field-intensity-source-dropdown')
        .selectOption({ label: 'Computed PI' });
    await dialog.getByTestId('vector-field-apply-button').click();
    await page.getByTestId('vector-dialog-header-close-button').click();
    await expect(dialog).toBeHidden();
}

test.describe('An export waits for the vector overlay', () => {
    // The page loads again, so that the WebSocket goes through the route.
    async function reload(page: Page, carta: PlaywrightDevPage) {
        await carta.goto();
        await carta.setTestPreferences();
        await page.evaluate(() =>
            (window as any).app.imageViewConfigStore.setMultiPanelEnabled(
                false,
            ),
        );
    }

    test('until the data that was held back arrives', async ({
        page,
        carta,
        baseURL,
    }, testInfo) => {
        const vectors = await holdMessages(
            page,
            baseURL!,
            VECTOR_OVERLAY_TILE_DATA,
        );
        await reload(page, carta);
        await requestVectors(page, carta);
        await expect.poll(vectors.held, { timeout: 30_000 }).toBeGreaterThan(0);

        await expectExportToWait(page, vectors, testInfo, 'held-vectors', {
            // The export waits for the canvas to be still, so no animation can start.
            whileWaiting: async () => {
                await page.evaluate(() =>
                    (window as any).app.animatorStore.startAnimation(),
                );
                await page.waitForTimeout(500);
                expect(
                    await page.evaluate(
                        () =>
                            (window as any).app.animatorStore.isAnimationActive,
                    ),
                    'playing while the export waits',
                ).toBe(false);
            },
        });
    });

    test('applied again after it was cleared', async ({
        page,
        carta,
        baseURL,
    }, testInfo) => {
        const vectors = await holdMessages(
            page,
            baseURL!,
            VECTOR_OVERLAY_TILE_DATA,
            false,
        );
        await reload(page, carta);
        await requestVectors(page, carta);
        const progress = () =>
            page.evaluate(
                () =>
                    (window as any).app.activeFrame.vectorOverlayStore.progress,
            );
        await expect.poll(progress, { timeout: 30_000 }).toBe(1);
        const dialog = page.getByTestId('vector-dialog');
        await page.getByTestId('vector-dialog-button').click();
        await expect(dialog).toBeVisible();
        await dialog.getByTestId('vector-field-clear-button').click();
        // The backend answers the clear with an empty message at progress 1.
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.activeFrame.vectorOverlayStore.tiles
                            .length,
                ),
            )
            .toBe(0);
        await page.waitForTimeout(1000);

        vectors.hold();
        await dialog.getByTestId('vector-field-apply-button').click();
        await page.getByTestId('vector-dialog-header-close-button').click();
        await expect(dialog).toBeHidden();
        await expect.poll(vectors.held, { timeout: 30_000 }).toBeGreaterThan(0);
        await expectExportToWait(page, vectors, testInfo, 'reapplied-vectors');
    });

    // A script applies the overlay again to change its style. The backend
    // ignores parameters that have not changed, so no new data arrives.
    // The backend ignores the Stokes errors without debiasing.
    for (const { name, change } of [
        { name: 'the same parameters', change: 'thickness' },
        {
            name: 'other Stokes errors and debiasing off',
            change: 'stokes-errors',
        },
    ] as const)
        test(`applied again from a script with ${name}`, async ({
            page,
            carta,
        }, testInfo) => {
            await requestVectors(page, carta);
            const store = () =>
                page.evaluate(() => {
                    const { progress, tiles } = (window as any).app.activeFrame
                        .vectorOverlayStore;
                    return { progress, tiles: tiles.length };
                });
            await expect.poll(store, { timeout: 30_000 }).toMatchObject({
                progress: 1,
            });
            // With a threshold, the backend compares the parameters.
            await page.evaluate(() => {
                const frame = (window as any).app.activeFrame;
                const c = frame.vectorOverlayConfig;
                c.setVectorOverlayConfiguration(
                    c.angularSource,
                    c.intensitySource,
                    c.pixelAveraging,
                    c.isFractionalIntensity,
                    true,
                    1e-9,
                    false,
                    0,
                    0,
                    c.thresholdOption,
                );
                frame.applyVectorOverlay();
            });
            await expect.poll(store, { timeout: 30_000 }).toMatchObject({
                progress: 1,
            });
            const before = await store();
            expect(before.tiles, 'vector tiles').toBeGreaterThan(0);

            await page.evaluate((change) => {
                const frame = (window as any).app.activeFrame;
                const c = frame.vectorOverlayConfig;
                if (change === 'thickness') c.setThickness(2);
                else {
                    c.setVectorOverlayConfiguration(
                        c.angularSource,
                        c.intensitySource,
                        c.pixelAveraging,
                        c.isFractionalIntensity,
                        true,
                        1e-9,
                        false,
                        0.2,
                        0.3,
                        c.thresholdOption,
                    );
                }
                frame.applyVectorOverlay();
            }, change);
            await page.waitForTimeout(1000);
            expect(
                await store(),
                'the overlay after the same parameters',
            ).toEqual(before);
            const svg = await download(
                page,
                'SVG',
                testInfo.outputPath(`${change}.svg`),
            );
            expect(
                await page.evaluate(
                    (svg) =>
                        new DOMParser()
                            .parseFromString(svg, 'image/svg+xml')
                            .querySelectorAll('g[id*="vector-overlay"] line')
                            .length,
                    svg.toString('utf8'),
                ),
                'vector lines in the export',
            ).toBeGreaterThan(0);
        });

    test('and fails when the data never arrives', async ({
        page,
        carta,
        baseURL,
    }) => {
        await holdMessages(page, baseURL!, VECTOR_OVERLAY_TILE_DATA);
        await reload(page, carta);
        await requestVectors(page, carta);
        let downloads = 0;
        page.on('download', () => downloads++);
        await page.evaluate(() => {
            (window as any).app.exportSvgImage(1);
        });
        // The export gives up when no data arrives for 30 s.
        await expect(
            page.locator('.bp6-toast').filter({
                hasText:
                    'Failed to export the image as SVG: no image data arrived for 30 s',
            }),
        ).toBeVisible({ timeout: 45_000 });
        expect(
            await page.evaluate(() => (window as any).app.isExportingImage),
            'exporting after the failure',
        ).toBe(false);
        expect(downloads, 'downloads').toBe(0);
    });
});

test.describe('An export waits for the contours', () => {
    // The smoothing factor is an integer in the message to the backend, which
    // sends nothing for a factor that it reads as the same.
    test('and not for a fractional smoothing factor', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage('M17_SWex.fits');
        await carta.plotContour(0, [0.1, 0.2], 2, 4);
        const progress = () =>
            page.evaluate(
                () => (window as any).app.activeFrame.contourProgress,
            );
        await expect.poll(progress, { timeout: 30_000 }).toBe(1);

        // The dialog takes only whole numbers.
        await page.getByTestId('contour-dialog-button').click();
        const dialog = page.getByTestId('contour-dialog');
        await dialog.getByTestId('contour-dailog-config-tab-title').click();
        const factor = dialog.getByPlaceholder('Smoothing factor');
        await factor.fill('4.5');
        await factor.press('Tab');
        await expect(factor).toHaveValue('5');
        await dialog.getByTestId('contour-config-apply-button').click();
        await expect.poll(progress, { timeout: 30_000 }).toBe(1);
        await page.getByTestId('contour-dialog-header-close-button').click();

        // A script may set a fraction, which is sent as an integer.
        await carta.plotContour(0, [0.1, 0.2], 2, 5.5);
        await page.waitForTimeout(1000);
        expect(await progress(), 'contour progress after 5.5').toBe(1);
        const svg = await download(
            page,
            'SVG',
            testInfo.outputPath('fractional-smoothing.svg'),
        );
        expect(
            await page.evaluate(
                (svg) =>
                    new DOMParser()
                        .parseFromString(svg, 'image/svg+xml')
                        .querySelectorAll('g[id*="contours"] path').length,
                svg.toString('utf8'),
            ),
            'contour paths in the export',
        ).toBeGreaterThan(0);
    });

    test('of a new smoothing factor', async ({
        page,
        carta,
        baseURL,
    }, testInfo) => {
        const contours = await holdMessages(
            page,
            baseURL!,
            CONTOUR_IMAGE_DATA,
            false,
        );
        await carta.goto();
        await carta.setTestPreferences();
        await page.evaluate(() =>
            (window as any).app.imageViewConfigStore.setMultiPanelEnabled(
                false,
            ),
        );
        await carta.loadImage('M17_SWex.fits');
        await carta.plotContour(0, [0.1, 0.2], 2, 4);
        await expect
            .poll(
                () =>
                    page.evaluate(
                        () => (window as any).app.activeFrame.contourProgress,
                    ),
                { timeout: 30_000 },
            )
            .toBe(1);

        // The screen keeps the old contours until the new ones arrive.
        contours.hold();
        await carta.plotContour(0, [0.1, 0.2], 2, 8);
        await expect
            .poll(contours.held, { timeout: 30_000 })
            .toBeGreaterThan(0);
        await expectExportToWait(page, contours, testInfo, 'new-smoothing', {
            elements: 'g[id*="contours"] path',
        });
    });
});

async function cornerAlphas(page: Page, png: Buffer) {
    return page.evaluate(async (base64) => {
        const image = new Image();
        image.src = `data:image/png;base64,${base64}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 0, 0);
        const { width, height } = canvas;
        return [
            [0, 0],
            [width - 1, 0],
            [0, height - 1],
            [width - 1, height - 1],
        ].map(([x, y]) => context.getImageData(x, y, 1, 1).data[3]);
    }, png.toString('base64'));
}

// The inked pixels of the region canvases on the screen.
async function regionInk(page: Page) {
    return page.evaluate(() => {
        let ink = 0;
        document
            .querySelectorAll<HTMLCanvasElement>('.region-stage canvas')
            .forEach((canvas) => {
                const data = canvas
                    .getContext('2d')!
                    .getImageData(0, 0, canvas.width, canvas.height).data;
                for (let i = 3; i < data.length; i += 4) if (data[i] > 0) ink++;
            });
        return ink;
    });
}

// Adds a rectangle region and a rectangle annotation, and returns the region.
async function addRegionAndAnnotation(page: Page) {
    await page.evaluate(async () => {
        const frame = (window as any).app.activeFrame;
        const { width, height } = frame.frameInfo.fileInfoExtended;
        const size = { x: width * 0.2, y: height * 0.2 };
        await frame.regionSet.addRegionAsync(
            3,
            [{ x: width * 0.3, y: height * 0.3 }, size],
            0,
            '',
        );
        await frame.regionSet.addRegionAsync(
            11,
            [{ x: width * 0.7, y: height * 0.7 }, size],
            0,
            '',
        );
    });
}

test.describe('Exports leave the screen and the selection alone', () => {
    // Each export at a higher resolution resizes the layers. The region layer
    // was then left blank until something else redrew it.
    test('regions and annotations stay on the screen after a 2× export', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage('M17_SWex.fits');
        await addRegionAndAnnotation(page);
        await settle(page);
        const ink = await regionInk(page);
        expect(ink, 'region pixels before an export').toBeGreaterThan(1000);
        for (const button of ['PNG', 'SVG', 'PDF'] as const) {
            const downloadPromise = page.waitForEvent('download');
            await page.evaluate((button) => {
                const app = (window as any).app;
                if (button === 'PNG') return app.exportImage(2);
                if (button === 'SVG') return app.exportSvgImage(2);
                return app.exportPdfImage(2);
            }, button);
            const file = await downloadPromise;
            await file.saveAs(testInfo.outputPath(`regions-2x.${button}`));
            await settle(page);
            expect
                .soft(
                    await regionInk(page),
                    `region pixels after a 2× ${button}`,
                )
                .toBe(ink);
        }
    });

    test('a selected region has no control points in the PNG', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage('M17_SWex.fits');
        await addRegionAndAnnotation(page);
        await settle(page);
        const unselected = await download(
            page,
            'PNG',
            testInfo.outputPath('unselected.png'),
        );
        await page.evaluate(() => {
            const regionSet = (window as any).app.activeFrame.regionSet;
            regionSet.selectSingleRegion(
                regionSet.regions.find(
                    (region: any) => region.regionType === 3,
                ),
            );
        });
        await settle(page);
        const inkSelected = await regionInk(page);
        const selected = await download(
            page,
            'PNG',
            testInfo.outputPath('selected.png'),
        );
        const difference = await compare(page, unselected, selected, {
            tolerance: 0,
        });
        expect(difference.different, 'pixels the selection changes').toBe(0);
        // The screen keeps showing the selection.
        await settle(page);
        expect(await regionInk(page), 'region pixels on the screen').toBe(
            inkSelected,
        );
    });

    // With a transparent NaN colour, the background shows through the NaN
    // pixels, so an automatic export background is transparent.
    test('an automatic background is transparent with a transparent NaN colour', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage('M17_SWex.fits');
        await page.evaluate(async () => {
            const preferences = (window as any).app.preferenceStore;
            await preferences.setPreference('exportBackgroundColor', 'auto');
            await preferences.setPreference(
                'nanColorHex',
                'rgba(19, 124, 189, 0)',
            );
        });
        await settle(page);
        const svg = await exportBoth(page, testInfo, 'nan-transparent', 'svg');
        await setVectorFormat(page, 'pdf');
        const pdfPath = testInfo.outputPath('nan-transparent.pdf');
        await download(page, 'PDF', pdfPath);
        const prefix = testInfo.outputPath('nan-transparent-pdf-transparent');
        execFileSync('pdftocairo', [
            '-r',
            '72',
            '-png',
            '-transp',
            '-singlefile',
            pdfPath,
            prefix,
        ]);
        const pdfPng = await readFile(`${prefix}.png`);
        for (const [format, png] of [
            ['PNG', svg.png],
            ['SVG', svg.otherPng],
            ['PDF', pdfPng],
        ] as const) {
            expect
                .soft(await cornerAlphas(page, png), `${format} corner alpha`)
                .toEqual([0, 0, 0, 0]);
        }
        // An opaque NaN colour keeps the theme's background.
        await page.evaluate(() =>
            (window as any).app.preferenceStore.setPreference(
                'nanColorHex',
                '#137CBD',
            ),
        );
        await settle(page);
        const opaque = await download(
            page,
            'PNG',
            testInfo.outputPath('nan-opaque.png'),
        );
        expect(await cornerAlphas(page, opaque), 'PNG corner alpha').toEqual([
            255, 255, 255, 255,
        ]);
    });

    // The export background is a session preference: a workspace saved with
    // a transparent background exports with one, whatever the user's own is.
    test('a workspace saved with a transparent background exports with one', async ({
        page,
        carta,
    }, testInfo) => {
        await new PreferenceStore().install(page);
        const database = new WorkspaceDatabase();
        await database.install(page);
        await carta.loadImage('M17_SWex.fits');
        await page.evaluate(() =>
            (window as any).app.preferenceStore.setPreference(
                'exportBackgroundColor',
                'transparent',
            ),
        );
        await save(page, database, 'transparent-background');

        // Another session, of a user whose export background is automatic.
        await openWorkspace(page, 'transparent-background', {
            checkSave: false,
            preferences: { exportBackgroundColor: 'auto' },
        });
        await settle(page);
        expect(
            await page.evaluate(() =>
                (window as any).app.preferenceStore.preferences.get(
                    'exportBackgroundColor',
                ),
            ),
            "the user's own export background",
        ).toBe('auto');
        const exported = await exportBoth(
            page,
            testInfo,
            'workspace-transparent',
            'svg',
        );
        for (const [format, png] of [
            ['PNG', exported.png],
            ['SVG', exported.otherPng],
        ] as const) {
            expect
                .soft(await cornerAlphas(page, png), `${format} corner alpha`)
                .toEqual([0, 0, 0, 0]);
        }
        // The Preferences dialog marks the export background where it shows it,
        // in the Render Configuration tab.
        await page.getByTestId('preference-dialog-button').click();
        const preferences = page.getByRole('dialog', {
            name: 'Preferences',
            exact: true,
        });
        await expect(preferences).toBeVisible();
        await preferences
            .getByRole('tab', { name: /^Render Configuration/ })
            .click();
        await expect(
            preferences
                .locator('.bp6-form-group', { hasText: 'Export background' })
                .getByTestId('preference-dialog-session-marker'),
        ).toBeVisible();
        await expect(
            page.getByTestId('preference-dialog-session-hidden'),
            'workspace values listed as in other widgets and dialogs',
        ).toHaveCount(0);
    });
});

test.describe('Overlays of the image view are in the exports', () => {
    test('annulus regions, the scale bar and a beam at another corner', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage('M17_SWex.fits');
        await page.evaluate(async () => {
            const frame = (window as any).app.activeFrame;
            const { width, height } = frame.frameInfo.fileInfoExtended;
            // An annulus region (5) and an annulus annotation (17): the
            // center, the outer axes and the inner axes.
            for (const [type, x, rotation] of [
                [5, 0.3, 0],
                [17, 0.6, 30],
            ])
                await frame.regionSet.addRegionAsync(
                    type,
                    [
                        { x: x * width, y: 0.6 * height },
                        { x: 0.12 * width, y: 0.08 * width },
                        { x: 0.06 * width, y: 0.04 * width },
                    ],
                    rotation,
                    '',
                );
            frame.overlayBeamSettings.setCorner('top-left');
            frame.overlayScaleBarSettings.setVisible(true);
        });
        await settle(page);
        const { scenes } = await compareScene(
            page,
            testInfo,
            'overlays',
            (view) => [rasterArea(view, 0.001), wholeView()],
        );
        const svg = scenes[0].exported.other.toString('utf8');
        expect(svg).toMatch(/id="[^"]*scale-bar/);
        // Two outlines of each annulus.
        expect(svg.match(/<ellipse/g)?.length).toBeGreaterThanOrEqual(4);
    });

    test('the scale bar in a channel map', async ({
        page,
        carta,
    }, testInfo) => {
        await carta.loadImage('cube.fits');
        await page.evaluate(() => {
            const app = (window as any).app;
            app.activeFrame.overlayScaleBarSettings.setVisible(true);
            app.channelMapStore.setChannelMapEnabled(true);
        });
        await expect(page.locator('.channel-map-label-span')).toHaveCount(4);
        await expect(page.locator('.scale-bar-stage')).not.toHaveCount(0);
        await settle(page);
        await compareScene(page, testInfo, 'channel-map-scale-bar', () => [
            wholeView(),
        ]);
    });

    for (const position of ['right', 'bottom'])
        test(`steps of a colormap stay sharp in a colorbar on the ${position}`, async ({
            page,
            carta,
        }, testInfo) => {
            await carta.loadImage('M17_SWex.fits');
            await page.evaluate((position) => {
                const app = (window as any).app;
                app.activeFrame.renderConfig.setColorMap('viridis');
                app.activeFrame.renderConfig.setNumColors(6);
                app.overlaySettings.colorbar.setPosition(position);
            }, position);
            await settle(page);
            await compareScene(
                page,
                testInfo,
                `colormap-steps-${position}`,
                (view) => [colorbarArea(view, 0.005)],
            );
        });
});

test.describe('Letters that the base fonts of a PDF lack', () => {
    const exportText = async (
        page: Page,
        carta: PlaywrightDevPage,
        testInfo: TestInfo,
        text: string,
    ) => {
        const fonts: string[] = [];
        page.on('request', (request) => {
            if (request.url().endsWith('.ttf')) fonts.push(request.url());
        });
        await carta.loadImage('M17_SWex.fits');
        await page.evaluate(async (text) => {
            const frame = (window as any).app.activeFrame;
            const { width, height } = frame.frameInfo.fileInfoExtended;
            await frame.regionSet.addRegionAsync(
                15,
                [
                    { x: width / 2, y: height / 2 },
                    { x: width, y: height / 5 },
                ],
                0,
                '',
            );
            frame.regionSet.regions
                .find((region: any) => region.regionType === 15)
                .setText(text);
        }, text);
        await settle(page);
        await setVectorFormat(page, 'pdf');
        const path = testInfo.outputPath('letters.pdf');
        await download(page, 'PDF', path);
        const list = execFileSync('pdfimages', ['-list', path]).toString();
        return {
            fonts,
            text: execFileSync('pdftotext', [path, '-']).toString(),
            // The transparency of a picture is listed as "smask".
            pictures: list
                .split('\n')
                .filter((line) => /^ +\d+ +\d+ image /.test(line)).length,
        };
    };

    test('Greek letters and superscripts are text, in a font loaded for the export', async ({
        page,
        carta,
    }, testInfo) => {
        const text = 'α Cen 10⁻³ Jy 0.5′';
        const result = await exportText(page, carta, testInfo, text);
        expect(result.text).toContain(text);
        // Only the raster is a picture, and only one weight is loaded.
        expect(result.pictures).toBe(1);
        expect(result.fonts).toHaveLength(1);
    });

    test('other letters become a picture of their layer', async ({
        page,
        carta,
    }, testInfo) => {
        const result = await exportText(page, carta, testInfo, '星系 α');
        expect(result.pictures).toBe(2);
        expect(result.fonts).toHaveLength(0);
    });

    test('Latin text loads no font', async ({ page, carta }, testInfo) => {
        const result = await exportText(page, carta, testInfo, 'Outflow 30°');
        expect(result.text).toContain('Outflow 30°');
        expect(result.fonts).toHaveLength(0);
    });
});
