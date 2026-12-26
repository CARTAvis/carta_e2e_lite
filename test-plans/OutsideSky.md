# OutsideSky test plan

**Source:** [`tests/OutsideSky.spec.ts`](../tests/OutsideSky.spec.ts) · **Cases:** 5

Pixels that have no world coordinate, such as the corners of an all-sky image: annotations, region coordinates, offset coordinates, the Spatial Profiler axis and online catalog queries ([carta-frontend #3106](https://github.com/CARTAvis/carta-frontend/issues/3106)).

## Setup and checks

- `test_data/create-outside-sky.mjs` writes `outside-sky.fits`, a 64 × 64 SIN image with 2° pixels around RA 180°, Dec 0°. The sky is a disk of radius 28.6 pixels around pixel (32, 32). The tests use (32, 32) as a point on the sky and (2, 2) as a point outside it.
- AST gives `<bad>` or `-Number.MAX_VALUE` for a pixel outside the sky. Neither may be shown or used as a coordinate.

## Cases

| Test                                                        | Action                                                                                                                            | Expected result                                                                                                                                      |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ruler and compass are drawn only on the sky                 | Add a ruler and a compass on the sky, move the end of the ruler and the origin of the compass to the corner, then move them back. | The region layer has ink, then none, then ink again.                                                                                                 |
| Region list and region dialog show no world center          | Move a point region from the sky to the corner and open its dialog.                                                               | The Region List shows 12:00:00, then no world center. Neither the list nor the dialog shows `<bad>`. The region properties hold the pixel line only. |
| Offset coordinates stay off around a center outside the sky | Center the view on the corner and click Offset, then center it on the sky and click it again.                                     | A message says that the center is outside the sky and the switch stays off. On the sky the switch turns on.                                          |
| Spatial profiler leaves axis labels outside the sky blank   | Show the X profile through the middle of the image.                                                                               | Ticks more than 28.6 pixels from the middle have an empty WCS label. The others show a right ascension or are skipped.                               |
| VizieR is not asked about a center outside the sky          | Query VizieR at the image center, center the view on the corner, click Set to viewer and query again.                             | The first query sends one request. The center inputs are then empty, and the second query sends none and shows "No objects found".                   |

## Run

```sh
npm test -- tests/OutsideSky.spec.ts
```
