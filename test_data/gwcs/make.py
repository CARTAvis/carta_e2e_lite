# /// script
# requires-python = ">=3.11"
# dependencies = ["asdf==5.*", "gwcs", "asdf-astropy", "astropy", "lz4", "numpy"]
# ///
"""Small files with coordinates of GWCS, made with the official packages and not with carta-engine. Run: uv run --script make.py"""
import io
import json

import asdf
import numpy as np
from astropy import coordinates as coord, units as u
from astropy.io import fits
from astropy.modeling import models as m
from astropy.time import Time
from gwcs import WCS, coordinate_frames as cf

rng = np.random.default_rng(1)
sky = cf.CelestialFrame(name="sky", axes_order=(0, 1), reference_frame=coord.ICRS(), unit=(u.deg, u.deg))
detector = cf.Frame2D(name="detector", axes_order=(0, 1), unit=(u.pix, u.pix))
expected = {}


def native(ra, dec):
    return m.Pix2Sky_TAN() | m.RotateNative2Celestial(ra, dec, 180)


def roman():
    width, height, ra, dec, step = 64, 48, 80.5, 20.25, 0.11 / 3600
    a = np.radians(30)
    turn = m.AffineTransformation2D(matrix=step * np.array([[-np.cos(a), np.sin(a)], [np.sin(a), np.cos(a)]]), translation=[0, 0])
    bend = m.Mapping((0, 1, 0, 1)) | m.Polynomial2D(2, c1_0=1, c2_0=1e-5) & m.Polynomial2D(2, c0_1=1, c1_1=-1e-5)
    wcs = WCS((m.Shift(-31.0) & m.Shift(-23.0)) | bend | turn | native(ra, dec), input_frame=detector, output_frame=sky)
    wcs.pixel_shape = (width, height)
    wcs.bounding_box = ((-0.5, width - 0.5), (-0.5, height - 0.5))
    y, x = np.mgrid[:height, :width]
    data = (rng.normal(0, 0.1, (height, width)) + 10 * np.exp(-((x - 40) ** 2 + (y - 12) ** 2) / 4)).astype("f4")
    dq = np.zeros((height, width), "u4")
    dq[5, 7], data[5, 7] = 1, np.nan
    meta = {"telescope": "ROMAN", "model_type": "ImageModel", "cal_step": {"flux": "INCOMPLETE"}, "wcs": wcs}
    meta["exposure"] = {"start_time": Time("2027-05-01T12:00:00", scale="utc"), "exposure_time": 139.8}
    asdf.AsdfFile({"roman": {"meta": meta, "data": data, "dq": dq}}).write_to("roman-like.asdf", all_array_compression="lz4")
    places = [(0, 0), (31, 23), (40, 12), (63, 47)]
    expected["roman-like.asdf"] = {
        "size": [width, height], "unit": "DN/s", "time": "2027-05-01T12:00:00 UTC", "brightest pixel": [40, 12], "NaN and dq 1 at": [7, 5],
        "pixel from 0 -> RA, Dec (deg)": {str(p): [float(v) for v in wcs(*p)] for p in places},
    }


def slit(wavelengths, count, along, ra, dec, steps):
    """`steps`: degrees to the east and to the north for each pixel along the slit"""
    depth, middle = len(wavelengths), (count - 1) / 2
    table = m.Tabular1D(points=np.arange(depth), lookup_table=wavelengths, bounds_error=False, name="pix2wavelength")
    lines = [m.Linear1D(slope=s, intercept=-s * middle) for s in steps]
    model = m.Mapping((along, along, 1 - along)) | ((lines[0] & lines[1]) | native(ra, dec)) & table
    spectral = cf.SpectralFrame(name="spectral", axes_order=(2,), unit=(u.um,), axes_names=("wavelength",))
    wcs = WCS(model, input_frame=detector, output_frame=cf.CompositeFrame([sky, spectral], name="world"))
    wcs.pixel_shape = (count, depth) if along == 0 else (depth, count)
    wcs.bounding_box = tuple((-0.5, n - 0.5) for n in wcs.pixel_shape)
    return wcs


def spectra(name, slits, tree):
    hdus = [fits.PrimaryHDU()]
    hdus[0].header.update({"TELESCOP": "JWST", "DATE-OBS": "2026-01-02"})
    expected[name] = []
    for version, wcs in enumerate(slits, 1):
        width, height = wcs.pixel_shape
        y, x = np.mgrid[:height, :width]
        wave = wcs(x, y)[2]
        spectral = 0 if wave[0, 0] != wave[0, 1] else 1
        z, i = (x, y) if spectral == 0 else (y, x)
        count, depth = wcs.pixel_shape[1 - spectral], wcs.pixel_shape[spectral]
        # A continuum in the middle of the slit, and a line at the channel 10
        data = np.exp(-((i - (count - 1) / 2) ** 2) / 2) * (1 + 5 * np.exp(-((z - 10) ** 2) / 2)) + rng.normal(0, 0.05, wave.shape)
        for kind, pixels in [("SCI", data), ("ERR", np.full(wave.shape, 0.05)), ("WAVELENGTH", wave)]:
            hdu = fits.ImageHDU(pixels.astype("f4"), name=kind, ver=version)
            if kind != "WAVELENGTH":
                hdu.header["BUNIT"] = "MJy/sr"
            if kind == "SCI":
                hdu.header.update({"SPECSYS": "BARYCENT", "DISPAXIS": spectral + 1, "RADESYS": "ICRS", "SLTNAME": f"S{version}"})
            hdus.append(hdu)
        ends = [coord.SkyCoord(*(wcs(0, p) if spectral == 0 else wcs(p, 0))[:2], unit="deg") for p in (0, (count - 1) / 2, count - 1)]
        line = wave[0] if spectral == 0 else wave[:, 0]
        expected[name].append({
            "EXTVER": version, "size": [width, height], "wavelength along": "xy"[spectral],
            "wavelength in um at the first, second, middle and last pixel": [float(line[k]) for k in (0, 1, depth // 2, -1)],
            "middle of the slit, RA and Dec (deg)": [float(ends[1].ra.deg), float(ends[1].dec.deg)],
            "arcsec per pixel": float(ends[0].separation(ends[2]).arcsec / (count - 1)),
            "position angle (deg)": float(ends[1].position_angle(ends[2]).deg), "the line is at the pixel": 10,
        })
    buffer = io.BytesIO()
    asdf.AsdfFile(tree(slits)).write_to(buffer)
    content = np.frombuffer(buffer.getvalue(), "u1")
    column = fits.Column(name="ASDF_METADATA", format=f"{len(content)}B", array=content[None, :])
    hdus.append(fits.BinTableHDU.from_columns([column], name="ASDF"))
    fits.HDUList(hdus).writeto(name, overwrite=True)


z = np.arange(30.0)
# It goes down along y, as for MIRI, and the steps change.
one = slit(12.0 - 0.1 * z - 0.004 * z**2, 15, 0, 150.1, 2.2, (2e-5, 2e-5))
two = slit(1.0 + 0.01 * z + 0.0005 * z**2, 11, 1, 150.2, 2.3, (0.0, 3e-5))
three = slit(2.0 + 0.02 * np.arange(40.0) + 0.0003 * np.arange(40.0) ** 2, 9, 1, 150.3, 2.4, (3e-5, 0.0))
roman()
spectra("one-slit_s2d.fits", [one], lambda s: {"meta": {"wcs": s[0]}})
spectra("two-slits_s2d.fits", [two, three], lambda s: {"slits": [{"name": f"S{i}", "meta": {"wcs": w}} for i, w in enumerate(s, 1)]})
json.dump(expected, open("expected.json", "w"), indent=1)
print(json.dumps(expected, indent=1))
