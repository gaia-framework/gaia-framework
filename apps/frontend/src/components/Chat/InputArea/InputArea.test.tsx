import type { RunChatStreamHandlers } from '../../../services/RunChatService';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import InputArea from './InputArea';
import { RunConsent } from '../Companion/RunDock';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { ComposerDraftProvider, useComposerDraft } from '../../../contexts/ComposerDrafts';
import { voiceCallCoordinator } from '../../../services/voice/VoiceCallCoordinator';
import { interactivePreferenceKey } from '../../../hooks/useInteractivePreference';

vi.mock('../Voice/VoiceConversationHistory', () => ({ VoiceConversationHistory: () => null }));

const useMessagesMock = vi.fn();
const useAuthMock = vi.fn();
const useSettingsMock = vi.fn();
const useServicesMock = vi.fn();
const useModelsMock = vi.fn();
const useConversationMock = vi.fn();
const useAssistantMock = vi.fn();
const useRunActivityMock = vi.fn();
const usePromptInstructionsMock = vi.fn();

vi.mock('../../../hooks/useMessages', () => ({
  useMessages: () => useMessagesMock(),
}));

vi.mock('../../../hooks/useSettings', () => ({
  useSettings: () => useSettingsMock(),
}));

vi.mock('../../../hooks/useServices', () => ({
  useServices: () => useServicesMock(),
}));

vi.mock('../../../hooks/useAuth', () => ({
  useAuth: () => useAuthMock(),
}));

vi.mock('../../../hooks/useConversation', () => ({
  useConversation: () => useConversationMock(),
}));

vi.mock('../../../hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'dark' }),
}));

vi.mock('../../../hooks/useAssistant', () => ({
  useAssistant: () => useAssistantMock(),
}));

vi.mock('../../../hooks/useRunActivity', () => ({
  useRunActivity: () => useRunActivityMock(),
}));

vi.mock('../../../hooks/usePromptInstructions', () => ({
  usePromptInstructions: () => usePromptInstructionsMock(),
}));

vi.mock('../../../hooks/useModels', () => ({
  default: function useModels() {
    return useModelsMock();
  },
}));

vi.mock('../../PhotoGallery/PhotoGallery', () => ({
  default: () => null,
}));

vi.mock('@mui/material', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  Popover: ({ children, open }: { children: ReactNode; open: boolean }) => open ? children : null,
  Menu: ({ children, open }: { children: ReactNode; open: boolean }) => open ? children : null,
  ListSubheader: ({ children }: { children: ReactNode }) => <li aria-hidden="true">{children}</li>,
  MenuItem: ({ children }: { children: ReactNode }) => children,
}));

describe('InputArea', () => {
  it('accepts more than four saved references and reports the selected model’s limit', async () => {
    const model = useModelsMock().selectedModel;
    useModelsMock.mockReturnValue({ ...useModelsMock(), modelCatalog: [{ id: model, inputLimits: { maxAttachments: 10, maxImages: 5 } }] });
    useServicesMock.mockReturnValue({ ...useServicesMock(), mediaService: {
      getMedia: async (id: string) => ({ id, type: 'image', mimeType: 'image/png', signedUrl: '/' + id + '.png' }),
    } });
    function Chat() {
      const navigate = useNavigate();
      const { draft } = useComposerDraft('chat:conversation-1');
      return <>
        <button onClick={() => navigate('/', { state: { imageEditMediaId: 'image-' + draft.images.length } })}>Add saved image</button>
        <InputArea />
      </>;
    }
    const error = vi.spyOn(toast, 'error');
    try {
      render(<MemoryRouter><ComposerDraftProvider><Chat /></ComposerDraftProvider></MemoryRouter>);
      const add = screen.getByRole('button', { name: 'Add saved image' });
      for (let index = 1; index <= 5; index++) {
        fireEvent.click(add);
        await screen.findByText(index === 1 ? '1 image selected' : index + ' of 10 attachments');
      }
      fireEvent.click(add);
      await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringMatching(/up to 5 images/)));
      expect(screen.getByText('5 of 10 attachments')).toBeVisible();
    } finally {
      error.mockRestore();
    }
  });

  it.each([null, 'assistant-1'])('keeps the draft, attachments and instructions after conversation creation fails (assistant %s)', async assistantId => {
    useConversationMock.mockReturnValue({ ...useConversationMock(), activeConversationId: null,
      addConversation: vi.fn().mockRejectedValue(new Error('synthetic network failure')) });
    useAssistantMock.mockReturnValue({ ...useAssistantMock(), activeAssistantId: assistantId });
    const instructions = usePromptInstructionsMock();
    usePromptInstructionsMock.mockReturnValue({ ...instructions, pendingInstructions: 'Draft instructions' });
    const view = render(<MemoryRouter><InputArea /></MemoryRouter>);
    const input = screen.getByPlaceholderText('Type your message');
    fireEvent.change(input, { target: { value: 'Keep my draft' } });
    fireEvent.change(view.container.querySelector('input[type=file]')!, { target: {
      files: [new File(['bytes'], 'preview.png', { type: 'image/png' })],
    } });
    await waitFor(() => expect(view.container.querySelector('.attachments-container:not(.empty)')).toBeTruthy());
    fireEvent.keyPress(input, { key: 'Enter', charCode: 13 });
    await waitFor(() => expect(useConversationMock().addConversation).toHaveBeenCalledOnce());
    expect(input).toHaveValue('Keep my draft');
    expect(instructions.setPendingInstructions).not.toHaveBeenCalled();
    expect(view.container.querySelector('.attachments-container:not(.empty)')).toBeTruthy();
    expect(useMessagesMock().addUserMessage).not.toHaveBeenCalled();
    expect(useServicesMock().runChatService.sendMessageWithRunStream).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    useAuthMock.mockReturnValue({ currentUser: { id: 'owner-a' }, isLoggedIn: true, authResolved: true });

    useMessagesMock.mockReturnValue({
      addStreamingAssistantMessage: vi.fn(),
      addUserMessage: vi.fn(),
      reconcileUserMessageIdentity: vi.fn(),
      updateStreamingAssistantMessage: vi.fn(),
      updateStreamingAssistantContentItem: vi.fn(),
      removeStreamingFlagFromAssistantMessage: vi.fn(),
      completeStreamingAssistantMessage: vi.fn(),
      updateStreamingAssistantReasoning: vi.fn(),
    });
    useSettingsMock.mockReturnValue({
      settings: {
        instructions: '',
        enabledTools: {},
        streamingEnabled: true,
      },
    });

    useServicesMock.mockReturnValue({
      conversationService: {
        updateConversationModel: vi.fn(),
      },
      runChatService: {
        sendMessageWithRunStream: vi.fn(),
        cancelRun: vi.fn().mockResolvedValue({ runId: 'run-1', status: 'cancelling' }),
      },
    });
    useModelsMock.mockReturnValue({
      selectedModel: 'openai/gpt-5.5',
      models: ['openai/gpt-5.5'],
      setSelectedModel: vi.fn(),
    });
    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      setActiveConversation: vi.fn(),
      addConversation: vi.fn(),
      conversations: [{ id: 'conversation-1', model: 'openai/gpt-5.5' }],
      currentConversation: { id: 'conversation-1', model: 'openai/gpt-5.5', instructions: '', title: 'Test' },
      updateConversation: vi.fn(),
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useAssistantMock.mockReturnValue({
      activeAssistantId: null,
      assistants: [],
      currentAssistant: null,
      resetActiveAssistant: vi.fn(),
    });
    useRunActivityMock.mockReturnValue({
      pendingRuns: new Map(),
      registerPendingRun: vi.fn(),
      markPendingRunCancelling: vi.fn(),
      clearPendingRun: vi.fn(),
      isConversationWaiting: () => false,
    });
    usePromptInstructionsMock.mockReturnValue({
      pendingInstructions: null,
      setPendingInstructions: vi.fn(),
    });
  });

  it('opens Desk in a separate tab without replacing the current chat', () => {
    render(<InputArea />);
    const link = screen.getByRole('link', { name: 'Open Desk in a new tab' });

    expect(link).toHaveAttribute('title', 'Desk');
    expect(link).toHaveAttribute('href', '/desk');
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('removes the previous conversation desktop action when switching chats with voice history', () => {
    const conversation = useConversationMock();
    const view = render(<InputArea desktopActions={<button key="conversation-1">First desktop</button>} />);
    expect(screen.getByRole('button', { name: 'First desktop' })).toBeInTheDocument();

    useConversationMock.mockReturnValue({ ...conversation, activeConversationId: 'conversation-2' });
    view.rerender(<InputArea desktopActions={<button key="conversation-2">Second desktop</button>} />);

    expect(screen.queryByRole('button', { name: 'First desktop' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Second desktop' })).toBeInTheDocument();
  });

  it('blocks a deeply linked Computer with an execution recovery fence until a fresh owner read clears it', async () => {
    const id = '00000000-0000-4000-8000-000000000101';
    const computer = { id, name: 'Headless Computer', userId: 'owner-a', status: 'ready' };
    const inspect = vi.fn()
      .mockResolvedValueOnce({ ...computer, executionAvailability: 'recovery_required' })
      .mockResolvedValue(computer);
    const previousServices = useServicesMock();
    useServicesMock.mockReturnValue({
      ...previousServices,
      computersService: { inspect, list: vi.fn().mockResolvedValue({ computers: [] }) },
    });
    const originalUrl = window.location.href;
    window.history.replaceState(null, '', '/?computerId=' + id);
    const view = render(<MemoryRouter><InputArea /></MemoryRouter>);
    try {
      const input = screen.getByRole('textbox');
      fireEvent.change(input, { target: { value: 'Keep this draft' } });
      expect(await screen.findByText(/^This Computer requires recovery before it can run new work\./)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(previousServices.runChatService.sendMessageWithRunStream).not.toHaveBeenCalled();
      expect(input).toHaveValue('Keep this draft');
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
      expect(inspect).toHaveBeenCalledTimes(2);
      expect(inspect).toHaveBeenLastCalledWith(id);
    } finally {
      view.unmount();
      window.history.replaceState(null, '', originalUrl);
    }
  });

  it.each([false, true])('preserves assistant details and clear selection when conversation exists: %s', (hasConversation) => {
    const resetActiveAssistant = vi.fn();

    useAssistantMock.mockReturnValue({ ...useAssistantMock(), activeAssistantId: 'assistant-1',
      currentAssistant: { id: 'assistant-1', name: 'Reviewer', model: 'openai/gpt-5.5', description: 'Reviews your work' },
      resetActiveAssistant });
    useConversationMock.mockReturnValue({ ...useConversationMock(), activeConversationId: hasConversation ? 'conversation-1' : null });
    render(<InputArea />);

    expect(screen.getByRole('button', { name: 'View details for Reviewer' })).toBeInTheDocument();
    expect(screen.getByText(hasConversation ? 'Assistant conversation' : 'Using assistant')).toBeInTheDocument();
    const clear = screen.queryByRole('button', { name: 'Clear Reviewer assistant selection' });

    if (hasConversation) expect(clear).not.toBeInTheDocument();
    else {
      fireEvent.click(clear!);
      expect(resetActiveAssistant).toHaveBeenCalledOnce();
    }
  });

  it('returns to the live window once the current chat accepts a message', async () => {
    const onMessageAccepted = vi.fn();
    useServicesMock().runChatService.sendMessageWithRunStream.mockImplementation(
      async (_text: string, _id: string, _opts: unknown, handlers: RunChatStreamHandlers) => {
        expect(onMessageAccepted).not.toHaveBeenCalled();
        await handlers.onRunCreated?.('run', 'conversation-1', 'trigger');
        return { runId: 'run', finalStatus: 'completed', text: 'Done' };
      },
    );
    render(<InputArea onMessageAccepted={onMessageAccepted} />);
    fireEvent.change(screen.getByPlaceholderText('Type your message'), { target: { value: 'Continue' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send message' })); });
    expect(onMessageAccepted).toHaveBeenCalledTimes(1);
  });

  it('keeps a later draft when a send is accepted after switching chats', async () => {
    let accept!: () => Promise<void>;
    let finish!: (response: object) => void;
    const service = useServicesMock().runChatService;
    service.sendMessageWithRunStream.mockImplementation((_text: string, _id: string, _opts: unknown, handlers: RunChatStreamHandlers) => {
      accept = async () => { await handlers.onRunCreated?.('run', 'conversation-1', 'trigger'); };
      return new Promise(resolve => { finish = resolve; });
    });
    const onMessageAccepted = vi.fn();
    const view = render(<InputArea onMessageAccepted={onMessageAccepted} />);
    const field = screen.getByPlaceholderText('Type your message');
    fireEvent.change(field, { target: { value: 'First draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    // The second draft can intentionally have exactly the same text as the first.
    fireEvent.change(field, { target: { value: '' } });
    fireEvent.change(field, { target: { value: 'First draft' } });
    const original = useConversationMock();
    useConversationMock.mockReturnValue({ ...original, activeConversationId: 'another-chat' });
    view.rerender(<InputArea />);
    expect(field).toHaveValue('');
    fireEvent.change(field, { target: { value: 'Other project' } });
    await act(accept);
    await act(async () => { finish({ runId: 'run', finalStatus: 'completed', text: 'Done' }); });
    expect(field).toHaveValue('Other project');
    expect(onMessageAccepted).not.toHaveBeenCalled();
    useConversationMock.mockReturnValue(original);
    view.rerender(<InputArea />);
    expect(field).toHaveValue('First draft');
  });

  it('keeps the painted selection in its own draft across a failed upload and a switch during retry', async () => {
    const original = useConversationMock();
    const services = useServicesMock();
    const editor = { id: 'test/paint', displayName: 'Painter', supportsMask: true, maxInputImages: 4 };
    const png = new Blob(['painted pixels'], { type: 'image/png' });
    const selection = { model: editor.id, maskMediaId: 'mask-1', maskSourceMediaId: 'source-1' };
    const preview = { maskMediaId: 'mask-1', maskUrl: 'data:image/png;base64,cGFpbnQ=' };
    const prepare = vi.fn().mockRejectedValueOnce(new Error('offline'));
    const send = services.runChatService.sendMessageWithRunStream;
    send.mockImplementation(async (_prompt: string, _id: string, _opts: unknown, handlers: RunChatStreamHandlers) => {
      await handlers.onRunCreated?.('paint-run', 'conversation-1');
      return { runId: 'paint-run', finalStatus: 'completed', text: 'Done', content: [] };
    });
    useSettingsMock.mockReturnValue({ settings: { enabledTools: { edit_image: true } } });
    useModelsMock.mockReturnValue({ ...useModelsMock(), modelCatalog: [{ id: original.currentConversation.model, supportsTools: true }] });
    useServicesMock.mockReturnValue({ ...services,
      toolService: { listTools: vi.fn().mockResolvedValue([{ functions: [{ name: 'edit_image' }] }]) },
      imageService: { preparePaintedSelection: prepare,
          getEditingCapabilities: vi.fn().mockResolvedValue({ enabled: true, limits: { maxInputImages: 4 }, models: [editor] }) },
    });
    function DraftFixture() {
      const { entry } = useComposerDraft('chat:conversation-1');
      return <><button onClick={() => entry.update({ text: 'Change the roof', files: [{ type: 'image/jpeg', data: '/9j/test' }], images: [
        { mediaId: 'source-1', url: '/source.png', paintedArea: { model: editor.id, png } },
      ] })}>Prepare draft</button><InputArea /></>;
    }
    const app = <ComposerDraftProvider><DraftFixture /></ComposerDraftProvider>;
    const view = render(app);
    fireEvent.click(screen.getByRole('button', { name: 'Prepare draft' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('button', { name: 'Edit selection' })).toBeEnabled();
    expect(send).not.toHaveBeenCalled();
    const toolSettings = useSettingsMock();
    useSettingsMock.mockReturnValue({ settings: { enabledTools: {} } });
    view.rerender(<ComposerDraftProvider><DraftFixture /></ComposerDraftProvider>);
    expect(screen.queryByRole('button', { name: 'Edit selection' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear selection' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    useSettingsMock.mockReturnValue(toolSettings);
    view.rerender(<ComposerDraftProvider><DraftFixture /></ComposerDraftProvider>);
    let finishUpload!: (result: { selection: typeof selection; preview: typeof preview }) => void;
    prepare.mockImplementationOnce(() => new Promise(resolve => { finishUpload = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    useConversationMock.mockReturnValue({ ...original, activeConversationId: 'other-chat' });
    view.rerender(<ComposerDraftProvider><DraftFixture /></ComposerDraftProvider>);
    expect(screen.queryByRole('button', { name: 'Clear selection' })).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('Type your message')).toHaveValue('');
    expect(prepare.mock.calls[1][4].aborted).toBe(true);
    await act(async () => { finishUpload({ selection, preview }); });
    expect(send).not.toHaveBeenCalled();
    useConversationMock.mockReturnValue(original);
    view.rerender(<ComposerDraftProvider><DraftFixture /></ComposerDraftProvider>);
    expect(screen.getByPlaceholderText('Type your message')).toHaveValue('Change the roof');
    expect(await screen.findByRole('button', { name: 'Edit selection' })).toBeEnabled();
    prepare.mockResolvedValueOnce({ selection, preview });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    const jpegReference = { type: 'image/jpeg', data: 'data:image/jpeg;base64,/9j/test' };
    expect(prepare).toHaveBeenLastCalledWith('source-1', png, editor.id, 2, expect.any(AbortSignal));
    expect(send.mock.calls[0][2]).toMatchObject({ imageEditSelection: selection, imageMediaIds: ['source-1'], images: [jpegReference] });
    expect(useMessagesMock().addUserMessage).toHaveBeenCalledWith('Change the roof', 'conversation-1',
      [expect.objectContaining({ mediaId: 'source-1', editSelection: preview }), jpegReference], expect.any(Object));
    await waitFor(() => expect(screen.queryByText('1 image selected')).not.toBeInTheDocument());
  });

  it.each(['image/gif', 'image/avif'])('retains the draft and prevents a painted Run with a %s reference, then permits ordinary chat', async type => {
    const services = useServicesMock();
    const prepare = vi.fn();
    const model = useConversationMock().currentConversation.model;
    useModelsMock.mockReturnValue({ ...useModelsMock(), modelCatalog: [{ id: model, supportsTools: true }] });
    useSettingsMock.mockReturnValue({ settings: { enabledTools: { edit_image: true } } });
    useServicesMock.mockReturnValue({ ...services,
      toolService: { listTools: vi.fn().mockResolvedValue([{ functions: [{ name: 'edit_image' }] }]) },
      imageService: { preparePaintedSelection: prepare, getEditingCapabilities: vi.fn().mockResolvedValue({
        enabled: true, limits: { maxInputImages: 4 }, models: [{ id: 'editor', supportsMask: true, maxInputImages: 4 }],
      }) },
    });
    const send = services.runChatService.sendMessageWithRunStream;
    send.mockResolvedValue({ runId: 'run', finalStatus: 'completed', text: 'Done', content: [] });
    const draftText = 'Use this reference';
    function Fixture() {
      const { entry } = useComposerDraft('chat:conversation-1');
      return <><button onClick={() => entry.update({ text: draftText, files: [{ type, data: 'dGVzdA==' }],
        images: [{ mediaId: 'source', url: '/source.png', paintedArea: { model: 'editor', png: new Blob(['mask']) } }] })}>
        Prepare draft</button><InputArea /></>;
    }
    render(<ComposerDraftProvider><Fixture /></ComposerDraftProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Prepare draft' }));
    await screen.findByText(/Remove incompatible files or clear the selection/);
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(prepare).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText('Type your message')).toHaveValue(draftText);
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(await screen.findByText(/You can still send these attachments in chat/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Select area/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0][2]).toMatchObject({ imageMediaIds: ['source'], images: [{ type, data: `data:${type};base64,dGVzdA==` }] });
    expect(send.mock.calls[0][2]).not.toHaveProperty('imageEditSelection');
    expect(prepare).not.toHaveBeenCalled();
  });

  it('does not navigate away from another project when New Chat finishes creating in the background', async () => {
    const original = useConversationMock();
    let completeCreate!: (id: string) => void;
    const addConversation = vi.fn(() => new Promise<string>(resolve => { completeCreate = resolve; }));
    useConversationMock.mockReturnValue({ ...original, activeConversationId: null, currentConversation: null, addConversation });
    const send = useServicesMock().runChatService.sendMessageWithRunStream;
    send.mockResolvedValue({ runId: 'run', finalStatus: 'completed', text: 'Done' });
    const view = render(<InputArea />);
    const field = screen.getByPlaceholderText('Type your message');
    fireEvent.change(field, { target: { value: 'Send to the new chat' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    useConversationMock.mockReturnValue(original);
    view.rerender(<InputArea />);
    fireEvent.change(field, { target: { value: 'Private project draft' } });
    await act(async () => { completeCreate('created-id'); });
    expect(original.setActiveConversation).not.toHaveBeenCalled();
    expect(send.mock.calls[0].slice(0, 2)).toEqual(['Send to the new chat', 'created-id']);
    expect(field).toHaveValue('Private project draft');
  });

  it.each([
    ['owner-a', 'create conversation'], ['owner-b', 'create conversation'],
    ['owner-a', 'save Computer'], ['owner-b', 'save Computer'],
  ])('checks the draft owner on chat change to %s while waiting to %s', async (ownerId, pendingStep) => {
    const conversation = useConversationMock();
    let finishCreating!: (id: string) => void;
    const addConversation = vi.fn(() => new Promise<string>(resolve => { finishCreating = resolve; }));
    useConversationMock.mockReturnValue({ ...conversation, activeConversationId: null, currentConversation: null, addConversation });
    const services = useServicesMock();
    const computer = { id: '00000000-0000-4000-8000-000000000101', userId: 'owner-a', name: 'Work', status: 'ready' };
    let finishSaving!: () => void;
    const setPreference = vi.fn(() => pendingStep === 'save Computer'
      ? new Promise<void>(resolve => { finishSaving = resolve; })
      : Promise.resolve());
    useServicesMock.mockReturnValue({ ...services, computersService: {
      list: vi.fn().mockResolvedValue({ computers: [computer] }), inspect: vi.fn().mockResolvedValue(computer), setPreference,
    } });
    const send = services.runChatService.sendMessageWithRunStream;
    send.mockResolvedValue({ runId: 'run', finalStatus: 'completed', text: 'Done', content: [] });

    const surface = (owner: string, chat: string) => (
      <MemoryRouter><ComposerDraftProvider key={owner}><InputArea key={chat} /></ComposerDraftProvider></MemoryRouter>
    );
    const originalUrl = window.location.href;
    window.history.replaceState(null, '', '/?computerId=' + computer.id);
    const view = render(surface('owner-a', 'new'));
    try {
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'First draft' } });
      const button = screen.getByRole('button', { name: 'Send message' });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      expect(addConversation).toHaveBeenCalledTimes(1);
      if (pendingStep === 'save Computer') {
        await act(async () => { finishCreating('created-chat'); });
        expect(setPreference).toHaveBeenCalledExactlyOnceWith(computer.id, 'created-chat');
      }
      const navigationsBeforeSwitch = conversation.setActiveConversation.mock.calls.length;

      useAuthMock.mockReturnValue({ currentUser: { id: ownerId }, isLoggedIn: true, authResolved: true });
      useConversationMock.mockReturnValue(conversation);
      view.rerender(surface(ownerId, 'other-chat'));
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Next draft' } });
      await act(async () => {
        if (pendingStep === 'save Computer') finishSaving();
        else finishCreating('created-chat');
      });

      expect(screen.getByRole('textbox')).toHaveValue('Next draft');
      expect(conversation.setActiveConversation).toHaveBeenCalledTimes(navigationsBeforeSwitch);
      if (ownerId === 'owner-a') {
        expect(send).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledWith('First draft', 'created-chat', expect.objectContaining({ computerId: computer.id }), expect.anything());
      } else {
        expect(send).not.toHaveBeenCalled();
        expect(useMessagesMock().addUserMessage).not.toHaveBeenCalled();
      }
    } finally {
      view.unmount();
      window.history.replaceState(null, '', originalUrl);
    }
  });

  it('retains text and files in the newly created chat when its first run cannot start', async () => {
    const original = useConversationMock();
    const addConversation = vi.fn().mockResolvedValue('created-id');
    useConversationMock.mockReturnValue({ ...original, activeConversationId: null, currentConversation: null, addConversation });
    useServicesMock().runChatService.sendMessageWithRunStream.mockRejectedValue(new Error('offline'));
    const view = render(<InputArea />);
    const field = screen.getByPlaceholderText('Type your message');
    fireEvent.change(field, { target: { value: 'Keep this' } });
    fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files: [new File(['bytes'], 'preview.png', { type: 'image/png' })] } });
    await waitFor(() => expect(view.container.querySelector('.attachments-container:not(.empty)')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(useRunActivityMock().clearPendingRun).toHaveBeenCalledWith('created-id'));
    expect(field).toHaveValue('');
    useConversationMock.mockReturnValue({ ...original, activeConversationId: 'created-id' });
    view.rerender(<InputArea />);
    expect(field).toHaveValue('Keep this');
    expect(view.container.querySelector('.attachments-container:not(.empty)')).toBeTruthy();
  });

  it('allows Live input after a chat run is accepted while the response still streams', async () => {
    const service = useServicesMock().runChatService;
    let finish!: (response: object) => void;
    service.sendMessageWithRunStream.mockImplementation(async (_text: string, _id: string, _opts: unknown, handlers: RunChatStreamHandlers) => {
      await handlers.onRunCreated?.('run', 'conversation-1', 'trigger');
      return new Promise(resolve => { finish = resolve; });
    });
    const view = render(<InputArea />);
    const field = screen.getByPlaceholderText('Type your message');
    fireEvent.change(field, { target: { value: 'Start a run' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(field).toHaveValue(''));
    const owner = {};
    const sendText = vi.fn().mockResolvedValue(undefined);
    try {
      act(() => {
        voiceCallCoordinator.acquire(owner, vi.fn());
        voiceCallCoordinator.setInput(owner, { sessionId: 'call', conversationId: 'conversation-1', ready: true, sendText });
      });
      fireEvent.change(field, { target: { value: 'Independent voice message' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send to call' }));
      await waitFor(() => expect(sendText).toHaveBeenCalledWith('Independent voice message', []));
      await act(async () => { finish({ runId: 'run', finalStatus: 'completed', text: 'Done' }); });
    } finally { view.unmount(); voiceCallCoordinator.release(owner); }
  });

  it('opens the owning attachment picker from the whole plus button', () => {
    const view = render(<MemoryRouter><InputArea /><InputArea /></MemoryRouter>);
    const inputs = view.container.querySelectorAll<HTMLInputElement>('input[type="file"]');
    const first = vi.spyOn(inputs[0], 'click');
    const second = vi.spyOn(inputs[1], 'click');

    fireEvent.click(screen.getAllByRole('button', { name: 'Attach images, audio or MP4 videos' })[1]);

    expect(second).toHaveBeenCalledOnce(); expect(first).not.toHaveBeenCalled();
    view.unmount();
  });

  it.each([false, true])('captures companion permission at Send before new chat setup finishes (enabled=%s)', async enabled => {
    const created = Promise.withResolvers<string>();
    const addConversation = vi.fn(() => created.promise);
    useConversationMock.mockReturnValue({ ...useConversationMock(), activeConversationId: null,
      currentConversation: null, conversations: [], addConversation });
    const permission = { owner: 'owner-a', personalize: true };
    const input = (allowed: boolean) =>
      <RunConsent.Provider value={allowed ? permission : undefined}><InputArea /></RunConsent.Provider>;
    const send = useServicesMock().runChatService.sendMessageWithRunStream;
    send.mockResolvedValue({ text: 'ok', finalStatus: 'completed' });
    const view = render(input(enabled));
    fireEvent.change(screen.getByPlaceholderText('Type your message'), { target: { value: 'Test turn' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(addConversation).toHaveBeenCalled());
    view.rerender(input(true));
    created.resolve('new-conversation');
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0][2].companion).toBe(enabled ? permission : undefined);
  });

  it('saves the new-chat subagent choice before starting its first Run', async () => {
    const addConversation = vi.fn().mockResolvedValue('new-conversation');

    useConversationMock.mockReturnValue({
      ...useConversationMock(), activeConversationId: null, currentConversation: null,
      conversations: [], addConversation,
    });
    const services = useServicesMock();

    services.runChatService.sendMessageWithRunStream.mockResolvedValue({ text: 'ok', finalStatus: 'completed' });

    render(<InputArea />);

    expect(screen.queryByRole('switch', { name: /Allow subagents/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Generation settings/ }));
    fireEvent.click(screen.getByRole('switch', { name: /Allow subagents/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    fireEvent.change(screen.getByPlaceholderText('Type your message'), { target: { value: 'Review this task' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => expect(services.runChatService.sendMessageWithRunStream).toHaveBeenCalled());

    expect(addConversation).toHaveBeenCalledWith(
      expect.any(String), 'openai/gpt-5.5', undefined, undefined, { activate: false, delegation: { enabled: true } },
    );
    expect(addConversation.mock.invocationCallOrder[0]).toBeLessThan(
      services.runChatService.sendMessageWithRunStream.mock.invocationCallOrder[0],
    );
  });

  it('leaves history only after a typed voice message is accepted', async () => {
    const owner = {};
    const sendText = vi.fn().mockRejectedValueOnce(new Error('Call interrupted')).mockResolvedValueOnce(undefined);
    const onMessageAccepted = vi.fn();
    voiceCallCoordinator.acquire(owner, vi.fn());
    voiceCallCoordinator.setInput(owner, { sessionId: 'call', conversationId: 'conversation-1', ready: true, sendText });
    const view = render(<MemoryRouter><InputArea onMessageAccepted={onMessageAccepted} /></MemoryRouter>);

    try {
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Continue this call' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send to call' }));
      await screen.findByText('Call interrupted');
      expect(onMessageAccepted).not.toHaveBeenCalled();
      expect(screen.getByRole('textbox')).toHaveValue('Continue this call');
      fireEvent.click(screen.getByRole('button', { name: 'Send to call' }));
      await waitFor(() => expect(onMessageAccepted).toHaveBeenCalledTimes(1));
      expect(sendText).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('textbox')).toHaveValue('');
    } finally { view.unmount(); voiceCallCoordinator.release(owner); }
  });

  it('uses the main composer for image-only Live input even while another task is running', async () => {
    const owner = {};
    const sendText = vi.fn().mockResolvedValue(undefined);
    const upload = vi.fn().mockResolvedValue({ mediaId: 'uploaded-image' });
    const services = useServicesMock();

    useServicesMock.mockReturnValue({ ...services, realtimeService: { uploadVoiceImage: upload } });

    useRunActivityMock.mockReturnValue({ ...useRunActivityMock(), isConversationWaiting: () => true });
    voiceCallCoordinator.acquire(owner, vi.fn());
    voiceCallCoordinator.setInput(owner, { sessionId: 'call', conversationId: 'conversation-1', ready: true, sendText });
    const view = render(<MemoryRouter><InputArea /></MemoryRouter>);

    try {
      const file = new File([new Uint8Array(64)], 'preview.png', { type: 'image/png' });
      fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files: [file] } });
      await waitFor(() => expect(view.container.querySelector('.attachments-container:not(.empty)')).toBeTruthy());
      fireEvent.click(screen.getByRole('button', { name: 'Send to call' }));
      await waitFor(() => expect(sendText).toHaveBeenCalledWith('', ['uploaded-image']));
      await waitFor(() => expect(view.container.querySelector('.attachments-container:not(.empty)')).toBeNull());

      expect(services.runChatService.sendMessageWithRunStream).not.toHaveBeenCalled();
      expect(useMessagesMock().addUserMessage).not.toHaveBeenCalled();
    } finally { view.unmount(); voiceCallCoordinator.release(owner); }
  });

  it('offers only model-supported reasoning and forwards the explicit choice', async () => {
    const model = 'openai/gpt-6-astra';

    useModelsMock.mockReturnValue({
      selectedModel: model, models: [model], setSelectedModel: vi.fn(),
      modelCatalog: [{ id: model, supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'] }],
    });
    const conversation = useConversationMock();

    useConversationMock.mockReturnValue({
      ...conversation, conversations: [{ id: 'conversation-1', model }],
      currentConversation: { ...conversation.currentConversation, model },
    });
    const services = useServicesMock();

    services.runChatService.sendMessageWithRunStream.mockResolvedValue({ text: 'ok', finalStatus: 'completed' });
    render(<InputArea />);
    fireEvent.click(screen.getByRole('button', { name: /gpt-6-astra.*default/i }));
    const effortOptions = screen.getAllByRole('radio');

    expect(effortOptions.map(option => option.textContent)).toEqual([
      'Default',
      'Low',
      'Medium',
      'High',
      'Extra high',
      'Max',
    ]);
    fireEvent.click(screen.getByRole('radio', { name: 'Max' }));
    fireEvent.change(screen.getByPlaceholderText('Type your message'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(services.runChatService.sendMessageWithRunStream).toHaveBeenCalled());

    expect(services.runChatService.sendMessageWithRunStream.mock.calls[0][2]).toMatchObject({
      model, settings: { reasoningEffort: 'max' },
    });
  });

  it.each([
    { currentId: 'conversation-1', expectedModel: 'ollama/shared' },
    { currentId: 'previous-chat', expectedModel: undefined },
  ])('sends an existing chat without substituting the cloud default when its sidebar entry is absent ($currentId)', async ({ currentId, expectedModel }) => {
    const local = 'ollama/shared';
    const cloud = 'ollama-cloud/shared';
    useModelsMock.mockReturnValue({ selectedModel: cloud, models: [local, cloud], setSelectedModel: vi.fn() });
    const context = useConversationMock();
    useConversationMock.mockReturnValue({
      ...context, conversations: [], currentConversation: { ...context.currentConversation, id: currentId, model: local },
    });
    const send = useServicesMock().runChatService.sendMessageWithRunStream;
    send.mockResolvedValue({ text: 'ok', finalStatus: 'completed' });
    render(<InputArea />);
    const trigger = screen.getByRole('button', { name: expectedModel ? /shared.*Ollama \(local\)/ : /Generation settings: Saved conversation model/ });
    fireEvent.click(trigger);
    expect(screen.getByRole('option', { name: /ollama-cloud\/shared/ })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    fireEvent.change(screen.getByPlaceholderText('Type your message'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0][1]).toBe('conversation-1');
    expect(send.mock.calls[0][2].model).toBe(expectedModel);
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('option', { name: /ollama-cloud\/shared/ }));
    await waitFor(() => expect(useServicesMock().conversationService.updateConversationModel)
      .toHaveBeenCalledWith('conversation-1', cloud));
  });

  it.each([
    { model: 'ollama-cloud/shared', otherSettings: { temperature: 0.2 } },
    { model: 'opencode/deepseek/shared', otherSettings: { temperature: 0.2 } },
    { model: 'opencode/deepseek/shared', otherSettings: {} },
    { model: 'togetherai/zai-org/shared', otherSettings: {} },
    { model: 'amazon/us.amazon.shared', otherSettings: {} },
  ])('clears an unsupported effort for $model and keeps $otherSettings', async ({ model, otherSettings }) => {
    useModelsMock.mockReturnValue({
      selectedModel: model, models: [model], setSelectedModel: vi.fn(), modelCatalog: [{ id: model }],
    });
    const context = useConversationMock();
    const conversation = { ...context.currentConversation, model, settings: { ...otherSettings, reasoningEffort: 'max' } };
    useConversationMock.mockReturnValue({ ...context, currentConversation: conversation, conversations: [conversation] });
    const send = useServicesMock().runChatService.sendMessageWithRunStream;
    send.mockResolvedValue({ text: 'ok', finalStatus: 'completed' });

    render(<InputArea />);
    fireEvent.change(screen.getByPlaceholderText('Type your message'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls[0][2].settings).toStrictEqual({ ...otherSettings, reasoningEffort: undefined });
  });

  it.each([
    {
      name: 'sends the selected assistant tools instead of Settings tools',
      enabledTools: { search_docs: false, open_url: true },
      assistant: { id: 'assistant-1', name: 'Research', model: 'openai/gpt-5.5', tools: [{ name: 'search_docs' }] },
      placeholder: 'Message Research',
      tools: ['search_docs'],
    },
    {
      name: 'sends no tools when the selected assistant has an empty allowlist',
      enabledTools: { open_url: true },
      assistant: { id: 'assistant-1', name: 'Research', model: 'openai/gpt-5.5', tools: [] },
      placeholder: 'Message Research',
      tools: [],
    },
    {
      name: 'sends Settings tools when no assistant is selected',
      enabledTools: { open_url: true, search_docs: false },
      assistant: null,
      placeholder: 'Type your message',
      tools: ['open_url'],
    },
    {
      name: 'omits tools when the selected assistant has no stored allowlist',
      enabledTools: { open_url: true },
      assistant: { id: 'assistant-1', name: 'Research', model: 'openai/gpt-5.5' },
      placeholder: 'Message Research',
      tools: undefined,
    },
    {
      name: 'omits tools while a selected assistant is still loading',
      enabledTools: { open_url: true },
      assistant: null,
      assistantId: 'assistant-1',
      placeholder: 'Type your message',
      tools: undefined,
    },
  ])('$name', async ({ enabledTools, assistant, assistantId, placeholder, tools }) => {
    useSettingsMock.mockReturnValue({
      settings: { instructions: '', enabledTools, streamingEnabled: true },
    });
    useAssistantMock.mockReturnValue({
      activeAssistantId: assistantId ?? assistant?.id ?? null,
      assistants: [],
      currentAssistant: assistant,
      resetActiveAssistant: vi.fn(),
    });
    const services = useServicesMock();

    services.runChatService.sendMessageWithRunStream.mockResolvedValue({ text: 'ok', finalStatus: 'completed' });

    render(<InputArea />);
    fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => expect(services.runChatService.sendMessageWithRunStream).toHaveBeenCalled());

    expect(services.runChatService.sendMessageWithRunStream.mock.calls[0][2].tools).toEqual(tools);
  });

  it('applies Interactive to one submitted message and keeps the request armed if the run cannot start', async () => {
    localStorage.setItem(interactivePreferenceKey('owner-a')!, 'on-request');
    const model = useModelsMock().selectedModel;
    useModelsMock.mockReturnValue({ ...useModelsMock(), modelCatalog: [{ id: model, supportsTools: true }] });
    const services = useServicesMock();
    services.toolService = { listTools: vi.fn().mockResolvedValue([{
      id: 'interactiveAnswers', provider: 'gaia-framework', functions: [{ name: 'present_ui' }],
    }]) };
    const send = services.runChatService.sendMessageWithRunStream;
    send.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ text: 'ok', runId: 'started', finalStatus: 'completed' });

    render(<InputArea />);
    const toggle = await screen.findByRole('button', { name: 'Interactive answer for this message' });
    const input = screen.getByPlaceholderText('Type your message');
    const sendButton = () => screen.getByRole('button', { name: 'Send message' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);
    fireEvent.change(input, { target: { value: 'Help me budget' } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(input).toHaveValue('Help me budget');
    fireEvent.click(sendButton());
    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'false'));
    expect(send.mock.calls[1][0]).toBe('Help me budget');
    expect(send.mock.calls[1][2].tools).toEqual(['present_ui']);
    fireEvent.change(input, { target: { value: 'Next' } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(send.mock.calls[2][2].tools).toEqual([]);
  });

  it('sends native image turns without inherited tools even when image tools are enabled in Settings', async () => {
    const model = 'google/gemini-3-pro-image';
    useConversationMock.mockReturnValue({
      ...useConversationMock(),
      currentConversation: { ...useConversationMock().currentConversation, model },
    });
    useModelsMock.mockReturnValue({
      selectedModel: model, models: [model], setSelectedModel: vi.fn(),
      modelCatalog: [{ id: model, supportsTools: false, supportsConversationalImageEditing: true }],
    });
    useSettingsMock.mockReturnValue({
      settings: { enabledTools: { generate_image: true, edit_image: true }, streamingEnabled: true },
    });
    const send = useServicesMock().runChatService.sendMessageWithRunStream;
    send.mockResolvedValue({ text: 'ok', finalStatus: 'completed' });

    render(<InputArea />);
    fireEvent.change(screen.getByPlaceholderText('Type your message'), { target: { value: 'Draw a sailboat' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls[0][2]).toMatchObject({ model, tools: [] });
  });

  it('keeps audio and the prompt across a video-only switch and submits once to a capable model', async () => {
    const modelCatalog = [
      { id: 'test/both', inputModalities: ['audio', 'video'] },
      { id: 'test/video', inputModalities: ['video'] },
    ];
    const baseConversation = useConversationMock();
    const select = (model: string) => {
      useModelsMock.mockReturnValue({ models: modelCatalog.map(item => item.id), modelCatalog, setSelectedModel: vi.fn() });
      const conversation = { id: 'conversation-1', model };
      useConversationMock.mockReturnValue({ ...baseConversation, currentConversation: conversation, conversations: [conversation] });
    };
    const send = useServicesMock().runChatService.sendMessageWithRunStream;
    send.mockResolvedValue({
      runId: 'run-1', conversationId: 'conversation-1', finalStatus: 'completed',
      text: 'Done', content: [{ type: 'text', text: 'Done' }], reasoningText: '', result: null,
    });
    select('test/both');
    const view = render(<InputArea />);
    const prompt = screen.getByRole('textbox');
    expect(screen.getByRole('button', { name: 'Record audio' })).toBeEnabled();
    fireEvent.change(prompt, { target: { value: 'What is that sound?' } });
    fireEvent.change(view.container.querySelector('input[type=file]')!, { target: {
      files: [new File(['test'], 'test.wav', { type: 'audio/x-wav' })],
    } });
    await waitFor(() => expect(view.container.querySelector('.attachments-container:not(.empty)')).toBeTruthy());

    select('test/video');
    view.rerender(<InputArea />);
    expect(screen.queryByRole('button', { name: 'Record audio' })).toBeNull();
    expect(prompt).toHaveAccessibleDescription(/this model can’t read audio/i);
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    fireEvent.keyPress(prompt, { key: 'Enter', charCode: 13 });
    expect(send).not.toHaveBeenCalled();
    expect(prompt).toHaveValue('What is that sound?');

    select('test/both');
    view.rerender(<InputArea />);
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0][2]).toMatchObject({
      model: 'test/both',
      images: [{ type: 'audio/wav', data: 'data:audio/wav;base64,dGVzdA==' }],
    });
    await waitFor(() => expect(prompt).toHaveValue(''));
  });

  it('preserves six videos during a switch to a stricter model and sends them on switching back', async () => {
    let selectedModel = 'test/large';
    const modelCatalog = [
      { id: 'test/large', inputModalities: ['video'], inputLimits: { maxAttachments: 20 } },
      { id: 'test/small', inputModalities: ['video'], inputLimits: { maxAttachments: 10, maxVideos: 5 } },
    ];
    useModelsMock.mockImplementation(() => ({
      selectedModel, models: modelCatalog.map(item => item.id), modelCatalog, setSelectedModel: vi.fn(),
    }));
    const conversation = useConversationMock();
    useConversationMock.mockImplementation(() => ({
      ...conversation,
      currentConversation: { id: 'conversation-1', model: selectedModel },
      conversations: [{ id: 'conversation-1', model: selectedModel }],
    }));
    const send = useServicesMock().runChatService.sendMessageWithRunStream;
    send.mockResolvedValue({
      runId: 'run-1', conversationId: 'conversation-1', finalStatus: 'completed',
      text: 'Done', content: [{ type: 'text', text: 'Done' }], reasoningText: '', result: null,
    });
    const view = render(<InputArea />);
    const prompt = screen.getByRole('textbox');
    const files = Array.from({ length: 6 }, (_, i) => new File([String(i)], i + '.mp4', { type: 'video/mp4' }));
    fireEvent.change(prompt, { target: { value: 'List the colors' } });
    fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files } });
    await screen.findByText('6 of 20 attachments');

    selectedModel = 'test/small';
    view.rerender(<InputArea />);
    expect(prompt).toHaveAccessibleDescription(/up to 5 videos/i);
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    fireEvent.keyPress(prompt, { key: 'Enter', charCode: 13 });
    expect(send).not.toHaveBeenCalled();

    selectedModel = 'test/large';
    view.rerender(<InputArea />);
    expect(prompt).toHaveValue('List the colors');
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0][2].images).toHaveLength(6);
    await waitFor(() => expect(prompt).toHaveValue(''));
  });

  it('keeps the MP4 and prompt when the selected model cannot read video', async () => {
    let model = 'google/video';
    useModelsMock.mockImplementation(() => ({
      selectedModel: model, models: ['google/video', 'text/only'], setSelectedModel: vi.fn(),
      modelCatalog: [{ id: 'google/video', inputModalities: ['text', 'video'] }, { id: 'text/only' }],
    }));
    useConversationMock.mockReturnValue({ ...useConversationMock(), activeConversationId: null, currentConversation: null });
    const view = render(<InputArea />);
    const prompt = view.container.querySelector('textarea')!;
    fireEvent.change(prompt, { target: { value: 'Describe this clip' } });
    const clip = new File(['test'], 'clip.mp4', { type: 'video/mp4' });
    fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files: [clip] } });

    await waitFor(() => expect(view.container.querySelector('.attachments-container:not(.empty)')).toBeTruthy());
    model = 'text/only';
    view.rerender(<InputArea />);

    expect(prompt).toHaveAccessibleDescription(/this model can’t read video/i);
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    expect(prompt).toHaveValue('Describe this clip');
    model = 'google/video';
    view.rerender(<InputArea />);

    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
    expect(prompt).not.toHaveAttribute('aria-describedby');
    expect(view.container.querySelector('.attachments-container:not(.empty)')).toBeTruthy();
  });

  it('reacts to a Settings default-model change while composing a new conversation', () => {
    let selectedModel = 'openai/gpt-5.5';

    useModelsMock.mockImplementation(() => ({
      selectedModel,
      models: ['openai/gpt-5.5', 'openai/gpt-5.6-sol'],
      setSelectedModel: vi.fn(),
    }));
    useConversationMock.mockReturnValue({
      activeConversationId: null,
      addConversation: vi.fn(),
      conversations: [],
      currentConversation: null,
      updateConversation: vi.fn(),
      markConversationActivity: vi.fn(),
    });

    const { rerender } = render(<InputArea />);

    expect(screen.getByRole('button', { name: /gpt-5\.5/i })).toBeInTheDocument();

    selectedModel = 'openai/gpt-5.6-sol';
    rerender(<InputArea />);

    expect(screen.getByRole('button', { name: /gpt-5\.6-sol/i })).toBeInTheDocument();
  });

  it('updates the shared default when the draft model selector changes', () => {
    const setSelectedModel = vi.fn();
    const updateConversationService = vi.fn();

    useModelsMock.mockReturnValue({
      selectedModel: 'openai/gpt-5.5',
      models: ['openai/gpt-5.5', 'openai/gpt-5.6-sol'],
      setSelectedModel,
    });
    useConversationMock.mockReturnValue({
      activeConversationId: null,
      addConversation: vi.fn(),
      conversations: [],
      currentConversation: null,
      updateConversation: vi.fn(),
      markConversationActivity: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      conversationService: { updateConversationModel: updateConversationService },
      runChatService: {
        sendMessageWithRunStream: vi.fn(),
        cancelRun: vi.fn(),
      },
    });

    render(<InputArea />);
    fireEvent.click(screen.getByRole('button', { name: /gpt-5\.5/i }));
    fireEvent.click(screen.getByRole('option', { name: /openai\/gpt-5\.6-sol/i }));

    expect(setSelectedModel).toHaveBeenCalledWith('openai/gpt-5.6-sol');
    expect(updateConversationService).not.toHaveBeenCalled();
  });

  it('updates only the active conversation when its model selector changes', async () => {
    const setSelectedModel = vi.fn();
    const updateConversationService = vi.fn().mockResolvedValue(undefined);
    const updateConversation = vi.fn();

    useModelsMock.mockReturnValue({
      selectedModel: 'openai/gpt-5.6-sol',
      models: ['openai/gpt-5.5', 'openai/gpt-5.6-sol'],
      setSelectedModel,
    });
    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      setActiveConversation: vi.fn(),
      addConversation: vi.fn(),
      conversations: [{ id: 'conversation-1', model: 'openai/gpt-5.5' }],
      currentConversation: {
        id: 'conversation-1',
        title: 'Existing conversation',
        model: 'openai/gpt-5.5',
        instructions: 'Existing instructions',
      },
      updateConversation,
      markConversationActivity: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      conversationService: { updateConversationModel: updateConversationService },
      runChatService: {
        sendMessageWithRunStream: vi.fn(),
        cancelRun: vi.fn(),
      },
    });

    render(<InputArea />);
    fireEvent.click(screen.getByRole('button', { name: /gpt-5\.5/i }));
    fireEvent.click(screen.getByRole('option', { name: /openai\/gpt-5\.6-sol/i }));

    await waitFor(() => {
      expect(updateConversationService).toHaveBeenCalledWith(
        'conversation-1',
        'openai/gpt-5.6-sol',
      );
    });

    expect(updateConversation).toHaveBeenCalledWith(
      'conversation-1',
      'Existing conversation',
      'openai/gpt-5.6-sol',
      'Existing instructions',
    );
    expect(setSelectedModel).not.toHaveBeenCalled();
  });

  it.each([true, false])('shows a stop button and marks the active run cancelling while waiting (Run status shown=%s)', async showRunStatusAndDuration => {
    useSettingsMock.mockReturnValue({ settings: { streamingEnabled: true, showRunStatusAndDuration } });
    const cancelRun = vi.fn().mockResolvedValue({ runId: 'run-1', status: 'cancelling' });
    const markPendingRunCancelling = vi.fn();

    useServicesMock.mockReturnValue({
      conversationService: {
        updateConversation: vi.fn(),
      },
      runChatService: {
        sendMessageWithRunStream: vi.fn(),
        cancelRun,
      },
    });
    useRunActivityMock.mockReturnValue({
      pendingRuns: new Map([
        ['conversation-1', { conversationId: 'conversation-1', runId: 'run-1', createdAt: '2026-04-12T00:00:00.000Z', recoveryState: 'attached' }],
      ]),
      registerPendingRun: vi.fn(),
      markPendingRunCancelling,
      clearPendingRun: vi.fn(),
      isConversationWaiting: () => true,
    });

    render(<InputArea />);

    const stopButton = screen.getByRole('button', { name: 'Stop response' });

    fireEvent.click(stopButton);

    expect(cancelRun).toHaveBeenCalledWith('run-1');
    await waitFor(() => {
      expect(markPendingRunCancelling).toHaveBeenCalledWith('conversation-1', 'run-1');
    });
  });

  it.each([true, false])('disables the stop button while the active run is already cancelling (Run status shown=%s)', showRunStatusAndDuration => {
    useSettingsMock.mockReturnValue({ settings: { streamingEnabled: true, showRunStatusAndDuration } });
    const cancelRun = vi.fn().mockResolvedValue({ runId: 'run-1', status: 'cancelling' });

    useServicesMock.mockReturnValue({
      conversationService: {
        updateConversation: vi.fn(),
      },
      runChatService: {
        sendMessageWithRunStream: vi.fn(),
        cancelRun,
      },
    });
    useRunActivityMock.mockReturnValue({
      pendingRuns: new Map([
        ['conversation-1', {
          conversationId: 'conversation-1',
          runId: 'run-1',
          createdAt: '2026-04-12T00:00:00.000Z',
          recoveryState: 'attached',
          statusDetail: 'cancelling',
        }],
      ]),
      registerPendingRun: vi.fn(),
      markPendingRunCancelling: vi.fn(),
      clearPendingRun: vi.fn(),
      isConversationWaiting: () => true,
    });

    render(<InputArea />);

    expect(screen.getByRole('button', { name: 'Stop response' })).toBeDisabled();
    expect(cancelRun).not.toHaveBeenCalled();
  });

  it('disables sending when the input is empty', () => {
    render(<InputArea />);

    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
  });

  it('removes the assistant placeholder and records a system failure when run intake fails', async () => {
    const discardStreamingAssistantMessage = vi.fn();
    const addRunFailure = vi.fn();
    const clearPendingRun = vi.fn();

    useMessagesMock.mockReturnValue({
      addStreamingAssistantMessage: vi.fn(),
      addUserMessage: vi.fn(),
      reconcileUserMessageIdentity: vi.fn(),
      updateStreamingAssistantMessage: vi.fn(),
      updateStreamingAssistantContentItem: vi.fn(),
      removeStreamingFlagFromAssistantMessage: vi.fn(),
      completeStreamingAssistantMessage: vi.fn(),
      updateStreamingAssistantReasoning: vi.fn(),
      discardStreamingAssistantMessage,
      addRunFailure,
    });
    useServicesMock.mockReturnValue({
      conversationService: {
        updateConversation: vi.fn(),
      },
      runChatService: {
        sendMessageWithRunStream: vi.fn().mockRejectedValue(new Error('Failed to create run: 422')),
        cancelRun: vi.fn(),
      },
    });
    useRunActivityMock.mockReturnValue({
      pendingRuns: new Map(),
      registerPendingRun: vi.fn(),
      markPendingRunCancelling: vi.fn(),
      clearPendingRun,
      isConversationWaiting: () => false,
    });

    render(<InputArea />);
    fireEvent.change(screen.getByPlaceholderText('Type your message'), {
      target: { value: 'Hello there' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(discardStreamingAssistantMessage).toHaveBeenCalledWith('conversation-1');
      expect(addRunFailure).toHaveBeenCalledWith(
        'conversation-1',
        expect.objectContaining({
          message: 'GAIA could not complete this response. Please try again.',
          retryDraft: 'Hello there',
        }),
      );
    });

    expect(clearPendingRun).toHaveBeenCalledWith('conversation-1');
  });

  it('reconciles the optimistic user message with the persisted Run trigger message', async () => {
    const reconcileUserMessageIdentity = vi.fn();
    const sendMessageWithRunStream = vi.fn().mockImplementation(async (_message, _conversationId, _options, handlers) => {
      await handlers.onRunCreated?.('run-1', 'conversation-1', 'user-message-1');
      return {
        runId: 'run-1',
        conversationId: 'conversation-1',
        resultMessageId: 'assistant-message-1',
        content: [{ type: 'text', text: 'Hello back' }],
        text: 'Hello back',
        reasoningText: '',
        finalStatus: 'completed',
        result: {
          runId: 'run-1',
          status: 'completed',
          message: { id: 'assistant-message-1', sequence: 2, content: [{ type: 'text', text: 'Hello back' }] },
        },
      };
    });

    useMessagesMock.mockReturnValue({
      addStreamingAssistantMessage: vi.fn(),
      addUserMessage: vi.fn(),
      reconcileUserMessageIdentity,
      updateStreamingAssistantMessage: vi.fn(),
      updateStreamingAssistantContentItem: vi.fn(),
      removeStreamingFlagFromAssistantMessage: vi.fn(),
      completeStreamingAssistantMessage: vi.fn(),
      updateStreamingAssistantReasoning: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      conversationService: { updateConversation: vi.fn() },
      runChatService: {
        sendMessageWithRunStream,
        cancelRun: vi.fn(),
      },
    });

    render(<InputArea />);
    fireEvent.change(screen.getByPlaceholderText('Type your message'), {
      target: { value: 'Hello there' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(reconcileUserMessageIdentity).toHaveBeenCalledWith(
        'Hello there',
        'conversation-1',
        'user-message-1',
      );
    });
  });

  it('updates streamed assistant text by content item id', async () => {
    const updateStreamingAssistantMessage = vi.fn();
    const sendMessageWithRunStream = vi.fn().mockImplementation(async (_message, _conversationId, _options, handlers) => {
      await handlers.onMessageDelta?.('Hel', { contentItemId: 'gaia_text_1' }, 2);
      await handlers.onMessageDelta?.('lo', { contentItemId: 'gaia_text_1' }, 3);

      return {
        runId: 'run-1',
        conversationId: 'conversation-1',
        resultMessageId: null,
        content: [],
        text: 'Hello',
        reasoningText: '',
        finalStatus: 'waiting_for_approval',
        result: null,
      };
    });

    useMessagesMock.mockReturnValue({
      addStreamingAssistantMessage: vi.fn(),
      addUserMessage: vi.fn(),
      updateStreamingAssistantMessage,
      updateStreamingAssistantContentItem: vi.fn(),
      removeStreamingFlagFromAssistantMessage: vi.fn(),
      completeStreamingAssistantMessage: vi.fn(),
      updateStreamingAssistantReasoning: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      conversationService: {
        updateConversation: vi.fn(),
      },
      runChatService: {
        sendMessageWithRunStream,
        cancelRun: vi.fn().mockResolvedValue(undefined),
      },
    });

    render(<InputArea />);

    fireEvent.change(screen.getByPlaceholderText('Type your message'), {
      target: { value: 'Hello there' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(updateStreamingAssistantMessage).toHaveBeenLastCalledWith(
        'conversation-1',
        'Hello',
        { contentType: 'text', contentItemId: 'gaia_text_1', receivedSequence: 3 },
      );
    });
  });

  it('updates streamed reasoning by content item id', async () => {
    const updateStreamingAssistantContentItem = vi.fn();
    const updateStreamingAssistantReasoning = vi.fn();
    const sendMessageWithRunStream = vi.fn().mockImplementation(async (_message, _conversationId, _options, handlers) => {
      await handlers.onReasoningDelta?.('Think', { contentItemId: 'gaia_reasoning_1' }, 2);
      await handlers.onReasoningDelta?.('ing', { contentItemId: 'gaia_reasoning_1' }, 3);

      return {
        runId: 'run-1',
        conversationId: 'conversation-1',
        resultMessageId: null,
        content: [],
        text: '',
        reasoningText: '',
        finalStatus: 'waiting_for_approval',
        result: null,
      };
    });

    useMessagesMock.mockReturnValue({
      addStreamingAssistantMessage: vi.fn(),
      addUserMessage: vi.fn(),
      updateStreamingAssistantMessage: vi.fn(),
      updateStreamingAssistantContentItem,
      removeStreamingFlagFromAssistantMessage: vi.fn(),
      completeStreamingAssistantMessage: vi.fn(),
      updateStreamingAssistantReasoning,
    });
    useServicesMock.mockReturnValue({
      conversationService: {
        updateConversation: vi.fn(),
      },
      runChatService: {
        sendMessageWithRunStream,
        cancelRun: vi.fn().mockResolvedValue(undefined),
      },
    });

    render(<InputArea />);

    fireEvent.change(screen.getByPlaceholderText('Type your message'), {
      target: { value: 'Reason please' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(updateStreamingAssistantContentItem).toHaveBeenLastCalledWith(
        'conversation-1',
        { type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'Thinking' },
        { receivedSequence: 3 },
      );
    });

    expect(updateStreamingAssistantReasoning).not.toHaveBeenCalled();
  });

  it('shows explicit parent progress during work and retains it in the final message with diagnostics hidden', async () => {
    const actions = useMessagesMock();
    const services = useServicesMock();
    const progress = { type: 'intermediate_text' as const, contentItemId: 'subagent_update_milestone', text: 'Worker checked the schema.' };
    const final = { type: 'text' as const, text: 'The schema fix is verified.' };

    services.runChatService.sendMessageWithRunStream.mockImplementation(async (_message: unknown, _conversationId: unknown, _options: unknown, handlers: RunChatStreamHandlers) => {
      await handlers.onIntermediateMessageDelta?.(progress.text, { ...progress, delta: progress.text }, 10);
      await handlers.onIntermediateMessageDelta?.('Diagnostic', { contentItemId: 'provider-intermediate', text: 'Diagnostic' }, 11);
      await handlers.onMessageCompleted?.({ message: { id: 'saved', content: [progress, final] } });

      return { runId: 'run', finalStatus: 'completed', content: [progress, final], result: { message: { id: 'saved', content: [progress, final] } } };
    });
    render(<InputArea />);
    fireEvent.change(screen.getByPlaceholderText('Type your message'), { target: { value: 'Check the schema' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(actions.completeStreamingAssistantMessage).toHaveBeenCalled());

    expect(actions.updateStreamingAssistantMessage).toHaveBeenCalledWith('conversation-1', progress.text,
      { contentType: 'intermediate_text', contentItemId: progress.contentItemId, receivedSequence: 10 });
    expect(actions.updateStreamingAssistantMessage).not.toHaveBeenCalledWith('conversation-1', 'Diagnostic', expect.anything());
    expect(actions.completeStreamingAssistantMessage).toHaveBeenCalledWith([progress, final], 'conversation-1', { messageId: 'saved' });
  });

  it('passes SSE sequences into REST run content item updates', async () => {
    const updateStreamingAssistantMessage = vi.fn();
    const updateStreamingAssistantContentItem = vi.fn();
    const sendMessageWithRunStream = vi.fn().mockImplementation(async (_message, _conversationId, _options, handlers) => {
      await handlers.onIntermediateMessageDelta?.('Working', { contentItemId: 'gaia_intermediate_1' }, 10);
      await handlers.onToolInvocationUpdated?.({
        type: 'tool_invocation',
        toolInvocationId: 'tool-1',
        contentItemId: 'tool-content-1',
        toolId: 'weather',
        functionName: 'get_current_weather',
        status: 'started',
      }, {}, 11);
      await handlers.onReasoningDone?.('Thought done', { contentItemId: 'gaia_reasoning_1' }, 12);
      await handlers.onMessageDelta?.('Done', { contentItemId: 'gaia_text_1' }, 13);

      return {
        runId: 'run-1',
        conversationId: 'conversation-1',
        resultMessageId: null,
        content: [],
        text: 'Done',
        reasoningText: '',
        finalStatus: 'waiting_for_approval',
        result: null,
      };
    });

    useSettingsMock.mockReturnValue({
      settings: {
        instructions: '',
        enabledTools: {},
        streamingEnabled: true,
        showIntermediateMessages: true,
        showToolInvocations: true,
        showReasoningText: true,
      },
    });
    useMessagesMock.mockReturnValue({
      addStreamingAssistantMessage: vi.fn(),
      addUserMessage: vi.fn(),
      updateStreamingAssistantMessage,
      updateStreamingAssistantContentItem,
      removeStreamingFlagFromAssistantMessage: vi.fn(),
      completeStreamingAssistantMessage: vi.fn(),
      updateStreamingAssistantReasoning: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      conversationService: {
        updateConversation: vi.fn(),
      },
      runChatService: {
        sendMessageWithRunStream,
        cancelRun: vi.fn().mockResolvedValue(undefined),
      },
    });

    render(<InputArea />);

    fireEvent.change(screen.getByPlaceholderText('Type your message'), {
      target: { value: 'Run stream' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(updateStreamingAssistantMessage).toHaveBeenCalledWith(
        'conversation-1',
        'Working',
        { contentType: 'intermediate_text', contentItemId: 'gaia_intermediate_1', receivedSequence: 10 },
      );
      expect(updateStreamingAssistantContentItem).toHaveBeenCalledWith(
        'conversation-1',
        expect.objectContaining({ type: 'tool_invocation', contentItemId: 'tool-content-1' }),
        { receivedSequence: 11 },
      );
      expect(updateStreamingAssistantContentItem).toHaveBeenCalledWith(
        'conversation-1',
        { type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'Thought done' },
        { receivedSequence: 12 },
      );
      expect(updateStreamingAssistantMessage).toHaveBeenCalledWith(
        'conversation-1',
        'Done',
        { contentType: 'text', contentItemId: 'gaia_text_1', receivedSequence: 13 },
      );
    });
  });

  it('passes the completed message sequence into conversation activity updates', async () => {
    const markConversationActivity = vi.fn();
    const sendMessageWithRunStream = vi.fn().mockImplementation(async (_message, _conversationId, _options, handlers) => {
      await handlers.onMessageCompleted?.({
        message: {
          id: 'assistant-message-1',
          content: [{ type: 'text', text: 'done' }],
        },
      }, 307);

      return {
        runId: 'run-1',
        conversationId: 'conversation-1',
        resultMessageId: 'assistant-message-1',
        content: [{ type: 'text', text: 'done' }],
        text: 'done',
        reasoningText: '',
        finalStatus: 'completed',
        result: {
          runId: 'run-1',
          status: 'completed',
          message: { id: 'assistant-message-1', sequence: 7, content: [{ type: 'text', text: 'done' }] },
        },
      };
    });

    useServicesMock.mockReturnValue({
      conversationService: {
        updateConversation: vi.fn(),
      },
      runChatService: {
        sendMessageWithRunStream,
        cancelRun: vi.fn().mockResolvedValue(undefined),
      },
    });
    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      setActiveConversation: vi.fn(),
      addConversation: vi.fn(),
      conversations: [{ id: 'conversation-1', model: 'openai/gpt-5.5' }],
      currentConversation: { id: 'conversation-1', model: 'openai/gpt-5.5', instructions: '', title: 'Test' },
      updateConversation: vi.fn(),
      markConversationActivity,
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });

    render(<InputArea />);

    fireEvent.change(screen.getByPlaceholderText('Type your message'), {
      target: { value: 'Hello there' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(sendMessageWithRunStream).toHaveBeenCalled();
      expect(markConversationActivity).toHaveBeenLastCalledWith(
        'conversation-1',
        'assistant_message',
        undefined,
        7,
      );
    });
  });

  it('does not mark a background conversation as read when another conversation is active', async () => {
    const markConversationRead = vi.fn();
    const sendMessageWithRunStream = vi.fn().mockImplementation(async (_message, _conversationId, _options, handlers) => {
      await handlers.onMessageCompleted?.({
        message: {
          id: 'assistant-message-1',
          content: [{ type: 'text', text: 'done' }],
        },
      }, 307);

      return {
        runId: 'run-1',
        conversationId: 'conversation-1',
        resultMessageId: 'assistant-message-1',
        content: [{ type: 'text', text: 'done' }],
        text: 'done',
        reasoningText: '',
        finalStatus: 'completed',
        result: {
          runId: 'run-1',
          status: 'completed',
          message: { id: 'assistant-message-1', sequence: 7, content: [{ type: 'text', text: 'done' }] },
        },
      };
    });

    useServicesMock.mockReturnValue({
      conversationService: {
        updateConversation: vi.fn(),
      },
      runChatService: {
        sendMessageWithRunStream,
        cancelRun: vi.fn().mockResolvedValue(undefined),
      },
    });
    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      setActiveConversation: vi.fn(),
      addConversation: vi.fn(),
      conversations: [{ id: 'conversation-1', model: 'openai/gpt-5.5' }],
      currentConversation: { id: 'conversation-1', model: 'openai/gpt-5.5', instructions: '', title: 'Test' },
      updateConversation: vi.fn(),
      markConversationActivity: vi.fn(),
      markConversationRead,
      isConversationActive: () => false,
    });

    render(<InputArea />);

    fireEvent.change(screen.getByPlaceholderText('Type your message'), {
      target: { value: 'Hello there' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(sendMessageWithRunStream).toHaveBeenCalled();
    });

    expect(markConversationRead).not.toHaveBeenCalled();
  });

  it('finalizes the assistant message on message.completed before the run settles', async () => {
    let resolveResult: ((value: any) => void) | undefined;
    const completeStreamingAssistantMessage = vi.fn();
    const clearPendingRun = vi.fn();
    const sendMessageWithRunStream = vi.fn().mockImplementation(async (_message, _conversationId, _options, handlers) => {
      await handlers.onMessageCompleted?.({
        message: {
          id: 'assistant-message-1',
          content: [{ type: 'text', text: 'done early' }],
        },
      }, 307);

      return new Promise((resolve) => {
        resolveResult = resolve;
      });
    });

    useMessagesMock.mockReturnValue({
      addStreamingAssistantMessage: vi.fn(),
      addUserMessage: vi.fn(),
      updateStreamingAssistantMessage: vi.fn(),
      removeStreamingFlagFromAssistantMessage: vi.fn(),
      completeStreamingAssistantMessage,
      updateStreamingAssistantReasoning: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      conversationService: {
        updateConversation: vi.fn(),
      },
      runChatService: {
        sendMessageWithRunStream,
        cancelRun: vi.fn().mockResolvedValue(undefined),
      },
    });
    useRunActivityMock.mockReturnValue({
      pendingRuns: new Map(),
      registerPendingRun: vi.fn(),
      clearPendingRun,
      isConversationWaiting: () => false,
    });

    render(<InputArea />);

    fireEvent.change(screen.getByPlaceholderText('Type your message'), {
      target: { value: 'Hello there' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(completeStreamingAssistantMessage).toHaveBeenCalledWith(
        [{ type: 'text', text: 'done early' }],
        'conversation-1',
        { messageId: 'assistant-message-1' },
      );
    });

    expect(clearPendingRun).not.toHaveBeenCalled();
    expect(sendMessageWithRunStream).toHaveBeenCalled();

    resolveResult?.({
      runId: 'run-1',
      conversationId: 'conversation-1',
      resultMessageId: 'assistant-message-1',
      content: [{ type: 'text', text: 'done early' }],
      text: 'done early',
      reasoningText: '',
      finalStatus: 'completed',
      result: {
        runId: 'run-1',
        status: 'completed',
        message: { id: 'assistant-message-1', sequence: 7, content: [{ type: 'text', text: 'done early' }] },
      },
    });

    await waitFor(() => {
      expect(clearPendingRun).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    { imageOnly: false, savedReference: false, hiddenOnly: false },
    { imageOnly: true, savedReference: false, hiddenOnly: false },
    { imageOnly: true, savedReference: true, hiddenOnly: false },
    { imageOnly: true, savedReference: false, hiddenOnly: true },
    { imageOnly: true, savedReference: false, hiddenOnly: false, cancelled: true },
    { imageOnly: true, savedReference: false, hiddenOnly: true, cancelled: true },
    { imageOnly: true, savedReference: false, hiddenOnly: true, sourceOnly: true },
    { imageOnly: true, savedReference: false, hiddenOnly: true, sourceOnly: true, cancelled: true },
  ])('preserves terminal image results without text-only attachment retries (%j)', async ({ imageOnly, savedReference, hiddenOnly, cancelled = false, sourceOnly = false }) => {
    const webSources = { version: 1, entries: [{ sourceRef: 'saved', toolInvocationId: 'lookup', url: 'https://example.com',
        observedKind: 'search_result', observedAt: '2026-10-20T12:00:00Z', citedInAnswer: false }] };

    useSettingsMock.mockReturnValue({ settings: { streamingEnabled: true, showToolInvocations: false } });

    const discardStreamingAssistantMessage = vi.fn();
    const imageContent = [{ type: 'tool_invocation', toolInvocationId: 'image-tool', toolId: 'images',
      functionName: hiddenOnly ? 'lookup' : 'edit_image', status: 'completed', displayResult: { value: { images: [{ type: 'image', mediaId: 'saved-image' }] } } }];
    const completeStreamingAssistantMessage = vi.fn();
    const markRunAssistantMessageIncomplete = vi.fn();
    const addRunFailure = vi.fn();
    const sendMessageWithRunStream = vi.fn().mockImplementation(async (_message, _conversationId, _options, handlers) => {
      await handlers.onRunCreated?.('run-1', 'conversation-1', 'user-message-1');

      if (hiddenOnly) await handlers.onMessageCompleted?.({ message: { id: 'hidden-message', content: imageContent } });

      if (!imageOnly) await handlers.onMessageCompleted?.({
        message: {
          id: 'assistant-message-1',
          content: [{ type: 'text', text: 'Visible but not durable' }],
        },
      });

      return {
        runId: 'run-1',
        conversationId: 'conversation-1',
        resultMessageId: 'assistant-message-1',
        content: imageOnly ? imageContent : [],
        ...(sourceOnly ? { webSources } : {}),
        text: imageOnly ? '' : 'Visible but not durable',
        reasoningText: '',
        finalStatus: cancelled ? 'cancelled' : 'failed',
        result: null,
        terminalPayload: {
          code: 'provider_timeout',
          error: 'The model provider did not respond in time. Please try again.',
          retryable: true,
        },
      };
    });

    useMessagesMock.mockReturnValue({
      addStreamingAssistantMessage: vi.fn(),
      addUserMessage: vi.fn(),
      reconcileUserMessageIdentity: vi.fn(),
      associateRunWithMessages: vi.fn(),
      updateStreamingAssistantMessage: vi.fn(),
      updateStreamingAssistantContentItem: vi.fn(),
      removeStreamingFlagFromAssistantMessage: vi.fn(),
      completeStreamingAssistantMessage,
      markRunAssistantMessageIncomplete,
      updateStreamingAssistantReasoning: vi.fn(),
      addRunFailure,
      discardStreamingAssistantMessage,
      clearRunFailure: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      conversationService: { updateConversation: vi.fn() },
      runChatService: { sendMessageWithRunStream, cancelRun: vi.fn() },
      mediaService: { getMedia: vi.fn().mockResolvedValue({ id: 'saved-reference', type: 'image', mimeType: 'image/png', signedUrl: '/source.png' }) },
    });

    render(savedReference
      ? <MemoryRouter initialEntries={[{ pathname: '/', state: { imageEditMediaId: 'saved-reference' } }]}><InputArea /></MemoryRouter>
      : <InputArea />);

    if (savedReference) await screen.findByText('1 image selected');

    fireEvent.change(screen.getByPlaceholderText('Type your message'), {
      target: { value: 'Hello there' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      if (sourceOnly) {
        expect(discardStreamingAssistantMessage).not.toHaveBeenCalled();
        expect(completeStreamingAssistantMessage).toHaveBeenCalledWith([], 'conversation-1',
          expect.objectContaining({ webSources, ...(cancelled ? {} : { isIncomplete: true }) }));
      } else if (hiddenOnly) {
        expect(discardStreamingAssistantMessage).toHaveBeenCalledWith('conversation-1');
        expect(completeStreamingAssistantMessage).not.toHaveBeenCalled();
      } else if (imageOnly) {
        expect(completeStreamingAssistantMessage).toHaveBeenCalledWith(imageContent, 'conversation-1',
          expect.objectContaining({ messageId: 'assistant-message-1', ...(cancelled ? {} : { isIncomplete: true }) }));
      } else {
        expect(markRunAssistantMessageIncomplete).toHaveBeenCalledWith('conversation-1', 'run-1', 'assistant-message-1');
      }

      if (cancelled) expect(addRunFailure).not.toHaveBeenCalled();
      else expect(addRunFailure).toHaveBeenCalledWith(
        'conversation-1',
        expect.objectContaining({ runId: 'run-1', code: 'provider_timeout' }),
      );

      if (savedReference) {
        expect(sendMessageWithRunStream.mock.calls[0][2].imageMediaIds).toEqual(['saved-reference']);
        expect(addRunFailure.mock.calls[0][1]).not.toHaveProperty('retryDraft');
      }
    });
  });

  it.each(['canonical', 'retained'] as const)('reconciles completed REST run content with %s metadata after message.completed', async metadataLocation => {
    const webSources = { version: 1, entries: [{ sourceRef: 'saved', toolInvocationId: 'lookup', url: 'https://example.com',
        observedKind: 'search_result', observedAt: '2026-10-20T12:00:00Z', citedInAnswer: true }] };
    const completeStreamingAssistantMessage = vi.fn();
    const sendMessageWithRunStream = vi.fn().mockImplementation(async (_message, _conversationId, _options, handlers) => {
      await handlers.onMessageCompleted?.({
        message: {
          id: 'assistant-message-1',
          content: [
            { type: 'tool_invocation', toolInvocationId: 'tool-1', contentItemId: 'tool-content-1', toolId: 'weather', functionName: 'get_current_weather', status: 'completed' },
            { type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'Late live reasoning' },
            { type: 'text', contentItemId: 'gaia_text_1', text: 'done early' },
          ],
        },
      }, 307);

      return {
        runId: 'run-1',
        conversationId: 'conversation-1',
        resultMessageId: 'assistant-message-1',
        content: [
          { type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'Canonical reasoning' },
          { type: 'tool_invocation', toolInvocationId: 'tool-1', contentItemId: 'tool-content-1', toolId: 'weather', functionName: 'get_current_weather', status: 'completed' },
          { type: 'text', contentItemId: 'gaia_text_1', text: 'canonical final' },
        ],
        text: 'canonical final',
        reasoningText: '',
        finalStatus: 'completed',
        ...(metadataLocation === 'retained' ? { webSources } : {}),
        result: {
          runId: 'run-1',
          status: 'completed',
          message: {
            id: 'assistant-message-1',
            sequence: 7,
            ...(metadataLocation === 'canonical' ? { webSources } : {}),
            content: [
              { type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'Canonical reasoning' },
              { type: 'tool_invocation', toolInvocationId: 'tool-1', contentItemId: 'tool-content-1', toolId: 'weather', functionName: 'get_current_weather', status: 'completed' },
              { type: 'text', contentItemId: 'gaia_text_1', text: 'canonical final' },
            ],
          },
        },
      };
    });

    useMessagesMock.mockReturnValue({
      addStreamingAssistantMessage: vi.fn(),
      addUserMessage: vi.fn(),
      updateStreamingAssistantMessage: vi.fn(),
      updateStreamingAssistantContentItem: vi.fn(),
      removeStreamingFlagFromAssistantMessage: vi.fn(),
      completeStreamingAssistantMessage,
      updateStreamingAssistantReasoning: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      conversationService: {
        updateConversation: vi.fn(),
      },
      runChatService: {
        sendMessageWithRunStream,
        cancelRun: vi.fn().mockResolvedValue(undefined),
      },
    });

    render(<InputArea />);

    fireEvent.change(screen.getByPlaceholderText('Type your message'), {
      target: { value: 'Weather' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(completeStreamingAssistantMessage).toHaveBeenLastCalledWith(
        [
          { type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'Canonical reasoning' },
          { type: 'tool_invocation', toolInvocationId: 'tool-1', contentItemId: 'tool-content-1', toolId: 'weather', functionName: 'get_current_weather', status: 'completed' },
          { type: 'text', contentItemId: 'gaia_text_1', text: 'canonical final' },
        ],
        'conversation-1',
        { messageId: 'assistant-message-1', sequence: 7, webSources },
      );
    });
  });
});
