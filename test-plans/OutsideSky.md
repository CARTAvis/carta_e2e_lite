# OutsideSky test plan

**Source:** [`tests/OutsideSky.spec.ts`](../tests/OutsideSky.spec.ts) · **Cases:** 10

Pixels that have no world coordinate, such as the corners of an all-sky image: annotations, region coordinates, offset coordinates, the Spatial Profiler axis, online catalog queries and regions on matched images ([carta-frontend #3106](https://github.com/CARTAvis/carta-frontend/issues/3106)).

## Setup and checks

- `test_data/create-outside-sky.mjs` writes `outside-sky.fits`, a 64 × 64 SIN image with 2° pixels around RA 180°, Dec 0°. The sky is a disk of radius 28.6 pixels around pixel (32, 32). The tests use (32, 32) as a point on the sky and (2, 2) as a point outside it.
- It also writes `outside-sky-60.fits` and `outside-sky-120.fits`, the same image 60° and 120° further east. Each is matched to `outside-sky.fits`, which can show only a part of its sky. The tests show the matched image alone.
- AST gives `<bad>` or `-Number.MAX_VALUE` for a pixel outside the sky. Neither may be shown or used as a coordinate.

## Cases

| Test                                                                                            | Action                                                                                                                              | Expected result                                                                                                                                               |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ruler and compass are drawn only on the sky                                                     | Add a ruler and a compass on the sky, move the end of the ruler and the origin of the compass to the corner, then move them back.   | The region layer has ink, then none, then ink again.                                                                                                          |
| Region list and region dialog show no world center                                              | Move a point region from the sky to the corner and open its dialog.                                                                 | The Region List shows 12:00:00, then no world center. Neither the list nor the dialog shows `<bad>`. The region properties hold the pixel line only.          |
| Offset coordinates stay off around a center outside the sky                                     | Center the view on the corner and click Offset, then center it on the sky and click it again.                                       | A message says that the center is outside the sky and the switch stays off. On the sky the switch turns on.                                                   |
| Spatial profiler leaves axis labels outside the sky blank                                       | Show the X profile through the middle of the image.                                                                                 | Ticks more than 28.6 pixels from the middle have an empty WCS label. The others show a right ascension or are skipped.                                        |
| VizieR is not asked about a center outside the sky                                              | Query VizieR at the image center, center the view on the corner, click Set to viewer and query again.                               | The first query sends one request. The center inputs are then empty, and the second query sends none and shows "No objects found".                            |
| A matched image keeps its place when the view moves to sky it does not show                     | Match the image 120° away with the view on sky that both show, then center the reference on sky that the matched image cannot show. | The scale and translation of the matched image stay the same, and its center stays near the image.                                                            |
| A region that a matched image shows in part is drawn without its center                         | Match the image 60° away. Add a rectangle that only reaches into the shared sky, then move it out of it.                            | The region layer has ink, then none.                                                                                                                          |
| Dragging a region corner on a matched image stops where the reference has no sky                | Drag the corner of a rectangle on the matched image over the shared sky and then beyond it.                                         | The rectangle grows, and its center and size stay within the image.                                                                                           |
| No region is created on a matched image where the reference has no sky                          | Click with the point tool beyond the shared sky, then on it.                                                                        | The first click adds no region. The second adds one at the pixel of the reference.                                                                            |
| Regions that the reference cannot show come back when the matching stops, also from a workspace | Add a point, a ruler and a rectangle to the image 60° away, match it, save and open a workspace, and stop the matching.             | A message counts the 2 regions that the reference cannot show. The reference has the point only. After the matching stops, the image has all 3 regions again. |

## Run

```sh
npm test -- tests/OutsideSky.spec.ts
```
