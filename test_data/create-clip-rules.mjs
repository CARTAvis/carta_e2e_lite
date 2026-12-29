import { writeFileSync } from 'node:fs';

// Fixture for tests/ClipRules.spec.ts. Both channels have the same noise: each
// value from -1 to 1 in steps of 1/512, once. The first channel also has one
// bright pixel, so the rules choose another range for it.
const size = 32;
const card = (key, value) =>
    `${key.padEnd(8)}= ${(typeof value === 'string' ? `'${value.padEnd(8)}'` : String(value)).padStart(20)}`.padEnd(
        80,
    );
const cards = [
    card('SIMPLE', 'T').replace(/'T {7}'/, ' '.repeat(9) + 'T'),
    card('BITPIX', -32),
    card('NAXIS', 3),
    card('NAXIS1', size),
    card('NAXIS2', size),
    card('NAXIS3', 2),
    card('BUNIT', 'Jy/beam'),
    'END'.padEnd(80),
].join('');
const data = Buffer.alloc(Math.ceil((size * size * 2 * 4) / 2880) * 2880);
for (let i = 0; i < size * size * 2; i++) {
    const noise = ((i * 389) % 1024) / 512 - 1;
    data.writeFloatBE(i === 5 * size + 5 ? 100 : noise, i * 4);
}
writeFileSync(
    new URL('clip-rules.fits', import.meta.url),
    Buffer.concat([Buffer.from(cards.padEnd(2880)), data]),
);
