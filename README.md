# CARTA End-to-End Tests

Playwright end-to-end tests for CARTA widgets and dialogs. Test fixtures are in `test_data/`.

## Setup

Install dependencies and configure the local CARTA builds:

```sh
npm run setup
```

The setup command asks for the backend build directory (containing `carta_backend`), frontend build directory and Playwright worker count. It writes those settings to the ignored `setting.env`, installs npm dependencies, and installs the Chromium browser.

The CARTA file browser uses the directory two levels above this checkout as its top-level folder by default. Set `CARTA_TOP_LEVEL_FOLDER` to use a different data root.

## Run tests

Run all tests:

```sh
npm test
```

All test groups run in one Playwright run. Each worker starts its own CARTA backend on port `CARTA_PORT + N` (`CARTA_PORT` is 3102 by default), with its own `HOME` under `test-results/.carta-homes/`. Tests therefore never share backend state or change your `~/.carta`. Set `workers=6` in `setting.env` to control concurrency (defaults to 6); a command-line `--workers` overrides it. Each backend uses `CARTA_OMP_THREADS` threads (defaults to 2). To run one group, for example:

```sh
npm test -- --project=test-group5
```

The groups only name the snapshot files now; they no longer run one after another. Set `CARTA_BACKEND_URL` (for example `http://localhost:3002`) to run every worker against one backend that is already running instead.

Open the report with:

```sh
npm run report
```

Browser console messages and uncaught page errors go to `page.log` in each test's output directory under `test-results/`, with timestamps and message types. The log is also attached to the test report; page logs are not printed to the terminal.

Backend stdout and stderr go to `backend-logs/worker-N.log`, one file per worker, replaced at the start of each run.

To find flaky tests, turn retries off and repeat the tests, for example `npm test -- --retries=0 --repeat-each=3`.

Before pushing a new or changed test, run it several times with no retries:

```sh
npm run check-flaky
```

Use the [test guideline](BUG_TESTING.md) to choose regression cases and review widget assertions. See [`test-plans/README.md`](test-plans/README.md) for test coverage and detailed test plans.
