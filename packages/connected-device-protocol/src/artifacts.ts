import { ArtifactChunkFrame } from "./types.js";
import { validateProtocolId } from "./topics.js";

const MAGIC = new Uint8Array([0x47, 0x41, 0x49, 0x41]);
const VERSION = 1;
const MAX_TRANSFER_ID_BYTES = 128;
const SHA256_BYTES = 32;
const FIXED_HEADER_BYTES = 4 + 1 + 1 + 4 + 8 + 4 + SHA256_BYTES;

export function encodeArtifactChunkFrame(frame: ArtifactChunkFrame): Uint8Array {
  validateProtocolId(frame.transferId, "artifact transfer ID");
  validateSequence(frame.sequence);
  validateOffset(frame.offset);
  if (!/^[a-f0-9]{64}$/i.test(frame.sha256)) throw new Error("Artifact chunk SHA-256 is invalid");
  if (!(frame.bytes instanceof Uint8Array) || frame.bytes.byteLength === 0) throw new Error("Artifact chunk bytes are empty");

  const transferId = new TextEncoder().encode(frame.transferId);
  if (transferId.byteLength > MAX_TRANSFER_ID_BYTES) throw new Error("Artifact transfer ID is too long");
  const output = new Uint8Array(FIXED_HEADER_BYTES + transferId.byteLength + frame.bytes.byteLength);
  output.set(MAGIC, 0);
  const view = new DataView(output.buffer);
  view.setUint8(4, VERSION);
  view.setUint8(5, transferId.byteLength);
  view.setUint32(6, frame.sequence, false);
  view.setBigUint64(10, BigInt(frame.offset), false);
  view.setUint32(18, frame.bytes.byteLength, false);
  output.set(hexToBytes(frame.sha256), 22);
  output.set(transferId, FIXED_HEADER_BYTES);
  output.set(frame.bytes, FIXED_HEADER_BYTES + transferId.byteLength);
  return output;
}

export function decodeArtifactChunkFrame(input: Uint8Array, maximumPacketBytes = 262_144): ArtifactChunkFrame {
  if (!(input instanceof Uint8Array) || input.byteLength < FIXED_HEADER_BYTES + 1 || input.byteLength > maximumPacketBytes) {
    throw new Error("Artifact chunk frame size is invalid");
  }
  if (!MAGIC.every((value, index) => input[index] === value) || input[4] !== VERSION) {
    throw new Error("Artifact chunk frame header is invalid");
  }
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const transferIdLength = view.getUint8(5);
  const sequence = view.getUint32(6, false);
  const offsetBigInt = view.getBigUint64(10, false);
  const byteLength = view.getUint32(18, false);
  if (transferIdLength === 0 || transferIdLength > MAX_TRANSFER_ID_BYTES) throw new Error("Artifact transfer ID length is invalid");
  const expectedLength = FIXED_HEADER_BYTES + transferIdLength + byteLength;
  if (expectedLength !== input.byteLength) throw new Error("Artifact chunk frame length does not match its header");
  if (offsetBigInt > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Artifact chunk offset is too large");
  const transferId = new TextDecoder("utf-8", { fatal: true }).decode(input.subarray(FIXED_HEADER_BYTES, FIXED_HEADER_BYTES + transferIdLength));
  validateProtocolId(transferId, "artifact transfer ID");
  const sha256 = bytesToHex(input.subarray(22, 22 + SHA256_BYTES));
  return {
    transferId,
    sequence,
    offset: Number(offsetBigInt),
    sha256,
    bytes: input.slice(FIXED_HEADER_BYTES + transferIdLength),
  };
}

function validateSequence(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > 4_294_967_295) throw new Error("Artifact chunk sequence is invalid");
}

function validateOffset(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Artifact chunk offset is invalid");
}

function hexToBytes(value: string): Uint8Array {
  return Uint8Array.from(value.match(/.{2}/g)!.map(byte => Number.parseInt(byte, 16)));
}

function bytesToHex(value: Uint8Array): string {
  return Array.from(value, byte => byte.toString(16).padStart(2, "0")).join("");
}
