import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ComputersClient, WorkspaceGuiClient, type Transport } from '@gaia-framework/browser-sdk';
import { ComputersService } from '../../../services/ComputersService';
import { ComputerWorkspaces } from './ComputerWorkspaces';
import { ThemeProvider } from '../../../contexts/ThemeProvider';

describe('Computer workspace desktop mounting', () => {
  it('opens the actual SDK-backed desktop only for active retained workspaces and preserves disabled GUI capability', async () => {
    const calls: string[] = [];
    const transport: Transport = { request: vi.fn(async (path: string) => {
      calls.push(path);
      if (path.startsWith('/computers/')) return Response.json({ workspaces: [
        { id: 'active', status: 'running', durable: true }, { id: 'retained', conversationId: 'original', status: 'retained', durable: true },
        { id: 'ephemeral', status: 'running', durable: false },
        { id: 'headless', status: 'running', durable: true, gui: false },
        { id: 'queued', status: 'queued', durable: true, waitingForCapacitySince: '2026-11-27T04:00:00Z' },
        { id: 'unreachable', status: 'running', durable: true, gui: false, recoveryReason: 'writer_unconfirmed' },
        { id: 'missing-disk', status: 'starting', durable: true, gui: false, recoveryReason: 'storage_unavailable' },
        { id: 'never-admitted', status: 'retained', durable: true, storageProvisioned: false },
      ] });
      if (path === '/workspaces/runs/active') return Response.json({ id: 'active', status: 'running', durable: true,
        gui: false, generation: 3, parentRunId: 'parent' });
      throw new Error(`Unexpected desktop call: ${path}`);
    }) };
    const service = new ComputersService({ computers: new ComputersClient(transport), workspaceGui: new WorkspaceGuiClient(transport) });
    render(<ComputerWorkspaces id="computer" service={service} />, { wrapper: ThemeProvider });
    const open = await screen.findByRole('button', { name: 'Open desktop' });
    expect(screen.getAllByRole('button', { name: 'Open desktop' })).toHaveLength(1);
    expect(screen.getByText(/Waiting for workspace capacity since/)).toBeInTheDocument();
    expect(screen.getByText(/previous workspace stopped/)).toBeInTheDocument();
    expect(screen.getByText(/storage needs an operator/)).toBeInTheDocument();
    expect(screen.getByText(/storage has not been confirmed/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Continue in chat' })).toHaveAttribute('href', '/conversations/original?computerId=computer&workspaceId=retained');
    fireEvent.click(open);
    expect(await screen.findByText(/does not currently provide an active desktop/)).toBeInTheDocument();
    expect(calls).toEqual(['/computers/computer/workspaces', '/workspaces/runs/active']);
    expect(screen.getByRole('button', { name: 'Take control' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Close Computer desktop' }));
    expect(screen.queryByRole('region', { name: 'Desktop for workspace active' })).not.toBeInTheDocument();
  });

  it('ignores initial results for a previous Computer and resets its error before showing the new list', async () => {
    let settleOld!: (value: Response) => void;
    const old = new Promise<Response>(resolve => { settleOld = resolve; });
    const transport: Transport = { request: vi.fn(async (path: string) => {
      if (path === '/computers/old/workspaces') return old;
      if (path === '/computers/unavailable/workspaces') return Response.json({}, { status: 503 });
      if (path === '/computers/new/workspaces') return Response.json({ workspaces: [
        { id: 'new-only', status: 'retained', durable: true, createdAt: '2026-11-01T00:00:00.000Z' },
      ] });
      throw new Error(`Unexpected request ${path}`);
    }) };
    const service = new ComputersService({ computers: new ComputersClient(transport), workspaceGui: new WorkspaceGuiClient(transport) });
    const view = render(<ComputerWorkspaces id="old" service={service} />);
    view.rerender(<ComputerWorkspaces id="unavailable" service={service} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Workspace list unavailable');
    view.rerender(<ComputerWorkspaces id="new" service={service} />);
    expect(await screen.findByText('new-only')).toBeInTheDocument();
    await act(async () => { settleOld(Response.json({ workspaces: [{ id: 'old-private', status: 'running', durable: true }] })); });
    expect(screen.queryByText('old-private')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open desktop' })).not.toBeInTheDocument();
  });

  it('ignores pagination after switching Computer and merges duplicate current page rows once', async () => {
    let rejectOld!: (error: unknown) => void;
    const old = new Promise<Response>((_resolve, reject) => { rejectOld = reject; });
    const workspace = { id: 'current-only', status: 'retained', durable: true, createdAt: '2026-11-01T00:00:00.000Z' };
    const transport: Transport = { request: vi.fn(async (path: string) => {
      if (path === '/computers/old/workspaces') return Response.json({ workspaces: [{ ...workspace, id: 'old-only' }], nextCursor: 'old-cursor' });
      if (path === '/computers/old/workspaces?cursor=old-cursor') return old;
      if (path === '/computers/new/workspaces') return Response.json({ workspaces: [workspace], nextCursor: 'new-cursor' });
      if (path === '/computers/new/workspaces?cursor=new-cursor') return Response.json({ workspaces: [workspace, { ...workspace, id: 'new-second' }] });
      throw new Error(`Unexpected request ${path}`);
    }) };
    const service = new ComputersService({ computers: new ComputersClient(transport), workspaceGui: new WorkspaceGuiClient(transport) });
    const view = render(<ComputerWorkspaces id="old" service={service} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Load more workspaces' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Load more workspaces' })).toBeDisabled());
    view.rerender(<ComputerWorkspaces id="new" service={service} />);
    expect(await screen.findByText('current-only')).toBeInTheDocument();
    await act(async () => { rejectOld(new Error('old page failed')); });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('old-only')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load more workspaces' }));
    expect(await screen.findByText('new-second')).toBeInTheDocument();
    expect(screen.getAllByText('current-only')).toHaveLength(1);
  });
});
