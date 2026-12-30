# Testing new features and bugs with carta-e2e-lite

This guide turns a feature or a bug report into a Playwright test that proves the behavior and stays in the suite. It builds on the rules in [AGENTS.md](AGENTS.md) and the shared execution plan in [test-plans/README.md](test-plans/README.md).

## The core rule

A test is only as good as its expected value. Work the expected value out **independently of CARTA**, then let CARTA prove it matches. If the expected value comes from CARTA's own output (for example, an exported region file or a previous run's numbers), a bug in CARTA can't make the test fail.

## Choose the regression before writing code

1. **Name the observable failure.** Give the input, action and expected result with units. Prioritize plausible wrong scientific results, data loss, blank screens and failed recovery. Include a nearby working case.
2. **Find the existing assertions.** Use `npm test -- --list` and the [test plans](test-plans/README.md), then read the spec and its helpers. Search related specs such as `AnalysisWidgets`, `Conversions`, `Matching` and `Workspace*` for the same behavior. Check `test.fail()`, `knownDefects` and conditional skips.
3. **Extend or add.** Extend a test when its fixture and actions already reach the failure and it lacks a decisive assertion. Add an isolated case when the trigger needs a different fixture, request order or recovery path. Leave exhaustive formula variants to unit tests. Cover the path from the visible control to the scientific result here.

For example, [Profilers.spec.ts](tests/Profilers.spec.ts) selects Savitzky–Golay order 4 and captures the plot. To detect order 4 silently using order 2, choose a nine-sample window where independent fits give different center values. Assert both numbers with a justified tolerance. A screenshot alone can preserve a wrong curve.

## Choose checks by widget

Use the rows for the changed widget and any consumers of its data. These are test design examples. Check the current suite before adding a case.

| Widget               | Trigger                                                                                                  | What to verify                                                                                                |
| -------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Animator             | Close a playing cube with a tile in flight, then load another cube                                       | Playback stops, the new frame is sharp and the old tile never appears.                                        |
| Channel Map Control  | Page through a velocity cube and switch frequency to velocity labels                                     | Each panel shows the correct channel, GHz or km/s value and beam.                                             |
| Image List           | Match images with a 2:1 pixel scale, then unmatch or change reference                                    | The angular field width and sky position of an off-center landmark stay fixed.                                |
| Cursor Info          | Freeze before matching, then switch channel without moving the mouse                                     | Each image reports its own value at the projected point. A missing rest frequency gives no invented velocity. |
| Region List          | Delete the last selected region, then create another                                                     | Statistics and Moments use the indicated fallback source and accept the new region.                           |
| Render Configuration | Change clips on all-NaN, constant zero and ordinary planes                                               | The empty state is safe, zero remains valid and the next raster recovers its expected colors.                 |
| Spatial Profiler     | Pin two widgets to the same point with I = 11 and Q = 47. Reverse creation order                         | Both plots retain their own values after moving away and back.                                                |
| Spectral Profiler    | Compare equivalent m/s and km/s headers with varying channel beams                                       | Converted samples, axis units and exported values agree with independent calculations.                        |
| Statistics           | Expand an all-NaN region to include one zero                                                             | Both the table and export distinguish zero finite samples from one sample with mean zero.                     |
| Histogram            | Bind auto and manual bins to one cube, change channel and restore with data delayed                      | Both distributions refresh, finite counts agree and settings open with the saved bin count.                   |
| Stokes Analysis      | Use distinct Q and U traces and a zero in I                                                              | Fractional values stay valid or explicitly unavailable. Parse both TSV series and check channel alignment.    |
| Catalog              | Load adjacent 64-bit IDs above the safe integer limit, sort, filter to zero rows and refilter            | Exact digits, row identity, sky markers and linked plots survive. Use strings or BigInt for expected IDs.     |
| Spectral Line Query  | Replace a delayed query and export the newer markers                                                     | Only the new rows and lines remain. Check frequencies and line styles in the exported plot.                   |
| PV Generator         | Cross the image only on the second polyline segment. Separately cancel the first preview before progress | Check cut samples, cancellation and a successful retry without a stale preview.                               |
| Log                  | Filter by severity and tag, clear, then emit another warning                                             | Check visible rows and retained filter settings.                                                              |

### Viewer, dialogs and shared workflows

- **Image Viewer and overlays.** After 100%, 200% and 400% export, zoom to 1× and draw at a known point. Check pixel scale and region coordinates. For contours, vectors and blends, compare closure, direction or RGB at known landmarks after changing the source.
- **Regions and files.** Edit world coordinates on a rotated image. Compare imported DS9 or CRTF geometry with independent sky positions. After selecting an HDU, open a different file and verify its header and pixels. Reject an empty save name without writing.
- **Moments, PV and fitting.** Move the region or append a file during generation. Check the submitted geometry and plane or explicit cancellation. Verify both frame identities. Calculate masks per channel and fitted angular widths for unequal pixel scales.
- **Preferences, layouts and workspaces.** Save non-default settings, restore in a fresh session, open settings before data arrives and edit again. Check the rendered result and a second save. For storage changes, distinguish browser quota, backend schema and controller request limits. Identify which services were real or simulated.
- **Online queries, scripts and reconnects.** Interrupt a request and retry. Check one result reaches the intended widget, no stale updates overwrite it and the next operation succeeds. Compare scripted data and rendered output with the same UI action where applicable.

## Workflow

### 1. Reproduce with the smallest deterministic fixture

- Write the fixture with a generator in `test_data/create-*.mjs` and call it from `test_data/create.mjs`. Running `node test_data/create.mjs` must reproduce every file byte-for-byte.
- Design pixel values from a formula you can evaluate in the test. For example, `cube.fits` channel 0 is `1 + y/16`, with column 2 multiplied by −2.
- Make the data **asymmetric** in the direction the bug could hide. A symmetric Gaussian sampled through its center can't reveal a line width applied along the wrong axis; one odd column can.
- Keep the data realistic enough that CARTA's real code path runs. With no noise, the fitter reported "did not converge"; ±0.005 LCG noise fixed that without making the test flaky.
- Write numeric FITS cards as numbers, not quoted strings, or the WCS is silently invalid.

### 2. Compute the expected result outside CARTA

| What is checked                    | Independent source                                                             |
| ---------------------------------- | ------------------------------------------------------------------------------ |
| Pixel values, profiles, statistics | The fixture formula, evaluated in the test                                     |
| World coordinates and region files | An independent projection, such as the inverse SIN in `create-regions.mjs`     |
| Sky-system conversions             | Reference values computed once with an external tool and written into the test |
| Rendered colors                    | Arithmetic on the inputs, for example red + green = (255, 255, 0)              |

Choose each tolerance for a stated reason and write that reason in a comment. For example, FK5 and ICRS differ by the frame bias, about 0.004 px, so the region tests use 0.02 px.

### 3. Isolate the trigger with a working variant

Before you call something a CARTA defect, find a closely related input that works and change one thing at a time:

- ds9 box: decimal Dec imported correctly, sexagesimal Dec did not. Other shapes with sexagesimal Dec also worked. That pointed straight at the box parser.
- CRTF box: pixel corners and `centerbox` were right, world corners were wrong. That pointed at the world-length conversion.
- Line width: a vertical line looked fine, a horizontal one did not. That showed which axis the width was applied to.

Assert the working variants too. They show the scope of the bug and catch regressions next to it.

### 4. Check the control, state and rendered result

- Drive the visible control. Try valid zero, a limit and a value just outside it where relevant. After Enter or blur, compare the visible text, accepted store value and submitted request. Correct the input and retry without reloading.
- Use `page.evaluate` with `window.app` or `getFrames(page)` to check the file, region, channel and Stokes that own the result. Give two sources distinguishable values. Switch A → B → A and check any pinned widget stays on its own source.
- Wait for the matching data with helpers in [utilities.ts](utilities.ts), such as `waitForSpectralProfiles`, `waitForChannelHistogram` or `waitForContours`. A label or progress bar can change before data arrives. Check RGB with `renderedPixelRgb` or `renderedRgb`. Use `expectSettledScreenshot` for viewers and compare profiler PNGs after the plot paints.
- For exports, parse the artifact. Check source name, units and sample values or image dimensions and landmarks. After an export failure, verify feedback, viewer state and a successful retry.

### 5. Reach timing and backend failures with fault injection

Use `page.routeWebSocket` to hold, drop or forge messages when a bug depends on timing. Each message has an 8-byte header: event type (uint16 LE), ICD version and request ID. The image-fitting cancel bug only happens before the first `FITTING_PROGRESS` (83). The test holds that message back and checks that `STOP_FITTING` (84) is sent. A companion test sends one progress message first and passes, which proves only the uninitialized state is broken.

For stale results, hold response A, complete B, then release A. Confirm A was delivered before checking that B still owns the result. For cancellation, test before and after the first progress event. Check the stop request, late replies, cleanup and a successful retry. Use a real backend integration test when the race happens inside the backend and delaying a reply cannot reproduce it.

### 6. Make sure the test fails for the right reason

A failure can be a bug in the test. Before blaming CARTA:

- Check units and conventions. The fitting result stores **semi-axes**, so FWHM comparisons have to double them.
- Check frame and precision effects, such as FK5 vs ICRS bias or float rounding.
- Read the CARTA source until you find the line that causes the behavior, and record it as `file:line`. A defect without a root cause is only a suspicion.
- Run the same unmarked test on the baseline and the change with retries disabled. Check the baseline fails at the intended assertion. A setup error, timeout or missing PNG is insufficient. Then confirm two consecutive passes on the fix. Verify the frontend and backend builds used for each run.

For example, select by title so edits to the spec cannot change the selected case. For this example, temporarily remove the existing `test.fail()` in [LineProfiles.spec.ts](tests/LineProfiles.spec.ts) before both runs. Run the first command against the baseline and the second against the fix. Restore the marker if the defect remains unresolved.

```sh
npm test -- --project=test-group5 tests/LineProfiles.spec.ts -g 'Line width averages pixels across the line' --retries=0
npm test -- --project=test-group5 tests/LineProfiles.spec.ts -g 'Line width averages pixels across the line' --retries=0 --repeat-each=2
```

### 7. Reserve expected failures for confirmed, unresolved defects

A regression test submitted with its fix should pass normally. For an unresolved defect, first confirm the failure without a marker. Record the source location and removal condition beside `test.fail()`. Where practical, verify the specific known wrong result before setting the marker so an unrelated setup failure still fails the run. See [WorkspaceGeneratedImages.spec.ts](tests/WorkspaceGeneratedImages.spec.ts).

- Keep the passing parts of the same scenario in a separate, normal test. In data-driven specs, list the defect in a table such as `knownDefects` in `RegionFiles.spec.ts`, so the shared test skips only the defective region and keeps checking the rest.
- When CARTA is fixed, the test "unexpectedly passes" and Playwright reports it. Remove the marker, any assertion of the old wrong value and any corresponding `knownDefects` entry. Keep the assertion of the correct result.

### 8. Document it

- Add or update the row in `test-plans/<Spec>.md`: action, expected result, and for an expected failure the actual result and root cause. Update the case count and index in `test-plans/README.md`.
- Add the defect to the defect report with reproduction steps, expected vs actual, root cause, suggested fix and test name.
- Write an observation you couldn't settle, such as the end→start order of line profiles, as an open question. Don't file it as a defect.

### 9. Register and run

- Add a new spec to the right group in `scripts/test-projects.mjs`.
- Run the spec, then its group, then the whole suite before you open a PR. For example, use these commands for region imports.

```bash
npm test -- --project=test-group3 tests/RegionFiles.spec.ts
npm test -- --project=test-group3
npm test
```

- Check flakiness with `npm run check-flaky`. It runs every spec changed on the branch three times with no retries (`-- --repeat 5` for more).
- Review every new or changed PNG baseline by eye. Baselines are per platform (`*-darwin.png`).

Record the tested revisions, fixture, control, baseline failure, repeat results and untested environments in the PR. The default projects use Chromium. State when a reported issue needs a real GPU, another browser, Electron or a controller and that path was not exercised.

## Checklist for a new feature

- [ ] Fixture is generated, deterministic and as small as possible
- [ ] Expected values come from formulas or independent references, not from CARTA
- [ ] Every new button, input and menu item is used and disabled states are checked
- [ ] Invalid input, cancel and error paths are tested
- [ ] Store state, rendered pixels and PNG baselines are all checked
- [ ] Interaction with related widgets is checked (Image List, Region List, profilers)
- [ ] Behavior already covered by frontend or backend unit tests is not duplicated
- [ ] Spec is registered in a group, and the test plan and README are updated
- [ ] The spec passes with `npm run check-flaky` before push

## Checklist for a bug

- [ ] Reproduced with a minimal, asymmetric fixture
- [ ] A working variant is identified and asserted
- [ ] Root cause is found in source and recorded as `file:line`
- [ ] The baseline failure is confirmed without an expected-failure marker and `--retries=0`
- [ ] Existing assertions and expected failures were checked for overlap
- [ ] The affected consumer and the next valid operation are checked
- [ ] Fixed bugs pass twice on the change without retries and pass `npm run check-flaky` before push
- [ ] Only unresolved defects use `test.fail()` with a removal note. Passing controls stay in normal tests
- [ ] Test plan and defect report are updated

## Pitfalls seen so far

| Symptom                           | Cause                           | Fix                                      |
| --------------------------------- | ------------------------------- | ---------------------------------------- |
| WCS ignored, coordinates nonsense | FITS numbers written as strings | Write numeric cards as numbers           |
| Fit "did not converge"            | Noise-free fixture              | Add small deterministic noise            |
| Values off by 2×                  | Semi-axes compared with FWHM    | Convert units before comparing           |
| Row not found in file list        | Virtualized list scrolled       | Use a short temporary folder             |
| Screenshot differs randomly       | Image-ratio popup still visible | Wait for it to fade                      |
| Wrong Image List row toggled      | Row found by position           | Find rows by name                        |
| Computed Stokes plane not shown   | Index passed instead of enum    | Use `frame.polarizations[index]` (13–17) |
| Keyboard fine move does nothing   | Wrong modifier                  | Use `app.modifierString`                 |
| Other specs break after yours     | Preference left changed         | Restore preferences in `finally`         |
