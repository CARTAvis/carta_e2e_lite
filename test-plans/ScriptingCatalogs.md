# Scripting catalogs

The catalog methods of `app.scripting`. The tests call them in the page, as a script does, with no catalog widget and no online query dialog open.

SIMBAD and VizieR are simulated. The real services are not tested.

| Test                                                                               | Action                                                                                                                               | Expected result                                                                                                                                                                       |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loads, filters, draws, styles, reads and removes a catalog without a widget        | Load `cat-sources.fits` on `cube.fits`, plot it with a flux filter, map the size and the color to columns, read rows, and remove it. | The markers in the screenshot are at the pixels of the sources that pass the filter, and their sizes follow the column. The rows are those of the fixture. No widget or dialog opens. |
| Filters a catalog without drawing it, and reads rows that the table has not loaded | Load `workspace-stream.vot` (125 rows), read its last rows, filter it, and give a wrong filter and a missing file.                   | The last seven rows come back though the table starts with 50. The filter keeps 25 rows. The wrong requests give `invalid_settings` and `request_failed`.                             |
| Queries SIMBAD around an object, draws the result and reads its rows               | Query around `M 31` with a simulated SIMBAD, plot, filter and read the result, and remove it.                                        | The query asks for the object and the row limit. Two markers are above each other, and the filter leaves one row. No dialog opens.                                                    |
| Finds a VizieR table, loads it, and stops the request of a cancelled query         | Search for tables with a simulated VizieR, load the one found, and cancel a query that gets no answer.                               | The table is found and has two rows. The cancel stops the request, the job is `cancelled`, and no catalog is added.                                                                   |

## Run

```sh
npm test -- --project=test-group3 tests/ScriptingCatalogs.spec.ts
```
