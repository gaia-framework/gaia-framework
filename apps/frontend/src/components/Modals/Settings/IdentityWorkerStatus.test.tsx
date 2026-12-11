import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { IdentityWorkerStatus } from './IdentityWorkerStatus';

describe('reflection worker reporting', () => {
  it('shows the actual last heartbeat and pending age for a stale worker', () => {
    const refresh = vi.fn();
    render(
      <IdentityWorkerStatus
        worker={{
          status: 'stale',
          lastSeenAt: '2026-12-08T12:00:00Z',
          oldestPendingAgeMs: 125_000,
        }}
        refresh={refresh}
        busy={false}
      />,
    );
    fireEvent.click(screen.getByText('Reflection worker · stale'));
    expect(screen.getByText(/Last heartbeat:/).textContent).toContain(
      new Date('2026-12-08T12:00:00Z').toLocaleString(),
    );
    expect(screen.getByText('Oldest pending work: 2 min.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh worker status' }));
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('keeps an unreported worker distinct from an unavailable heartbeat', () => {
    const props = { refresh: vi.fn(), busy: true };
    const view = render(<IdentityWorkerStatus {...props} worker={undefined} />);
    expect(screen.getByText('Reflection worker · status unknown')).toBeTruthy();
    view.rerender(
      <IdentityWorkerStatus
        {...props}
        worker={{ status: 'unavailable', lastSeenAt: null, oldestPendingAgeMs: null }}
      />,
    );
    fireEvent.click(screen.getByText('Reflection worker · unavailable'));
    expect(screen.getByText('No heartbeat reported.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Refresh worker status' })).toBeDisabled();
  });
});
