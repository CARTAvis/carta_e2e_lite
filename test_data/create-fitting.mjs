import { writeFileSync } from 'node:fs';

// 64x64 image with two elliptical Gaussians on a flat background of 1 Jy/pixel.
// A small deterministic noise term (|n| <= 0.005) is added because the fitter
// reports "fit did not converge" on exactly noise-free data.
//   G1: center (20, 20), amplitude 10, FWHM 8 (along y) x 4 (along x)
//   G2: center (44, 42), amplitude 5, FWHM 5 x 5
export const gaussianPair = {
    background: 1,
    components: [
        { x: 20, y: 20, amplitude: 10, fwhmY: 8, fwhmX: 4 },
        { x: 44, y: 42, amplitude: 5, fwhmY: 5, fwhmX: 5 },
    ],
};

const card = (key, value) =>
    `${key.padEnd(8)}= ${
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : value === true
              ? 'T'.padStart(20)
              : (Number.isInteger(value) &&
                !/^(BITPIX|NAXIS|PCOUNT|GCOUNT)/.test(key)
                    ? `${value}.0`
                    : String(value)
                ).padStart(20)
    }`.padEnd(80);

const size = 64;
const headerWith = (cdelt2) => {
    const cards = [
        card('SIMPLE', true),
        card('BITPIX', -32),
        card('NAXIS', 2),
        card('NAXIS1', size),
        card('NAXIS2', size),
        card('CTYPE1', 'RA---SIN'),
        card('CTYPE2', 'DEC--SIN'),
        card('CRPIX1', 33.0),
        card('CRPIX2', 33.0),
        card('CRVAL1', 180.0),
        card('CRVAL2', -30.0),
        card('CDELT1', -2.777777777778e-4),
        card('CDELT2', cdelt2),
        card('CUNIT1', 'deg'),
        card('CUNIT2', 'deg'),
        card('BUNIT', 'Jy/pixel'),
        'END'.padEnd(80),
    ].join('');
    return Buffer.from(cards.padEnd(Math.ceil(cards.length / 2880) * 2880));
};
const data = Buffer.alloc(Math.ceil((size * size * 4) / 2880) * 2880);
// Deterministic LCG so the fixture is identical on every run.
let seed = 12345;
const noise = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return (seed / 2147483648 - 0.5) * 0.01;
};
const sigma = (fwhm) => fwhm / (2 * Math.sqrt(2 * Math.log(2)));
for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
        let value = gaussianPair.background + noise();
        for (const g of gaussianPair.components)
            value +=
                g.amplitude *
                Math.exp(
                    -0.5 *
                        (((x - g.x) / sigma(g.fwhmX)) ** 2 +
                            ((y - g.y) / sigma(g.fwhmY)) ** 2),
                );
        data.writeFloatBE(value, 4 * (y * size + x));
    }
// The second image has pixels of 1 x 0.5 arcsec.
for (const [name, cdelt2] of [
    ['gaussian-pair.fits', 2.777777777778e-4],
    ['gaussian-pair-wide-pixels.fits', 1.388888888889e-4],
])
    writeFileSync(
        new URL(name, import.meta.url),
        Buffer.concat([headerWith(cdelt2), data]),
    );
