# CARTA end-to-end testing rules

This suite checks the functional behavior of CARTA widgets and dialogs. Keep fixtures lightweight and deterministic. Measure performance separately.

## Choose the test

- Follow [BUG_TESTING.md](BUG_TESTING.md) for new features and bug fixes. Use its [widget checklist](BUG_TESTING.md#choose-checks-by-widget) for the changed widget and any other widgets that consume its data.
- Review the [test plans](test-plans/README.md), collected tests (`npm test -- --list`), relevant specs and helpers. Check existing assertions, expected failures and skips. Extend a related test when it already reaches the trigger. Add a separate case when the setup or sequence differs.
- Avoid duplicating unit tests. Exercise the user action and its effect on the viewer, profiles or other affected output.

## Verify the behavior

- Compute expected scientific values independently of CARTA using fixture formulas or external references. Document units and justify numeric tolerances.
- Cover every button, input and menu item in the affected feature, including disabled states. Test boundaries, invalid input and recovery. Check that visible controls agree with the accepted values and store state.
- Verify state and rendered output together. Check RGB values for rendered components and capture PNG snapshots for viewer and profiler changes.
- Wait for the data each assertion depends on. Labels and progress indicators can update early. Use or extend the wait helpers in [utilities.ts](utilities.ts), then use `expectSettledScreenshot` for viewer screenshots.
- Check interactions with related widgets. When switching files, regions, channels or Stokes, use distinguishable values to verify that each widget displays its own result.
- For asynchronous work, control response order and test cancellation where supported. Verify that late replies cannot overwrite newer results and that the next operation succeeds.
- For exports, inspect the file contents and verify the viewer still works. For saved state, restore in a fresh session, check the rendered result and verify a subsequent edit and save.

## Prove and record the result

- Run each new regression test without an expected-failure marker and with `--retries=0`. Confirm it fails on the baseline at the intended assertion and passes twice consecutively on the fix.
- Reserve `test.fail()` for confirmed, unresolved defects. Document the cause and removal condition. Keep working controls in normal tests and remove the marker when the fix lands.
- Register new specs in [scripts/test-projects.mjs](scripts/test-projects.mjs). Update the affected [test plans](test-plans/README.md) and their index when adding or changing tests.
- Before pushing, run `npm run check-flaky`. New and changed tests must pass three times in a row without retries. Review new and changed PNG baselines by eye.
