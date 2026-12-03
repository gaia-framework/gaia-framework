/** Direct API/worker transport only. Never send these frames through durable event buses. */
export interface VoiceMediaFrame {
  kind: 'input' | 'output' | 'archive';
  sequence: number;
  startMs: number;
  endMs: number;
  pcm: Uint8Array;
}

const kinds = ['input', 'output', 'archive'] as const;
const HEADER = 32;

export function encodeVoiceMediaFrame(frame: VoiceMediaFrame): Uint8Array {
  validate(frame);
  const bytes = new Uint8Array(HEADER + frame.pcm.byteLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x474d4631);
  view.setUint8(4, 1);
  view.setUint8(5, kinds.indexOf(frame.kind));
  view.setUint32(8, frame.sequence, true);
  view.setFloat64(12, frame.startMs, true);
  view.setFloat64(20, frame.endMs, true);
  view.setUint32(28, frame.pcm.byteLength, true);
  bytes.set(frame.pcm, HEADER);

  return bytes;
}

export function decodeVoiceMediaFrame(bytes: Uint8Array): VoiceMediaFrame {
  if (bytes.byteLength < HEADER)
    throw new Error('Incomplete media frame');

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (view.getUint32(0) !== 0x474d4631 || view.getUint8(4) !== 1 || view.getUint8(5) > 2
    || view.getUint16(6) !== 0 || view.getUint32(28, true) !== bytes.byteLength - HEADER)
    throw new Error('Invalid media framing');

  const frame = {
    kind: kinds[view.getUint8(5)],
    sequence: view.getUint32(8, true),
    startMs: view.getFloat64(12, true),
    endMs: view.getFloat64(20, true),
    pcm: bytes.subarray(HEADER)
  };
  validate(frame);

  return frame;
}

function validate(frame: VoiceMediaFrame): void {
  if (!Number.isSafeInteger(frame.sequence) || frame.sequence < 0 || frame.sequence > 0xffffffff
    || !Number.isFinite(frame.startMs) || frame.startMs < 0 || !Number.isFinite(frame.endMs) || frame.endMs < frame.startMs
    || !frame.pcm.byteLength || frame.pcm.byteLength > 48000 || frame.pcm.byteLength % 2)
    throw new Error('Invalid media frame');
}
