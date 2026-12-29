# ScaleBar test plan

**Source:** [`tests/ScaleBar.spec.ts`](../tests/ScaleBar.spec.ts) · **Cases:** 9

The scale bar of an image (carta-frontend#3127) in several panels and in the channel map. The tests read the pixels of the drawn bar. The expected length comes from the pixel size in the header and from the part of the image that the panel shows. It may differ by 1 pixel. The settings tab and the drag in one panel are in [ImageViewer](./ImageViewer.md).

## Cases

| Case                                                                                                   | Action                                                                                                                              | Expected result                                                                                                                       |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Images that are not matched have their own lengths, settings and corners                               | Show `cube.fits` and `M17_SWex.fits` side by side at other zooms, then one of them in the whole view, then a fixed 7" at two zooms. | Each automatic length is the largest 1, 2 or 5 times a power of ten within 20% of its own panel. The fixed bar has 7" at each zoom.   |
| The same length has the same size on images matched with other pixel sizes and a rotation              | Match `match-rotated.fits` (2.88" pixels, turned by 30 degrees) to `cube.fits` (3.6" pixels), and show 10" on both at two zooms.    | Both bars have the same number of pixels.                                                                                             |
| The bar keeps its corner in other grids, windows and pages                                             | Show three images with bars at three corners in 2 by 2, 3 by 1 and 1 by 3 panels, in a smaller window, and on two pages.            | Each bar keeps its corner and its offset, stays inside its panel, and has its automatic length.                                       |
| Dragging the bar of a panel that is not the active one moves only that bar                             | Drag the bar of the first image while the second one is active.                                                                     | Only that bar moves, and its image does not.                                                                                          |
| A PV image, an image without a sky and a color blending have no bar, and the image beside them has one | Turn the bar on for all images in one grid.                                                                                         | Only the images with a pixel size on the sky show it. A color blending shows none, as for the beam.                                   |
| The bar is in the bottom-left panel or in all, clear of the beam and the channel, with its length      | Show 1, 4 and 25 panels of a channel map with both placements, and turn the map off.                                                | The bar has its length, and does not cover the beam or the three lines of the channel label. The settings of the image are as before. |
| The bar stays through other channels, and follows the zoom and a drag in all panels                    | Page through the map, change the start channel, zoom, pan, and drag the bar of one panel.                                           | The bar does not move with the channel. It has 5" after the zoom and the pan. The drag moves it in all panels.                        |
| The beam and the bar in one corner, in both themes, and in pictures at 100% and 200%                   | Put both at the bottom left, change the theme, and export the view twice.                                                           | The automatic color follows the theme. The bar in the pictures is as long as on the screen, and twice as long at 200%.                |
| A workspace restores the scale bar of each image, and the corner of the beam                           | Set all settings of the bar and the place of the beam, save a workspace and open it.                                                | All settings and the drawn pixels are as before. The image without a bar still has none.                                              |

## Run

```sh
npm test -- --project=test-group5 tests/ScaleBar.spec.ts
```
