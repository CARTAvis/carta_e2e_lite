# CatalogPlots test plan

**Source:** [`tests/CatalogPlots.spec.ts`](../tests/CatalogPlots.spec.ts) · **Cases:** 2

The rows that catalog plots use: all rows up to "Max rows", not only those that the table has read.

## Setup and checks

- `test_data/catalogs/plots/make.py` writes a catalog of 200 sources with astropy, and the expected values with NumPy. It does not use CARTA. The first 50 rows, which the table reads at first, are fainter than the others.

## Cases

| Test                                                                                           | Action                                                                                                                                     | Expected result                                                                                                                                        |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A histogram and its statistic have every row, and follow the row limit, the order and a filter | Plot a histogram of the flux, then set "Max rows" to 100, sort by flux in both directions, and filter.                                     | The statistic is that of NumPy each time without a new plot, the text tells which rows are used, and the table still has 50 rows after the plot opens. |
| A scatter plot fits every row, and shows selected rows that the table has not read             | Plot size against flux, fit a line, select points past the first 50 rows with a box, read them with a script, and turn on "Selected only". | The line is that of NumPy, the tooltip counts the 3 rows without a value, and the script and the table get the selected rows.                          |
