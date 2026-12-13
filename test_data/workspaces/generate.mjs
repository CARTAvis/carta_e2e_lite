import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 125 rows cross both the initial 50-row preview and subsequent 50-row chunks.
const original = readFileSync(
    new URL('../catalogs/catalog-sky.vot', import.meta.url),
    'utf8',
);
const rows = Array.from(
    { length: 125 },
    (_, index) =>
        `<TR><TD>Source-${index}</TD><TD>180.001</TD><TD>-30.001</TD><TD>${index + 1}</TD><TD>4</TD></TR>`,
).join('\n');
writeFileSync(
    fileURLToPath(new URL('workspace-stream.vot', import.meta.url)),
    original.replace(
        /<TABLEDATA>[\s\S]*?<\/TABLEDATA>/,
        `<TABLEDATA>\n${rows}\n</TABLEDATA>`,
    ),
);

// workspace-linked.vot: 40 sources for the linked catalog flow (W1) on catalog-image.fits
// (16x16 SIN, CRPIX 8 (1-based), CRVAL 180/-30, CDELT 0.001 deg). Source i sits at the 0-based
// pixel (1 + 2 (i mod 8), 1 + 3 floor(i / 8)). Sources 0-3 have Size 1 and a Size >= 2 filter
// leaves them out. Flux is 10 + (i mod 19) except for sources 33 and 39, whose Flux of 100 and 99
// put them alone in the top histogram bin. They sit at (3, 13) and (15, 13), with five sources
// between them. Mag is 20 - i / 4, but 5.5 and 5.25 for sources 33 and 39, so a descending Mag
// sort puts them last in the table, below its first screen.
const rad = Math.PI / 180;
function world(px, py) {
    const [ra0, dec0, cdelt, crpix0] = [180, -30, 0.001, 7];
    const l = -(px - crpix0) * cdelt * rad;
    const m = (py - crpix0) * cdelt * rad;
    const n = Math.sqrt(1 - l * l - m * m);
    const d0 = dec0 * rad;
    const ra = ra0 + Math.atan2(l, n * Math.cos(d0) - m * Math.sin(d0)) / rad;
    const dec = Math.asin(m * Math.cos(d0) + n * Math.sin(d0)) / rad;
    return [ra, dec];
}
const linkedRows = Array.from({ length: 40 }, (_, i) => {
    const [ra, dec] = world(1 + 2 * (i % 8), 1 + 3 * Math.floor(i / 8));
    const flux = i === 33 ? 100 : i === 39 ? 99 : 10 + (i % 19);
    const size = i < 4 ? 1 : 2 + (i % 5);
    const mag = i === 33 ? 5.5 : i === 39 ? 5.25 : 20 - i / 4;
    return `<TR><TD>L-${String(i).padStart(2, '0')}</TD><TD>${ra.toFixed(8)}</TD><TD>${dec.toFixed(8)}</TD><TD>${flux}</TD><TD>${size}</TD><TD>${mag}</TD></TR>`;
}).join('\n');
writeFileSync(
    fileURLToPath(new URL('workspace-linked.vot', import.meta.url)),
    original
        .replace(
            '<FIELD name="Size" datatype="double" unit="pix" ref="coords"/>',
            '<FIELD name="Size" datatype="double" unit="pix" ref="coords"/>\n   <FIELD name="Mag" datatype="double" unit="mag" ref="coords"/>',
        )
        .replace(
            /<TABLEDATA>[\s\S]*?<\/TABLEDATA>/,
            `<TABLEDATA>\n${linkedRows}\n</TABLEDATA>`,
        ),
);

// workspace-mapping.vot: four sources for the column mapping flow (W2) on catalog-image.fits, at
// the 0-based pixels (3, 3), (12, 3), (3, 12) and (12, 12). Major, Temp and PA order the sources
// in three different ways, so that a size, color or orientation taken from the wrong column shows.
const mappingRows = [
    ['M-A', 3, 3, 1, 30, 2],
    ['M-B', 12, 3, 3, 10, 0],
    ['M-C', 3, 12, 2, 40, 16],
    ['M-D', 12, 12, 4, 20, 1],
]
    .map(([name, x, y, major, temp, pa]) => {
        const [ra, dec] = world(x, y);
        return `<TR><TD>${name}</TD><TD>${ra.toFixed(8)}</TD><TD>${dec.toFixed(8)}</TD><TD>${major}</TD><TD>${temp}</TD><TD>${pa}</TD></TR>`;
    })
    .join('\n');
writeFileSync(
    fileURLToPath(new URL('workspace-mapping.vot', import.meta.url)),
    original
        .replace(
            /   <FIELD name="Flux"[^\n]*\n   <FIELD name="Size"[^\n]*\n/,
            '   <FIELD name="Major" datatype="double" unit="pix" ref="coords"/>\n   <FIELD name="Temp" datatype="double" unit="K" ref="coords"/>\n   <FIELD name="PA" datatype="double" unit="deg" ref="coords"/>\n',
        )
        .replace(
            /<TABLEDATA>[\s\S]*?<\/TABLEDATA>/,
            `<TABLEDATA>\n${mappingRows}\n</TABLEDATA>`,
        ),
);
