import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
    load,
    moveSettings,
    panel,
    PlaywrightDevPage,
    pvCutDropdown,
    renderedPixelRgb,
} from '../utilities';
import { copyWithCards } from './helpers/fits';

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
function aitPixel({ lon, lat }: Sky, lon0 = 40, size = 2.4): Point {
    const phi = wrap(lon - lon0) * rad;
    const theta = lat * rad;
    const gamma =
        Math.sqrt(2 / (1 + Math.cos(theta) * Math.cos(phi / 2))) / rad;
    return {
        x: 7 - (2 * gamma * Math.cos(theta) * Math.sin(phi / 2)) / size,
        y: 7 + (gamma * Math.sin(theta)) / size,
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

/** Reads the first plane of a FITS file with 32-bit floats. */
function readFits(file: string) {
    const bytes = readFileSync(file);
    const cards = new Map<string, string>();
    let at = 0;
    for (let isEnd = false; !isEnd; at += 80) {
        const card = bytes.toString('ascii', at, at + 80);
        const key = card.slice(0, 8).trim();
        if (!cards.has(key)) cards.set(key, card.slice(10).split('/')[0]);
        isEnd = key === 'END';
    }
    const header = (key: string) => Number(cards.get(key));
    expect(header('BITPIX')).toBe(-32);
    const start = Math.ceil(at / 2880) * 2880;
    const width = header('NAXIS1');
    return {
        header,
        width,
        height: header('NAXIS2'),
        value: (x: number, y: number) =>
            bytes.readFloatBE(start + 4 * (y * width + x)),
    };
}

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
        // The pixels are square at the reference pixel, and not one pixel beside
        // it, so this needs the size at the right place: images without square
        // pixels cannot be matched.
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('match-wide-car-6deg.fits');
        await carta.loadImage('match-wide-ait-5deg.fits', true);
        await toggleSpatialMatch(page, 1, true);
        expect(await reference(page, 1)).toBe('match-wide-car-6deg.fits');

        // CAR: CRVAL (30, 0), 6 deg pixels. AIT: CRVAL (42, 0), 5 deg pixels.
        await activateRow(page, 0);
        for (const target of [
            { x: 3.3, y: 10.6 },
            { x: 9.7, y: 4.2 },
            { x: 6.4, y: 7.5 },
        ]) {
            const ref = await hover(page, target);
            const want = aitPixel(
                { lon: 30 - 6 * (ref.x - 7), lat: 6 * (ref.y - 7) },
                42,
                5,
            );
            const got = await page.evaluate(
                () => (window as any).app.frames[1].cursorInfo.posImageSpace,
            );
            expect(Math.abs(got.x - want.x)).toBeLessThan(1e-3);
            expect(Math.abs(got.y - want.y)).toBeLessThan(1e-3);
        }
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
            const m = text.match(/^(-?\d+(?:\.\d+)?(?:e[+-]\d+)?)/);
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

        // catalog-sky.vot: four of five sources fall on the 16 x 16 images.
        const sources: Sky[] = [
            { lon: 180.004, lat: -30.003 },
            { lon: 179.999, lat: -30 },
            { lon: 179.995, lat: -29.996 },
            { lon: 180.002, lat: -29.994 },
        ];
        const onReference = sources.map((s) => sinPixel(s, cubeGrid));
        const onRotated = sources.map((s) => sinPixel(s, rotatedGrid));
        const loadCatalog = async () => {
            await carta.selectMenuItem('File', 'Import Catalog');
            await pickFile(
                page,
                'catalog-sky.vot',
                catalogs,
                'catalogFileList',
                'Load catalog',
            );
            const widget = page
                .locator('.catalog-overlay')
                .filter({ has: page.getByTestId('catalog-file-dropdown') });
            await widget.getByTestId('catalog-plot-button').click();
            await carta.closeWidget('catalog-overlay');
        };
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
        // Marker rings are centered on the reference-image position.
        const expectMarkers = async () => {
            for (const [i, p] of onReference.entries())
                await expect
                    .poll(
                        async () => {
                            const b = await blob(
                                page,
                                '#catalog-canvas',
                                p,
                                30,
                            );
                            return b.n > 20 && Math.hypot(b.dx, b.dy) < 1.5;
                        },
                        { message: `marker ${i}` },
                    )
                    .toBe(true);
        };

        // 1. Catalog loaded on the reference, viewed on the matched image.
        await loadCatalog();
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
        await loadCatalog();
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

    const degrees = (angle: number) => angle * rad;
    /** The corners of a rectangle, or the points of another region. */
    function outline(region: {
        type: number;
        points: Point[];
        rotation: number;
    }): Point[] {
        if (region.type !== 3) return region.points;
        const [center, size] = region.points;
        const [c, s] = [
            Math.cos(degrees(region.rotation)),
            Math.sin(degrees(region.rotation)),
        ];
        return [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
        ].map(([i, j]) => {
            const [u, v] = [(i * size.x) / 2, (j * size.y) / 2];
            return {
                x: center.x + c * u - s * v,
                y: center.y + s * u + c * v,
            };
        });
    }

    async function addRotatedRegions(page: Page) {
        await page.evaluate(async () => {
            const { regionSet } = (window as any).app.frames[0];
            const add = (type: number, points: number[][], rotation: number) =>
                regionSet.addRegionAsync(
                    type,
                    points.map(([x, y]) => ({ x, y })),
                    rotation,
                );
            await add(3, [[9, 8], [6, 3]], 30); // prettier-ignore
            await add(6, [[2, 2], [6, 3], [4, 6]], 0); // prettier-ignore
            await add(1, [[3, 12], [10, 14]], 0); // prettier-ignore
        });
        const added = await regions(page, 0);
        expect(added.map((r) => r.type)).toEqual([3, 6, 1]);
        return added;
    }

    async function exportRegions(
        page: Page,
        carta: PlaywrightDevPage,
        name: string,
        format: 'CRTF' | 'DS9',
        coordinates: 'World' | 'Pixel',
    ) {
        await carta.selectMenuItem('File', 'Export Regions');
        const dialog = page.getByTestId('file-browser-dialog');
        await dialog.locator('.edit-path-button').click();
        const directory = dialog.getByPlaceholder(
            'Input directory path with respect to the top level folder',
        );
        await directory.fill(fixtureBrowserPath);
        await directory.press('Enter');
        await dialog.getByTestId('export-region-file-type-dropdown').click();
        await page
            .getByRole('menuitem', { name: `${format} region file` })
            .click();
        await dialog.getByRole('button', { name: /^(World|Pixel)$/ }).click();
        await page
            .getByRole('menuitem', { name: `${coordinates} coordinates` })
            .click();
        await dialog.getByPlaceholder('Enter file name').fill(name);
        await dialog
            .getByRole('button', { name: 'Export regions', exact: true })
            .click();
        await expect(dialog).toBeHidden();
        await expect
            .poll(() => existsSync(path.join(fixtureFolder, name)))
            .toBe(true);
    }

    for (const isMatched of [false, true])
        test(`Rotated regions load back at the same place after an export from ${isMatched ? 'a matched image' : 'their own image'}`, async ({
            page,
        }) => {
            const carta = await cubeAndRotated(page);
            const original = await addRotatedRegions(page);
            // The pixels in a file are those of the exported image, and an import reads them as those
            // of the reference. So only world coordinates come back from a matched image.
            const files = (['CRTF', 'DS9'] as const).flatMap((format) =>
                (isMatched
                    ? (['World'] as const)
                    : (['World', 'Pixel'] as const)
                ).map((coordinates) => ({
                    format,
                    coordinates,
                    name: `e2e-regions-${randomUUID()}.${format === 'CRTF' ? 'crtf' : 'reg'}`,
                })),
            );
            try {
                await activateRow(page, isMatched ? 1 : 0);
                for (const { name, format, coordinates } of files)
                    await exportRegions(page, carta, name, format, coordinates);
                for (const { name, format, coordinates } of files) {
                    await page.evaluate(() => {
                        const { regionSet } = (window as any).app.frames[0];
                        for (const region of regionSet.regions.slice(1))
                            regionSet.deleteRegion(region);
                    });
                    await expect.poll(() => regions(page, 0)).toEqual([]);
                    await importRegionFile(page, carta, name);
                    await expect
                        .poll(() => regions(page, 0).then((r) => r.length))
                        .toBe(original.length);
                    const label = `${format} ${coordinates}`;
                    for (const [i, got] of (await regions(page, 0)).entries()) {
                        // A rectangle can come back as a polygon. Compare where the corners are.
                        const corners = outline(got);
                        const wanted = outline(original[i]);
                        expect(corners, label).toHaveLength(wanted.length);
                        for (const corner of wanted) {
                            const distances = corners.map((c) =>
                                Math.hypot(c.x - corner.x, c.y - corner.y),
                            );
                            expect(
                                Math.min(...distances),
                                `${label}, region ${i}, corner (${corner.x}, ${corner.y})`,
                            ).toBeLessThan(0.03);
                        }
                    }
                }
            } finally {
                for (const { name } of files)
                    rmSync(path.join(fixtureFolder, name), { force: true });
            }
        });

    for (const isMatched of [false, true])
        test(`Saves the part of an image in a rotated region of ${isMatched ? 'its spatial reference' : 'its own'}`, async ({
            page,
        }) => {
            const carta = new PlaywrightDevPage(page);
            await carta.goto();
            if (isMatched) {
                await carta.loadImage('cube.fits');
                await carta.loadImage('match-rotated.fits', true);
                await toggleSpatialMatch(page, 1, true);
                await activateRow(page, 1);
            } else await carta.loadImage('match-rotated.fits');
            // match-rotated.fits is itself turned by 30 degrees against cube.fits.
            const rotation = isMatched ? -10 : 30;
            await page.evaluate(
                (rotation) =>
                    (window as any).app.frames[0].regionSet.addRegionAsync(
                        3,
                        [
                            { x: 8, y: 7 },
                            { x: 7, y: 4 },
                        ],
                        rotation,
                        'ROI',
                    ),
                rotation,
            );
            const name = `e2e-save-${randomUUID()}.fits`;
            const file = path.join(fixtureFolder, name);
            try {
                await carta.selectMenuItem('File', 'Save Image');
                const dialog = page.getByTestId('file-browser-dialog');
                await dialog.locator('.edit-path-button').click();
                const directory = dialog.getByPlaceholder(
                    'Input directory path with respect to the top level folder',
                );
                await directory.fill(fixtureBrowserPath);
                await directory.press('Enter');
                await dialog
                    .locator('.region-select select')
                    .selectOption({ label: 'ROI (RECTANGLE)' });
                await dialog.getByPlaceholder('Enter file name').fill(name);
                await dialog
                    .getByRole('button', { name: 'Save', exact: true })
                    .click();
                await expect(dialog).toBeHidden({ timeout: 30_000 });
                await expect.poll(() => existsSync(file)).toBe(true);

                const image = readFits(file);
                // match-rotated.fits has CRPIX 8.5. The difference is where the part starts.
                const start = {
                    x: 8.5 - image.header('CRPIX1'),
                    y: 8.5 - image.header('CRPIX2'),
                };
                const [c, s] = [
                    Math.cos(degrees(rotation)),
                    Math.sin(degrees(rotation)),
                ];
                let [inside, outside] = [0, 0];
                for (let y = 0; y < image.height; y++)
                    for (let x = 0; x < image.width; x++) {
                        const pixel = { x: x + start.x, y: y + start.y };
                        const p = isMatched
                            ? between(pixel, rotatedGrid, cubeGrid)
                            : pixel;
                        const u = c * (p.x - 8) + s * (p.y - 7);
                        const v = -s * (p.x - 8) + c * (p.y - 7);
                        // How far the pixel is inside the rectangle of 7 by 4 pixels
                        const depth = Math.min(
                            3.5 - Math.abs(u),
                            2 - Math.abs(v),
                        );
                        const label = `pixel (${pixel.x}, ${pixel.y})`;
                        if (depth > 0.1) {
                            inside++;
                            expect(image.value(x, y), label).toBeCloseTo(
                                20 + 4 * pixel.x,
                                3,
                            );
                        } else if (depth < -0.8) {
                            outside++;
                            expect(image.value(x, y), label).toBeNaN();
                        }
                    }
                // The rectangle has 28 pixels of the image that it is in.
                expect(inside).toBeGreaterThan(20);
                expect(outside).toBeGreaterThan(0);
            } finally {
                rmSync(file, { force: true });
            }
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
                if (!profile || Math.round(store.getPoint('x')?.y) !== y)
                    return null;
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

test('An image whose pixels are not square is not matched, and the message says so', async ({
    page,
}) => {
    const folder = mkdtempSync(path.join(fixtureFolder, 'pixels-'));
    try {
        copyWithCards('cube.fits', path.join(folder, 'wide.fits'), {
            CDELT1: -0.00101,
        });
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await load(page, 'cube.fits');
        await load(page, 'wide.fits', true, folder);
        await page
            .getByTestId('layer-list-0-content')
            .getByTestId('image-list-1-matching-xy')
            .click();
        await expect(
            page.getByText(
                'Could not enable spatial matching of wide.fits to reference image cube.fits. The pixels of wide.fits are not square.',
                { exact: true },
            ),
        ).toBeVisible();
        expect(
            await page.evaluate(
                () => (window as any).app.frames[1].spatialReference ?? null,
            ),
        ).toBeNull();
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
});
