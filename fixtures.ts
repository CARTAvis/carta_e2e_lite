import { test as base, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, mkdirSync, openSync, rmSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
    backendArgumentsFor,
    backendExecutable,
    backendLogDirectory,
    basePort,
    externalBackendUrl,
} from './scripts/carta-backend';

export * from '@playwright/test';

type CartaBackend = { url: string; port: number; home: string };

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

function portIsFree(port: number) {
    return new Promise<boolean>((resolve) => {
        const server = net.createServer();
        server.once('error', () => resolve(false));
        server.listen(port, () => server.close(() => resolve(true)));
    });
}

async function isReady(url: string) {
    try {
        const response = await fetch(url, {
            signal: AbortSignal.timeout(1000),
        });
        return response.status < 500;
    } catch {
        return false;
    }
}

async function stop(child: ChildProcess) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const closed = new Promise((r) => child.once('close', r));
    child.kill('SIGTERM');
    await Promise.race([closed, delay(5000)]);
    if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await closed;
    }
}

/**
 * Waits until the icons are drawn as SVG. The page loads their shapes after its start, and draws them with a font until then. The font has
 * other widths and edges, so a picture that is taken too early differs in every icon. Another page than CARTA is left alone, such as that of a login.
 */
export async function waitForIcons(page: Page) {
    await page
        .waitForFunction(
            () =>
                !document.querySelector('#root') ||
                (document.querySelector('.bp6-icon svg') &&
                    !document.querySelector('.bp6-icon:not(:has(svg))')),
            undefined,
            { timeout: 20_000 },
        )
        .catch((cause) => {
            throw new Error('The shapes of the icons did not load', { cause });
        });
}

/**
 * Each worker gets its own backend: its own port, and its own HOME, so the
 * backend's ~/.carta (preferences, layouts, workspaces, logs) is private to
 * the worker and never the developer's. Set CARTA_BACKEND_URL to share one
 * running backend instead.
 */
export const test = base.extend<{}, { cartaBackend: CartaBackend }>({
    cartaBackend: [
        async ({}, use, workerInfo) => {
            if (externalBackendUrl) {
                const url = new URL(externalBackendUrl);
                await use({
                    url: url.origin,
                    port: Number(url.port),
                    home: process.env.HOME ?? '',
                });
                return;
            }
            const index = workerInfo.parallelIndex;
            const port = basePort + index;
            const url = `http://localhost:${port}`;
            const home = path.join(
                workerInfo.project.outputDir,
                '.carta-homes',
                `worker-${index}`,
            );
            rmSync(home, { recursive: true, force: true });
            mkdirSync(home, { recursive: true });
            mkdirSync(backendLogDirectory, { recursive: true });

            // A restarted worker reuses its parallel index: wait for the old
            // backend to release the port.
            const freeBy = Date.now() + 15_000;
            while (!(await portIsFree(port))) {
                if (Date.now() > freeBy)
                    throw new Error(`Port ${port} is busy; stop what uses it`);
                await delay(250);
            }

            const logPath = path.join(
                backendLogDirectory,
                `worker-${index}.log`,
            );
            const log = openSync(logPath, 'a');
            let child: ChildProcess;
            try {
                child = spawn(
                    backendExecutable,
                    backendArgumentsFor(port, home),
                    {
                        env: { ...process.env, HOME: home, USERPROFILE: home },
                        stdio: ['ignore', log, log],
                    },
                );
            } finally {
                closeSync(log);
            }
            let spawnError: Error | undefined;
            child.once('error', (e) => (spawnError = e));
            const deadline = Date.now() + 90_000;
            while (!(await isReady(url))) {
                if (spawnError || child.exitCode !== null)
                    throw new Error(
                        `CARTA backend for worker ${index} failed; see ${logPath}`,
                        { cause: spawnError },
                    );
                if (Date.now() > deadline)
                    throw new Error(
                        `CARTA backend for worker ${index} did not start in 90s; see ${logPath}`,
                    );
                await delay(250);
            }
            try {
                await use({ url, port, home });
            } finally {
                await stop(child);
            }
        },
        { scope: 'worker', timeout: 120_000 },
    ],
    baseURL: async ({ cartaBackend }, use) => use(cartaBackend.url),
    page: async ({ page }, use) => {
        // Without transitions, a click does not wait until a menu or a dialog stops moving.
        await page.context().addInitScript(() => {
            const sheet = new CSSStyleSheet();
            sheet.replaceSync(
                '*, *::before, *::after { transition: none !important; animation-duration: 0s !important; animation-delay: 0s !important; }',
            );
            document.adoptedStyleSheets = [
                ...document.adoptedStyleSheets,
                sheet,
            ];
        });
        const goto = page.goto.bind(page);
        const reload = page.reload.bind(page);
        page.goto = async (...args) => {
            const response = await goto(...args);
            await waitForIcons(page);
            return response;
        };
        page.reload = async (...args) => {
            const response = await reload(...args);
            await waitForIcons(page);
            return response;
        };
        await use(page);
    },
});
