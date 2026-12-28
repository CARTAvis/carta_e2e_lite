import type { GateMessage } from './workspace';

// Checks the vector overlay messages that a BackendGate keeps. It imports no runtime code, so a
// script outside Playwright can load it too. Event numbers are CARTA protobuf/shared/enums.proto.
export const vectorEvent = {
    registerViewer: 1,
    openFile: 4,
    setImageView: 1012,
    setVectorOverlayParameters: 81,
    vectorOverlayTileData: 82,
} as const;

type Field = { field: number; wire: number; value: number | Buffer };

/** The fields of a protobuf message, in order. A message that does not parse throws. */
function fields(body: Buffer): Field[] {
    const out: Field[] = [];
    let at = 0;
    const varint = () => {
        let value = 0;
        let shift = 0;
        let byte: number;
        do {
            if (at >= body.length)
                throw new Error('a varint runs past the end');
            byte = body[at++];
            value += (byte & 0x7f) * 2 ** shift;
            shift += 7;
        } while (byte & 0x80);
        return value;
    };
    while (at < body.length) {
        const key = varint();
        const field = Math.floor(key / 8);
        const wire = key % 8;
        let value: number | Buffer;
        if (wire === 0) value = varint();
        else if (wire === 1) {
            if (at + 8 > body.length)
                throw new Error(`field ${field} runs past the end`);
            value = body.readDoubleLE(at);
            at += 8;
        } else if (wire === 2) {
            const length = varint();
            if (at + length > body.length)
                throw new Error(`field ${field} runs past the end`);
            value = body.subarray(at, at + length);
            at += length;
        } else if (wire === 5) {
            // Kept as raw bytes: the field is a signed or unsigned integer, or a float.
            if (at + 4 > body.length)
                throw new Error(`field ${field} runs past the end`);
            value = body.subarray(at, at + 4);
            at += 4;
        } else throw new Error(`field ${field} has wire type ${wire}`);
        out.push({ field, wire, value });
    }
    return out;
}

const int32 = (value: number | Buffer) => (value as Buffer).readInt32LE(0);
const uint32 = (value: number | Buffer) => (value as Buffer).readUInt32LE(0);

/** A vector overlay tile. `values` is null where the intensity is NaN. */
export type VectorTile = {
    layer: number;
    mip: number;
    x: number;
    y: number;
    width: number;
    height: number;
    values: (number | null)[];
    /** The positions of the values that are not finite and not NaN, such as Infinity. */
    infinite: number[];
};

/**
 * Where a message belongs. `image` is "connection/file/opening": the WebSocket connection, the
 * file ID, and how many times the file ID was opened on that connection. A file that is opened
 * again, or opened on a new connection, is a new image.
 */
type Placed = { order: number; image: string; fileId: number };
export type VectorOpen = Placed & { kind: 'open' };
export type VectorChannel = Placed & {
    kind: 'channel';
    channel: number;
    stokes: number;
};
export type VectorParameters = Placed & {
    kind: 'parameters';
    /** Every scalar field, as one comparable string. */
    settings: string;
    smoothingFactor: number;
    threshold: number;
    stokesIntensity: number;
    stokesAngle: number;
    compressionType: number;
};
export type VectorResponse = Placed & {
    kind: 'response';
    channel: number;
    stokesIntensity: number;
    stokesAngle: number;
    compressionType: number;
    progress: number;
    intensityTiles: VectorTile[];
    angleTiles: VectorTile[];
};
/** A kept message that does not parse. Only {@link vectorMessages} with `lenient` returns it. */
export type VectorUnreadable = {
    kind: 'unreadable';
    order: number;
    event: number;
    error: string;
};
export type VectorMessage =
    VectorOpen | VectorChannel | VectorParameters | VectorResponse;

function tile(body: Buffer): VectorTile {
    const out: VectorTile = {
        layer: 0,
        mip: 0,
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        values: [],
        infinite: [],
    };
    for (const { field, value } of fields(body)) {
        if (field === 1) out.layer = int32(value);
        if (field === 2) out.x = int32(value);
        if (field === 3) out.y = int32(value);
        if (field === 4) out.width = int32(value);
        if (field === 5) out.height = int32(value);
        if (field === 8) out.mip = int32(value);
        if (field === 6) {
            const data = value as Buffer;
            if (data.length % 4)
                throw new Error(`tile data of ${data.length} bytes`);
            for (let i = 0; i < data.length / 4; i++) {
                const v = data.readFloatLE(i * 4);
                if (Number.isNaN(v)) out.values.push(null);
                else {
                    if (!Number.isFinite(v)) out.infinite.push(i);
                    out.values.push(v);
                }
            }
        }
    }
    return out;
}

/** Decodes one kept message, without its place. */
function decode(message: GateMessage) {
    // The header: uint16 event, uint16 ICD version, uint32 request ID.
    const list = fields(message.body!.subarray(8));
    const get = (n: number, read: (v: number | Buffer) => number) => {
        const value = list.find((f) => f.field === n)?.value;
        // proto3 leaves out a field that is 0.
        return value === undefined ? 0 : read(value);
    };
    const sent = message.direction === 'sent';
    if (sent && message.event === vectorEvent.openFile)
        return { kind: 'open' as const, fileId: get(4, int32) };
    if (sent && message.event === vectorEvent.setImageView) {
        // Without a new plane, only the tiles in view change.
        const plane = list.find((f) => f.field === 2);
        if (!plane) return undefined;
        const ofPlane = fields(plane.value as Buffer);
        const int = (from: Field[], n: number) => {
            const value = from.find((f) => f.field === n)?.value;
            return value === undefined ? 0 : int32(value);
        };
        const stokes = ofPlane.find((f) => f.field === 3);
        return {
            kind: 'channel' as const,
            fileId: int(ofPlane, 1),
            channel: int(ofPlane, 2),
            stokes: stokes ? int(fields(stokes.value as Buffer), 1) : 0,
        };
    }
    if (sent && message.event === vectorEvent.setVectorOverlayParameters)
        return {
            kind: 'parameters' as const,
            fileId: get(1, uint32),
            settings: JSON.stringify(
                list
                    .filter((f) => !Buffer.isBuffer(f.value) || f.wire === 5)
                    .map((f) => [
                        f.field,
                        Buffer.isBuffer(f.value)
                            ? f.value.toString('hex')
                            : f.value,
                    ]),
            ),
            smoothingFactor: get(4, uint32),
            threshold: get(6, (v) => v as number),
            stokesIntensity: get(10, int32),
            stokesAngle: get(11, int32),
            compressionType: get(12, (v) => v as number),
        };
    if (!sent && message.event === vectorEvent.vectorOverlayTileData)
        return {
            kind: 'response' as const,
            fileId: get(1, int32),
            channel: get(2, int32),
            stokesIntensity: get(3, int32),
            stokesAngle: get(4, int32),
            compressionType: get(5, (v) => v as number),
            progress: get(9, (v) => v as number),
            intensityTiles: list
                .filter((f) => f.field === 7)
                .map((f) => tile(f.value as Buffer)),
            angleTiles: list
                .filter((f) => f.field === 8)
                .map((f) => tile(f.value as Buffer)),
        };
    return undefined;
}

/**
 * Decodes the kept messages about vector overlays, in the order they passed the gate, and places
 * each on its image. `order` is the position of the message in the whole traffic. A message
 * without a connection, as in a trace, is on the connection of the last REGISTER_VIEWER. A
 * message that does not parse throws, with its position. With `lenient`, it is returned as
 * `unreadable` instead, so that the evidence of a failed test keeps the other messages.
 */
export function vectorMessages(traffic: GateMessage[]): VectorMessage[];
export function vectorMessages(
    traffic: GateMessage[],
    options: { lenient: true },
): (VectorMessage | VectorUnreadable)[];
export function vectorMessages(
    traffic: GateMessage[],
    { lenient = false } = {},
) {
    const out: (VectorMessage | VectorUnreadable)[] = [];
    let registered = 0;
    const opened = new Map<string, number>();
    traffic.forEach((message, order) => {
        if (
            message.direction === 'sent' &&
            message.event === vectorEvent.registerViewer
        )
            registered++;
        if (!message.body) return;
        let decoded: ReturnType<typeof decode>;
        try {
            decoded = decode(message);
        } catch (error) {
            const text = `message ${order} (event ${message.event}) does not parse: ${(error as Error).message}`;
            if (!lenient) throw new Error(text);
            out.push({
                kind: 'unreadable',
                order,
                event: message.event,
                error: text,
            });
            return;
        }
        if (!decoded) return;
        const file = `${message.connection ?? registered}/${decoded.fileId}`;
        if (decoded.kind === 'open')
            opened.set(file, (opened.get(file) ?? 0) + 1);
        out.push({
            ...decoded,
            order,
            image: `${file}/${opened.get(file) ?? 0}`,
        } as VectorMessage);
    });
    return out;
}

/** The settings of a vector overlay request that W5 checks. */
export type VectorSettings = {
    smoothingFactor: number;
    threshold: number;
    stokesIntensity: number;
    stokesAngle: number;
    compressionType: number;
};

/** What a W5 stage of the vector overlay asks for. */
export type VectorStage = {
    /**
     * The action of the stage, and so the requests it must send after `since`: `apply` a vector
     * request, `open` an OPEN_FILE then a channel request and a vector request in either order,
     * `channel` a channel request. A stage keeps the requests that it does not send.
     */
    action: 'apply' | 'open' | 'channel';
    /** The position in the traffic where the stage starts, before its action. */
    since: number;
    /** The file ID of the image, read from the session. The stage is on its last opening. */
    fileId: number;
    channel: number;
    settings: VectorSettings;
    /** The intensity of a complete response for a channel: the value, or null below the threshold. */
    expected: (channel: number) => (number | null)[];
    /**
     * The one tile that covers the image, as the backend writes it: `layer` -1, and `mip` the
     * averaging width.
     */
    tile: {
        x: number;
        y: number;
        width: number;
        height: number;
        layer: number;
        mip: number;
    };
};

const round = (v: number | null) =>
    v === null ? null : Math.round(v * 1e4) / 1e4;
const settingsOf = (p: VectorParameters): VectorSettings => ({
    smoothingFactor: p.smoothingFactor,
    threshold: p.threshold,
    stokesIntensity: p.stokesIntensity,
    stokesAngle: p.stokesAngle,
    compressionType: p.compressionType,
});
const sameSettings = (a: VectorSettings, b: VectorSettings) =>
    JSON.stringify(a) === JSON.stringify(b);
/** What a response names of its request: the channel, the sources and the compression. */
const answerKey = (
    channel: number,
    p: {
        stokesIntensity: number;
        stokesAngle: number;
        compressionType: number;
    },
) =>
    JSON.stringify([
        channel,
        p.stokesIntensity,
        p.stokesAngle,
        p.compressionType,
    ]);

/**
 * The problems of the vector overlay traffic of one stage. An empty list means no problem.
 *
 * Every response must answer what the page asked for its image earlier: a channel and sources and
 * a compression in effect after some request, on the same connection and opening. A late answer to
 * an earlier request is allowed and checked like the others. The image has one tile, so each
 * response must be complete (progress 1) and hold that one uncompressed tile, with the values of
 * its channel.
 *
 * The stage needs the requests of its action after `since` (see {@link VectorStage.action}). It
 * is answered by a response that comes after `since` and after the last request that changed what
 * the image asks for, while the image asks for the channel and settings of the stage. A change of
 * what the image asks for cancels the earlier answers, even if a later request asks for the same
 * again. At the end, the image must still ask for them. The backend sends request ID 0, so a
 * response is tied to the requests by its order only.
 */
export function vectorProblems(messages: VectorMessage[], stage: VectorStage) {
    const problems: string[] = [];
    type State = {
        channel: number;
        parameters?: VectorParameters;
        asked: Set<string>;
        channels: Set<number>;
    };
    const states = new Map<string, State>();
    const state = (image: string) => {
        if (!states.has(image))
            states.set(image, {
                // A file opens at channel 0.
                channel: 0,
                asked: new Set(),
                channels: new Set(),
            });
        return states.get(image)!;
    };
    // The image of the stage: the last opening of its file ID.
    const image = messages
        .filter((m) => m.kind === 'open' && m.fileId === stage.fileId)
        .at(-1)?.image;
    if (!image) problems.push(`file ${stage.fileId} was never opened`);
    const sent = { open: false, channel: false, parameters: false };
    // The requests that each action needs, and the name of each in a problem.
    const needs = {
        apply: ['parameters'],
        open: ['open', 'channel', 'parameters'],
        channel: ['channel'],
    }[stage.action] as (keyof typeof sent)[];
    const names = {
        open: 'OPEN_FILE',
        channel: `channel request for channel ${stage.channel}`,
        parameters: 'vector overlay request',
    };
    let changedAt = -1;
    let answered = 0;
    const asksForStage = (s: State) =>
        s.channel === stage.channel &&
        !!s.parameters &&
        sameSettings(settingsOf(s.parameters), stage.settings);
    for (const m of messages) {
        const s = state(m.image);
        const ofStage = m.image === image && m.order >= stage.since;
        if (m.kind !== 'response') {
            const before = JSON.stringify([s.channel, s.parameters?.settings]);
            if (m.kind === 'channel') s.channel = m.channel;
            if (m.kind === 'parameters') s.parameters = m;
            const p = s.parameters;
            if (p && (p.stokesIntensity >= 0 || p.stokesAngle >= 0)) {
                s.asked.add(answerKey(s.channel, p));
                s.channels.add(s.channel);
            }
            if (ofStage) {
                if (m.kind === 'open') sent.open = true;
                if (m.kind === 'channel' && m.channel === stage.channel)
                    sent.channel = true;
                if (m.kind === 'parameters') sent.parameters = true;
                if (
                    m.kind === 'open' ||
                    before !==
                        JSON.stringify([s.channel, s.parameters?.settings])
                ) {
                    changedAt = m.order;
                    answered = 0;
                }
            }
            continue;
        }
        const r = m;
        const name = `response at ${r.order} (image ${r.image}, channel ${r.channel}, sources ${r.stokesIntensity}/${r.stokesAngle})`;
        if (!s.asked.size)
            problems.push(
                `${name}: the page never asked for a vector overlay of this image`,
            );
        else if (!s.channels.has(r.channel))
            problems.push(
                `${name}: the page never asked for channel ${r.channel} of this image`,
            );
        else if (!s.asked.has(answerKey(r.channel, r)))
            problems.push(
                `${name}: the page never asked for these sources or this compression for this channel`,
            );
        if (r.progress !== 1)
            problems.push(
                `${name}: progress ${r.progress}, but one tile makes each response complete (1)`,
            );
        // The angle tiles come in the same number and places as the intensity tiles, or not at
        // all (vector_overlay_tile.proto). With the angle source None, the frontend does not
        // read them, so their values are not checked.
        const place = (t: VectorTile) =>
            [t.x, t.y, t.width, t.height, t.layer, t.mip].join();
        if (
            r.angleTiles.length &&
            r.angleTiles.map(place).join(' ') !==
                r.intensityTiles.map(place).join(' ')
        )
            problems.push(
                `${name}: angle tiles at ${r.angleTiles.map(place).join(' ')}, not at the intensity tiles`,
            );
        const want = place({ ...stage.tile, values: [], infinite: [] });
        if (r.intensityTiles.map(place).join(' ') !== want)
            problems.push(
                `${name}: intensity tiles at ${r.intensityTiles.map(place).join(' ') || 'none'}, not at ${want}`,
            );
        const t = r.intensityTiles[0];
        if (t) {
            if (t.infinite.length)
                problems.push(
                    `${name}: infinite intensity at ${t.infinite.join(', ')}`,
                );
            const expected = stage.expected(r.channel).map(round);
            const values = t.values.map(round);
            const wrong = expected.findIndex((v, i) => values[i] !== v);
            if (values.length !== expected.length || wrong >= 0)
                problems.push(
                    `${name}: the intensity is not that of channel ${r.channel}: first difference at ${wrong} (${values[wrong]} for ${expected[wrong]}), ${values.length} values`,
                );
        }
        if (
            ofStage &&
            needs.every((n) => sent[n]) &&
            r.order > changedAt &&
            asksForStage(s) &&
            r.channel === stage.channel &&
            answerKey(r.channel, r) === answerKey(s.channel, s.parameters!)
        )
            answered++;
    }
    if (image) {
        const missing = needs.filter((n) => !sent[n]).map((n) => names[n]);
        if (missing.length)
            problems.push(
                `image ${image}: the stage sent no ${missing.join(', no ')} since ${stage.since}`,
            );
        const s = state(image);
        const settings = s.parameters && settingsOf(s.parameters);
        if (!settings || !sameSettings(settings, stage.settings))
            problems.push(
                `image ${image}: the last vector request asks for ${JSON.stringify(settings)}, not ${JSON.stringify(stage.settings)}`,
            );
        if (s.channel !== stage.channel)
            problems.push(
                `image ${image}: the last channel request asks for ${s.channel}, not ${stage.channel}`,
            );
        if (answered === 0)
            problems.push(
                `no response for image ${image}, channel ${stage.channel} and the requested settings after the requests of the stage since ${stage.since}`,
            );
    }
    return problems;
}

/**
 * One line for each message, for the evidence of a failed test. A message that does not parse
 * keeps its place and its error, between the others.
 */
export function vectorSummary(
    messages: (VectorMessage | VectorUnreadable)[],
    expected: (channel: number) => (number | null)[],
) {
    return messages.map((m) => {
        if (m.kind === 'unreadable') return `${m.order} ${m.error}`;
        const at = `${m.order} image ${m.image}:`;
        if (m.kind === 'open') return `${at} sent OPEN_FILE`;
        if (m.kind === 'channel')
            return `${at} sent channel ${m.channel}, stokes ${m.stokes}`;
        if (m.kind === 'parameters')
            return `${at} sent vector parameters ${m.settings}`;
        const t = m.intensityTiles[0];
        const values = t?.values ?? [];
        const want = expected(m.channel).map(round);
        const wrong = values.map(round).findIndex((v, i) => v !== want[i]);
        const finite = values.filter(
            (v) => v !== null && Number.isFinite(v),
        ).length;
        return `${at} received channel ${m.channel}, sources ${m.stokesIntensity}/${m.stokesAngle}, progress ${m.progress}, ${m.intensityTiles.length} intensity tiles, finite ${finite}, infinite ${t?.infinite.length ?? 0}, NaN ${values.filter((v) => v === null).length}, first wrong ${wrong}`;
    });
}
