# FileBrowser test plan

**Source:** [`tests/FileBrowser.spec.ts`](../tests/FileBrowser.spec.ts) · **Cases:** 8

File Browser dialog controls that LoadingFiles does not cover: filter modes, path editing, breadcrumbs and refresh, header search and export, HDU selection, multi-file selection, and image arithmetic (LEL).

## Setup and checks

- Run each Playwright case in a fresh page against the configured CARTA server.
- Filter, path and image-arithmetic cases create a unique temporary directory beside `test_data` with copies of `cube.fits` (and `single.fits`, `stokes.Q.fits`), and remove only that directory in `finally`. Image arithmetic clears the list filter, so it uses a short listing to keep every row visible.
- `test_data/create-multi-hdu.mjs` writes `multi-hdu.fits`: HDU 0 is `cube.fits`; HDU 1 (`EXTNAME = RAMP`) is a 16 × 16 image with pixel (x, y) = 10 + x + 16y.
- Pixel values are checked against the fixture formulas: `cube.fits` channel 0 is 1 + y/16 and `stokes.Q.fits` is twice that.
- The default sort is by date, so listed names are compared without their order.
- The filter case restores the `fileFilteringType` preference to fuzzy in `finally`, because other specs locate the fuzzy filter by its placeholder.

## Cases

| Test                                                                  | Action                                                                                                                                                                           | Expected result                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fuzzy, unix and regex filters list the expected rows and load a match | Filter a generated folder in each mode; enter an invalid regex; load the only regex match.                                                                                       | Fuzzy `alpha` keeps the folder and both alpha files. Changing mode clears the text and saves the preference. Unix patterns are anchored and case-insensitive (`*-one.fits`, `ALPHA-T*.FITS`). Regex is case-sensitive; no match shows "No results" and disables Load; an invalid regex leaves every row. The loaded match renders and reads 1.5 at (8, 8). |
| Path input, breadcrumbs and refresh navigate the listing              | Enter a path with a trailing slash, use the parent breadcrumb, add a file and press Refresh, open a folder and load from it.                                                     | The input shows the current path; breadcrumbs follow navigation; Refresh lists the new file; the nested image loads and renders.                                                                                                                                                                                                                           |
| Header search counts, cycles and clears matches                       | Search the `cube.fits` header for `naxis` and `CRVAL`, cycle with next/previous, search for missing text, export the header.                                                     | Match counts equal the FITS cards that contain the text (4 and 3, case-insensitive); highlights cover each match and exactly one is selected; previous wraps to the last match; no match shows 0 of 0 and disables both buttons. The export downloads `cube.fits-Header…` listing every card in order.                                                     |
| HDU selector loads and appends the chosen extension                   | Choose HDU `1: RAMP`, inspect file info and header, load it; append HDU 0 of the same file.                                                                                      | Options are `0` and `1: RAMP`; the shape changes from [16, 16, 5] to [16, 16]; the frame is `multi-hdu.fits.HDU_1_RAMP` with pixel values 10 + x + 16y; viewer PNG matches; the appended HDU 0 has 5 channels and reads 1.5.                                                                                                                               |
| Batch spatial matching keeps the reference image fitted               | Enable automatic spatial matching and load match-wide-car.fits and match-wide-ait.fits together in that order.                                                                   | AIT matches CAR. The CAR reference stays centered at (7.5, 7.5), fills the shorter panel dimension and matches its raster PNG.                                                                                                                                                                                                                             |
| Multiple selected files load together and offer combined actions      | Ctrl/Cmd-select two, then four, then two Stokes files; load the selection.                                                                                                       | Two files offer Load selected, Load as hypercube, Load as time series and Load with RGB blending; four switch to multi-color blending; Load selected opens both frames with their own pixel values.                                                                                                                                                        |
| Image arithmetic composes an expression by click and loads its sum    | Switch to Image arithmetic, click files to build `"cube.fits"+"stokes.Q.fits"`, try an incomplete expression, load with Enter, append `"cube.fits"*3`, return to list filtering. | Clicking a file replaces the operand, or appends it after an operator. An incomplete expression shows an error and adds no frame. The loaded frame is titled by the expression, reads 4.5 at (8, 8) and NaN at (1, 1), and matches its PNG. The appended expression reads 4.5. List filtering restores the fuzzy filter.                                   |

## Run

```sh
npm test -- --project=test-group2 tests/FileBrowser.spec.ts
```

## Not covered

CASA complex images (the Amplitude/Phase/Real/Imaginary load menu) need a small CASA complex fixture; none is available and creating one needs casacore or CASA tools.

## Regression checks

| Case                           | Action                                                                                                      | Expected result                                                                     |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Double click with a chosen HDU | Choose the second HDU of `multi-hdu.fits`, delay the file information by 1 s, and double-click `cube.fits`. | `cube.fits` opens ([#3270](https://github.com/CARTAvis/carta-frontend/issues/3270)) |

## Double click with another HDU selected

Select extension 1 (RAMP) of multi-hdu.fits. Delay file information and double-click cube.fits. Inspect OPEN_FILE for a blank or primary HDU and confirm the five-channel cube and its 1.5 K sample at (8, 8). Release the delayed information and append extension 1 of the first file. Confirm HDU 1 and the ramp value 146 at the same pixel.
