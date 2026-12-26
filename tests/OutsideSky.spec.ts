import { expect, test, type Page } from '../fixtures';
import { PlaywrightDevPage, waitForPaint, waitForTiles } from '../utilities';

// carta-frontend #3106: the corners of an all-sky image have no world coordinate. AST gives
// "<bad>" or -Number.MAX_VALUE there, which CARTA used as a coordinate. The sky of
// outside-sky.fits is a disk of radius 28.6 pixels around pixel (32, 32).
const inside = { x: 32, y: 32 };
const corner = { x: 2, y: 2 };

const regionType = { point: 0, ruler: 14, compass: 16 };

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
});
