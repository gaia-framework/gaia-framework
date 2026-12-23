import type { AgentTeam, TeamCommand } from '../../../domain/models/subagents/AgentTeam.js';
import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';

/** Record only observed intervals. Missing or reversed timestamps are not zero-duration events. */
export function recordTeamTiming(metrics: MetricsService, board: AgentTeam, command: TeamCommand) {
  if (command.kind !== 'assign' && command.kind !== 'decide') return;

  const task = board.tasks.find(item => item.key === command.key);
  const attempt = task?.attempts.at(-1);
  if (!task || !attempt) return;

  function duration(phase: string, start?: number, end?: number) {
    if (start === undefined || end === undefined || start > end) return;
    metrics.recordHistogram('gaia.agent_teams.phase.duration', (end - start) / 1000, { phase });
  }

  if (command.kind === 'decide') {
    duration('completion_to_decision', attempt.completedAt, attempt.decidedAt);
    return;
  }

  duration('ready_to_admission', task.readyAt, attempt.admittedAt);
  duration('dependency_wait', task.waitingSince, task.readyAt);
  if (attempt.attempt > 1) metrics.incrementCounter('gaia.agent_teams.retries', 1);

  const completions = board.tasks.filter(source => task.dependsOn.includes(source.key))
    .map(source => source.attempts.at(-1)?.completedAt).filter((time): time is number => time !== undefined);

  if (completions.length && completions.length === task.dependsOn.length)
    duration('first_prerequisite_to_admission', Math.min(...completions), attempt.admittedAt);
}
