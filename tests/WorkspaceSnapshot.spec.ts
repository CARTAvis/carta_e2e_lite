import { expect, test, type Page } from '../fixtures';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
    load,
    PlaywrightDevPage,
    previewButton,
    previewCloseBtn,
    previewWidget,
    pvCutDropdown,
} from '../utilities';
import {
    BackendGate,
    catalog,
    catalogFolder,
    choose,
    importCatalog,
    openWorkspace,
    PreferenceLog,
    save,
    start,
    WorkspaceDatabase,
    workspaceDialog,
    workspaceWarnings,
    expectBackendStoresUserData,
    workspaceSaveButton,
    PreferenceStore,
} from './helpers/workspace';

test.beforeAll(async ({ cartaBackend }) => {
    await expectBackendStoresUserData(cartaBackend.url);
});

// Each test changes the session, saves a workspace, changes the session again, opens the workspace
// and checks that the session is as it was saved.
let database: WorkspaceDatabase;
let gate: BackendGate;
function useWorkspace() {
    test.setTimeout(90_000);
    test.beforeEach(async ({ page }) => {
        await new PreferenceStore().install(page);
        page.setDefaultTimeout(10_000);
        database = new WorkspaceDatabase();
        await database.install(page);
        gate = new BackendGate();
        await gate.install(page);
        await start(page);
    });
    test.afterEach(() => gate.release());
}

/** Runs a function on the app of the page. */
function onApp<T, A = undefined>(
    page: Page,
    run: (app: any, arg: A) => T | Promise<T>,
    arg?: A,
): Promise<T> {
    return page.evaluate(
        ({ source, arg }) =>
            new Function('app', 'arg', `return (${source})(app, arg);`)(
                (window as any).app,
                arg,
            ),
        { source: run.toString(), arg },
    ) as Promise<T>;
}

test.describe('Workspace snapshot of widgets', () => {
    useWorkspace();

    test('Keeps the spectral range of the PV generator on its image after a PV image is made', async ({
        page,
    }) => {
        await load(page, 'HD163296_13CO_2-1_subimage.fits');
        const chosen = await onApp(page, async (app) => {
            app.widgetsStore.createFloatingWidgetOfType('pv-generator');
            const pv = [...app.widgetsStore.pvGeneratorWidgets.values()][0];
            const frame = app.frames[0];
            const values = [...frame.channelValues].sort(
                (a: number, b: number) => a - b,
            );
            const range = { min: values[3], max: values[10] };
            pv.setSpectralRange(range);
            const cut = await frame.regionSet.addRegionAsync(
                1,
                [
                    { x: 5, y: 5 },
                    { x: 30, y: 25 },
                ],
                0,
                'PV cut',
            );
            await app.requestPV(
                {
                    fileId: frame.frameInfo.fileId,
                    regionId: cut.regionId,
                    width: 3,
                    reverse: false,
                    keep: false,
                },
                frame,
                false,
            );
            return range;
        });
        const range = () =>
            onApp(page, (app) => {
                const pv = [...app.widgetsStore.pvGeneratorWidgets.values()][0];
                return { min: pv.range.min, max: pv.range.max };
            });
        await expect
            .poll(() => onApp(page, (app) => app.frames.length))
            .toBe(2);
        // The PV image is in front, and it has no spectral axis of its own.
        expect(await onApp(page, (app) => app.activeFrame.isPVImage)).toBe(
            true,
        );
        expect(await range()).toEqual(chosen);

        const workspace = await save(page, database);
        const saved: any = Object.values(workspace.plotWidgets).find(
            (config: any) => config.type === 'pv-generator',
        );
        expect(saved.channelRange).toEqual([chosen.min, chosen.max]);
        expect(saved.channelRangeImageId).toBe(workspace.files[0].id);

        await onApp(page, (app) => {
            const pv = [...app.widgetsStore.pvGeneratorWidgets.values()][0];
            const bounds = app.frames[0].channelValueBounds;
            pv.setSpectralRange({ min: bounds.min, max: bounds.max });
        });
        expect(await range()).not.toEqual(chosen);
        await openWorkspace(page);
        await expect.poll(range).toEqual(chosen);
    });

    test('Queries the spectral lines again, and restores the column widths, filter, sorting and selected lines', async ({
        page,
    }) => {
        let requests = 0;
        await page.route('https://splatalogue.online/**', async (route) => {
            requests++;
            await route.fulfill({
                json: ['Alpha', 'Beta', 'Gamma'].map((name, index) => ({
                    species_id: index + 1,
                    name,
                    chemical_name: name,
                    orderedFreq: `${999.99 + index * 0.005}`,
                    resolved_QNs: '1-0',
                    linelist: 'Mock',
                })),
            });
        });
        await new PlaywrightDevPage(page).selectMenuItem(
            'Widgets',
            'Spectral Line Query',
        );
        const widget = page.locator('.spectral-line-query-widget');
        await page
            .getByTestId('spectral-line-query-mode-dropdown')
            .selectOption('Range');
        await page
            .getByTestId('spectral-line-query-unit-dropdown')
            .selectOption('MHz');
        const from = page.getByTestId('spectral-line-query-from-input');
        const to = page.getByTestId('spectral-line-query-to-input');
        await from.fill('999.98');
        await from.press('Tab');
        await to.fill('1000.01');
        await to.press('Tab');
        await widget
            .getByRole('button', { name: 'Query', exact: true })
            .click();
        const info = page.getByTestId('spectral-line-query-result-info');
        await expect(info).toContainText('3');
        expect(requests).toBe(1);

        await onApp(page, (app) => {
            const query = [
                ...app.widgetsStore.spectralLineQueryWidgets.values(),
            ][0];
            query.setResultTableColumnWidth(180, 'Species');
            query.setHeaderDisplay(false, 'Chemical Name');
            // Sort by the shifted frequency, from high to low.
            query.setSortingInfo('Shifted Frequency', 1);
            query.selectSingleLine(1);
            query.setColumnFilter('Beta|Gamma', 'Species');
            query.filter();
        });
        const state = () =>
            onApp(page, (app) => {
                const query = [
                    ...app.widgetsStore.spectralLineQueryWidgets.values(),
                ][0];
                const header = (name: string) => query.controlHeader.get(name);
                return {
                    shown: query.numVisibleRows,
                    filtered: query.isDataFiltered,
                    speciesWidth: header('Species')?.columnWidth,
                    chemicalNameShown: header('Chemical Name')?.display,
                    speciesFilter: header('Species')?.filter,
                    sort: { ...query.sortingInfo },
                    selected: (
                        (query.queryResult.get(0)?.data ?? []) as boolean[]
                    ).flatMap((isSelected, row) => (isSelected ? [row] : [])),
                };
            });
        const before = await state();
        expect(before).toMatchObject({
            filtered: true,
            speciesWidth: 180,
            chemicalNameShown: false,
            speciesFilter: 'Beta|Gamma',
            sort: { columnName: 'Shifted Frequency', sortingType: 1 },
            selected: [1],
        });
        const shownText = await info.textContent();

        const workspace = await save(page, database);
        const saved: any = Object.values(workspace.plotWidgets).find(
            (config: any) => config.type === 'spectral-line-query',
        );
        expect(saved.result).toMatchObject({
            frequencyRange: [999.98, 1000.01],
            rowCount: 3,
            filtered: true,
            sort: { columnName: 'Shifted Frequency', sortingType: 1 },
            selectedRowRanges: [[1, 1]],
        });

        await onApp(page, (app) =>
            [
                ...app.widgetsStore.spectralLineQueryWidgets.values(),
            ][0].resetQueryContents(),
        );
        expect(await state()).not.toEqual(before);
        await openWorkspace(page);
        await expect.poll(state).toEqual(before);
        expect(requests).toBe(2);
        await expect(info).toHaveText(shownText!);
        expect(await workspaceWarnings(page)).toEqual([]);

        // A query that fails is reported, and the rest of the workspace opens.
        await page.unroute('https://splatalogue.online/**');
        await page.route('https://splatalogue.online/**', (route) =>
            route.fulfill({ status: 503, body: 'Injected query failure' }),
        );
        await openWorkspace(page);
        expect(
            (await workspaceWarnings(page)).some((warning: string) =>
                warning.includes('could not query the spectral lines again'),
            ),
        ).toBe(true);
    });

    test('Restores the log level and the hidden tags of the Log widget', async ({
        page,
    }) => {
        await onApp(page, (app) => app.widgetsStore.createFloatingLogWidget());
        const level = page.locator('.log-level select');
        await level.selectOption({ label: 'Warning' });
        await onApp(page, (app) => app.logStore.setHiddenTags(['render']));
        const state = () =>
            onApp(page, (app) => ({
                level: app.logStore.logLevel,
                hidden: [...app.logStore.hiddenTags],
            }));
        const before = await state();
        expect(before.hidden).toEqual(['render']);

        const workspace = await save(page, database);
        expect(workspace.log).toEqual({
            level: before.level,
            hiddenTags: ['render'],
        });

        await level.selectOption({ label: 'Debug' });
        await onApp(page, (app) => app.logStore.setHiddenTags([]));
        await openWorkspace(page);
        expect(await state()).toEqual(before);
        await expect(level.locator('option:checked')).toHaveText('Warning');
    });

    test('Shows the Show header switch of a catalog off when the restored header is hidden', async ({
        page,
    }) => {
        await importCatalog(page);
        const group = catalog(page)
            .locator('.bp6-form-group')
            .filter({ hasText: 'Show header' });
        const toggle = group.locator('input[type="checkbox"]');
        await expect(toggle).toBeChecked();
        await group.locator('.bp6-switch').click();
        await expect(toggle).not.toBeChecked();

        await save(page, database);
        await group.locator('.bp6-switch').click();
        await expect(toggle).toBeChecked();
        await openWorkspace(page);
        await expect(toggle).not.toBeChecked();
        expect(
            await onApp(
                page,
                (app) =>
                    [...app.widgetsStore.catalogWidgets.values()][0]
                        .tableSeparatorPosition,
            ),
        ).toBe('100%');
    });

    test('Restores the open Bias / Contrast section of the Render Configuration widget', async ({
        page,
    }) => {
        const widget = page.locator('.render-config-container').first();
        const button = widget.locator('.bias-contrast-button');
        await expect(button).toBeVisible();
        const isOpen = () =>
            onApp(page, (app) =>
                [...app.widgetsStore.renderConfigWidgets.values()].map(
                    (store: any) => store.isBiasContrastOpen,
                ),
            );
        expect(await isOpen()).toEqual([false]);
        await button.click();
        expect(await isOpen()).toEqual([true]);
        await expect(
            button.locator('[data-icon="double-chevron-up"]'),
        ).toBeVisible();

        await save(page, database);
        await button.click();
        expect(await isOpen()).toEqual([false]);
        await openWorkspace(page);
        expect(await isOpen()).toEqual([true]);
        await expect(
            button.locator('[data-icon="double-chevron-up"]'),
        ).toBeVisible();
    });
});

test.describe('Workspace snapshot of dialogs', () => {
    useWorkspace();

    test('Restores whether the Region dialog shows each region in image or world coordinates', async ({
        page,
    }) => {
        await onApp(page, async (app) => {
            const regionSet = app.activeFrame.regionSet;
            const image = await regionSet.addRegionAsync(
                3,
                [
                    { x: 20, y: 20 },
                    { x: 6, y: 6 },
                ],
                0,
                'In image',
            );
            const world = await regionSet.addRegionAsync(
                3,
                [
                    { x: 40, y: 40 },
                    { x: 6, y: 6 },
                ],
                0,
                'In world',
            );
            image.setCoordinate('Image');
            world.setCoordinate('World');
            regionSet.selectSingleRegion(image);
            app.dialogStore.showDialog('region-dialog');
        });
        const coordinates = () =>
            onApp(page, (app) =>
                Object.fromEntries(
                    app.activeFrame.regionSet.regions
                        .filter((region: any) => region.name)
                        .map((region: any) => [region.name, region.coordinate]),
                ),
            );
        const before = { 'In image': 'Image', 'In world': 'World' };
        expect(await coordinates()).toEqual(before);
        const dialog = page.getByTestId('region-dialog');
        await expect(
            dialog.getByRole('radio', { name: 'Image', exact: true }),
        ).toBeChecked();

        const workspace = await save(page, database);
        const saved = workspace.files[0].regionsSet.regions
            .filter((region: any) => region.name)
            .map((region: any) => [region.name, region.coordinate]);
        expect(Object.fromEntries(saved)).toEqual(before);

        await onApp(page, (app) =>
            app.activeFrame.regionSet.regions.forEach((region: any) =>
                region.setCoordinate(
                    region.coordinate === 'Image' ? 'World' : 'Image',
                ),
            ),
        );
        expect(await coordinates()).not.toEqual(before);
        await openWorkspace(page);
        expect(await coordinates()).toEqual(before);
        await onApp(page, (app) => {
            const regionSet = app.activeFrame.regionSet;
            regionSet.selectSingleRegion(
                regionSet.regions.find(
                    (region: any) => region.name === 'In image',
                ),
            );
        });
        await expect(
            dialog.getByRole('radio', { name: 'Image', exact: true }),
        ).toBeChecked();
    });

    test('Puts an open dialog back below the floating widget that was above it', async ({
        page,
    }) => {
        await onApp(page, (app) => {
            app.dialogStore.showDialog('contour-dialog');
            app.widgetsStore.createFloatingWidgetOfType('stats');
        });
        const order = () =>
            onApp(page, (app) => {
                const widget = app.widgetsStore.floatingWidgets.find(
                    (config: any) => config.type === 'stats',
                );
                return (
                    app.zIndexManager.findIndex(widget.id) >
                    app.zIndexManager.findIndex('contour-dialog')
                );
            });
        // The widget opened last, so it is above the dialog.
        expect(await order()).toBe(true);

        const workspace = await save(page, database);
        expect(workspace.dialogs['contour-dialog'].widgetsBelow).toBe(0);

        await onApp(page, (app) =>
            app.zIndexManager.updateIndexOnSelect('contour-dialog'),
        );
        expect(await order()).toBe(false);
        await openWorkspace(page);
        await expect(page.getByTestId('contour-dialog')).toBeVisible();
        expect(await order()).toBe(true);
    });

    test('Opens the Preferences, Layout and About dialogs again with their tabs, without changing the preferences', async ({
        page,
    }) => {
        await onApp(page, (app) => {
            app.dialogStore.showDialog('preference-dialog');
            // The Performance tab, and the tab of the Layout dialog that lists the saved layouts.
            app.dialogStore.selectTab('preference-dialog', 8);
            app.dialogStore.showDialog('layout-dialog');
            app.dialogStore.selectTab('layout-dialog', 1);
            app.dialogStore.showDialog('about-dialog');
        });
        const preferences = new PreferenceLog();
        await preferences.install(page);
        const workspace = await save(page, database);
        expect(workspace.openDialogs).toEqual(
            expect.arrayContaining([
                'preference-dialog',
                'layout-dialog',
                'about-dialog',
            ]),
        );
        expect(workspace.dialogs['preference-dialog'].tab).toBe('PERFORMANCE');
        expect(workspace.dialogs['layout-dialog'].tab).toBe('Layout');

        await onApp(page, (app) => {
            app.dialogStore.selectTab('preference-dialog', 0);
            app.dialogStore.selectTab('layout-dialog', 0);
            ['preference-dialog', 'layout-dialog', 'about-dialog'].forEach(
                (id) => app.dialogStore.hideDialog(id),
            );
        });
        preferences.clear();
        await openWorkspace(page);
        const preferenceDialog = page.getByTestId('preference-dialog');
        await expect(preferenceDialog).toBeVisible();
        await expect(
            preferenceDialog.getByRole('tab', { name: 'Performance' }),
        ).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByTestId('layout-dialog')).toBeVisible();
        expect(
            await onApp(page, (app) => [
                app.dialogStore.selectedTabOf('layout-dialog'),
                app.dialogStore.dialogVisible.get('about-dialog'),
            ]),
        ).toEqual([1, true]);
        expect(preferences.writes).toEqual([]);
    });

    test('Opens the Snippet dialog with its saved snippet, and empty for a missing snippet or a shared workspace', async ({
        page,
    }) => {
        const code = 'console.log("kept snippet");';
        await onApp(
            page,
            (app, code) => {
                app.preferenceStore.preferences.set(
                    'codeSnippetsEnabled',
                    true,
                );
                app.snippetStore.snippets.set('kept', { code, categories: [] });
            },
            code,
        );
        // Open the snippet from the Snippets menu, as the user does.
        await new PlaywrightDevPage(page).selectMenuItem('Snippets', 'kept');
        const shown = () =>
            onApp(page, (app) => [
                app.dialogStore.dialogVisible.get('snippet-dialog'),
                app.snippetStore.activeSnippetName,
                app.snippetStore.activeSnippet?.code,
            ]);
        expect(await shown()).toEqual([true, 'kept', code]);
        const workspace = await save(page, database);
        expect(workspace.dialogSettings.snippet).toEqual({ name: 'kept' });

        await onApp(page, (app) => {
            app.snippetStore.clearActiveSnippet();
            app.dialogStore.hideDialog('snippet-dialog');
        });
        // The snippet is kept only in memory, so a new session would not have it.
        await openWorkspace(page, 'roundtrip', { fresh: false });
        expect(await shown()).toEqual([true, 'kept', code]);
        expect(await workspaceWarnings(page)).toEqual([]);

        // The snippets of another user are not the ones of the opener.
        database.copy('roundtrip', 'shared').editable = false;
        await openWorkspace(page, 'shared', { fresh: false });
        expect(await shown()).toEqual([true, '', '']);

        const missing = database.copy('roundtrip', 'missing');
        missing.dialogSettings.snippet.name = 'gone';
        await openWorkspace(page, 'missing', { fresh: false });
        expect(await shown()).toEqual([true, '', '']);
        expect(await workspaceWarnings(page)).toContain(
            'The Snippet dialog is empty, because there is no saved snippet named "gone"',
        );
    });

    test('Opens the Snippet dialog with the example that it showed, also for a shared workspace', async ({
        page,
    }) => {
        const code = await onApp(page, (app) => {
            app.preferenceStore.preferences.set('codeSnippetsEnabled', true);
            return app.snippetStore.snippets.get('02. Basics').code;
        });
        // Open the example from the Snippets menu. The store keeps no name for an example.
        await new PlaywrightDevPage(page).selectMenuItem('Snippets', [
            'Examples',
            'Tutorial',
            '02. Basics',
        ]);
        const shown = () =>
            onApp(page, (app) => [
                app.dialogStore.dialogVisible.get('snippet-dialog'),
                app.snippetStore.activeSnippet?.code,
            ]);
        expect(await shown()).toEqual([true, code]);
        const workspace = await save(page, database);
        expect(workspace.dialogSettings.snippet).toEqual({
            name: '02. Basics',
        });

        await onApp(page, (app) => {
            app.snippetStore.clearActiveSnippet();
            app.dialogStore.hideDialog('snippet-dialog');
        });
        await openWorkspace(page);
        expect(await shown()).toEqual([true, code]);
        expect(await workspaceWarnings(page)).toEqual([]);

        // An example is the same for every user.
        database.copy('roundtrip', 'shared').editable = false;
        await onApp(page, (app) => app.snippetStore.clearActiveSnippet());
        await openWorkspace(page, 'shared');
        expect(await shown()).toEqual([true, code]);
    });

    test('Turns code snippets on for the session only when the workspace has the Snippet dialog open and the preference is off', async ({
        page,
    }) => {
        await onApp(page, (app) => {
            app.preferenceStore.preferences.set('codeSnippetsEnabled', true);
            app.dialogStore.showDialog('snippet-dialog', { newSnippet: true });
        });
        await save(page, database);
        const snippets = () =>
            onApp(page, (app) => ({
                preference: app.preferenceStore.isCodeSnippetsEnabled,
                shown: app.preferenceStore.areCodeSnippetsShown,
                dialog: app.dialogStore.dialogVisible.get('snippet-dialog'),
            }));
        // The opener has code snippets off.
        await onApp(page, (app) => {
            app.dialogStore.hideDialog('snippet-dialog');
            app.preferenceStore.preferences.set('codeSnippetsEnabled', false);
        });
        await expect(
            page.getByRole('menuitem', { name: 'Snippets' }),
        ).toBeHidden();
        const preferences = new PreferenceLog();
        await preferences.install(page);

        await openWorkspace(page);
        expect(await snippets()).toEqual({
            preference: false,
            shown: true,
            dialog: true,
        });
        await expect(
            page.getByRole('menuitem', { name: 'Snippets' }),
        ).toBeVisible();
        expect(await workspaceWarnings(page)).toContain(
            'Code snippets are turned on for this session only, because the workspace has the Snippet dialog open. The preference stays off',
        );
        expect(preferences.writes).toEqual([]);
        await page
            .locator('.workspace-restore-report-dialog')
            .getByTestId('workspace-restore-report-close-button')
            .click();

        // A workspace without the Snippet dialog turns them off again, as the preference says.
        await onApp(page, (app) =>
            app.dialogStore.hideDialog('snippet-dialog'),
        );
        await save(page, database, 'no-snippet');
        await openWorkspace(page, 'no-snippet');
        expect(await snippets()).toEqual({
            preference: false,
            shown: false,
            dialog: false,
        });
        await expect(
            page.getByRole('menuitem', { name: 'Snippets' }),
        ).toBeHidden();
    });

    test('Lists the code in the Snippet dialog that is not saved as a snippet before a workspace save', async ({
        page,
    }) => {
        await onApp(page, (app) =>
            app.preferenceStore.preferences.set('codeSnippetsEnabled', true),
        );
        const carta = new PlaywrightDevPage(page);
        await carta.selectMenuItem('Snippets', 'Create New Snippet');
        await page
            .getByRole('textbox', { name: 'Enter execution string' })
            .fill('console.log("not saved");');
        await carta.selectMenuItem('File', 'Save Workspace');
        const dialog = workspaceDialog(page);
        const issue = dialog.getByTestId('workspace-save-issue');
        await expect(issue).toHaveText(
            'Could not save the code in the Snippet dialog: it is not saved as a snippetSave the snippet first, then save the workspace',
        );
        await dialog.getByPlaceholder('Enter workspace name').fill('snippet');
        await expect(workspaceSaveButton(dialog)).toHaveText(
            'Save without 1 item',
        );
    });

    test('Restores the text of the header search of the File Info dialog', async ({
        page,
    }) => {
        await onApp(page, (app) => {
            app.dialogStore.showDialog('file-info-dialog');
            app.dialogStore.setSelectedFileInfoDialogTab('image-header');
        });
        const dialog = page.getByTestId('file-info-dialog');
        const info = dialog.getByTestId('file-info');
        await info.hover();
        await info.locator('.header-search-button button').first().click();
        const search = dialog.getByPlaceholder('Search text');
        await search.fill('NAXIS');
        const searchText = () =>
            onApp(page, (app) => app.dialogStore.fileInfoSearchString);
        expect(await searchText()).toBe('NAXIS');

        const workspace = await save(page, database);
        expect(workspace.dialogs['file-info-dialog'].search).toBe('NAXIS');

        await search.fill('');
        await onApp(page, (app) =>
            app.dialogStore.hideDialog('file-info-dialog'),
        );
        await openWorkspace(page);
        await expect(dialog).toBeVisible();
        await expect(search).toHaveValue('NAXIS');
        // The search stays open after the restore ends.
        await page.waitForTimeout(500);
        await expect(search).toHaveValue('NAXIS');
        expect(await searchText()).toBe('NAXIS');
    });
});

test.describe('Workspace snapshot of the image toolbar and online queries', () => {
    useWorkspace();

    test('Restores the HiPS query form, and whether it queries by object or by center', async ({
        page,
    }) => {
        await onApp(page, (app) => {
            const hips = app.hipsQueryStore;
            hips.setHipsSurvey('CDS/P/DSS2/red');
            hips.setWidth(300);
            hips.setHeight(200);
            hips.setObject('M17');
            hips.setCenterX(10.5);
            hips.setCenterY(-20.25);
            hips.setFov(0.5);
            hips.setCoordsys('galactic');
            hips.setProjection('AZP');
            hips.setRotationAngle(30);
            hips.setQueryByObject(false);
        });
        const form = () =>
            onApp(page, (app) => app.hipsQueryStore.toWorkspaceConfig());
        const before = await form();
        expect(before).toEqual({
            survey: 'CDS/P/DSS2/red',
            width: 300,
            height: 200,
            byObject: false,
            object: 'M17',
            center: { x: 10.5, y: -20.25 },
            fov: 0.5,
            coordinateSystem: 'galactic',
            projection: 'AZP',
            rotation: 30,
        });
        const workspace = await save(page, database);
        expect(workspace.hipsQuery).toEqual(before);

        await onApp(page, (app) => {
            const hips = app.hipsQueryStore;
            hips.setObject('M42');
            hips.setFov(2);
            hips.setCoordsys('icrs');
            hips.setProjection('TAN');
            hips.setRotationAngle(0);
            hips.setQueryByObject(true);
        });
        expect(await form()).not.toEqual(before);
        await openWorkspace(page);
        expect(await form()).toEqual(before);
    });

    test('Restores the listed and the selected VizieR tables without querying VizieR again', async ({
        page,
    }) => {
        let queries = 0;
        const body = readFileSync(
            path.join(catalogFolder, 'catalog-sky.vot'),
            'utf8',
        );
        await page.route('**/viz-bin/votable?**', async (route) => {
            queries++;
            await route.fulfill({
                contentType: 'text/xml',
                body,
                headers: { 'access-control-allow-origin': '*' },
            });
        });
        await new PlaywrightDevPage(page).selectMenuItem(
            'View',
            'Online Data Query',
        );
        const dialog = page.getByRole('dialog', { name: 'Online Data Query' });
        await choose(
            page,
            dialog.getByTestId('catalog-query-database-select-button'),
            'VizieR',
        );
        await dialog
            .getByRole('button', { name: 'Query', exact: true })
            .click();
        await expect.poll(() => queries).toBe(1);
        await expect(dialog.getByText('Found 1 table(s)')).toBeVisible();
        // The placeholder of the list shows only while no table is selected.
        const tableList = dialog.locator('.bp6-tag-input input');
        await tableList.click();
        const items = page.locator('.vizier-mulit-select .bp6-menu-item');
        await expect(items.first()).toBeVisible();
        const listed = await items.allTextContents();
        await items.first().click();
        await page.keyboard.press('Escape');
        const tags = dialog.locator('.vizier-catalog-tag');
        await expect(tags).toHaveCount(1);
        const selected = await tags.first().textContent();

        const workspace = await save(page, database);
        expect(workspace.onlineCatalogQuery.vizierTables.length).toBe(
            listed.length,
        );
        expect(workspace.onlineCatalogQuery.vizierSelectedTables).toEqual([
            selected,
        ]);

        await dialog
            .getByTestId('catalog-query-clear-vizier-selection-button')
            .click();
        await expect(tags).toHaveCount(0);
        await openWorkspace(page);
        await expect(tags).toHaveCount(1);
        await expect(tags.first()).toHaveText(selected!);
        await tableList.click();
        // Each table is listed again by its name. A table without a description shows "undefined"
        // after a query, so compare the names only.
        await expect(items).toHaveText(
            workspace.onlineCatalogQuery.vizierTables.map(
                (table: any) => new RegExp(`^\\d+\\. .*${table.name}`),
            ),
        );
        await page.keyboard.press('Escape');
        expect(queries).toBe(1);
        // The restored list is saved again as it was.
        const again = await save(page, database, 'again');
        expect(again.onlineCatalogQuery.vizierTables).toEqual(
            workspace.onlineCatalogQuery.vizierTables,
        );

        // A workspace without a list clears the list.
        const empty = database.copy('roundtrip', 'empty');
        delete empty.onlineCatalogQuery.vizierTables;
        delete empty.onlineCatalogQuery.vizierSelectedTables;
        await openWorkspace(page, 'empty');
        await expect(tags).toHaveCount(0);
        // The count of the query is cleared with the list.
        await expect(dialog.getByText(/Found \d+ table/)).toHaveCount(0);
        // The dialog shows the list of tables only when there is one.
        await expect(tableList).toHaveCount(0);
        expect(queries).toBe(1);
    });

    test('Restores the image toolbar, the type of a new region and a mirrored cursor', async ({
        page,
    }) => {
        await onApp(page, (app) => {
            app.setToolbarExpanded(false);
            app.updateActiveLayer('catalog');
            // An ellipse, and the mouse creates regions.
            app.activeFrame.regionSet.setNewRegionType(4);
            app.activeFrame.regionSet.setMode(1);
            app.toggleCursorMirror();
        });
        const state = () =>
            onApp(page, (app) => ({
                expanded: app.isToolbarExpanded,
                layer: app.activeLayer,
                newRegionType: app.activeFrame.regionSet.newRegionType,
                mode: app.activeFrame.regionSet.mode,
                mirrored: app.isCursorMirrored,
            }));
        const before = await state();
        expect(before).toEqual({
            expanded: false,
            layer: 'catalog',
            newRegionType: 4,
            mode: 1,
            mirrored: true,
        });
        const workspace = await save(page, database);
        expect(workspace.toolbar).toEqual({
            expanded: false,
            activeLayer: 'catalog',
            newRegionType: 4,
            regionMode: 1,
        });
        expect(workspace.cursor.mirrored).toBe(true);

        await onApp(page, (app) => {
            app.setToolbarExpanded(true);
            app.updateActiveLayer('regionMoving');
            app.activeFrame.regionSet.setNewRegionType(3);
            app.activeFrame.regionSet.setMode(0);
            app.toggleCursorMirror();
        });
        await openWorkspace(page);
        expect(await state()).toEqual(before);
    });

    test('Restores the image that the Beam tab of the image view settings shows', async ({
        page,
    }) => {
        await load(page, 'HD163296_13CO_2-1_subimage.fits');
        await load(page, 'HD163296_C18O_2-1_subimage.fits', true);
        const shown = () =>
            onApp(page, (app) => {
                const beam = app.overlaySettings.beam;
                return [
                    app.getFrame(beam.selectedFileId)?.filename,
                    app.activeFrame.filename,
                ];
            });
        await onApp(page, (app) =>
            app.overlaySettings.beam.setSelectedFrame(
                app.frames[0].frameInfo.fileId,
            ),
        );
        const before = await shown();
        expect(before).toEqual([
            'HD163296_13CO_2-1_subimage.fits',
            'HD163296_C18O_2-1_subimage.fits',
        ]);
        const workspace = await save(page, database);
        expect(workspace.beamSettingsImageId).toBe(workspace.files[0].id);

        await onApp(page, (app) =>
            app.overlaySettings.beam.setSelectedFrame(
                app.activeFrame.frameInfo.fileId,
            ),
        );
        expect(await shown()).not.toEqual(before);
        await openWorkspace(page);
        expect(await shown()).toEqual(before);
    });

    test('Leaves a region that is not finished out of the saved workspace, and saves the rest', async ({
        page,
    }) => {
        await onApp(page, async (app) => {
            const regionSet = app.activeFrame.regionSet;
            await regionSet.addRegionAsync(
                3,
                [
                    { x: 20, y: 20 },
                    { x: 6, y: 6 },
                ],
                0,
                'Kept',
            );
            const unfinished = await regionSet.addRegionAsync(
                3,
                [
                    { x: 40, y: 40 },
                    { x: 6, y: 6 },
                ],
                0,
                'Unfinished',
            );
            // A region that the user is still drawing has a temporary ID below 0.
            unfinished.setRegionId(-5);
        });
        // The Save mode of the Workspace dialog lists the region before the save, with what the user can do.
        await new PlaywrightDevPage(page).selectMenuItem(
            'File',
            'Save Workspace',
        );
        const dialog = workspaceDialog(page);
        await expect(dialog.getByTestId('workspace-save-issue')).toHaveText([
            'Could not save the region "Unfinished" of catalog-image.fits: the region is not finished' +
                'Finish drawing the region, then save the workspace again',
        ]);
        await expect(workspaceSaveButton(dialog)).toHaveText(
            'Save without 1 item',
        );
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        const workspace = await save(page, database);
        expect(
            workspace.files[0].regionsSet.regions
                .map((region: any) => region.name)
                .filter(Boolean),
        ).toEqual(['Kept']);
        await expect(
            page.locator('.bp6-toast').filter({
                hasText: 'item(s) could not be saved in workspace "roundtrip"',
            }),
        ).toHaveCount(1);
        expect(await workspaceWarnings(page)).toContain(
            'Could not save the region "Unfinished" of catalog-image.fits: the region is not finished',
        );
    });

    test('Leaves the last used folder alone when a workspace opens its images', async ({
        page,
    }) => {
        await save(page, database);
        // Open an image from another folder, which is now the last used folder.
        await load(page, 'HD163296_13CO_2-1_subimage.fits');
        const folder = () =>
            onApp(page, (app) => app.fileBrowserStore.startingDirectory);
        const before = await folder();
        expect(before).not.toContain('catalogs');
        const preferences = new PreferenceLog();
        await preferences.install(page);
        // Open it over this session, whose last used folder the test checks.
        await openWorkspace(page, 'roundtrip', { fresh: false });
        expect(
            await onApp(page, (app) => app.activeFrame.frameInfo.directory),
        ).toContain('catalogs');
        expect(await folder()).toBe(before);
        expect(preferences.writes).toEqual([]);
    });
});

test.describe('Workspace snapshot of generated images, panels and settings', () => {
    useWorkspace();

    /** Opens the PV Generator on a line region of a cube, and starts the PV preview. */
    async function startPvPreview(page: Page) {
        await load(page, 'HD163296_13CO_2-1_subimage.fits');
        await page.getByTestId('line-region-shortcut-button').click();
        await page.locator('.region-stage > .konvajs-content > canvas').click({
            position: { x: 359, y: 242 },
        });
        await new PlaywrightDevPage(page).selectMenuItem(
            'Widgets',
            'PV Generator',
        );
        await pvCutDropdown(page).selectOption({ label: 'Region 1' });
        await previewButton(page).click();
        await expect(previewWidget(page)).toBeVisible({ timeout: 30_000 });
    }
    const previewColormap = (page: Page) =>
        onApp(
            page,
            (app) =>
                [...app.widgetsStore.pvGeneratorWidgets.values()][0]
                    ?.previewFrame?.renderConfig.colorMap ?? null,
        );

    test('Makes the PV preview active again, and puts its viewer back below the PV Generator', async ({
        page,
    }) => {
        test.setTimeout(120_000);
        await startPvPreview(page);
        const state = () =>
            onApp(page, (app) => {
                const widgets = app.widgetsStore.floatingWidgets;
                const idOf = (type: string) =>
                    widgets.find((widget: any) => widget.type === type)?.id;
                const generator = [
                    ...app.widgetsStore.pvGeneratorWidgets.values(),
                ][0];
                return {
                    isPreviewActive:
                        !!generator?.previewFrame &&
                        app.activeFrame === generator.previewFrame,
                    isViewerBelowGenerator:
                        app.zIndexManager.findIndex(idOf('pv-preview')) <
                        app.zIndexManager.findIndex(idOf('pv-generator')),
                };
            });
        // Click the preview to make it active, and click the title of the PV Generator to bring it
        // in front of the viewer, as the user does.
        await onApp(page, (app) => app.updateActiveImageByFrame(app.frames[0]));
        await previewWidget(page).click();
        const generatorId = await onApp(
            page,
            (app) =>
                app.widgetsStore.floatingWidgets.find(
                    (widget: any) => widget.type === 'pv-generator',
                ).id,
        );
        await page
            .getByTestId(`${generatorId}-header-title`)
            .click({ position: { x: 10, y: 5 } });
        expect(await state()).toEqual({
            isPreviewActive: true,
            isViewerBelowGenerator: true,
        });

        const workspace = await save(page, database);
        const saved: any = Object.values(workspace.plotWidgets).find(
            (config: any) => config.type === 'pv-generator',
        );
        expect(saved.preview.isActive).toBe(true);
        expect(saved.preview.panel.widgetsBelow).toBe(0);

        await openWorkspace(page);
        await expect(previewWidget(page)).toBeVisible({ timeout: 30_000 });
        expect(await workspaceWarnings(page)).toEqual([]);
        expect(await state()).toEqual({
            isPreviewActive: true,
            isViewerBelowGenerator: true,
        });
    });

    test('Restores a docked PV Preview Viewer in its place, and shows the preview in it again', async ({
        page,
    }) => {
        test.setTimeout(120_000);
        await startPvPreview(page);
        // Dock the viewer as dropping its pin on the image view does.
        await onApp(page, (app) => {
            const config = app.widgetsStore.floatingWidgets.find(
                (widget: any) => widget.type === 'pv-preview',
            );
            const model = app.layoutStore.layoutModel;
            let tabsetId = '';
            model.visitNodes((node: any) => {
                if (
                    node.getType() === 'tab' &&
                    node.getComponent() === 'image-view'
                ) {
                    tabsetId = node.getParent().getId();
                }
            });
            model.doAction({
                type: 'FlexLayout_AddTab',
                data: {
                    json: {
                        type: 'tab',
                        component: config.type,
                        name: config.title,
                        id: config.id,
                        config: { id: config.parentId },
                    },
                    toNode: tabsetId,
                    location: 'center',
                    index: -1,
                    select: false,
                },
            });
            app.widgetsStore.removeFloatingWidget(config.id, true);
            // Starting the preview put it in front. Put the cube back in front.
            app.updateActiveImageByFrame(app.frames[0]);
        });
        await expect(previewWidget(page)).toBeHidden();
        const componentIds = (layout: any) => {
            const ids: string[] = [];
            const visit = (node: any) => {
                if (!node || typeof node !== 'object') return;
                if (node.type === 'component') ids.push(node.id);
                (Array.isArray(node.content) ? node.content : []).forEach(
                    visit,
                );
            };
            visit(layout?.docked);
            return ids;
        };
        const workspace = await save(page, database);
        expect(componentIds(workspace.layout)).toContain('pv-preview');
        expect(componentIds(workspace.layout)).toContain('render-config');
        const findViewer = (node: any): any => {
            if (!node || typeof node !== 'object') return undefined;
            if (node.type === 'component' && node.id === 'pv-preview')
                return node;
            for (const child of Array.isArray(node.content)
                ? node.content
                : []) {
                const found = findViewer(child);
                if (found) return found;
            }
            return undefined;
        };
        expect(findViewer(workspace.layout.docked).widgetSettings).toEqual({
            pvGeneratorId: expect.stringMatching(/^pv-generator/),
        });

        // Change the layout, so that a layout that is not restored would show.
        await onApp(page, (app) => app.layoutStore.applyLayout('Cube View'));
        await openWorkspace(page);

        expect(await workspaceWarnings(page)).toEqual([]);
        // Recomputing the preview must leave the saved image tab selected.
        await expect(page.locator('.region-stage').first()).toBeVisible();
        await expect(previewWidget(page)).toBeHidden();
        await page
            .locator('.flexlayout__tab_button')
            .filter({ hasText: 'PV Preview Viewer' })
            .click();
        await expect(previewWidget(page)).toBeVisible({ timeout: 30_000 });
        // The viewer is docked where it was, shows the preview, and does not open a floating viewer too.
        const viewer = await onApp(page, (app) => {
            let tab: any;
            app.layoutStore.layoutModel.visitNodes((node: any) => {
                if (
                    node.getType() === 'tab' &&
                    node.getComponent() === 'pv-preview'
                )
                    tab = node;
            });
            const generatorId = tab?.getConfig()?.id;
            return {
                generatorId,
                hasPreview:
                    !!app.widgetsStore.pvGeneratorWidgets.get(generatorId)
                        ?.previewFrame,
                floating: app.widgetsStore.floatingWidgets.filter(
                    (widget: any) => widget.type === 'pv-preview',
                ).length,
            };
        });
        expect(viewer).toEqual({
            generatorId: expect.stringMatching(/^pv-generator-\d+$/),
            hasPreview: true,
            floating: 0,
        });
        // The preview fits the docked viewer, not the default size of a floating viewer.
        expect(
            await onApp(page, (app) => {
                const store = [
                    ...app.widgetsStore.pvGeneratorWidgets.values(),
                ][0];
                return [
                    store.previewFullViewWidth,
                    store.previewFullViewHeight,
                ];
            }),
        ).not.toEqual([550, 620]);
        // The docked widgets are the ones that the workspace saved.
        const restored = await onApp(page, (app) =>
            app.layoutStore.currentLayoutConfig('workspace'),
        );
        expect(componentIds(restored)).toEqual(componentIds(workspace.layout));
    });

    test('Opens the cube with its world coordinates when the PV preview was in front', async ({
        page,
    }) => {
        test.setTimeout(120_000);
        await startPvPreview(page);
        // Starting the preview put it in front, so the workspace closes the preview first when it opens.
        expect(await onApp(page, (app) => app.activeFrame?.isPreview)).toBe(
            true,
        );
        await save(page, database);

        await openWorkspace(page);

        await expect(previewWidget(page)).toBeVisible({ timeout: 30_000 });
        expect(
            await onApp(page, (app) => ({
                isValidWcs: app.frames[0].isValidWcs,
                spectralSystem: app.frames[0].spectralSystem,
            })),
        ).toEqual({
            isValidWcs: true,
            spectralSystem: expect.stringMatching(/\S/),
        });
        expect(await workspaceWarnings(page)).toEqual([]);
    });

    test('Keeps the restored WCS overlay when the PV preview is made again', async ({
        page,
    }) => {
        test.setTimeout(120_000);
        await startPvPreview(page);
        const overlay = () =>
            onApp(page, (app) => {
                const settings = app.overlaySettings;
                return {
                    grid: settings.grid.isVisible,
                    colorbar: settings.colorbar.isVisible,
                    color: settings.global.color,
                };
            });
        const preferred = await onApp(page, (app) => ({
            grid: app.preferenceStore.isAstGridVisible,
            colorbar: app.preferenceStore.isColorbarVisible,
            color: app.preferenceStore.astColor,
        }));
        // Show the overlay unlike the preferences.
        const shown = {
            grid: !preferred.grid,
            colorbar: !preferred.colorbar,
            color: preferred.color === 'auto-red' ? 'auto-green' : 'auto-red',
        };
        await onApp(
            page,
            (app, shown) => {
                app.overlaySettings.grid.setVisible(shown.grid);
                app.overlaySettings.colorbar.setVisible(shown.colorbar);
                app.overlaySettings.global.setColor(shown.color);
                // Starting the preview put it in front. Put the cube back in front.
                app.updateActiveImageByFrame(app.frames[0]);
            },
            shown,
        );
        expect(await overlay()).toEqual(shown);
        await save(page, database);
        await openWorkspace(page);

        await expect(previewWidget(page)).toBeVisible({ timeout: 30_000 });
        expect(await overlay()).toEqual(shown);
        expect(await workspaceWarnings(page)).toEqual([]);
    });

    test('Makes the PV preview again with its render settings and the place of its viewer, and keeps the image in front', async ({
        page,
    }) => {
        test.setTimeout(120_000);
        await startPvPreview(page);
        const viewer = () =>
            onApp(page, (app) => {
                const config = app.widgetsStore.floatingWidgets.find(
                    (widget: any) => widget.type === 'pv-preview',
                );
                return config
                    ? [
                          config.defaultX,
                          config.defaultY,
                          config.defaultWidth,
                          config.defaultHeight,
                      ]
                    : null;
            });
        await onApp(page, (app) => {
            [
                ...app.widgetsStore.pvGeneratorWidgets.values(),
            ][0].previewFrame.renderConfig.setColorMap('viridis');
            const config = app.widgetsStore.floatingWidgets.find(
                (widget: any) => widget.type === 'pv-preview',
            );
            config.setDefaultPosition(120, 140);
            config.setDefaultSize(420, 360);
            // Starting the preview put it in front. Put the cube back in front.
            app.updateActiveImageByFrame(app.frames[0]);
        });
        expect(await previewColormap(page)).toBe('viridis');
        expect(await viewer()).toEqual([120, 140, 420, 360]);
        const front = () => onApp(page, (app) => app.activeFrame.filename);
        expect(await front()).toBe('HD163296_13CO_2-1_subimage.fits');
        const workspace = await save(page, database);
        const saved: any = Object.values(workspace.plotWidgets).find(
            (config: any) => config.type === 'pv-generator',
        );
        expect(saved.preview).toMatchObject({
            renderConfig: expect.objectContaining({ colorMap: 'viridis' }),
            cubeSize: expect.any(Number),
            panel: { x: 120, y: 140, width: 420, height: 360 },
        });

        await previewCloseBtn(page).click();
        await expect(previewWidget(page)).toBeHidden();
        // The test sets the size of the viewer in the store, which does not resize the open viewer.
        // So the saved view of the preview fits another size than the restored viewer has.
        await openWorkspace(page, 'roundtrip', { checkSave: false });
        await expect(previewWidget(page)).toHaveCount(1, { timeout: 30_000 });
        await expect(previewWidget(page)).toBeVisible();
        await expect.poll(() => previewColormap(page)).toBe('viridis');
        expect(await viewer()).toEqual([120, 140, 420, 360]);
        expect(await front()).toBe('HD163296_13CO_2-1_subimage.fits');
        expect(await workspaceWarnings(page)).toEqual([]);
    });

    test('Puts back the zoom and the center of the PV preview, scaled by the size of its viewer', async ({
        page,
    }) => {
        test.setTimeout(120_000);
        await startPvPreview(page);
        const view = () =>
            onApp(page, (app) => {
                const frame = [
                    ...app.widgetsStore.pvGeneratorWidgets.values(),
                ][0]?.previewFrame;
                const round = (value: number) => Number(value.toFixed(3));
                return frame
                    ? {
                          zoom: [
                              round(frame.effectiveZoomLevel.x),
                              round(frame.effectiveZoomLevel.y),
                          ],
                          center: [
                              round(frame.center.x),
                              round(frame.center.y),
                          ],
                      }
                    : null;
            });
        // The viewer fits the zoom to its size. Zoom in from there and move the center.
        await expect.poll(view).not.toBeNull();
        const fitted = await view();
        await onApp(page, (app) => {
            const frame = [...app.widgetsStore.pvGeneratorWidgets.values()][0]
                .previewFrame;
            frame.setAxisZoom(
                frame.effectiveZoomLevel.x * 2,
                frame.effectiveZoomLevel.y * 2,
            );
            frame.setCenter(frame.center.x + 5, frame.center.y + 3);
            // Starting the preview put it in front. Put the cube back in front.
            app.updateActiveImageByFrame(app.frames[0]);
        });
        const zoomed = await view();
        expect(zoomed).not.toEqual(fitted);
        const workspace = await save(page, database);
        const saved: any = Object.values(workspace.plotWidgets).find(
            (config: any) => config.type === 'pv-generator',
        );
        expect(saved.preview.view).toEqual({
            center: expect.any(Object),
            zoomLevel: expect.any(Number),
            axisZoomLevel: expect.any(Object),
            zoomAxis: expect.any(String),
            viewSize: {
                width: expect.any(Number),
                height: expect.any(Number),
                devicePixelRatio: expect.any(Number),
            },
        });

        await previewCloseBtn(page).click();
        await expect(previewWidget(page)).toBeHidden();
        await openWorkspace(page);
        await expect(previewWidget(page)).toBeVisible({ timeout: 30_000 });
        await expect.poll(view).toEqual(zoomed);
        // The viewer fits the zoom again on a later resize. Check that no resize after the restore did.
        await page.waitForTimeout(1500);
        expect(await view()).toEqual(zoomed);
        expect(await workspaceWarnings(page)).toEqual([]);

        // A viewer twice as tall as the saved one shows the same part of the preview at twice the
        // zoom. A preview is stretched to its viewer, so only the heights count.
        saved.preview.view.viewSize.height /= 2;
        database.entries.set('roundtrip', workspace);
        await openWorkspace(page);
        await expect(previewWidget(page)).toBeVisible({ timeout: 30_000 });
        await expect
            .poll(async () => (await view())?.zoom[1])
            .toBeCloseTo(zoomed.zoom[1] * 2, 2);
        await page.waitForTimeout(1500);
        const scaled = await view();
        expect(scaled.zoom[1]).toBeCloseTo(zoomed.zoom[1] * 2, 2);
        expect(scaled.zoom[0]).toBeCloseTo(zoomed.zoom[0] * 2, 2);
        expect(scaled.center).toEqual(zoomed.center);
        expect(await workspaceWarnings(page)).toEqual([]);
    });

    test('Makes the PV preview again as it was made, after the settings of the PV Generator changed', async ({
        page,
    }) => {
        test.setTimeout(120_000);
        await startPvPreview(page);
        const previewSize = () =>
            onApp(page, (app) => {
                const info = [
                    ...app.widgetsStore.pvGeneratorWidgets.values(),
                ][0]?.previewFrame?.frameInfo.fileInfoExtended;
                return info ? [info.width, info.height] : null;
            });
        const made = await previewSize();
        expect(made).not.toBeNull();
        // Change a setting after the preview was made. The preview shows the old setting until it is made again.
        await onApp(page, (app) =>
            [...app.widgetsStore.pvGeneratorWidgets.values()][0].setXYRebin(2),
        );
        expect(await previewSize()).toEqual(made);
        const workspace = await save(page, database);
        const saved: any = Object.values(workspace.plotWidgets).find(
            (config: any) => config.type === 'pv-generator',
        );
        expect(saved.preview.request).toMatchObject({ xyRebin: 1 });

        await previewCloseBtn(page).click();
        await expect(previewWidget(page)).toBeHidden();
        await openWorkspace(page);
        await expect(previewWidget(page)).toBeVisible({ timeout: 30_000 });
        await expect.poll(previewSize).toEqual(made);
        // The widget keeps the setting that the user changed.
        expect(
            await onApp(
                page,
                (app) =>
                    [...app.widgetsStore.pvGeneratorWidgets.values()][0]
                        .xyRebin,
            ),
        ).toBe(2);
        expect(await workspaceWarnings(page)).toEqual([]);
        // A preview made with the changed setting has another size.
        await previewCloseBtn(page).click();
        await expect(previewWidget(page)).toBeHidden();
        await previewButton(page).click();
        await expect(previewWidget(page)).toBeVisible({ timeout: 30_000 });
        await expect.poll(previewSize).not.toEqual(made);
    });

    test('Lets the user skip a spectral line query that does not answer, and restores the rest', async ({
        page,
    }) => {
        let answer = true;
        await page.route('https://splatalogue.online/**', async (route) => {
            // After the save, the query never answers.
            if (!answer) return;
            await route.fulfill({
                json: [
                    {
                        species_id: 1,
                        name: 'Alpha',
                        chemical_name: 'Alpha',
                        orderedFreq: '999.995',
                        resolved_QNs: '1-0',
                        linelist: 'Mock',
                    },
                ],
            });
        });
        await new PlaywrightDevPage(page).selectMenuItem(
            'Widgets',
            'Spectral Line Query',
        );
        await page
            .getByTestId('spectral-line-query-mode-dropdown')
            .selectOption('Range');
        await page
            .getByTestId('spectral-line-query-unit-dropdown')
            .selectOption('MHz');
        await page.getByTestId('spectral-line-query-from-input').fill('999.98');
        await page.getByTestId('spectral-line-query-from-input').press('Tab');
        await page.getByTestId('spectral-line-query-to-input').fill('1000.01');
        await page.getByTestId('spectral-line-query-to-input').press('Tab');
        await page
            .locator('.spectral-line-query-widget')
            .getByRole('button', { name: 'Query', exact: true })
            .click();
        await expect(
            page.getByTestId('spectral-line-query-result-info'),
        ).toContainText('1');
        await onApp(page, (app) =>
            app.dialogStore.showDialog('contour-dialog'),
        );
        await save(page, database);
        await onApp(page, (app) =>
            app.dialogStore.hideDialog('contour-dialog'),
        );

        answer = false;
        await new PlaywrightDevPage(page).selectMenuItem(
            'File',
            'Open Workspace',
        );
        const dialog = workspaceDialog(page);
        await dialog
            .locator('.filename-cell')
            .getByText('roundtrip', { exact: true })
            .click();
        await dialog
            .getByRole('button', { name: /^Open( without \d+ items?)?$/ })
            .click({ timeout: 15_000 });
        await expect(page.getByTestId('workspace-restore-step')).toContainText(
            'Restoring the results of the widgets, such as a spectral line query',
            { timeout: 15_000 },
        );
        await page.getByTestId('workspace-restore-skip-button').click();
        await expect
            .poll(() => onApp(page, (app) => app.isLoadingWorkspace))
            .toBe(false);
        // The steps after the wait ran: the dialog is open again.
        await expect(page.getByTestId('contour-dialog')).toBeVisible();
        expect(await workspaceWarnings(page)).toContain(
            'Skipped waiting for the results of the widgets, such as a spectral line query or a PV preview. A result that still comes shows without its saved settings',
        );
    });

    test('Warns before opening a workspace whose PV preview is larger than the PV preview cube size limit', async ({
        page,
    }) => {
        test.setTimeout(120_000);
        await startPvPreview(page);
        const workspace = await save(page, database);
        const pvOf = (saved: any): any =>
            Object.values(saved.plotWidgets).find(
                (config: any) => config.type === 'pv-generator',
            );
        // The preview of the small test cube is far below the limit, so make the saved one larger.
        expect(pvOf(workspace).preview.cubeSize).toBeLessThan(1);
        pvOf(database.copy('roundtrip', 'large')).preview.cubeSize = 2.5;
        const limit = await onApp(
            page,
            (app) => app.preferenceStore.pvPreviewCubeSizeLimit,
        );
        expect(limit).toBeLessThan(2.5);

        await new PlaywrightDevPage(page).selectMenuItem(
            'File',
            'Open Workspace',
        );
        const dialog = workspaceDialog(page);
        const warnings = dialog.getByTestId('workspace-info-warnings');
        await dialog
            .locator('.filename-cell')
            .getByText('roundtrip', { exact: true })
            .click();
        await expect(
            dialog.getByRole('button', {
                name: /^Open( without \d+ items?)?$/,
            }),
        ).toBeEnabled({ timeout: 15_000 });
        await expect(warnings).toHaveCount(0);
        await dialog
            .locator('.filename-cell')
            .getByText('large', { exact: true })
            .click();
        await expect(warnings).toHaveText(
            `A PV preview needs about 2.5 GB, more than the PV preview cube size limit of ${limit} GB. Raise the limit in Preferences > Performance to show the preview.`,
            { timeout: 15_000 },
        );
        await page.keyboard.press('Escape');
    });

    test('Warns about a workspace that a newer version of CARTA saved, and says why one that is not valid cannot be read', async ({
        page,
    }) => {
        const workspace = await save(page, database);
        expect(workspace.workspaceVersion).toBe(100);
        database.copy('roundtrip', 'newer').workspaceVersion = 101;
        Object.assign(database.copy('roundtrip', 'newer broken'), {
            workspaceVersion: 101,
            files: 'not a list',
        });
        database.copy('roundtrip', 'broken').files = 'not a list';
        const newer =
            'A newer version of CARTA saved this workspace, with workspace version 101. This version of CARTA reads workspace version 100, so it may not restore every setting.';

        await new PlaywrightDevPage(page).selectMenuItem(
            'File',
            'Open Workspace',
        );
        const dialog = workspaceDialog(page);
        const pick = (name: string) =>
            dialog
                .locator('.filename-cell')
                .getByText(name, { exact: true })
                .click();
        const info = dialog.getByTestId('workspace-info');
        await pick('newer broken');
        await expect(
            dialog.getByText(
                'A newer version of CARTA saved this workspace, with workspace version 101. This version of CARTA cannot read it.',
            ),
        ).toBeVisible();
        await expect(info).toHaveCount(0);
        await pick('broken');
        await expect(
            dialog.getByText('Could not read the workspace', { exact: true }),
        ).toBeVisible();
        await pick('roundtrip');
        await expect(info).toBeVisible();
        await expect(dialog.getByTestId('workspace-info-warnings')).toHaveCount(
            0,
        );
        await pick('newer');
        await expect(dialog.getByTestId('workspace-info-warnings')).toHaveText(
            newer,
        );
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();

        // The restore of the newer workspace reports the version, even when everything was restored.
        await openWorkspace(page, 'newer');
        const report = page.locator('.workspace-restore-report-dialog');
        await expect(
            report.getByTestId('workspace-restore-report-newer-version'),
        ).toHaveText(newer);
        await expect(
            report.getByTestId('workspace-restore-report-left-out'),
        ).toHaveCount(0);
        expect(await workspaceWarnings(page)).toContain(newer);
        await report
            .getByTestId('workspace-restore-report-close-button')
            .click();
        await expect(report).toBeHidden();

        // A workspace of this version that was restored in full shows no report.
        await openWorkspace(page);
        await page.waitForTimeout(500);
        await expect(report).toHaveCount(0);
    });

    test('Restores the auto spatial matching switch of the moment generator', async ({
        page,
    }) => {
        const matching = () => onApp(page, (app) => app.shouldMatchMoment);
        await onApp(page, (app) => app.toggleMomentToMatch());
        expect(await matching()).toBe(false);
        const workspace = await save(page, database);
        expect(workspace.momentAutoMatching).toBe(false);

        await onApp(page, (app) => app.toggleMomentToMatch());
        expect(await matching()).toBe(true);
        await openWorkspace(page);
        expect(await matching()).toBe(false);
    });

    test('Restores a changed rest frequency, and the channels of the velocities with it', async ({
        page,
    }) => {
        await load(page, 'conv-vrad.fits');
        const channels = () =>
            onApp(page, (app) => {
                const frame = app.activeFrame;
                return [
                    frame.restFreqStore.restFreqInHz,
                    ...frame.channelValues.map((value: number) =>
                        frame.findChannelIndexByValue(value),
                    ),
                ];
            });
        expect(await channels()).toEqual([115.2712018e9, 0, 1, 2, 3, 4]);
        await onApp(page, (app) =>
            app.activeFrame.restFreqStore.setCustomVal(100),
        );
        expect(await channels()).toEqual([100e9, 0, 1, 2, 3, 4]);
        await save(page, database);
        await openWorkspace(page);
        await expect.poll(channels).toEqual([100e9, 0, 1, 2, 3, 4]);
    });

    test('Restores the component and the coordinates that the Image Fitting dialog shows', async ({
        page,
    }) => {
        await onApp(page, (app) => {
            const fitting = app.imageFittingStore;
            // The coordinate choice shows only without automatic initial values.
            fitting.setIsAutoInitVal(false);
            fitting.setComponents(2);
            fitting.setSelectedComponentIndex(1);
            fitting.setCoordinate('World');
            app.dialogStore.showDialog('fitting-dialog');
        });
        const state = () =>
            onApp(page, (app) => [
                app.imageFittingStore.selectedComponentIndex,
                app.imageFittingStore.coordinate,
            ]);
        expect(await state()).toEqual([1, 'World']);
        const dialog = page.getByTestId('fitting-dialog');
        await expect(
            dialog.getByRole('radio', { name: 'World', exact: true }),
        ).toBeChecked();
        const workspace = await save(page, database);
        expect(workspace.imageFitting).toMatchObject({
            selectedComponent: 1,
            coordinate: 'World',
        });

        await onApp(page, (app) => {
            app.imageFittingStore.setSelectedComponentIndex(0);
            app.imageFittingStore.setCoordinate('Image');
        });
        await openWorkspace(page);
        expect(await state()).toEqual([1, 'World']);
        await expect(
            dialog.getByRole('radio', { name: 'World', exact: true }),
        ).toBeChecked();
    });

    test('Restores the tabs of the Image View and Image List settings panels, the rest frequency image and the Image List column widths', async ({
        page,
    }) => {
        await load(page, 'HD163296_13CO_2-1_subimage.fits', true);
        await onApp(page, (app) => {
            if (!app.widgetsStore.layerListWidgets.size)
                app.widgetsStore.createFloatingWidgetOfType('layer-list');
            const list = [...app.widgetsStore.layerListWidgets.values()][0];
            list.setSettingsTabId(1);
            list.setSelectedFrameIndex(1);
            list.setColumnWidth(0, 210);
            app.imageViewConfigStore.setSettingsTab('Numbers');
            app.imageViewConfigStore.setPanAndZoomCoordinate('Image');
        });
        const state = () =>
            onApp(page, (app) => {
                const list = [...app.widgetsStore.layerListWidgets.values()][0];
                return {
                    listTab: list.settingsTabId,
                    restFrequencyImage: list.selectedFrameIndex,
                    widths: [...list.columnWidths],
                    viewTab: app.imageViewConfigStore.settingsTab,
                    panAndZoom: app.imageViewConfigStore.panAndZoomCoordinate,
                };
            });
        const before = await state();
        expect(before).toMatchObject({
            listTab: 1,
            restFrequencyImage: 1,
            viewTab: 'Numbers',
            panAndZoom: 'Image',
        });
        expect(before.widths[0]).toBe(210);
        await save(page, database);

        await onApp(page, (app) => {
            const list = [...app.widgetsStore.layerListWidgets.values()][0];
            list.setSettingsTabId(0);
            list.setSelectedFrameIndex(0);
            list.setColumnWidth(0, 132);
            app.imageViewConfigStore.setSettingsTab('Pan and Zoom');
            app.imageViewConfigStore.setPanAndZoomCoordinate('World');
        });
        expect(await state()).not.toEqual(before);
        await openWorkspace(page);
        expect(await state()).toEqual(before);
    });

    test('Opens the settings panel of an Image List on the Image List it belongs to, though the Image Lists get other layout IDs', async ({
        page,
    }) => {
        await load(page, 'HD163296_13CO_2-1_subimage.fits', true);
        // Open two floating Image Lists, close the first one and open the settings of the second one.
        // A restore gives the second one the first free layout ID, which it did not have.
        const shown = await onApp(page, (app) => {
            const widgets = app.widgetsStore;
            const before = new Set(widgets.layerListWidgets.keys());
            widgets.createFloatingWidgetOfType('layer-list');
            const first = [...widgets.layerListWidgets.keys()].find(
                (id: string) => !before.has(id),
            );
            widgets.createFloatingWidgetOfType('layer-list');
            const second = [...widgets.layerListWidgets.keys()].find(
                (id: string) => !before.has(id) && id !== first,
            );
            widgets.removeFloatingWidget(first);
            widgets.createFloatingSettingsWidget(
                'Image List',
                second,
                'layer-list',
            );
            return {
                second,
                widgetId: widgets.layerListWidgets.get(second).widgetId,
            };
        });
        const panelOwner = () =>
            onApp(page, (app) => {
                const widgets = app.widgetsStore;
                const panel = widgets.floatingWidgets.find(
                    (widget: any) =>
                        widget.type === 'floating-settings' &&
                        widget.parentType === 'layer-list',
                );
                return panel
                    ? widgets.layerListWidgets.get(panel.parentId)?.widgetId
                    : undefined;
            });
        expect(await panelOwner()).toBe(shown.widgetId);
        await save(page, database);

        await onApp(page, (app) => app.layoutStore.applyLayout('Default'));
        await openWorkspace(page);

        expect(await workspaceWarnings(page)).toEqual([]);
        expect(
            await onApp(page, (app) => [
                ...app.widgetsStore.layerListWidgets.keys(),
            ]),
        ).not.toContain(shown.second);
        expect(await panelOwner()).toBe(shown.widgetId);
    });

    test('Keeps the number formats of the WCS overlay when the WCS type preference of the opener gives other formats', async ({
        page,
    }) => {
        const formats = () =>
            onApp(page, (app) => [
                app.overlaySettings.numbers.formatTypeX,
                app.overlaySettings.numbers.formatTypeY,
            ]);
        const saved = await formats();
        await save(page, database);

        const preferences = new PreferenceLog();
        await preferences.install(page);
        await onApp(page, (app) =>
            app.preferenceStore.setPreference('wcsType', 'degrees'),
        );
        // An image that opens takes the formats of the WCS type preference.
        await load(page, 'catalog-image.fits', false, catalogFolder);
        const opener = await formats();
        expect(opener).not.toEqual(saved);
        await openWorkspace(page);
        expect(await formats()).toEqual(saved);
        // The saved WCS type applies for the session only. The stored preference stays.
        expect(
            await onApp(page, (app) => [
                app.preferenceStore.wcsType,
                app.preferenceStore.preferences.get('wcsType'),
            ]),
        ).toEqual(['automatic', 'degrees']);
    });

    test('Keeps the restored WCS overlay when an image opens, until the user changes a preference', async ({
        page,
    }) => {
        await load(page, 'HD163296_13CO_2-1_subimage.fits', true);
        const overlay = () =>
            onApp(page, (app) => ({
                grid: app.overlaySettings.grid.isVisible,
                width: app.overlaySettings.colorbar.width,
            }));
        const preferred = await onApp(page, (app) => ({
            grid: app.preferenceStore.isAstGridVisible,
            width: app.preferenceStore.colorbarWidth,
        }));
        // Show the overlay unlike the preferences.
        const shown = { grid: !preferred.grid, width: preferred.width + 10 };
        await onApp(
            page,
            (app, shown) => {
                app.overlaySettings.grid.setVisible(shown.grid);
                app.overlaySettings.colorbar.setWidth(shown.width);
            },
            shown,
        );
        await save(page, database);
        await openWorkspace(page);
        expect(await overlay()).toEqual(shown);

        await load(page, 'HD163296_C18O_2-1_subimage.fits', true);
        expect(await overlay()).toEqual(shown);

        // A preference that the user changes reaches the next image. The other setting stays.
        const preferences = new PreferenceLog();
        await preferences.install(page);
        await onApp(
            page,
            (app, width) =>
                app.preferenceStore.setPreference('colorbarWidth', width),
            preferred.width + 5,
        );
        await load(page, 'catalog-image.fits', true, catalogFolder);
        expect(await overlay()).toEqual({
            grid: shown.grid,
            width: preferred.width + 5,
        });
    });

    test('Opens a workspace of version 1 as CARTA starts, without what the previous session showed', async ({
        page,
    }) => {
        await load(page, 'HD163296_13CO_2-1_subimage.fits', true);
        const preferred = await onApp(page, (app) => ({
            layout: app.preferenceStore.layout,
            cursorFrozen: app.preferenceStore.isCursorFrozen,
            spectralMatchingType: app.preferenceStore.spectralMatchingType,
        }));
        const images = () =>
            onApp(page, (app) =>
                app.frames.map((frame: any) => frame.filename),
            );
        const saved = await images();
        const legacy = await save(page, database, 'legacy');
        // Keep only what a workspace of version 1 saves.
        const version1Fields = [
            'colorBlendingImages',
            'date',
            'description',
            'editable',
            'files',
            'frontendVersion',
            'id',
            'name',
            'references',
            'selectedFile',
            'shared',
            'thumbnail',
            'workspaceVersion',
        ];
        for (const key of Object.keys(legacy)) {
            if (!version1Fields.includes(key)) delete legacy[key];
        }
        legacy.workspaceVersion = 1;
        for (const file of legacy.files) {
            Object.assign(file, file.source);
            delete file.source;
            delete file.type;
        }

        // The previous session.
        await onApp(
            page,
            (app, preferred) => {
                // The title and the numbers have no preference, so opening an image does not set them back.
                app.overlaySettings.title.setVisible(true);
                app.overlaySettings.numbers.setVisible(false);
                app.layoutStore.applyLayout(
                    preferred.layout === 'Cube View' ? 'Default' : 'Cube View',
                );
                app.logStore.setLevel(3);
                app.setCursorFrozen(!preferred.cursorFrozen);
                app.setSpectralMatchingType(
                    preferred.spectralMatchingType === 'FREQ' ? 'VRAD' : 'FREQ',
                );
                app.imageViewConfigStore.setSettingsTab('Beam');
                app.widgetsStore.createFloatingWidgetOfType('log');
                app.animatorStore.setFrameRate(9);
                app.setToolbarExpanded(false);
                app.dialogStore.showDialog('contour-dialog');
            },
            preferred,
        );
        const session = () =>
            onApp(page, (app) => ({
                title: app.overlaySettings.title.isVisible,
                numbers: app.overlaySettings.numbers.isVisible,
                logLevel: app.logStore.logLevel,
                cursorFrozen: app.isCursorFrozen,
                spectralMatchingType: app.spectralMatchingType,
                settingsTab: app.imageViewConfigStore.settingsTab,
                layout: app.layoutStore.currentLayoutName,
                floatingLog: app.widgetsStore.floatingWidgets.some(
                    (widget: any) => widget.type === 'log',
                ),
                frameRate: app.animatorStore.frameRate,
                toolbar: app.isToolbarExpanded,
                contourDialog:
                    app.dialogStore.dialogVisible.get('contour-dialog') ===
                    true,
            }));
        const before = await session();

        // Open it over the session that the test set up, so that a value left over from it shows.
        await openWorkspace(page, 'legacy', { fresh: false });

        expect(before).toMatchObject({
            title: true,
            numbers: false,
            logLevel: 3,
            cursorFrozen: !preferred.cursorFrozen,
            spectralMatchingType:
                preferred.spectralMatchingType === 'FREQ' ? 'VRAD' : 'FREQ',
            floatingLog: true,
            frameRate: 9,
            toolbar: false,
            contourDialog: true,
            settingsTab: 'Beam',
        });
        expect(before.layout).not.toBe(preferred.layout);
        expect(await session()).toEqual({
            title: false,
            numbers: true,
            logLevel: 1,
            cursorFrozen: preferred.cursorFrozen,
            spectralMatchingType: preferred.spectralMatchingType,
            settingsTab: 'Pan and Zoom',
            layout: preferred.layout,
            floatingLog: false,
            frameRate: 5,
            toolbar: true,
            contourDialog: false,
        });
        expect(await images()).toEqual(saved);
    });

    test('Keeps the frozen cursor and the spectral matching of a workspace given in the URL', async ({
        page,
    }) => {
        await load(page, 'HD163296_13CO_2-1_subimage.fits', true);
        const preferred = await onApp(page, (app) => ({
            cursorFrozen: app.preferenceStore.isCursorFrozen,
            spectralMatchingType: app.preferenceStore.spectralMatchingType,
        }));
        const saved = {
            cursorFrozen: !preferred.cursorFrozen,
            spectralMatchingType:
                preferred.spectralMatchingType === 'FREQ' ? 'VRAD' : 'FREQ',
        };
        await onApp(
            page,
            (app, saved) => {
                app.setCursorFrozen(saved.cursorFrozen);
                app.setSpectralMatchingType(saved.spectralMatchingType);
            },
            saved,
        );
        await save(page, database, 'url');

        // CARTA starts again, with the workspace in the URL.
        await page.goto('/?workspace=url');
        await page.waitForFunction(
            () =>
                (window as any).app?.frames?.length > 0 &&
                !(window as any).app.isLoadingWorkspace,
            undefined,
            { timeout: 30_000 },
        );

        expect(
            await onApp(page, (app) => ({
                cursorFrozen: app.isCursorFrozen,
                spectralMatchingType: app.spectralMatchingType,
            })),
        ).toEqual(saved);
    });

    test('Updates the list of the Save Workspace dialog when the session changes', async ({
        page,
    }) => {
        await onApp(page, async (app) => {
            const unfinished = await app.activeFrame.regionSet.addRegionAsync(
                3,
                [
                    { x: 40, y: 40 },
                    { x: 6, y: 6 },
                ],
                0,
                'Unfinished',
            );
            unfinished.setRegionId(-5);
        });
        await new PlaywrightDevPage(page).selectMenuItem(
            'File',
            'Save Workspace',
        );
        const dialog = workspaceDialog(page);
        await expect(dialog.getByTestId('workspace-save-issue')).toHaveCount(1);
        await onApp(page, (app) => {
            const regionSet = app.activeFrame.regionSet;
            regionSet.deleteRegion(
                regionSet.regions.find(
                    (region: any) => region.name === 'Unfinished',
                ),
            );
        });
        // The dialog stays open. Its list and its button follow the session.
        await expect(dialog.getByTestId('workspace-save-issue')).toHaveCount(0);
        await expect(workspaceSaveButton(dialog)).toHaveText('Save');
        await page.keyboard.press('Escape');
    });

    test('Refuses to save a workspace while a moment, PV or fitting image is being made', async ({
        page,
    }) => {
        const trySave = async () => {
            await new PlaywrightDevPage(page).selectMenuItem(
                'File',
                'Save Workspace',
            );
            const dialog = workspaceDialog(page);
            await dialog
                .getByPlaceholder('Enter workspace name')
                .fill('refused');
            // The dialog says why before the user saves, and the button and Enter do not save.
            await expect(
                dialog.getByTestId('workspace-save-blocker'),
            ).toHaveText(
                'Cannot save workspace while a moment or PV image is still being made or an image fitting is still running. Please wait for it to finish.',
            );
            await expect(workspaceSaveButton(dialog)).toHaveAttribute(
                'aria-disabled',
                'true',
            );
            await expect(workspaceSaveButton(dialog)).toHaveText('Save');
            await dialog
                .getByPlaceholder('Enter workspace name')
                .press('Enter');
            expect(database.entries.has('refused')).toBe(false);
            await page.keyboard.press('Escape');
        };
        for (const job of ['moments', 'pv', 'fitting'] as const) {
            await onApp(
                page,
                (app, job) => {
                    if (job === 'moments')
                        app.activeFrame.setIsRequestingMoments(true);
                    if (job === 'pv') app.activeFrame.setIsRequestingPV(true);
                    if (job === 'fitting')
                        app.imageFittingStore.setIsFitting(true);
                },
                job,
            );
            await trySave();
            await onApp(page, (app) => {
                app.activeFrame.setIsRequestingMoments(false);
                app.activeFrame.setIsRequestingPV(false);
                app.imageFittingStore.setIsFitting(false);
            });
        }
        await save(page, database, 'refused');
    });
});
