import { field, requireCode, type Config, type Routine, type Task } from './Session.js';

export function approvedRoutines(
  config: Config,
  owner: string,
  models: string[],
  hash: (input: string) => string,
) {
  const items = config.routines ?? [];
  requireCode(Array.isArray(items) && items.length <= 100, 'Invalid routine configuration', 503);
  const ids = new Set<string>();
  return items.flatMap((item: Routine) => {
    requireCode(
      item && /^[a-zA-Z0-9_-]+$/.test(field(item.id, 80)) && !ids.has(item.id),
      'Invalid routine identifier',
      503,
    );
    ids.add(item.id);
    const target = config.targets.find((t) => t.id === item.targetId && t.users.includes(owner));
    if (!target) return [];
    const kind = item.kind;
    requireCode(['checks', 'review', 'maintenance'].includes(kind), 'Invalid routine type', 503);
    const model = kind === 'checks' ? config.model : (item.model ?? config.model);
    requireCode(models.includes(model), 'Routine model disabled', 403);
    const prompt = kind === 'checks' ? 'Run the configured checks on a fresh checkout.' : field(item.prompt);
    const requiresPassing = item.requiresPassing;
    if (requiresPassing !== undefined) {
      const upstream = items.find((r) => r.id === requiresPassing);
      requireCode(
        upstream && upstream.kind === 'checks' && !upstream.requiresPassing && item.id !== upstream.id,
        'Invalid check prerequisite',
        503,
      );
      if (!config.targets.some((t) => t.id === upstream.targetId && t.users.includes(owner))) return [];
    }
    const routine = {
      ...(requiresPassing ? { requiresPassing } : {}),
      id: item.id,
      name: field(item.name, 100),
      targetId: target.id,
      model,
      kind,
      prompt,
    };
    const binding: unknown[] = [routine, target, config.image];
    if (requiresPassing) {
      const upstream = items.find((r) => r.id === requiresPassing)!;
      binding.push(
        upstream,
        config.targets.find((t) => t.id === upstream.targetId),
        config.model,
      );
    }
    return [{ ...routine, revision: hash(JSON.stringify(binding)) }];
  });
}

export type ApprovedRoutine = ReturnType<typeof approvedRoutines>[number];

export type Schedule = {
  id: string;
  owner: string;
  routineId: string;
  revision: string;
  intervalMinutes: number;
  next: number;
  remaining: number;
  authority: string;
};

export function scheduleView(s?: Schedule) {
  if (s)
    return {
      id: s.id,
      intervalMinutes: s.intervalMinutes,
      remaining: s.remaining,
      nextAt: new Date(s.next).toISOString(),
    };
}

export function bounded(value: unknown, min: number, max: number) {
  requireCode(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max,
    'Invalid schedule bounds',
  );
  return value;
}

export function savedChecks(task: Task): 'unknown' | 'passed' | 'failed' {
  const checks = task.state === 'review' ? task.review?.checks : undefined;
  if (!checks?.length) return 'unknown';
  if (checks.some((c) => c.status === 'failed')) return 'failed';
  return checks.every((c) => c.status === 'passed') ? 'passed' : 'unknown';
}

export function runView(task: Task) {
  return { id: task.id, state: task.state, updatedAt: task.updatedAt, savedChecks: savedChecks(task) };
}
