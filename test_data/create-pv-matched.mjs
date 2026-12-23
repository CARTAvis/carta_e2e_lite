import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Two images with different pixel sizes, for a PV cut that is drawn on one image and made from the
// other one while they are spatially matched.
// - pv-matched-reference.fits: 400 x 400 pixels of 0.001 deg, one channel. The cut is drawn on it.
// - pv-matched-cube.fits: 100 x 100 pixels of 0.0005 deg, 4 channels. The PV image is made from it.
// Both have the same tangent point, so the mapping is linear: pixel p of the cube is pixel
// 300 + p / 2 of the reference. The cube covers the pixels 300 to 350 of the reference, beyond the
// size of the cube in the pixels of the reference.
// The cube is finer than the reference, because the backend averages the cube over boxes of one
// pixel of the reference along the cut, and a box must hold the center of a cube pixel.
// A cube pixel has the value 100 * channel + x, so a value of the PV image tells the channel and
// the cube column.
export const pvMatched = {
    reference: {
        file: 'pv-matched-reference.fits',
        size: 400,
        cdelt: 0.001,
        crpix: 200.5,
    },
    cube: {
        file: 'pv-matched-cube.fits',
        size: 100,
        cdelt: 0.0005,
        // 1-based. Pixel 0 of the cube is at pixel 300 of the reference.
        crpix: -200,
        channels: 4,
    },
    value: (channel, x) => 100 * channel + x,
};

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

function write(file, size, cdelt, crpix, channels, valueAt) {
    const cards = [
        card('SIMPLE', true),
        card('BITPIX', -32),
        card('NAXIS', 3),
        card('NAXIS1', size),
        card('NAXIS2', size),
        card('NAXIS3', channels),
        card('CTYPE1', 'RA---SIN'),
        card('CTYPE2', 'DEC--SIN'),
        card('CRPIX1', crpix),
        card('CRPIX2', crpix),
        card('CRVAL1', 180),
        card('CRVAL2', -30),
        card('CDELT1', -cdelt),
        card('CDELT2', cdelt),
        card('CUNIT1', 'deg'),
        card('CUNIT2', 'deg'),
        card('CTYPE3', 'FREQ'),
        card('CUNIT3', 'Hz'),
        card('CRPIX3', 1),
        card('CRVAL3', 1e9),
        card('CDELT3', 1e6),
        card('BUNIT', 'Jy/pixel'),
        card('SPECSYS', 'LSRK'),
        'END'.padEnd(80),
    ];
    const header = Buffer.from(
        cards.join('').padEnd(Math.ceil((cards.length * 80) / 2880) * 2880),
    );
    const count = size * size * channels;
    const data = Buffer.alloc(Math.ceil((4 * count) / 2880) * 2880);
    let index = 0;
    for (let c = 0; c < channels; c++)
        for (let y = 0; y < size; y++)
            for (let x = 0; x < size; x++)
                data.writeFloatBE(valueAt(c, x, y), 4 * index++);
    writeFileSync(
        fileURLToPath(new URL(file, import.meta.url)),
        Buffer.concat([header, data]),
    );
}

const { reference, cube, value } = pvMatched;
write(
    reference.file,
    reference.size,
    reference.cdelt,
    reference.crpix,
    1,
    () => 1,
);
write(cube.file, cube.size, cube.cdelt, cube.crpix, cube.channels, (c, x) =>
    value(c, x),
);
