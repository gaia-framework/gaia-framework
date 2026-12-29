import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { Workflow } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { Field } from './WorkflowFields';
import { useWorkflowPages } from './useWorkflowPages';
import { messageOf } from './useWorkflowAction';

type Child = Pick<Workflow, 'id' | 'name' | 'publishedVersion'>;
type Publication = { name: string; versions: number[] };
type Scope = Pick<Workflow, 'id' | 'projectId'>;

const Catalog = createContext<{
  children: Child[];
  publications: (id: string) => Promise<Publication>;
} | null>(null);

function chooseChild(children: Child[], id: string, change: (id: string, version: number) => void) {
  const child = children.find((item) => item.id === id);
  if (child?.publishedVersion) change(id, child.publishedVersion);
}

function eligible(workflow: Workflow, parent: Scope) {
  return (
    workflow.id !== parent.id &&
    workflow.projectId === parent.projectId &&
    workflow.status === 'active' &&
    Boolean(workflow.publishedVersion)
  );
}

export function WorkflowChildCatalog({ parent, children }: Readonly<{ parent: Scope; children: ReactNode }>) {
  const { workflowsService: api } = useServices();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [search]);
  const fetchPage = useCallback(
    async (cursor: string | undefined, signal: AbortSignal) => {
      const page = await api.listPage(
        {
          status: 'active',
          projectId: parent.projectId ?? undefined,
          search: query || undefined,
          cursor,
          limit: 40,
        },
        { signal },
      );
      return { items: page.workflows.filter((item) => eligible(item, parent)), nextCursor: page.nextCursor };
    },
    [api, parent, query],
  );
  const page = useWorkflowPages(fetchPage);

  const publications = useMemo(() => {
    const cache = new Map<string, Promise<Publication>>();
    async function load(id: string) {
      const child = await api.get(id);
      if (!eligible(child, parent)) throw new Error('The saved child workflow is unavailable in this project.');
      const versions = await api.versions(id);
      return { name: child.name, versions: versions.map((v) => v.version).sort((a, b) => b - a) };
    }
    return (id: string) => {
      const pending = cache.get(id);
      if (pending) return pending;
      const request = load(id).catch((error) => {
        cache.delete(id);
        throw error;
      });
      cache.set(id, request);
      return request;
    };
  }, [api, parent]);

  return (
    <Catalog.Provider value={{ children: page.items ?? [], publications }}>
      <Field label="Find child workflows">
        <input
          type="search"
          value={search}
          placeholder="Search by workflow name"
          onChange={(e) => setSearch(e.target.value)}
        />
      </Field>
      {page.busy && <small role="status">Loading workflows…</small>}
      {page.error && (
        <p role="alert">
          {page.error}{' '}
          <button type="button" className="wf-link-button" onClick={page.retry}>
            Retry search
          </button>
        </p>
      )}
      {!page.busy && !page.error && !page.items?.length && (
        <small role="status">No published workflows on this page match your search.</small>
      )}
      {page.cursor && (
        <button type="button" className="wf-link-button" disabled={page.busy} onClick={page.more}>
          Load more child workflows
        </button>
      )}
      {children}
    </Catalog.Provider>
  );
}

function usePublication(workflowId: string, publications: (id: string) => Promise<Publication>) {
  const [result, setResult] = useState<{ id: string; data?: Publication; error?: string }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!workflowId) return;
    let active = true;
    publications(workflowId).then(
      (data) => {
        if (active) setResult({ id: workflowId, data });
      },
      (cause) => {
        if (active) setResult({ id: workflowId, error: messageOf(cause) });
      },
    );
    return () => {
      active = false;
    };
  }, [workflowId, publications, retry]);
  const resolved = result?.id === workflowId ? result : undefined;
  return {
    resolved,
    retry: () => {
      setResult(undefined);
      setRetry((value) => value + 1);
    },
  };
}

export function WorkflowChildPicker({
  workflowId,
  version,
  change,
}: Readonly<{
  workflowId: string;
  version: number;
  change: (id: string, version: number) => void;
}>) {
  const { children, publications } = useContext(Catalog)!;
  const { resolved, retry } = usePublication(workflowId, publications);
  const versions = resolved?.data?.versions ?? [];
  const listed = children.some((item) => item.id === workflowId);

  return (
    <>
      <Field label="Child workflow">
        <select value={workflowId} onChange={(e) => chooseChild(children, e.target.value, change)}>
          <option value="" disabled>
            Choose a published workflow
          </option>
          {workflowId && !listed && (
            <option value={workflowId}>{resolved?.data?.name ?? 'Saved workflow · ' + workflowId}</option>
          )}
          {children.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </Field>
      <PinnedVersion
        workflowId={workflowId}
        version={version}
        versions={versions}
        loaded={Boolean(resolved?.data)}
        change={(v) => change(workflowId, v)}
      />
      {workflowId && !resolved && <small role="status">Loading published versions…</small>}
      {resolved?.error && (
        <p role="alert">
          {resolved.error}{' '}
          <button type="button" className="wf-link-button" onClick={retry}>
            Retry versions
          </button>
        </p>
      )}
    </>
  );
}

function PinnedVersion({
  workflowId,
  version,
  versions,
  loaded,
  change,
}: Readonly<{
  workflowId: string;
  version: number;
  versions: number[];
  loaded: boolean;
  change: (version: number) => void;
}>) {
  return (
    <Field label="Pinned version">
      <select
        disabled={!versions.length}
        value={workflowId ? version : ''}
        onChange={(e) => change(Number(e.target.value))}
      >
        {!workflowId && <option value="">Choose a child workflow first</option>}
        {workflowId && !versions.includes(version) && (
          <option value={version}>
            Version {version}
            {loaded ? ' · unavailable' : ' · saved pin'}
          </option>
        )}
        {versions.map((v) => (
          <option key={v} value={v}>
            Version {v}
          </option>
        ))}
      </select>
    </Field>
  );
}
