import {
  gitManifest, gitRangeBytes, gitRangeLength, gitRangeWindow, gitTransferTimeoutMs,
  readGitRange, writeGitRange, type GitManifest, type GitRange,
} from '@gaia-framework/action-executor-core/checkout';
import { randomUUID } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import type { Request, Response } from 'express';
import { finished } from 'node:stream/promises';
import { RangeAuthorization, permit, samePack, uploadBytes } from './GitRanges.js';

type Start = (id: string, manifest?: GitManifest) => Promise<GitManifest>;
type Options = { key: Buffer; authorize: () => void; signal?: AbortSignal; start: Start };

class ActiveTransfer {
  private readonly authentication: RangeAuthorization;
  private readonly active = new Set<number>();
  private readonly written = new Set<number>();
  private readonly stop = new AbortController();
  private offset = 0;
  private readonly signal: AbortSignal;
  readonly id = randomUUID();
  readonly upload: boolean;

  constructor(private readonly file: FileHandle, private readonly options: Options, private manifest?: GitManifest) {
    this.authentication = new RangeAuthorization(options.key);
    this.upload = !manifest;
    this.signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(gitTransferTimeoutMs),
      ...(options.signal ? [options.signal] : [])]);
  }

  private check() {
    this.signal.throwIfAborted();
    this.options.authorize();
  }

  async handle(req: Request, res: Response) {
    const range = this.authentication.authenticate(req, this.id, this.upload);
    const { start } = range;
    this.check();
    if (!this.manifest) this.manifest = { size: range.size, digest: range.digest };
    samePack(this.manifest, range);
    if (this.active.has(start) || this.active.size >= gitRangeWindow) {
      res.status(503).end();
      return;
    }
    this.active.add(start);
    const stop = () => res.destroy();
    const timer = setTimeout(stop, 35_000).unref();
    this.signal.addEventListener('abort', stop, { once: true });
    try {
      if (this.upload) await this.write(req, res, range);
      else await this.read(res, range);
      await finished(res, { cleanup: true });
    } finally {
      clearTimeout(timer);
      this.signal.removeEventListener('abort', stop);
      this.active.delete(start);
    }
  }

  private async read(res: Response, range: GitRange) {
    const length = gitRangeLength(range);
    const data = await readGitRange(this.file, range.start, length);
    this.check();
    res.set('Content-Range', 'bytes ' + range.start + '-' + (range.start + length - 1) + '/' + range.size);
    res.set('Content-Length', String(length));
    res.set('Content-Type', 'application/octet-stream');
    res.locals.acceptedGitRange = true;
    res.status(206).end(data);
  }

  private async write(req: Request, res: Response, range: GitRange) {
    const { start } = range;
    permit(start < this.offset + gitRangeWindow * gitRangeBytes);
    const data = await uploadBytes(req, range);
    this.check();
    // A missing HTTP acknowledgement may cause a valid repeat of a completed range.
    if (start >= this.offset && !this.written.has(start)) {
      await writeGitRange(this.file, start, data);
      this.written.add(start);
      while (this.written.delete(this.offset)) this.offset += Math.min(gitRangeBytes, range.size - this.offset);
    }
    res.locals.acceptedGitRange = true;
    res.status(204).end();
  }

  async run() {
    this.check();
    const result = await this.options.start(this.id, this.manifest);
    this.check();
    permit(!this.active.size && this.manifest);
    samePack(this.manifest, result);
    if (this.upload) {
      permit(this.offset === this.manifest.size);
      samePack(this.manifest, await gitManifest(this.file, this.signal));
    }
  }

  close() {
    this.stop.abort();
  }
}

/** Scoped to the checkout owner. The agent connects back to this API, never to a URL provided by a task. */
export class GitTransfers {
  private readonly transfers = new Map<string, ActiveTransfer>();

  readonly handle = async (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store, no-transform');
    try {
      const transfer = this.transfers.get(String(req.params.id));
      permit(transfer);
      await transfer.handle(req, res);
    } catch {
      if (!res.headersSent && !res.destroyed) res.status(403).json({ error: 'Git transfer unavailable.' });
    }
  };

  async exchange(path: string, direction: 'pull' | 'push', options: Options) {
    const file = await open(path, direction === 'pull' ? 'r' : 'wx+', 0o600);
    try {
      const source = direction === 'pull' ? await gitManifest(file, options.signal) : undefined;
      const session = new ActiveTransfer(file, options, source);
      this.transfers.set(session.id, session);
      try {
        await session.run();
      } finally {
        session.close();
        this.transfers.delete(session.id);
      }
    } finally {
      await file.close();
    }
  }
}
