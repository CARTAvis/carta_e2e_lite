# CatalogSave test plan

**Source:** [`tests/CatalogSave.spec.ts`](../tests/CatalogSave.spec.ts) · **Cases:** 5

Saving a catalog that CARTA holds in the browser, on the computer of the user and on the server.

## Setup and checks

- Each test adds a table of three rows with `scripting.addCatalogTable` to `cube.fits`. Its IDs have 64 bits, so a number of JavaScript cannot hold them. Row 1 is selected.
- The files go to a folder of their own under `test_data/`, which the test removes. The tests read the files on disk.
- The read-only test starts a backend of its own with `--read_only_mode`, on port `CARTA_PORT + 40 + N`. It is skipped with `CARTA_BACKEND_URL`.

## Cases

| Test                                                                          | Action                                                                                                                               | Expected result                                                                                                                                          |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Downloads the chosen rows, with every digit of a large ID                     | Save → This computer → Selected rows.                                                                                                | `My_sources.vot` has only the selected ID, exact, as a `long`. The file browser does not open.                                                           |
| Saves on the server, asks before it replaces a file, and opens the file again | Save → CARTA server → All rows, with the name `sources`. Then save the selected row over it: Cancel, then Yes. Then import the file. | The file gets the ending `.vot` and has three rows. Cancel leaves it, and Yes replaces it. CARTA opens it with the exact ID, and its Save button is off. |
| Says why the server does not save, and keeps the dialog                       | Remove the folder while the file browser shows it, then save.                                                                        | An error says that the folder does not exist. The dialog stays open, and nothing is made.                                                                |
| Shows one group when the backend opened the browser on the same computer      | Open `/?local=1`, reload, and open the address in another tab.                                                                       | The mark is gone from the address. The menu has no download, also after the reload. The other tab does not remember the mark.                            |
| Is off in the menu, and refused by the server                                 | Use a read-only backend.                                                                                                             | The heading says read-only, its items are off, and the download is on. A request to save gets `ERROR_NO_PERMISSION`.                                     |

## Run

```sh
npm test -- --project=test-group1 tests/CatalogSave.spec.ts
```

## Unit-test boundary

`utilities/catalog/votable.test.ts` checks the types, units, missing values and characters of the file, `utilities/connection/sameComputer.test.ts` every kind of address, and `CatalogSaveButtonComponent.test.tsx` the items of the menu.
