import { writeFileSync } from 'node:fs';

import { world } from './create-catalogs.mjs';

// Files for the tests of numbers with more digits than a 32-bit float has.

const card = (key, value) =>
    `${key.padEnd(8)}= ${
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : (value === true ? 'T' : String(value)).padStart(20)
    }`.padEnd(80);
const pad = (data, fill) =>
    Buffer.concat([
        data,
        Buffer.alloc((2880 - (data.length % 2880)) % 2880, fill),
    ]);

/** Writes an image of 16 x 16 pixels with the sky of cube.fits, and a frequency axis if it has more than one channel. */
function writeImage(name, bitpix, unit, valueAt, channels = 1) {
    const header = [
        card('SIMPLE', true),
        card('BITPIX', bitpix),
        card('NAXIS', channels > 1 ? 3 : 2),
        card('NAXIS1', 16),
        card('NAXIS2', 16),
        ...(channels > 1 ? [card('NAXIS3', channels)] : []),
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
        ...(channels > 1
            ? [
                  card('CTYPE3', 'FREQ'),
                  card('CRPIX3', 1),
                  card('CRVAL3', 1e9),
                  card('CDELT3', 1e6),
                  card('CUNIT3', 'Hz'),
                  card('RESTFRQ', 1e9),
                  card('SPECSYS', 'LSRK'),
              ]
            : []),
        card('BUNIT', unit),
        'END'.padEnd(80),
    ].join('');
    const bytes = -bitpix / 8;
    const data = Buffer.alloc(channels * 16 * 16 * bytes);
    for (let z = 0; z < channels; z++)
        for (let y = 0; y < 16; y++)
            for (let x = 0; x < 16; x++) {
                const place = bytes * (16 * (16 * z + y) + x);
                const value = valueAt(x, y, z);
                if (bitpix === -64) data.writeDoubleBE(value, place);
                else data.writeFloatBE(value, place);
            }
    writeFileSync(
        new URL(name, import.meta.url),
        Buffer.concat([pad(Buffer.from(header), ' '), pad(data, 0)]),
    );
}

// Dates that differ by 0.001 d from pixel to pixel. A 32-bit float has steps of 0.004 d here.
writeImage(
    'dates-64bit.fits',
    -64,
    'd',
    (x, y) => (59000500 + x + 16 * y) / 1000,
);
// The same dates in five channels, which are up to 0.007 d later.
const channelDelays = [0, 3, 1, 7, 2];
writeImage(
    'dates-64bit-cube.fits',
    -64,
    'd',
    (x, y, z) => (59000500 + x + 16 * y + channelDelays[z]) / 1000,
    channelDelays.length,
);
// Eight values, 0.02 apart, that are large compared with their differences.
writeImage(
    'offset-32bit.fits',
    -32,
    'K',
    (x, y) => 230.5 + 0.02 * ((x + 3 * y) % 8),
);

// IDs that are the same number as a 64-bit float, and dates one minute apart.
const rows = [
    ['Second', 3, 4, '5853498713190525697'],
    ['Small', 12, 4, '42'],
    ['Third', 8, 8, '5853498713190525698'],
    ['First', 3, 12, '5853498713190525696'],
    ['Negative', 12, 12, '-5853498713190525697'],
];
writeFileSync(
    new URL('catalogs/catalog-64bit.vot', import.meta.url),
    `<?xml version="1.0" encoding="UTF-8"?>
<VOTABLE version="1.4" xmlns="http://www.ivoa.net/xml/VOTable/v1.3"><RESOURCE>
<COOSYS ID="J2000" system="ICRS"/>
<TABLE name="sources">
<FIELD name="Name" datatype="char" arraysize="*"/>
<FIELD name="RAJ2000" datatype="double" unit="deg" ucd="pos.eq.ra;meta.main" ref="J2000"/>
<FIELD name="DEJ2000" datatype="double" unit="deg" ucd="pos.eq.dec;meta.main" ref="J2000"/>
<FIELD name="ID" datatype="long"/>
<FIELD name="Date" datatype="double" unit="d"/>
<DATA><TABLEDATA>
${rows
    .map(
        ([name, x, y, id], minute) =>
            `<TR>${[name, ...world(x, y), id, 2459000.5 + minute / 1440]
                .map((value) => `<TD>${value}</TD>`)
                .join('')}</TR>`,
    )
    .join('\n')}
</TABLEDATA></DATA></TABLE></RESOURCE></VOTABLE>
`,
);
