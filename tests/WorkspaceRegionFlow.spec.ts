import { expect, test, type Page } from '../fixtures';
import { load, PlaywrightDevPage } from '../utilities';
import {
    galacticToIcrs,
    parseAngle,
    pixelToNative,
    separationMas,
} from './helpers/sky';
import {
    FLOW_PATHS,
    FlowRecorder,
    openUntouched,
    readApp,
    saveThroughUi,
    useFlowPage,
} from './helpers/workspaceFlow';

// conv-galactic.fits, as test_data/create-conversions.mjs writes it: 16x16 GLON-SIN / GLAT-SIN,
// CRVAL (30, 5), CRPIX 8 (0-based 7), CDELT 1e-6 deg.
const IMAGE = 'conv-galactic.fits';
const icrsOf = (x: number, y: number) =>
    galacticToIcrs(...pixelToNative(x, y, [30, 5], 1e-6, 7));
/** The point region that the dialog shows, away from the center, and another region beside it. */
const TARGET = { name: 'Target', x: 10, y: 4 };
const OTHER = { name: 'Other', x: 4, y: 11 };
/** The pixel the first action moves the target to: two pixels along x, the same y. */
const MOVED = { x: 12, y: 4 };
/**
 * The dialog shows 0.0001 s of RA (1.5 mas) and 0.001" of Dec. The frame bias of this reference
 * and AST agree to below 1 mas.
 */
const TOLERANCE_MAS = 3;

const dialog = (page: Page) => page.locator('.region-dialog');
const wcsInput = (page: Page, axis: 'X' | 'Y') =>
    dialog(page).getByPlaceholder(`${axis} WCS coordinate`);
const imageInput = (page: Page, axis: 'X' | 'Y') =>
    dialog(page).getByPlaceholder(`${axis} Coordinate`, { exact: true });
const systemSelect = (page: Page) =>
    dialog(page).locator('.coordinate-panel select');
const coordinateRadio = (page: Page, mode: 'Image' | 'World') =>
    dialog(page)
        .locator('.coordinate-panel')
        .getByRole('radio', { name: mode, exact: true });

function readRegions(app: any) {
    const frame = app.activeFrame;
    return {
        system: app.overlaySettings.global.system,
        selected: frame.regionSet.selectedRegionsList.map(
            (region: any) => region.name,
        ),
        regions: frame.regionSet.regions
            .filter((region: any) => region.name)
            .map((region: any) => ({
                name: region.name,
                x: region.center.x,
                y: region.center.y,
                coordinate: region.coordinate,
            })),
    };
}

/** The ICRS position that the dialog shows, as separations from `want` in milliarcseconds. */
async function dialogSeparation(page: Page, want: [number, number]) {
    return separationMas(
        [
            parseAngle(await wcsInput(page, 'X').inputValue(), true),
            parseAngle(await wcsInput(page, 'Y').inputValue(), false),
        ],
        want,
    );
}

/** How many drawn pixels the region canvas has within `radius` canvas pixels of each image pixel. */
async function regionPixels(
    page: Page,
    points: { x: number; y: number }[],
    radius = 8,
) {
    return page.evaluate(
        ({ points, radius }) => {
            const view = (window as any).app.activeFrame.requiredFrameView;
            const source = document.querySelector(
                '.region-stage > .konvajs-content > canvas',
            ) as HTMLCanvasElement;
            const canvas = document.createElement('canvas');
            canvas.width = source.width;
            canvas.height = source.height;
            const context = canvas.getContext('2d')!;
            context.drawImage(source, 0, 0);
            const { data, width, height } = context.getImageData(
                0,
                0,
                canvas.width,
                canvas.height,
            );
            return points.map(({ x, y }) => {
                const cx = Math.round(
                    ((x - view.xMin) / (view.xMax - view.xMin)) * width,
                );
                const cy = Math.round(
                    ((view.yMax - y) / (view.yMax - view.yMin)) * height,
                );
                let count = 0;
                for (
                    let py = Math.max(0, cy - radius);
                    py <= Math.min(height - 1, cy + radius);
                    py++
                )
                    for (
                        let px = Math.max(0, cx - radius);
                        px <= Math.min(width - 1, cx + radius);
                        px++
                    )
                        if (data[(py * width + px) * 4 + 3]) count++;
                return count;
            });
        },
        { points, radius },
    );
}

/** Clicks the label of an Image or World radio button of the dialog, as the user does. */
async function chooseCoordinate(page: Page, mode: 'Image' | 'World') {
    await coordinateRadio(page, mode).locator('xpath=..').click();
    await expect(coordinateRadio(page, mode)).toBeChecked();
}

async function buildRegionScene(page: Page) {
    await new PlaywrightDevPage(page).goto();
    await load(page, IMAGE);
    await page.evaluate(
        async ({ target, other }) => {
            const regionSet = (window as any).app.activeFrame.regionSet;
            for (const { name, x, y } of [other, target]) {
                const region = await regionSet.addRegionAsync(0, [{ x, y }]);
                region.setName(name);
            }
        },
        { target: TARGET, other: OTHER },
    );
    // Open the Region dialog of the target from the Region List, as the user does.
    await page.getByTestId('region-list-0-header-title').click();
    await page
        .getByTestId('region-list-table')
        .getByText(TARGET.name, { exact: true })
        .dblclick();
    await expect(dialog(page)).toBeVisible();
    await chooseCoordinate(page, 'World');
    // The image is Galactic, so AUTO shows Galactic. Switch the dialog to ICRS.
    await expect(systemSelect(page)).toHaveValue('AUTO');
    await systemSelect(page).selectOption('ICRS');
    await page.mouse.move(0, 0);
}

/** The checks of the first observation: the dialog shows the target in ICRS and the regions are where they were made. */
async function expectTargetInIcrs(page: Page) {
    await expect(dialog(page)).toBeVisible();
    await expect(
        dialog(page).getByPlaceholder('Enter a region name'),
    ).toHaveValue(TARGET.name);
    await expect(systemSelect(page)).toHaveValue('ICRS');
    await expect(coordinateRadio(page, 'World')).toBeChecked();
    await expect
        .poll(() => dialogSeparation(page, icrsOf(TARGET.x, TARGET.y)))
        .toBeLessThan(TOLERANCE_MAS);
    // RA in ICRS shows as hours, not as Galactic degrees.
    await expect(wcsInput(page, 'X')).toHaveValue(/^\d+:\d+:\d+(\.\d+)?$/);
    await expect(dialog(page).locator('.info-string')).toHaveText(
        `Image: (${TARGET.x.toFixed(3)} px, ${TARGET.y.toFixed(3)} px)`,
    );
    const state = await readApp(page, readRegions);
    expect(state).toMatchObject({
        system: 'ICRS',
        selected: [TARGET.name],
        regions: [
            { name: OTHER.name, x: OTHER.x, y: OTHER.y, coordinate: 'World' },
            {
                name: TARGET.name,
                x: TARGET.x,
                y: TARGET.y,
                coordinate: 'World',
            },
        ],
    });
    // Both regions are drawn where they are, on the region canvas.
    await expect
        .poll(async () =>
            (await regionPixels(page, [TARGET, OTHER])).every(
                (count) => count > 0,
            ),
        )
        .toBe(true);
}

test.describe('Workspace Region Flow', () => {
    test.setTimeout(120_000);
    const flow = useFlowPage();

    for (const path of FLOW_PATHS) {
        test(`W3 ${path} | Region dialog keeps its region and sky system, then edits the region in image coordinates`, async ({
            page,
        }, info) => {
            const recorder = new FlowRecorder(page, info, path);
            await buildRegionScene(page);
            await expectTargetInIcrs(page);
            const crops = () => [
                { name: 'dialog', locator: dialog(page) },
                { name: 'viewer', locator: page.getByTestId('viewer-div') },
            ];
            await recorder.stage(
                'before-save',
                await readApp(page, readRegions),
                crops(),
            );

            if (path === 'restore') {
                const workspace = await saveThroughUi(
                    page,
                    flow.database,
                    'w3',
                );
                const names = workspace.files[0].regionsSet.regions
                    .map((r: any) => r.name)
                    .filter(Boolean);
                expect(names).toEqual([OTHER.name, TARGET.name]);
                const { atEnd } = await openUntouched(
                    page,
                    'w3',
                    (app: any) => ({
                        system: app.overlaySettings.global.system,
                        selected:
                            app.activeFrame?.regionSet.selectedRegionsList.map(
                                (region: any) => region.name,
                            ),
                        regions: app.activeFrame?.regionSet.regions
                            .filter((region: any) => region.name)
                            .map((region: any) => [
                                region.name,
                                region.center.x,
                                region.center.y,
                            ]),
                    }),
                );
                await recorder.stage('restore-end', atEnd);
                expect(atEnd).toEqual({
                    system: 'ICRS',
                    selected: [TARGET.name],
                    regions: [
                        [OTHER.name, OTHER.x, OTHER.y],
                        [TARGET.name, TARGET.x, TARGET.y],
                    ],
                });
                await expectTargetInIcrs(page);
            }
            await recorder.stage(
                'first-observation',
                await readApp(page, readRegions),
                crops(),
                ['viewer', 'dialog'],
            );

            // First action: switch the dialog to image coordinates. The WCS fields become read only.
            await systemSelect(page).selectOption('CARTESIAN');
            await expect(wcsInput(page, 'X')).toBeDisabled();
            await expect(wcsInput(page, 'Y')).toBeDisabled();
            await expect(dialog(page).locator('.info-string')).toHaveText(
                `Image: (${TARGET.x.toFixed(3)} px, ${TARGET.y.toFixed(3)} px)`,
            );
            // Image input makes the center editable in pixels.
            await chooseCoordinate(page, 'Image');
            await expect(imageInput(page, 'X')).toBeEnabled();
            await expect(imageInput(page, 'X')).toHaveValue(String(TARGET.x));
            await expect(imageInput(page, 'Y')).toHaveValue(String(TARGET.y));
            await imageInput(page, 'X').fill(String(MOVED.x));
            await imageInput(page, 'X').press('Enter');
            await expect
                .poll(async () => (await readApp(page, readRegions)).regions)
                .toEqual([
                    {
                        name: OTHER.name,
                        x: OTHER.x,
                        y: OTHER.y,
                        coordinate: 'World',
                    },
                    {
                        name: TARGET.name,
                        x: MOVED.x,
                        y: MOVED.y,
                        coordinate: 'Image',
                    },
                ]);
            await expect(imageInput(page, 'Y')).toHaveValue(String(TARGET.y));
            await page.mouse.move(0, 0);
            // The region is drawn at its new place, and no longer at the old one.
            await expect
                .poll(() => regionPixels(page, [MOVED, TARGET, OTHER]))
                .toEqual([expect.any(Number), 0, expect.any(Number)]);
            expect(
                (await regionPixels(page, [MOVED, OTHER])).every(
                    (count) => count > 0,
                ),
            ).toBe(true);
            await recorder.stage(
                'after-move',
                await readApp(page, readRegions),
                crops(),
                ['viewer'],
            );

            // Back to world coordinates in ICRS: the dialog shows the new place.
            await chooseCoordinate(page, 'World');
            await systemSelect(page).selectOption('ICRS');
            await expect
                .poll(() => dialogSeparation(page, icrsOf(MOVED.x, MOVED.y)))
                .toBeLessThan(TOLERANCE_MAS);
            await recorder.stage(
                'after-world',
                await readApp(page, readRegions),
                crops(),
            );
        });
    }
});
