import { writeFileSync } from 'node:fs';

// A source with the shape of the beam, at a position angle of 30 degrees from the north to the east, in two channels of 60 x 60 pixels of 1 arcsec.
//   beam-plain  : the north is up and the east to the left, so the beam goes from the lower right to the upper left
//   beam-turned : the same sky, turned by 60 degrees clockwise
//   beam-flipped: the north is up and the east to the right
const SIZE = 60;
const [MAJOR, MINOR, ANGLE] = [12, 5, Math.PI / 6];

const card = (key, value) =>
    `${key.padEnd(8)}= ${
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : (value === true ? 'T' : String(value)).padStart(20)
    }`.padEnd(80);

/** `matrix` has the PC matrix, and `raStep` is the size of a pixel along the right ascension in arcsec. */
function write(name, [pc11, pc12, pc21, pc22], raStep) {
    const cards = {
        SIMPLE: true,
        BITPIX: -32,
        NAXIS: 3,
        NAXIS1: SIZE,
        NAXIS2: SIZE,
        NAXIS3: 2,
        CTYPE1: 'RA---SIN',
        CRVAL1: 150,
        CDELT1: raStep / 3600,
        CRPIX1: SIZE / 2 + 1,
        CUNIT1: 'deg',
        CTYPE2: 'DEC--SIN',
        CRVAL2: 40,
        CDELT2: 1 / 3600,
        CRPIX2: SIZE / 2 + 1,
        CUNIT2: 'deg',
        CTYPE3: 'FREQ',
        CRVAL3: 1e9,
        CDELT3: 1e6,
        CRPIX3: 1,
        CUNIT3: 'Hz',
        PC1_1: pc11,
        PC1_2: pc12,
        PC2_1: pc21,
        PC2_2: pc22,
        RADESYS: 'ICRS',
        SPECSYS: 'LSRK',
        BUNIT: 'Jy/beam',
        BMAJ: MAJOR / 3600,
        BMIN: MINOR / 3600,
        BPA: 30,
    };
    const header = [
        ...Object.entries(cards).map(([key, value]) => card(key, value)),
        'END'.padEnd(80),
    ].join('');
    const data = Buffer.alloc(Math.ceil((SIZE * SIZE * 8) / 2880) * 2880);
    for (let i = 0; i < SIZE * SIZE * 2; i++) {
        const x = (i % SIZE) - SIZE / 2;
        const y = (Math.floor(i / SIZE) % SIZE) - SIZE / 2;
        const east = raStep * (pc11 * x + pc12 * y);
        const north = pc21 * x + pc22 * y;
        const along = east * Math.sin(ANGLE) + north * Math.cos(ANGLE);
        const across = east * Math.cos(ANGLE) - north * Math.sin(ANGLE);
        const square = (along / MAJOR) ** 2 + (across / MINOR) ** 2;
        data.writeFloatBE(Math.exp(-4 * Math.LN2 * square), 4 * i);
    }
    writeFileSync(
        new URL(name, import.meta.url),
        Buffer.concat([
            Buffer.from(header.padEnd(Math.ceil(header.length / 2880) * 2880)),
            data,
        ]),
    );
}

const [cos, sin] = [Math.cos(Math.PI / 3), Math.sin(Math.PI / 3)];
write('beam-plain.fits', [1, 0, 0, 1], -1);
write('beam-turned.fits', [cos, -sin, sin, cos], -1);
write('beam-flipped.fits', [1, 0, 0, 1], 1);
