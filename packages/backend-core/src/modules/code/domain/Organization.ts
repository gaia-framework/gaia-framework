import { randomUUID } from 'node:crypto';
import { field, requireCode } from './Session.js';
export interface Organization {
  version: number;
  projects: { id: string; name: string; pinned: boolean }[];
  items: { sessionId: string; pinned: boolean; projectId?: string; archivedVersion?: number }[];
}

export function organize(
  state: Organization,
  input: Record<string, unknown>,
  authorize: (id: string) => void,
) {
  requireCode(state.version === input.version, 'Organization changed. Refresh and try again.', 409);
  const { action, pinned } = input;
  const project = state.projects.find((p) => p.id === input.projectId);
  if (action === 'create' || action === 'rename') {
    const name = field(input.name, 80).trim();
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
  } else if (action === 'pinProject') {
    requireCode(project && typeof pinned === 'boolean');
    project.pinned = pinned;
  } else if (action === 'remove') {
    requireCode(project);
    state.projects = state.projects.filter((p) => p !== project);
    for (const entry of state.items) if (entry.projectId === project.id) delete entry.projectId;
  } else {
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
  state.items = state.items.filter((i) => i.pinned || i.projectId || i.archivedVersion);
  state.version++;
  return state;
}
