import dotenv from 'dotenv';
import path from 'node:path';

const projectRoot = path.resolve(__dirname, '..');
dotenv.config({ path: path.join(projectRoot, 'setting.env'), quiet: true });

// Worker N's backend listens on CARTA_PORT + N.
const basePort = Number.parseInt(process.env.CARTA_PORT ?? '3102', 10);
if (!Number.isInteger(basePort) || basePort < 1 || basePort > 65535) {
    throw new Error(`Invalid CARTA_PORT: ${process.env.CARTA_PORT}`);
}

// Set CARTA_BACKEND_URL to run every worker against one running backend.
const externalBackendUrl = process.env.CARTA_BACKEND_URL || undefined;

// With a remote backend, set CARTA_SCRATCH_FOLDER to a folder that the backend
// can write into, as a path from its top-level folder, such as /e2e_scratch.
const scratchBrowserPath = process.env.CARTA_SCRATCH_FOLDER || undefined;
if (scratchBrowserPath !== undefined && !scratchBrowserPath.replace(/\//g, ''))
    throw new Error('Set CARTA_SCRATCH_FOLDER to a folder below the top level');

// To run against carta-controller, also set CARTA_CONTROLLER_USERNAME and
// CARTA_CONTROLLER_PASSWORD_FILE, a file that holds the password. The tests
// then sign in through /api/auth/login, so the controller must use PAM or LDAP.
const controllerUsername = process.env.CARTA_CONTROLLER_USERNAME || undefined;
const controllerPasswordFile =
    process.env.CARTA_CONTROLLER_PASSWORD_FILE || undefined;
// global-setup.ts saves the controller's cookie here for the browsers.
const controllerStatePath = path.join(
    projectRoot,
    'playwright',
    '.auth',
    'controller.json',
);
if (controllerUsername && (!externalBackendUrl || !controllerPasswordFile)) {
    throw new Error(
        'Set CARTA_BACKEND_URL and CARTA_CONTROLLER_PASSWORD_FILE with CARTA_CONTROLLER_USERNAME',
    );
}

// Set CARTA_IGNORE_HTTPS_ERRORS=1 for a server with a self-signed certificate.
const ignoreHTTPSErrors = process.env.CARTA_IGNORE_HTTPS_ERRORS === '1';
// Some workspace tests call the server from Node, outside the browser.
if (ignoreHTTPSErrors) process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

// A backend on another machine cannot read files that the tests write locally.
// Set CARTA_BACKEND_REMOTE=1 or 0 to say whether the backend can. Without it,
// a controller counts as remote, and so does a backend URL whose host is not
// localhost, 127.0.0.1 or [::1].
const remoteSetting = process.env.CARTA_BACKEND_REMOTE || undefined;
if (remoteSetting !== undefined && !['0', '1'].includes(remoteSetting))
    throw new Error('Set CARTA_BACKEND_REMOTE to 1 or 0');
if (remoteSetting === '1' && !externalBackendUrl)
    throw new Error(
        'CARTA_BACKEND_REMOTE=1 needs CARTA_BACKEND_URL: the backends the tests start run on this machine',
    );
const backendIsRemote =
    remoteSetting !== undefined
        ? remoteSetting === '1'
        : !!controllerUsername ||
          (!!externalBackendUrl &&
              !['localhost', '127.0.0.1', '[::1]'].includes(
                  new URL(externalBackendUrl).hostname,
              ));

const backendDirectory = process.env.backend_dir;
const frontendDirectory = process.env.frontend_dir;
const fixtureDirectory = path.join(projectRoot, 'test_data');
if (!externalBackendUrl && (!backendDirectory || !frontendDirectory)) {
    throw new Error(
        'Set backend_dir and frontend_dir in setting.env before starting CARTA',
    );
}

const ompThreads = process.env.CARTA_OMP_THREADS ?? '2';
const backendExecutable = path.join(backendDirectory ?? '', 'carta_backend');
const backendLogDirectory = path.join(projectRoot, 'backend-logs');
const backendArgumentsFor = (port: number) => [
    fixtureDirectory,
    '--top_level_folder',
    process.env.CARTA_TOP_LEVEL_FOLDER ?? path.resolve(projectRoot, '../..'),
    '--frontend_folder',
    frontendDirectory ?? '',
    '--no_browser',
    '--port',
    String(port),
    '--debug_no_auth',
    '--omp_threads',
    ompThreads,
];

export {
    backendArgumentsFor,
    backendIsRemote,
    backendExecutable,
    backendLogDirectory,
    basePort,
    controllerPasswordFile,
    controllerStatePath,
    controllerUsername,
    externalBackendUrl,
    ignoreHTTPSErrors,
    scratchBrowserPath,
};
