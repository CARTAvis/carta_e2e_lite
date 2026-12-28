import { writeFileSync } from 'node:fs';
import {
    expect,
    test,
    type Locator,
    type Page,
    type TestInfo,
} from '../../fixtures';
import { PlaywrightDevPage, waitForTiles } from '../../utilities';
import {
    BackendGate,
    expectBackendStoresUserData,
    newSession,
    PreferenceStore,
    save,
    workspaceDialog,
    workspaceWarnings,
    WorkspaceDatabase,
} from './workspace';

/**
 * A flow runs twice. The direct path does the first action on the session that the test built.
 * The restore path saves the session through the UI, opens it in a new session, checks the first
 * observation, and only then does the same first action.
 */
export type FlowPath = 'direct' | 'restore';
export const FLOW_PATHS: FlowPath[] = ['direct', 'restore'];

/** A place on the screen to crop from a viewport screenshot, named for the evidence file. */
export type Crop = { name: string; locator: Locator };

/**
 * The workspace version that the frontend under test writes. A restore path checks it, so that a
 * frontend that writes another version is noticed.
 */
export const WORKSPACE_VERSION = 100;

/**
 * Sets up the page for a flow test: in-memory preferences, the workspace proxy that checks each
 * save with the worker's real backend, and a gate on the WebSocket that records the traffic. The
 * gate is released after the test, also when it fails. A failed test also keeps a viewport
 * screenshot as `failure-viewport.png`, and the stages that it passed as `flow-stages`.
 */
export function useFlowPage() {
    const context: {
        database: WorkspaceDatabase;
        gate: BackendGate;
    } = {} as any;
    test.beforeAll(async ({ cartaBackend }) => {
        await expectBackendStoresUserData(cartaBackend.url);
    });
    test.beforeEach(async ({ page }) => {
        await new PreferenceStore().install(page);
        page.setDefaultTimeout(10_000);
        context.database = new WorkspaceDatabase();
        await context.database.install(page);
        context.gate = new BackendGate();
        await context.gate.install(page);
    });
    test.afterEach(async ({ page }, info) => {
        context.gate?.release();
        await page
            .evaluate(() => (window as any).__flowWatch?.dispose())
            .catch(() => undefined);
        // Keep what the page showed when the test failed, and the stages that the flow passed.
        // Playwright keeps only the trace.
        if (info.status !== info.expectedStatus) {
            const stages = recorders.get(info)?.stages ?? [];
            await info.attach('flow-stages', {
                body: JSON.stringify(
                    { passed: stages, last: stages.at(-1) ?? null },
                    null,
                    2,
                ),
                contentType: 'application/json',
            });
            const file = info.outputPath('failure-viewport.png');
            await page.screenshot({ path: file }).catch(() => undefined);
            await info
                .attach('failure-viewport', {
                    path: file,
                    contentType: 'image/png',
                })
                .catch(() => undefined);
        }
    });
    return context;
}

/**
 * How many pixels of a crop may differ from its baseline. The anti-aliasing of text differs a little
 * between the machines that record and run the tests, which can put a pixel over the threshold.
 */
const MAX_DIFF_PIXELS = 5;

/** The recorder of each running test, so that a failed test can list the stages it passed. */
const recorders = new WeakMap<TestInfo, FlowRecorder>();

/**
 * Records what a flow sees at its stages: the state as JSON, a viewport screenshot, and crops of
 * that same screenshot. A stage writes its files before the test checks anything, so a failed
 * check keeps the state that made it fail. The crops are cut from the one viewport image, so they
 * show the same frame, and no element scrolls into view.
 */
export class FlowRecorder {
    readonly stages: string[] = [];
    constructor(
        readonly page: Page,
        readonly info: TestInfo,
        readonly path: FlowPath,
    ) {
        recorders.set(info, this);
    }

    /**
     * Records the stage `name`. Each crop in `compare` is then compared with its PNG baseline,
     * `<flow>-<path>-<stage>-<crop>.png`.
     */
    async stage(
        name: string,
        state: unknown,
        crops: Crop[] = [],
        compare: string[] = [],
    ) {
        const copy = structuredClone(state);
        const statePath = this.info.outputPath(`${name}-state.json`);
        writeFileSync(statePath, JSON.stringify(copy, null, 2));
        await this.info.attach(`${name}-state`, {
            path: statePath,
            contentType: 'application/json',
        });
        // Read the places of the crops first. boundingBox does not scroll.
        const viewport = this.page.viewportSize()!;
        const clips: { name: string; clip: Clip }[] = [];
        for (const crop of crops) {
            const box = (await crop.locator.count())
                ? await crop.locator.first().boundingBox()
                : null;
            const clip = box && clipInside(box, viewport);
            if (clip) clips.push({ name: crop.name, clip });
            else
                expect(
                    compare,
                    `the crop ${crop.name} of ${name} is on the screen`,
                ).not.toContain(crop.name);
        }
        // A crop that is compared waits for the tiles and a paint, so that it is settled. This
        // only reads the app.
        if (compare.length) await waitForTiles(this.page);
        const shot = await this.page.screenshot({
            animations: 'disabled',
            // The image-ratio popup shows for a moment after the viewer resizes.
            style: '.image-ratio-popup { visibility: hidden !important; }',
        });
        const shotPath = this.info.outputPath(`${name}-viewport.png`);
        writeFileSync(shotPath, shot);
        await this.info.attach(`${name}-viewport`, {
            path: shotPath,
            contentType: 'image/png',
        });
        const flow = this.info.title.split(' ')[0];
        for (const { name: cropName, clip } of clips) {
            const png = await cropPng(this.page, shot, clip);
            const cropPath = this.info.outputPath(`${name}-${cropName}.png`);
            writeFileSync(cropPath, png);
            await this.info.attach(`${name}-${cropName}`, {
                path: cropPath,
                contentType: 'image/png',
            });
            if (compare.includes(cropName))
                expect(
                    png,
                    `${name} ${cropName} matches its baseline`,
                ).toMatchSnapshot(
                    `${flow}-${this.path}-${name}-${cropName}.png`,
                    { maxDiffPixels: MAX_DIFF_PIXELS },
                );
        }
        this.stages.push(name);
        return copy;
    }
}

type Clip = { x: number; y: number; width: number; height: number };

/** Returns the part of `box` that is inside the viewport, in whole pixels, or undefined. */
function clipInside(box: Clip, viewport: { width: number; height: number }) {
    const x = Math.max(0, Math.floor(box.x));
    const y = Math.max(0, Math.floor(box.y));
    const clip = {
        x,
        y,
        width: Math.min(viewport.width, Math.ceil(box.x + box.width)) - x,
        height: Math.min(viewport.height, Math.ceil(box.y + box.height)) - y,
    };
    return clip.width >= 1 && clip.height >= 1 ? clip : undefined;
}

/**
 * Cuts `clip` out of the PNG `png`, in the browser, and returns it as a PNG. The page is used
 * only to decode and encode the image. Nothing on it changes.
 */
async function cropPng(page: Page, png: Buffer, clip: Clip) {
    const base64 = await page.evaluate(
        async ({ data, clip }) => {
            const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
            const bitmap = await createImageBitmap(
                new Blob([bytes], { type: 'image/png' }),
                { colorSpaceConversion: 'none', premultiplyAlpha: 'none' },
            );
            const canvas = new OffscreenCanvas(clip.width, clip.height);
            canvas
                .getContext('2d')!
                .drawImage(
                    bitmap,
                    clip.x,
                    clip.y,
                    clip.width,
                    clip.height,
                    0,
                    0,
                    clip.width,
                    clip.height,
                );
            const blob = await canvas.convertToBlob({ type: 'image/png' });
            const out = new Uint8Array(await blob.arrayBuffer());
            let text = '';
            for (const byte of out) text += String.fromCharCode(byte);
            return btoa(text);
        },
        { data: png.toString('base64'), clip },
    );
    return Buffer.from(base64, 'base64');
}

/**
 * Saves the session through the File menu and returns the saved workspace. The backend of the
 * worker checks the workspace against its schema before the proxy keeps it.
 */
export async function saveThroughUi(
    page: Page,
    database: WorkspaceDatabase,
    name: string,
) {
    const workspace = await save(page, database, name);
    expect(workspace.workspaceVersion, 'the saved workspace version').toBe(
        WORKSPACE_VERSION,
    );
    return structuredClone(workspace);
}

/** The phases of a restore that `watchRestore` reports. */
export type RestorePhase = 'waiting' | 'loading' | 'ended' | 'error';

/**
 * Watches the next workspace load of the page, and reads `atEnd(app)` at the moment it ends.
 *
 * The watch listens to `app.isLoadingWorkspace` through MobX, in the same task that changes it.
 * When it turns false, `atEnd` runs as soon as the action that ended the load is over, before any
 * MobX reaction, microtask or other task runs. So it reads the store as the restore left it.
 * React has not rendered that state yet: `atEnd` must not read the DOM. Later data, such as
 * tiles or contours that the backend sends, is not there yet either.
 *
 * `atEnd` must not use names from outside its own body. It is sent to the page as source text.
 */
export async function watchRestore<T>(page: Page, atEnd: (app: any) => T) {
    await page.evaluate((source) => {
        const read = (0, eval)(`(${source})`);
        const w = window as any;
        w.__flowWatch?.dispose();
        const app = w.app;
        const mobx = (globalThis as any).__mobxGlobals;
        const admin =
            app &&
            app[
                Object.getOwnPropertySymbols(app).find(
                    (key) => key.description === 'mobx administration',
                )!
            ];
        const loading = admin?.values_?.get('isLoadingWorkspace');
        const recovery = admin?.values_?.get('workspaceRecovery');
        if (
            !mobx?.pendingReactions ||
            !loading?.observe_ ||
            !recovery?.observe_
        )
            throw new Error(
                'The page does not let the test watch app.isLoadingWorkspace and app.workspaceRecovery',
            );
        const watch: any = (w.__flowWatch = {
            phase: app.isLoadingWorkspace ? 'error' : 'waiting',
            error: app.isLoadingWorkspace
                ? 'A workspace load was already running'
                : undefined,
            atEnd: undefined,
            recovery: false,
            disposed: false,
        });
        // A Recovery pause is kept, even one that ends before the test looks.
        const stopRecovery = recovery.observe_((change: any) => {
            if (change.newValue) watch.recovery = true;
        });
        const finish = () => {
            try {
                watch.atEnd = JSON.parse(JSON.stringify(read(app)));
                watch.phase = 'ended';
            } catch (error: any) {
                watch.error = String(error?.stack ?? error);
                watch.phase = 'error';
            }
            watch.dispose();
        };
        const stop = loading.observe_((change: any) => {
            if (change.newValue) {
                if (watch.phase === 'waiting') watch.phase = 'loading';
            } else if (watch.phase === 'loading') {
                watch.phase = 'finishing';
                // MobX runs its pending reactions when the outermost action ends. Put the read
                // first, so it sees the state before any reaction changes it.
                if (mobx.inBatch > 0)
                    mobx.pendingReactions.unshift({ runReaction_: finish });
                else finish();
            }
        });
        watch.dispose = () => {
            stop();
            stopRecovery();
            watch.disposed = true;
        };
    }, atEnd.toString());
    return {
        /**
         * Waits for the load to end and returns what `atEnd` read. Fails when the load does not
         * start within `startTimeout`, when it does not end within `endTimeout`, or when
         * `atEnd` throws. It also fails as soon as it sees that the load paused for Recovery, even
         * for a moment. The watch is removed in each case.
         */
        async ended({ startTimeout = 10_000, endTimeout = 60_000 } = {}) {
            const recovery = page.getByTestId(
                'workspace-recovery-skip-all-button',
            );
            const PAUSED = 'paused for Recovery';
            // A Recovery button that one look sees is kept, as the store's pause is.
            let paused = false;
            const phase = async () => {
                const watch = await page.evaluate(() => {
                    const { phase, recovery } = (window as any).__flowWatch;
                    return { phase, recovery };
                });
                if (paused || watch.recovery || (await recovery.isVisible()))
                    paused = true;
                return paused ? PAUSED : watch.phase;
            };
            const failOnRecovery = async () => {
                if ((await phase()) === PAUSED) throw new Error(PAUSED);
            };
            try {
                await expect
                    .poll(phase, {
                        timeout: startTimeout,
                        message: 'the workspace load starts',
                    })
                    .not.toBe('waiting');
                await failOnRecovery();
                await expect
                    .poll(phase, {
                        timeout: endTimeout,
                        message:
                            'the workspace load ends without Recovery and without an error',
                    })
                    .toMatch(/^(ended|error|paused for Recovery)$/);
                await failOnRecovery();
                const watch = await page.evaluate(() => {
                    const { phase, error, atEnd } = (window as any).__flowWatch;
                    return { phase, error, atEnd };
                });
                expect(watch.error, 'atEnd reads the store').toBeUndefined();
                return watch.atEnd as T;
            } finally {
                await page.evaluate(() =>
                    (window as any).__flowWatch.dispose(),
                );
            }
        },
    };
}

/**
 * Opens the saved workspace `name` in a new session without touching the app while the restore
 * runs or after it ends. The mouse moves to the top left corner before the Open button is pressed
 * with the keyboard, so no hover reaches the app later. The restore must end without a Recovery
 * pause and without a new workspace message: a Skip all would hide a failure.
 *
 * `atEnd` reads the store when the restore ends: see `watchRestore`. Its result is returned as
 * `atEnd`. With `inNewSession` false, the workspace opens over the session as it is, as when the
 * user opens a workspace with dialogs already open.
 */
export async function openUntouched<T>(
    page: Page,
    name: string,
    atEnd: (app: any) => T,
    { inNewSession = true } = {},
): Promise<{ atEnd: T; warnings: string[] }> {
    if (inNewSession) await newSession(page);
    const warningsBefore = await workspaceWarnings(page);
    await new PlaywrightDevPage(page).selectMenuItem('File', 'Open Workspace');
    const dialog = workspaceDialog(page);
    await dialog
        .locator('.filename-cell')
        .getByText(name, { exact: true })
        .click();
    const openButton = dialog.getByRole('button', {
        name: /^Open( without \d+ items?)?$/,
    });
    await expect(openButton).toBeVisible({ timeout: 15_000 });
    await expect(openButton, 'the dialog leaves no item out').toHaveText(
        'Open',
    );
    const watch = await watchRestore(page, atEnd);
    await page.mouse.move(0, 0);
    await openButton.press('Enter');
    const ended = await watch.ended();
    await expect(dialog).toBeHidden();
    const warnings = await workspaceWarnings(page);
    expect(
        warnings.slice(warningsBefore.length),
        'the restore reports no workspace message',
    ).toEqual([]);
    return { atEnd: ended, warnings };
}

/**
 * Runs `read` in the page with the app, and returns what it returns. `read` must not use names
 * from outside its own body: it is sent to the page as source text.
 */
/**
 * Checks the fields of a saved configuration. The workspace schema lets a save leave out any of
 * them. A field that is left out takes the default of the frontend, so it passes only when
 * `defaults` gives the expected value for it.
 */
export function expectSaved(
    saved: Record<string, unknown> | undefined,
    expected: Record<string, unknown>,
    defaults: Record<string, unknown> = {},
    label = 'the saved configuration',
) {
    expect(saved, label).toBeDefined();
    for (const [key, value] of Object.entries(expected)) {
        if (key in saved!)
            expect(saved![key], `${label}: ${key}`).toEqual(value);
        else
            expect(
                defaults[key],
                `${label}: ${key} is left out, so the default applies`,
            ).toEqual(value);
    }
}

export async function readApp<T>(
    page: Page,
    read: (app: any) => T,
): Promise<T> {
    return page.evaluate(
        (source) => (0, eval)(`(${source})`)((window as any).app),
        read.toString(),
    );
}
