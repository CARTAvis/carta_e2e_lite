// The few parts of the interface to the backend (ICD version 100) that the tests read or fake. The
// messages are defined in carta-protobuf.

/** The event types in the header of a message. */
export const icdEvent = {
    openFile: 4,
    rasterTileData: 32,
    contourImageData: 46,
    vectorOverlayTileData: 82,
    cancelRequest: 1000,
    requestProgress: 1001,
    momentCalculation: 1002,
    momentCalculationAck: 1003,
    pvCalculation: 1004,
    pvCalculationAck: 1005,
    pvPreviewRequest: 1006,
    pvPreviewImage: 1007,
    fittingCalculation: 1008,
    fittingCalculationAck: 1009,
    regionAnalysis: 1010,
    regionAnalysisData: 1011,
    setImageView: 1012,
    setAxisPositions: 1021,
    setChannelMapView: 1013,
    frameSync: 1014,
    frameReceived: 1015,
    planeHistogram: 1016,
} as const;

/** The error codes of an `Outcome`. */
export const icdError = { cancelled: 9, internal: 10 } as const;

/** The header is the event type, the ICD version and the ID of the request. */
const HEADER_LENGTH = 8;
export const eventOf = (message: Buffer) =>
    message.length >= HEADER_LENGTH ? message.readUInt16LE(0) : -1;
export const requestIdOf = (message: Buffer) => message.readUInt32LE(4);

/** Whether a message is the CANCEL_REQUEST of a request. Its only field is the ID, a fixed32. */
export const isCancelOf = (message: Buffer, request: Buffer) =>
    eventOf(message) === icdEvent.cancelRequest &&
    message.readUInt32LE(HEADER_LENGTH + 1) === requestIdOf(request);

/** The answer to a request: its header with another event type, and the fields of the answer. */
export function answerTo(request: Buffer, event: number, ...fields: Buffer[]) {
    const header = Buffer.from(request.subarray(0, HEADER_LENGTH));
    header.writeUInt16LE(event, 0);
    return Buffer.concat([header, ...fields]);
}

function varint(value: number) {
    const bytes: number[] = [];
    do {
        const rest = Math.floor(value / 128);
        bytes.push((value % 128) + (rest ? 128 : 0));
        value = rest;
    } while (value);
    return Buffer.from(bytes);
}

export const intField = (field: number, value: number) =>
    Buffer.concat([varint(field * 8), varint(value)]);

export function floatField(field: number, value: number) {
    const bytes = Buffer.alloc(4);
    bytes.writeFloatLE(value);
    return Buffer.concat([varint(field * 8 + 5), bytes]);
}

export function doubleField(field: number, value: number) {
    const bytes = Buffer.alloc(8);
    bytes.writeDoubleLE(value);
    return Buffer.concat([varint(field * 8 + 1), bytes]);
}

export function fixedIntField(field: number, value: number) {
    const bytes = Buffer.alloc(4);
    bytes.writeInt32LE(value);
    return Buffer.concat([varint(field * 8 + 5), bytes]);
}

/** A text, or a message made of the given fields. */
export function field(number: number, ...parts: (Buffer | string)[]) {
    const body = Buffer.concat(parts.map((part) => Buffer.from(part as any)));
    return Buffer.concat([varint(number * 8 + 2), varint(body.length), body]);
}

/** An `Outcome` as the field `number` of an answer. Without a code it says that the request worked. */
export const outcomeField = (number: number, code = 0, message = '') =>
    field(
        number,
        ...(code ? [intField(1, code)] : []),
        ...(message ? [field(2, message)] : []),
    );

/** The values of one field, in the order of the message. Which of them is right depends on the type of the field. */
type DecodedField = { int?: number; double?: number; bytes?: Buffer }[];

/** Reads the fields of a message without its header, or of a message in a field. */
export function decodeFields(body: Buffer) {
    const fields = new Map<number, DecodedField>();
    let at = 0;
    const readVarint = () => {
        let value = 0;
        let factor = 1;
        for (;;) {
            const byte = body[at++];
            value += (byte & 127) * factor;
            if (byte < 128) return value;
            factor *= 128;
        }
    };
    while (at < body.length) {
        const key = readVarint();
        const value: DecodedField[number] = {};
        switch (key % 8) {
            case 0:
                value.int = readVarint();
                break;
            case 1:
                value.double = body.readDoubleLE(at);
                at += 8;
                break;
            case 5:
                value.int = body.readInt32LE(at);
                at += 4;
                break;
            case 2: {
                const length = readVarint();
                value.bytes = body.subarray(at, at + length);
                at += length;
                break;
            }
            default:
                throw new Error(`Unknown wire type of the key ${key}`);
        }
        const number = Math.floor(key / 8);
        fields.set(number, [...(fields.get(number) ?? []), value]);
    }
    const first = (number: number) => fields.get(number)?.[0];
    return {
        has: (number: number) => fields.has(number),
        /** A number that is left out is 0. */
        int: (number: number) => first(number)?.int ?? 0,
        double: (number: number) => first(number)?.double ?? 0,
        /** The content of a text, of bytes or of a message. */
        bytes: (number: number) => first(number)?.bytes ?? Buffer.alloc(0),
        message: (number: number) =>
            decodeFields(first(number)?.bytes ?? Buffer.alloc(0)),
        messages: (number: number) =>
            (fields.get(number) ?? []).map(({ bytes }) => decodeFields(bytes!)),
    };
}
export type DecodedMessage = ReturnType<typeof decodeFields>;

export const decodeMessage = (message: Buffer) =>
    decodeFields(message.subarray(HEADER_LENGTH));

/** Reads a `RegionShape`. */
export const decodeRegionShape = (shape: DecodedMessage) => ({
    regionType: shape.int(1),
    controlPoints: shape
        .messages(2)
        .map((point) => ({ x: point.double(1), y: point.double(2) })),
    rotation: shape.double(3),
    ...(shape.has(4) ? { referenceFileId: shape.int(4) } : {}),
});

/** Reads what the tests check of a MOMENT_CALCULATION. */
export function decodeMomentCalculation(message: Buffer) {
    const request = decodeMessage(message);
    const selection = request.message(1);
    const stokes = selection.message(3);
    return {
        fileId: selection.int(1),
        channels: selection.has(2)
            ? {
                  min: selection.message(2).int(1),
                  max: selection.message(2).int(2),
              }
            : undefined,
        stokes: stokes.has(2)
            ? { computed: stokes.int(2) }
            : { index: stokes.int(1) },
        region: selection.has(4)
            ? decodeRegionShape(selection.message(4))
            : undefined,
        moments: request.messages(2).map((output) => output.int(1)),
        fileIds: request.messages(2).map((output) => output.int(2)),
        restFreq: request.has(6) ? request.double(6) : undefined,
    };
}

/** Reads an `ImagePlane`. */
function decodePlane(plane: DecodedMessage) {
    const stokes = plane.message(3);
    return {
        fileId: plane.int(1),
        channel: plane.int(2),
        stokes: stokes.has(2)
            ? { computed: stokes.int(2) }
            : { index: stokes.int(1) },
    };
}

/** The calculations that a REGION_ANALYSIS can ask for, by the field that holds their settings. */
const analysisKinds = {
    7: 'statistics',
    8: 'quantiles',
    9: 'spectrum',
    10: 'quantileSpectrum',
    11: 'histogram',
    12: 'point',
} as const;
export type AnalysisKind = (typeof analysisKinds)[keyof typeof analysisKinds];

/** Reads what the tests check of a REGION_ANALYSIS. */
export function decodeRegionAnalysis(message: Buffer) {
    const request = decodeMessage(message);
    const kind = Object.entries(analysisKinds).find(([number]) =>
        request.has(Number(number)),
    );
    return {
        requestId: requestIdOf(message),
        analysisId: request.int(1),
        plane: decodePlane(request.message(2)),
        region: request.has(3)
            ? decodeRegionShape(request.message(3))
            : undefined,
        isLive: request.int(4) === 1,
        isFollowingStokes: request.int(5) === 1,
        isDraft: request.int(6) === 1,
        kind: kind?.[1] as AnalysisKind | undefined,
        isCube: request.message(11).int(1) === 1,
    };
}

/** The request that a CANCEL_REQUEST names. */
export const cancelledIdOf = (message: Buffer) =>
    message.readUInt32LE(HEADER_LENGTH + 1);

/** The file ID of the plane of a REGION_ANALYSIS_DATA. */
export const fileIdOfResult = (message: Buffer) =>
    decodePlane(decodeMessage(message).message(1)).fileId;

/** The numbers of a `repeated sfixed32` field, which comes as one block of bytes. */
function packedInts(message: DecodedMessage, number: number) {
    const bytes = message.bytes(number);
    return Array.from({ length: bytes.length / 4 }, (_, i) =>
        bytes.readInt32LE(4 * i),
    );
}

/** Reads a SET_IMAGE_VIEW. */
export function decodeImageView(message: Buffer) {
    const view = decodeMessage(message);
    return {
        requestId: requestIdOf(message),
        fileId: view.int(1),
        /** Left out when only the view changes. */
        newPlane: view.has(2) ? decodePlane(view.message(2)) : undefined,
        newTiles: packedInts(view, 3),
        visibleTiles: packedInts(view, 4),
    };
}

/** Reads a SET_CHANNEL_MAP_VIEW. */
export function decodeChannelMapView(message: Buffer) {
    const view = decodeMessage(message);
    const range = (number: number) =>
        view.has(number)
            ? {
                  min: view.message(number).int(1),
                  max: view.message(number).int(2),
              }
            : undefined;
    return {
        fileId: view.int(1),
        isShown: view.int(2) === 1,
        visibleChannels: range(3),
        newChannels: range(4),
        newTiles: packedInts(view, 5),
    };
}

/** Reads a FRAME_SYNC, the start or the end of a frame. */
export function decodeFrameSync(message: Buffer) {
    const frame = decodeMessage(message);
    return {
        requestId: requestIdOf(message),
        frameId: frame.int(1),
        isEnd: frame.int(3) === 1,
        planes: frame.messages(2).map((plane) => ({
            plane: decodePlane(plane.message(1)),
            /** The code of the outcome. 0 if all is well. */
            code: plane.message(2).int(1),
            tileCount: plane.int(3),
        })),
    };
}
