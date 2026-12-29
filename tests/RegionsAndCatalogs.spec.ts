import { expect, test, type Page } from '../fixtures';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fixtureBrowserPath, PlaywrightDevPage } from '../utilities';

// cube.fits: 16x16 SIN, CRPIX 8 (1-based), CRVAL 180/-30, CDELT 0.001 deg, ICRS.
// Inverse SIN projection copied from test_data/create-regions.mjs, so world
// coordinates are computed independently of CARTA and casacore.
const rad = Math.PI / 180;
const [ra0, dec0, cdelt, crpix0] = [180, -30, 0.001, 7];
function world(px: number, py: number): [number, number] {
    const l = -(px - crpix0) * cdelt * rad;
    const m = (py - crpix0) * cdelt * rad;
    const n = Math.sqrt(1 - l * l - m * m);
    const d0 = dec0 * rad;
    const ra = ra0 + Math.atan2(l, n * Math.cos(d0) - m * Math.sin(d0)) / rad;
    const dec = Math.asin(m * Math.cos(d0) + n * Math.sin(d0)) / rad;
    return [ra, dec];
}
// One cube.fits pixel is 0.001 deg = 3.6 arcsec along both axes.
const arcsec = (px: number) => (px * cdelt * 3600).toFixed(4);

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

// ---------------------------------------------------------------------------
// Region export

type RegionSpec = {
    kind: 'point' | 'box' | 'ellipse' | 'poly' | 'circle' | 'rotbox' | 'line';
    type: number; // CARTA.RegionType
    points: [number, number][]; // CARTA control points (0-based image pixels)
    rotation?: number; // CARTA rotation, degrees counter-clockwise from north
    name?: string;
};

// Ellipse control point 2 holds the semi-axes in CARTA's (x, y) order; the
// same order is written to both dialects.
const exportRegions: RegionSpec[] = [
    { kind: 'point', type: 0, points: [[5, 9]] },
    {
        kind: 'box',
        type: 3,
        points: [
            [4, 10],
            [3, 5],
        ],
        name: 'Box',
    },
    {
        kind: 'ellipse',
        type: 4,
        points: [
            [11, 4],
            [1.5, 3],
        ],
        rotation: 30,
    },
    {
        kind: 'poly',
        type: 6,
        points: [
            [2, 2],
            [6, 2],
            [4, 5],
        ],
    },
    {
        kind: 'circle',
        type: 4,
        points: [
            [12, 12],
            [2, 2],
        ],
    },
    {
        kind: 'rotbox',
        type: 3,
        points: [
            [9, 8],
            [4, 2],
        ],
        rotation: 45,
    },
    {
        kind: 'line',
        type: 1,
        points: [
            [1, 14],
            [6, 13],
        ],
    },
];

const crtfHeader = '#CRTFv0 CASA Region Text Format version 0';
const crtfColor = '2ee6d6'; // CARTA's default region color #2EE6D6, lower case

// CRTF in pixel coordinates: 0-based pixels with 4 decimals, rotation in deg.
function crtfPixelLine(r: RegionSpec) {
    const p = ([x, y]: [number, number]) =>
        `[${x.toFixed(4)}pix, ${y.toFixed(4)}pix]`;
    const [c, s] = r.points;
    const shape = {
        // CARTA sends a point annotation style; its default square shape is 's'.
        point: () => `symbol [${p(c)}, s]`,
        box: () => `centerbox [${p(c)}, ${p(s)}]`,
        rotbox: () => `rotbox [${p(c)}, ${p(s)}, ${r.rotation}deg]`,
        ellipse: () => `ellipse [${p(c)}, ${p(s)}, ${r.rotation}deg]`,
        circle: () => `circle [${p(c)}, ${s[0].toFixed(4)}pix]`,
        poly: () => `poly [${r.points.map(p).join(', ')}]`,
        line: () => `line [${r.points.map(p).join(', ')}]`,
    }[r.kind]();
    let style = `coord=ICRS, linewidth=2, linestyle=-, color=${crtfColor}`;
    if (r.name)
        style += `, label="${r.name}", labelcolor=${crtfColor}, labelpos=top, font=Helvetica, fontsize=10, fontstyle=normal, usetex=false`;
    if (r.kind === 'point') style += ', symsize=1, symthick=1';
    return `${shape} ${style}`;
}

// CRTF in world coordinates (printed by casa::AnnRegion): degrees with 8
// decimals, lengths in arcsec, angles with 8 decimals. Unlabelled regions
// carry casa's default bold font; labelled ones the normal font CARTA sets.
function crtfWorldLine(r: RegionSpec) {
    const w = ([x, y]: [number, number]) => {
        const [ra, dec] = world(x, y);
        return `[${ra.toFixed(8)}deg, ${dec.toFixed(8)}deg]`;
    };
    const len = ([x, y]: [number, number]) =>
        `[${arcsec(x)}arcsec, ${arcsec(y)}arcsec]`;
    const angle = `${(r.rotation ?? 0).toFixed(8)}deg`;
    const [c, s] = r.points;
    const shape = {
        point: () => `symbol [${w(c)}, s]`,
        box: () => `centerbox [${w(c)}, ${len(s)}]`,
        rotbox: () => `rotbox [${w(c)}, ${len(s)}, ${angle}]`,
        ellipse: () => `ellipse [${w(c)}, ${len(s)}, ${angle}]`,
        circle: () => `circle [${w(c)}, ${arcsec(s[0])}arcsec]`,
        poly: () => `poly [${r.points.map(w).join(', ')}]`,
        line: () => `line [${r.points.map(w).join(', ')}]`,
    }[r.kind]();
    let style = `coord=ICRS, linewidth=2, linestyle=-, symsize=1, symthick=1, color=${crtfColor}, font=Helvetica, fontsize=10, fontstyle=${r.name ? 'normal' : 'bold'}, usetex=false`;
    if (r.name)
        style += `, label="${r.name}", labelcolor=${crtfColor}, labelpos=top`;
    return `${shape} ${style}`;
}

const ds9Header = (system: string) => [
    /^# Region file format: DS9 CARTA \S+$/, // the version changes per build
    'global color=green dashlist=8 3 width=1 font="helvetica 10 normal roman" select=1 highlite=1 dash=0 fixed=0 edit=1 move=1 delete=1 include=1 source=1',
    system,
];
const ds9Style = (r: RegionSpec) =>
    ` # color=#2EE6D6 width=2${r.name ? ` text={${r.name}} font="helvetica 10 normal roman"` : ''}`;
// ds9 measures angles from the x axis, so an ellipse angle is CARTA's + 90.
const ds9Angle = (r: RegionSpec) =>
    String((r.rotation ?? 0) + (r.kind === 'ellipse' ? 90 : 0));

// ds9 image coordinates are 1-based, written with 2 decimals.
function ds9PixelLine(r: RegionSpec) {
    const p = ([x, y]: [number, number]) =>
        `${(x + 1).toFixed(2)}, ${(y + 1).toFixed(2)}`;
    const [c, s] = r.points;
    const size = s && `${s[0].toFixed(2)}, ${s[1].toFixed(2)}`;
    const shape = {
        point: () => `point(${p(c)})`,
        box: () => `box(${p(c)}, ${size}, ${ds9Angle(r)})`,
        rotbox: () => `box(${p(c)}, ${size}, ${ds9Angle(r)})`,
        ellipse: () => `ellipse(${p(c)}, ${size}, ${ds9Angle(r)})`,
        circle: () => `circle(${p(c)}, ${s[0].toFixed(2)})`,
        poly: () => `polygon(${r.points.map(p).join(', ')})`,
        line: () => `line(${r.points.map(p).join(', ')})`,
    }[r.kind]();
    return shape + ds9Style(r);
}

// ds9 world coordinates: degrees with 9 decimals, lengths in arcsec (").
function ds9WorldLine(r: RegionSpec) {
    const w = ([x, y]: [number, number]) =>
        world(x, y)
            .map((v) => v.toFixed(9))
            .join(', ');
    const [c, s] = r.points;
    const size = s && `${arcsec(s[0])}", ${arcsec(s[1])}"`;
    const shape = {
        point: () => `point(${w(c)})`,
        box: () => `box(${w(c)}, ${size}, ${ds9Angle(r)})`,
        rotbox: () => `box(${w(c)}, ${size}, ${ds9Angle(r)})`,
        ellipse: () => `ellipse(${w(c)}, ${size}, ${ds9Angle(r)})`,
        circle: () => `circle(${w(c)}, ${arcsec(s[0])}")`,
        poly: () => `polygon(${r.points.map(w).join(', ')})`,
        line: () => `line(${r.points.map(w).join(', ')})`,
    }[r.kind]();
    return shape + ds9Style(r);
}

type Format = 'CRTF' | 'DS9';
type Coord = 'World' | 'Pixel';
function expectedRegionFile(
    format: Format,
    coord: Coord,
    regions: RegionSpec[],
) {
    if (format === 'CRTF')
        return [
            crtfHeader,
            ...regions.map(coord === 'World' ? crtfWorldLine : crtfPixelLine),
        ];
    return [
        ...ds9Header(coord === 'World' ? 'icrs' : 'image'),
        ...regions.map(coord === 'World' ? ds9WorldLine : ds9PixelLine),
    ];
}

// Compare every line; a RegExp entry matches a volatile line (the version).
function expectFileLines(text: string, expected: (string | RegExp)[]) {
    expect(text.endsWith('\n'), 'file ends with a newline').toBe(true);
    const lines = text.slice(0, -1).split('\n');
    expect(lines).toHaveLength(expected.length);
    expected.forEach((line, index) => {
        if (line instanceof RegExp) expect(lines[index]).toMatch(line);
        else expect(lines[index], `line ${index + 1}`).toBe(line);
    });
}

async function addRegions(page: Page, regions: RegionSpec[]) {
    await page.evaluate(async (regions) => {
        const set = (window as any).app.activeFrame.regionSet;
        for (const r of regions)
            await set.addRegionAsync(
                r.type,
                r.points.map(([x, y]) => ({ x, y })),
                r.rotation ?? 0,
                r.name ?? '',
            );
    }, regions);
    await expect
        .poll(() =>
            page.evaluate(() =>
                (window as any).app.activeFrame.regionSet.regions
                    .filter((r: any) => r.regionId > 0)
                    .map((r: any) => ({
                        type: r.regionType,
                        points: r.controlPoints.map((p: any) => [p.x, p.y]),
                        rotation: r.regionType === 1 ? 0 : r.rotation,
                        name: r.name,
                    })),
            ),
        )
        .toEqual(
            regions.map((r) => ({
                type: r.type,
                points: r.points,
                rotation: r.rotation ?? 0, // lines store their own angle
                name: r.name ?? '',
            })),
        );
}

const fileBrowser = (page: Page) => page.getByTestId('file-browser-dialog');

// Fill the export form; the caller clicks "Export regions".
async function fillExportForm(
    page: Page,
    fileName: string,
    format: Format,
    coord: Coord,
) {
    const browser = fileBrowser(page);
    await expect(browser).toBeVisible();
    await browser.locator('.edit-path-button').click();
    const directory = browser.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(fixtureBrowserPath);
    await directory.press('Enter');
    const typeButton = browser.getByTestId('export-region-file-type-dropdown');
    await typeButton.click();
    await page
        .getByRole('menuitem', {
            name: format === 'CRTF' ? 'CRTF region file' : 'DS9 region file',
        })
        .click();
    await expect(typeButton).toHaveText(format);
    const coordButton = browser.getByRole('button', {
        name: /^(World|Pixel)$/,
    });
    await coordButton.click();
    await page.getByRole('menuitem', { name: `${coord} coordinates` }).click();
    await expect(coordButton).toHaveText(coord);
    await browser.getByPlaceholder('Enter file name').fill(fileName);
}

const exportPath = (fileName: string) =>
    path.resolve(__dirname, '../test_data', fileName);

test.describe('Region Export Files', () => {
    test.setTimeout(90_000);

    test('Exports CRTF and ds9 files in world and pixel coordinates with the expected text', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const files = (
            [
                ['CRTF', 'World', 'crtf'],
                ['CRTF', 'Pixel', 'crtf'],
                ['DS9', 'World', 'reg'],
                ['DS9', 'Pixel', 'reg'],
            ] as const
        ).map(([format, coord, extension]) => ({
            format,
            coord,
            name: `cat-export-${format.toLowerCase()}-${coord.toLowerCase()}.${extension}`,
        }));
        for (const file of files)
            rmSync(exportPath(file.name), { force: true });
        try {
            const carta = new PlaywrightDevPage(page);
            await carta.goto();
            await carta.loadImage('cube.fits');
            await addRegions(page, exportRegions);

            for (const file of files) {
                await carta.selectMenuItem('File', 'Export Regions');
                await fillExportForm(page, file.name, file.format, file.coord);
                await fileBrowser(page)
                    .getByRole('button', { name: 'Export regions' })
                    .click();
                await expect(fileBrowser(page)).toBeHidden();
                await expect
                    .poll(() => existsSync(exportPath(file.name)))
                    .toBe(true);
                expectFileLines(
                    readFileSync(exportPath(file.name), 'utf8'),
                    expectedRegionFile(file.format, file.coord, exportRegions),
                );
            }

            // Exporting onto an existing file asks first. Cancel keeps the
            // world-coordinate file; Yes replaces it with pixel coordinates.
            const target = files[0];
            await carta.selectMenuItem('File', 'Export Regions');
            await fillExportForm(page, target.name, 'CRTF', 'Pixel');
            const exportButton = fileBrowser(page).getByRole('button', {
                name: 'Export regions',
            });
            const alert = page
                .getByRole('alertdialog')
                .filter({ hasText: 'This file exists' });
            await exportButton.click();
            await expect(alert).toBeVisible();
            await alert.getByRole('button', { name: 'Cancel' }).click();
            await expect(alert).toBeHidden();
            await expect(fileBrowser(page)).toBeVisible();
            expectFileLines(
                readFileSync(exportPath(target.name), 'utf8'),
                expectedRegionFile('CRTF', 'World', exportRegions),
            );
            await exportButton.click();
            await alert.getByRole('button', { name: 'Yes' }).click();
            await expect(fileBrowser(page)).toBeHidden();
            await expect
                .poll(() => readFileSync(exportPath(target.name), 'utf8'))
                .toContain('pix]');
            expectFileLines(
                readFileSync(exportPath(target.name), 'utf8'),
                expectedRegionFile('CRTF', 'Pixel', exportRegions),
            );
        } finally {
            for (const file of files)
                rmSync(exportPath(file.name), { force: true });
        }
    });
});

// ---------------------------------------------------------------------------
// Several selected regions

async function screenPoint(page: Page, x: number, y: number) {
    const canvas = page.locator('.region-stage canvas').first();
    const box = (await canvas.boundingBox())!;
    const view = await page.evaluate(
        () => (window as any).app.activeFrame.requiredFrameView,
    );
    return {
        x: box.x + ((x - view.xMin) / (view.xMax - view.xMin)) * box.width,
        y: box.y + ((view.yMax - y) / (view.yMax - view.yMin)) * box.height,
        pixelsPerImagePixel: box.width / (view.xMax - view.xMin),
    };
}

async function regionCenters(page: Page) {
    return page.evaluate(() =>
        Object.fromEntries(
            (window as any).app.activeFrame.regionSet.regions
                .filter((r: any) => r.regionId > 0)
                .map((r: any) => [r.regionId, [r.center.x, r.center.y]]),
        ),
    );
}

// Count canvas pixels of the region color in the region layer.
async function regionColorCount(page: Page) {
    return page.evaluate(() => {
        let matches = 0;
        document.querySelectorAll('.region-stage canvas').forEach((canvas) => {
            const context = (canvas as HTMLCanvasElement).getContext('2d');
            if (!context) return;
            const data = context.getImageData(
                0,
                0,
                context.canvas.width,
                context.canvas.height,
            ).data;
            for (let i = 0; i < data.length; i += 4)
                if (
                    data[i] === 46 &&
                    data[i + 1] === 230 &&
                    data[i + 2] === 214 &&
                    data[i + 3] > 0
                )
                    matches++;
        });
        return matches;
    });
}

async function dragImage(
    page: Page,
    from: [number, number],
    by: [number, number],
) {
    const start = await screenPoint(page, ...from);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(
        start.x + by[0] * start.pixelsPerImagePixel,
        start.y - by[1] * start.pixelsPerImagePixel,
        { steps: 8 },
    );
    await page.mouse.up();
}

test.describe('Several Selected Regions', () => {
    test.setTimeout(90_000);

    test('Moves, locks, hides, exports and deletes only the selected regions', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const fileName = 'cat-export-selected.crtf';
        rmSync(exportPath(fileName), { force: true });
        try {
            const carta = new PlaywrightDevPage(page);
            await carta.goto();
            await carta.loadImage('cube.fits');
            const regions: RegionSpec[] = [
                {
                    kind: 'box',
                    type: 3,
                    points: [
                        [4, 4],
                        [3, 2],
                    ],
                    name: 'A',
                },
                {
                    kind: 'ellipse',
                    type: 4,
                    points: [
                        [11, 5],
                        [1, 2],
                    ],
                    rotation: 0,
                },
                {
                    kind: 'box',
                    type: 3,
                    points: [
                        [8, 11],
                        [4, 3],
                    ],
                },
            ];
            await addRegions(page, regions);
            await page.getByTestId('region-list-0-header-title').click();
            const list = page.getByTestId('region-list-table');
            const row = (id: number) =>
                list.getByTestId(`region-list-table-row-${id + 1}`);
            const dialog = page.locator('.region-dialog');
            const closeDialog = () =>
                page.getByTestId('region-dialog-header-close-button').click();
            const openDialog = async () => {
                await list.press('Enter');
                await expect(
                    dialog.locator('.bp6-dialog-header'),
                ).toContainText('Editing 2 Regions (cube.fits)');
            };
            const state = () =>
                page.evaluate(() =>
                    (window as any).app.activeFrame.regionSet.regions
                        .filter((r: any) => r.regionId > 0)
                        .map((r: any) => ({
                            id: r.regionId,
                            locked: r.isLocked,
                            opacity: r.opacity,
                        })),
                );

            await row(1).click();
            await row(3).click({ modifiers: ['ControlOrMeta'] });
            await openDialog();
            // The group dialog has no geometry form: no Configuration tab,
            // coordinate inputs or Focus button. Geometry is edited by dragging.
            await expect(
                dialog.getByTestId('region-dialog-config-tab-title'),
            ).toHaveCount(0);
            await expect(dialog.getByPlaceholder(/Coordinate/)).toHaveCount(0);
            await expect(
                dialog.getByTestId('region-dialog-focus-button'),
            ).toHaveCount(0);

            // Export from the group dialog preselects only the selected regions.
            await dialog.getByTestId('region-dialog-export-button').click();
            await expect
                .poll(() =>
                    page.evaluate(() =>
                        Array.from(
                            (window as any).app.fileBrowserStore
                                .exportRegionIndexes,
                        ),
                    ),
                )
                .toEqual([1, 3]);
            await fillExportForm(page, fileName, 'CRTF', 'Pixel');
            await fileBrowser(page)
                .getByRole('button', { name: 'Export regions' })
                .click();
            await expect(fileBrowser(page)).toBeHidden();
            await expect
                .poll(() => existsSync(exportPath(fileName)))
                .toBe(true);
            expectFileLines(
                readFileSync(exportPath(fileName), 'utf8'),
                expectedRegionFile('CRTF', 'Pixel', [regions[0], regions[2]]),
            );

            // Lock: both selected regions lock, delete is disabled.
            await expect(dialog).toBeVisible();
            await dialog.getByTestId('region-dialog-lock-button').click();
            await expect.poll(state).toEqual([
                { id: 1, locked: true, opacity: 1 },
                { id: 2, locked: false, opacity: 1 },
                { id: 3, locked: true, opacity: 1 },
            ]);
            await expect(
                dialog.getByTestId('region-dialog-delete-button'),
            ).toHaveAttribute('aria-disabled', 'true');
            await closeDialog();
            const before = await regionCenters(page);
            await dragImage(page, [4, 4], [2, -1]);
            await page.waitForTimeout(300);
            expect(await regionCenters(page)).toEqual(before);

            // Unlocked, dragging one selected region moves both by the same
            // offset and leaves the unselected ellipse in place.
            await openDialog();
            await dialog.getByTestId('region-dialog-lock-button').click();
            await expect
                .poll(() => state().then((s) => s.map((r) => r.locked)))
                .toEqual([false, false, false]);
            await closeDialog();
            await dragImage(page, [4, 4], [2, -1]);
            await expect
                .poll(() => regionCenters(page).then((c) => c[1][0]))
                .toBeGreaterThan(5);
            const after = await regionCenters(page);
            // Within 0.1 px: the drag is quantized to screen pixels.
            for (const id of [1, 3]) {
                expect(Math.abs(after[id][0] - before[id][0] - 2)).toBeLessThan(
                    0.1,
                );
                expect(Math.abs(after[id][1] - before[id][1] + 1)).toBeLessThan(
                    0.1,
                );
            }
            expect(after[2]).toEqual(before[2]);
            await settle(page);
            await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
                'selected-regions-moved.png',
                { maxDiffPixelRatio: 0.01 },
            );

            // Visibility cycles visible -> semi-transparent -> hidden -> visible.
            // Hidden regions cannot be locked.
            const visibleInk = await regionColorCount(page);
            await openDialog();
            const visibility = dialog.getByTestId(
                'region-dialog-visibility-button',
            );
            await visibility.click();
            await expect
                .poll(() => state().then((s) => s.map((r) => r.opacity)))
                .toEqual([0.5, 1, 0.5]);
            await visibility.click();
            await expect
                .poll(() => state().then((s) => s.map((r) => r.opacity)))
                .toEqual([0, 1, 0]);
            await expect(
                dialog.getByTestId('region-dialog-lock-button'),
            ).toHaveAttribute('aria-disabled', 'true');
            await closeDialog();
            await expect
                .poll(() => regionColorCount(page))
                .toBeLessThan(visibleInk / 2);
            // The unselected ellipse is still drawn.
            await expect.poll(() => regionColorCount(page)).toBeGreaterThan(0);
            await openDialog();
            await visibility.click();
            await expect
                .poll(() => state().then((s) => s.map((r) => r.opacity)))
                .toEqual([1, 1, 1]);

            // Delete removes both selected regions only.
            await dialog.getByTestId('region-dialog-delete-button').click();
            await expect(dialog).toBeHidden();
            await expect
                .poll(() => state().then((s) => s.map((r) => r.id)))
                .toEqual([2]);
            // Rows are numbered by position: the ellipse is now the only one.
            await expect(row(1)).toContainText('Ellipse');
            await expect(row(2)).toHaveCount(0);
        } finally {
            rmSync(exportPath(fileName), { force: true });
        }
    });
});

// ---------------------------------------------------------------------------
// FITS catalog

// test_data/create-catalogs.mjs writes these rows to catalogs/cat-sources.fits
// with RA/DEC from the inverse SIN of the listed cube.fits pixels.
const catalogSources = [
    { name: 'Src-A', x: 3, y: 4, flux: 1.5, major: 2, kind: 'star', id: 101 },
    { name: 'Src-B', x: 12, y: 5, flux: 3, major: 4, kind: 'gal', id: 102 },
    { name: 'Src-C', x: 8, y: 11, flux: 4.5, major: 6, kind: 'star', id: 103 },
    { name: 'Src-D', x: 3, y: 12, flux: 6, major: 8, kind: 'qso', id: 104 },
    { name: 'Src-E', x: 13, y: 13, flux: 7.5, major: 10, kind: 'gal', id: 105 },
    { name: 'Src-Far', x: 60, y: 8, flux: 9, major: 12, kind: 'star', id: 106 },
];
const onImage = catalogSources.filter((s) => s.x < 16);
const catalogColumns = [
    ['NAME', '', 'string', 'Source name'],
    ['RA', 'deg', 'double', 'Right ascension (J2000)'],
    ['DEC', 'deg', 'double', 'Declination (J2000)'],
    ['FLUX', 'mJy', 'float', 'Peak flux'],
    ['MAJOR', 'arcsec', 'float', 'Major axis'],
    ['KIND', '', 'string', 'Source class'],
    ['ID', '', 'int', 'Catalog number'],
];

const catalogWidget = (page: Page) =>
    page
        .locator('.catalog-overlay')
        .filter({ has: page.getByTestId('catalog-file-dropdown') });

async function openFitsCatalog(
    page: Page,
    name = 'cat-sources.fits',
    columnCount = catalogColumns.length,
    rowCount = catalogSources.length,
) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    await carta.selectMenuItem('File', 'Import Catalog');
    const dialog = fileBrowser(page);
    await expect(dialog).toBeVisible();
    await dialog.locator('.edit-path-button').click();
    const directory = dialog.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(`${fixtureBrowserPath}/catalogs`);
    await directory.press('Enter');
    const filter = dialog.getByRole('textbox', {
        name: 'Filter by filename with fuzzy',
    });
    await filter.fill(name);
    await filter.press('Enter');
    await dialog.getByText(name, { exact: true }).first().click();
    const info = dialog.getByTestId('file-info');
    await expect(info).toContainText(`Name: ${name}`);
    await expect(info).toContainText(`Column Count: ${columnCount}`);
    await expect(info).toContainText(`Row Count: ${rowCount}`);
    await dialog
        .getByRole('button', { name: 'Load catalog', exact: true })
        .click();
    await expect(dialog).toBeHidden();
    const catalog = catalogWidget(page);
    await expect(
        catalog.getByTestId('catalog-table-filtering-info'),
    ).toContainText(`total ${rowCount} entries`);
    return { carta, catalog };
}

// Marker widths on the catalog canvas: for each on-image source, the ink
// span across the row through its projected center, in canvas pixels.
async function markerExtents(page: Page) {
    return page.evaluate((sources) => {
        const view = (window as any).app.activeFrame.requiredFrameView;
        const source =
            document.querySelector<HTMLCanvasElement>('#catalog-canvas')!;
        const copy = document.createElement('canvas');
        copy.width = source.width;
        copy.height = source.height;
        const context = copy.getContext('2d')!;
        context.drawImage(source, 0, 0);
        const data = context.getImageData(0, 0, copy.width, copy.height).data;
        const sx = copy.width / (view.xMax - view.xMin);
        const sy = copy.height / (view.yMax - view.yMin);
        return sources.map(({ x, y }) => {
            const cx = Math.round((x - view.xMin) * sx);
            const cy = Math.round(copy.height - (y - view.yMin) * sy);
            const alpha = (px: number) => data[4 * (cy * copy.width + px) + 3];
            let left = 0;
            let right = 0;
            for (let d = 0; d < 60; d++) {
                if (alpha(cx - d) > 0) left = d;
                if (alpha(cx + d) > 0) right = d;
            }
            return left + right + 1;
        });
    }, onImage);
}

// Largest deviation of the measured marker widths from the expected ones.
// Within 1 px: a projected center can fall between two canvas pixels.
async function markerError(page: Page, expected: number[]) {
    const widths = await markerExtents(page);
    return Math.max(...widths.map((w, i) => Math.abs(w - expected[i])));
}

test.describe('FITS Catalog', () => {
    test.setTimeout(90_000);

    test('Loads a FITS binary-table catalog with its columns, values and overlay positions', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const { carta, catalog } = await openFitsCatalog(page);

        // Column header table: name, unit, type and TCOMMn description.
        for (const [
            row,
            [name, unit, type, description],
        ] of catalogColumns.entries()) {
            for (const [column, text] of [
                [0, name],
                [1, unit],
                [2, type],
                [4, description],
            ] as const)
                await expect(
                    catalog.getByTestId(
                        `catalog-header-table-${row}-${column}`,
                    ),
                ).toHaveText(text);
        }

        // Data table: strings are trimmed, numbers keep their FITS values.
        const cell = (row: number, column: number) =>
            catalog.getByTestId(`filterable-table-${row}-${column}`);
        for (const [row, source] of catalogSources.entries()) {
            const [ra, dec] = world(source.x, source.y);
            await expect(cell(row, 0)).toHaveText(source.name);
            expect(Number(await cell(row, 1).innerText())).toBeCloseTo(ra, 12);
            expect(Number(await cell(row, 2).innerText())).toBeCloseTo(dec, 12);
            await expect(cell(row, 3)).toHaveText(String(source.flux));
            await expect(cell(row, 4)).toHaveText(String(source.major));
            await expect(cell(row, 5)).toHaveText(source.kind);
            await expect(cell(row, 6)).toHaveText(String(source.id));
        }
        await expect(
            catalog.getByTestId('catalog-rendering-column-x-dropdown'),
        ).toHaveText('RA');
        await expect(
            catalog.getByTestId('catalog-rendering-column-y-dropdown'),
        ).toHaveText('DEC');

        // Filtering a string column goes through the backend FITS reader.
        await catalog
            .getByTestId('filterable-table-filter-input-5')
            .first()
            .fill('star');
        await catalog.getByTestId('catalog-filter-button').click();
        await expect(
            catalog.getByTestId('catalog-table-filtering-info'),
        ).toContainText('3 filtered entries');
        await expect(cell(2, 0)).toHaveText('Src-Far');
        await catalog.getByTestId('catalog-reset-button').click();
        await expect(
            catalog.getByTestId('catalog-table-filtering-info'),
        ).toContainText(`total ${catalogSources.length} entries`);

        // Overlay: RA/DEC project back to the generator's pixels (within
        // 0.001 px), and the far source stays off the image.
        await catalog.getByTestId('catalog-plot-button').click();
        const positions = () =>
            page.evaluate(() => {
                const store = (window as any).app.catalogStore;
                const data = store.catalogGLData.get(
                    store.activeCatalogFiles[0],
                );
                return data
                    ? {
                          x: Array.from(data.x as Float32Array),
                          y: Array.from(data.y as Float32Array),
                      }
                    : { x: [], y: [] };
            });
        await expect
            .poll(() => positions().then((p) => p.x.length))
            .toBe(catalogSources.length);
        const plotted = await positions();
        for (const [index, source] of catalogSources.entries()) {
            expect(Math.abs(plotted.x[index] - source.x)).toBeLessThan(1e-3);
            expect(Math.abs(plotted.y[index] - source.y)).toBeLessThan(1e-3);
        }

        // Rendering: a ring of the default 10 px size centered on each
        // projected source.
        await carta.closeWidget('catalog-overlay');
        await settle(page);
        await expect
            .poll(() =>
                markerError(
                    page,
                    onImage.map(() => 10),
                ),
            )
            .toBeLessThanOrEqual(1);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'fits-catalog-overlay.png',
            { maxDiffPixelRatio: 0.01 },
        );
    });

    // test_data/create-catalogs.mjs writes these rows to catalogs/cat-int64.fits.
    test('Shows every digit of 64-bit integers in a FITS catalog as its rows load', async ({
        page,
    }, testInfo) => {
        page.setDefaultTimeout(10_000);
        const idBase = 3462352802052894000n;
        const rows = Array.from({ length: 120 }, (_, i) => ({
            x: 2 + (i % 12),
            y: 2 + Math.floor(i / 12),
            sourceId: String(idBase + BigInt((i * 37) % 120)),
            lateId: String(i < 60 ? i : idBase + BigInt(i)),
            count: String(2 * i),
        }));
        const { catalog } = await openFitsCatalog(
            page,
            'cat-int64.fits',
            5,
            rows.length,
        );
        const info = catalog.getByTestId('catalog-table-filtering-info');
        const cell = (row: number, column: number) =>
            catalog.getByTestId(`filterable-table-${row}-${column}`);
        const expectRow = async (row: number, source: (typeof rows)[0]) => {
            // The ordinary column first: it shows that the row has loaded.
            await expect(cell(row, 4)).toHaveText(source.count);
            await expect(cell(row, 2)).toHaveText(source.sourceId);
            await expect(cell(row, 3)).toHaveText(source.lateId);
        };
        // Rows load a chunk at a time as the table scrolls to its last loaded row.
        const scrollToRow = (row: number) =>
            expect(async () => {
                await catalog
                    .locator(
                        '.bp6-table-quadrant-main .bp6-table-quadrant-scroll-container',
                    )
                    .last()
                    .evaluate((element, isTop) => {
                        element.scrollTop = isTop ? 0 : element.scrollHeight;
                    }, row === 0);
                await expect(cell(row, 4)).toBeVisible({ timeout: 500 });
            }).toPass({ timeout: 10_000 });

        // The first rows come with the file, and the last ones in the third chunk.
        for (const row of [0, 1, 2]) await expectRow(row, rows[row]);
        await scrollToRow(119);
        for (const row of [117, 118, 119]) await expectRow(row, rows[row]);
        await testInfo.attach('fits-64-bit-ids.png', {
            body: await catalog.screenshot(),
            contentType: 'image/png',
        });

        // The backend sorts by the exact IDs, which differ by 1.
        await scrollToRow(0);
        const sorted = [...rows].sort((a, b) =>
            a.sourceId < b.sourceId ? -1 : 1,
        );
        await catalog.getByTestId('filterable-table-header-2').last().click();
        for (const row of [0, 1, 2]) await expectRow(row, sorted[row]);

        // Filtering an ordinary 64-bit column works as before, and keeps the IDs exact.
        await catalog
            .getByTestId('filterable-table-filter-input-4')
            .first()
            .fill('>= 200');
        await catalog.getByTestId('catalog-filter-button').click();
        await expect(info).toContainText('20 filtered entries');
        const filtered = sorted.filter(({ count }) => Number(count) >= 200);
        for (const row of [0, 1, 2]) await expectRow(row, filtered[row]);

        // The overlay draws the filtered sources at their pixels.
        await catalog.getByTestId('catalog-plot-button').click();
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const store = (window as any).app.catalogStore;
                    const id = store.activeCatalogFiles[0];
                    const data = store.catalogGLData.get(id);
                    // The arrays have room for the whole table.
                    const count = store.catalogCounts.get(id) ?? 0;
                    return Array.from(
                        { length: count },
                        (_, i) =>
                            `${Math.round(data.x[i])},${Math.round(data.y[i])}`,
                    );
                }),
            )
            .toEqual(filtered.map(({ x, y }) => `${x},${y}`));
    });

    test('Catalog widget switches hide and show catalog columns', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const { catalog } = await openFitsCatalog(page);
        const displaySwitch = (row: number) =>
            catalog.getByTestId(`catalog-header-table-switch-${row}`);
        const tableColumns = () =>
            page.evaluate(() => {
                const store = (window as any).app.catalogStore;
                return store.catalogProfileStores
                    .get(store.activeCatalogFiles[0])
                    .displayedColumnHeaders.map((h: any) => h.name);
            });
        const all = catalogColumns.map(([name]) => name);
        expect(await tableColumns()).toEqual(all);
        for (const row of all.keys())
            await expect(displaySwitch(row)).toBeChecked();
        const cell = (column: number) =>
            catalog.getByTestId(`filterable-table-0-${column}`);
        await expect(cell(5)).toHaveText('star');

        // Hide KIND: the data table shifts ID into its column.
        await displaySwitch(5).locator('..').click();
        await expect(displaySwitch(5)).not.toBeChecked();
        await expect
            .poll(tableColumns)
            .toEqual(all.filter((name) => name !== 'KIND'));
        await expect(cell(5)).toHaveText('101');
        await expect(cell(6)).toHaveCount(0);

        // Hiding the plotted RA column clears the X axis and disables Plot;
        // showing it again restores the coordinate axis.
        const xAxis = catalog.getByTestId(
            'catalog-rendering-column-x-dropdown',
        );
        const plot = catalog.getByTestId('catalog-plot-button');
        await expect(xAxis).toHaveText('RA');
        await expect(plot).not.toHaveAttribute('aria-disabled', 'true');
        await displaySwitch(1).locator('..').click();
        await expect(displaySwitch(1)).not.toBeChecked();
        await expect(xAxis).toHaveText('None');
        await expect(plot).toHaveAttribute('aria-disabled', 'true');
        await expect(cell(1)).toHaveText(/^-30\.00299/);
        await displaySwitch(1).locator('..').click();
        await expect(xAxis).toHaveText('RA');
        await expect(plot).not.toHaveAttribute('aria-disabled', 'true');

        // Show KIND again: the table returns to its original columns.
        await displaySwitch(5).locator('..').click();
        await expect.poll(tableColumns).toEqual(all);
        await expect(cell(5)).toHaveText('star');
        await expect(cell(6)).toHaveText('101');

        // "Show header" collapses the column table pane (the data pane takes
        // 100 %) and restores it.
        const showHeader = catalog
            .locator('.bp6-form-group')
            .filter({ hasText: 'Show header' })
            .locator('input');
        const headerPane = catalog.locator(
            '.catalog-overlay-column-header-container',
        );
        const paneHeight = async () =>
            (await headerPane.boundingBox())?.height ?? 0;
        await expect(showHeader).toBeChecked();
        const openHeight = await paneHeight();
        expect(openHeight).toBeGreaterThan(50);
        await showHeader.locator('..').click();
        await expect(showHeader).not.toBeChecked();
        // Only the pane's 10 px resize handle remains.
        await expect.poll(paneHeight).toBeLessThanOrEqual(10);
        await showHeader.locator('..').click();
        await expect(showHeader).toBeChecked();
        await expect.poll(paneHeight).toBeCloseTo(openHeight, 0);
        await expect(
            catalog.getByTestId('catalog-header-table-0-0'),
        ).toHaveText('NAME');

        // The overlay still plots after the columns come back.
        await plot.click();
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const store = (window as any).app.catalogStore;
                    const data = store.catalogGLData.get(
                        store.activeCatalogFiles[0],
                    );
                    return data ? data.x.length : 0;
                }),
            )
            .toBe(catalogSources.length);
    });

    test('Custom and column-mapped marker sizes change the rendered markers', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const { carta, catalog } = await openFitsCatalog(page);
        await catalog.getByTestId('catalog-plot-button').click();
        await catalog.getByTestId('catalog-size-button').click();
        const size = page.getByTestId('catalog-settings-size-input');
        await expect(size).toHaveValue('10');
        const display = () =>
            page.evaluate(() => {
                const store = (window as any).app.catalogStore;
                const d = store.getCatalogDisplayStore(
                    store.activeCatalogFiles[0],
                );
                return {
                    size: d.catalogSize,
                    mapped: Array.from(d.sizeArray() as Float32Array),
                };
            });
        // The catalog and settings widgets float over the viewer; move them
        // right of the image so the markers can be measured.
        await page.evaluate(() =>
            document
                .querySelectorAll<HTMLElement>('.floating-widget')
                .forEach((w) => (w.style.left = '1250px')),
        );

        // Fixed custom size: the ring width on the canvas equals the size in
        // screen pixels (device pixel ratio 1).
        await size.fill('30');
        await size.press('Tab');
        await expect.poll(display).toEqual({ size: 30, mapped: [] });
        await expect
            .poll(() =>
                markerError(
                    page,
                    onImage.map(() => 30),
                ),
            )
            .toBeLessThanOrEqual(1);

        // Out of range (1-50 screen px): the input clamps to 50 on blur.
        await size.fill('80');
        await size.press('Tab');
        await expect(size).toHaveValue('50');
        await expect.poll(display).toEqual({ size: 50, mapped: [] });
        await expect
            .poll(() =>
                markerError(
                    page,
                    onImage.map(() => 50),
                ),
            )
            .toBeLessThanOrEqual(1);

        // Size mapped to MAJOR (2..12 arcsec over all rows), linear diameter
        // mode with the default 5..20 px range:
        //   d = 5 + 15 * (MAJOR - 2) / 10.
        // The shader adds the circle's 1.5 px base to the point size, which
        // the ring's ink does not cover, so the measured width equals d.
        const sizeColumn = page.getByTestId(
            'catalog-settings-major-size-column-dropdown',
        );
        await sizeColumn.click();
        await page
            .getByRole('menuitem', { name: 'MAJOR', exact: true })
            .last()
            .click();
        await expect(sizeColumn).toHaveText('MAJOR');
        await expect(size).toBeDisabled();
        const diameter = (major: number, min = 5, max = 20) =>
            min + ((max - min) * (major - 2)) / 10;
        await expect
            .poll(() => display().then((d) => d.mapped))
            .toEqual(catalogSources.map((s) => diameter(s.major) + 1.5));
        await expect
            .poll(() =>
                markerError(
                    page,
                    onImage.map((s) => diameter(s.major)),
                ),
            )
            .toBeLessThanOrEqual(1);

        // A larger maximum spreads the sizes further.
        const sizeMax = page
            .locator('.bp6-form-group')
            .filter({ hasText: /^Size max/ })
            .getByPlaceholder('Max');
        await sizeMax.fill('35');
        await sizeMax.press('Enter');
        await expect
            .poll(() => display().then((d) => d.mapped))
            .toEqual(catalogSources.map((s) => diameter(s.major, 5, 35) + 1.5));
        await expect
            .poll(() =>
                markerError(
                    page,
                    onImage.map((s) => diameter(s.major, 5, 35)),
                ),
            )
            .toBeLessThanOrEqual(1);

        await carta.closeWidget('catalog-overlay');
        await settle(page);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'fits-catalog-mapped-size.png',
            { maxDiffPixelRatio: 0.01 },
        );
    });
});

// ---------------------------------------------------------------------------
// TXT export

async function downloadText(page: Page, click: () => Promise<void>) {
    const pending = page.waitForEvent('download');
    await click();
    const download = await pending;
    return {
        name: download.suggestedFilename(),
        text: readFileSync((await download.path())!, 'utf8'),
    };
}
const timestamp = String.raw`\d{4}(?:-\d{2}){5}`;
const valueOf = (text: string, label: string) =>
    Number(text.match(new RegExp(`${label}\\s*=\\s*([-+\\d.e]+)`))?.[1]);
const sexagesimal = (text: string, scale: number) => {
    const [a, b, c] = text.split(':').map(Number);
    const sign = text.trim().startsWith('-') ? -1 : 1;
    return sign * scale * (Math.abs(a) + b / 60 + c / 3600);
};

test.describe('TXT Export', () => {
    test.setTimeout(90_000);

    test('Image fitting result and full log export as TXT files', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('gaussian-pair.fits');
        await carta.selectMenuItem('View', 'Image Fitting');
        const dialog = page.locator('.fitting-dialog');
        await expect(dialog).toBeVisible();
        // create-fitting.mjs: background 1; G1 (20, 20) amplitude 10, FWHM
        // 4 x 8 px; G2 (44, 42) amplitude 5, FWHM 5 x 5 px; 1 arcsec pixels.
        const offset = dialog.getByPlaceholder('Offset');
        await offset.fill('1');
        await offset.press('Enter');
        const components = page.getByTestId('image-fitting-component-input');
        await components.fill('2');
        await components.press('Tab');
        await page.getByTestId('image-fitting-fit-button').click();
        const result = page.getByTestId('image-fitting-result-tab');
        await expect(result).toContainText('Component #2:', {
            timeout: 30_000,
        });

        await result.hover();
        const exported = await downloadText(page, () =>
            result.locator('[data-icon="th"]').click(),
        );
        expect(exported.name).toMatch(
            new RegExp(
                `^gaussian-pair\\.fits-2D_Fitting_Result-${timestamp}\\.txt$`,
            ),
        );
        const blocks = exported.text.split(/Component #\d:\n/).slice(1);
        expect(blocks).toHaveLength(2);
        const fixture = [
            { x: 20, y: 20, amplitude: 10, fwhm: [4, 8] },
            { x: 44, y: 42, amplitude: 5, fwhm: [5, 5] },
        ];
        for (const [index, block] of blocks.entries()) {
            const want = fixture[index];
            const ra = sexagesimal(block.match(/Center X\s*=\s*(\S+)/)![1], 15);
            const dec = sexagesimal(block.match(/Center Y\s*=\s*(\S+)/)![1], 1);
            // gaussian-pair.fits: CRPIX 33 (1-based), 1 arcsec pixels. The
            // offsets are under 25 arcsec, so a flat-sky conversion is good
            // to well under the 0.02 px tolerance.
            const pixelX = 32 - (ra - 180) * Math.cos(dec * rad) * 3600;
            const pixelY = 32 + (dec + 30) * 3600;
            expect(Math.abs(pixelX - want.x)).toBeLessThan(0.02);
            expect(Math.abs(pixelY - want.y)).toBeLessThan(0.02);
            // Amplitude within 1.5 %, FWHM within 0.05 px (ImageFitting.spec).
            expect(
                Math.abs(valueOf(block, 'Amplitude') - want.amplitude) /
                    want.amplitude,
            ).toBeLessThan(0.015);
            const fwhm = [
                valueOf(block, 'FWHM Major Axis'),
                valueOf(block, 'FWHM Minor Axis'),
            ].sort((a, b) => a - b);
            expect(Math.abs(fwhm[0] - want.fwhm[0])).toBeLessThan(0.05);
            expect(Math.abs(fwhm[1] - want.fwhm[1])).toBeLessThan(0.05);
        }
        expect(exported.text).toContain(
            'Background      = 1.000000 (Jy/pixel) (fixed)',
        );

        await page.getByRole('tab', { name: 'Full Log' }).click();
        const log = page.getByTestId('image-fitting-full-log-tab');
        await log.hover();
        const fullLog = await downloadText(page, () =>
            log.locator('[data-icon="th"]').click(),
        );
        expect(fullLog.name).toMatch(
            new RegExp(
                `^gaussian-pair\\.fits-2D_Fitting_Full_Log-${timestamp}\\.txt$`,
            ),
        );
        expect(fullLog.text).toMatch(
            /^Image: gaussian-pair\.fits\nRegion: entire image\n/,
        );
        expect(fullLog.text).toContain('Gaussian fitting with 2 component(s)');
        // The log repeats the fitted centers and FWHMs in pixels.
        const pixels = [
            ...fullLog.text.matchAll(/=\s*([-+\d.e]+) ± \S+ \(px\)/g),
        ].map((m) => Number(m[1]));
        expect(pixels).toHaveLength(8);
        expect(Math.abs(pixels[0] - 20)).toBeLessThan(0.01);
        expect(Math.abs(pixels[1] - 20)).toBeLessThan(0.01);
        expect(Math.abs(pixels[4] - 44)).toBeLessThan(0.01);
        expect(Math.abs(pixels[5] - 42)).toBeLessThan(0.01);
    });

    test('Spectral profile fitting log exports as a TXT file', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('gaussian-emission-line.fits');
        // At pixel (8, 8) the spectrum is exactly 1 + 6 exp(-(c - 15)^2 / 18)
        // over 31 channels at 1 GHz - c MHz (test_data/create.mjs).
        await page.evaluate(async () => {
            await (window as any).app.activeFrame.regionSet.addRegionAsync(0, [
                { x: 8, y: 8 },
            ]);
        });
        await page.locator('#SpectralProfilerButton').click();
        await page
            .getByTestId('spectral-profiler-0-content')
            .getByTestId('spectral-profiler-region-dropdown')
            .click();
        await page
            .getByTestId('spectral-profiler-region-dropdown-region-1')
            .click();
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const data = (
                        window as any
                    ).app.widgetsStore.spectralProfileWidgets.get(
                        'spectral-profiler-0',
                    )?.plotData?.data?.[0];
                    return (
                        data?.length === 31 &&
                        data.every((p: any) => Number.isFinite(p.y))
                    );
                }),
            )
            .toBe(true);
        await page
            .getByTestId('spectral-profiler-0-header-settings-button')
            .click();
        await page.getByRole('tab', { name: 'Fitting' }).click();
        const fitting = page.getByLabel('Fitting');
        await fitting
            .getByRole('combobox')
            .filter({ has: page.getByRole('option', { name: '0th order' }) })
            .selectOption({ label: '0th order' });
        const viewLog = page.getByRole('button', { name: 'View log' });
        await expect(viewLog).toHaveAttribute('aria-disabled', 'true');
        await page.getByTestId('profile-fitting-auto-detect-button').click();
        await expect(
            page.getByTestId('profile-fitting-fit-button'),
        ).not.toHaveAttribute('aria-disabled', 'true');
        await page.getByTestId('profile-fitting-fit-button').click();
        await expect(page.getByTestId('profile-fitting-result')).toContainText(
            'Component #1',
        );
        await viewLog.click();
        const log = await downloadText(page, () =>
            page.getByRole('button', { name: 'Save log' }).click(),
        );
        expect(log.name).toMatch(
            new RegExp(
                `^gaussian-emission-line\\.fits-Profile_Fitting_Result_Log-${timestamp}\\.txt$`,
            ),
        );
        const lines = log.text.split('\n');
        expect(lines.slice(0, 3)).toEqual([
            '# image: gaussian-emission-line.fits',
            '# statistic: Mean',
            '# Point (pixel) [8.000000pix, 8.000000pix]',
        ]);
        const wcs = lines[3].match(/^# Point \(wcs:ICRS\) \[(\S+), (\S+)\]$/);
        expect(wcs).not.toBeNull();
        const [ra, dec] = world(8, 8);
        // Within 1e-4 s of RA and 1e-3 arcsec of Dec of the inverse SIN.
        expect(Math.abs(sexagesimal(wcs![1], 15) - ra)).toBeLessThan(
            (1e-4 * 15) / 3600,
        );
        expect(Math.abs(sexagesimal(wcs![2], 1) - dec)).toBeLessThan(
            1e-3 / 3600,
        );
        expect(log.text).toContain(
            'Gaussian function fitting with 1 component(s)',
        );
        // Noise-free data: the fit matches the formula to ~1e-7 relative.
        const sigma = 3e-3; // 3 channels of 1 MHz, in GHz
        const expected: [string, number][] = [
            ['y intercept', 1],
            ['amp1', 6],
            ['center1', 1 - 15e-3],
            ['fwhm1', 2 * Math.sqrt(2 * Math.log(2)) * sigma],
            ['integral of function ~', 6 * sigma * Math.sqrt(2 * Math.PI)],
        ];
        for (const [label, value] of expected)
            expect(
                Math.abs(valueOf(log.text, label) - value) / value,
                label,
            ).toBeLessThan(1e-6);
        expect(log.text).toMatch(/center1\s+= [\d.e+-]+ \(GHz\)/);
    });
});
