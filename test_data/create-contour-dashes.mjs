import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Fixture for the dashed-contour export test in Contours.spec.ts.
//
//   contour-dashes.fits : a 96x24 image whose pixel (x, y) holds y. The
//                         contour at level 11.5 is a straight horizontal line
//                         95 pixels long, so its dashes can be measured along
//                         one row of an exported PNG.
const dashImage = { width: 96, height: 24, level: 11.5 };

const card = (key, value) => {
    const text =
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : typeof value === 'boolean'
              ? (value ? 'T' : 'F').padStart(20)
              : (Number.isInteger(value) && !/^(BITPIX|NAXIS)/.test(key)
                    ? `${value}.0`
                    : String(value)
                ).padStart(20);
    return `${key.padEnd(8)}= ${text}`.padEnd(80);
};

const { width, height } = dashImage;
const cards = [
    card('SIMPLE', true),
    card('BITPIX', -32),
    card('NAXIS', 2),
    card('NAXIS1', width),
    card('NAXIS2', height),
    card('CTYPE1', 'RA---SIN'),
    card('CTYPE2', 'DEC--SIN'),
    card('CRPIX1', width / 2),
    card('CRPIX2', height / 2),
    card('CRVAL1', 180),
    card('CRVAL2', -30),
    card('CDELT1', -0.001),
    card('CDELT2', 0.001),
    card('CUNIT1', 'deg'),
    card('CUNIT2', 'deg'),
    card('BUNIT', 'Jy/beam'),
    'END'.padEnd(80),
].join('');
const header = Buffer.from(cards.padEnd(Math.ceil(cards.length / 2880) * 2880));
const data = Buffer.alloc(Math.ceil((width * height * 4) / 2880) * 2880);
for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
        data.writeFloatBE(y, 4 * (y * width + x));
    }
}
writeFileSync(
    fileURLToPath(new URL('contour-dashes.fits', import.meta.url)),
    Buffer.concat([header, data]),
);
