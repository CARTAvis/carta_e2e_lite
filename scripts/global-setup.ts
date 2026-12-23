import { chromium, request, type Browser } from '@playwright/test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import {
    backendLogDirectory,
    controllerPasswordFile,
    controllerStatePath,
    controllerUsername,
    externalBackendUrl,
    ignoreHTTPSErrors,
} from './carta-backend';

/**
 * Signs in to carta-controller and saves the Refresh-Token cookie for the
 * browsers. It also starts the user's backend here, once: workers that each
 * start one at the same time can make the controller start two.
 */
async function signInToController() {
    const api = await request.newContext({
        baseURL: externalBackendUrl,
        ignoreHTTPSErrors,
    });
    try {
        const password = readFileSync(controllerPasswordFile!, 'utf8').replace(
            /\r?\n$/,
            '',
        );
        const login = await api.post('/api/auth/login', {
            data: { username: controllerUsername, password },
        });
        if (!login.ok())
            throw new Error(
                `Controller sign-in failed: HTTP ${login.status()}`,
            );
        const headers = {
            Authorization: `Bearer ${(await login.json()).access_token}`,
        };
        const status = await api.get('/api/server/status', { headers });
        if (!status.ok())
            throw new Error(
                `Controller status request failed: HTTP ${status.status()}`,
            );
        if (!(await status.json()).running) {
            const start = await api.post('/api/server/start', { headers });
            if (!start.ok() || !(await start.json()).success)
                throw new Error(
                    `Controller did not start a backend: HTTP ${start.status()}`,
                );
        }
        // The file holds the session cookie: only this user may read it. The
        // mode applies only to a new file, so remove an old one first.
        mkdirSync(path.dirname(controllerStatePath), { recursive: true });
        rmSync(controllerStatePath, { force: true });
        writeFileSync(
            controllerStatePath,
            JSON.stringify(await api.storageState()),
            { mode: 0o600 },
        );
    } finally {
        await api.dispose();
    }
}

/**
 * Keeps one connection to the user's backend open for the whole run. The
 * controller starts a backend when a WebSocket connects and none is running,
 * and pages that connect at the same time can each start one. With this
 * connection open, a backend with an exit timeout does not stop between
 * tests. If the backend stops anyway, this connection opens again at once.
 */
async function keepBackendRunning() {
    const browser = await chromium.launch();
    try {
        return await connectKeeper(browser);
    } catch (error) {
        await browser.close();
        throw error;
    }
}

async function connectKeeper(browser: Browser) {
    const context = await browser.newContext({
        baseURL: externalBackendUrl,
        ignoreHTTPSErrors,
        storageState: controllerStatePath,
    });
    const page = await context.newPage();
    // Any page of the controller's origin will do: it only needs the cookie.
    await page.goto('/api/server/status');
    await page.evaluate(
        () =>
            new Promise<void>((resolve, reject) => {
                const keeper = window as typeof window & {
                    stopKeeper?: () => void;
                };
                let stopped = false;
                let socket: WebSocket | undefined;
                let lastFailure = 'no attempt finished';
                keeper.stopKeeper = () => {
                    stopped = true;
                    socket?.close();
                };
                const giveUp = setTimeout(() => {
                    stopped = true;
                    socket?.close();
                    reject(
                        new Error(
                            `Could not connect to the backend: ${lastFailure}`,
                        ),
                    );
                }, 60_000);
                const open = async () => {
                    if (stopped) return;
                    try {
                        const response = await fetch('/api/auth/refresh', {
                            method: 'POST',
                        });
                        if (!response.ok) {
                            lastFailure = `token refresh failed: HTTP ${response.status}`;
                            setTimeout(open, 1000);
                            return;
                        }
                        const { access_token } = await response.json();
                        // The keeper may have stopped while this waited.
                        if (stopped) return;
                        socket = new WebSocket(
                            `${location.origin.replace(/^http/, 'ws')}/?token=${encodeURIComponent(access_token)}`,
                        );
                        socket.onopen = () => {
                            clearTimeout(giveUp);
                            resolve();
                        };
                        socket.onclose = (event) => {
                            lastFailure = `WebSocket closed with code ${event.code}`;
                            setTimeout(open, 1000);
                        };
                    } catch (error) {
                        lastFailure = String(error);
                        setTimeout(open, 1000);
                    }
                };
                void open();
            }),
    );
    return async () => {
        await page
            .evaluate(() =>
                (
                    window as typeof window & { stopKeeper?: () => void }
                ).stopKeeper?.(),
            )
            .catch(() => {});
        await browser.close();
    };
}

export default async function globalSetup() {
    // Start each run with empty per-worker backend logs.
    await rm(backendLogDirectory, { recursive: true, force: true });
    if (!controllerUsername) return;
    await signInToController();
    let stopKeeper: () => Promise<void>;
    try {
        stopKeeper = await keepBackendRunning();
    } catch (error) {
        rmSync(controllerStatePath, { force: true });
        throw error;
    }
    // Playwright calls the returned function as the global teardown.
    return async () => {
        try {
            await stopKeeper();
        } finally {
            rmSync(controllerStatePath, { force: true });
        }
    };
}
