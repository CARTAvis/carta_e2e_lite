# Scripting API test plan

**Source:** [`tests/ScriptingApi.spec.ts`](../tests/ScriptingApi.spec.ts) · **Cases:** 5

The methods of `app.scripting` that run code, draw contours and catalogs, and show widgets.

## Cases

| Test (source line)                                                                                      | Action                                                                                             | Expected result                                                                                                |
| ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [Runs code and gives its result without changing the snippet editor](../tests/ScriptingApi.spec.ts#L66) | Run code that returns data, then code that returns a store.                                        | The data comes back as JSON with NaN as null, the store is refused, and the snippet in the editor is the same. |
| [Draws contours, also when the backend already has the same ones](../tests/ScriptingApi.spec.ts#L91)    | Start a contour job with a level in the image and one above it, then start the same job again.     | Both jobs end with the same vertex counts, and the viewer shows the contour color.                             |
| [Draws a catalog without a catalog widget](../tests/ScriptingApi.spec.ts#L119)                          | Open a catalog, close its widget and start an overlay job. Then name a column that does not exist. | The job counts 5 sources and the viewer shows the marker color. The missing column gives an error.             |
| [Shows a widget in its own window and closes it](../tests/ScriptingApi.spec.ts#L165)                    | Show the statistics in a window, then floating, then close the widget.                             | The window shows the statistics and closes when the widget moves back. The widget is gone at the end.          |
| [Says when the browser blocks the window, and keeps the widget](../tests/ScriptingApi.spec.ts#L188)     | Make the browser refuse new windows and ask for a widget in one.                                   | The error is `window_blocked`, and the widget is floating in the main window.                                  |

## Run

```sh
npm test -- --project=test-group3 tests/ScriptingApi.spec.ts
```
