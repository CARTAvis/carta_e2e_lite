# OverlayTicks test plan

**Source:** [`tests/OverlayTicks.spec.ts`](../tests/OverlayTicks.spec.ts) · **Cases:** 1

Coordinate ticks of the image viewer, drawn on a GPU canvas (CARTAvis/carta-frontend#2337).

## Setup and checks

- Runs in Chromium with GPU rendering, because software rendering does not show the defect. The case is skipped on a machine without a GPU, so check the report for a skip before relying on it.
- Draws red ticks on a gray image, so that every red pixel belongs to a tick.
- Referenced FITS fixture: `cube.fits`.

## Cases

| Test                                                                     | Action                                                                       | Expected result                                                                                                         |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Coordinate ticks stay inside the border on screen and in an exported PNG | Load an image with red ticks; read the overlay; export PNG at 100% and 200%. | Ticks are drawn inside the border; no tick pixel lies more than one pixel outside any side, on screen or in either PNG. |

## Run

```sh
npm test -- --project=test-group2 tests/OverlayTicks.spec.ts
```
