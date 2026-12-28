# Workspace full state test plan

**Source:** [`tests/WorkspaceFullState.spec.ts`](../tests/WorkspaceFullState.spec.ts) · **Cases:** 8 · **Project:** `test-group2`

Each case builds a session, saves it, and opens it in a new session of a user whose preferences differ. Then it compares what the stores of the app hold before the save and after the open. The other workspace specs check the values that they name. These cases also show a value that no test names.

## Setup and checks

- `sessionState` in [`helpers/workspace.ts`](../tests/helpers/workspace.ts) reads each value that the stores keep: each image and PV preview with its render, contour and vector overlay settings, view and regions, the widgets, the floating widgets and their stacking, color blends, catalogs, the WCS overlay, dialogs, the animator, the image view and the preferences in effect. It follows plain objects, arrays and maps, and leaves out functions, long arrays, links to other stores, AST and timer handles, times, caches, the cursor region and the value under the mouse.
- `roundTripAcrossSessions` saves the session, opens the workspace in a new session with `OPENER_PREFERENCES`, and checks that the restore pauses for nothing and reports nothing. `OPENER_PREFERENCES` changes the region, annotation, render, contour, WCS overlay, zoom and matching preferences. So a value that the restore takes from the opener shows as a difference.
- `UNKEPT_STATE` lists what may differ: `hasSessionPreferences`, the file IDs that each session numbers from 0, and `lastFit`, the last automatic fit of the zoom. The zoom itself is compared.
- Cases 4 to 6 also check that the source image keeps its folder after the open, and that each generated image and PV preview has no folder.

## Cases

| Case | Name                     | What it checks                                                                                                                                                                                                                                                                      |
| ---: | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|    1 | Matched images           | `cube.fits` and `matching-cube.fits` matched in XY and Z; magma, square scaling, gamma 1.5 and a custom range on one, an inverted cubehelix on the other; zoom 3, channel 2, a styled rotated rectangle, an ellipse and three contour levels. The state is the same after the open. |
|    2 | Color blend and catalog  | `catalog-image.fits` with `catalog-sky.vot` drawn orange at size 12, and the two `HD163296` cubes blended, with a custom title. The state is the same after the open.                                                                                                               |
|    3 | Moved floating widgets   | A floating spectral profiler with points, width 2 and mean and RMS shown, moved by its title; a floating histogram with mean and RMS; a floating Statistics widget. The state and the stacking are the same after the open.                                                         |
|    4 | Moment images            | `cube.fits` with integrated and maximum moment images made in the moment generator over a rectangle; the maximum image in front, in viridis with a custom range at zoom 2. The images are made again and the state is the same after the open.                                      |
|    5 | PV image                 | `HD163296_13CO_2-1_subimage.fits` with a PV image made over an orange line, width 3, channels 3 to 10, and the PV Generator settings; the PV image in front, in magma at 99%. The state is the same after the open.                                                                 |
|    6 | PV preview               | A PV preview of a line drawn on `HD163296_13CO_2-1_subimage.fits`, in magma at 99%, with the cube in front. The preview and the state are the same after the open.                                                                                                                  |
|    7 | Open over a used session | Opens the workspace of case 1 in a new session, then again over that session after another image, a floating widget and the About dialog are opened and the cursor, toolbar, animator, WCS overlay and multi-panel settings are changed. The two states are the same.               |
|    8 | Comparison control       | After the open, change the boxcar size of the spectral profiler's smoothing store. The comparison reports that one value, so it reads stores inside widgets.                                                                                                                        |
