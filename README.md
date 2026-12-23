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

### Run against carta-controller

The tests can also run against a [carta-controller](https://github.com/CARTAvis/carta-controller) that uses PAM or LDAP sign-in and is served at the root of its address, not under a path. Set these variables; `backend_dir` and `frontend_dir` are not needed:

| Variable                         | Value                                                                                                                                                                                                                       |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CARTA_BACKEND_URL`              | The controller's address, such as `https://carta.example.org`                                                                                                                                                               |
| `CARTA_CONTROLLER_USERNAME`      | The user that the tests sign in as                                                                                                                                                                                          |
| `CARTA_CONTROLLER_PASSWORD_FILE` | A file that holds that user's password, and nothing else                                                                                                                                                                    |
| `CARTA_IGNORE_HTTPS_ERRORS`      | `1` if the controller uses a self-signed certificate                                                                                                                                                                        |
| `CARTA_SCRATCH_FOLDER`           | A folder that the backend can write into, as a path from the controller's root folder, such as `/e2e_scratch`                                                                                                               |
| `CARTA_TOP_LEVEL_FOLDER`         | Set it to this checkout, so that test files are found under `/test_data` in the controller's root folder                                                                                                                    |
| `CARTA_BACKEND_REMOTE`           | `1` if the backend cannot read the files on this machine, `0` if it can. A controller counts as remote unless this is `0`; a backend at another URL counts as remote unless its host is `localhost`, `127.0.0.1` or `[::1]` |

The controller's root folder must hold a copy of this repository's `test_data` folder, named `test_data`. Set the controller's `baseFolderTemplate` to that folder, such as `/images/test_data` for the root folder `/images`: the tests open images from the file browser's start folder.

Global setup signs in once, starts the user's backend if it is not running, and saves the session cookie in `playwright/.auth/controller.json`, which git ignores. It also keeps one connection to the backend open until the run ends, so that a backend with an exit timeout does not stop between tests. All workers share that one backend. Run only one controller run in a checkout at a time: the run removes the cookie file when it ends. If the backend crashes, the pages that reconnect at the same time can make the controller start more than one; the tests after that can fail, including expected-failure tests that then fail for the wrong reason and still pass. For this reason the VELO-LSR conversion test, which crashes a Linux backend (CARTAvis/carta-backend#1710), is skipped whenever `CARTA_BACKEND_URL` is set. The controller also keeps the backend between runs while any connection stays open: stop it from the controller's dashboard to start a run on a fresh backend.

Use a test user of its own. Preferences, layouts, workspaces and snippets are saved for the user on the controller: they stay after the run, and tests in parallel workers can change them at the same time. The tests that save workspaces to the real server read them back through the controller's API, and delete them at the end. They need a controller whose `/config` gives `database: "readWrite"` and that accepts workspace version 2 (CARTAvis/carta-controller#310 and the pull requests below it).

With a remote backend:

- Tests that save files save them in `CARTA_SCRATCH_FOLDER`, under new names each run, and check them by opening or importing them back. Nothing empties the folder: clear it from time to time. Without `CARTA_SCRATCH_FOLDER`, these tests are skipped.
- Tests that create files on this machine, or that read the text of exported files, are skipped.

Traces and HTML reports of failed tests hold the controller's cookie and token. Do not share them outside your team.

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

See [`test-plans/README.md`](test-plans/README.md) for test coverage and detailed test plans.
