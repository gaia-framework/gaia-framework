import { gitTransferTimeoutMs } from '@gaia-framework/action-executor-core/checkout';
import { createWriteStream } from 'node:fs';
import { readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { command } from './RepositoryCommand.js';

// Git protocol v2, one pinned want and one already present commit. No thin
// packs, shallow boundaries, URI redirection, ref selection or agent input.
// https://git-scm.com/docs/gitprotocol-v2#_fetch
function line(value: string) {
  return (value.length + 5).toString(16).padStart(4, '0') + value + '\n';
}

function negotiation(head: string, base: string) {
  return line('command=fetch') + '0001' + line('no-progress') + line('ofs-delta') +
    line('want ' + head) + line('have ' + base) + line('done') + '0000';
}

function frameSize(header: Buffer) {
  const hex = header.toString('latin1', 0, 4);
  if (!/^[a-f0-9]{4}$/.test(hex)) throw new Error('Malformed Git packet');
  const size = Number.parseInt(hex, 16);
  if (size === 0) return 4;
  if (size < 5 || size > 65520) throw new Error('Invalid Git packet length');
  return size;
}

// HTTP read boundaries are unrelated to Git packet boundaries. Buffer at
// most one partial packet and let the file stream apply backpressure.
class PackReader {
  private readonly packet = Buffer.alloc(65520);
  private count = 0;
  private size = 4;
  private phase: 'header' | 'data' | 'done' = 'header';

  private consume() {
    const payload = this.packet.subarray(4, this.size);
    if (this.phase === 'header') {
      if (payload.toString('latin1') !== 'packfile\n') throw new Error('Missing Git pack section');
      this.phase = 'data';
    } else if (!payload.length) {
      this.phase = 'done';
    } else if (payload[0] === 1) {
      return Buffer.from(payload.subarray(1));
    } else if (payload[0] !== 2) {
      // Never expose untrusted sideband errors or progress in the task.
      throw new Error('Git upload failed');
    }
  }

  *read(chunk: Buffer) {
    let offset = 0;
    while (offset < chunk.length) {
      if (this.phase === 'done') throw new Error('Trailing Git data');
      const bytes = chunk.copy(this.packet, this.count, offset, offset + this.size - this.count);
      offset += bytes;
      this.count += bytes;
      if (this.count === 4) this.size = frameSize(this.packet);
      if (this.count === this.size) {
        const data = this.consume();
        if (data) yield data;
        this.count = 0;
        this.size = 4;
      }
    }
  }

  finish() {
    if (this.phase !== 'done' || this.count) throw new Error('Incomplete Git response');
  }
}

async function* unpack(body: NonNullable<Response['body']>) {
  const reader = body.getReader();
  const packets = new PackReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      yield* packets.read(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
    packets.finish();
  } finally {
    await reader.cancel().catch(() => {});
  }
}

type Source = {
  repository: string; expectedHead: string; authorization: string;
  base: string; request: typeof fetch;
};

async function receive(directory: string, source: Source, signal: AbortSignal) {
  const { repository, expectedHead, base, authorization, request } = source;
  const response = await request('https://github.com/' + repository + '.git/git-upload-pack', {
    method: 'POST', redirect: 'error', signal,
    headers: {
      'Git-Protocol': 'version=2',
      'Content-Type': 'application/x-git-upload-pack-request',
      Accept: 'application/x-git-upload-pack-result',
      Authorization: 'Basic ' + Buffer.from('x-access-token:' + authorization).toString('base64'),
    },
    body: negotiation(expectedHead, base),
  });
  if (response.status !== 200 || !response.body ||
      response.headers.get('content-type') !== 'application/x-git-upload-pack-result') {
    await response.body?.cancel();
    throw new Error('Git download unavailable');
  }
  const output = createWriteStream(join(directory, 'incoming.pack'), { flags: 'wx', mode: 0o600 });
  await pipeline(unpack(response.body), output, { signal });
}

async function install(directory: string, signal: AbortSignal) {
  // The relay can validate pack structure, deltas and checksum, but does
  // not have the base (including unchanged .gitattributes blobs). Only
  // the receiving checkout has both halves for index-pack --strict.
  const result = await command('git', ['-c', 'pack.writeReverseIndex=false', 'index-pack', 'incoming.pack'],
    directory, '', signal, undefined, { githubSync: 'pack' });
  const hash = result.toString().split(/\s/)[0];
  if (!/^[a-f0-9]{40}$/.test(hash)) throw new Error('Invalid Git pack');
  const name = join(directory, 'objects', 'pack', 'pack-' + hash);
  await rename(join(directory, 'incoming.pack'), name + '.pack');
  await rename(join(directory, 'incoming.idx'), name + '.idx');
}

/** Only called for a verified forward range in an exclusively borrowed private directory. */
export async function githubPackDownload(directory: string, source: Source, reused: boolean, parent?: AbortSignal) {
  const timeout = AbortSignal.timeout(gitTransferTimeoutMs);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  if (!reused) {
    await command('git', ['init', '--bare', '--template=', '-q'], directory, '', signal);
    await receive(directory, source, signal);
    await install(directory, signal);
  }
  const objects = join(directory, 'objects', 'pack');
  const names = (await readdir(objects)).filter(name => /^pack-[a-f0-9]{40}\.pack$/.test(name));
  const type = await command('git', ['--no-replace-objects', 'cat-file', '-t', source.expectedHead], directory, '', signal);
  if (names.length !== 1 || type.toString().trim() !== 'commit') throw new Error('Missing GitHub head');
  return join(objects, names[0]);
}
