# Testing new features and bugs with carta-e2e-lite

This guide turns a feature or a bug report into a Playwright test that proves the behavior and stays in the suite. It builds on the rules in [AGENTS.md](AGENTS.md) and the shared execution plan in [test-plans/README.md](test-plans/README.md). The examples come from the five CARTA defects this suite found while closing the carta_robot_test gaps.

## The core rule

A test is only as good as its expected value. Work the expected value out **independently of CARTA**, then let CARTA prove it matches. If the expected value comes from CARTA's own output (for example, an exported region file or a previous run's numbers), a bug in CARTA can't make the test fail.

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

### 4. Check both state and rendering

- **State:** read the store through `window.app` with `page.evaluate`: `app.spatialProfiles[`${fileId}-${regionId}`]`, `app.regionHistograms`, `frame.regionSet.regions`, `frame.fittingResultRegionParams`, `getFrames(page)`.
- **Rendering:** check RGB values with `renderedPixelRgb` or `renderedRgb`, and compare viewer or profiler PNGs with `toHaveScreenshot`.
- **UI:** drive the visible control the user would use, check enabled or disabled states, and include the failure path: invalid input, "No results", errors, cancel, retry.

State and rendering can disagree, so a bug test checks both.

### 5. Reach timing and backend failures with fault injection

Use `page.routeWebSocket` to hold, drop or forge messages when a bug depends on timing. Each message has an 8-byte header: event type (uint16 LE), ICD version and request ID. The image-fitting cancel bug only happens before the first `FITTING_PROGRESS` (83). The test holds that message back and checks that `STOP_FITTING` (84) is sent. A companion test sends one progress message first and passes, which proves only the uninitialized state is broken.

### 6. Make sure the test fails for the right reason

A failure can be a bug in the test. Before blaming CARTA:

- Check units and conventions. The fitting result stores **semi-axes**, so FWHM comparisons have to double them.
- Check frame and precision effects, such as FK5 vs ICRS bias or float rounding.
- Read the CARTA source until you find the line that causes the behavior, and record it as `file:line`. A defect without a root cause is only a suspicion.
- Run once with `--retries=0` so a retry can't hide a real failure:

```bash
npx playwright test tests/LineProfiles.spec.ts --project=test-group5 --retries=0
```

### 7. Record a confirmed defect as an expected failure

- Mark the test with `test.fail()` and a comment that names the source line and says when to remove the marker:

```ts
test('Line width averages pixels across the line', async ({ page }) => {
    // CARTA defect: LineBoxRegions.cc:118 puts the width along the line.
    // Remove test.fail when the width is applied across the line.
    test.fail();
    ...
});
```

- Remove the marker once, run the test, and confirm it fails with the expected values. Then put the marker back.
- Keep the passing parts of the same scenario in a separate, normal test. In data-driven specs, list the defect in a table such as `knownDefects` in `RegionFiles.spec.ts`, so the shared test skips only the defective region and keeps checking the rest.
- When CARTA is fixed, the test "unexpectedly passes" and Playwright reports it. Remove the marker and the `knownDefects` entry.

### 8. Document it

- Add or update the row in `test-plans/<Spec>.md`: action, expected result, and for an expected failure the actual result and root cause. Update the case count and index in `test-plans/README.md`.
- Add the defect to the defect report with reproduction steps, expected vs actual, root cause, suggested fix and test name.
- Write an observation you couldn't settle, such as the end→start order of line profiles, as an open question. Don't file it as a defect.

### 9. Register and run

- Add a new spec to the right group in `scripts/test-projects.mjs`.
- Run the spec, then its group, then the whole suite before you open a PR:

```bash
npm test -- --project=test-group3 tests/RegionFiles.spec.ts
```

```bash
npm test
```

- Check flakiness with `npm run check-flaky`. It runs every spec changed on the branch three times with no retries (`-- --repeat 5` for more).
- Review every new or changed PNG baseline by eye. Baselines are per platform (`*-darwin.png`).

## Checklist for a new feature

- [ ] Fixture is generated, deterministic and as small as possible
- [ ] Expected values come from formulas or independent references, not from CARTA
- [ ] Every new button, input and menu item is used; disabled states are checked
- [ ] Invalid input, cancel and error paths are tested
- [ ] Store state, rendered pixels and PNG baselines are all checked
- [ ] Interaction with related widgets is checked (Image List, Region List, profilers)
- [ ] Behavior already covered by frontend or backend unit tests is not duplicated
- [ ] Spec is registered in a group, and the test plan and README are updated
- [ ] The spec passes with `--retries=0` and `--repeat-each`

## Checklist for a bug

- [ ] Reproduced with a minimal, asymmetric fixture
- [ ] A working variant is identified and asserted
- [ ] Root cause is found in source and recorded as `file:line`
- [ ] The failure is confirmed with the marker removed and `--retries=0`
- [ ] Test is marked `test.fail()` with a removal note; passing parts stay in normal tests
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
