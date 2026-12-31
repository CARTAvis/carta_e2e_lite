import { writeFileSync } from 'node:fs';

// Images with more axes than the sky, the frequency and Stokes. Each value tells its place: x + 10 y + 100 channel + 1000 time + 10000 energy,
// where all count from 0.
//   axes-times  : RA, DEC, FREQ, TIME with 4 channels and 5 times, one hour apart from 2020-05-31 00:00 UTC on
//   axes-between: RA, DEC, at 01:30 of that day, between two of the times. All pixels are 5.
//   axes-energy : RA, DEC, FREQ, TIME, ENERGY with 4 channels, 3 times and 3 energies
//   axes-undated: as axes-times, but the file does not say when the times begin
//   axes-beam   : as axes-times, with a beam of 36 arcsec
//   axes-turned : FREQ, RA, DEC with 4 channels
//   axes-midnight: as axes-times, with one pixel of the sky, 160 channels and 240 times, 10 seconds apart
const card = (key, value) =>
    `${key.padEnd(8)}= ${
        typeof value === 'string'
            ? `'${value.padEnd(8)}'`.padEnd(20)
            : (value === true ? 'T' : String(value)).padStart(20)
    }`.padEnd(80);

const AXES = {
    RA: {
        size: 8,
        type: 'RA---TAN',
        unit: 'deg',
        pixel: 4,
        value: 180,
        step: -0.001,
        factor: 1,
    },
    DEC: {
        size: 8,
        type: 'DEC--TAN',
        unit: 'deg',
        pixel: 4,
        value: -30,
        step: 0.001,
        factor: 10,
    },
    FREQ: {
        size: 4,
        type: 'FREQ',
        unit: 'Hz',
        pixel: 1,
        value: 1e9,
        step: 1e6,
        factor: 100,
    },
    TIME: {
        size: 5,
        type: 'TIME',
        unit: 's',
        pixel: 1,
        value: 0,
        step: 3600,
        factor: 1000,
    },
    ENERGY: {
        size: 3,
        type: 'ENERGY',
        unit: 'keV',
        pixel: 1,
        value: 0.5,
        step: 0.5,
        factor: 10000,
    },
};

function write(name, axes, cards = {}, valueOf = undefined) {
    const list = axes.map((axis) => ({ ...AXES[axis.name ?? axis], ...axis }));
    const header = [
        card('SIMPLE', true),
        card('BITPIX', -32),
        card('NAXIS', list.length),
        ...list.map(({ size }, i) => card(`NAXIS${i + 1}`, size)),
        ...list.flatMap(({ type, unit, pixel, value, step }, i) => [
            card(`CTYPE${i + 1}`, type),
            card(`CUNIT${i + 1}`, unit),
            card(`CRPIX${i + 1}`, pixel),
            card(`CRVAL${i + 1}`, value),
            card(`CDELT${i + 1}`, step),
        ]),
        ...Object.entries({ BUNIT: 'Jy/beam', ...cards }).map(([key, value]) =>
            card(key, value),
        ),
        'END'.padEnd(80),
    ].join('');
    const count = list.reduce((product, { size }) => product * size, 1);
    const data = Buffer.alloc(Math.ceil((count * 4) / 2880) * 2880);
    for (let i = 0; i < count; i++) {
        let [rest, sum] = [i, 0];
        for (const { size, factor } of list) {
            sum += (rest % size) * factor;
            rest = Math.floor(rest / size);
        }
        data.writeFloatBE(valueOf ?? sum, 4 * i);
    }
    writeFileSync(
        new URL(name, import.meta.url),
        Buffer.concat([
            Buffer.from(header.padEnd(Math.ceil(header.length / 2880) * 2880)),
            data,
        ]),
    );
}

const DATED = { TIMESYS: 'UTC', MJDREF: 59000, RESTFRQ: 1e9, SPECSYS: 'LSRK' };
write('axes-times.fits', ['RA', 'DEC', 'FREQ', 'TIME'], DATED);
write(
    'axes-between.fits',
    ['RA', 'DEC'],
    { 'MJD-OBS': 59000.0625, 'DATE-OBS': '2020-05-31T01:30:00' },
    5,
);
write(
    'axes-energy.fits',
    ['RA', 'DEC', 'FREQ', { name: 'TIME', size: 3 }, 'ENERGY'],
    DATED,
);
write(
    'axes-midnight.fits',
    [
        { name: 'RA', size: 1 },
        { name: 'DEC', size: 1 },
        { name: 'FREQ', size: 160, step: 5e6 },
        { name: 'TIME', size: 240, step: 10 },
    ],
    DATED,
);
write('axes-turned.fits', ['FREQ', 'RA', 'DEC'], {
    RESTFRQ: 1e9,
    SPECSYS: 'LSRK',
});
// Without a date for the time 0
write('axes-undated.fits', ['RA', 'DEC', 'FREQ', 'TIME'], {
    RESTFRQ: 1e9,
    SPECSYS: 'LSRK',
});
write('axes-beam.fits', ['RA', 'DEC', 'FREQ', 'TIME'], {
    ...DATED,
    BMAJ: 0.01,
    BMIN: 0.01,
    BPA: 0,
});
