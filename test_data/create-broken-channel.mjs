import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

// A cube with 5 channels of 16 x 16 pixels, compressed with GZIP as one tile for each channel. The
// compressed bytes of channel 2 are damaged, so the file opens but this channel cannot be read. The
// other pixels are 2^channel (1 + y / 16), as those of cube.fits in most columns.
const size = 16;
const channels = 5;
const BROKEN_CHANNEL = 2;

/** A number that FITS must read as one with a decimal point */
const real = (value) => ({ toString: () => value.toFixed(1) });
const card = (key, value) =>
    `${key.padEnd(8)}= ${
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : value === true
              ? 'T'.padStart(20)
              : value === false
                ? 'F'.padStart(20)
                : String(value).padStart(20)
    }`.padEnd(80);
const header = (cards) => {
    const text = [...cards, 'END'.padEnd(80)].join('');
    return Buffer.from(text.padEnd(Math.ceil(text.length / 2880) * 2880));
};
const padded = (data) =>
    Buffer.concat([data, Buffer.alloc((2880 - (data.length % 2880)) % 2880)]);

const tiles = Array.from({ length: channels }, (_, z) => {
    const pixels = Buffer.alloc(4 * size * size);
    for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++)
            pixels.writeFloatBE(2 ** z * (1 + y / 16), 4 * (y * size + x));
    const tile = gzipSync(pixels);
    // Keep the header of GZIP, and damage the data after it.
    if (z === BROKEN_CHANNEL) tile.fill(0xff, 12);
    return tile;
});
// The table has the length and the place of each tile in the heap after it.
const rows = Buffer.alloc(8 * channels);
let place = 0;
tiles.forEach((tile, z) => {
    rows.writeInt32BE(tile.length, 8 * z);
    rows.writeInt32BE(place, 8 * z + 4);
    place += tile.length;
});
const longest = Math.max(...tiles.map((tile) => tile.length));

writeFileSync(
    new URL('broken-channel.fits', import.meta.url),
    Buffer.concat([
        header([
            card('SIMPLE', true),
            card('BITPIX', 8),
            card('NAXIS', 0),
            card('EXTEND', true),
        ]),
        header([
            card('XTENSION', 'BINTABLE'),
            card('BITPIX', 8),
            card('NAXIS', 2),
            card('NAXIS1', 8),
            card('NAXIS2', channels),
            card('PCOUNT', place),
            card('GCOUNT', 1),
            card('TFIELDS', 1),
            card('TTYPE1', 'COMPRESSED_DATA'),
            card('TFORM1', `1PB(${longest})`),
            card('ZIMAGE', true),
            card('ZCMPTYPE', 'GZIP_1'),
            card('ZBITPIX', -32),
            card('ZNAXIS', 3),
            card('ZNAXIS1', size),
            card('ZNAXIS2', size),
            card('ZNAXIS3', channels),
            card('ZTILE1', size),
            card('ZTILE2', size),
            card('ZTILE3', 1),
            card('CTYPE1', 'RA---SIN'),
            card('CTYPE2', 'DEC--SIN'),
            card('CRPIX1', real(8.0)),
            card('CRPIX2', real(8.0)),
            card('CRVAL1', real(180.0)),
            card('CRVAL2', real(-30.0)),
            card('CDELT1', -0.001),
            card('CDELT2', 0.001),
            card('CUNIT1', 'deg'),
            card('CUNIT2', 'deg'),
            card('CTYPE3', 'FREQ'),
            card('CUNIT3', 'Hz'),
            card('CRPIX3', 1.5),
            card('CRVAL3', 1000500000),
            card('CDELT3', 1000000),
            card('BUNIT', 'K'),
            card('SPECSYS', 'LSRK'),
        ]),
        padded(Buffer.concat([rows, ...tiles])),
    ]),
);
