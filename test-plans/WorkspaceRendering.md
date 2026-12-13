# Workspace rendering flow test plan

**Source:** [`tests/WorkspaceRendering.spec.ts`](../tests/WorkspaceRendering.spec.ts) · **Cases:** 4 · **Project:** `test-group2`

The `direct` and `restore` cases follow the steps in [WorkspaceCatalogFlow](./WorkspaceCatalogFlow.md#setup-and-checks): the same scene, the same checks, and the same first action, with a save and an untouched open in a new session before the checks in the restore case.

## Setup and checks

- The expected values come from the formulas of `stokes-varying.fits` and `cube.fits` in [`test_data/create.mjs`](../test_data/create.mjs), evaluated in the test: the mean of Stokes Q over the cube (23.8887) and over channel 3 (30.5735), the image row where each level crosses channel 3, and the pixels of `cube.fits` at or above a threshold in each channel.
- Rendered checks read `#contour-canvas` and `#vector-overlay-canvas` at known image pixels mapped through `requiredFrameView`.

## Cases

| Case | Name                  | What it checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---: | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|  1–2 | W4 direct, W4 restore | `stokes-varying.fits` at channel 3, Stokes Q. In the Contour dialog the histogram is switched to Per-cube, the Mean-sigma generator with a sigma list of 0 makes one level, smoothing is turned off, Apply draws it, and the Styling tab makes the line white instead of the default green; the dialog is closed. The raster keeps its per-channel histogram. Checked: one level at the cube mean (relative error under 1e-4), the raster histogram at the channel mean, a contour line within 0.2 px of the row of the cube level and none at the row of the channel level, the line drawn in white and the contour color white, visible and enabled. The restore case also checks the levels and the histogram modes when the restore ends. First action: open the Contour dialog. It shows Per-cube, the cube histogram of Q and one level; opening it changes neither the levels nor the drawn line. |
|  3–4 | W5 direct, W5 restore | `cube.fits` (5 channels, no Stokes axis) at channel 2. The Vector dialog sets Angular source None, Intensity source Current image, averaging width 1, threshold 6 and block widths 10–30 px, and stays open after Apply. Checked: the configuration and a block at each of the 120 pixels of channel 2 at or above 6, and none elsewhere. The restore case also checks, when the restore ends, the sources, the threshold, the visibility and that the dialog is open. First action: the previous channel in the Animator (no pixel reaches 6, so no block), then the next channel (the 120 blocks again).                                                                                                                                                                                                                                                                                               |

## Fault controls

Run on the target build against simulated faults, one at a time, as in [WorkspaceCatalogFlow](./WorkspaceCatalogFlow.md#fault-controls). A contour histogram that is computed late, only for the contours, is allowed and is not a fault.

| Fault                                                  | Fails at                                                |
| ------------------------------------------------------ | ------------------------------------------------------- |
| W4: the per-channel level is restored                  | End of the restore: the levels                          |
| W4: the contour color is restored as the default green | First observation: the contour color                    |
| W4: the contours are drawn only once the dialog opens  | First observation: no line at the row of the cube level |
| W5: the overlay is restored hidden                     | End of the restore: the visibility                      |
| W5: the intensity source is lost                       | End of the restore: the source                          |
| W5: the previous channel's data stays after a change   | After the first action: blocks drawn in channel 1       |
