import { assertAvailable, checkRequirements, pinEvidence, requirementsFor, exhausted } from './TeamEvidence.js';
import {
  TeamError, teamConflict, teamInvalid, teamMissing, type AgentTeam, type TeamCommand,
  type TeamDecision, type TeamAssignment, type TeamTask, type TeamTaskSpec, type TeamRole,
} from '../../models/subagents/AgentTeam.js';

export function taskFor(board: AgentTeam, key: string): TeamTask {
  return board.tasks.find(task => task.key === key) ?? teamMissing();
}

export function checkUnique(keys: string[]): void {
  if (new Set(keys).size !== keys.length) teamInvalid('Keys must be unique.');
}

function validateGraph(board: AgentTeam): void {
  const tasks = new Map(board.tasks.map(task => [task.key, task]));
  const visited = new Set<string>();
  const path: string[] = [];
  let edges = 0;

  function visit(key: string): void {
    if (visited.has(key)) return;
    const index = path.indexOf(key);
    if (index >= 0) teamInvalid('Circular dependency: ' + [...path.slice(index), key].join(' → '));

    const task = tasks.get(key) ?? teamInvalid('Unknown prerequisite ' + key);
    if (!board.roles.some(role => role.key === task.role)) teamInvalid('Unknown role ' + task.role);
    checkUnique(task.dependsOn);
    checkRequirements(board, task);
    edges += task.dependsOn.length;
    path.push(key);
    task.dependsOn.forEach(visit);
    path.pop();
    visited.add(key);
  }

  if (board.tasks.length > board.limits.maxTasks || board.roles.length > board.limits.maxTasks)
    teamInvalid('Team size exceeds the deployment limit.');
  for (const key of tasks.keys()) visit(key);
  if (edges > board.limits.maxDependencies) teamInvalid('Too many task dependencies.');
}

function dependencyState(dependencies: readonly TeamTask[], abandoned: TeamTask | undefined) {
  if (abandoned) return 'blocked';
  if (dependencies.every(item => item.state === 'accepted')) return 'ready';
  return 'waiting';
}

export function refreshReadiness(board: AgentTeam): void {
  for (const task of board.tasks) {
    if (task.state !== 'waiting' && task.state !== 'ready') continue;

    if (exhausted(board, task)) {
      task.state = 'blocked';
      task.reason = 'Attempt limit reached.';
      delete task.readyAt;
      task.revision++;
      continue;
    }
    const dependencies = task.dependsOn.map(key => taskFor(board, key));
    const abandoned = dependencies.find(item => item.state === 'abandoned');
    const next = dependencyState(dependencies, abandoned);

    if (task.state === next) continue;

    if (abandoned) task.reason = 'Prerequisite ' + abandoned.key + ' was abandoned.';
    task.state = next;
    if (next === 'ready') task.readyAt = Date.now();
    if (next === 'waiting') {
      task.waitingSince = Date.now();
      delete task.readyAt;
    }
    task.revision++;
  }
}

function putRole(board: AgentTeam, role: TeamRole): void {
  const current = board.roles.find(item => item.key === role.key);
  if (!current) {
    board.roles.push({ ...role, bindingRevision: 1 });
    return;
  }

  if (board.tasks.some(task => task.role === role.key && task.state === 'assigned'))
    teamConflict('Stop outstanding work before changing this role.');

  board.roles[board.roles.indexOf(current)] = { ...role, bindingRevision: (current.bindingRevision ?? 1) + 1 };
}

function putTask(board: AgentTeam, input: TeamTaskSpec): void {
  const current = board.tasks.find(task => task.key === input.key);
  if (current && !['ready', 'waiting', 'blocked'].includes(current.state))
    teamConflict('Only unassigned or blocked work may be edited.');

  if (current?.attempts.length && (input.maxAttempts !== current.maxAttempts || input.maxRequests !== current.maxRequests))
    teamConflict('Attempt limits cannot be changed after submission.');
  const task: TeamTask = {
    ...input,
    revision: (current?.revision ?? 0) + 1,
    attempts: current?.attempts ?? [],
    ...(input.dependsOn.length && { waitingSince: Date.now() }),
    state: 'waiting',
  };

  if (current) board.tasks[board.tasks.indexOf(current)] = task;
  else board.tasks.push(task);
}

export function planTeam(rootRunId: string, command: Extract<TeamCommand, { kind: 'plan' | 'edit' }>, existing?: AgentTeam): AgentTeam {
  if (command.kind === 'plan' && existing) teamConflict('This Run already has a team.');
  if (command.kind === 'edit' && existing?.revision !== command.expectedRevision) teamConflict();

  const board: AgentTeam = command.kind === 'plan' ? {
    rootRunId,
    objective: command.objective,
    coordinationVersion: 2,
    limits: command.limits,
    strategy: command.strategy ?? 'lead',
    ...(command.strictRoles !== undefined && { strictRoles: command.strictRoles }),
    revision: 0,
    sequence: 0,
    status: 'active',
    roles: [],
    tasks: [],
    notes: [],
  } : structuredClone(existing ?? teamMissing());

  if (command.strategy) board.strategy = command.strategy;
  checkUnique((command.roles ?? []).map(role => role.key));
  checkUnique((command.tasks ?? []).map(task => task.key));
  command.roles?.forEach(role => putRole(board, role));
  command.tasks?.forEach(task => putTask(board, task));
  validateGraph(board);
  refreshReadiness(board);
  return board;
}

export function decide(board: AgentTeam, key: string, input: TeamDecision): void {
  const task = taskFor(board, key);
  const attempt = task.attempts.at(-1);

  if (attempt && (!input.childRunId || !input.attempt))
    teamConflict('The decision requires childRunId and attempt. Copy every decideWith field from team_read for this task.');

  if (task.revision !== input.expectedTaskRevision || attempt?.childRunId !== input.childRunId || attempt?.attempt !== input.attempt)
    teamConflict('Read this task again. Use its latest task revision, attempt and childRunId, not the board revision.');

  if (['assigned', 'accepted', 'abandoned', 'cancelled'].includes(task.state))
    teamConflict('This task cannot be reviewed in its current state.');

  if (input.decision === 'accept') {
    if (task.state !== 'review' || attempt?.status !== 'completed')
      teamConflict('Only completed work with a result can be accepted.');
    checkUnique((input.findings ?? []).map(finding => finding.key));
    task.findings = pinEvidence(board, task, input.findings);
    task.state = 'accepted';
  } else if (input.decision === 'revise') {
    if (!attempt || exhausted(board, task))
      teamConflict('No further attempts are available.');
    task.instructions = input.instructions ?? task.instructions;
    delete task.readyAt;
    delete task.waitingSince;
    task.state = 'waiting';
  } else {
    task.state = input.decision === 'abandon' ? 'abandoned' : 'blocked';
  }

  if (attempt) {
    attempt.decidedAt = Date.now();
    attempt.decision = input.decision;
    attempt.reason = input.reason;
  }

  task.reason = input.reason;
  task.revision++;
  refreshReadiness(board);
}

/** Called again under the parent lock immediately before admission commits. */
export function selectAssignment(board: AgentTeam, key: string, input: TeamAssignment) {
  const task = taskFor(board, key);
  const role = board.roles.find(item => item.key === task.role) ?? teamMissing();

  if (task.revision !== input.expectedTaskRevision || role.bindingRevision !== input.expectedBindingRevision)
    teamConflict('Read this task again and use its latest assignWith fields. Task and binding revisions are independent.');
  if (task.state === 'waiting') throw new TeamError('team_dependencies_pending', 'Prerequisites need accepted results.');
  if (task.state !== 'ready' || exhausted(board, task))
    teamConflict('This task is not available for assignment.');

  assertAvailable(board, task, role.subagentId);
  const findings = input.inputs.map(source => {
    const dependency = taskFor(board, source.taskKey);
    if (!task.dependsOn.includes(dependency.key) || dependency.state !== 'accepted' || dependency.revision !== source.revision)
      teamConflict('Use the exact accepted prerequisite revision.');
    const finding = dependency.findings?.find(item => item.key === source.findingKey) ?? teamMissing();
    return { ...finding, source };
  });

  return { task, role, findings };
}

export function recordAttempt(board: AgentTeam, key: string, input: TeamAssignment, subagentId: string, childRunId: string) {
  const { task, role } = selectAssignment(board, key, input);
  if (role.subagentId && role.subagentId !== subagentId) teamConflict();

  if (!role.subagentId) {
    role.subagentId = subagentId;
    role.bindingRevision = (role.bindingRevision ?? 1) + 1;
  }

  task.attempts.push({
    attempt: task.attempts.length + 1,
    subagentId,
    childRunId,
    status: 'queued',
    admittedAt: Date.now(),
    inputs: input.inputs,
    revision: task.revision,
    instructions: task.instructions,
    role: task.role,
    acceptance: task.acceptance,
    requirements: requirementsFor(task),
    prerequisites: task.dependsOn.map(name => ({ key: name, revision: taskFor(board, name).revision })),
  });
  task.state = 'assigned';
  task.revision++;
  delete task.reason;

  return { key, revision: task.revision, attempt: task.attempts.length, subagentId, childRunId };
}
