# CursorInfo test plan

**Source:** [`tests/CursorInfo.spec.ts`](../tests/CursorInfo.spec.ts) · **Cases:** 4

Cursor values and coordinates across viewer, widget and profilers.

## Setup and checks

- Run each Playwright case in a fresh page against the configured CARTA server. Use the existing fixture and helper calls named by the source test.
- Check the requested widget/dialog state, data or store values, and the effect in the image viewer and applicable profiler. Treat a visible canvas alone as insufficient for a numerical result.
- For viewer or profile changes, compare a stable PNG with a reviewed baseline; inspect overlay text and numeric readouts as well.
- For rejected input or a failed operation, verify no unwanted image is created and the user can recover. Exercise every button relevant to the scenario.
- Referenced FITS fixtures: `cube.fits`, `conv-galactic.fits`, `conv-icrs.fits`, `dates-64bit.fits`.
- Current source contains named PNG baseline checks; the table below describes intended outcomes and does not claim any test has passed.

## Cases

| Test (source line)                                                                  | Action                                                                                                                                | Expected result                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [reports cursor state in the viewer and profilers](../tests/CursorInfo.spec.ts#L42) | Open Cursor Info before loading; load cube.fits and move to valid and blank pixels while opening spatial/spectral profilers.          | Empty state appears first; viewer, widget, and profiler agree on value/units/coordinates; blank pixel reports NaN; compare three PNGs.                                                                                          |
| Shows two images in two panels in the systems of their files                        | Open `conv-galactic.fits` and `conv-icrs.fits` in two panels, choose FK5, and then Auto again.                                        | In Auto, the axes of the first image have galactic titles and degrees, and those of the second one ICRS titles and hours. With FK5, both have FK5 titles.                                                                       |
| Shows the cursor in the new coordinate system without a cursor move                 | Put the cursor on a pixel of `conv-galactic.fits` and change the coordinate system to ICRS.                                           | The bar and the widget show the position in ICRS, with the same text as after a move away and back.                                                                                                                             |
| Shows the digits of 64-bit pixels in the viewer, the profilers and the statistics   | Put the cursor on two neighbouring pixels of `dates-64bit.fits`, which are 0.001 d apart, and open the statistics of the whole image. | The bar, the widget and the profilers show 5.9000636e+4 and 5.9000637e+4. The profiles have the exact pixels of the file, and their mean and RMS. In the statistics, the mean, the minimum and the maximum are right to 1e-6 d. |

## Run

```sh
npm test -- --project=test-group1 tests/CursorInfo.spec.ts
```
