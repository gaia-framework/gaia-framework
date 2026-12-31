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

function byRecency(left: CodeSummary, right: CodeSummary) {
  return right.updatedAt.localeCompare(left.updatedAt);
}

// Keep targets still while concurrent tasks race to update their timestamps.
// Only an explicit refresh or a fresh workspace restores recency order.
export function refreshTaskIndex(rows: CodeSummary[], incoming: CodeSummary[], reorder = false) {
  if (!rows.length) return incoming.slice().sort(byRecency);

  const remaining = new Map(incoming.map((row) => [row.id, row]));
  const next: CodeSummary[] = [];
  for (const current of rows) {
    const item = remaining.get(current.id);
    if (!item) continue;
    remaining.delete(current.id);
    // A paginated response can cross an update from the session stream.
    next.push(item.version > current.version ? item : current);
  }

  const added = Array.from(remaining.values());
  if (!reorder) added.sort(byRecency);
  for (const row of added) next.push(row);
  if (reorder) next.sort(byRecency);
  return rows.length === next.length && next.every((row, i) => row === rows[i]) ? rows : next;
}
