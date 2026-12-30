# RegionFiles test plan

**Source:** [`tests/RegionFiles.spec.ts`](../tests/RegionFiles.spec.ts) · **Cases:** 8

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
- After colors are normalized, every dialect must match the same `imported-regions.png` baseline.

## Cases

| Test                                                                    | Action                                                                                                                                            | Expected result                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Imports `<file>` with the expected geometry (× 7)                       | Import each file through File → Import Regions.                                                                                                   | Five regions with the expected type, control points and rotation; the Region List shows Point, Rectangle, Ellipse, Polygon, Ellipse; the normalized overlay matches the shared PNG. Files with a known defect skip only the defective region and the PNG.                                                                                          |
| Region dialog shows and edits the center in each sky system             | Open the point's dialog, switch FK5, ICRS, Galactic and Ecliptic, then type Galactic coordinates.                                                 | The center reads RA 12:00:00, Dec −30:00:00 within 0.1″ in FK5 and ICRS, and matches the independent Galactic (289.85811°, 31.56255°) and Ecliptic (192.93408°, −27.30590°) references. Editing in Galactic moves the region, and entering the reference values returns it to pixel (7, 7).                                                        |
| Keyboard selects and moves control points and rotates                   | Focus the polygon, press Enter, Tab and Escape with fine moves; focus the rectangle, select the rotator with Shift+Tab, press Left; press Delete. | Enter selects point 0; fine moves (CARTA's modifier key + arrow) move one point by exactly 1 px; Tab selects the next point; Escape leaves point mode, and a fine move then translates the whole polygon. Each Left press on the rotator adds 1°, without moving or resizing the rectangle. Delete removes the focused region. Viewer PNG matches. |
| Annotations and polylines come back from region files as what they were | Export every plain shape as a region and as an annotation, a vector and a text, as DS9 and CRTF, on the sky and in pixels. Import each file.      | The types are the same. The DS9 file has no form that DS9 cannot read: no `# point` or the like, and no `polyline`.                                                                                                                                                                                                                                |

## Run

```sh
npm test -- --project=test-group3 tests/RegionFiles.spec.ts
```

## Unit-test boundary

The side-move and rotation arithmetic for simple shapes is covered by frontend `src/utilities/region/simpleShapePointEdit.test.ts`. The keyboard case checks only that keys reach the region and reach the rendered overlay.
