import { readFile } from 'node:fs/promises';
import { test as base, expect, type Page } from '../fixtures';
import { PlaywrightDevPage, load } from '../utilities';

// Image view export (PNG, SVG, PDF) and the export background preference
// (carta-frontend #1007, #2050).

const test = base.extend<{ carta: PlaywrightDevPage }>({
    carta: async ({ page }, use) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.setTestPreferences();
        await page.evaluate(() =>
            (window as any).app.imageViewConfigStore.setMultiPanelEnabled(
                false,
            ),
        );
        await load(page, 'single.fits');
        await use(carta);
    },
});

test.setTimeout(90_000);

async function setPreference(page: Page, key: string, value: unknown) {
    const ok = await page.evaluate(
        ([k, v]) => (window as any).app.preferenceStore.setPreference(k, v),
        [key, value] as const,
    );
    expect(ok, key).toBe(true);
}

const toolbarMenu = (page: Page) =>
    page.locator('.bp6-popover-content').filter({
        has: page.getByRole('button', { name: 'PNG', exact: true }),
    });

/** The middle of the image. Other layers cover the raster canvas. */
async function imageCenter(page: Page): Promise<[number, number]> {
    const box = (await page.locator('#raster-canvas').first().boundingBox())!;
    return [box.x + box.width / 2, box.y + box.height / 2];
}

async function openExportMenu(page: Page) {
    await new PlaywrightDevPage(page).openMenu('File');
    await page.getByRole('menuitem', { name: 'Export Image' }).first().hover();
    await expect(
        page.getByRole('button', { name: 'PNG', exact: true }),
    ).toBeVisible();
}

async function exportVia(
    page: Page,
    button: 'PNG' | 'SVG' | 'PDF',
    out: string,
) {
    await openExportMenu(page);
    const pending = page.waitForEvent('download');
    await page.getByRole('button', { name: button, exact: true }).click();
    const download = await pending;
    await page.keyboard.press('Escape');
    await download.saveAs(out);
    return { name: download.suggestedFilename(), bytes: await readFile(out) };
}

/** RGBA of a PNG pixel, decoded by the browser. */
async function pngPixel(page: Page, png: Buffer, x: number, y: number) {
    return page.evaluate(
        async ([b64, x, y]) => {
            const img = new Image();
            img.src = `data:image/png;base64,${b64}`;
            await img.decode();
            const c = document.createElement('canvas');
            c.width = img.width;
            c.height = img.height;
            const ctx = c.getContext('2d')!;
            ctx.drawImage(img, 0, 0);
            return {
                width: img.width,
                height: img.height,
                rgba: Array.from(ctx.getImageData(x, y, 1, 1).data),
            };
        },
        [png.toString('base64'), x, y] as const,
    );
}

/** Structure of an exported SVG, parsed by the browser. */
async function parseSvg(page: Page, svg: string) {
    return page.evaluate((text) => {
        const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
        const root = doc.documentElement;
        const first = root.firstElementChild;
        return {
            parseError: doc.querySelector('parsererror')?.textContent ?? null,
            tag: root.tagName,
            width: Number(root.getAttribute('width')),
            height: Number(root.getAttribute('height')),
            background:
                first?.tagName === 'rect' && !first.getAttribute('x')
                    ? first.getAttribute('fill')
                    : null,
            images: doc.querySelectorAll('image').length,
            texts: doc.querySelectorAll('text').length,
            danglingRefs: Array.from(doc.querySelectorAll('use'))
                .map(
                    (u) =>
                        u.getAttribute('href') ??
                        u.getAttributeNS(
                            'http://www.w3.org/1999/xlink',
                            'href',
                        ),
                )
                .filter(
                    (h) =>
                        h?.startsWith('#') && !doc.getElementById(h.slice(1)),
                ),
        };
    }, svg);
}

const WHITE = [255, 255, 255, 255];
const BLACK = [0, 0, 0, 255];

for (const [bg, rgba, svgFill] of [
    ['white', WHITE, /^#fff(fff)?$|white|rgb\(255, 255, 255\)/i],
    ['black', BLACK, /rgba\(0, 0, 0, 1\)/],
    ['transparent', [0, 0, 0, 0], null],
] as const) {
    test(`exports PNG and SVG with ${bg} background`, async ({
        page,
        carta: _c,
    }, testInfo) => {
        await setPreference(page, 'exportBackgroundColor', bg);
        await setPreference(page, 'vectorGraphicFormat', 'svg');

        const png = await exportVia(
            page,
            'PNG',
            testInfo.outputPath('view.png'),
        );
        expect(png.name).toMatch(/\.png$/);
        // Top-left corner is padding outside the image, so it shows the background.
        const corner = await pngPixel(page, png.bytes, 1, 1);
        expect(corner.rgba).toEqual(rgba);

        const svg = await exportVia(
            page,
            'SVG',
            testInfo.outputPath('view.svg'),
        );
        expect(svg.name).toMatch(/\.svg$/);
        const parsed = await parseSvg(page, svg.bytes.toString('utf8'));
        expect(parsed.parseError).toBeNull();
        expect(parsed.tag).toBe('svg');
        // Same canvas geometry as the PNG export at 100%. The canvas truncates
        // fractional view sizes; the SVG keeps them, so allow under 1 px.
        expect(Math.abs(parsed.width - corner.width)).toBeLessThan(1);
        expect(Math.abs(parsed.height - corner.height)).toBeLessThan(1);
        if (svgFill) expect(parsed.background ?? '').toMatch(svgFill);
        else expect(parsed.background).toBeNull();
        expect(parsed.images).toBeGreaterThan(0);
        expect(parsed.texts, 'axis labels are vector text').toBeGreaterThan(0);
        expect(parsed.danglingRefs).toEqual([]);
    });
}

test('exports a PDF with page size matching the view', async ({
    page,
    carta: _c,
}, testInfo) => {
    await setPreference(page, 'vectorGraphicFormat', 'pdf');
    const png = await exportVia(page, 'PNG', testInfo.outputPath('view.png'));
    const { width, height } = await pngPixel(page, png.bytes, 0, 0);
    const pdf = await exportVia(page, 'PDF', testInfo.outputPath('view.pdf'));
    expect(pdf.name).toMatch(/\.pdf$/);
    expect(pdf.bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const box = pdf.bytes
        .toString('latin1')
        .match(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/);
    expect(box).not.toBeNull();
    // PNG truncates fractional view sizes; the PDF page keeps them.
    expect(Math.abs(Number(box![1]) - width)).toBeLessThan(1);
    expect(Math.abs(Number(box![2]) - height)).toBeLessThan(1);
});

test('200% PNG export doubles the pixel size', async ({
    page,
    carta: _c,
}, testInfo) => {
    const carta = new PlaywrightDevPage(page);
    await setPreference(page, 'vectorGraphicFormat', 'svg');
    const base = await pngPixel(
        page,
        (await exportVia(page, 'PNG', testInfo.outputPath('1x.png'))).bytes,
        0,
        0,
    );
    await openExportMenu(page);
    await page.getByLabel('200%').check({ force: true });
    const pending = page.waitForEvent('download');
    await page.getByRole('button', { name: 'PNG', exact: true }).click();
    const out = testInfo.outputPath('2x.png');
    await (await pending).saveAs(out);
    const doubled = await pngPixel(page, await readFile(out), 0, 0);
    // Each export truncates its own fractional size, so allow 1 px.
    expect(Math.abs(doubled.width - base.width * 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(doubled.height - base.height * 2)).toBeLessThanOrEqual(1);
});

test('legacy transparent-background preference still exports transparent', async ({
    page,
    carta: _c,
}, testInfo) => {
    await page.evaluate(() =>
        (window as any).app.preferenceStore.clearPreferences([
            'exportBackgroundColor',
        ]),
    );
    await setPreference(page, 'transparentImageBackground', true);
    const png = await exportVia(page, 'PNG', testInfo.outputPath('legacy.png'));
    expect((await pngPixel(page, png.bytes, 1, 1)).rgba[3]).toBe(0);
});

test('menu shows the vector format chosen in preferences', async ({
    page,
    carta: _c,
}) => {
    const carta = new PlaywrightDevPage(page);
    for (const [pref, shown, hidden] of [
        ['svg', 'SVG', 'PDF'],
        ['pdf', 'PDF', 'SVG'],
    ] as const) {
        await setPreference(page, 'vectorGraphicFormat', pref);
        await openExportMenu(page);
        await expect(
            page.getByRole('button', { name: shown, exact: true }),
        ).toBeVisible();
        await expect(
            page.getByRole('button', { name: hidden, exact: true }),
        ).toHaveCount(0);
        await page
            .locator('.root-menu')
            .getByText('File', { exact: true })
            .click();
        await expect(
            page.getByRole('menuitem', { name: 'Export Image' }),
        ).toHaveCount(0);
    }
});

test('an export closes the toolbar export menu', async ({
    page,
    carta: _c,
}, testInfo) => {
    const menu = toolbarMenu(page);
    for (const button of ['PNG', 'SVG', 'PDF'] as const) {
        await setPreference(
            page,
            'vectorGraphicFormat',
            button === 'PDF' ? 'pdf' : 'svg',
        );
        await page.getByTestId('export-image-view-button').click();
        await expect(menu).toBeVisible();
        // Choosing a resolution keeps the menu open.
        await menu
            .locator('label')
            .filter({ hasText: /^\s*200%\s*$/ })
            .click();
        await expect(
            menu.getByRole('radio', { name: '200%', exact: true }),
        ).toBeChecked();
        await expect(menu).toBeVisible();
        const pending = page.waitForEvent('download');
        await menu.getByRole('button', { name: button, exact: true }).click();
        await (await pending).saveAs(testInfo.outputPath(`export.${button}`));
        await expect(menu).toHaveCount(0);
    }
});

test('reports a failed PNG encode and allows retry', async ({
    page,
    carta: _c,
}, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openExportMenu(page);
    await page.getByLabel('200%').check({ force: true });
    await page.evaluate(() => {
        const original = HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob = function (callback) {
            HTMLCanvasElement.prototype.toBlob = original;
            callback(null);
        };
    });
    await page.getByRole('button', { name: 'PNG', exact: true }).click();
    await expect(
        page.getByText(/Failed to export the image as PNG/),
    ).toBeVisible();
    expect(await page.evaluate(() => (window as any).app.imageRatio)).toBe(1);
    const retry = await exportVia(
        page,
        'PNG',
        testInfo.outputPath('retry.png'),
    );
    expect((await pngPixel(page, retry.bytes, 0, 0)).width).toBeGreaterThan(0);
    expect(errors).toEqual([]);
});

for (const [name, dismiss] of [
    [
        'a click on the image',
        async (page: Page) => page.mouse.click(...(await imageCenter(page))),
    ],
    [
        'a click on another widget',
        (page: Page) =>
            page.getByTestId('render-config-0-header-title').click(),
    ],
    [
        'Escape',
        async (page: Page) => {
            // The menu takes the focus just after it opens, and only then
            // gets the key.
            await expect(
                page.locator('.bp6-overlay:focus-within').filter({
                    has: toolbarMenu(page),
                }),
            ).toHaveCount(1);
            await page.keyboard.press('Escape');
        },
    ],
] as const) {
    test(`${name} closes the toolbar export menu without an export`, async ({
        page,
        carta: _c,
    }) => {
        const downloads: string[] = [];
        page.on('download', (file) => downloads.push(file.suggestedFilename()));
        const menu = toolbarMenu(page);
        // Once from the open menu, and once after choosing a resolution,
        // which moves the focus into the menu.
        for (const resolution of [null, '200%']) {
            await page.mouse.move(...(await imageCenter(page)));
            await page.getByTestId('export-image-view-button').click();
            await expect(menu).toBeVisible();
            if (resolution)
                await menu
                    .locator('label')
                    .filter({ hasText: new RegExp(`^\\s*${resolution}\\s*$`) })
                    .click();
            await dismiss(page);
            await expect(
                menu,
                `menu after ${name}, resolution ${resolution}`,
            ).toHaveCount(0);
        }
        expect(downloads).toEqual([]);
        expect(await page.evaluate(() => (window as any).app.imageRatio)).toBe(
            1,
        );
    });
}

for (const format of ['SVG', 'PDF'] as const) {
    test(`reports a failed ${format} export from the toolbar and allows retry`, async ({
        page,
        carta: _c,
    }, testInfo) => {
        await setPreference(page, 'vectorGraphicFormat', format.toLowerCase());
        const menu = toolbarMenu(page);
        await page.mouse.move(...(await imageCenter(page)));
        await page.getByTestId('export-image-view-button').click();
        await menu
            .locator('label')
            .filter({ hasText: /^\s*200%\s*$/ })
            .click();
        // The raster image of the SVG and the PDF comes from a canvas.
        await page.evaluate(() => {
            const original = HTMLCanvasElement.prototype.toDataURL;
            HTMLCanvasElement.prototype.toDataURL = function () {
                HTMLCanvasElement.prototype.toDataURL = original;
                throw new Error('injected failure');
            };
        });
        await menu.getByRole('button', { name: format, exact: true }).click();
        await expect(
            page.getByText(`Failed to export the image as ${format}`),
        ).toBeVisible();
        await expect(menu).toHaveCount(0);
        const state = () =>
            page.evaluate(() => {
                const { imageRatio, isExportingImage } = (window as any).app;
                return { imageRatio, isExportingImage };
            });
        await expect
            .poll(state)
            .toEqual({ imageRatio: 1, isExportingImage: false });

        await page.mouse.move(...(await imageCenter(page)));
        await page.getByTestId('export-image-view-button').click();
        const pending = page.waitForEvent('download');
        await menu.getByRole('button', { name: format, exact: true }).click();
        const path = testInfo.outputPath(`retry.${format.toLowerCase()}`);
        await (await pending).saveAs(path);
        expect((await readFile(path)).length).toBeGreaterThan(1000);
        await expect(menu).toHaveCount(0);
    });
}

// An export waits for the canvas to be still, which it never is while an
// animation plays, so the export is refused until the animation stops.
test('an image cannot be exported while an animation plays', async ({
    page,
    carta,
}, testInfo) => {
    await carta.loadImage('cube.fits');
    // The Animator is a hidden tab in this layout, so play from its store.
    const isPlaying = () =>
        page.evaluate(
            () => (window as any).app.animatorStore.isAnimationActive,
        );
    await page.evaluate(() => {
        (window as any).app.animatorStore.startAnimation();
    });
    await expect.poll(isPlaying).toBe(true);
    try {
        await carta.openMenu('File');
        const exportItem = page
            .locator('.bp6-menu-item')
            .filter({ hasText: 'Export Image' })
            .first();
        await expect(exportItem).toHaveClass(/bp6-disabled/);
        await exportItem.hover();
        await page.waitForTimeout(500);
        await expect(
            page.getByRole('button', { name: 'PNG', exact: true }),
        ).toHaveCount(0);
        await page
            .locator('.root-menu')
            .getByText('File', { exact: true })
            .click();
        // A script gets an error, and the user a message.
        const error = await page.evaluate(() =>
            (window as any).app.exportImage(1).then(
                () => '',
                (error: Error) => error.message,
            ),
        );
        expect(error).toBe('Stop the animation to export the image.');
        await expect(
            page.locator('.bp6-toast').filter({
                hasText:
                    'Failed to export the image as PNG: Stop the animation to export the image.',
            }),
        ).toBeVisible();
        expect(
            await page.evaluate(() => (window as any).app.isExportingImage),
        ).toBe(false);
    } finally {
        await page.evaluate(() =>
            (window as any).app.animatorStore.stopAnimation(),
        );
    }
    await expect.poll(isPlaying).toBe(false);
    await exportVia(page, 'PNG', testInfo.outputPath('after-animation.png'));
});
