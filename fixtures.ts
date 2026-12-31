import { test as base } from '@playwright/test';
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
 * Each worker gets its own backend: its own port, and its own HOME, so the
 * backend's ~/.carta (preferences, layouts, workspaces, logs) is private to
 * the worker and never the developer's. Set CARTA_BACKEND_URL to share one
 * running backend instead.
 */
export const test = base.extend<
    {},
    { cartaBackend: CartaBackend; scripting: boolean }
>({
    scripting: [false, { scope: 'worker', option: true }],
    cartaBackend: [
        async ({ scripting }, use, workerInfo) => {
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
                    backendArgumentsFor(port, scripting),
                    {
                        env: { ...process.env, HOME: home },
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
});
