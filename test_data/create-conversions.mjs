import { writeFileSync } from 'node:fs';

// Coordinate and unit conversion fixtures. Every file is small,
// uncompressed and deterministic. Expected values in the spec are computed
// from the cards written here, never from CARTA output.

const C = 299792458;

const card = (key, value) => {
    const text =
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : typeof value === 'boolean'
              ? (value ? 'T' : 'F').padStart(20)
              : (Number.isInteger(value) &&
                !/^(BITPIX|NAXIS|PCOUNT|GCOUNT|TFIELDS)/.test(key)
                    ? `${value}.0`
                    : String(value).toUpperCase()
                ).padStart(20);
    return `${key.padEnd(8)}= ${text}`.padEnd(80);
};
const block = (cards) => {
    const text = [...cards, 'END'.padEnd(80)].join('');
    return Buffer.from(text.padEnd(Math.ceil(text.length / 2880) * 2880));
};
const pad = (buffer) =>
    Buffer.concat([
        buffer,
        Buffer.alloc(Math.ceil(buffer.length / 2880) * 2880 - buffer.length),
    ]);

// Primary HDU with float32 data value(x, y, z).
function image(name, { nx = 16, ny = 16, nz = 0, header, value, extra = [] }) {
    const cards = [
        card('SIMPLE', true),
        card('BITPIX', -32),
        card('NAXIS', nz ? 3 : 2),
        card('NAXIS1', nx),
        card('NAXIS2', ny),
        ...(nz ? [card('NAXIS3', nz)] : []),
        ...(extra.length ? [card('EXTEND', true)] : []),
        ...Object.entries(header).map(([k, v]) => card(k, v)),
    ];
    const data = Buffer.alloc(nx * ny * Math.max(nz, 1) * 4);
    for (let z = 0; z < Math.max(nz, 1); z++)
        for (let y = 0; y < ny; y++)
            for (let x = 0; x < nx; x++)
                data.writeFloatBE(value(x, y, z), 4 * ((z * ny + y) * nx + x));
    writeFileSync(
        new URL(name, import.meta.url),
        Buffer.concat([block(cards), pad(data), ...extra]),
    );
}

// ---------------------------------------------------------------------------
// Spatial frames. CDELT is 1e-6 deg (3.6 mas) so CARTA's adaptive cursor
// precision resolves milliarcseconds (frame bias, E-terms). The reference
// pixel is 0-based (7, 7), where the world coordinate is exactly CRVAL.
const sky = (ctype1, ctype2, lon, lat, more = {}) => ({
    CTYPE1: ctype1,
    CTYPE2: ctype2,
    CRPIX1: 8,
    CRPIX2: 8,
    CRVAL1: lon,
    CRVAL2: lat,
    CDELT1: -1e-6,
    CDELT2: 1e-6,
    CUNIT1: 'deg',
    CUNIT2: 'deg',
    ...more,
    BUNIT: 'K',
});
const ramp = (x, y) => 1 + x + 16 * y;
image('conv-fk5.fits', {
    header: sky('RA---SIN', 'DEC--SIN', 150, 20, {
        RADESYS: 'FK5',
        EQUINOX: 2000,
    }),
    value: ramp,
});
image('conv-icrs.fits', {
    header: sky('RA---SIN', 'DEC--SIN', 150, 20, { RADESYS: 'ICRS' }),
    value: ramp,
});
// An older header style (CROTA2) without RADESYS and EQUINOX, which the FITS
// standard reads as ICRS.
image('conv-crota-no-radesys.fits', {
    header: sky('RA---SIN', 'DEC--SIN', 150, 20, { CROTA2: 0 }),
    value: ramp,
});
// FK4 B1950 with the observation epoch fixed at B1950.0 (MJD 33281.92345905),
// so the FK4 -> FK5 epoch (fictitious proper motion) is unambiguous.
image('conv-fk4.fits', {
    header: sky('RA---SIN', 'DEC--SIN', 150, 20, {
        RADESYS: 'FK4',
        EQUINOX: 1950,
        'MJD-OBS': 33281.92345905,
    }),
    value: ramp,
});
image('conv-galactic.fits', {
    header: sky('GLON-SIN', 'GLAT-SIN', 30, 5),
    value: ramp,
});

// ---------------------------------------------------------------------------
// Spectral cubes: 16x16x5, pixel (x, y, z) = s[z] * (1 + y / 16).
const spectrum = [1, 2, 4, 8, 16];
const cubeValue = (x, y, z) => spectrum[z] * (1 + y / 16);
const spatial = {
    CTYPE1: 'RA---SIN',
    CTYPE2: 'DEC--SIN',
    CRPIX1: 8,
    CRPIX2: 8,
    CRVAL1: 150,
    CRVAL2: 20,
    CDELT1: -0.001,
    CDELT2: 0.001,
    CUNIT1: 'deg',
    CUNIT2: 'deg',
    RADESYS: 'FK5',
    EQUINOX: 2000,
};
const cube = (name, spectral, nz = 5, value = cubeValue) =>
    image(name, {
        nz,
        header: { ...spatial, ...spectral, BUNIT: 'K' },
        value,
    });
const CO10 = 115.2712018e9;
const HALPHA = 4.5668e14; // Hz, vacuum 656.46 nm
cube('conv-vrad.fits', {
    CTYPE3: 'VRAD',
    CUNIT3: 'm/s',
    CRPIX3: 1,
    CRVAL3: -10000,
    CDELT3: 5000,
    RESTFRQ: CO10,
    SPECSYS: 'LSRK',
});
// Same as conv-vrad.fits, but the rest frequency is given as RESTFREQ, as in
// older images.
cube('conv-vrad-restfreq.fits', {
    CTYPE3: 'VRAD',
    CUNIT3: 'm/s',
    CRPIX3: 1,
    CRVAL3: -10000,
    CDELT3: 5000,
    RESTFREQ: CO10,
    SPECSYS: 'LSRK',
});
cube('conv-vopt.fits', {
    CTYPE3: 'VOPT',
    CUNIT3: 'm/s',
    CRPIX3: 1,
    CRVAL3: 1500000,
    CDELT3: 10000,
    RESTFRQ: CO10,
    SPECSYS: 'BARYCENT',
});
for (const type of ['WAVE', 'AWAV'])
    cube(`conv-${type.toLowerCase()}.fits`, {
        CTYPE3: type,
        CUNIT3: 'm',
        CRPIX3: 1,
        CRVAL3: 6.5e-7,
        CDELT3: 2e-10,
        RESTFRQ: HALPHA,
        SPECSYS: 'BARYCENT',
    });
// Same as conv-wave.fits, but the rest value is given only as RESTWAV.
cube('conv-wave-restwav.fits', {
    CTYPE3: 'WAVE',
    CUNIT3: 'm',
    CRPIX3: 1,
    CRVAL3: 6.5e-7,
    CDELT3: 2e-10,
    RESTWAV: C / HALPHA,
    SPECSYS: 'BARYCENT',
});
// CTYPE suffixes: a FITS non-linear algorithm code and AIPS frame codes.
cube('conv-wave-log.fits', {
    CTYPE3: 'WAVE-LOG',
    CUNIT3: 'm',
    CRPIX3: 1,
    CRVAL3: 6.5e-7,
    CDELT3: 2e-10,
    RESTFRQ: HALPHA,
    SPECSYS: 'BARYCENT',
});
cube('conv-freq-lsr.fits', {
    CTYPE3: 'FREQ-LSR',
    CUNIT3: 'Hz',
    CRPIX3: 1,
    CRVAL3: 1e9,
    CDELT3: -1e6,
    RESTFRQ: 1e9,
});
// Velocity only: no rest frequency, so nothing but the native axis converts.
cube('conv-velo-lsr.fits', {
    CTYPE3: 'VELO-LSR',
    CUNIT3: 'm/s',
    CRPIX3: 1,
    CRVAL3: -10000,
    CDELT3: 5000,
});
cube('conv-no-rest.fits', {
    CTYPE3: 'FREQ',
    CUNIT3: 'Hz',
    CRPIX3: 1,
    CRVAL3: 1e9,
    CDELT3: -1e6,
    SPECSYS: 'LSRK',
});
cube('conv-zero-restfreq.fits', {
    CTYPE3: 'FREQ',
    CUNIT3: 'Hz',
    CRPIX3: 1,
    CRVAL3: 1e9,
    CDELT3: -1e6,
    RESTFREQ: 0,
    SPECSYS: 'LSRK',
});
// Reference-frame conversion: LSRK cube with an observation date and ALMA's
// geocentric position, so LSRD, BARYCENT and TOPOCENT are all offered.
// The source direction (RA 90, Dec 23.4) points away from Earth's orbital
// motion at the March 2024 equinox, giving a large, signed topocentric shift.
image('conv-frame.fits', {
    nz: 5,
    header: {
        ...spatial,
        CRVAL1: 90,
        CRVAL2: 23.4,
        CTYPE3: 'FREQ',
        CUNIT3: 'Hz',
        CRPIX3: 1,
        CRVAL3: 1e9,
        CDELT3: -1e6,
        RESTFRQ: 1e9,
        SPECSYS: 'LSRK',
        'DATE-OBS': '2024-03-20T03:06:00',
        TIMESYS: 'UTC',
        'OBSGEO-X': 2225142.18,
        'OBSGEO-Y': -5440307.37,
        'OBSGEO-Z': -2481029.85,
        BUNIT: 'K',
    },
    value: cubeValue,
});

// High-redshift pair: CO 6-5 and CO 5-4 at z = 2, 31 channels of 20 km/s
// (radio) centred on channel 15, where the radio velocity is c * z / (1 + z).
// Each has a Gaussian line (sigma 3 channels) at channel 15 on a baseline of 1.
for (const [name, rest, amplitude] of [
    ['conv-z2-co65.fits', 691.4730763e9, 6],
    ['conv-z2-co54.fits', 576.2679305e9, 4],
])
    cube(
        name,
        {
            CTYPE3: 'FREQ',
            CUNIT3: 'Hz',
            CRPIX3: 16,
            CRVAL3: rest / 3,
            CDELT3: -(rest * 20000) / C,
            RESTFRQ: rest,
            SPECSYS: 'LSRK',
        },
        31,
        (x, y, z) => 1 + amplitude * Math.exp(-0.5 * ((z - 15) / 3) ** 2),
    );

// ---------------------------------------------------------------------------
// Per-plane beams (CASA BEAMS binary table). 32x32x5 Jy/beam, 1 arcsec pixels,
// radio velocity axis 0, 10, ... 40 km/s. Pixel (x, y, z) = (z + 1)(1 + y/32).
// All beams have PA 0 and the channel 4 beam encloses every other beam.
export const perPlaneBeams = [
    [4, 3],
    [6, 4],
    [3, 2],
    [5, 3.5],
    [7, 5],
];
const beamRows = Buffer.alloc(perPlaneBeams.length * 20);
perPlaneBeams.forEach(([major, minor], channel) => {
    beamRows.writeFloatBE(major, channel * 20);
    beamRows.writeFloatBE(minor, channel * 20 + 4);
    beamRows.writeFloatBE(0, channel * 20 + 8);
    beamRows.writeInt32BE(channel, channel * 20 + 12);
    beamRows.writeInt32BE(0, channel * 20 + 16);
});
const beamsTable = Buffer.concat([
    block([
        card('XTENSION', 'BINTABLE'),
        card('BITPIX', 8),
        card('NAXIS', 2),
        card('NAXIS1', 20),
        card('NAXIS2', perPlaneBeams.length),
        card('PCOUNT', 0),
        card('GCOUNT', 1),
        card('TFIELDS', 5),
        card('EXTNAME', 'BEAMS'),
        card('NCHAN', perPlaneBeams.length),
        card('NPOL', 1),
        card('TTYPE1', 'BMAJ'),
        card('TFORM1', '1E'),
        card('TUNIT1', 'arcsec'),
        card('TTYPE2', 'BMIN'),
        card('TFORM2', '1E'),
        card('TUNIT2', 'arcsec'),
        card('TTYPE3', 'BPA'),
        card('TFORM3', '1E'),
        card('TUNIT3', 'deg'),
        card('TTYPE4', 'CHAN'),
        card('TFORM4', '1J'),
        card('TTYPE5', 'POL'),
        card('TFORM5', '1J'),
    ]),
    pad(beamRows),
]);
image('conv-perplane-beam.fits', {
    nx: 32,
    ny: 32,
    nz: perPlaneBeams.length,
    header: {
        ...spatial,
        CRPIX1: 16,
        CRPIX2: 16,
        CDELT1: -1 / 3600,
        CDELT2: 1 / 3600,
        CTYPE3: 'VRAD',
        CUNIT3: 'm/s',
        CRPIX3: 1,
        CRVAL3: 0,
        CDELT3: 10000,
        RESTFRQ: CO10,
        SPECSYS: 'LSRK',
        BUNIT: 'Jy/beam',
        CASAMBM: true,
    },
    value: (x, y, z) => (z + 1) * (1 + y / 32),
    extra: [beamsTable],
});

// ---------------------------------------------------------------------------
// Time series: three epochs at 16:00:00 UTC on 2026-01-01, -02 and -03, each
// written in a different time scale. TT = UTC + 69.184 s and GPS = UTC + 18 s
// (TAI - UTC = 37 s since 2017).
const epoch = (name, more) =>
    image(name, {
        header: sky('RA---SIN', 'DEC--SIN', 150, 20, {
            RADESYS: 'FK5',
            EQUINOX: 2000,
            ...more,
        }),
        value: (x, y) => ramp(x, y) * (name.includes('utc') ? 1 : 2),
    });
epoch('conv-time-utc.fits', {
    'DATE-OBS': '2026-01-01T16:00:00',
    TIMESYS: 'UTC',
});
epoch('conv-time-tt.fits', {
    'MJD-OBS': 61042 + 2 / 3 + 69.184 / 86400,
    TIMESYS: 'TT',
});
epoch('conv-time-gps.fits', {
    'DATE-OBS': '2026-01-03T16:00:18',
    TIMESYS: 'GPS',
});

// 1, 2 and 3 Jy/beam at 100, 200 and 300 GHz. A constant one-arcsecond
// beam isolates the frequency dependence of the brightness temperature.
image('conv-mask.fits', {
    nz: 3,
    header: {
        ...spatial,
        CTYPE3: 'FREQ',
        CUNIT3: 'Hz',
        CRPIX3: 1,
        CRVAL3: 1e11,
        CDELT3: 1e11,
        RESTFRQ: 2e11,
        SPECSYS: 'LSRK',
        BUNIT: 'Jy/beam',
        BMAJ: 1 / 3600,
        BMIN: 1 / 3600,
        BPA: 0,
    },
    value: (x, y, z) => z + 1,
});

// A circular 10 arcsec source sampled with 1 x 0.5 arcsec pixels.
image('gaussian-rectangular.fits', {
    nx: 120,
    ny: 100,
    header: {
        ...spatial,
        CRPIX1: 61,
        CRPIX2: 51,
        CDELT1: -1 / 3600,
        CDELT2: 0.5 / 3600,
        BUNIT: 'Jy/pixel',
    },
    value: (x, y) =>
        2 *
        Math.exp(-4 * Math.LN2 * (((x - 60) / 10) ** 2 + ((y - 50) / 20) ** 2)),
});

// Same radio velocities in two unit systems. Beam axes are 4" by 3".
const velocity = {
    CTYPE3: 'VRAD',
    CUNIT3: 'm/s',
    CRPIX3: 1,
    CRVAL3: 1e6,
    CDELT3: 1e5,
    SPECSYS: 'LSRK',
};
for (const [name, BUNIT] of [
    ['ms', 'Jy/beam'],
    ['kms', 'Jy/beam'],
    ['area', 'Jy/arcsec^2'],
    ['mega', 'MJy/beam'],
]) {
    image(`conv-intensity-${name}.fits`, {
        nz: 5,
        header: {
            ...spatial,
            ...velocity,
            ...(name === 'kms'
                ? { CUNIT3: 'km/s', CRVAL3: 1000, CDELT3: 100 }
                : {}),
            RESTFRQ: 102e9,
            BMAJ: 4 / 3600,
            BMIN: 3 / 3600,
            BPA: 0,
            BUNIT,
        },
        value: (_x, _y, z) => z + 1,
    });
}
cube(
    'conv-missing-rest.fits',
    {
        ...velocity,
        CTYPE3: 'VELO-LSR',
        CRVAL3: 0,
        CDELT3: 1000,
        OBSFREQ: 1.420406e9,
    },
    5,
    (_x, _y, z) => z + 1,
);
cube('conv-visible.fits', {
    CTYPE3: 'WAVE',
    CUNIT3: 'm',
    CRVAL3: 5e-7,
    CRPIX3: 1,
    CDELT3: 1e-9,
    SPECSYS: 'LSRK',
});
image('conv-frequency-x.fits', {
    nz: 4,
    header: {
        CTYPE1: 'FREQ',
        CUNIT1: 'Hz',
        CRPIX1: 1,
        CRVAL1: 1e9,
        CDELT1: 1e6,
        CTYPE2: 'RA---SIN',
        CUNIT2: 'deg',
        CRPIX2: 8,
        CRVAL2: 150,
        CDELT2: -0.001,
        CTYPE3: 'DEC--SIN',
        CUNIT3: 'deg',
        CRPIX3: 2,
        CRVAL3: 20,
        CDELT3: 0.001,
        SPECSYS: 'LSRK',
        BUNIT: 'K',
    },
    value: ramp,
});
image('conv-quarter-turn.fits', {
    header: {
        ...spatial,
        CRVAL2: 0,
        PC1_1: 0,
        PC1_2: -1,
        PC2_1: 1,
        PC2_2: 0,
        BUNIT: 'K',
    },
    value: ramp,
});

// Blank plane, flat zero plane, then two ramps with a blank row.
// The sharp peak distinguishes a stale profile from the recovered row.
cube('conv-blank-rows.fits', velocity, 4, (x, y, z) => {
    if (z === 0) return NaN;
    if (z === 1) return 0;
    if (y === 7) return NaN;
    return x + y + (x === 5 && y === 6 ? 50 : 0) + 100 * (z - 2);
});

// Increasing frequency reverses the displayed radio velocity bounds.
cube('conv-descending-velocity.fits', {
    ...velocity,
    CRVAL3: 1400000,
    CDELT3: -100000,
    RESTFRQ: 102e9,
});
