import { expect, test, type Page } from '../fixtures';
import {
    PlaywrightDevPage,
    fixtureBrowserPath,
    fixtureFolder,
} from '../utilities';
import { readFile, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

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

// Known backend import defects, keyed by file and 0-based region index.
// Each is checked by its own expected-failure test below.
const knownDefects: Record<string, { index: number; reason: string }> = {
    // CrtfImporter::GetRectBoxPoints takes trcx - blcx (an RA difference) as the
    // on-sky width, so world-corner boxes are 1/cos(Dec) too wide (3.464 px).
    'casaviewer-world.crtf': {
        index: 1,
        reason: 'CRTF corner box width ignores cos(Dec)',
    },
    // Ds9Importer::ImportRectangleRegion flags parameter 5 (rotation) instead
    // of 2 (Dec) as an angle, so a sexagesimal box Dec is read as a time.
    'ds9-fk5.reg': {
        index: 1,
        reason: 'ds9 box with sexagesimal Dec is misplaced',
    },
};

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
            const defect = knownDefects[file];
            for (const [index, want] of expected.entries())
                if (index !== defect?.index)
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
            // Files with a known defect would differ, so they skip this check.
            if (defect) return;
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

    for (const [file, defect] of Object.entries(knownDefects)) {
        test(`Imports the ${file} region with the known defect: ${defect.reason}`, async ({
            page,
        }) => {
            test.fail();
            page.setDefaultTimeout(10_000);
            const carta = new PlaywrightDevPage(page);
            await carta.goto();
            await carta.loadImage('cube.fits');
            await importRegions(page, carta, file);
            await expect
                .poll(() => importedRegions(page).then((r) => r.length))
                .toBe(expected.length);
            const regions = await importedRegions(page);
            expectRegion(
                regions[defect.index],
                expected[defect.index],
                `region ${defect.index + 1}`,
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

test('Selecting all annotations to export keeps the selected regions', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    await page.evaluate(async () => {
        const { regionSet } = (window as any).app.activeFrame;
        const points = [
            { x: 5, y: 5 },
            { x: 3, y: 3 },
        ];
        // Rectangles are type 3 and rectangle annotations are type 10.
        for (const [i, type] of [3, 10, 3, 10].entries()) {
            const region = await regionSet.addRegionAsync(type, [
                { x: 3 + i * 3, y: 5 },
                points[1],
            ]);
            region.setName('shape' + (i + 1));
        }
    });
    await carta.selectMenuItem('File', 'Export Regions');
    const dialog = browser(page);
    await expect(dialog).toBeVisible();
    const selected = () =>
        page.evaluate(() => [
            ...(window as any).app.fileBrowserStore.exportRegionIndexes,
        ]);
    const annotations = dialog.getByLabel('Select all annotations');
    const regions = dialog.getByLabel('Select all regions');
    await expect.poll(selected).toEqual([1, 2, 3, 4]);
    const toggleAnnotations = dialog.getByText('Select all annotations', {
        exact: true,
    });
    const toggleRegions = dialog.getByText('Select all regions', {
        exact: true,
    });
    for (const [toggled, kept, label] of [
        [annotations, regions, toggleAnnotations],
        [regions, annotations, toggleRegions],
    ]) {
        await label.click();
        await expect(toggled).not.toBeChecked();
        await expect(kept).toBeChecked();
        await label.click();
        await expect(toggled).toBeChecked();
        await expect(kept).toBeChecked();
        expect(await selected()).toEqual([1, 2, 3, 4]);
    }
    await dialog.getByText('shape3', { exact: true }).click();
    await expect.poll(selected).toEqual([1, 2, 4]);
    await toggleAnnotations.click();
    await expect.poll(selected).toEqual([1]);
    await toggleAnnotations.click();
    await expect.poll(selected).toEqual([1, 2, 4]);
    const filename = 'subset-' + randomUUID() + '.reg';
    const output = path.join(fixtureFolder, filename);
    await dialog.locator('.edit-path-button').click();
    const directory = dialog.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(fixtureBrowserPath);
    await directory.press('Enter');
    await dialog.getByTestId('export-region-file-type-dropdown').click();
    await page.getByRole('menuitem', { name: 'DS9 region file' }).click();
    await dialog.getByPlaceholder('Enter file name').fill(filename);
    try {
        await dialog
            .getByRole('button', { name: 'Export regions', exact: true })
            .click();
        await expect(dialog).toBeHidden();
        const file = await readFile(output, 'utf8');
        expect(file.match(/shape[1-4]/g)?.sort()).toEqual([
            'shape1',
            'shape2',
            'shape4',
        ]);
    } finally {
        await unlink(output).catch((error) => {
            if (error.code !== 'ENOENT') throw error;
        });
    }
});
