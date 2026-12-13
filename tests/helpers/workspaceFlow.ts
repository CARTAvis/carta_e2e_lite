import { writeFileSync } from 'node:fs';
import {
    expect,
    test,
    type Locator,
    type Page,
    type TestInfo,
} from '../../fixtures';
import { PlaywrightDevPage } from '../../utilities';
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
export const WORKSPACE_VERSION = 2;

/**
 * Sets up the page for a flow test: in-memory preferences, the workspace proxy that checks each
 * save with the worker's real backend, and a gate on the WebSocket that records the traffic. The
 * gate is released after the test, also when it fails. A failed test also keeps a viewport
 * screenshot as `failure-viewport.png`.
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
        // Keep what the page showed when the test failed. Playwright keeps only the trace.
        if (info.status !== info.expectedStatus) {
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
 * Records what a flow sees at its stages: the state as JSON, a viewport screenshot, and crops of
 * it. The crops come from the viewport screenshot, so that no element scrolls into view.
 */
export class FlowRecorder {
    readonly stages: { name: string; state: unknown }[] = [];
    constructor(
        readonly page: Page,
        readonly info: TestInfo,
        readonly path: FlowPath,
    ) {}

    async stage(name: string, state: unknown, crops: Crop[] = []) {
        const copy = structuredClone(state);
        this.stages.push({ name, state: copy });
        const statePath = this.info.outputPath(`${name}-state.json`);
        writeFileSync(statePath, JSON.stringify(copy, null, 2));
        await this.info.attach(`${name}-state`, {
            path: statePath,
            contentType: 'application/json',
        });
        const shotPath = this.info.outputPath(`${name}-viewport.png`);
        await this.page.screenshot({ animations: 'disabled', path: shotPath });
        await this.info.attach(`${name}-viewport`, {
            path: shotPath,
            contentType: 'image/png',
        });
        for (const crop of crops) {
            if (!(await crop.locator.count())) continue;
            const box = await crop.locator.first().boundingBox();
            if (!box || box.width < 1 || box.height < 1) continue;
            const viewport = this.page.viewportSize()!;
            const x = Math.max(0, Math.floor(box.x));
            const y = Math.max(0, Math.floor(box.y));
            const clip = {
                x,
                y,
                width: Math.min(viewport.width - x, Math.ceil(box.width)),
                height: Math.min(viewport.height - y, Math.ceil(box.height)),
            };
            if (clip.width < 1 || clip.height < 1) continue;
            const cropPath = this.info.outputPath(`${name}-${crop.name}.png`);
            await this.page.screenshot({
                clip,
                animations: 'disabled',
                path: cropPath,
            });
            await this.info.attach(`${name}-${crop.name}`, {
                path: cropPath,
                contentType: 'image/png',
            });
        }
        return copy;
    }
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

/**
 * Opens the saved workspace `name` in a new session without touching the app while the restore
 * runs or after it ends. The mouse moves to the top left corner before the Open button is pressed
 * with the keyboard, so no hover reaches the app later. The restore must end without a Recovery
 * pause and without a new workspace message: a Skip all would hide a failure.
 *
 * `atEnd` runs in the page when `app.isLoadingWorkspace` turns false, before any test code runs
 * again. It must not use names from outside its own body. Its result is returned as `atEnd`.
 */
export async function openUntouched<T>(
    page: Page,
    name: string,
    atEnd: (app: any) => T,
): Promise<{ atEnd: T; warnings: string[] }> {
    await newSession(page);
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
    // Watch the restore from inside the page. The result is taken in the same task that sees
    // the restore end, so nothing that the test does can change it first.
    await page.evaluate((source) => {
        const read = (0, eval)(`(${source})`);
        const w = window as any;
        w.__flowAtEnd = new Promise((resolve, reject) => {
            let started = false;
            const timer = setInterval(() => {
                try {
                    const app = w.app;
                    if (app.isLoadingWorkspace) started = true;
                    else if (started) {
                        clearInterval(timer);
                        resolve(JSON.parse(JSON.stringify(read(app))));
                    }
                } catch (error) {
                    clearInterval(timer);
                    reject(error);
                }
            }, 4);
        });
    }, atEnd.toString());
    await page.mouse.move(0, 0);
    await openButton.press('Enter');
    const recovery = page.getByTestId('workspace-recovery-skip-all-button');
    await expect
        .poll(
            async () => {
                if (await recovery.isVisible()) return 'paused for Recovery';
                return page.evaluate(() =>
                    (window as any).app.isLoadingWorkspace
                        ? 'restoring'
                        : 'ended',
                );
            },
            { timeout: 60_000, message: 'the restore ends without Recovery' },
        )
        .toBe('ended');
    const ended = await page.evaluate(() => (window as any).__flowAtEnd);
    await expect(dialog).toBeHidden();
    const warnings = await workspaceWarnings(page);
    expect(
        warnings.slice(warningsBefore.length),
        'the restore reports no workspace message',
    ).toEqual([]);
    return { atEnd: ended as T, warnings };
}

/**
 * Runs `read` in the page with the app, and returns what it returns. `read` must not use names
 * from outside its own body: it is sent to the page as source text.
 */
export async function readApp<T>(
    page: Page,
    read: (app: any) => T,
): Promise<T> {
    return page.evaluate(
        (source) => (0, eval)(`(${source})`)((window as any).app),
        read.toString(),
    );
}
