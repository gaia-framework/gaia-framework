import { defaultSchedule } from '../../domain/reliability/WorkSchedule.js';
import { horizonDays, workCalendar } from '../../domain/reliability/WorkCalendar.js';
import { supportedTimeZone } from '../../domain/TimeZone.js';
import { day, type Scope, type InsightSettings } from '../../domain/Insight.js';
import { currentGoals } from '../../domain/continuity/Continuity.js';
import { visible } from '../../domain/CategoryPolicy.js';
import type { Account, Repository, Sources } from '../Ports.js';
import { collect, prioritize, type Match } from '../Selection.js';
import {
  calendar,
  forecastEnd,
  permittedChecks,
  workload,
  type Calendar,
  type Estimates,
} from './Horizon.js';
import { investigating, checkGoals } from './GoalProgress.js';
import type { PlanningRequest } from './PlanningContract.js';
import { UnappliedSituation } from './UnappliedSituation.js';

export type Snapshot = Awaited<ReturnType<typeof planningSnapshot>>;
export const minute = 60_000;

export function openings(snapshot: Snapshot, cal: Calendar = snapshot.cal) {
  const { now, end, zone } = snapshot;
  return cal.zoneSupported ? workCalendar(now, end, zone, cal.busy, 0, cal.shifts, true) : [];
}

function requiredEnd(input: PlanningRequest, now: number) {
  if ('scenario' in input) {
    const scenario = input.scenario;
    return scenario.type === 'target' ? Date.parse(scenario.targetAt) : now;
  }
  return input.availableUntil
    ? Date.parse(input.availableUntil)
    : now + (input.availableMinutes ?? 1440) * minute;
}

// One read for both sides of a comparison. Never synchronize the inbox, reserve
// a delivery, or advance the user's review checkpoint to run a simulation.
export async function planningSnapshot(
  db: Repository,
  sources: Sources,
  config: InsightSettings,
  account: Account,
  scope: Scope,
  input: PlanningRequest,
  now: number,
) {
  const settings = account.settings;
  if (!settings.reliability?.planning)
    throw new UnappliedSituation(409, 'Enable planning to estimate available time.');
  const zone = settings.timeZone;
  const goals = currentGoals(account.continuity, scope).filter((g) => g.state === 'active');
  const enabled =
    investigating(account) && visible(config, 'dependency') && settings.categories.includes('dependency');
  const checks = enabled ? await checkGoals(account, scope, sources) : new Map();
  const planner = {
    ...account,
    settings: { ...settings, categories: settings.categories.filter((k) => visible(config, k)) },
  };
  let matches: Match[] = [];
  let incomplete = false;
  let estimates: Estimates = new Map();
  if (settings.sources.length) {
    await collect(
      sources,
      account,
      scope,
      now,
      config,
      (event) => {
        if (event.status !== 'ok') incomplete = true;
      },
      checks,
      {
        db,
        onIncomplete: () => {
          incomplete = true;
        },
        snapshot: (items, durations) => {
          matches = items;
          estimates = durations;
        },
      },
    );
  }
  const ranked = prioritize(matches, account, now, config.personalizationEnabled);
  const jobs = workload(
    goals,
    matches,
    planner,
    permittedChecks(planner, checks, enabled),
    enabled,
    estimates,
  );
  if (input.goalId && !jobs.some((job) => job.goal?.id === input.goalId))
    throw new UnappliedSituation(404, 'No pending work in that goal.');
  const limit = now + horizonDays * day;
  const lastDue =
    'scenario' in input
      ? forecastEnd(jobs, now)
      : Math.max(now, ...jobs.map((j) => (j.due <= limit ? j.due : now)));
  const end = Math.min(limit, Math.max(lastDue, requiredEnd(input, now)));
  const buffer = (settings.reliability.travelMinutes ?? 0) * minute;
  const dates = await calendar(planner, scope, sources, now, end + buffer, matches);
  const cal: Calendar = {
    ...dates,
    zoneSupported: supportedTimeZone(zone),
    shifts: account.continuity?.workSchedule ?? defaultSchedule(),
    busy: dates.busy.map((b) => ({ start: b.start - buffer, end: b.end })),
  };
  const limitations: string[] = [];
  if (incomplete) limitations.push('Some sources could not be checked. Other commitments may be missing.');
  if (!cal.zoneSupported) limitations.push('Review your working time zone.');
  if (!cal.selected)
    limitations.push('No calendar included. Check for meetings before relying on this estimate.');
  if (cal.incomplete) limitations.push('Calendar coverage is incomplete.');
  const priorities = settings.reliability.priorities;
  return {
    now,
    end,
    zone,
    cal,
    buffer,
    jobs,
    commitments: matches.filter(item => item.candidate.kind === 'commitment'),
    fallbackMinutes: settings.reliability.effortMinutes ?? 30,
    estimates,
    limitations,
    incomplete,
    ranked,
    priorities,
    revision: account.revision,
  };
}
