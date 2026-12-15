import { localTime } from '../../domain/Timing.js';
import { day, iso, type Candidate, type Scope } from '../../domain/Insight.js';
import type { Goal } from '../../domain/continuity/Continuity.js';
import type { Checks } from '../../domain/continuity/Tracking.js';
import {
  horizonDays,
  reserveWork,
  workCalendar,
  type Availability,
} from '../../domain/reliability/WorkCalendar.js';
import type { Account, Sources } from '../Ports.js';
import type { Match } from '../Selection.js';
import { defaultSchedule, describeSchedule, type WorkShift } from '../../domain/reliability/WorkSchedule.js';
import { supportedTimeZone } from '../../domain/TimeZone.js';
import { deadlineScenario } from '../../domain/reliability/DeadlineScenario.js';
import { progress } from './GoalProgress.js';
import { resolveSituations } from './Situations.js';

type Estimates = Map<string, { minutes: number; samples: number }>;
type Step = { label: string; minutes: number; startAt?: string; finishAt?: string };
type Status = 'on_track' | 'at_risk' | 'behind' | 'uncertain';
export interface Outlook {
  status: Status;
  summary: string;
  targetAt?: string;
  startBy?: string;
  milestones: Step[];
  facts: string[];
  risks: string[];
  next: string;
  evidenceIds: string[];
}
interface Work {
  id: string;
  due: number;
  steps: Step[];
  goal?: Goal;
  linked: Match[];
  usedDefault?: boolean;
  history?: string[];
}
type Calendar = Availability & { selected: boolean; shifts: WorkShift[]; zoneSupported: boolean };
const provider: Record<string, string> = {
  github: 'GitHub',
  mail: 'Mail',
  calendar: 'Calendar',
  memory: 'Memory',
  learned: 'Commitment',
  activity: 'Activity',
  device: 'Device',
  goal: 'Goal',
};
const active = ({ row, candidate: c }: Match) =>
  row.state === 'active' && !c.historical && !c.covered && !c.key.startsWith('goal:plan:');
const dueTime = (item: Match) =>
  item.candidate.kind === 'commitment' && item.candidate.classification !== 'suggestion'
    ? Date.parse(item.candidate.confirmedDueAt ?? '')
    : NaN;
const format = (time: number, zone: string) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(time);

function workload(
  goals: Goal[],
  items: Match[],
  checks: Checks,
  enabled: boolean,
  fallback: number,
  estimates: Estimates,
) {
  const rows = items.filter(active);
  const links = resolveSituations(rows, goals, enabled);
  const covered = new Set<Match>();
  const jobs: Work[] = [];
  for (const goal of goals) {
    const linked = rows.filter((m) => links.get(m) === goal);
    const dates = linked.map(dueTime).filter(Number.isFinite);
    const due = goal.targetAt ? Date.parse(goal.targetAt) : Math.min(...dates);
    const pending = progress(goal, checks, enabled).flatMap((step, i) => (step.done ? [] : [goal.steps[i]]));
    if (!pending.length) continue;
    const history: string[] = [];
    const steps = pending.map(({ label, minutes }) => {
      const prior = estimates.get(label);
      if (!minutes && prior)
        history.push(
          label + ' · Median ' + prior.minutes + ' min from ' + prior.samples + ' matching reports.',
        );
      return { label, minutes: minutes ?? prior?.minutes ?? fallback };
    });
    jobs.push({
      id: goal.id,
      goal,
      due,
      steps,
      linked,
      history,
      usedDefault: pending.some((s) => !s.minutes && !estimates.has(s.label)),
    });
    for (const item of linked) if (dueTime(item) === due) covered.add(item);
  }
  const seen = new Set<string>();
  for (const item of rows) {
    const due = dueTime(item);
    const key = JSON.stringify([due, item.candidate.summary.trim().toLowerCase()]);
    if (!Number.isFinite(due) || covered.has(item) || seen.has(key)) continue;
    seen.add(key);
    jobs.push({
      id: item.row.id,
      due,
      steps: [{ label: '', minutes: item.candidate.effortHistory?.minutes ?? fallback }],
      linked: [],
    });
  }
  return jobs;
}

async function calendar(
  a: Account,
  s: Scope,
  sources: Pick<Sources, 'calendarWindow'>,
  now: number,
  until: number,
  items: Match[],
): Promise<Omit<Calendar, 'shifts' | 'zoneSupported'>> {
  const selected = !!(
    !s.projectId &&
    !s.assistantId &&
    a.settings.categories.includes('meeting') &&
    a.settings.sources.some((id) => id.startsWith('calendar:'))
  );
  if (!selected || until <= now) return { selected, busy: [], incomplete: false };
  const fallback = items.flatMap(({ candidate: c }) =>
    c.kind === 'meeting' && c.meetingEnd && c.classification === 'verified'
      ? [{ start: Date.parse(c.expiresAt), end: Date.parse(c.meetingEnd) }]
      : [],
  );
  const unavailable = { busy: fallback, incomplete: true };
  const range = (await sources.calendarWindow?.(a, now, until).catch(() => unavailable)) ?? unavailable;
  return { selected, ...range };
}

function factsFor(job: Work, zone: string) {
  const facts: string[] = [];
  if (Number.isFinite(job.due))
    facts.push(
      (job.goal?.targetAt ? 'Goal target' : 'Earliest linked deadline') + ' · ' + format(job.due, zone),
    );
  for (const { candidate: c } of job.linked.slice(0, 8)) {
    const labels = [...new Set(c.evidence.map((e) => provider[e.source.split(':')[0]] ?? 'Source'))];
    facts.push(labels.join(' + ') + ' · ' + c.title + ' — ' + c.summary.slice(0, 200));
  }
  return facts.concat(job.history ?? []);
}
function blockedBy(m: Match) {
  const c = m.candidate;
  if (c.kind === 'failure' || c.kind === 'conflict') return true;
  if (c.kind !== 'dependency') return false;
  if (c.key.startsWith('goal:'))
    return (
      c.evidence.some(
        (e) => e.excerpt.startsWith('Dependency ') && !e.excerpt.startsWith('Dependency merged'),
      ) ||
      c.summary.includes('A compatibility check failed') ||
      c.summary.includes('Review the version declarations')
    );
  return !/^Dependency (merged|checks and review passed)( · |$)/.test(c.title);
}

function possibleEarlier(m: Match, job: Work, zone: string) {
  if (!Number.isFinite(job.due) || Number.isFinite(dueTime(m)) || m.candidate.kind !== 'commitment')
    return false;
  const date = /^Commitment for (\d{4}-\d{2}-\d{2})$/.exec(m.candidate.title)?.[1];
  return !!date && date <= localTime(job.due, zone).date;
}
function risksFor(job: Work, cal: Calendar, competing: boolean, zone: string) {
  const risks: string[] = [];
  if (job.linked.some((m) => possibleEarlier(m, job, zone)))
    risks.push(
      'A linked commitment may be due first. Confirm its exact time before relying on this estimate.',
    );
  if (job.linked.some((m) => m.candidate.kind === 'commitment' && dueTime(m) < job.due))
    risks.push('A linked commitment is due before this goal. Check the earlier deadline separately.');
  if (job.linked.some((m) => m.candidate.kind === 'follow_up' && m.candidate.key.startsWith('mail-date:')))
    risks.push(
      'A linked mail thread mentions a deadline change. Confirm the date before changing the target.',
    );
  if (job.linked.some(blockedBy))
    risks.push(
      'A linked dependency or conflict may delay the remaining steps. Verify the blocker before relying on the forecast.',
    );
  if (cal.incomplete) risks.push('Calendar coverage is incomplete. The remaining time could be smaller.');
  if (!cal.selected) risks.push('No calendar is included. Meetings may reduce this estimate.');
  if (competing) risks.push('Other commitments compete for the same workdays.');
  if (job.usedDefault) risks.push('Missing estimates use your default preparation time.');
  return risks;
}
function schedule(job: Work, calendar: Availability['busy']) {
  // A job with a deficit must not take slots from feasible competing work.
  const free = calendar.map((block) => ({ ...block }));
  const steps = job.steps.map((step) => ({ ...step }));
  let cursor = job.due;
  for (const step of [...steps].reverse()) {
    const slot = reserveWork(free, cursor, step.minutes);
    if (!slot) return false;
    step.startAt = iso(slot.start);
    step.finishAt = iso(slot.finish);
    cursor = slot.start;
  }
  calendar.splice(0, calendar.length, ...free);
  job.steps = steps;
  return true;
}
function assessment(
  job: Work,
  cal: Calendar,
  now: number,
  fit: boolean,
  zone: string,
  competing: boolean,
  planning: boolean,
): Outlook {
  // Older clients could store offsets or a zone the current runtime cannot format.
  // Never infer the owner's local day from the server's clock.
  const facts = cal.zoneSupported ? factsFor(job, zone) : [];
  const risks = cal.zoneSupported ? risksFor(job, cal, competing, zone) : [];
  const targetAt = Number.isFinite(job.due) ? iso(job.due) : undefined;
  const startBy = fit ? job.steps[0].startAt : undefined;
  const outlook = (status: Status, summary: string, next: string): Outlook => ({
    status,
    summary,
    next,
    risks,
    facts,
    targetAt,
    startBy,
    milestones: planning ? job.steps : [],
    evidenceIds: job.linked.filter((m) => !m.candidate.key.startsWith('goal:')).map((m) => m.row.id),
  });
  if (!planning || !targetAt)
    return outlook(
      'uncertain',
      'Linked updates need review.',
      planning
        ? 'Set a goal target or link a confirmed deadline.'
        : 'Enable planning for a schedule estimate.',
    );
  if (!cal.zoneSupported)
    return outlook(
      'uncertain',
      'Choose a time zone to estimate working hours.',
      'Open Working hours and choose a city or UTC.',
    );
  if (job.due > now + horizonDays * day)
    return outlook(
      'uncertain',
      'This target is beyond the six-week planning window.',
      'GAIA will recalculate when the target enters the window.',
    );
  const meetings = cal.busy.filter((b) => b.start < job.due && b.end > now);
  if (meetings.length) facts.push(meetings.length + ' busy calendar blocks before the target.');
  const work = job.steps.reduce((n, s) => n + s.minutes, 0);
  const scenario = deadlineScenario(
    job.linked.map((m) => m.candidate),
    job.due,
    work,
    now,
    zone,
    cal.busy,
    cal.shifts,
  );
  if (scenario) risks.push(scenario);
  risks.push(
    'Assumes ' +
      work +
      ' minutes of work in order, split across your planning hours (' +
      zone +
      '). ' +
      describeSchedule(cal.shifts) +
      '.',
  );
  if (job.due <= now)
    return outlook(
      'behind',
      'The target has passed with unfinished steps.',
      'Review completed work or choose a new target.',
    );
  if (!fit)
    return outlook(
      'behind',
      'The remaining steps no longer fit before the target.',
      'Move the target or check which steps can run in parallel.',
    );
  const message = 'Estimated latest start · ' + format(Date.parse(startBy!), zone) + '.';
  if (cal.incomplete)
    return outlook('uncertain', message, 'Reconnect the calendar and check the schedule again.');
  const blocked = job.linked.some(
    (m) =>
      blockedBy(m) ||
      possibleEarlier(m, job, zone) ||
      m.candidate.key.startsWith('mail-date:') ||
      dueTime(m) < job.due,
  );
  if (blocked)
    return outlook('at_risk', message, 'Check the linked evidence before depending on this schedule.');
  if (Date.parse(startBy!) - now < day)
    return outlook('at_risk', message, 'Start the first open step soon or revise its estimate.');
  return outlook('on_track', message, 'Review the first step and update the estimate if the work changes.');
}

export async function outlooks(
  a: Account,
  s: Scope,
  goals: Goal[],
  items: Match[],
  checks: Checks,
  enabled: boolean,
  sources: Pick<Sources, 'calendarWindow'>,
  now: number,
  estimates: Estimates = new Map(),
) {
  const result = new Map<string, Outlook>();
  const p = a.settings,
    policy = p.reliability;
  const planning = !!policy?.planning;
  if (!goals.length || (!planning && !enabled)) return result;
  const jobs = workload(goals, items, checks, enabled, policy?.effortMinutes ?? 30, estimates);
  const zoneSupported = supportedTimeZone(p.timeZone);
  const inRange = (job: Work) =>
    planning && zoneSupported && job.due > now && job.due <= now + horizonDays * day;
  const until = Math.max(now, ...jobs.filter((j) => j.goal && inRange(j)).map((j) => j.due));
  const travel = policy?.travelMinutes ?? 0;
  const shifts = a.continuity?.workSchedule ?? defaultSchedule();
  const cal = {
    ...(await calendar(a, s, sources, now, until > now ? until + travel * 60000 : now, items)),
    shifts,
    zoneSupported,
  };
  cal.busy = cal.busy.map((b) => ({ start: b.start - travel * 60000, end: b.end }));
  const free = cal.zoneSupported ? workCalendar(now, until, p.timeZone, cal.busy, 0, shifts) : [];
  const relevant = jobs.filter((j) => j.goal || j.due <= until);
  const competing = relevant.filter(inRange).length > 1;
  for (const job of relevant.sort((x, y) => y.due - x.due || x.id.localeCompare(y.id))) {
    const fit = inRange(job) && schedule(job, free);
    if (!job.goal || (!Number.isFinite(job.due) && job.linked.length < 2)) continue;
    result.set(job.id, assessment(job, cal, now, fit, p.timeZone, competing, planning));
  }
  return result;
}

export function planInsight(goal: Goal, plan: Outlook, now: number): Candidate | undefined {
  if (!plan.targetAt || plan.status === 'uncertain') return;
  const source = 'goal:plan:' + goal.id;
  return {
    projectId: goal.projectId,
    assistantId: goal.assistantId,
    key: source,
    kind: 'recommendation',
    title: goal.title,
    summary: plan.summary,
    why: plan.next,
    classification: 'supported',
    urgent: false,
    actions: [],
    verifiedAt: iso(now),
    expiresAt: iso(now + day),
    planStart: plan.startBy ? Date.parse(plan.startBy) : 0,
    planningNote: plan.risks.join(' '),
    evidence: [
      {
        source,
        label: 'Goal forecast',
        excerpt:
          plan.status === 'behind'
            ? 'Review the target'
            : plan.status === 'at_risk'
              ? 'Review the schedule'
              : 'Estimated schedule',
        observedAt: iso(goal.changedAt),
      },
    ],
  };
}
