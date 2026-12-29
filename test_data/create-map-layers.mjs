import { writeFileSync } from 'node:fs';

// Layers for color blendings in the channel map, on the grid of create-blending.mjs. All pixels of a channel have the same value,
// so the color of a panel says which channel each layer shows.
//   map-base : 6 channels at 0, 1, 2, ... 5 km/s, with the values 1, 2, 3, ... 6
//   map-wide : 2 channels at 1.2 and 3.2 km/s, with the values 4 and 8. The first panel and the last one are outside of them.
//   map-flat : no velocity, with the value 5

const card = (key, value) =>
    `${key.padEnd(8)}= ${
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : (value === true ? 'T' : String(value)).padStart(20)
    }`.padEnd(80);

function write(name, values, velocity) {
    const header = [
        card('SIMPLE', true),
        card('BITPIX', -32),
        card('NAXIS', velocity ? 3 : 2),
        card('NAXIS1', 16),
        card('NAXIS2', 16),
        ...(velocity ? [card('NAXIS3', values.length)] : []),
        card('CTYPE1', 'RA---TAN'),
        card('CTYPE2', 'DEC--TAN'),
        card('CRPIX1', 8),
        card('CRPIX2', 8),
        card('CRVAL1', 180),
        card('CRVAL2', -30),
        card('CDELT1', -0.001),
        card('CDELT2', 0.001),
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
    const data = Buffer.alloc(Math.ceil((values.length * 1024) / 2880) * 2880);
    values.forEach((value, channel) => {
        for (let i = 0; i < 256; i++)
            data.writeFloatBE(value, 1024 * channel + 4 * i);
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
