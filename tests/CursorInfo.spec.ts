import { expect, test, type Page } from '../fixtures';
import { LayoutName, PlaywrightDevPage } from '../utilities';

async function moveCursorToPixel(page: Page, x: number, y: number) {
    const canvas = page
        .locator('.region-stage > .konvajs-content > canvas')
        .first();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    const view = await page.evaluate(
        () => (window as any).app.activeFrame.requiredFrameView,
    );

    const position = {
        x: ((x - view.xMin) / (view.xMax - view.xMin)) * box!.width,
        y: ((view.yMax - y) / (view.yMax - view.yMin)) * box!.height,
    };
    await canvas.dispatchEvent('mousemove', {
        bubbles: true,
        clientX: box!.x + position.x,
        clientY: box!.y + position.y,
    });
    await expect
        .poll(() =>
            page.evaluate(
                ({ x, y }) => {
                    const position = (window as any).app.activeFrame.cursorInfo
                        ?.posImageSpace;
                    return (
                        position &&
                        Math.round(position.x) === x &&
                        Math.round(position.y) === y
                    );
                },
                { x, y },
            ),
        )
        .toBe(true);
}

async function setSkySystem(page: Page, system: string) {
    await page.getByTestId('image-view-header-settings-button').click();
    const global = page.getByRole('tabpanel', { name: 'Global', exact: true });
    await page.getByRole('tab', { name: 'Global', exact: true }).click();
    await global
        .locator('.bp6-form-group')
        .filter({
            has: page
                .locator('.bp6-label')
                .filter({ hasText: /^Coordinate system\s*$/ }),
        })
        .getByRole('combobox')
        .selectOption(system);
    await new PlaywrightDevPage(page).closeWidget(
        'image-view-floating-settings',
    );
}

test.describe('Cursor Info Widget', () => {
    test('Reports cursor state in the viewer and profilers', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        const viewer = page.getByTestId('viewer-div');

        await carta.goto();
        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Cursor Info Widget',
        ]);

        const widgetContent = page.locator(
            '[data-testid^="cursor-info-"][data-testid$="-content"]',
        );
        await expect(widgetContent).toContainText('No file loaded');

        await carta.loadImage('cube.fits');
        await carta.applyLayout(LayoutName.Default);
        await expect(viewer).toBeVisible();
        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Cursor Info Widget',
        ]);

        const widget = page.locator('.cursor-info-widget');

        await moveCursorToPixel(page, 7, 7);
        await moveCursorToPixel(page, 8, 8);
        await page.locator('#SpectralProfilerButton').click();
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const frame = (window as any).app.activeFrame;
                    return frame.isCursorValueCurrent
                        ? frame.cursorValue?.value
                        : undefined;
                }),
            )
            .toBeCloseTo(1.5, 3);
        await expect(page.getByTestId('viewer-cursor-info-bar')).toContainText(
            '1.5 K',
        );
        await expect(widget.getByTestId('simple-table-0-0')).toHaveText(
            'cube.fits',
        );
        await expect(widget.getByTestId('simple-table-0-1')).toContainText(
            '1.5',
        );
        await expect(widget.getByTestId('simple-table-0-1')).toContainText('K');
        await expect(widget.getByTestId('simple-table-0-4')).toHaveText(
            /^(?:7\.[89]\d\d|8\.[01]\d\d){2}$/,
        );
        await expect(widget.getByTestId('simple-table-0-6')).toHaveText('0');

        await expect(page.getByTestId('x-profiler-info')).toContainText(
            'Image: 8 px, 1.5',
        );
        await expect(page.getByTestId('y-profiler-info')).toContainText(
            'Image: 8 px, 1.5',
        );

        const cursorInfoTitle = page
            .locator(
                '[data-testid^="cursor-info-"][data-testid$="-header-title"]',
            )
            .last();
        await cursorInfoTitle.dispatchEvent('mousedown');
        await cursorInfoTitle.dispatchEvent('mouseup');
        await page.mouse.move(1, 1);
        await expect(
            page.getByText('Drag to place docked widget', { exact: false }),
        ).toBeHidden();
        await carta.screenShot(viewer, 'CursorInfo_Viewer.png');
        await carta.screenShot(widget, 'CursorInfo_Widget.png');

        await page.locator('#SpectralProfilerButton').click();
        await expect(
            page.locator('[data-testid^="spectral-profiler-info-"]').last(),
        ).toContainText('1.5');

        await carta.screenShot(
            page
                .locator(
                    '.line-plot-component > .annotation-stage > .konvajs-content > canvas',
                )
                .first(),
            'CursorInfo_Profiler.png',
        );

        await moveCursorToPixel(page, 1, 1);
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.activeFrame.cursorValue?.value,
                ),
            )
            .toBeNaN();
        await expect(page.getByTestId('viewer-cursor-info-bar')).toContainText(
            'NaN',
        );
        await expect(widget.getByTestId('simple-table-0-1')).toContainText(
            'NaN',
        );
    });

    test('Shows the cursor in the new coordinate system without a cursor move', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('conv-galactic.fits');
        await carta.applyLayout(LayoutName.Default);
        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Cursor Info Widget',
        ]);
        const bar = page.getByTestId('viewer-cursor-info-bar');
        const world = page
            .locator('.cursor-info-widget')
            .getByTestId('simple-table-0-3');

        await moveCursorToPixel(page, 6, 6);
        await expect(bar).toContainText('WCS:');
        const galacticBar = await bar.textContent();
        const galacticWorld = await world.textContent();

        // The settings dialog takes the mouse off the image, so the cursor stays at pixel (6, 6).
        await setSkySystem(page, 'ICRS');
        await expect(bar).not.toHaveText(galacticBar!);
        await expect(world).not.toHaveText(galacticWorld!);
        const shownBar = await bar.textContent();
        const shownWorld = await world.textContent();

        // Moving the cursor away and back gives the same text.
        await moveCursorToPixel(page, 3, 3);
        await moveCursorToPixel(page, 6, 6);
        await expect(bar).toHaveText(shownBar!);
        await expect(world).toHaveText(shownWorld!);
    });

    test('Shows the digits of 64-bit pixels in the viewer, the profilers and the statistics', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        // test_data/create-64bit.mjs writes these dates.
        const dateAt = (x: number, y: number) => (59000500 + x + 16 * y) / 1000;
        await carta.goto();
        await carta.loadImage('dates-64bit.fits');
        await carta.applyLayout(LayoutName.Default);
        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Cursor Info Widget',
        ]);
        const bar = page.getByTestId('viewer-cursor-info-bar');
        const value = page
            .locator('.cursor-info-widget')
            .getByTestId('simple-table-0-1');
        // The second pixel is 0.001 d later.
        for (const [x, y, text] of [
            [8, 8, '5.9000636e+4'],
            [9, 8, '5.9000637e+4'],
        ] as const) {
            await moveCursorToPixel(page, x, y);
            await expect(bar).toContainText(`Value: ${text} d`);
            await expect(value).toContainText(text);
            await expect(page.getByTestId('x-profiler-info')).toContainText(
                `Image: ${x} px, ${text}`,
            );
            await expect(page.getByTestId('y-profiler-info')).toContainText(
                `Image: ${y} px, ${text}`,
            );
            expect(
                await page.evaluate(
                    () => (window as any).app.activeFrame.cursorValue.value,
                ),
            ).toBe(dateAt(x, y));
        }
        const profiles = await page.evaluate(() => {
            const { app } = window as any;
            const profile = app.spatialProfiles.get(
                `${app.activeFrame.frameInfo.fileId}-0`,
            );
            return ['x', 'y'].map((axis) =>
                Array.from(profile.getProfile(axis).values as number[]),
            );
        });
        const pixels = Array.from({ length: 16 }, (_, i) => i);
        expect(profiles).toEqual([
            pixels.map((x) => dateAt(x, 8)),
            pixels.map((y) => dateAt(9, y)),
        ]);
        // 16 pixels in steps of 0.001 d and of 0.016 d. The RMS around the mean is sqrt((16^2 - 1) / 12) steps.
        await page.evaluate(() => {
            for (const widget of (
                window as any
            ).app.widgetsStore.spatialProfileWidgets.values())
                widget.setMeanRmsVisible(true);
        });
        await expect(page.getByTestId('x-profiler-info')).toContainText(
            'Mean/RMS: 5.90006355e+4 / 4.61e-3',
        );
        await expect(page.getByTestId('y-profiler-info')).toContainText(
            'Mean/RMS: 5.9000629e+4 / 7.38e-2',
        );

        await page.evaluate(() =>
            (window as any).app.activeFrame.regionSet.addRegionAsync(3, [
                { x: 8, y: 8 },
                { x: 16, y: 16 },
            ]),
        );
        await carta.selectMenuItem('Widgets', 'Statistics Widget');
        const widget = page.getByTestId('stats-0-content');
        await widget.getByTestId('region-dropdown').selectOption('1');
        const rows = widget.getByTestId('statistics-table').locator('tbody tr');
        for (const [name, expected] of [
            ['Mean', dateAt(0, 0) + 0.1275],
            ['Min', dateAt(0, 0)],
            ['Max', dateAt(15, 15)],
        ] as const)
            await expect
                .poll(async () =>
                    Number.parseFloat(
                        await rows
                            .filter({
                                has: page.getByRole('cell', {
                                    name,
                                    exact: true,
                                }),
                            })
                            .locator('td')
                            .nth(1)
                            .innerText(),
                    ),
                )
                .toBeCloseTo(expected, 6);
    });
});
