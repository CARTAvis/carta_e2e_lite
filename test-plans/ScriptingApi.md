# Scripting API test plan

**Source:** [`tests/ScriptingApi.spec.ts`](../tests/ScriptingApi.spec.ts) · **Cases:** 7

The methods of `app.scripting` that run code, draw contours and catalogs, show widgets, and create, list and remove regions.

## Cases

| Test (source line)                                                                                              | Action                                                                                                       | Expected result                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| [Runs code and gives its result without changing the snippet editor](../tests/ScriptingApi.spec.ts#L73)         | Run code that returns data, then code that returns a store.                                                  | The data comes back as JSON with NaN as null, the store is refused, and the snippet in the editor is the same.                            |
| [Draws contours, also when the backend already has the same ones](../tests/ScriptingApi.spec.ts#L98)            | Start a contour job with a level in the image and one above it, then start the same job again.               | Both jobs end with the same vertex counts, and the viewer shows the contour color.                                                        |
| [Draws a catalog without a catalog widget](../tests/ScriptingApi.spec.ts#L126)                                  | Open a catalog, close its widget and start an overlay job. Then name a column that does not exist.           | The job counts 5 sources and the viewer shows the marker color. The missing column gives an error.                                        |
| [Shows a widget in its own window and closes it](../tests/ScriptingApi.spec.ts#L172)                            | Show the statistics in a window, then floating, then close the widget.                                       | The window shows the statistics and closes when the widget moves back. The widget is gone at the end.                                     |
| [Says when the browser blocks the window, and keeps the widget](../tests/ScriptingApi.spec.ts#L195)             | Make the browser refuse new windows and ask for a widget in one.                                             | The error is `window_blocked`, and the widget is floating in the main window.                                                             |
| [Makes a PV image along a line that the script draws, and removes the line](../tests/ScriptingApi.spec.ts#L209) | Add a line, make a PV image with its ID at once, add a point that the backend refuses, then remove the line. | The job makes one image. The viewer shows the region color until the line is removed. The refused point gives an error and is not listed. |
| [Draws an ellipse on the spatial reference of a matched cube](../tests/ScriptingApi.spec.ts#L268)               | Match a cube to an image with other pixel sizes, add an ellipse to the cube and get its statistics.          | Both images list the ellipse, in the pixels of the reference. The extreme values show that it covers the right columns of the cube.       |

## Run

```sh
npm test -- --project=test-group3 tests/ScriptingApi.spec.ts
```
