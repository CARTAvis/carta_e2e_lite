# Workspace region flow test plan

**Source:** [`tests/WorkspaceRegionFlow.spec.ts`](../tests/WorkspaceRegionFlow.spec.ts) · **Cases:** 2 · **Project:** `test-group2`

The `direct` and `restore` cases follow the steps in [WorkspaceCatalogFlow](./WorkspaceCatalogFlow.md#setup-and-checks): the same scene, the same checks, and the same first action, with a save and an untouched open in a new session before the checks in the restore case.

## Setup and checks

- `conv-galactic.fits` is a 16×16 GLON/GLAT SIN image (CRVAL 30°, 5°; CRPIX 7, 0-based; CDELT 1e-6°). Two point regions are added: Target at pixel (10, 4), away from the center, and Other at (4, 11).
- The expected sky positions are computed in the test, in [`helpers/sky.ts`](../tests/helpers/sky.ts): an inverse SIN projection to Galactic, then Galactic to ICRS with the FK5 rotation and the frame bias. They must agree with the dialog within 3 mas.

## Cases

| Case | Name                  | What it checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---: | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|  1–2 | W3 direct, W3 restore | The Region dialog of Target is opened from the Region List, switched to World, and its system select is changed from AUTO (Galactic for this image) to ICRS. Checked: the dialog shows Target; ICRS and World are selected; the RA and Dec fields give the ICRS position of (10, 4) within 3 mas, with RA sexagesimal; the info string reads `Image: (10.000 px, 4.000 px)`; both regions are drawn on the region canvas. The restore case also checks the saved regions and, when the restore ends, the system, the selected region and the region coordinates. First action: choose CARTESIAN (the WCS fields become disabled and the info string does not change), switch to Image (X 10, Y 4), set X to 12. Target moves to (12, 4), Y stays 4, the region is drawn at the new pixel and not at the old one, and Other is still drawn. Back in World and ICRS, the fields give the ICRS position of (12, 4). |

## Fault controls

Run on the target build against simulated faults, one at a time, as in [WorkspaceCatalogFlow](./WorkspaceCatalogFlow.md#fault-controls).

| Fault                                                                 | Fails at                                           |
| --------------------------------------------------------------------- | -------------------------------------------------- |
| The dialog opens for the other region                                 | End of the restore: the selected region            |
| The coordinate fields show stale text until the dialog is drawn again | First observation: the ICRS position in the fields |
