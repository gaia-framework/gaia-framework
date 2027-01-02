import { archivedSession, latestSessions, sessionNeedsAttention } from '@gaia-framework/code-preview-client/attention';
import type { CodeSummary, Organization } from '@gaia-framework/code-preview-client';
import { isActiveTask } from '../../state/taskStatus.ts';

export type TaskFilter = 'all' | 'active' | 'attention';

export const needsAttention = sessionNeedsAttention;

// Group only in unfiltered Recents. An archived parent cannot reveal its active children there.
export function groupRecentTasks(rows: CodeSummary[], selected: string) {
  const parents = new Set(rows.filter(row => !row.parentTaskId).map(row => row.id));
  return rows.filter(row => !row.parentTaskId || !parents.has(row.parentTaskId) ||
    row.id === selected || needsAttention(row) || row.state === 'failed');
}

// On narrow sidebars the rest of a long task title can be elided.
function titleGroup(row: CodeSummary) {
  return JSON.stringify([row.repository, row.title.trimStart().slice(0, 16).toLowerCase()]);
}

const generatedBranch = /^gaia\/([\da-f]{8})(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

export function displayBranch(branch?: string) {
  return branch?.replace(generatedBranch, 'gaia/$1');
}

function shortBranch(row: CodeSummary) {
  return (row.branch ?? '').trim().replace(generatedBranch, '$1');
}

function matchesQuery(row: CodeSummary, query: string, project?: string) {
  if (!query) return true;
  if (query.startsWith('#') && query.length > 1 && row.id.toLowerCase().includes(query.slice(1))) return true;
  const values = [row.title, row.branch, row.host, row.repository, project];
  return values.join(' ').toLowerCase().includes(query);
}

function appendToGroup(groups: Map<string, CodeSummary[]>, key: string, row: CodeSummary) {
  const group = groups.get(key);
  if (group) group.push(row);
  else groups.set(key, [row]);
}

function duplicateValues(rows: CodeSummary[], label: (row: CodeSummary) => string) {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const row of rows) {
    const value = label(row);
    if (seen.has(value)) duplicates.add(value);
    seen.add(value);
  }
  return duplicates;
}

// During checkout several tasks may still have the same base branch.
function taskReferences(groups: Map<string, CodeSummary[]>) {
  const references = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const shared = duplicateValues(group, shortBranch);
    const prefixes = duplicateValues(group, (row) => row.id.slice(0, 8));
    for (const row of group) {
      const branch = shortBranch(row);
      const prefix = row.id.slice(0, 8);
      const id = prefixes.has(prefix) ? row.id.slice(-8) : prefix;
      references.set(row.id, branch && !shared.has(branch) ? branch : '#' + id);
    }
  }
  return references;
}

export function navigationRows(
  rows: CodeSummary[],
  organization: Organization | undefined,
  query: string,
  archive: boolean,
) {
  const all = organization?.projects ?? [];
  const meta = new Map(organization?.items.map((item) => [item.sessionId, item]));
  const names = new Map(all.map((project) => [project.id, project.name]));
  const matches: CodeSummary[] = [];
  const active: CodeSummary[] = [];
  const attention: CodeSummary[] = [];
  const previous: CodeSummary[] = [];
  const pinned: CodeSummary[] = [];
  const folders = new Map<string, CodeSummary[]>();
  const titles = new Map<string, CodeSummary[]>();

  const isArchived = (row: CodeSummary) => archive && archivedSession(row, meta.get(row.id));

  // All groups follow the same stable order as the task index.
  for (const row of latestSessions(rows)) {
    const item = meta.get(row.id);
    if (!matchesQuery(row, query, names.get(item?.projectId ?? ''))) continue;
    appendToGroup(titles, titleGroup(row), row);

    if (isArchived(row)) {
      previous.push(row);
      continue;
    }
    matches.push(row);
    if (isActiveTask(row)) active.push(row);
    if (needsAttention(row, item)) attention.push(row);
    if (item?.pinned) pinned.push(row);
    if (item?.projectId) appendToGroup(folders, item.projectId, row);
  }

  const references = taskReferences(titles);
  return { all, meta, matches, active, attention, previous, pinned, folders, references, isArchived };
}
