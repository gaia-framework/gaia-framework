const HEADER_BYTES = 32;
const MAGIC = 0x56494147; // "GAIV", little endian
export const MAX_VOICE_AUDIO_BYTES = 4_800;

export interface VoiceAudioFrame {
  sequence: number;
  sampleOffset: number;
  capturedAtMs: number;
  pcm: Uint8Array;
}

function validate(frame: VoiceAudioFrame): void {
  if (!Number.isInteger(frame.sequence) || frame.sequence < 0 || frame.sequence > 0xffffffff
    || !Number.isSafeInteger(frame.sampleOffset) || frame.sampleOffset < 0
    || !Number.isFinite(frame.capturedAtMs) || frame.capturedAtMs < 0
    || frame.pcm.byteLength === 0 || frame.pcm.byteLength > MAX_VOICE_AUDIO_BYTES || frame.pcm.byteLength % 2 !== 0) {
    throw new Error('Invalid voice audio frame');
  }
}

export function encodeVoiceAudioFrame(frame: VoiceAudioFrame): Uint8Array {
  validate(frame);
  const bytes = new Uint8Array(HEADER_BYTES + frame.pcm.byteLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint8(4, 1);
  view.setUint8(5, 0);
  view.setUint16(6, HEADER_BYTES, true);
  view.setUint32(8, frame.sequence, true);
  view.setFloat64(12, frame.sampleOffset, true);
  view.setFloat64(20, frame.capturedAtMs, true);
  view.setUint32(28, frame.pcm.byteLength, true);
  bytes.set(frame.pcm, HEADER_BYTES);

  return bytes;
}

export function decodeVoiceAudioFrame(bytes: Uint8Array): VoiceAudioFrame {
  if (bytes.byteLength < HEADER_BYTES)
    throw new Error('Truncated voice audio frame');

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (view.getUint32(0, true) !== MAGIC || view.getUint8(4) !== 1 || view.getUint8(5) !== 0
    || view.getUint16(6, true) !== HEADER_BYTES || view.getUint32(28, true) !== bytes.byteLength - HEADER_BYTES) {
    throw new Error('Unsupported voice audio framing');
  }

  const frame = {
    sequence: view.getUint32(8, true),
    sampleOffset: view.getFloat64(12, true),
    capturedAtMs: view.getFloat64(20, true),
    pcm: bytes.subarray(HEADER_BYTES)
  };
  validate(frame);

  return frame;
}
