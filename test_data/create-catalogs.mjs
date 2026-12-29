import { mkdirSync, writeFileSync } from 'node:fs';

// FITS binary-table catalog for RegionsAndCatalogs.spec.ts. All lite catalog
// fixtures were VOTable or XML; this one goes through the backend's cfitsio
// reader (Table::ConstructFromFITS).
//
// The sources sit at chosen 0-based pixels of cube.fits (16x16 SIN, CRPIX 8
// (1-based), CRVAL 180/-30, CDELT 0.001 deg). RA/DEC are written in degrees
// from the inverse SIN projection below, so a test can project them back to
// the same pixels independently of CARTA. The last row is far off the image.
export const catalogSources = [
    { name: 'Src-A', x: 3, y: 4, flux: 1.5, major: 2, kind: 'star', id: 101 },
    { name: 'Src-B', x: 12, y: 5, flux: 3, major: 4, kind: 'gal', id: 102 },
    { name: 'Src-C', x: 8, y: 11, flux: 4.5, major: 6, kind: 'star', id: 103 },
    { name: 'Src-D', x: 3, y: 12, flux: 6, major: 8, kind: 'qso', id: 104 },
    { name: 'Src-E', x: 13, y: 13, flux: 7.5, major: 10, kind: 'gal', id: 105 },
    { name: 'Src-Far', x: 60, y: 8, flux: 9, major: 12, kind: 'star', id: 106 },
];

const rad = Math.PI / 180;
const [ra0, dec0, cdelt, crpix0] = [180, -30, 0.001, 7];
// Inverse SIN projection: 0-based pixel -> (RA, Dec) in degrees.
export function world(px, py) {
    const l = -(px - crpix0) * cdelt * rad;
    const m = (py - crpix0) * cdelt * rad;
    const n = Math.sqrt(1 - l * l - m * m);
    const d0 = dec0 * rad;
    const ra = ra0 + Math.atan2(l, n * Math.cos(d0) - m * Math.sin(d0)) / rad;
    const dec = Math.asin(m * Math.cos(d0) + n * Math.sin(d0)) / rad;
    return [ra, dec];
}

// Header card. Structural integer keywords (BITPIX, NAXIS*, PCOUNT, GCOUNT,
// TFIELDS) stay integers; other numbers would be written with ".0".
const card = (key, value) => {
    const text =
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : typeof value === 'boolean'
              ? (value ? 'T' : 'F').padStart(20)
              : (Number.isInteger(value) &&
                !/^(BITPIX|NAXIS|PCOUNT|GCOUNT|TFIELDS)/.test(key)
                    ? `${value}.0`
                    : String(value)
                ).padStart(20);
    return `${key.padEnd(8)}= ${text}`.padEnd(80);
};
const block = (cards, fill = ' ') => {
    const text = [...cards, 'END'.padEnd(80)].join('');
    return Buffer.from(text.padEnd(Math.ceil(text.length / 2880) * 2880, fill));
};

// name, TFORM, byte width, unit, description, writer
const columns = [
    [
        'NAME',
        '8A',
        8,
        '',
        'Source name',
        (b, o, s) => b.write(s.name.padEnd(8), o, 'ascii'),
    ],
    [
        'RA',
        '1D',
        8,
        'deg',
        'Right ascension (J2000)',
        (b, o, s) => b.writeDoubleBE(world(s.x, s.y)[0], o),
    ],
    [
        'DEC',
        '1D',
        8,
        'deg',
        'Declination (J2000)',
        (b, o, s) => b.writeDoubleBE(world(s.x, s.y)[1], o),
    ],
    [
        'FLUX',
        '1E',
        4,
        'mJy',
        'Peak flux',
        (b, o, s) => b.writeFloatBE(s.flux, o),
    ],
    [
        'MAJOR',
        '1E',
        4,
        'arcsec',
        'Major axis',
        (b, o, s) => b.writeFloatBE(s.major, o),
    ],
    [
        'KIND',
        '4A',
        4,
        '',
        'Source class',
        (b, o, s) => b.write(s.kind.padEnd(4), o, 'ascii'),
    ],
    ['ID', '1J', 4, '', 'Catalog number', (b, o, s) => b.writeInt32BE(s.id, o)],
];
const primary = block([
    card('SIMPLE', true),
    card('BITPIX', 8),
    card('NAXIS', 0),
    card('EXTEND', true),
]);
// Write an empty primary HDU and one BINTABLE of these columns and rows.
function writeCatalog(file, extname, columns, rows) {
    const rowBytes = columns.reduce((sum, c) => sum + c[2], 0);

    const tableHeader = block([
        card('XTENSION', 'BINTABLE'),
        card('BITPIX', 8),
        card('NAXIS', 2),
        card('NAXIS1', rowBytes),
        card('NAXIS2', rows.length),
        card('PCOUNT', 0),
        card('GCOUNT', 1),
        card('TFIELDS', columns.length),
        ...columns.flatMap(([name, form, , unit, comment], i) => [
            card(`TTYPE${i + 1}`, name),
            card(`TFORM${i + 1}`, form),
            ...(unit ? [card(`TUNIT${i + 1}`, unit)] : []),
            card(`TCOMM${i + 1}`, comment),
        ]),
        card('EXTNAME', extname),
        card('RADESYS', 'FK5'),
        card('EQUINOX', 2000),
    ]);
    const data = Buffer.alloc(
        Math.ceil((rowBytes * rows.length) / 2880) * 2880,
    );
    rows.forEach((source, row) => {
        let offset = row * rowBytes;
        for (const [, , width, , , write] of columns) {
            write(data, offset, source);
            offset += width;
        }
    });
    writeFileSync(
        new URL(file, dir),
        Buffer.concat([primary, tableHeader, data]),
    );
}

const dir = new URL('catalogs/', import.meta.url);
mkdirSync(dir, { recursive: true });
writeCatalog('cat-sources.fits', 'SOURCES', columns, catalogSources);

// 64-bit integer columns with IDs that a double cannot hold, for
// RegionsAndCatalogs.spec.ts. Neighboring IDs differ by 1, so rounding makes
// them equal. The 120 rows take three chunks of 50 rows to load. LATE_ID has
// small integers in the first chunk and large ones after it. COUNT has only
// ordinary integers.
const idBase = 3462352802052894000n;
const idRows = Array.from({ length: 120 }, (_, i) => ({
    x: 2 + (i % 12),
    y: 2 + Math.floor(i / 12),
    sourceId: idBase + BigInt((i * 37) % 120),
    lateId: i < 60 ? BigInt(i) : idBase + BigInt(i),
    count: BigInt(2 * i),
}));
const int64Column = (name, comment, key) => [
    name,
    '1K',
    8,
    '',
    comment,
    (b, o, s) => b.writeBigInt64BE(s[key], o),
];
writeCatalog(
    'cat-int64.fits',
    'IDS',
    [
        ...columns.filter(([name]) => name === 'RA' || name === 'DEC'),
        int64Column('SOURCE_ID', 'Large IDs', 'sourceId'),
        int64Column('LATE_ID', 'Large IDs from row 60', 'lateId'),
        int64Column('COUNT', 'Ordinary integers', 'count'),
    ],
    idRows,
);
