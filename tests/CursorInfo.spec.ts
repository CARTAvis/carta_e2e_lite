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
});

test('Spectral text of the cursor needs a rest frequency and keeps small wavelengths', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    const bar = page.getByTestId('viewer-cursor-info-bar');
    await carta.goto();
    await carta.loadImage('conv-no-rest.fits');
    await moveCursorToPixel(page, 8, 8);
    await expect(bar).toContainText('Frequency (LSRK):');
    await expect(bar).not.toContainText(/velocity/i);
    await carta.loadImage('conv-visible.fits');
    await moveCursorToPixel(page, 8, 8);
    await expect(bar).toContainText(/avelength[^:]*: 5(?:\.0+)?e-7 m/);
});

test('Cursor frequency follows X beyond the four image planes', async ({
    page,
}) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('conv-frequency-x.fits');
    for (const x of [8, 12]) {
        await moveCursorToPixel(page, x, 8);
        const bar = page.getByTestId('viewer-cursor-info-bar');
        await expect(bar).toContainText(
            `Frequency (LSRK): ${1000 + x}.0000 MHz`,
        );
    }
});
