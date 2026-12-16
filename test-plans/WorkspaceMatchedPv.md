# Workspace matched PV test plan

**Source:** [`tests/WorkspaceMatchedPv.spec.ts`](../tests/WorkspaceMatchedPv.spec.ts) · **Cases:** 1 · **Project:** `test-group2`

A PV image of a cube that is spatially matched to an image with other pixel sizes, along a cut drawn on the spatial reference (W8, review M1 of #3074). The workspace is saved to the worker's real backend.

## Setup and checks

- [`create-pv-matched.mjs`](../test_data/create-pv-matched.mjs) writes `pv-matched-reference.fits` (400×400 pixels of 0.001 deg) and `pv-matched-cube.fits` (100×100×4 pixels of 0.0005 deg). Both have the same tangent point, so pixel p of the cube is pixel 300 + p / 2 of the reference. A cube pixel has the value 100 × channel + x.
- The cube is finer than the reference. The backend averages the cube over boxes of one reference pixel along the cut, and a box of a coarser cube holds no pixel center, so its PV image would be NaN.
- The cube is matched with `app.setSpatialReference` and `app.setSpatialMatchingEnabled`, the cut is added with `regionSet.addRegionAsync` on the reference, and the PV image is requested with `app.requestPV`.

## Cases

| Case | Name | What it checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---: | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|    1 | W8   | The cut goes from x 305 to 345 at y 325 of the reference: beyond the 100 pixels of the cube in reference pixels, and from x 10 to 90 at y 50 of the cube. The PV request is accepted (it is refused with "The line does not cross the image" before the fix). The value at offset 5, channel 2, is a cube column of channel 2. The saved workspace has one PV request of the cube. After the restore the restore report is empty, the matching is as before, and the value is the same. |
