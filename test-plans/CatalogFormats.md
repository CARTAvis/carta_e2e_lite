# CatalogFormats test plan

**Source:** [`tests/CatalogFormats.spec.ts`](../tests/CatalogFormats.spec.ts) · **Cases:** 12

The same small table in each format that CARTA opens: VOTable, FITS, Parquet, ECSV, IPAC and CSV.

## Setup and checks

- `test_data/catalogs/formats/make.py` writes the files with astropy and pandas, and the places of the sources in `expected.json` with the WCS of astropy. It does not use CARTA.
- The third row has no name, count and flux. CSV files and the Parquet file of pandas have no units.

## Cases

| Test                                                                                | Action                                                | Expected result                                                                                                       |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| The file browser names the format of each file                                      | Import Catalog, in the folder of the files.           | Each file has the name of its format.                                                                                 |
| `<file>` has the same table, and its sources are drawn at the same places (9 files) | Load the file, then Plot without a choice of columns. | The names, values, missing values and units are those of the table. The sources are at the places of `expected.json`. |
| Says which columns it cannot show, and shows the others                             | Load a table with an array column.                    | A message names the column, and the table opens.                                                                      |
| Refuses a CSV file without the names of the columns, and says why                   | Choose a CSV file that begins with a row of numbers.  | The file browser says that the first line has to have the names. The file cannot be loaded.                           |
