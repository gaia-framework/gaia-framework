import { day, iso } from '../../domain/Insight.js';
import { tracker } from '../../domain/continuity/Tracking.js';
import { horizonDays } from '../../domain/reliability/WorkCalendar.js';
import { forecastEnd, forecastJobs, formatPlanTime, remainingCommitments, type Outlook, type Work } from './Horizon.js';
import { type Snapshot } from './PlanningSnapshot.js';
import type { Scenario } from './PlanningContract.js';
import { UnappliedSituation } from './UnappliedSituation.js';

const invalid = (message: string): never => {
  throw new UnappliedSituation(400, message);
};

function instant(value: string, now: number) {
  const time = Date.parse(value);
  if (time < now || time > now + horizonDays * day) invalid('Choose a time in the next six weeks.');
  return time;
}

function otherGoal(jobs: Work[], id: string) {
  const job = jobs.find((j) => j.goal?.id === id);
  if (!job) throw new UnappliedSituation(404, 'Choose an active goal with remaining work.');
  return job;
}

function assumeCleared(snapshot: Snapshot, job: Work) {
  if (job.dependency !== 'pending') invalid('No outstanding tracked dependency to vary.');
  const remaining = job.steps.flatMap((step, index) => (tracker(step.label) ? [] : [index]));
  if (!remaining.length)
    invalid('This goal only tracks external prerequisites. Add remaining work to estimate the impact.');
  job.positions = remaining.map((i) => job.positions![i]);
  job.steps = remaining.map((i) => job.steps[i]);
  job.history = job.history?.filter((text) => job.steps.some((step) => text.startsWith(step.label + ' · ')));
  job.usedDefault = job.steps.some(
    (step, i) => !job.goal!.steps[job.positions![i]].minutes && !snapshot.estimates.has(step.label),
  );
  job.dependency = undefined;
}

function change(snapshot: Snapshot, job: Work, scenario: Scenario, baseline: Map<string, Outlook>) {
  const { now, jobs, cal } = snapshot;
  const display = (time: number) => formatPlanTime(time, cal.zoneSupported ? snapshot.zone : 'UTC');
  switch (scenario.type) {
    case 'target': {
      job.due = instant(scenario.targetAt, now);
      job.goal = { ...job.goal!, targetAt: scenario.targetAt };
      const goals = jobs.filter(other => !other.commitment);
      snapshot.jobs = goals.concat(remainingCommitments(goals, snapshot.commitments, snapshot.fallbackMinutes));
      return {
        assumption: 'Assume a new target of ' + display(job.due) + '. Linked commitments stay unchanged.',
      };
    }
    case 'busy': {
      const start = instant(scenario.startAt, now);
      const end = instant(scenario.endAt, now);
      if (end <= start) invalid('End time must follow the start time.');
      cal.busy.push({ start: start - snapshot.buffer, end });
      return { assumption: 'Unavailable from ' + display(start) + ' to ' + display(end) + '.' };
    }
    case 'effort': {
      const index = job.positions?.indexOf(scenario.step - 1) ?? -1;
      if (index < 0) invalid('Choose an unfinished milestone.');
      job.steps[index].minutes = scenario.minutes;
      job.usedDefault = job.steps.some(
        (step, i) =>
          i !== index && !job.goal!.steps[job.positions![i]].minutes && !snapshot.estimates.has(step.label),
      );
      job.history = job.history?.filter((text) => !text.startsWith(job.steps[index].label + ' · '));
      return { assumption: 'Step ' + scenario.step + ' needs ' + scenario.minutes + ' minutes.' };
    }
    case 'delay_start': {
      const earliest = instant(scenario.startAt, now);
      return { assumption: 'Work starts no earlier than ' + display(earliest) + '.', earliest };
    }
    case 'dependency': {
      assumeCleared(snapshot, job);
      const earliest = instant(scenario.availableAt, now);
      return {
        assumption: 'Assume tracked prerequisites clear at ' + display(earliest) + '. No completion was recorded.',
        earliest,
      };
    }
    case 'prioritize': {
      const other = otherGoal(jobs, scenario.beforeGoalId);
      const start = baseline.get(other.id)?.startBy;
      if (!start || job.id === other.id || job.dependency || other.dependency)
        return invalid('Choose a different goal with a forecast start.');
      return {
        assumption: 'Finish before the current estimated start of ' + other.goal!.title + '.',
        before: Date.parse(start),
        successor: other.id,
      };
    }
  }
}

function forecast(snapshot: Snapshot, selected: string, constraint?: ReturnType<typeof change>) {
  const { now, cal, zone, jobs } = snapshot;
  const end = forecastEnd(jobs, now);
  return forecastJobs(jobs, cal, now, end, zone, true, { selected, ...constraint });
}

export function compareScenario(snapshot: Snapshot, goalId: string, scenario: Scenario) {
  // Scheduling mutates only private copies, including milestone times and free slots.
  const baseline = forecast(structuredClone(snapshot), goalId);
  const alternate = structuredClone(snapshot);
  const job = otherGoal(alternate.jobs, goalId);
  const constraint = change(alternate, job, scenario, baseline);
  const plans = forecast(alternate, goalId, constraint);
  const current = baseline.get(goalId);
  const proposed = plans.get(goalId);
  const affected = snapshot.jobs.flatMap((other) => {
    if (!other.goal || other.id === goalId) return [];
    const a = baseline.get(other.id),
      b = plans.get(other.id);
    if (!a || !b || (a.status === b.status && a.startBy === b.startBy)) return [];
    return [{ goalId: other.id, title: other.goal.title, before: a.summary, after: b.summary }];
  });
  const limitations = [...snapshot.limitations];
  if (constraint.successor && proposed) {
    const next = plans.get(constraint.successor)?.startBy;
    const finish = proposed.milestones.at(-1)?.finishAt;
    if (!next || !finish || Date.parse(finish) > Date.parse(next))
      limitations.push('The requested order could not be verified.');
  }
  return {
    revision: snapshot.revision,
    asOf: iso(snapshot.now),
    assumption: constraint.assumption,
    current,
    proposed,
    affected,
    limitations,
  };
}
