import type { GateMessage } from './workspace';

// Checks the vector overlay messages that a BackendGate keeps. It imports no runtime code, so a
// script outside Playwright can load it too. Event numbers are CARTA protobuf/shared/enums.proto.
export const vectorEvent = {
    setImageChannels: 6,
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
            value = body.subarray(at, at + 4);
            at += 4;
        } else throw new Error(`field ${field} has wire type ${wire}`);
        out.push({ field, wire, value });
    }
    return out;
}

const int32 = (value: number | Buffer) => (value as Buffer).readInt32LE(0);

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
export type VectorRequest =
    | {
          kind: 'channel';
          order: number;
          fileId: number;
          channel: number;
          stokes: number;
      }
    | {
          kind: 'parameters';
          order: number;
          fileId: number;
          /** Every scalar setting, as one comparable string. */
          settings: string;
          smoothingFactor: number;
          threshold: number;
          stokesIntensity: number;
          stokesAngle: number;
          compressionType: number;
      };
export type VectorResponse = {
    kind: 'response';
    order: number;
    fileId: number;
    channel: number;
    stokesIntensity: number;
    stokesAngle: number;
    compressionType: number;
    progress: number;
    intensityTiles: VectorTile[];
    angleTiles: VectorTile[];
};
export type VectorMessage = VectorRequest | VectorResponse;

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

/**
 * Decodes the vector overlay requests and responses that the gate kept, in the order they passed
 * it. `order` is the position of the message in the whole traffic. A message that does not parse
 * throws, with its position.
 */
export function vectorMessages(traffic: GateMessage[]): VectorMessage[] {
    const out: VectorMessage[] = [];
    traffic.forEach((message, order) => {
        if (!message.body) return;
        // The header: uint16 event, uint16 ICD version, uint32 request ID.
        const body = message.body.subarray(8);
        try {
            const list = fields(body);
            const get = (n: number) => list.find((f) => f.field === n)?.value;
            if (
                message.direction === 'sent' &&
                message.event === vectorEvent.setImageChannels
            ) {
                out.push({
                    kind: 'channel',
                    order,
                    fileId: get(1) === undefined ? 0 : int32(get(1)!),
                    channel: get(2) === undefined ? 0 : int32(get(2)!),
                    stokes: get(3) === undefined ? 0 : int32(get(3)!),
                });
            } else if (
                message.direction === 'sent' &&
                message.event === vectorEvent.setVectorOverlayParameters
            ) {
                const n = (k: number, read: (v: number | Buffer) => number) =>
                    get(k) === undefined ? 0 : read(get(k)!);
                const scalar = list.filter(
                    (f) => !Buffer.isBuffer(f.value) || f.wire === 5,
                );
                out.push({
                    kind: 'parameters',
                    order,
                    fileId: n(1, (v) => (v as Buffer).readUInt32LE(0)),
                    settings: JSON.stringify(
                        scalar.map((f) => [
                            f.field,
                            Buffer.isBuffer(f.value)
                                ? f.value.toString('hex')
                                : f.value,
                        ]),
                    ),
                    smoothingFactor: n(4, (v) => (v as Buffer).readUInt32LE(0)),
                    threshold: n(6, (v) => v as number),
                    stokesIntensity: n(10, int32),
                    stokesAngle: n(11, int32),
                    compressionType: n(12, (v) => v as number),
                });
            } else if (
                message.direction === 'received' &&
                message.event === vectorEvent.vectorOverlayTileData
            ) {
                const n = (k: number, read: (v: number | Buffer) => number) =>
                    get(k) === undefined ? 0 : read(get(k)!);
                out.push({
                    kind: 'response',
                    order,
                    fileId: n(1, int32),
                    channel: n(2, int32),
                    stokesIntensity: n(3, int32),
                    stokesAngle: n(4, int32),
                    compressionType: n(5, (v) => v as number),
                    progress: n(9, (v) => v as number),
                    intensityTiles: list
                        .filter((f) => f.field === 7)
                        .map((f) => tile(f.value as Buffer)),
                    angleTiles: list
                        .filter((f) => f.field === 8)
                        .map((f) => tile(f.value as Buffer)),
                });
            }
        } catch (error) {
            throw new Error(
                `message ${order} (event ${message.event}) does not parse: ${(error as Error).message}`,
            );
        }
    });
    return out;
}

/** What a W5 stage of the vector overlay asks for. */
export type VectorStage = {
    /** The position in the traffic where the stage starts, before its action. */
    since: number;
    /** The file ID of the image, read from the session. */
    fileId: number;
    channel: number;
    /** The settings that the last request for the file must carry. */
    settings: {
        smoothingFactor: number;
        threshold: number;
        stokesIntensity: number;
        stokesAngle: number;
        compressionType: number;
    };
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

/**
 * The problems of the vector overlay traffic of one stage. Every response that the page was ever
 * sent must answer a pair of a channel and settings that the page asked for earlier, for that
 * file, and carry the values of that channel. A late answer to an earlier pair is allowed. The
 * image has one tile, so each response must be complete (progress 1) and hold that one tile,
 * uncompressed. Then at least one response that came after `since` must answer the stage: the
 * file, the channel and the settings of the last request. An empty list means no problem.
 */
export function vectorProblems(messages: VectorMessage[], stage: VectorStage) {
    const problems: string[] = [];
    // The pairs that the page asked for, by file: the channel and the settings in effect after
    // each request. A request that clears the overlay (both sources below 0) asks for nothing.
    const channel = new Map<number, number>();
    const parameters = new Map<
        number,
        VectorRequest & { kind: 'parameters' }
    >();
    const asked = new Set<string>();
    const askedFiles = new Set<number>();
    const askedChannels = new Set<string>();
    const pair = (
        fileId: number,
        ch: number,
        p: {
            stokesIntensity: number;
            stokesAngle: number;
            compressionType: number;
        },
    ) =>
        JSON.stringify([
            fileId,
            ch,
            p.stokesIntensity,
            p.stokesAngle,
            p.compressionType,
        ]);
    let answered = 0;
    for (const message of messages) {
        if (message.kind === 'channel')
            channel.set(message.fileId, message.channel);
        if (message.kind === 'parameters')
            parameters.set(message.fileId, message);
        if (message.kind !== 'response') {
            const p = parameters.get(message.fileId);
            if (p && (p.stokesIntensity >= 0 || p.stokesAngle >= 0)) {
                const ch = channel.get(message.fileId) ?? 0;
                asked.add(pair(message.fileId, ch, p));
                askedFiles.add(message.fileId);
                askedChannels.add(JSON.stringify([message.fileId, ch]));
            }
            continue;
        }
        const r = message;
        const name = `response at ${r.order} (file ${r.fileId}, channel ${r.channel}, sources ${r.stokesIntensity}/${r.stokesAngle})`;
        if (!askedFiles.has(r.fileId))
            problems.push(
                `${name}: the page never asked for a vector overlay of file ${r.fileId}`,
            );
        else if (!askedChannels.has(JSON.stringify([r.fileId, r.channel])))
            problems.push(
                `${name}: the page never asked for channel ${r.channel} of file ${r.fileId}`,
            );
        else if (!asked.has(pair(r.fileId, r.channel, r)))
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
        const shapes = r.intensityTiles.map((t) => [
            t.x,
            t.y,
            t.width,
            t.height,
            t.layer,
            t.mip,
        ]);
        const want = [
            stage.tile.x,
            stage.tile.y,
            stage.tile.width,
            stage.tile.height,
            stage.tile.layer,
            stage.tile.mip,
        ];
        if (JSON.stringify(shapes) !== JSON.stringify([want]))
            problems.push(
                `${name}: intensity tiles ${JSON.stringify(shapes)}, not [${JSON.stringify(want)}]`,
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
        const p = parameters.get(stage.fileId);
        if (
            r.order >= stage.since &&
            r.fileId === stage.fileId &&
            r.channel === stage.channel &&
            p &&
            channel.get(stage.fileId) === stage.channel &&
            pair(r.fileId, r.channel, r) ===
                pair(stage.fileId, stage.channel, p)
        )
            answered++;
    }
    const p = parameters.get(stage.fileId);
    const settings = p && {
        smoothingFactor: p.smoothingFactor,
        threshold: p.threshold,
        stokesIntensity: p.stokesIntensity,
        stokesAngle: p.stokesAngle,
        compressionType: p.compressionType,
    };
    if (JSON.stringify(settings) !== JSON.stringify(stage.settings))
        problems.push(
            `the last vector request for file ${stage.fileId}: ${JSON.stringify(settings)}, not ${JSON.stringify(stage.settings)}`,
        );
    if (channel.get(stage.fileId) !== stage.channel)
        problems.push(
            `the last channel request for file ${stage.fileId}: ${channel.get(stage.fileId)}, not ${stage.channel}`,
        );
    if (answered === 0)
        problems.push(
            `no response for file ${stage.fileId}, channel ${stage.channel} and the requested settings since ${stage.since}`,
        );
    return problems;
}

/** One line for each message, for the evidence of a failed test. */
export function vectorSummary(
    messages: VectorMessage[],
    expected: (channel: number) => (number | null)[],
) {
    return messages.map((m) => {
        if (m.kind === 'channel')
            return `${m.order} sent channel: file ${m.fileId} channel ${m.channel} stokes ${m.stokes}`;
        if (m.kind === 'parameters')
            return `${m.order} sent vector parameters: file ${m.fileId} ${m.settings}`;
        const t = m.intensityTiles[0];
        const values = t?.values ?? [];
        const want = expected(m.channel).map(round);
        const wrong = values.map(round).findIndex((v, i) => v !== want[i]);
        return `${m.order} received: file ${m.fileId} channel ${m.channel} sources ${m.stokesIntensity}/${m.stokesAngle} progress ${m.progress} tiles ${m.intensityTiles.length} finite ${values.filter((v) => v !== null).length} NaN ${values.filter((v) => v === null).length} first wrong ${wrong}`;
    });
}
