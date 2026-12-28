import { readFile } from 'node:fs/promises';
import { test, expect, type Page } from '../fixtures';
import { PlaywrightDevPage } from '../utilities';

// The defect only shows on a GPU canvas: software rendering, the default of
// headless Chromium, keeps the ticks inside the border even without the fix.
test.use({
    channel: 'chromium',
    launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist'] },
});

test.setTimeout(90_000);

const isSoftwareRendered = (page: Page) =>
    page.evaluate(() => {
        const gl = document.createElement('canvas').getContext('webgl');
        const info = gl?.getExtension('WEBGL_debug_renderer_info');
        const renderer = info
            ? String(gl!.getParameter(info.UNMASKED_RENDERER_WEBGL))
            : '';
        return !renderer || /swiftshader|llvmpipe|software/i.test(renderer);
    });

/** Counts the red tick pixels inside the border, and outside each side of it. */
async function countTickPixels(page: Page, source: string, ratio: number) {
    return page.evaluate(
        async ({ source, ratio }) => {
            const store = (window as any).app.activeFrame.overlayStore;
            const image = new Image();
            image.src = source;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = image.width;
            canvas.height = image.height;
            const context = canvas.getContext('2d')!;
            context.drawImage(image, 0, 0);
            const { data, width, height } = context.getImageData(
                0,
                0,
                image.width,
                image.height,
            );
            const { left, right, top, bottom } = store.padding;
            // The border line lies on the padding edge, up to a pixel off it.
            const box = {
                left: left * ratio - 1,
                right: width - right * ratio + 1,
                top: top * ratio - 1,
                bottom: height - bottom * ratio + 1,
            };
            const count = { inside: 0, left: 0, right: 0, top: 0, bottom: 0 };
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    const i = (y * width + x) * 4;
                    const [r, g, b, a] = data.subarray(i, i + 4);
                    if (a === 0 || r - g < 25 || r - b < 25) continue;
                    if (x < box.left) count.left++;
                    else if (x > box.right) count.right++;
                    else if (y < box.top) count.top++;
                    else if (y > box.bottom) count.bottom++;
                    else count.inside++;
                }
            }
            return count;
        },
        { source, ratio },
    );
}

test('Coordinate ticks stay inside the border on screen and in an exported PNG', async ({
    page,
}, testInfo) => {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.setTestPreferences();
    test.skip(await isSoftwareRendered(page), 'Needs a GPU canvas');
    await carta.loadImage('cube.fits');

    // Red ticks on a gray image: the only red pixels are ticks.
    await page.evaluate(() => {
        const app = (window as any).app;
        const { ticks, colorbar } = app.overlaySettings;
        app.activeFrame.renderConfig.setColorMap('gray');
        colorbar.setVisible(false);
        ticks.setCustomColor(true);
        ticks.setColor('auto-red');
    });

    const outside = { left: 0, right: 0, top: 0, bottom: 0 };
    const overlay = page.locator('#overlay-canvas').first();
    const readOverlay = async () =>
        countTickPixels(
            page,
            await overlay.evaluate((canvas: HTMLCanvasElement) =>
                canvas.toDataURL(),
            ),
            1,
        );
    await expect
        .poll(async () => (await readOverlay()).inside)
        .toBeGreaterThan(50);
    expect.soft(await readOverlay()).toMatchObject(outside);

    await page.getByTestId('viewer-div').hover();
    for (const [label, ratio] of [
        ['Normal (100%)', 1],
        ['High (200%)', 2],
    ] as const) {
        await page.getByTestId('export-image-view-button').click();
        const pending = page.waitForEvent('download');
        await page.getByRole('menuitem', { name: label }).click();
        const target = testInfo.outputPath(`ticks-${ratio}.png`);
        await (await pending).saveAs(target);
        const png = (await readFile(target)).toString('base64');
        const count = await countTickPixels(
            page,
            `data:image/png;base64,${png}`,
            ratio,
        );
        expect(count.inside, label).toBeGreaterThan(50);
        expect.soft(count, label).toMatchObject(outside);
    }
});
