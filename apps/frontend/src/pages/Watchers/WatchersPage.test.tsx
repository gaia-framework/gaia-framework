import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Watcher } from '@gaia-framework/browser-sdk';
import WatchersPage from './WatchersPage';

const mocks = vi.hoisted(() => ({
  service: { list: vi.fn(), listChecks: vi.fn(), getCheck: vi.fn(), create: vi.fn(), update: vi.fn(), pause: vi.fn(), resume: vi.fn(), delete: vi.fn() },
  tools: { listTools: vi.fn() },
  devices: { listDevices: vi.fn() },
  auth: { currentUser: { id: 'owner' } },
}));

vi.mock('../../hooks/useServices', () => ({
  useServices: () => ({ watchersService: mocks.service, toolService: mocks.tools, connectedDevicesService: mocks.devices }),
}));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => mocks.auth }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../../hooks/useConversation', () => ({
  useConversation: () => ({ conversations: [{ id: 'chat', title: 'Project notes' }] }),
}));

const weather: Watcher = {
  id: 'weather', userId: 'owner', conversationId: null, revision: 1, name: 'Buffalo weather',
  instruction: 'Tell me once Buffalo drops below 50 °F.',
  observe: { kind: 'tool', function: 'get_current_weather', arguments: { location: 'Buffalo, NY' }, toolId: 'weather' },
  schedule: { intervalSeconds: 300 }, repeat: 'once', firstCheck: 'evaluate', matchBehavior: 'condition',
  onMatch: 'notify', status: 'active', nextCheckAt: '2030-01-01T12:05:00Z', lastGoodCheckId: null, lastError: null,
  createdAt: '2030-01-01T12:00:00Z', updatedAt: '2030-01-01T12:00:00Z',
};

function Destination() {
  const location = useLocation();
  return <p>{location.search}</p>;
}

function view(path = '/watchers') {
  return (
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/watchers" element={<WatchersPage />} />
        <Route path="/connected-devices" element={<Destination />} />
      </Routes>
    </MemoryRouter>
  );
}

function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function chooseFunction(name: string, search = name) {
  const field = screen.getByRole('combobox', { name: 'Function' });
  fireEvent.change(field, { target: { value: search } });
  fireEvent.click(await screen.findByRole('option', { name: new RegExp(name) }));
}

async function newWatcher() {
  fireEvent.click(await screen.findByRole('button', { name: 'New watcher' }));
  return await screen.findByRole('dialog');
}

async function menuAction(name: string, action: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'More actions for ' + name }));
  fireEvent.click(await screen.findByRole('menuitem', { name: action }));
}

describe('Watchers page', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.auth.currentUser = { id: 'owner' };
    mocks.service.list.mockResolvedValue([weather]);
    mocks.service.listChecks.mockResolvedValue([]);
    mocks.tools.listTools.mockResolvedValue([{
      id: 'pi', provider: 'gaia-framework', functions: [{ name: 'sensor_read_temperature', description: 'Read a sensor', parameters: { properties: { sensorId: { type: 'string' }, unit: { type: 'string', enum: ['celsius', 'fahrenheit'] } }, required: ['sensorId'] } }, { name: 'playlist_contents' }],
    }]);
    mocks.devices.listDevices.mockResolvedValue([{
      id: 'pi1', label: 'Lab Pi', status: 'online',
      eventDescriptors: [{ event: 'temperature', label: 'Temperature reading' }],
    }]);
  });

  it('creates an interval observation from an ordinary function and rejects malformed arguments', async () => {
    render(view());
    const dialog = await newWatcher();
    change('What should GAIA watch for?', 'Tell me when the ambient sensor is cold.');
    await chooseFunction('sensor_read_temperature', 'Read a sensor');
    expect(screen.getByLabelText('sensorId (required)')).toBeRequired();
    expect(screen.getByLabelText('unit (optional)')).not.toBeRequired();
    change('sensorId (required)', 'ambient');
    fireEvent.click(screen.getByLabelText('Edit arguments as JSON'));
    expect(screen.getByLabelText('Function arguments (JSON)')).toHaveValue(JSON.stringify({ sensorId: 'ambient' }, null, 2));

    change('Function arguments (JSON)', 'null');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create watcher' }));
    expect(await screen.findByText('Function arguments must be a JSON object.')).toBeInTheDocument();
    expect(mocks.service.create).not.toHaveBeenCalled();

    change('Function arguments (JSON)', '{"sensorId":"ambient"}');
    change('Check every', '2');
    change('Interval unit', '3600');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create watcher' }));
    await waitFor(() => expect(mocks.service.create).toHaveBeenCalledWith(expect.objectContaining({
      observe: { kind: 'tool', function: 'sensor_read_temperature', arguments: { sensorId: 'ambient' } },
      schedule: { intervalSeconds: 7200 },
    })));
  });

  it('excludes presentation from sources and rejects it in a typed list of lookup tools', async () => {
    mocks.tools.listTools.mockResolvedValue([
      { id: 'interactiveAnswers', provider: 'gaia-framework', functions: [{ name: 'present_ui' }] },
      { id: 'music', provider: 'gaia-framework', functions: [{ name: 'playlist_contents' }] },
    ]);
    render(view());
    const dialog = await newWatcher();
    change('What should GAIA watch for?', 'Tell me about new tracks.');
    fireEvent.focus(screen.getByRole('combobox', { name: 'Function' }));
    expect(await screen.findByRole('option', { name: 'playlist_contents' })).toBeVisible();
    expect(screen.queryByRole('option', { name: 'present_ui' })).toBeNull();
    await chooseFunction('playlist_contents');
    fireEvent.click(screen.getByText('Evaluation settings'));
    change('Additional lookup functions (optional)', 'playlists, present_ui');
    change('Conversation', 'chat');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create watcher' }));
    expect(await screen.findByText('Interactive answers are only available in personal chats.')).toBeVisible();
    expect(mocks.service.create).not.toHaveBeenCalled();
  });

  it('inserts missing complex argument keys while preserving explicit values and omitting optional keys', async () => {
    mocks.tools.listTools.mockResolvedValue([{ id: 'example', provider: 'gaia-framework', functions: [{
      name: 'read_records', parameters: { properties: { filter: { type: 'object' }, limit: { type: 'integer' },
        reverse: { type: 'boolean' }, comment: { type: 'string' } }, required: ['filter', 'limit'] },
    }] }]);
    render(view());
    await newWatcher();
    await chooseFunction('read_records');
    change('Function arguments (JSON)', '{"limit":0,"reverse":false}');
    fireEvent.click(screen.getByRole('button', { name: 'Insert missing required keys' }));
    const args = screen.getByLabelText('Function arguments (JSON)') as HTMLTextAreaElement;
    expect(JSON.parse(args.value)).toEqual({ limit: 0, reverse: false, filter: null });
  });

  it('binds an advertised event and stream with no polling schedule', async () => {
    render(view());
    const dialog = await newWatcher();
    change('What should GAIA watch for?', 'Watch the bench temperature.');
    change('Observation source', 'device_event');
    await screen.findByRole('option', { name: 'Lab Pi' });
    change('Device', 'pi1');
    change('Advertised event', 'temperature');
    change('Stream key (optional)', 'bench');
    expect(screen.getByLabelText('Check schedule')).toHaveValue('event');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Create watcher' }));
    await waitFor(() => expect(mocks.service.create).toHaveBeenCalledWith(expect.objectContaining({
      observe: { kind: 'device_event', deviceId: 'pi1', eventType: 'temperature', streamKey: 'bench' },
      schedule: undefined,
    })));
  });

  it('supports daily playlist baselines, owner-bound Runs and additional named functions', async () => {
    render(view());
    const dialog = await newWatcher();
    change('What should GAIA watch for?', 'Tell me about new tracks I like.');
    await chooseFunction('playlist_contents');
    change('Function arguments (JSON)', '{"playlist":"p1"}');
    change('Check schedule', 'daily');
    change('Time of day', '18:45');
    change('Time zone', 'America/New_York');
    change('After a match', 'ongoing');
    change('Action', 'run');
    change('Conversation', 'chat');
    fireEvent.click(screen.getByText('Evaluation settings'));
    change('Match when', 'new_match');
    change('Additional lookup functions (optional)', 'my_music_preferences');
    change('Functions for the follow-up Run (optional)', 'make_summary');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create watcher' }));

    await waitFor(() => expect(mocks.service.create).toHaveBeenCalledWith(expect.objectContaining({
      observe: { kind: 'tool', function: 'playlist_contents', arguments: { playlist: 'p1' } },
      firstCheck: 'baseline', matchBehavior: 'new_match', onMatch: 'run', repeat: 'ongoing',
      schedule: { recurrenceRule: '0 45 18 * * *', timezone: 'America/New_York' }, conversationId: 'chat',
      lookupTools: ['my_music_preferences'], actionTools: ['make_summary'],
    })));
  });

  it('only patches the edited fields and preserves the stored tool binding', async () => {
    render(view());
    await menuAction(weather.name, 'Edit');
    change('What should GAIA watch for?', 'Updated instruction');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(mocks.service.update).toHaveBeenCalledWith(weather.id, { instruction: 'Updated instruction' }));
  });

  it('edits a completed watcher from the list and its history', async () => {
    mocks.service.list.mockResolvedValue([{ ...weather, status: 'completed' }]);
    render(view());
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(await screen.findByText('Edits keep this watcher completed.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: weather.name }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit watcher' }));
    change('Name (optional)', 'Cold-weather receipt');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mocks.service.update).toHaveBeenCalledWith(weather.id, { name: 'Cold-weather receipt' }));
    expect(mocks.service.resume).not.toHaveBeenCalled();
  });

  it('opens a cancellable draft from a completed watcher and creates an independent quiet baseline', async () => {
    const original = { ...weather, status: 'completed', conversationId: 'chat', model: 'selected', lastGoodCheckId: 'old-check' };
    mocks.service.list.mockResolvedValue([original]);
    render(view());
    fireEvent.click(await screen.findByRole('button', { name: 'Watch again' }));
    const draft = await screen.findByRole('dialog', { name: 'Watch again' });
    expect(within(draft).getByLabelText('Name (optional)')).toHaveValue(original.name);
    fireEvent.click(within(draft).getByRole('button', { name: 'Cancel' }));
    expect(mocks.service.create).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: original.name }));
    const history = await screen.findByRole('dialog');
    fireEvent.click(within(history).getByRole('button', { name: 'Watch again' }));
    change('Name (optional)', 'Buffalo again');
    const first = screen.getByLabelText('First check');
    expect(first).toHaveValue('baseline');
    expect(first).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Create watcher' }));
    await waitFor(() => expect(mocks.service.create).toHaveBeenCalledTimes(1));
    const [input] = mocks.service.create.mock.calls[0];
    expect(input).toMatchObject({
      name: 'Buffalo again', instruction: original.instruction, conversationId: 'chat', model: 'selected',
      firstCheck: 'baseline', repeat: 'once', schedule: original.schedule,
      observe: { kind: 'tool', function: 'get_current_weather', arguments: { location: 'Buffalo, NY' } },
    });
    for (const field of ['id', 'status', 'lastGoodCheckId', 'revision', 'userId']) expect(input).not.toHaveProperty(field);
    expect(input.observe).not.toHaveProperty('toolId');
    expect(mocks.service.update).not.toHaveBeenCalled();
    expect(mocks.service.resume).not.toHaveBeenCalled();
  });

  it('copies an event-only watcher with its advertised stream and waits for new evidence', async () => {
    mocks.service.list.mockResolvedValue([{
      ...weather, status: 'completed', schedule: undefined,
      observe: { kind: 'device_event', deviceId: 'pi1', eventType: 'temperature', streamKey: 'bench' },
    }]);
    render(view());
    fireEvent.click(await screen.findByRole('button', { name: 'Watch again' }));
    const dialog = await screen.findByRole('dialog', { name: 'Watch again' });
    expect(within(dialog).getByLabelText('Stream key (optional)')).toHaveValue('bench');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create watcher' }));
    await waitFor(() => expect(mocks.service.create).toHaveBeenCalledTimes(1));
    const [input] = mocks.service.create.mock.calls[0];
    expect(input.observe).toEqual({ kind: 'device_event', deviceId: 'pi1', eventType: 'temperature', streamKey: 'bench' });
    expect(input.schedule).toBeUndefined();
    expect(input.firstCheck).toBe('baseline');
  });

  it('opens the originating check directly and lets the owner return to recent checks', async () => {
    mocks.service.getCheck.mockResolvedValue({
      id: 'older', watcherId: weather.id, decision: 'notify', scheduledAt: weather.createdAt,
      summary: 'The originating observation',
    });
    render(view('/watchers?watcher=weather&check=older'));
    expect(await screen.findByText('The originating observation')).toBeInTheDocument();
    expect(mocks.service.getCheck).toHaveBeenCalledWith(weather.id, 'older', { signal: expect.any(AbortSignal) });
    expect(mocks.service.listChecks).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Show recent checks' }));
    expect(await screen.findByRole('heading', { name: 'Check history' })).toBeInTheDocument();
    await waitFor(() => expect(mocks.service.listChecks).toHaveBeenCalled());
    expect(screen.queryByText('The originating observation')).not.toBeInTheDocument();
  });

  it('shows only the requested check when an older server offers recent history', async () => {
    mocks.service.getCheck.mockRejectedValue(Object.assign(new Error('Not found'), { status: 404 }));
    mocks.service.listChecks.mockResolvedValue([
      { id: 'other', summary: 'Different observation', scheduledAt: weather.createdAt },
      { id: 'original', summary: 'Original observation', scheduledAt: weather.createdAt, decision: 'notify' },
    ]);
    render(view('/watchers?watcher=weather&check=original'));
    expect(await screen.findByText('Original observation')).toBeInTheDocument();
    expect(screen.queryByText('Different observation')).not.toBeInTheDocument();
  });

  it('shows saved decisions and delivery outcomes after reopening the watcher', async () => {
    mocks.service.listChecks.mockResolvedValue([{
      id: 'check', scheduledAt: weather.createdAt, decision: 'notify', summary: 'Temperature reached 46 °F.', deliveryStatus: 'delivered',
      observedAt: weather.createdAt, gapStartedAt: '2029-12-31T11:00:00Z', gapEndedAt: '2029-12-31T13:00:00Z',
    }]);
    render(view('/watchers?watcher=weather'));

    expect(await screen.findByText('Temperature reached 46 °F.')).toBeInTheDocument();
    expect(screen.getByText('Match found')).toBeInTheDocument();
    expect(screen.getByText('Delivered')).toBeInTheDocument();
    expect(screen.getByText(/Observation gap from/)).toBeInTheDocument();
    expect(mocks.service.listChecks).toHaveBeenCalledWith(weather.id, { signal: expect.any(AbortSignal) });
  });

  it('pauses, resumes and confirms deletion through the same owner-scoped client', async () => {
    mocks.service.list.mockResolvedValueOnce([weather]).mockResolvedValueOnce([{ ...weather, status: 'paused' }])
      .mockResolvedValueOnce([weather]).mockResolvedValue([]);
    render(view());
    fireEvent.click(await screen.findByRole('button', { name: 'Pause' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    await menuAction(weather.name, 'Delete');
    expect(mocks.service.delete).not.toHaveBeenCalled();
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete watcher' }));

    expect(await screen.findByText('No watchers yet')).toBeInTheDocument();
    for (const action of ['pause', 'resume', 'delete'] as const) expect(mocks.service[action]).toHaveBeenCalledWith(weather.id);
  });

  it('opens a native rule by its original ID in the existing Devices editor', async () => {
    mocks.service.list.mockResolvedValue([{
      ...weather, id: 'motion-rule', name: 'Hallway motion', engine: 'device_rule',
      observe: { kind: 'device_rule', deviceId: null, eventType: 'motion', effects: [{ type: 'notify' }] },
    }]);
    render(view());
    await menuAction('Hallway motion', 'Edit');
    expect(await screen.findByText('?tab=rules&editRule=motion-rule')).toBeInTheDocument();
    expect(mocks.service.update).not.toHaveBeenCalled();
  });

  it('discards the old owner’s late response after switching accounts', async () => {
    let resolveOld!: (records: Watcher[]) => void;
    mocks.service.list.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; })).mockResolvedValue([]);
    const rendered = render(view());
    await waitFor(() => expect(mocks.service.list).toHaveBeenCalledTimes(1));
    const { signal } = mocks.service.list.mock.calls[0][0];

    mocks.auth.currentUser = { id: 'new-owner' };
    rendered.rerender(view());
    expect(await screen.findByText('No watchers yet')).toBeInTheDocument();
    await act(async () => resolveOld([weather]));
    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole('button', { name: weather.name })).not.toBeInTheDocument();
  });

  it('disables authoring when the server has Watchers disabled and recovers on retry', async () => {
    const disabled = Object.assign(new Error('Watchers are disabled.'), { status: 404 });
    mocks.service.list.mockRejectedValueOnce(disabled).mockResolvedValue([]);
    render(view());
    expect(await screen.findByText('Watchers are unavailable on this server.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New watcher' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No watchers yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New watcher' })).toBeInTheDocument();
  });
});
