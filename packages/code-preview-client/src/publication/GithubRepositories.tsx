import { useEffect, useId, useRef, useState } from 'react';
import type { CodeCapabilities, CodeClient, GithubCatalog, GithubImportChoice, ManagedAction, ManagedRepository } from '../CodeClient';
import './repositories.css';

type Props = {
  api: CodeClient;
  integrations?: string;
  close: () => void;
  refresh: (caps: CodeCapabilities) => void;
};
type Decision = { action: 'import'; item: GithubImportChoice } |
  { action: 'remove' | 'refresh'; item: ManagedRepository };

const labels = {
  import: ['Import repository', 'Import', 'Create a private copy on the GAIA server for Managed Docker. Anyone with server storage access could read its contents. GitHub permissions stay unchanged.'],
  refresh: ['Refresh repository', 'Refresh', 'Fetch the latest branches for new tasks. Existing task checkouts keep their changes.'],
  remove: ['Remove from Managed Docker?', 'Remove', 'GAIA will remove this server copy. Its sessions will become unavailable, even if you import it again. The repository on GitHub will remain intact.'],
};

function payload(choice: Decision): ManagedAction {
  if (choice.action === 'import') {
    const { repository, repositoryId } = choice.item;
    return { action: choice.action, repository, repositoryId };
  }
  const { targetId, revision } = choice.item;
  return { action: choice.action, targetId, revision };
}

function Entry({ item }: Readonly<{ item: GithubImportChoice | ManagedRepository }>) {
  return <div className="gr-copy">
    <div className="gr-name">{item.repository}</div>
    <div className="gr-meta">
      <span>{item.private ? 'Private' : 'Public'}</span>
      <span className="gr-branch"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <circle cx="4" cy="3" r="2"/><circle cx="12" cy="4" r="2"/><circle cx="4" cy="13" r="2"/><path d="M4 5v6M12 6c0 4-8 1-8 5"/>
      </svg>{item.branch}</span>
      {'revision' in item && <span title={item.revision}>{item.revision.slice(0, 8)}</span>}
    </div>
    {'updatedAt' in item && <time dateTime={item.updatedAt}>Updated {new Date(item.updatedAt).toLocaleString(undefined,
      { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>}
  </div>;
}

function problem(error: unknown) {
  const status = (error as { status?: number })?.status;
  if (status === 401 || status === 403) return 'Check your sign-in and access to Managed Docker.';
  if (status === 429) return 'GitHub request limit reached. Please try again later.';
  return 'Could not load repositories. Check your connection and try again.';
}

function useCatalog(api: CodeClient) {
  const [catalog, setCatalog] = useState<GithubCatalog>();
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void api.githubRepositories(query.trim(), page, controller.signal).then(value => {
        if (!controller.signal.aborted) setCatalog(value);
      }).catch(reason => {
        if (!controller.signal.aborted) setError(problem(reason));
      }).finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    }, query ? 300 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [api, query, page, revision]);
  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);
  function reload(nextQuery = query, nextPage = page) {
    setLoading(true);
    setError('');
    setQuery(nextQuery);
    setPage(nextPage);
    setRevision(value => value + 1);
  }
  return { catalog, error, loading, reload, query, page };
}

export function GithubRepositories({ api, integrations, close, refresh }: Readonly<Props>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const title = useId();
  const { catalog, error, loading, reload, query, page } = useCatalog(api);
  const [tab, setTab] = useState<'available' | 'imported'>('available');
  const [filter, setFilter] = useState('');
  const [choice, setChoice] = useState<Decision>();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const last = useRef<string | null>(null);

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    if (choice) cancel.current?.focus();
    else {
      const previous = last.current;
      const button = Array.from(dialog.current?.querySelectorAll('button') ?? [])
        .find(item => previous && item.getAttribute('aria-label') === previous);
      if (button) button.focus();
      else if (!window.matchMedia?.('(pointer: coarse)').matches) search.current?.focus();
      else dialog.current?.querySelector<HTMLButtonElement>('.gr-title button')?.focus();
    }
  }, [choice, tab]);

  function back() {
    if (saving) return;
    setFailure('');
    if (choice) setChoice(undefined);
    else close();
  }
  function choose(value: Decision) {
    last.current = document.activeElement?.getAttribute('aria-label') ?? null;
    setChoice(value);
    setNotice('');
    setFailure('');
  }
  async function save(action: Decision) {
    if (saving) return;
    setSaving(true);
    setFailure('');
    try {
      await api.manageRepository(payload(action));
      const message = { import: 'Imported', refresh: 'Refreshed', remove: 'Removed' }[action.action];
      setNotice(message + ' ' + action.item.repository + '.');
      setChoice(undefined);
      last.current = null;
      setFilter('');
      setTab('imported');
      reload('', 1);
      const caps = await api.capabilities().catch(() => null);
      if (caps) refresh(caps);
      else setFailure('Repository list updated. Reopen GAIA Code to refresh your workspace.');
    } catch (e) {
      setFailure(e instanceof Error ? e.message : 'Unable to update this repository.');
    } finally {
      setSaving(false);
    }
  }

  const imported = tab === 'imported';
  const locked = loading || saving || !!error;
  const atLimit = !!catalog && catalog.imported.length >= catalog.limit;
  const matches = catalog?.imported.filter(i => i.repository.toLowerCase().includes(filter.trim().toLowerCase())) ?? [];

  function content() {
    if (error) return <div className="gr-hint" role="alert">{error}</div>;
    if (loading || !catalog) return <output className="gr-hint">Loading repositories…</output>;
    if (imported) {
      if (!matches.length) return <div className="gr-hint">{filter ? 'No matching imports.' : 'Import a GitHub repository to use it in Managed Docker.'}</div>;
      return matches.map(item => <div key={item.targetId} className="gr-row">
        <Entry item={item}/>
        <div className="gr-buttons">
          <button type="button" disabled={!catalog.connected || locked} aria-label={'Refresh ' + item.repository}
            onClick={() => choose({ action: 'refresh', item })}>Refresh</button>
          <button type="button" disabled={locked} aria-label={'Remove ' + item.repository}
            onClick={() => choose({ action: 'remove', item })}>Remove</button>
        </div>
      </div>);
    }
    if (!catalog.connected) return <div className="gr-hint">Connect GitHub in GAIA Assistant under Settings → Integrations, then reload this list.</div>;
    if (!catalog.available.length) return <div className="gr-hint">{query ? 'No matching repositories. Check Imported or try another name.' : 'No repositories to import. Check Imported or review your GitHub access.'}</div>;
    return catalog.available.map(item => <div key={item.repositoryId} className="gr-row">
      <Entry item={item}/>
      <button type="button" disabled={locked || atLimit} aria-label={'Import ' + item.repository}
        onClick={() => choose({ action: 'import', item })}>Import</button>
    </div>);
  }

  return <dialog className="gaia-repos" ref={dialog} aria-labelledby={title} onCancel={e => { e.preventDefault(); back(); }}>
    <div className="gr-title">
      <div><div className="gr-caption">Managed Docker</div>
        <h2 id={title}>{choice ? labels[choice.action][0] : 'GitHub repositories'}</h2>
      </div>
      <button type="button" disabled={saving} aria-label="Close" onClick={back}>×</button>
    </div>
    {choice ? <>
      <div className="gr-detail">
        <Entry item={choice.item}/>
        <p>{labels[choice.action][2]}</p>
        {failure && <div role="alert">{failure}</div>}
      </div>
      <div className="gr-foot gr-confirm">
        <button type="button" disabled={saving} ref={cancel} onClick={back}>Cancel</button>
        <button type="button" disabled={saving} className={choice.action === 'remove' ? 'gr-danger' : 'gr-primary'}
          onClick={() => void save(choice)}>{saving ? 'Working…' : labels[choice.action][1]}</button>
      </div>
    </> : <>
      <div className="gr-tools">
        <fieldset className="gr-tabs" aria-label="Repository list">
          <button type="button" aria-pressed={!imported} onClick={() => setTab('available')}>Available</button>
          <button type="button" aria-pressed={imported} onClick={() => setTab('imported')}>Imported{catalog && ' · ' + catalog.imported.length + ' of ' + catalog.limit}</button>
        </fieldset>
        {!imported && catalog?.connected && (
          <p className="gr-scope">Only repositories allowed by your GitHub connection and this server appear here.</p>
        )}
        <div className="gr-search">
          <input ref={search} type="search" aria-label="Search repositories" placeholder="Search by owner or repository"
            value={imported ? filter : query} maxLength={100}
            onChange={e => imported ? setFilter(e.target.value) : reload(e.target.value, 1)}/>
          <button type="button" disabled={loading} onClick={() => reload()}>Reload</button>
        </div>
      </div>
      <div className="gr-list" key={tab + page} aria-label="Repositories" aria-busy={loading}>
        {notice && <output className="gr-notice">{notice}</output>}
        {failure && <div role="alert">{failure}</div>}
        {atLimit && !imported && <div className="gr-notice">Import limit reached. Remove a repository to add another.</div>}
        {content()}
      </div>
      {!imported && (page > 1 || catalog?.hasMore) && <div className="gr-pages">
        <button type="button" disabled={page <= 1 || locked} onClick={() => reload(query, page - 1)}>Previous</button>
        <span>Page {page}</span>
        <button type="button" disabled={!catalog?.hasMore || locked} onClick={() => reload(query, page + 1)}>Next</button>
      </div>}
      <div className="gr-foot">
        {integrations ? <a href={integrations} target="_blank" rel="noreferrer">Manage GitHub connection ↗</a> :
          <span>Manage GitHub in GAIA Assistant</span>}
        <button type="button" onClick={close}>Done</button>
      </div>
    </>}
  </dialog>;
}
