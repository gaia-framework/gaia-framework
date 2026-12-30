import type { CodeSummary } from '@gaia-framework/code-preview-client';

// The current session can be newer than the sidebar when its stream is active.
// Only retain summary fields. A session may contain large diffs and attachments.
export function updateTaskIndex(rows: CodeSummary[], session: CodeSummary) {
  const index = rows.findIndex((row) => row.id === session.id);
  if (index < 0 || rows[index].version >= session.version) return rows;

  const { title, branch, repository, host, model, state, version, updatedAt, approval, question } = session;
  const next = rows.slice();
  next[index] = {
    ...rows[index],
    title,
    branch,
    repository,
    host,
    model,
    state,
    version,
    updatedAt,
    approval,
    question,
    permissions: session.permissions,
    compaction: session.compaction,
    reasoningEffort: session.reasoningEffort,
  };
  return next;
}

// A paginated response can cross a stream update. Respect removals from the
// server, but never roll a visible task back to an older version.
export function refreshTaskIndex(rows: CodeSummary[], incoming: CodeSummary[]) {
  if (!rows.length) return incoming;
  if (
    rows.length === incoming.length &&
    incoming.every((row, i) => rows[i].id === row.id && rows[i].version === row.version)
  ) return rows;

  const byId = new Map(rows.map((row) => [row.id, row]));
  return incoming.map((row) => {
    const previous = byId.get(row.id);
    return previous && previous.version > row.version ? previous : row;
  });
}
