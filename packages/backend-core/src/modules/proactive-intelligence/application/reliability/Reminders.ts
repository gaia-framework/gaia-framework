import { reminderId } from '../../domain/CommitmentCoverage.js';
import {
  personal,
  sameDestination,
  iso,
  type InsightSettings,
  type Candidate,
} from '../../domain/Insight.js';
import { timed, type Alert } from '../../domain/reliability/Policy.js';
import { visible } from '../../domain/CategoryPolicy.js';
import { collect, match, type Match } from '../Selection.js';
import type { Account, Repository, Sources } from '../Ports.js';

type Reservation = NonNullable<Alert['task']>;
function allowed(a: Account, c: Candidate) {
  const grant = a.grantedAt?.autoReminders;
  const pledge = c.evidence.filter((e) => e.label !== 'Stated priority');
  return (
    !!grant &&
    timed(c) &&
    sameDestination(c, personal) &&
    !c.covered &&
    c.key.startsWith('memory:') &&
    pledge.length > 0 &&
    pledge.every((e) => e.source === 'learned' && !!e.conversationId && Date.parse(e.observedAt) >= grant)
  );
}

function reservation(a: Account, { candidate: c, row }: Match, now: number): Reservation | undefined {
  if (!allowed(a, c) || row.alert?.acknowledged || row.state !== 'active' || row.alert?.protected) return;
  const previous = row.alert?.task;
  if (previous)
    return previous.stage === 'pending' && previous.at + 120000 <= now && Date.parse(previous.dueAt) > now
      ? previous
      : undefined;
  const deadline = Date.parse(c.confirmedDueAt!);
  if (!Number.isFinite(deadline) || deadline <= now) return;
  const preferred = deadline - a.settings.reliability!.leadMinutes * 60000;
  const id = reminderId(a.userId, c);
  return { id, dueAt: iso(preferred > now ? preferred : deadline), stage: 'pending', at: now };
}

// The task's primary key is also the recovery key. A restart can recover the
// same reservation without asking a model to decide if a second task is safe.
export async function scheduleApproved(
  a: Account,
  eligible: Match[],
  db: Repository,
  sources: Sources,
  config: InsightSettings,
  clock: () => number,
) {
  const p = a.settings;
  if (
    config.automaticRemindersEnabled === false ||
    !config.actionsEnabled ||
    !visible(config, 'commitment') ||
    !config.memoryEnabled ||
    config.shadow ||
    p.shadow ||
    p.paused ||
    !p.reliability?.autoReminders ||
    !p.sources.includes('learned') ||
    !p.sources.includes('activity') ||
    !sources.scheduleReminder
  )
    return;
  const due = eligible.filter((m) => reservation(a, m, clock())).slice(0, 10);
  if (!due.length) return;
  const live = await collect(sources, a, personal, clock(), config);
  const current = match(await db.items(a.userId, personal), live, clock());
  const scheduled = new Set<string>();
  for (const { row } of due) {
    const found = current.find((m) => m.row.id === row.id && m.row.revision === row.revision);
    const task = found && reservation(a, found, clock());
    if (!task || !found) continue;
    const key = JSON.stringify([
      found.candidate.summary.trim().toLowerCase(),
      found.candidate.confirmedDueAt,
    ]);
    if (scheduled.has(key)) continue;
    scheduled.add(key);
    if (!(await db.alerts.reminder(a, row, { ...task, at: clock() }, true))) continue;
    if ((await db.account(a.userId)).revision !== a.revision) return;
    let stage: Reservation['stage'] = 'scheduled';
    try {
      await sources.scheduleReminder(a, found.candidate, task.id, task.dueAt);
    } catch {
      stage = 'uncertain';
    }
    await db.alerts.reminder(a, row, { ...task, stage, at: clock() }, false);
    await db.changed?.(a.userId, 'items');
  }
}
