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

export function Sessions({ list, org, selection, busy, select }: Props) {
  const [query, type] = useState('');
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
    const item = meta.get(row.id);
    const key =
      item?.archivedVersion === row.version
        ? 'Archived'
        : row.approval || row.question || ['failed', 'blocked'].includes(row.state)
          ? 'Needs attention'
          : ['running', 'stopping', 'queued'].includes(row.state)
            ? 'Running'
            : item?.pinned
              ? 'Pinned'
              : 'Recent';
    groups[key].push(row);
  }
  return (
    <>
      <Form.Control
        type="search"
        aria-label="Search Code tasks"
        placeholder="Search tasks, projects or hosts"
        value={query}
        onChange={(e) => type(e.target.value)}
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
                      row.approval ? 'Approval' : row.question ? 'Question' : row.state,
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
