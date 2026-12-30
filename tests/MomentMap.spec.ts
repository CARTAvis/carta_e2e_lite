import { copyFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { test, expect } from '../fixtures';
import {
    activate,
    checkMap,
    clickGenerate,
    control,
    fault,
    fixtureFolder,
    generate,
    getFrames,
    group,
    load,
    moveSettings,
    moments,
    number,
    open,
    panel,
    pixel,
    PlaywrightDevPage,
    type FrameSnapshot,
    range,
    renderedRgb,
    selectMoments,
    setSwitch,
    tags,
} from '../utilities';
import {
    changeRegionOfHeldRequest,
    recordedPoints,
    type RegionChange,
} from './helpers/heldRequest';
import { BackendLink, isEvent } from './helpers/connection';
import {
    decodeMomentCalculation,
    eventOf,
    fileIdOfResult,
    icdEvent,
} from './helpers/icd';
import { BackendGate, frontendEvent } from './helpers/workspace';

const MOMENT_TIMEOUT_MS = 90_000;
test.setTimeout(MOMENT_TIMEOUT_MS);
test.beforeEach(async ({ page }) => page.setDefaultTimeout(10_000));

test.describe('Generation', () => {
    test('Shows defaults and preserves range across tabs', async ({ page }) => {
        await open(page);
        await expect(tags(page)).toHaveText(['0']);
        await expect(control(page, 'mask-dropdown')).toHaveValue('0');
        await expect(control(page, 'spectral-range-from-input')).toHaveValue(
            '0',
        );
        await expect(control(page, 'spectral-range-to-input')).toHaveValue('4');
        await expect(control(page, 'mask-range-from-input')).toHaveValue('0');
        await expect(control(page, 'mask-range-to-input')).toHaveValue('1');
        await expect(
            panel(page).getByLabel('Keep previous moment image(s)'),
        ).not.toBeChecked();
        await range(page, 'spectral', 1, 3);
        await page.getByRole('tab', { name: 'Styling', exact: true }).click();
        await page.getByRole('tab', { name: 'Moments', exact: true }).click();
        await expect(control(page, 'spectral-range-from-input')).toHaveValue(
            '1',
        );
    });

    for (const [scenario, selected] of [
        ['selected moments', ['0', '1', '2', '3']],
        ['all moment types', moments.map((m) => m[0])],
    ] as [string, string[]][]) {
        test(`Generates ${scenario}`, async ({ page }) => {
            await open(page);
            await control(page, 'mask-dropdown').selectOption({
                label: 'Include',
            });
            await range(page, 'mask', 0, 100);
            const maps = await generate(page, selected);
            for (const tag of selected)
                await checkMap(
                    page,
                    maps.find((m: FrameSnapshot) =>
                        m.filename.includes(
                            `.moment.${moments.find((d) => d[0] === tag)![2]}`,
                        ),
                    )!,
                    tag,
                );
        });
    }
});

test.describe('Controls and Lifecycle', () => {
    test('Generate is visible when the Moments tab opens on a laptop display', async ({
        page,
    }) => {
        await page.setViewportSize({ width: 1280, height: 800 });
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await page.locator('#SpectralProfilerButton').click();
        await page.getByTestId('moment-generator-button').click();
        await expect(control(page, 'generate-button')).toBeInViewport({
            ratio: 1,
        });
    });

    test('Centers each settings section between its dividers', async ({
        page,
    }) => {
        await open(page);
        const sections = await panel(page).evaluate((element) => {
            const rects = (selector: string) =>
                [...element.querySelectorAll(selector)].map((child) =>
                    child.getBoundingClientRect(),
                );
            const dividers = rects('.bp6-divider');
            // Measure the form groups: a row that wraps several of them also
            // contains their bottom margin.
            const groups = rects('.bp6-form-group');
            return dividers.slice(0, -1).map((divider, index) => {
                const next = dividers[index + 1];
                const section = groups.filter(
                    (rect) =>
                        rect.top >= divider.bottom && rect.bottom <= next.top,
                );
                return {
                    above:
                        Math.min(...section.map((rect) => rect.top)) -
                        divider.bottom,
                    below:
                        next.top -
                        Math.max(...section.map((rect) => rect.bottom)),
                };
            });
        });
        // Spectral, mask and moments sections lie between two dividers each.
        expect(sections).toHaveLength(3);
        for (const { above, below } of sections) {
            expect(above).toBeGreaterThan(0);
            // Subpixel layout can round the two gaps differently.
            expect(Math.abs(above - below)).toBeLessThan(1);
        }
    });

    test('Disables generation without an image', async ({ page }) => {
        await new PlaywrightDevPage(page).goto();
        await page
            .getByTestId('file-browser-dialog-header-close-button')
            .click();
        await page.locator('#SpectralProfilerButton').click();
        await page.getByTestId('moment-generator-button').click();
        for (const name of [
            'image-dropdown',
            'region-dropdown',
            'mask-dropdown',
            'generate-button',
        ])
            await expect(control(page, name)).toBeDisabled();
    });

    test('Selects, searches, removes, and clears moments', async ({ page }) => {
        await open(page);
        await selectMoments(
            page,
            moments.map((m) => m[0]),
        );
        await panel(page).getByRole('textbox').fill('1');
        await expect(
            page.getByRole('menuitem').filter({ hasText: /^1/ }),
        ).toHaveText([
            '1: Intensity weighted coordinate',
            '10: Minimum value of the spectrum',
            '11: Coordinate of the minimum value of the spectrum',
        ]);
        await page
            .getByRole('menuitem', {
                name: '1: Intensity weighted coordinate',
                exact: true,
            })
            .click();
        await expect(tags(page)).toHaveCount(12);
        await panel(page).getByRole('textbox').fill('-1');
        await expect(
            page.getByRole('menuitem').filter({ hasText: /^-1/ }),
        ).toHaveCount(1);
        await panel(page).getByRole('textbox').fill('no-match');
        await expect(
            page.getByRole('menuitem').filter({ hasText: /^-?\d+:/ }),
        ).toHaveCount(0);
        await panel(page).getByRole('textbox').press('Escape');
        await panel(page)
            .getByRole('button', { name: 'Remove tag' })
            .first()
            .click();
        await expect(tags(page)).toHaveCount(11);
        await control(page, 'clear-select-button').click();
        await expect(tags(page)).toHaveCount(0);
        await selectMoments(page, ['0']);
        await expect(tags(page)).toHaveText(['0']);
    });

    test('Disables generation with no selected moments', async ({ page }) => {
        await open(page);
        const before = await getFrames(page);
        await control(page, 'clear-select-button').click();
        await expect(tags(page)).toHaveCount(0);
        await expect(control(page, 'generate-button')).toBeDisabled();
        expect(await getFrames(page)).toEqual(before);
        await selectMoments(page, ['0']);
        await expect(tags(page)).toHaveText(['0']);
        await expect(control(page, 'generate-button')).toBeEnabled();
    });

    for (const [from, to] of [
        [1, 3],
        [3, 1],
        [0, 0],
        [4, 4],
    ])
        test(`generates from channels ${from} to ${to}`, async ({ page }) => {
            await open(page);
            await range(page, 'spectral', from, to);
            const [map] = await generate(page, ['0']);
            const low = Math.min(from, to),
                high = Math.max(from, to);
            await checkMap(
                page,
                map,
                '0',
                [1, 2, 4, 8, 16].slice(low, high + 1),
                [0, 1, 2, 3, 4].slice(low, high + 1),
            );
        });

    for (const [mode, from, to, expected] of [
        ['None', 3, 12, [1, 2, 4, 8, 16]],
        ['Include', 3, 12, [2, 4, 8]],
        ['Exclude', 3, 12, [1, 2, 8, 16]],
        ['Include', 12, 3, [2, 4, 8]],
        ['Include', -100, 100, [1, 2, 4, 8, 16]],
        ['Include', 100, 200, []],
        ['Include', 6, 6, [4]],
    ] as const)
        test(`${mode} mask from ${from} to ${to}`, async ({ page }) => {
            await open(page);
            await control(page, 'mask-dropdown').selectOption({ label: mode });
            await range(page, 'mask', from, to);
            const [map] = await generate(page, ['0']);
            await checkMap(page, map, '0', [...expected]);
        });

    test('Rejects invalid bounds and clamps channels', async ({ page }) => {
        await open(page);
        for (const kind of ['spectral', 'mask'] as const) {
            for (const invalid of ['', 'NaN', 'Infinity']) {
                await number(
                    control(page, `${kind}-range-from-input`),
                    invalid,
                );
                const values = await page.evaluate((kind) => {
                    const w = (
                        window as any
                    ).app.widgetsStore.spectralProfileWidgets.get(
                        'spectral-profiler-0',
                    );
                    return kind === 'spectral'
                        ? [...w.channelValueRange]
                        : [...w.maskRange];
                }, kind);
                expect(values.every(Number.isFinite)).toBe(true);
            }
        }
        await range(page, 'spectral', -100, 100);
        await range(page, 'mask', 0, 100);
        const [map] = await generate(page, ['0']);
        await checkMap(page, map, '0');
    });

    test('Keeps pinned source while Active follows image', async ({ page }) => {
        await open(page);
        await load(page, 'iquv.fits', true);
        await expect(control(page, 'file-info')).toContainText('cube.fits');
        await control(page, 'image-dropdown').selectOption({ label: 'Active' });
        await expect(control(page, 'file-info')).toContainText('iquv.fits');
        await activate(page, 'cube.fits');
        await expect(control(page, 'file-info')).toContainText('cube.fits');
        await page
            .locator('[data-testid$="-image-name"]')
            .filter({ hasText: 'iquv.fits' })
            .click({ button: 'right', force: true });
        await page
            .getByRole('menuitem', { name: 'Close image', exact: true })
            .click();
        await expect(
            control(page, 'image-dropdown').locator('option'),
        ).toHaveCount(2);
        await expect(control(page, 'generate-button')).toBeEnabled();
    });

    test('Retains and replaces maps per source', async ({ page }) => {
        await open(page);
        const [a] = await generate(page, ['0']);
        const [b] = await generate(page, ['8']);
        expect((await getFrames(page)).map((f: any) => f.id)).not.toContain(
            a.id,
        );
        await setSwitch(page, 'Keep previous moment image(s)', true);
        const [c] = await generate(page, ['10'], 'cube.fits', true);
        expect((await getFrames(page)).map((f: any) => f.id)).toEqual(
            expect.arrayContaining([b.id, c.id]),
        );
        await load(page, 'iquv.fits', true);
        {
            const option = await control(page, 'image-dropdown')
                .locator('option')
                .filter({ hasText: 'iquv.fits' })
                .getAttribute('value');
            await control(page, 'image-dropdown').selectOption(option!);
        }
        await setSwitch(page, 'Keep previous moment image(s)', false);
        const [other] = await generate(page, ['0'], 'iquv.fits');
        await control(page, 'image-dropdown').selectOption({
            label: '0: cube.fits',
        });
        await generate(page, ['0']);
        const remaining = (await getFrames(page)).map((f: any) => f.id);
        expect(remaining).toContain(other.id);
        expect(remaining).not.toContain(b.id);
        expect(remaining).not.toContain(c.id);
    });

    test('Matches new maps only when enabled', async ({ page }) => {
        await open(page);
        await setSwitch(page, 'Auto spatial matching', false);
        const [unmatched] = await generate(page, ['0']);
        expect(unmatched.matching).toBeNull();
        await setSwitch(page, 'Keep previous moment image(s)', true);
        await setSwitch(page, 'Auto spatial matching', true);
        const [matched] = await generate(page, ['8'], 'cube.fits', true);
        expect(matched.matching).toBe(0);
        const unmatchedFrame = (await getFrames(page)).find(
            (f) => f.id === unmatched.id,
        );
        expect(unmatchedFrame).toBeTruthy();
        expect(unmatchedFrame!.matching).toBeNull();
        await control(page, 'image-dropdown').selectOption({ label: 'Active' });
        await expect(
            panel(page).getByLabel('Auto spatial matching'),
        ).toHaveCount(0);
    });

    test('Disables generation for 2D images', async ({ page }) => {
        await open(page, 'single.fits');
        await expect(control(page, 'generate-button')).toBeDisabled();
        await expect(control(page, 'spectral-range-from-input')).toHaveCount(0);
        await load(page, 'cube.fits', true);
        // Loading a cube switches CARTA to its 3D layout, which hides the
        // moment generator panel opened for the single-channel image.
        await page.getByTestId('moment-generator-button').click();
        await expect(panel(page)).toBeVisible();
        await control(page, 'image-dropdown').selectOption({
            label: '1: cube.fits',
        });
        await generate(page, ['0']);
        await control(page, 'image-dropdown').selectOption({ label: 'Active' });
        await expect(control(page, 'generate-button')).toBeDisabled();
    });

    test('Blocks generation during animation', async ({ page }) => {
        await open(page);
        await moveSettings(page, 100, 400);
        await page.getByTestId('animator-0-header-title').click();
        await page.getByTestId('animator-play-stop-button').click();
        await expect(control(page, 'generate-button')).toBeDisabled();
        await page.getByTestId('animator-play-stop-button').click();
        await expect(control(page, 'generate-button')).toBeEnabled();
    });

    test('Regenerates after closing a moment map', async ({
        page,
    }, testInfo) => {
        await open(page);
        const [map] = await generate(page, ['0']);
        await checkMap(page, map, '0');
        await page.getByTestId('viewer-div').screenshot({
            path: testInfo.outputPath('moment-map-generated.png'),
        });
        const rgb = await renderedRgb(page);
        expect(rgb[3]).toBeGreaterThan(0);
        await page
            .locator('[data-testid$="-image-name"]')
            .filter({ hasText: map.filename })
            .click({ button: 'right', force: true });
        await page
            .getByRole('menuitem', { name: 'Close image', exact: true })
            .click();
        await expect.poll(async () => (await getFrames(page)).length).toBe(1);
        const [again] = await generate(page, ['0']);
        await checkMap(page, again, '0');
        const sourceFrame = (await getFrames(page)).find(
            (f) => f.filename === 'cube.fits',
        );
        expect(sourceFrame).toBeTruthy();
        expect(sourceFrame!.channels).toBe(5);
    });

    test('Selects and generates with keyboard', async ({ page }) => {
        await open(page);
        await control(page, 'clear-select-button').click();
        const input = panel(page).getByRole('textbox');
        await input.fill('8');
        await input.press('ArrowDown');
        await input.press('Enter');
        await input.press('Escape');
        await expect(tags(page)).toHaveText(['8']);
        await control(page, 'generate-button').focus();
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await getFrames(page)).length).toBe(2);
        const map = (await getFrames(page)).find((f) =>
            f.filename.includes('.moment.maximum'),
        );
        await checkMap(page, map!, '8');
    });
});

test.describe('Regions and Spectral Settings', () => {
    for (const [name, type, points] of [
        [
            'rectangle',
            3,
            [
                { x: 8, y: 8 },
                { x: 6, y: 6 },
            ],
        ],
        [
            'ellipse',
            4,
            [
                { x: 8, y: 8 },
                { x: 3, y: 3 },
            ],
        ],
        [
            'polygon',
            6,
            [
                { x: 5, y: 5 },
                { x: 11, y: 5 },
                { x: 8, y: 11 },
            ],
        ],
    ] as const)
        test(`crops map to ${name} region`, async ({ page }) => {
            const fixtureDirectory =
                process.env.MOMENT_FIXTURE_DIRECTORY ?? fixtureFolder;
            const isEllipse = name === 'ellipse';
            const source = isEllipse
                ? `cube-${randomUUID()}.fits`
                : 'cube.fits';
            const temporarySourcePath = isEllipse
                ? path.join(fixtureDirectory, source)
                : undefined;
            if (temporarySourcePath) {
                copyFileSync(
                    path.join(fixtureDirectory, 'cube.fits'),
                    temporarySourcePath,
                );
            }

            try {
                await open(page, source);
                await new PlaywrightDevPage(page).fillSnippetInput(
                    `const r=await app.frames[0].regionSet.addRegionAsync(${type}, ${JSON.stringify(points)}, 0, 'Moment ROI'); app.frames[0].regionSet.setFocusedRegion(r);`,
                );
                await expect(
                    control(page, 'region-dropdown').locator('option', {
                        hasText: 'Moment ROI',
                    }),
                ).toHaveCount(1);
                await control(page, 'region-dropdown').selectOption({
                    label: 'Moment ROI',
                });
                let maps;
                try {
                    maps = await generate(page, ['0'], source);
                } catch (error) {
                    const sourceFrame = (await getFrames(page)).find(
                        (frame) => frame.filename === source,
                    );
                    expect(sourceFrame).toBeTruthy();
                    expect(sourceFrame!.requesting).toBe(false);
                    expect(sourceFrame!.moments).toEqual([]);
                    maps = await generate(page, ['0'], source);
                }
                const [map] = maps;
                expect(map.width).toBeGreaterThan(1);
                expect(map.height).toBeGreaterThan(1);
                expect(map.width).toBeLessThan(16);
                expect(map.height).toBeLessThan(16);
                const crpix = map.headers.find((h) => h.name === 'CRPIX1');
                expect(crpix).toBeTruthy();
                expect(Number(crpix!.value)).toBeLessThan(8);
                await activate(page, map.filename);
                const x = Math.floor(map.width / 2),
                    y = Math.floor(map.height / 2);
                expect(Number.isFinite(await pixel(page, x, y))).toBe(true);
            } finally {
                if (temporarySourcePath) {
                    rmSync(temporarySourcePath, { force: true });
                }
            }
        });

    test('Adds a region after moments of a MIRIAD image', async ({
        page,
    }, testInfo) => {
        // The value of a pixel is x + y / 2 + 10 * channel. The backend needs
        // more open files for a large region, so it covers most of the image.
        const source = 'moment-cube.miriad';
        await open(page, source);
        const [map] = await generate(page, ['0'], source);
        await new PlaywrightDevPage(page).fillSnippetInput(
            `const r=await app.frames[0].regionSet.addRegionAsync(3, [{x: 47.5, y: 47.5}, {x: 80, y: 80}], 0, 'After moments'); app.frames[0].regionSet.setFocusedRegion(r);`,
        );
        const alert = page.getByRole('alertdialog');
        const spectrum = async () => {
            if (await alert.isVisible()) return await alert.innerText();
            return page.evaluate(() => {
                const app = (window as any).app;
                const mean = 4; // CARTA.StatsType.Mean
                const region = app.frames[0].regionSet.regions.find(
                    (r: any) => r.name === 'After moments',
                );
                const profile = app.spectralProfiles
                    .get(app.frames[0].frameInfo.fileId)
                    ?.get(region?.regionId)
                    ?.getProfile('z', mean);
                return profile?.progress === 1
                    ? Array.from(profile.values as number[], (v) =>
                          Number(v.toFixed(3)),
                      )
                    : undefined;
            });
        };
        await expect.poll(spectrum).toEqual([71.25, 81.25, 91.25]);
        await expect(alert).toHaveCount(0);

        await activate(page, map.filename);
        expect(Number.isFinite(await pixel(page, 48, 48))).toBe(true);
        expect((await renderedRgb(page))[3]).toBeGreaterThan(0);
        await page.screenshot({
            path: testInfo.outputPath('region-after-miriad-moments.png'),
        });
    });

    test('Rejects invalid regions', async ({ page }) => {
        await open(page);
        await new PlaywrightDevPage(page).fillSnippetInput(`
      const set=app.frames[0].regionSet;
      await set.addRegionAsync(0,[{x:8,y:8}],0,'Moment point');
      await set.addRegionAsync(1,[{x:5,y:5},{x:11,y:11}],0,'Moment line');
    `);
        await expect(
            control(page, 'region-dropdown').locator('option', {
                hasText: 'Moment point',
            }),
        ).toHaveCount(1);
        await expect(
            control(page, 'region-dropdown')
                .locator('option')
                .filter({ hasText: 'Moment point' }),
        ).toBeDisabled();
        await expect(
            control(page, 'region-dropdown')
                .locator('option')
                .filter({ hasText: 'Moment line' }),
        ).toHaveCount(0);
        await control(page, 'region-dropdown').selectOption({
            label: 'Active',
        });
        await moveSettings(page, 100, 400);
        await page.getByTestId('region-list-0-header-title').click();
        await page
            .getByTestId('region-list-table')
            .getByText('Moment point', { exact: true })
            .click();
        await expect(control(page, 'generate-button')).toBeDisabled();
        await page
            .getByTestId('region-list-table')
            .getByText('Moment line', { exact: true })
            .click();
        await expect(control(page, 'generate-button')).toBeDisabled();
        await control(page, 'region-dropdown').selectOption({ label: 'Image' });
        await expect(control(page, 'generate-button')).toBeEnabled();
    });

    test('Keeps ranges finite across coordinates and systems', async ({
        page,
    }) => {
        await open(page);
        const coordinate = panel(page).getByTestId(
            'spectral-profiler-coordinate-dropdown',
        );
        const options = await coordinate
            .locator('option')
            .evaluateAll((options) =>
                options.map((o) => (o as HTMLOptionElement).value),
            );
        expect(options).toContain('Channel');
        expect(options).toContain('Frequency (Hz)');
        for (const value of options)
            await test.step(value, async () => {
                await coordinate.selectOption(value);
                await expect(coordinate).toHaveValue(value);
                expect(
                    Number.isFinite(
                        Number(
                            await control(
                                page,
                                'spectral-range-from-input',
                            ).inputValue(),
                        ),
                    ),
                ).toBe(true);
                expect(
                    Number.isFinite(
                        Number(
                            await control(
                                page,
                                'spectral-range-to-input',
                            ).inputValue(),
                        ),
                    ),
                ).toBe(true);
            });
        await coordinate.selectOption('Frequency (Hz)');
        const system = group(page, 'System').locator('select');
        for (const value of await system
            .locator('option')
            .evaluateAll((options) =>
                options.map((o) => (o as HTMLOptionElement).value),
            )) {
            await system.selectOption(value);
            await expect(system).toHaveValue(value);
        }
        await system.selectOption('LSRK');
        for (const [coord, scale] of [
            ['Frequency (Hz)', 1],
            ['Frequency (MHz)', 1e6],
            ['Frequency (GHz)', 1e9],
        ] as const) {
            await coordinate.selectOption(coord);
            await range(
                page,
                'spectral',
                (1e9 - 1e9 / 299792.458) / scale,
                (1e9 - 3e9 / 299792.458) / scale,
            );
            const [map] = await generate(page, ['0']);
            await checkMap(page, map, '0', [2, 4, 8], [1, 2, 3]);
        }
    });

    test('Edits, converts, and resets rest frequency', async ({ page }) => {
        await open(page);
        const input = panel(page).getByRole('spinbutton', {
            name: 'Rest frequency',
            exact: true,
        });
        const unit = panel(page).locator('.freq-input select');
        const reset = input.locator('..').locator('a');
        await number(input, 2);
        await expect(input).toHaveValue('2');
        for (const [label, expected] of [
            ['MHz', 2e6],
            ['kHz', 2e3],
            ['Hz', 2],
            ['GHz', 2e9],
        ] as const) {
            await unit.selectOption(label);
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            (window as any).app.frames[0].restFreqStore
                                .restFreqInHz,
                    ),
                )
                .toBe(expected);
        }
        await expect(reset).toBeEnabled();
        await reset.click();
        await expect(input).toHaveValue('1');
        const [map] = await generate(page, ['1']);
        await checkMap(page, map, '1');
        test.fail(
            true,
            'Known defect: resetting the rest frequency restores the value but leaves the reset control enabled.',
        );
        await expect(reset).toBeDisabled();
    });

    test('Supplies missing rest frequency', async ({ page }) => {
        await open(page, 'no-rest.fits');
        const input = panel(page).getByRole('spinbutton', {
            name: 'Rest frequency',
            exact: true,
        });
        await expect(input).toHaveValue('NaN');
        await number(input, 1);
        await panel(page).locator('.freq-input select').selectOption('GHz');
        const [map] = await generate(page, ['1'], 'no-rest.fits');
        await checkMap(page, map, '1');
    });

    test('Toggles cursor modes and exits on typing', async ({ page }) => {
        await open(page);
        const cursors = panel(page).locator('.cursor-select a');
        await expect(cursors).toHaveCount(2);
        const channel = cursors.nth(0);
        const mask = cursors.nth(1);
        await channel.click();
        await expect(channel).toHaveClass(/bp6-active/);
        await channel.click();
        await expect(channel).not.toHaveClass(/bp6-active/);
        await channel.click();
        await mask.click();
        await expect(mask).toHaveClass(/bp6-active/);
        await expect(channel).not.toHaveClass(/bp6-active/);
        await number(control(page, 'mask-range-from-input'), 2);
        await expect(mask).not.toHaveClass(/bp6-active/);
        await channel.click();
        await number(control(page, 'spectral-range-from-input'), 1);
        await expect(channel).not.toHaveClass(/bp6-active/);
    });

    test('Preserves Keep setting across tabs', async ({ page }) => {
        await open(page);
        await setSwitch(page, 'Keep previous moment image(s)', true);
        await page.getByRole('tab', { name: 'Styling', exact: true }).click();
        await page.getByRole('tab', { name: 'Moments', exact: true }).click();
        await expect(
            panel(page).getByLabel('Keep previous moment image(s)'),
        ).toBeChecked();
        await generate(page, ['0'], 'cube.fits', true);
        await generate(page, ['8'], 'cube.fits', true);
    });

    test('Uses selected Stokes plane in generated map', async ({ page }) => {
        await open(page, 'iquv.fits');
        const [i] = await generate(page, ['0'], 'iquv.fits');
        await checkMap(page, i, '0');
        await activate(page, 'iquv.fits');
        await moveSettings(page, 100, 400);
        await page.getByTestId('animator-0-header-title').click();
        const slider = page
            .getByTestId('animator-polarization-slider')
            .getByRole('slider');
        await slider.focus();
        await slider.press('ArrowRight');
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.activeFrame.requiredStokes,
                ),
            )
            .toBe(1);
        await moveSettings(page);
        const [q] = await generate(page, ['0'], 'iquv.fits');
        await checkMap(page, q, '0', [2, 4, 8, 16, 32]);
    });
});

test.describe('Region and Result of Each Moment', () => {
    for (const change of [
        {
            kind: 'moved',
            controlPoints: [
                { x: 4, y: 4 },
                { x: 4, y: 4 },
            ],
        },
        { kind: 'deleted' },
    ] as RegionChange[])
        test(`Makes the map over the requested region when the region is ${change.kind} during the calculation`, async ({
            page,
        }) => {
            const gate = new BackendGate();
            await gate.install(page);
            await open(page);
            const requested = [
                { x: 8, y: 8 },
                { x: 6, y: 6 },
            ];
            await page.evaluate(
                (points) =>
                    (window as any).app.activeFrame.regionSet.addRegionAsync(
                        3,
                        points,
                        0,
                        'ROI',
                    ),
                requested,
            );
            await control(page, 'region-dropdown').selectOption({
                label: 'ROI',
            });
            await selectMoments(page, ['8']);
            gate.armSent(frontendEvent.momentCalculation);
            await clickGenerate(page);
            await changeRegionOfHeldRequest(page, gate, change);

            await expect
                .poll(async () => (await getFrames(page)).length, {
                    timeout: 30_000,
                })
                .toBe(2);
            const map = (await getFrames(page))[1];
            // The rectangle takes the pixels 5 to 11. The moved one would take 2 to 6.
            expect([map.width, map.height]).toEqual([7, 7]);
            await activate(page, map.filename);
            // The maximum of cube.fits at (8, 8)
            expect(await pixel(page, 3, 3, true)).toBeCloseTo(16 * 1.5, 3);
            expect(await recordedPoints(page, map.filename)).toEqual(requested);
        });

    test('Says which moment cannot be made and why, and opens the others', async ({
        page,
    }) => {
        await open(page, 'iquv.fits');
        // The angle of linear polarization
        const PANGLE = 17;
        await page.evaluate((stokes) => {
            const frame = (window as any).app.activeFrame;
            frame.setChannels(frame.requiredChannel, stokes, true);
        }, PANGLE);
        await selectMoments(page, ['-1', '5', '8']);
        await clickGenerate(page);
        await expect(page.locator('.bp6-toast')).toContainText(
            'Standard deviation about the mean of the spectrum: The standard deviation of polarization angles cannot be made.',
            { timeout: 30_000 },
        );
        await expect
            .poll(async () => (await getFrames(page)).map((f) => f.filename))
            .toEqual([
                'iquv.fits',
                expect.stringMatching(/\.moment\.average$/),
                expect.stringMatching(/\.moment\.maximum$/),
            ]);
        expect((await getFrames(page))[0].requesting).toBe(false);
        // Q is 2 I and U is 3 I at this pixel, in each channel.
        const angle = (Math.atan2(3, 2) / 2) * (180 / Math.PI);
        for (const { filename } of (await getFrames(page)).slice(1)) {
            await activate(page, filename);
            expect(await pixel(page, 8, 8, true)).toBeCloseTo(angle, 3);
        }
    });
});

test.describe('Injected Failures', () => {
    test('Clears rejected request and retries', async ({ page, baseURL }) => {
        const injected = await fault(page, 'reject', baseURL!);
        await open(page);
        await clickGenerate(page);
        await expect.poll(injected.requests).toBe(1);
        await expect(page.locator('.bp6-toast')).toContainText(
            /Moment images failed: .*Injected moment failure/,
        );
        await expect
            .poll(async () => (await getFrames(page))[0].requesting)
            .toBe(false);
        expect(await getFrames(page)).toHaveLength(1);
        await activate(page, 'cube.fits');
        const [map] = await generate(page, ['0']);
        await checkMap(page, map, '0');
    });
    test('Names a moment without an image, and retries', async ({
        page,
        baseURL,
    }) => {
        await fault(page, 'partly', baseURL!);
        await open(page);
        await selectMoments(page, ['0']);
        await clickGenerate(page);
        await expect(page.locator('.bp6-toast')).toContainText(
            'Integrated value of the spectrum: Injected moment failure',
        );
        await expect
            .poll(async () => (await getFrames(page))[0].requesting)
            .toBe(false);
        expect(await getFrames(page)).toHaveLength(1);
        const [map] = await generate(page, ['0']);
        await checkMap(page, map, '0');
    });
    test('Enables Generate after replacing an image with a pending cursor profile', async ({
        page,
        baseURL,
    }) => {
        // Drop the results of the analyses of the first image (file ID 0), so its
        // cursor profile stays pending.
        let hold = false;
        await page.routeWebSocket(
            new RegExp(`localhost:${new URL(baseURL!).port}/`),
            (ws) => {
                const server = ws.connectToServer();
                server.onMessage((message) => {
                    const bytes = Buffer.isBuffer(message)
                        ? message
                        : Buffer.from(message);
                    if (
                        hold &&
                        eventOf(bytes) === icdEvent.regionAnalysisData &&
                        fileIdOfResult(bytes) === 0
                    )
                        return;
                    ws.send(message);
                });
            },
        );
        await open(page);
        const button = control(page, 'generate-button');
        await expect(button).toBeEnabled();
        hold = true;
        const viewer = page.getByTestId('viewer-div');
        const box = (await viewer.boundingBox())!;
        await page.mouse.move(
            box.x + box.width / 2 + 5,
            box.y + box.height / 2 + 5,
        );
        // The pending cursor profile disables Generate, as it should.
        await expect(button).toBeDisabled();
        await page.mouse.move(0, 0);
        // Another file name, so loadImage clicks the file browser row rather
        // than the open image's name in the image list.
        await load(page, 'Gaussian_array_wide.fits');
        hold = false;
        expect(await getFrames(page)).toHaveLength(1);
        await expect(button).toBeEnabled();
    });
    test('Clears cancelled request and retries', async ({ page, baseURL }) => {
        const injected = await fault(page, 'cancel', baseURL!);
        await open(page);
        await clickGenerate(page);
        const progress = page.getByRole('dialog', {
            name: /Generating moments/,
        });
        await expect(progress).toBeVisible();
        await progress
            .getByRole('button', { name: 'Cancel', exact: true })
            .click();
        await expect.poll(injected.cancels).toBe(1);
        await expect(progress).toBeHidden();
        await expect
            .poll(async () => (await getFrames(page))[0].requesting)
            .toBe(false);
        // The user cancelled the request, so CARTA does not report it as an error.
        await expect(page.locator('.bp6-toast')).toHaveCount(0);
        expect(await getFrames(page)).toHaveLength(1);
        await generate(page, ['0']);
    });
    test('Recovers after disconnect', async ({ page, baseURL }) => {
        const injected = await fault(page, 'disconnect', baseURL!);
        await open(page);
        await clickGenerate(page);
        await expect.poll(injected.requests).toBe(1);
        await page.reload();
        await open(page);
        await generate(page, ['0']);
    });
});

test.describe('Backend Cancellation', () => {
    test.setTimeout(120000);
    test('Cancels backend calculation and retries', async ({ page }) => {
        const source = 'Gaussian_array_wide.fits';
        const gate = new BackendGate();
        await gate.install(page);
        await open(page, source, process.env.IMAGE_PATH || fixtureFolder);
        await selectMoments(
            page,
            moments.filter((m) => m[0] !== '4').map((m) => m[0]),
        );
        // A fast backend can be ready before the click on Cancel, so its answer waits.
        gate.arm(icdEvent.momentCalculationAck);
        await clickGenerate(page);
        const progress = page.getByRole('dialog', {
            name: /Generating moments/,
        });
        await expect(progress).toBeVisible();
        await progress
            .getByRole('button', { name: 'Cancel', exact: true })
            .click();
        await expect.poll(() => gate.pending).toBe(1);
        gate.release();
        await expect(progress).toBeHidden({ timeout: 30000 });
        await expect
            .poll(async () => (await getFrames(page))[0].requesting)
            .toBe(false);
        await range(page, 'spectral', 0, 2);
        const [map] = await generate(page, ['0'], source);
        expect(map.width).toBeGreaterThan(16);
        expect(map.height).toBeGreaterThan(16);
    });
});

for (const [file, coordinate] of [
    ['conv-vrad.fits', 'Radio velocity (km/s)'],
    ['conv-velo-lsr.fits', undefined],
] as const) {
    test(`A changed rest frequency keeps the channels of the velocities of ${file}`, async ({
        page,
    }) => {
        const link = new BackendLink();
        await link.install(page);
        await open(page, file);
        // The first coordinate is that of the file.
        await panel(page)
            .getByTestId('spectral-profiler-coordinate-dropdown')
            .selectOption(coordinate ?? { index: 0 });
        const channelsOfRequest = async () => {
            const { length } = link.sentNow(
                isEvent(icdEvent.momentCalculation),
            );
            await generate(page, ['0'], file);
            const request = link.sentNow(isEvent(icdEvent.momentCalculation))[
                length
            ];
            return decodeMomentCalculation(request).channels;
        };
        const channelAt = (index: number) =>
            page.evaluate((index) => {
                const frame = (window as any).app.frames[0];
                return frame.findChannelIndexByValue(
                    frame.channelValues[index],
                );
            }, index);
        const all = { min: 0, max: 4 };
        expect(await channelsOfRequest()).toEqual(all);

        const input = panel(page).getByRole('spinbutton', {
            name: 'Rest frequency',
            exact: true,
        });
        await number(input, 100);
        await panel(page).locator('.freq-input select').selectOption('GHz');
        expect(await channelsOfRequest()).toEqual(all);
        // A click in the Spectral Profiler looks up its channel in the same way.
        for (const channel of [1, 3])
            expect(await channelAt(channel)).toBe(channel);

        if (file === 'conv-vrad.fits') {
            await input.locator('..').locator('a').click();
            await expect(input).toHaveValue('115.2712018');
            expect(await channelsOfRequest()).toEqual(all);
        }
    });
}
