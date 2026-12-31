import { writeFileSync } from 'node:fs';

// outside-sky.fits: a 64x64 SIN image of half the sky, 2 degrees per pixel, for
// tests/OutsideSky.spec.ts. The sky is a disk of radius (180 / pi) / 2 = 28.6
// pixels around pixel (32, 32), so the corners of the image have no world
// coordinate. Pixels outside the disk hold values too, so every profile is whole.
//   value(x, y) = x + y / 100
// outside-sky-60.fits and outside-sky-120.fits are the same image 60 and 120 degrees
// further east. The sky they share with outside-sky.fits ends 30 degrees east and west of
// its middle, and neither shows the center of the other when they are 120 degrees apart.
const size = 64;

const card = (key, value) =>
    `${key.padEnd(8)}= ${
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : String(value === true ? 'T' : value).padStart(20)
    }`.padEnd(80);

function write(name, offset) {
    const cards = [
        card('SIMPLE', true),
        card('BITPIX', -32),
        card('NAXIS', 2),
        card('NAXIS1', size),
        card('NAXIS2', size),
        card('CTYPE1', 'RA---SIN'),
        card('CTYPE2', 'DEC--SIN'),
        card('CRPIX1', 33),
        card('CRPIX2', 33),
        card('CRVAL1', 180 + offset),
        card('CRVAL2', 0),
        card('CDELT1', -2),
        card('CDELT2', 2),
        card('CUNIT1', 'deg'),
        card('CUNIT2', 'deg'),
        card('RADESYS', 'ICRS'),
        card('BUNIT', 'Jy/pixel'),
        'END'.padEnd(80),
    ].join('');
    const header = Buffer.from(
        cards.padEnd(Math.ceil(cards.length / 2880) * 2880),
    );
    const data = Buffer.alloc(Math.ceil((4 * size * size) / 2880) * 2880);
    for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++)
            data.writeFloatBE(x + y / 100, 4 * (y * size + x));
    writeFileSync(
        new URL(name, import.meta.url),
        Buffer.concat([header, data]),
    );
}

write('outside-sky.fits', 0);
write('outside-sky-60.fits', 60);
write('outside-sky-120.fits', 120);
