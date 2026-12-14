import { isDeepStrictEqual } from 'node:util';
import type { MemoryAppService, MemoryPageDto } from '../../../../core/application/services/memory/MemoryAppService.js';
import type { LearnedMemory } from '../../../../core/domain/models/memories/ConsolidatedMemory.js';
import type { ContextScope } from '../../../../core/domain/models/projects/ContextScope.js';
import type { CognitiveMemoryStore } from '../../../../core/domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import { SourceError } from '../connected/SourceChecks.js';

// Each pass runs during live evidence validation as well as background sweeps.
// Keep a bounded prefix per source. Never infer absence from the final page.
const pageSize = 100;
const maxPages = 3;
export interface MemoryBatch<T> {
  rows: T[];
  complete: boolean;
}

interface Page<T, Cursor> {
  items: T[];
  next?: Cursor;
  total?: number;
}
type ReadPage<T, Cursor> = (cursor?: Cursor) => Promise<Page<T, Cursor>>;

async function windowOf<T extends { id: string }, Cursor>(read: ReadPage<T, Cursor>): Promise<MemoryBatch<T>> {
  const rows = new Map<string, T>();
  const pages: Page<T, Cursor>[] = [];
  let cursor: Cursor | undefined;
  for (let index = 0; index < maxPages; index++) {
    const page = await read(cursor);
    if (page.items.length > pageSize || (index && page.total !== pages[0].total))
      throw new SourceError('incomplete');
    for (const row of page.items) {
      const prior = rows.get(row.id);
      if (!row.id || (prior && !isDeepStrictEqual(prior, row))) throw new SourceError('incomplete');
      rows.set(row.id, row);
    }
    if (page.next === undefined) {
      if (page.total !== undefined && page.total !== rows.size) throw new SourceError('incomplete');
      pages.push(page);
      break;
    }
    if (!page.items.length || pages.some((p) => isDeepStrictEqual(p.next, page.next)))
      throw new SourceError('incomplete');
    pages.push(structuredClone(page));
    cursor = page.next;
  }
  // Neither port promises a snapshot across calls. Recheck prior pages (including
  // row contents and permissions) before using their evidence with the final page.
  for (let index = pages.length - 2; index >= 0; index--) {
    const current = await read(pages[index - 1]?.next);
    if (!isDeepStrictEqual(pages[index], current)) throw new SourceError('incomplete');
  }
  return { rows: [...rows.values()], complete: pages.at(-1)?.next === undefined };
}

interface LearnedCursor {
  time: number;
  id: string;
}
export async function learnedPages(
  store: Pick<CognitiveMemoryStore, 'list' | 'learning'>,
  userId: string,
  context: ContextScope,
) {
  return windowOf<LearnedMemory, LearnedCursor>(async (after) => {
    if (!(await store.learning(userId))) throw new SourceError('blocked');
    // This port has no nextCursor. Look ahead one row to identify an exact final page.
    const results = await store.list(userId, context, undefined, undefined, false, undefined, undefined, undefined, {
      limit: pageSize + 1,
      ...(after && { after }),
    });
    if (results.length <= pageSize) return { items: results };
    const items = results.slice(0, pageSize);
    const last = items.at(-1)!;
    if (last.recordedAt === undefined || !Number.isFinite(last.recordedAt)) throw new SourceError('incomplete');
    return { items, next: { time: last.recordedAt, id: last.id } };
  });
}

export async function savedPages(
  service: Pick<MemoryAppService, 'listMemories'>,
  userId: string,
  projectId: string | null,
) {
  return windowOf<MemoryPageDto['memories'][number], string>(
    async (cursor) => {
      const page = await service.listMemories(userId, { projectId, limit: pageSize, ...(cursor && { cursor }) });
      return { items: page.memories, next: page.nextCursor, total: page.total };
    },
  );
}
