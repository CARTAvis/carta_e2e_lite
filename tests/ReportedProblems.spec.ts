import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import path from 'path';

import { expect, test, type Page } from '../fixtures';
import {
    cartaTopLevelFolder,
    fixtureFolder,
    PlaywrightDevPage,
} from '../utilities';
import { drawnPixels } from './helpers/drawnPixels';

type Cards = Record<string, string | number>;

const WIDTH = 120;
const HEIGHT = 100;
const SKY: Cards = {
    CTYPE1: 'RA---SIN',
    CRVAL1: 150,
    CRPIX1: 61,
    CDELT1: -0.5 / 3600,
    CUNIT1: 'deg',
    CTYPE2: 'DEC--SIN',
    CRVAL2: 40,
    CRPIX2: 51,
    CDELT2: 0.5 / 3600,
    CUNIT2: 'deg',
    RADESYS: 'ICRS',
    BUNIT: 'Jy/beam',
    BMAJ: 4 / 3600,
    BMIN: 2 / 3600,
    BPA: 0,
};
const axis = (type: string, value: number, step: number, unit: string) => ({
    CTYPE3: type,
    CRVAL3: value,
    CRPIX3: 1,
    CDELT3: step,
    CUNIT3: unit,
    SPECSYS: 'LSRK',
});
const FREQUENCY = { ...axis('FREQ', 1e11, 1e9, 'Hz'), RESTFRQ: 1.02e11 };

let folder: string;

/** Writes an image where the value of a pixel is x / 40 plus its channel. */
function write(
    name: string,
    cards: Cards = {},
    [width, height, depth]: number[] = [WIDTH, HEIGHT, 0],
    value = (x: number, _y: number, z: number) => x / 40 + z,
) {
    const sizes: Cards = { NAXIS1: width, NAXIS2: height };
    if (depth) sizes.NAXIS3 = depth;
    const header = Object.entries({
        SIMPLE: 'T',
        BITPIX: -32,
        NAXIS: depth ? 3 : 2,
        ...sizes,
        ...SKY,
        ...cards,
    }).map(([key, card]) =>
        `${key.padEnd(8)}= ${typeof card === 'number' || card === 'T' ? String(card).padStart(20) : `'${card}'`}`.padEnd(
            80,
        ),
    );
    const text = [...header, 'END'.padEnd(80)].join('');
    const numPixels = width * height * (depth || 1);
    const data = Buffer.alloc(Math.ceil((numPixels * 4) / 2880) * 2880);
    for (let i = 0; i < numPixels; i++) {
        const x = i % width;
        const y = Math.floor(i / width) % height;
        data.writeFloatBE(value(x, y, Math.floor(i / width / height)), i * 4);
    }
    writeFileSync(
        path.join(folder, name),
        Buffer.concat([
            Buffer.from(text.padEnd(Math.ceil(text.length / 2880) * 2880)),
            data,
        ]),
    );
}

const inBrowser = () => path.relative(cartaTopLevelFolder, folder);

const append = (page: Page, name: string) =>
    page.evaluate(
        ([folder, name]) =>
            (window as any).app.appendFile(folder, name, '', false, true, true),
        [inBrowser(), name],
    );

/** Opens CARTA with one of the images. */
async function start(page: Page, name: string) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await page.evaluate(() =>
        (window as any).app.fileBrowserStore.hideFileBrowser(),
    );
    await append(page, name);
    return carta;
}

/** Runs a function in the page, with the store of the application. */
const run = <T>(page: Page, action: (app: any) => T): Promise<T> =>
    page.evaluate(`(${action.toString()})(window.app)`) as Promise<T>;

test.describe('Problems that users have reported', () => {
    test.beforeAll(() => {
        // The server of the tests can read the folder of the test images.
        folder = mkdtempSync(
            path.join(path.dirname(fixtureFolder), 'reported-'),
        );
        const cube = [WIDTH, HEIGHT, 12];
        write('image.fits');
        write(
            'fine.fits',
            {
                CDELT1: -0.25 / 3600,
                CDELT2: 0.25 / 3600,
                CRPIX1: 121,
                CRPIX2: 101,
            },
            [240, 200, 0],
        );
        write('cube.fits', FREQUENCY, cube);
        write('cube2.fits', { ...FREQUENCY, CRVAL3: 2e11 }, cube);
        write('no-rest-frequency.fits', axis('FREQ', 1e11, 1e9, 'Hz'), cube);
        write(
            'velocity.fits',
            { ...axis('VRAD', 1e6, 5e5, 'm/s'), RESTFRQ: 1.02e11 },
            cube,
        );
        write(
            'velocity-km.fits',
            { ...axis('VRAD', 1e3, 5e2, 'km/s'), RESTFRQ: 1.02e11 },
            cube,
        );
        write('megajansky.fits', { ...FREQUENCY, BUNIT: 'MJy/beam' }, cube);
        write('rotated.fits', { PC1_1: 0, PC1_2: -1, PC2_1: 1, PC2_2: 0 });
        write(
            'frequency-x.fits',
            {
                CTYPE1: 'FREQ',
                CRVAL1: 1e11,
                CRPIX1: 1,
                CDELT1: 1e8,
                CUNIT1: 'Hz',
                RESTFRQ: 1.02e11,
                SPECSYS: 'LSRK',
                CTYPE3: 'RA---SIN',
                CRVAL3: 150,
                CRPIX3: 2,
                CDELT3: -0.0001,
                CUNIT3: 'deg',
            },
            [WIDTH, HEIGHT, 4],
        );
        const rows = Array.from(
            { length: 40 },
            (_, i) =>
                `<TR><TD>${150 + i / 9000}</TD><TD>40</TD><TD>${(7 * i) % 40}</TD><TD>Source ${String(i).padStart(2, '0')}</TD></TR>`,
        );
        writeFileSync(
            path.join(folder, 'catalog.vot'),
            `<?xml version="1.0"?><VOTABLE version="1.3"><RESOURCE><TABLE><FIELD name="ra" datatype="double" unit="deg"/><FIELD name="dec" datatype="double" unit="deg"/><FIELD name="value" datatype="double"/><FIELD name="name" datatype="char" arraysize="*"/><DATA><TABLEDATA>${rows.join('')}</TABLEDATA></DATA></TABLE></RESOURCE></VOTABLE>`,
        );
    });
    test.afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test('Turning off automatic pixel bounds of a zoomed histogram keeps the bounds of the data', async ({
        page,
    }) => {
        const carta = await start(page, 'image.fits');
        await carta.selectMenuItem('Widgets', 'Histogram Widget');
        const widget = (page: Page) =>
            run(page, (app) => {
                const [widget] = [
                    ...app.widgetsStore.histogramWidgets.values(),
                ];
                return [widget.currentMinPix, widget.currentMaxPix];
            });
        await expect
            .poll(async () => (await widget(page))[1])
            .toBeGreaterThan(2.9);
        const whole = await widget(page);
        await run(page, (app) => {
            const [widget] = [...app.widgetsStore.histogramWidgets.values()];
            widget.setXBounds(0, 1);
        });
        await page.waitForTimeout(300);
        await run(page, (app) => {
            const [widget] = [...app.widgetsStore.histogramWidgets.values()];
            widget.setAutoBounds(false);
        });
        expect(await widget(page)).toEqual(whole);
    });

    test.describe('PV generator', () => {
        const generate = (page: Page) =>
            page.getByRole('button', { name: 'Generate', exact: true });
        const draw = (page: Page, points: [number, number][]) =>
            page.evaluate((points) => {
                const { activeFrame, widgetsStore } = (window as any).app;
                const region =
                    points.length > 2
                        ? activeFrame.regionSet.addPolylineRegion(
                              points.map(([x, y]) => ({ x, y })),
                          )
                        : activeFrame.regionSet.addLineRegion(
                              points.map(([x, y]) => ({ x, y })),
                          );
                const [widget] = [...widgetsStore.pvGeneratorWidgets.values()];
                widget.setFileId(activeFrame.frameInfo.fileId);
                widget.setRegionId(
                    activeFrame.frameInfo.fileId,
                    region.regionId,
                );
            }, points);

        test('makes an image along a polyline whose first segment is outside the image', async ({
            page,
        }) => {
            const carta = await start(page, 'cube.fits');
            await carta.selectMenuItem('Widgets', 'PV Generator');
            await draw(page, [
                [-40, 50],
                [-20, 50],
                [100, 50],
            ]);
            await generate(page).click();
            await expect
                .poll(() => run(page, (app) => app.frames.length))
                .toBe(2);
        });

        test('can be used again after another image is chosen, and not for an image with one channel', async ({
            page,
        }) => {
            const carta = await start(page, 'cube.fits');
            await append(page, 'cube2.fits');
            await append(page, 'image.fits');
            await carta.selectMenuItem('Widgets', 'PV Generator');
            const choose = (index: number) =>
                page.evaluate((index) => {
                    const { frames, updateActiveImageByFrame, widgetsStore } = (
                        window as any
                    ).app;
                    updateActiveImageByFrame(frames[index]);
                    const region = frames[index].regionSet.addLineRegion([
                        { x: 10, y: 50 },
                        { x: 100, y: 50 },
                    ]);
                    const [widget] = [
                        ...widgetsStore.pvGeneratorWidgets.values(),
                    ];
                    widget.setFileId(frames[index].frameInfo.fileId);
                    widget.setRegionId(
                        frames[index].frameInfo.fileId,
                        region.regionId,
                    );
                }, index);
            await choose(0);
            await expect(generate(page)).toBeEnabled();
            await run(page, (app) => {
                const [widget] = [
                    ...app.widgetsStore.pvGeneratorWidgets.values(),
                ];
                widget.setSpectralRange({ min: 101, max: 101 });
            });
            await expect(generate(page)).toBeDisabled();
            await choose(1);
            await expect(generate(page)).toBeEnabled();
            await choose(2);
            await expect(generate(page)).toBeDisabled();
        });

        test('estimates the same size for a velocity axis, and takes only whole widths up to 20', async ({
            page,
        }) => {
            const carta = await start(page, 'cube.fits');
            await carta.selectMenuItem('Widgets', 'PV Generator');
            await draw(page, [
                [10, 50],
                [100, 50],
            ]);
            const size = () =>
                run(page, (app) => {
                    const [widget] = [
                        ...app.widgetsStore.pvGeneratorWidgets.values(),
                    ];
                    return widget.estimatedCubeSize;
                });
            const inFrequency = await size();
            await run(page, (app) => {
                const [widget] = [
                    ...app.widgetsStore.pvGeneratorWidgets.values(),
                ];
                widget.setSpectralCoordinate('Radio velocity (km/s)');
            });
            expect(await size()).toBe(inFrequency);

            const width = page
                .locator('.bp6-form-group', { hasText: /^Average width/ })
                .getByRole('spinbutton')
                .first();
            await width.fill('5');
            await width.press('Tab');
            await width.fill('25');
            await expect(width).toHaveValue('25');
            await width.press('Tab');
            await expect(width).toHaveValue('5');
            await width.fill('2.5');
            await width.press('Tab');
            await expect(width).toHaveValue('3');
        });

        test('shows no value for a blank pixel of a preview', async ({
            page,
        }) => {
            const carta = await start(page, 'cube.fits');
            await carta.selectMenuItem('Widgets', 'PV Generator');
            await draw(page, [
                [10, 50],
                [110, 50],
            ]);
            await run(page, (app) => {
                const region = app.activeFrame.regionSet.addRectangularRegion(
                    { x: 60, y: 50 },
                    20,
                    20,
                );
                const [widget] = [
                    ...app.widgetsStore.pvGeneratorWidgets.values(),
                ];
                widget.setPreviewRegionId(region.regionId);
            });
            await page.getByRole('button', { name: 'Start preview' }).click();
            const value = (x: number) =>
                page.evaluate((x) => {
                    const [frame] = [
                        ...(window as any).app.previewFrames.values(),
                    ];
                    if (!frame) return 'none';
                    frame.setCursorPosition({ x, y: 5 });
                    return String(frame.previewCursorValue?.value);
                }, x);
            await expect.poll(() => value(2)).toBe('NaN');
            expect(Number(await value(50))).toBeGreaterThan(0);
        });
    });

    test('The switch of the moment generator that keeps images shows its state', async ({
        page,
    }) => {
        const carta = await start(page, 'cube.fits');
        await carta.selectMenuItem('Widgets', [
            'Profiles',
            'Spectral Profiler',
        ]);
        const dialog = page.getByTestId('moment-generator-button').last();
        const keep = page.getByLabel('Keep previous moment image(s)');
        await dialog.click();
        await expect(keep).not.toBeChecked();
        await run(page, (app) =>
            [...app.widgetsStore.spectralProfileWidgets.values()]
                .at(-1)
                .setKeep(true),
        );
        await expect(keep).toBeChecked();
    });

    test('A matched image keeps its view when it is unmatched, and gets the value of a frozen cursor', async ({
        page,
    }) => {
        await start(page, 'image.fits');
        await append(page, 'fine.fits');
        await run(page, (app) => {
            app.frames[0].setZoom(3);
            app.frames[0].setCursorPosition({ x: 30, y: 40 });
            app.setCursorFrozen(true);
        });
        await page.waitForTimeout(500);
        await run(page, (app) =>
            app.setSpatialMatchingEnabled(app.frames[1], true),
        );
        await expect
            .poll(() => run(page, (app) => app.frames[1].isCursorValueCurrent))
            .toBe(true);
        const width = () =>
            run(page, (app) => {
                const { xMin, xMax } = app.frames[1].requiredFrameView;
                return xMax - xMin;
            });
        const matched = await width();
        await run(page, (app) =>
            app.setSpatialMatchingEnabled(app.frames[1], false),
        );
        expect(await width()).toBeCloseTo(matched, 3);
    });

    test('The spectral text of a channel is right for each kind of axis', async ({
        page,
    }) => {
        await start(page, 'no-rest-frequency.fits');
        const info = () =>
            run(page, (app) => ({ ...app.activeFrame.spectralInfo }));
        expect(await info()).toMatchObject({
            spectralString: 'Frequency (LSRK): 100.0000 GHz',
            velocityString: '',
        });

        await append(page, 'frequency-x.fits');
        await run(page, (app) =>
            app.activeFrame.setCursorPosition({ x: 60, y: 50 }),
        );
        await expect
            .poll(async () => (await info()).spectralString)
            .toContain('106.0000 GHz');

        await append(page, 'velocity.fits');
        await run(page, (app) => {
            const map = app.channelMapStore;
            map.setChannelMapEnabled(true);
            map.setShowFrequencyString(true);
            map.setShowVelocityString(true);
        });
        const label = page.locator('.channel-map-label-span').first();
        await expect(label).toContainText('101.6598 GHz');
        await expect(label).toContainText('1000.0000 km/s');
    });

    test('The conversion to K does not depend on the unit of the velocity axis', async ({
        page,
    }) => {
        await start(page, 'velocity.fits');
        await append(page, 'velocity-km.fits');
        const [inM, inKm] = await run(page, (app) =>
            app.frames.map((frame: any) => frame.intensityConfig.freqGHz[0]),
        );
        expect(inM).toBeCloseTo(101.65976, 4);
        expect(inKm).toBeCloseTo(inM, 9);
        await append(page, 'megajansky.fits');
        const carta = new PlaywrightDevPage(page);
        await carta.selectMenuItem('Widgets', [
            'Profiles',
            'Spectral Profiler',
        ]);
        expect(
            await run(
                page,
                (app) =>
                    [...app.widgetsStore.spectralProfileWidgets.values()].at(-1)
                        .intensityOptions[0],
            ),
        ).toBe('MJy/beam');
    });

    for (const [name, add, from] of [
        [
            'point',
            (regions: any) => regions.addAnnPointRegion({ x: 40, y: 60 }),
            [40, 60],
        ],
        [
            'compass',
            (regions: any) =>
                regions.addRegionAsync(16, [
                    { x: 40, y: 60 },
                    { x: 20, y: 20 },
                ]),
            [40, 60],
        ],
        [
            'ruler',
            (regions: any) =>
                regions.addRegionAsync(14, [
                    { x: 40, y: 60 },
                    { x: 60, y: 40 },
                ]),
            [50, 50],
        ],
    ] as const)
        test(`A region can be drawn from a ${name} annotation`, async ({
            page,
        }) => {
            await start(page, 'image.fits');
            await page.evaluate(
                `(${add.toString()})(window.app.activeFrame.regionSet)`,
            );
            const canvas = page
                .locator('.region-stage > .konvajs-content > canvas')
                .first();
            const at = (x: number, y: number) =>
                page.evaluate(
                    ([x, y]) => {
                        const { activeFrame: frame } = (window as any).app;
                        const { xMin, xMax, yMin, yMax } =
                            frame.requiredFrameView;
                        return {
                            x:
                                ((x + 0.5 - xMin) / (xMax - xMin)) *
                                frame.renderWidth,
                            y:
                                ((yMax - y - 0.5) / (yMax - yMin)) *
                                frame.renderHeight,
                        };
                    },
                    [x, y],
                );
            const before = await run(page, (app) =>
                app.activeFrame.regionSet.regions[1].controlPoints.map(
                    ({ x, y }: any) => [x, y],
                ),
            );
            await page.getByTestId('rectangle-region-shortcut-button').click();
            await canvas.dragTo(canvas, {
                sourcePosition: await at(...from),
                targetPosition: await at(70, 30),
            });
            await expect
                .poll(() =>
                    run(
                        page,
                        (app) => app.activeFrame.regionSet.regions.length,
                    ),
                )
                .toBe(3);
            expect(
                await run(page, (app) =>
                    app.activeFrame.regionSet.regions[1].controlPoints.map(
                        ({ x, y }: any) => [x, y],
                    ),
                ),
            ).toEqual(before);
        });

    test('A world coordinate moves a region in an image that is rotated by 90 degrees', async ({
        page,
    }) => {
        await start(page, 'rotated.fits');
        await run(page, (app) => {
            const { regionSet } = app.activeFrame;
            regionSet.setFocusedRegion(
                regionSet.addPointRegion({ x: 60, y: 50 }),
            );
            app.dialogStore.showDialog('region-dialog');
        });
        const before = await run(page, (app) => ({
            ...app.activeFrame.regionSet.regions[1].center,
        }));
        const dialog = page.locator('.region-dialog');
        await dialog.getByRole('radiogroup').getByText('World').click();
        const x = dialog.getByPlaceholder('X WCS coordinate').first();
        await x.fill('10:00:00.5');
        await x.press('Enter');
        await expect
            .poll(() =>
                run(
                    page,
                    (app) => app.activeFrame.regionSet.regions[1].center.y,
                ),
            )
            .not.toBeCloseTo(before.y, 1);
    });

    test('A catalog goes back to the order of the file, and takes a filter after one without matches', async ({
        page,
    }) => {
        await start(page, 'image.fits');
        await page.evaluate(
            ([folder]) =>
                (window as any).app.appendCatalog(folder, 'catalog.vot', 50),
            [inBrowser()],
        );
        const second = page.getByTestId('filterable-table-1-2');
        await expect(second).toHaveText('7');
        const header = page.getByTestId('filterable-table-header-2').last();
        await header.click();
        await expect(second).toHaveText('1');
        await header.click();
        await expect(second).toHaveText('38');
        await header.click();
        await expect(second).toHaveText('7');

        const filter = page
            .getByTestId('filterable-table-filter-input-3')
            .last();
        const visible = () =>
            run(
                page,
                (app) =>
                    [...app.catalogStore.catalogProfileStores.values()][0].rows
                        .visibleRowCount,
            );
        await filter.fill('Star');
        await page.getByTestId('catalog-filter-button').click();
        await expect.poll(visible).toBe(0);
        await filter.fill('Source 1');
        await page.getByTestId('catalog-filter-button').click();
        await expect.poll(visible).toBe(10);
    });

    test('Image fitting ignores locked values when the initial values are automatic', async ({
        page,
    }) => {
        await start(page, 'image.fits');
        expect(
            await run(page, (app) => {
                const store = app.imageFittingStore;
                const isDisabled = [store.isFitDisabled];
                store.setIsAutoInitVal(false);
                const [component] = store.components;
                component.setCenterX(60);
                component.setCenterY(50);
                component.setAmplitude(1);
                component.setFwhmX(5);
                component.setFwhmY(5);
                component.setPa(0);
                component.setFixedParams([true, true, true, true, true, true]);
                isDisabled.push(store.isFitDisabled);
                store.setIsAutoInitVal(true);
                isDisabled.push(store.isFitDisabled);
                return isDisabled;
            }),
        ).toEqual([false, true, false]);
    });

    test('Data from the histogram of the contour dialog has the name of the image', async ({
        page,
    }) => {
        await start(page, 'image.fits');
        await run(page, (app) => app.dialogStore.showDialog('contour-dialog'));
        const plot = page
            .locator('.contour-dialog .line-plot-component')
            .first();
        await plot.hover();
        const download = page.waitForEvent('download');
        await plot.locator('.bp6-icon-th').click();
        expect((await download).suggestedFilename()).toMatch(
            /^image\.fits-channel_?.?0/,
        );
    });

    test('The step buttons of the animator are disabled during the playback', async ({
        page,
    }) => {
        const carta = await start(page, 'cube.fits');
        await carta.selectMenuItem('Widgets', 'Animator Widget');
        const buttons = ['first', 'previous', 'next', 'last'].map((name) =>
            page.getByTestId(`animator-${name}-button`),
        );
        await page.getByTestId('animator-play-stop-button').click();
        for (const button of buttons) await expect(button).toBeDisabled();
        await page.getByTestId('animator-play-stop-button').click();
        for (const button of buttons) await expect(button).toBeEnabled();
    });

    test('The value at the cursor follows the channel while a region with an area is selected', async ({
        page,
    }) => {
        await start(page, 'cube.fits');
        const cursor = () =>
            run(page, ({ activeFrame }) => ({
                channel: activeFrame.cursorValue.channel,
                isCurrent: activeFrame.isCursorValueCurrent,
            }));
        await expect.poll(cursor).toEqual({ channel: 0, isCurrent: true });
        await run(page, ({ activeFrame }) => {
            const region = activeFrame.regionSet.addEllipticalRegion(
                { x: 30, y: 30 },
                { x: 10, y: 5 },
            );
            activeFrame.regionSet.setFocusedRegion(region);
        });
        await run(page, ({ activeFrame }) =>
            activeFrame.setChannels(1, activeFrame.chosen.stokes, true),
        );
        await expect.poll(cursor).toEqual({ channel: 1, isCurrent: true });
    });

    test('A notice tells the user which stored preference a script changes', async ({
        page,
    }) => {
        await start(page, 'image.fits');
        const notice = page.getByText('A script changed your preferences.');
        await run(page, (app) =>
            app.scripting.setPreference('regionLineWidth', 5, {
                isSessionOnly: true,
            }),
        );
        await run(page, (app) =>
            app.scripting.resetPreferences(['regionLineWidth'], {
                isSessionOnly: true,
            }),
        );
        await expect(notice).toHaveCount(0);
        await run(page, (app) =>
            app.scripting.setPreference('regionLineWidth', 4),
        );
        await expect(notice).toHaveText(
            /Region: line width, from [\d.]+ to 4$/,
        );
    });

    test('Overlays get their colors when the color maps load after them', async ({
        page,
    }) => {
        // Holds the picture of the color maps back.
        await page.addInitScript(() => {
            const held: (() => void)[] = [];
            (window as any).loadColorMaps = () =>
                held.forEach((load) => load());
            const src = Object.getOwnPropertyDescriptor(
                HTMLImageElement.prototype,
                'src',
            )!;
            Object.defineProperty(HTMLImageElement.prototype, 'src', {
                ...src,
                set(url: string) {
                    const load = () => src.set!.call(this, url);
                    if (url.includes('allmaps')) held.push(load);
                    else load();
                },
            });
        });
        writeFileSync(
            path.join(folder, 'sources.vot'),
            `<?xml version="1.0"?>
<VOTABLE version="1.4" xmlns="http://www.ivoa.net/xml/VOTable/v1.3"><RESOURCE>
<COOSYS ID="sky" system="ICRS"/><TABLE>
<FIELD name="RA" datatype="double" unit="deg" ucd="pos.eq.ra;meta.main" ref="sky"/>
<FIELD name="Dec" datatype="double" unit="deg" ucd="pos.eq.dec;meta.main" ref="sky"/>
<FIELD name="Flux" datatype="double" unit="Jy"/>
<DATA><TABLEDATA>
<TR><TD>150</TD><TD>40</TD><TD>1</TD></TR>
<TR><TD>150.002</TD><TD>40.002</TD><TD>2</TD></TR>
<TR><TD>149.998</TD><TD>39.998</TD><TD>3</TD></TR>
</TABLEDATA></DATA></TABLE></RESOURCE></VOTABLE>`,
        );
        await start(page, 'image.fits');
        await page.evaluate(async (folder) => {
            const { app } = window as any;
            const { activeFrame: frame, catalogStore } = app;
            frame.contourConfig.setContourConfiguration([0.8, 1.5, 2.2], 0, 1);
            frame.contourConfig.setColormapEnabled(true);
            frame.applyContours();
            frame.vectorOverlayConfig.setColormapEnabled(true);
            frame.applyVectorOverlay();
            const id = await app.appendCatalog(folder, 'sources.vot', 50);
            const display = catalogStore.getCatalogDisplayStore(id);
            display.setCatalogShape(2);
            display.setColorMapColumn('Flux');
            await catalogStore.plotImageOverlay(id);
        }, inBrowser());
        /** Whether each overlay is drawn, and in color. */
        const overlays = () =>
            page.evaluate(() =>
                ['contour', 'vector-overlay', 'catalog'].map((name) => {
                    const canvas = document.querySelector<HTMLCanvasElement>(
                        `#${name}-canvas`,
                    );
                    if (!canvas?.width) return `${name}: nothing`;
                    const { data } = canvas
                        .getContext('2d')!
                        .getImageData(0, 0, canvas.width, canvas.height);
                    let drawn = 0;
                    let colored = 0;
                    for (let i = 0; i < data.length; i += 4) {
                        const rgb = data.slice(i, i + 3);
                        if (data[i + 3]) drawn++;
                        if (Math.max(...rgb) - Math.min(...rgb) > 50) colored++;
                    }
                    return `${name}: ${colored ? 'colored' : drawn ? 'black' : 'nothing'}`;
                }),
            );
        const each = (look: string) =>
            ['contour', 'vector-overlay', 'catalog'].map(
                (name) => `${name}: ${look}`,
            );
        await page.mouse.move(0, 0);
        await expect.poll(overlays).toEqual(each('black'));

        await page.evaluate(() => (window as any).loadColorMaps());

        await expect.poll(overlays).toEqual(each('colored'));
    });

    test('No line without pixels is between the tiles of an image', async ({
        page,
    }) => {
        // The tiles are 256 pixels wide.
        write('large.fits', {}, [1100, 800, 0], () => 1);
        await start(page, 'large.fits');
        await run(page, (app) =>
            app.preferenceStore.preferences.set('pixelGridVisible', false),
        );
        // At the zoom 4.2, the edge between two tiles is almost on a whole pixel of the screen for some centers.
        for (const zoom of [2.1, 4.2])
            for (const seventh of [2, 4, 9, 14]) {
                await page.evaluate(
                    ({ zoom, seventh }) => {
                        const [frame] = (window as any).app.frames;
                        frame.setZoom(zoom);
                        frame.setCenter(512 + seventh / 7, 400, false);
                    },
                    { zoom, seventh },
                );
                await expect
                    .poll(
                        () =>
                            page
                                .locator('#raster-canvas')
                                .evaluate((canvas: HTMLCanvasElement) => {
                                    const { width, height } = canvas;
                                    const { data } = canvas
                                        .getContext('2d')!
                                        .getImageData(0, height / 2, width, 1);
                                    return data.filter(
                                        (value, i) => i % 4 === 3 && !value,
                                    ).length;
                                }),
                        { message: `zoom ${zoom}, center ${seventh}` },
                    )
                    .toBe(0);
            }
    });

    test('An open file that another program writes again brings a warning, and is new when it is opened again', async ({
        page,
    }) => {
        const cube = [WIDTH, HEIGHT, 4];
        write('changing.fits', FREQUENCY, cube);
        await start(page, 'changing.fits');
        const smallest = async () => (await drawnPixels(page)).min;
        await expect.poll(smallest).toBeCloseTo(0, 0);

        write(
            'changing.fits',
            FREQUENCY,
            cube,
            (x, _y, z) => 1000 + x / 40 + z,
        );
        // The server sees it when it reads the file again.
        await run(page, (app) => app.frames[0].setChannel(2));
        await expect.poll(smallest).toBeCloseTo(1002, 0);
        // The log tells it once.
        const warnings = () =>
            run(
                page,
                (app) =>
                    app.logStore.logEntries.filter((entry: any) =>
                        entry.tags.includes('file_changed'),
                    ).length,
            );
        await expect.poll(warnings).toBe(1);
        // Nothing is asked for again by itself. The page still has the old pixels of this channel.
        await run(page, (app) => app.frames[0].setChannel(0));
        await expect
            .poll(() => run(page, (app) => app.frames[0].shownChannel))
            .toBe(0);
        await expect.poll(smallest).toBeCloseTo(0, 0);

        await run(page, (app) => app.closeFile(app.frames[0]));
        await append(page, 'changing.fits');
        await expect.poll(smallest).toBeCloseTo(1000, 0);
    });
});
