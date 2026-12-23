import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, realpath, rm, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { ActionContext } from '@gaia-framework/action-executor-core';
import { publishArtifacts } from '../../actions/publishArtifacts.js';
import { containsControlCharacters } from '../protocol/ActionFrames.js';

/** Snapshot untrusted files through verified open descriptors before the trusted uploader reads them. */
export async function publishIsolatedArtifacts(payload: unknown, context: ActionContext,
  options: { stateDirectory: string; maximumBytes: number; localDocker?: boolean }): Promise<void> {
  let staging: string | undefined;
  try {
    if (process.platform !== 'linux' || !Number.isSafeInteger(options.maximumBytes) || options.maximumBytes < 1) throw new Error('Unsupported snapshot platform or byte limit');
    const root = await realpath(context.env.rootDir);
    const names = artifactPaths(payload, options.localDocker === true);
    staging = await mkdtemp(path.join(options.stateDirectory, 'artifact-transfer-'));
    let remaining = options.maximumBytes;
    for (const name of names) remaining -= await snapshot(root, name, staging, remaining);
    await publishArtifacts(payload, { ...context, env: { ...context.env, rootDir: staging } });
  } catch {
    context.sendResp({ id: context.messageId, action: context.action, success: false, error: 'Artifact snapshot is unavailable or exceeds its resource limit' });
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true });
  }
}

function artifactPaths(payload: unknown, localDocker: boolean): string[] {
  if (!payload || typeof payload !== 'object' || !('artifacts' in payload) || !Array.isArray(payload.artifacts)
    || payload.artifacts.length < 1 || payload.artifacts.length > 20) throw new Error('Invalid artifact count');
  const result = payload.artifacts.map((item: unknown) => {
    if (!item || typeof item !== 'object' || !('path' in item) || typeof item.path !== 'string') throw new Error('Invalid artifact entry');
    // Match the original Local Docker uploader before checking confinement and duplicates.
    const name = localDocker ? item.path.replaceAll('\\', '/') : item.path;
    if (!name.startsWith('artifacts/') || path.posix.normalize(name) !== name || name.includes('\\')
      || containsControlCharacters(name) || name.length > 4096) throw new Error('Invalid artifact path');
    return name;
  });
  if (new Set(result).size !== result.length) throw new Error('Duplicate artifact path');
  return result;
}

async function snapshot(root: string, name: string, staging: string, maximumBytes: number): Promise<number> {
  const file = await open(path.resolve(root, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    const opened = await realpath(`/proc/self/fd/${file.fd}`);
    const relative = path.relative(path.join(root, 'artifacts'), opened);
    if (!info.isFile() || info.size > maximumBytes || !relative || relative === '..'
      || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('Artifact descriptor failed type, size or directory checks');
    const destination = path.join(staging, name);
    await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
    const output = await open(destination, 'wx', 0o600);
    try { return await copySnapshot(file, output, maximumBytes); }
    finally { await output.close(); }
  } finally { await file.close(); }
}

async function copySnapshot(file: FileHandle, output: FileHandle, maximumBytes: number): Promise<number> {
  let total = 0;
  const buffer = Buffer.alloc(65536);
  for (; ;) {
    const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
    if (!bytesRead) break;
    total += bytesRead;
    if (total > maximumBytes) throw new Error('Artifact snapshot exceeds its byte limit');
    let written = 0;
    while (written < bytesRead) {
      const { bytesWritten } = await output.write(buffer, written, bytesRead - written);
      if (bytesWritten === 0) throw new Error('Artifact snapshot write made no progress');
      written += bytesWritten;
    }
  }
  await output.sync();
  return total;
}
