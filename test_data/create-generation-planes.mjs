import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// A cube with 3 channels and the Stokes planes I, Q and U. Each plane has one Gaussian at the same
// place, with an amplitude that names the plane, on a background of 0 Jy/pixel. A value of an image
// made from the cube then tells which channel and which Stokes the backend used.
//   I: 10, 12, 14    Q: 30, 32, 34    U: 50, 52, 54    (channels 0, 1, 2)
// A small deterministic noise term (|n| <= 0.005) is added, because the fitter reports "fit did not
// converge" on data without noise.
export const generationPlanes = {
    file: 'generation-planes.fits',
    size: 32,
    channels: 3,
    stokes: ['I', 'Q', 'U'],
    background: 0,
    /** The center, in 0-based pixels. */
    center: { x: 15, y: 15 },
    fwhm: { x: 4, y: 6 },
    amplitude: (stokes, channel) => 10 + 20 * stokes + 2 * channel,
};

const card = (key, value) =>
    `${key.padEnd(8)}= ${
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : value === true
              ? 'T'.padStart(20)
              : (Number.isInteger(value) && !/^(BITPIX|NAXIS)/.test(key)
                    ? `${value}.0`
                    : String(value)
                ).padStart(20)
    }`.padEnd(80);

const { size, channels, stokes, background, center, fwhm, amplitude } =
    generationPlanes;
const cards = [
    card('SIMPLE', true),
    card('BITPIX', -32),
    card('NAXIS', 4),
    card('NAXIS1', size),
    card('NAXIS2', size),
    card('NAXIS3', channels),
    card('NAXIS4', stokes.length),
    card('CTYPE1', 'RA---SIN'),
    card('CTYPE2', 'DEC--SIN'),
    card('CRPIX1', 16),
    card('CRPIX2', 16),
    card('CRVAL1', 180),
    card('CRVAL2', -30),
    card('CDELT1', -0.001),
    card('CDELT2', 0.001),
    card('CUNIT1', 'deg'),
    card('CUNIT2', 'deg'),
    card('CTYPE3', 'FREQ'),
    card('CUNIT3', 'Hz'),
    card('CRPIX3', 1),
    card('CRVAL3', 1e9),
    card('CDELT3', 1e6),
    card('CTYPE4', 'STOKES'),
    card('CRPIX4', 1),
    card('CRVAL4', 1),
    card('CDELT4', 1),
    card('BUNIT', 'Jy/pixel'),
    card('SPECSYS', 'LSRK'),
    'END'.padEnd(80),
];
const header = Buffer.from(
    cards.join('').padEnd(Math.ceil((cards.length * 80) / 2880) * 2880),
);
const count = size * size * channels * stokes.length;
const data = Buffer.alloc(Math.ceil((4 * count) / 2880) * 2880);
const sigma = (value) => value / (2 * Math.sqrt(2 * Math.log(2)));
let index = 0;
for (let s = 0; s < stokes.length; s++)
    for (let c = 0; c < channels; c++)
        for (let y = 0; y < size; y++)
            for (let x = 0; x < size; x++) {
                const gaussian =
                    amplitude(s, c) *
                    Math.exp(
                        -0.5 *
                            (((x - center.x) / sigma(fwhm.x)) ** 2 +
                                ((y - center.y) / sigma(fwhm.y)) ** 2),
                    );
                const noise =
                    0.005 * Math.sin(12.9898 * x + 78.233 * y + 3 * c + 7 * s);
                data.writeFloatBE(background + gaussian + noise, 4 * index++);
            }
writeFileSync(
    fileURLToPath(new URL(generationPlanes.file, import.meta.url)),
    Buffer.concat([header, data]),
);
