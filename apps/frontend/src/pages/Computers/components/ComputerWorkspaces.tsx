import { useEffect, useRef, useState } from 'react';
import type { ComputerWorkspace } from '@gaia-framework/browser-sdk';
import type { ComputersService } from '../../../services/ComputersService';
import { WorkspaceDesktopDialog } from './WorkspaceDesktopDialog';

interface WorkspaceView {
  id: string; service: ComputersService; workspaces: ComputerWorkspace[]; cursor?: string;
  error: string; loading: boolean; desktop?: string;
}

function workspaceStatus(workspace: ComputerWorkspace): string {
  switch (workspace.recoveryReason) {
    case 'writer_unconfirmed':
      return 'Waiting to confirm the previous workspace stopped. Its storage is reserved.';
    case 'storage_unavailable':
      return 'The original workspace storage needs an operator’s attention.';
  }

  if (workspace.waitingForCapacitySince) {
    return `Waiting for workspace capacity since ${new Date(workspace.waitingForCapacitySince).toLocaleTimeString()}`;
  }

  if (workspace.storageProvisioned === false && workspace.status !== 'deleted') {
    return 'Workspace storage has not been confirmed.';
  }

  return workspace.durable && workspace.status !== 'deleted' ? `${workspace.status} · retained storage` : workspace.status;
}

export function ComputerWorkspaces({ id, service }: Readonly<{ id: string; service: ComputersService }>) {
  const empty = (): WorkspaceView => ({ id, service, workspaces: [], error: '', loading: true });
  const [view, setView] = useState<WorkspaceView>(empty), request = useRef(0);
  const current = view.id === id && view.service === service ? view : empty();
  useEffect(() => {
    const revision = ++request.current;
    setView({ id, service, workspaces: [], error: '', loading: true });
    service.workspaces(id).then(page => {
      if (revision === request.current) setView({ id, service, workspaces: page.workspaces, cursor: page.nextCursor, error: '', loading: false });
    }).catch(() => {
      if (revision === request.current) setView({ id, service, workspaces: [], error: 'Workspace list unavailable. Refresh the page to retry.', loading: false });
    });
    return () => { request.current++; };
  }, [id, service]);
  const more = async () => {
    if (current.loading || !current.cursor) return;
    const revision = ++request.current, cursor = current.cursor;
    setView(previous => ({ ...previous, loading: true, error: '' }));
    try {
      const page = await service.workspaces(id, { cursor });
      if (revision !== request.current) return;
      setView(previous => ({
        ...previous,
        workspaces: [...new Map([...previous.workspaces, ...page.workspaces].map(workspace => [workspace.id, workspace])).values()],
        cursor: page.nextCursor, loading: false
      }));
    } catch { if (revision === request.current) setView(previous => ({ ...previous, error: 'More workspaces could not be loaded.', loading: false })); }
  };

  return <section aria-label="Workspaces" aria-busy={current.loading}>
    {current.error && <p role="alert">{current.error}</p>}
    {!current.loading && !current.error && !current.workspaces.length && <p>No workspaces on this Computer.</p>}
    <ul className="computer-workspaces">{current.workspaces.map(workspace => <li key={workspace.id}>
      <span>{workspace.id}</span>
      <span>{workspaceStatus(workspace)}</span>
      <span>Created {new Date(workspace.createdAt).toLocaleString()}{workspace.finishedAt ? ` · Finished ${new Date(workspace.finishedAt).toLocaleString()}` : ''}</span>
      {workspace.status === 'retained' && workspace.durable && workspace.conversationId &&
        <a href={`/conversations/${encodeURIComponent(workspace.conversationId)}?${new URLSearchParams({ computerId: id, workspaceId: workspace.id })}`}>Continue in chat</a>}
      {workspace.status === 'running' && workspace.durable && workspace.gui !== false && <button type="button" aria-expanded={current.desktop === workspace.id}
        onClick={() => setView(previous => ({ ...previous, desktop: previous.desktop === workspace.id ? undefined : workspace.id }))}>{current.desktop === workspace.id ? 'Close desktop' : 'Open desktop'}</button>}
      {current.desktop === workspace.id && workspace.status === 'running' && workspace.durable && workspace.gui !== false
        && <WorkspaceDesktopDialog key={workspace.id} workspaceId={workspace.id} client={service.gui}
          onClose={() => setView(previous => ({ ...previous, desktop: undefined }))} />}
    </li>)}</ul>
    {current.cursor && <button type="button" disabled={current.loading} onClick={() => void more()}>Load more workspaces</button>}
  </section>;
}
