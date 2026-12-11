import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { IdentityJournalRecord } from '@gaia-framework/browser-sdk';
import { describe, expect, it, vi } from 'vitest';
import { ServicesContext, type ServicesContextValue } from '../../../contexts/ServicesContext';
import IdentitySettings from './IdentitySettings';
import { initialFilters, journalFilter } from './IdentityJournalFilters';

const lesson: IdentityJournalRecord = {
  id: 'entry',
  kind: 'lesson',
  content: 'Leave time between spoken instructions.',
  projectId: 'project',
  messageId: 'message',
  conversationId: 'chat',
  evidence: 'That pause helped.',
  occurredAt: '2026-12-02T10:00:00Z',
  recordedAt: '2026-12-02T11:00:00Z',
  revision: 3,
  pinned: false,
  retired: false,
  author: 'identity',
};

function openIdentity(assistantId?: string, initialProjectId?: string) {
  const api = {
    settings: vi.fn(async () => ({ mode: 'learn', revision: 1, available: true, learningAvailable: true })),
    profile: vi.fn(async () => ({ entries: [lesson] })),
    journal: vi.fn(async () => ({ entries: [lesson] })),
    changes: vi.fn(async () => ({
      entries: [
        {
          ...lesson,
          retired: true,
          previousContent: 'Previously favored a quicker pace.',
          causeEntryId: 'cause',
        },
      ],
    })),
    detail: vi.fn(async () => ({
      entry: lesson,
      related: [
        { relation: 'support', entry: { ...lesson, id: 'cause', content: 'Supporting observation' } },
      ],
      actions: [{ functionName: 'calibrate', status: 'completed' }],
    })),
    revisions: vi.fn(async () => ({ entries: [lesson] })),
    share: vi.fn(async () => lesson),
    impact: vi.fn(async () => ({
      entries: 1,
      derivedEntries: 2,
      sharedLessons: 3,
      affectedTendencies: [{ id: lesson.id, content: lesson.content }],
    })),
    forget: vi.fn(async () => undefined),
    reset: vi.fn(async () => undefined),
    reflect: vi.fn(async () => ({ queued: 0 })),
  };
  const identity = vi.fn(() => api);
  const services = {
    memoryService: { identity },
    assistantService: { getAssistant: async () => ({ name: 'Atlas' }) },
    projectsService: { list: async () => [{ id: 'project', name: 'Observatory' }] },
  };
  render(
    <ServicesContext.Provider value={services as unknown as ServicesContextValue}>
      <IdentitySettings assistantId={assistantId} initialProjectId={initialProjectId} />
    </ServicesContext.Provider>,
  );
  return { api, identity };
}

describe('adaptive identity', () => {
  it('filters the owner journal by experience day, author and status, and shows profile changes', async () => {
    const { api, identity } = openIdentity();
    await screen.findByRole('heading', { name: 'Current tendencies' });
    expect(identity).toHaveBeenCalledWith(undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Reflect now · Personal' }));
    await screen.findByText('No pending experiences in this destination.');
    expect(api.reflect).toHaveBeenCalledWith(null);
    fireEvent.click(screen.getByRole('tab', { name: 'Journal' }));
    fireEvent.click(screen.getByLabelText('Destination'));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Observatory' }));
    fireEvent.click(screen.getByText('Journal filters'));
    fireEvent.click(screen.getByLabelText('Author'));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Owner' }));
    fireEvent.click(screen.getByLabelText('Status'));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Active' }));
    fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('Through date'), { target: { value: '2026-12-03' } });
    await waitFor(() =>
      expect(api.journal).toHaveBeenCalledWith(
        journalFilter(
          { ...initialFilters, from: '2026-12-01', through: '2026-12-03', author: 'owner', status: 'active' },
          'project',
        ),
      ),
    );
    expect(screen.queryByRole('button', { name: 'Share with GAIA' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Changes' }));
    await screen.findByText(/Withdrew tendency/);
    expect(api.changes).toHaveBeenCalledWith('project', undefined, expect.anything());
    await screen.findByText(/Previously favored a quicker pace/);
    fireEvent.click(screen.getByRole('button', { name: 'View supporting entry' }));
    await screen.findByRole('dialog');
    expect(api.detail).toHaveBeenCalledWith('cause');
  });

  it('opens on the chat project and previews dependencies before forgetting or resetting', async () => {
    const { api } = openIdentity('atlas', 'project');
    fireEvent.click(await screen.findByRole('button', { name: 'Reflect now · Observatory' }));
    await waitFor(() => expect(api.reflect).toHaveBeenCalledWith('project'));
    fireEvent.click(screen.getByRole('tab', { name: 'Journal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Forget' }));
    const modal = await screen.findByRole('dialog');
    await within(modal).findByText('Dependent entries affected');
    expect(within(modal).getByText('2')).toBeTruthy();
    expect(api.impact).toHaveBeenCalledWith('entry', expect.anything());
    expect(within(modal).getByRole('listitem').textContent).toBe(lesson.content);
    expect(api.forget).not.toHaveBeenCalled();
    fireEvent.click(within(modal).getByRole('button', { name: 'Forget entry' }));
    await waitFor(() => expect(api.forget).toHaveBeenCalledWith('entry', 3));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Reset journal' }));
    const reset = await screen.findByRole('dialog');
    await within(reset).findByText('Shared lessons affected');
    expect(api.impact).toHaveBeenCalledWith(undefined, expect.anything());
    fireEvent.click(within(reset).getByRole('button', { name: 'Cancel' }));
    expect(api.reset).not.toHaveBeenCalled();
  });

  it('shows source evidence and action receipts, and requires confirmation to share a named lesson', async () => {
    const { api, identity } = openIdentity('atlas');
    await screen.findByRole('tab', { name: 'Journal' });
    expect(identity).toHaveBeenCalledWith('atlas');
    fireEvent.click(screen.getByRole('tab', { name: 'Journal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Evidence and changes' }));
    const detail = await screen.findByRole('dialog');
    expect(within(detail).getByText('calibrate · completed')).toBeTruthy();
    fireEvent.click(within(detail).getByRole('button', { name: 'Supporting observation' }));
    await within(detail).findByRole('button', { name: 'Back to previous entry' });
    expect(api.detail).toHaveBeenCalledWith('cause');
    fireEvent.click(within(detail).getByRole('button', { name: 'Back to previous entry' }));
    expect(
      within(detail)
        .getByRole('link', { name: /Open source message/ })
        .getAttribute('href'),
    ).toBe('/conversations/chat?messageId=message');
    fireEvent.click(within(detail).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Share with GAIA' }));
    const share = await screen.findByRole('dialog');
    expect(within(share).getByText(lesson.content)).toBeTruthy();
    expect(within(share).getByText('Observatory')).toBeTruthy();
    expect(api.share).not.toHaveBeenCalled();
    fireEvent.click(within(share).getByRole('button', { name: 'Share lesson' }));
    await screen.findByText('Lesson shared with GAIA in its original destination.');
    expect(api.share).toHaveBeenCalledWith('entry', 3);
  });
});
