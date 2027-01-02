import { Acknowledge } from '@gaia-framework/code-preview-client/react';
import { memo, useCallback, useMemo, useEffect, useState, useRef } from 'react';
import { FiArchive, FiFolder, FiFolderPlus, FiMoreHorizontal, FiStar, FiX } from 'react-icons/fi';
import type { Organization, CodeClient, CodeSummary } from '@gaia-framework/code-preview-client';

import { groupRecentTasks, navigationRows, needsAttention, type TaskFilter } from './navigationRows';
import { taskStateLabel } from '../../state/taskStatus';
import { TaskRows } from './TaskRows';

type Project = Organization['projects'][number];

type Change = Omit<NonNullable<Parameters<CodeClient['organization']>[0]>, 'version'>;

type Props = {
  api: CodeClient;
  enabled: boolean;
  data?: Organization;
  setData: React.Dispatch<React.SetStateAction<Organization | undefined>>;
  recovery?: boolean;
  reload?: number;
  archive?: boolean;
  canRename?: boolean;
  refresh: () => void;
  rows: CodeSummary[];
  stale: boolean;
  loading: boolean;
  search: string;
  filter: TaskFilter;
  setFilter: (filter: TaskFilter) => void;
  busy: boolean;
  id: string;
  pick: (id: string) => void;
};

export const Navigation = memo(function Navigation({
  api,
  enabled,
  data, setData, recovery, reload,
  archive,
  canRename,
  refresh,
  rows,
  stale,
  loading,
  search,
  filter,
  setFilter,
  busy,
  id,
  pick,
}: Props) {
  const [error, setError] = useState(''),
    [saving, setSaving] = useState(false);
  const [task, setTask] = useState<CodeSummary>(),
    [folder, setFolder] = useState<Project>(),
    [name, setName] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);

  const accept = useCallback((value: Organization) => {
    setData((prev) => (prev && prev.version > value.version ? prev : value));
  }, [setData]);

  useEffect(() => {
    if (!enabled) return;
    let mounted = true;
    let timer: number;
    const failure = 'Could not refresh projects.';

    async function read() {
      if (!document.hidden && !dialog.current?.open) {
        try {
          const projects = await api.organization();
          if (!mounted) return;
          accept(projects);
          setError((previous) => (previous === failure ? '' : previous));
        } catch (cause) {
          if (!mounted) return;
          if ([401, 403].includes((cause as { status?: number })?.status ?? 0)) setData(undefined);
          setError(failure);
        }
      }
      if (mounted) timer = window.setTimeout(read, 12000);
    }

    void read();
    return () => {
      mounted = false;
      clearTimeout(timer);
    };
  }, [accept, api, enabled, reload, setData]);

  async function change(input: Change) {
    if (!data || saving) return;
    setSaving(true);
    try {
      accept(await api.organization({ ...input, version: data.version }));
      setError('');
      dialog.current?.close();
    } catch {
      setError('Check the project name or refresh your changes and try again.');
      await api
        .organization()
        .then(accept)
        .catch(() => {});
    } finally {
      setSaving(false);
    }
  }

  const q = search.trim().toLowerCase();
  const { all, meta, matches, active, attention, previous, pinned, folders, references, isArchived } = useMemo(
    () => navigationRows(rows, data, q, !!archive),
    [rows, data, q, archive],
  );
  const filtered = filter !== 'all';
  const shown = useMemo(() => {
    if (filter === 'active') return active;
    if (filter === 'attention') return attention;
    return q ? matches : groupRecentTasks(matches, id);
  }, [filter, active, attention, q, matches, id]);

  function show(t?: CodeSummary, p?: Project) {
    setError('');
    setTask(t);
    setFolder(p);
    setName(t?.title.replace(/\s+/g, ' ') ?? p?.name ?? '');
    dialog.current?.showModal();
  }

  async function renameTask(row: CodeSummary) {
    if (saving || !name.trim()) return;
    setSaving(true);
    try {
      await api.renameSession(row.id, row.title, name.trim());
      dialog.current?.close();
      if (isArchived(row))
        await api
          .organization()
          .then(accept)
          .catch(() => {});
    } catch {
      setError('Could not confirm the rename. Refresh the task before trying again.');
    } finally {
      refresh();
      setSaving(false);
    }
  }

  function entry(s: CodeSummary) {
    const reference = references.get(s.id);
    const taskStatus = () => {
      if ((s.state === 'running' || s.state === 'review') && s.question) return 'Question';
      if (s.state === 'running' && s.approval) return 'Approval';
      if (s.failure?.outcome === 'failed') return 'Check failed';
      return taskStateLabel(s.state);
    };

    return (
      <div
        key={s.id}
        className={'nav-entry' + (id === s.id ? ' active' : '')}
        onContextMenu={(event) => {
          if (!data || busy) return;
          event.preventDefault();
          show(s);
        }}
      >
        <button
          disabled={busy}
          className="task"
          title={[s.title, s.branch, s.id].filter(Boolean).join(' · ')}
          aria-pressed={id === s.id}
          onClick={() => pick(s.id)}
        >
          <span className="task-name">{s.title}</span>
          <small>
            <i className={s.state} />
            <span className="task-repo" title={[s.repository, s.branch, s.id].filter(Boolean).join(' · ')}>
              {reference && reference + ' · '}
              {s.repository}
            </span>
            <span className={needsAttention(s, meta.get(s.id)) ? 'task-attention' : undefined}>{taskStatus()}</span>
          </small>
        </button>
        {data && (
          <button className="icon manage" title={'Organize ' + s.title} onClick={() => show(s)}>
            <FiMoreHorizontal />
          </button>
        )}
      </div>
    );
  }

  function project(p: Project) {
    const children = folders.get(p.id) ?? [];
    const open = !!q || (meta.get(id)?.projectId === p.id && !(p.pinned && meta.get(id)?.pinned));
    if (q && !children.length && !p.name.toLowerCase().includes(q)) return null;
    return (
      <div className="nav-group folder" key={p.id}>
        <details open={open}>
          <summary
            onContextMenu={(event) => {
              event.preventDefault();
              show(undefined, p);
            }}
          >
            <FiFolder /> <span title={p.name}>{p.name}</span>
          </summary>
          {children.length ? (
            <TaskRows key={q} rows={children} entry={entry} initiallyVisible={open} />
          ) : (
            <small>Use a task’s menu to move it here.</small>
          )}
        </details>
        <button className="icon" title={'Manage ' + p.name} onClick={() => show(undefined, p)}>
          <FiMoreHorizontal />
        </button>
      </div>
    );
  }

  const item = task && meta.get(task.id);
  const organizerHeading = () => {
    if (task) return 'Organize task';
    if (folder) return 'Manage Code project';
    return 'New Code project';
  };

  function recentTasks() {
    const emptyMessage = {
      all: 'No recent tasks',
      active: 'No active tasks',
      attention: 'No tasks need your attention',
    };
    return (
      <details key={'tasks:' + filter + (q ? ':search' : '')} open>
        <summary>{filtered ? 'Filtered tasks' : 'Recents'}</summary>
        <TaskRows key={q} rows={shown} entry={entry} />
        {!shown.length && !stale && !loading && <small>{q ? 'No matching tasks' : emptyMessage[filter]}</small>}
      </details>
    );
  }

  if (enabled && !data) return <NavigationStatus error={error} refresh={refresh} />;

  const pinnedProjects = all.filter(p => p.pinned);
  const otherProjects = all.filter(p => !p.pinned);
  const sessions = (
    <div className="sessions">
      {stale && <small><output>Couldn’t refresh the task list. Retrying…</output></small>}
      {loading && <small><output>Loading tasks…</output></small>}
      {data && !filtered && (
        <>
          {(pinned.length + pinnedProjects.length > 0) && (
            <details open>
              <summary>Pinned</summary>
              {pinnedProjects.map(project)}
              <TaskRows key={q} rows={pinned} entry={entry} />
            </details>
          )}
          <div className="nav-group">
            <details open={otherProjects.length > 0}>
              <summary>Projects</summary>
              {otherProjects.map(project)}
              {!q && !otherProjects.length && (
                <small>{all.length ? 'All projects are pinned.' : 'Group related tasks by project.'}</small>
              )}
            </details>
            <button className="icon" title="New Code project" onClick={() => show()}>
              <FiFolderPlus />
            </button>
          </div>
        </>
      )}
      {recentTasks()}
      {filtered && <button className="more-tasks" onClick={() => setFilter('all')}>Clear filter</button>}
      {!filtered && !!previous.length && (
        <details key={'archive:' + q} open={!!q}>
          <summary>Archived · {previous.length}</summary>
          <TaskRows rows={previous} entry={entry} initiallyVisible={!!q} />
        </details>
      )}
      {error && !dialog.current?.open && <p role="alert">{error}</p>}
      <dialog className="approval" ref={dialog} aria-labelledby="organize-heading">
        <div className="decision">
          <div className="ops">
            <strong id="organize-heading">
              {organizerHeading()}
            </strong>
            <button className="icon" title="Close" onClick={() => dialog.current?.close()}>
              <FiX />
            </button>
          </div>
          {task ? (
            <>
              {canRename ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void renameTask(task);
                  }}
                >
                  <input
                    aria-label="Task name"
                    value={name}
                    required
                    maxLength={120}
                    onChange={(event) => setName(event.target.value)}
                  />
                  <button type="submit" className="primary" disabled={saving || !name.trim() || name.trim() === task.title}>
                    Rename
                  </button>
                </form>
              ) : (
                <strong className="task-title">{task.title}</strong>
              )}
              {recovery && <Acknowledge session={task} org={data} disabled={saving} change={change} />}
              {archive && !['queued', 'running', 'stopping'].includes(task.state) && (
                <>
                  <button
                    disabled={saving}
                    onClick={() =>
                      change({
                        action: 'archive',
                        sessionId: task.id,
                        sessionVersion: task.version,
                        archived: !isArchived(task),
                      })
                    }
                  >
                    <FiArchive />
                    {isArchived(task) ? 'Return to Recents' : 'Archive task'}
                  </button>
                  <small>
                    Archived tasks keep their checkout and project. New activity returns them to Recents.
                  </small>
                </>
              )}
              <button
                disabled={saving}
                onClick={() => change({ action: 'pin', sessionId: task.id, pinned: !item?.pinned })}
              >
                <FiStar />
                {item?.pinned ? 'Unpin task' : 'Pin task'}
              </button>
              <label>
                Move to project{' '}
                <select
                  disabled={saving}
                  value={item?.projectId || ''}
                  onChange={(e) =>
                    change({ action: 'assign', sessionId: task.id, projectId: e.target.value || null })
                  }
                >
                  <option value="">No project</option>
                  {all.map((p) => (
                    <option value={p.id} key={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : (
            <>
              <small>
                Code projects group tasks without changing repository access or personal Assistant projects.
              </small>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void change({
                    action: folder ? 'rename' : 'create',
                    projectId: folder?.id,
                    name: name.trim(),
                  });
                }}
              >
                <input
                  required
                  maxLength={80}
                  placeholder="Project name"
                  aria-label="Project name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <button type="submit" className="primary" disabled={saving || !name.trim()}>
                  {folder ? 'Rename' : 'Create project'}
                </button>
              </form>
              {folder && (
                <>
                  <button
                    disabled={saving}
                    onClick={() =>
                      change({ action: 'pinProject', projectId: folder.id, pinned: !folder.pinned })
                    }
                  >
                    <FiStar />
                    {folder.pinned ? 'Unpin project' : 'Pin project'}
                  </button>
                  <button
                    disabled={saving}
                    onClick={() =>
                      window.confirm('Remove this Code project? Its tasks stay in Recents.') &&
                      change({ action: 'remove', projectId: folder.id })
                    }
                  >
                    Remove project…
                  </button>
                </>
              )}
            </>
          )}
          {error && <div role="alert">{error}</div>}
        </div>
      </dialog>
    </div>
  );

  return (
    <>
      <TaskFilters active={active} attention={attention} filter={filter} setFilter={setFilter} />
      {sessions}
    </>
  );
});

function NavigationStatus({ error, refresh }: Readonly<{ error: string; refresh: () => void }>) {
  if (!error) return <output>Loading tasks…</output>;
  return <p role="alert">{error} <button onClick={refresh}>Retry</button></p>;
}

function TaskFilters({ active, attention, filter, setFilter }: Readonly<Pick<Props, 'filter' | 'setFilter'> & {
  active: CodeSummary[];
  attention: CodeSummary[];
}>) {
  const showActive = active.length > 0 || filter === 'active';
  const showAttention = attention.length > 0 || filter === 'attention';
  return (
    <>
      {(showActive || showAttention) && (
        <fieldset className="task-filters" aria-label="Filter tasks">
          {showActive && (
            <button
              aria-pressed={filter === 'active'}
              title="Show running, queued and stopping tasks"
              onClick={() => setFilter(filter === 'active' ? 'all' : 'active')}
            >
              Active <span>{active.length}</span>
            </button>
          )}
          {showAttention && (
            <button
              aria-pressed={filter === 'attention'}
              title="Show questions, approvals, blockers and new failures"
              onClick={() => setFilter(filter === 'attention' ? 'all' : 'attention')}
            >
              Needs you <span>{attention.length}</span>
            </button>
          )}
        </fieldset>
      )}
    </>
  );
}
