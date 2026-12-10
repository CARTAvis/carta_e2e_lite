# Fixture for tests/ExportVector.spec.ts, not run by create.mjs. The generated
# file is committed. Regenerate it from the test_data folder with:
#
#   uv run --no-project --with astropy --with numpy python -I create-export.py
#
#   export-M17-binned3.fits  channel 0 of M17_SWex.fits, binned 3 by 3, with
#                            3 times larger pixels on the same sky. Matched to
#                            M17_SWex.fits, it shows contours of an image with
#                            other pixel sizes.
from astropy.io import fits

FACTOR = 3

source = fits.open("M17_SWex.fits")[0]
data = source.data
while data.ndim > 2:
    data = data[0]
ny = data.shape[0] // FACTOR * FACTOR
nx = data.shape[1] // FACTOR * FACTOR
binned = data[:ny, :nx].reshape(ny // FACTOR, FACTOR, nx // FACTOR, FACTOR).mean(axis=(1, 3))

header = fits.Header()
for key in ("BUNIT", "BMAJ", "BMIN", "BPA", "RADESYS", "EQUINOX", "LONPOLE", "LATPOLE"):
    if key in source.header:
        header[key] = source.header[key]
for axis in (1, 2):
    for key in ("CTYPE", "CRVAL", "CUNIT"):
        if f"{key}{axis}" in source.header:
            header[f"{key}{axis}"] = source.header[f"{key}{axis}"]
    header[f"CDELT{axis}"] = source.header[f"CDELT{axis}"] * FACTOR
    # Pixel edges stay on the sky: pixel 0.5 of the binned image is pixel 0.5
    # of the source.
    header[f"CRPIX{axis}"] = (source.header[f"CRPIX{axis}"] - 0.5) / FACTOR + 0.5
fits.PrimaryHDU(binned.astype(">f4"), header).writeto("export-M17-binned3.fits", overwrite=True)
