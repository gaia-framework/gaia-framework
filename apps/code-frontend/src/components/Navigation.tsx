import { useEffect, useState, useRef } from 'react';
import { FiArchive, FiFolder, FiFolderPlus, FiMoreHorizontal, FiStar, FiX } from 'react-icons/fi';
import type { Organization, CodeClient, CodeSummary } from '@gaia-framework/code-preview-client';

type Project = Organization['projects'][number];

type Change = Omit<NonNullable<Parameters<CodeClient['organization']>[0]>, 'version'>;

type Props = {
  api: CodeClient;
  enabled: boolean;
  archive?: boolean;
  rows: CodeSummary[];
  search: string;
  busy: boolean;
  id: string;
  pick: (id: string) => void;
};

export function Navigation({ api, enabled, archive, rows, search, busy, id, pick }: Props) {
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
  function show(t?: CodeSummary, p?: Project) {
    warn('');
    organize(t);
    manage(p);
    rename(p?.name || '');
    dialog.current?.showModal();
  }
  function entry(s: CodeSummary) {
    return (
      <div key={s.id} className={'nav-entry' + (id === s.id ? ' active' : '')}>
        <button
          disabled={busy}
          className="task"
          title={s.title + ' · ' + s.branch}
          aria-pressed={id === s.id}
          onClick={() => pick(s.id)}
        >
          <span>{s.title}</span>
          <small>
            <i className={s.state} />
            {s.repository} · {s.state}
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
      <details className="folder" key={p.id} open={!!q || meta.get(id)?.projectId === p.id}>
        <summary>
          <FiFolder /> <span>{p.name}</span>
          <button
            className="icon"
            title={'Manage ' + p.name}
            onClick={(e) => {
              e.preventDefault();
              show(undefined, p);
            }}
          >
            <FiMoreHorizontal />
          </button>
        </summary>
        {children.length ? children.map(entry) : <small>Use a task’s menu to move it here.</small>}
      </details>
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
          <details open>
            <summary>
              Projects{' '}
              <button
                className="icon"
                title="New Code project"
                onClick={(e) => {
                  e.preventDefault();
                  show();
                }}
              >
                <FiFolderPlus />
              </button>
            </summary>
            {all.filter((p) => !p.pinned).map(project)}
          </details>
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
      <dialog className="approval" ref={dialog}>
        <div className="decision">
          <div className="ops">
            <strong>{task ? 'Organize task' : folder ? 'Manage Code project' : 'New Code project'}</strong>
            <button className="icon" title="Close" onClick={() => dialog.current?.close()}>
              <FiX />
            </button>
          </div>
          {task ? (
            <>
              <strong>{task.title}</strong>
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
