import type { BridgeConfig } from './protocol.ts';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, sep } from 'node:path';

// The launcher and the registration CLI share this boundary. External
// installations can opt in to a dedicated directory on the desktop host.
async function configurationPath(file: string) {
  if (!isLocal(file) || !/^[\p{L}\p{N}_. ()-]+\.json$/iu.test(basename(file))) {
    throw new Error('Invalid bridge file. Choose a local JSON configuration.');
  }
  const location = join(await realpath(dirname(file)), basename(file));
  const roots = [homedir(), process.env.LOCALAPPDATA, process.env.GAIA_CODE_BRIDGE_CONFIG_ROOT, tmpdir()];
  for (const root of roots) {
    if (!isLocal(root)) continue;
    const parent = await realpath(root).catch(() => undefined);
    if (!parent || dirname(parent) === parent) continue;
    if (location.startsWith(parent + sep)) return location;
  }
  throw new Error('Choose a configuration in your home directory or set GAIA_CODE_BRIDGE_CONFIG_ROOT.');
}

function isLocal(file: unknown): file is string {
  if (typeof file !== 'string' || !isAbsolute(file) || /^[/\\]{2}/.test(file)) return false;
  if (process.platform === 'win32' && !/^[a-z]:[\\/][^:]+$/i.test(file)) return false;
  return !file.split(/[/\\]/).includes('..');
}

// Both registration and Chrome startup must read the same local, regular file.
// Keep the launcher's original path so an existing registration can be updated.
export async function readLocalFile(file: string, limit: number) {
  if (!isLocal(file)) {
    throw new Error('Choose an absolute path on the local computer.');
  }
  const expected = await lstat(file);
  if (!expected.isFile() || expected.size > limit) throw new Error('Invalid bridge file.');

  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const actual = await handle.stat();
    if (
      !actual.isFile() ||
      actual.dev !== expected.dev ||
      actual.ino !== expected.ino ||
      actual.size > limit
    ) {
      throw new Error('Bridge file changed. Try again.');
    }
    const data = Buffer.alloc(actual.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== actual.size) throw new Error('Incomplete bridge file.');
    return data.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

export async function readConfiguration(file: string): Promise<Record<string, unknown>> {
  const raw = await readLocalFile(await configurationPath(file), 1024 * 1024);
  const config = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
  if (!config || typeof config !== 'object' || Array.isArray(config))
    throw new Error('Invalid bridge configuration.');
  return config;
}

export async function readBridge(file: string): Promise<BridgeConfig> {
  const data = await readConfiguration(file);
  const { extensionId, chatExtensionId, host, endpoint, keyFile, origins } = data;
  if (
    typeof extensionId !== 'string' ||
    typeof host !== 'string' ||
    typeof endpoint !== 'string' ||
    typeof keyFile !== 'string' ||
    !Array.isArray(origins) ||
    !origins.every((value) => typeof value === 'string')
  )
    throw new Error('Invalid bridge configuration.');

  return {
    extensionId,
    host,
    endpoint,
    keyFile,
    origins,
    chatExtensionId: typeof chatExtensionId === 'string' ? chatExtensionId : undefined,
    allowTaskRequests: data.allowTaskRequests === true,
    allowStoreExtension: data.allowStoreExtension === true,
    allowSelectedHttps: data.allowSelectedHttps === true,
  };
}

export async function readBridgeKey(file: string) {
  const key = await readLocalFile(file, 32);
  if (key.length !== 32) throw new Error('Use a private 32-byte bridge key.');
  return key;
}
