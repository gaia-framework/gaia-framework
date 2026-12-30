import type { CodeSummary, Organization } from '@gaia-framework/code-preview-client';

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
  const previous: CodeSummary[] = [];
  const pinned: CodeSummary[] = [];
  const folders = new Map<string, CodeSummary[]>();
  const byRepository = new Map<string, Map<string, number>>();

  const isArchived = (row: CodeSummary) => archive && meta.get(row.id)?.archivedVersion === row.version;
  const repeated = (row: CodeSummary) => (byRepository.get(row.repository)?.get(row.title) ?? 0) > 1;

  const sorted = query
    ? rows.filter((row) =>
        [row.title, row.branch, row.host, row.repository, names.get(meta.get(row.id)?.projectId ?? '')]
          .join(' ')
          .toLowerCase()
          .includes(query),
      )
    : rows.slice();
  sorted.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  // Duplicate titles need a branch label even when one copy is archived.
  // Build project lists in the same order as Recents in a single pass.
  for (const row of sorted) {
    let titles = byRepository.get(row.repository);
    if (!titles) {
      titles = new Map();
      byRepository.set(row.repository, titles);
    }
    titles.set(row.title, (titles.get(row.title) ?? 0) + 1);

    if (isArchived(row)) {
      previous.push(row);
      continue;
    }
    matches.push(row);
    const item = meta.get(row.id);
    if (item?.pinned) pinned.push(row);
    if (item?.projectId) {
      const folder = folders.get(item.projectId);
      if (folder) folder.push(row);
      else folders.set(item.projectId, [row]);
    }
  }

  return { all, meta, matches, previous, pinned, folders, repeated, isArchived };
}
