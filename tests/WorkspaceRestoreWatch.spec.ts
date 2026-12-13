import { expect, test, type Page } from '../fixtures';
import { load, PlaywrightDevPage } from '../utilities';
import { finishRestore, newSession } from './helpers/workspace';
import {
    saveThroughUi,
    useFlowPage,
    watchRestore,
} from './helpers/workspaceFlow';

// conv-galactic.fits, as test_data/create-conversions.mjs writes it. Any small image does here.
const IMAGE = 'conv-galactic.fits';

/** Starts a load of the workspace `name` from the store, without waiting for it. */
async function startLoad(page: Page, name: string) {
    await page.evaluate((name) => {
        (window as any).app.loadWorkspace(name);
    }, name);
}

const isDisposed = (page: Page) =>
    page.evaluate(() => (window as any).__flowWatch.disposed);

/**
 * The W0 restore watch, checked with loads that a watch which samples the store from time to
 * time would miss or misread.
 */
test.describe('Workspace Restore Watch', () => {
    test.setTimeout(90_000);
    const flow = useFlowPage();

    test.beforeEach(async ({ page }) => {
        await new PlaywrightDevPage(page).goto();
        await load(page, IMAGE);
        await saveThroughUi(page, flow.database, 'w0');
        await newSession(page);
    });

    test('W0 watch | reads the store when the load action ends, before a microtask changes it', async ({
        page,
    }) => {
        // A listener that runs before the watch: when the load ends, it writes a wrong value,
        // and puts the right value back in a microtask. The watch must see the wrong value.
        await page.evaluate(() => {
            const w = window as any;
            const admin =
                w.app[
                    Object.getOwnPropertySymbols(w.app).find(
                        (key) => key.description === 'mobx administration',
                    )!
                ];
            admin.values_.get('isLoadingWorkspace').observe_((change: any) => {
                if (change.newValue) return;
                w.__probe = 'wrong';
                queueMicrotask(() => (w.__probe = 'repaired'));
            });
        });
        const watch = await watchRestore(page, (app: any) => ({
            probe: (window as any).__probe,
            loading: app.isLoadingWorkspace,
            // The load sets the active workspace after it sets isLoadingWorkspace to false, in
            // the same action. A read inside that action would not see it yet.
            hasActiveWorkspace: Boolean(app.activeWorkspace),
            images: app.frames.length,
        }));
        await startLoad(page, 'w0');
        expect(await watch.ended()).toEqual({
            probe: 'wrong',
            loading: false,
            hasActiveWorkspace: true,
            images: 1,
        });
        expect(await page.evaluate(() => (window as any).__probe)).toBe(
            'repaired',
        );
        expect(await isDisposed(page)).toBe(true);
    });

    test('W0 watch | sees a load that starts and ends in one task', async ({
        page,
    }) => {
        const watch = await watchRestore(page, (app: any) => ({
            loading: app.isLoadingWorkspace,
        }));
        await page.evaluate(() => {
            const app = (window as any).app;
            app.isLoadingWorkspace = true;
            app.isLoadingWorkspace = false;
        });
        expect(await watch.ended({ startTimeout: 2_000 })).toEqual({
            loading: false,
        });
    });

    test('W0 watch | sees a load that fails at once', async ({ page }) => {
        const watch = await watchRestore(page, (app: any) => ({
            loading: app.isLoadingWorkspace,
            hasActiveWorkspace: Boolean(app.activeWorkspace),
        }));
        await startLoad(page, 'no such workspace');
        expect(await watch.ended()).toEqual({
            loading: false,
            hasActiveWorkspace: false,
        });
    });

    test('W0 watch | fails at once when the load does not start', async ({
        page,
    }) => {
        const watch = await watchRestore(page, (app: any) => app.frames.length);
        const started = Date.now();
        await expect(watch.ended({ startTimeout: 2_000 })).rejects.toThrow(
            'the workspace load starts',
        );
        expect(Date.now() - started).toBeLessThan(10_000);
        expect(await isDisposed(page)).toBe(true);
    });

    test('W0 watch | fails when the restore pauses for Recovery', async ({
        page,
    }) => {
        // The Workspace dialog would leave the missing image out. A load by name does not.
        flow.database.entries.get('w0').files[0].source.filename =
            'missing.fits';
        const watch = await watchRestore(page, () => 0);
        await startLoad(page, 'w0');
        // It fails as soon as it sees the pause, not when the end timeout runs out.
        const started = Date.now();
        await expect(watch.ended()).rejects.toThrow('paused for Recovery');
        expect(Date.now() - started).toBeLessThan(10_000);
        expect(await isDisposed(page)).toBe(true);
        expect(await finishRestore(page)).toBe(1);
    });

    test('W0 watch | fails when the restore pauses for Recovery for a moment only', async ({
        page,
    }) => {
        flow.database.entries.get('w0').files[0].source.filename =
            'missing.fits';
        // The page itself presses Skip all as soon as it shows, so the pause ends within a few
        // milliseconds, before the test looks at the page.
        await page.evaluate(() => {
            const timer = setInterval(() => {
                const skip = document.querySelector(
                    '[data-testid="workspace-recovery-skip-all-button"]',
                ) as HTMLElement | null;
                if (!skip) return;
                skip.click();
                clearInterval(timer);
            }, 2);
        });
        const watch = await watchRestore(page, () => 0);
        await startLoad(page, 'w0');
        const started = Date.now();
        await expect(watch.ended()).rejects.toThrow('paused for Recovery');
        expect(Date.now() - started).toBeLessThan(10_000);
        expect(await isDisposed(page)).toBe(true);
        // The restore did end: the pause was real and short.
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.isLoadingWorkspace),
            )
            .toBe(false);
        await expect(
            page.getByTestId('workspace-recovery-skip-all-button'),
        ).toBeHidden();
    });

    // The Recovery button is a second sign of a pause, beside the store. A look at it that sees
    // it must fail the wait, whichever look it is. The page is wrapped so that only the look
    // number `look` sees the button. The load itself ends without a pause.
    for (const look of [1, 2, 3])
        test(`W0 watch | fails when only look ${look} sees the Recovery button`, async ({
            page,
        }) => {
            let looks = 0;
            const wrapped = new Proxy(page, {
                get(target, key) {
                    if (key === 'getByTestId')
                        return (id: string) =>
                            id === 'workspace-recovery-skip-all-button'
                                ? { isVisible: async () => ++looks === look }
                                : target.getByTestId(id);
                    const value = Reflect.get(target, key, target);
                    return typeof value === 'function'
                        ? value.bind(target)
                        : value;
                },
            });
            const watch = await watchRestore(wrapped, () => 0);
            await startLoad(page, 'w0');
            await expect(watch.ended()).rejects.toThrow('paused for Recovery');
            expect(looks).toBeGreaterThanOrEqual(look);
            expect(await isDisposed(page)).toBe(true);
            // The load ended on its own: only the look saw a pause.
            await expect
                .poll(() =>
                    page.evaluate(() => (window as any).app.isLoadingWorkspace),
                )
                .toBe(false);
        });
});
