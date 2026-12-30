import { writeFileSync } from 'node:fs';

// Two 128x128 images in Jy/beam with seeded normal noise, for auto scaling.
//   auto-scaling-bright.fits : 2 channels, noise of 1e-6 around 0. Channel 0 has
//     a source of 0.1 at pixel (40, 40), and channel 1 has it at 0.2. Both have
//     a faint source of 3e-5 (30 sigma) at (90, 90). One bin of the channel
//     histogram (128 bins) holds all the noise and the faint source.
//   auto-scaling-noise.fits  : noise of 1e-6 around 0, and nothing else.
const size = 128;
const sigma = 1e-6;

let seed = 1;
const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
};
const normal = () =>
    Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
const source = (x, y, x0, y0, peak) =>
    peak * Math.exp(-((x - x0) ** 2 + (y - y0) ** 2) / (2 * 2.5 ** 2));

const images = {
    'auto-scaling-bright.fits': {
        depth: 2,
        value: (x, y, z) =>
            sigma * normal() +
            source(x, y, 40, 40, 0.1 * (z + 1)) +
            source(x, y, 90, 90, 3e-5),
    },
    'auto-scaling-noise.fits': { depth: 1, value: () => sigma * normal() },
};

const card = (key, value) =>
    `${key.padEnd(8)}= ${
        typeof value === 'number'
            ? String(value).padStart(20)
            : value === true
              ? 'T'.padStart(20)
              : `'${value.padEnd(8)}'`
    }`.padEnd(80);

for (const [name, { depth, value }] of Object.entries(images)) {
    const cards = [
        card('SIMPLE', true),
        card('BITPIX', -32),
        card('NAXIS', 3),
        card('NAXIS1', size),
        card('NAXIS2', size),
        card('NAXIS3', depth),
        card('CTYPE1', 'RA---SIN'),
        card('CTYPE2', 'DEC--SIN'),
        card('CTYPE3', 'FREQ'),
        card('CRPIX1', 64.5),
        card('CRPIX2', 64.5),
        card('CRPIX3', 1.5),
        card('CRVAL1', 180.5),
        card('CRVAL2', -30.5),
        card('CRVAL3', 230500000000.5),
        card('CDELT1', -0.0001),
        card('CDELT2', 0.0001),
        card('CDELT3', 1000000.5),
        card('CUNIT1', 'deg'),
        card('CUNIT2', 'deg'),
        card('CUNIT3', 'Hz'),
        card('BUNIT', 'Jy/beam'),
        'END'.padEnd(80),
    ].join('');
    const header = Buffer.from(
        cards.padEnd(Math.ceil(cards.length / 2880) * 2880),
    );
    const bytes = 4 * size * size * depth;
    const data = Buffer.alloc(Math.ceil(bytes / 2880) * 2880);
    for (let z = 0; z < depth; z++)
        for (let y = 0; y < size; y++)
            for (let x = 0; x < size; x++)
                data.writeFloatBE(
                    value(x, y, z),
                    4 * ((z * size + y) * size + x),
                );
    writeFileSync(
        new URL(name, import.meta.url),
        Buffer.concat([header, data]),
    );
}
