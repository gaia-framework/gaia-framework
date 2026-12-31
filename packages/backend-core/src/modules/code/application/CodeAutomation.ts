import { randomUUID } from 'node:crypto';
import { CodeError, field, requireCode, type Task } from '../domain/Session.js';
import { bounded, scheduleView, runView, type Schedule, type ApprovedRoutine } from '../domain/Routine.js';

type Store = {
  recent(owner: string, id: string, revision: string): string[];
  get(owner: string, id: string): Schedule | undefined;
  change(owner: string, op: string, hash: string, id: string, input: Schedule | string): void;
  due(now: number): Schedule[];
  busy(owner: string, id: string): boolean;
  advance(s: Schedule, now: number): boolean;
  remove(s: Schedule): boolean;
};

type Services = {
  workflows?: { start(server: { once(event: 'close', listener: () => void): unknown }): void };
  read?(owner: string, id: string): Task;
  catalog(owner: string): ApprovedRoutine[];
  authority(owner: string): Promise<string>;
  hash(value: string): string;
  write?(work: () => Promise<void>): Promise<void>;
  launch(owner: string, routine: ApprovedRoutine, requestId: string, paired: boolean): Promise<unknown>;
};

export class CodeAutomation {
  private working = false;
  private stopped = false;

  constructor(
    private readonly store: Store,
    private readonly services: Services,
    private readonly now: () => number = Date.now,
  ) {}

  private history(owner: string, routine: ApprovedRoutine) {
    const read = this.services.read;
    if (!read) return [];
    return this.store.recent(owner, routine.id, routine.revision).flatMap((id) => {
      try {
        const row = read(owner, id);
        return row.routine?.id === routine.id && row.routine.revision === routine.revision
          ? [runView(row)]
          : [];
      } catch (error) {
        if (error instanceof CodeError && [403, 404].includes(error.status)) return [];
        throw error;
      }
    });
  }

  observe(owner: string, id: unknown, revision: unknown) {
    const routine = this.select(owner, id, revision);
    const latest = this.history(owner, routine)[0];
    const schedule = this.store.get(owner, routine.id);
    return {
      state: latest?.state ?? 'never',
      savedChecks: latest?.savedChecks ?? 'unknown',
      scheduled: !!schedule && schedule.revision === revision,
      needsAttention:
        latest?.state === 'failed' || latest?.state === 'blocked' || latest?.savedChecks === 'failed',
    };
  }

  private ready(owner: string, routine: ApprovedRoutine) {
    if (!routine.requiresPassing) return true;
    const source = this.services.catalog(owner).find((r) => r.id === routine.requiresPassing);
    if (!source || !this.services.read) return false;
    const [id] = this.store.recent(owner, source.id, source.revision);
    if (!id) return false;
    const task = this.services.read(owner, id);
    return (
      task.routine?.revision === source.revision &&
      task.routine.id === source.id &&
      runView(task).savedChecks === 'passed'
    );
  }

  available(owner: string) {
    return this.services.catalog(owner).length > 0;
  }

  list(owner: string) {
    return {
      routines: this.services.catalog(owner).map((r) => ({
        ...r,
        prerequisiteMet: r.requiresPassing ? this.ready(owner, r) : undefined,
        recentRuns: this.history(owner, r),
        schedule: scheduleView(this.store.get(owner, r.id)),
      })),
    };
  }

  private select(owner: string, id: unknown, revision: unknown) {
    const routine = this.services.catalog(owner).find((r) => r.id === id);
    requireCode(
      routine && routine.revision === revision,
      'Routine changed. Review the current definition.',
      409,
    );
    return routine;
  }

  run(owner: string, input: Record<string, unknown>, paired: boolean) {
    const routine = this.select(owner, input.id, input.revision);
    requireCode(this.ready(owner, routine), 'Run the required checks first', 409);
    return this.services.launch(owner, routine, field(input.requestId, 100), paired);
  }

  async schedule(owner: string, input: Record<string, unknown>) {
    const authority = await this.services.authority(owner);
    const routine = this.select(owner, input.id, input.revision);
    const request = field(input.requestId, 100);
    const fingerprint = this.services.hash(
      JSON.stringify([routine.id, routine.revision, input.intervalMinutes, input.limit, input.cancel]),
    );
    if (input.cancel !== undefined) {
      this.store.change(owner, request, fingerprint, routine.id, field(input.cancel, 100));
    } else {
      const intervalMinutes = bounded(input.intervalMinutes, 60, 10080);
      this.store.change(owner, request, fingerprint, routine.id, {
        owner,
        id: randomUUID(),
        routineId: routine.id,
        revision: routine.revision,
        intervalMinutes,
        remaining: bounded(input.limit, 1, 30),
        next: this.now() + intervalMinutes * 60000,
        authority,
      });
    }
    return this.list(owner);
  }

  async tick() {
    if (this.working || this.stopped) return;
    this.working = true;
    try {
      const due = this.store.due(this.now());
      if (!due.length) return;
      const runEntry = async (entry: (typeof due)[number]) => {
        try {
          const authority = await this.services.authority(entry.owner);
          if (this.stopped) return;
          if (authority !== entry.authority) {
            this.store.remove(entry);
            return;
          }
          const routine = this.select(entry.owner, entry.routineId, entry.revision);
          // Claim before dispatch. Never replay an uncertain command or catch up a backlog.
          if (!this.store.advance(entry, this.now()) || this.store.busy(entry.owner, routine.id)) return;
          if (!this.ready(entry.owner, routine)) return;
          await this.services.launch(
            entry.owner,
            routine,
            'scheduled-' + entry.id + '-' + entry.remaining,
            false,
          );
        } catch (error) {
          if (error instanceof CodeError && [401, 403, 404, 409].includes(error.status))
            this.store.remove(entry);
          else console.warn('Code automation could not confirm a scheduled run');
        }
      };
      const dispatch = async () => {
        for (const entry of due) {
          if (this.stopped) return;
          await runEntry(entry);
        }
      };
      if (this.services.write) await this.services.write(dispatch);
      else await dispatch();
    } finally {
      this.working = false;
    }
  }

  start(server: { once(event: 'close', listener: () => void): unknown }) {
    this.services.workflows?.start(server);
    const check = () => void this.tick().catch(() => console.warn('Code schedule scan unavailable'));
    const timer = setInterval(check, 30000);
    timer.unref();
    server.once('close', () => {
      this.stopped = true;
      clearInterval(timer);
    });
    check();
  }
}
