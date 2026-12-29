# Small files with GWCS coordinates (2026-12-30)

Made by `make.py` (`uv run --script make.py`) with the official Python packages `asdf` and `gwcs`, not with carta-engine. So the values in
`expected.json` are independent of it. All pixels count from 0. The files have no real data.

| File | What it has |
|---|---|
| `roman-like.asdf` | 64 x 48, LZ4, `data` (DN/s) and `dq`, a GWCS with a small distortion, start at 2027-05-01 12:00 UTC. A source at the pixel (40, 12). One pixel (7, 5) is NaN, and is 1 in `dq` |
| `one-slit_s2d.fits` | JWST `s2d`, 15 x 30: the wavelength goes down along y in uneven steps, 12 to 5.736 um. The offset is along x, 0.101823 arcsec per pixel, position angle 45 deg |
| `two-slits_s2d.fits` | Two slits, `EXTVER` 1 (30 x 11) and 2 (40 x 9), each with its own coordinates and size. The wavelength goes along x, 1 to 1.7105 um and 2 to 3.2363 um |

Each slit has the images SCI, ERR and WAVELENGTH, a continuum in the middle of the slit, and a line at the channel 10. The pixel (x, y) of WAVELENGTH
is the wavelength there, so it can be compared with the cursor.
