# ColorBlending test plan

**Source:** [`tests/ColorBlending.spec.ts`](../tests/ColorBlending.spec.ts) · **Cases:** 5

Color blending through the File Browser, File menu, Render Configuration and Image List, rather than through Code Snippets.

## Setup and checks

- `test_data/create-blending.mjs` writes four 16 × 16 masks on one TAN grid, with values 0 or 1: `blend-red` (x < 8), `blend-green` (y < 8), `blend-blue` (4 ≤ x < 12) and `blend-extra` (y ≥ 12). A blended pixel's color is therefore the sum of the layers that are 1 there, for example red + green = (255, 255, 0).
- Rendered colors are read from `#raster-canvas` at image pixels through `renderedPixelRgb`; store state (base frame, layers, alpha, colormaps) is checked alongside.
- Screenshots wait for the transient image-ratio popup to fade.

## Cases

| Test                                                             | Action                                                                                                                                                                        | Expected result                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Load with RGB blending renders each mask in its primary color    | Select three masks and choose Load with RGB blending; open Render Configuration; apply the CMY set.                                                                           | Frames 2 and 3 are spatially matched to frame 1; the layers use Red, Green and Blue at alpha 1. Pixels are exactly yellow, red, magenta, white, cyan and black where expected, and the raster matches its PNG. CMY recolors the layers (magenta + yellow = white).                                                                                                                                                         |
| Layers can be added, faded, reassigned and removed               | Blend two masks; append, match and add a third as a layer; edit alpha (0, 0.5, out of range, 1); reassign a layer; delete a layer; toggle the blend raster in the Image List. | Two layers take the first and last RGB colors (Red, Blue). Add layer lists only matched frames and disables when none remain. Alpha 0 removes a layer's contribution and 0.5 roughly halves it; out-of-range alpha is rejected. A reassigned layer keeps its own colormap until a color set is applied again. Removing a layer removes its color. Hiding the blend unmounts the raster and showing it restores the pixels. |
| File menu creates a blend from matched images and needs an image | Open File before loading; load three unmatched files and use File → Multi-Color Blending; then load four with multi-color blending.                                           | Multi-Color Blending is disabled without an image. A blend of unmatched frames has no layers and Add layer is disabled. Four files use the Rainbow set, giving each layer a different color; unmasked pixels stay black.                                                                                                                                                                                                   |
| Data source dropdowns can switch from a blend to its base image  | Blend three masks; with the blend active, open the Contour dialog and then the Vector Overlay dialog, and pick the base image in Data source.                                 | The dropdown shows the base image without selecting it as an option, so picking it sends a change. The base image becomes the active image.                                                                                                                                                                                                                                                                                |

## Run

```sh
npm test -- --project=test-group3 tests/ColorBlending.spec.ts
```

## Late tile after layer replacement

Hold the tile for the red contribution (the y < 8 mask). Keep the x < 8 mask green and the central stripe blue. Match blend-extra.fits and substitute it as the red layer. Compare five RGB samples before and after the old tile reaches the tile service. Only y ≥ 12 should contribute red.
