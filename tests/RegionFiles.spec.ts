import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import { expect, test, type Page } from '../fixtures';
import { fixtureBrowserPath, PlaywrightDevPage } from '../utilities';

// test_data/create-regions.mjs writes the same five shapes in five dialects.
// CARTA control points: rectangle = [center, full size]; ellipse = [center,
// semi-axes]; circles import as ellipses with equal semi-axes.
const expected = [
    { type: 0, points: [[7, 7]], rotation: 0 },
    {
        type: 3,
        points: [
            [4, 10],
            [3, 5],
        ],
        rotation: 0,
    },
    {
        type: 4,
        points: [
            [11, 4],
            [3, 1.5],
        ],
        rotation: 30,
    },
    {
        type: 6,
        points: [
            [2, 2],
            [6, 2],
            [4, 5],
        ],
        rotation: 0,
    },
    {
        type: 4,
        points: [
            [12, 12],
            [2, 2],
        ],
        rotation: 0,
    },
];
const files = [
    'casaviewer-world.crtf',
    'handmade-image.crtf',
    'ds9-fk5.reg',
    'ds9-noheader.reg',
    'ds9-image.reg',
];

// Within 0.02 px: FK5 files differ from the ICRS image by the frame bias.
function expectRegion(
    got: any,
    want: (typeof expected)[number],
    label: string,
) {
    expect(got.type, `${label} type`).toBe(want.type);
    expect(got.points).toHaveLength(want.points.length);
    for (const [p, [x, y]] of want.points.entries()) {
        expect(
            Math.abs(got.points[p][0] - x),
            `${label} point ${p} x`,
        ).toBeLessThan(0.02);
        expect(
            Math.abs(got.points[p][1] - y),
            `${label} point ${p} y`,
        ).toBeLessThan(0.02);
    }
    expect(
        Math.abs(got.rotation - want.rotation),
        `${label} rotation`,
    ).toBeLessThan(0.01);
}

const browser = (page: Page) => page.getByTestId('file-browser-dialog');

async function importRegions(
    page: Page,
    carta: PlaywrightDevPage,
    file: string,
) {
    await carta.selectMenuItem('File', 'Import Regions');
    const dialog = browser(page);
    await expect(dialog).toBeVisible();
    await dialog.getByText('regions', { exact: true }).click();
    const filter = dialog.getByPlaceholder(
        'Filter by filename with fuzzy search',
    );
    await filter.fill(file);
    await filter.press('Enter');
    await dialog
        .locator('.filename-cell .cell-text')
        .getByText(file, { exact: true })
        .click();
    // The info pane previews the file text before import.
    await expect(dialog.getByTestId('file-info')).toContainText(
        file.endsWith('.crtf') ? 'CRTF' : /DS9|fk5|image/,
    );
    await dialog
        .getByRole('button', { name: 'Load region', exact: true })
        .click();
    await expect(dialog).toBeHidden();
}

async function importedRegions(page: Page) {
    return page.evaluate(() =>
        (window as any).app.activeFrame.regionSet.regions
            .filter((r: any) => r.regionId > 0)
            .map((r: any) => ({
                type: r.regionType,
                points: r.controlPoints.map((p: any) => [p.x, p.y]),
                rotation: r.rotation,
                color: r.color,
            })),
    );
}

async function settleViewer(page: Page) {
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
}

test.describe('Region files from other tools', () => {
    test.setTimeout(60_000);

    for (const file of files) {
        test(`Imports ${file} with the expected geometry`, async ({ page }) => {
            page.setDefaultTimeout(10_000);
            const carta = new PlaywrightDevPage(page);
            await carta.goto();
            await carta.loadImage('cube.fits');
            await importRegions(page, carta, file);

            await expect
                .poll(() => importedRegions(page).then((r) => r.length))
                .toBe(expected.length);
            const regions = await importedRegions(page);
            for (const [index, want] of expected.entries())
                expectRegion(regions[index], want, `region ${index + 1}`);

            // The Region List shows every imported shape by type.
            await page.getByTestId('region-list-0-header-title').click();
            const list = page.getByTestId('region-list-table');
            for (const [row, type] of [
                [1, 'Point'],
                [2, 'Rectangle'],
                [3, 'Ellipse'],
                [4, 'Polygon'],
                [5, 'Ellipse'],
            ] as const)
                await expect(
                    list.getByTestId(`region-list-table-row-${row + 1}`),
                ).toContainText(type);

            // With colors normalized, every dialect renders the same overlay.
            await page.evaluate(() => {
                const frame = (window as any).app.activeFrame;
                frame.regionSet.regions
                    .filter((r: any) => r.regionId > 0)
                    .forEach((r: any) => {
                        r.setColor('#FFFFFF');
                        r.setLineWidth(2);
                        r.setDashLength(0);
                    });
                frame.regionSet.clearSelection?.();
                frame.setZoom(30);
                frame.setCenter(7.5, 7.5);
            });
            await settleViewer(page);
            await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
                'imported-regions.png',
                { maxDiffPixelRatio: 0.01 },
            );
        });
    }

    test('Region dialog shows and edits the center in each sky system', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await importRegions(page, carta, 'ds9-image.reg');
        await page.getByTestId('region-list-0-header-title').click();
        // Row 2 is the point at the reference pixel (7, 7) = RA 180, Dec -30.
        await page
            .getByTestId('region-list-table')
            .getByTestId('region-list-table-row-2')
            .dblclick();
        const dialog = page.locator('.region-dialog');
        await expect(dialog).toBeVisible();
        await dialog
            .getByRole('radiogroup')
            .getByText('World', { exact: true })
            .click();
        const xWcs = dialog
            .getByPlaceholder('X WCS Coordinate')
            .or(dialog.getByPlaceholder('X Coordinate'))
            .first();
        const yWcs = dialog
            .getByPlaceholder('Y WCS Coordinate')
            .or(dialog.getByPlaceholder('Y Coordinate'))
            .first();
        const center = () =>
            page.evaluate(() => {
                const r = (
                    window as any
                ).app.activeFrame.regionSet.regions.find(
                    (region: any) => region.regionId === 1,
                );
                return { x: r.center.x, y: r.center.y };
            });

        // Independent references for RA 180, Dec -30 (J2000 rotation matrices),
        // shared with ImageViewer.spec.ts.
        const references = [
            ['FK5', 'hms', 'dms'],
            ['ICRS', 'hms', 'dms'],
            ['GALACTIC', 289.8581117798859, 31.562547013751264],
            ['ECLIPTIC', 192.93408433302122, -27.305898332084137],
        ] as const;
        for (const [system, x, y] of references) {
            await carta.setSystem(system);
            await expect
                .poll(() =>
                    page.evaluate(
                        () => (window as any).app.overlaySettings.global.system,
                    ),
                )
                .toBe(system);
            if (typeof x === 'number') {
                await expect
                    .poll(async () =>
                        Number.parseFloat(await xWcs.inputValue()),
                    )
                    .toBeCloseTo(x, 3);
                expect(Number.parseFloat(await yWcs.inputValue())).toBeCloseTo(
                    y as number,
                    3,
                );
            } else {
                // Sexagesimal RA/Dec within 0.1 arcsec (FK5 vs ICRS frame bias).
                const sexagesimal = (text: string, scale: number) => {
                    const [a, b, c] = text.split(':').map(Number);
                    const sign = text.trim().startsWith('-') ? -1 : 1;
                    return sign * scale * (Math.abs(a) + b / 60 + c / 3600);
                };
                await expect
                    .poll(async () =>
                        Math.abs(
                            sexagesimal(await xWcs.inputValue(), 15) - 180,
                        ),
                    )
                    .toBeLessThan(0.1 / 3600);
                expect(
                    Math.abs(sexagesimal(await yWcs.inputValue(), 1) + 30),
                ).toBeLessThan(0.1 / 3600);
            }
        }

        // Editing in Galactic moves the region; entering the reference
        // Galactic coordinates returns it to pixel (7, 7).
        await carta.setSystem('GALACTIC');
        await xWcs.fill('289.86');
        await xWcs.press('Enter');
        await expect
            .poll(() => center().then((c) => Math.abs(c.x - 7)))
            .toBeGreaterThan(0.5);
        await xWcs.fill('289.8581117798859');
        await xWcs.press('Enter');
        await yWcs.fill('31.562547013751264');
        await yWcs.press('Enter');
        // Within 0.02 px (0.07 arcsec): the reference values use the FK5-based
        // Galactic matrix while the image frame is ICRS.
        await expect
            .poll(() => center().then((c) => Math.abs(c.x - 7)))
            .toBeLessThan(0.02);
        expect(Math.abs((await center()).y - 7)).toBeLessThan(0.02);
        await carta.setSystem('FK5');
    });

    test('Keyboard selects and moves control points and rotates', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await importRegions(page, carta, 'handmade-image.crtf');
        const region = (id: number) =>
            page.evaluate((regionId) => {
                const r = (
                    window as any
                ).app.activeFrame.regionSet.regions.find(
                    (x: any) => x.regionId === regionId,
                );
                return {
                    points: r.controlPoints.map((p: any) => [p.x, p.y]),
                    rotation: r.rotation,
                    selectedPoint: r.selectedPointIndex,
                };
            }, id);
        const focus = (id: number) =>
            page.evaluate((regionId) => {
                const frame = (window as any).app.activeFrame;
                const r = frame.regionSet.regions.find(
                    (x: any) => x.regionId === regionId,
                );
                frame.regionSet.selectSingleRegion(r);
            }, id);
        await page.mouse.move(0, 0);
        // Fine (1 px) moves use CARTA's modifier key (app.modifierString).
        const modifier = await page.evaluate(() =>
            (window as any).app.modifierString.replace(/[\s+]/g, ''),
        );
        const mod =
            { alt: 'Alt', ctrl: 'Control', cmd: 'Meta', shift: 'Shift' }[
                modifier as string
            ] ?? 'Alt';

        // Polygon (region 4): Enter selects its first point; fine moves are 1 px.
        await focus(4);
        await page.keyboard.press('Enter');
        await expect.poll(() => region(4).then((r) => r.selectedPoint)).toBe(0);
        for (let i = 0; i < 3; i++)
            await page.keyboard.press(`${mod}+ArrowRight`);
        await expect
            .poll(() => region(4).then((r) => r.points[0]))
            .toEqual([5, 2]);
        await page.keyboard.press('Tab');
        await expect.poll(() => region(4).then((r) => r.selectedPoint)).toBe(1);
        for (let i = 0; i < 2; i++) await page.keyboard.press(`${mod}+ArrowUp`);
        await expect
            .poll(() => region(4).then((r) => r.points[1]))
            .toEqual([6, 4]);
        // Escape leaves point mode; a fine move then translates the polygon.
        await page.keyboard.press('Escape');
        await expect
            .poll(() => region(4).then((r) => r.selectedPoint))
            .toBe(-1);
        await page.keyboard.press(`${mod}+ArrowLeft`);
        await expect
            .poll(() => region(4).then((r) => r.points))
            .toEqual([
                [4, 2],
                [5, 4],
                [3, 5],
            ]);

        // Rectangle (region 2): Shift+Tab from the first handle wraps to the
        // rotator; each Left press rotates by +1 degree.
        await page.keyboard.press('Escape');
        await focus(2);
        await page.keyboard.press('Enter');
        await expect
            .poll(() => region(2).then((r) => r.selectedPoint))
            .toBeGreaterThanOrEqual(0);
        await page.keyboard.press('Shift+Tab');
        for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft');
        await expect
            .poll(() => region(2).then((r) => r.rotation))
            .toBeCloseTo(3, 6);
        // The center and size are unchanged by rotation.
        expect((await region(2)).points).toEqual([
            [4, 10],
            [3, 5],
        ]);

        // Delete removes the focused region once no point is selected.
        await page.keyboard.press('Escape');
        await page.keyboard.press('Delete');
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.activeFrame.regionSet.regions
                        .filter((r: any) => r.regionId > 0)
                        .map((r: any) => r.regionId),
                ),
            )
            .toEqual([1, 3, 4, 5]);
        await settleViewer(page);
        await page.evaluate(() => {
            const frame = (window as any).app.activeFrame;
            frame.setZoom(30);
            frame.setCenter(7.5, 7.5);
        });
        await settleViewer(page);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'keyboard-edited-regions.png',
            { maxDiffPixelRatio: 0.01 },
        );
    });
});

test('Annotations and polylines come back from region files as what they were', async ({
    page,
}, info) => {
    // CARTA.RegionType: each plain shape as a region and as an annotation
    const POINTS = {
        line: [
            [2, 2],
            [6, 4],
        ],
        path: [
            [2, 2],
            [6, 4],
            [9, 3],
        ],
        box: [
            [8, 8],
            [5, 3],
        ],
    };
    const shapes: [type: number, points: number[][]][] = [
        [0, [[7, 7]]],
        [7, [[7, 7]]],
        [1, POINTS.line],
        [8, POINTS.line],
        [2, POINTS.path],
        [9, POINTS.path],
        [3, POINTS.box],
        [10, POINTS.box],
        [4, POINTS.box],
        [11, POINTS.box],
        [6, POINTS.path],
        [12, POINTS.path],
        [13, POINTS.line],
        [15, POINTS.box],
    ];
    const name = `regions-${info.workerIndex}-${info.repeatEachIndex}`;
    const folder = path.resolve(__dirname, '../test_data', name);
    mkdirSync(folder, { recursive: true });
    try {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await page.evaluate((shapes) => {
            const { regionSet } = (window as any).app.activeFrame;
            for (const [regionType, points] of shapes)
                regionSet.addExistingRegion({
                    points: points.map(([x, y]) => ({ x, y })),
                    rotation: 0,
                    regionType,
                });
        }, shapes);
        const types = async () =>
            (await importedRegions(page)).map(({ type }: any) => type);
        await expect.poll(types).toEqual(shapes.map(([type]) => type));
        for (const fileType of ['DS9', 'CRTF'])
            for (const coordinateType of ['world', 'pixel']) {
                await page.evaluate(
                    async ([directory, filename, fileType, coordinateType]) => {
                        const { app } = window as any;
                        const { activeFrame } = app;
                        await app.scripting.exportRegions(
                            activeFrame.frameInfo.fileId,
                            { directory, filename, fileType, coordinateType },
                        );
                        activeFrame.regionSet.regions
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
                        `${fileType}-${coordinateType}`,
                        fileType,
                        coordinateType,
                    ] as const,
                );
                await expect
                    .poll(types, { message: `${fileType}, ${coordinateType}` })
                    .toEqual(shapes.map(([type]) => type));
            }
        // DS9 takes these as comments, and stops at "polyline".
        const ds9 = readFileSync(path.join(folder, 'DS9-pixel'), 'utf8');
        expect(ds9).not.toMatch(/^# (point|line|box|ellipse|polygon|segment)/m);
        expect(ds9).not.toContain('polyline');
        expect(ds9.match(/tag={CARTA annotation}/g)).toHaveLength(6);
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
});
