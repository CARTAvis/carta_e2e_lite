# /// script
# requires-python = ">=3.12"
# dependencies = ["astropy==8.0.3", "numpy"]
# ///
"""A table of 200 sources whose first 50 rows, which the table of CARTA reads first, differ from the others. Run in this folder: uv run --script make.py"""

import json

import numpy as np
from astropy.io.votable import from_table, writeto
from astropy.table import Table

n = 200
row = np.arange(n)
flux = np.where(row < 50, 1 + row / 50, 5 + row / 50)
size = 3 - 0.5 * flux + 0.1 * np.sin(row)
size[[20, 120, 121]] = np.nan
table = Table(
    {"id": row, "ra": 180 + np.cos(row) / 500, "dec": -30 + np.sin(row) / 500, "flux": flux, "size": size},
    units={"ra": "deg", "dec": "deg", "flux": "mJy"},
)
writeto(from_table(table), "two-halves.vot")

has_value = np.isfinite(size)
slope, intercept = np.polyfit(flux[has_value], size[has_value], 1)
by_flux = np.sort(flux)[::-1]
with open("expected.json", "w") as f:
    json.dump(
        {
            "mean": flux.mean(),
            "std": flux.std(),
            "min": flux.min(),
            "max": flux.max(),
            "slope": slope,
            "intercept": intercept,
            "meanOfFirst100": flux[:100].mean(),
            "meanOfBrightest100": by_flux[:100].mean(),
            "numAbove6": int((flux > 6).sum()),
            "meanAbove6": flux[flux > 6].mean(),
        },
        f,
        indent=4,
    )
    f.write("\n")
