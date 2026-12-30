# Channel Map test plan

**Source:** [`tests/ChannelMap.spec.ts`](../tests/ChannelMap.spec.ts) · **Cases:** 7

Channel-map empty state, navigation and bounds, rendered panels and labels, spectral-profile synchronization, and image selection.

## Setup and checks

- Run each Playwright case in a fresh page against the configured CARTA server. Use the deterministic 5-channel `cube.fits` and one-channel `single.fits` fixtures.
- Check widget and image-viewer state as well as rendered labels, raster RGB values, and profile data. Compare viewer and profiler PNGs with reviewed baselines.
- After each navigation or grid-resize step, wait for the selected and requested frame channels to agree on a visible channel and for its rendering histogram to match. Panel labels can update before the debounced channel selection and backend histogram. The final single-panel grid must settle on channel 0 before taking the navigation PNG.
- Before switching the displayed image, wait until every shown channel's tiles are cached and none is still requested. A tile that arrives after the switch is dropped and not requested again (see the expected-failure case).
- Exercise the four navigation buttons, slider, numeric inputs and steppers, label and unit switches, font and color controls, image selector, and viewer mode button. Check rejected start-channel input and recovery.
- The table describes intended outcomes; it does not claim the full suite has passed.

## Cases

| Test                                                                                                        | Action                                                                                                                                                                         | Expected result                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Returning to the first page cancels a pending channel change](../tests/ChannelMap.spec.ts)                 | Page forward and immediately back on cube.fits before the channel change takes effect.                                                                                         | Channels 0 through 3 remain visible and channel 0 stays selected after the debounce delay.                                                                                                                                                                         |
| [shows an empty state without an image](../tests/ChannelMap.spec.ts)                                        | Open Channel Map Control with no file loaded.                                                                                                                                  | Widget header and “No file loaded” state appear.                                                                                                                                                                                                                   |
| [navigates channels and pages, resizes the grid, and rejects invalid input](../tests/ChannelMap.spec.ts)    | Load `cube.fits`, change row/column counts, use all four navigation buttons and the start slider, then enter an out-of-range channel.                                          | Panel labels follow the visible channels and grid; navigation stops at cube bounds; invalid input does not alter store state; navigation PNG matches.                                                                                                              |
| [renders label styling and keeps the selected channel in the spectral profile](../tests/ChannelMap.spec.ts) | Toggle channel/frequency/velocity labels and units, change font and color, select a panel, and open a point-region spectral profile. Disable map mode using the viewer button. | Label text/style and active red border match; raster RGB samples and viewer PNG match; selecting panel 3 selects channel 3; profile values equal `[1.5, 3, 6, 12, 24]` and profile PNG matches; disabling removes map labels and restores the single-image viewer. |
| [switches the displayed image and handles a single-channel cube](../tests/ChannelMap.spec.ts)               | Load `single.fits` alongside the cube, select each image, and try an invalid start channel on the single-channel image.                                                        | Selection updates the viewer; single-channel map has no multi-panel labels and its slider is disabled; invalid input leaves channel 0 unchanged; returning to `cube.fits` restores four panels and the raster PNG.                                                 |
| [requests the tiles again when the image is switched back before they arrive](../tests/ChannelMap.spec.ts)  | Hold the raster tile messages of `cube.fits` (routeWebSocket), switch the map to `single.fits`, release them, then switch back.                                                | Expected failure (CARTA defect, `TileService.ts:598`): the dropped tiles stay pending and are never requested again, so channels 1-3 stay blank. When fixed, all four panels render and the raster PNG matches.                                                    |

## Run

```sh
npm test -- --project=test-group5 tests/ChannelMap.spec.ts
```

## Unit-test boundary

Frontend `src/stores/ChannelMapStore/ChannelMapStore.test.ts` owns start-channel bounds and channel-array arithmetic. The invalid-input E2E case checks the visible labels remain unchanged and navigation recovers, without repeating the internal `startChannel` assertion. Keep every navigation button, slider, rendered grid and viewer/profile check.

## Velocity-axis labels

Show channel, frequency and velocity together on two panels of `conv-intensity-ms.fits`, then advance a page. Check channels 0–3 against v = 1000 + 100i km/s and f = 102(1 − v/299792.458) GHz at four decimal places.

## Reopening a shorter cube

Start with the empty control. Load `cube.fits`, turn on channel labels and advance to the last page (channel 4). Close the cube and verify the empty state and absence of labels. Open the four-channel `faint.fits`. Require start 0, labels 0–3, current channel in range, complete cached tiles and four gray panel centers with increasing brightness at a fixed 0–12 µK clip.
