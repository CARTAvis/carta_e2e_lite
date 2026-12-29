import { expect, test, type Locator, type Page } from '../fixtures';
import {
    activate,
    fixtureBrowserPath,
    getFrames,
    LayoutName,
    PlaywrightDevPage,
    pixel,
    renderedPixelRgb,
} from '../utilities';

// Fixtures
// - cube.fits (test_data/create.mjs): 16x16x5 SIN cube, CRPIX 8 (pixel 7 in
//   CARTA's 0-based coordinates), CRVAL (180, -30) deg, CDELT -/+0.001 deg.
//   Channel z pixel (x, y) = s_z * (1 + y / 16), s = [1, 2, 4, 8, 16], except
//   column x = 2 where s = [-2, -1, 0, 1, 2]; pixel (1, 1) is NaN.
// - matching-cube.fits: cube.fits x2, shifted +0.002 deg in RA and +2 km/s.
// - multi-hdu.fits HDU 1 (RAMP): 16x16, pixel (x, y) = 10 + x + 16 y.
// - blend-*.fits (create-blending.mjs): 0/1 masks, red x < 8, green y < 8,
//   blue 4 <= x < 12.
// - view-beam.fits, view-beams.fits (create-viewer.mjs): beam cubes, below.

test.setTimeout(120_000);

const cubeValue = (x: number, y: number, z = 0) =>
    (x === 2 ? [-2, -1, 0, 1, 2] : [1, 2, 4, 8, 16])[z] * (1 + y / 16);
const rampValue = (x: number, y: number) => 10 + x + 16 * y;

// The image-ratio popup fades out after the viewer is resized.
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

function settingsField(panel: Locator, label: string) {
    return panel.locator('.bp6-form-group').filter({
        has: panel
            .page()
            .locator('.bp6-label')
            .filter({ hasText: new RegExp(`^${label}`) }),
    });
}

async function closeFileBrowser(page: Page) {
    await page.getByTestId('file-browser-dialog-header-close-button').click();
    await expect(page.getByTestId('file-browser-dialog')).toBeHidden();
}

// ---------------------------------------------------------------------------
// Offset coordinates: an independent SIN deprojection of cube.fits and the
// AST SkyOffset conventions (Origin: longitude east, latitude north of the
// offset center; Pole: colatitude is the angular distance from the center
// and longitude is minus the position angle east of north).
// ---------------------------------------------------------------------------
const deg = Math.PI / 180;
const arcsec = deg / 3600;
type Vec = [number, number, number];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function basis(ra: number, dec: number) {
    const r0: Vec = [
        Math.cos(dec) * Math.cos(ra),
        Math.cos(dec) * Math.sin(ra),
        Math.sin(dec),
    ];
    const east: Vec = [-Math.sin(ra), Math.cos(ra), 0];
    const north: Vec = [
        -Math.sin(dec) * Math.cos(ra),
        -Math.sin(dec) * Math.sin(ra),
        Math.cos(dec),
    ];
    return { r0, east, north };
}
// Unit sky vector of cube.fits pixel (x, y) (0-based) through SIN.
function sky(x: number, y: number): Vec {
    const { r0, east, north } = basis(180 * deg, -30 * deg);
    const xi = -0.001 * deg * (x - 7); // positive toward east
    const eta = 0.001 * deg * (y - 7);
    const z = Math.sqrt(1 - xi * xi - eta * eta);
    return [0, 1, 2].map(
        (i) => z * r0[i] + xi * east[i] + eta * north[i],
    ) as Vec;
}
function localFrame(center: { x: number; y: number }) {
    const c = sky(center.x, center.y);
    const dec = Math.asin(c[2]);
    const ra = Math.atan2(c[1], c[0]);
    return basis(ra, dec);
}
function originOffset(center: { x: number; y: number }, x: number, y: number) {
    const { r0, east, north } = localFrame(center);
    const p = sky(x, y);
    return {
        lon: Math.atan2(dot(p, east), dot(p, r0)) / arcsec,
        lat: Math.asin(dot(p, north)) / arcsec,
    };
}
function poleOffset(center: { x: number; y: number }, x: number, y: number) {
    const { r0, east, north } = localFrame(center);
    const p = sky(x, y);
    const pa = Math.atan2(dot(p, east), dot(p, north)) / deg;
    return {
        lon: ((-pa % 360) + 360) % 360,
        colat: Math.acos(Math.min(1, dot(p, r0))) / arcsec,
    };
}

async function offsetState(page: Page, points: Array<[number, number]>) {
    return page.evaluate((points) => {
        const app = (window as any).app;
        const frame = app.activeFrame;
        const utils = (window as any).utils;
        const style: string = app.overlaySettings.global.styleString(frame);
        return {
            isOffset: frame.isOffsetCoord,
            skyRefIs: frame.skyRefIs,
            center: frame.offsetCenter,
            grid: app.overlaySettings.grid.isVisible,
            labels: [...style.matchAll(/Label\(\d\)="([^"]*)"/g)].map(
                (m) => m[1],
            ),
            points: points.map(([x, y]) =>
                utils.getUnformattedWCSPoint(frame.wcsInfoOffset, { x, y }),
            ),
        };
    }, points);
}

// ---------------------------------------------------------------------------
// Popout helpers. The popout is a FlexLayout window (popout.html) sharing the
// main window's AppStore through window.opener.
// ---------------------------------------------------------------------------
async function popupPixelRgb(main: Page, popup: Page, x: number, y: number) {
    const offset = await main.evaluate(
        ({ x, y }) => {
            const app = (window as any).app;
            const frame = app.activeFrame.spatialReference ?? app.activeFrame;
            const view = frame.requiredFrameView;
            const ratio = devicePixelRatio * app.imageRatio;
            return {
                x: (x - view.xMin) * frame.effectiveZoomLevel.x * ratio,
                y: (y - view.yMin) * frame.effectiveZoomLevel.y * ratio,
            };
        },
        { x, y },
    );
    return popup
        .locator('#raster-canvas')
        .first()
        .evaluate(
            (canvas: HTMLCanvasElement, o) =>
                Array.from(
                    canvas
                        .getContext('2d')!
                        .getImageData(
                            Math.floor(o.x),
                            Math.floor(canvas.height - o.y),
                            1,
                            1,
                        ).data,
                ).slice(0, 3),
            offset,
        );
}

// Screen position of image pixel (x, y) in a viewer of `target`.
async function screenPoint(
    main: Page,
    target: Page,
    x: number,
    y: number,
): Promise<{ x: number; y: number }> {
    const box = await target
        .getByTestId('viewer-div')
        .locator('.region-stage > .konvajs-content > canvas')
        .first()
        .boundingBox();
    expect(box).not.toBeNull();
    const view = await main.evaluate(
        () => (window as any).app.activeFrame.requiredFrameView,
    );
    return {
        x: box!.x + ((x - view.xMin) / (view.xMax - view.xMin)) * box!.width,
        y: box!.y + ((view.yMax - y) / (view.yMax - view.yMin)) * box!.height,
    };
}

// Drag with the mouse in the window that shows the viewer, between two pixels.
async function drag(
    main: Page,
    target: Page,
    start: [number, number],
    end: [number, number],
) {
    const from = await screenPoint(main, target, ...start);
    const to = await screenPoint(main, target, ...end);
    await target.mouse.move(from.x, from.y);
    await target.mouse.down();
    await target.mouse.move(to.x, to.y, { steps: 8 });
    await target.mouse.up();
}

async function popOutViewer(page: Page): Promise<Page> {
    const popupPromise = page.waitForEvent('popup');
    await page.getByTestId('image-view-header-popout-button').click();
    const popup = await popupPromise;
    await popup.setViewportSize({ width: 1000, height: 800 });
    await expect(popup.getByTestId('viewer-div')).toBeVisible();
    await expect(page.getByTestId('viewer-div')).toHaveCount(0);
    return popup;
}

// Load cube.fits in gray with clip [-4, 4], and pop out the viewer.
async function popOutGrayCube(page: Page): Promise<Page> {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    await page.evaluate(() => {
        const { renderConfig } = (window as any).app.activeFrame;
        renderConfig.setColorMap('gray');
        renderConfig.setCustomScale(-4, 4);
    });
    return popOutViewer(page);
}

// Check pixels that popOutGrayCube draws: gray level 255 (v + 4) / 8.
async function expectGrayCube(
    main: Page,
    popup: Page,
    pixels: [number, number][] = [
        [8, 8],
        [2, 15],
        [12, 0],
    ],
) {
    for (const [x, y] of pixels)
        await expect
            .poll(async () => {
                const rgb = await popupPixelRgb(main, popup, x, y);
                const level = (255 * (cubeValue(x, y) + 4)) / 8;
                return Math.max(...rgb.map((v) => Math.abs(v - level)));
            })
            .toBeLessThanOrEqual(2);
}

// Statistics of cube.fits channel z over pixels 4..11 in x and y.
function boxStats(z: number) {
    const values: number[] = [];
    for (let y = 4; y <= 11; y++)
        for (let x = 4; x <= 11; x++) values.push(cubeValue(x, y, z));
    const sum = values.reduce((a, b) => a + b, 0);
    return {
        count: values.length,
        sum,
        mean: sum / values.length,
        min: Math.min(...values),
        max: Math.max(...values),
    };
}
const sci = (value: number) =>
    value.toExponential(12).replace(/e([+-])(\d)$/, 'e$1$2');

// ---------------------------------------------------------------------------
// Channel-map beams.
// ---------------------------------------------------------------------------
const channelMap = (page: Page) =>
    page.locator('.channel-map-control-containers');
async function toggleChannelMap(page: Page, label: string) {
    await channelMap(page)
        .locator('.bp6-form-group')
        .filter({ hasText: label })
        .locator('.bp6-control-indicator')
        .first()
        .click();
}

// Bounding boxes (CSS px) of the drawn pixels in each beam overlay stage.
async function beamBoxes(page: Page) {
    return page
        .getByTestId('viewer-div')
        .locator('.beam-profile-stage')
        .evaluateAll((stages) =>
            stages.map((stage) => {
                const canvas = stage.querySelector(
                    'canvas',
                ) as HTMLCanvasElement;
                const ratio =
                    canvas.width / canvas.getBoundingClientRect().width;
                const { data, width, height } = canvas
                    .getContext('2d')!
                    .getImageData(0, 0, canvas.width, canvas.height);
                let minX = width,
                    minY = height,
                    maxX = -1,
                    maxY = -1;
                for (let y = 0; y < height; y++)
                    for (let x = 0; x < width; x++)
                        if (data[4 * (y * width + x) + 3] > 0) {
                            minX = Math.min(minX, x);
                            maxX = Math.max(maxX, x);
                            minY = Math.min(minY, y);
                            maxY = Math.max(maxY, y);
                        }
                const rect = stage.getBoundingClientRect();
                return {
                    left: rect.left,
                    top: rect.top,
                    w: maxX < 0 ? 0 : (maxX - minX + 1) / ratio,
                    h: maxY < 0 ? 0 : (maxY - minY + 1) / ratio,
                };
            }),
        );
}

// CSS px per image pixel in each viewer panel, from the frame's view geometry.
async function cssPerImagePixel(page: Page) {
    return page.evaluate(() => {
        const frame = (window as any).app.activeFrame;
        const view = frame.requiredFrameView;
        return frame.renderWidth / (view.xMax - view.xMin);
    });
}

// Ellipse bounding box for semi-axes a, b (image px) and CARTA's beam angle
// theta = 90 - BPA (degrees), scaled to CSS px.
function beamBox(major: number, minor: number, pa: number, scale: number) {
    const a = major / 2;
    const b = minor / 2;
    const t = (90 - pa) * deg;
    return {
        w: 2 * scale * Math.hypot(a * Math.cos(t), b * Math.sin(t)),
        h: 2 * scale * Math.hypot(a * Math.sin(t), b * Math.cos(t)),
    };
}

// ---------------------------------------------------------------------------
// Workspaces. They live in the shared backend database, so every test uses a
// unique name and deletes it in `finally`.
// ---------------------------------------------------------------------------
const workspaceName = (tag: string) =>
    `e2e-view-${tag}-${test.info().workerIndex}-${Date.now()}`;
const workspaceDialog = (page: Page, mode: 'Save' | 'Open') =>
    page.getByRole('dialog', { name: `${mode} Workspace`, exact: true });

async function saveWorkspace(carta: PlaywrightDevPage, name: string) {
    const page = carta.page;
    await carta.selectMenuItem('File', 'Save Workspace');
    const dialog = workspaceDialog(page, 'Save');
    await expect(dialog).toBeVisible();
    await dialog.getByPlaceholder('Enter workspace name').fill(name);
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(
        page.getByText('Workspace saved', { exact: true }),
    ).toBeVisible();
}

async function openWorkspace(carta: PlaywrightDevPage, name: string) {
    const page = carta.page;
    await carta.selectMenuItem('File', 'Open Workspace');
    const dialog = workspaceDialog(page, 'Open');
    await expect(dialog).toBeVisible();
    const open = dialog.getByRole('button', { name: 'Open', exact: true });
    const input = dialog.getByPlaceholder('Enter workspace name');
    // A name that is not in the list cannot be opened.
    await input.fill(`${name}-missing`);
    await expect(open).toHaveClass(/bp6-disabled/);
    await input.fill(name);
    await expect(open).not.toHaveClass(/bp6-disabled/);
    await open.click();
    await expect(dialog).toBeHidden();
    await expect
        .poll(() => page.evaluate(() => (window as any).app.isLoadingWorkspace))
        .toBe(false);
}

async function deleteWorkspace(page: Page, name: string) {
    await page
        .evaluate(
            (name) => (window as any).app?.apiService?.clearWorkspace(name),
            name,
        )
        .catch(() => undefined);
}

async function workspaceNames(page: Page): Promise<string[]> {
    return page.evaluate(async () =>
        ((await (window as any).app.apiService.getWorkspaceList()) ?? []).map(
            (w: any) => w.name,
        ),
    );
}

async function regionSnapshot(page: Page, filename: string) {
    return page.evaluate((filename) => {
        const frame = (window as any).app.frames.find(
            (f: any) => f.filename === filename,
        );
        return {
            selected: frame.regionSet.focusedRegion?.name ?? null,
            regions: frame.regionSet.regions
                .filter((r: any) => r.regionId !== 0)
                .map((r: any) => ({
                    type: r.regionType,
                    name: r.name,
                    color: r.color,
                    lineWidth: r.lineWidth,
                    rotation: r.rotation,
                    locked: r.isLocked,
                    points: r.controlPoints.map((p: any) => [p.x, p.y]),
                })),
        };
    }, filename);
}

// Blend helpers (see ColorBlending.spec.ts).
const blendFiles = ['blend-red.fits', 'blend-green.fits', 'blend-blue.fits'];
async function loadBlend(page: Page, names: string[], button: string) {
    const dialog = page.getByTestId('file-browser-dialog');
    await dialog.locator('.edit-path-button').click();
    const directory = dialog.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(fixtureBrowserPath);
    await directory.press('Enter');
    const filter = dialog.getByPlaceholder(
        'Filter by filename with fuzzy search',
    );
    await filter.fill('blend-');
    await filter.press('Enter');
    for (const [index, name] of names.entries())
        await dialog
            .locator('.filename-cell .cell-text')
            .getByText(name, { exact: true })
            .click(index ? { modifiers: ['ControlOrMeta'] } : {});
    await dialog.getByRole('button', { name: button, exact: true }).click();
    await expect(dialog).toBeHidden();
}
async function blendState(page: Page) {
    return page.evaluate(() => {
        const image = (window as any).app.activeImage;
        const store = image?.store;
        return {
            isBlending: image?.type === 1,
            base: store?.baseFrame?.filename,
            layers: store?.selectedFrames?.map((f: any) => f.filename) ?? [],
            alpha: store?.alpha ? Array.from(store.alpha) : [],
            colormaps: store?.frames?.map((f: any) => f.renderConfig.colorMap),
        };
    });
}
const blendConfig = (page: Page) => page.locator('.color-blending-config');

test.describe('Offset Coordinate Grids', () => {
    test('Orthogonal and polar offset grids label offsets from the chosen center', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        const viewer = page.getByTestId('viewer-div');
        await expect(viewer.locator('#raster-canvas').first()).toBeVisible();
        await viewer.hover();
        await page.getByTestId('grid-button').click();

        await viewer.hover();
        await page.getByTestId('overlay-coordinate-button').click();
        const offset = page.getByRole('checkbox', {
            name: 'Offset',
            exact: true,
        });
        await offset.check({ force: true });
        const origin = page.getByRole('button', {
            name: 'Origin',
            exact: true,
        });
        const pole = page.getByRole('button', { name: 'Pole', exact: true });
        await expect(origin).toHaveClass(/bp6-active/);
        await expect(pole).not.toHaveClass(/bp6-active/);

        // Origin: the offset center defaults to the view center (7.5, 7.5).
        const center = { x: 7.5, y: 7.5 };
        const samples: Array<[number, number]> = [
            [7.5, 7.5],
            [11.5, 7.5],
            [7.5, 3.5],
            [0, 15],
            [13, 2],
        ];
        await expect
            .poll(() => offsetState(page, []))
            .toMatchObject({
                isOffset: true,
                skyRefIs: 0,
                center,
                grid: true,
                labels: ['Offset coordinate', 'Offset coordinate'],
            });
        const originState = await offsetState(page, samples);
        samples.forEach(([x, y], i) => {
            const expected = originOffset(center, x, y);
            // AST normalizes longitudes to [-pi, pi) here; 1e-3 arcsec covers
            // float rounding of the 1.8e-5 rad offsets.
            expect(originState.points[i].x / arcsec).toBeCloseTo(
                expected.lon,
                3,
            );
            expect(originState.points[i].y / arcsec).toBeCloseTo(
                expected.lat,
                3,
            );
        });
        // A 4 px step is 14.4 arcsec, west for +x and south for -y.
        expect(originOffset(center, 11.5, 7.5).lon).toBeCloseTo(-14.4, 3);
        expect(originOffset(center, 7.5, 3.5).lat).toBeCloseTo(-14.4, 3);
        await page.keyboard.press('Escape');
        await settleViewer(page);
        await expect(viewer).toHaveScreenshot('offset-origin-grid.png');

        // Move the offset center to (4, 12) in the settings panel; invalid
        // input is rejected.
        await page.getByTestId('image-view-header-settings-button').click();
        const settings = page.locator('.image-view-settings');
        await settings
            .getByRole('tab', { name: 'Pan and Zoom', exact: true })
            .click();
        const pan = page.locator('.panel-pan-and-zoom');
        await pan
            .getByRole('radiogroup')
            .getByText('Image', { exact: true })
            .click();
        const centerX = settingsField(pan, 'Offset center \\(X\\)').getByRole(
            'spinbutton',
        );
        const centerY = settingsField(pan, 'Offset center \\(Y\\)').getByRole(
            'spinbutton',
        );
        await centerX.fill('4');
        await centerX.press('Enter');
        await centerY.fill('12');
        await centerY.press('Enter');
        const moved = { x: 4, y: 12 };
        await expect
            .poll(() => offsetState(page, []))
            .toMatchObject({ center: moved });
        for (const invalid of ['', 'abc']) {
            await centerX.fill(invalid);
            await centerX.press('Enter');
            await expect
                .poll(() => offsetState(page, []))
                .toMatchObject({ center: moved });
        }
        await expect(centerX).toHaveValue('4');
        await carta.closeWidget('image-view-floating-settings');

        // Pole: the center becomes the pole of a polar grid.
        await viewer.hover();
        await page.getByTestId('overlay-coordinate-button').click();
        await pole.click();
        await expect(pole).toHaveClass(/bp6-active/);
        await expect(
            page.getByRole('button', {
                name: 'Set pole to current view center',
                exact: true,
            }),
        ).toBeEnabled();
        await expect
            .poll(() => offsetState(page, []))
            .toMatchObject({
                skyRefIs: 1,
                center: moved,
                labels: ['Offset longitude', 'Offset colatitude'],
            });
        const poleSamples: Array<[number, number]> = [
            [8, 12],
            [4, 8],
            [0, 12],
            [4, 15],
            [12, 2],
        ];
        const poleState = await offsetState(page, poleSamples);
        poleSamples.forEach(([x, y], i) => {
            const expected = poleOffset(moved, x, y);
            const lon = (((poleState.points[i].x / deg) % 360) + 360) % 360;
            expect(lon).toBeCloseTo(expected.lon, 3);
            expect(poleState.points[i].y / arcsec).toBeCloseTo(
                expected.colat,
                3,
            );
        });
        // Due east, south, west and north of the pole lie at -90, 180, 90, 0.
        expect(poleOffset(moved, 0, 12).lon).toBeCloseTo(270, 1);
        expect(poleOffset(moved, 4, 8).lon).toBeCloseTo(180, 1);
        expect(poleOffset(moved, 8, 12).lon).toBeCloseTo(90, 1);
        expect(poleOffset(moved, 4, 15).lon).toBeCloseTo(0, 1);
        await page.keyboard.press('Escape');
        await settleViewer(page);
        await expect(viewer).toHaveScreenshot('offset-pole-grid.png');

        // Back to Origin keeps the center; switching it off restores the
        // absolute labels.
        await viewer.hover();
        await page.getByTestId('overlay-coordinate-button').click();
        await origin.click();
        await expect
            .poll(() => offsetState(page, []))
            .toMatchObject({ skyRefIs: 0, center: moved });
        const atCenter = (await offsetState(page, [[4, 12]])).points[0];
        expect(atCenter.x / arcsec).toBeCloseTo(0, 6);
        expect(atCenter.y / arcsec).toBeCloseTo(0, 6);
        await offset.uncheck({ force: true });
        await expect
            .poll(() => offsetState(page, []))
            .toMatchObject({ isOffset: false });
        await expect(origin).toBeHidden();
        await page.keyboard.press('Escape');
    });
});

test.describe('Popout Viewer', () => {
    test('Popped-out viewer renders, draws a region for statistics and profiles, and follows the animator', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        // Gray, linear, clip [-4, 4] for both channels used below, so every
        // gray level is 255 (v + 4) / 8.
        const render = page.getByTestId('render-config-0-content');
        await render.getByTestId('colormap-dropdown').click();
        await page.getByRole('menuitem', { name: 'gray', exact: true }).click();
        for (const [id, value] of [
            ['clip-min-input', '-4'],
            ['clip-max-input', '4'],
        ]) {
            const input = render.getByTestId(id);
            await input.fill(value);
            await input.press('Enter');
        }
        const clip = { min: -4, max: 4 };
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const r = (window as any).app.activeFrame.renderConfig;
                    return [r.colorMap, r.scaleMinVal, r.scaleMaxVal];
                }),
            )
            .toEqual(['gray', clip.min, clip.max]);

        const popupPromise = page.waitForEvent('popup');
        await page.getByTestId('image-view-header-popout-button').click();
        const popup = await popupPromise;
        await popup.setViewportSize({ width: 1000, height: 800 });
        const popupViewer = popup.getByTestId('viewer-div');
        await expect(popupViewer).toBeVisible();
        // The main window no longer hosts a viewer.
        await expect(page.getByTestId('viewer-div')).toHaveCount(0);
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.layoutStore.hasPopoutWidget,
                ),
            )
            .toBe(true);
        for (const [x, y] of [
            [8, 8],
            [2, 15],
            [12, 0],
        ])
            await expect
                .poll(async () => {
                    const rgb = await popupPixelRgb(page, popup, x, y);
                    const level =
                        (255 * (cubeValue(x, y) - clip.min)) /
                        (clip.max - clip.min);
                    return rgb[0] === rgb[2] && Math.abs(rgb[0] - level) <= 2;
                })
                .toBe(true);

        // Draw a rectangle over pixels 4..11 in the popout window. The default
        // creation mode drags from the center to a corner.
        await page.getByTestId('rectangle-region-shortcut-button').click();
        const from = await screenPoint(page, popup, 7.5, 7.5);
        const to = await screenPoint(page, popup, 11.5, 11.5);
        await popup.mouse.move(from.x, from.y);
        await popup.mouse.down();
        await popup.mouse.move(to.x, to.y, { steps: 5 });
        await popup.mouse.up();
        // Wait until the backend gives the new region its ID.
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const regions = (window as any).app.activeFrame.regionSet
                        .regions;
                    return regions.length === 2 && regions[1].regionId > 0;
                }),
            )
            .toBe(true);
        const region = await page.evaluate(() => {
            const r = (window as any).app.activeFrame.regionSet.regions[1];
            return {
                id: r.regionId,
                type: r.regionType,
                center: r.center,
                size: r.size,
            };
        });
        expect(region.type).toBe(3); // RECTANGLE
        // Mouse positions are rounded to screen pixels (~0.03 image px here).
        expect(Math.abs(region.center.x - 7.5)).toBeLessThan(0.1);
        expect(Math.abs(region.center.y - 7.5)).toBeLessThan(0.1);
        expect(Math.abs(region.size.x - 8)).toBeLessThan(0.2);
        expect(Math.abs(region.size.y - 8)).toBeLessThan(0.2);

        // Statistics in the main window use the popout region.
        await carta.selectMenuItem('Widgets', 'Statistics Widget');
        const stats = page.getByTestId('stats-0-content');
        const table = stats.getByTestId('statistics-table');
        // The dropdown can re-render while the widget initializes; retry the
        // selection until the region's statistics are shown.
        const regionSelect = stats.getByTestId('region-dropdown');
        await expect(async () => {
            await regionSelect.selectOption({ label: `Region ${region.id}` });
            await expect(
                table
                    .locator('tbody tr')
                    .filter({ hasText: /^NumPixels/ })
                    .locator('td')
                    .nth(1),
            ).toHaveText('6.400000000000e+1 pixel(s)', { timeout: 1000 });
        }).toPass();
        const value = (name: string) =>
            table
                .locator('tbody tr')
                .filter({ hasText: new RegExp(`^${name}`) })
                .locator('td')
                .nth(1);
        const expected0 = boxStats(0);
        await expect(value('NumPixels')).toHaveText(
            `${sci(expected0.count)} pixel(s)`,
        );
        await expect(value('Sum')).toHaveText(`${sci(expected0.sum)} K`);
        await expect(value('Mean')).toHaveText(`${sci(expected0.mean)} K`);
        await expect(value('Min')).toHaveText(`${sci(expected0.min)} K`);
        await expect(value('Max')).toHaveText(`${sci(expected0.max)} K`);
        await carta.closeWidget('stats');

        // The spectral profile of the region is the mean per channel.
        await page.locator('#SpectralProfilerButton').click();
        await page
            .getByTestId('spectral-profiler-0-content')
            .getByTestId('spectral-profiler-region-dropdown')
            .click();
        await page
            .getByTestId(
                `spectral-profiler-region-dropdown-region-${region.id}`,
            )
            .click();
        await page.keyboard.press('Escape');
        const profile = () =>
            page.evaluate((id) => {
                const app = (window as any).app;
                const data = app.spectralProfiles
                    .get(app.activeFrame.frameInfo.fileId)
                    ?.get(id);
                for (const series of data?.profiles?.values() ?? [])
                    for (const curve of (series as any).values())
                        if (curve.values?.length === 5)
                            return Array.from(curve.values as number[]);
                return [];
            }, region.id);
        await expect.poll(profile).toHaveLength(5);
        (await profile()).forEach((v, z) =>
            expect(v).toBeCloseTo(boxStats(z).mean, 6),
        );
        await carta.closeWidget('spectral-profiler');

        // The rectangle is drawn in the popout's region layer.
        await popup.mouse.move(0, 0);
        await expect
            .poll(() =>
                popupViewer
                    .locator('.region-stage canvas')
                    .first()
                    .evaluate((canvas: HTMLCanvasElement) => {
                        const { data } = canvas
                            .getContext('2d')!
                            .getImageData(0, 0, canvas.width, canvas.height);
                        let count = 0;
                        for (let i = 3; i < data.length; i += 4)
                            if (data[i] > 0) count++;
                        return count;
                    }),
            )
            .toBeGreaterThan(100);
        await settleViewer(popup);
        await expect(popupViewer).toHaveScreenshot('popout-region.png');

        // The main-window animator drives the popout raster. Channel 1 is
        // (2, 2, 2, ...) x (1 + y/16) with -1 in column 2.
        await page.getByText('Animator', { exact: true }).first().click();
        await page.getByTestId('animator-next-button').click();
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.activeFrame.channel),
            )
            .toBe(1);
        for (const [x, y] of [
            [8, 8],
            [2, 0],
        ])
            await expect
                .poll(async () => {
                    const rgb = await popupPixelRgb(page, popup, x, y);
                    const level =
                        (255 * (cubeValue(x, y, 1) - clip.min)) /
                        (clip.max - clip.min);
                    return Math.abs(rgb[0] - level) <= 2;
                })
                .toBe(true);
        // The popout cursor info bar reports the new channel's value.
        await popup.getByTestId('viewer-div').hover();
        const hover = await screenPoint(page, popup, 8, 8);
        await popup.mouse.move(hover.x, hover.y);
        // cubeValue(8, 8, 1) = 3.
        await expect(popup.getByTestId('viewer-cursor-info-bar')).toContainText(
            /Image:\s\(8,\s8\);\sValue:\s+3\.0\sK\s.*Velocity:\s1\.0000\skm\/s/,
        );

        // A workspace cannot be saved while the viewer is popped out.
        await carta.selectMenuItem('File', 'Save Workspace');
        const name = workspaceName('popout');
        try {
            const dialog = workspaceDialog(page, 'Save');
            await dialog.getByPlaceholder('Enter workspace name').fill(name);
            // The dialog says why, and the Save button and Enter do not save.
            await expect(
                dialog.getByTestId('workspace-save-blocker'),
            ).toHaveText(
                'Cannot save workspace while an image view is popped out. Please dock it first.',
            );
            await expect(
                dialog.getByRole('button', { name: 'Save', exact: true }),
            ).toHaveAttribute('aria-disabled', 'true');
            await dialog
                .getByPlaceholder('Enter workspace name')
                .press('Enter');
            await expect(dialog).toBeVisible();
            expect(await workspaceNames(page)).not.toContain(name);
            await dialog.getByRole('button', { name: 'Close' }).first().click();
            await expect(dialog).toBeHidden();
        } finally {
            await deleteWorkspace(page, name);
        }

        // Closing the popout docks the viewer back with the region.
        await popup.close({ runBeforeUnload: true });
        await expect(page.getByTestId('viewer-div')).toBeVisible();
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.layoutStore.hasPopoutWidget,
                ),
            )
            .toBe(false);
        expect(await pixel(page, 8, 8)).toBeCloseTo(cubeValue(8, 8, 1), 5);
    });

    test('Popped-out viewer keeps drawing the image while the main window is hidden', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const popup = await popOutGrayCube(page);
        await expectGrayCube(page, popup);

        // A browser gives a hidden window no animation frames. Playwright keeps
        // a minimized window visible, so stop the frames instead.
        await page.evaluate(() => {
            window.requestAnimationFrame = () => 0;
        });
        const zoom = () =>
            page.evaluate(() => (window as any).app.activeFrame.zoomLevel);
        const initialZoom = await zoom();
        const corner = await screenPoint(page, popup, 3, 3);
        await popup.mouse.move(corner.x, corner.y);
        await popup.mouse.wheel(0, -600);
        await expect.poll(zoom).toBeGreaterThan(initialZoom * 1.5);
        await expectGrayCube(page, popup, [
            [2, 3],
            [3, 3],
            [4, 5],
        ]);

        // The canvas has the shape of the resized window, so the image is not
        // stretched.
        await popup.setViewportSize({ width: 1200, height: 600 });
        await expect
            .poll(() =>
                popup
                    .locator('#raster-canvas')
                    .first()
                    .evaluate((canvas: HTMLCanvasElement) => {
                        const { width, height } =
                            canvas.getBoundingClientRect();
                        return (
                            width > 1000 &&
                            Math.abs(canvas.width - width * devicePixelRatio) <=
                                1 &&
                            Math.abs(
                                canvas.height - height * devicePixelRatio,
                            ) <= 1
                        );
                    }),
            )
            .toBe(true);
        await expectGrayCube(page, popup, [
            [2, 3],
            [3, 3],
        ]);

        await popup.close({ runBeforeUnload: true });
        await expect(page.getByTestId('viewer-div')).toBeVisible();
    });

    test('A region and the image follow a drag in the popped-out viewer', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        // The region is there before the viewer is popped out.
        await page.getByTestId('rectangle-region-shortcut-button').click();
        await drag(page, page, [5.5, 5.5], [7.5, 7.5]);
        const center = () =>
            page.evaluate(() => {
                const region = (window as any).app.activeFrame.regionSet
                    .regions[1];
                return region?.regionId > 0
                    ? [region.center.x, region.center.y]
                    : null;
            });
        await expect.poll(center).not.toBeNull();
        const [x, y] = (await center())!;

        const popup = await popOutViewer(page);
        // Drag its right edge, away from the handle that resizes it. The inside
        // of a region does not take the pointer.
        await drag(page, popup, [x + 2, y + 1], [x + 5, y + 5]);
        await expect
            .poll(async () => {
                const moved = (await center())!;
                return Math.max(
                    Math.abs(moved[0] - x - 3),
                    Math.abs(moved[1] - y - 4),
                );
            })
            .toBeLessThan(0.1);

        // Drag an empty part of the image to pan. The pan starts from the first
        // step of the drag, so it is up to one of the 8 steps shorter.
        const viewCenter = () =>
            page.evaluate(() => {
                const { x, y } = (window as any).app.activeFrame.center;
                return [x, y];
            });
        const before = await viewCenter();
        await drag(page, popup, [3, 12], [6, 10]);
        await expect
            .poll(async () => {
                const after = await viewCenter();
                return Math.max(
                    Math.abs(after[0] - before[0] + 3),
                    Math.abs(after[1] - before[1] - 2),
                );
            })
            .toBeLessThan(0.5);
        expect((await center())![0]).toBeCloseTo(x + 3, 0);

        await popup.close({ runBeforeUnload: true });
        await expect(page.getByTestId('viewer-div')).toBeVisible();
    });

    test('Popped-out viewer renders an RGB blend', async ({ page }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto(LayoutName.Default);
        await loadBlend(page, blendFiles, 'Load with RGB blending');
        await expect
            .poll(() => blendState(page))
            .toMatchObject({
                isBlending: true,
                layers: blendFiles.slice(1),
                colormaps: ['Red', 'Green', 'Blue'],
            });
        const popupPromise = page.waitForEvent('popup');
        await page.getByTestId('image-view-header-popout-button').click();
        const popup = await popupPromise;
        await popup.setViewportSize({ width: 1000, height: 800 });
        const popupViewer = popup.getByTestId('viewer-div');
        await expect(popupViewer).toBeVisible();
        await expect(
            popup.getByTestId('image-view-header-title'),
        ).toContainText('Color Blending');
        // Sum of the masks that are 1 at each pixel (red x < 8, green y < 8,
        // blue 4 <= x < 12).
        const expectedRgb = (x: number, y: number) => [
            x < 8 ? 255 : 0,
            y < 8 ? 255 : 0,
            x >= 4 && x < 12 ? 255 : 0,
        ];
        for (const [x, y] of [
            [2, 2],
            [2, 10],
            [6, 10],
            [6, 2],
            [10, 2],
            [14, 10],
        ])
            await expect
                .poll(() => popupPixelRgb(page, popup, x, y))
                .toEqual(expectedRgb(x, y));
        // Alpha set in the main window applies to the popout.
        await page
            .getByText('Render Configuration', { exact: true })
            .first()
            .click();
        const alpha = blendConfig(page).locator('.alpha-input input');
        await alpha.nth(1).fill('0');
        await alpha.nth(1).press('Enter');
        await expect
            .poll(() => popupPixelRgb(page, popup, 2, 2))
            .toEqual([255, 0, 0]);
        await expect
            .poll(() => popupPixelRgb(page, popup, 10, 2))
            .toEqual([0, 0, 255]);
        await settleViewer(popup);
        await expect(popupViewer).toHaveScreenshot('popout-blend.png');
        await popup.close({ runBeforeUnload: true });
        await expect(page.getByTestId('viewer-div')).toBeVisible();
        await expect
            .poll(() =>
                renderedPixelRgb(page, 10, 2).then((c) => c.slice(0, 3)),
            )
            .toEqual([0, 0, 255]);
    });
});

// view-beam.fits: BMAJ 6 px, BMIN 3 px, BPA 30 deg in every channel.
// view-beams.fits: channel z has BMAJ (3 + z) px, BMIN 2 px, BPA 0 deg.
const headerBeam = { major: 6, minor: 3, pa: 30 };
const planeBeams = [0, 1, 2, 3].map((z) => ({ major: 3 + z, minor: 2, pa: 0 }));

async function openChannelMap(carta: PlaywrightDevPage) {
    const page = carta.page;
    await carta.selectMenuItem('Widgets', 'Channel Map Control');
    await toggleChannelMap(page, 'Enable channel map mode');
    await expect(page.locator('.channel-map-label-span')).toHaveCount(4);
    await carta.closeWidget('channel-map-control');
    await settleViewer(page);
}

// Panel rectangles from the channel labels, in channel order.
async function panelRects(page: Page) {
    return page.locator('.channel-map-label-span').evaluateAll((labels) =>
        // Labels are rendered in channel order (start channel 0).
        labels.map((l, channel) => {
            const r = l.getBoundingClientRect();
            return { left: r.left, top: r.top, channel };
        }),
    );
}

async function expectBeams(
    page: Page,
    beams: Array<{ major: number; minor: number; pa: number }>,
) {
    // The drawn box includes the 1 px stroke and anti-aliasing: allow 4 px.
    await expect
        .poll(async () => {
            const scale = await cssPerImagePixel(page);
            const boxes = await beamBoxes(page);
            if (boxes.length !== beams.length) return `${boxes.length} beams`;
            return boxes.every((box, i) => {
                const expected = beamBox(
                    beams[i].major,
                    beams[i].minor,
                    beams[i].pa,
                    scale,
                );
                return (
                    Math.abs(box.w - expected.w) <= 4 &&
                    Math.abs(box.h - expected.h) <= 4
                );
            })
                ? 'ok'
                : JSON.stringify({ scale, boxes });
        })
        .toBe('ok');
}

// The bottom-left panel: the lowest row, leftmost column.
async function bottomLeftPanel(page: Page) {
    const panels = await panelRects(page);
    const bottom = Math.max(...panels.map((p) => p.top));
    return panels
        .filter((p) => p.top === bottom)
        .sort((a, b) => a.left - b.left)[0];
}

test.describe('Channel Map Beams', () => {
    test('A header beam is drawn at its size in the bottom-left channel-map panel', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('view-beam.fits');
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const beam = (
                        window as any
                    ).app.activeFrame.getBeamProperties();
                    return {
                        x: Number(beam?.x.toFixed(4)),
                        y: Number(beam?.y.toFixed(4)),
                        angle: beam?.angle,
                    };
                }),
            )
            .toEqual({
                x: headerBeam.major,
                y: headerBeam.minor,
                angle: headerBeam.pa,
            });
        await settleViewer(page);
        // Single-panel view: one beam at the fixture size.
        await expectBeams(page, [headerBeam]);

        await openChannelMap(carta);
        // One beam, in the bottom-left panel (channel 2 of the 2x2 map).
        await expectBeams(page, [headerBeam]);
        const [beam] = await beamBoxes(page);
        const panel = await bottomLeftPanel(page);
        expect(panel.channel).toBe(2);
        // The beam stage is laid over the bottom-left panel; labels sit a few
        // px outside the panel corner.
        expect(Math.abs(beam.left - panel.left)).toBeLessThanOrEqual(4);
        expect(Math.abs(beam.top - panel.top)).toBeLessThanOrEqual(4);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'channel-map-beam-bottom-left.png',
        );

        // Image View settings, Beam tab: Solid fills the ellipse; Visible off
        // removes it.
        await page.getByTestId('image-view-header-settings-button').click();
        const settings = page.locator('.image-view-settings');
        await settings.getByRole('tab', { name: 'Beam', exact: true }).click();
        const solidPixels = () =>
            page
                .getByTestId('viewer-div')
                .locator('.beam-profile-stage canvas')
                .first()
                .evaluate((canvas: HTMLCanvasElement) => {
                    const { data } = canvas
                        .getContext('2d')!
                        .getImageData(0, 0, canvas.width, canvas.height);
                    let n = 0;
                    for (let i = 3; i < data.length; i += 4)
                        if (data[i] > 0) n++;
                    return n;
                });
        const openCount = await solidPixels();
        await settingsField(settings, 'Type')
            .locator('select')
            .selectOption('solid');
        // A filled ellipse covers about pi a b scale^2 pixels.
        const scale = await cssPerImagePixel(page);
        const area =
            Math.PI *
            (headerBeam.major / 2) *
            (headerBeam.minor / 2) *
            scale ** 2;
        await expect.poll(solidPixels).toBeGreaterThan(0.9 * area);
        expect(openCount).toBeLessThan(0.5 * area);
        await settingsField(
            page.locator('#bp6-tab-panel_imageViewSettingsTabs_Beam'),
            'Visible',
        )
            .locator('.bp6-control-indicator')
            .click();
        await expect.poll(() => beamBoxes(page)).toHaveLength(0);
    });

    test('Per-plane beams follow the channel in the single-panel view', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('view-beams.fits');
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.activeFrame.frameInfo.beamTable.map(
                        (b: any) => [
                            b.channel ?? 0,
                            Number(b.majorAxis.toFixed(3)),
                            Number(b.minorAxis.toFixed(3)),
                        ],
                    ),
                ),
            )
            .toEqual(
                planeBeams.map((b, z) => [z, b.major * 3.6, b.minor * 3.6]),
            );
        await settleViewer(page);
        await expectBeams(page, [planeBeams[0]]);
        await page.getByText('Animator', { exact: true }).first().click();
        for (const channel of [1, 2, 3]) {
            await page.getByTestId('animator-next-button').click();
            await expect
                .poll(() =>
                    page.evaluate(
                        () => (window as any).app.activeFrame.channel,
                    ),
                )
                .toBe(channel);
            await expectBeams(page, [planeBeams[channel]]);
        }
        await settleViewer(page);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'per-plane-beam-channel-3.png',
            // The cursor readout can still be pending after a channel change.
            { mask: [page.getByTestId('viewer-cursor-info-bar')] },
        );
    });

    test('Each channel-map panel draws its own per-plane beam', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('view-beams.fits');
        await openChannelMap(carta);
        // Panels show channels 0..3, each with its own beam.
        await expectBeams(page, planeBeams);
    });
});

async function selectHdu(
    page: Page,
    file: string,
    hdu: string,
    button: 'Load' | 'Append',
) {
    const dialog = page.getByTestId('file-browser-dialog');
    await dialog.locator('.edit-path-button').click();
    const directory = dialog.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(fixtureBrowserPath);
    await directory.press('Enter');
    const filter = dialog.getByPlaceholder(
        'Filter by filename with fuzzy search',
    );
    await filter.fill(file);
    await filter.press('Enter');
    await dialog
        .locator('.filename-cell .cell-text')
        .getByText(file, { exact: true })
        .click();
    await dialog.locator('.file-info select').selectOption(hdu);
    await dialog.getByRole('button', { name: button, exact: true }).click();
    await expect(dialog).toBeHidden();
}

async function imageListRow(page: Page, name: string) {
    const list = page.locator('.layer-list-widget').last();
    const cells = list.locator(
        '[data-testid^="image-list-"][data-testid$="-image-name"]',
    );
    const ids = await cells.evaluateAll((nodes) =>
        nodes.map((n) => [
            n.getAttribute('data-testid'),
            n.textContent?.trim(),
        ]),
    );
    const match = ids.find(([, text]) => text === name);
    if (!match) throw new Error(`No Image List row for ${name}`);
    return { list, index: match[0]!.split('-')[2] };
}

async function workspaceState(page: Page) {
    return page.evaluate(() => {
        const app = (window as any).app;
        return {
            frames: app.frames.map((f: any) => ({
                name: f.filename,
                hdu: f.frameInfo.hdu,
                channel: f.channel,
                colormap: f.renderConfig.colorMap,
                spatial: f.spatialReference?.filename ?? null,
                spectral: f.spectralReference?.filename ?? null,
                contours: [...f.contourConfig.levels],
                contourColor: f.contourConfig.color,
            })),
            active: app.activeFrame?.filename,
            spatialReference: app.spatialReference?.filename,
            spectralReference: app.spectralReference?.filename,
        };
    });
}

async function contourVertices(page: Page, name: string) {
    return page.evaluate((name) => {
        const frame = (window as any).app.frames.find(
            (f: any) => f.filename === name,
        );
        return {
            progress: frame.contourProgress,
            vertices: [...frame.contourStores.values()].reduce(
                (n: number, store: any) => n + store.vertexCount,
                0,
            ),
            levels: [...frame.contourStores.keys()].sort(),
        };
    }, name);
}

test.describe('Workspaces', () => {
    test('A workspace restores regions, an appended HDU, matching and contours', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        const name = workspaceName('regions');
        try {
            await carta.loadImage('cube.fits');
            await carta.selectMenuItem('File', 'Append Image');
            await selectHdu(page, 'multi-hdu.fits', '1', 'Append');
            await carta.loadImage('matching-cube.fits', true);
            await expect
                .poll(() =>
                    getFrames(page).then((f) => f.map((x) => x.filename)),
                )
                .toEqual([
                    'cube.fits',
                    'multi-hdu.fits.HDU_1_RAMP',
                    'matching-cube.fits',
                ]);

            // Match matching-cube.fits to cube.fits (the first image is the
            // spatial and spectral reference) in the Image List.
            await page.getByText('Image List', { exact: true }).first().click();
            const { list, index } = await imageListRow(
                page,
                'matching-cube.fits',
            );
            await list.getByTestId(`image-list-${index}-matching-xy`).click();
            await list.getByTestId(`image-list-${index}-matching-z`).click();

            // Regions on cube.fits and on the RAMP HDU; contours on cube.fits;
            // a colormap on the RAMP HDU.
            await page.evaluate(async () => {
                const app = (window as any).app;
                const [cube, ramp] = app.frames;
                const box = await cube.regionSet.addRegionAsync(
                    3,
                    [
                        { x: 5, y: 6 },
                        { x: 4, y: 6 },
                    ],
                    30,
                    'box',
                );
                box.setColor('#00ff00');
                box.setLineWidth(3);
                const ellipse = await cube.regionSet.addRegionAsync(
                    4,
                    [
                        { x: 11, y: 10 },
                        { x: 3, y: 2 },
                    ],
                    0,
                    'ellipse',
                );
                ellipse.setLocked(true);
                await cube.regionSet.addRegionAsync(
                    0,
                    [{ x: 2, y: 13 }],
                    0,
                    'point',
                );
                cube.regionSet.selectSingleRegion(box);
                await ramp.regionSet.addRegionAsync(
                    6,
                    [
                        { x: 2, y: 2 },
                        { x: 9, y: 3 },
                        { x: 5, y: 9 },
                    ],
                    0,
                    'triangle',
                );
                ramp.renderConfig.setColorMap('viridis');
                // Channel 0 rows are 1 + y/16, so these levels cross the image
                // between rows 4/5 and 11/12; in channel 4 only the NaN pixel
                // at (1, 1) is outlined (the red diamond in the PNG).
                cube.contourConfig.setContourConfiguration([1.3, 1.7], 0, 1);
                cube.contourConfig.setColor({ r: 255, g: 0, b: 0, a: 1 });
                cube.applyContours();
            });
            await expect
                .poll(() => contourVertices(page, 'cube.fits'))
                .toMatchObject({ progress: 1, levels: [1.3, 1.7] });
            expect(
                (await contourVertices(page, 'cube.fits')).vertices,
            ).toBeGreaterThan(0);
            // Spectral matching: matching-cube.fits is +2 km/s, so cube channel 4
            // (4 km/s) maps to its channel 2.
            await activate(page, 'cube.fits');
            await page.getByText('Animator', { exact: true }).first().click();
            await page.getByTestId('animator-last-button').click();
            const saved = {
                frames: [
                    {
                        name: 'cube.fits',
                        hdu: '0',
                        channel: 4,
                        colormap: 'inferno',
                        spatial: null,
                        spectral: null,
                        contours: [1.3, 1.7],
                        contourColor: { r: 255, g: 0, b: 0, a: 1 },
                    },
                    {
                        name: 'multi-hdu.fits.HDU_1_RAMP',
                        hdu: '1',
                        channel: 0,
                        colormap: 'viridis',
                        spatial: null,
                        spectral: null,
                        contours: [],
                    },
                    {
                        name: 'matching-cube.fits',
                        hdu: '0',
                        channel: 2,
                        colormap: 'inferno',
                        spatial: 'cube.fits',
                        spectral: 'cube.fits',
                        contours: [],
                    },
                ],
                active: 'cube.fits',
                spatialReference: 'cube.fits',
                spectralReference: 'cube.fits',
            };
            await expect.poll(() => workspaceState(page)).toMatchObject(saved);
            // Progress stays 1 while the previous channel's contours are still
            // shown. At channel 4 the 1.3 and 1.7 levels only cross near the
            // NaN pixel, which gives 10 vertices.
            await expect
                .poll(() => contourVertices(page, 'cube.fits'))
                .toMatchObject({ progress: 1, vertices: 10 });
            const savedVertices = (await contourVertices(page, 'cube.fits'))
                .vertices;
            const cubeRegions = await regionSnapshot(page, 'cube.fits');
            const rampRegions = await regionSnapshot(
                page,
                'multi-hdu.fits.HDU_1_RAMP',
            );
            expect(cubeRegions).toMatchObject({
                selected: 'box',
                regions: [
                    {
                        type: 3,
                        name: 'box',
                        color: '#00ff00',
                        lineWidth: 3,
                        rotation: 30,
                    },
                    { type: 4, name: 'ellipse', locked: true },
                    { type: 0, name: 'point', points: [[2, 13]] },
                ],
            });
            expect(rampRegions.regions).toHaveLength(1);
            await settleViewer(page);
            await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
                'workspace-cube-saved.png',
                { mask: [page.getByTestId('viewer-cursor-info-bar')] },
            );

            // Switching to image coordinates would drop spatial matching; the
            // confirmation can be cancelled and matching is kept.
            await page.getByTestId('viewer-div').hover();
            await page.getByTestId('overlay-coordinate-button').click();
            await page
                .locator('.bp6-popover-content .bp6-menu-item')
                .filter({ hasText: /^IMG$/ })
                .click();
            const alert = page.getByRole('alertdialog');
            await expect(alert).toContainText(
                'Switching system between world and image coordinates will disable spatial matching.',
            );
            await alert
                .getByRole('button', { name: 'Cancel', exact: true })
                .click();
            await expect(alert).toBeHidden();
            await page.keyboard.press('Escape');
            await expect.poll(() => workspaceState(page)).toMatchObject(saved);

            // Select the box in the Region List; the selection is saved too.
            await page
                .getByText('Region List', { exact: true })
                .first()
                .click();
            await page
                .locator('.region-list-widget')
                .getByText('box', { exact: true })
                .first()
                .click();
            await expect
                .poll(() =>
                    regionSnapshot(page, 'cube.fits').then((r) => r.selected),
                )
                .toBe('box');
            await saveWorkspace(carta, name);
            expect(await workspaceNames(page)).toContain(name);

            // Reload CARTA and restore the workspace.
            await carta.goto();
            await closeFileBrowser(page);
            expect(await getFrames(page)).toHaveLength(0);
            await openWorkspace(carta, name);
            await expect.poll(() => workspaceState(page)).toMatchObject(saved);
            expect(await regionSnapshot(page, 'cube.fits')).toEqual(
                cubeRegions,
            );
            expect(
                await regionSnapshot(page, 'multi-hdu.fits.HDU_1_RAMP'),
            ).toEqual(rampRegions);
            await expect
                .poll(() => contourVertices(page, 'cube.fits'))
                .toEqual({
                    progress: 1,
                    levels: [1.3, 1.7],
                    vertices: savedVertices,
                });
            // Matching still works: cube channel 3 (3 km/s) is matched channel 1.
            await page.getByText('Animator', { exact: true }).first().click();
            await page.getByTestId('animator-previous-button').click();
            await expect
                .poll(() =>
                    workspaceState(page).then((s) =>
                        s.frames.map((f: any) => f.channel),
                    ),
                )
                .toEqual([3, 0, 1]);
            await page.getByTestId('animator-next-button').click();
            // Wait for the new channel before reading a pixel.
            await expect
                .poll(() =>
                    workspaceState(page).then((s) =>
                        s.frames.map((f: any) => f.channel),
                    ),
                )
                .toEqual([4, 0, 2]);
            expect(await pixel(page, 8, 8)).toBeCloseTo(cubeValue(8, 8, 4), 5);
            await settleViewer(page);
            await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
                'workspace-cube-saved.png',
                { mask: [page.getByTestId('viewer-cursor-info-bar')] },
            );
            // The restored HDU holds the RAMP data.
            await page.getByText('Image List', { exact: true }).first().click();
            await activate(page, 'multi-hdu.fits.HDU_1_RAMP');
            expect(await pixel(page, 3, 12)).toBeCloseTo(rampValue(3, 12), 5);
        } finally {
            await deleteWorkspace(page, name);
        }
    });

    test('A workspace restores a multicolor blend with its colormaps and alpha', async ({
        page,
    }) => {
        page.setDefaultTimeout(10_000);
        const carta = new PlaywrightDevPage(page);
        await carta.goto(LayoutName.Default);
        const name = workspaceName('blend');
        try {
            await loadBlend(page, blendFiles, 'Load with RGB blending');
            await page
                .getByText('Render Configuration', { exact: true })
                .first()
                .click();
            await blendConfig(page)
                .getByRole('button', { name: /Apply color set/ })
                .click();
            await page.getByRole('menuitem', { name: 'CMY' }).click();
            const alpha = blendConfig(page).locator('.alpha-input input');
            await alpha.nth(1).fill('0.5');
            await alpha.nth(1).press('Enter');
            const saved = {
                isBlending: true,
                base: blendFiles[0],
                layers: blendFiles.slice(1),
                alpha: [1, 0.5, 1],
                colormaps: ['Magenta', 'Yellow', 'Cyan'],
            };
            await expect.poll(() => blendState(page)).toMatchObject(saved);
            // "lighter" compositing adds alpha x color, clipped at 255.
            // red x<8 is magenta, green y<8 is yellow at alpha 0.5, blue
            // 4<=x<12 is cyan.
            const expected = (x: number, y: number) => {
                const add = [0, 0, 0];
                const layer = (on: boolean, rgb: number[], a: number) =>
                    on && rgb.forEach((v, i) => (add[i] += a * v));
                layer(x < 8, [255, 0, 255], 1);
                layer(y < 8, [255, 255, 0], 0.5);
                layer(x >= 4 && x < 12, [0, 255, 255], 1);
                return add.map((v) => Math.min(255, v));
            };
            const samples: Array<[number, number]> = [
                [2, 10],
                [6, 10],
                [14, 2],
                [10, 2],
                [2, 2],
                [14, 10],
            ];
            const rgbAll = () =>
                Promise.all(
                    samples.map(([x, y]) =>
                        renderedPixelRgb(page, x, y).then((c) => c.slice(0, 3)),
                    ),
                );
            const close = (actual: number[][]) =>
                actual.every((rgb, i) =>
                    rgb.every(
                        (v, c) => Math.abs(v - expected(...samples[i])[c]) <= 1,
                    ),
                );
            await expect.poll(async () => close(await rgbAll())).toBe(true);
            await settleViewer(page);
            await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
                'workspace-blend.png',
                { mask: [page.getByTestId('viewer-cursor-info-bar')] },
            );
            await saveWorkspace(carta, name);

            await carta.goto(LayoutName.Default);
            await closeFileBrowser(page);
            await openWorkspace(carta, name);
            await expect
                .poll(() =>
                    page.evaluate(
                        () => (window as any).app.imageViewConfigStore.imageNum,
                    ),
                )
                .toBe(4);
            await expect.poll(() => blendState(page)).toMatchObject(saved);
            await expect.poll(async () => close(await rgbAll())).toBe(true);
            await settleViewer(page);
            await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
                'workspace-blend.png',
                { mask: [page.getByTestId('viewer-cursor-info-bar')] },
            );

            // Delete the workspace in the Open Workspace dialog.
            await carta.selectMenuItem('File', 'Open Workspace');
            const dialog = workspaceDialog(page, 'Open');
            const remove = dialog.getByRole('button', {
                name: 'Delete',
                exact: true,
            });
            await expect(remove).toHaveClass(/bp6-disabled/);
            await dialog.getByPlaceholder('Enter workspace name').fill(name);
            await dialog
                .locator('.filename-cell')
                .getByText(name, { exact: true })
                .click();
            await remove.click();
            const confirm = page.getByRole('alertdialog');
            await expect(confirm).toContainText(
                `Delete the workspace "${name}"? This cannot be undone.`,
            );
            await confirm
                .getByRole('button', { name: 'Cancel', exact: true })
                .click();
            expect(await workspaceNames(page)).toContain(name);
            await remove.click();
            await confirm
                .getByRole('button', { name: /OK|Yes|Delete/ })
                .last()
                .click();
            await expect.poll(() => workspaceNames(page)).not.toContain(name);
            await dialog.getByRole('button', { name: 'Close' }).first().click();
        } finally {
            await deleteWorkspace(page, name);
        }
    });
});
