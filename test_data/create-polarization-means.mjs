import { writeFileSync } from 'node:fs';

// A cube with 3 channels and the Stokes planes I, Q and U. Only two pixels have a polarization, so that
// the two means of a computed polarization over them differ. In channel z, times z + 1:
//   (7, 8): Q = 6, U = 0    (8, 8): Q = 0, U = 8
// The linear polarization is 6 and 8, so its mean is 7. The mean Q is 3 and the mean U is 4, so the
// polarization of the mean components is 5. I is 10 everywhere.
const size = 16;
const channels = 3;
const card = (key, value) =>
    `${key.padEnd(8)}= ${
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : value === true
              ? 'T'.padStart(20)
              : (Number.isInteger(value) && !/^(BITPIX|NAXIS)/.test(key)
                    ? `${value}.0`
                    : String(value)
                ).padStart(20)
    }`.padEnd(80);
const cards = [
    card('SIMPLE', true),
    card('BITPIX', -32),
    card('NAXIS', 4),
    card('NAXIS1', size),
    card('NAXIS2', size),
    card('NAXIS3', channels),
    card('NAXIS4', 3),
    card('CTYPE1', 'RA---SIN'),
    card('CTYPE2', 'DEC--SIN'),
    card('CRPIX1', 8),
    card('CRPIX2', 8),
    card('CRVAL1', 180),
    card('CRVAL2', -30),
    card('CDELT1', -0.001),
    card('CDELT2', 0.001),
    card('CUNIT1', 'deg'),
    card('CUNIT2', 'deg'),
    card('CTYPE3', 'FREQ'),
    card('CUNIT3', 'Hz'),
    card('CRPIX3', 1),
    card('CRVAL3', 1e9),
    card('CDELT3', 1e6),
    card('CTYPE4', 'STOKES'),
    card('CRPIX4', 1),
    card('CRVAL4', 1),
    card('CDELT4', 1),
    card('BUNIT', 'Jy/pixel'),
    card('SPECSYS', 'LSRK'),
    'END'.padEnd(80),
];
const header = Buffer.from(
    cards.join('').padEnd(Math.ceil((cards.length * 80) / 2880) * 2880),
);
const count = size * size * channels * 3;
const data = Buffer.alloc(Math.ceil((4 * count) / 2880) * 2880);
let index = 0;
for (let s = 0; s < 3; s++)
    for (let z = 0; z < channels; z++)
        for (let y = 0; y < size; y++)
            for (let x = 0; x < size; x++) {
                const value =
                    s === 0
                        ? 10
                        : s === 1 && x === 7 && y === 8
                          ? 6
                          : s === 2 && x === 8 && y === 8
                            ? 8
                            : 0;
                data.writeFloatBE(value * (z + 1), 4 * index++);
            }
writeFileSync(
    new URL('polarization-means.fits', import.meta.url),
    Buffer.concat([header, data]),
);
