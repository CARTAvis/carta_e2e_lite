# ExportVector test plan

**Source:** [`tests/ExportVector.spec.ts`](../tests/ExportVector.spec.ts) · **Cases:** 17

SVG and PDF exports of the image view compared with the PNG export, which composites the canvases on the screen.

## Setup and checks

- Use one image panel, so that the first panel shows the active image.
- Export the same view as PNG and as SVG or PDF, through the functions behind the export menu buttons.
- Draw the SVG in the browser at the size of the PNG. Draw the PDF with `pdftocairo -r 72` (poppler), so that one point is one pixel. `pdftoppm` resamples images, so it moves each image pixel into the next one.
- Count the pixels that differ from the PNG. A pixel differs only when no pixel within 1 px of it in the other image is within 24 levels per channel. The raster check uses 2 levels and no neighbours.
- Limits: 0.05 % of the pixels in the image area, 0.1 % in the whole view. The PDF has the same limits as the SVG.
- Contours and catalog markers allow 64 levels per channel. The screen draws them in shaders, with harder edges than an SVG or PDF reader.
- The PDF uses base-14 fonts, so its pixel checks leave out the text boxes of the PDF (`pdftotext -bbox`) and of the SVG. Each word of the PDF must match a word of the SVG and lie inside that text's box, and the other way round. Text that the view edge cuts is left out.
- Each check attaches a diff image, with the different pixels in red.
- Text that the screen draws with Konva, such as annotations and the colorbar, is checked by the centroid of its color across the text, where its baseline sets it. Along the text the PDF differs a little, because of its base-14 fonts.
- Referenced FITS fixtures: `M17_SWex.fits`, `IRCp10216_sci.spw0.cube.IQUV.manual.pbcor.subimage.fits`, `blend-red.fits`, `blend-green.fits`, `blend-blue.fits`, `cube.fits`, `HD163296_13CO_2-1_subimage.fits`, `conv-perplane-beam.fits`, `catalogs/catalog-image.fits`, `catalogs/catalog-sky.vot`.

## Cases

| Test                                                                                    | Action                                                                                             | Expected result                                                                                                                                                |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [raster colors and the colorbar gradient](../tests/ExportVector.spec.ts)                | Load M17_SWex.fits and export.                                                                     | The raster pixels equal the PNG. The colorbar area and the view are within the limits. Nine samples down the colorbar gradient are within 8 levels of the PNG. |
| [AST grid, ticks and labels](../tests/ExportVector.spec.ts)                             | Show the coordinate grid and export.                                                               | The image area and the view are within the limits.                                                                                                             |
| [contours are drawn above the AST grid](../tests/ExportVector.spec.ts)                  | Show the grid, plot four contour levels and export.                                                | The image area is within the limit. In the SVG, the contour layer comes after the AST layer.                                                                   |
| [vector overlay as lines](../tests/ExportVector.spec.ts)                                | Apply a vector overlay with computed PA and PI, line width 2.                                      | The image area is within the limit.                                                                                                                            |
| [vector overlay as blocks](../tests/ExportVector.spec.ts)                               | Apply an intensity-only vector overlay.                                                            | The image area is within the limit.                                                                                                                            |
| [color blending has no colorbar](../tests/ExportVector.spec.ts)                         | Load three images with RGB blending.                                                               | The view is within the limit. The SVG has no colorbar.                                                                                                         |
| [regions and annotations](../tests/ExportVector.spec.ts)                                | Add a rectangle, an ellipse, a polygon, a line, a point, a text annotation, a compass and a ruler. | The view is within the limit. The SVG text uses the fonts of the regions on screen.                                                                            |
| [catalog markers of every shape](../tests/ExportVector.spec.ts)                         | Plot catalog-sky.vot on catalog-image.fits. Show each shape at 30 px, thickness 2.                 | The image area of each SVG is within the limit, and of the PDF for boxes.                                                                                      |
| [PV image axes](../tests/ExportVector.spec.ts)                                          | Draw a line, generate a PV image and export it.                                                    | The view is within the limit.                                                                                                                                  |
| [channel map](../tests/ExportVector.spec.ts)                                            | Turn on channel map mode for cube.fits.                                                            | The view is within the limit.                                                                                                                                  |
| [channel map beams of each channel](../tests/ExportVector.spec.ts)                      | Turn on channel map mode for conv-perplane-beam.fits, which has a beam per channel.                | The view is within the limit. Every cell has a beam.                                                                                                           |
| [a thick contour has no gap where it closes](../tests/ExportVector.spec.ts)             | Plot two contour levels with thickness 5 at zoom 4.                                                | The image area is within the limit.                                                                                                                            |
| [catalog markers keep the screen order against contours](../tests/ExportVector.spec.ts) | Plot the catalog as circles, then five thick contour levels.                                       | The image area is within the limit.                                                                                                                            |
| [a hidden coordinate overlay is not exported](../tests/ExportVector.spec.ts)            | Hide the coordinate overlay and export SVG.                                                        | The screen has no overlay canvas, and the SVG has no AST layer.                                                                                                |
| [the PDF declares an sRGB color profile](../tests/ExportVector.spec.ts)                 | Export PDF.                                                                                        | The PDF has an OutputIntent or an ICCBased color space, and its page resources have a DefaultRGB color space of their own, after the images (macOS Preview).   |
| [a text annotation](../tests/ExportVector.spec.ts)                                      | At 2 pixels per CSS pixel, add a 28 px bold Courier text annotation in green and export.           | Across the text (y), the green pixels of the SVG and the PDF are within 0.5 px of the PNG.                                                                     |
| [colorbar numbers in Times](../tests/ExportVector.spec.ts)                              | At 2 pixels per CSS pixel, show the colorbar numbers in 20 px Times, in green, and export.         | Across the rotated numbers (x), the green pixels of the SVG and the PDF are within 0.5 px of the PNG.                                                          |

## Run

```sh
npm test -- --project=test-group3 tests/ExportVector.spec.ts
```
