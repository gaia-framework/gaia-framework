import { archivedSession, latestSessions, sessionNeedsAttention } from '@gaia-framework/code-preview-client/attention';
import { type CodeClient, type CodeCapabilities } from '@gaia-framework/code-preview-client';
import { Acknowledge } from '@gaia-framework/code-preview-client/react';
import { useState } from 'react';
import { Form } from 'react-bootstrap';
import { FiChevronRight, FiSearch, FiStar } from 'react-icons/fi';
import { taskState } from './taskState';
import type { CodeSummary, Organization } from '@gaia-framework/code-preview-client';

type Props = {
  list: CodeSummary[];
  org?: Organization;
  selection?: string;
  caps?: CodeCapabilities;
  change?: (input: Omit<NonNullable<Parameters<CodeClient['organization']>[0]>, 'version'>) => Promise<void>;
  busy: boolean;
  select: (id: string) => void;
};

function sessionGroup(row: CodeSummary, item?: Organization['items'][number]) {
  if (archivedSession(row, item)) return 'Archived';
  if (sessionNeedsAttention(row, item)) return 'Needs attention';
  if (['running', 'stopping', 'queued'].includes(row.state)) return 'Running';
  return item?.pinned ? 'Pinned' : 'Recent';
}

export function sessionBranch(branch: string) {
  return /^gaia\/[\da-f-]{36}$/i.test(branch) ? branch.slice(0, 13) : branch;
}

export function Sessions({ list, org, selection, busy, select, change, caps }: Readonly<Props>) {
  const [error, setError] = useState(false);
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
  for (const row of latestSessions(list)) {
    if (
      q &&
      ![row.title, row.repository, row.host, row.branch, project(row.id)].join(' ').toLowerCase().includes(q)
    )
      continue;
    groups[sessionGroup(row, meta.get(row.id))].push(row);
  }
  return (
    <>
      <div className="workspace-search">
        <FiSearch aria-hidden="true" />
        <Form.Control
          type="search"
          aria-label="Search Code tasks"
          placeholder="Search tasks"
          title="Search by task, project, repository, branch or host"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {error && <p role="alert">Task changed. Refresh and try again.</p>}
      <div className="code-task-list">
        {Object.entries(groups).map(
          ([name, rows]) =>
            rows.length > 0 && (
              <details
                className="code-group"
                key={name}
                open={name !== 'Archived' || !!q || rows.some((s) => s.id === selection)}
              >
                <summary>
                  <FiChevronRight aria-hidden="true" /> {name} · {rows.length}
                </summary>
                {rows.map((row) => (
                  <div className="code-task-entry" key={row.id}>
                  <button
                    className="code-row"
                    disabled={busy}
                    aria-pressed={selection === row.id}
                    onClick={() => select(row.id)}
                  >
                    <strong>
                      {meta.get(row.id)?.pinned && <FiStar aria-label="Pinned" />} {row.title}
                    </strong>
                    <small className="code-summary" data-state={row.state}>
                      {[
                        project(row.id) && !row.repository.startsWith(project(row.id)!)
                          ? project(row.id)
                          : undefined,
                        row.repository,
                        taskState(row),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                    <small title={[row.branch, row.host, row.updatedAt].join(' · ')}>
                      {sessionBranch(row.branch)}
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
                  {caps?.archive && change && org && !['running', 'stopping', 'queued'].includes(row.state) &&
                    <details className="code-row-options">
                      <summary aria-label={'Manage ' + row.title}>•••</summary>
                      {caps.failureRecovery && <Acknowledge session={row} org={org} disabled={busy}
                        change={input => change(input).then(() => setError(false), () => setError(true))} />}
                      <button type="button" disabled={busy} onClick={() => void change({
                        action: 'archive', sessionId: row.id, sessionVersion: row.version, archived: name !== 'Archived',
                      }).then(() => setError(false), () => setError(true))}>
                        {name === 'Archived' ? 'Restore' : 'Archive'}
                      </button>
                    </details>}
                  </div>
                ))}
              </details>
            ),
        )}
        {!Object.values(groups).some((rows) => rows.length > 0) && (
          <p className="my-3 text-body-secondary">{q ? 'No matching tasks' : 'No tasks yet'}</p>
        )}
      </div>
    </>
  );
}
