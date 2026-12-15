# ExportImage test plan

**Source:** [`tests/ExportImage.spec.ts`](../tests/ExportImage.spec.ts) · **Cases:** 14

Image view export as PNG, SVG and PDF, the export background preference and the vector format preference (carta-frontend #1007, #2050).

## Setup and checks

- Run each Playwright case in a fresh page against the configured CARTA server, with test preferences, a single panel and `single.fits` loaded.
- Export through the File > Export Image menu and save the download. Decode PNGs in the browser to read their size and corner pixel; parse SVGs with `DOMParser`; read the PDF header and `/MediaBox`.
- The top-left corner of the export is padding outside the image, so its colour is the background.
- The PNG canvas truncates a fractional view size, so SVG and PDF sizes are compared with it to under 1 px.
- Referenced FITS fixtures: `single.fits`.

## Cases

| Test                                                                                                       | Action                                                                                                    | Expected result                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [exports PNG and SVG with white background](../tests/ExportImage.spec.ts)                                  | Set the export background to white and the vector format to SVG; export PNG, then SVG.                    | PNG corner is opaque white. SVG parses, matches the PNG size, starts with a white background rect, embeds the raster, has vector text and no dangling `<use>` references. |
| [exports PNG and SVG with black background](../tests/ExportImage.spec.ts)                                  | As above with a black background.                                                                         | PNG corner is opaque black; the SVG background rect is black; other SVG checks as above.                                                                                  |
| [exports PNG and SVG with transparent background](../tests/ExportImage.spec.ts)                            | As above with a transparent background.                                                                   | PNG corner is fully transparent; the SVG has no background rect; other SVG checks as above.                                                                               |
| [exports a PDF with page size matching the view](../tests/ExportImage.spec.ts)                             | Set the vector format to PDF; export PNG, then PDF.                                                       | The file starts with `%PDF-` and its page size matches the PNG size.                                                                                                      |
| [reports a failed PNG encode and allows retry](../tests/ExportImage.spec.ts)                               | Return a null blob once during a 200% PNG export.                                                         | An error appears, the resolution resets and a retry downloads a valid PNG without an unhandled rejection.                                                                 |
| [200% PNG export doubles the pixel size](../tests/ExportImage.spec.ts)                                     | Export PNG at 100%, then pick 200% in the menu and export again.                                          | The second PNG is twice the size, within 1 px.                                                                                                                            |
| [legacy transparent-background preference still exports transparent](../tests/ExportImage.spec.ts)         | Clear the export background preference and turn on the old transparent-background preference; export PNG. | The PNG corner is fully transparent.                                                                                                                                      |
| [menu shows the vector format chosen in preferences](../tests/ExportImage.spec.ts)                         | Set the vector format to SVG, then PDF, opening the export menu each time.                                | The menu shows only the chosen vector button next to PNG.                                                                                                                 |
| [an export closes the toolbar export menu](../tests/ExportImage.spec.ts)                                   | Open the toolbar export menu, pick 200%, then export PNG; repeat with SVG and PDF.                        | The menu stays open while a resolution is picked and closes once the export starts.                                                                                       |
| [a click on the image closes the toolbar export menu without an export](../tests/ExportImage.spec.ts)      | Open the toolbar export menu and dismiss it; repeat after picking 200%.                                   | The menu closes, nothing downloads and the view stays at the screen resolution.                                                                                           |
| [a click on another widget closes the toolbar export menu without an export](../tests/ExportImage.spec.ts) | Open the toolbar export menu and dismiss it; repeat after picking 200%.                                   | The menu closes, nothing downloads and the view stays at the screen resolution.                                                                                           |
| [Escape closes the toolbar export menu without an export](../tests/ExportImage.spec.ts)                    | Open the toolbar export menu and dismiss it; repeat after picking 200%.                                   | The menu closes, nothing downloads and the view stays at the screen resolution.                                                                                           |
| [reports a failed SVG export from the toolbar and allows retry](../tests/ExportImage.spec.ts)              | Make the canvas encoding throw once during a 200% SVG export from the toolbar.                            | An error appears, the menu closes, the resolution resets and a retry downloads the file.                                                                                  |
| [reports a failed PDF export from the toolbar and allows retry](../tests/ExportImage.spec.ts)              | Make the canvas encoding throw once during a 200% PDF export from the toolbar.                            | An error appears, the menu closes, the resolution resets and a retry downloads the file.                                                                                  |

## Run

```sh
npm test -- --project=test-group2 tests/ExportImage.spec.ts
```
