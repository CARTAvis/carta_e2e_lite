import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
    controllerStatePath,
    controllerUsername,
    externalBackendUrl,
} from '../../scripts/carta-backend';

// Direct calls to carta-controller's user data API. The controller asks for an access token, and
// keeps the data in its database, so a test cannot read it from a local file.

export const usesController = !!controllerUsername;

// Runs in a separate process, so that the helpers that read a local file can stay synchronous.
const SCRIPT = `
const { base, cookie, calls } = JSON.parse(require('fs').readFileSync(0, 'utf8'));
(async () => {
    const refresh = await fetch(base + '/api/auth/refresh', { method: 'POST', headers: { cookie } });
    if (!refresh.ok) throw new Error('token refresh failed: HTTP ' + refresh.status);
    const { access_token } = await refresh.json();
    const results = [];
    for (const { method, path, body } of calls) {
        const response = await fetch(base + path, {
            method,
            headers: { Authorization: 'Bearer ' + access_token, 'Content-Type': 'application/json' },
            body: body && JSON.stringify(body),
        });
        results.push({ status: response.status, body: await response.json().catch(() => undefined) });
    }
    process.stdout.write(JSON.stringify({ access_token, results }));
})().catch((e) => { console.error(String(e)); process.exit(1); });
`;

function run(calls: { method: string; path: string; body?: unknown }[]) {
    const { cookies } = JSON.parse(readFileSync(controllerStatePath, 'utf8'));
    const cookie = cookies.map((c: any) => `${c.name}=${c.value}`).join('; ');
    return JSON.parse(
        execFileSync(process.execPath, ['-e', SCRIPT], {
            input: JSON.stringify({ base: externalBackendUrl, cookie, calls }),
            encoding: 'utf8',
            maxBuffer: 64 * 1024 * 1024,
        }),
    );
}

export const controllerCall = (method: string, path: string, body?: unknown) =>
    run([{ method, path, body }]).results[0] as { status: number; body: any };

let token: { value: string; until: number } | undefined;
/** The headers that a direct call to the server needs: none for a backend without a controller. */
export function authHeaders(): Record<string, string> {
    if (!usesController) return {};
    if (!token || Date.now() > token.until)
        token = { value: run([]).access_token, until: Date.now() + 5 * 60_000 };
    return { Authorization: `Bearer ${token.value}` };
}
