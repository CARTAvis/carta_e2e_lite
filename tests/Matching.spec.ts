import { readFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { expect, test, type Page } from '../fixtures';
import {
    control,
    fixtureBrowserPath,
    fixtureFolder,
    generate,
    generateButton,
    generatorCloseBtn,
    averageWidthInput,
    keepSwitch,
    pvPanel,
    coordDropdown,
    getFrames,
    imageDropdown,
    moveSettings,
    panel,
    PlaywrightDevPage,
    pvCutDropdown,
    renderedPixelRgb,
} from '../utilities';

// Fixtures: test_data/create-matching.mjs (match-*) plus cube.fits,
// matching-cube.fits and catalogs/catalog-image.fits + catalog-sky.vot.
// Every expected position below comes from the projections in this file, not
// from CARTA. Pixel coordinates are 0-based (CARTA image coordinates), so a
// header CRPIX of 8 is pixel 7.

const rad = Math.PI / 180;
const wrap = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;
type Point = { x: number; y: number };
type Sky = { lon: number; lat: number };

// match-wide-car.fits: CAR, CRVAL (30, 0), 2 deg pixels.
const car = {
    pixel: ({ lon, lat }: Sky): Point => ({
        x: 7 - wrap(lon - 30) / 2,
        y: 7 + lat / 2,
    }),
    world: ({ x, y }: Point): Sky => ({
        lon: 30 - 2 * (x - 7),
        lat: 2 * (y - 7),
    }),
};
// match-wide-ait.fits: Hammer-Aitoff, CRVAL (40, 0), 2.4 deg pixels. With
// CRVAL2 = 0 the native and celestial spheres coincide (FITS paper II).
function aitPixel({ lon, lat }: Sky): Point {
    const phi = wrap(lon - 40) * rad;
    const theta = lat * rad;
    const gamma =
        Math.sqrt(2 / (1 + Math.cos(theta) * Math.cos(phi / 2))) / rad;
    return {
        x: 7 - (2 * gamma * Math.cos(theta) * Math.sin(phi / 2)) / 2.4,
        y: 7 + (gamma * Math.sin(theta)) / 2.4,
    };
}
// match-wide-tan.fits: gnomonic, CRVAL (36, 12), 2 deg pixels.
function tanPixel({ lon, lat }: Sky): Point {
    const d = (lon - 36) * rad;
    const b = lat * rad;
    const b0 = 12 * rad;
    const cosc =
        Math.sin(b0) * Math.sin(b) + Math.cos(b0) * Math.cos(b) * Math.cos(d);
    const xi = (Math.cos(b) * Math.sin(d)) / cosc / rad;
    const eta =
        (Math.cos(b0) * Math.sin(b) -
            Math.sin(b0) * Math.cos(b) * Math.cos(d)) /
        cosc /
        rad;
    return { x: 7 - xi / 2, y: 7 + eta / 2 };
}
const widePattern = {
    car: (x: number, y: number, z = 0) => 16 * ((5 * x + 3 * y + 7 * z) % 16),
    ait: (x: number, y: number) => 16 * ((3 * x + 5 * y) % 16),
    tan: (x: number, y: number) => 16 * ((7 * x + 2 * y) % 16),
};

// SIN grids, optionally rotated by a PC matrix of angle `rot` (deg).
type SinGrid = {
    lon0: number;
    lat0: number;
    cdelt: number;
    crpix: number;
    rot: number;
};
const cubeGrid: SinGrid = {
    lon0: 180,
    lat0: -30,
    cdelt: 0.001,
    crpix: 7,
    rot: 0,
};
const matchingCubeGrid: SinGrid = { ...cubeGrid, lon0: 180.002 };
const rotatedGrid: SinGrid = {
    lon0: 180.001,
    lat0: -29.999,
    cdelt: 0.0008,
    crpix: 7.5,
    rot: 30,
};
function sinPixel({ lon, lat }: Sky, g: SinGrid): Point {
    const d = (lon - g.lon0) * rad;
    const b = lat * rad;
    const b0 = g.lat0 * rad;
    const X = (Math.cos(b) * Math.sin(d)) / rad;
    const Y =
        (Math.sin(b) * Math.cos(b0) -
            Math.cos(b) * Math.sin(b0) * Math.cos(d)) /
        rad;
    // X = CDELT1 (PC1_1 dx + PC1_2 dy), Y = CDELT2 (PC2_1 dx + PC2_2 dy).
    const u = -X / g.cdelt;
    const v = Y / g.cdelt;
    const c = Math.cos(g.rot * rad);
    const s = Math.sin(g.rot * rad);
    return { x: g.crpix + c * u + s * v, y: g.crpix - s * u + c * v };
}
function sinWorld({ x, y }: Point, g: SinGrid): Sky {
    const dx = x - g.crpix;
    const dy = y - g.crpix;
    const c = Math.cos(g.rot * rad);
    const s = Math.sin(g.rot * rad);
    const l = -g.cdelt * (c * dx - s * dy) * rad;
    const m = g.cdelt * (s * dx + c * dy) * rad;
    const n = Math.sqrt(1 - l * l - m * m);
    const d0 = g.lat0 * rad;
    return {
        lon: g.lon0 + Math.atan2(l, n * Math.cos(d0) - m * Math.sin(d0)) / rad,
        lat: Math.asin(m * Math.cos(d0) + n * Math.sin(d0)) / rad,
    };
}
const between = (p: Point, from: SinGrid, to: SinGrid) =>
    sinPixel(sinWorld(p, from), to);
// Screen direction (deg clockwise from up) of a position angle measured from
// north through east at sky point `sky`, drawn on a SIN grid.
function screenAngle(sky: Sky, pa: number, g: SinGrid) {
    const e = 1e-6;
    const a = sinPixel(sky, g);
    const b = sinPixel(
        {
            lon: sky.lon + (e * Math.sin(pa * rad)) / Math.cos(sky.lat * rad),
            lat: sky.lat + e * Math.cos(pa * rad),
        },
        g,
    );
    return Math.atan2(b.x - a.x, b.y - a.y) / rad;
}
const angleDiff = (a: number, b: number) =>
    Math.abs(((((a - b) % 180) + 270) % 180) - 90);

const settle = async (page: Page) => {
    await page.mouse.move(0, 0);
    await expect
        .poll(() =>
            page
                .getByTestId('viewer-div')
                .locator('.image-ratio-popup')
                .evaluateAll((nodes) =>
                    nodes.every((n) => getComputedStyle(n).opacity === '0'),
                ),
        )
        .toBe(true);
};

const imageList = (page: Page) => page.getByTestId('layer-list-0-content');
// Brings the docked Image List tab to the front if another tab covers it.
async function showImageList(page: Page) {
    if (!(await imageList(page).isVisible()))
        await page.getByTestId('layer-list-0-header-title').click();
}

async function activateRow(page: Page, row: number) {
    await showImageList(page);
    await imageList(page).getByTestId(`image-list-${row}-image-name`).click();
    await expect
        .poll(() =>
            page.evaluate(
                (row) =>
                    (window as any).app.activeFrame ===
                    (window as any).app.frames[row],
                row,
            ),
        )
        .toBe(true);
}

const reference = (page: Page, row: number) =>
    page.evaluate(
        (row) =>
            (window as any).app.frames[row].spatialReference?.filename ?? null,
        row,
    );

async function toggleSpatialMatch(page: Page, row: number, on: boolean) {
    await showImageList(page);
    if (!!(await reference(page, row)) !== on)
        await imageList(page)
            .getByTestId(`image-list-${row}-matching-xy`)
            .click();
    await expect.poll(() => reference(page, row).then((r) => !!r)).toBe(on);
}

async function pickFile(
    page: Page,
    name: string,
    directory: string,
    list: 'fileList' | 'catalogFileList',
    action: string,
) {
    const dialog = page.locator('.file-browser-dialog');
    await expect(dialog).toBeVisible();
    await dialog.locator('.edit-path-button').click();
    const input = dialog.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await input.fill(directory);
    await input.press('Enter');
    await expect
        .poll(() =>
            page.evaluate(
                ({ list, name }) =>
                    (window as any).app.fileBrowserStore[list]?.files?.some(
                        (f: any) => f.name === name,
                    ),
                { list, name },
            ),
        )
        .toBe(true);
    const filter = dialog.getByRole('textbox', {
        name: 'Filter by filename with fuzzy',
    });
    await filter.fill(name);
    await filter.press('Enter');
    await dialog.getByText(name, { exact: true }).first().click();
    await dialog.getByRole('button', { name: action, exact: true }).click();
    await expect(dialog).toBeHidden();
}

// Canvas position of a reference-image point in the active viewer.
async function canvasPoint(page: Page, selector: string, p: Point) {
    return page
        .locator(selector)
        .first()
        .evaluate((canvas: HTMLCanvasElement, p) => {
            const app = (window as any).app;
            const v = (app.activeFrame.spatialReference ?? app.activeFrame)
                .requiredFrameView;
            return {
                x: ((p.x - v.xMin) / (v.xMax - v.xMin)) * canvas.width,
                y: ((v.yMax - p.y) / (v.yMax - v.yMin)) * canvas.height,
            };
        }, p);
}

// Ink (alpha > 64) within `half` canvas pixels of reference point `p`:
// count, centroid offset, principal-axis angle (deg clockwise from up) and
// the half extents along and across that axis.
async function blob(page: Page, selector: string, p: Point, half: number) {
    return page
        .locator(selector)
        .first()
        .evaluate(
            (canvas: HTMLCanvasElement, { p, half }) => {
                const app = (window as any).app;
                const v = (app.activeFrame.spatialReference ?? app.activeFrame)
                    .requiredFrameView;
                const cx = ((p.x - v.xMin) / (v.xMax - v.xMin)) * canvas.width;
                const cy = ((v.yMax - p.y) / (v.yMax - v.yMin)) * canvas.height;
                const data = canvas
                    .getContext('2d')!
                    .getImageData(0, 0, canvas.width, canvas.height).data;
                const pts: number[][] = [];
                for (let y = Math.floor(cy - half); y <= cy + half; y++)
                    for (let x = Math.floor(cx - half); x <= cx + half; x++) {
                        if (
                            x < 0 ||
                            y < 0 ||
                            x >= canvas.width ||
                            y >= canvas.height
                        )
                            continue;
                        if (data[(y * canvas.width + x) * 4 + 3] > 64)
                            pts.push([x + 0.5, y + 0.5]);
                    }
                const n = pts.length;
                if (!n)
                    return {
                        n,
                        dx: NaN,
                        dy: NaN,
                        angle: NaN,
                        along: 0,
                        across: 0,
                        xHalf: 0,
                        yHalf: 0,
                    };
                const mx = pts.reduce((s, q) => s + q[0], 0) / n;
                const my = pts.reduce((s, q) => s + q[1], 0) / n;
                let sxx = 0,
                    syy = 0,
                    sxy = 0;
                for (const [x, y] of pts) {
                    sxx += (x - mx) ** 2;
                    syy += (y - my) ** 2;
                    sxy += (x - mx) * (y - my);
                }
                const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy); // from +x, y down
                const ux = Math.cos(theta),
                    uy = Math.sin(theta);
                let along = 0,
                    across = 0,
                    xHalf = 0,
                    yHalf = 0;
                for (const [x, y] of pts) {
                    along = Math.max(
                        along,
                        Math.abs((x - mx) * ux + (y - my) * uy),
                    );
                    across = Math.max(
                        across,
                        Math.abs(-(x - mx) * uy + (y - my) * ux),
                    );
                    xHalf = Math.max(xHalf, Math.abs(x - mx));
                    yHalf = Math.max(yHalf, Math.abs(y - my));
                }
                // Clockwise from up: direction (sin a, -cos a) = (ux, uy).
                const angle = (Math.atan2(ux, -uy) * 180) / Math.PI;
                return {
                    n,
                    dx: mx - cx,
                    dy: my - cy,
                    angle,
                    along,
                    across,
                    xHalf,
                    yHalf,
                };
            },
            { p, half },
        );
}

async function totalInk(page: Page, selector: string) {
    return page
        .locator(selector)
        .first()
        .evaluate((canvas: HTMLCanvasElement) => {
            if (!canvas.width || !canvas.height) return 0;
            const data = canvas
                .getContext('2d')!
                .getImageData(0, 0, canvas.width, canvas.height).data;
            let n = 0;
            for (let i = 3; i < data.length; i += 4) if (data[i] > 0) n++;
            return n;
        });
}

// Moves the real mouse over reference pixel `p` and returns the reference
// cursor position CARTA reports (the input of the transform under test).
async function hover(page: Page, p: Point) {
    const canvas = page
        .getByTestId('viewer-div')
        .locator('.region-stage > .konvajs-content > canvas')
        .first();
    const box = (await canvas.boundingBox())!;
    const v = await page.evaluate(() => {
        const app = (window as any).app;
        return (app.activeFrame.spatialReference ?? app.activeFrame)
            .requiredFrameView;
    });
    // Dispatched on the canvas so a floating widget above it cannot catch it.
    await canvas.dispatchEvent('mousemove', {
        bubbles: true,
        clientX: box.x + ((p.x - v.xMin) / (v.xMax - v.xMin)) * box.width,
        clientY: box.y + ((v.yMax - p.y) / (v.yMax - v.yMin)) * box.height,
    });
    await expect
        .poll(() =>
            page.evaluate((p) => {
                const app = (window as any).app;
                const ref = app.activeFrame.spatialReference ?? app.activeFrame;
                const q = ref.cursorInfo?.posImageSpace;
                return !!q && Math.hypot(q.x - p.x, q.y - p.y) < 0.1;
            }, p),
        )
        .toBe(true);
    return page.evaluate(() => {
        const app = (window as any).app;
        const ref = app.activeFrame.spatialReference ?? app.activeFrame;
        return { ...ref.cursorInfo.posImageSpace } as Point;
    });
}

// --------------------------------------------------------------- catalogs

// catalog-sky.vot: four of five sources fall on the 16 x 16 images.
const catalogSources: Sky[] = [
    { lon: 180.004, lat: -30.003 },
    { lon: 179.999, lat: -30 },
    { lon: 179.995, lat: -29.996 },
    { lon: 180.002, lat: -29.994 },
];

// Loads catalog-sky.vot on the active image and plots it.
async function loadSkyCatalog(page: Page) {
    const carta = new PlaywrightDevPage(page);
    await carta.selectMenuItem('File', 'Import Catalog');
    await pickFile(
        page,
        'catalog-sky.vot',
        `${fixtureBrowserPath}/catalogs`,
        'catalogFileList',
        'Load catalog',
    );
    const widget = page
        .locator('.catalog-overlay')
        .filter({ has: page.getByTestId('catalog-file-dropdown') });
    await widget.getByTestId('catalog-plot-button').click();
    await carta.closeWidget('catalog-overlay');
}

// Marker rings are centered on the reference-image position.
async function expectCatalogMarkers(page: Page, onReference: Point[]) {
    for (const [i, p] of onReference.entries())
        await expect
            .poll(
                async () => {
                    const b = await blob(page, '#catalog-canvas', p, 30);
                    return b.n > 20 && Math.hypot(b.dx, b.dy) < 1.5;
                },
                { message: `marker ${i}` },
            )
            .toBe(true);
}

// ---------------------------------------------------------------- vectors

type Tile = { mip: number; w: number; h: number; d: number[] };
type TileMessage = { fileId: number; channel: number; i: Tile[]; a: Tile[] };

async function captureVectorTiles(page: Page) {
    await page.evaluate(() => {
        const w = window as any;
        w.__vectorTiles = [];
        w.__vectorSub?.unsubscribe();
        const copy = (t: any) => ({
            mip: t.mip,
            w: t.width,
            h: t.height,
            d: t.imageData?.length
                ? Array.from(new Float32Array(t.imageData.slice().buffer))
                : [],
        });
        w.__vectorSub = w.app.backendService.vectorTileStream.subscribe(
            (m: any) =>
                w.__vectorTiles.push({
                    fileId: m.fileId,
                    channel: m.channel,
                    i: m.intensityTiles.map(copy),
                    a: m.angleTiles.map(copy),
                }),
        );
    });
}
const vectorTiles = (page: Page): Promise<TileMessage[]> =>
    page.evaluate(() => (window as any).__vectorTiles);

async function waitForVectors(page: Page) {
    await expect
        .poll(
            () =>
                page.evaluate(
                    () =>
                        (window as any).app.activeFrame.vectorOverlayStore
                            .progress,
                ),
            { timeout: 30000 },
        )
        .toBe(1);
}

const vectorDialog = (page: Page) => page.getByTestId('vector-dialog');

async function applyVectors(
    page: Page,
    o: { angle: string; intensity: string },
) {
    const dialog = vectorDialog(page);
    await page.getByTestId('vector-dialog-button').click();
    await expect(dialog).toBeVisible();
    await dialog
        .getByTestId('vector-field-angular-source-dropdown')
        .selectOption({ label: o.angle });
    await dialog
        .getByTestId('vector-field-intensity-source-dropdown')
        .selectOption({ label: o.intensity });
    const width = dialog.getByTestId('vector-field-averaging-width-input');
    await width.fill('4');
    await width.press('Enter');
    await dialog.getByTestId('vector-field-styling-tab').click();
    const thickness = dialog.getByTestId('vector-field-line-input');
    await thickness.fill('2');
    await thickness.press('Enter');
    const min = dialog.locator('.parameter-length input').first();
    await min.fill('10');
    await min.press('Enter');
    const max = dialog.getByTestId('vector-field-line-length-max-input');
    await max.fill('60');
    await max.press('Enter');
    await dialog
        .getByTestId('vector-field-color-mode-dropdown')
        .selectOption('0');
    await dialog.getByTestId('vector-field-configuration-tab').click();
    await captureVectorTiles(page);
    await dialog.getByTestId('vector-field-apply-button').click();
    await waitForVectors(page);
    await page.getByTestId('vector-dialog-header-close-button').click();
    await expect(dialog).toBeHidden();
}

// Vector block centers for 4-pixel averaging of a 16 x 16 image.
const blocks = [0, 1, 2, 3].flatMap((j) =>
    [0, 1, 2, 3].map((i) => ({ x: 1.5 + 4 * i, y: 1.5 + 4 * j })),
);
const pola = ({ x, y }: Point) => 10 + 6 * x - 3 * y;
const poli = ({ x, y }: Point) => 0.1 + 0.05 * x + 0.02 * y;
// Canvas pixels per screen pixel; lengths in the dialog are screen pixels.
const pixelRatio = (page: Page) =>
    page.evaluate(() => (window as any).app.pixelRatio as number);

async function expectVector(
    page: Page,
    at: Point,
    angle: number,
    length: number,
    label: string,
) {
    const got = await blob(page, '#vector-overlay-canvas', at, 45);
    expect(got.n, `${label} ink`).toBeGreaterThan(0);
    // Block centers are drawn within 2 canvas px of the projected point;
    // 2 deg covers the rasterization of a 2 px wide line of 60 px.
    expect(Math.hypot(got.dx, got.dy), `${label} center`).toBeLessThan(2);
    // Short vectors give a coarser principal axis: allow 120 / length deg.
    expect(angleDiff(got.angle, angle), `${label} angle`).toBeLessThan(
        Math.max(2, 120 / length),
    );
    // Half length plus up to 2 px of feathering and anti-aliasing.
    expect(Math.abs(got.along - length / 2), `${label} length`).toBeLessThan(3);
}

// ------------------------------------------------------------------ tests

test.describe('Spatial Matching', () => {
    test.setTimeout(90_000);

    test('Wide-field AIT image matched to a CAR reference renders and reports projected pixels', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('match-wide-car.fits');
        await carta.loadImage('match-wide-ait.fits', true);
        await toggleSpatialMatch(page, 1, true);
        expect(await reference(page, 1)).toBe('match-wide-car.fits');
        expect(
            await page.evaluate(() => {
                const [car, ait] = (window as any).app.frames;
                return ait.regionSet === car.regionSet;
            }),
        ).toBe(true);
        await page.evaluate(() => {
            const frame = (window as any).app.activeFrame;
            frame.renderConfig.setColorMap('gray');
            frame.renderConfig.setCustomScale(0, 240);
        });

        // Reference pixel centers whose AIT position is within 0.25 px of an
        // AIT pixel center must show that AIT pixel's gray level.
        const inside: [Point, Point][] = [];
        const outside: Point[] = [];
        for (let y = 0; y < 16; y++)
            for (let x = 0; x < 16; x++) {
                const a = aitPixel(car.world({ x, y }));
                const r = { x: Math.round(a.x), y: Math.round(a.y) };
                if (a.x < -1 || a.x > 16 || a.y < -1 || a.y > 16)
                    outside.push({ x, y });
                else if (
                    r.x >= 0 &&
                    r.x <= 15 &&
                    r.y >= 0 &&
                    r.y <= 15 &&
                    Math.hypot(a.x - r.x, a.y - r.y) < 0.25
                )
                    inside.push([{ x, y }, r]);
            }
        expect(inside.length).toBeGreaterThan(30);
        expect(outside.length).toBeGreaterThan(10);
        // The projection is far from affine: a linearization at the reference
        // center picks a different AIT pixel for some samples.
        const c = car.world({ x: 7, y: 7 });
        const a0 = aitPixel(c);
        const ax = aitPixel(car.world({ x: 8, y: 7 }));
        const ay = aitPixel(car.world({ x: 7, y: 8 }));
        let affineError = 0;
        for (let y = 0; y < 16; y++)
            for (let x = 0; x < 16; x++) {
                const a = aitPixel(car.world({ x, y }));
                if (a.x < -0.5 || a.x > 15.5 || a.y < -0.5 || a.y > 15.5)
                    continue;
                const lx =
                    a0.x + (ax.x - a0.x) * (x - 7) + (ay.x - a0.x) * (y - 7);
                const ly =
                    a0.y + (ax.y - a0.y) * (x - 7) + (ay.y - a0.y) * (y - 7);
                affineError = Math.max(
                    affineError,
                    Math.hypot(lx - a.x, ly - a.y),
                );
            }
        // 0.23 px at the AIT corners, so an affine matching would misplace
        // samples that the 0.25 px selection above accepts.
        expect(affineError).toBeGreaterThan(0.2);
        await expect
            .poll(() => renderedPixelRgb(page, 7, 7))
            .toEqual(
                (() => {
                    const r = aitPixel(car.world({ x: 7, y: 7 }));
                    const g = Math.round(
                        (widePattern.ait(Math.round(r.x), Math.round(r.y)) *
                            255) /
                            240,
                    );
                    return [g, g, g, 255];
                })(),
            );
        for (const [p, r] of inside) {
            const rgb = await renderedPixelRgb(page, p.x, p.y);
            const gray = (widePattern.ait(r.x, r.y) * 255) / 240;
            expect(
                Math.abs(rgb[0] - gray),
                `reference (${p.x}, ${p.y}) -> AIT (${r.x}, ${r.y})`,
            ).toBeLessThanOrEqual(2);
        }
        for (const p of outside)
            expect((await renderedPixelRgb(page, p.x, p.y))[3]).toBe(0);

        // With the reference active, the matched image's cursor follows in
        // AIT pixel coordinates.
        await activateRow(page, 0);
        for (const target of [
            { x: 3.3, y: 12.6 },
            { x: 11.7, y: 2.2 },
            { x: 0.4, y: 7.5 },
        ]) {
            const ref = await hover(page, target);
            const want = aitPixel(car.world(ref));
            const got = await page.evaluate(
                () => (window as any).app.frames[1].cursorInfo.posImageSpace,
            );
            expect(Math.abs(got.x - want.x)).toBeLessThan(1e-3);
            expect(Math.abs(got.y - want.y)).toBeLessThan(1e-3);
        }
        await activateRow(page, 1);
        await page.evaluate(() =>
            (window as any).app.frames[0].setCenter(7.5, 7.5),
        );
        await settle(page);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'wide-ait-on-car.png',
        );
    });

    test('Spatially matches CAR and AIT images with pixels wider than 2.5 deg', async ({
        page,
    }) => {
        // CARTA defect: utilities/wcs/wcs.ts:253-256 (getPixelSizes) passes
        // the 1-based header CRPIX to AST.geodesicDistance, whose pixel frame
        // is 0-based, so the pixel aspect ratio is measured one pixel north-
        // east of the reference pixel. At 6 deg (CAR) and 5 deg (AIT) that
        // point is 5-6 deg off the equator, the ratio differs from 1 by more
        // than the 0.1% allowed in FrameStore.ts:1605, hasSquarePixels is
        // false and setSpatialReference (FrameStore.ts:3600) refuses to
        // match ("No valid transform was found"). Remove test.fail when the
        // size is measured at CRPIX - 1.
        test.fail();
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('match-wide-car-6deg.fits');
        await carta.loadImage('match-wide-ait-5deg.fits', true);
        await imageList(page).getByTestId('image-list-1-matching-xy').click();
        await expect
            .poll(() => reference(page, 1), { timeout: 5000 })
            .toBe('match-wide-car-6deg.fits');
    });

    test('Cursor Info reports matched images at projected pixels and dashes unmatched ones', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('match-wide-car.fits');
        await carta.loadImage('match-wide-ait.fits', true);
        await carta.loadImage('match-wide-tan.fits', true);
        await toggleSpatialMatch(page, 1, true);
        await activateRow(page, 0);
        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Cursor Info Widget',
        ]);
        const widget = page.locator('.cursor-info-widget');
        const cell = (row: number, col: number) =>
            widget.getByTestId(`simple-table-${row}-${col}`);
        const xy = async (row: number) => {
            const text = (await cell(row, 4).textContent()) ?? '';
            const m = text.match(/^(-?\d+\.\d{3})(-?\d+\.\d{3})$/);
            return m ? { x: Number(m[1]), y: Number(m[2]) } : text;
        };
        const value = async (row: number) => {
            const text = ((await cell(row, 1).textContent()) ?? '').trim();
            const m = text.match(/^(-?[\d.]+e[+-]\d+)/);
            return m ? Number(m[1]) : text;
        };
        const expectRow = async (row: number, want: Point, v: number) => {
            await expect
                .poll(() => xy(row))
                .toMatchObject({
                    x: expect.closeTo(want.x, 3),
                    y: expect.closeTo(want.y, 3),
                });
            // Shown with up to 5 significant digits.
            await expect.poll(() => value(row)).toBeCloseTo(v, 2);
            await expect(cell(row, 1)).toContainText('K');
        };
        await expect(cell(0, 0)).toHaveText('match-wide-car.fits');
        await expect(cell(2, 0)).toHaveText('match-wide-tan.fits');

        const ref = await hover(page, { x: 4.6, y: 10.4 });
        const sky = car.world(ref);
        const ait = aitPixel(sky);
        const tan = tanPixel(sky);
        const round = (p: Point) => ({
            x: Math.round(p.x),
            y: Math.round(p.y),
        });
        await expectRow(0, ref, widePattern.car(round(ref).x, round(ref).y));
        await expectRow(1, ait, widePattern.ait(round(ait).x, round(ait).y));
        // The unmatched TAN image has no cursor position or value.
        await expect(cell(2, 1)).toHaveText('-');
        await expect(cell(2, 4)).toHaveText('-');

        await toggleSpatialMatch(page, 2, true);
        await activateRow(page, 0);
        const ref2 = await hover(page, { x: 9.2, y: 12.7 });
        const sky2 = car.world(ref2);
        const tan2 = tanPixel(sky2);
        await expectRow(2, tan2, widePattern.tan(round(tan2).x, round(tan2).y));
        // Unmatching AIT hides its row again.
        await toggleSpatialMatch(page, 1, false);
        await activateRow(page, 0);
        await hover(page, { x: 6.2, y: 8.9 });
        await expect(cell(1, 1)).toHaveText('-');
        await expect(cell(1, 4)).toHaveText('-');
        await expect.poll(() => xy(2)).not.toBe('-');
    });

    test('Catalog overlay follows spatial matching from the reference and from the matched image', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        const catalogs = `${fixtureBrowserPath}/catalogs`;
        await carta.goto();
        await pickFile(
            page,
            'catalog-image.fits',
            catalogs,
            'fileList',
            'Load',
        );
        await carta.selectMenuItem('File', 'Append Image');
        await pickFile(
            page,
            'match-rotated.fits',
            fixtureBrowserPath,
            'fileList',
            'Append',
        );
        await activateRow(page, 0);

        const onReference = catalogSources.map((s) => sinPixel(s, cubeGrid));
        const onRotated = catalogSources.map((s) => sinPixel(s, rotatedGrid));
        const glPoints = () =>
            page.evaluate(() => {
                const store = (window as any).app.catalogStore;
                const id = store.activeCatalogFiles.at(-1);
                const data = store.catalogGLData.get(id);
                return Array.from(data.x as Float32Array).map((x, i) => ({
                    x,
                    y: (data.y as Float32Array)[i],
                }));
            });
        // FK5 catalog on ICRS images: frame bias is below 0.02 px here.
        const expectPoints = async (want: Point[]) => {
            await expect.poll(async () => (await glPoints()).length).toBe(5);
            const got = await glPoints();
            for (const [i, p] of want.entries()) {
                expect(Math.abs(got[i].x - p.x), `source ${i} x`).toBeLessThan(
                    0.02,
                );
                expect(Math.abs(got[i].y - p.y), `source ${i} y`).toBeLessThan(
                    0.02,
                );
            }
        };
        const expectMarkers = () => expectCatalogMarkers(page, onReference);

        // 1. Catalog loaded on the reference, viewed on the matched image.
        await loadSkyCatalog(page);
        await expectPoints(onReference);
        await expectMarkers();
        await activateRow(page, 1);
        await expect.poll(() => totalInk(page, '#catalog-canvas')).toBe(0);
        await toggleSpatialMatch(page, 1, true);
        await expectMarkers();
        await settle(page);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'catalog-on-matched-image.png',
        );

        // 2. Catalog loaded on the matched image (stored in its own pixels),
        //    viewed on the reference after the first catalog is closed.
        await activateRow(page, 0);
        await page.evaluate(() => {
            const store = (window as any).app.catalogStore;
            [...store.activeCatalogFiles].forEach((id: number) =>
                store.close(id),
            );
        });
        await expect.poll(() => totalInk(page, '#catalog-canvas')).toBe(0);
        await activateRow(page, 1);
        await loadSkyCatalog(page);
        await expectPoints(onRotated);
        await activateRow(page, 0);
        await expectMarkers();
        await toggleSpatialMatch(page, 1, false);
        await activateRow(page, 0);
        await expect.poll(() => totalInk(page, '#catalog-canvas')).toBe(0);
    });

    test('Vector overlays keep sky positions and angles across matched images', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('match-pola.fits');
        await carta.loadImage('match-rotated.fits', true);
        await toggleSpatialMatch(page, 1, true);
        await activateRow(page, 0);
        const ratio = await pixelRatio(page);

        // Vectors computed on the reference (POLA) image.
        await applyVectors(page, { angle: 'Current image', intensity: 'None' });
        const expectPola = async () => {
            for (const b of blocks)
                await expectVector(
                    page,
                    b,
                    screenAngle(sinWorld(b, cubeGrid), pola(b), cubeGrid),
                    60 * ratio,
                    `POLA ${b.x},${b.y}`,
                );
        };
        await expectPola();
        // Seen with the matched, rotated image active: unchanged on screen.
        await activateRow(page, 1);
        await expectPola();
        await activateRow(page, 0);
        await page.getByTestId('vector-dialog-button').click();
        await vectorDialog(page)
            .getByTestId('vector-field-clear-button')
            .click();
        await page.getByTestId('vector-dialog-header-close-button').click();
        await expect
            .poll(() => totalInk(page, '#vector-overlay-canvas'))
            .toBe(0);

        // Vectors computed on the matched, rotated image (angles 20 + 4x)
        // and drawn on the reference. CARTA draws matched vector angles from
        // the reference image's +y axis, which is north here, so the expected
        // direction is the sky position angle projected onto the reference.
        await activateRow(page, 1);
        await applyVectors(page, { angle: 'Current image', intensity: 'None' });
        const tiles = await vectorTiles(page);
        const angles = tiles.flatMap((t) => t.a.flatMap((a) => a.d));
        expect(angles).toEqual(blocks.map((b) => 20 + 4 * b.x));
        const expectRotated = async () => {
            for (const b of blocks) {
                const at = between(b, rotatedGrid, cubeGrid);
                if (at.x < 1 || at.x > 14 || at.y < 1 || at.y > 14) continue;
                await expectVector(
                    page,
                    at,
                    screenAngle(
                        sinWorld(b, rotatedGrid),
                        20 + 4 * b.x,
                        cubeGrid,
                    ),
                    60 * ratio,
                    `rotated ${b.x},${b.y}`,
                );
            }
        };
        await expectRotated();
        await activateRow(page, 0);
        await expectRotated();
        await settle(page);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'vectors-from-matched-image.png',
        );
        // Unmatched, the rotated image's vectors leave the reference.
        await toggleSpatialMatch(page, 1, false);
        await activateRow(page, 0);
        await expect
            .poll(() => totalInk(page, '#vector-overlay-canvas'))
            .toBe(0);
    });

    test('POLA and POLI images draw vectors from their own pixel values', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('match-pola.fits');
        const ratio = await pixelRatio(page);

        // POLA: angle from the image, no intensity, so every vector is
        // lengthMax long. The 4 x 4 block mean of the linear formula is the
        // formula at the block center.
        await applyVectors(page, { angle: 'Current image', intensity: 'None' });
        let tiles = await vectorTiles(page);
        expect(tiles.flatMap((t) => t.a.flatMap((a) => a.d))).toEqual(
            blocks.map(pola),
        );
        for (const b of blocks)
            await expectVector(
                page,
                b,
                -pola(b),
                60 * ratio,
                `POLA ${b.x},${b.y}`,
            );
        await settle(page);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'vectors-pola.png',
        );

        // POLI: intensity only, drawn as squares whose side runs linearly
        // from lengthMin (10) at the weakest block to lengthMax (60).
        await carta.loadImage('match-poli.fits', true);
        await applyVectors(page, { angle: 'None', intensity: 'Current image' });
        tiles = await vectorTiles(page);
        const intensity = tiles.flatMap((t) => t.i.flatMap((a) => a.d));
        const want = blocks.map(poli);
        intensity.forEach((v, i) => expect(v).toBeCloseTo(want[i], 5));
        const lo = Math.min(...want);
        const hi = Math.max(...want);
        for (const b of blocks) {
            const side = (10 + ((poli(b) - lo) / (hi - lo)) * 50) * ratio;
            const got = await blob(page, '#vector-overlay-canvas', b, 45);
            expect(got.n, `POLI ${b.x},${b.y}`).toBeGreaterThan(0);
            expect(Math.hypot(got.dx, got.dy)).toBeLessThan(2);
            // Half side plus feathering; a square's extent along its axis.
            expect(
                Math.abs(got.xHalf - side / 2),
                `POLI ${b.x},${b.y} width`,
            ).toBeLessThan(3);
            expect(
                Math.abs(got.yHalf - side / 2),
                `POLI ${b.x},${b.y} height`,
            ).toBeLessThan(3);
        }
        await settle(page);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'vectors-poli.png',
        );
    });

    test('Stokes line cube computes PA and PI per channel', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('match-iquv-line.fits');
        const ratio = await pixelRatio(page);
        // Block means of Q and U, then PA = atan2(U, Q) / 2, PI = hypot(Q, U).
        const expected = (z: number) =>
            blocks.map((b) => {
                let q = 0;
                let u = 0;
                for (let dy = -1.5; dy <= 1.5; dy++)
                    for (let dx = -1.5; dx <= 1.5; dx++) {
                        const x = b.x + dx;
                        const y = b.y + dy;
                        const psi = (15 + 25 * z + 3 * x) * rad;
                        const p = 0.2 + 0.02 * y;
                        q += (p * Math.cos(2 * psi)) / 16;
                        u += (p * Math.sin(2 * psi)) / 16;
                    }
                return {
                    pa: (0.5 * Math.atan2(u, q)) / rad,
                    pi: Math.hypot(q, u),
                };
            });
        const check = async (z: number) => {
            const tiles = (await vectorTiles(page)).filter(
                (t) => t.channel === z,
            );
            const pa = tiles.flatMap((t) => t.a.flatMap((a) => a.d));
            const pi = tiles.flatMap((t) => t.i.flatMap((a) => a.d));
            const want = expected(z);
            expect(pa).toHaveLength(16);
            want.forEach((w, i) => {
                expect(angleDiff(pa[i], w.pa), `PA ${i}`).toBeLessThan(0.01);
                expect(pi[i]).toBeCloseTo(w.pi, 5);
            });
            const lo = Math.min(...want.map((w) => w.pi));
            const hi = Math.max(...want.map((w) => w.pi));
            // The overlay canvas is redrawn in an animation frame after React
            // renders the complete store (VectorOverlayView componentDidUpdate),
            // so it can still show the previous channel: retry until it shows
            // this one.
            await expect(async () => {
                for (const [i, b] of blocks.entries())
                    await expectVector(
                        page,
                        b,
                        -want[i].pa,
                        (10 + ((want[i].pi - lo) / (hi - lo)) * 50) * ratio,
                        `channel ${z} ${b.x},${b.y}`,
                    );
            }).toPass({ timeout: 10_000 });
        };
        await applyVectors(page, {
            angle: 'Computed PA',
            intensity: 'Computed PI',
        });
        await check(0);
        await captureVectorTiles(page);
        await page.evaluate(() =>
            (window as any).app.activeFrame.setChannel(2),
        );
        await expect
            .poll(async () =>
                (await vectorTiles(page)).some((t) => t.channel === 2),
            )
            .toBe(true);
        await waitForVectors(page);
        await check(2);
        await settle(page);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'vectors-stokes-line-channel2.png',
        );
    });
});

test.describe('Regions on Matched Images', () => {
    test.setTimeout(90_000);

    const regionCanvas = '.region-stage > .konvajs-content > canvas';
    const regions = (page: Page, row: number, own = false) =>
        page.evaluate(
            ({ row, own }) => {
                const frame = (window as any).app.frames[row];
                const set = own ? frame.frameRegionSet : frame.regionSet;
                return set.regions
                    .filter((r: any) => r.regionId > 0)
                    .map((r: any) => ({
                        type: r.regionType,
                        points: r.controlPoints.map((p: any) => ({
                            x: p.x,
                            y: p.y,
                        })),
                        rotation: r.rotation,
                    }));
            },
            { row, own },
        );
    const close = (got: Point, want: Point, tol: number, label: string) => {
        expect(Math.abs(got.x - want.x), `${label} x`).toBeLessThan(tol);
        expect(Math.abs(got.y - want.y), `${label} y`).toBeLessThan(tol);
    };

    async function importRegionFile(
        page: Page,
        carta: PlaywrightDevPage,
        name: string,
    ) {
        await carta.selectMenuItem('File', 'Import Regions');
        await pickFile(
            page,
            name,
            fixtureBrowserPath,
            'fileList',
            'Load region',
        );
    }

    async function cubeAndRotated(page: Page) {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.loadImage('match-rotated.fits', true);
        await toggleSpatialMatch(page, 1, true);
        return carta;
    }

    // Outline ink at the middle of each rectangle edge, none at the center.
    async function expectRectangleDrawn(
        page: Page,
        center: Point,
        size: Point,
    ) {
        const edges = [
            { x: center.x - size.x / 2, y: center.y },
            { x: center.x + size.x / 2, y: center.y },
            { x: center.x, y: center.y - size.y / 2 },
            { x: center.x, y: center.y + size.y / 2 },
        ];
        for (const e of edges)
            await expect
                .poll(() => blob(page, regionCanvas, e, 4).then((b) => b.n))
                .toBeGreaterThan(0);
        expect((await blob(page, regionCanvas, center, 4)).n).toBe(0);
    }

    test('Single-panel viewer renders shared regions on the matched image', async ({
        page,
    }) => {
        await cubeAndRotated(page);
        expect(
            await page.evaluate(
                () =>
                    (window as any).app.widgetsStore.imageMultiPanelEnabled ??
                    false,
            ),
        ).toBe(false);
        await activateRow(page, 0);
        const canvas = page
            .getByTestId('viewer-div')
            .locator(regionCanvas)
            .first();
        // Rectangles are created center-out: the drag sets the half size.
        const drag = async (from: Point, to: Point) => {
            const box = (await canvas.boundingBox())!;
            const v = await page.evaluate(() => {
                const app = (window as any).app;
                return (app.activeFrame.spatialReference ?? app.activeFrame)
                    .requiredFrameView;
            });
            const client = (p: Point) => ({
                x: box.x + ((p.x - v.xMin) / (v.xMax - v.xMin)) * box.width,
                y: box.y + ((v.yMax - p.y) / (v.yMax - v.yMin)) * box.height,
            });
            await page.getByTestId('rectangle-region-shortcut-button').click();
            const s0 = client(from);
            const s1 = client(to);
            await page.mouse.move(s0.x, s0.y);
            await page.mouse.down();
            await page.mouse.move(s1.x, s1.y, { steps: 5 });
            await page.mouse.up();
        };
        const white = () =>
            page.evaluate(() =>
                (window as any).app.activeFrame.regionSet.regions
                    .filter((r: any) => r.regionId > 0)
                    .forEach((r: any) => {
                        r.setColor('#FFFFFF');
                        r.setLineWidth(2);
                        r.setDashLength(0);
                    }),
            );

        // Drawn on the reference.
        await drag({ x: 6, y: 5.5 }, { x: 9, y: 8 });
        await expect.poll(() => regions(page, 0).then((r) => r.length)).toBe(1);
        let [first] = await regions(page, 0);
        close(
            first.points[0],
            { x: 6, y: 5.5 },
            0.05,
            'reference rectangle center',
        );
        close(first.points[1], { x: 6, y: 5 }, 0.1, 'reference rectangle size');
        await white();
        await expectRectangleDrawn(page, first.points[0], first.points[1]);

        // Single panel with the matched image active: same set, same place.
        await activateRow(page, 1);
        expect(await regions(page, 1)).toEqual(await regions(page, 0));
        await expectRectangleDrawn(page, first.points[0], first.points[1]);

        // Drawn while the matched image is active: stored in reference pixels.
        await drag({ x: 12, y: 11.5 }, { x: 14, y: 13 });
        await expect.poll(() => regions(page, 0).then((r) => r.length)).toBe(2);
        const second = (await regions(page, 0))[1];
        close(
            second.points[0],
            { x: 12, y: 11.5 },
            0.05,
            'matched rectangle center',
        );
        close(second.points[1], { x: 4, y: 3 }, 0.1, 'matched rectangle size');
        await white();
        await expectRectangleDrawn(page, second.points[0], second.points[1]);
        await page.evaluate(() =>
            (window as any).app.activeFrame.regionSet.deselectRegion?.(),
        );
        await settle(page);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'regions-on-matched-single-panel.png',
        );
        [first] = await regions(page, 0);
        await activateRow(page, 0);
        await expectRectangleDrawn(page, second.points[0], second.points[1]);
    });

    test('Region files load into the reference image whichever matched image is active', async ({
        page,
    }) => {
        const carta = await cubeAndRotated(page);
        // match-world.crtf: centerbox at (179.998, -29.997) deg, 10" x 7.2";
        // symbol at (180.003, -30.002) deg. Same ICRS frame as the images.
        const box = sinPixel({ lon: 179.998, lat: -29.997 }, cubeGrid);
        const symbol = sinPixel({ lon: 180.003, lat: -30.002 }, cubeGrid);
        const expectWorld = async (start: number) => {
            await expect
                .poll(() => regions(page, 0).then((r) => r.length))
                .toBe(start + 2);
            const got = (await regions(page, 0)).slice(start);
            expect(got.map((r) => r.type)).toEqual([3, 0]);
            close(got[0].points[0], box, 0.02, 'box center');
            close(got[0].points[1], { x: 10 / 3.6, y: 2 }, 0.02, 'box size');
            close(got[1].points[0], symbol, 0.02, 'symbol');
        };
        await activateRow(page, 1);
        await importRegionFile(page, carta, 'match-world.crtf');
        await expectWorld(0);
        expect(await regions(page, 1)).toEqual(await regions(page, 0));
        await activateRow(page, 0);
        await importRegionFile(page, carta, 'match-world.crtf');
        await expectWorld(2);

        // Pixel coordinates are read in the reference grid even when the
        // matched (rotated) image is active, because regions belong to the
        // reference (AppStore.importRegion targets spatialReference).
        await activateRow(page, 1);
        await importRegionFile(page, carta, 'match-pixel.crtf');
        await expect.poll(() => regions(page, 0).then((r) => r.length)).toBe(6);
        const pixel = (await regions(page, 0)).slice(4);
        close(pixel[0].points[0], { x: 4, y: 10 }, 1e-6, 'pixel box center');
        close(pixel[0].points[1], { x: 3, y: 2 }, 1e-6, 'pixel box size');
        close(pixel[1].points[0], { x: 11, y: 5 }, 1e-6, 'pixel symbol');
        // The Region List of the active matched image lists all six.
        await page.getByTestId('region-list-0-header-title').click();
        const list = page.getByTestId('region-list-table');
        await expect(list.getByTestId('region-list-table-row-7')).toBeVisible();
    });

    test('An appended image inherits shared regions and keeps them when unmatched', async ({
        page,
    }) => {
        // Keep the auto-matching preference in this page only.
        await page.route('**/database/preferences', async (route) => {
            if (route.request().method() === 'GET') await route.fallback();
            else await route.fulfill({ json: { success: true } });
        });
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await importRegionFile(page, carta, 'match-pixel.crtf');
        await expect.poll(() => regions(page, 0).then((r) => r.length)).toBe(2);

        await page.getByTestId('preference-dialog-button').click();
        const preferences = page.getByRole('dialog', {
            name: 'Preferences',
            exact: true,
        });
        const spatial = preferences.getByRole('checkbox', {
            name: 'Spatial',
            exact: true,
        });
        await spatial.locator('..').click();
        await expect(spatial).toBeChecked();
        await page.getByTestId('preference-dialog-header-close-button').click();

        await carta.loadImage('match-rotated.fits', true);
        await expect.poll(() => reference(page, 1)).toBe('cube.fits');
        expect(await regions(page, 1)).toEqual(await regions(page, 0));
        await page.getByTestId('region-list-0-header-title').click();
        await expect(
            page
                .getByTestId('region-list-table')
                .getByTestId('region-list-table-row-3'),
        ).toBeVisible();

        // Unmatching copies the shared regions into the image's own pixels.
        await toggleSpatialMatch(page, 1, false);
        await expect
            .poll(() => regions(page, 1, true).then((r) => r.length))
            .toBe(2);
        const own = await regions(page, 1, true);
        expect(own.map((r) => r.type)).toEqual([3, 0]);
        close(
            own[0].points[0],
            between({ x: 4, y: 10 }, cubeGrid, rotatedGrid),
            0.01,
            'box center',
        );
        // Size scales by 0.001 / 0.0008. The rotated image's +x axis points
        // 30 deg counter-clockwise on the reference, so the reference-aligned
        // box is at -30 deg in the rotated image.
        close(own[0].points[1], { x: 3.75, y: 2.5 }, 0.01, 'box size');
        expect(angleDiff(own[0].rotation, -30), 'box rotation').toBeLessThan(
            0.1,
        );
        close(
            own[1].points[0],
            between({ x: 11, y: 5 }, cubeGrid, rotatedGrid),
            0.01,
            'symbol',
        );
        // The reference keeps its own copies unchanged.
        const kept = await regions(page, 0);
        close(kept[0].points[0], { x: 4, y: 10 }, 1e-6, 'reference box');
    });
});

test.describe('Generators on Matched Cubes', () => {
    test.setTimeout(90_000);

    // Row of the active frame's x spatial profile under cursor (x, y).
    async function profileRow(page: Page, y: number) {
        await page.evaluate((y) => {
            const frame = (window as any).app.activeFrame;
            frame.setCursorPosition({ x: 0, y });
            frame.updateCursorRegion({ x: 0, y });
        }, y);
        const read = () =>
            page.evaluate((y) => {
                const app = (window as any).app;
                const frame = app.activeFrame;
                const store = app.spatialProfiles.get(
                    `${frame.frameInfo.fileId}-0`,
                );
                const profile = store?.profiles?.get('x');
                if (!profile || Math.round(store.y) !== y) return null;
                return Array.from(profile.values ?? []) as number[];
            }, y);
        await expect.poll(read).not.toBeNull();
        return (await read())!;
    }

    const header = (page: Page, name: string, key: string) =>
        page.evaluate(
            ({ name, key }) => {
                const frame = (window as any).app.frames.find(
                    (f: any) => f.filename === name,
                );
                const entry =
                    frame.frameInfo.fileInfoExtended.headerEntries.find(
                        (e: any) => e.name === key,
                    );
                return entry?.numericValue ?? Number(entry?.value);
            },
            { name, key },
        );

    async function generatePv(page: Page, image: string, regionLabel: string) {
        const carta = new PlaywrightDevPage(page);
        const before = (await getFrames(page)).map((f) => f.id);
        await carta.selectMenuItem('Widgets', 'PV Generator');
        const frames = await getFrames(page);
        await imageDropdown(page).selectOption(
            String(frames.find((f) => f.filename === image)!.id),
        );
        await pvCutDropdown(page).selectOption({ label: regionLabel });
        // Keep earlier PV images so each cut gets its own frame.
        const keep = pvPanel(page)
            .locator('.bp6-form-group')
            .filter({ hasText: 'Keep previous PV image(s)' })
            .getByRole('checkbox');
        if (!(await keep.isChecked())) await keepSwitch(page).click();
        await coordDropdown(page).selectOption('Channel');
        // Width 1: wider cuts average along the line (LineProfiles defect).
        await averageWidthInput(page).fill('1');
        await averageWidthInput(page).press('Tab');
        await generateButton(page).click();
        await expect
            .poll(
                async () =>
                    (await getFrames(page)).find(
                        (f) => !before.includes(f.id) && f.isPVImage,
                    ),
                {
                    timeout: 30000,
                },
            )
            .toBeTruthy();
        await generatorCloseBtn(page).first().click();
        return (await getFrames(page)).find(
            (f) => !before.includes(f.id) && f.isPVImage,
        )!;
    }

    test('Moments from a matched cube use its own data and start unmatched', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.loadImage('matching-cube.fits', true);
        await toggleSpatialMatch(page, 1, true);
        await imageList(page).getByTestId('image-list-1-matching-z').click();
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.frames[1].spectralReference
                            ?.filename,
                ),
            )
            .toBe('cube.fits');

        await page.locator('#SpectralProfilerButton').click();
        await page.getByTestId('moment-generator-button').click();
        await expect(panel(page)).toBeVisible();
        await moveSettings(page);
        await control(page, 'image-dropdown').selectOption({
            label: '1: matching-cube.fits',
        });
        await control(page, 'region-dropdown').selectOption({ label: 'Image' });
        await panel(page)
            .getByTestId('spectral-profiler-coordinate-dropdown')
            .selectOption('Channel');
        // "Auto spatial matching" is offered only when the source is the
        // spatial reference (MomentGeneratorComponent.tsx:323), and
        // AppStore.ts:1613 matches new maps only for that source, so a map
        // made from a matched cube starts unmatched.
        await expect(
            panel(page).getByLabel('Auto spatial matching'),
        ).toHaveCount(0);
        const [moment] = await generate(page, ['0'], 'matching-cube.fits');
        expect(moment.filename).toMatch(
            /^matching-cube\.fits\.moment\.integrated/,
        );
        expect(moment.matching).toBeNull();

        // matching-cube.fits = 2 x cube.fits: 2 [1,2,4,8,16] (1 + y/16) K per
        // 1 km/s channel, column 2 sums to 0, and (1, 1) is NaN.
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.activeFrame.filename),
            )
            .toBe(moment.filename);
        expect(moment.unit).toMatch(/K.?km\/s/);
        const row = await profileRow(page, 6);
        expect(row).toHaveLength(16);
        row.forEach((v, x) =>
            expect(v, `x=${x}`).toBeCloseTo(x === 2 ? 0 : 62 * (1 + 6 / 16), 3),
        );
        expect((await profileRow(page, 1))[1]).toBeNaN();

        // Matched by hand, the map is placed like its source: the reference
        // pixel under the cursor maps to the moment pixel 1.73 px east.
        await toggleSpatialMatch(page, 2, true);
        expect(await reference(page, 2)).toBe('cube.fits');
        await activateRow(page, 0);
        const ref = await hover(page, { x: 5.1, y: 9.2 });
        const want = between(ref, cubeGrid, matchingCubeGrid);
        const got = await page.evaluate(
            (name) =>
                (window as any).app.frames.find((f: any) => f.filename === name)
                    .cursorInfo.posImageSpace,
            moment.filename,
        );
        expect(Math.abs(got.x - want.x)).toBeLessThan(1e-3);
        expect(Math.abs(got.y - want.y)).toBeLessThan(1e-3);
    });

    test('PV images from a wide-field CAR cube use angular offsets', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('match-wide-car.fits');
        // Row at latitude +14 deg: pixel steps are equal great-circle arcs,
        // so CARTA keeps one box per pixel.
        await page.evaluate(async () => {
            const set = (window as any).app.activeFrame.regionSet;
            await set.addRegionAsync(1, [
                { x: 1, y: 14 },
                { x: 13, y: 14 },
            ]);
            await set.addRegionAsync(1, [
                { x: 1, y: 3 },
                { x: 13, y: 15 },
            ]);
        });
        const row = await generatePv(page, 'match-wide-car.fits', 'Region 1');
        expect(row.width).toBe(13);
        expect(row.height).toBe(3);
        const arc =
            (2 * Math.asin(Math.cos(14 * rad) * Math.sin(1 * rad))) / rad;
        expect(await header(page, row.filename, 'CDELT1')).toBeCloseTo(arc, 6);
        for (const z of [0, 1, 2]) {
            const values = await profileRow(page, z);
            // Boxes run from the line end (x = 13) back to its start (x = 1).
            expect(values).toEqual(
                Array.from({ length: 13 }, (_, i) =>
                    widePattern.car(13 - i, 14, z),
                ),
            );
        }

        // Diagonal line: arcs between pixels change with latitude, so CARTA
        // switches to fixed angular steps of CDELT2 = 2 deg; the number of
        // steps is twice round(angular length / 2 deg / 2).
        const pv = await generatePv(page, 'match-wide-car.fits', 'Region 2');
        const a = car.world({ x: 1, y: 3 });
        const b = car.world({ x: 13, y: 15 });
        const sep =
            Math.acos(
                Math.sin(a.lat * rad) * Math.sin(b.lat * rad) +
                    Math.cos(a.lat * rad) *
                        Math.cos(b.lat * rad) *
                        Math.cos((a.lon - b.lon) * rad),
            ) / rad;
        // Pixel-step arcs along this cut vary by more than CARTA's 1% of
        // CDELT2 (72"), which is what forces the angular path.
        const arcs = Array.from({ length: 12 }, (_, i) => {
            const p = car.world({ x: 1 + i, y: 3 + i });
            const q = car.world({ x: 2 + i, y: 4 + i });
            return (
                Math.acos(
                    Math.sin(p.lat * rad) * Math.sin(q.lat * rad) +
                        Math.cos(p.lat * rad) *
                            Math.cos(q.lat * rad) *
                            Math.cos((p.lon - q.lon) * rad),
                ) / rad
            );
        });
        expect((Math.max(...arcs) - Math.min(...arcs)) * 3600).toBeGreaterThan(
            72,
        );
        expect(pv.width).toBe(2 * Math.round(sep / 2 / 2));
        expect(await header(page, pv.filename, 'CDELT1')).toBeCloseTo(2, 6);
        const values = await profileRow(page, 0);
        expect(values.length).toBe(pv.width);
        expect(values.every((v) => Number.isFinite(v))).toBe(true);
    });

    test('PV image from a matched cube samples the matched cube along the transformed cut', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.loadImage('matching-cube.fits', true);
        await toggleSpatialMatch(page, 1, true);
        // A vertical cut on the reference at the x that maps to column 2 of
        // the matching cube (the column with spectrum -2..2), y = 2 .. 12.
        // Kept exactly vertical: a slanted cut uses 3-pixel boxes, and those
        // average across the cut (LineBoxRegions.cc:118, see LineProfiles).
        const x = between({ x: 2, y: 7 }, matchingCubeGrid, cubeGrid).x;
        expect(x).toBeCloseTo(0.268, 2);
        for (const y of [2, 12])
            expect(between({ x, y }, cubeGrid, matchingCubeGrid).x).toBeCloseTo(
                2,
                2,
            );
        const start = { x, y: 2 };
        const end = { x, y: 12 };
        await page.evaluate(
            async ({ start, end }) => {
                await (window as any).app.activeFrame.regionSet.addRegionAsync(
                    1,
                    [start, end],
                );
            },
            { start, end },
        );
        const pv = await generatePv(page, 'matching-cube.fits', 'Region 1');
        expect(pv.width).toBe(11);
        expect(pv.height).toBe(5);
        for (const z of [0, 2, 4]) {
            const values = await profileRow(page, z);
            // 2 x [-2, -1, 0, 1, 2][z] x (1 + y/16), boxes from y = 12 to 2.
            // Sampling the untransformed cut (column 0 of either cube) would
            // give positive values from the [1, 2, 4, 8, 16] spectrum.
            values.forEach((v, i) =>
                expect(v, `z=${z} i=${i}`).toBeCloseTo(
                    2 * (z - 2) * (1 + (12 - i) / 16),
                    4,
                ),
            );
        }
    });
});

async function openTwoScales(page: Page) {
    // Both images cover the same sky. The second has pixels half as wide.
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('contour-dashes.fits');
    await carta.loadImage('contour-dashes-matched.fits', true);
    await activateRow(page, 0);
}

// Images with the same sky and values as match-pola.fits in another pixel order.
// The two conversions between the pixels of the image and of match-pola.fits are
// the same, and so are the two for the rotation of a region.
const reflections: {
    title: string;
    file: string;
    convert: (p: Point) => Point;
    rotation: (deg: number) => number;
}[] = [
    {
        title: 'the east on the right',
        file: 'match-mirrored.fits',
        convert: ({ x, y }) => ({ x: 14 - x, y }),
        rotation: (deg) => -deg,
    },
    {
        title: 'the declination on the X axis',
        file: 'match-dec-first.fits',
        convert: ({ x, y }) => ({ x: y, y: x }),
        rotation: (deg) => 90 - deg,
    },
    {
        title: 'two channels and the declination on the X axis',
        file: 'match-dec-first-cube.fits',
        convert: ({ x, y }) => ({ x: y, y: x }),
        rotation: (deg) => 90 - deg,
    },
];
for (const { title, file, convert, rotation } of reflections)
    test(`An image with ${title} is drawn at its sky positions when matched`, async ({
        page,
    }) => {
        test.setTimeout(90_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('match-pola.fits');
        await carta.loadImage(file, true);
        await page.evaluate(() =>
            (window as any).app.frames.forEach((frame: any) =>
                frame.renderConfig.setCustomScale(-40, 110),
            ),
        );
        await toggleSpatialMatch(page, 1, true);

        // The raster shows the values of the reference.
        const samples = [2, 7, 12].flatMap((x) =>
            [1, 6, 13].map((y) => ({ x, y })),
        );
        const colors = async () => {
            const result: number[][] = [];
            for (const { x, y } of samples)
                result.push(await renderedPixelRgb(page, x, y));
            return result;
        };
        await activateRow(page, 0);
        await expect.poll(async () => (await colors())[0][3]).toBe(255);
        const expected = await colors();
        expect(new Set(expected.map(String)).size).toBe(samples.length);
        await activateRow(page, 1);
        await expect.poll(colors).toEqual(expected);

        // The cursor is at the same sky position in both images.
        const at = await hover(page, { x: 10, y: 4 });
        await expect
            .poll(() =>
                page.evaluate((p) => {
                    const q = (window as any).app.frames[1].cursorInfo
                        ?.posImageSpace;
                    return q ? Math.hypot(q.x - p.x, q.y - p.y) : Infinity;
                }, convert(at)),
            )
            .toBeLessThan(0.01);

        // Contour of 40: the line 6x - 3y = 30, which goes up by 2 pixels for
        // each pixel to the right.
        await page.evaluate(() => {
            const frame = (window as any).app.frames[1];
            frame.contourConfig.setContourConfiguration([40], 0, 1);
            frame.contourConfig.setEnabled(true);
            frame.applyContours();
        });
        for (const p of [
            { x: 7, y: 4 },
            { x: 10, y: 10 },
        ])
            await expect
                .poll(
                    async () => {
                        const line = await blob(page, '#contour-canvas', p, 20);
                        return (
                            line.n > 20 &&
                            Math.hypot(line.dx, line.dy) < 3 &&
                            angleDiff(line.angle, Math.atan2(1, 2) / rad) < 3
                        );
                    },
                    { message: `contour at ${p.x},${p.y}` },
                )
                .toBe(true);

        // Vectors of the matched image, at the means of its 4 x 4 blocks.
        await applyVectors(page, { angle: 'Current image', intensity: 'None' });
        const length = 60 * (await pixelRatio(page));
        const expectVectors = async () => {
            for (const b of blocks) {
                const p = convert(b);
                if (p.x < 1 || p.x > 14 || p.y < 1 || p.y > 14) continue;
                await expectVector(
                    page,
                    p,
                    screenAngle(sinWorld(p, cubeGrid), pola(p), cubeGrid),
                    length,
                    `vector ${p.x},${p.y}`,
                );
            }
        };
        await expectVectors();
        await activateRow(page, 0);
        await expectVectors();
        await activateRow(page, 1);

        // A region of the reference, drawn with the matched image active.
        await page.evaluate(() =>
            (window as any).app.frames[0].regionSet.addRegionAsync(
                3,
                [
                    { x: 4, y: 9 },
                    { x: 5, y: 2 },
                ],
                30,
            ),
        );
        await settle(page);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            file.replace('.fits', '-matched.png'),
        );

        // The vectors would cover the markers of the catalog.
        await page.evaluate(() => {
            const frame = (window as any).app.frames[1];
            frame.clearVectorOverlay();
            frame.clearContours();
        });
        await activateRow(page, 1);
        await loadSkyCatalog(page);
        const positions = catalogSources.map((source) =>
            sinPixel(source, cubeGrid),
        );
        await expectCatalogMarkers(page, positions);
        await activateRow(page, 0);
        await expectCatalogMarkers(page, positions);

        // Without the matching, the image keeps the region on the same sky.
        await toggleSpatialMatch(page, 1, false);
        const region = await page.evaluate(() => {
            const regions = (window as any).app.frames[1].regionSet.regions;
            const { center, size, rotation } = regions.at(-1);
            return { center: { ...center }, size: { ...size }, rotation };
        });
        const center = convert({ x: 4, y: 9 });
        expect(region.center.x).toBeCloseTo(center.x, 3);
        expect(region.center.y).toBeCloseTo(center.y, 3);
        expect(region.size.x).toBeCloseTo(5, 3);
        expect(region.size.y).toBeCloseTo(2, 3);
        expect(angleDiff(region.rotation, rotation(30))).toBeLessThan(0.01);
    });

// Directions on the screen, in degrees clockwise from up. The position angle of
// the beam is 30 deg from the north to the east.
for (const { title, file, own } of [
    {
        title: 'the east on the right',
        file: 'match-beam-mirrored.fits',
        own: { north: 0, east: 90, beam: 30 },
    },
    {
        title: 'the declination on the X axis',
        file: 'match-beam-dec-first.fits',
        own: { north: 90, east: 180, beam: 120 },
    },
])
    test(`The compass and the beam follow the sky on an image with ${title}`, async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('match-beam.fits');
        await carta.loadImage(file, true);
        const expectDirections = async (
            row: number,
            want: { north: number; east: number; beam: number },
        ) => {
            await activateRow(page, row);
            const got = () =>
                page.evaluate(() => {
                    const find = (type: string) =>
                        (window as any).Konva.stages
                            .filter(
                                (stage: any) => stage.container().isConnected,
                            )
                            .flatMap((stage: any) => stage.find(type));
                    const label = (text: string) =>
                        find('Text').find((node: any) => node.text() === text);
                    const north = label('N');
                    const east = label('E');
                    // The arrows of the compass start at the same point.
                    const arrow = north?.getParent().findOne('Arrow');
                    const [x, y] = arrow?.points() ?? [];
                    const angle = (node: any) =>
                        (Math.atan2(node.x() - x, y - node.y()) * 180) /
                        Math.PI;
                    return north && east
                        ? { north: angle(north), east: angle(east) }
                        : null;
                });
            for (const key of ['north', 'east'] as const)
                await expect
                    .poll(
                        async () => {
                            const angle = (await got())?.[key] ?? NaN;
                            return Math.abs(wrap(angle - want[key])) < 0.5;
                        },
                        { message: `${key} on row ${row}` },
                    )
                    .toBe(true);
            await expect
                .poll(
                    async () => {
                        const ink = await blob(
                            page,
                            '.beam-profile-stage canvas',
                            { x: 7, y: 7 },
                            5000,
                        );
                        return angleDiff(ink.angle, want.beam);
                    },
                    { message: `beam on row ${row}` },
                )
                // The outline of the small ellipse has pixel steps.
                .toBeLessThan(3);
        };
        const addCompass = (row: number) =>
            page.evaluate(
                (row) =>
                    (window as any).app.frames[
                        row
                    ].regionSet.addAnnCompassRegion({ x: 7, y: 7 }, 100),
                row,
            );
        const onReference = { north: 0, east: -90, beam: -30 };

        await addCompass(1);
        await expectDirections(1, own);
        await toggleSpatialMatch(page, 1, true);
        // The matched images show the regions of the reference.
        await page.evaluate(() => {
            const { regionSet } = (window as any).app.frames[0];
            for (const region of regionSet.regions.slice(1))
                regionSet.deleteRegion(region);
        });
        await addCompass(0);
        await expectDirections(0, onReference);
        await expectDirections(1, onReference);
    });

// One pixel of each image is this many pixels of match-pola.fits.
for (const { title, file, pixelSize } of [
    { title: 'mirrored', file: 'match-mirrored.fits', pixelSize: 1 },
    { title: 'rotated', file: 'match-rotated.fits', pixelSize: 0.8 },
    {
        title: 'declination-first',
        file: 'match-dec-first.fits',
        pixelSize: 1,
    },
])
    test(`The arrow keys move a region in their direction on a matched ${title} image`, async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('match-pola.fits');
        await carta.loadImage(file, true);
        await toggleSpatialMatch(page, 1, true);
        const modifier = await page.evaluate(async () => {
            const app = (window as any).app;
            const { regionSet } = app.frames[0];
            regionSet.selectSingleRegion(
                await regionSet.addRegionAsync(3, [
                    { x: 7, y: 7 },
                    { x: 4, y: 2 },
                ]),
            );
            return app.modifierString.replace(/[\s+]/g, '');
        });
        const fine =
            { alt: 'Alt', ctrl: 'Control', cmd: 'Meta', shift: 'Shift' }[
                modifier as string
            ] ?? 'Alt';
        // The matched image is drawn in the directions of the reference, so
        // the steps in pixels of the reference are the steps on the screen.
        const center = () =>
            page.evaluate(() => {
                const { x, y } = (
                    window as any
                ).app.frames[0].regionSet.regions.at(-1).center;
                return [x, y];
            });
        const step = async (key: string) => {
            const before = await center();
            await page.keyboard.press(key);
            await expect.poll(center).not.toEqual(before);
            const after = await center();
            return [after[0] - before[0], after[1] - before[1]];
        };
        const expectStep = (got: number[], want: number[]) =>
            want.forEach((value, i) => expect(got[i]).toBeCloseTo(value, 3));

        await activateRow(page, 0);
        await page.mouse.move(0, 0);
        const right = await step('ArrowRight');
        const up = await step('ArrowUp');
        expect(right[0]).toBeGreaterThan(0);
        expect(up[1]).toBeGreaterThan(0);

        await activateRow(page, 1);
        await page.mouse.move(0, 0);
        expectStep(await step('ArrowRight'), right);
        expectStep(await step('ArrowUp'), up);
        // With the modifier key a step is one pixel of the active image.
        expectStep(await step(`${fine}+ArrowRight`), [pixelSize, 0]);
        expectStep(await step(`${fine}+ArrowUp`), [0, pixelSize]);
    });

test('A frozen cursor samples the matched image before moving again', async ({
    page,
}) => {
    await openTwoScales(page);
    await page.evaluate(() => {
        const app = (window as any).app;
        const [first] = app.frames;
        first.setCursorPosition({ x: 40, y: 12 });
        first.updateCursorRegion({ x: 40, y: 12 });
        app.setCursorFrozen(true);
    });
    // Both CRPIX pairs are one-based. (40,12) projects to (81,25).
    const checkValue = async (x: number, y: number) => {
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const frame = (window as any).app.frames[1];
                    const c = frame.cursorValue;
                    const pos = frame.cursorInfo?.posImageSpace;
                    const requested = frame.frameRegionSet.regions[0]?.center;
                    return [pos, requested, c?.position]
                        .map((p) => [Math.round(p?.x), Math.round(p?.y)])
                        .concat([[c?.value]]);
                }),
            )
            .toEqual([[x, y], [x, y], [x, y], [y / 2]]);
    };
    await toggleSpatialMatch(page, 1, true);
    await checkValue(81, 25);
    await page.evaluate(() => (window as any).app.setCursorFrozen(false));
    await hover(page, { x: 44, y: 9 });
    await checkValue(89, 19);
});

test('Unmatching an image with smaller pixels keeps the sky and landmark in place', async ({
    page,
}) => {
    await openTwoScales(page);
    await toggleSpatialMatch(page, 1, true);
    await activateRow(page, 1);
    // Project the same off-center sky landmark onto the canvas from each
    // grid. Compare tangent-plane offsets in degrees and canvas fractions.
    const view = () =>
        page.evaluate(() => {
            const f = (window as any).app.frames[1];
            const ref = f.spatialReference;
            const v = (ref ?? f).requiredFrameView;
            const step = ref ? 0.001 : 0.0005;
            const width = v.xMax - v.xMin,
                height = v.yMax - v.yMin;
            return [
                width * step,
                ((v.xMin + v.xMax) / 2 - (ref ? 47 : 95)) * step,
                ((v.yMin + v.yMax) / 2 - (ref ? 11 : 23)) * step,
                ((ref ? 40 : 81) - v.xMin) / width,
                (v.yMax - (ref ? 12 : 25)) / height,
            ];
        });
    const before = await view();
    await toggleSpatialMatch(page, 1, false);
    const after = await view();
    // 1e-5 degree is 2% of a fine pixel.
    after.forEach((value, i) => expect(value).toBeCloseTo(before[i], 5));
});

for (const format of ['DS9', 'CRTF']) {
    test(
        'Matched rotated rectangle exports world coordinates to ' + format,
        async ({ page }) => {
            const carta = new PlaywrightDevPage(page);
            await carta.goto();
            await carta.loadImage('cube.fits');
            await carta.loadImage('matching-cube.fits', true);
            await toggleSpatialMatch(page, 1, true);
            await activateRow(page, 1);
            const center = { x: 5, y: 9 },
                size = { x: 5, y: 3 };
            await page.evaluate(
                async ({ center, size }) => {
                    await (
                        window as any
                    ).app.activeFrame.regionSet.addRegionAsync(
                        3,
                        [center, size],
                        30,
                        'SkyBox',
                    );
                },
                { center, size },
            );
            const name =
                'skybox-' +
                randomUUID() +
                (format === 'DS9' ? '.reg' : '.crtf');
            const output = path.join(fixtureFolder, name);
            const dialog = page.getByTestId('file-browser-dialog');
            const directory = dialog.getByPlaceholder(
                'Input directory path with respect to the top level folder',
            );
            try {
                await carta.selectMenuItem('File', 'Export Regions');
                await dialog.locator('.edit-path-button').click();
                await directory.fill(fixtureBrowserPath);
                await directory.press('Enter');
                await dialog
                    .getByTestId('export-region-file-type-dropdown')
                    .click();
                await page
                    .getByRole('menuitem', { name: format + ' region file' })
                    .click();
                await dialog
                    .getByRole('button', { name: /^(World|Pixel)$/ })
                    .click();
                await page
                    .getByRole('menuitem', { name: 'World coordinates' })
                    .click();
                await dialog.getByPlaceholder('Enter file name').fill(name);
                await dialog
                    .getByRole('button', {
                        name: 'Export regions',
                        exact: true,
                    })
                    .click();
                await expect(dialog).toBeHidden();
                const text = await readFile(output, 'utf8');
                expect(text).toMatch(/icrs/i);
                const row = text
                    .split('\n')
                    .find((line) =>
                        line.startsWith(format === 'DS9' ? 'box(' : 'rotbox'),
                    )!;
                const [lon, lat, width, height, angle] = row
                    .match(/-?\d+(?:\.\d+)?/g)!
                    .map(Number);
                // Matched regions use the reference grid. Compare ICRS degrees before importing.
                const expected = sinWorld(center, cubeGrid);
                expect(lon).toBeCloseTo(expected.lon, 7);
                expect(lat).toBeCloseTo(expected.lat, 7);
                expect([width, height, angle]).toEqual([18, 10.8, 30]);
                await activateRow(page, 0);
                await page.evaluate(() => {
                    const f = (window as any).app.activeFrame;
                    f.regionSet.deleteRegion(f.regionSet.regions[1]);
                });
                await carta.selectMenuItem('File', 'Import Regions');
                await pickFile(
                    page,
                    name,
                    fixtureBrowserPath,
                    'fileList',
                    'Load region',
                );
                const geometry = () =>
                    page.evaluate(() => {
                        const r = (window as any).app.activeFrame.regionSet
                            .regions[1];
                        return (
                            r && {
                                center: r.center,
                                size: r.size,
                                rotation: r.rotation,
                            }
                        );
                    });
                await expect.poll(geometry).toBeTruthy();
                const got = await geometry();
                const sky = sinWorld(got.center, cubeGrid);
                expect(sky.lon).toBeCloseTo(expected.lon, 7);
                expect(sky.lat).toBeCloseTo(expected.lat, 7);
                expect(got.rotation).toBeCloseTo(30, 4);
                const pixels = (p: Point, s: Point, angle: number) => {
                    const selected: number[] = [];
                    const c = Math.cos(angle * rad),
                        t = Math.sin(angle * rad);
                    for (let y = 0; y < 16; y++)
                        for (let x = 0; x < 16; x++) {
                            const dx = x - p.x,
                                dy = y - p.y;
                            if (
                                Math.abs(dx * c + dy * t) <= s.x / 2 &&
                                Math.abs(-dx * t + dy * c) <= s.y / 2
                            )
                                selected.push(16 * y + x);
                        }
                    return selected;
                };
                const inside = pixels(center, size, 30);
                expect(pixels(got.center, got.size, got.rotation)).toEqual(
                    inside,
                );
                // Confirm that the backend samples the same pixels after the import.
                await carta.selectMenuItem('Widgets', 'Statistics Widget');
                const widget = page.getByTestId('stats-0-content');
                const id = await page.evaluate(
                    () =>
                        (window as any).app.activeFrame.regionSet.regions[1]
                            .regionId,
                );
                await widget
                    .getByTestId('region-dropdown')
                    .selectOption(String(id));
                const value = async (key: string) =>
                    parseFloat(
                        await widget
                            .getByTestId('statistics-table')
                            .locator('tbody tr')
                            .filter({ hasText: new RegExp('^' + key) })
                            .locator('td')
                            .nth(1)
                            .innerText(),
                    );
                await expect.poll(() => value('NumPixels')).toBe(inside.length);
                const mean =
                    inside.reduce(
                        (sum, i) =>
                            sum +
                            (i % 16 === 2 ? -2 : 1) *
                                (1 + Math.floor(i / 16) / 16),
                        0,
                    ) / inside.length;
                await expect.poll(() => value('Mean')).toBeCloseTo(mean, 5);
            } finally {
                await rm(output, { force: true });
            }
        },
    );
}

test('Matching keeps regions created at one clock reading and their sampling widths', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    await carta.loadImage('matching-cube.fits', true);
    if (await reference(page, 1)) await toggleSpatialMatch(page, 1, false);
    // A browser can round its clock, so that separate actions get the same time.
    await page.evaluate(async () => {
        const [first, second] = (window as any).app.frames;
        const time = performance.now();
        performance.now = () => time;
        await first.regionSet.addRegionAsync(0, [{ x: 8, y: 8 }]);
        await second.regionSet.addRegionAsync(0, [{ x: 6, y: 6 }]);
        delete (performance as any).now;
        const line = await second.regionSet.addRegionAsync(1, [
            { x: 4, y: 4 },
            { x: 9, y: 4 },
        ]);
        line.setLineRegionSampleWidth(7);
    });
    await toggleSpatialMatch(page, 1, true);
    // Region type and sampling width: two points, and the line.
    const regions = await page.evaluate(() =>
        (window as any).app.frames[0].regionSet.regions
            .slice(1)
            .map((r: any) => [
                r.regionType,
                r.regionType === 1 ? r.lineRegionSampleWidth : 0,
            ]),
    );
    expect(regions).toEqual([
        [0, 0],
        [0, 0],
        [1, 7],
    ]);

    await toggleSpatialMatch(page, 1, false);
    await page.evaluate(() => {
        const line = (window as any).app.frames[1].regionSet.regions.find(
            (r: any) => r.regionType === 1,
        );
        line.setLineRegionSampleWidth(9);
    });
    await toggleSpatialMatch(page, 1, true);
    expect(
        await page.evaluate(() =>
            (window as any).app.frames[0].regionSet.regions
                .filter((r: any) => r.regionType === 1)
                .map((r: any) => r.lineRegionSampleWidth),
        ),
    ).toEqual([7, 9]);
});

test('Image export waits for the vectors of a matched image', async ({
    page,
    baseURL,
}, testInfo) => {
    // Hold the vectors of the second image, which has file ID 1.
    const VECTOR_OVERLAY_TILE_DATA = 82;
    const held: Array<() => void> = [];
    let hold = true;
    await page.routeWebSocket(
        new RegExp('localhost:' + new URL(baseURL!).port + '/'),
        (ws) => {
            const server = ws.connectToServer();
            server.onMessage((message) => {
                const data = Buffer.from(message);
                if (
                    hold &&
                    data.length >= 13 &&
                    data.readUInt16LE(0) === VECTOR_OVERLAY_TILE_DATA &&
                    data[8] === 13 &&
                    data.readInt32LE(9) === 1
                )
                    held.push(() => ws.send(message));
                else ws.send(message);
            });
        },
    );
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('match-pola.fits');
    await carta.loadImage('match-rotated.fits', true);
    await toggleSpatialMatch(page, 1, true);
    await page.evaluate(() =>
        (window as any).app.imageViewConfigStore.setMultiPanelEnabled(false),
    );
    await activateRow(page, 1);
    const showVectors = (pixelAveraging: number) =>
        page.evaluate((pixelAveraging) => {
            const frame = (window as any).app.frames[1];
            // The angle is the pixel value, without an intensity.
            frame.vectorOverlayConfig.setVectorOverlayConfiguration(
                0,
                -1,
                pixelAveraging,
                false,
                false,
                0,
                false,
                0,
                0,
                1,
            );
            frame.applyVectorOverlay();
        }, pixelAveraging);
    await showVectors(4);
    await activateRow(page, 0);
    await expect.poll(() => held.length).toBeGreaterThan(0);

    const exportPng = async (name: string, afterClick = async () => {}) => {
        const pending = page.waitForEvent('download');
        await page.evaluate(() => (window as any).app.exportImage(1));
        await afterClick();
        const file = testInfo.outputPath(name);
        await (await pending).saveAs(file);
        return readFile(file);
    };
    let downloads = 0;
    page.on('download', () => downloads++);
    const early = await exportPng('early.png', async () => {
        // An export takes about 1 s when nothing is loading.
        await page.waitForTimeout(3000);
        expect.soft(downloads).toBe(0);
        hold = false;
        held.forEach((send) => send());
    });
    await expect
        .poll(() => totalInk(page, '#vector-overlay-canvas'))
        .toBeGreaterThan(0);
    await settle(page);
    const late = await exportPng('late.png');
    expect(early.equals(late)).toBe(true);

    // An error of the backend ends the wait, also for the next export.
    hold = true;
    held.length = 0;
    await showVectors(8);
    await expect.poll(() => held.length).toBeGreaterThan(0);
    downloads = 0;
    await exportPng('failed.png', async () => {
        await page.waitForTimeout(3000);
        expect.soft(downloads).toBe(0);
        await page.evaluate(() =>
            (window as any).app.handleErrorStream({
                severity: 1,
                tags: ['vector field'],
                message: 'Error processing vector field image',
            }),
        );
    });
    await exportPng('after-failed.png');
});
