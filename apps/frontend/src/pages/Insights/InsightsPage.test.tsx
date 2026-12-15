import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InsightCategories } from '@gaia-framework/browser-sdk';
import InsightsPage from './InsightsPage';

const client = vi.hoisted(() => ({
  status: vi.fn(),
  quiet: vi.fn(),
  catchUp: vi.fn(),
  acknowledge: vi.fn(),
  preferences: vi.fn(),
  sources: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  briefing: vi.fn(),
  preview: vi.fn(),
  confirm: vi.fn(),
  update: vi.fn(),
  feedback: vi.fn(),
  addChat: vi.fn(),
  openChat: vi.fn(),
  getChat: vi.fn(),
  draft: vi.fn(),
  refresh: vi.fn(),
  diagnostics: vi.fn(),
  previewHistory: vi.fn(),
  importHistory: vi.fn(),
}));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ currentUser: { id: 'owner' } }) }));
vi.mock('../../hooks/useServices', () => ({
  useServices: () => ({
    insightsService: client,
    conversationService: { getConversationById: client.getChat },
  }),
}));
vi.mock('../../hooks/useConversation', () => ({
  useConversation: () => ({ addConversation: client.addChat, setActiveConversation: client.openChat }),
}));
vi.mock('../../hooks/useAssistant', () => ({
  useAssistant: () => ({ assistants: [{ id: 'guide', name: 'Guide', model: 'assistant-model' }] }),
}));
vi.mock('../../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [{ id: 'park', name: 'Park' }] }),
}));
vi.mock('../../hooks/useModels', () => ({ default: () => ({ selectedModel: 'selected-model' }) }));
vi.mock('../../contexts/ComposerDrafts', () => ({
  useSharedComposerDrafts: () => ({ active: true, forKey: client.draft }),
}));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
const time = '2026-12-13T17:50:00.000Z';
const item = {
  id: 'owned',
  revision: 3,
  title: 'Presentation',
  kind: 'commitment',
  summary: 'I will prepare tomorrow.',
  state: 'active',
  createdAt: time,
  verifiedAt: time,
  expiresAt: time,
  actions: ['draft'],
  evidence: [
    {
      label: 'Owner statement',
      excerpt: 'My <b>source</b>',
      observedAt: time,
      source: 'memory',
      url: 'javascript:alert()',
      conversationId: 'private',
      messageId: 'quote',
    },
  ],
};
const preferences = {
  revision: 3,
  enabled: true,
  sources: ['memory'],
  categories: InsightCategories,
  level: 'balanced',
  timeZone: 'UTC',
  quietStart: '22:00',
  quietEnd: '08:00',
  dailyLimit: 2,
  toast: false,
  push: false,
  voice: false,
  investigate: false,
  personalize: false,
  model: false,
  paused: false,
  briefingTime: null,
};
function open(url = '/insights') {
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/insights/:id?" element={<InsightsPage />} />
      </Routes>
    </MemoryRouter>,
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  client.status.mockResolvedValue({ running: true, available: true, actionsEnabled: true });
  client.preferences.mockResolvedValue(preferences);
  client.sources.mockResolvedValue({ sources: [{ id: 'memory', kind: 'memory', label: 'Saved memory' }] });
  client.list.mockResolvedValue({ items: [item] });
  client.get.mockResolvedValue(item);
});

function seedHistory() {
  const entries = ['Maps', 'Catalog'].map((title, i) => ({
    id: 'entry' + i,
    title,
    summary: 'Review ' + title,
    observedAt: time,
    source: 'memory',
  }));
  client.list.mockResolvedValue({ items: [] });
  client.preferences.mockResolvedValue({
    ...preferences,
    sources: ['memory', 'project:park', 'assistant:guide'],
  });
  client.sources.mockResolvedValue({
    sources: [
      { id: 'project:park', kind: 'project', label: 'Park' },
      { id: 'assistant:guide', kind: 'assistant', label: 'Guide' },
    ],
  });
  client.previewHistory.mockResolvedValue({
    previewId: 'once',
    items: entries,
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
  });
  client.importHistory.mockResolvedValue({ imported: 1 });
}

describe('Proactive insights', () => {
  it('recovers from a withdrawn cursor without changing the destination or history view', async () => {
    seedHistory();
    client.list.mockRejectedValueOnce(new Error('stale'));
    open('/insights?view=history&projectId=park&after=gone');
    fireEvent.click(await screen.findByText('First page'));
    await screen.findByText('No past items');
    expect(client.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ after: undefined, projectId: 'park', history: true }),
      expect.anything(),
    );
  });

  it('locks pending edits and restores the draft after a failed save', async () => {
    let fail!: () => void;
    client.update.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = () => reject(new Error('offline'));
        }),
    );
    open('/insights?view=settings');
    const push = await screen.findByLabelText(/Push notifications/);
    fireEvent.click(push);
    fireEvent.click(screen.getByText('Save settings'));
    expect(push.closest('form')).toHaveAttribute('inert');
    fail();
    const alert = await screen.findByText(/Unable to save/);
    await waitFor(() => expect(alert).toHaveFocus());
    expect(push.closest('form')).not.toHaveAttribute('inert');
    expect(push).toBeChecked();
  });

  it('keeps the current draft until the owner confirms a view change', async () => {
    open('/insights?view=settings');
    const push = await screen.findByLabelText(/Push notifications/);
    fireEvent.click(push);
    const inbox = screen.getByRole('button', { name: 'Inbox' });
    fireEvent.click(inbox);
    fireEvent.click(await screen.findByText('Keep editing'));
    expect(push).toBeChecked();
    fireEvent.click(inbox);
    fireEvent.click(await screen.findByText('Discard changes'));
    await screen.findByRole('article');
    expect(client.update).not.toHaveBeenCalled();
  });

  it('offers the same timed reminders and consented ratings in catch-up as in the inbox', async () => {
    client.status.mockResolvedValue({ available: true, reviewEnabled: true, timedReminders: true });
    client.preferences.mockResolvedValue({
      ...preferences,
      personalize: true,
      reliability: { learnOutcomes: true },
    });
    const due = new Date(Date.now() + 86400000).toISOString();
    client.catchUp.mockResolvedValue({
      items: [
        {
          ...item,
          confirmedDueAt: due,
          actions: ['create_reminder'],
          delivery: { stage: 'verified', events: [], attempts: 0 },
        },
      ],
      checkpoint: 'first',
    });
    const parameters = JSON.stringify({ commitmentMemoryId: 'entry', schedule: { dueAt: due } }, null, 2);
    client.preview.mockResolvedValue({
      id: 'preview',
      description: 'Scheduled reminder\n\n' + parameters,
      expiresAt: due,
    });
    open('/insights?view=catch-up');
    await screen.findByLabelText(/Your feedback/);
    fireEvent.click(screen.getByText('More ways GAIA can help'));
    const create = screen.getByText('Create reminder');
    create.focus();
    fireEvent.click(create);
    expect(screen.getByLabelText('Reminder time')).toHaveFocus();
    expect(screen.getByRole('option', { name: 'In one hour' })).toHaveValue('in_1h');
    expect(client.preview).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Reminder time'), { target: { value: 'before_15m' } });
    fireEvent.click(screen.getByText('Preview reminder'));
    await screen.findByText('Scheduled reminder');
    expect(screen.getByText('Review before continuing')).toHaveFocus();
    const details = screen.getByText('Exact parameters for approval');
    expect(details.closest('details')).not.toHaveAttribute('open');
    fireEvent.click(details);
    expect(details.closest('details')?.querySelector('pre')?.textContent).toEqual(parameters);
    fireEvent.click(screen.getByText('Cancel'));
    await waitFor(() => expect(create).toHaveFocus());
    expect(client.preview).toHaveBeenCalledWith(item.id, {
      revision: item.revision,
      action: 'create_reminder',
      reminderTiming: 'before_15m',
    });
    expect(client.confirm).not.toHaveBeenCalled();
    expect(client.acknowledge).not.toHaveBeenCalled();
  });

  it('keeps unsaved changes while navigating and only shows supported sections', async () => {
    open('/insights?view=settings');
    const navigation = await screen.findByRole('navigation', { name: 'Settings sections' });
    const toggle = screen.getByLabelText(/Adapt to my feedback/);
    fireEvent.click(toggle);
    const topics = screen.getByRole('group', { name: 'What to look for' });
    topics.scrollIntoView = vi.fn();
    fireEvent.click(within(navigation).getByRole('button', { name: 'Topics' }));
    expect(topics).toHaveFocus();
    expect(toggle).toBeChecked();
    expect(within(navigation).queryByRole('button', { name: 'Priorities' })).toBeNull();
    expect(client.update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Discard'));
    expect(toggle).not.toBeChecked();
  });

  it('labels the confirmed deadline and orders the delivery log by time without changing the record', async () => {
    const due = '2026-12-14T10:30:00.000Z';
    const events = [
      { stage: 'verified', detail: 'Evidence rechecked', at: '2026-12-13T18:20:00Z' },
      { stage: 'protected', detail: 'Protected', at: time },
    ];
    client.list.mockResolvedValue({
      items: [
        {
          ...item,
          confirmedDueAt: due,
          delivery: { stage: 'protected', events, attempts: 0, protected: true },
        },
      ],
    });
    open();
    const card = await screen.findByRole('article');
    expect(within(card).getByText(/^Due /)).toHaveAttribute('datetime', due);
    fireEvent.click(within(card).getByText(/Delivery/));
    const list = within(card).getByRole('list', { name: 'Delivery history' });
    expect(list.firstElementChild).toHaveTextContent('Protected');
    expect(events[0].stage).toBe('verified');
  });

  it('uses only the reviewed text and keeps scoped discussions unsent until the user sends', async () => {
    const source = { ...item, projectId: 'park', assistantId: 'guide' };
    client.list.mockResolvedValue({ items: [source] });
    client.get.mockResolvedValue(source);
    client.addChat.mockResolvedValue('new-id');
    client.getChat.mockResolvedValue({ ...source, id: 'new-id', userId: 'owner', fresh: false });
    const update = vi.fn();
    client.draft.mockReturnValue({ get: () => ({ files: [], images: [], text: '' }), update });
    open();
    fireEvent.click(await screen.findByText('Discuss with GAIA'));
    const editor = screen.getByLabelText('Message draft');
    expect(editor).toHaveFocus();
    expect((editor as HTMLTextAreaElement).value).toContain(item.summary);
    expect((editor as HTMLTextAreaElement).value).not.toContain('My <b>source');
    fireEvent.click(screen.getByText('Cancel'));
    expect(client.addChat).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Discuss with GAIA'));
    fireEvent.change(screen.getByLabelText('Message draft'), { target: { value: 'My question' } });
    fireEvent.click(screen.getByText('Open new chat'));
    await waitFor(() => expect(client.openChat).toHaveBeenCalledWith('new-id'));
    expect(client.addChat).toHaveBeenCalledWith('Insight discussion', 'assistant-model', undefined, 'guide', {
      projectId: 'park',
      fresh: false,
      activate: false,
    });
    expect(client.draft).toHaveBeenCalledWith('chat:new-id');
    expect(update).toHaveBeenCalledWith({ text: 'My question' });
  });

  it('does not create a chat if the reviewed entry has changed', async () => {
    client.get.mockResolvedValue({ ...item, revision: 4 });
    open();
    fireEvent.click(await screen.findByText('Discuss with GAIA'));
    fireEvent.click(screen.getByText('Open new chat'));
    await screen.findByRole('alert');
    expect(client.addChat).not.toHaveBeenCalled();
  });

  it('withholds the draft when access changes during chat creation', async () => {
    client.get.mockResolvedValueOnce(item).mockRejectedValueOnce(new Error('Withdrawn'));
    client.addChat.mockResolvedValue('chat');
    client.getChat.mockResolvedValue({ id: 'chat', fresh: false, userId: 'owner' });
    open();
    fireEvent.click(await screen.findByText('Discuss with GAIA'));
    fireEvent.click(screen.getByText('Open new chat'));
    await screen.findByRole('alert');
    expect(client.draft).not.toHaveBeenCalled();
    expect(client.openChat).not.toHaveBeenCalled();
  });

  it.each([{ fresh: true }, { projectId: 'another' }, { assistantId: 'another' }, { userId: 'another' }])(
    'does not copy the draft into a mismatched chat %j',
    async (mismatch) => {
      client.addChat.mockResolvedValue('chat');
      client.getChat.mockResolvedValue({ id: 'chat', fresh: false, userId: 'owner', ...mismatch });
      open();
      fireEvent.click(await screen.findByText('Discuss with GAIA'));
      fireEvent.click(screen.getByText('Open new chat'));
      await screen.findByRole('alert');
      expect(client.draft).not.toHaveBeenCalled();
      expect(client.openChat).not.toHaveBeenCalled();
    },
  );

  it('makes inbox-only reversible and does not erase insights on an accidental toggle', async () => {
    client.preferences.mockResolvedValue({ ...preferences, voice: true, toast: true, push: true });
    open('/insights?view=settings');
    fireEvent.click(await screen.findByText('Use inbox only'));
    expect(screen.getByLabelText(/In-app alerts/)).not.toBeChecked();
    expect(screen.getByLabelText(/Voice offers/)).not.toBeChecked();
    fireEvent.click(screen.getByText('Discard'));
    expect(screen.getByLabelText(/Push notifications/)).toBeChecked();
    fireEvent.click(screen.getByLabelText(/Look for useful updates/));
    expect(screen.getByText('Turn off and clear')).toBeEnabled();
    fireEvent.click(screen.getByText('Cancel'));
    expect(client.update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Use inbox only'));
    fireEvent.click(screen.getByText('Save settings'));
    expect(client.update).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: true,
        sources: ['memory'],
        toast: false,
        push: false,
        voice: false,
      }),
    );
  });

  it('clamps edits to the server maximum and lets the owner select zero without granting access', async () => {
    client.status.mockResolvedValue({ available: true, running: true, modelRequestCeiling: 7 });
    open('/insights?view=settings');
    const cap = await screen.findByLabelText('Daily model requests');
    expect(cap).toHaveValue(7);
    fireEvent.change(cap, { target: { value: '11' } });
    expect(cap).toHaveValue(7);
    fireEvent.click(screen.getByText('Save settings'));
    expect(client.update).toHaveBeenCalledWith(expect.objectContaining({ dailyModelLimit: 7 }));
    await waitFor(() => expect(screen.getByText('Save settings')).toBeEnabled());
    fireEvent.change(cap, { target: { value: '0' } });
    fireEvent.click(screen.getByText('Save settings'));
    expect(client.update).toHaveBeenCalledWith(expect.objectContaining({ dailyModelLimit: 0, model: false }));
  });
  it('reviews only on request and imports only checked commitments for this exact scope', async () => {
    seedHistory();
    open('/insights?view=history&projectId=park&assistantId=guide');
    const review = await screen.findByRole('button', { name: 'Review past commitments' });
    expect(client.previewHistory).not.toHaveBeenCalled();
    fireEvent.click(review);
    const maps = await screen.findByRole('checkbox', { name: /Maps/ });
    expect(client.previewHistory).toHaveBeenCalledWith(
      { revision: 3, projectId: 'park', assistantId: 'guide' },
      expect.anything(),
    );
    expect(screen.getByText('Add to inbox (0)')).toBeDisabled();
    fireEvent.click(maps);
    fireEvent.click(screen.getByText('Cancel'));
    expect(client.importHistory).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Review past commitments'));
    fireEvent.click(await screen.findByRole('checkbox', { name: /Catalog/ }));
    fireEvent.click(screen.getByText('Add to inbox (1)'));
    const inbox = await screen.findByRole('link', { name: 'Open inbox' });
    expect(inbox).toHaveAttribute('href', '/insights?view=inbox&projectId=park&assistantId=guide');
    expect(client.importHistory).toHaveBeenCalledTimes(1);
    expect(client.importHistory).toHaveBeenCalledWith(
      { revision: 3, projectId: 'park', assistantId: 'guide', previewId: 'once', ids: ['entry1'] },
      expect.anything(),
    );
    expect(screen.queryByText('Review Catalog')).toBeNull();
  });

  it('discards private preview state on a scope change', async () => {
    seedHistory();
    open('/insights?view=history&projectId=park');
    fireEvent.click(await screen.findByText('Review past commitments'));
    fireEvent.click(await screen.findByRole('checkbox', { name: /Maps/ }));
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: '' } });
    await screen.findByText('Review past commitments');
    expect(screen.queryByText('Review Maps')).toBeNull();
    expect(client.importHistory).not.toHaveBeenCalled();
  });

  it('requires a fresh review after a stale or rejected import', async () => {
    seedHistory();
    client.importHistory.mockRejectedValue(new Error('stale'));
    open('/insights?view=history');
    fireEvent.click(await screen.findByText('Review past commitments'));
    fireEvent.click(await screen.findByRole('checkbox', { name: /Maps/ }));
    fireEvent.click(screen.getByText('Add to inbox (1)'));
    await screen.findByText(/Could not confirm/);
    expect(screen.queryByText('Review Maps')).toBeNull();
    expect(client.importHistory).toHaveBeenCalledTimes(1);
  });

  it('shows diagnostics on demand, never submits the settings form, and supports an older server', async () => {
    client.diagnostics.mockRejectedValueOnce(new Error('404')).mockResolvedValue({
      lastSweepAt: time,
      pending: 2,
      staleLease: true,
      modelRequests: 4,
      interruptions: 1,
      sources: [{ source: 'memory', status: 'rate_limited', checkedAt: time, retryAt: time }],
    });
    open('/insights?view=settings');
    const button = await screen.findByText('Check activity');
    expect(client.diagnostics).not.toHaveBeenCalled();
    fireEvent.click(button);
    await screen.findByText(/Activity is unavailable/);
    fireEvent.click(button);
    await screen.findByText('rate limited');
    expect(screen.getByText(/check has stalled/)).toBeDefined();
    expect(client.update).not.toHaveBeenCalled();
  });

  it('requires separate consent and clears date questions when their source is removed', async () => {
    client.preferences.mockResolvedValue({ ...preferences, categories: ['commitment'], clarifyDates: false });
    client.sources.mockResolvedValue({ sources: [{ id: 'learned', label: 'Learned memory' }] });
    open('/insights?view=settings');
    const questions = await screen.findByLabelText(/Ask about missing dates/);
    expect(questions).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Learned memory'));
    expect(questions).not.toBeChecked();
    fireEvent.click(questions);
    client.preferences.mockResolvedValue({
      ...preferences,
      revision: 4,
      categories: ['commitment'],
      sources: ['memory', 'learned'],
      clarifyDates: true,
    });
    fireEvent.click(screen.getByText('Save settings'));
    await waitFor(() =>
      expect(client.update).toHaveBeenCalledWith(expect.objectContaining({ clarifyDates: true })),
    );
    await waitFor(() => expect(questions).not.toBeInTheDocument());
    fireEvent.click(screen.getByLabelText('Learned memory'));
    expect(screen.getByLabelText(/Ask about missing dates/)).not.toBeChecked();
    fireEvent.click(screen.getByText('Save settings'));
    await waitFor(() =>
      expect(client.update).toHaveBeenCalledWith(expect.objectContaining({ clarifyDates: false })),
    );
  });

  it('requires recall, investigations and separate consent for semantic search', async () => {
    client.preferences.mockResolvedValue({ ...preferences, semantic: false });
    client.sources.mockResolvedValue({ sources: [{ id: 'recall', label: 'Conversation recall' }] });
    open('/insights?view=settings');
    fireEvent.click(await screen.findByLabelText(/Allow investigation previews/));
    expect(screen.queryByLabelText(/Ask about missing dates/)).toBeNull();
    expect(screen.queryByLabelText(/Use semantic search/)).toBeNull();
    fireEvent.click(screen.getByLabelText('Conversation recall'));
    const semantic = screen.getByLabelText(/Use semantic search/);
    expect(semantic).not.toBeChecked();
    expect(screen.getByText(/first 180 characters/)).toBeDefined();
    fireEvent.click(semantic);
    fireEvent.click(screen.getByText('Save settings'));
    await waitFor(() =>
      expect(client.update).toHaveBeenCalledWith(
        expect.objectContaining({ semantic: true, investigate: true, model: false }),
      ),
    );
    fireEvent.click(screen.getByLabelText('Conversation recall'));
    expect(screen.queryByLabelText(/Use semantic search/)).toBeNull();
    fireEvent.click(screen.getByText('Save settings'));
    await waitFor(() =>
      expect(client.update).toHaveBeenCalledWith(expect.objectContaining({ semantic: false })),
    );
  });

  it.each(['{broken', '{"unknown":true}'])(
    'keeps unrecognized preview content visible for %s',
    async (suffix) => {
      const description = 'Review in chat\n\n' + suffix;
      client.preview.mockResolvedValue({ id: 'p', expiresAt: time, description });
      open();
      fireEvent.click(await screen.findByText('Prepare a draft'));
      await screen.findByText('Review before continuing');
      expect(screen.getByText(/Review in chat/).textContent).toBe(description);
      expect(screen.queryByText('Exact parameters for approval')).toBeNull();
    },
  );

  it('opens linked approvals in the chat supplied by the action receipt', async () => {
    client.list.mockResolvedValue({
      items: [{ ...item, actions: ['create_watcher', 'create_reminder', 'create_workflow_draft'] }],
    });
    client.preview.mockResolvedValue({ id: 'p', expiresAt: time, description: 'Review in chat' });
    client.confirm.mockResolvedValue({
      summary: 'Approval pending',
      conversationId: 'private',
      runId: 'run',
    });
    open();
    fireEvent.click(await screen.findByText('Create watcher'));
    fireEvent.click(await screen.findByText('Confirm'));
    expect(await screen.findByRole('link', { name: 'Open chat' })).toHaveAttribute(
      'href',
      '/conversations/private',
    );
    expect(client.preview).toHaveBeenCalledWith('owned', { revision: 3, action: 'create_watcher' });
  });
  it('keeps action previews separate from confirmation and binds the current revision', async () => {
    client.preview.mockResolvedValue({ id: 'preview', expiresAt: time, description: 'Only prepare' });
    client.confirm.mockResolvedValue({ status: 'completed', summary: 'Draft prepared' });
    open();
    fireEvent.click(await screen.findByText('Prepare a draft'));
    await screen.findByText('Only prepare');
    expect(client.confirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Confirm'));
    await screen.findByText('Draft prepared');
    expect(client.confirm).toHaveBeenCalledWith('owned', { revision: 3, previewId: 'preview' });
  });
  it('reads deep links directly and renders untrusted source text without active links', async () => {
    open('/insights/owned');
    const card = await screen.findByRole('article');
    expect(client.list).not.toHaveBeenCalled();
    fireEvent.click(within(card).getByText(/Evidence/));
    expect(within(card).getByText('My <b>source</b>')).toBeDefined();
    const links = within(card).getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toEqual('/conversations/private?messageId=quote');
  });
  it('uses the exact destination for briefings', async () => {
    seedHistory();
    client.briefing.mockResolvedValue({ items: [] });
    open('/insights?view=briefing&projectId=park&assistantId=guide');
    await screen.findByText('No new updates');
    expect(client.briefing).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'park', assistantId: 'guide' }),
      expect.anything(),
    );
  });
  it('requires deliberate opt-in before transmitting a changed channel', async () => {
    open('/insights?view=settings');
    fireEvent.click(await screen.findByLabelText(/Voice offers/));
    expect(screen.queryByLabelText('Daily model requests')).toBeNull();
    expect(client.update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Save settings'));
    await waitFor(() =>
      expect(client.update).toHaveBeenCalledWith(expect.objectContaining({ voice: true, revision: 3 })),
    );
  });
  it('keeps paused channels revocable without offering new consent', async () => {
    client.preferences.mockResolvedValue({ ...preferences, voice: true });
    client.status.mockResolvedValue({ available: true, voiceEnabled: false, notificationsEnabled: false });
    open('/insights?view=settings');
    const voice = await screen.findByLabelText(/Voice offers/);
    expect(voice).toBeEnabled();
    expect(screen.getByLabelText(/Push notifications/)).toBeDisabled();
    fireEvent.click(voice);
    fireEvent.click(screen.getByText('Save settings'));
    await waitFor(() =>
      expect(client.update).toHaveBeenCalledWith(expect.objectContaining({ voice: false })),
    );
  });

  it('lets the owner revoke a grant with a legacy zone during deployment shutdown', async () => {
    client.preferences.mockResolvedValue({ ...preferences, timeZone: 'america/new_york' });
    client.status.mockResolvedValue({ available: false });
    open('/insights?view=settings');
    await screen.findByText(/replace the unsupported zone/);
    fireEvent.click(screen.getByLabelText(/Saved memory/));
    fireEvent.click(screen.getByText('Save settings'));
    await waitFor(() => expect(client.update).toHaveBeenCalledWith(expect.objectContaining({ sources: [] })));
    expect(client.update.mock.calls[0][0]).not.toHaveProperty('timeZone');
  });

  it('lets the owner revoke a grant during deployment shutdown', async () => {
    client.status.mockResolvedValue({ available: false });
    open('/insights?view=settings');
    fireEvent.click(await screen.findByLabelText(/Saved memory/));
    fireEvent.click(screen.getByText('Save settings'));
    await waitFor(() => expect(client.update).toHaveBeenCalledWith(expect.objectContaining({ sources: [] })));
  });

  it('preserves a settings draft on a dropped connection and rechecks access before saving', async () => {
    open('/insights?view=settings');
    fireEvent.click(await screen.findByLabelText(/Push notifications/));
    client.preferences.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fireEvent(window, new Event('online'));
    await screen.findByText(/Could not refresh settings/);
    expect(screen.getByLabelText(/Push notifications/)).toBeChecked();
    expect(screen.getByText('Save settings')).toBeDisabled();
    fireEvent.click(screen.getByText('Reload'));
    await waitFor(() => expect(screen.getByText('Save settings')).toBeEnabled());
    expect(screen.getByLabelText(/Push notifications/)).toBeChecked();
    client.preferences.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status: 403 }));
    fireEvent(window, new Event('online'));
    await screen.findByText(/Insights could not be loaded/);
    expect(screen.queryByLabelText(/Push notifications/)).toBeNull();
    expect(client.update).not.toHaveBeenCalled();
  });

  it('keeps a dirty settings draft across refreshes and cannot overwrite another device', async () => {
    open('/insights?view=settings');
    const push = await screen.findByLabelText(/Push notifications/);
    fireEvent.click(push);
    client.preferences.mockResolvedValue({ ...preferences, revision: 4, toast: true });
    fireEvent(window, new Event('online'));
    await screen.findByText(/Settings changed elsewhere/);
    expect(push).toBeChecked();
    expect(screen.getByText('Save settings')).toBeDisabled();
    fireEvent.click(screen.getByText('Discard'));
    expect(screen.getByLabelText(/In-app alerts/)).toBeChecked();
    expect(screen.getByLabelText(/Push notifications/)).not.toBeChecked();
    expect(client.update).not.toHaveBeenCalled();
  });

  it('does not count recall and destinations as automatic checks', async () => {
    client.preferences.mockResolvedValue({
      ...preferences,
      sources: ['project:park', 'assistant:guide', 'recall'],
    });
    client.list.mockResolvedValue({ items: [] });
    open();
    await screen.findByText('Choose a source to start automatic checks.');
    expect(screen.queryByText('Check now')).toBeNull();
    expect(screen.queryByText('Checks are running')).toBeNull();
  });

  it('distinguishes unavailable grants from active sources without enabling any', async () => {
    client.sources.mockResolvedValue({
      sources: [{ id: 'memory', kind: 'unavailable', label: 'Unavailable source' }],
    });
    open('/insights?view=settings');
    const setup = await screen.findByRole('group', { name: 'Review your setup' });
    expect(within(setup).getByText('Choose sources')).toBeDefined();
    expect(within(setup).getByText('Inbox only')).toBeDefined();
    const source = screen.getByLabelText('Unavailable source');
    fireEvent.click(source);
    expect(source).toBeDisabled();
    expect(client.update).not.toHaveBeenCalled();
  });

  it('does not describe an inaccessible project as an empty inbox', async () => {
    client.list.mockResolvedValue({ items: [] });
    open('/insights?projectId=revoked');
    await screen.findByText('Review source access');
    expect(screen.queryByText('No new updates')).toBeNull();
  });

  it('offers short snoozes only when there is enough time left', async () => {
    client.list.mockResolvedValue({
      items: [{ ...item, expiresAt: new Date(Date.now() + 11 * 60000).toISOString() }],
    });
    open();
    const options = await screen.findByLabelText('More actions');
    expect(screen.queryByText('Snooze for an hour')).toBeNull();
    expect(screen.queryByText('Snooze for 15 minutes')).toBeNull();
    fireEvent.change(options, { target: { value: 'snooze:5' } });
    expect(client.feedback).toHaveBeenCalledWith(
      'owned',
      expect.objectContaining({ action: 'snooze', until: expect.any(String) }),
    );
  });

  it('fails closed when an old deep link no longer resolves', async () => {
    client.get.mockRejectedValue(new Error('stale'));
    open('/insights/withdrawn');
    await screen.findByText(/no longer available/);
    expect(screen.queryByRole('article')).toBeNull();
  });
});
describe('Insights reviews', () => {
  beforeEach(() => client.status.mockResolvedValue({ running: true, available: true, reviewEnabled: true }));
  it('reviews only an explicit page without sending read or dismiss feedback', async () => {
    client.catchUp
      .mockResolvedValueOnce({ items: [item], checkpoint: 'first', remaining: 2 })
      .mockResolvedValue({ items: [], remaining: 0 });
    client.acknowledge.mockResolvedValue({ reviewed: 1 });
    open('/insights?view=catch-up');
    const review = await screen.findByText('Mark updates reviewed');
    expect(client.acknowledge).not.toHaveBeenCalled();
    fireEvent.click(review);
    await screen.findByText('You’re caught up');
    expect(client.acknowledge).toHaveBeenCalledWith(expect.objectContaining({ checkpoint: 'first' }));
    expect(client.feedback).not.toHaveBeenCalled();
  });

  it('returns a direct notification link to the project on its verified card', async () => {
    client.preferences.mockResolvedValue({ ...preferences, sources: ['memory', 'project:park'] });
    client.sources.mockResolvedValue({ sources: [{ id: 'project:park', kind: 'project', label: 'Park' }] });
    client.get.mockResolvedValue({ ...item, projectId: 'park' });
    open('/insights/owned?notificationId=alert');
    await screen.findByText('Presentation');
    const back = screen.getByRole('link', { name: /Back to inbox/ });
    expect(back).toHaveAttribute('href', '/insights?projectId=park');
    fireEvent.click(back);
    await waitFor(() =>
      expect(client.list).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: 'park' }),
        expect.anything(),
      ),
    );
  });

  it('keeps the selected project and review when returning from detail', async () => {
    client.preferences.mockResolvedValue({ ...preferences, sources: ['memory', 'project:park'] });
    client.sources.mockResolvedValue({ sources: [{ id: 'project:park', kind: 'project', label: 'Park' }] });
    client.catchUp.mockResolvedValue({ items: [item], checkpoint: 'first', remaining: 0 });
    open('/insights?view=catch-up&projectId=park');
    fireEvent.click(await screen.findByText('View details'));
    fireEvent.click(await screen.findByText('Back to updates'));
    await screen.findByText('Mark updates reviewed');
    expect(screen.getByText('View details')).toHaveFocus();
    expect(client.catchUp).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: 'park' }),
      expect.anything(),
    );
    expect(client.acknowledge).not.toHaveBeenCalled();
  });
  it('does not report a paused owner as caught up', async () => {
    client.preferences.mockResolvedValue({ ...preferences, paused: true });
    client.catchUp.mockResolvedValue({ items: [], remaining: 0 });
    open('/insights?view=catch-up');
    await screen.findByText('Review unavailable');
    expect(screen.queryByText('You’re caught up')).toBeNull();
  });
  it('compares a preview without saving and clears it on edits', async () => {
    const result = {
      asOf: time,
      eligible: 0,
      reasons: [{ code: 'quiet', label: 'Quiet hours are in effect.', count: 0 }],
    };
    client.quiet
      .mockResolvedValueOnce(result)
      .mockResolvedValue({ ...result, preview: { eligible: 1, reasons: [] } });
    open('/insights?view=quiet');
    fireEvent.click(await screen.findByText('Preview changes'));
    await screen.findByText('With your changes');
    expect(screen.getByRole('row', { name: 'Items eligible for an alert 0 1' })).toBeVisible();
    expect(screen.getByRole('row', { name: 'Quiet hours are in effect. Applies None' })).toBeVisible();
    fireEvent.change(screen.getByLabelText('Daily limit'), { target: { value: '0' } });
    expect(screen.queryByText('With your changes')).toBeNull();
    expect(client.update).not.toHaveBeenCalled();
  });
});
