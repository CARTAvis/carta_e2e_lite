import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '../fixtures';
import {
    LayoutName,
    PlaywrightDevPage,
    control,
    fixtureBrowserPath,
    panel,
    pixel,
    selectMoments,
} from '../utilities';

// Fixtures come from test_data/create-conversions.mjs (prefix conv-). Every
// expected value below is computed in this file from the FITS cards written by
// that generator and from published constants, never from CARTA's output.

const C = 299792458;
const D2R = Math.PI / 180;
const AS2R = D2R / 3600;

// ---------------------------------------------------------------------------
// Independent celestial conversions (unit vectors, J2000 / ICRS).

type Vec = [number, number, number];
const vec = (lon: number, lat: number): Vec => [
    Math.cos(lat * D2R) * Math.cos(lon * D2R),
    Math.cos(lat * D2R) * Math.sin(lon * D2R),
    Math.sin(lat * D2R),
];
const sph = (v: number[]): [number, number] => {
    let lon = Math.atan2(v[1], v[0]) / D2R;
    if (lon < 0) lon += 360;
    return [lon, Math.atan2(v[2], Math.hypot(v[0], v[1])) / D2R];
};
const mul = (m: number[][], v: number[]): Vec =>
    m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]) as Vec;
const tmul = (m: number[][], v: number[]): Vec =>
    [0, 1, 2].map(
        (i) => m[0][i] * v[0] + m[1][i] * v[1] + m[2][i] * v[2],
    ) as Vec;
// Rotation matrix of a rotation vector (frame rotation, as in ERFA eraRv2m).
function rv2m(v: number[]) {
    const w = Math.hypot(v[0], v[1], v[2]);
    if (!w)
        return [
            [1, 0, 0],
            [0, 1, 0],
            [0, 0, 1],
        ];
    const [x, y, z] = v.map((c) => c / w);
    const s = Math.sin(w),
        c = Math.cos(w),
        f = 1 - c;
    return [
        [x * x * f + c, x * y * f + z * s, x * z * f - y * s],
        [y * x * f - z * s, y * y * f + c, y * z * f + x * s],
        [z * x * f + y * s, z * y * f - x * s, z * z * f + c],
    ];
}
// FK5 J2000 -> Galactic (Blaauw et al. 1960 pole, Murray 1989 J2000 matrix).
const GALACTIC = [
    [-0.054875539726, -0.87343710801, -0.483834985808],
    [0.494109453312, -0.444829589425, 0.74698225181],
    [-0.867666135858, -0.198076386122, 0.455983795705],
];
// Mean ecliptic of J2000 (IAU 2006 obliquity 84381.406").
const OBLIQUITY = 84381.406 * AS2R;
const ECLIPTIC = [
    [1, 0, 0],
    [0, Math.cos(OBLIQUITY), Math.sin(OBLIQUITY)],
    [0, -Math.sin(OBLIQUITY), Math.cos(OBLIQUITY)],
];
// FK5 orientation and spin with respect to Hipparcos/ICRS
// (Feissel & Mignard 1998): (-19.9, -9.1, +22.9) mas, (-0.30, +0.60, +0.70) mas/yr.
const R5H = rv2m([-19.9e-3, -9.1e-3, 22.9e-3].map((x) => x * AS2R));
const SPIN = [-0.3e-3, 0.6e-3, 0.7e-3].map((x) => x * AS2R);
const fk5ToIcrs = (v: Vec, epochJ: number) =>
    mul(R5H, tmul(rv2m(SPIN.map((s) => -(epochJ - 2000) * s)), v));
const icrsToFk5 = (v: Vec, epochJ: number) =>
    tmul(rv2m(SPIN.map((s) => (epochJ - 2000) * s)), tmul(R5H, v));
// FK4 B1950 -> FK5 J2000 with E-terms and zero FK5 proper motion
// (Standish 1982 / Aoki et al. 1983 matrix, as in SLALIB FK45Z).
const PMF = (100 * 60 * 60 * 360) / (2 * Math.PI);
const ETERMS = [-1.62557e-6, -0.31919e-6, -0.13843e-6];
const ETERMS_DOT = [1.245e-3, -1.58e-3, -0.659e-3];
const FK4_MATRIX = [
    [0.9999256782, -0.0111820611, -0.0048579477],
    [0.011182061, 0.9999374784, -0.0000271765],
    [0.0048579479, -0.0000271474, 0.9999881997],
    [-0.000551, -0.238565, 0.435739],
    [0.238514, -0.002667, -0.008541],
    [-0.435623, 0.012254, 0.002117],
];
const julianEpoch = (mjd: number) => 2000 + (mjd - 51544.5) / 365.25;
const besselianMjd = (b: number) => 15019.81352 + (b - 1900) * 365.242198781;
function fk45z(r0: Vec, bepoch: number): Vec {
    let w = (bepoch - 1950) / PMF;
    const a1 = ETERMS.map((a, i) => a + w * ETERMS_DOT[i]);
    w = r0[0] * a1[0] + r0[1] * a1[1] + r0[2] * a1[2];
    const v1 = r0.map((r, i) => r - a1[i] + w * r);
    const v2 = FK4_MATRIX.map(
        (row) => row[0] * v1[0] + row[1] * v1[1] + row[2] * v1[2],
    );
    w = (julianEpoch(besselianMjd(bepoch)) - 2000) / PMF;
    const out = [0, 1, 2].map((i) => v2[i] + w * v2[i + 3]);
    const n = Math.hypot(out[0], out[1], out[2]);
    return out.map((x) => x / n) as Vec;
}
function fk54z(v5: Vec, bepoch: number): Vec {
    let guess = [...v5] as Vec;
    for (let k = 0; k < 30; k++) {
        const f = fk45z(guess, bepoch);
        guess = guess.map((x, i) => x + v5[i] - f[i]) as Vec;
        const n = Math.hypot(...guess);
        guess = guess.map((x) => x / n) as Vec;
    }
    return guess;
}
// AST (CARTA's WCS library) aligns two sky frames in ICRS, and each FK4/FK5
// frame keeps its own epoch: B1950.0 for FK4, J2000.0 otherwise. Going
// through ICRS therefore adds the FK5 spin for 50 years (about 25 mas) to
// FK4 conversions; a plain FK45Z would differ by that amount.
const B1950_JULIAN = julianEpoch(besselianMjd(1950));
type Sky = 'FK5' | 'FK4' | 'ICRS' | 'GALACTIC' | 'ECLIPTIC';
function toIcrs(system: Sky, lon: number, lat: number): Vec {
    const v = vec(lon, lat);
    if (system === 'ICRS') return v;
    if (system === 'FK5') return fk5ToIcrs(v, 2000);
    if (system === 'GALACTIC') return fk5ToIcrs(tmul(GALACTIC, v), 2000);
    if (system === 'FK4') return fk5ToIcrs(fk45z(v, 1950), B1950_JULIAN);
    return fk5ToIcrs(tmul(ECLIPTIC, v), 2000);
}
function fromIcrs(system: Sky, v: Vec): [number, number] {
    if (system === 'ICRS') return sph(v);
    if (system === 'FK5') return sph(icrsToFk5(v, 2000));
    if (system === 'GALACTIC') return sph(mul(GALACTIC, icrsToFk5(v, 2000)));
    if (system === 'ECLIPTIC') return sph(mul(ECLIPTIC, icrsToFk5(v, 2000)));
    return sph(fk54z(icrsToFk5(v, B1950_JULIAN), 1950));
}
// Inverse SIN projection (FITS Paper II) for 0-based pixel (px, py).
function pixelToNative(
    px: number,
    py: number,
    [lon0, lat0]: [number, number],
    cdelt = 1e-6,
    crpix = 7,
): [number, number] {
    const l = -(px - crpix) * cdelt * D2R;
    const m = (py - crpix) * cdelt * D2R;
    const n = Math.sqrt(1 - l * l - m * m);
    const d0 = lat0 * D2R;
    const lon = lon0 + Math.atan2(l, n * Math.cos(d0) - m * Math.sin(d0)) / D2R;
    const lat = Math.asin(m * Math.cos(d0) + n * Math.sin(d0)) / D2R;
    return [lon, lat];
}

const sources = {
    'conv-fk5.fits': { native: 'FK5', crval: [150, 20] },
    'conv-icrs.fits': { native: 'ICRS', crval: [150, 20] },
    'conv-fk4.fits': { native: 'FK4', crval: [150, 20] },
    'conv-galactic.fits': { native: 'GALACTIC', crval: [30, 5] },
} as const;
const equatorial = (system: string) => ['FK5', 'FK4', 'ICRS'].includes(system);

function parseAngle(text: string, hours: boolean) {
    const trimmed = text.trim();
    if (!trimmed.includes(':')) return Number.parseFloat(trimmed);
    const [a, b, c] = trimmed.split(':').map(Number);
    const sign = trimmed.startsWith('-') ? -1 : 1;
    return sign * (hours ? 15 : 1) * (Math.abs(a) + b / 60 + c / 3600);
}
// On-sky separation (mas) between a displayed pair and the reference.
function separationMas([x, y]: [number, number], [lon, lat]: [number, number]) {
    let dLon = x - lon;
    if (dLon > 180) dLon -= 360;
    if (dLon < -180) dLon += 360;
    return Math.hypot(dLon * Math.cos(lat * D2R), y - lat) * 3600 * 1000;
}
// Displayed precision: 0.0001 s of RA (<=1.5 mas), 0.001" of Dec and
// 1e-6 deg (3.6 mas) for degrees; the frame models agree to < 1 mas.
// The ecliptic gets 30 mas: AST also applies the IAU 2006 frame bias
// (<= 23 mas), which this reference omits.
const toleranceMas = (system: string) =>
    system === 'ECLIPTIC' ? 30 : equatorial(system) ? 3 : 5;

async function moveCursorToPixel(page: Page, x: number, y: number) {
    const canvas = page
        .locator('.region-stage > .konvajs-content > canvas')
        .first();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    const view = await page.evaluate(
        () => (window as any).app.activeFrame.requiredFrameView,
    );
    await canvas.dispatchEvent('mousemove', {
        bubbles: true,
        clientX:
            box!.x + ((x - view.xMin) / (view.xMax - view.xMin)) * box!.width,
        clientY:
            box!.y + ((view.yMax - y) / (view.yMax - view.yMin)) * box!.height,
    });
    await expect
        .poll(() =>
            page.evaluate(
                ({ x, y }) => {
                    const p = (window as any).app.activeFrame.cursorInfo
                        ?.posImageSpace;
                    return p && Math.round(p.x) === x && Math.round(p.y) === y;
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
    await expect
        .poll(() =>
            page.evaluate(
                () => (window as any).app.overlaySettings.global.system,
            ),
        )
        .toBe(system);
    await new PlaywrightDevPage(page).closeWidget(
        'image-view-floating-settings',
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

test.describe('Sky Coordinate Conversions', () => {
    test.setTimeout(90_000);
    test.beforeEach(({ page }) => page.setDefaultTimeout(10_000));

    for (const [file, source] of Object.entries(sources)) {
        test(`Cursor coordinates from the ${source.native} image match independent references in every sky system`, async ({
            page,
        }) => {
            const carta = new PlaywrightDevPage(page);
            await carta.goto();
            await carta.loadImage(file);
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            (window as any).app.overlaySettings.global
                                .defaultSystem,
                    ),
                )
                .toBe(source.native);
            await carta.selectMenuItem('Widgets', [
                'Info Panels',
                'Cursor Info Widget',
            ]);
            const worldCell = page
                .locator('.cursor-info-widget')
                .getByTestId('simple-table-0-3');
            const bar = page.getByTestId('viewer-cursor-info-bar');
            const reference = toIcrs(
                source.native,
                source.crval[0],
                source.crval[1],
            );
            for (const system of [
                'AUTO',
                'FK5',
                'FK4',
                'ICRS',
                'GALACTIC',
                'ECLIPTIC',
            ] as const) {
                await setSkySystem(page, system);
                const target = system === 'AUTO' ? source.native : system;
                // Pixel (7, 7) is the reference pixel, so its native world
                // coordinate is exactly CRVAL.
                await moveCursorToPixel(page, 6, 6);
                await moveCursorToPixel(page, 7, 7);
                await expect(worldCell).not.toHaveText('-');
                const [x, y] = (await worldCell.innerText())
                    .split('\n')
                    .map((s) => s.trim());
                const shown: [number, number] = [
                    parseAngle(x, equatorial(target)),
                    parseAngle(y, false),
                ];
                expect(
                    separationMas(shown, fromIcrs(target, reference)),
                    `${file} in ${system}: ${x}, ${y}`,
                ).toBeLessThan(toleranceMas(target));
                // The viewer's cursor bar shows the same formatted pair.
                await expect(bar).toContainText(`WCS: (${x}, ${y})`);
                await expect(bar).toContainText('1.2e+2 K');
            }
            await setSkySystem(page, 'AUTO');
            await carta.closeWidget('cursor-info');
            await page.evaluate(() =>
                (window as any).app.imageViewConfigStore.setMultiPanelEnabled(
                    false,
                ),
            );
            await moveCursorToPixel(page, 7, 7);
            await expect(bar).toContainText(
                source.native === 'GALACTIC'
                    ? 'WCS: (30.000000, 5.000000)'
                    : 'WCS: (10:00:00.0000, 20:00:00.000)',
            );
            await settleViewer(page);
            await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
                `sky-${source.native.toLowerCase()}-native.png`,
                { maxDiffPixelRatio: 0.01 },
            );
        });
    }

    test('An image with CROTA2 and without RADESYS and EQUINOX is read as ICRS', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('conv-crota-no-radesys.fits');
        expect(
            await page.evaluate(
                () => (window as any).app.activeFrame.defaultWcsSystem,
            ),
        ).toBe('ICRS');
        // The reference pixel is at CRVAL in the native system. Read as FK4,
        // the ICRS position would differ by about 0.6 degrees.
        await setSkySystem(page, 'ICRS');
        await moveCursorToPixel(page, 7, 7);
        await expect(
            page.getByTestId('viewer-div').locator('.cursor-overlay-div'),
        ).toContainText('WCS: (10:00:00.0000, 20:00:00.000)');
    });

    for (const file of [
        'conv-galactic.fits',
        'conv-fk4.fits',
        'conv-icrs.fits',
    ] as const) {
        const source = sources[file];
        test(`Region dialog converts the center of a region on the ${source.native} image between sky systems`, async ({
            page,
        }) => {
            const carta = new PlaywrightDevPage(page);
            await carta.goto();
            await carta.loadImage(file);
            await page.evaluate(async () => {
                const frame = (window as any).app.activeFrame;
                await frame.regionSet.addRegionAsync(0, [{ x: 7, y: 7 }]);
            });
            await page.getByTestId('region-list-0-header-title').click();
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
                    return [r.center.x, r.center.y];
                });
            const reference = toIcrs(
                source.native,
                source.crval[0],
                source.crval[1],
            );
            for (const system of [
                'FK5',
                'FK4',
                'ICRS',
                'GALACTIC',
                'ECLIPTIC',
            ] as const) {
                await carta.setSystem(system);
                const want = fromIcrs(system, reference);
                await expect
                    .poll(
                        async () =>
                            separationMas(
                                [
                                    parseAngle(
                                        await xWcs.inputValue(),
                                        equatorial(system),
                                    ),
                                    parseAngle(await yWcs.inputValue(), false),
                                ],
                                want,
                            ),
                        { message: `${file} dialog in ${system}` },
                    )
                    .toBeLessThan(toleranceMas(system));
            }

            // Typing the coordinates of pixel (10, 4) in a non-native system
            // moves the region there. Within 0.3 px (1 mas): the typed values
            // carry full precision, so only the frame model contributes.
            const target = source.native === 'GALACTIC' ? 'FK5' : 'GALACTIC';
            await carta.setSystem(target);
            const [lon, lat] = pixelToNative(
                10,
                4,
                source.crval as unknown as [number, number],
            );
            const [x, y] = fromIcrs(target, toIcrs(source.native, lon, lat));
            // Equatorial inputs take sexagesimal text, as displayed.
            const sexagesimal = (value: number, hours: boolean) => {
                const sign = value < 0 ? '-' : '';
                let rest = Math.abs(value) / (hours ? 15 : 1);
                const whole = Math.floor(rest);
                rest = (rest - whole) * 60;
                const minutes = Math.floor(rest);
                return `${sign}${whole}:${minutes}:${((rest - minutes) * 60).toFixed(7)}`;
            };
            const text = (value: number, hours: boolean) =>
                equatorial(target)
                    ? sexagesimal(value, hours)
                    : value.toFixed(10);
            await xWcs.fill(text(x, true));
            await xWcs.press('Enter');
            await yWcs.fill(text(y, false));
            await yWcs.press('Enter');
            await expect
                .poll(async () => {
                    const [cx, cy] = await center();
                    return Math.hypot(cx - 10, cy - 4);
                })
                .toBeLessThan(0.3);

            // An unparsable coordinate is rejected and the region stays put.
            await xWcs.fill('not-a-coordinate');
            await xWcs.press('Enter');
            const [cx, cy] = await center();
            expect(Math.hypot(cx - 10, cy - 4)).toBeLessThan(0.3);
            await carta.setSystem('AUTO');
        });
    }
});

// ---------------------------------------------------------------------------
// Spectral conversions.

// Refractive index of air (Greisen et al. 2006, eq. 65, the formula used by
// AST); the argument is the air wavelength in metres.
const refraction = (air: number) => {
    const w2 = 1e-12 / (air * air);
    return 1 + 1e-6 * (287.6155 + 1.62887 * w2 + 0.0136 * w2 * w2);
};
const vacuumToAir = (vacuum: number) => {
    let air = vacuum;
    for (let i = 0; i < 20; i++) air = vacuum / refraction(air);
    return air;
};
const CO10 = 115.2712018e9;
const HALPHA = 4.5668e14;
const channels = [0, 1, 2, 3, 4];

// Observed frequency (Hz) of each channel from the generator's cards.
const nativeAxes = {
    'conv-vrad.fits': {
        native: 'Radio velocity (m/s)',
        rest: CO10,
        frequency: (i: number) => CO10 * (1 - (-10000 + 5000 * i) / C),
    },
    'conv-vopt.fits': {
        native: 'Optical velocity (m/s)',
        rest: CO10,
        frequency: (i: number) => CO10 / (1 + (1500000 + 10000 * i) / C),
    },
    'conv-wave.fits': {
        native: 'Vacuum wavelength (m)',
        rest: HALPHA,
        frequency: (i: number) => C / (6.5e-7 + 2e-10 * i),
    },
    'conv-awav.fits': {
        native: 'Air wavelength (m)',
        rest: HALPHA,
        frequency: (i: number) => {
            const air = 6.5e-7 + 2e-10 * i;
            return C / (air * refraction(air));
        },
    },
    // WAVE-LOG (Paper III eq. 5): lambda = CRVAL exp(CDELT (p - CRPIX) / CRVAL).
    'conv-wave-log.fits': {
        native: 'Vacuum wavelength (m)',
        rest: HALPHA,
        frequency: (i: number) => C / (6.5e-7 * Math.exp((2e-10 * i) / 6.5e-7)),
    },
} as const;

const coordinateConversions: Record<
    string,
    (f: number, rest: number) => number
> = {
    'Radio velocity (km/s)': (f, rest) => (C * (1 - f / rest)) / 1e3,
    'Optical velocity (m/s)': (f, rest) => C * (rest / f - 1),
    'Frequency (GHz)': (f) => f / 1e9,
    'Frequency (Hz)': (f) => f,
    'Vacuum wavelength (mm)': (f) => (C / f) * 1e3,
    'Vacuum wavelength (Angstrom^2)': (f) => (C / f) ** 2 * 1e20,
    'Air wavelength (nm)': (f) => vacuumToAir(C / f) * 1e9,
    Channel: () => NaN,
};

async function profile(page: Page) {
    return page.evaluate(() => {
        const widget = (
            window as any
        ).app.widgetsStore.spectralProfileWidgets.get('spectral-profiler-0');
        return {
            x: widget?.plotData?.data?.map((curve: any[]) =>
                curve.map((point: any) => point.x),
            ),
            y: widget?.plotData?.data?.map((curve: any[]) =>
                curve.map((point: any) => point.y),
            ),
            xLabel: widget?.xAxisLabel,
            yLabel: widget?.yAxisLabel,
        };
    });
}

async function openProfile(page: Page, file: string, x = 8, y = 8) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto(LayoutName.CubeAnalysis);
    await carta.loadImage(file);
    await pixel(page, x, y);
    await expect
        .poll(async () => (await profile(page)).y?.[0]?.length)
        .toBe(
            await page.evaluate(
                () => (window as any).app.activeFrame.numChannels,
            ),
        );
    await page.mouse.move(0, 0);
    await page
        .getByTestId('spectral-profiler-0-header-settings-button')
        .click();
    await page.getByRole('tab', { name: 'Conversion', exact: true }).click();
    const conversion = page.getByRole('tabpanel', { name: 'Conversion' });
    return {
        carta,
        conversion,
        coordinate: conversion.getByTestId(
            'spectral-profiler-coordinate-dropdown',
        ),
        system: conversion
            .locator('.bp6-form-group')
            .filter({
                has: page.locator('.bp6-label').filter({ hasText: /^System/ }),
            })
            .locator('select'),
        plot: page
            .getByTestId('spectral-profiler-0-content')
            .locator('.line-plot-component'),
    };
}

async function expectCoordinates(
    page: Page,
    expected: number[],
    relative: number,
    message: string,
) {
    // Polls the largest relative deviation of the plotted x values.
    await expect
        .poll(
            async () => {
                const x = (await profile(page)).x?.[0] ?? [];
                if (x.length !== expected.length) return Infinity;
                return Math.max(
                    ...x.map(
                        (value: number, i: number) =>
                            Math.abs(value - expected[i]) /
                            Math.max(Math.abs(expected[i]), 1),
                    ),
                );
            },
            { message },
        )
        .toBeLessThanOrEqual(relative);
}

test.describe('Spectral Axis Conversions', () => {
    test.setTimeout(90_000);
    test.beforeEach(({ page }) => page.setDefaultTimeout(10_000));

    for (const [file, axis] of Object.entries(nativeAxes)) {
        test(`Converts the native ${file.replace(/^conv-|\.fits$/g, '').toUpperCase()} axis to velocity, frequency and wavelength`, async ({
            page,
        }) => {
            const { coordinate, plot } = await openProfile(page, file);
            // The native coordinate is labelled as such.
            await expect(
                coordinate.locator('option', {
                    hasText: `${axis.native} (Native WCS)`,
                }),
            ).toHaveCount(1);
            await coordinate.selectOption(axis.native);
            const native = channels.map((i) => {
                const f = axis.frequency(i);
                if (axis.native.startsWith('Radio'))
                    return C * (1 - f / axis.rest);
                if (axis.native.startsWith('Optical'))
                    return C * (axis.rest / f - 1);
                if (axis.native.startsWith('Vacuum')) return C / f;
                return vacuumToAir(C / f);
            });
            await expectCoordinates(page, native, 1e-9, `${file} native`);
            for (const [label, convert] of Object.entries(
                coordinateConversions,
            )) {
                await coordinate.selectOption(label);
                const expected = channels.map((i) =>
                    label === 'Channel'
                        ? i
                        : convert(axis.frequency(i), axis.rest),
                );
                // AST iterates the air-wavelength inverse three times;
                // everything else agrees to double precision.
                await expectCoordinates(
                    page,
                    expected,
                    label.startsWith('Air') ? 1e-8 : 1e-9,
                    `${file} as ${label}`,
                );
            }
            await coordinate.selectOption('Frequency (GHz)');
            await new PlaywrightDevPage(page).closeWidget(
                'spectral-profiler-0-floating-settings',
            );
            await page.mouse.move(0, 0);
            await expect(plot).toHaveScreenshot(
                `spectral-${file.replace(/^conv-|\.fits$/g, '')}-ghz.png`,
            );
        });
    }

    test('CTYPE VELO-LSR is read as a native-only velocity axis without rest-frame correction', async ({
        page,
    }) => {
        const { coordinate, conversion, system } = await openProfile(
            page,
            'conv-velo-lsr.fits',
        );
        // The backend maps VELO-LSR to CTYPE VELO with SPECSYS LSR. With no
        // rest frequency nothing else can be computed, so only the native
        // axis and channels are offered, and the rest-frame switches are off.
        await expect(coordinate.locator('option')).toHaveText([
            'Apparent radial velocity (m/s) (Native WCS)',
            'Channel',
        ]);
        await expectCoordinates(
            page,
            channels.map((i) => -10000 + 5000 * i),
            1e-12,
            'VELO-LSR native',
        );
        await expect(system).toBeDisabled();
        for (const axis of ['x', 'y'])
            await expect(
                conversion.getByTestId(
                    `spectral-profiler-${axis}-axis-rest-frame-toggle`,
                ),
            ).toBeDisabled();
        await coordinate.selectOption('Channel');
        await expectCoordinates(page, channels, 0, 'VELO-LSR channels');
    });

    test('CTYPE FREQ-LSR is read as a frequency axis in the LSRK frame', async ({
        page,
    }) => {
        // CARTA defect: the AIPS frame suffix is only stripped for VELO-
        // (carta-backend FileExtInfoLoader.cc:317); FREQ-LSR reaches the
        // frontend unchanged and GetSpectralTypeCode
        // (carta-frontend SpectralDefinition.ts:33-37) only strips FITS
        // algorithm codes such as -LOG, so the axis is "unknown" and offers
        // only "FREQ-LSR (Hz)" and Channel although the backend reports FREQ.
        // Remove test.fail when FREQ-LSR converts like FREQ.
        test.fail();
        const { coordinate } = await openProfile(page, 'conv-freq-lsr.fits');
        await expect(
            coordinate.locator('option', { hasText: 'Radio velocity (km/s)' }),
        ).toHaveCount(1, { timeout: 3000 });
        await coordinate.selectOption('Radio velocity (km/s)');
        await expectCoordinates(
            page,
            channels.map((i) => (C * (1e6 * i)) / 1e9 / 1e3),
            1e-9,
            'FREQ-LSR as radio velocity',
        );
    });

    test('Spectral reference frames shift frequencies by the solar motion', async ({
        page,
    }) => {
        const { coordinate, system } = await openProfile(
            page,
            'conv-frame.fits',
        );
        await coordinate.selectOption('Frequency (Hz)');
        await expect(system.locator('option')).toHaveText([
            'LSRK',
            'LSRD',
            'BARYCENT',
            'TOPOCENT',
        ]);
        const lsrk = channels.map((i) => 1e9 - 1e6 * i);
        await expectCoordinates(page, lsrk, 1e-12, 'LSRK native');
        // Source direction (J2000): RA 90, Dec 23.4.
        const s = vec(90, 23.4);
        const dot = (v: number[]) => v[0] * s[0] + v[1] * s[1] + v[2] * s[2];
        // Recession of the Sun from the source relative to each LSR (m/s),
        // from the published solar-motion vectors (SLALIB RVLSRK, RVLSRD).
        const uK = 1000 * dot([-0.29, 17.31726, -10.00141]);
        const uD = 1000 * dot([0.63823, 14.58542, -7.80116]);
        const doppler = (u: number) => Math.sqrt((C - u) / (C + u));
        const bary = lsrk.map((f) => f * doppler(uK));
        await system.selectOption('BARYCENT');
        // The Sun recedes from this direction, so barycentric frequencies
        // are lower than LSRK ones (about 40 ppm). The LSR vectors are
        // heliocentric; the Sun's own motion about the barycentre (<= 15 m/s,
        // mostly Jupiter) is not modelled here, hence 6e-8 (18 m/s).
        await expectCoordinates(page, bary, 6e-8, 'BARYCENT');
        expect((await profile(page)).x[0][0]).toBeLessThan(1e9);
        // LSRK and LSRD are both defined relative to the Sun, so their
        // ratio needs no barycentric correction.
        await system.selectOption('LSRD');
        await expectCoordinates(
            page,
            lsrk.map((f) => (f * doppler(uK)) / doppler(uD)),
            1e-10,
            'LSRD',
        );
        // TOPOCENT moves the values (its magnitude is checked in the
        // expected-failure test below); going back to the native frame
        // restores them exactly.
        await system.selectOption('TOPOCENT');
        await expect
            .poll(async () => (await profile(page)).x[0][0])
            .not.toBeCloseTo(bary[0], 0);
        await system.selectOption('LSRK');
        await expectCoordinates(page, lsrk, 1e-12, 'LSRK round trip');
    });

    test('Topocentric frequencies use the observation date', async ({
        page,
    }) => {
        const { coordinate, system } = await openProfile(
            page,
            'conv-frame.fits',
        );
        await coordinate.selectOption('Frequency (Hz)');
        const s = vec(90, 23.4);
        const dot = (v: number[]) => v[0] * s[0] + v[1] * s[1] + v[2] * s[2];
        const uK = 1000 * dot([-0.29, 17.31726, -10.00141]);
        const doppler = (u: number) => Math.sqrt((C - u) / (C + u));
        await system.selectOption('BARYCENT');
        await expectCoordinates(
            page,
            channels.map((i) => (1e9 - 1e6 * i) * doppler(uK)),
            6e-8,
            'BARYCENT',
        );
        const bary = (await profile(page)).x[0];
        // Topocentric: Earth's orbital velocity at the March 2024 equinox
        // (Sun at ecliptic longitude 0) is 29.8 km/s toward ecliptic
        // longitude 270, i.e. away from this source. Tolerance 1.2 km/s
        // covers the orbit's eccentricity (0.5 km/s) and Earth rotation
        // (0.4 km/s), which this circular-orbit estimate leaves out.
        const eps = 84381.406 * AS2R;
        const earth = [0, -29.79e3 * Math.cos(eps), -29.79e3 * Math.sin(eps)];
        const uE = -dot(earth);
        expect(uE).toBeGreaterThan(29e3);
        await system.selectOption('TOPOCENT');
        await expect
            .poll(async () => {
                const f = (await profile(page)).x[0][0];
                // Observed recession velocity of the observatory.
                return Math.abs(C * (1 - f / bary[0]) - uE);
            })
            .toBeLessThan(1200);
    });

    test('Conversions that need a rest frequency are not offered without one', async ({
        page,
    }) => {
        const { coordinate, conversion } = await openProfile(
            page,
            'conv-no-rest.fits',
        );
        const options = await coordinate.locator('option').allInnerTexts();
        expect(options.some((o) => /velocity/i.test(o))).toBe(false);
        expect(options).toContain('Frequency (Hz) (Native WCS)');
        expect(options).toContain('Air wavelength (nm)');
        // Frequency and wavelength conversions still work.
        await coordinate.selectOption('Vacuum wavelength (mm)');
        await expectCoordinates(
            page,
            channels.map((i) => (C / (1e9 - 1e6 * i)) * 1e3),
            1e-9,
            'no-rest wavelength',
        );
        // Rest-frame correction works on frequency and needs no RESTFRQ.
        await expect(
            conversion.getByTestId(
                'spectral-profiler-x-axis-rest-frame-toggle',
            ),
        ).toBeEnabled();
    });

    test('A PV image without a rest frequency opens in frequency', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('pv-no-rest.fits');
        await pixel(page, 8, 0);
        const axis = await page.evaluate(() => {
            const frame = (window as any).app.activeFrame;
            return {
                coordinate: frame.spectralCoordinate,
                frequency: frame.getCursorInfo({ x: 8, y: 0 }).posWCS?.y,
            };
        });
        expect(axis.coordinate).toBe('Frequency (GHz)');
        // CRPIX2 = 1. At row zero the coordinate is CRVAL2 in GHz.
        expect(axis.frequency).toBeCloseTo(230.5120801231, 8);
    });

    test('A rest frequency that the user enters makes its conversions available', async ({
        page,
    }) => {
        const { carta, coordinate } = await openProfile(
            page,
            'conv-no-rest.fits',
        );
        const velocity = coordinate.locator('option', {
            hasText: 'Radio velocity (km/s)',
        });
        await expect(velocity).toHaveCount(0);
        const selected = coordinate.locator('option:checked');
        await expect(selected).toHaveText('Frequency (GHz)');
        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Image List Widget',
        ]);
        const name = page.getByTestId('image-list-0-image-name');
        await name.click({ button: 'right', force: true });
        await page
            .getByRole('menuitem', { name: 'Set rest frequency' })
            .click();
        const input = page.getByTestId('rest-freq-input-0');
        await input.fill('1');
        await input.press('Enter');
        await page.getByTestId('rest-freq-unit-dropdown-0').selectOption('GHz');

        await expect(velocity).toHaveCount(1);
        await coordinate.selectOption('Radio velocity (km/s)');
        // v = c (1 - f / f0) for f = 1 GHz - i MHz and f0 = 1 GHz
        const expectVelocities = async () => {
            await expect
                .poll(async () => {
                    const { x } = await profile(page);
                    return Math.max(
                        ...channels.map((i) =>
                            Math.abs(x[0][i] - (C * 1e-3 * i) / 1e3),
                        ),
                    );
                })
                .toBeLessThan(1e-6);
        };
        await expectVelocities();

        // Without the rest frequency the profile goes back to the frequency.
        await input.fill('');
        await input.press('Enter');
        await expect(velocity).toHaveCount(0);
        await expect(selected).toHaveText('Frequency (GHz)');
        await expectCoordinates(
            page,
            channels.map((i) => 1 - 1e-3 * i),
            1e-9,
            'no rest frequency again',
        );
    });

    test('Removing the rest frequency also drops the X zoom of the profiles', async ({
        page,
    }) => {
        // Three channels at 0, 1 and 2 km/s, or 1 GHz minus 0 to 7 kHz
        const { carta, coordinate } = await openProfile(
            page,
            'match-iquv-line.fits',
        );
        await coordinate.selectOption('Radio velocity (km/s)');
        await carta.selectMenuItem('Widgets', 'Stokes Analysis Widget');
        const stokes = page.getByTestId('stokes-0-content');
        await expect(
            stokes.locator('canvas[role="img"]').first(),
        ).toBeVisible();
        const ranges = () =>
            page.evaluate(() => {
                const { spectralProfileWidgets, stokesAnalysisWidgets } = (
                    window as any
                ).app.widgetsStore;
                const [profiler] = spectralProfileWidgets.values();
                const [stokes] = stokesAnalysisWidgets.values();
                return [
                    profiler.minX ?? null,
                    profiler.maxX ?? null,
                    stokes.sharedMinX ?? null,
                    stokes.sharedMaxX ?? null,
                ];
            });
        await page.evaluate(() => {
            const { spectralProfileWidgets, stokesAnalysisWidgets } = (
                window as any
            ).app.widgetsStore;
            [...spectralProfileWidgets.values()][0].setXBounds(0.5, 1.5);
            [...stokesAnalysisWidgets.values()][0].setSharedXBounds(0.5, 1.5);
        });
        expect(await ranges()).toEqual([0.5, 1.5, 0.5, 1.5]);

        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Image List Widget',
        ]);
        await page
            .getByTestId('image-list-0-image-name')
            .click({ button: 'right', force: true });
        await page
            .getByRole('menuitem', { name: 'Set rest frequency' })
            .click();
        const input = page.getByTestId('rest-freq-input-0');
        await input.fill('');
        await input.press('Enter');
        await expect(coordinate.locator('option:checked')).toHaveText(
            'Frequency (GHz)',
        );
        await expect.poll(ranges).toEqual([null, null, null, null]);
    });

    test('A rest wavelength given as RESTWAV enables velocity conversions', async ({
        page,
    }) => {
        // CARTA defect: FrameStore.headerRestFreq (carta-frontend
        // FrameStore.ts:1391-1393) only reads RESTFRQ, so a cube whose rest
        // value is the standard RESTWAV keyword (FITS Paper III) loses every
        // velocity option, although AST reads RESTWAV.
        // Remove test.fail when RESTWAV is used as the rest frequency.
        test.fail();
        const { coordinate } = await openProfile(
            page,
            'conv-wave-restwav.fits',
        );
        await expect(
            coordinate.locator('option', { hasText: 'Radio velocity (km/s)' }),
        ).toHaveCount(1, { timeout: 3000 });
    });

    test('Redshifted CO cubes match spectrally and line up at zero rest-frame velocity', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('conv-z2-co65.fits');
        await carta.loadImage('conv-z2-co54.fits', true);
        await carta.applyLayout(LayoutName.CubeAnalysis);
        await page.evaluate(() =>
            (window as any).app.imageViewConfigStore.setMultiPanelEnabled(
                false,
            ),
        );
        await carta.selectMenuItem('Widgets', [
            'Info Panels',
            'Image List Widget',
        ]);
        const imageList = page
            .locator('[data-testid^="layer-list-"][data-testid$="-content"]')
            .filter({ has: page.locator('.layer-list-widget') })
            .last();
        await imageList.getByTestId('image-list-0-matching-xy').click();
        await imageList.getByTestId('image-list-0-matching-z').click();
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.frames[1].spectralReference
                            ?.filename ?? null,
                ),
            )
            .toBe('conv-z2-co65.fits');
        // Radio velocity at channel 15 is c z / (1 + z) = 199861.6 km/s for
        // both lines; channels are 20 km/s, so the cubes stay aligned.
        await page.evaluate(() => {
            const app = (window as any).app;
            app.updateActiveImageByFrame(app.frames[0]);
            app.frames[0].setChannel(15);
        });
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.frames[1].channel),
            )
            .toBe(15);
        await page.evaluate(() => (window as any).app.frames[0].setChannel(10));
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.frames[1].channel),
            )
            .toBe(10);

        await pixel(page, 8, 8);
        await page.mouse.move(0, 0);
        const profiler = page.getByTestId('spectral-profiler-0-content');
        const imageMode = profiler.getByRole('checkbox', {
            name: 'Image',
            exact: true,
        });
        await imageMode.locator('..').click();
        await expect(imageMode).toBeChecked();
        await profiler.getByTestId('spectral-profiler-image-dropdown').click();
        await page
            .getByRole('menuitem', {
                name: '1: conv-z2-co54.fits (matched)',
                exact: true,
            })
            .click();
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await profile(page)).y?.length).toBe(2);
        const line = (amplitude: number) =>
            Array.from(
                { length: 31 },
                (_, z) => 1 + amplitude * Math.exp(-0.5 * ((z - 15) / 3) ** 2),
            );
        const observed = await profile(page);
        [6, 4].forEach((amplitude, image) =>
            line(amplitude).forEach((value, z) =>
                expect(observed.y[image][z]).toBeCloseTo(value, 5),
            ),
        );
        const zVelocity = (C * (2 / 3)) / 1e3;
        for (const image of [0, 1])
            for (const z of [0, 15, 30])
                expect(observed.x[image][z]).toBeCloseTo(
                    zVelocity + 20 * (z - 15),
                    3,
                );

        await page
            .getByTestId('spectral-profiler-0-header-settings-button')
            .click();
        await page
            .getByRole('tab', { name: 'Conversion', exact: true })
            .click();
        const xToggle = page.getByTestId(
            'spectral-profiler-x-axis-rest-frame-toggle',
        );
        await xToggle.locator('..').click();
        await expect(xToggle).toBeChecked();
        await page
            .getByTestId('spectral-profiler-shift-mode-dropdown')
            .selectOption({ label: 'Redshift (z)' });
        const redshift = page.getByTestId('spectral-profiler-redshift-input');
        await redshift.fill('2');
        await redshift.press('Tab');
        // Rest frame: v_rest = c (1 - f (1 + z) / f0) = 0 at channel 15 and
        // the channel width grows to (1 + z) * 20 = 60 km/s.
        await expect
            .poll(async () => {
                const x = (await profile(page)).x;
                return [0, 1].every((image) =>
                    [0, 15, 30].every(
                        (z) => Math.abs(x[image][z] - 60 * (z - 15)) < 1e-3,
                    ),
                );
            })
            .toBe(true);
        expect((await profile(page)).xLabel).toContain('(rest frame)');
        await carta.closeWidget('spectral-profiler-0-floating-settings');
        await page.mouse.move(0, 0);
        await expect(profiler.locator('.line-plot-component')).toHaveScreenshot(
            'spectral-z2-rest-frame-overlay.png',
        );
    });
});

// ---------------------------------------------------------------------------
// Per-plane beams: conv-perplane-beam.fits, 32x32x5 Jy/beam, 1" pixels,
// radio velocity 0..40 km/s, pixel (x, y, z) = (z + 1)(1 + y/32).
const beams = [
    [4, 3],
    [6, 4],
    [3, 2],
    [5, 3.5],
    [7, 5],
];
const beamArcsec2 = ([major, minor]: number[]) =>
    (Math.PI / (4 * Math.LN2)) * major * minor;
const beamFile = 'conv-perplane-beam.fits';

test.describe('Per-Plane Beams', () => {
    test.setTimeout(90_000);
    test.beforeEach(({ page }) => page.setDefaultTimeout(10_000));

    test('File information and the beam overlay follow the channel beam', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        const dialog = page.getByTestId('file-browser-dialog');
        const filter = dialog.getByPlaceholder(
            'Filter by filename with fuzzy search',
        );
        await filter.fill(beamFile);
        await filter.press('Enter');
        await dialog.getByText(beamFile, { exact: true }).click();
        // The median-area beam of the five planes is channel 3 (5" x 3.5").
        await expect(dialog.getByTestId('file-info')).toContainText(
            'Median area beam = 5" X 3.5", 0 deg',
        );
        await dialog.getByRole('button', { name: 'Load', exact: true }).click();
        await expect(dialog).toBeHidden();
        await page.evaluate(() =>
            (window as any).app.imageViewConfigStore.setMultiPanelEnabled(
                false,
            ),
        );
        const beamTable = await page.evaluate(() =>
            (window as any).app.activeFrame.frameInfo.beamTable.map(
                (b: any) => [
                    b.channel ?? 0,
                    b.majorAxis,
                    b.minorAxis,
                    b.pa ?? 0,
                ],
            ),
        );
        expect(beamTable).toEqual(beams.map(([a, b], i) => [i, a, b, 0]));
        for (const channel of [2, 4]) {
            await page.evaluate(
                (c) => (window as any).app.activeFrame.setChannel(c),
                channel,
            );
            await expect
                .poll(() =>
                    page.evaluate(() => {
                        const b = (window as any).app.activeFrame
                            .beamProperties;
                        return b && [b.majorAxis, b.minorAxis, b.x, b.y];
                    }),
                )
                .toEqual([...beams[channel], ...beams[channel]]);
            await settleViewer(page);
            await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
                `perplane-beam-channel-${channel}.png`,
                { maxDiffPixelRatio: 0.01 },
            );
        }
    });

    test('Jy/beam profile conversion uses each channel beam', async ({
        page,
    }) => {
        const { carta } = await openProfile(page, beamFile, 16, 16);
        const native = channels.map((i) => 1.5 * (i + 1));
        await expect
            .poll(async () => (await profile(page)).y[0])
            .toEqual(native);
        const units = page.getByTestId(
            'spectral-profiler-settings-intensity-unit-dropdown',
        );
        const steradian = (beam: number[]) => beamArcsec2(beam) * AS2R ** 2;
        const expected: Record<string, number[]> = {
            'MJy/sr': native.map((v, i) => (v / steradian(beams[i])) * 1e-6),
            'Jy/arcsec^2': native.map((v, i) => v / beamArcsec2(beams[i])),
            K: native.map((v, i) => {
                const f = CO10 * (1 - (10000 * i) / C);
                return (
                    ((v * 1e-26) / steradian(beams[i])) *
                    (C ** 2 / (2 * 1.380649e-23 * f ** 2))
                );
            }),
        };
        for (const [unit, values] of Object.entries(expected)) {
            await units.selectOption(unit);
            // CARTA rounds the Rayleigh-Jeans coefficient to 1.222e6 (2e-4).
            const tolerance = unit === 'K' ? 2e-4 : 1e-6;
            await expect
                .poll(
                    async () => {
                        const y = (await profile(page)).y[0];
                        return values.every(
                            (v, i) => Math.abs(y[i] / v - 1) < tolerance,
                        );
                    },
                    { message: `per-plane beam to ${unit}` },
                )
                .toBe(true);
        }
        // A single (median) beam would make the converted spectrum
        // proportional to the native one; the per-plane result is not.
        const y = expected['Jy/arcsec^2'];
        expect(Math.abs(y[4] / y[2] - native[4] / native[2])).toBeGreaterThan(
            1,
        );
        await units.selectOption('Jy/beam');
        await carta.closeWidget('spectral-profiler-0-floating-settings');
    });

    test('Statistics flux density uses the beam of the displayed channel', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage(beamFile);
        // 8 x 8 region covering pixels x 12..19, y 12..19.
        await page.evaluate(async () => {
            const frame = (window as any).app.activeFrame;
            await frame.regionSet.addRegionAsync(3, [
                { x: 15.5, y: 15.5 },
                { x: 8, y: 8 },
            ]);
        });
        await carta.selectMenuItem('Widgets', 'Statistics Widget');
        const widget = page.getByTestId('stats-0-content');
        await widget.getByTestId('region-dropdown').selectOption('1');
        const table = widget.getByTestId('statistics-table');
        const value = (name: string) =>
            table
                .locator('tbody tr')
                .filter({ hasText: new RegExp(`^${name}`) })
                .locator('td')
                .nth(1);
        let rowSum = 0;
        for (let y = 12; y < 20; y++) rowSum += 8 * (1 + y / 32);
        for (const channel of [0, 2, 4, 1]) {
            await page.evaluate(
                (c) => (window as any).app.activeFrame.setChannel(c),
                channel,
            );
            const sum = (channel + 1) * rowSum;
            await expect
                .poll(async () =>
                    Number.parseFloat(await value('Sum').innerText()),
                )
                .toBeCloseTo(sum, 6);
            // 1 arcsec^2 pixels: flux = sum / beam area in pixels.
            await expect
                .poll(
                    async () =>
                        Number.parseFloat(
                            await value('FluxDensity').innerText(),
                        ) /
                        (sum / beamArcsec2(beams[channel])),
                    { message: `channel ${channel} flux density` },
                )
                .toBeCloseTo(1, 6);
        }
    });

    test('Moment 0 of the per-plane-beam cube convolves every plane to the common beam', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto(LayoutName.CubeAnalysis);
        await carta.loadImage(beamFile);
        await page.getByTestId('moment-generator-button').click();
        await expect(panel(page)).toBeVisible();
        await control(page, 'image-dropdown').selectOption({
            label: `0: ${beamFile}`,
        });
        await control(page, 'region-dropdown').selectOption({ label: 'Image' });
        await selectMoments(page, ['0']);
        await control(page, 'generate-button').click();
        const moment = () =>
            page.evaluate(() =>
                (window as any).app.frames
                    .filter((f: any) => /moment\.integrated/.test(f.filename))
                    .map((f: any) => ({
                        id: f.frameInfo.fileId,
                        beams: f.frameInfo.beamTable.map((b: any) => [
                            b.majorAxis,
                            b.minorAxis,
                        ]),
                        unit: f.headerUnit,
                    })),
            );
        await expect
            .poll(async () => (await moment()).length, { timeout: 30_000 })
            .toBe(1);
        // Channel 4's 7" x 5" beam encloses all the others (same PA), so it
        // is the common beam the backend convolves to.
        expect((await moment())[0].beams).toEqual([[7, 5]]);
        await page.evaluate(() => {
            const app = (window as any).app;
            app.updateActiveImageByFrame(
                app.frames.find((f: any) =>
                    /moment\.integrated/.test(f.filename),
                ),
            );
        });
        // Convolving a Jy/beam plane to a larger beam scales its value by
        // the beam-area ratio; the linear gradient survives at the center
        // (16 px from the edges, > 6 kernel sigma). Moment 0 sums the
        // scaled planes times 10 km/s.
        const common = beamArcsec2(beams[4]);
        const expected = channels.reduce(
            (total, i) =>
                total + 1.5 * (i + 1) * (common / beamArcsec2(beams[i])) * 10,
            0,
        );
        await carta.closeWidget('spectral-profiler-0-floating-settings');
        await page.evaluate(() =>
            (window as any).app.imageViewConfigStore.setMultiPanelEnabled(
                false,
            ),
        );
        const value = await pixel(page, 16, 16);
        expect(Math.abs(value / expected - 1)).toBeLessThan(2e-3);
    });
});

// ---------------------------------------------------------------------------
// Time series labels and time scales.

const timeFiles = [
    'conv-time-utc.fits',
    'conv-time-tt.fits',
    'conv-time-gps.fits',
];
// Every epoch is 16:00:00 UTC on 2026-01-01, -02 and -03 (MJD 61041 + 2/3 ...).
const mjdUtc = [0, 1, 2].map((d) => 61041 + d + 2 / 3);
const TAI_UTC = 37 / 86400;
const TT_TAI = 32.184 / 86400;
// TCG - TT = L_G (JD_TT - 2443144.5003725) days (IAU 2000 Resolution B1.9).
const L_G = 6.969290134e-10;
const scales: Record<string, (mjd: number) => number> = {
    UTC: (mjd) => mjd,
    TAI: (mjd) => mjd + TAI_UTC,
    TT: (mjd) => mjd + TAI_UTC + TT_TAI,
    TCG: (mjd) => {
        const tt = mjd + TAI_UTC + TT_TAI;
        return tt + (L_G * (tt + 2400000.5 - 2443144.5003725)) / (1 - L_G);
    },
};

test.describe('Time Conversions', () => {
    test.setTimeout(90_000);
    test.beforeEach(({ page }) => page.setDefaultTimeout(10_000));

    test('Time-series labels convert header time scales and display formats', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        const browser = page.getByTestId('file-browser-dialog');
        await browser.locator('.edit-path-button').click();
        const directory = browser.getByPlaceholder(
            'Input directory path with respect to the top level folder',
        );
        await directory.fill(fixtureBrowserPath);
        await directory.press('Enter');
        const filter = browser.getByPlaceholder(
            'Filter by filename with fuzzy search',
        );
        await filter.fill('conv-time');
        await filter.press('Enter');
        // Select one file, wait for its info, then add the others.
        await expect(
            browser.getByText(timeFiles[0], { exact: true }),
        ).toBeVisible();
        await browser.getByText('conv-time-gps.fits', { exact: true }).click();
        await expect(browser.getByText('= conv-time-gps.fits')).toBeVisible();
        for (const file of ['conv-time-tt.fits', 'conv-time-utc.fits'])
            await browser
                .getByText(file, { exact: true })
                .click({ modifiers: ['ControlOrMeta'] });
        await expect(
            browser.locator('.filename-cell .cell-text').filter({
                hasText: /^conv-time-/,
            }),
        ).toHaveCount(3);
        await expect(
            browser.getByTestId('file-browser-load-as-time-series-button'),
        ).toBeEnabled();
        await browser
            .getByTestId('file-browser-load-as-time-series-button')
            .click();
        await expect(browser).toBeHidden();
        await page.evaluate(() =>
            (window as any).app.imageViewConfigStore.setMultiPanelEnabled(
                false,
            ),
        );
        // The TT and GPS headers are converted to UTC before sorting.
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.timeSeriesStore.elements.map(
                        (e: any) => [e.frame.filename, e.mjdUtc],
                    ),
                ),
            )
            .toEqual(
                timeFiles.map((file, i) => [
                    file,
                    expect.closeTo(mjdUtc[i], 9),
                ]),
            );

        const labels = page
            .getByTestId('animator-time-series-slider')
            .locator('.time-tick-label:not(.bp6-slider-handle *)');
        await page.getByTestId('animator-0-header-title').click();
        await page.getByTestId('animator-0-header-settings-button').click();
        await page.getByTestId('animator-time-series-tab').click();
        const format = page.getByTestId('animator-time-label-format');
        const scale = page.getByTestId('animator-time-scale');

        await format.selectOption({ label: 'ISO 8601' });
        await page
            .getByTestId('animator-iso-time-precision')
            .selectOption({ label: 'Seconds' });
        await expect(labels).toHaveText(
            ['01', '02', '03'].map((d) => `2026-01-${d}T16:00:00Z`),
        );

        await format.selectOption({ label: 'Modified Julian Date (MJD)' });
        await page
            .getByTestId('animator-numeric-time-precision')
            .selectOption('9');
        for (const [name, convert] of Object.entries(scales)) {
            await scale.selectOption(name);
            await expect(labels, `MJD ${name}`).toHaveText(
                mjdUtc.map((m) => convert(m).toFixed(9)),
            );
        }
        await format.selectOption({ label: 'Julian Date (JD)' });
        for (const name of ['UTC', 'TCG']) {
            await scale.selectOption(name);
            await expect(labels, `JD ${name}`).toHaveText(
                mjdUtc.map((m) => (scales[name](m) + 2400000.5).toFixed(9)),
            );
        }

        await scale.selectOption('UTC');
        await format.selectOption({ label: 'Relative' });
        await page
            .getByTestId('animator-relative-time-unit')
            .selectOption({ label: 'Hours' });
        await expect(labels).toHaveText([
            '0.000000000 h',
            '+24.000000000 h',
            '+48.000000000 h',
        ]);
        await page
            .getByTestId('animator-relative-reference')
            .selectOption({ label: 'Custom epoch' });
        const epoch = page.getByTestId('animator-relative-reference-mjd');
        await epoch.fill('61042.5');
        await epoch.press('Enter');
        await expect(labels).toHaveText([
            '-20.000000000 h',
            '+4.000000000 h',
            '+28.000000000 h',
        ]);

        const iso = page.getByTestId('animator-relative-reference-iso');
        const before = await labels.allTextContents();
        await iso.fill('2024-02-30T16:00:00');
        await iso.press('Enter');
        await expect(page.getByText(/Enter a UTC date-time/)).toBeVisible();
        await expect(labels).toHaveText(before);
        await iso.fill('2024-02-29T16:00:00');
        await iso.press('Enter');
        await expect(page.getByText(/Enter a UTC date-time/)).toBeHidden();
        const hours = (Date.UTC(2026, 0, 1) - Date.UTC(2024, 1, 29)) / 3600000;
        await expect(labels).toHaveText(
            [0, 24, 48].map(
                (offset) => '+' + (hours + offset).toFixed(9) + ' h',
            ),
        );

        // Stepping through the series loads each epoch's pixels.
        await carta.closeWidget('animator-0-floating-settings');
        await page.getByTestId('animator-first-button').click();
        expect(await pixel(page, 7, 7)).toBe(120);
        await page.getByTestId('animator-next-button').click();
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.activeFrame.filename),
            )
            .toBe(timeFiles[1]);
        expect(await pixel(page, 7, 7)).toBe(240);
    });
});

for (const [suffix, native] of [
    ['ms', 'Jy/beam'],
    ['kms', 'Jy/beam'],
    ['area', 'Jy/arcsec2'],
    ['mega', 'MJy/beam'],
]) {
    test(`Converts ${native} to kelvin and exports the profile (velocity fixture ${suffix})`, async ({
        page,
    }) => {
        const { carta, plot } = await openProfile(
            page,
            `conv-intensity-${suffix}.fits`,
        );
        const units = page.getByTestId(
            'spectral-profiler-settings-intensity-unit-dropdown',
        );

        await expect(units.locator('option:checked')).toHaveText(native);
        await expect(units.locator('option', { hasText: /^K$/ })).toHaveCount(
            1,
        );
        expect((await profile(page)).y[0]).toEqual([1, 2, 3, 4, 5]);
        await units.selectOption('K');
        await expect
            .poll(async () => (await profile(page)).yLabel)
            .toContain('(K)');
        await carta.closeWidget('spectral-profiler-0-floating-settings');
        await test.info().attach('kelvin-profile.png', {
            body: await plot.screenshot(),
            contentType: 'image/png',
        });
        await plot.hover();
        const pending = page.waitForEvent('download');
        await plot
            .locator('.profiler-toolbar a')
            .filter({ has: page.locator('[data-icon="th"]') })
            .click();
        const tsv = await readFile((await (await pending).path())!, 'utf8');

        expect(tsv).toContain('# xLabel: [LSRK] Radio velocity (km/s)');
        expect(tsv).toContain('# yLabel: Value (K)');
        const rows = tsv
            .trim()
            .split('\n')
            .filter((l) => !l.startsWith('#'))
            .map((l) => l.split('\t').map(Number));
        expect(rows).toHaveLength(5);
        const values = (await profile(page)).y[0];
        for (const i of [0, 4]) {
            expect(rows[i][0]).toBeCloseTo(1000 + 100 * i, 4);
            const hz = 102e9 * (1 - (1e6 + 1e5 * i) / C);
            const area = suffix === 'area' ? 1 : beamArcsec2([4, 3]);
            const intensity =
                ((i + 1) * (suffix === 'mega' ? 1e6 : 1) * 1e-26) /
                (area * AS2R ** 2);
            const kelvin = (intensity * C ** 2) / (2 * 1.380649e-23 * hz ** 2);
            // Allow the rounded Rayleigh-Jeans coefficient used in the viewer.
            for (const v of [values[i], rows[i][1]])
                expect(Math.abs(v / kelvin - 1)).toBeLessThan(2e-4);
        }
    });
}
