import { writeFileSync } from 'node:fs';

// profile-large.fits: a 1024x1024 SIN image for the spatial profile
// downsampling test in Profilers.spec.ts. CARTA only downsamples (mip > 1)
// images at least two 256-px tiles wide (FrameStore.maxMip), so the 16x16
// fixtures cannot show it. Pixel (x, y) holds (x + 2 * y) % 256 as 8-bit
// data, which keeps the file at 1 MB.
const size = 1024;
const card = (key, value) => {
    const text =
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : typeof value === 'boolean'
              ? (value ? 'T' : 'F').padStart(20)
              : String(value).padStart(20);
    return `${key.padEnd(8)}= ${text}`.padEnd(80);
};
const header = [
    card('SIMPLE', true),
    card('BITPIX', 8),
    card('NAXIS', 2),
    card('NAXIS1', size),
    card('NAXIS2', size),
    card('CTYPE1', 'RA---SIN'),
    card('CTYPE2', 'DEC--SIN'),
    card('CRPIX1', 512.0),
    card('CRPIX2', 512.0),
    card('CRVAL1', 180.0),
    card('CRVAL2', -30.0),
    card('CDELT1', -0.0001),
    card('CDELT2', 0.0001),
    card('CUNIT1', 'deg'),
    card('CUNIT2', 'deg'),
    card('BUNIT', 'Jy/beam'),
    'END'.padEnd(80),
].join('');
const data = Buffer.alloc(size * size);
for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) data[y * size + x] = (x + 2 * y) % 256;
writeFileSync(
    new URL('profile-large.fits', import.meta.url),
    Buffer.concat([
        Buffer.from(header.padEnd(Math.ceil(header.length / 2880) * 2880)),
        data,
        Buffer.alloc(Math.ceil(data.length / 2880) * 2880 - data.length),
    ]),
);
