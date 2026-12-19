import { StrictMode } from 'react';
import userEvent from '@testing-library/user-event';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../types';
import type { PendingRunApproval, VoiceCatalog, VoiceModel } from '@gaia-framework/browser-sdk';
import { useVoiceSelection } from './useVoiceSelection';
import { ConversationVoiceCall } from '../../components/Chat/Voice/ConversationVoiceCall';

const fixture = vi.hoisted(() => ({
  provider: 'openai',
  voice: 'marin',
  openaiLivePreference: undefined as { modelId: string; voiceId: string } | undefined,
  assistantId: 'assistant' as string | undefined,
  chatMessages: new Map<string, ChatMessage[]>(),
  captions: [] as Array<{ id: string; text: string }>,
  listModels: vi.fn(), setSettings: vi.fn(), setPlatform: vi.fn(),
  connect: vi.fn(), disconnect: vi.fn(), sendTextMessage: vi.fn(), submitToolApprovalDecision: vi.fn(),
  status: 'Disconnected', preparing: false, setDelegationMode: vi.fn(),
}));
vi.mock('../useMessages', () => ({ useMessages: () => ({ messages: fixture.chatMessages }) }));
vi.mock('../useAssistant', () => ({ useAssistant: () => ({
  activeAssistantId: fixture.assistantId,
  currentAssistant: fixture.assistantId && { id: fixture.assistantId, voiceDelegationMode: 'responses' }
}) }));
vi.mock('../useServices', () => ({ useServices: () => ({ realtimeService: fixture }) }));
vi.mock('../useSettings', () => ({
  useSettings: () => ({
    settings: {
      realtimeProvider: fixture.provider,
      realtimeVoice: fixture.voice,
      openaiLivePreference: fixture.openaiLivePreference,
    },
    setSettings: fixture.setSettings,
  })
}));
vi.mock('../useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../useConversationVoiceCall', () => ({
  useConversationVoiceCall: () => ({
    connectionStatus: fixture.status, realtimeSessionId: 'socket-current', preparing: fixture.preparing, setPlatform: fixture.setPlatform,
    connect: fixture.connect, disconnect: fixture.disconnect, setDelegationMode: fixture.setDelegationMode,
    submitToolApprovalDecision: fixture.submitToolApprovalDecision, sendTextMessage: fixture.sendTextMessage,
    messages: [], audioMessages: [], live: { entries: fixture.captions, taskIds: [], tasks: {}, pendingRequests: [] },
  })
}));
vi.mock('../../components/Chat/Voice/LiveVoiceControls', () => ({ LiveVoiceControls: () => null }));
vi.mock('../../components/Chat/Messages/Message', () => ({ default: () => null }));

const fallback: VoiceModel = {
  id: 'openai:realtime',
  displayName: 'Realtime fallback',
  provider: 'openai',
  providerModel: 'realtime',
  runtime: 'realtime',
  protocolVersion: 0,
  websocketRoute: '/realtime',
  isDefault: true,
  defaultVoice: 'marin',
  voices: [{ id: 'marin', displayName: 'Marin' }, { id: 'cedar', displayName: 'Cedar' }],
  availability: { configured: true, access: 'unverified' },
  audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
  capabilities: { continuousAudio: false, delegatedWork: false, textContext: true, assistantRecording: false, fullCallRecording: false },
};
const live: VoiceModel = {
  ...fallback, id: 'openai:live', displayName: 'Live worker', providerModel: 'live',
  runtime: 'live', protocolVersion: 1, websocketRoute: '/live', defaultDelegationMode: 'client'
};
function googleModel(providerModel: string, isDefault = false): VoiceModel {
  return {
    ...fallback, id: 'google:' + providerModel, providerModel, provider: 'google', displayName: providerModel, isDefault,
    defaultVoice: 'Puck', voices: [{ id: 'Puck', displayName: 'Puck' }, { id: 'Aoede', displayName: 'Aoede' }],
  };
}

const gemini4 = googleModel('gemini-4-live', true);
const gemini38 = googleModel('gemini-3.8-live');

const catalog = (configured = true): VoiceCatalog => ({
  protocolVersions: [0, 1],
  models: [fallback, { ...live, availability: { configured, access: 'unverified' } }]
});

function deferred() {
  let resolve!: (value: VoiceCatalog) => void;
  const promise = new Promise<VoiceCatalog>(done => { resolve = done; });

  return { promise, resolve };
}

const modal = (show = true) => <ConversationVoiceCall display="modal" show={show} onClose={() => undefined} backendUrl="ws://localhost/realtime" />;
const connect = () => screen.getByRole('button', { name: 'Connect' });
const picker = () => screen.getByRole('combobox', { name: 'Voice model' });

beforeEach(() => {
  vi.clearAllMocks();
  fixture.listModels.mockReset().mockResolvedValue(catalog(false));
  fixture.provider = 'openai';
  fixture.openaiLivePreference = undefined;
  fixture.voice = 'marin';
  fixture.assistantId = 'assistant';
  fixture.status = 'Disconnected';
  fixture.preparing = false;
  fixture.chatMessages.clear();
  fixture.captions = [];
});
afterEach(cleanup);

const audioLive: VoiceModel = {
  ...live, id: 'openai:gpt-live-1.1', providerModel: 'gpt-live-1.1', displayName: 'GPT-Live 1.1', isDefault: false,
  capabilities: { ...live.capabilities, delegatedWork: true, delegationModes: ['client', 'responses'] },
};
const videoLive: VoiceModel = {
  ...audioLive, id: 'openai:gpt-live-1.2', providerModel: 'gpt-live-1.2', displayName: 'GPT-Live 1.2', isDefault: true,
  capabilities: { ...audioLive.capabilities, continuousVideo: true },
};
const azureRealtime: VoiceModel = { ...fallback, provider: 'azure', id: 'azure:realtime' };

it.each([
  { provider: 'openai', models: [fallback, videoLive], expected: fallback },
  { provider: 'azure', models: [fallback, videoLive, azureRealtime], expected: azureRealtime },
  { provider: '', models: [azureRealtime, fallback, videoLive], expected: azureRealtime },
  { provider: '', models: [audioLive, { ...videoLive, isDefault: undefined }], expected: videoLive },
  { provider: '', models: [audioLive, { ...videoLive, availability: { ...videoLive.availability, configured: false } }], expected: audioLive },
])('respects provider, availability and saved settings for $expected.id', async ({ provider, models, expected }) => {
  fixture.provider = provider;
  fixture.listModels.mockResolvedValue({ protocolVersions: [0, 1], models });
  const { result } = renderHook(useVoiceSelection);
  act(() => { result.current.refresh(); });

  await waitFor(() => expect(result.current.model?.id).toBe(expected.id));
  expect(fixture.setSettings).not.toHaveBeenCalled();
});

it('restores a saved 1.1 and voice when a temporary fallback goes away', async () => {
  fixture.openaiLivePreference = { modelId: audioLive.id, voiceId: 'cedar' };
  fixture.listModels.mockResolvedValueOnce({ protocolVersions: [1], models: [videoLive] })
    .mockResolvedValue({ protocolVersions: [0, 1], models: [fallback, videoLive, audioLive] });
  const { result } = renderHook(useVoiceSelection);
  act(() => { result.current.refresh(); });
  await waitFor(() => expect(result.current.model?.id).toBe(videoLive.id));
  act(() => { result.current.refresh(); });
  await waitFor(() => expect(result.current.model?.id).toBe(audioLive.id));
  expect(result.current.voice?.id).toBe('cedar');
  expect(fixture.setSettings).not.toHaveBeenCalled();
});

it.each(['modal', 'inline'])('defaults to 1.2 and allows an explicit 1.1 in the %s picker', async layout => {
  fixture.provider = '';
  fixture.listModels.mockResolvedValue({ protocolVersions: [0, 1], models: [fallback, audioLive, videoLive] });

  render(layout === 'modal' ? modal() : <ConversationVoiceCall display="inline" backendUrl="ws://localhost" onClose={() => undefined} />);
  await waitFor(() => expect(connect()).toBeEnabled());
  expect(picker()).toHaveValue(videoLive.id);
  expect(fixture.setSettings).not.toHaveBeenCalled();
  expect(picker()).toHaveAccessibleDescription(/Speak or type.*camera starts off.*Share video after connecting/i);
  expect(picker()).not.toHaveAccessibleDescription(/attach images/i);
  fireEvent.click(screen.getByText('Advanced'));
  const handling = screen.getByRole('combobox', { name: 'Tool handling' });
  for (const value of ['client', 'responses']) {
    fireEvent.change(handling, { target: { value } });
    expect(fixture.setDelegationMode).toHaveBeenLastCalledWith(value);
  }

  fireEvent.change(picker(), { target: { value: audioLive.id } });
  expect(picker()).toHaveValue(audioLive.id);
  expect(fixture.setSettings.mock.lastCall?.[0]({ realtimeProvider: 'google' })).toMatchObject({
    realtimeProvider: 'google',
    openaiLivePreference: { modelId: audioLive.id, voiceId: 'marin' },
  });
  expect(picker()).not.toHaveAccessibleDescription(/Share video/i);
});

it('keeps Duplex captions visible without offering mid-call text or hosted tools', async () => {
  const duplex: VoiceModel = {
    ...live,
    id: 'google:gemini-live-duplex-1',
    provider: 'google',
    providerModel: 'gemini-live-duplex-1',
    capabilities: { ...live.capabilities, delegatedWork: true, textContext: false, continuousVideo: true, delegationModes: ['client'] },
  };
  fixture.listModels.mockResolvedValue({ protocolVersions: [1], models: [duplex] });
  const view = render(modal());
  await waitFor(() => expect(picker()).toHaveValue(duplex.id));
  expect(picker()).toHaveAccessibleDescription(/voice or live video only.*Share video after connecting/i);
  expect(screen.queryByText('Disconnected')).toBeNull();

  fixture.status = 'Ready';
  fixture.captions = [{ id: 'caption', text: 'Hello' }];
  view.rerender(modal());
  expect(await screen.findByRole('region', { name: 'Live captions' })).toBeInTheDocument();
  expect(screen.queryByText('Send Text Message')).not.toBeInTheDocument();
  expect(screen.queryByText('Tool handling')).not.toBeInTheDocument();
});

it.each([undefined, 'assistant'])('uses the saved provider and voice for a new call with assistant %s', async assistantId => {
  fixture.assistantId = assistantId;
  fixture.provider = 'google';
  fixture.voice = 'Aoede';
  fixture.listModels.mockResolvedValue({ protocolVersions: [0], models: [fallback, gemini38, gemini4] });
  const { result } = renderHook(useVoiceSelection);
  act(() => { result.current.refresh(); });

  await waitFor(() => expect(result.current.model?.id).toBe(gemini4.id));
  expect(result.current.assistantId).toBe(assistantId);
  expect(result.current.voice?.id).toBe('Aoede');
  expect(fixture.setSettings).not.toHaveBeenCalled();
});

it.each(['modal', 'inline'])('offers the inherited mode and a per-call choice in the %s layout', async layout => {
  fixture.listModels.mockResolvedValue(catalog());
  const panel = () => layout === 'modal' ? modal() : <ConversationVoiceCall display="inline" backendUrl="ws://localhost" onClose={() => undefined} />;
  const view = render(panel());
  await waitFor(() => expect(connect()).toBeEnabled());
  expect(screen.queryByText('Advanced')).toBeNull();
  fireEvent.change(picker(), { target: { value: live.id } });
  fireEvent.click(screen.getByText('Advanced'));
  const choice = screen.getByRole('combobox', { name: 'Tool handling' });
  expect(choice).toHaveDisplayValue('Use assistant default · Provider (Responses)');
  fireEvent.change(choice, { target: { value: 'client' } });
  expect(fixture.setDelegationMode).toHaveBeenCalledWith('client');
  fixture.status = 'Ready';
  view.rerender(panel());
  expect(screen.queryByRole('combobox', { name: 'Tool handling' })).toBeNull();
});

it('finds a voice by language or tone in large catalogs without changing other models', async () => {
  const user = userEvent.setup();
  const voices = Array.from({ length: 30 }, (_, i) => ({ id: 'v' + i, displayName: 'Voice ' + i }));
  const muse: VoiceModel = {
    ...live, id: 'meta:muse-realtime-voice-1.0', displayName: 'Muse Realtime Voice 1.0',
    provider: 'meta', providerModel: 'muse-realtime-voice-1.0', defaultVoice: 'v0',
    voices: [...voices, { id: 'jade', displayName: 'Jade · English (US)', tone: 'Rounded, smooth' }]
  };

  fixture.listModels.mockResolvedValue({ protocolVersions: [0, 1], models: [fallback, muse] });
  render(modal());
  await waitFor(() => expect(connect()).toBeEnabled());
  fireEvent.change(picker(), { target: { value: muse.id } });
  const voice = screen.getByRole('combobox', { name: 'Voice' });
  await user.click(voice);
  await user.clear(voice);
  await user.type(voice, 'english');
  expect(await screen.findByRole('option', { name: /Jade/ })).toBeVisible();
  await user.clear(voice);
  await user.type(voice, 'SMOOTH');
  await user.click(await screen.findByRole('option', { name: /Jade/ }));
  expect(voice).toHaveValue('Jade · English (US)');
  expect(fixture.setSettings).not.toHaveBeenCalled();

  fireEvent.change(picker(), { target: { value: fallback.id } });
  expect(screen.getByRole('combobox', { name: 'Voice' })).toHaveValue('marin');
});

it('offers both available tool modes for Muse and hides them on client-only models', async () => {
  const muse: VoiceModel = {
    ...live, id: 'meta:muse-realtime-voice-1.0', displayName: 'Muse Realtime Voice',
    provider: 'meta', providerModel: 'muse-realtime-voice-1.0',
    capabilities: { ...live.capabilities, delegatedWork: true, delegationModes: ['client', 'responses'] }
  };
  const clientOnly: VoiceModel = {
    ...muse, id: 'google:gemini-live-1', provider: 'google', providerModel: 'gemini-live-1',
    displayName: 'Gemini Live 1', capabilities: { ...muse.capabilities, delegationModes: ['client'] }
  };

  fixture.listModels.mockResolvedValue({ protocolVersions: [0, 1], models: [fallback, muse, clientOnly] });
  render(modal());
  await waitFor(() => expect(connect()).toBeEnabled());
  fireEvent.change(picker(), { target: { value: muse.id } });
  fireEvent.click(screen.getByText('Advanced'));
  const choice = screen.getByRole('combobox', { name: 'Tool handling' });
  expect(choice).toHaveDisplayValue('Use assistant default · Provider (Responses)');
  fireEvent.change(choice, { target: { value: 'responses' } });
  expect(fixture.setDelegationMode).toHaveBeenCalledWith('responses');

  fireEvent.change(picker(), { target: { value: clientOnly.id } });
  expect(screen.queryByText('Advanced')).toBeNull();
});

it.each(['modal', 'inline'])('describes the Familiar call limits in the %s picker', async layout => {
  const familiar: VoiceModel = {
    ...live,
    id: 'familiar:familiar-1',
    displayName: 'Familiar-1',
    provider: 'familiar',
    providerModel: 'familiar-1',
    defaultDelegationMode: undefined,
    capabilities: { ...live.capabilities, textContext: false },
  };
  fixture.listModels.mockResolvedValue({ protocolVersions: [0, 1], models: [fallback, familiar] });
  render(layout === 'modal' ? modal() : <ConversationVoiceCall display="inline" backendUrl="ws://localhost" onClose={() => undefined} />);
  await waitFor(() => expect(connect()).toBeEnabled());

  fireEvent.change(picker(), { target: { value: familiar.id } });
  expect(picker()).toHaveAccessibleDescription('Voice only. Calls last up to 5 minutes. Tools and transcripts are unavailable.');

  fireEvent.change(picker(), { target: { value: fallback.id } });
  expect(picker()).not.toHaveAttribute('aria-describedby');
});

it('keeps a typed correction in the modal until the native call is ready', async () => {
  const view = render(modal());
  await waitFor(() => expect(connect()).toBeEnabled());
  const input = screen.getByRole('textbox', { name: 'Message or correction' });
  fireEvent.change(input, { target: { value: 'Change the second number to 23' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(fixture.sendTextMessage).not.toHaveBeenCalled();
  expect(input).toHaveValue('Change the second number to 23');

  fixture.status = 'Ready';
  view.rerender(modal());
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(input).toHaveValue(''));
  expect(fixture.sendTextMessage).toHaveBeenCalledExactlyOnceWith('Change the second number to 23');
});

it('shows only the current native call’s pending approval inside the modal and sends the exact decision', async () => {
  const google = { ...fallback, id: 'google:gemini-4-live', provider: 'google', providerModel: 'gemini-4-live' };
  fixture.listModels.mockResolvedValue({ protocolVersions: [0], models: [google] });
  const approval: PendingRunApproval = { approvalRequestId: 'approval-current', checkpointId: 'c', createdAt: '2026-12-02',
    summary: 'Calculate 17 × 23', status: 'pending', completedToolCalls: [], gatedToolCalls: [{
      providerCallId: 'calculator-call', toolName: 'calculator', toolArgumentsHash: 'hash', summary: 'Multiply 17 by 23',
    }] };
  const record: ChatMessage = { role: 'assistant', realtime: { source: { sessionId: 'socket-current' } },
    content: [{ type: 'tool_invocation', toolInvocationId: 'op', toolId: 'calculator', functionName: 'calculator',
      status: 'requires_approval', pendingApproval: approval }] };
  fixture.chatMessages.set('chat', [
    { ...record, realtime: { source: { sessionId: 'previous-call' } } }, record,
  ]);
  const panel = () => <ConversationVoiceCall display="modal" show onClose={() => undefined} backendUrl="ws://localhost/realtime" conversationId="chat" />;
  const view = render(panel());
  await waitFor(() => expect(connect()).toBeEnabled());

  fixture.status = 'Ready';
  view.rerender(panel());
  expect(screen.getAllByText('Calculate 17 × 23')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  expect(fixture.submitToolApprovalDecision).toHaveBeenCalledExactlyOnceWith('approval-current', 'approve');

  fixture.status = 'Disconnected';
  view.rerender(panel());
  expect(screen.queryByRole('region', { name: 'Pending tool approvals' })).toBeNull();
});

it('binds inline approvals only while the native call is ready', async () => {
  const onSession = vi.fn();
  const panel = () => <ConversationVoiceCall display="inline" backendUrl="ws://localhost/realtime" onClose={() => undefined}
    conversationId="chat" onApprovalSessionChange={onSession} />;
  const view = render(panel());
  await waitFor(() => expect(connect()).toBeEnabled());
  expect(onSession).toHaveBeenLastCalledWith(null);
  fixture.status = 'Ready';
  view.rerender(panel());
  expect(onSession).toHaveBeenLastCalledWith({ id: 'socket-current', decide: fixture.submitToolApprovalDecision });
  fixture.status = 'Reconnecting';
  view.rerender(panel());
  expect(onSession).toHaveBeenLastCalledWith(null);
});

it('keeps guidance in call settings while live captions are visible and restores the edit field afterward', async () => {
  fixture.listModels.mockResolvedValue(catalog());
  const view = render(modal());
  await waitFor(() => expect(connect()).toBeEnabled());
  fireEvent.change(picker(), { target: { value: live.id } });
  fireEvent.change(screen.getByRole('textbox', { name: /Voice guidance/ }), { target: { value: 'Take pickup orders.' } });
  fixture.status = 'Ready';
  view.rerender(modal());

  expect(screen.getByRole('region', { name: 'Live captions' })).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('Ready');
  const summary = screen.getByText('Call settings');
  expect(summary.closest('details')).not.toHaveAttribute('open');
  fireEvent.click(summary);
  expect(screen.getByText('Take pickup orders.')).toBeVisible();
  expect(screen.queryByRole('textbox', { name: /Voice guidance/ })).not.toBeInTheDocument();

  fixture.status = 'Disconnected';
  view.rerender(modal());
  expect(screen.getByRole('textbox', { name: /Voice guidance/ })).toHaveValue('Take pickup orders.');
});

it('revalidates a mounted idle modal on reopen after the worker becomes available, retaining the valid voice', async () => {
  const view = render(modal());

  await waitFor(() => expect(connect()).toBeEnabled());

  expect(screen.queryByRole('option', { name: /Live worker/ })).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole('combobox', { name: 'Voice' }), { target: { value: 'cedar' } });
  view.rerender(modal(false));
  fixture.listModels.mockResolvedValue(catalog());
  view.rerender(modal());

  expect(await screen.findByRole('option', { name: /Live worker/ })).toBeInTheDocument();

  expect(fixture.listModels).toHaveBeenCalledTimes(2);
  expect(picker()).toHaveValue(fallback.id);
  expect(screen.getByRole('combobox', { name: 'Voice' })).toHaveValue('cedar');
  expect(fixture.connect).not.toHaveBeenCalled();
});

it('ignores a closed or superseded request even when transport resolves after its signal is aborted', async () => {
  const first = deferred();
  const second = deferred();
  fixture.listModels.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const view = render(modal());
  const firstSignal = fixture.listModels.mock.calls[0][0] as AbortSignal;
  view.rerender(modal(false));

  expect(firstSignal.aborted).toBe(true);

  await act(async () => first.resolve(catalog()));

  view.rerender(modal());

  expect(connect()).toBeDisabled();

  await act(async () => second.resolve(catalog(false)));

  expect(connect()).toBeEnabled();
  expect(screen.queryByRole('option', { name: /Live worker/ })).not.toBeInTheDocument();
});

it('retains the latest catalog when StrictMode supersedes its first request and ignores late unmounted work', async () => {
  const first = deferred();
  const second = deferred();
  fixture.listModels.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const view = render(<StrictMode>{modal()}</StrictMode>);

  expect(fixture.listModels).toHaveBeenCalledTimes(2);

  await act(async () => second.resolve(catalog()));
  await act(async () => first.resolve(catalog(false)));

  expect(screen.getByRole('option', { name: /Live worker/ })).toBeInTheDocument();
  view.rerender(<StrictMode>{modal(false)}</StrictMode>);
  const final = deferred();
  fixture.listModels.mockReturnValueOnce(final.promise);
  view.rerender(<StrictMode>{modal()}</StrictMode>);
  const signal = fixture.listModels.mock.calls.at(-1)![0] as AbortSignal;
  view.unmount();

  expect(signal.aborted).toBe(true);

  await act(async () => final.resolve(catalog(false)));

  expect(fixture.connect).not.toHaveBeenCalled();
});

describe.each(['modal', 'inline'] as const)('%s call lifecycle', surface => {
  const content = () => surface === 'modal' ? modal()
    : <ConversationVoiceCall display="inline" backendUrl="ws://localhost/realtime" onClose={() => undefined} />;

  it('selects the Azure route independently of an OpenAI deployment with the same base model', async () => {
    const model = 'gpt-live-1.1';
    const azure = { ...live, id: 'azure:' + model, providerModel: model, provider: 'azure', displayName: 'GPT-Live-1.1 (Azure)' };
    const openai = { ...live, id: 'openai:' + model, providerModel: model, displayName: 'GPT-Live-1.1' };
    fixture.listModels.mockResolvedValue({ protocolVersions: [1], models: [openai, azure] } satisfies VoiceCatalog);
    render(content());
    await waitFor(() => expect(picker()).toHaveValue(openai.id));
    fireEvent.change(picker(), { target: { value: azure.id } });
    expect(picker()).toHaveValue(azure.id);
    expect(screen.getByRole('option', { name: azure.displayName })).toBeInTheDocument();
    expect(fixture.setPlatform).toHaveBeenLastCalledWith('azure');
    expect(connect()).toBeEnabled();
  });

  it('uses the available Live model when Realtime is unavailable', async () => {
    fixture.listModels.mockResolvedValue({
      protocolVersions: [0, 1],
      models: [{ ...fallback, availability: { ...fallback.availability, configured: false } }, live]
    } satisfies VoiceCatalog);

    render(content());
    await waitFor(() => expect(picker()).toHaveValue(live.id));
    expect(connect()).toBeEnabled();
  });

  it.each(['retired-preview', 'gemini-3.8-live'])('resolves the selected Google %s after the call ends', async selectedId => {
    const previous = googleModel(selectedId);
    fixture.listModels.mockResolvedValue({ protocolVersions: [0], models: [fallback, previous] });

    const view = render(content());
    await waitFor(() => expect(picker()).toHaveValue(fallback.id));
    fireEvent.change(picker(), { target: { value: previous.id } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Voice' }), { target: { value: 'Aoede' } });
    fixture.status = 'Ready';
    view.rerender(content());

    fixture.listModels.mockResolvedValue({ protocolVersions: [0], models: [fallback, gemini38, gemini4] });
    fixture.status = 'Reconnecting';
    view.rerender(content());
    expect(fixture.listModels).toHaveBeenCalledTimes(1);

    fixture.status = 'Disconnected';
    view.rerender(content());
    await waitFor(() => expect(screen.getByRole('option', { name: /gemini-4-live/ })).toBeInTheDocument());
    expect(picker()).toHaveValue(selectedId === gemini38.providerModel ? gemini38.id : gemini4.id);
    expect(screen.getByRole('combobox', { name: 'Voice' })).toHaveValue('Aoede');
    expect(fixture.connect).not.toHaveBeenCalled();
  });

  it('updates a retired Live selection on the next idle refresh and keeps its compatible voice', async () => {
    const previous = { ...live, id: 'openai:gpt-live-1', providerModel: 'gpt-live-1' };
    const current = { ...live, id: 'openai:gpt-live-1.1', providerModel: 'gpt-live-1.1' };
    const available = (model: VoiceModel): VoiceCatalog => ({ protocolVersions: [0, 1], models: [fallback, model] });
    fixture.listModels.mockResolvedValue(available(previous));

    const view = render(content());
    await waitFor(() => expect(picker()).toHaveValue(fallback.id));
    fireEvent.change(picker(), { target: { value: previous.id } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Voice' }), { target: { value: 'cedar' } });
    fixture.status = 'Ready';
    view.rerender(content());

    fixture.listModels.mockResolvedValue(available(current));
    fixture.status = 'Reconnecting';
    view.rerender(content());
    expect(fixture.listModels).toHaveBeenCalledTimes(1);

    fixture.status = 'Disconnected';
    view.rerender(content());
    await waitFor(() => expect(picker()).toHaveValue(current.id));
    expect(screen.getByRole('combobox', { name: 'Voice' })).toHaveValue('cedar');
    expect(Array.from((picker() as HTMLSelectElement).options, option => option.value)).toEqual([fallback.id, current.id]);
    expect(connect()).toBeEnabled();
    expect(fixture.connect).not.toHaveBeenCalled();
  });

  it('does not refresh or change the selected model during a call, then refreshes when idle', async () => {
    fixture.listModels.mockResolvedValue(catalog());
    const view = render(content());

    await waitFor(() => expect(connect()).toBeEnabled());

    fireEvent.change(picker(), { target: { value: live.id } });
    fixture.status = 'Ready';
    view.rerender(content());
    const selectedPlatformUpdates = fixture.setPlatform.mock.calls.length;
    fixture.listModels.mockResolvedValue(catalog(false));
    view.rerender(content());

    expect(fixture.listModels).toHaveBeenCalledTimes(1);
    expect(fixture.setPlatform).toHaveBeenCalledTimes(selectedPlatformUpdates);
    fixture.status = 'Disconnected';
    view.rerender(content());

    await waitFor(() => expect(fixture.listModels).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(connect()).toBeEnabled());

    expect(picker()).toHaveValue(fallback.id);
  });

  it('aborts an idle request on call startup and never applies its late catalog', async () => {
    const pending = deferred();
    fixture.listModels.mockReturnValueOnce(pending.promise);
    const view = render(content());

    expect(connect()).toBeDisabled();
    fixture.status = 'Configuring';
    view.rerender(content());

    expect((fixture.listModels.mock.calls[0][0] as AbortSignal).aborted).toBe(true);

    await act(async () => pending.resolve(catalog()));

    expect(fixture.setPlatform).not.toHaveBeenCalled();
    expect(fixture.connect).not.toHaveBeenCalled();
  });

  it('does not refresh while conversation creation transitions into an unopened call socket', async () => {
    fixture.listModels.mockResolvedValue(catalog());
    const view = render(content());

    await waitFor(() => expect(connect()).toBeEnabled());

    fireEvent.change(picker(), { target: { value: live.id } });
    fixture.listModels.mockResolvedValue(catalog(false));
    fixture.preparing = true;
    view.rerender(content());
    fixture.preparing = false;
    view.rerender(content());
    // The socket may still report Disconnected before its first open callback.
    expect(fixture.listModels).toHaveBeenCalledTimes(1);
    expect(picker()).toHaveValue(live.id);
  });

  it('recovers from unavailable or empty catalogs without starting a call', async () => {
    fixture.listModels
      .mockRejectedValueOnce(new Error('provider details'))
      .mockResolvedValueOnce({ protocolVersions: [0], models: [] })
      .mockResolvedValueOnce({ protocolVersions: [0], models: [{ ...fallback, voices: [] }] });
    render(content());
    const retry = () => screen.getByRole('button', { name: 'Retry loading models' });

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Unable to load voice models.'));
    expect(connect()).toBeDisabled();
    expect(picker()).toBeDisabled();
    fireEvent.click(retry());

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('No voice models'));
    expect(connect()).toBeDisabled();
    fireEvent.click(retry());

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('No voices'));
    expect(screen.getByRole('combobox', { name: 'Voice' })).toBeDisabled();
    expect(connect()).toBeDisabled();
    fireEvent.click(retry());

    await waitFor(() => expect(connect()).toBeEnabled());
    expect(picker()).toHaveValue(fallback.id);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fixture.connect).not.toHaveBeenCalled();
  });

  it('shows a refresh failure and reenables Connect with the retained valid selection', async () => {
    const view = render(content());

    await waitFor(() => expect(connect()).toBeEnabled());

    fixture.status = 'Ready';
    view.rerender(content());
    fixture.listModels.mockRejectedValueOnce(new Error('private failure'));
    fixture.status = 'Disconnected';
    view.rerender(content());

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Unable to load voice models.'));

    expect(connect()).toBeEnabled();
    expect(picker()).toHaveValue(fallback.id);
    expect(fixture.listModels).toHaveBeenCalledTimes(2);
    expect(fixture.connect).not.toHaveBeenCalled();
  });
});

it('keeps elapsed call time through reconnects and starts a fresh clock for the next call', async () => {
  fixture.listModels.mockResolvedValue(catalog());
  vi.useFakeTimers();
  try {
    const panel = () => <ConversationVoiceCall display="inline" backendUrl="ws://localhost/realtime" onClose={() => undefined} />;
    fixture.status = 'Ready';
    const view = render(panel());
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(screen.getByText('00:04')).toBeInTheDocument();

    fixture.status = 'Reconnecting';
    view.rerender(panel());
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    fixture.status = 'Ready';
    view.rerender(panel());
    expect(screen.getByText('00:06')).toBeInTheDocument();

    fixture.status = 'Disconnected';
    view.rerender(panel());
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.getByText('00:06')).toBeInTheDocument();
    expect(screen.getByText('Last call')).toBeInTheDocument();
    fixture.status = 'Ready';
    view.rerender(panel());
    expect(screen.getByText('00:00')).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});
