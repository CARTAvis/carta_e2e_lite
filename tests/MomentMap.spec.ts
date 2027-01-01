import { copyFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { test, expect, type Page } from '../fixtures';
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
    WorkspaceDatabase,
    PreferenceStore,
    save,
    openWorkspace,
} from './helpers/workspace';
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

test.describe('Injected Failures', () => {
    test('Clears rejected request and retries', async ({ page, baseURL }) => {
        const injected = await fault(page, 'reject', baseURL!);
        await open(page);
        await clickGenerate(page);
        await expect.poll(injected.requests).toBe(1);
        await expect
            .poll(async () => (await getFrames(page))[0].requesting)
            .toBe(false);
        expect(await getFrames(page)).toHaveLength(1);
        await activate(page, 'cube.fits');
        const [map] = await generate(page, ['0']);
        await checkMap(page, map, '0');
    });
    test('Recovers after a generated map fails to load', async ({
        page,
        baseURL,
    }) => {
        const injected = await fault(page, 'load', baseURL!);
        await open(page);
        await clickGenerate(page);
        await expect.poll(injected.requests).toBe(1);
        await expect
            .poll(async () => (await getFrames(page))[0].requesting)
            .toBe(false);
        expect(await getFrames(page)).toHaveLength(1);
        // The malformed acknowledgment leaves the active image unset.
        // Reopen the source through the normal file workflow before retrying.
        await load(page);
        // A cursor update pending when the failed load cleared the image can
        // leave Generate disabled (see 'Enables Generate after replacing an
        // image with a pending cursor profile'). Hover the new image so its
        // cursor profile arrives, as a user would.
        await page.getByTestId('viewer-div').hover();
        const [map] = await generate(page, ['0']);
        await checkMap(page, map, '0');
    });
    test('Enables Generate after replacing an image with a pending cursor profile', async ({
        page,
        baseURL,
    }) => {
        test.fail(
            true,
            'Known defect: SpectralProfilerComponent.tsx:84-91 clears isStreamingData only when the plotted profile has a finite progress. A cursor update resets the progress to 0 (RegionStore.ts:924-926, SpectralProfileStore.ts:26-34); if the image is replaced before its profile arrives, the new image has no profile and Generate stays disabled.',
        );
        // Drop SPECTRAL_PROFILE_DATA (26) of the first image (file ID 0) so its
        // cursor profile stays pending. Protobuf omits a file ID of 0, so its
        // body does not start with the file_id tag (0x0d).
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
                        bytes.length >= 8 &&
                        bytes.readUInt16LE(0) === 26 &&
                        (bytes[8] !== 0x0d || bytes.readInt32LE(9) === 0)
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
        await control(page, 'generate-button').click();
        const progress = page.getByRole('dialog', {
            name: /Generating moments/,
        });
        await expect(progress).toBeVisible();
        await progress
            .getByRole('button', { name: 'Cancel', exact: true })
            .click();
        await expect.poll(injected.cancels).toBe(1);
        await expect(progress).toBeHidden();
        expect(await getFrames(page)).toHaveLength(1);
        await generate(page, ['0']);
    });
    test('Recovers after disconnect', async ({ page, baseURL }) => {
        const injected = await fault(page, 'disconnect', baseURL!);
        await open(page);
        await control(page, 'generate-button').click();
        await expect.poll(injected.requests).toBe(1);
        await page.reload();
        await open(page);
        await generate(page, ['0']);
    });
});

test.describe('Backend Cancellation and Load Failure', () => {
    test.setTimeout(120000);
    test('Cancels backend calculation and retries', async ({ page }) => {
        const source = 'Gaussian_array_wide.fits';
        await open(page, source, process.env.IMAGE_PATH || fixtureFolder);
        await selectMoments(
            page,
            moments.filter((m) => m[0] !== '4').map((m) => m[0]),
        );
        await control(page, 'generate-button').click();
        const progress = page.getByRole('dialog', {
            name: /Generating moments/,
        });
        await expect(progress).toBeVisible();
        await progress
            .getByRole('button', { name: 'Cancel', exact: true })
            .click();
        await expect(progress).toBeHidden({ timeout: 30000 });
        await expect
            .poll(async () => (await getFrames(page))[0].requesting)
            .toBe(false);
        await range(page, 'spectral', 0, 2);
        const [map] = await generate(page, ['0'], source);
        expect(map.width).toBeGreaterThan(16);
        expect(map.height).toBeGreaterThan(16);
    });
    test('Warns when generated map fails to load (injected)', async ({
        page,
        baseURL,
    }) => {
        test.fail(
            true,
            'Known defect: malformed generated-image acknowledgments are silently ignored instead of showing the Load file failed warning.',
        );
        await fault(page, 'load', baseURL!);
        await open(page);
        await control(page, 'generate-button').click();
        await expect(
            page.getByText('Load file failed.', { exact: true }),
        ).toBeVisible();
        await expect
            .poll(async () => (await getFrames(page))[0].requesting)
            .toBe(false);
        expect(await getFrames(page)).toHaveLength(1);
        await generate(page, ['0']);
    });
});

for (const unit of ['Jy/beam', 'K']) {
    test(`A ${unit} mask selects the last two channels by intensity`, async ({
        page,
    }, info) => {
        const file = 'conv-mask.fits';
        await open(page, file);
        // For a 1" circular beam T[K] = 1.222e6 S[Jy/beam] / frequency[GHz]^2.
        // The temperatures are 122, 61 and 41 K. Both masks select samples 2 and 3.
        if (unit === 'K') {
            await page
                .getByRole('tab', { name: 'Conversion', exact: true })
                .click();
            await page
                .getByTestId(
                    'spectral-profiler-settings-intensity-unit-dropdown',
                )
                .selectOption('K');
            await page
                .getByRole('tab', { name: 'Moments', exact: true })
                .click();
        }
        await expect(control(page, 'mask-range-info')).toContainText(unit);
        await control(page, 'mask-dropdown').selectOption({ label: 'Include' });
        if (unit === 'K') await range(page, 'mask', 30, 80);
        else await range(page, 'mask', 1.5, 3.5);
        const [map] = await generate(page, ['-1'], file);
        await activate(page, map.filename);
        await expect.poll(async () => (await renderedRgb(page))[3]).toBe(255);
        const value = await pixel(page, 8, 8, true);
        await info.attach('masked-mean.png', {
            body: await page.getByTestId('viewer-div').screenshot(),
            contentType: 'image/png',
        });
        if (unit === 'K') {
            // carta-frontend#3219, SpectralProfileWidgetStore.ts:443 converts both
            // limits at 200 GHz, selecting channels 0 and 1. Remove for per-plane masks.
            expect([1.5, 2.5]).toContain(value);
            test.fail();
        }
        expect(value).toBe((2 + 3) / 2);
    });
}

// Model the backend reading the region after an edit. Hold the outgoing
// MOMENT_REQUEST (61), not its reply, until SET_REGION has been acknowledged.
for (const move of [false, true]) {
    test(
        'A pending moment uses the submitted rectangle ' +
            (move ? 'after the region moves' : 'with no edit'),
        async ({ page, baseURL }, info) => {
            let release: (() => void) | undefined;
            await page.routeWebSocket(
                new RegExp('localhost:' + new URL(baseURL!).port + '/'),
                (ws) => {
                    const server = ws.connectToServer();
                    ws.onMessage((data) => {
                        if (
                            Buffer.isBuffer(data) &&
                            data.length >= 8 &&
                            data.readUInt16LE(0) === 61
                        ) {
                            release = () => server.send(data);
                        } else server.send(data);
                    });
                },
            );
            await open(page);
            const id = await page.evaluate(async () => {
                const set = (window as any).app.activeFrame.regionSet;
                const region = await set.addRegionAsync(
                    3,
                    [
                        { x: 8, y: 4 },
                        { x: 4, y: 4 },
                    ],
                    0,
                    'Cut',
                );
                set.setFocusedRegion(region);
                return region.regionId;
            });
            await control(page, 'region-dropdown').selectOption({
                label: 'Cut',
            });
            await selectMoments(page, ['8']);
            await clickGenerate(page);
            await expect.poll(() => !!release).toBe(true);
            // Apply the same acknowledgement barrier in the control.
            // Only the submitted center differs between the two cases.
            await page.evaluate(
                async ({ id, y }) => {
                    const app = (window as any).app;
                    const frame = app.frames[0];
                    const region = frame.regionSet.regions.find(
                        (r: any) => r.regionId === id,
                    );
                    region.setCenter({ x: 8, y }, true);
                    const ack = await app.backendService.setRegion(
                        frame.frameInfo.fileId,
                        id,
                        region,
                    );
                    if (!ack.success) throw new Error(ack.message);
                },
                { id, y: move ? 11 : 4 },
            );
            release!();
            await expect
                .poll(async () => (await getFrames(page)).length, {
                    timeout: 30000,
                })
                .toBe(2);
            const map = (await getFrames(page))[1];
            expect(map.filename).toContain('.moment.maximum');
            await activate(page, map.filename);
            const value = await pixel(
                page,
                Math.floor(map.width / 2),
                Math.floor(map.height / 2),
                true,
            );
            expect([map.width, map.height]).toEqual([5, 5]);
            await expect
                .poll(async () => (await renderedRgb(page))[3])
                .toBe(255);
            await info.attach('region-maximum.png', {
                body: await page.getByTestId('viewer-div').screenshot(),
                contentType: 'image/png',
            });
            if (move) {
                // carta-frontend#3173, RegionHandler.cc:785 reads the live region
                // by ID. Remove when the request retains the submitted geometry.
                expect([20, 27]).toContain(value);
                test.fail();
            }
            // At x=8 the maximum is channel 4, with value 16*(1+y/16).
            expect(value).toBe(20);
        },
    );
}

test('The Keep switch and the region choice stay valid', async ({ page }) => {
    await open(page);
    const keep = panel(page).getByLabel('Keep previous moment image(s)');
    await setSwitch(page, 'Keep previous moment image(s)', true);
    // Open the settings again, as a user who comes back to them.
    await new PlaywrightDevPage(page).closeWidget(
        'spectral-profiler-0-floating-settings',
    );
    await expect(panel(page)).toHaveCount(0);
    await page.getByTestId('moment-generator-button').click();
    await expect(keep).toBeChecked();

    const regionId = await page.evaluate(async () => {
        const region = await (
            window as any
        ).app.activeFrame.regionSet.addRegionAsync(3, [
            { x: 8, y: 8 },
            { x: 6, y: 6 },
        ]);
        return region.regionId as number;
    });
    await control(page, 'region-dropdown').selectOption(String(regionId));
    await expect(control(page, 'generate-button')).toBeEnabled();
    await page.evaluate((regionId) => {
        const { regionSet } = (window as any).app.activeFrame;
        regionSet.deleteRegion(
            regionSet.regions.find((r: any) => r.regionId === regionId),
        );
    }, regionId);
    await expect(control(page, 'region-dropdown')).toHaveValue('-3');
    await expect(control(page, 'generate-button')).toBeEnabled();
});

for (const native of [false, true]) {
    test(
        native
            ? 'Entering a rest frequency preserves the velocity range of the moment'
            : 'A five-channel velocity moment uses the explicit channel range',
        async ({ page }) => {
            const file = 'conv-missing-rest.fits';
            await open(page, file);
            const axis = panel(page).getByTestId(
                'spectral-profiler-coordinate-dropdown',
            );
            if (native)
                await axis.selectOption({
                    label: 'Apparent radial velocity (m/s) (Native WCS)',
                });
            const endpoints = async () =>
                Promise.all(
                    ['from', 'to'].map(async (side) =>
                        Number(
                            await control(
                                page,
                                `spectral-range-${side}-input`,
                            ).inputValue(),
                        ),
                    ),
                );
            const displayed = native ? [0, 4000] : [0, 4];
            expect(await endpoints()).toEqual(displayed);
            await panel(page).locator('.freq-input select').selectOption('GHz');
            await number(
                panel(page).getByRole('spinbutton', {
                    name: 'Rest frequency',
                    exact: true,
                }),
                1.42,
            );
            expect(await endpoints()).toEqual(displayed);
            await page.evaluate(() => {
                const app = (window as any).app;
                const service = app.backendService;
                const request = service.requestMoment.bind(service);
                service.requestMoment = (message: any) => {
                    app.sentRange = { ...message.spectralRange };
                    return request(message);
                };
            });
            // The mean avoids the backend's velocity integration scale on files
            // without RESTFRQ. Multiply by the number of requested channels.
            const [map] = await generate(page, ['-1'], file);
            const sent = await page.evaluate(
                () => (window as any).app.sentRange,
            );
            await activate(page, map.filename);
            const sum =
                (await pixel(page, 8, 8, true)) * (sent.max - sent.min + 1);
            if (native) {
                // SpectralProfileWidgetStore.requestMoment maps both native
                // endpoints to the last channel after a rest edit (#3147).
                // Remove when native and explicit channel requests agree.
                expect(sent.max).toBe(4);
                expect([0, 4]).toContain(sent.min);
                expect(sum).toBeCloseTo(sent.min === 4 ? 5 : 15, 3);
                test.fail(
                    true,
                    'The full velocity range collapses to channel 4',
                );
            }
            expect({ sent, sum }).toEqual({
                sent: { min: 0, max: 4 },
                sum: expect.closeTo(15, 3),
            });
        },
    );
}

test('Keep retains both moment maps after reopening and workspace restore', async ({
    page,
}) => {
    const db = new WorkspaceDatabase();
    await db.install(page);
    await new PreferenceStore().install(page);
    await open(page);
    const label = 'Keep previous moment image(s)';
    await setSwitch(page, label, true);
    await new PlaywrightDevPage(page).closeWidget(
        'spectral-profiler-0-floating-settings',
    );
    await save(page, db);
    for (const restore of [false, true]) {
        if (restore) expect(await openWorkspace(page)).toBe(0);
        await page.getByTestId('moment-generator-button').click();
        await expect(panel(page).getByLabel(label)).toBeChecked();
        await moveSettings(page);
        const [max] = await generate(page, ['8'], 'cube.fits', true);
        const [min] = await generate(page, ['10'], 'cube.fits', true);
        expect((await getFrames(page)).map((f) => f.id)).toEqual(
            expect.arrayContaining([max.id, min.id]),
        );
        for (const [map, value] of [
            [max, 24],
            [min, 1.5],
        ] as const) {
            await activate(page, map.filename);
            expect(await pixel(page, 8, 8, true)).toBeCloseTo(value, 4);
        }
    }
});

for (const shape of ['rectangle', 'point'] as const) {
    test(`The region stays Image when a ${shape} is drawn`, async ({
        page,
    }) => {
        await open(page);
        await page.getByTestId(`${shape}-region-shortcut-button`).click();
        const canvas = page
            .locator('.region-stage > .konvajs-content > canvas')
            .first();
        const box = (await canvas.boundingBox())!;
        const start = { x: box.width * 0.4, y: box.height * 0.4 };
        if (shape === 'point') {
            await canvas.click({ position: start });
        } else {
            await canvas.dragTo(canvas, {
                sourcePosition: start,
                targetPosition: { x: box.width * 0.6, y: box.height * 0.6 },
            });
        }
        // A new region has a negative ID until the backend replies.
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.activeFrame.regionSet.regions.map(
                        (r: any) => r.regionId > 0,
                    ),
                ),
            )
            .toEqual([false, true]);

        await expect(control(page, 'region-dropdown')).toHaveValue('-1');
        const [map] = await generate(page, ['0']);
        expect([map.width, map.height]).toEqual([16, 16]);
    });
}

/**
 * Waits for the spectral profile of the selected region. The backend refuses a
 * moment of a region while no data of a region of the image was requested.
 */
async function waitForRegionProfile(page: Page, frameIndex: number) {
    await expect
        .poll(() =>
            page.evaluate((index) => {
                const { app } = window as any;
                const frame = app.frames[index];
                const id = frame.regionSet.focusedRegion.regionId;
                const profiles = app.spectralProfiles.get(
                    frame.frameInfo.fileId,
                );
                return id > 0 && Boolean(profiles?.get(id));
            }, frameIndex),
        )
        .toBe(true);
}

for (const action of ['matched', 'unmatched'] as const) {
    test(`The chosen region stays when the image is ${action}`, async ({
        page,
    }) => {
        await open(page);
        await load(page, 'matching-cube.fits', true);
        const matching = page.getByTestId('image-list-1-matching-xy');
        const isMatched = () =>
            page.evaluate(() =>
                Boolean((window as any).app.frames[1].spatialReference),
            );
        if (action === 'unmatched') {
            await matching.click();
            await expect.poll(isMatched).toBe(true);
        }

        const regionId = await page.evaluate(async () => {
            const { app } = window as any;
            app.setActiveImageByIndex(1);
            const { regionSet } = app.frames[1];
            // Add another region, so that a wrong choice gives another size
            await regionSet.addRegionAsync(3, [
                { x: 8, y: 8 },
                { x: 10, y: 10 },
            ]);
            const region = await regionSet.addRegionAsync(
                3,
                [
                    { x: 8, y: 8 },
                    { x: 4, y: 4 },
                ],
                0,
                'Chosen',
            );
            regionSet.selectSingleRegion(region);
            return region.regionId as number;
        });
        await control(page, 'image-dropdown').selectOption({
            label: '1: matching-cube.fits',
        });
        const region = control(page, 'region-dropdown');
        await region.selectOption(String(regionId));
        await waitForRegionProfile(page, 1);

        await matching.click();
        await expect.poll(isMatched).toBe(action === 'matched');
        // The copy of the region has a new ID
        await expect(region).not.toHaveValue(String(regionId));
        await expect(region.locator('option:checked')).toHaveText('Chosen');

        const [map] = await generate(page, ['0'], 'matching-cube.fits');
        expect(map.width).toBeLessThanOrEqual(6);
        expect(map.height).toBeLessThanOrEqual(6);
    });
}

test('Generate waits for the ID of a new active region', async ({
    page,
    baseURL,
}) => {
    let release: (() => void) | undefined;
    let isHeld = false;
    await page.routeWebSocket(
        new RegExp(`localhost:${new URL(baseURL!).port}/`),
        (ws) => {
            const server = ws.connectToServer();
            server.onMessage((message) => {
                const bytes = Buffer.from(message as Buffer);
                // SET_REGION_ACK
                if (isHeld && bytes.readUInt16LE(0) === 22) {
                    release = () => ws.send(message);
                } else ws.send(message);
            });
        },
    );
    await open(page);
    await control(page, 'region-dropdown').selectOption({ label: 'Active' });
    await expect(control(page, 'generate-button')).toBeEnabled();

    isHeld = true;
    await page.getByTestId('rectangle-region-shortcut-button').click();
    const canvas = page
        .locator('.region-stage > .konvajs-content > canvas')
        .first();
    const box = (await canvas.boundingBox())!;
    await canvas.dragTo(canvas, {
        sourcePosition: { x: box.width * 0.4, y: box.height * 0.4 },
        targetPosition: { x: box.width * 0.6, y: box.height * 0.6 },
    });
    await expect.poll(() => Boolean(release)).toBe(true);
    await expect(control(page, 'generate-button')).toBeDisabled();

    isHeld = false;
    release!();
    await waitForRegionProfile(page, 0);
    await expect(control(page, 'generate-button')).toBeEnabled();
    const [map] = await generate(page, ['0']);
    expect(map.width).toBeLessThan(16);
    expect(map.height).toBeLessThan(16);
});
