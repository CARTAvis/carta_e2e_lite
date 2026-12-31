import { expect, test, type Page } from '../fixtures';
import { PlaywrightDevPage, waitForPaint, waitForTiles } from '../utilities';

// carta-frontend #3106: the corners of an all-sky image have no world coordinate. AST gives
// "<bad>" or -Number.MAX_VALUE there, which CARTA used as a coordinate. The sky of
// outside-sky.fits is a disk of radius 28.6 pixels around pixel (32, 32).
const inside = { x: 32, y: 32 };
const corner = { x: 2, y: 2 };

const regionType = {
    point: 0,
    rectangle: 3,
    polygon: 6,
    ruler: 14,
    compass: 16,
};

async function open(page: Page) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('outside-sky.fits');
    await waitForTiles(page);
    return carta;
}

const addRegion = (
    page: Page,
    type: number,
    points: { x: number; y: number }[],
) =>
    page.evaluate(
        async ({ type, points }) => {
            const set = (window as any).app.activeFrame.regionSet;
            const region = await set.addRegionAsync(type, points);
            return region?.regionId as number;
        },
        { type, points },
    );

const setPoints = (
    page: Page,
    id: number,
    points: { x: number; y: number }[],
) =>
    page.evaluate(
        ({ id, points }) =>
            (window as any).app.activeFrame
                .getRegion(id)
                .setControlPoints(points),
        { id, points },
    );

/** Counts the pixels drawn on the region layer. */
const regionInk = (page: Page) =>
    page.evaluate(() => {
        let count = 0;
        for (const canvas of document.querySelectorAll<HTMLCanvasElement>(
            '.region-stage canvas',
        )) {
            if (!canvas.width || !canvas.height) continue;
            const { data } = canvas
                .getContext('2d')!
                .getImageData(0, 0, canvas.width, canvas.height);
            for (let i = 3; i < data.length; i += 4) if (data[i]) count++;
        }
        return count;
    });

test.describe('Positions Outside the Sky', () => {
    test('Ruler and compass are drawn only on the sky', async ({ page }) => {
        await open(page);
        const deselect = () =>
            page.evaluate(() =>
                (window as any).app.activeFrame.regionSet.clearSelection(),
            );
        for (const [type, onSky, outside] of [
            [regionType.ruler, [inside, { x: 42, y: 40 }], [inside, corner]],
            [
                regionType.compass,
                [inside, { x: 40, y: 40 }],
                [corner, { x: 10, y: 10 }],
            ],
        ] as const) {
            const id = await addRegion(page, type, [...onSky]);
            await deselect();
            await waitForPaint(page);
            await expect.poll(() => regionInk(page)).toBeGreaterThan(100);

            await setPoints(page, id, [...outside]);
            await waitForPaint(page);
            await expect.poll(() => regionInk(page)).toBe(0);

            await setPoints(page, id, [...onSky]);
            await waitForPaint(page);
            await expect.poll(() => regionInk(page)).toBeGreaterThan(100);
            await page.evaluate((id) => {
                const set = (window as any).app.activeFrame.regionSet;
                set.deleteRegion(
                    set.regions.find((r: any) => r.regionId === id),
                );
            }, id);
        }
    });

    test('Region list and region dialog show no world center', async ({
        page,
    }) => {
        await open(page);
        const id = await addRegion(page, regionType.point, [inside]);
        await page.getByTestId('region-list-0-header-title').click();
        // Row 1 is the cursor
        const row = page
            .getByTestId('region-list-0-content')
            .getByTestId('region-list-table-row-2');
        await expect(row).toContainText('12:00:00');

        await setPoints(page, id, [corner]);
        await expect(row).not.toContainText('12:00:00');
        await expect(row).not.toContainText('<bad>');

        await row.dblclick();
        const dialog = page.getByRole('dialog', { name: /Editing/ });
        await expect(dialog).toBeVisible();
        await expect(dialog).not.toContainText('<bad>');
        expect(
            await page.evaluate(
                (id) => (window as any).app.activeFrame.getRegionProperties(id),
                id,
            ),
        ).toEqual([expect.stringContaining('2.0')]);
    });

    test('Offset coordinates stay off around a center outside the sky', async ({
        page,
    }) => {
        await open(page);
        const setCenter = (point: { x: number; y: number }) =>
            page.evaluate(
                ({ x, y }) => (window as any).app.activeFrame.setCenter(x, y),
                point,
            );
        const isShown = () =>
            page.evaluate(() => (window as any).app.activeFrame.isOffsetCoord);
        await setCenter(corner);
        await page.getByTestId('viewer-div').hover();
        await page.getByTestId('overlay-coordinate-button').click();
        const offset = page.getByRole('checkbox', {
            name: 'Offset',
            exact: true,
        });
        await offset.click({ force: true });
        await expect(
            page
                .locator('.bp6-toast')
                .filter({ hasText: 'center of the view is outside the sky' }),
        ).toBeVisible();
        await expect(offset).not.toBeChecked();
        expect(await isShown()).toBe(false);

        await setCenter(inside);
        await offset.click({ force: true });
        await expect(offset).toBeChecked();
        expect(await isShown()).toBe(true);
    });

    test('Spatial profiler leaves axis labels outside the sky blank', async ({
        page,
    }) => {
        await open(page);
        await page.getByTestId('point-region-shortcut-button').click();
        await page
            .locator('.region-stage > .konvajs-content > canvas')
            .first()
            .click({ position: { x: 300, y: 200 } });
        await expect
            .poll(() =>
                page.evaluate(
                    () => !!(window as any).app.activeFrame.getRegion(1),
                ),
            )
            .toBe(true);
        await setPoints(page, 1, [inside]);
        const labels = () =>
            page
                .locator(
                    '[data-testid="spatial-profiler-0-content"] .profile-plot canvas[role="img"]',
                )
                .evaluate((canvas: HTMLCanvasElement) => {
                    let fiber = (canvas as any)[
                        Object.keys(canvas).find((key) =>
                            key.startsWith('__reactFiber$'),
                        )!
                    ];
                    while (fiber && !fiber.stateNode?.plotRef)
                        fiber = fiber.return;
                    const chart = fiber?.stateNode?.plotRef;
                    if (!chart?.data.datasets[0]?.data?.length) return null;
                    return chart.scales['x-secondary'].ticks.map(
                        ({ value, label }: any) => ({
                            value: value as number,
                            label: String(label ?? ''),
                        }),
                    ) as { value: number; label: string }[];
                });
        // The profile through the middle of the image crosses the sky from pixel 3.4 to 60.6
        await expect
            .poll(async () => (await labels())?.some(({ label }) => label))
            .toBe(true);
        for (const { value, label } of (await labels())!) {
            if (Math.abs(value - inside.x) > 28.6) expect(label).toBe('');
            else expect(label).toMatch(/^(\d+:[\d:.]+)?$/);
        }
        expect((await labels())!.some(({ value }) => value < 3)).toBe(true);
    });

    test('VizieR is not asked about a center outside the sky', async ({
        page,
    }) => {
        const carta = await open(page);
        const queries: string[] = [];
        await page.route('**/viz-bin/votable?**', async (route) => {
            queries.push(route.request().url());
            await route.fulfill({
                contentType: 'application/xml',
                body: '<?xml version="1.0"?><VOTABLE></VOTABLE>',
            });
        });
        await carta.selectMenuItem('View', 'Online Data Query');
        const dialog = page.getByRole('dialog', { name: 'Online Data Query' });
        await dialog
            .getByTestId('catalog-query-database-select-button')
            .click();
        await page
            .getByRole('menuitem', { name: 'VizieR', exact: true })
            .click();
        await dialog.getByTestId('catalog-query-keyword-input').fill('test');
        const query = dialog.getByRole('button', {
            name: 'Query',
            exact: true,
        });
        await dialog.getByTestId('catalog-query-max-objects-input').fill('2');
        const [centerX, centerY] = ['x', 'y'].map((axis) =>
            dialog.getByTestId(`catalog-query-center-${axis}-input`),
        );
        await expect(centerX).toHaveValue(/^12:04:00/);
        await expect(query).toBeEnabled();
        await query.click();
        await expect.poll(() => queries.length).toBe(1);
        await expect(query).toBeEnabled();

        await page.evaluate(
            ({ x, y }) => (window as any).app.activeFrame.setCenter(x, y),
            corner,
        );
        await dialog.getByTestId('catalog-query-set-to-viewer-button').click();
        await expect(centerX).toHaveValue('');
        await expect(centerY).toHaveValue('');
        await query.click();
        await expect(dialog.getByTestId('catalog-query-info')).toHaveText(
            'No objects found',
        );
        await expect(query).toBeEnabled();
        expect(queries).toHaveLength(1);
    });

    /**
     * Matches a second image to outside-sky.fits, with the view centered on a pixel of
     * outside-sky.fits, and shows only the second image.
     */
    async function openMatched(
        page: Page,
        filename: string,
        center: { x: number; y: number },
    ) {
        const carta = await open(page);
        await page.evaluate(() =>
            (window as any).app.preferenceStore.setPreference(
                'imageMultiPanelEnabled',
                false,
            ),
        );
        await carta.loadImage(filename, true);
        const isMatched = await page.evaluate(async (center) => {
            const { app } = window as any;
            app.frames[0].setCenter(center.x, center.y);
            app.setSpatialReference(app.frames[0]);
            await app.setSpatialMatchingEnabled(app.frames[1], true);
            return !!app.activeFrame.spatialReference;
        }, center);
        expect(isMatched).toBe(true);
        await waitForPaint(page);
    }

    /** The page position of a pixel of the matched image. */
    async function toPage(page: Page, point: { x: number; y: number }) {
        const stage = (await page.locator('.region-stage').boundingBox())!;
        const { x, y } = await page.evaluate((point) => {
            const frame = (window as any).app.activeFrame;
            const view = frame.spatialReference.requiredFrameView;
            const { x, y } = frame.spatialTransform.transformCoordinate(
                point,
                true,
            );
            return {
                x: (x - view.xMin) / (view.xMax - view.xMin),
                y: (view.yMax - y) / (view.yMax - view.yMin),
            };
        }, point);
        return { x: stage.x + x * stage.width, y: stage.y + y * stage.height };
    }

    const clearSelection = (page: Page) =>
        page.evaluate(() =>
            (window as any).app.activeFrame.regionSet.clearSelection(),
        );

    test('A matched image keeps its place when the view moves to sky it does not show', async ({
        page,
    }) => {
        // RA 240 is in both images. RA 180, the middle of the reference, is not.
        await openMatched(page, 'outside-sky-120.fits', { x: 7.2, y: 32 });
        const transform = () =>
            page.evaluate(() => {
                const { spatialTransform } = (window as any).app.activeFrame;
                return {
                    scale: spatialTransform.scale,
                    translation: spatialTransform.translation,
                };
            });
        const matched = await transform();
        expect(matched.scale).toBeGreaterThan(0.1);

        await page.evaluate(
            ({ x, y }) => (window as any).app.frames[0].setCenter(x, y),
            inside,
        );

        expect(await transform()).toEqual(matched);
        const center = await page.evaluate(() => {
            const { x, y } = (window as any).app.activeFrame.center;
            return { x, y };
        });
        // The reference moves by 25 pixels
        expect(Math.abs(center.x)).toBeLessThan(200);
        expect(Math.abs(center.y)).toBeLessThan(200);
    });

    test('A region that a matched image shows in part is drawn without its center', async ({
        page,
    }) => {
        await openMatched(page, 'outside-sky-60.fits', inside);
        // The matched image shows the sky up to pixel 46.3 of the reference
        const id = await addRegion(page, regionType.rectangle, [
            { x: 50, y: 32 },
            { x: 14, y: 10 },
        ]);
        await clearSelection(page);
        await waitForPaint(page);
        await expect.poll(() => regionInk(page)).toBeGreaterThan(100);

        await setPoints(page, id, [
            { x: 58, y: 32 },
            { x: 2, y: 2 },
        ]);
        await waitForPaint(page);
        await expect.poll(() => regionInk(page)).toBe(0);
    });

    test('Dragging a region corner on a matched image stops where the reference has no sky', async ({
        page,
    }) => {
        await openMatched(page, 'outside-sky-60.fits', { x: 13.6, y: 32 });
        await page.evaluate(() =>
            (window as any).app.preferenceStore.setPreference(
                'regionCreationMode',
                'corner',
            ),
        );
        const id = await addRegion(page, regionType.rectangle, [
            { x: 13.6, y: 32 },
            { x: 6, y: 6 },
        ]);
        await page.evaluate((id) => {
            const { regionSet } = (window as any).app.activeFrame;
            regionSet.selectSingleRegion(
                regionSet.regions.find((r: any) => r.regionId === id),
            );
        }, id);
        await waitForPaint(page);
        const stage = (await page.locator('.region-stage').boundingBox())!;
        const points = () =>
            page.evaluate(
                (id) =>
                    (window as any).app.activeFrame
                        .getRegion(id)
                        .controlPoints.map(({ x, y }: any) => ({ x, y })) as {
                        x: number;
                        y: number;
                    }[],
                id,
            );
        const before = await points();
        const start = await page.evaluate(() => {
            const anchor = (window as any).Konva.stages
                .flatMap((s: any) => s.find('#top-left'))
                .find((n: any) => n);
            const { x, y } = anchor.getAbsolutePosition();
            return { x: x as number, y: y as number };
        });
        await page.mouse.move(stage.x + start.x, stage.y + start.y);
        await page.mouse.down();
        // Pixel 25 is RA 254, which the reference shows. Pixel 10 is RA 290, which it does not.
        const onSky = await toPage(page, { x: 25, y: 40 });
        await page.mouse.move(onSky.x, onSky.y, { steps: 5 });
        const resized = await points();
        expect(resized[1].x).toBeGreaterThan(before[1].x + 1);
        const outside = await toPage(page, { x: 10, y: 40 });
        await page.mouse.move(outside.x, outside.y, { steps: 5 });
        await page.mouse.up();

        for (const { x, y } of await points()) {
            expect(Math.abs(x)).toBeLessThan(100);
            expect(Math.abs(y)).toBeLessThan(100);
        }
    });

    test('No region is created on a matched image where the reference has no sky', async ({
        page,
    }) => {
        await openMatched(page, 'outside-sky-60.fits', { x: 13.6, y: 32 });
        const centers = () =>
            page.evaluate(() =>
                (window as any).app.activeFrame.regionSet.regions
                    .slice(1)
                    .map(({ center }: any) => Math.round(center.x)),
            );
        const clickWithPointTool = async (point: { x: number; y: number }) => {
            await page.getByTestId('point-region-shortcut-button').click();
            const { x, y } = await toPage(page, point);
            await page.mouse.click(x, y);
            await waitForPaint(page);
        };
        // Pixel 10 is RA 290, which the reference does not show. Pixel 32 is RA 240, its pixel 7.
        await clickWithPointTool({ x: 10, y: 32 });
        expect(await centers()).toEqual([]);
        await page.keyboard.press('Escape');

        await clickWithPointTool({ x: 32, y: 32 });
        await expect.poll(centers).toEqual([7]);
    });

    test('Closing a matched image does not warn about the regions of the reference', async ({
        page,
    }) => {
        const carta = await open(page);
        // One of these points is not on the other image.
        for (const x of [10, 54])
            await addRegion(page, regionType.point, [{ x, y: 32 }]);
        await carta.loadImage('outside-sky-60.fits', true);
        const match = (isMatched: boolean) =>
            page.evaluate((isMatched) => {
                const { app } = window as any;
                return app.setSpatialMatchingEnabled(app.frames[1], isMatched);
            }, isMatched);
        const warning = page.getByText('were not copied to');
        await match(true);
        await match(false);
        await expect(warning).toHaveCount(1);
        await page.locator('.bp6-toast button').last().click();
        await expect(warning).toHaveCount(0);

        await match(true);
        await page.evaluate(() => {
            const { app } = window as any;
            app.closeFile(app.frames[1], false);
        });
        await expect
            .poll(() => page.evaluate(() => (window as any).app.frames.length))
            .toBe(1);
        await waitForPaint(page);
        await expect(warning).toHaveCount(0);
    });

    test('Matching hides the regions that the reference cannot show until unmatching', async ({
        page,
    }) => {
        const carta = await open(page);
        const triangle = [
            { x: 10, y: 32 },
            { x: 32, y: 28 },
            { x: 32, y: 36 },
        ];
        await carta.loadImage('outside-sky-60.fits', true);
        await page.evaluate(() => {
            const { app } = window as any;
            app.setSpatialReference(app.frames[0]);
            return app.setSpatialMatchingEnabled(app.frames[1], false);
        });
        // Pixel 32 is RA 240, which the reference shows. Pixel 10 is RA 290, which it does not.
        await addRegion(page, regionType.point, [inside]);
        await addRegion(page, regionType.point, [{ x: 10, y: 32 }]);
        // The other two corners of this triangle are on sky that the reference shows.
        await addRegion(page, regionType.polygon, triangle);

        await page.evaluate(() => {
            const { app } = window as any;
            return app.setSpatialMatchingEnabled(app.frames[1], true);
        });

        await expect(
            page.getByText(
                '2 region(s) of outside-sky-60.fits are hidden until it is unmatched, because the reference image outside-sky.fits cannot show them.',
            ),
        ).toBeVisible();
        const centers = await page.evaluate(() =>
            (window as any).app.frames[0].regionSet.regions
                .slice(1)
                .map(({ center }: any) => Math.round(center.x)),
        );
        expect(centers).toEqual([7]);

        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.frames[0].regionSet.regions[1]
                            .regionId,
                ),
            )
            .toBeGreaterThan(0);
        expect(
            await page.evaluate(() =>
                (window as any).app.saveWorkspace('hidden-regions'),
            ),
        ).toBe(true);
        expect(
            await page.evaluate(() =>
                (window as any).app.loadWorkspace('hidden-regions'),
            ),
        ).toBe(true);
        await expect
            .poll(() =>
                page.evaluate(
                    () => !!(window as any).app.frames[1]?.spatialReference,
                ),
            )
            .toBe(true);

        await page.evaluate(() => {
            const { app } = window as any;
            return app.setSpatialMatchingEnabled(app.frames[1], false);
        });
        const points = await page.evaluate(() =>
            (window as any).app.frames[1].regionSet.regions
                .slice(1)
                .map(({ controlPoints }: any) =>
                    controlPoints.map(({ x, y }: any) => ({
                        x: Math.round(x),
                        y: Math.round(y),
                    })),
                ),
        );
        expect(points).toEqual([[{ x: 10, y: 32 }], triangle, [inside]]);
        await expect.poll(() => regionInk(page)).toBeGreaterThan(0);
    });
});
