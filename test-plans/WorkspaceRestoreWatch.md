# Workspace restore watch test plan

**Source:** [`tests/WorkspaceRestoreWatch.spec.ts`](../tests/WorkspaceRestoreWatch.spec.ts) · **Cases:** 5 · **Project:** `test-group2`

The flow tests of W1–W5 read the store at the moment a workspace load ends, with `watchRestore` in [`helpers/workspaceFlow.ts`](../tests/helpers/workspaceFlow.ts). The watch listens to `app.isLoadingWorkspace` through MobX, in the task that changes it. When the value turns false, it reads the store as soon as the action that ended the load is over, before any MobX reaction, microtask or later task. React has not rendered that state yet, so a read at the end uses the store only. These cases check the watch itself with loads that a watch which samples the store from time to time would miss or misread.

## Setup

Each case opens `conv-galactic.fits`, saves the session as `w0` through the File menu, and starts a new session. A load is started from the store with `app.loadWorkspace(name)`, so that the Workspace dialog does not leave items out first.

## Cases

| Case | Name                                                           | What it checks                                                                                                                                                                                                                                                                                                                   |
| ---: | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|    1 | reads the store when the load action ends                      | A listener that runs before the watch writes a wrong value when the load ends, and the right value one microtask later. The watch reads the wrong value. It also sees the active workspace, which the load sets after it sets `isLoadingWorkspace` to false in the same action, and the image. The right value is there afterwards. |
|    2 | sees a load that starts and ends in one task                   | `isLoadingWorkspace` turns true and false in one task. The watch reports the end.                                                                                                                                                                                                                                                |
|    3 | sees a load that fails at once                                 | A load of a workspace that does not exist. The watch reports the end, with no active workspace.                                                                                                                                                                                                                                  |
|    4 | fails at once when the load does not start                     | No load starts. The wait fails with "the workspace load starts" after the start timeout of 2 s, not at the test timeout, and the listener is removed.                                                                                                                                                                             |
|    5 | fails when the restore pauses for Recovery                     | The saved image is renamed to a file that does not exist. The wait fails with "paused for Recovery", the listener is removed, and Skip all then ends the restore once.                                                                                                                                                         |

## Fault control

The helper with the watch of the first round, which sampled the store every 4 ms, is run on these cases. See the evidence of the revision for the result.
