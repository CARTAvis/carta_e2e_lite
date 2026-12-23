import { writeFileSync } from 'node:fs';

// Two adjacent pixels above level 1 form one seven-vertex loop. Unequal
// neighbors produce distinct interpolation fractions on the upper and lower edges.
const size = 16;
const header = [
    'SIMPLE  =                    T',
    'BITPIX  =                  -32',
    'NAXIS   =                    2',
    'NAXIS1  =                   16',
    'NAXIS2  =                   16',
    "CTYPE1  = 'RA---SIN'",
    "CTYPE2  = 'DEC--SIN'",
    'CRPIX1  =                  8.0',
    'CRPIX2  =                  8.0',
    'CRVAL1  =                180.0',
    'CRVAL2  =                -30.0',
    'CDELT1  =               -0.001',
    'CDELT2  =                0.001',
    'END',
]
    .map((card) => card.padEnd(80))
    .join('')
    .padEnd(2880);

const data = Buffer.alloc(2880);
for (let offset = 0; offset < size * size * 4; offset += 4) {
    data.writeFloatBE(-12, offset);
}
for (const [x, y, value] of [
    [5, 9, 4],
    [6, 9, 4],
    [5, 8, -8],
    [6, 8, -5],
    [6, 10, -5],
]) {
    data.writeFloatBE(value, 4 * (y * size + x));
}
writeFileSync(
    new URL('contour-loop.fits', import.meta.url),
    Buffer.concat([Buffer.from(header), data]),
);
