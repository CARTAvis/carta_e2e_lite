import { writeFileSync } from 'node:fs';

// sip.fits: a 200x200 image with SIP distortion of order 5 and no inverse
// distortion, like the calibrated images of JWST NIRCam, for
// tests/OverlayTicks.spec.ts. The pixels are about 0.06 arcsec. Each term of the
// distortion moves the edges of the image by a fraction of a pixel.
//   value(x, y) = x + y / 100
const size = 200;
const order = 5;

const card = (key, value) =>
    `${key.padEnd(8)}= ${
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : String(value === true ? 'T' : value)
                  .toUpperCase()
                  .padStart(20)
    }`.padEnd(80);

const distortion = [];
for (const axis of ['A', 'B']) {
    distortion.push(card(`${axis}_ORDER`, order));
    for (let i = 0; i <= order; i++)
        for (let j = Math.max(0, 2 - i); i + j <= order; j++)
            distortion.push(
                card(`${axis}_${i}_${j}`, 0.01 / size ** (i + j - 1)),
            );
}
const cards = [
    card('SIMPLE', true),
    card('BITPIX', -32),
    card('NAXIS', 2),
    card('NAXIS1', size),
    card('NAXIS2', size),
    card('CTYPE1', 'RA---TAN-SIP'),
    card('CTYPE2', 'DEC--TAN-SIP'),
    card('CRPIX1', size / 2),
    card('CRPIX2', size / 2),
    card('CRVAL1', 180),
    card('CRVAL2', -30),
    card('CUNIT1', 'deg'),
    card('CUNIT2', 'deg'),
    card('CD1_1', -0.000017),
    card('CD1_2', 0.0000017),
    card('CD2_1', 0.0000017),
    card('CD2_2', 0.000017),
    card('RADESYS', 'ICRS'),
    card('BUNIT', 'Jy/pixel'),
    ...distortion,
    'END'.padEnd(80),
].join('');
const header = Buffer.from(cards.padEnd(Math.ceil(cards.length / 2880) * 2880));
const data = Buffer.alloc(Math.ceil((4 * size * size) / 2880) * 2880);
for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++)
        data.writeFloatBE(x + y / 100, 4 * (y * size + x));
writeFileSync(
    new URL('sip.fits', import.meta.url),
    Buffer.concat([header, data]),
);
