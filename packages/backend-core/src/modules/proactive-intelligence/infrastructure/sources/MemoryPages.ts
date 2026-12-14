import { isDeepStrictEqual } from 'node:util';
import type {
  MemoryAppService,
  MemoryPageDto,
} from '../../../../core/application/services/memory/MemoryAppService.js';
import type { LearnedMemory } from '../../../../core/domain/models/memories/ConsolidatedMemory.js';
import type { ContextScope } from '../../../../core/domain/models/projects/ContextScope.js';
import type { CognitiveMemoryStore } from '../../../../core/domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import { SourceError } from '../connected/SourceChecks.js';

// Each pass runs during live evidence validation as well as background sweeps.
// General context stays bounded. For a larger source, page the independent
// open-commitment index to exhaustion, with the same scope and access checks.
const pageSize = 100;
const maxPages = 3;
export const recentContextSize = pageSize * maxPages;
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

async function windowOf<T extends { id: string }, Cursor>(
  read: ReadPage<T, Cursor>,
  pageLimit = maxPages,
): Promise<MemoryBatch<T>> {
  const rows = new Map<string, T>();
  const seen = new Set<string>();
  const pages: Page<T, Cursor>[] = [];
  let cursor: Cursor | undefined;
  for (let index = 0; index < pageLimit; index++) {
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
    const key = JSON.stringify(page.next);
    if (!page.items.length || seen.has(key)) throw new SourceError('incomplete');
    seen.add(key);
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
  outstanding: boolean | 'linked' = false,
) {
  return windowOf<LearnedMemory, LearnedCursor>(
    async (after) => {
      if (!(await store.learning(userId))) throw new SourceError('blocked');
      // This port has no nextCursor. Look ahead one row to identify an exact final page.
      const results = await store.list(
        userId,
        context,
        outstanding ? 'prospective' : undefined,
        undefined,
        false,
        undefined,
        outstanding === true ? 'open' : undefined,
        outstanding === 'linked' || undefined,
        {
          limit: pageSize + 1,
          ...(after && { after }),
        },
      );
      if (results.length <= pageSize) return { items: results };
      const items = results.slice(0, pageSize);
      const last = items.at(-1)!;
      if (last.recordedAt === undefined || !Number.isFinite(last.recordedAt))
        throw new SourceError('incomplete');
      return { items, next: { time: last.recordedAt, id: last.id } };
    },
    outstanding ? Infinity : maxPages,
  );
}

export async function savedPages(
  service: Pick<MemoryAppService, 'listMemories'>,
  userId: string,
  projectId: string | null,
  outstanding = false,
) {
  return windowOf<MemoryPageDto['memories'][number], string>(
    async (cursor) => {
      const page = await service.listMemories(userId, {
        projectId,
        ...(outstanding && { commitmentCandidates: true }),
        limit: pageSize,
        ...(cursor && { cursor }),
      });
      return { items: page.memories, next: page.nextCursor, total: page.total };
    },
    outstanding ? Infinity : maxPages,
  );
}

export async function withOutstanding<T extends { id: string }>(
  read: (outstanding: boolean) => Promise<MemoryBatch<T>>,
) {
  const recent = await read(false);
  if (recent.complete || recent.rows.length < recentContextSize) return recent;
  const active = await read(true);
  const byId = new Map(recent.rows.map((row) => [row.id, row]));
  for (const row of active.rows) {
    const prior = byId.get(row.id);
    if (prior && !isDeepStrictEqual(prior, row)) throw new SourceError('incomplete');
    byId.set(row.id, row);
  }
  // Other context kinds (e.g. episodic patterns) still have a bounded window.
  return { rows: [...byId.values()], complete: false };
}
