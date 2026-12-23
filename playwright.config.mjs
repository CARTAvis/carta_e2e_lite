import { defineConfig, devices } from '@playwright/test';
import {
    controllerStatePath,
    controllerUsername,
    ignoreHTTPSErrors,
} from './scripts/carta-backend';
import { defaultWorkers, testGroups } from './scripts/test-projects.mjs';

/**
 * Read environment variables from file.
 * https://github.com/motdotla/dotenv
 */
// import dotenv from 'dotenv';
// import path from 'path';
// dotenv.config({ path: path.resolve(__dirname, '.env') });

/**
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig({
    testDir: './tests',
    /* Run tests in files in parallel */
    fullyParallel: true,
    expect: {
        /* Hide transient overlays in screenshot comparisons. */
        toHaveScreenshot: { stylePath: './screenshot.css' },
    },
    /* Retry a failed test once; a test that passes only on retry is flaky. */
    retries: 1,
    /* In CI a flaky test fails the run, so races are fixed instead of hidden. */
    failOnFlakyTests: !!process.env.CI,
    /* Limit concurrent WebGL contexts and backends. */
    workers: defaultWorkers,
    /* Reporter to use. See https://playwright.dev/docs/test-reporters */
    reporter: 'html',
    /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
    use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1920, height: 1080 },
        /* Signed in to carta-controller by global-setup.ts, if it is used. */
        storageState: controllerUsername ? controllerStatePath : undefined,
        ignoreHTTPSErrors,

        /* Trace every attempt and keep the traces of failed ones. Tracing only
           the retry slows that attempt alone, which can hide a race. See
           https://playwright.dev/docs/trace-viewer */
        trace: 'retain-on-failure',
    },

    projects: testGroups.map(({ name, testMatch }) => ({
        name,
        testMatch,
    })),

    /* Each worker starts its own CARTA backend: see fixtures.ts. */
    globalSetup: './scripts/global-setup.ts',
});
