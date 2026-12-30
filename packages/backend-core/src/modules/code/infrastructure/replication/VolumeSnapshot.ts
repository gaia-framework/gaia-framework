import { createHmac, createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, open, readdir, lstat, writeFile, unlink, mkdtemp, rename, rm } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import { requireCode } from '../../domain/Session.js';

const compress = promisify(gzip),
  inflate = promisify(gunzip);
const invalid = 'Invalid or incomplete Code storage replica';
const validRepo = /^[a-z0-9_-]{1,100}\.git$/i;

function safe(name: string) {
  const parts = name.split('/');
  return (
    name === 'sessions.db' ||
    (parts.length > 1 &&
      validRepo.test(parts[0]) &&
      parts.every(
        (p) =>
          p !== '.' &&
          p !== '..' &&
          p.length > 0 &&
          !/[\\:]/.test(p) &&
          !Array.from(p).some((c) => c.codePointAt(0)! < 32) &&
          !/[. ]$/.test(p) &&
          !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p),
      ))
  );
}

type Entry = [string, string];

export function replicaKey() {
  const value = process.env.GAIA_CODE_REPLICA_KEY;
  requireCode(
    value && /^[0-9a-f]{64}$/i.test(value),
    'Provide a private 32-byte GAIA_CODE_REPLICA_KEY in hexadecimal',
    503,
  );
  return Buffer.from(value, 'hex');
}

// Keep metadata and file data in fixed-size binary records. PostgreSQL stores
// opaque authenticated chunks. Only the ordered list of IDs lives in the seal.
export interface ChunkStore {
  put(id: string, encrypted: () => Promise<Buffer>): Promise<void>;
  get(id: string): Promise<Buffer>;
}

const blockSize = 2 * 1024 * 1024;
const magic = Buffer.from('GAIAVOL2');

function seal(raw: Buffer, context: Buffer, key: Buffer) {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(context);
  return Buffer.concat([iv, cipher.update(raw), cipher.final(), cipher.getAuthTag()]);
}

function unseal(blob: Buffer, context: Buffer, key: Buffer) {
  requireCode(Buffer.isBuffer(blob) && blob.length > 28, invalid, 503);
  const cipher = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12));
  cipher.setAAD(context);
  cipher.setAuthTag(blob.subarray(-16));
  return Buffer.concat([cipher.update(blob.subarray(12, -16)), cipher.final()]);
}

const blockContext = (volume: string, id: string) =>
  Buffer.from(JSON.stringify(['code-block-v2', volume, id]));

function identify(volume: string, data: Buffer, key: Buffer) {
  return createHmac('sha256', key).update(blockContext(volume, '')).update(data).digest('hex');
}

export async function captureVolume(
  dir: string,
  db: DatabaseSync,
  aad: Buffer,
  key: Buffer,
  volume: string,
  store: ChunkStore,
) {
  const ids: string[] = [];
  const page = Buffer.allocUnsafe(blockSize);
  let used = 0;
  async function flush() {
    if (!used) return;
    const data = page.subarray(0, used);
    const id = identify(volume, data, key);
    await store.put(id, async () => seal(await compress(data, { level: 1 }), blockContext(volume, id), key));
    ids.push(id);
    used = 0;
  }
  async function add(path: string, name: string) {
    const info = await lstat(path);
    const label = Buffer.from(name);
    requireCode(
      info.isFile() && safe(name) && label.length <= 65535 && Number.isSafeInteger(info.size),
      invalid,
      503,
    );
    // A pack starts on its own boundary so changes in the index don't rewrite it.
    if (info.size >= blockSize || used + 10 + label.length > blockSize) await flush();
    page.writeUInt16BE(label.length, used);
    page.writeDoubleBE(info.size, used + 2);
    label.copy(page, used + 10);
    used += 10 + label.length;
    const file = await open(path, 'r');
    try {
      const current = await file.stat();
      requireCode(current.ino === info.ino && current.size === info.size && current.isFile(), invalid, 503);
      let remaining = info.size;
      while (remaining > 0) {
        if (used === blockSize) await flush();
        const { bytesRead } = await file.read(page, used, Math.min(remaining, blockSize - used), null);
        requireCode(bytesRead > 0, invalid, 503);
        remaining -= bytesRead;
        used += bytesRead;
      }
      const final = await file.stat();
      requireCode(final.size === current.size && final.mtimeMs === current.mtimeMs, invalid, 503);
    } finally {
      await file.close();
    }
    if (info.size >= blockSize) await flush();
  }
  async function visit(prefix: string) {
    for (const entry of await readdir(join(dir, prefix), { withFileTypes: true })) {
      const name = prefix + '/' + entry.name;
      requireCode(safe(name) && !entry.isSymbolicLink() && !name.endsWith('.lock'), invalid, 503);
      if (entry.isDirectory()) await visit(name);
      else await add(join(dir, name), name);
    }
  }
  const temp = join(dir, '.snapshot-' + randomUUID());
  try {
    await backup(db, temp);
    await add(temp, 'sessions.db');
    await flush();
  } finally {
    await unlink(temp).catch(() => {});
  }
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.name.endsWith('.git')) continue;
    requireCode(validRepo.test(entry.name) && entry.isDirectory() && !entry.isSymbolicLink(), invalid, 503);
    await visit(entry.name);
    await flush();
  }
  return Buffer.concat([
    magic,
    seal(Buffer.concat(ids.map((id) => Buffer.from(id, 'hex'))), Buffer.concat([magic, aad]), key),
  ]);
}

async function unpackBlocks(
  stage: string,
  blob: Buffer,
  key: Buffer,
  aad: Buffer,
  volume: string,
  store: ChunkStore,
) {
  const ids = unseal(blob.subarray(magic.length), Buffer.concat([magic, aad]), key);
  requireCode(ids.length > 0 && ids.length % 32 === 0, invalid, 503);
  let remaining = 0,
    first = true,
    file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    for (let index = 0; index < ids.length; index += 32) {
      const id = ids.subarray(index, index + 32).toString('hex');
      const encrypted = await store.get(id);
      const data = await inflate(unseal(encrypted, blockContext(volume, id), key), {
        maxOutputLength: blockSize,
      });
      requireCode(data.length && identify(volume, data, key) === id, invalid, 503);
      let pos = 0;
      while (pos < data.length) {
        if (!file) {
          const header = readBlockHeader(data, pos, first);
          remaining = header.remaining;
          pos = header.pos;
          const name = header.name;
          first = false;
          const path = join(stage, name);
          await mkdir(dirname(path), { recursive: true, mode: 0o700 });
          file = await open(path, 'wx', 0o600);
        }
        const take = Math.min(remaining, data.length - pos);
        if (take) {
          await file.writeFile(data.subarray(pos, pos + take));
          remaining -= take;
          pos += take;
        }
        if (!remaining) {
          await file.close();
          file = undefined;
        }
      }
    }
    requireCode(!file && !first, invalid, 503);
  } finally {
    await file?.close();
  }
}

function readBlockHeader(data: Buffer, pos: number, first: boolean) {
  requireCode(pos + 10 <= data.length, invalid, 503);
  const length = data.readUInt16BE(pos);
  const remaining = data.readDoubleBE(pos + 2);
  pos += 10;
  requireCode(
    Number.isSafeInteger(remaining) && remaining >= 0 && pos + length <= data.length,
    invalid,
    503,
  );
  const name = data.toString('utf8', pos, pos + length);
  pos += length;
  requireCode(safe(name) && (!first || name === 'sessions.db'), invalid, 503);
  return { name, remaining, pos };
}

// Only the old single-blob format needs these historical expansion bounds.
async function unpackLegacy(stage: string, blob: Buffer, aad: Buffer, key: Buffer) {
  const legacyBytes = 64 * 1024 * 1024;
  requireCode(blob.length <= legacyBytes * 2, invalid, 503);
  const files: Entry[] = JSON.parse(
    (await inflate(unseal(blob, aad, key), { maxOutputLength: legacyBytes * 2 })).toString(),
  );
  requireCode(Array.isArray(files) && files.length <= 20000 && files[0]?.[0] === 'sessions.db', invalid, 503);
  let size = 0;
  for (const [name, encoded] of files) {
    requireCode(safe(name), invalid, 503);
    const path = join(stage, name),
      content = Buffer.from(encoded, 'base64');
    requireCode((size += content.length) <= legacyBytes, invalid, 503);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, content, { mode: 0o600, flag: 'wx' });
  }
}

export async function restoreVolume(
  dest: string,
  blob: Buffer,
  aad: Buffer,
  key: Buffer,
  volume: string,
  epoch: string,
  store: ChunkStore,
) {
  requireCode(Buffer.isBuffer(blob), invalid, 503);
  await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(join(dirname(dest), '.' + basename(dest) + '-recover-'));
  try {
    if (blob.subarray(0, magic.length).equals(magic))
      await unpackBlocks(stage, blob, key, aad, volume, store);
    else await unpackLegacy(stage, blob, aad, key);
    const check = new DatabaseSync(join(stage, 'sessions.db'), { readOnly: true });
    try {
      requireCode(check.prepare('PRAGMA quick_check').get()?.quick_check === 'ok', invalid, 503);
      for (const item of check
        .prepare("SELECT data FROM jobs WHERE json_extract(data,'$.base') IS NOT NULL")
        .all()) {
        const task = JSON.parse(String(item.data));
        if (task.host === 'Managed Docker') {
          requireCode(
            validRepo.test(task.id + '.git') && (await lstat(join(stage, task.id + '.git', 'HEAD'))).isFile(),
            invalid,
            503,
          );
        }
      }
    } finally {
      check.close();
    }
    await writeFile(join(stage, 'coordinator.id'), volume, { mode: 0o600, flag: 'wx' });
    await writeFile(join(stage, 'replica.epoch'), epoch, { mode: 0o600, flag: 'wx' });
    // The marker is absent until every file and the journal are verified.
    await rename(stage, dest);
  } catch (error) {
    await rm(stage, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
