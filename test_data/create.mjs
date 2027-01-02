import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function encodeHeader(values) {
    const cards = Object.entries(values).map(([k, v]) =>
        (
            k.padEnd(8) +
            '= ' +
            (typeof v === 'string'
                ? `'${v.padEnd(8)}'`.padEnd(20)
                : (v === true
                      ? 'T'
                      : Number.isInteger(v) && !/^(BITPIX|NAXIS)/.test(k)
                        ? `${v}.0`
                        : String(v)
                  ).padStart(20))
        ).padEnd(80),
    );
    cards.push('END'.padEnd(80));
    return Buffer.from(
        cards.join('').padEnd(Math.ceil((cards.length * 80) / 2880) * 2880),
    );
}

// FITS primary image: 16x16, five channels at radio velocities 0,1,2,3,4 km/s.
// No astronomy dependency is needed to encode this small, uncompressed fixture.
function write(
    name,
    channels = 5,
    stokes = 1,
    metadata = true,
    scale = 1,
    swappedAxes = false,
    spatialShift = 0,
    spectralShift = 0,
    observationMjd,
    varyingStokes = false,
    spectralProfile,
    spectralFrequencyStep = -1e9 / 299792.458,
    spectralFrequency = 1e9,
) {
    const values = {
        SIMPLE: true,
        BITPIX: -32,
        NAXIS: stokes > 1 ? 4 : 3,
        NAXIS1: 16,
        NAXIS2: 16,
        NAXIS3: channels,
        ...(stokes > 1
            ? {
                  NAXIS4: stokes,
                  CTYPE4: 'STOKES',
                  CRPIX4: 1,
                  CRVAL4: 1,
                  CDELT4: 1,
              }
            : {}),
        CTYPE1: 'RA---SIN',
        CTYPE2: 'DEC--SIN',
        CRPIX1: 8,
        CRPIX2: 8,
        CRVAL1: 180 + spatialShift * 0.001,
        CRVAL2: -30,
        CDELT1: -0.001,
        CDELT2: 0.001,
        CUNIT1: 'deg',
        CUNIT2: 'deg',
        CTYPE3: 'FREQ',
        CUNIT3: 'Hz',
        CRPIX3: 1,
        CRVAL3: spectralFrequency - (spectralShift * 1e9) / 299792.458,
        CDELT3: spectralFrequencyStep,
        BUNIT: 'K',
        ...(observationMjd === undefined ? {} : { 'MJD-OBS': observationMjd }),
        ...(metadata ? { RESTFRQ: spectralFrequency, SPECSYS: 'LSRK' } : {}),
        ...(swappedAxes
            ? {
                  NAXIS1: channels,
                  NAXIS2: 16,
                  NAXIS3: 16,
                  CTYPE1: 'FREQ',
                  CUNIT1: 'Hz',
                  CRPIX1: 1,
                  CRVAL1: 1e9,
                  CDELT1: -1e9 / 299792.458,
                  CTYPE2: 'RA---SIN',
                  CUNIT2: 'deg',
                  CRPIX2: 8,
                  CRVAL2: 180,
                  CDELT2: -0.001,
                  CTYPE3: 'DEC--SIN',
                  CUNIT3: 'deg',
                  CRPIX3: 8,
                  CRVAL3: -30,
                  CDELT3: 0.001,
              }
            : {}),
    };
    const header = encodeHeader(values);
    const data = Buffer.alloc(
        Math.ceil((16 * 16 * channels * stokes * 4) / 2880) * 2880,
    );
    for (let s = 0; s < stokes; s++)
        for (let z = 0; z < channels; z++)
            for (let y = 0; y < 16; y++)
                for (let x = 0; x < 16; x++) {
                    const spectrum =
                        x === 2 ? [-2, -1, 0, 1, 2] : [1, 2, 4, 8, 16];
                    const source = Math.exp(
                        -(((x - 8) / 3.2) ** 2 + ((y - 8) / 3.2) ** 2) / 2,
                    );
                    let value =
                        x === 1 && y === 1 && !spectralProfile
                            ? NaN
                            : spectralProfile
                              ? source * spectralProfile(z)
                              : scale *
                                spectrum[z % 5] *
                                (1 + y / 16) *
                                (varyingStokes && s === 1
                                    ? 2 + z / 4
                                    : varyingStokes && s === 2
                                      ? 3 - z / 4
                                      : s + 1);
                    // Preserve finite Q and U even where the denominator is missing.
                    if (varyingStokes === 'gaps' && s === 0) {
                        if (z === 1) value = 0;
                        if (z === 3) value = NaN;
                    }
                    data.writeFloatBE(
                        value,
                        4 * (((s * channels + z) * 16 + y) * 16 + x),
                    );
                }
    writeFileSync(
        fileURLToPath(new URL(name, import.meta.url)),
        Buffer.concat([header, data]),
    );
}
// FITS position-velocity image: 16 offsets by 24 channels, modelled on carta_pv.fits.
// A PV image supports a rest frame; its beam keywords give it no beam overlay.
function writePv(name, hasRestFrequency = true) {
    const [offsets, channels] = [16, 24];
    const values = {
        SIMPLE: true,
        BITPIX: -32,
        NAXIS: 3,
        NAXIS1: offsets,
        NAXIS2: channels,
        NAXIS3: 1,
        BMAJ: 1.884508960777e-4,
        BMIN: 1.530597441726e-4,
        BPA: 72.51033782959,
        BUNIT: 'Jy/beam',
        CTYPE1: 'OFFSET',
        CRVAL1: 0,
        CDELT1: 0.05,
        CRPIX1: 8,
        CUNIT1: 'arcsec',
        CTYPE2: 'FREQ',
        CRVAL2: 2.305120801231e11,
        CDELT2: 2.441261095581e5,
        CRPIX2: 1,
        CUNIT2: 'Hz',
        CTYPE3: 'STOKES',
        CRVAL3: 1,
        CDELT3: 1,
        CRPIX3: 1,
        ...(hasRestFrequency ? { RESTFRQ: 2.30538e11 } : {}),
        SPECSYS: 'LSRK',
    };
    const data = Buffer.alloc(
        Math.ceil((offsets * channels * 4) / 2880) * 2880,
    );
    for (let y = 0; y < channels; y++)
        for (let x = 0; x < offsets; x++)
            data.writeFloatBE(
                1 + Math.exp(-(((x - 8) / 4) ** 2 + ((y - 12) / 6) ** 2) / 2),
                4 * (y * offsets + x),
            );
    writeFileSync(
        fileURLToPath(new URL(name, import.meta.url)),
        Buffer.concat([encodeHeader(values), data]),
    );
}
write('cube.fits');
// Shift both WCS axes while retaining overlapping sky and velocity coverage.
write('matching-cube.fits', 5, 1, true, 2, false, 2, 2);
write('single.fits', 1);
write('no-rest.fits', 5, 1, false);
write('incompatible-spectral.fits', 5, 1, true, 1, true);
write('iquv.fits', 5, 4);
write('stokes-varying.fits', 5, 4, true, 1, false, 0, 0, undefined, true);
write('stokes-gaps.fits', 5, 4, true, 1, false, 0, 0, undefined, 'gaps');
write('faint.fits', 4, 1, true, 1e-6);
write('stokes.I.fits');
write('stokes.Q.fits', 5, 1, true, 2);
write('stokes.U.fits', 5, 1, true, 3);
write('stokes.V.fits', 5, 1, true, 4);
write('time-early.fits', 5, 1, true, 1, false, 0, 0, 59000);
write('time-late.fits', 5, 1, true, 2, false, 0, 0, 59002);
write(
    'gaussian-emission-line.fits',
    31,
    1,
    true,
    1,
    false,
    0,
    0,
    undefined,
    false,
    (channel) => 1 + 6 * Math.exp(-0.5 * ((channel - 15) / 3) ** 2),
    -1e6,
);
// The same line at 100 GHz with channels of 1 MHz, so that the frequencies are
// large next to the width of the line.
write(
    'gaussian-line-100ghz.fits',
    31,
    1,
    true,
    1,
    false,
    0,
    0,
    undefined,
    false,
    (channel) => 1 + 6 * Math.exp(-0.5 * ((channel - 15) / 3) ** 2),
    1e6,
    1e11,
);
writePv('pv-freq.fits');
writePv('pv-no-rest.fits', false);

// Regression fixtures for blank FITS keywords (frontend PR #3027).
await import('./create-wcs-blank-headers.mjs');

// Two-HDU FITS for the File Browser HDU selector.
await import('./create-multi-hdu.mjs');

// 0/1 masks for the color-blending tests.
await import('./create-blending.mjs');

// Two Gaussians on a flat background for image-fitting controls.
await import('./create-fitting.mjs');

// Third-party region file dialects for import tests.
await import('./create-regions.mjs');

// Remaining coverage-gap fixtures (see test-plans for each spec).
await import('./create-formats.mjs');
await import('./create-conversions.mjs');
await import('./create-matching.mjs');
await import('./create-catalogs.mjs');
await import('./create-analysis.mjs');
await import('./create-viewer.mjs');
await import('./create-profiles.mjs');
await import('./create-generation-planes.mjs');
await import('./create-pv-matched.mjs');
await import('./create-contour-dashes.mjs');

// The catalogs of the E2E tests, then the workspace catalogs that are made from catalog-sky.vot.
await import('./catalogs/generate-e2e.mjs');
await import('./workspaces/generate.mjs');
