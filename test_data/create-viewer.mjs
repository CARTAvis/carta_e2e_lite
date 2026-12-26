import { writeFileSync } from 'node:fs';

// Beam fixtures for the channel-map beam tests in ViewerWorkspace.spec.ts.
// Both are 16x16x4 SIN cubes on the cube.fits grid (CDELT = 0.001 deg =
// 3.6 arcsec), so a beam size in arcsec divided by 3.6 is its size in pixels.
// Channel z holds (z + 1) * (1 + y / 16), so every panel renders differently.
//
//   view-beam.fits  : one header beam, BMAJ 21.6" (6 px), BMIN 10.8" (3 px),
//                     BPA 30 deg.
//   view-beams.fits : a per-plane BEAMS table (CASAMBM = T). Channel z has
//                     BMAJ (3 + z) * 3.6", BMIN 7.2" (2 px), BPA 0 deg, so the
//                     panels draw beams 3, 4, 5 and 6 px long.
const channels = 4;
const pixelArcsec = 3.6;
export const viewBeam = { major: 6, minor: 3, pa: 30 };
export const viewBeams = Array.from({ length: channels }, (_, z) => ({
    major: 3 + z,
    minor: 2,
    pa: 0,
}));

const card = (key, value) => {
    const text =
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : typeof value === 'boolean'
              ? (value ? 'T' : 'F').padStart(20)
              : (Number.isInteger(value) &&
                !/^(BITPIX|NAXIS|PCOUNT|GCOUNT|TFIELDS|NCHAN|NPOL)/.test(key)
                    ? `${value}.0`
                    : String(value)
                ).padStart(20);
    return `${key.padEnd(8)}= ${text}`.padEnd(80);
};
const block = (cards) => {
    const text = [...cards, 'END'.padEnd(80)].join('');
    return Buffer.from(text.padEnd(Math.ceil(text.length / 2880) * 2880));
};
const pad = (buffer) =>
    Buffer.concat([
        buffer,
        Buffer.alloc(Math.ceil(buffer.length / 2880) * 2880 - buffer.length),
    ]);

const primary = (extra) =>
    block([
        card('SIMPLE', true),
        card('BITPIX', -32),
        card('NAXIS', 3),
        card('NAXIS1', 16),
        card('NAXIS2', 16),
        card('NAXIS3', channels),
        ...(extra.extend ? [card('EXTEND', true)] : []),
        card('CTYPE1', extra.car ? 'RA---CAR' : 'RA---SIN'),
        card('CTYPE2', extra.car ? 'DEC--CAR' : 'DEC--SIN'),
        card('CRPIX1', 8.0),
        card('CRPIX2', 8.0),
        card('CRVAL1', 180.0),
        card('CRVAL2', -30.0),
        card('CDELT1', extra.car ? -0.00125 : -0.001),
        card('CDELT2', 0.001),
        card('CUNIT1', 'deg'),
        card('CUNIT2', 'deg'),
        card('CTYPE3', 'FREQ'),
        card('CUNIT3', 'Hz'),
        card('CRPIX3', 1.0),
        card('CRVAL3', 1e9),
        card('CDELT3', -1e9 / 299792.458),
        card('RESTFRQ', 1e9),
        card('SPECSYS', 'LSRK'),
        card('BUNIT', 'Jy/beam'),
        ...extra.cards,
    ]);

const cubeData = () => {
    const data = Buffer.alloc(16 * 16 * channels * 4);
    for (let z = 0; z < channels; z++)
        for (let y = 0; y < 16; y++)
            for (let x = 0; x < 16; x++)
                data.writeFloatBE(
                    (z + 1) * (1 + y / 16),
                    4 * ((z * 16 + y) * 16 + x),
                );
    return pad(data);
};

writeFileSync(
    new URL('view-beam.fits', import.meta.url),
    Buffer.concat([
        primary({
            cards: [
                card('BMAJ', (viewBeam.major * pixelArcsec) / 3600),
                card('BMIN', (viewBeam.minor * pixelArcsec) / 3600),
                card('BPA', viewBeam.pa),
            ],
        }),
        cubeData(),
    ]),
);

// CAR with pixels 25% wider than tall. The bright off-center column
// makes horizontal registration visible when resizing the viewer.
const carData = cubeData();
for (let y = 0; y < 16; y++) carData.writeFloatBE(3, 4 * (16 * y + 5));
writeFileSync(
    new URL('view-car.fits', import.meta.url),
    Buffer.concat([primary({ car: true, cards: [] }), carData]),
);

// BEAMS binary table: BMAJ, BMIN, BPA (float32), CHAN, POL (int32); 20 bytes per row.
const rowBytes = 20;
const table = Buffer.alloc(rowBytes * channels);
viewBeams.forEach((beam, z) => {
    const row = z * rowBytes;
    table.writeFloatBE(beam.major * pixelArcsec, row);
    table.writeFloatBE(beam.minor * pixelArcsec, row + 4);
    table.writeFloatBE(beam.pa, row + 8);
    table.writeInt32BE(z, row + 12);
    table.writeInt32BE(0, row + 16);
});
const beamsHeader = block([
    card('XTENSION', 'BINTABLE'),
    card('BITPIX', 8),
    card('NAXIS', 2),
    card('NAXIS1', rowBytes),
    card('NAXIS2', channels),
    card('PCOUNT', 0),
    card('GCOUNT', 1),
    card('TFIELDS', 5),
    card('TTYPE1', 'BMAJ'),
    card('TFORM1', '1E'),
    card('TUNIT1', 'arcsec'),
    card('TTYPE2', 'BMIN'),
    card('TFORM2', '1E'),
    card('TUNIT2', 'arcsec'),
    card('TTYPE3', 'BPA'),
    card('TFORM3', '1E'),
    card('TUNIT3', 'deg'),
    card('TTYPE4', 'CHAN'),
    card('TFORM4', '1J'),
    card('TTYPE5', 'POL'),
    card('TFORM5', '1J'),
    card('EXTNAME', 'BEAMS'),
    card('NCHAN', channels),
    card('NPOL', 1),
]);
writeFileSync(
    new URL('view-beams.fits', import.meta.url),
    Buffer.concat([
        primary({ extend: true, cards: [card('CASAMBM', true)] }),
        cubeData(),
        beamsHeader,
        pad(table),
    ]),
);
