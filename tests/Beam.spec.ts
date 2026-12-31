import { readFileSync } from 'node:fs';

import { expect, test, type Page } from '../fixtures';
import { fixtureBrowserPath, PlaywrightDevPage } from '../utilities';

/**
 * The direction of the beam on the screen, in degrees from the right, counterclockwise. The source in the images has the shape of the beam
 * (test_data/create-beam.mjs).
 */
const DIRECTIONS = { plain: 120, turned: 60, flipped: 60 };
type Name = keyof typeof DIRECTIONS;

async function open(page: Page, names: Name[]) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await page.evaluate(
        async ([folder, files]) => {
            const { app } = window as any;
            app.fileBrowserStore.hideFileBrowser();
            for (const file of files)
                await app.appendFile(folder, file, '', false, true, true);
            app.imageViewConfigStore.setMultiPanelEnabled(false);
            app.frames
                .slice(1)
                .forEach((frame: any) =>
                    app.setSpatialMatchingEnabled(frame, true),
                );
            app.updateActiveImageByFrame(app.frames[0]);
            app.frames[0].setZoom(8);
        },
        [fixtureBrowserPath, names.map((name) => `beam-${name}.fits`)] as const,
    );
}

const show = (page: Page, index: number) =>
    page.evaluate((index) => {
        const { app } = window as any;
        app.updateActiveImageByFrame(app.frames[index]);
    }, index);

/** The direction in which the pixels of the first canvas that matches are spread most, and how long they are for their width */
const drawnDirection = (page: Page, selector: string) =>
    page.evaluate((selector) => {
        const canvas = document.querySelector<HTMLCanvasElement>(selector);
        if (!canvas?.width) return undefined;
        const { width, height } = canvas;
        const { data } = canvas
            .getContext('2d')!
            .getImageData(0, 0, width, height);
        const drawn: [number, number][] = [];
        for (let i = 0; i < width * height; i++)
            if (data[4 * i + 3] > 128)
                drawn.push([i % width, -Math.floor(i / width)]);
        if (!drawn.length) return undefined;
        const mean = (valueOf: (point: [number, number]) => number) =>
            drawn.reduce((sum, point) => sum + valueOf(point), 0) /
            drawn.length;
        const [cx, cy] = [mean(([x]) => x), mean(([, y]) => y)];
        const xx = mean(([x]) => (x - cx) ** 2);
        const yy = mean(([, y]) => (y - cy) ** 2);
        const xy = mean(([x, y]) => (x - cx) * (y - cy));
        const angle = (Math.atan2(2 * xy, xx - yy) * 90) / Math.PI;
        return Math.round((angle + 180) % 180);
    }, selector);

const expectBeam = (
    page: Page,
    direction: number,
    selector = '.beam-profile-stage canvas',
) =>
    expect
        .poll(
            async () => {
                const drawn = await drawnDirection(page, selector);
                return drawn === undefined
                    ? drawn
                    : Math.abs(drawn - direction);
            },
            { timeout: 10_000 },
        )
        .toBeLessThanOrEqual(2);

for (const name of Object.keys(DIRECTIONS) as Name[])
    test(`The beam has the direction of the source in the ${name} image, in the channel map and in an SVG too`, async ({
        page,
    }) => {
        await open(page, [name]);
        await expectBeam(page, DIRECTIONS[name]);

        const download = page.waitForEvent('download');
        await page.evaluate(() => (window as any).app.exportSvgImage(1));
        const svg = readFileSync((await (await download).path())!, 'utf8');
        await page.evaluate(async (svg) => {
            // Only the beam of the picture, on a canvas of its own
            const root = new DOMParser().parseFromString(svg, 'image/svg+xml')
                .documentElement as unknown as SVGSVGElement;
            document.body.append(root);
            root.querySelectorAll('image, text').forEach((e) => e.remove());
            const beams = root.querySelector('[id*="-beams-"]')!;
            root.querySelectorAll('path, rect, line, ellipse, circle').forEach(
                (e) => beams.contains(e) || e.closest('clipPath') || e.remove(),
            );
            const picture = new Image();
            picture.src = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`;
            await picture.decode();
            root.remove();
            const canvas = document.createElement('canvas');
            [canvas.width, canvas.height] = [picture.width, picture.height];
            canvas.getContext('2d')!.drawImage(picture, 0, 0);
            canvas.id = 'beam-of-svg';
            document.body.append(canvas);
        }, svg);
        await expectBeam(page, DIRECTIONS[name], '#beam-of-svg');

        await page.evaluate(() => {
            const { channelMapStore: map } = (window as any).app;
            map.setNumColumns(2);
            map.setNumRows(1);
            map.setChannelMapEnabled(true);
        });
        await expect(page.locator('.channel-map-label-span')).toHaveCount(2);
        await expectBeam(page, DIRECTIONS[name]);
    });

test('The beam turns with a matched image, and that of contours has the direction of the contours', async ({
    page,
}) => {
    await open(page, ['plain', 'turned', 'flipped']);
    await expectBeam(page, 120);
    await show(page, 1);
    // The turned image is turned back to match the first one.
    await expectBeam(page, 120);
    // The pixels of an image are not flipped.
    await show(page, 2);
    await expectBeam(page, 60);

    await page.evaluate(() => {
        const { app } = window as any;
        const [plain, turned, flipped] = app.frames;
        plain.overlayBeamSettings.setVisible(false);
        for (const frame of [turned, flipped]) {
            frame.contourConfig.setEnabled(true);
            frame.applyContours();
        }
        app.updateActiveImageByFrame(plain);
    });
    // Both beams at once: other directions would make them look wider and change the result.
    await expectBeam(page, 120);
});

test('An image that is opened while image coordinates are shown has the beam at its size', async ({
    page,
}) => {
    await open(page, ['plain']);
    await page.getByTestId('viewer-div').hover();
    await page.getByTestId('overlay-coordinate-button').click();
    await page.getByRole('menuitem', { name: 'IMG', exact: true }).click();
    await page.evaluate(async (folder) => {
        const { app } = window as any;
        await app.appendFile(folder, 'beam-turned.fits', '', false, true, true);
        app.updateActiveImageByFrame(app.frames[1]);
        app.frames[1].setZoom(8);
    }, fixtureBrowserPath);
    // The pixels have 1 arcsec, and the beam has 12 x 5 arcsec.
    await expect
        .poll(() =>
            page.evaluate(() => {
                const { beamProperties } = (window as any).app.activeFrame;
                return beamProperties && [beamProperties.x, beamProperties.y];
            }),
        )
        .toEqual([expect.closeTo(12, 3), expect.closeTo(5, 3)]);
    await expectBeam(page, DIRECTIONS.turned);
});
