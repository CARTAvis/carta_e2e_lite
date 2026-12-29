import { writeFileSync } from 'node:fs';

// Fixtures for tests/ExportGeometry.spec.ts. Both images show the same sky.
// The pixels of export-geometry-binned3.fits are 3 times larger. Every plane
// is a formula of u and v, the pixel position in export-geometry.fits, so the
// spec knows where each line is and how long and wide it must be.
const card = (key, value) =>
    `${key.padEnd(8)}= ${
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : value === true
              ? 'T'.padStart(20)
              : String(value).padStart(20)
    }`.padEnd(80);

const planes = [
    // The angle of every vector, in degrees.
    () => 30,
    // Straight vertical contours that cross the whole image.
    (u) => -(u + 1),
    // A contour that enters and leaves the image through the top edge.
    (u, v) => v - (u - 48) ** 2 / 24,
    // Circular contours.
    (u, v) => Math.hypot(u - 47.2, v - 46.8),
];

function write(name, size, scale) {
    const header = [
        card('SIMPLE', true),
        card('BITPIX', -32),
        card('NAXIS', 3),
        card('NAXIS1', size),
        card('NAXIS2', size),
        card('NAXIS3', planes.length),
        card('CTYPE1', 'RA---SIN'),
        card('CTYPE2', 'DEC--SIN'),
        card('CTYPE3', 'FREQ'),
        card('CRPIX1', (size + 1) / 2),
        card('CRPIX2', (size + 1) / 2),
        card('CRPIX3', 1),
        card('CRVAL1', 180),
        card('CRVAL2', -30),
        card('CRVAL3', 1e9),
        card('CDELT1', -0.0002 * scale),
        card('CDELT2', 0.0002 * scale),
        card('CDELT3', 1e6),
        card('CUNIT1', 'deg'),
        card('CUNIT2', 'deg'),
        card('CUNIT3', 'Hz'),
        card('BUNIT', 'K'),
        'END'.padEnd(80),
    ].join('');
    const data = Buffer.alloc(
        Math.ceil((size * size * planes.length * 4) / 2880) * 2880,
    );
    let offset = 0;
    for (const plane of planes)
        for (let y = 0; y < size; y++)
            for (let x = 0; x < size; x++, offset += 4)
                data.writeFloatBE(
                    plane(
                        scale * x + (scale - 1) / 2,
                        scale * y + (scale - 1) / 2,
                    ),
                    offset,
                );
    writeFileSync(
        new URL(name, import.meta.url),
        Buffer.concat([
            Buffer.from(header.padEnd(Math.ceil(header.length / 2880) * 2880)),
            data,
        ]),
    );
}

write('export-geometry.fits', 96, 1);
write('export-geometry-binned3.fits', 32, 3);
