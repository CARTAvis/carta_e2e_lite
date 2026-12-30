# /// script
# requires-python = ">=3.12"
# dependencies = ["astropy==8.0.3", "pyarrow==26.0.1", "pandas==3.1.2"]
# ///
"""The same small table in each catalog format, written by astropy and pandas. Run in this folder: uv run --script make.py"""

import json

import pandas as pd
from astropy.io import fits
from astropy.io.votable import from_table, writeto
from astropy.table import MaskedColumn, Table
from astropy.wcs import WCS

# The third row has no name, count and flux.
no = [0, 0, 1, 0, 0]
table = Table(
    [
        MaskedColumn(["A", "B", "", "D", "E"], mask=no, name="name"),
        MaskedColumn([180.001, 180.002, 180.0, 179.999, 179.998], name="ra", unit="deg"),
        MaskedColumn([-30.002, -29.999, -30.0, -29.998, -30.001], name="dec", unit="deg"),
        MaskedColumn([3, -5, 0, 7, 11], mask=no, name="count", dtype="i8"),
        MaskedColumn([1.5, 2.5, 0, 4.5, 0.25], mask=no, name="flux", unit="mJy", description="Flux density"),
    ]
)
writeto(from_table(table), "small.vot")
table.write("small.fits", overwrite=True)
table.write("small.parquet", overwrite=True)
table.write("small.ecsv", overwrite=True)
table.write("small.tbl", format="ascii.ipac", overwrite=True)

plain = pd.DataFrame(
    {
        "name": pd.array(["A", "B", None, "D", "E"], dtype="str"),
        "ra": list(table["ra"]),
        "dec": list(table["dec"]),
        "count": pd.array([3, -5, None, 7, 11], dtype="Int64"),
        "flux": [1.5, 2.5, None, 4.5, 0.25],
    }
)
plain.to_csv("small.csv", index=False)
plain.to_csv("small.tsv", index=False, sep="\t")
plain.to_csv("small-semicolon.csv", index=False, sep=";")
plain.to_parquet("small-pandas.parquet")
with open("no-names.csv", "w") as file:
    file.write("1,180.001,-30.002,A\n2,180.002,-29.999,B\n")
Table({"ra": [180.0], "dec": [-30.0], "pair": [[1.0, 2.0]]}).write("array.parquet", overwrite=True)

wcs = WCS(fits.getheader("../catalog-image.fits")).celestial
x, y = wcs.all_world2pix(table["ra"], table["dec"], 0)
with open("expected.json", "w") as file:
    json.dump({"x": x.tolist(), "y": y.tolist()}, file, indent=4)
    file.write("\n")
