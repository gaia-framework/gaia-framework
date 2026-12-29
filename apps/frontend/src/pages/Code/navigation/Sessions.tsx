import { useState } from 'react';
import { Form } from 'react-bootstrap';
import { FiStar } from 'react-icons/fi';
import type { CodeSummary, Organization } from '@gaia-framework/code-preview-client';

type Props = {
  list: CodeSummary[];
  org?: Organization;
  selection?: string;
  busy: boolean;
  select: (id: string) => void;
};

function sessionGroup(row: CodeSummary, item?: Organization['items'][number]) {
  if (item?.archivedVersion === row.version) return 'Archived';
  if (row.approval || row.question || ['failed', 'blocked'].includes(row.state)) return 'Needs attention';
  if (['running', 'stopping', 'queued'].includes(row.state)) return 'Running';
  return item?.pinned ? 'Pinned' : 'Recent';
}

function sessionLabel(row: CodeSummary) {
  if (row.approval) return 'Approval';
  return row.question ? 'Question' : row.state;
}

export function Sessions({ list, org, selection, busy, select }: Readonly<Props>) {
  const [query, setQuery] = useState('');
  const q = query.toLowerCase().trim();
  const meta = new Map(org?.items.map((i) => [i.sessionId, i]));
  const projects = new Map(org?.projects.map((p) => [p.id, p.name]));
  const groups: Record<string, CodeSummary[]> = {
    'Needs attention': [],
    Running: [],
    Pinned: [],
    Recent: [],
    Archived: [],
  };
  function project(id: string) {
    return projects.get(meta.get(id)?.projectId ?? '');
  }
  for (const row of list) {
    if (
      q &&
      ![row.title, row.repository, row.host, row.branch, project(row.id)].join(' ').toLowerCase().includes(q)
    )
      continue;
    groups[sessionGroup(row, meta.get(row.id))].push(row);
  }
  return (
    <>
      <Form.Control
        type="search"
        aria-label="Search Code tasks"
        placeholder="Search tasks, projects or hosts"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {Object.entries(groups).map(
        ([name, rows]) =>
          rows.length > 0 && (
            <details
              className="code-group"
              key={name}
              open={name !== 'Archived' || !!q || rows.some((s) => s.id === selection)}
            >
              <summary>
                {name} · {rows.length}
              </summary>
              {rows.map((row) => (
                <button
                  className="code-row"
                  key={row.id}
                  disabled={busy}
                  aria-pressed={selection === row.id}
                  onClick={() => select(row.id)}
                >
                  <strong>
                    {meta.get(row.id)?.pinned && <FiStar aria-label="Pinned" />} {row.title}
                  </strong>
                  <small>
                    {[
                      project(row.id) && !row.repository.startsWith(project(row.id)!)
                        ? project(row.id)
                        : undefined,
                      row.repository,
                      sessionLabel(row),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                  <small title={[row.branch, row.host, row.updatedAt].join(' · ')}>
                    {/^gaia\/[\da-f-]{36}$/i.test(row.branch) ? row.branch.slice(0, 13) : row.branch}
                    {row.updatedAt && (
                      <>
                        {' '}
                        ·{' '}
                        <time dateTime={row.updatedAt}>
                          {new Date(row.updatedAt).toLocaleString(undefined, {
                            month: 'short',
                            day: 'numeric',
                            hour: 'numeric',
                            minute: '2-digit',
                          })}
                        </time>
                      </>
                    )}
                  </small>
                </button>
              ))}
            </details>
          ),
      )}
      {!Object.values(groups).some((rows) => rows.length > 0) && (
        <p className="my-3 text-body-secondary">{q ? 'No matching tasks' : 'No tasks yet'}</p>
      )}
    </>
  );
}
