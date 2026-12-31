import { writeFileSync } from 'node:fs';

// camera-star.fits: a star on a bright sky, for tests/Photometry.spec.ts, as a camera without a calibration writes it: no beam, no coordinates
// of the sky, and a GAIN in the header. The star is a Gaussian with a sum of 20000 around pixel (52.3, 48.6), with a standard deviation of 2
// pixels. The sky is 100, with a noise of 3.
const size = 100;

const card = (key, value) =>
    `${key.padEnd(8)}= ${
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : String(value === true ? 'T' : value).padStart(20)
    }`.padEnd(80);

let seed = 12345;
function random() {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return (seed + 0.5) / 2147483648;
}
const noise = () =>
    Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());

const cards = [
    card('SIMPLE', true),
    card('BITPIX', -32),
    card('NAXIS', 2),
    card('NAXIS1', size),
    card('NAXIS2', size),
    card('BUNIT', 'DN'),
    card('GAIN', 1.5),
    card('DATE-OBS', '2026-01-02T03:04:05'),
    'END'.padEnd(80),
].join('');
const data = Buffer.alloc(Math.ceil((4 * size * size) / 2880) * 2880);
for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
        const star =
            (20000 / (8 * Math.PI)) *
            Math.exp(-((x - 52.3) ** 2 + (y - 48.6) ** 2) / 8);
        data.writeFloatBE(100 + star + 3 * noise(), 4 * (y * size + x));
    }
writeFileSync(
    new URL('camera-star.fits', import.meta.url),
    Buffer.concat([
        Buffer.from(cards.padEnd(Math.ceil(cards.length / 2880) * 2880)),
        data,
    ]),
);
