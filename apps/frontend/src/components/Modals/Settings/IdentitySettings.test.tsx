import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
        { relation: 'supports', entry: { ...lesson, id: 'cause', content: 'Supporting observation' } },
      ],
      actions: [{ functionName: 'calibrate', status: 'completed' }],
    })),
    revisions: vi.fn(async () => ({
      entries: [lesson, { ...lesson, revision: 2, author: 'owner', content: 'Earlier wording.' }],
    })),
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
    fireEvent.click(screen.getByRole('tab', { name: 'Changes' }));
    await screen.findByText(/Withdrew tendency/);
    expect(api.changes).toHaveBeenCalledWith('project', undefined, expect.anything());
    await screen.findByText(/Previously favored a quicker pace/);
    fireEvent.click(screen.getByRole('button', { name: 'View supporting entry' }));
    await screen.findByRole('dialog');
    expect(api.detail).toHaveBeenCalledWith('cause');
  });

  it('clears a search without changing the other filters and groups entry management separately', async () => {
    const { api } = openIdentity(undefined, 'project');
    fireEvent.click(await screen.findByRole('tab', { name: 'Journal' }));
    const input = screen.getByRole('searchbox', { name: 'Search identity journal' });
    fireEvent.change(input, { target: { value: 'rehearsal' } });
    await waitFor(() =>
      expect(api.journal).toHaveBeenCalledWith(
        expect.objectContaining({ query: 'rehearsal', projectId: 'project' }),
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Clear journal search' }));
    expect(document.activeElement).toBe(input);
    await waitFor(() =>
      expect(api.journal).toHaveBeenCalledWith(
        expect.objectContaining({ query: undefined, projectId: 'project' }),
      ),
    );
    expect(screen.queryByRole('button', { name: 'Forget' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Manage entry' }));
    const menu = await screen.findByRole('menu', { name: 'Manage entry' });
    expect(within(menu).getByRole('menuitem', { name: 'Pin' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: 'Retire' })).toBeTruthy();
    expect(within(menu).queryByRole('menuitem', { name: 'Share with GAIA' })).toBeNull();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Correct' }));
    expect(await screen.findByRole('textbox', { name: 'Corrected wording' })).toBeTruthy();
  });

  it('hides the previous journal when a different destination fails to load', async () => {
    const { api } = openIdentity();
    fireEvent.click(await screen.findByRole('tab', { name: 'Journal' }));
    expect(await screen.findByText(lesson.content)).toBeTruthy();
    api.profile.mockRejectedValueOnce(new Error('Destination unavailable'));
    fireEvent.click(screen.getByLabelText('Destination'));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Observatory' }));
    expect(screen.queryByText(lesson.content)).toBeNull();
    expect(await screen.findByText('Could not load the identity journal.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Evidence and changes' })).toBeNull();
  });

  it('opens on the chat project and previews dependencies before forgetting or resetting', async () => {
    const { api } = openIdentity('atlas', 'project');
    fireEvent.click(await screen.findByRole('button', { name: 'Reflect now · Observatory' }));
    await waitFor(() => expect(api.reflect).toHaveBeenCalledWith('project'));
    fireEvent.click(screen.getByRole('tab', { name: 'Journal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Manage entry' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Forget' }));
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
    const receipts = within(detail).getByRole('region', { name: 'Action receipts' });
    const receipt = within(receipts).getByRole('listitem');
    expect(within(receipt).getByText('Calibrate')).toBeTruthy();
    expect(within(receipt).getByText('Completed')).toBeTruthy();
    const history = within(detail).getByRole('region', { name: 'Revisions' });
    expect(within(history).getByText('Revision 3')).toBeTruthy();
    expect(within(history).getByText('Current')).toBeTruthy();
    expect(within(history).getAllByRole('listitem')).toHaveLength(2);
    expect(within(history).getByText('Earlier wording.')).toBeTruthy();
    expect(within(history).getByText('Wording changed')).toBeTruthy();
    expect(within(history).getByText(/Edited by you/)).toBeTruthy();
    expect(within(history).getAllByText('Source excerpt')).toHaveLength(2);
    fireEvent.click(
      within(detail).getByRole('button', { name: /Supporting evidence.*Supporting observation/ }),
    );
    await within(detail).findByRole('button', { name: 'Back to previous entry' });
    expect(api.detail).toHaveBeenCalledWith('cause');
    fireEvent.click(within(detail).getByRole('button', { name: 'Back to previous entry' }));
    expect(
      within(detail)
        .getAllByRole('link', { name: /Open source message/ })[0]
        .getAttribute('href'),
    ).toBe('/conversations/chat?messageId=message');
    fireEvent.click(within(detail).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Manage entry' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Share with GAIA' }));
    const share = await screen.findByRole('dialog');
    expect(within(share).getByText(lesson.content)).toBeTruthy();
    expect(within(share).getByText('Observatory')).toBeTruthy();
    expect(api.share).not.toHaveBeenCalled();
    fireEvent.click(within(share).getByRole('button', { name: 'Share lesson' }));
    await screen.findByText('Lesson shared with GAIA in its original destination.');
    expect(api.share).toHaveBeenCalledWith('entry', 3);
  });
  it('keeps the evidence dialog closed if a related entry finishes loading after dismissal', async () => {
    const { api } = openIdentity();
    fireEvent.click(await screen.findByRole('tab', { name: 'Journal' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Evidence and changes' }));
    const dialog = await screen.findByRole('dialog');
    const result = await api.detail();
    let finish!: (value: typeof result) => void;
    api.detail.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: /Supporting observation/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await act(async () => {
      finish(result);
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
