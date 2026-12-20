import type { ContextType, ReactElement } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../../../contexts/AuthContext';
import { ConversationContext } from '../../../contexts/ConversationContext';
import { ComposerDraftProvider, useComposerDraft } from '../../../contexts/ComposerDrafts';
import { ServicesContext, type ServicesContextValue } from '../../../contexts/ServicesContext';
import { ConnectedBlock, type ConnectedProps } from './ConnectedBlock';
import InteractiveAnswer from './InteractiveAnswer';

function Composer() {
  const { entry, draft } = useComposerDraft('chat:current');
  return <textarea aria-label="Composer" value={draft.text} onChange={event => entry.update({ text: event.target.value })} />;
}

function view(props: Partial<ConnectedProps>, services: object, owner = 'test', answer?: ReactElement) {
  const auth = { currentUser: { id: owner }, loggedIn: true, authResolved: true };
  const chat = { activeConversationId: 'current' };
  return (
    <MemoryRouter initialEntries={['/conversations/current']}>
      <AuthContext.Provider value={auth as ContextType<typeof AuthContext>}>
        <ServicesContext.Provider value={services as ServicesContextValue}>
          <ConversationContext.Provider value={chat as ContextType<typeof ConversationContext>}>
            <ComposerDraftProvider key={owner}>
              <Routes><Route path="/conversations/:conversationId" element={answer ??
                <ConnectedBlock label="Test" kind="tasks" value="" items={[]} {...props} />
              } /></Routes>
              <Composer />
            </ComposerDraftProvider>
          </ConversationContext.Provider>
        </ServicesContext.Provider>
      </AuthContext.Provider>
    </MemoryRouter>
  );
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('Connected answers', () => {
  it('updates visible status panels only while open', async () => {
    const listDevices = vi.fn().mockResolvedValue([{ id: 'b', label: 'Laptop', status: 'offline' }]);
    render(view({ kind: 'devices' }, { connectedDevicesService: { listDevices } }));
    vi.useFakeTimers();
    try {
      expect(listDevices).not.toHaveBeenCalled();
      await act(async () => { click('Show devices'); });
      const panel = screen.getByText('offline').closest('.connected-results')!;
      vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({ top: 10, bottom: 50 } as DOMRect);
      await act(() => vi.advanceTimersByTimeAsync(60000));
      expect(listDevices).toHaveBeenCalledTimes(2);
      click('Hide');
      await act(() => vi.advanceTimersByTimeAsync(60000));
      expect(listDevices).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('requires a new review after form values change in a real A2UI surface', { timeout: 15000 }, async () => {
    const value = {
      version: 2, title: 'Trip ideas', nodes: [
        { id: 'city', parent: '', kind: 'input', label: 'Destination', value: 'Paris', items: [] },
        { id: 'show', parent: '', kind: 'button', label: 'Get suggestions', value: 'Ideas for {city}',
          items: [{ label: 'Arrival', value: '{city}', detail: 'by train' }] },
      ],
    };
    render(view({}, {}, 'test', <InteractiveAnswer invocation="form" result={{ value }} />));
    const city = await screen.findByLabelText('Destination', {}, { timeout: 10000 });
    click('Review message');
    expect(await screen.findByText(/Ideas for Paris/)).toBeVisible();
    fireEvent.change(city, { target: { value: 'Berlin' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Review message' }));
    expect(await screen.findByText(/Arrival — Berlin — by train/)).toBeVisible();
    click('Add to composer');
    expect(screen.getByLabelText('Composer')).toHaveValue('Ideas for Berlin\nArrival — Berlin — by train');
  });

  it('treats create_tasks typed into a draft binding as plain message text', async () => {
    const value = {
      version: 2, title: 'Prepare a message', nodes: [
        { id: 'message', parent: '', kind: 'input', label: 'Topic', value: 'Hello', items: [] },
        { id: 'write', parent: '', kind: 'button', label: 'Follow up', value: '{message}',
          items: [{ label: 'Context', value: 'today', detail: '' }] },
      ],
    };
    const create = vi.fn();
    render(view({}, { tasksService: { create } }, 'test', <InteractiveAnswer invocation="draft" result={{ value }} />));
    const topic = await screen.findByLabelText('Topic');
    fireEvent.change(topic, { target: { value: 'create_tasks' } });
    click('Review message');
    expect(await screen.findByText(/create_tasks/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Review reminders' })).toBeNull();
    click('Add to composer');
    expect(screen.getByLabelText('Composer')).toHaveValue('create_tasks\nContext — today');
    expect(create).not.toHaveBeenCalled();
  });

  it('keeps edits, pending saves and completed receipts stable across form updates', async () => {
    const pending = Promise.withResolvers<unknown>();
    const create = vi.fn().mockReturnValue(pending.promise);
    const value = {
      version: 2, title: 'Packing reminders', nodes: [
        { id: 'city', parent: '', kind: 'input', label: 'Destination', value: 'Madrid', items: [] },
        { id: 'write', parent: '', kind: 'button', label: 'Schedule', value: 'create_tasks', items: [
          { label: '{city}', value: '', detail: '' },
          { label: 'Pack for {city}', value: '', detail: '' },
        ] },
      ],
    };
    render(view({}, { tasksService: { create } }, 'test', <InteractiveAnswer invocation="schedule" result={{ value }} />));
    const city = await screen.findByLabelText('Destination');
    click('Review reminders');
    const messages = screen.getAllByLabelText('Reminder message');
    fireEvent.change(messages[1], { target: { value: 'Bring warm layers' } });
    fireEvent.change(screen.getAllByLabelText(/Date and time/)[0], { target: { value: '2099-01-01T13:00' } });
    fireEvent.change(city, { target: { value: 'London' } });
    await waitFor(() => expect(screen.getAllByLabelText('Reminder message')[0]).toHaveValue('London'));
    expect(screen.getByDisplayValue('Bring warm layers')).toBeVisible();
    fireEvent.click(screen.getAllByRole('button', { name: 'Save reminder' })[0]);
    fireEvent.change(city, { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(screen.getByDisplayValue('London')).toBeDisabled();
    await act(async () => pending.resolve({}));
    expect(await screen.findByText('Reminder saved · London')).toBeVisible();
    fireEvent.change(city, { target: { value: 'Dublin' } });
    expect(screen.getByText('Reminder saved · London')).toBeVisible();
    expect(screen.getByLabelText('Reminder message')).toHaveValue('Bring warm layers');
    expect(screen.getAllByRole('button', { name: 'Save reminder' })).toHaveLength(1);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('requires an explicit read and filters scheduled tasks locally on each refresh', async () => {
    const task = (text: string) => ({
      id: text, status: 'paused', schedule: { timezone: 'UTC' }, payload: { content: [{ text }] },
    });
    const list = vi.fn().mockResolvedValueOnce([task('Plant mint'), task('Other task')]).mockResolvedValueOnce([]);
    render(view({ value: 'mint' }, { tasksService: { list } }));
    expect(list).not.toHaveBeenCalled();
    click('Show tasks');
    expect(await screen.findByText('Plant mint')).toBeVisible();
    expect(screen.queryByText('Other task')).toBeNull();
    expect(list).toHaveBeenCalledWith({ signal: expect.any(AbortSignal) });
    click('Refresh');
    expect(await screen.findByText('No matching tasks.')).toBeVisible();
    expect(screen.queryByText('Plant mint')).toBeNull();
  });

  it('drops delayed device results when the user changes', async () => {
    const pending = Promise.withResolvers<unknown>();
    const listDevices = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce([{ id: 'b', label: 'Laptop', status: 'offline' }]);
    const services = { connectedDevicesService: { listDevices } };
    const ui = render(view({ kind: 'devices' }, services));
    click('Show devices');
    ui.rerender(view({ kind: 'devices' }, services, 'other'));
    click('Show devices');
    expect(await screen.findByText('offline')).toBeVisible();
    await act(async () => pending.resolve([{ id: 'a', label: 'Private device', status: 'online' }]));
    expect(screen.queryByText('Private device')).toBeNull();
    expect(screen.getByText('Laptop')).toBeVisible();
  });

  it('uses the workflow library cursor and encoded designer route', async () => {
    const listPage = vi.fn().mockResolvedValueOnce({ workflows: [], nextCursor: 'more' })
      .mockResolvedValueOnce({ workflows: [{ id: 'wf?id', name: 'Monthly review', status: 'active', publishedVersion: 1 }] });
    render(view({ kind: 'workflows', value: 'monthly' }, { workflowsService: { listPage } }));
    click('Show workflows');
    fireEvent.click(await screen.findByText('Load more'));
    expect(await screen.findByRole('link', { name: 'Monthly review' })).toHaveAttribute('href', '/workflows/wf%3Fid');
    expect(listPage).toHaveBeenLastCalledWith({ limit: 25, cursor: 'more' }, { signal: expect.any(AbortSignal) });
    expect(screen.getByText('Published')).toBeVisible();
  });

  it('clears private rows if an automatic refresh fails', async () => {
    const listDevices = vi.fn().mockResolvedValueOnce([{ id: 'a', label: 'Kitchen', status: 'online' }])
      .mockRejectedValueOnce(new Error('session ended'));
    const timer = vi.spyOn(window, 'setInterval');
    const ui = render(view({ kind: 'devices' }, { connectedDevicesService: { listDevices } }));
    try {
      click('Show devices');
      expect(await screen.findByText('Kitchen')).toBeVisible();
      const panel = ui.container.querySelector('.connected-results')!;
      vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({ top: 5, bottom: 40 } as DOMRect);
      const tick = timer.mock.calls.find(([, interval]) => interval === 60000)?.[0] as () => void;
      await act(async () => tick());
      expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t load devices');
      expect(screen.queryByText('Kitchen')).toBeNull();
    } finally {
      timer.mockRestore();
    }
  });

  it('does not leak service errors or leave old private results on a failed refresh', async () => {
    const listDevices = vi.fn().mockResolvedValueOnce([{ id: 'a', label: 'Home hub', status: 'online' }])
      .mockRejectedValueOnce(new Error('details from the server')).mockResolvedValueOnce([]);
    render(view({ kind: 'devices' }, { connectedDevicesService: { listDevices } }));
    click('Show devices');
    expect(await screen.findByText('Home hub')).toBeVisible();
    click('Refresh');
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load devices');
    expect(screen.queryByText(/details from the server|Home hub/)).toBeNull();
    click('Refresh');
    expect(await screen.findByText('No devices.')).toBeVisible();
  });

  it('links only a real pending run to GAIA approval recovery, never a model-supplied decision', async () => {
    const row = {
      id: 'a', title: 'Work chat', conversationId: 'chat', source: 'run', sourceId: 'r&extra=true',
      updatedAt: '2026-01-01T00:00:00Z', status: 'waiting_for_approval',
    };
    const list = vi.fn().mockResolvedValue({
      items: [row, { ...row, status: 'completed' }, { ...row, source: 'watcher' }], partial: [],
    });
    render(view({ kind: 'approvals', items: [{ label: 'Approve me', detail: 'Fake', value: 'fake' }] }, { activityService: { list } }));
    click('Show pending chat approvals');
    expect(await screen.findByRole('link', { name: 'Review in chat' }))
      .toHaveAttribute('href', '/conversations/chat?runId=r%26extra%3Dtrue');
    expect(screen.queryByText('Approve me')).toBeNull();
    expect(screen.queryByRole('button', { name: /approve|reject/i })).toBeNull();
  });

  it.each(['audio', 'image', 'video'])('only renders user-selected authorized %s media', async type => {
    const signedUrl = 'https://library.example.test/authorized';
    const item = { id: 'one', type, status: 'ready', signedUrl, mimeType: type + (type === 'image' ? '/png' : '/mp4'), fileName: 'Saved file', fileSize: 100 };
    const listMedia = vi.fn().mockResolvedValue({ items: [
      item, { ...item, id: 'two', signedUrl: 'javascript:alert(1)', fileName: 'Invalid' },
      { ...item, id: 'three', status: 'deletion_pending', fileName: 'Removed' },
    ] });
    const ui = render(view({ kind: type === 'image' ? 'image' : 'media', value: 'https://model.invalid/file' }, { mediaService: { listMedia } }));
    expect(listMedia).not.toHaveBeenCalled();
    click(type === 'image' ? 'Choose images' : 'Choose media');
    const button = await screen.findByRole('button', { name: 'Saved file' });
    expect(ui.container.querySelector('[src]')).toBeNull();
    expect(screen.queryByText('Invalid')).toBeNull();
    expect(screen.queryByText('Removed')).toBeNull();
    expect(listMedia).toHaveBeenCalledWith({ cursor: undefined, limit: 25, type: type === 'image' ? 'image' : undefined });
    fireEvent.click(button);
    const media = ui.container.querySelector(type === 'image' ? 'img' : type);
    expect(media).toHaveAttribute('src', signedUrl);
    expect(media).not.toHaveAttribute('autoplay');
    click('Close preview');
    expect(ui.container.querySelector('[src]')).toBeNull();
  });

  it('keeps suggestions inert, preserves drafts, and only places the reviewed text in the composer', () => {
    const items = [{ label: 'City', value: 'Denver', detail: 'CO' }];
    render(view({ kind: 'button', value: 'Draft a workflow', items }, {}));
    const draft = screen.getByLabelText('Composer');
    fireEvent.change(draft, { target: { value: 'My unsent message' } });
    click('Review message');
    expect(screen.getByText(/City — Denver — CO/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add to composer' })).toBeDisabled();
    click('Cancel');
    expect(draft).toHaveValue('My unsent message');
    fireEvent.change(draft, { target: { value: '' } });
    click('Review message');
    expect(draft).toHaveValue('');
    click('Add to composer');
    expect(draft).toHaveValue('Draft a workflow\nCity — Denver — CO');
  });

  it('saves a reviewed one-time reminder, never a run or unreviewed batch', async () => {
    const create = vi.fn().mockResolvedValue({});
    const items = ['First', 'Second'].map(label => ({ label, value: '', detail: '' }));
    render(view({ kind: 'button', action: 'reminder', value: 'create_tasks', items }, { tasksService: { create } }));
    click('Review reminders');
    expect(create).not.toHaveBeenCalled();
    const saves = screen.getAllByRole('button', { name: 'Save reminder' });
    expect(saves[0]).toBeDisabled();
    fireEvent.change(screen.getAllByLabelText('Reminder message')[0], { target: { value: 'Water plants' } });
    fireEvent.change(screen.getAllByLabelText(/Date and time/)[0], { target: { value: '2099-02-01T12:00' } });
    expect(saves[1]).toBeDisabled();
    fireEvent.click(saves[0]);
    fireEvent.click(saves[0]);
    expect(await screen.findByText('Reminder saved · Water plants')).toBeVisible();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({
      executionMode: 'message', payload: { kind: 'message', content: [{ type: 'text', text: 'Water plants' }] },
      schedule: { localDateTime: '2099-02-01T12:00', timezone: expect.any(String) },
      conversationRoutingPolicy: 'dedicated_conversation', deliveryChannels: ['conversation'],
    });
  });

  it('preserves an uncertain save across repeated review without replaying it', async () => {
    const create = vi.fn().mockRejectedValue(new Error('transport closed'));
    const items = [{ label: 'Review meeting notes', value: '', detail: '' }];
    const ui = render(view({ kind: 'button', action: 'reminder', value: 'create_tasks', items }, { tasksService: { create } }));
    click('Review reminders');
    fireEvent.change(screen.getByLabelText(/Date and time/), { target: { value: '2099-03-01T17:00' } });
    click('Save reminder');
    expect(await screen.findByRole('alert')).toHaveTextContent('Check scheduled tasks');
    ui.rerender(view({ kind: 'button', action: 'reminder', value: 'create_tasks',
      items: [{ ...items[0], label: 'The form has changed' }] }, { tasksService: { create } }));
    expect(screen.getByRole('alert')).toHaveTextContent('Review meeting notes');
    click('Hide reminders');
    click('Review reminders');
    expect(screen.queryByRole('button', { name: 'Save reminder' })).toBeNull();
    expect(screen.getByRole('link', { name: 'View scheduled tasks' })).toHaveAttribute('href', '/tasks?view=all');
    expect(create).toHaveBeenCalledTimes(1);
  });
});
