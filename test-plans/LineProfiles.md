# LineProfiles test plan

**Source:** [`tests/LineProfiles.spec.ts`](../tests/LineProfiles.spec.ts) · **Cases:** 3 (1 expected failure)

Spatial profiles of line and polyline regions, and the spatial profiler's Computation → Width control.

## Setup and checks

- Load `cube.fits`. In channel 0, pixel (x, y) = 1 + y/16, except column x = 2, which is −2 × (1 + y/16). Row 8 therefore reads 1.5 everywhere except −3 at x = 2.
- Region 1 is a horizontal line from (0, 8) to (6, 8). Region 2 is a polyline (3, 2) → (3, 10) → (10, 10).
- Profiles are read from `app.spatialProfiles`, keyed `<fileId>-<regionId>`, and compared exactly with values computed from the formula. The plot is compared with a PNG baseline.

## Cases

| Test                                                                             | Action                                                                                                               | Expected result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Line and polyline regions plot their sampled pixels and expose the width control | Select each region in the widget; set Width to 1 in the Computation tab; enter 0 and 21; check per-region width.     | The line profile at width 1 is row 8. CARTA orders line samples from the end point back to the start (x = 6 … 0). The polyline samples column 3 (y = 2 … 10) and then row 10 (x = 4 … 10). Widths outside 1–20 are rejected. Width is stored per region, and new line regions start at 3. Line and polyline plots match their PNGs.                                                                                                                                                                                                                                      |
| Line width averages pixels across the line (expected failure)                    | Set Width to 3 on the horizontal line.                                                                               | Averaging rows 7–9 should keep row 8, including −3 at x = 2. CARTA returns `[1.5, 1.5, 1.5, 0, 0, 0, 1.5]`, averaging along the line instead. `LineBoxRegions::GetFixedPixelRegions` (`LineBoxRegions.cc:118`) creates each sample box with size `(line_width, height)` rotated by the line's angle, so the width lies along the line. The fixed-angular path (`LineBoxRegions.cc:486`) adds 90° and is not affected. PV generation uses the same helper through `RegionHandler::GetLineProfiles`, so PV average width is probably affected as well (not verified here). |
| Mean/RMS of a smoothed line profile covers the zoomed samples only               | Draw a line along column 5 from y = 0 to 8 with width 1. Smooth it with Boxcar 3, show Mean/RMS and zoom to y = 2–4. | The mean is 1 + 3/16 and the RMS is √(2/3)/16, without the samples outside the zoom ([#3318](https://github.com/CARTAvis/carta-frontend/issues/3318)).                                                                                                                                                                                                                                                                                                                                                                                                                   |

## Run

```sh
npm test -- --project=test-group5 tests/LineProfiles.spec.ts
```

## Open question

Line profiles run from end to start, while polyline profiles run from start to end. The passing case records the current order; confirm whether this is intended.
