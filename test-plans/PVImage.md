# PVImage test plan

**Source:** [`tests/PVImage.spec.ts`](../tests/PVImage.spec.ts) · **Cases:** 26

PV generator validation, output, preview and cancellation.

## Setup and checks

- Run each Playwright case in a fresh page against the configured CARTA server. Use the existing fixture and helper calls named by the source test.
- Check the requested widget/dialog state, data or store values, and the effect in the image viewer and applicable profiler. Treat a visible canvas alone as insufficient for a numerical result.
- For viewer or profile changes, compare a stable PNG with a reviewed baseline; inspect overlay text and numeric readouts as well.
- For rejected input or a failed operation, verify no unwanted image is created and the user can recover. Exercise every button relevant to the scenario.
- Referenced FITS fixtures: `Gaussian_array_wide.fits`, `HD163296_13CO_2-1_subimage.fits`, `M17_SWex.fits`.
- The line geometry, generated PV image, rest-frame viewer, and interactive previews compare PNG pixels against named baselines. The table below describes intended outcomes and does not claim any test has passed.

## Cases

| Test                                                         | Action                                                                             | Expected result                                                                                                                                 |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Test                                                         | Action                                                                             | Expected result                                                                                                                                 |
| ---                                                          | ---                                                                                | ---                                                                                                                                             |
| Initial state filters unsupported regions                    | Open the generator without a cut; add rectangle and point regions.                 | Both actions stay disabled and the cut list excludes these regions.                                                                             |
| Invalid line geometry disables generation and preview        | Move a line outside the image, collapse it to one pixel, then restore it.          | Both actions work only for a valid line; the restored viewer matches its PNG baseline.                                                          |
| Polyline supports generation but not preview                 | Select a polyline cut.                                                             | Generate enables and Preview stays disabled.                                                                                                    |
| Animation playback disables generation and preview           | Start and stop playback with a valid cut.                                          | Both actions disable during playback and re-enable afterward.                                                                                   |
| Spectral coordinate changes range units                      | Cycle frequency, velocity, wavelength and channel.                                 | The displayed range unit follows the selected coordinate.                                                                                       |
| Invalid spectral range disables generation                   | Set equal endpoints, then a valid subset.                                          | Both actions disable for the invalid range, no PV frame appears, and both recover.                                                              |
| Switching data sources restores the selected cut             | Append another image and switch data sources.                                      | An image without a cut disables generation; returning to the original restores it.                                                              |
| Generate PV images with multiple spectral coordinates        | Generate with defaults, then in MHz.                                               | A PV frame appears, the range shows MHz, and the viewer matches its PNG baseline.                                                               |
| Generate a PV image with custom average width                | Set average width to five and generate.                                            | A PV frame opens.                                                                                                                               |
| Generate a PV image from a spectral subset                   | Generate channels 10 through 30.                                                   | The result has 21 spectral samples.                                                                                                             |
| Transpose PV image axes                                      | Put spectral on X and spatial on Y.                                                | The result is 110 pixels wide and 3 pixels high for the fixture cut.                                                                            |
| Keep or replace previous PV images                           | Generate with Keep off, on, then off.                                              | The frame count follows the switch state.                                                                                                       |
| Generate a PV image from a polyline                          | Generate from a three-vertex polyline.                                             | The output frame is marked PV and appears in the viewer.                                                                                        |
| Cancel and retry PV generation                               | Cancel a request, then generate again.                                             | Progress closes and the retry creates a usable PV frame.                                                                                        |
| Rest-frame conversion validates input and updates the viewer | Reject an invalid redshift, then apply redshift and optical velocity.              | Effective correction updates and the viewer matches its PNG baseline.                                                                           |
| Rest-frame velocity conventions, error reset and toggle off  | Try radio/optical/relativistic 1000 km/s, invalid inputs, mode switch, toggle off. | Effective z matches each convention, errors clear on mode change, invalid input falls back to z = 0, toggle off hides controls and z = 0.       |
| Contour source follows a PV preview when relocked            | Unlock and relock Contours with the preview active, then select the cube.          | The dropdown shows the preview on relock. Switching back activates the cube and removes the preview option.                                     |
| Start, move, close and reopen a PV preview                   | Start preview, move its line, then close and reopen it.                            | Line coordinates change, the preview profile updates, and the widget reopens; mask the pointer-dependent cursor readout in the moved-state PNG. |
| Restarted preview applies width and axes order               | Close preview, change average width and axes order, then restart.                  | Selected values persist and the reversed preview matches its PNG baseline.                                                                      |
| Rebin controls retain preview eligibility                    | Set the supported size limit and increment XY and Z rebin.                         | Both values become 2 and preview stays enabled.                                                                                                 |
| Generate a preview within a rectangle region                 | Select a line cut and rectangle preview region.                                    | Preview remains eligible and renders.                                                                                                           |
| Generate a full PV image while preview remains open          | Generate a full image with preview active.                                         | A full PV frame appears and preview remains open.                                                                                               |
| PV preview renders all slices without repeating adjacent pixels | Open un-downsampled PV previews of `HD163296_13CO_2-1_subimage.fits` (110 channels) and `M17_SWex.fits` (25 channels, default `115x25` and transposed `25x115`), apply linear grayscale, and compare every finite rendered canvas pixel with `previewPVRasterData`. | Every pixel matches the expected grayscale value (within 8-bit quantization tolerance), and no row or column whose underlying data differs from its neighbor renders identically to it. |

## Run

```sh
npm test -- --project=test-group3 tests/PVImage.spec.ts
```

## Coverage additions

Reuse gaussian-emission-line.fits: compare widths 1/5 against the independent peak and five-pixel Gaussian average. Retain and activate each product before sampling; each has 31 channels. Simulate oversized frontend metadata without a large file, reject preview, restore eligibility with XY=3/Z=2, restore actual dimensions and generate a complete finite 64-channel preview. Rectangle preview must use Region 2 and contain complete 128-channel data with a finite center. Inject one backend rejection/disconnect, verify no added output and retry/reconnect; assert five spectral samples and a 1.5 K center pixel. Attach PNGs.

## PR #2853: preview axis zoom

For both axes orders, start a preview and verify the spectral axis is selected. Use the selected-axis zoom-in button, switch the axis selector, and zoom out on the other axis. Move the source line and wait for an actual raster change. Both zoom values and the chosen axis must survive the streamed preview update. Compare the stretched preview PNG with the volatile cursor readout masked, then clip the raster range and assert opaque white RGB at its center.
