import { failureOf } from './Recovery.js';
import { randomUUID } from 'node:crypto';
import { field, requireCode } from './Session.js';

export interface CheckReceipt {
  sessionId: string;
  version: number;
  revision: string;
  requestId: string;
}

export interface Organization {
  version: number;
  linkedChecks?: CheckReceipt[];
  checkBatch?: CheckReceipt[];
  projects: { id: string; name: string; pinned: boolean }[];
  items: { sessionId: string; pinned: boolean; projectId?: string; archivedVersion?: number; acknowledgedFailureId?: string }[];
}

export function organize(
  state: Organization,
  input: Record<string, unknown>,
  authorize: (id: string) => void | import('./Session.js').Task,
) {
  if (input.action === 'acknowledgeFailure') return acknowledge(state, input, authorize);
  requireCode(state.version === input.version, 'Organization changed. Refresh and try again.', 409);
  const { action, pinned } = input;
  const project = state.projects.find((p) => p.id === input.projectId);
  if (action === 'saveCheckBatch') {
    const entries = input.reviews;
    requireCode(Array.isArray(entries) && entries.length >= 2 && entries.length <= 8);
    const seen = new Set<string>();
    // Capture all preconditions before replacing the previous batch. A reviewer
    // cannot authorize checks against a revision they have never seen.
    state.checkBatch = entries.map((entry) => {
      const sessionId = field(entry?.sessionId, 80);
      requireCode(!seen.has(sessionId));
      seen.add(sessionId);
      const row = authorize(sessionId);
      requireCode(
        row && row.id === sessionId && row.state === 'review' && !row.queuedPrompt &&
          row.version === entry.version && row.review && row.review.revision === entry.revision,
        'A review changed. Refresh the tasks and try again.',
        409,
      );
      return { sessionId, version: row.version, revision: row.review.revision, requestId: randomUUID() };
    });
  } else if (action === 'forgetCheckBatch') {
    delete state.checkBatch;
  } else if (action === 'linkChecks') {
    const ids = input.sessionIds;
    requireCode(Array.isArray(ids) && ids.length === 2 && ids[0] !== ids[1]);
    state.linkedChecks = ids.map((id) => {
      const sessionId = field(id, 80);
      const row = authorize(sessionId);
      requireCode(
        row && row.state === 'review' && row.review && !row.queuedPrompt,
        'Refresh both reviews',
        409,
      );
      return { sessionId, version: row.version, revision: row.review.revision, requestId: randomUUID() };
    });
  } else if (action === 'unlinkChecks') {
    delete state.linkedChecks;
  } else if (action === 'create' || action === 'rename') {
    nameProject(state, project, action, input.name);
  } else if (action === 'pinProject') {
    requireCode(project && typeof pinned === 'boolean');
    project.pinned = pinned;
  } else if (action === 'remove') {
    removeProject(state, project);
  } else {
    updateSession(state, input, authorize, project);
  }
  state.items = state.items.filter((i) => i.pinned || i.projectId || i.archivedVersion || i.acknowledgedFailureId);
  state.version++;
  return state;
}

function acknowledge(state: Organization, input: Record<string, unknown>, authorize: Parameters<typeof organize>[2]) {
  const sessionId = field(input.sessionId, 80);
  const row = authorize(sessionId);
  const id = field(input.failureId, 128);
  requireCode(typeof input.acknowledged === 'boolean' && Number.isSafeInteger(input.version));
  requireCode(row && row.id === sessionId && failureOf(row)?.id === id, 'Failure changed. Refresh this task.', 409);
  const item = state.items.find(entry => entry.sessionId === sessionId);
  if ((item?.acknowledgedFailureId === id) === input.acknowledged) return state;
  requireCode(state.version === input.version, 'Organization changed. Refresh and try again.', 409);
  if (!item) state.items.push({ sessionId, pinned: false, acknowledgedFailureId: id });
  else if (input.acknowledged) item.acknowledgedFailureId = id;
  else if (item.pinned || item.projectId || item.archivedVersion) delete item.acknowledgedFailureId;
  else state.items = state.items.filter(entry => entry !== item);
  state.version++;
  return state;
}

function updateSession(state: Organization, input: Record<string, unknown>, authorize: Parameters<typeof organize>[2], project?: Organization['projects'][number]) {
  const { action, pinned } = input;
  const sessionId = field(input.sessionId, 80);
  authorize(sessionId);
  let item = state.items.find((i) => i.sessionId === sessionId);
  if (!item) {
    item = { sessionId, pinned: false };
    state.items.push(item);
  }
  if (action === 'archive') {
    requireCode(
      typeof input.archived === 'boolean' &&
        typeof input.sessionVersion === 'number' &&
        Number.isSafeInteger(input.sessionVersion) &&
        input.sessionVersion > 0,
    );
    if (input.archived) item.archivedVersion = input.sessionVersion;
    else delete item.archivedVersion;
  } else if (action === 'pin') {
    requireCode(typeof pinned === 'boolean');
    item.pinned = pinned;
  } else {
    requireCode(action === 'assign' && (project || input.projectId === null));
    item.projectId = project?.id;
  }
}

function nameProject(state: Organization, project: Organization['projects'][number] | undefined, action: 'create' | 'rename', value: unknown) {
  const name = field(value, 80).trim();
  requireCode(
    !state.projects.some(
      (p) => p.name.toLowerCase() === name.toLowerCase() && (action === 'create' || p !== project),
    ),
    'Project name already used',
    409,
  );
  if (action === 'create') {
    requireCode(state.projects.length < 200, 'Project limit reached', 409);
    state.projects.push({ id: randomUUID(), name, pinned: false });
  } else {
    requireCode(project);
    project.name = name;
  }
}

function removeProject(state: Organization, project?: Organization['projects'][number]) {
  requireCode(project);
  state.projects = state.projects.filter((p) => p !== project);
  for (const entry of state.items) if (entry.projectId === project.id) delete entry.projectId;
}
