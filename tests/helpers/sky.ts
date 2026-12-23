// Independent Galactic and ICRS conversions, the subset of tests/Conversions.spec.ts that the
// workspace flows need. Unit vectors, J2000. Expected values come from these and from the FITS
// cards of the fixtures, never from CARTA.

const D2R = Math.PI / 180;
const AS2R = D2R / 3600;
type Vec = [number, number, number];
const vec = (lon: number, lat: number): Vec => [
    Math.cos(lat * D2R) * Math.cos(lon * D2R),
    Math.cos(lat * D2R) * Math.sin(lon * D2R),
    Math.sin(lat * D2R),
];
const sph = (v: number[]): [number, number] => {
    let lon = Math.atan2(v[1], v[0]) / D2R;
    if (lon < 0) lon += 360;
    return [lon, Math.atan2(v[2], Math.hypot(v[0], v[1])) / D2R];
};
const mul = (m: number[][], v: number[]): Vec =>
    m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]) as Vec;
const tmul = (m: number[][], v: number[]): Vec =>
    [0, 1, 2].map(
        (i) => m[0][i] * v[0] + m[1][i] * v[1] + m[2][i] * v[2],
    ) as Vec;
function rv2m(v: number[]) {
    const w = Math.hypot(v[0], v[1], v[2]);
    const [x, y, z] = v.map((c) => c / w);
    const s = Math.sin(w),
        c = Math.cos(w),
        f = 1 - c;
    return [
        [x * x * f + c, x * y * f + z * s, x * z * f - y * s],
        [y * x * f - z * s, y * y * f + c, y * z * f + x * s],
        [z * x * f + y * s, z * y * f - x * s, z * z * f + c],
    ];
}
// FK5 J2000 -> Galactic (Murray 1989 J2000 matrix).
const GALACTIC = [
    [-0.054875539726, -0.87343710801, -0.483834985808],
    [0.494109453312, -0.444829589425, 0.74698225181],
    [-0.867666135858, -0.198076386122, 0.455983795705],
];
// FK5 orientation with respect to ICRS (Feissel & Mignard 1998), at J2000.
const R5H = rv2m([-19.9e-3, -9.1e-3, 22.9e-3].map((x) => x * AS2R));

/** Galactic (l, b) in degrees to ICRS (RA, Dec) in degrees. */
export function galacticToIcrs(l: number, b: number): [number, number] {
    return sph(mul(R5H, tmul(GALACTIC, vec(l, b))));
}

/** Inverse SIN projection (FITS Paper II): 0-based pixel to native (lon, lat) in degrees. */
export function pixelToNative(
    px: number,
    py: number,
    [lon0, lat0]: [number, number],
    cdelt: number,
    crpix: number,
): [number, number] {
    const l = -(px - crpix) * cdelt * D2R;
    const m = (py - crpix) * cdelt * D2R;
    const n = Math.sqrt(1 - l * l - m * m);
    const d0 = lat0 * D2R;
    const lon = lon0 + Math.atan2(l, n * Math.cos(d0) - m * Math.sin(d0)) / D2R;
    const lat = Math.asin(m * Math.cos(d0) + n * Math.sin(d0)) / D2R;
    return [lon, lat];
}

/** Reads a coordinate that CARTA shows: degrees, or sexagesimal hours or degrees. */
export function parseAngle(text: string, hours: boolean) {
    const trimmed = text.trim();
    if (!trimmed.includes(':')) return Number.parseFloat(trimmed);
    const [a, b, c] = trimmed.split(':').map(Number);
    const sign = trimmed.startsWith('-') ? -1 : 1;
    return sign * (hours ? 15 : 1) * (Math.abs(a) + b / 60 + c / 3600);
}

/** On-sky separation in milliarcseconds. */
export function separationMas(
    [x, y]: [number, number],
    [lon, lat]: [number, number],
) {
    let dLon = x - lon;
    if (dLon > 180) dLon -= 360;
    if (dLon < -180) dLon += 360;
    return Math.hypot(dLon * Math.cos(lat * D2R), y - lat) * 3600 * 1000;
}
