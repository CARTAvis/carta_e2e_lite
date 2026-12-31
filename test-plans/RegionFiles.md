# RegionFiles test plan

**Source:** [`tests/RegionFiles.spec.ts`](../tests/RegionFiles.spec.ts) · **Cases:** 10 (2 expected failures)

Importing region files written by other tools, editing a region's center in each sky system, and keyboard editing of control points.

## Setup and checks

- `test_data/create-regions.mjs` writes the same five shapes for `cube.fits` in five dialects under `test_data/regions/`, using syntax CARTA's own exporter never writes:
    - `casaviewer-world.crtf`: CASA-viewer style, with a `global coord=J2000` line, sexagesimal coordinates with dotted declinations, a corner `box` and a `circle`
    - `handmade-image.crtf`: bare pixel coordinates
    - `ds9-fk5.reg`: ds9 v8 header and global line, FK5 sexagesimal
    - `ds9-noheader.reg`: `fk5;` prefix on every line, no header
    - `ds9-image.reg`: ds9 1-based image coordinates
- World coordinates come from an independent inverse SIN projection. It matches CARTA's own export to 1e-8 deg.
- The expected shapes, in 0-based pixels:
    - point (7, 7)
    - rectangle centered at (4, 10), size 3 × 5
    - ellipse centered at (11, 4), semi-axes 3 × 1.5, rotation 30°
    - polygon (2, 2), (6, 2), (4, 5)
    - circle centered at (12, 12), radius 2 (imported as an ellipse)
- Control points must match within 0.02 px; FK5 files differ from the ICRS image by the frame bias (about 0.004 px).
- After colors are normalized, every dialect without a known defect must match the same `imported-regions.png` baseline.

## Cases

| Test                                                                              | Action                                                                                                                                            | Expected result                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Imports `<file>` with the expected geometry (× 5)                                 | Import each file through File → Import Regions.                                                                                                   | Five regions with the expected type, control points and rotation; the Region List shows Point, Rectangle, Ellipse, Polygon, Ellipse; the normalized overlay matches the shared PNG. Files with a known defect skip only the defective region and the PNG.                                                                                          |
| Imports the casaviewer-world.crtf region with the known defect (expected failure) | Import the CASA-viewer file and check its corner box.                                                                                             | The box should be 3 × 5 px. CARTA imports it as 3.464 × 5 px: `CrtfImporter::GetRectBoxPoints` (`CrtfImporter.cc:575`) uses `trcx - blcx` (an RA difference) as the on-sky width, without the cos(Dec) factor.                                                                                                                                     |
| Imports the ds9-fk5.reg region with the known defect (expected failure)           | Import the ds9 FK5 file and check its box.                                                                                                        | The box should be centered at (4, 10). CARTA places it at y ≈ −49590: `Ds9Importer::ImportRectangleRegion` (`Ds9Importer.cc:352`) flags parameter 5 (rotation) as an angle instead of parameter 2 (Dec), so a sexagesimal box Dec is read as a time. Point, circle, ellipse and polygon in the same file import correctly.                         |
| Region dialog shows and edits the center in each sky system                       | Open the point's dialog, switch FK5, ICRS, Galactic and Ecliptic, then type Galactic coordinates.                                                 | The center reads RA 12:00:00, Dec −30:00:00 within 0.1″ in FK5 and ICRS, and matches the independent Galactic (289.85811°, 31.56255°) and Ecliptic (192.93408°, −27.30590°) references. Editing in Galactic moves the region, and entering the reference values returns it to pixel (7, 7).                                                        |
| Keyboard selects and moves control points and rotates                             | Focus the polygon, press Enter, Tab and Escape with fine moves; focus the rectangle, select the rotator with Shift+Tab, press Left; press Delete. | Enter selects point 0; fine moves (CARTA's modifier key + arrow) move one point by exactly 1 px; Tab selects the next point; Escape leaves point mode, and a fine move then translates the whole polygon. Each Left press on the rotator adds 1°, without moving or resizing the rectangle. Delete removes the focused region. Viewer PNG matches. |

## Run

```sh
npm test -- --project=test-group3 tests/RegionFiles.spec.ts
```

## Unit-test boundary

The side-move and rotation arithmetic for simple shapes is covered by frontend `src/utilities/region/simpleShapePointEdit.test.ts`. The keyboard case checks only that keys reach the region and reach the rendered overlay.

## Regression checks

| Case                              | Action                                                                               | Expected result                                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Select all annotations or regions | With two rectangles and two annotations, untick and tick each of the two checkboxes. | The other kind stays selected and all four are selected at the end ([#3270](https://github.com/CARTAvis/carta-frontend/issues/3270)) |

## Export a subset with annotations

Create four named rectangles, alternating regions and annotations. Deselect shape3 and toggle all annotations off and on. Check the selected IDs after each change. Export DS9 and read the file. Only shape1, shape2 and shape4 should appear, each once. Delete the temporary file.
