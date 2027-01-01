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
const backendArgumentsFor = (port: number, scripting = false) => [
    fixtureDirectory,
    '--top_level_folder',
    process.env.CARTA_TOP_LEVEL_FOLDER ?? path.resolve(projectRoot, '../..'),
    '--frontend_folder',
    frontendDirectory ?? '',
    '--no_browser',
    '--port',
    String(port),
    '--debug_no_auth',
    ...(scripting ? ['--host', '127.0.0.1', '--enable_scripting'] : []),
    '--omp_threads',
    ompThreads,
];

export {
    backendArgumentsFor,
    backendExecutable,
    backendLogDirectory,
    basePort,
    externalBackendUrl,
};
