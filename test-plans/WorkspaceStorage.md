# Workspace storage test plan

**Source:** [`tests/WorkspaceStorage.spec.ts`](../tests/WorkspaceStorage.spec.ts) · **Cases:** 10 · **Project:** `test-group2`

Where the frontend keeps workspaces, and what the user is told when a save fails. The frontend keeps workspaces where the runtime config says: in the browser with `database: "none"`, on the server with `"readOnly"` or `"readWrite"`. Each case serves `/config` with the mode it tests.

## Setup and checks

- Each case keeps the preferences of the page in memory (`PreferenceStore`).
- The `readWrite` and `readOnly` cases keep workspaces in the in-memory database of the other workspace specs. The error cases answer the save with the status that the backend or the controller sends.
- Case 7 sends its requests to the worker's backend, which checks workspaces against its workspace schema.

## Cases

| Case | Name                             | What it checks                                                                                                                                                                                                                     |
| ---: | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|    1 | Browser storage                  | With `none`, a save goes to `localStorage.savedWorkspaces`, not to the server. Saving under the same name asks first and replaces it. A new session opens it with its colormap. Delete removes it from storage.                    |
|    2 | Browser storage full             | With `none` and a browser that refuses to store the workspaces, the save says "Error saving workspace. The browser storage is full." and the dialog stays open.                                                                    |
|    3 | Read-only server                 | With `readOnly`, Save Workspace is disabled in the File menu and Delete in the Open Workspace dialog. A workspace saved before opens, and nothing is written.                                                                      |
|  4-6 | Server refusals                  | A save that the server refuses with 413, 403 with a message, or 400 shows the reason: the size in MB, the server's message, or the HTTP status. The dialog stays open, and nothing is stored.                                      |
|    7 | Backend schema check             | The backend refuses with 400 a workspace of version 100 whose file has no source, and stores a valid one.                                                                                                                          |
|    8 | Share link                       | With `readWrite`, a saved workspace can be shared from the menu bar. Generate link posts to `/database/share/workspace/<id>` and shows a link with `?key=`.                                                                        |
|    9 | Shared workspace without storage | With `none`, opening CARTA with `?key=` says that the server does not keep workspaces, so it cannot open shared workspaces.                                                                                                        |
|   10 | A value that cannot be saved     | A script sets a border of 40 pixels. The save names the border and its limit. Cancel saves nothing, and OK saves everything but the value. A workspace that has the value opens without it: the font size of the title comes back. |
