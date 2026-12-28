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

| Test                                                                                                            | Action                                                                                                                                                                                                         | Expected result                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Returning to the first page cancels a pending channel change](../tests/ChannelMap.spec.ts)                     | Page forward and immediately back on cube.fits before the channel change takes effect.                                                                                                                         | Channels 0 through 3 remain visible and channel 0 stays selected after the debounce delay.                                                                                                                                                                         |
| [shows an empty state without an image](../tests/ChannelMap.spec.ts)                                            | Open Channel Map Control with no file loaded.                                                                                                                                                                  | Widget header and “No file loaded” state appear.                                                                                                                                                                                                                   |
| [navigates channels and pages, resizes the grid, and rejects invalid input](../tests/ChannelMap.spec.ts)        | Load `cube.fits`, change row/column counts, use all four navigation buttons and the start slider, then enter an out-of-range channel.                                                                          | Panel labels follow the visible channels and grid; navigation stops at cube bounds; invalid input does not alter store state; navigation PNG matches.                                                                                                              |
| [renders label styling and keeps the selected channel in the spectral profile](../tests/ChannelMap.spec.ts)     | Toggle channel/frequency/velocity labels and units, change font and color, select a panel, and open a point-region spectral profile. Disable map mode using the viewer button.                                 | Label text/style and active red border match; raster RGB samples and viewer PNG match; selecting panel 3 selects channel 3; profile values equal `[1.5, 3, 6, 12, 24]` and profile PNG matches; disabling removes map labels and restores the single-image viewer. |
| [switches the displayed image and handles a single-channel cube](../tests/ChannelMap.spec.ts)                   | Load `single.fits` alongside the cube, select each image, and try an invalid start channel on the single-channel image.                                                                                        | Selection updates the viewer; single-channel map has no multi-panel labels and its slider is disabled; invalid input leaves channel 0 unchanged; returning to `cube.fits` restores four panels and the raster PNG.                                                 |
| [has the tiles of an image that was switched away before they arrived](../tests/ChannelMap.spec.ts)             | Hold the tiles and the frames of `cube.fits`, switch the map to `single.fits`, release them, then switch back.                                                                                                 | The panels of channels 0–3 have their tiles and match the picture of the restored source.                                                                                                                                                                          |
| No panel stays empty after scrolling, zooming, another channel, another Stokes, and closing and opening the map | Open the map of `iquv.fits`, go one channel further, take four quick steps, zoom, change the channel of the image, change the Stokes while its tiles are held, close and open the map, and export the picture. | The gray level in each panel is that of its channel and Stokes. Until the new Stokes is here, the panels are empty. The export ends, and no tile is still expected.                                                                                                |

## Run

```sh
npm test -- --project=test-group5 tests/ChannelMap.spec.ts
```

## Unit-test boundary

Frontend `src/stores/ChannelMapStore/ChannelMapStore.test.ts` owns start-channel bounds and channel-array arithmetic. The invalid-input E2E case checks the visible labels remain unchanged and navigation recovers, without repeating the internal `startChannel` assertion. Keep every navigation button, slider, rendered grid and viewer/profile check.
