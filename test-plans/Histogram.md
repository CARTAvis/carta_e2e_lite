# Histogram test plan

**Source:** [`tests/Histogram.spec.ts`](../tests/Histogram.spec.ts) · **Cases:** 8

Channel-dependent histogram and pixel-bound validation.

## Setup and checks

- Run each Playwright case in a fresh page against the configured CARTA server. Use the existing fixture and helper calls named by the source test.
- Check the requested widget/dialog state, data or store values, and the effect in the image viewer and applicable profiler. Treat a visible canvas alone as insufficient for a numerical result.
- For viewer or profile changes, compare a stable PNG with a reviewed baseline; inspect overlay text and numeric readouts as well.
- For rejected input or a failed operation, verify no unwanted image is created and the user can recover. Exercise every button relevant to the scenario.
- Referenced FITS fixtures: `cube.fits`.
- Named histogram PNG baselines cover visible/hidden mean/RMS markers and zero-centered bins; the single-bin selection has a diagnostic PNG artifact, and the table below describes intended outcomes and does not claim any test has passed.

## Cases

| Test (source line)                                                                                   | Action                                                                                                          | Expected result                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [histogram widget follows the image channel](../tests/Histogram.spec.ts#L11)                         | Open histogram on cube.fits, jump from channel 0 to 4, then set invalid and valid fixed pixel bounds and reset. | Bin counts and graph change with channel; viewer/profiler follow; equal bounds disable generation, valid bounds crop counts, reset restores all pixels. |
| [histogram mean/RMS markers render vertically, export, refresh and hide](../tests/Histogram.spec.ts) | Toggle markers, export PNG, zoom away, change channel and hide markers.                                         | Mean and RMS pixels agree between screen/export; zoom excludes them; refreshed markers reappear and disabling removes them.                             |
| [histogram exports zero-centered and single selected bins](../tests/Histogram.spec.ts)               | Set zero-centered bins, export TSV, then select exactly the first bin.                                          | All 16 unique centers export, including zero, with the counts 0 and 239 of the first two bins; selecting one bin exports exactly that one point.        |

## Regression coverage for frontend PR #2976

- Toggle Show mean/RMS through Histogram settings: markers start hidden, then a vertical green dashed mean and translucent RMS band appear. Close settings before snapshots and exports.
- Compare green marker bounds between the on-screen annotation canvas and the downloaded PNG, including the mean line's vertical orientation and RMS width. Zoom outside both markers and confirm neither is present on screen or in export.
- Restore the range, move to channel 4 and wait for its updated histogram mean; markers must reappear with the new data. Reopen settings, confirm the toggle persists, then disable it and require zero green marker pixels.
- Configure 16 bins over pixel bounds −1 to 31 so the first bin is centered at zero. Export TSV and require 16 unique centers, 0 pixels in the first bin and 239 in the second, as in the FITS file. Select exactly the zero-centered bin with plot bounds `(0,0)` and require the TSV to retain that one point.
- Reuse `cube.fits`; retain viewer and exported PNG artifacts and compare three histogram PNG baselines; record the single-bin selection as a diagnostic PNG artifact. Detailed bin arithmetic and invalid metadata remain covered by frontend unit tests.

## Log scale

| Case              | Interaction                                         | Expected result                                                          |
| ----------------- | --------------------------------------------------- | ------------------------------------------------------------------------ |
| Log scale below 1 | Zoom the count axis to 0.05–0.9 and then 0.51–0.59. | The first range shows 0.1 and 0.2. The narrower range shows both bounds. |

## Regression checks

| Case                            | Action                                                                                                                                                        | Expected result and known behavior                                                                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Manual bins after restore       | On `cube.fits`, change 16 automatic bins to 15 manual bins. Save and open in a fresh session. Delay histogram data until widget creation, then open settings. | The saved count is 15 and the slider shows 15 ([#3257](https://github.com/CARTAvis/carta-frontend/issues/3257)).                                                         |
| Two widgets with different bins | Keep 16 automatic bins, set 12 manual bins on a second widget and visit channels 0, 3 and 1 of `cube.fits`.                                                   | Each bin matches the independent distribution for its own widget and channel. Both totals stay at 255 ([#3257](https://github.com/CARTAvis/carta-frontend/issues/3257)). |

## Run

```sh
npm test -- --project=test-group1 tests/Histogram.spec.ts
```

## Coverage additions

Compute all 255 finite pixels independently and compare every histogram bin for channels 0 and 4, including the distinct x=2 spectrum. Attach the final-channel plot PNG.

## Manual bounds after zoom (two cases)

Run on channel 0 of `cube.fits` and on `faint.fits` at one millionth the amplitude. Zoom the X axis to 1–1.25 K or µK. Turn off Auto pixel bounds. Require the first and last bin centers of the entire 16-bin histogram. Enter −1 and 1.5 in the corresponding units. Verify the accepted bounds, first center, bin width and all 16 counts including the upper edge.
