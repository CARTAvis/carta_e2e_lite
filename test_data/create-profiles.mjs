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

// Every row has a peak at x=7 with missing samples on both sides.
const row = [1, 2, 3, 2, 1, NaN, NaN, 5, NaN, NaN, 2, 3, 4, 3, 2, 1];
const peakHeader = [
    card('SIMPLE', true),
    card('BITPIX', -32),
    card('NAXIS', 2),
    card('NAXIS1', row.length),
    card('NAXIS2', 16),
    card('BUNIT', 'Jy/beam'),
    'END'.padEnd(80),
].join('');
const peakData = Buffer.alloc(2880);
for (let i = 0; i < 16 * row.length; i++)
    peakData.writeFloatBE(row[i % row.length], 4 * i);
writeFileSync(
    new URL('isolated-peak.fits', import.meta.url),
    Buffer.concat([Buffer.from(peakHeader.padEnd(2880)), peakData]),
);
