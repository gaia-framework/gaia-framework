import { memo, useMemo, useEffect, useState, useRef } from 'react';
import { FiArchive, FiFolder, FiFolderPlus, FiMoreHorizontal, FiStar, FiX } from 'react-icons/fi';
import type { Organization, CodeClient, CodeSummary } from '@gaia-framework/code-preview-client';

import { navigationRows } from './navigationRows';
import { TaskRows } from './TaskRows';

type Project = Organization['projects'][number];

type Change = Omit<NonNullable<Parameters<CodeClient['organization']>[0]>, 'version'>;

type Props = {
  api: CodeClient;
  enabled: boolean;
  archive?: boolean;
  canRename?: boolean;
  refresh: () => void;
  rows: CodeSummary[];
  stale: boolean;
  search: string;
  busy: boolean;
  id: string;
  pick: (id: string) => void;
};

export const Navigation = memo(function Navigation({
  api,
  enabled,
  archive,
  canRename,
  refresh,
  rows,
  stale,
  search,
  busy,
  id,
  pick,
}: Props) {
  const [data, setData] = useState<Organization>(),
    [error, setError] = useState(''),
    [saving, setSaving] = useState(false);
  const [task, setTask] = useState<CodeSummary>(),
    [folder, setFolder] = useState<Project>(),
    [name, setName] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  function accept(value: Organization) {
    setData((prev) => (prev && prev.version > value.version ? prev : value));
  }
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const read = () =>
      api
        .organization()
        .then((d) => {
          if (active) accept(d);
        })
        .catch(() => {
          if (active) setError('Could not refresh projects.');
        });
    void read();
    const timer = setInterval(() => {
      if (!document.hidden && !dialog.current?.open) void read();
    }, 12000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [api, enabled]);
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
  const { all, meta, matches, previous, pinned, folders, repeated, isArchived } = useMemo(
    () => navigationRows(rows, data, q, !!archive),
    [rows, data, q, archive],
  );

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
    const branch = s.branch.replace(/^gaia\/([\da-f]{8})-[\da-f-]{27}$/i, '$1');
    const taskStatus = () => {
      if (s.approval) return 'Approval';
      if (s.question) return 'Question';
      return s.state;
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
          title={s.title + ' · ' + s.branch}
          aria-pressed={id === s.id}
          onClick={() => pick(s.id)}
        >
          <span className="task-name">{s.title}</span>
          <small>
            <i className={s.state} />
            <span className="task-repo">
              {s.repository}
              {repeated(s) && ' · ' + branch}
            </span>
            <span>{taskStatus()}</span>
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

  return (
    <div className="sessions">
      {stale && <small><output>Couldn’t refresh the task list. Retrying…</output></small>}
      {data && (
        <>
          <details open>
            <summary>Pinned</summary>
            {all.filter((p) => p.pinned).map(project)}
            <TaskRows key={q} rows={pinned} entry={entry} />
            {!q && !pinned.length && !all.some((p) => p.pinned) && (
              <small>Pin a task or project for quick access.</small>
            )}
          </details>
          <div className="nav-group">
            <details open>
              <summary>Projects</summary>
              {all.filter((p) => !p.pinned).map(project)}
              {!q && all.every((p) => p.pinned) && (
                <small>{all.length ? 'All projects are pinned.' : 'Group related tasks by project.'}</small>
              )}
            </details>
            <button className="icon" title="New Code project" onClick={() => show()}>
              <FiFolderPlus />
            </button>
          </div>
        </>
      )}
      <details open>
        <summary>Recents</summary>
        <TaskRows key={q} rows={matches} entry={entry} />
        {!matches.length && !stale && <small>{q ? 'No matching tasks' : 'No recent tasks'}</small>}
      </details>
      {!!previous.length && (
        <details key={q} open={!!q}>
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
});
