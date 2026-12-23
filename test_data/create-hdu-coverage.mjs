import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// A FITS file with two image HDUs, like a map with its coverage map. HDU 0 is a source on a
// ripple, and HDU 1 ("coverage") is a smooth gradient with a different pattern, so that the two
// images do not look alike.
const width = 96;
const height = 96;

function card(key, value) {
    const encoded =
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : typeof value === 'boolean'
              ? value
                  ? 'T'
                  : 'F'
              : String(value);
    return `${key.padEnd(8)}= ${typeof value === 'string' ? encoded : encoded.padStart(20)}`.padEnd(
        80,
    );
}

function block(text) {
    return Buffer.from(text.padEnd(Math.ceil(text.length / 2880) * 2880));
}

function hdu(first, extName, value) {
    const values = {
        ...(first ? { SIMPLE: true } : { XTENSION: 'IMAGE' }),
        BITPIX: -32,
        NAXIS: 2,
        NAXIS1: width,
        NAXIS2: height,
        ...(first ? { EXTEND: true } : { PCOUNT: 0, GCOUNT: 1 }),
        ...(extName ? { EXTNAME: extName } : {}),
        BUNIT: 'Jy/beam',
        CTYPE1: 'RA---SIN',
        CTYPE2: 'DEC--SIN',
        CRPIX1: (width + 1) / 2,
        CRPIX2: (height + 1) / 2,
        CRVAL1: 83.8221,
        CRVAL2: -5.3911,
        CDELT1: -2.0e-4,
        CDELT2: 2.0e-4,
        CUNIT1: 'deg',
        CUNIT2: 'deg',
    };
    const cards = Object.entries(values).map(([key, v]) => card(key, v));
    cards.push('END'.padEnd(80));
    const pixels = Buffer.alloc(Math.ceil((width * height * 4) / 2880) * 2880);
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++)
            pixels.writeFloatBE(value(x, y), 4 * (y * width + x));
    return Buffer.concat([block(cards.join('')), pixels]);
}

const map = (x, y) => {
    const dx = (x - width * 0.4) / 9;
    const dy = (y - height * 0.55) / 13;
    return (
        30 * Math.exp(-(dx * dx + dy * dy) / 2) +
        3 * Math.sin(x / 5) * Math.cos(y / 7)
    );
};
const coverage = (x, y) => 5 + (25 * (x + 2 * y)) / (3 * width);

const output = Buffer.concat([
    hdu(true, '', map),
    hdu(false, 'coverage', coverage),
]);
writeFileSync(
    fileURLToPath(new URL('hdu-coverage.fits', import.meta.url)),
    output,
);
console.log(`hdu-coverage.fits: ${output.length} bytes`);
