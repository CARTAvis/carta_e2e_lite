# Annulus test plan

**Source:** [`tests/Annulus.spec.ts`](../tests/Annulus.spec.ts) · **Cases:** 5

Annulus regions and annotations (carta-frontend#1486): drawing, editing, statistics and profiles, region files, matched images and workspaces.

| Case                                                                                                      | Action                                                                                                                                  | Expected result                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A single click makes an annulus around the clicked place, and a drag from its center makes a circular one | Click on `cube.fits` with the annulus tool, then drag with Shift.                                                                       | The first annulus is around the clicked pixel, with inner axes of half the size. The second one is a circle.                                                                |
| Annulus name, geometry, and style edits update the viewer, statistics, and profiler                       | Draw an annulus, edit all fields of its dialog, also with values that are not valid, and compare it with an outer and an inner ellipse. | The inner axes keep the ratio of the outer ones and stay smaller. The pixels, the sum and the spectrum are those of the outer ellipse without the inner one.                |
| Annulus CRTF and DS9 export/import preserves WCS angle, circular zero rotation, and reports invalid files | Export an elliptical and a circular annulus to both formats and import them, then import a file with shapes that are not supported.     | DS9 gives both back, with the angle of an ellipse for the elliptical one. CRTF gives the circular one back, and a message about the other. A circular annulus has no angle. |
| Spatially matched images, moment map, and canvas handles work with annulus regions                        | Show an annulus on a matched image, make a moment image of it, unmatch the image, and drag each handle.                                 | The annulus follows the coordinates. Its values are those of the outer without the inner ellipse. Each handle changes what it belongs to.                                   |
| A workspace restores annulus regions and annotations                                                      | Save an annulus region and an annulus annotation, and open the workspace.                                                               | Both have their three points, rotation, name and color.                                                                                                                     |

## Run

```sh
npm test -- --project=test-group3 tests/Annulus.spec.ts
```
