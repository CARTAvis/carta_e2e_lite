import { execFileSync } from 'node:child_process';
import {
    existsSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

// Fixtures for tests/FileFormats.spec.ts (prefix fmt-).
//
// fmt-ramp.fits        16x16x3 float cube, pixel (x, y, z) = (z + 1) * (x + 16 * y + 1) / 16
//                      (exact in float32), SIN RA/Dec (FK5 J2000) + FREQ
//                      (1 GHz + 1 MHz per channel, LSRK), BUNIT K.
// fmt-ramp.fits.gz     gzip of fmt-ramp.fits (node zlib: no file name, mtime 0).
// fmt-ramp.fits.fz     fpack tile compression of fmt-ramp.fits: GZIP_1 with -q 0
//                      (lossless, no dithering) and -C (no checksum/date), so the
//                      output is byte-for-byte reproducible.
// fmt-sci-notation.fits  16x16x3 cube whose numeric WCS cards use E/e exponents
//                      (1.5E+09, -5e-05, 5.0E-05) plus an undefined-value card
//                      (OBSERVER=) and an empty string card (OBJECT = '').
// fmt-sci-d-exponent.fits  The same header written with FORTRAN D exponents
//                      (1.5D+09, -5.0D-05), which the FITS standard allows.
// Both header fixtures share the pixel formula of fmt-ramp.fits.
const here = (name) => new URL(name, import.meta.url);

const card = (key, value, comment) => {
    let text;
    if (value === undefined) text = '';
    else if (typeof value === 'string')
        text =
            value === '' ? "''".padEnd(20) : `'${value.padEnd(8)}'`.padEnd(20);
    else if (typeof value === 'boolean')
        text = (value ? 'T' : 'F').padStart(20);
    else if (typeof value === 'object') text = value.raw.padStart(20);
    else
        text = (
            Number.isInteger(value) && !/^(BITPIX|NAXIS)/.test(key)
                ? `${value}.0`
                : String(value)
        ).padStart(20);
    const body = `${key.padEnd(8)}= ${text}`;
    return (comment ? `${body.padEnd(31)}/ ${comment}` : body).padEnd(80);
};
const block = (cards) => {
    const text = [...cards, 'END'.padEnd(80)].join('');
    return Buffer.from(text.padEnd(Math.ceil(text.length / 2880) * 2880));
};
const raw = (text) => ({ raw: text });

export const rampValue = (x, y, z) => ((z + 1) * (x + 16 * y + 1)) / 16;
function rampData() {
    const data = Buffer.alloc(Math.ceil((16 * 16 * 3 * 4) / 2880) * 2880);
    for (let z = 0; z < 3; z++)
        for (let y = 0; y < 16; y++)
            for (let x = 0; x < 16; x++)
                data.writeFloatBE(
                    rampValue(x, y, z),
                    4 * ((z * 16 + y) * 16 + x),
                );
    return data;
}

const axes = [
    card('SIMPLE', true),
    card('BITPIX', -32),
    card('NAXIS', 3),
    card('NAXIS1', 16),
    card('NAXIS2', 16),
    card('NAXIS3', 3),
];

const ramp = Buffer.concat([
    block([
        ...axes,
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
        card('RADESYS', 'FK5'),
        card('EQUINOX', 2000),
        card('CTYPE3', 'FREQ'),
        card('CUNIT3', 'Hz'),
        card('CRPIX3', 1),
        card('CRVAL3', 1e9),
        card('CDELT3', 1e6),
        card('RESTFRQ', 1e9),
        card('SPECSYS', 'LSRK'),
        card('BUNIT', 'K'),
    ]),
    rampData(),
]);
writeFileSync(here('fmt-ramp.fits'), ramp);
// The same, but (4, 12, 0) is infinite, (12, 12, 0) is -infinite and (4, 4, 0) is NaN
const infinite = Buffer.from(ramp);
for (const [x, y, value] of [
    [4, 12, Infinity],
    [12, 12, -Infinity],
    [4, 4, NaN],
])
    infinite.writeFloatBE(
        value,
        ramp.length - rampData().length + 4 * (x + 16 * y),
    );
writeFileSync(here('fmt-infinite.fits'), infinite);
// The same in the projection TAN, with zeros for the reference point (PV1_1, PV1_2), which TAN cannot show
const tanText = ramp
    .toString('latin1', 0, ramp.length - rampData().length)
    .replace("'RA---SIN'", "'RA---TAN'")
    .replace("'DEC--SIN'", "'DEC--TAN'");
writeFileSync(
    here('fmt-tan-reference.fits'),
    Buffer.concat([
        block([
            ...tanText
                .slice(0, tanText.indexOf('END'.padEnd(80)))
                .match(/.{80}/g),
            card('PV1_1', 0),
            card('PV1_2', 0),
        ]),
        rampData(),
    ]),
);
writeFileSync(here('fmt-ramp.fits.gz'), gzipSync(ramp, { level: 9 }));

// fpack only reads and writes files, so run it in a scratch directory.
const fpack = process.env.FPACK ?? '/opt/homebrew/bin/fpack';
if (existsSync(fpack)) {
    const scratch = mkdtempSync(path.join(tmpdir(), 'fmt-fpack-'));
    try {
        const input = path.join(scratch, 'fmt-ramp.fits');
        const output = path.join(scratch, 'fmt-ramp.fits.fz');
        writeFileSync(input, ramp);
        execFileSync(fpack, ['-g', '-q', '0', '-C', '-O', output, input]);
        writeFileSync(here('fmt-ramp.fits.fz'), readFileSync(output));
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
} else {
    console.warn(
        `fpack not found at ${fpack}; keeping the committed fmt-ramp.fits.fz`,
    );
}

function notationHeader(exponent) {
    const number = (mantissa, power) => raw(`${mantissa}${exponent}${power}`);
    return block([
        ...axes,
        card('OBJECT', '', 'empty string value'),
        card('OBSERVER', undefined, 'undefined value'),
        card('CTYPE1', 'GLON-SIN'),
        card('CTYPE2', 'GLAT-SIN'),
        card('CRPIX1', 8),
        card('CRPIX2', 8),
        card('CRVAL1', number('4.45', '+01')),
        card('CRVAL2', number('2.5', '-01')),
        // Lower-case e without a decimal point, as in 5e-05.
        card('CDELT1', exponent === 'D' ? raw('-5.0D-05') : raw('-5e-05')),
        card('CDELT2', number('5.0', '-05')),
        card('CUNIT1', 'deg'),
        card('CUNIT2', 'deg'),
        card('CTYPE3', 'FREQ'),
        card('CUNIT3', 'Hz'),
        card('CRPIX3', 1),
        card('CRVAL3', number('1.5', '+09')),
        card('CDELT3', number('1.0', '+06')),
        card('RESTFRQ', number('1.5', '+09')),
        card('SPECSYS', 'LSRK'),
        card('BUNIT', 'K'),
    ]);
}
writeFileSync(
    here('fmt-sci-notation.fits'),
    Buffer.concat([notationHeader('E'), rampData()]),
);
writeFileSync(
    here('fmt-sci-d-exponent.fits'),
    Buffer.concat([notationHeader('D'), rampData()]),
);
