# AutoScaling test plan

**Source:** [`tests/AutoScaling.spec.ts`](../tests/AutoScaling.spec.ts) · **Cases:** 3

Auto scaling and clip range from the noise and the peak of an image: the preference, the Auto button of the Render Configuration widget, and the Histogram widget beside it.

## Setup and checks

- `auto-scaling-bright.fits` (`test_data/create-auto-scaling.mjs`): 128×128×2 cube with seeded normal noise of 1e-6 Jy/beam. A source at (40, 40) has a peak of 0.1 in channel 0 and 0.2 in channel 1. A source at (90, 90) has a peak of 3e-5 (30 sigma). One bin of the channel histogram holds all the noise, so auto scaling must request finer histograms.
- `auto-scaling-noise.fits`: the same noise without a source.
- A bright image gets asinh, a minimum of about −3 sigma and an alpha that is linear up to about 3 sigma.

## Cases

| Test                                                                  | Action                                                                                                                 | Expected result                                                                                                                                                                                                                |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The preference chooses the scaling and the range of a new image       | Load the bright cube; turn on "Auto scaling and clip range" in Preferences; load the cube again, then the noise image. | Off by default: linear, and the faint source is black. On: asinh with the expected range, the faint source is visible (gray level above 50), Auto is active, PNG baseline. The noise image is linear from about −3 to 5 sigma. |
| The Auto button follows the channel until the user sets the rendering | Click Auto; go to channel 1; hover Log in the scaling menu and close it; click 99%.                                    | The maximum doubles with the channel and the scaling stays asinh. The preview does not end Auto. 99% ends it.                                                                                                                  |
| Auto scaling keeps the histogram of an open Histogram widget          | Open the Histogram widget; click Auto.                                                                                 | The widget keeps its requirement and its data.                                                                                                                                                                                 |

## Run

```sh
npm test -- --project=test-group5 tests/AutoScaling.spec.ts
```
