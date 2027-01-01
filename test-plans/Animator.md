# Animator test plan

**Source:** [`tests/Animator.spec.ts`](../tests/Animator.spec.ts) · **Cases:** 7

Use the HD163296 cube, the IQUV cube, three dated J0423-0120 images, and the small cube/matching-cube pair with a fresh CARTA page for each case. Compare reviewed PNGs for the image viewer and applicable profiles; the pixel comparisons cover their RGB output. Wait for rendered image pixels to change before capturing a new polarization plane.

| Case                    | Actions                                                                                                                                      | Checks                                                                                                                                                                                                                                                                                                                              |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Channel change          | Select a point region at the viewer canvas center for both spatial profilers; jump from first to last channel and back.                      | Animator channel, viewer frequency, and spectral profile change together; both spatial profilers show data; viewer and plot PNGs match their baselines.                                                                                                                                                                             |
| Image and Stokes change | Switch from the HD163296 cube to the IQUV cube; select Q, U, V, Ptotal, Plinear, and Pangle.                                                 | Animator filename and polarization slider, viewer polarization readout, changed raster pixels, and a PNG for each rendered plane.                                                                                                                                                                                                   |
| Playback controls       | Exercise next, previous, first, last, frame rate increment and decrement, forward playback, step size, backwards, bouncing, and blink.       | Channel advances in the expected direction or step and playback stops; viewer frequency remains visible. An out-of-range frame rate is rejected without changing the animator store.                                                                                                                                                |
| Time series data        | Load the 2015, 2020, and 2024 J0423-0120 FITS images as a time series; step through them and return to the first image.                      | Active date and title follow the animator index. Pixel (150, 150) matches the FITS values 0.9235039, 1.8255513, and 3.5052781 Jy/beam. Viewer and X profile PNGs match their baselines within 2% pixel tolerance.                                                                                                                   |
| Spectral matching       | Load the small cube pair; navigate the reference cube before and after enabling spectral matching, then disable matching and navigate again. | Without matching the target stays on channel 0; with matching, reference channels 4, 3, and 4 map to target channels 2, 1, and 2. The target viewer reports 11 K, its spectral profile contains 2.75, 5.5, 11, 22, and 44 K, and both rendered PNGs match their RGB baselines. After disabling matching, target stays on channel 2. |

## Run

```sh
npm test -- --project=test-group1 tests/Animator.spec.ts
```

## Coverage additions

Merged dated selection/order/spatial matching into Animator. Reject single selection; select dates out of order; exercise first/next/last. Normalize spatial reference before reusing viewer/profile PNGs and verify exact epoch pixels.

## Regression checks

| Case                     | Action                  | Expected result                                                                                                                |
| ------------------------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Step buttons in playback | Play a cube, then stop. | First, Prev, Next and Last are disabled only during playback ([#3271](https://github.com/CARTAvis/carta-frontend/issues/3271)) |

## Close during playback

Hold a raster tile after starting playback of `cube.fits`. Close the playing cube, release the tile and open `matching-cube.fits`. Require one frame, stopped playback, channel zero and 3 K at (8, 8). Under linear gray clipping at 0–3 K the reference pixels must be white and black.

## Playback step controls

Check First, Previous, Next and Last before, during and after playback. All four must be disabled while channels advance. After Stop, use First, Next, Last and Previous on the 110-channel cube and verify the active channel and slider show 0, 1, 109 and 108.
