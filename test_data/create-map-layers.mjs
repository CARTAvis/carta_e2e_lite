import { writeFileSync } from 'node:fs';

// Layers for color blendings in the channel map, on the grid of create-blending.mjs. All pixels of a channel have the same value,
// so the color of a panel says which channel each layer shows.
//   map-base : 6 channels at 0, 1, 2, ... 5 km/s, with the values 1, 2, 3, ... 6
//   map-wide : 2 channels at 1.2 and 3.2 km/s, with the values 4 and 8. The first panel and the last one are outside of them.
//   map-flat : no velocity, with the value 5
//
// Images with one contour at 0.5, at another place in each channel. x and u count the pixels from 0.
//   map-steps       : 6 channels with the velocities of map-base. Channel c is 1 from x = 4 + c on, so its contour is at x = 3.5 + c.
//   map-steps-turned: 2 channels with the velocities of map-wide, 32 x 32 pixels of half the size, turned by 30 degrees.
//                     Channel c is 1 from u = 12 + 4 c on, so its contour is at u = 11.5 + 4 c.

const card = (key, value) =>
    `${key.padEnd(8)}= ${
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : (value === true ? 'T' : String(value)).padStart(20)
    }`.padEnd(80);

function write(
    name,
    values,
    velocity,
    { size = 16, step = 0.001, angle = 0 } = {},
) {
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const header = [
        card('SIMPLE', true),
        card('BITPIX', -32),
        card('NAXIS', velocity ? 3 : 2),
        card('NAXIS1', size),
        card('NAXIS2', size),
        ...(velocity ? [card('NAXIS3', values.length)] : []),
        card('CTYPE1', 'RA---TAN'),
        card('CTYPE2', 'DEC--TAN'),
        card('CRPIX1', size === 16 ? 8 : (size + 1) / 2),
        card('CRPIX2', size === 16 ? 8 : (size + 1) / 2),
        card('CRVAL1', 180),
        card('CRVAL2', -30),
        card('CDELT1', -step),
        card('CDELT2', step),
        ...(angle
            ? [
                  card('PC1_1', cos),
                  card('PC1_2', -sin),
                  card('PC2_1', sin),
                  card('PC2_2', cos),
              ]
            : []),
        card('CUNIT1', 'deg'),
        card('CUNIT2', 'deg'),
        ...(velocity
            ? [
                  card('CTYPE3', 'VRAD'),
                  card('CUNIT3', 'm/s'),
                  card('CRPIX3', 1),
                  card('CRVAL3', velocity.first),
                  card('CDELT3', velocity.step),
                  card('SPECSYS', 'LSRK'),
                  card('RESTFRQ', 115271202000),
              ]
            : []),
        card('BUNIT', 'Jy/pixel'),
        'END'.padEnd(80),
    ].join('');
    const plane = size * size;
    const data = Buffer.alloc(
        Math.ceil((values.length * plane * 4) / 2880) * 2880,
    );
    values.forEach((value, channel) => {
        for (let i = 0; i < plane; i++)
            data.writeFloatBE(
                typeof value === 'function' ? value(i % size) : value,
                4 * (plane * channel + i),
            );
    });
    writeFileSync(
        new URL(name, import.meta.url),
        Buffer.concat([
            Buffer.from(header.padEnd(Math.ceil(header.length / 2880) * 2880)),
            data,
        ]),
    );
}

write('map-base.fits', [1, 2, 3, 4, 5, 6], { first: 0, step: 1000 });
write('map-wide.fits', [4, 8], { first: 1200, step: 2000 });
write('map-flat.fits', [5]);
write(
    'map-steps.fits',
    [0, 1, 2, 3, 4, 5].map((c) => (x) => (x >= 4 + c ? 1 : 0)),
    { first: 0, step: 1000 },
);
write(
    'map-steps-turned.fits',
    [0, 1].map((c) => (u) => (u >= 12 + 4 * c ? 1 : 0)),
    { first: 1200, step: 2000 },
    { size: 32, step: 0.0005, angle: Math.PI / 6 },
);
