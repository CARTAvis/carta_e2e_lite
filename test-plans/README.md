# CARTA E2E test plans

This directory maps every currently collected Playwright test to its action and expected result. The collector reports **389 cases in 34 spec files**. The Playwright configuration splits Chromium specs into five projects, `test-group1` through `test-group5`. These are plans derived from the current source, not execution results.

## Shared execution plan

1. Start from a fresh Playwright page with a 1920×1080 viewport and load the fixture used by the test. `goto()` supplies default preferences for the initial server read (including single-panel mode), with Default or the layout supplied by the test, so shared backend preferences cannot choose the startup widget geometry. Later preference writes and reloads still use the real backend. One shared backend serves every spec at `http://localhost:<CARTA_PORT>` (`3102` by default) and reads `test_data`.
2. Drive each dialog or widget through its visible controls. Assert enabled/disabled state, labels, numeric values, generated frames and error/recovery behavior.
3. For changes affecting an image or profile, check both the state and rendered output. Review PNG baselines for viewer, profile or overlay changes; use deterministic values for numerical assertions.
4. At app startup, `goto()` sets `telemetryMode: "none"` and marks telemetry consent as handled before test interactions. Before changing other persisted preferences, call `resetAllPreferences()` and then set only the values needed by the test. Tests that need the shared multi-panel baseline can use `setTestPreferences()`, which resets preferences before applying that baseline. Use the small FITS fixtures in `test_data` or extend `test_data/create.mjs` with bounded, deterministic data. Keep failures explicit, including invalid input and retry paths.
   `fillSnippetInput()` enables Snippets in the current page's preference map before opening its menu, so preference resets in other tests cannot leave the helper dependent on a saved setting.
5. Run a focused project while developing, then all projects. Review screenshot baselines per platform and inspect that project's HTML report for failures.

```sh
npm run setup
npm test -- --list
npm test -- --project=test-group1
npm test -- --project=test-group4
npm test
npm run report
```

`npm test` starts or reuses one CARTA backend, then runs the selected projects sequentially with the worker count from `workers` in `setting.env` (default 6; `--workers` overrides it). It writes a separate HTML report to `playwright-report/<project>/` for each project.

Failed project runs make `npm test` exit with an error. Review the failed project's report for details.

Browser console messages and uncaught page errors are written to each test's `page.log` and attached to its report, instead of being printed in the terminal. Repeated `goto()` calls on the same page keep one logger and append to the same file.

When the runner or Playwright starts CARTA, backend stdout/stderr are redirected to the ignored project-root `backend.log`. Each backend launch replaces that file; reusing an existing server does not redirect its output. Backend startup errors point to the log for diagnostics.

The project reports are merged into `playwright-report/combined/`. Use `npm run report` to open the combined report; focused runs include the selected projects. Direct `npx playwright test` runs all five projects in parallel and produces one combined report.

## Test title style

Use concise Title Case names for `test.describe()` groups. Write individual test titles in sentence case, describe the behavior being checked, and omit trailing punctuation. The E2E context is implicit, so do not add an `E2E` suffix to group names.

## Plans

| Plan                                          | Cases | Focus                                                                                                                                                                                           |
| --------------------------------------------- | ----: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [AnalysisWidgets](./AnalysisWidgets.md)       |     8 | Histogram source selection, Stokes and HDF5 cube histograms, multi-profile smoothing, line-query columns and shift, masked and rest-frame moments (one expected failure).                       |
| [Animator](./Animator.md)                     |     5 | Channel and polarization navigation, spectral matching, playback modes and viewer/profile synchronization.                                                                                      |
| [BackendConnection](./BackendConnection.md)   |     3 | Retry, session restoration, interrupted generation and failed reconnect recovery with viewer/profile RGB and PNG checks.                                                                        |
| [Catalog](./Catalog.md)                       |    16 | Local catalog table, overlay, plot, coordinate and styling behavior.                                                                                                                            |
| [ChannelMap](./ChannelMap.md)                 |     4 | Channel-map empty state, controls, image panels and selection synchronization.                                                                                                                  |
| [ColorBlending](./ColorBlending.md)           |     3 | RGB and multi-color blending through the File Browser, File menu, Render Configuration and Image List, with exact blended RGB.                                                                  |
| [Contours](./Contours.md)                     |     8 | Generators, scaling, Apply/Clear recovery, styling, spatial and spectral matching together, histogram and smoothing.                                                                            |
| [Conversions](./Conversions.md)               |    24 | Cursor and region-dialog conversion from FK5/ICRS/FK4/Galactic images, native spectral axes, CTYPE suffixes, reference and rest frames, per-plane beams, time labels (three expected failures). |
| [CursorInfo](./CursorInfo.md)                 |     1 | Cursor values and coordinates across viewer, widget and profilers.                                                                                                                              |
| [ExportImage](./ExportImage.md)               |     9 | PNG, SVG and PDF image export, export backgrounds and the vector format preference.                                                                                                             |
| [ExportVector](./ExportVector.md)             |    29 | SVG and PDF exports compared pixel by pixel with the PNG export, and their layers, fonts and color profile.                                                                                     |
| [FileBrowser](./FileBrowser.md)               |     6 | Filter modes, path editing, header search and export, HDU selection, multi-file selection and image arithmetic.                                                                                 |
| [FileFormats](./FileFormats.md)               |    18 | Compressed FITS, CASA complex/integer/PV/UV images, MIRIAD, header value parsing, Stokes and swapped file info, moments from a CASA cube (four expected failures).                              |
| [Histogram](./Histogram.md)                   |     3 | Channel-dependent histogram and pixel-bound validation.                                                                                                                                         |
| [ImageFitting](./ImageFitting.md)             |     7 | Fit validation, model/residual images, fitting sources, locks, solver, Clear, fitted ellipses and cancellation (two expected failures).                                                         |
| [ImageLayer](./ImageLayer.md)                 |     6 | Layer matching, WCS alignment and reordering.                                                                                                                                                   |
| [ImageViewer](./ImageViewer.md)               |    29 | Viewer controls, settings, layouts, invalid-input recovery, RGB and matched profiles.                                                                                                           |
| [Layout](./Layout.md)                         |     7 | Preset layouts, docking, floating window order, dynamic layout mappings and context-aware menus.                                                                                                |
| [LineProfiles](./LineProfiles.md)             |     2 | Line and polyline spatial profiles and the Computation width control (one expected failure).                                                                                                    |
| [LoadingFiles](./LoadingFiles.md)             |    15 | Fixture size, open/append, invalid-file recovery, and FITS/HDF5/CASA metadata and rendering.                                                                                                    |
| [Matching](./Matching.md)                     |    13 | Wide-field AIT/CAR matching, catalogs and vectors on matched images, POLI/POLA vectors, shared regions, cursor info, moments and PV from matched cubes (one expected failure).                  |
| [MomentMap](./MomentMap.md)                   |    41 | Moment generator data, controls, lifecycle and failure recovery.                                                                                                                                |
| [OnlineDataQuery](./OnlineDataQuery.md)       |     4 | SIMBAD/VizieR catalog and HiPS image queries, failure/retry, rendered RGB and profile checks.                                                                                                   |
| [Preferences](./Preferences.md)               |    18 | All preference tabs, resets, reloads, inherited defaults, RGB/PNG checks, validation, and save failure recovery.                                                                                |
| [Profilers](./Profilers.md)                   |    27 | Spatial and spectral profiles, formatting, smoothing, matching and viewer connection.                                                                                                           |
| [PVImage](./PVImage.md)                       |    25 | PV generator validation, output, preview and cancellation.                                                                                                                                      |
| [RegionFiles](./RegionFiles.md)               |     9 | CASA-viewer, hand-written and ds9 region dialects, region-dialog sky systems, keyboard point editing (two expected failures).                                                                   |
| [Regions](./Regions.md)                       |     9 | All regions and annotations, group styling, CRTF/DS9 files, matching, Region List and profiler interactions.                                                                                    |
| [RegionsAndCatalogs](./RegionsAndCatalogs.md) |     7 | Exported CRTF/ds9 file text in world and pixel coordinates, multi-region editing, FITS catalogs, catalog columns and marker sizes, TXT exports.                                                 |
| [Snippets](./Snippets.md)                     |     6 | Code Snippets workflows that create or modify image products.                                                                                                                                   |
| [Statistics](./Statistics.md)                 |     4 | Statistics for regions across images and Stokes planes, computed polarization components and recomputation.                                                                                     |
| [Stokes](./Stokes.md)                         |    13 | Stokes cube assembly and analysis widget controls.                                                                                                                                              |
| [VectorOverlay](./VectorOverlay.md)           |     2 | Vector configuration, rendering, invalid sources and clearing.                                                                                                                                  |
| [ViewerWorkspace](./ViewerWorkspace.md)       |     8 | Offset grids, popout viewer, channel-map beams, workspace restore with regions/HDU/matching/contours and with blending.                                                                         |

## Coverage notes

- The 385-case count is collection output, not a passing-test count. Chromium is the only enabled browser in `playwright.config.mjs`.
- Coverage targets selected functional workflows and recovery paths described in the linked plans. It does not establish exhaustive coverage of every CARTA widget or dialog control, and it does not measure performance.
- Visual checks are targeted: selected viewer and profiler outputs use reviewed PNG snapshots or direct pixel/RGB assertions. Other cases rely on UI state or data assertions, so a snapshot does not imply that every visible property is compared.
- Three Moment Map cases are annotated with `test.fail()` to track known defects: generation with no selected moments, the rest-frequency reset control remaining enabled, and a missing warning for malformed generated-image acknowledgments. Check the Playwright report to see how those cases behave in a given run.
- Five new cases are executed expected failures that track defects found while closing coverage gaps against `carta_robot_test`. Image fitting: an unlocked background offset is never fitted, and cancelling the first fit before any progress update is ignored. Region import: a CRTF world-corner `box` is too wide by 1/cos(Dec), and a ds9 `box` with a sexagesimal Dec is misplaced. Line profiles: Width averages along the line instead of across it. Each plan names the source line.
- Nine more executed expected failures come from the second round of gap tests. File formats: a `.gz` file's information says "Has Name", its frequency range starts one channel early, a header card with no value shows its comment, and FORTRAN `D` exponents are cut off. Conversions: `FREQ-LSR` is not read as frequency, TOPOCENT ignores the observation date, and RESTWAV is ignored. Analysis widgets: the 100% clip maximum is one histogram bin too high. Matching: CAR/AIT images with pixels wider than about 2.5° cannot be matched.
- The Regions spec has one executed expected failure for text annotations appearing in the spectral profiler region menu despite the backend rejecting annotations as data regions.
- Preferences has one executed expected failure for the PV preview limit changing from 750 MB to 2 GB when switching units back to GB. Preference persistence in that spec uses a per-page mock database; image and catalog operations use the real backend.
- Each plan records the checks present in the current spec; neither the plans nor test collection indicate that a suite has passed.

## Frontend unit-test boundary

Reviewed against the frontend configured in `setting.env`, `carta-frontend/src`. Unit tests own numeric sorting permutations (`components/Dialogs/FileBrowser/FileListTable/FileListTableComponent.test.ts`), coordinate syntax/unit combinations (`utilities/catalog/coordinateFormat.matrix.test.ts`), radius/diameter arithmetic (`stores/Catalog/CatalogDisplayStore.test.ts`) and channel bounds (`stores/ChannelMapStore/ChannelMapStore.test.ts`). The corresponding E2E cases retain representative UI wiring, file/backend integration, failure recovery, rendered RGB and PNG checks. Actual downloads, widget interactions and WCS/rendering checks remain E2E responsibilities even when unit tests cover their underlying helpers. Recheck this boundary when changing the configured frontend.
