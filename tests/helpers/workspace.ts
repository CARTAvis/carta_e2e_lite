import { expect, type Locator, type Page, type TestInfo } from '../../fixtures';
import {
    fixtureBrowserPath,
    fixtureFolder,
    load,
    pixel,
    PlaywrightDevPage,
    renderedPixelRgb,
} from '../../utilities';
import path from 'node:path';
import { icdEvent } from './icd';

/** The workspace database of each page, so that `openWorkspace` can check the save of a restored session. */
const databases = new WeakMap<Page, WorkspaceDatabase>();
/** The name that `expectStableSave` saves the restored session under. The database keeps it apart from the others. */
const RECAPTURE_NAME = '__e2e_recapture__';
/** The name under which the backend checks each saved workspace. It is deleted after the check. */
const CHECK_NAME = '__e2e_schema_check__';
/** The largest workspace that the controller accepts by default (`database.maxItemSize`, 10 MiB). */
const MAX_ITEM_SIZE = 10 * 1024 * 1024;

/**
 * Returns why the backend or the controller would refuse the save of a workspace, or undefined. The
 * worker's backend checks the workspace against its workspace schema. It stores the workspace under
 * `CHECK_NAME`, which is then deleted.
 */
async function refusal(
    page: Page,
    url: string,
    body: string,
    workspace: unknown,
) {
    const size = Buffer.byteLength(body);
    if (size > MAX_ITEM_SIZE)
        return `it has ${size} bytes, more than the 10 MiB that the controller accepts`;
    const check = await page.request.put(url, {
        data: { workspaceName: CHECK_NAME, workspace },
    });
    if (!check.ok())
        return `the backend refused it with HTTP ${check.status()}, so it does not match the workspace schema; see backend-logs`;
    await page.request.delete(url, { data: { workspaceName: CHECK_NAME } });
    return undefined;
}

// Keep workspace persistence inside the browser context; FITS/catalog reads still use CARTA.
export class WorkspaceDatabase {
    readonly entries = new Map<string, any>();
    /** Each workspace as the app wrote it, by name, so that a test that edits a workspace can be told apart. */
    private readonly written = new Map<string, string>();
    /** The last workspace that `expectStableSave` saved. */
    recaptured: any;
    writes = 0;
    failWrites = false;
    /** Why the last save was refused, when the backend or the controller would refuse it. */
    refused?: string;
    /** Whether the app saved the workspace `name`, and no test edited it since. */
    isAsSaved(name: string) {
        return (
            this.entries.has(name) &&
            this.written.get(name) === JSON.stringify(this.entries.get(name))
        );
    }
    async install(page: Page) {
        databases.set(page, this);
        await page.route('**/database/list/workspaces', (route) =>
            route.fulfill({
                json: {
                    success: true,
                    workspaces: [...this.entries.keys()].map((name) => ({
                        name,
                        date: 1,
                    })),
                },
            }),
        );
        await page.route('**/database/workspace/**', (route) => {
            const name = decodeURIComponent(
                new URL(route.request().url()).pathname.split('/').at(-1)!,
            );
            return route.fulfill({
                json: {
                    success: this.entries.has(name),
                    workspace: this.entries.get(name),
                },
            });
        });
        await page.route('**/database/workspace', async (route) => {
            const { workspaceName, workspace } = route.request().postDataJSON();
            if (route.request().method() === 'DELETE') {
                this.entries.delete(workspaceName);
                await route.fulfill({ json: { success: true } });
            } else if (workspaceName === RECAPTURE_NAME) {
                this.recaptured = structuredClone(workspace);
                await route.fulfill({
                    json: {
                        success: true,
                        workspace: { id: workspaceName, editable: true },
                    },
                });
            } else if (this.failWrites) {
                await route.fulfill({ status: 503, json: { success: false } });
            } else if (
                (this.refused = await refusal(
                    page,
                    route.request().url(),
                    route.request().postData() ?? '',
                    workspace,
                ))
            ) {
                this.refused = `workspace "${workspaceName}": ${this.refused}`;
                await route.fulfill({ status: 400, json: { success: false } });
            } else {
                this.written.set(workspaceName, JSON.stringify(workspace));
                this.writes++;
                this.entries.set(workspaceName, structuredClone(workspace));
                await route.fulfill({
                    json: {
                        success: true,
                        workspace: { id: workspaceName, editable: true },
                    },
                });
            }
        });
    }
    copy(from: string, to: string) {
        const workspace = structuredClone(this.entries.get(from));
        this.entries.set(to, workspace);
        return workspace;
    }
}
export const catalog = (page: Page) =>
    page
        .locator('.catalog-overlay')
        .filter({ has: page.getByTestId('catalog-file-dropdown') })
        .first();
export const workspaceDialog = (page: Page) =>
    page.locator('.workspace-dialog');
export const catalogFolder = path.join(fixtureFolder, 'catalogs');
export const catalogDirectory = `${fixtureBrowserPath}/catalogs`;

export async function closeCatalogSettings(page: Page) {
    const close = page
        .locator(
            '[data-testid*="catalog-overlay"][data-testid*="floating-settings"][data-testid$="-header-close-button"]',
        )
        .first();
    await expect(close).toBeVisible();
    await close.click();
    await expect(page.locator('.catalog-settings')).toBeHidden();
}

export async function start(page: Page) {
    await new PlaywrightDevPage(page).goto();
    await load(page, 'catalog-image.fits', false, catalogFolder);
    await new PlaywrightDevPage(page).fillSnippetInput(
        'for (const widget of app.widgetsStore.spatialProfileWidgets.values()) { widget.setPrimaryLineColor("#215db0"); widget.setLineWidth(3); }',
    );
    await expect
        .poll(() => renderedPixelRgb(page, 8, 8))
        .not.toEqual([0, 0, 0, 0]);
}
export async function importCatalog(
    page: Page,
    name = 'catalog-sky.vot',
    rows = 5,
    directoryPath = catalogDirectory,
) {
    await new PlaywrightDevPage(page).selectMenuItem('File', 'Import Catalog');
    const browser = page.getByTestId('file-browser-dialog');
    await browser.locator('.edit-path-button').click();
    const directory = browser.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(directoryPath);
    await directory.press('Enter');
    const filter = browser.getByRole('textbox', {
        name: 'Filter by filename with fuzzy',
    });
    await filter.fill(name);
    await filter.press('Enter');
    await browser.getByText(name, { exact: true }).first().click();
    await browser
        .getByRole('button', { name: 'Load catalog', exact: true })
        .click();
    await expect(browser).toBeHidden();
    await expect(
        catalog(page).getByTestId('catalog-table-filtering-info'),
    ).toContainText(`total ${rows} entries`);
}
export async function choose(page: Page, button: Locator, name: string) {
    await button.click();
    await page.getByRole('menuitem', { name, exact: true }).last().click();
}
/**
 * Fails unless the backend stores user data and accepts changes. The frontend sends workspaces to the
 * server only when the backend's /config reports `database: "readWrite"`. A backend without
 * CARTAvis/carta-backend#1703 does not report it, so the frontend keeps workspaces in the browser.
 */
export async function expectBackendStoresUserData(backendUrl: string) {
    const config = await (await fetch(`${backendUrl}/config`)).json();
    expect(
        config.database,
        `${backendUrl}/config must report "database": "readWrite". The workspace tests need a backend with CARTAvis/carta-backend#1703.`,
    ).toBe('readWrite');
}
/**
 * The Save button of the Workspace dialog. It says "Checking…" while the session is checked, and
 * "Save without N items" when the workspace cannot keep some items. Its name also finds it on dev.
 */
export const workspaceSaveButton = (dialog: Locator) =>
    dialog.getByRole('button', {
        name: /^(Save|Save without \d+ items?|Checking…)$/,
    });
export async function save(
    page: Page,
    database: WorkspaceDatabase,
    name = 'roundtrip',
) {
    await new PlaywrightDevPage(page).selectMenuItem('File', 'Save Workspace');
    const dialog = workspaceDialog(page);
    await expect(dialog).toBeVisible();
    await dialog.getByPlaceholder('Enter workspace name').fill(name);
    await workspaceSaveButton(dialog).click();
    await expect(dialog).toBeHidden();
    expect(database.entries.has(name), database.refused).toBe(true);
    return database.entries.get(name);
}
/**
 * Opens a saved workspace from the Workspace dialog and waits for the restore to end. Each time the
 * restore pauses for Recovery, Skip all is clicked, so that the items are reported as skipped.
 *
 * @returns how many times the restore paused for Recovery.
 */
export async function openWorkspace(
    page: Page,
    name = 'roundtrip',
    {
        checkSave = true,
        fresh = true,
        preferences = {},
    }: {
        checkSave?: boolean;
        /** Opens the workspace in a new session, as another user does. False opens it over the session that the test has. */
        fresh?: boolean;
        /** The stored preferences of the user who opens the workspace, in a new session. */
        preferences?: Record<string, unknown>;
    } = {},
) {
    if (fresh) {
        await newSession(page, preferences);
    }
    const warningCount = (await workspaceWarnings(page)).length;
    await new PlaywrightDevPage(page).selectMenuItem('File', 'Open Workspace');
    const dialog = workspaceDialog(page);
    await dialog
        .locator('.filename-cell')
        .getByText(name, { exact: true })
        .click();
    // The dialog checks the files and the catalog mirrors first. Its button then names how many items it leaves out.
    // A mirror test waits up to 10 s for an answer.
    const openButton = dialog.getByRole('button', {
        name: /^Open( without \d+ items?)?$/,
    });
    await expect(openButton).toBeVisible({ timeout: 15000 });
    await openButton.click();
    // The dialog closes only when the restore ends, so wait for the restore first.
    const recoveries = await finishRestore(page);
    await expect(dialog).toBeHidden();
    // A restore that skipped nothing and reported nothing must give back the session that was saved.
    // So check that the session saves the same workspace again. A workspace that a test edited may
    // not come back as it was.
    const database = databases.get(page);
    const hasNewWarnings =
        (await workspaceWarnings(page)).length > warningCount;
    if (
        checkSave &&
        !recoveries &&
        !hasNewWarnings &&
        database?.isAsSaved(name)
    ) {
        await expectStableSave(page, database, name);
    }
    return recoveries;
}

/** The keys of a workspace that differ in each save, by design. */
const UNSTABLE_KEYS = new Set(['date', 'thumbnail']);
/**
 * The paths of values that the app works out as it draws, not values that the user sets. The
 * compass works out where its labels go from the size of their text.
 */
const DERIVED_PATHS = [/\.annotationStyles\.(north|east)TextOffset\./];
/**
 * The position of the cursor, in pixels. The cursor of a matched image is converted from the
 * reference image through world coordinates, so its last digits depend on the direction.
 */
const CURSOR_PATH = /(^|\.)cursor\.position\.[xy]$/;
const CURSOR_TOLERANCE = 1e-9;
const isSameCursor = (a: unknown, b: unknown, path: string) =>
    CURSOR_PATH.test(path) &&
    typeof a === 'number' &&
    typeof b === 'number' &&
    Math.abs(a - b) < CURSOR_TOLERANCE;

/** Returns the paths at which two workspaces differ, with the two values, leaving out `UNSTABLE_KEYS` at the top. */
export function workspaceDifferences(saved: any, again: any) {
    const differences: string[] = [];
    const visit = (a: any, b: any, path: string) => {
        if (differences.length >= 20) {
            return;
        }
        if (
            a &&
            b &&
            typeof a === 'object' &&
            typeof b === 'object' &&
            Array.isArray(a) === Array.isArray(b)
        ) {
            const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
            for (const key of keys) {
                if (!path && UNSTABLE_KEYS.has(key)) {
                    continue;
                }
                visit(a[key], b[key], path ? `${path}.${key}` : key);
            }
        } else if (
            JSON.stringify(a) !== JSON.stringify(b) &&
            !isSameCursor(a, b, path) &&
            !DERIVED_PATHS.some((pattern) => pattern.test(path))
        ) {
            differences.push(
                `${path}: ${JSON.stringify(a)?.slice(0, 200)} -> ${JSON.stringify(b)?.slice(0, 200)}`,
            );
        }
    };
    visit(saved, again, '');
    return differences;
}

/**
 * Saves the session again, without changing what the test sees, and checks that the workspace is
 * the one saved as `name`. A value that the restore does not set back, or sets back otherwise,
 * shows as a difference.
 */
export async function expectStableSave(
    page: Page,
    database: WorkspaceDatabase,
    name: string,
) {
    const toasts = page.locator('.bp6-toast');
    const differences = async () => {
        const toastCount = await toasts.count();
        const isSaved = await page.evaluate(async (recaptureName) => {
            const app = (window as any).app;
            const active = app.activeWorkspace;
            const logCount = app.logStore.logEntries.length;
            const isSaved = await app.saveWorkspace(recaptureName);
            // Leave the session as it was: the workspace it shows as open, and its log.
            app.activeWorkspace = active;
            app.logStore.logEntries.splice(logCount);
            return isSaved;
        }, RECAPTURE_NAME);
        expect(isSaved, 'the restored session saves').toBe(true);
        // A save that leaves items out shows a toast. Close it, so that it does not cover what the test looks at.
        if ((await toasts.count()) > toastCount) {
            await toasts
                .last()
                .getByRole('button', { name: 'Close' })
                .click({ force: true });
            await expect
                .poll(() => toasts.count())
                .toBeLessThanOrEqual(toastCount);
        }
        return workspaceDifferences(
            database.entries.get(name),
            database.recaptured,
        );
    };
    // Some parts come back after the restore ends, such as the result of an online query. So save
    // again until the workspace is the same, for a while.
    await expect
        .poll(differences, {
            message: `the restored session saves workspace "${name}" again as it was`,
            timeout: 10_000,
            intervals: [500, 1000, 2000],
        })
        .toEqual([]);
}
/** The preference log of each page, so that `newSession` can leave out what CARTA writes as it starts. */
const preferenceLogs = new WeakMap<Page, PreferenceLog>();
/**
 * Starts a new session in the page, as the user does who opens CARTA again. What a restore then
 * brings back is made by the restore, not left over from the test. The routes of the page stay, and
 * the session starts with no image.
 *
 * @param preferences - stored preferences that replace those of the user, such as those of another user.
 */
export async function newSession(
    page: Page,
    preferences: Record<string, unknown> = {},
) {
    // Keep the stored preferences of the user. The tests set some of them only in memory, such as code snippets.
    const stored = await page.evaluate(() =>
        Object.fromEntries(
            (window as any).app?.preferenceStore?.preferences ?? [],
        ),
    );
    await page.mouse.move(0, 0);
    await new PlaywrightDevPage(page).goto(undefined, {
        ...stored,
        ...preferences,
    });
    await page.getByTestId('file-browser-dialog-header-close-button').click();
    preferenceLogs.get(page)?.clear();
}
/** Waits for the restore that is running to end, and clicks Skip all each time it pauses for Recovery. */
export async function finishRestore(page: Page, timeout?: number) {
    const skipAll = page.getByTestId('workspace-recovery-skip-all-button');
    let recoveries = 0;
    await expect
        .poll(
            async () => {
                if (await skipAll.isVisible()) {
                    await skipAll.click();
                    recoveries++;
                }
                return page.evaluate(
                    () => (window as any).app.isLoadingWorkspace,
                );
            },
            { timeout },
        )
        .toBe(false);
    return recoveries;
}
export async function catalogState(page: Page) {
    return page.evaluate(() => {
        const store = (window as any).app.catalogStore;
        return [...store.catalogProfileStores].map(([id, profile]: any) => {
            const display = store.getCatalogDisplayStore(id);
            return {
                id,
                table: profile.toTableConfig(),
                display: display.toConfig(),
                selected: Array.from(profile.selectedPointIndices),
                selectedOnly: display.isShowingSelectedData,
            };
        });
    });
}
export async function workspaceWarnings(page: Page) {
    return page.evaluate(() =>
        (window as any).app.logStore.logEntries
            .filter((entry: any) => entry.tags.includes('workspace'))
            .map((entry: any) => entry.message),
    );
}
export async function canvasRgbCount(
    page: Page,
    selector: string,
    rgb: number[],
    tolerance = 0,
) {
    return page
        .locator(selector)
        .first()
        .evaluate(
            (source: HTMLCanvasElement, { rgb, tolerance }) => {
                const canvas = document.createElement('canvas');
                canvas.width = source.width;
                canvas.height = source.height;
                const context = canvas.getContext('2d')!;
                context.drawImage(source, 0, 0);
                const data = context.getImageData(
                    0,
                    0,
                    canvas.width,
                    canvas.height,
                ).data;
                let count = 0;
                for (let i = 0; i < data.length; i += 4)
                    if (
                        Math.abs(data[i] - rgb[0]) <= tolerance &&
                        Math.abs(data[i + 1] - rgb[1]) <= tolerance &&
                        Math.abs(data[i + 2] - rgb[2]) <= tolerance &&
                        data[i + 3]
                    )
                        count++;
                return count;
            },
            { rgb, tolerance },
        );
}
export async function plotOverlay(page: Page) {
    await catalog(page).getByTestId('catalog-plot-button').click();
    await expect
        .poll(() => canvasRgbCount(page, '#catalog-canvas', [0, 163, 150]))
        .toBeGreaterThan(0);
}
export async function evidence(page: Page, info: TestInfo, name: string) {
    // Record both outputs even for failure-recovery cases. Pixel assertions accompany the PNGs.
    await pixel(page, 8, 8, true);
    await page.mouse.move(0, 0);
    const ratioPopup = page
        .getByTestId('viewer-div')
        .locator('.image-ratio-popup');
    await expect(ratioPopup).toHaveCSS('opacity', '0');
    await expect
        .poll(() => renderedPixelRgb(page, 8, 8))
        .not.toEqual([0, 0, 0, 0]);
    await info.attach(`${name}-viewer`, {
        body: await page.getByTestId('viewer-div').screenshot(),
        contentType: 'image/png',
    });
    const profile = page
        .locator('.spatial-profiler-widget .profile-plot')
        .first();
    await expect(profile.locator('canvas').first()).toBeVisible();
    await info.attach(`${name}-profile`, {
        body: await profile.screenshot(),
        contentType: 'image/png',
    });
    // Chart.js readback can differ by a few RGB levels at antialiased stroke edges.
    const profileRgb = [33, 93, 176];
    await expect
        .poll(() =>
            canvasRgbCount(
                page,
                '.spatial-profiler-widget .profile-plot canvas',
                profileRgb,
                3,
            ),
        )
        .toBeGreaterThan(0);
}

// Delay real binary acknowledgments rather than substituting frontend stores or fake frames.
// Event numbers are CARTA protobuf/shared/enums.proto; the wire header is uint16 LE.
export const backendEvent = {
    image: 21,
    regionAck: 22,
    histogram: 23,
    regionStats: 27,
    catalog: 55,
    rows: 58,
    momentCalculationAck: icdEvent.momentCalculationAck,
} as const;
// What the frontend sends the backend.
export const frontendEvent = {
    removeRegion: 12,
    closeFile: 13,
    setStatsRequirements: 10,
    momentCalculation: icdEvent.momentCalculation,
    pvCalculation: icdEvent.pvCalculation,
    fittingCalculation: icdEvent.fittingCalculation,
} as const;

/** One message through the gate, with the fields the tests read from it. */
export interface GateMessage {
    direction: 'sent' | 'received';
    event: number;
    fileId?: number;
    regionId?: number;
    /** For a statistics requirement, how many statistics configs it asks for. */
    statsConfigs?: number;
    /** The whole message, header included, for the events that {@link BackendGate.keepBodies} names. */
    body?: Buffer;
    /** With a body: the WebSocket connection of the message, counted from 1 for each page. */
    connection?: number;
}

/**
 * The file and region a statistics requirement or statistics message names, and for a requirement
 * how many configs it carries. Both messages start with `sfixed32 file_id = 1; sfixed32 region_id = 2`,
 * and a requirement lists its configs as field 3.
 */
function decodeStatsMessage(body: Buffer) {
    // proto3 leaves out a field that is 0, so an ID it leaves out is 0.
    const fields = { fileId: 0, regionId: 0, statsConfigs: 0 };
    const varint = (at: number) => {
        let value = 0;
        let shift = 0;
        let byte: number;
        do {
            byte = body[at++];
            value += (byte & 0x7f) * 2 ** shift;
            shift += 7;
        } while (byte & 0x80);
        return { value, at };
    };
    let at = 0;
    while (at < body.length) {
        const key = varint(at);
        at = key.at;
        const field = Math.floor(key.value / 8);
        const wireType = key.value % 8;
        if (wireType === 5) {
            if (field === 1) fields.fileId = body.readInt32LE(at);
            if (field === 2) fields.regionId = body.readInt32LE(at);
            at += 4;
        } else if (wireType === 2) {
            const length = varint(at);
            at = length.at + length.value;
            if (field === 3) fields.statsConfigs++;
        } else if (wireType === 0) at = varint(at).at;
        else if (wireType === 1) at += 8;
        else break;
    }
    return fields;
}

function describeMessage(
    direction: GateMessage['direction'],
    message: Buffer,
): GateMessage {
    const event = message.readUInt16LE(0);
    const isStats =
        (direction === 'sent' &&
            event === frontendEvent.setStatsRequirements) ||
        (direction === 'received' && event === backendEvent.regionStats);
    if (!isStats) return { direction, event };
    const { statsConfigs, ...ids } = decodeStatsMessage(message.subarray(8));
    return {
        direction,
        event,
        ...ids,
        ...(direction === 'sent' ? { statsConfigs } : {}),
    };
}

export class BackendGate {
    private event: number | undefined;
    private sentEvent: number | undefined;
    private held: Array<() => void> = [];
    private kept = new Set<number>();
    private connections = 0;
    /** Every message through the gate, in the order the page sent or was given it. Kept across reloads. */
    readonly traffic: GateMessage[] = [];
    get pending() {
        return this.held.length;
    }
    /** Where the traffic ends now, to read only what comes after with {@link trafficSince}. */
    mark() {
        return this.traffic.length;
    }
    trafficSince(mark: number) {
        return this.traffic.slice(mark);
    }
    /** Keeps the whole message of each of these events in the traffic, from now on. */
    keepBodies(...events: number[]) {
        events.forEach((event) => this.kept.add(event));
    }
    private describe(
        direction: GateMessage['direction'],
        message: Buffer,
        connection: number,
    ) {
        const described = describeMessage(direction, message);
        return this.kept.has(described.event)
            ? { ...described, body: Buffer.from(message), connection }
            : described;
    }
    arm(event: number) {
        this.event = event;
    }
    /** Holds what the page sends with this event, so that the page can change before the backend gets it. */
    armSent(event: number) {
        this.sentEvent = event;
    }
    disarm() {
        this.event = undefined;
        this.sentEvent = undefined;
    }
    release() {
        this.disarm();
        this.held.splice(0).forEach((send) => send());
    }
    async install(page: Page) {
        await page.routeWebSocket(/ws:\/\/localhost:\d+\//, (socket) => {
            const server = socket.connectToServer();
            const connection = ++this.connections;
            socket.onMessage((message) => {
                const isMessage =
                    Buffer.isBuffer(message) && message.length >= 8;
                if (isMessage)
                    this.traffic.push(
                        this.describe('sent', message, connection),
                    );
                const send = () => server.send(message);
                if (isMessage && message.readUInt16LE(0) === this.sentEvent)
                    this.held.push(send);
                else send();
            });
            server.onMessage((message) => {
                const isMessage =
                    Buffer.isBuffer(message) && message.length >= 8;
                const send = () => {
                    if (isMessage)
                        this.traffic.push(
                            this.describe('received', message, connection),
                        );
                    socket.send(message);
                };
                if (isMessage && message.readUInt16LE(0) === this.event)
                    this.held.push(send);
                else send();
            });
        });
    }
}

// Layer 09: the image view grid is a preference that a workspace applies for the session; settings and toolbar edits write the preference.
// Answer preference writes in the browser so no grid default reaches the shared backend.
/**
 * Keeps the stored preferences of the page in memory. What a test writes then does not reach the
 * worker's backend, which the next test uses. A reload still reads what the test wrote. The first GET
 * of `PlaywrightDevPage.goto` returns its own preferences, because its route is added later.
 */
export class PreferenceStore {
    readonly stored: Record<string, unknown> = {};
    async install(page: Page) {
        await page.route('**/database/preferences', async (route) => {
            const request = route.request();
            const method = request.method();
            if (method === 'GET')
                return route.fulfill({
                    json: { success: true, preferences: { ...this.stored } },
                });
            if (method === 'PUT')
                Object.assign(this.stored, request.postDataJSON());
            if (method === 'DELETE')
                for (const key of request.postDataJSON()?.keys ?? [])
                    delete this.stored[key];
            await route.fulfill({ json: { success: true } });
        });
    }
}
/** Records the preferences that the page writes. The writes go on to the `PreferenceStore` of the page. */
export class PreferenceLog {
    readonly writes: Record<string, unknown>[] = [];
    async install(page: Page) {
        preferenceLogs.set(page, this);
        await page.route('**/database/preferences', async (route) => {
            if (route.request().method() === 'PUT')
                this.writes.push(route.request().postDataJSON());
            await route.fallback();
        });
    }
    gridWrites() {
        const keys = [
            'imageMultiPanelEnabled',
            'imagePanelMode',
            'imagePanelColumns',
            'imagePanelRows',
        ];
        return this.writes.filter((write) =>
            Object.keys(write).some((key) => keys.includes(key)),
        );
    }
    clear() {
        this.writes.length = 0;
    }
}
export type Grid = {
    multiPanelEnabled: boolean;
    panelMode: string;
    panelColumns: number;
    panelRows: number;
};
export const grid = (
    multiPanelEnabled: boolean,
    panelMode: string,
    panelColumns: number,
    panelRows: number,
): Grid => ({ multiPanelEnabled, panelMode, panelColumns, panelRows });
export function gridState(page: Page) {
    return page.evaluate(() => {
        const app = (window as any).app;
        const config = app.imageViewConfigStore;
        // The stored preference, without the value that a workspace applied for the session.
        const stored = app.preferenceStore.preferences;
        return {
            session: {
                multiPanelEnabled: config.isMultiPanelEnabled,
                panelMode: config.multiPanelMode,
                panelColumns: config.panelColumns,
                panelRows: config.panelRows,
            },
            shown: {
                mode: config.imagePanelMode,
                columns: config.numImageColumns,
                rows: config.numImageRows,
            },
            preference: {
                multiPanelEnabled: stored.get('imageMultiPanelEnabled') ?? true,
                panelMode: stored.get('imagePanelMode') ?? 'dynamic',
                panelColumns: stored.get('imagePanelColumns') ?? 2,
                panelRows: stored.get('imagePanelRows') ?? 2,
            },
        };
    });
}
// The image view components of a saved layout, docked or floating.
export function imageViews(layout: any): any[] {
    const found: any[] = [];
    JSON.stringify(layout, (_key, value) => {
        if (value?.type === 'component' && value.id === 'image-view')
            found.push(value);
        return value;
    });
    return found;
}
// The shown image panels as `column-row` ids, with their size relative to the viewer.
export function panels(page: Page) {
    return page.evaluate(() => {
        const viewer = document
            .querySelector('[data-testid="viewer-div"]')!
            .getBoundingClientRect();
        return [...document.querySelectorAll('.image-panel-div')]
            .filter((panel) => panel.id.startsWith('image-panel-'))
            .map((panel) => {
                const box = panel.getBoundingClientRect();
                return {
                    id: panel.id.replace('image-panel-', ''),
                    width: Math.round((box.width / viewer.width) * 100) / 100,
                    height:
                        Math.round((box.height / viewer.height) * 100) / 100,
                    top: Math.round(box.top - viewer.top),
                };
            });
    });
}
export async function openGridSettings(page: Page) {
    await page.getByTestId('image-view-header-settings-button').click();
    await page
        .locator('.image-view-settings')
        .getByRole('tab', { name: 'Global', exact: true })
        .click();
    const id = (name: string) =>
        page.getByTestId(`image-view-settings-multi-panel-${name}`);
    return {
        toggle: id('toggle'),
        mode: id('mode-dropdown'),
        columns: id('columns-input'),
        rows: id('rows-input'),
        moreColumns: id('columns-input-increment-button'),
        fewerColumns: id('columns-input-decrement-button'),
        moreRows: id('rows-input-increment-button'),
        fewerRows: id('rows-input-decrement-button'),
    };
}
export async function closeGridSettings(page: Page) {
    await new PlaywrightDevPage(page).closeWidget(
        'image-view-floating-settings',
    );
    await expect(page.locator('.image-view-settings')).toBeHidden();
}
export const multiPanelSwitch = (page: Page) =>
    page.getByTestId('image-view-header-multipanel-view-switch');
/**
 * Takes a screenshot of the whole app, after the app has nothing left to draw. The screenshot is
 * taken again until two screenshots in a row are the same.
 *
 * A cursor that is not frozen follows the mouse, and a workspace does not save it. So the cursor of
 * the active image is put at the center of the image, and the mouse moves to the top left corner.
 * Then the cursor information and the cursor profiles show the same point in each screenshot. The
 * cursor is set through the app, because a widget can cover the center of the image view.
 */
export async function settledScreen(page: Page, mask: Locator[] = []) {
    await page.mouse.move(0, 0);
    await page.evaluate(() => {
        const app = (window as any).app;
        const frame = app.activeFrame;
        if (frame && !app.isCursorFrozen) {
            const { width, height } = frame.frameInfo.fileInfoExtended;
            const center = {
                x: Math.floor(width / 2),
                y: Math.floor(height / 2),
            };
            frame.setCursorPosition(center);
            frame.updateCursorRegion(center);
        }
    });
    // A view shows its size for a moment after the layout changes.
    await expect
        .poll(() =>
            page
                .locator('.image-ratio-popup')
                .evaluateAll((popups) =>
                    popups.every(
                        (popup) => getComputedStyle(popup).opacity === '0',
                    ),
                ),
        )
        .toBe(true);
    await expect(page.locator('.bp6-toast')).toHaveCount(0, {
        timeout: 15_000,
    });
    await expect
        .poll(() => page.evaluate(() => (window as any).app.isLoadingWorkspace))
        .toBe(false);
    // Wait until each image that a view shows has its tiles, its contours and its vector overlay.
    // Two screenshots in a row can be the same while the backend is still sending them.
    await expect
        .poll(
            () =>
                page.evaluate(() => {
                    const app = (window as any).app;
                    const drawing =
                        app.imageViewConfigStore.visibleFrames.filter(
                            (frame: any) =>
                                (frame.contourProgress >= 0 &&
                                    frame.contourProgress < 1) ||
                                (frame.vectorOverlayConfig.isEnabled &&
                                    frame.vectorOverlayStore.progress < 1),
                        );
                    return drawing.length + app.tileService.remainingTiles;
                }),
            { timeout: 30_000 },
        )
        .toBe(0);
    let previous: Buffer | undefined;
    for (let attempt = 0; attempt < 20; attempt++) {
        const shot = await page.screenshot({ animations: 'disabled', mask });
        if (previous?.equals(shot)) return shot;
        previous = shot;
        await page.waitForTimeout(500);
    }
    return previous!;
}
/** The largest share of pixels that may differ when `expectSameScreen` compares two screenshots. */
export const MAX_DIFF_RATIO = 0.0008;
/**
 * Checks that the app looks the same as in the screenshot `before`, which `settledScreen` took
 * before the workspace was saved. A pixel counts as different when one of its color channels
 * differs by more than `threshold`. The test fails when more than `maxDiffRatio` of the pixels
 * differ. Both screenshots and a picture of the different pixels are attached to the test.
 */
export async function expectSameScreen(
    page: Page,
    info: TestInfo,
    before: Buffer,
    {
        mask = [] as Locator[],
        threshold = 24,
        maxDiffRatio = MAX_DIFF_RATIO,
    } = {},
) {
    let after = await settledScreen(page, mask);
    let result = await compareScreens(page, before, after, threshold);
    // Attach the first difference when it is too large, so that a mismatch that goes away later
    // still shows in the report.
    if (result.ratio > maxDiffRatio) {
        await info.attach('screen-first-difference', {
            body: result.diff,
            contentType: 'image/png',
        });
    }
    // The app can still be drawing a late tile, so look again for a while.
    const deadline = Date.now() + 15_000;
    while (result.ratio > maxDiffRatio && Date.now() < deadline) {
        await page.waitForTimeout(1000);
        after = await settledScreen(page, mask);
        result = await compareScreens(page, before, after, threshold);
    }
    info.annotations.push({
        type: 'screen-difference',
        description: `${result.count} pixels, ${result.ratio}`,
    });
    await info.attach('screen-before-save', {
        body: before,
        contentType: 'image/png',
    });
    await info.attach('screen-after-open', {
        body: after,
        contentType: 'image/png',
    });
    await info.attach('screen-difference', {
        body: result.diff,
        contentType: 'image/png',
    });
    expect(result.size, 'the screenshots have the same size').toEqual(
        result.expectedSize,
    );
    expect(
        result.ratio,
        `${result.count} pixels differ between the app before the save and after the open`,
    ).toBeLessThanOrEqual(maxDiffRatio);
}
/**
 * Returns the share of pixels that differ between the screenshot `before` and the app now. A pixel
 * differs when one of its color channels differs by more than `threshold`.
 */
export async function screenDifference(
    page: Page,
    before: Buffer,
    { mask = [] as Locator[], threshold = 24 } = {},
) {
    const after = await settledScreen(page, mask);
    return (await compareScreens(page, before, after, threshold)).ratio;
}
/** Compares two PNG screenshots in a blank page, so that the app under test is not touched. */
async function compareScreens(
    page: Page,
    before: Buffer,
    after: Buffer,
    threshold: number,
) {
    const blank = await page.context().newPage();
    try {
        const result = await blank.evaluate(
            async ({ before, after, threshold }) => {
                const decode = async (base64: string) => {
                    const bytes = Uint8Array.from(atob(base64), (c) =>
                        c.charCodeAt(0),
                    );
                    const bitmap = await createImageBitmap(
                        new Blob([bytes], { type: 'image/png' }),
                    );
                    const canvas = new OffscreenCanvas(
                        bitmap.width,
                        bitmap.height,
                    );
                    const context = canvas.getContext('2d')!;
                    context.drawImage(bitmap, 0, 0);
                    return context.getImageData(
                        0,
                        0,
                        bitmap.width,
                        bitmap.height,
                    );
                };
                const a = await decode(before);
                const b = await decode(after);
                const width = Math.min(a.width, b.width);
                const height = Math.min(a.height, b.height);
                const canvas = new OffscreenCanvas(width, height);
                const context = canvas.getContext('2d')!;
                const diff = context.createImageData(width, height);
                let count = 0;
                for (let y = 0; y < height; y++) {
                    for (let x = 0; x < width; x++) {
                        const i = (y * a.width + x) * 4;
                        const j = (y * b.width + x) * 4;
                        const k = (y * width + x) * 4;
                        let different = false;
                        for (let c = 0; c < 3; c++)
                            if (
                                Math.abs(a.data[i + c] - b.data[j + c]) >
                                threshold
                            )
                                different = true;
                        if (different) count++;
                        // Draw a different pixel red, and the others as a faded copy of the screenshot.
                        diff.data[k] = different ? 255 : 128 + b.data[j] / 2;
                        diff.data[k + 1] = different
                            ? 0
                            : 128 + b.data[j + 1] / 2;
                        diff.data[k + 2] = different
                            ? 0
                            : 128 + b.data[j + 2] / 2;
                        diff.data[k + 3] = 255;
                    }
                }
                context.putImageData(diff, 0, 0);
                const blob = await canvas.convertToBlob({ type: 'image/png' });
                const buffer = new Uint8Array(await blob.arrayBuffer());
                let binary = '';
                for (const byte of buffer) binary += String.fromCharCode(byte);
                return {
                    count,
                    ratio: count / (width * height),
                    size: [b.width, b.height],
                    expectedSize: [a.width, a.height],
                    diff: btoa(binary),
                };
            },
            {
                before: before.toString('base64'),
                after: after.toString('base64'),
                threshold,
            },
        );
        return { ...result, diff: Buffer.from(result.diff, 'base64') };
    } finally {
        await blank.close();
    }
}

/**
 * Returns what the session shows, read from the stores of the app, for a comparison before a save
 * and after a restore. It reads each value that the stores keep, not a list of values that the
 * workspace saves, so that a value that the workspace forgets shows as a difference. It follows plain
 * objects, arrays and maps, the stores that it names, and the stores inside them, such as the fitting
 * store of a spectral profiler. It names images and regions, and leaves out the stores of the app that
 * it reads on their own. It leaves out functions and long arrays such as histograms. The docked layout
 * is compared on screen by the round trip tests, because its model has random ids.
 */
export function sessionState(page: Page) {
    return page.evaluate(() => {
        const app = (window as any).app;
        // Links to these are left out: the app, its own stores, and the images and regions, which are read on their own.
        const links = new WeakSet<object>([app]);
        for (const value of Object.values(app))
            if (value && typeof value === 'object') links.add(value);
        for (const frame of app.frames) {
            links.add(frame);
            for (const region of frame.regionSet?.regions ?? [])
                links.add(region);
        }
        // Each store is followed once, so that two stores that link to each other do not loop.
        const followed = new WeakSet<object>();
        // Values that the app works out or counts as it runs: handles of AST objects and timers,
        // times, the value under the mouse, and caches.
        const skippedKey =
            /AST$|^wcsInfo|^cachedTransformedWcsInfo$|^spectralFrame$|Handle$|Handler$|Timestamp$|Token$|^regionApproximationMap$|^cursorValue$|^cursorInfo$|^isZooming$|^generation$|^disposers$|^framePixelRatio$|^renderKey$|^isHoverImage$|^focusedRegion$|^selectionPivotRegionId$|^pending|Timer$|^dataVersion$|^dataGeneration$|^progress$|^filteredRowCount$|^linePlotInitXYBoundaries$|InfoHeight$|^infoHeight$|_$|^\$mobx/;
        // MobX maps and sets, whose classes can have other names in a production build
        const isMapLike = (value: any) =>
            value instanceof Map ||
            (typeof value.entries === 'function' &&
                typeof value.get === 'function' &&
                typeof value.has === 'function');
        const isSetLike = (value: any) =>
            value instanceof Set ||
            (typeof value.values === 'function' &&
                typeof value.add === 'function' &&
                typeof value.has === 'function' &&
                typeof value.get !== 'function');
        const isPlain = (value: any) => {
            const prototype = Object.getPrototypeOf(value);
            return (
                prototype === Object.prototype ||
                prototype === null ||
                Array.isArray(value) ||
                isMapLike(value) ||
                isSetLike(value) ||
                // MobX arrays, maps and objects
                /^Observable/.test(prototype?.constructor?.name ?? '')
            );
        };
        const dump = (value: any, depth: number): any => {
            if (typeof value === 'function') {
                return undefined;
            }
            if (typeof value === 'number') {
                // The backend can compute a statistic with another rounding of the last bit.
                return Number.isFinite(value)
                    ? Number(value.toPrecision(12))
                    : String(value);
            }
            if (value === null || typeof value !== 'object') {
                return value;
            }
            if (ArrayBuffer.isView(value) || depth > 6) {
                return undefined;
            }
            if (isMapLike(value)) {
                return dump(Object.fromEntries(value.entries()), depth);
            }
            if (isSetLike(value) || Array.isArray(value)) {
                const items = [...value];
                // An item that is a store, such as an image, is named, not followed.
                return items.length > 50
                    ? `${items.length} items`
                    : items.map((item) =>
                          item && typeof item === 'object' && !isPlain(item)
                              ? (item.filename ?? item.regionId ?? 'store')
                              : dump(item, depth + 1),
                      );
            }
            const result: Record<string, any> = {};
            for (const key of Object.keys(value)) {
                if (skippedKey.test(key)) {
                    continue;
                }
                const item = value[key];
                if (
                    item &&
                    typeof item === 'object' &&
                    !ArrayBuffer.isView(item) &&
                    !isPlain(item)
                ) {
                    if (
                        links.has(item) ||
                        followed.has(item) ||
                        item instanceof Node ||
                        item instanceof Window
                    ) {
                        continue;
                    }
                    followed.add(item);
                }
                const dumped = dump(item, depth + 1);
                if (dumped !== undefined) {
                    result[key] = dumped;
                }
            }
            return result;
        };
        const store = (value: any) => {
            if (!value) return undefined;
            if (typeof value === 'object') followed.add(value);
            return dump(value, 0);
        };
        const imageOf = (frame: any) => ({
            name: frame.filename,
            frame: store(frame),
            view: {
                center: store(frame.center),
                zoomLevel: frame.zoomLevel,
                channel: frame.requiredChannel,
                stokes: frame.requiredStokes,
            },
            renderConfig: store(frame.renderConfig),
            contourConfig: store(frame.contourConfig),
            vectorOverlayConfig: store(frame.vectorOverlayConfig),
            // Leave out the cursor, region 0, which follows the mouse.
            regions: frame.regionSet?.regions
                .filter((region: any) => region.regionId !== 0)
                .map(store),
            selectedRegion: frame.regionSet?.selectedRegion?.regionId,
        });
        const frames = app.frames.map(imageOf);
        // A PV preview is not in the list of images. Its PV Generator keeps it.
        const previews = [...app.widgetsStore.pvGeneratorWidgets.values()]
            .filter((generator: any) => generator.previewFrame)
            .map((generator: any) => imageOf(generator.previewFrame));
        const widgets: Record<string, any> = {};
        for (const [name, value] of Object.entries(app.widgetsStore)) {
            if (
                value &&
                typeof value === 'object' &&
                isMapLike(value) &&
                /Widgets$/.test(name)
            ) {
                widgets[name] = [...value.values()].map(store);
            }
        }
        const overlay: Record<string, any> = {};
        for (const part of [
            'global',
            'title',
            'grid',
            'border',
            'axes',
            'numbers',
            'labels',
            'ticks',
            'colorbar',
            'beam',
        ]) {
            overlay[part] = store(app.overlaySettings[part]);
        }
        // The values in effect of the preferences: the getters of the preference store.
        const preferenceStore = app.preferenceStore;
        const preferences: Record<string, any> = {};
        for (const key of Object.getOwnPropertyNames(
            Object.getPrototypeOf(preferenceStore),
        )) {
            const descriptor = Object.getOwnPropertyDescriptor(
                Object.getPrototypeOf(preferenceStore),
                key,
            );
            if (descriptor?.get) {
                const value = dump(preferenceStore[key], 3);
                if (value !== undefined) {
                    preferences[key] = value;
                }
            }
        }
        return {
            frames,
            previews,
            activeFrame: app.activeFrame?.filename,
            spatialReference: app.spatialReference?.filename,
            spectralReference: app.spectralReference?.filename,
            widgets,
            // The list of floating widgets has no order that the user sees. Their stacking is the order.
            floatingWidgets: Object.fromEntries(
                app.widgetsStore.floatingWidgets.map((widget: any) => [
                    widget.id,
                    store(widget),
                ]),
            ),
            floatingStack: app.widgetsStore.floatingWidgets
                .map((widget: any) => widget.id)
                .sort(
                    (a: string, b: string) =>
                        app.zIndexManager.findIndex(a) -
                        app.zIndexManager.findIndex(b),
                ),
            colorBlends: [
                ...app.imageViewConfigStore.colorBlendingImageMap.values(),
            ].map(store),
            overlay,
            dialogs: store(app.dialogStore),
            animator: store(app.animatorStore),
            imageView: store(app.imageViewConfigStore),
            channelMap: store(app.channelMapStore),
            catalogs: [...app.catalogStore.catalogProfileStores.entries()].map(
                ([id, profile]: any) => ({
                    profile: store(profile),
                    display: store(app.catalogStore.getCatalogDisplayStore(id)),
                }),
            ),
            cursorFrozen: app.isCursorFrozen,
            preferences,
        };
    });
}

/**
 * Returns the paths at which two values differ, with the two values. A path that matches one of
 * `ignored` is left out.
 */
export function stateDifferences(
    before: any,
    after: any,
    ignored: RegExp[] = [],
    limit = 200,
) {
    const differences: string[] = [];
    const visit = (a: any, b: any, path: string) => {
        if (
            differences.length >= limit ||
            ignored.some((pattern) => pattern.test(path))
        ) {
            return;
        }
        if (
            a &&
            b &&
            typeof a === 'object' &&
            typeof b === 'object' &&
            Array.isArray(a) === Array.isArray(b)
        ) {
            for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
                visit(a[key], b[key], path ? `${path}.${key}` : key);
            }
        } else if (JSON.stringify(a) !== JSON.stringify(b)) {
            differences.push(
                `${path}: ${JSON.stringify(a)?.slice(0, 160)} -> ${JSON.stringify(b)?.slice(0, 160)}`,
            );
        }
    };
    visit(before, after, '');
    return differences;
}

/**
 * The parts of `sessionState` that a restore does not keep, by design: values that the app works
 * out or counts as it runs, and the preferences of the user that a workspace does not save.
 */
export const UNKEPT_STATE: RegExp[] = [
    // The opener's own preferences differ, so the restore keeps the workspace values for the session.
    /^preferences\.hasSessionPreferences$/,
    // Each session numbers its images from 0. A workspace names them by IDs of its own.
    /\.fileId$/,
    /\.selectedFileId$/,
    // The last automatic fit of the zoom, which the app uses only until the viewer has a size. The
    // zoom itself is compared.
    /\.lastFit(\.|$)/,
];

/**
 * Saves the session, opens the workspace in a new session of a user with `preferences`, and returns
 * where the session differs from the one that was saved. Only the paths in `UNKEPT_STATE` and
 * `ignored` may differ.
 */
export async function roundTripAcrossSessions(
    page: Page,
    database: WorkspaceDatabase,
    {
        preferences = {},
        ignored = [],
    }: { preferences?: Record<string, unknown>; ignored?: RegExp[] } = {},
) {
    const before = await sessionState(page);
    await save(page, database, 'full-state');
    expect(await openWorkspace(page, 'full-state', { preferences })).toBe(0);
    expect(await workspaceWarnings(page)).toEqual([]);
    const after = await sessionState(page);
    return stateDifferences(before, after, [...UNKEPT_STATE, ...ignored]);
}
