import { writeFileSync } from 'node:fs';

// Fixtures for tests/RasterDisplay.spec.ts: a ramp of 32 columns, from 0 to
// 31/32 Jy/beam, in three units. The factor to K is for 100 GHz and a beam of
// 2 arcsec: 1.222e6 / 100^2 / (2 * 2).
const size = 32;
const card = (key, value) =>
    `${key.padEnd(8)}= ${(typeof value === 'string' ? `'${value.padEnd(8)}'` : String(value)).padStart(20)}`.padEnd(
        80,
    );
for (const [name, unit, factor] of [
    ['jy', 'Jy/beam', 1],
    ['k', 'K', 30.55],
    ['count', 'count', 10],
]) {
    const cards = [
        'SIMPLE  =                    T'.padEnd(80),
        card('BITPIX', -32),
        card('NAXIS', 3),
        card('NAXIS1', size),
        card('NAXIS2', size),
        card('NAXIS3', 1),
        ...[
            ['RA---SIN', 10, -1e-4, 16, 'deg'],
            ['DEC--SIN', 0, 1e-4, 16, 'deg'],
            ['FREQ', 1e11, 1e9, 1, 'Hz'],
        ].flatMap(([type, value, step, pixel, unitOfAxis], i) => [
            card(`CTYPE${i + 1}`, type),
            card(`CRVAL${i + 1}`, value),
            card(`CDELT${i + 1}`, step),
            card(`CRPIX${i + 1}`, pixel),
            card(`CUNIT${i + 1}`, unitOfAxis),
        ]),
        card('BUNIT', unit),
        card('BMAJ', 2 / 3600),
        card('BMIN', 2 / 3600),
        card('BPA', 0),
        'END'.padEnd(80),
    ].join('');
    const data = Buffer.alloc(Math.ceil((size * size * 4) / 2880) * 2880);
    for (let i = 0; i < size * size; i++)
        data.writeFloatBE(((i % size) / size) * factor, i * 4);
    writeFileSync(
        new URL(`units-${name}.fits`, import.meta.url),
        Buffer.concat([Buffer.from(cards.padEnd(2880)), data]),
    );
}
