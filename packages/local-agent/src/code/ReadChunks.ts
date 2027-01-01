import { isDeepStrictEqual } from 'node:util';
import type { Scope } from './Checkout.js';
import { guard, type LocalGrant } from './Grant.js';

const reads = new Set(['review', 'preview', 'committed', 'uncommitted', 'staged', 'unstaged', 'last', 'file', 'entries', 'branches']);
const chunkBytes = 9 * 1024;
type Binding = { handle: string; grant: LocalGrant; task: Scope; registeredFolder?: boolean; folderKey?: Buffer };
type Snapshot = { binding: Binding; op: string; bytes: Buffer; next: number; timer: NodeJS.Timeout };

function part(bytes: Buffer, index: number) {
  const start = index * chunkBytes;
  const count = Math.ceil(bytes.length / chunkBytes);
  return { index, count, data: bytes.toString('base64', start, start + chunkBytes) };
}

/** A continuation reads one immutable response. It never runs the original operation again. */
export class ReadChunks {
  private readonly pending = new Map<string, Snapshot>();

  constructor(private readonly idleMs = 90000) {}

  reply(binding: Binding, op: string, nonce: string, value: unknown, enabled: boolean) {
    const result = value ?? null;
    if (!enabled || !reads.has(op)) return { accepted: true, result };
    const bytes = Buffer.from(JSON.stringify(result));
    if (bytes.length <= chunkBytes) return { accepted: true, result };
    guard(bytes.length <= 2 * 1024 * 1024 && this.pending.size < 8 && !this.pending.has(nonce));
    const timer = setTimeout(() => this.pending.delete(nonce), this.idleMs).unref();
    this.pending.set(nonce, { binding, op, bytes, next: 1, timer });
    return { accepted: true, chunk: part(bytes, 0) };
  }

  next(binding: Binding, args: unknown[]) {
    const [op, nonce, index] = args;
    guard(args.length === 3 && typeof nonce === 'string');
    const entry = this.pending.get(nonce);
    guard(entry && op === entry.op && index === entry.next);
    guard(entry.binding.folderKey === binding.folderKey && isDeepStrictEqual(entry.binding, binding));
    const chunk = part(entry.bytes, index);
    entry.next++;
    if (entry.next === chunk.count) {
      clearTimeout(entry.timer);
      this.pending.delete(nonce);
    } else {
      entry.timer.refresh();
    }
    return chunk;
  }
}
