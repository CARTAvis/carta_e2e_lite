# LightCurve test plan

**Source:** [`tests/LightCurve.spec.ts`](../tests/LightCurve.spec.ts) · **Cases:** 5

The light curve widget, with the ten ALMA images of J0423-0120 in `test_data/time_series`. They have different beams, pixels and frequencies, and are not matched. The expected brightness and errors come from a program of its own with numpy and astropy, so they do not depend on the backend. The tests need a backend that measures light curves (carta-protobuf `dev-rust`), and knows them in the workspace schema.

## Cases

| Case                                                                                                         | Action                                                                          | Expected result                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The light curve of a point source has the brightness and the error of each day, at the same place of the sky | Draw a circle on the source in one image, and open the widget from the toolbar. | The brightness is within 0.05% and the error within 10% of those of the program. The summary names the region and the frequencies, and a warning says that they differ. |
| The pixels of the region give the largest value of each day, and the flux density                            | Choose `Maximum`, and then `Flux density`.                                      | The largest value is that of the pixels. The flux density is within 1% in the images whose beam is much smaller than the circle.                                        |
| A click on a point shows its image, and the curve stays that of the region                                   | Move the pointer to a day, and click.                                           | The line below the plot tells the day and the file. The image becomes active, and the curve does not change, although that image has no region.                         |
| The table has all days, also a hidden one, and says how they were measured                                   | Hide a day, and save the table.                                                 | The table has the ten days with the values on the screen, and marks the hidden one.                                                                                     |
| A workspace restores two curves, the hidden day and the time axis, and measures again                        | Save a workspace with two curves, and open it in a new session.                 | The curves, the hidden day and the MJD axis are there, with the same values.                                                                                            |

## Run

```sh
npm test -- --project=test-group5 tests/LightCurve.spec.ts
```
