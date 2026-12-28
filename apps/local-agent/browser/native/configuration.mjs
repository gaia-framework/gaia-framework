import { lstat, open, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';

// Both registration and Chrome startup must read the same local, regular file.
// Keep the launcher's original path so an existing registration can be updated.
async function readLocalFile(file, limit) {
  if (typeof file !== 'string' || !isAbsolute(file) || /^[/\\]{2}/.test(file)) {
    throw new Error('Choose an absolute path on the local computer.');
  }
  const directory = await realpath(dirname(file));
  const location = join(directory, basename(file));
  const expected = await lstat(location);
  if (!expected.isFile() || expected.size > limit) throw new Error('Invalid bridge file.');

  const handle = await open(location, 'r');
  try {
    const actual = await handle.stat();
    if (!actual.isFile() || actual.dev !== expected.dev || actual.ino !== expected.ino || actual.size > limit) {
      throw new Error('Bridge file changed. Try again.');
    }
    const data = Buffer.alloc(actual.size + 1);
    const { bytesRead } = await handle.read(data);
    if (bytesRead !== actual.size) throw new Error('Incomplete bridge file.');
    return data.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export async function readConfiguration(file) {
  const raw = await readLocalFile(file, 1024 * 1024);
  const config = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid bridge configuration.');
  return config;
}

export async function readBridgeKey(file) {
  const key = await readLocalFile(file, 32);
  if (key.length !== 32) throw new Error('Use a private 32-byte bridge key.');
  return key;
}
