# Workspace storage test plan

**Source:** [`tests/WorkspaceStorage.spec.ts`](../tests/WorkspaceStorage.spec.ts) · **Cases:** 8 · **Project:** `test-group2`

Where the frontend keeps workspaces, and what the user is told when a save fails. The frontend keeps workspaces where the runtime config says: in the browser with `database: "none"`, on the server with `"readOnly"` or `"readWrite"`. Each case serves `/config` with the mode it tests.

## Setup and checks

- Each case keeps the preferences of the page in memory (`PreferenceStore`).
- The `readWrite` and `readOnly` cases keep workspaces in the in-memory database of the other workspace specs. The error cases answer the save with the status that the backend or the controller sends.
- Case 7 sends its requests to the worker's backend, which checks workspaces against its workspace schema.

## Cases

| Case | Name                             | What it checks                                                                                                                                                                                                                            |
| ---: | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|    1 | Browser storage                  | With `none`, a save goes to `localStorage.savedWorkspaces`, not to the server. Saving under the same name asks first and replaces it. A new session opens it with its colormap. Delete removes it from storage.                           |
|    2 | Browser storage full             | With `none` and a browser that refuses to store the workspaces, the save says "Error saving workspace. The browser storage is full." and the dialog stays open.                                                                           |
|    3 | Read-only server                 | With `readOnly`, Save Workspace is disabled in the File menu and Delete in the Open Workspace dialog. A workspace saved before opens, and nothing is written.                                                                             |
|    4 | Server refusals                  | Open a fresh save dialog for each of HTTP 413, 403 and 400 in the same session. Check the size in MB, server message and status respectively. Each refusal leaves the dialog open and storage empty. Close it before the next submission. |
|    5 | Backend schema check             | The backend refuses with 400 a workspace of version 2 whose file has no source, and stores a valid one.                                                                                                                                   |
|    6 | Share link                       | With `readWrite`, a saved workspace can be shared from the menu bar. Generate link posts to `/database/share/workspace/<id>` and shows a link with `?key=`.                                                                               |
|    7 | Shared workspace without storage | With `none`, opening CARTA with `?key=` says that the server does not keep workspaces, so it cannot open shared workspaces.                                                                                                               |
|    8 | Controller request limit         | An oversized replacement leaves the saved workspace intact. See the controller setup below.                                                                                                                                               |

## Controller request limit

Use a dedicated schema 2 controller with MongoDB. Set `CARTA_TEST_CONTROLLER_URL` to its origin and `CARTA_TEST_CONTROLLER_TOKEN_FILE` to a file containing a short-lived access token for a disposable test user. The case skips without this configuration. Set `CARTA_TEST_CONTROLLER_LIMIT_BYTES` if the server differs from the 102400-byte default. Keep tokens outside the repository and disable tracing for authenticated runs.

Save `cube.fits` through the dialog. Workspace requests go to the controller while the worker backend serves image data. Use the controller API to replace the workspace with a JSON payload one byte under the limit and try another one byte over it. Require HTTP 413, unchanged stored content, then reopen channel 1 in a fresh session (3 K). Save a smaller edit and reopen channel 2 (6 K). Delete the unique test workspace afterwards.

## Retry after browser quota failure

Save a control workspace, edit the channel and colormap, then inject QuotaExceededError for workspace writes. Confirm the dialog stays open and storage is unchanged. Restore writes and retry from the same dialog. Verify the control survives and reopening the retry restores viridis and 6 K at (8, 8) on channel 2.
