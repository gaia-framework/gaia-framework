import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { AnthropicSseTraceResult } from './AnthropicSseTraceObserver.ts';
import type { WebModelResponseTraceEvent } from './WebModelResponseTraceObserver.ts';

export interface WebModelTraceFlush {
  /** Whether diagnostic writes drained successfully; this is not a provider or Run verdict. */
  complete: boolean;
  pending: number;
  failed: number;
}

type TraceWrite = (path: string, text: string) => Promise<void>;

/** Diagnostic I/O never delays a provider chunk or changes its outcome. */
export class WebAcceptanceModelTrace {
  private readonly pending = new Set<Promise<void>>();
  private failed = 0;
  private readonly write: TraceWrite;

  constructor(write: TraceWrite = async (path, text) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text, { flag: 'wx' });
  }) {
    this.write = write;
  }

  record(path: string, result: AnthropicSseTraceResult): void {
    const suffix = result.kind === 'completed' ? '.response.json' : '.trace.json';

    this.enqueue(path + suffix, () => JSON.stringify(result.kind === 'completed' ? result.response : result.diagnostic));
  }

  recordRequest(path: string, metadata: object): void {
    this.enqueue(path, () => JSON.stringify(metadata));
  }

  recordPreheadersFailure(path: string, reason: 'cancel' | 'timeout' | 'error'): void {
    this.enqueue(path + '.transport.json', () => JSON.stringify({ phase: 'headers', endedAt: new Date().toISOString(), reason }));
  }

  recordResponse(path: string, event: WebModelResponseTraceEvent): void {
    const suffix = { json: '.response.json', headers: '.headers.json', terminal: '.transport.json' }[event.kind];

    this.enqueue(path + suffix, () => event.kind === 'json' ? event.text : JSON.stringify(event.metadata));
  }

  private enqueue(path: string, serialize: () => string): void {
    try {
      if (this.pending.size >= 32) {
        this.failed += 1;

        return;
      }

      const text = serialize();

      if (Buffer.byteLength(text, 'utf8') > 210_000) throw new Error('Trace projection exceeds its storage bound');

      const work = Promise.resolve().then(() => this.write(path, text))
        .catch(() => { this.failed += 1; }).finally(() => { this.pending.delete(work); });

      this.pending.add(work);
    } catch {
      this.failed += 1;
    }
  }

  async flush(timeoutMs = 2000): Promise<WebModelTraceFlush> {
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      await Promise.race([
        Promise.allSettled(this.pending),
        new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); }),
      ]);
    } finally {
      clearTimeout(timer);
    }

    return { complete: this.pending.size === 0 && this.failed === 0, pending: this.pending.size, failed: this.failed };
  }
}
