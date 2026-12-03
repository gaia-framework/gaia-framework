import { createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';

export const MAX_RELEASE_ARCHIVE_BYTES = 1_073_741_824;
const BLOCK = 512;
const CHUNK = 65_536;

export interface ReleaseArchiveCommitment { sha256: string; bytes: number }
export interface ReleaseUstarHeader {
  name: string;
  type: 'file' | 'directory' | 'symlink';
  mode: number;
  size: number;
  linkname: string;
}

/** Narrow framing gate, not a filesystem extractor. The existing codec checks header checksums. */
export async function* strictReleaseUstarFrames(file: FileHandle, commitment: ReleaseArchiveCommitment,
  headers: ReleaseUstarHeader[], maximumMembers: number): AsyncGenerator<Buffer> {
  assertArchiveCommitment(commitment);
  const hash = createHash('sha256');
  let position = 0;
  const read = async (size: number): Promise<Buffer> => {
    if (position + size > commitment.bytes) invalid();
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const result = await file.read(bytes, offset, size - offset, position + offset);
      if (!result.bytesRead) invalid();
      offset += result.bytesRead;
    }
    position += size;
    hash.update(bytes);
    return bytes;
  };
  while (position < commitment.bytes) {
    const block = await read(BLOCK);
    if (isZero(block)) {
      yield block;
      const second = await read(BLOCK);
      assertZeroPadding(second);
      yield second;
      while (position < commitment.bytes) {
        const padding = await read(Math.min(CHUNK, commitment.bytes - position));
        assertZeroPadding(padding);
        yield padding;
      }
      if (hash.digest('hex') !== commitment.sha256) invalid();
      return;
    }
    const header = readReleaseUstarHeader(block);
    if (headers.length >= maximumMembers) invalid();
    headers.push(header);
    yield block;
    let remaining = header.size;
    while (remaining) {
      const body = await read(Math.min(CHUNK, remaining));
      remaining -= body.length;
      yield body;
    }
    const count = (BLOCK - header.size % BLOCK) % BLOCK;
    if (count) {
      const padding = await read(count);
      assertZeroPadding(padding);
      yield padding;
    }
  }
  invalid(); // A full header/body sequence without two terminal zero blocks is incomplete.
}

export function assertArchiveCommitment(value: ReleaseArchiveCommitment): void {
  if (!/^[a-f0-9]{64}$/.test(value.sha256) || !Number.isSafeInteger(value.bytes)
    || value.bytes < BLOCK * 2 || value.bytes > MAX_RELEASE_ARCHIVE_BYTES || value.bytes % BLOCK) invalid();
}

export function readReleaseUstarHeader(block: Buffer): ReleaseUstarHeader {
  assertUstarHeaderFormat(block);
  const type = releaseType(block[156]);
  const name = field(block, 0, 100), prefix = field(block, 345, 155);
  const mode = octal(block, 100, 8), size = octal(block, 124, 12);
  assertUstarHeaderProfile(block, name, mode);
  // Checksum syntax is strict here; its value is checked by tar-stream, using these same bytes.
  octal(block, 148, 8);
  const linkname = field(block, 157, 100);
  assertUstarBodyShape(type, size, linkname);

  return { name: prefix ? prefix + '/' + name : name, type, mode, size, linkname };
}

function assertUstarHeaderFormat(block: Buffer): void {
  if (block.length !== BLOCK || block.subarray(257, 263).toString('binary') !== 'ustar\0'
    || block.subarray(263, 265).toString('ascii') !== '00' || !isZero(block.subarray(500))) invalid();
}

function assertUstarHeaderProfile(block: Buffer, name: string, mode: number): void {
  if (!name || mode > 0o777 || octal(block, 108, 8) || octal(block, 116, 8)
    || octal(block, 136, 12) || field(block, 265, 32) || field(block, 297, 32)
    || octal(block, 329, 8) || octal(block, 337, 8)) invalid();
}

function assertUstarBodyShape(type: ReleaseUstarHeader['type'], size: number, linkname: string): void {
  if (type !== 'file' && size !== 0 || type !== 'symlink' && linkname || type === 'symlink' && !linkname) invalid();
}

/** Export preflight: codec's USTAR name/prefix split must succeed without its PAX fallback. */
export function assertUstarRepresentable(name: string, linkname = ''): void {
  assertUstarTextFields(name, linkname);
  let prefix = '', suffix = name;
  while (Buffer.byteLength(suffix) > 100) {
    const slash = suffix.indexOf('/');
    if (slash < 0) invalid();
    prefix += (prefix ? '/' : '') + suffix.slice(0, slash);
    suffix = suffix.slice(slash + 1);
  }
  if (!suffix || Buffer.byteLength(prefix) > 155) invalid();
}

function assertUstarTextFields(name: string, linkname: string): void {
  if (!ascii(name) || linkname && !ascii(linkname) || Buffer.byteLength(linkname) > 100) invalid();
}

function releaseType(flag: number): ReleaseUstarHeader['type'] {
  if (flag === 48) return 'file';
  if (flag === 50) return 'symlink';
  if (flag === 53) return 'directory';
  invalid(); // Includes PAX/GNU/sparse/hardlink/device/FIFO and NUL-type variants.
}

function octal(block: Buffer, start: number, length: number): number {
  const bytes = block.subarray(start, start + length);
  if (bytes.some(byte => byte !== 0 && byte !== 32 && (byte < 48 || byte > 55))) invalid();
  const text = bytes.toString('ascii');
  if (!/^[0-7]+[\0 ]+$/.test(text)) invalid();
  const number = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(number) || number < 0) invalid();

  return number;
}

function field(block: Buffer, start: number, length: number): string {
  const bytes = block.subarray(start, start + length), zero = bytes.indexOf(0);
  const value = zero < 0 ? bytes : bytes.subarray(0, zero);
  if (zero >= 0 && !isZero(bytes.subarray(zero))) invalid();
  if (value.some(byte => byte < 32 || byte > 126)) invalid();
  const result = value.toString('ascii');
  if (!ascii(result)) invalid();

  return result;
}

function ascii(value: string): boolean { return /^[\x20-\x7e]*$/.test(value); }

function assertZeroPadding(bytes: Buffer): void { if (!isZero(bytes)) invalid(); }

function isZero(bytes: Buffer): boolean { return bytes.every(byte => byte === 0); }

function invalid(): never { throw new Error('Machine release strict USTAR archive is invalid'); }
