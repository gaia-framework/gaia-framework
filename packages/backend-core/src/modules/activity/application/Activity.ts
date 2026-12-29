import { AppError } from '../../../shared/types/errorTypes.js';
import type { DelegationService } from '../../delegation/application/DelegationService.js';
import { item, terminal, time, type Assignment, type Status } from '../../delegation/domain/Assignment.js';

export interface Row {
  id: string;
  source: string;
  sourceId: string;
  title: string;
  detail: string;
  status: string;
  updatedAt: string;
  revision: number;
  actions: string[];
  needsYou: boolean;
  conversationId?: string;
  projectId?: string;
  assistantId?: string;
  nextCheckAt?: string;
  total?: number;
  changeLimit?: number;
  changesUsed?: number;
  done?: number;
  children?: string[];
  section: 'now' | 'monitoring' | 'history';
}

export type Incomplete = () => void;
type Source = (
  owner: string,
  incomplete: Incomplete,
  history: boolean,
) => Promise<Row[]> | AsyncIterable<Row[]>;
export type Sources = Record<string, Source>;
export type Query = { section?: Row['section']; cursor?: string; limit?: number };

interface Delegations {
  store: Pick<DelegationService['store'], 'list' | 'scan'>;
  visible: DelegationService['visible'];
}

export const sourceLimit = 400;
const statuses: Status[] = [
  'proposed',
  'monitoring',
  'waiting',
  'review',
  'paused',
  'running',
  'completed',
  'failed',
  'stopped',
  'expired',
  'uncertain',
];

function assignmentRow(a: Assignment): Row {
  if (!statuses.includes(a.status)) throw new Error('Unsupported assignment status');
  const entry = item(a);
  const section =
    entry.needsYou || a.status === 'running'
      ? 'now'
      : terminal(a) && !a.nextCheckAt
        ? 'history'
        : 'monitoring';
  const children = a.steps.flatMap(({ kind, executionId }) => {
    if (!executionId) return [];
    if (kind === 'workflow') return ['workflow:' + executionId];
    if (kind === 'remind') return ['task:' + executionId];
    return [];
  });
  return { ...entry, section, children };
}

const key = (row: Row) => Number(row.needsYou) + '|' + row.updatedAt + '|' + row.id;

function decode(cursor?: string) {
  if (cursor === undefined) return;
  const invalid = () => new AppError(400, 'Invalid activity cursor.');
  if (!cursor || cursor.length > 800) throw invalid();
  const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  const [attention, at, id, ...extra] = decoded.split('|');
  if (
    !['0', '1'].includes(attention) ||
    !id ||
    extra.length ||
    Buffer.from(decoded).toString('base64url') !== cursor ||
    !Number.isFinite(Date.parse(at)) ||
    time(Date.parse(at)) !== at
  )
    throw invalid();
  return decoded;
}

function unique(rows: Row[]) {
  const latest = new Map<string, Row>();
  for (const row of rows) {
    const prior = latest.get(row.id);
    if (
      !prior ||
      prior.revision < row.revision ||
      (prior.revision === row.revision && row.updatedAt > prior.updatedAt)
    )
      latest.set(row.id, row);
  }
  return latest.values();
}

// SQL windows are disjoint by primary key. Keep only the requested page and
// one lookahead item, plus enough information to suppress nested executions
// even when the parent itself falls on a different page.
class Projection {
  private readonly parents = new Map<string, Pick<Row, 'section' | 'needsYou'>[]>();
  readonly items: Row[] = [];
  eligible = 0;
  active = 0;
  needsYou = 0;

  constructor(
    private readonly section?: Row['section'],
    private readonly limit = 0,
    private readonly cursor?: string,
    private readonly include?: (row: Row) => boolean,
  ) {}

  private nested(row: Row) {
    return this.parents
      .get(row.id)
      ?.some(
        (parent) =>
          (parent.section !== 'history' || row.section === 'history') && (!row.needsYou || parent.needsYou),
      );
  }

  add(source: string, rows: Row[], incomplete: Incomplete) {
    for (const row of unique(rows)) {
      if (!row.id || row.source !== source || !Number.isFinite(Date.parse(row.updatedAt))) {
        incomplete();
        continue;
      }
      if (this.nested(row)) continue;
      for (const child of row.children ?? []) {
        const parents = this.parents.get(child) ?? [];
        parents.push({ section: row.section, needsYou: row.needsYou });
        this.parents.set(child, parents);
      }
      if (row.needsYou) this.needsYou++;
      if (row.section !== 'history') this.active++;
      if (
        this.include
          ? this.include(row)
          : row.section === this.section && (!this.cursor || key(row) < this.cursor)
      ) {
        this.eligible++;
        this.items.push(row);
      }
    }
    this.items.sort((a, b) => {
      if (key(a) > key(b)) {
        return -1;
      }
      if (key(a) < key(b)) {
        return 1;
      }
      return 0;
    });
    if (this.items.length > this.limit + 1) this.items.length = this.limit + 1;
  }
}

export class Activity {
  constructor(
    private readonly delegation: Delegations,
    private readonly sources: Sources,
    private readonly visibilityKey?: (a: Assignment) => string,
  ) {}

  private async *assignments(
    owner: string,
    incomplete: Incomplete,
    observe?: (assignment: Assignment) => void,
  ) {
    const { store } = this.delegation;
    const batches = store.scan?.(owner, sourceLimit, incomplete) ?? [
      await store.list(owner, sourceLimit + 1),
    ];
    for await (const batch of batches) {
      const rows: Row[] = [];
      const checked = new Map<string, boolean>();
      for (const assignment of batch) {
        try {
          const scope = this.visibilityKey?.(assignment) ?? assignment.id;
          const allowed = checked.get(scope) ?? (await this.delegation.visible(owner, assignment));
          checked.set(scope, allowed);
          if (allowed) {
            rows.push(assignmentRow(assignment));
            observe?.(assignment);
          }
        } catch {
          incomplete();
        }
      }
      yield rows;
    }
  }

  private async read(
    owner: string,
    section?: Row['section'],
    limit?: number,
    cursor?: string,
    include?: (row: Row) => boolean,
    observe?: (assignment: Assignment) => void,
  ) {
    const page = new Projection(section, limit, cursor, include);
    const unavailable = new Set<string>();
    const collect = async (source: string, read: Source) => {
      const incomplete = () => unavailable.add(source);
      try {
        const windows = read(owner, incomplete, !!include || section === 'history');
        if (Symbol.asyncIterator in windows) {
          for await (const rows of windows) page.add(source, rows, incomplete);
        } else page.add(source, await windows, incomplete);
      } catch {
        incomplete();
      }
    };
    // Index parent links before considering children, including older parents.
    await collect('delegation', (id, incomplete) => this.assignments(id, incomplete, observe));
    await Promise.all(Object.entries(this.sources).map(([name, read]) => collect(name, read)));
    const counts = { needsYou: page.needsYou, active: page.active, asOf: time(Date.now()) };
    return {
      rows: page.items,
      eligible: page.eligible,
      counts,
      partial: [...unavailable].sort((left, right) => left.localeCompare(right)),
    };
  }

  async highlights(
    owner: string,
    include: (row: Row) => boolean,
    observe?: (assignment: Assignment) => void,
  ) {
    return this.read(owner, undefined, 3, undefined, include, observe);
  }

  async summary(owner: string) {
    const { counts, partial } = await this.read(owner);
    return { ...counts, partial };
  }

  async page(owner: string, query: Query) {
    const cursor = decode(query.cursor);
    const limit = query.limit ?? 30;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new AppError(400, 'Invalid activity limit.');
    const { rows, counts, partial } = await this.read(owner, query.section ?? 'now', limit, cursor);
    const items = rows.slice(0, limit).map(({ section: _, children: _children, ...row }) => row);
    const nextCursor =
      rows.length > limit ? Buffer.from(key(rows[limit - 1])).toString('base64url') : undefined;
    return { ...counts, partial, items, nextCursor };
  }
}
