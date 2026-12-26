import { useEffect, useState, useRef } from 'react';
import { FiArchive, FiFolder, FiFolderPlus, FiMoreHorizontal, FiStar, FiX } from 'react-icons/fi';
import type { Organization, CodeClient, CodeSummary } from '@gaia-framework/code-preview-client';

type Project = Organization['projects'][number];

type Change = Omit<NonNullable<Parameters<CodeClient['organization']>[0]>, 'version'>;

type Props = {
  api: CodeClient;
  enabled: boolean;
  archive?: boolean;
  canRename?: boolean;
  refresh: () => void;
  rows: CodeSummary[];
  search: string;
  busy: boolean;
  id: string;
  pick: (id: string) => void;
};

export function Navigation({
  api,
  enabled,
  archive,
  canRename,
  refresh,
  rows,
  search,
  busy,
  id,
  pick,
}: Props) {
  const [data, set] = useState<Organization>(),
    [error, warn] = useState(''),
    [saving, lock] = useState(false);
  const [task, organize] = useState<CodeSummary>(),
    [folder, manage] = useState<Project>(),
    [name, rename] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  function accept(value: Organization) {
    set((prev) => (prev && prev.version > value.version ? prev : value));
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
          if (active) warn('Could not refresh projects.');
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
    lock(true);
    try {
      accept(await api.organization({ ...input, version: data.version }));
      warn('');
      dialog.current?.close();
    } catch {
      warn('Check the project name or refresh your changes and try again.');
      await api
        .organization()
        .then(accept)
        .catch(() => {});
    } finally {
      lock(false);
    }
  }
  const all = data?.projects ?? [];
  const meta = new Map(data?.items.map((t) => [t.sessionId, t]));
  const q = search.trim().toLowerCase();
  const names = new Map(all.map((p) => [p.id, p.name]));
  const filtered = rows
    .filter((s) =>
      [s.title, s.branch, s.host, s.repository, names.get(meta.get(s.id)?.projectId ?? '')]
        .join(' ')
        .toLowerCase()
        .includes(q),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const isArchived = (task: CodeSummary) => archive && meta.get(task.id)?.archivedVersion === task.version;
  const matches = filtered.filter((t) => !isArchived(t));
  const previous = filtered.filter(isArchived);
  const titleCount = new Map<string, number>();
  for (const row of filtered) {
    const key = JSON.stringify([row.repository, row.title]);
    titleCount.set(key, (titleCount.get(key) ?? 0) + 1);
  }
  function show(t?: CodeSummary, p?: Project) {
    warn('');
    organize(t);
    manage(p);
    rename(t?.title.replace(/\s+/g, ' ') ?? p?.name ?? '');
    dialog.current?.showModal();
  }

  async function renameTask(row: CodeSummary) {
    if (saving || !name.trim()) return;
    lock(true);
    try {
      await api.renameSession(row.id, row.title, name.trim());
      dialog.current?.close();
      if (isArchived(row))
        await api
          .organization()
          .then(accept)
          .catch(() => {});
    } catch {
      warn('Could not confirm the rename. Refresh the task before trying again.');
    } finally {
      refresh();
      lock(false);
    }
  }
  function entry(s: CodeSummary) {
    const repeated = (titleCount.get(JSON.stringify([s.repository, s.title])) ?? 0) > 1;
    const branch = s.branch.replace(/^gaia\/([\da-f]{8})-[\da-f-]{27}$/i, '$1');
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
              {repeated && ' · ' + branch}
            </span>
            <span>{s.approval ? 'Approval' : s.question ? 'Question' : s.state}</span>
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
    const children = matches.filter((s) => meta.get(s.id)?.projectId === p.id);
    if (q && !children.length && !p.name.toLowerCase().includes(q)) return null;
    return (
      <div className="nav-group folder" key={p.id}>
        <details open={!!q || (meta.get(id)?.projectId === p.id && !(p.pinned && meta.get(id)?.pinned))}>
          <summary
            onContextMenu={(event) => {
              event.preventDefault();
              show(undefined, p);
            }}
          >
            <FiFolder /> <span title={p.name}>{p.name}</span>
          </summary>
          {children.length ? children.map(entry) : <small>Use a task’s menu to move it here.</small>}
        </details>
        <button className="icon" title={'Manage ' + p.name} onClick={() => show(undefined, p)}>
          <FiMoreHorizontal />
        </button>
      </div>
    );
  }
  const item = task && meta.get(task.id);
  return (
    <div className="sessions">
      {data && (
        <>
          <details open>
            <summary>Pinned</summary>
            {all.filter((p) => p.pinned).map(project)}
            {matches.filter((t) => meta.get(t.id)?.pinned).map(entry)}
            {!q && !matches.some((t) => meta.get(t.id)?.pinned) && !all.some((p) => p.pinned) && (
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
        {matches.map(entry)}
        {!matches.length && <small>{q ? 'No matching tasks' : 'No recent tasks'}</small>}
      </details>
      {!!previous.length && (
        <details key={q} open={!!q}>
          <summary>Archived · {previous.length}</summary>
          {previous.map(entry)}
        </details>
      )}
      {error && !dialog.current?.open && <p role="alert">{error}</p>}
      <dialog className="approval" ref={dialog} aria-labelledby="organize-heading">
        <div className="decision">
          <div className="ops">
            <strong id="organize-heading">
              {task ? 'Organize task' : folder ? 'Manage Code project' : 'New Code project'}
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
                    onChange={(event) => rename(event.target.value)}
                  />
                  <button className="primary" disabled={saving || !name.trim() || name.trim() === task.title}>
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
                Move to project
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
                  onChange={(e) => rename(e.target.value)}
                />
                <button className="primary" disabled={saving || !name.trim()}>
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
}
