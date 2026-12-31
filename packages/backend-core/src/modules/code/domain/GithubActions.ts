import type { Grant, Task } from './Session.js';

export const publicationActions: readonly string[] = ['push', 'draft', 'ready', 'merge'];

export function githubActions(grant: Grant, paired: boolean): string[] {
  const config = grant.github;
  if (!config || config.access === 'read' || (paired && config.paired !== true)) return [];
  return publicationActions.filter(action => action !== 'merge' || (config.allowMerge === true && config.access !== 'contribute'));
}

/** Project only actions enabled for this grant and caller. Recheck every write on the server. */
export function withGithubActions(value: unknown, grants: Grant[], paired: boolean) {
  if (value && typeof value === 'object' && 'session' in value) {
    return { ...value, session: projectActions(value.session, grants, paired) };
  }
  return projectActions(value, grants, paired);
}

function projectActions(value: unknown, grants: Grant[], paired: boolean) {
  if (!value || typeof value !== 'object' || !('github' in value) || !value.github) return value;
  const row = value as Partial<Task>;
  const grant = grants.find(g => g.id === row.targetId);
  const actions = grant && row.accessMode !== 'read' && !row.mergedSha && row.state === 'review' ? githubActions(grant, paired) : [];
  return { ...value, githubActions: actions };
}
