import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SystemStatusSection from './SystemStatusSection';
const { services, getStatus } = vi.hoisted(() => { const getStatus = vi.fn(); return { getStatus, services: { adminSystemService: { getStatus } } }; });
vi.mock('../../hooks/useServices', () => ({ useServices: () => services }));
const snapshot = { ready: false, dependencies: { database: 'ready', redis: 'unavailable' }, version: '1.2.3', commit: 'preview-commit', deploymentMode: 'distributed', processRole: 'api', migrationMode: 'external', observedAt: '2026-10-14T12:00:00Z' };
describe('System status', () => {
  beforeEach(() => { vi.resetAllMocks(); });
  it('shows actual readiness, dependencies and build metadata', async () => {
    getStatus.mockResolvedValue(snapshot);
    render(<SystemStatusSection />);
    expect(await screen.findByRole('heading', { name: 'Backend not ready' })).toBeInTheDocument();
    for (const value of ['database', 'redis', '1.2.3', 'preview-commit', 'api']) expect(screen.getByText(value)).toBeInTheDocument();
    expect(screen.getByText(/Last checked:/)).toBeInTheDocument();
  });
  it('retains the last snapshot with an explicit stale warning, suppresses raw errors, and recovers', async () => {
    getStatus.mockResolvedValueOnce(snapshot).mockRejectedValueOnce(new Error('secret=must-not-leak')).mockResolvedValueOnce({ ...snapshot, ready: true });
    render(<SystemStatusSection />);
    await screen.findByText('preview-commit');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('last successful snapshot');
    expect(screen.getByText(/Stale snapshot/)).toBeInTheDocument();
    expect(screen.queryByText(/must-not-leak/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    expect(await screen.findByRole('heading', { name: 'Backend ready' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
  it('handles initial failure, missing build metadata and no registered checks', async () => {
    getStatus.mockRejectedValueOnce(new Error('private')).mockResolvedValueOnce({ ...snapshot, dependencies: {}, version: 'unknown', commit: null });
    render(<SystemStatusSection />);
    expect(await screen.findByRole('alert')).toHaveTextContent('unavailable');
    expect(screen.queryByText('Backend ready')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    expect(await screen.findByText('No dependency checks reported')).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByText('Unavailable').length).toBeGreaterThanOrEqual(2));
  });
});
