import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ComposerDraftProvider, useSharedComposerDrafts, type DraftEntry } from '../../contexts/ComposerDrafts';
import AskDesk from './AskDesk';

const api = vi.hoisted(() => ({
  listTools: vi.fn(),
  getConversationById: vi.fn(),
  addConversation: vi.fn(),
  setActiveConversation: vi.fn(),
  setSettings: vi.fn(),
  models: vi.fn(),
}));
const enabledTools = vi.hoisted((): Record<string, boolean> => ({ find_desk_items: true, prepare_desk_mail: true }));

vi.mock('../../hooks/useSettings', () => ({ useSettings: () => ({ settings: { enabledTools }, setSettings: api.setSettings }) }));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ currentUser: { id: 'owner' } }) }));
vi.mock('../../hooks/useConversation', () => ({ useConversation: () => api }));
vi.mock('../../hooks/useModels', () => ({ default: () => api.models() }));
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ toolService: api, conversationService: api }) }));

function show() {
  let entry: DraftEntry;
  function InspectDraft() {
    entry = useSharedComposerDrafts()!.forKey('chat:created');
    return <AskDesk close={vi.fn()} />;
  }
  const view = render(<MemoryRouter><ComposerDraftProvider><InspectDraft /></ComposerDraftProvider></MemoryRouter>);
  return { view, draft: () => entry };
}

describe('Ask GAIA from Mail', () => {
  const chat = { id: 'created', fresh: false, userId: 'owner' };
  beforeEach(() => {
    vi.clearAllMocks();
    api.models.mockReturnValue({ selectedModel: 'model', modelCatalog: [{ id: 'model', supportsTools: true }] });
    api.listTools.mockResolvedValue([{
      id: 'integrations', provider: 'gaia-framework',
      functions: [{ name: 'find_desk_items' }, { name: 'prepare_desk_mail' }, { name: 'prepare_desk_action' }, { name: 'list_integrations' }],
    }]);
    api.addConversation.mockResolvedValue(chat.id);
    api.getConversationById.mockResolvedValue(chat);
  });

  it('opens a new verified regular personal chat with only an editable unsent starter', async () => {
    const { draft } = show();
    expect(screen.getByText(/even if Fresh/)).toBeVisible();
    fireEvent.click(screen.getByText('Summarize unread mail'));
    expect(await screen.findByText('Tool settings')).toHaveAttribute('href', '/#settings/tools');
    expect(api.addConversation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Open new chat'));
    await waitFor(() => expect(api.setActiveConversation).toHaveBeenCalledWith('created'));
    expect(api.addConversation).toHaveBeenCalledWith('Mail assistance', 'model', undefined, undefined, { activate: false, fresh: false });
    expect(draft().get()).toMatchObject({ text: 'Summarize my unread email and flag anything that needs a reply.', submitting: false });
    expect(enabledTools.prepare_desk_action).toBeUndefined();
  });

  it.each([{ fresh: true }, { projectId: 'p' }, { assistantId: 'different' }, { userId: 'other' }, { id: 'other' }])(
    'rejects an unexpected destination %j', async mismatch => {
      api.getConversationById.mockResolvedValueOnce({ ...chat, ...mismatch });
      const { draft } = show();
      fireEvent.click(screen.getByText('Open new chat'));
      expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was sent');
      expect(api.setActiveConversation).not.toHaveBeenCalled();
      expect(draft().get().text).toBe('');
    },
  );

  it('never overwrites another draft when the requested chat is occupied', async () => {
    const { draft } = show();
    draft().update({ text: 'Keep this draft' });
    fireEvent.click(screen.getByText('Open new chat'));
    await screen.findByRole('alert');
    expect(api.setActiveConversation).not.toHaveBeenCalled();
    expect(draft().get().text).toBe('Keep this draft');
  });

  it('abandons pending navigation on session disposal', async () => {
    const pending = Promise.withResolvers<string>();
    api.addConversation.mockReturnValueOnce(pending.promise);
    const { view, draft } = show();
    fireEvent.click(screen.getByText('Open new chat'));
    view.unmount();
    await act(async () => pending.resolve('created'));
    expect(api.getConversationById).not.toHaveBeenCalled();
    expect(api.setActiveConversation).not.toHaveBeenCalled();
    expect(draft().get().text).toBe('');
  });

  it('explains when the server does not expose a tool', async () => {
    api.listTools.mockResolvedValueOnce([]);
    show();
    expect(await screen.findByLabelText(/List my connected accounts.*unavailable on this server/)).toBeDisabled();
    expect(api.setSettings).not.toHaveBeenCalled();
  });

  it('links to Insights and voice settings without changing permission', async () => {
    show();
    fireEvent.click(screen.getByText('Track a reply'));
    expect(await screen.findByText('Insights settings')).toHaveAttribute('href', '/insights?view=settings');
    expect(screen.getByText(/turn on voice access/)).toBeVisible();
    expect(api.setSettings).not.toHaveBeenCalled();
  });

  it('offers only schedule tools when managing existing mail checks', async () => {
    api.listTools.mockResolvedValueOnce([{
      id: 'insights', provider: 'gaia-framework',
      functions: [{ name: 'list_mail_tracking' }, { name: 'cancel_mail_tracking' }],
    }]);
    const { draft } = show();
    fireEvent.click(screen.getByText('Manage mail checks'));
    expect(await screen.findByLabelText('List my follow-ups and inbox briefings')).toBeEnabled();
    expect(screen.getByLabelText('Propose stopping a mail check')).not.toBeChecked();
    expect(screen.queryByLabelText('List my connected accounts')).toBeNull();
    fireEvent.click(screen.getByText('Open new chat'));
    await waitFor(() => expect(draft().get().text).toContain('Ask me which to stop'));
    expect(api.setSettings).not.toHaveBeenCalled();
  });

  it('only enables the individual tools selected and preserves unrelated preferences', async () => {
    show();
    const toggle = await screen.findByLabelText('List my connected accounts');
    expect(toggle).not.toBeChecked();
    expect(api.setSettings).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    expect(api.setSettings).toHaveBeenCalledOnce();
    const update = api.setSettings.mock.calls[0][0];
    expect(update({ theme: 'light', enabledTools })).toEqual({ theme: 'light', enabledTools: { ...enabledTools, list_integrations: true } });
    expect(api.addConversation).not.toHaveBeenCalled();
  });

  it('requires choosing a compatible model when the default is known to lack tools', async () => {
    api.models.mockReturnValue({ selectedModel: 'text', modelCatalog: [{ id: 'text', supportsTools: false }, { id: 'with-tools', supportsTools: true }] });
    show();
    expect(screen.getByText('Open new chat')).toBeDisabled();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'with-tools' } });
    fireEvent.click(screen.getByText('Open new chat'));
    await waitFor(() => expect(api.setActiveConversation).toHaveBeenCalled());
    expect(api.addConversation).toHaveBeenCalledWith('Mail assistance', 'with-tools', undefined, undefined, { activate: false, fresh: false });
  });
});
