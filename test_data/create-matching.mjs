import { writeFileSync } from 'node:fs';

// Fixtures for tests/Matching.spec.ts (prefix `match-`). Every value comes
// from a formula that the spec evaluates again, and every WCS is simple enough
// for the spec to project independently (CAR, AIT, TAN and SIN, no LONPOLE or
// LATPOLE overrides, CRVAL2 = 0 for the wide-field CAR and AIT images so the
// native and celestial spheres coincide).

const card = (key, value) =>
    `${key.padEnd(8)}= ${
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : value === true
              ? 'T'.padStart(20)
              : (Number.isInteger(value) &&
                !/^(BITPIX|NAXIS|PCOUNT|GCOUNT)/.test(key)
                    ? `${value}.0`
                    : String(value)
                ).padStart(20)
    }`.padEnd(80);

// `shape` is [nx, ny, nz?, ns?]; `value(x, y, z, s)` gives the pixel value.
function write(name, keywords, shape, value) {
    const cards = [
        card('SIMPLE', true),
        card('BITPIX', -32),
        card('NAXIS', shape.length),
        ...shape.map((n, i) => card(`NAXIS${i + 1}`, n)),
        ...Object.entries(keywords).map(([k, v]) => card(k, v)),
        'END'.padEnd(80),
    ].join('');
    const header = Buffer.from(
        cards.padEnd(Math.ceil(cards.length / 2880) * 2880),
    );
    const [nx, ny, nz = 1, ns = 1] = shape;
    const data = Buffer.alloc(Math.ceil((nx * ny * nz * ns * 4) / 2880) * 2880);
    let offset = 0;
    for (let s = 0; s < ns; s++)
        for (let z = 0; z < nz; z++)
            for (let y = 0; y < ny; y++)
                for (let x = 0; x < nx; x++, offset += 4)
                    data.writeFloatBE(value(x, y, z, s), offset);
    writeFileSync(
        new URL(name, import.meta.url),
        Buffer.concat([header, data]),
    );
}

const celestial = (type, crval1, crval2, cdelt, crpix = 8) => ({
    CTYPE1: `RA---${type}`,
    CTYPE2: `DEC--${type}`,
    CRPIX1: crpix,
    CRPIX2: crpix,
    CRVAL1: crval1,
    CRVAL2: crval2,
    CDELT1: -cdelt,
    CDELT2: cdelt,
    CUNIT1: 'deg',
    CUNIT2: 'deg',
});
const spectral = {
    CTYPE3: 'FREQ',
    CUNIT3: 'Hz',
    CRPIX3: 1,
    CRVAL3: 1e9,
    CDELT3: -1e9 / 299792.458,
};
const velocity = { RESTFRQ: 1e9, SPECSYS: 'LSRK' };

// Wide-field images. Each pattern is 16 * ((a x + b y + c z) mod 16), so the
// gray level identifies the pixel and neighbours differ by at least 32 levels.
// Pixels stay at or below 2.4 deg: CARTA measures the pixel aspect ratio one
// pixel away from the reference pixel (see the defect fixtures below), and at
// larger steps a CAR or AIT image is then reported as having non-square pixels.
// CAR: 32 x 32 deg, 3 channels (also the wide-field PV source).
write(
    'match-wide-car.fits',
    { ...celestial('CAR', 30, 0, 2), ...spectral, BUNIT: 'K', ...velocity },
    [16, 16, 3],
    (x, y, z) => 16 * ((5 * x + 3 * y + 7 * z) % 16),
);
// AIT: 38.4 x 38.4 deg, centered 10 deg east of the CAR image.
write(
    'match-wide-ait.fits',
    { ...celestial('AIT', 40, 0, 2.4), BUNIT: 'K' },
    [16, 16],
    (x, y) => 16 * ((3 * x + 5 * y) % 16),
);
// TAN: 32 x 32 deg, off the equator; left unmatched, then matched.
write(
    'match-wide-tan.fits',
    { ...celestial('TAN', 36, 12, 2), BUNIT: 'K' },
    [16, 16],
    (x, y) => 16 * ((7 * x + 2 * y) % 16),
);
// Defect fixtures: the same projections with 6 and 5 deg pixels. Their pixels
// are square at the reference pixel but not one pixel north-east of it.
write(
    'match-wide-car-6deg.fits',
    { ...celestial('CAR', 30, 0, 6), BUNIT: 'K' },
    [16, 16],
    (x, y) => 16 * ((5 * x + 3 * y) % 16),
);
write(
    'match-wide-ait-5deg.fits',
    { ...celestial('AIT', 42, 0, 5), BUNIT: 'K' },
    [16, 16],
    (x, y) => 16 * ((3 * x + 5 * y) % 16),
);

// Same sky as cube.fits and catalog-image.fits (SIN, 180/-30), but rotated
// by 30 deg with a PC matrix, with 0.0008 deg pixels and a shifted center. Values are angles in degrees (20 + 4x) for the vector tests.
const rotation = (30 * Math.PI) / 180;
write(
    'match-rotated.fits',
    {
        ...celestial('SIN', 180.001, -29.999, 0.0008, 8.5),
        PC1_1: Math.cos(rotation),
        PC1_2: -Math.sin(rotation),
        PC2_1: Math.sin(rotation),
        PC2_2: Math.cos(rotation),
        BUNIT: 'deg',
    },
    [16, 16],
    (x) => 20 + 4 * x,
);

// Polarization angle (POLA, deg) and polarized intensity (POLI) images on the
// cube.fits grid.
const sinGrid = celestial('SIN', 180, -30, 0.001);
write(
    'match-pola.fits',
    { ...sinGrid, BUNIT: 'deg' },
    [16, 16],
    (x, y) => 10 + 6 * x - 3 * y,
);
// The same sky as match-pola.fits with the east on the right: pixel (x, y)
// shows what pixel (14 - x, y) of match-pola.fits shows.
write(
    'match-mirrored.fits',
    { ...sinGrid, CDELT1: 0.001, BUNIT: 'deg' },
    [16, 16],
    (x, y) => 10 + 6 * (14 - x) - 3 * y,
);
// The same sky as match-pola.fits with the declination on the X axis: pixel
// (x, y) shows what pixel (y, x) of match-pola.fits shows. The cube has the same
// values in both channels.
const declinationFirst = {
    ...sinGrid,
    CTYPE1: sinGrid.CTYPE2,
    CTYPE2: sinGrid.CTYPE1,
    CRVAL1: sinGrid.CRVAL2,
    CRVAL2: sinGrid.CRVAL1,
    CDELT1: sinGrid.CDELT2,
    CDELT2: sinGrid.CDELT1,
    BUNIT: 'deg',
};
write(
    'match-dec-first.fits',
    declinationFirst,
    [16, 16],
    (x, y) => 10 + 6 * y - 3 * x,
);
write(
    'match-dec-first-cube.fits',
    { ...declinationFirst, ...spectral, ...velocity },
    [16, 16, 2],
    (x, y) => 10 + 6 * y - 3 * x,
);
// The same three grids with a beam of 6 x 2 pixels and a position angle of 30 deg.
const beam = { BMAJ: 0.006, BMIN: 0.002, BPA: 30, BUNIT: 'Jy/beam' };
for (const [name, grid] of [
    ['match-beam.fits', sinGrid],
    ['match-beam-mirrored.fits', { ...sinGrid, CDELT1: 0.001 }],
    ['match-beam-dec-first.fits', declinationFirst],
])
    write(name, { ...grid, ...beam }, [16, 16], (x) => x);
write(
    'match-poli.fits',
    { ...sinGrid, BUNIT: 'K' },
    [16, 16],
    (x, y) => 0.1 + 0.05 * x + 0.02 * y,
);

// Stokes line cube: 3 channels x IQUV. Polarization angle psi = 15 + 25z + 3x
// deg and fraction p = 0.2 + 0.02y, so PA turns with channel.
write(
    'match-iquv-line.fits',
    {
        ...sinGrid,
        ...spectral,
        CTYPE4: 'STOKES',
        CRPIX4: 1,
        CRVAL4: 1,
        CDELT4: 1,
        BUNIT: 'K',
        ...velocity,
    },
    [16, 16, 3, 4],
    (x, y, z, s) => {
        const psi = ((15 + 25 * z + 3 * x) * Math.PI) / 180;
        const p = 0.2 + 0.02 * y;
        return [2, p * Math.cos(2 * psi), p * Math.sin(2 * psi), 0.01][s];
    },
);

// Region files for loading onto the reference or the matched image. Both
// describe a rectangle and a point; the world file in ICRS degrees, the pixel
// file in 0-based CRTF pixels.
writeFileSync(
    new URL('match-world.crtf', import.meta.url),
    [
        '#CRTFv0',
        'centerbox [[179.998deg, -29.997deg], [10arcsec, 7.2arcsec]], coord=ICRS',
        'symbol [[180.003deg, -30.002deg], .], coord=ICRS',
    ].join('\n') + '\n',
);
writeFileSync(
    new URL('match-pixel.crtf', import.meta.url),
    [
        '#CRTFv0',
        'centerbox [[4pix, 10pix], [3pix, 2pix]]',
        'symbol [[11pix, 5pix], .]',
    ].join('\n') + '\n',
);
