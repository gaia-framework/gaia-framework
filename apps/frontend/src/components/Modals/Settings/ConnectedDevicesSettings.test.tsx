import { act, fireEvent, render as renderComponent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectedDevice, ConnectedDeviceEventRule, ConnectedDeviceEventRuleEffect, ConnectedDeviceEventRuleRealtimeMediaEffect } from '@gaia-framework/browser-sdk';

const { useRealConfirmation } = vi.hoisted(() => ({ useRealConfirmation: { value: false } }));

vi.mock('@mui/material', async () => {
  const actual = await vi.importActual<typeof import('@mui/material')>('@mui/material');
  return {
    Button: ({ children, onClick, disabled, ...props }: any) => (
      useRealConfirmation.value
        ? <actual.Button {...props} onClick={onClick} disabled={disabled}>{children}</actual.Button>
        : <button type="button" onClick={onClick} disabled={disabled}>{children}</button>
    ),
    CircularProgress: () => <span role="progressbar" />,
    Dialog: ({ open, children, onClose, 'aria-labelledby': ariaLabelledby, ...props }: any) => (
      useRealConfirmation.value
        ? <actual.Dialog {...props} open={open} onClose={onClose} aria-labelledby={ariaLabelledby}>{children}</actual.Dialog>
        : open ? <div role="dialog" aria-labelledby={ariaLabelledby} onKeyDown={event => { if (event.key === 'Escape') onClose?.(); }}>{children}</div> : null
    ),
    DialogActions: ({ children }: any) => <div>{children}</div>,
    DialogContent: ({ children }: any) => <div>{children}</div>,
    DialogTitle: ({ children, id }: any) => <h2 id={id}>{children}</h2>,
    Typography: ({ children }: any) => <p>{children}</p>,
  };
});

import ConnectedDevicesSettings from './ConnectedDevicesSettings';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';

const render = (ui: React.ReactNode) => renderComponent(<MemoryRouter>{ui}</MemoryRouter>);

function NavigationProbe() {
  const location = useLocation();
  const navigate = useNavigate();

  return <>
    <output data-testid="fleet-url">{location.search}</output>
    <button onClick={() => navigate(-1)}>Browser back</button>
    <button onClick={() => navigate(1)}>Browser forward</button>
  </>;
}

const {
  listDevicesMock,
  listSessionsMock,
  listEventsMock,
  listFleetEventsMock,
  listCommandsMock,
  listDeviceRuntimesMock,
  listEventRulesMock,
  createEventRuleMock,
  updateEventRuleMock,
  deleteEventRuleMock,
  listEnrollmentsMock,
  createEnrollmentMock,
  revokeEnrollmentMock,
  rotateDeviceCredentialMock,
  disconnectDeviceMock,
  revokeDeviceMock,
  deleteDeviceMock,
  themeMock,
} = vi.hoisted(() => ({
  listDevicesMock: vi.fn(),
  listSessionsMock: vi.fn(),
  listEventsMock: vi.fn(),
  listFleetEventsMock: vi.fn(),
  listCommandsMock: vi.fn(),
  listDeviceRuntimesMock: vi.fn(),
  listEventRulesMock: vi.fn(),
  createEventRuleMock: vi.fn(),
  updateEventRuleMock: vi.fn(),
  deleteEventRuleMock: vi.fn(),
  listEnrollmentsMock: vi.fn(),
  createEnrollmentMock: vi.fn(),
  revokeEnrollmentMock: vi.fn(),
  rotateDeviceCredentialMock: vi.fn(),
  disconnectDeviceMock: vi.fn(),
  revokeDeviceMock: vi.fn(),
  deleteDeviceMock: vi.fn(),
  themeMock: { value: 'dark' as 'dark' | 'light' },
}));

vi.mock('../../../hooks/useServices', () => ({
  useServices: () => ({
    connectedDevicesService: {
      listDevices: listDevicesMock,
      listLocalAgentSessions: listSessionsMock,
      listEvents: listEventsMock,
      listFleetEvents: listFleetEventsMock,
      listCommands: listCommandsMock,
      listDeviceRuntimes: listDeviceRuntimesMock,
      listEventRules: listEventRulesMock,
      createEventRule: createEventRuleMock,
      updateEventRule: updateEventRuleMock,
      deleteEventRule: deleteEventRuleMock,
      listEnrollments: listEnrollmentsMock,
      createEnrollment: createEnrollmentMock,
      revokeEnrollment: revokeEnrollmentMock,
      rotateDeviceCredential: rotateDeviceCredentialMock,
      disconnectDevice: disconnectDeviceMock,
      revokeDevice: revokeDeviceMock,
      deleteDevice: deleteDeviceMock,
    },
  }),
}));

vi.mock('../../../hooks/useTheme', () => ({
  useTheme: () => ({ theme: themeMock.value }),
}));


const openFleetTab = async (name: 'Overview' | 'Devices' | 'Rules' | 'Events' | 'Commands') => {
  const nav = await screen.findByRole('navigation', { name: 'Connected device fleet views' });
  fireEvent.click(within(nav).getByRole('button', { name }));
};

const cameraDeviceFixture = (overrides: Partial<ConnectedDevice> = {}): ConnectedDevice => ({
  id: 'camera-1', label: 'Trixie camera', status: 'online', runtimeKind: 'local_agent', trusted: true,
  defaultPermissions: { read: true, write: true, shell: false, gui: false },
  supportedEvents: ['sensor.motion.detected'],
  eventDescriptors: [{ event: 'sensor.motion.detected', capability: 'motion', capabilityLabel: 'Motion', label: 'Motion detected' }],
  realtimeMediaSources: [{
    sourceId: 'pi-camera-realtime', label: 'Pi camera', kinds: ['video'], publisherModes: ['whip'],
    profiles: [{ id: '720p15', kind: 'video', codec: 'h264', width: 1280, height: 720, framesPerSecond: 15 }],
  }],
  firstSeenAt: '2026-09-06T12:00:00.000Z', createdAt: '2026-09-06T12:00:00.000Z', updatedAt: '2026-09-06T12:00:00.000Z',
  ...overrides,
});

const cameraEffectFixture = (operation: ConnectedDeviceEventRuleRealtimeMediaEffect['operation']): ConnectedDeviceEventRuleRealtimeMediaEffect => ({
  id: 'camera-effect-stable', label: 'Capture evidence', type: 'realtime_media', enabled: true, required: false,
  delaySeconds: 2, target: { kind: 'event_device' }, operation, sourceId: 'pi-camera-realtime', profileId: '720p15', maximumSeconds: 90,
  ...(operation === 'analyze_stream' ? { prompt: 'Describe motion in the view.', frameCount: 3, retainEvidence: true } : {}),
});

const ruleFixture = (effects: ConnectedDeviceEventRuleEffect[], overrides: Partial<ConnectedDeviceEventRule> = {}): ConnectedDeviceEventRule => ({
  id: 'rule-camera', name: 'Camera regression rule', enabled: true, deviceId: 'camera-1', eventType: 'sensor.motion.detected',
  effects, cooldownSeconds: 300, failureBackoffSeconds: 90, hourlyAttemptLimit: 6, attemptCount: 0, triggerCount: 0,
  createdAt: '2026-09-06T12:00:00.000Z', updatedAt: '2026-09-06T12:00:00.000Z', ...overrides,
});

const openCameraRuleEditor = async (effects: ConnectedDeviceEventRuleEffect[], overrides: Partial<ConnectedDeviceEventRule> = {}) => {
  listDevicesMock.mockResolvedValue([cameraDeviceFixture()]);
  listEventRulesMock.mockResolvedValue([ruleFixture(effects, overrides)]);
  render(<ConnectedDevicesSettings />);
  await openFleetTab('Rules');
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getAllByRole('button', { name: 'Edit' })[0]);
  return dialog;
};

const changeField = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('ConnectedDevicesSettings', () => {
  it('opens the original device rule from a Watchers link, even past the first page', async () => {
    const requested = ruleFixture([{ type: 'notify' }], { id: 'from-watchers', name: 'Workshop motion' });
    listDevicesMock.mockResolvedValue([]);
    listEventRulesMock.mockImplementation(async ({ offset }) => offset ? [requested] :
      Array.from({ length: 100 }, (_, index) => ruleFixture([], { id: String(index) })));

    renderComponent(
      <MemoryRouter initialEntries={['/connected-devices?tab=rules&editRule=from-watchers']}>
        <ConnectedDevicesSettings initialRuleId={requested.id} />
      </MemoryRouter>,
    );

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByDisplayValue(requested.name)).toBeInTheDocument();
    expect(listEventRulesMock).toHaveBeenCalledWith({ limit: 100, offset: 100 });
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    useRealConfirmation.value = false;
    themeMock.value = 'dark';
    listEventsMock.mockResolvedValue([]);
    listFleetEventsMock.mockResolvedValue([]);
    listCommandsMock.mockResolvedValue([]);
    listDeviceRuntimesMock.mockResolvedValue([]);
    listEventRulesMock.mockResolvedValue([]);
    createEventRuleMock.mockResolvedValue({
      id: 'rule-1',
      userId: 'user-1',
      name: 'Motion alert',
      enabled: true,
      deviceId: 'device-1',
      eventType: 'sensor.motion.detected',
      effects: [{
        id: 'effect-1',
        type: 'notify',
        enabled: true,
        required: true,
        delivery: 'notification_only',
      }],
      cooldownSeconds: 300,
      failureBackoffSeconds: 60,
      hourlyAttemptLimit: 12,
      attemptCount: 0,
      triggerCount: 0,
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    });
    updateEventRuleMock.mockImplementation((_ruleId, input) => Promise.resolve({
      id: _ruleId,
      userId: 'user-1',
      name: 'Updated rule',
      enabled: input.enabled ?? true,
      eventType: input.eventType ?? 'sensor.motion.detected',
      effects: input.effects ?? [{
        id: 'effect-1',
        type: 'notify',
        enabled: true,
        required: true,
        delivery: 'notification_only',
      }],
      cooldownSeconds: input.cooldownSeconds ?? 300,
      failureBackoffSeconds: input.failureBackoffSeconds ?? 60,
      hourlyAttemptLimit: input.hourlyAttemptLimit ?? 12,
      attemptCount: 0,
      triggerCount: 0,
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }));
    deleteEventRuleMock.mockResolvedValue(undefined);
    listEnrollmentsMock.mockResolvedValue([]);
    revokeEnrollmentMock.mockResolvedValue(undefined);
    deleteDeviceMock.mockResolvedValue(undefined);
    rotateDeviceCredentialMock.mockResolvedValue({
      deviceId: 'device-1',
      keyPrefix: 'gdk_rotated1',
      deviceKey: 'gdk_rotated1_secret',
      credential: {
        id: 'credential-2',
        deviceId: 'device-1',
        method: 'device_key',
        keyPrefix: 'gdk_rotated1',
        scopes: ['local_agent.session:create'],
        createdAt: '2026-05-26T10:00:00.000Z',
        updatedAt: '2026-05-26T10:00:00.000Z',
      },
    });
  });

  it('renders a compact settings launcher without the fleet list by default', async () => {
    listDevicesMock.mockResolvedValue([]);

    render(<ConnectedDevicesSettings surface="settings" />);

    expect(await screen.findByText('Open Connected Devices')).toBeTruthy();
    expect(screen.getByText('Enroll Device')).toBeTruthy();
    expect(screen.queryByText('Devices')).toBeNull();
    expect(screen.queryByText('Rules')).toBeNull();
  });

  it('renders durable devices and disconnects the active device', async () => {
    const intervalSpy = vi.spyOn(window, 'setInterval');
    const capabilityAcceptedAt = new Date(Date.now() - 119_000).toISOString();
    listDevicesMock.mockResolvedValue([{
      id: 'device-1',
      label: 'Dev laptop',
      status: 'online',
      runtimeKind: 'local_agent',
      identityMode: 'standalone',
      transport: 'local_agent_websocket',
      physicalLink: 'websocket',
      trusted: true,
      platform: 'win32',
      clientVersion: '1.0.0',
      capabilitySnapshotAcceptedAt: capabilityAcceptedAt,
      lastSeenAt: '2026-05-26T10:02:00.000Z',
      health: {
        status: 'online',
        lastSeenAt: '2026-05-26T10:03:00.000Z',
        lastHeartbeatAt: '2026-05-26T10:03:00.000Z',
        lastEventAt: '2026-05-26T10:04:01.000Z',
        activeConnectionCount: 1,
        recentReconnectCount: 2,
        lastIssue: {
          eventType: 'device.health.warning',
          severity: 'warn',
          occurredAt: '2026-05-26T10:04:00.000Z',
          receivedAt: '2026-05-26T10:04:01.000Z',
        },
      },
      defaultPermissions: { read: true, write: true, shell: true, gui: true },
      actionDescriptors: [{
        action: 'lights_turn_on',
        capability: 'lights',
        capabilityLabel: 'Lights',
        label: 'Turn on',
        kind: 'actuator',
      }],
      eventDescriptors: [{
        event: 'sensor.temperature.reading',
        capability: 'temperature',
        capabilityLabel: 'Temperature',
        label: 'Temperature reading',
        delivery: { mode: 'latest_state', maximumAgeMs: 120_000 },
      }],
      components: [{
        id: 'arduino-uno-usb-0',
        type: 'arduino',
        label: 'Arduino UNO USB',
        role: 'io-coprocessor',
        connection: 'usb-serial',
        status: 'online',
        lastSeenAt: '2026-05-26T10:03:00.000Z',
      }],
      firstSeenAt: '2026-05-26T10:00:00.000Z',
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
      latestConnection: {
        id: 'connection-1',
        sessionId: 'session-1',
        status: 'connected',
        runtimeKind: 'local_agent',
        allowedRoots: ['C:\\code'],
        workingDirectory: 'C:\\code\\gaia',
        permissions: { read: true, write: true, shell: false, gui: true },
        supportedActions: ['lights_turn_on'],
        actionDescriptors: [{
          action: 'lights_turn_on',
          capability: 'lights',
          capabilityLabel: 'Lights',
          label: 'Turn on',
          kind: 'actuator',
        }],
        supportedEvents: ['sensor.temperature.reading'],
        eventDescriptors: [{
          event: 'sensor.temperature.reading',
          capability: 'temperature',
          capabilityLabel: 'Temperature',
          label: 'Temperature reading',
          delivery: { mode: 'latest_state', maximumAgeMs: 120_000 },
        }],
        metadata: {
          eventDeliveryHealth: {
            pendingCount: 2,
            pendingBytes: 1536,
            oldestPendingAgeMs: 30_000,
            overflowed: false,
          },
        },
        lastHeartbeatAt: '2026-05-26T10:03:00.000Z',
        createdAt: '2026-05-26T10:00:00.000Z',
        updatedAt: '2026-05-26T10:00:00.000Z',
      },
    }]);
    listSessionsMock.mockResolvedValue([]);
    listEventsMock.mockResolvedValue([{
      id: 'event-1',
      deviceId: 'device-1',
      sessionId: 'session-1',
      eventType: 'sensor.temperature.reading',
      payload: { celsius: 22.4 },
      severity: 'info',
      occurredAt: '2026-05-26T10:04:00.000Z',
      receivedAt: '2026-05-26T10:04:01.000Z',
    }]);
    disconnectDeviceMock.mockResolvedValue(undefined);
    revokeDeviceMock.mockResolvedValue(undefined);

    const { getByTestId } = render(<ConnectedDevicesSettings />);

    expect(getByTestId('connected-devices-root').className).toContain('dark');
    await openFleetTab('Devices');
    expect(await screen.findByText('Dev laptop')).toBeTruthy();
    fireEvent.click(screen.getByText('Device details', { selector: 'summary' }));
    expect(screen.getByText('Standalone device')).toBeTruthy();
    expect(screen.getByText('Local-agent WebSocket')).toBeTruthy();
    expect(screen.getByText('WebSocket')).toBeTruthy();
    expect(screen.getByText('Capability state accepted 1m ago')).toBeTruthy();
    expect(intervalSpy.mock.calls.filter(([, delay]) => delay === 10_000)).toHaveLength(1);
    expect(screen.getByText('C:\\code\\gaia')).toBeTruthy();
    expect(screen.getByText('C:\\code')).toBeTruthy();
    expect(screen.getByText('Last Seen')).toBeTruthy();
    expect(screen.getByText('read')).toBeTruthy();
    expect(screen.getByText('write')).toBeTruthy();
    expect(screen.getByText('gui')).toBeTruthy();
    expect(screen.queryByText('shell')).toBeNull();
    expect(screen.getByText('Capabilities')).toBeTruthy();
    expect(screen.getAllByText('Lights').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Temperature').length).toBeGreaterThan(0);
    expect(screen.getByText('Latest state · 2 min')).toBeTruthy();
    expect(screen.getByText('Components')).toBeTruthy();
    expect(screen.getByText('Arduino UNO USB')).toBeTruthy();
    expect(screen.getByText('arduino · io-coprocessor · usb-serial')).toBeTruthy();
    expect(await screen.findByText('Recent events')).toBeTruthy();
    expect(screen.getAllByText('Temperature reading').length).toBeGreaterThan(0);
    expect(screen.getByText('22.4 C')).toBeTruthy();
    expect(screen.getByText('Health')).toBeTruthy();
    expect(screen.getByText('Active connections')).toBeTruthy();
    expect(screen.getByText('Reconnects 24h')).toBeTruthy();
    expect(screen.getByText('Event delivery')).toBeTruthy();
    expect(screen.getByText('1.5 KiB')).toBeTruthy();
    expect(screen.getByText('30 sec')).toBeTruthy();
    expect(screen.getByText('Healthy')).toBeTruthy();
    expect(screen.getByText('device.health.warning')).toBeTruthy();
    expect(screen.getByText('Available actions and events')).toBeTruthy();
    fireEvent.click(screen.getByText('Available actions and events'));
    expect(screen.getByText('Actions invoke device behavior. Events report observations with their delivery policy.')).toBeTruthy();
    expect(screen.getByText('Actions')).toBeTruthy();
    expect(screen.getAllByText('Events').length).toBeGreaterThan(1);
    expect(screen.getByText('Turn on')).toBeTruthy();
    expect(screen.getAllByText('online').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));

    await waitFor(() => expect(disconnectDeviceMock).toHaveBeenCalledWith('device-1'));
    expect(listSessionsMock).not.toHaveBeenCalled();
  });

  it('renders gateway components and actions as unavailable when the parent device is offline', async () => {
    listDevicesMock.mockResolvedValue([{
      id: 'device-1',
      label: 'Workbench Pi',
      status: 'offline',
      runtimeKind: 'local_agent',
      identityMode: 'standalone',
      transport: 'local_agent_websocket',
      physicalLink: 'websocket',
      trusted: true,
      platform: 'linux',
      clientVersion: '1.0.0',
      lastSeenAt: '2026-05-26T10:03:00.000Z',
      health: {
        status: 'offline',
        lastSeenAt: '2026-05-26T10:03:00.000Z',
        lastHeartbeatAt: '2026-05-26T10:03:00.000Z',
        activeConnectionCount: 0,
        recentReconnectCount: 1,
      },
      defaultPermissions: { read: true, write: true, shell: true, gui: true },
      supportedActions: ['arduino_led_set_state', 'read_pin'],
      actionDescriptors: [{
        action: 'arduino_led_set_state',
        capability: 'arduino',
        capabilityLabel: 'Arduino',
        label: 'Set Arduino built-in LED',
        kind: 'actuator',
      }, {
        action: 'read_pin',
        capability: 'arduino',
        capabilityLabel: 'Arduino',
        label: 'Read pin',
        kind: 'sensor',
      }],
      actionAvailability: [{
        action: 'arduino_led_set_state',
        status: 'available',
        componentId: 'arduino-uno-usb-0',
        updatedAt: '2026-05-26T10:03:00.000Z',
      }],
      components: [{
        id: 'arduino-uno-usb-0',
        type: 'arduino',
        label: 'Arduino UNO USB',
        role: 'io-coprocessor',
        connection: 'usb-serial',
        status: 'online',
        lastSeenAt: '2026-05-26T10:03:00.000Z',
      }],
      firstSeenAt: '2026-05-26T10:00:00.000Z',
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
      latestConnection: {
        id: 'connection-1',
        sessionId: 'session-1',
        status: 'disconnected',
        runtimeKind: 'local_agent',
        allowedRoots: ['C:\\code'],
        workingDirectory: 'C:\\code\\gaia',
        permissions: { read: true, write: true, shell: false, gui: true },
        actionAvailability: [{
          action: 'arduino_led_set_state',
          status: 'available',
          componentId: 'arduino-uno-usb-0',
          updatedAt: '2026-05-26T10:03:00.000Z',
        }],
        disconnectedAt: '2026-05-26T10:05:00.000Z',
        createdAt: '2026-05-26T10:00:00.000Z',
        updatedAt: '2026-05-26T10:05:00.000Z',
      },
    }]);

    render(<ConnectedDevicesSettings />);

    await openFleetTab('Devices');
    expect(await screen.findByText('Workbench Pi')).toBeTruthy();
    expect(screen.getByText('Arduino UNO USB')).toBeTruthy();
    expect(screen.getAllByText('offline').length).toBeGreaterThan(0);
    const actionChip = screen.getByText('Set Arduino built-in LED');
    expect(actionChip.getAttribute('aria-disabled')).toBe('true');
    expect(actionChip.getAttribute('title')).toContain('parent device offline');
    const readChip = screen.getByText('Read pin');
    expect(readChip.getAttribute('aria-disabled')).toBe('true');
    expect(readChip.getAttribute('title')).toContain('parent device offline');
    expect(readChip.compareDocumentPosition(actionChip)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('opens a paged device events dialog from the device card', async () => {
    listDevicesMock.mockResolvedValue([{
      id: 'device-1',
      label: 'Workbench Pi',
      status: 'online',
      runtimeKind: 'local_agent',
      trusted: true,
      eventDescriptors: [{
        event: 'sensor.camera.snapshot',
        capability: 'camera',
        capabilityLabel: 'Camera',
        label: 'Camera snapshot',
      }],
      defaultPermissions: { read: true, write: true },
      firstSeenAt: '2026-05-26T10:00:00.000Z',
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }]);
    listEventsMock.mockImplementation((_deviceId, options) => {
      if (options?.limit === 50 && options?.offset === 50) {
        return Promise.resolve([{
          id: 'event-51',
          deviceId: 'device-1',
          sessionId: 'session-1',
          eventType: 'sensor.camera.snapshot',
          payload: { mediaId: 'media-51', uploaded: true },
          severity: 'info',
          occurredAt: '2026-05-26T10:05:00.000Z',
          receivedAt: '2026-05-26T10:05:01.000Z',
        }]);
      }
      if (options?.limit === 50) {
        return Promise.resolve(Array.from({ length: 50 }, (_, index) => ({
          id: `event-${index + 1}`,
          deviceId: 'device-1',
          sessionId: 'session-1',
          eventType: 'sensor.camera.snapshot',
          payload: { mediaId: `media-${index + 1}`, uploaded: true },
          severity: 'info',
          occurredAt: '2026-05-26T10:04:00.000Z',
          receivedAt: '2026-05-26T10:04:01.000Z',
        })));
      }
      return Promise.resolve([{
        id: 'event-card',
        deviceId: 'device-1',
        sessionId: 'session-1',
        eventType: 'sensor.camera.snapshot',
        payload: { mediaId: 'media-card', uploaded: true },
        severity: 'info',
        occurredAt: '2026-05-26T10:03:00.000Z',
        receivedAt: '2026-05-26T10:03:01.000Z',
      }]);
    });

    render(<ConnectedDevicesSettings />);

    await openFleetTab('Devices');
    expect(await screen.findByText('Workbench Pi')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'View events' }));

    await waitFor(() => expect(listEventsMock).toHaveBeenCalledWith('device-1', { limit: 50, offset: 0 }));
    expect(await screen.findByText('Workbench Pi events')).toBeTruthy();
    expect(screen.getAllByText('Image').length).toBeGreaterThan(0);

    fireEvent.click(await screen.findByRole('button', { name: /Load more/i }));

    await waitFor(() => expect(listEventsMock).toHaveBeenCalledWith('device-1', { limit: 50, offset: 50 }));
  });

  it('loads fleet events from the Events tab', async () => {
    listDevicesMock.mockResolvedValue([{
      id: 'device-1',
      label: 'Workbench Pi',
      status: 'online',
      runtimeKind: 'local_agent',
      trusted: true,
      firstSeenAt: '2026-05-26T10:00:00.000Z',
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }]);
    listFleetEventsMock.mockResolvedValue([{
      id: 'event-1',
      deviceId: 'device-1',
      sessionId: 'session-1',
      eventType: 'sensor.camera.snapshot',
      payload: { mediaId: 'media-1', uploaded: true },
      severity: 'info',
      occurredAt: '2026-05-26T10:04:00.000Z',
      receivedAt: '2026-05-26T10:04:01.000Z',
    }]);

    render(<ConnectedDevicesSettings />);

    await openFleetTab('Events');

    await waitFor(() => expect(listFleetEventsMock).toHaveBeenCalledWith({
      deviceId: undefined,
      eventType: undefined,
      severity: undefined,
      hasMedia: undefined,
      limit: 50,
      offset: 0,
    }));
    expect(await screen.findByText('sensor.camera.snapshot')).toBeTruthy();
    expect(screen.getAllByText('Workbench Pi').length).toBeGreaterThan(0);
    expect(screen.getByText('Image')).toBeTruthy();
  });

  it('loads command history from the Commands tab and filters by device', async () => {
    listDevicesMock.mockResolvedValue([{
      id: 'device-1',
      label: 'Standalone Arduino',
      status: 'online',
      runtimeKind: 'embedded_http',
      trusted: true,
      firstSeenAt: '2026-05-26T10:00:00.000Z',
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }]);
    listCommandsMock.mockResolvedValue([{
      id: 'embedded:cmd-1',
      kind: 'embedded_command',
      deviceId: 'device-1',
      deviceLabel: 'Standalone Arduino',
      action: 'led_set_state',
      status: 'succeeded',
      runtimeKind: 'embedded_http',
      transport: 'embedded_http',
      createdAt: '2026-05-26T10:04:00.000Z',
      deliveredAt: '2026-05-26T10:04:01.000Z',
      completedAt: '2026-05-26T10:04:02.000Z',
      attemptCount: 1,
      resultSummary: '{"on":true}',
      embeddedCommandId: 'cmd-1',
    }]);

    render(<ConnectedDevicesSettings />);

    await openFleetTab('Commands');

    await waitFor(() => expect(listCommandsMock).toHaveBeenLastCalledWith({
      deviceId: undefined,
      status: undefined,
      action: undefined,
      runtimeKind: undefined,
      limit: 50,
      offset: 0,
    }));
    expect(await screen.findByText('led_set_state')).toBeTruthy();
    expect(screen.getAllByText('Standalone Arduino').length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText('Filter commands by device'), { target: { value: 'device-1' } });
    await waitFor(() => expect(listCommandsMock).toHaveBeenLastCalledWith(expect.objectContaining({
      deviceId: 'device-1',
      limit: 50,
      offset: 0,
    })));
  });

  it('keeps Events and Commands filters on themed form fields in both themes', async () => {
    listDevicesMock.mockResolvedValue([]);

    const assertThemedFilters = async (theme: 'dark' | 'light') => {
      themeMock.value = theme;
      const { unmount } = render(<ConnectedDevicesSettings />);
      expect(screen.getByTestId('connected-devices-root').className).toContain(theme);

      await openFleetTab('Events');
      const eventsFilters = screen.getByLabelText('Filter events by device').closest('.connected-devices-history-filters');
      expect(eventsFilters).toBeTruthy();
      expect(eventsFilters?.querySelectorAll('select.form-select')).toHaveLength(2);
      expect(eventsFilters?.querySelector('input.form-control')).toBeTruthy();

      await openFleetTab('Commands');
      const commandsFilters = screen.getByLabelText('Filter commands by device').closest('.connected-devices-history-filters');
      expect(commandsFilters).toBeTruthy();
      expect(commandsFilters?.querySelectorAll('select.form-select')).toHaveLength(3);
      expect(commandsFilters?.querySelector('input.form-control')).toBeTruthy();
      unmount();
    };

    await assertThemedFilters('dark');
    await assertThemedFilters('light');
  });

  it('loads recent command history for the Overview summary before the Commands tab is opened', async () => {
    listDevicesMock.mockResolvedValue([]);
    listCommandsMock.mockResolvedValue([{
      id: 'audit:audit-1',
      kind: 'action_audit',
      deviceId: 'device-1',
      deviceLabel: 'Workbench Pi',
      action: 'lights_turn_on',
      status: 'failed',
      runtimeKind: 'local_agent',
      transport: 'local_agent_websocket',
      createdAt: '2026-05-26T10:04:00.000Z',
      attemptCount: 1,
      errorSummary: 'Device action unavailable.',
      actionAuditId: 'audit-1',
    }]);

    render(<ConnectedDevicesSettings />);

    await waitFor(() => expect(listCommandsMock).toHaveBeenCalledWith({
      limit: 50,
      offset: 0,
    }));
    expect(await screen.findByText('lights_turn_on on Workbench Pi')).toBeTruthy();
  });

  it('falls back to a custom actions capability when descriptors are absent', async () => {
    listDevicesMock.mockResolvedValue([{
      id: 'device-raw',
      label: 'Raw actuator',
      status: 'online',
      runtimeKind: 'local_agent',
      trusted: true,
      supportedActions: ['custom_ping'],
      defaultPermissions: { read: true, write: true, shell: true, gui: true },
      firstSeenAt: '2026-05-26T10:00:00.000Z',
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }]);

    render(<ConnectedDevicesSettings />);

    await openFleetTab('Devices');
    expect(await screen.findByText('Raw actuator')).toBeTruthy();
    expect(screen.getByText('Custom actions')).toBeTruthy();
    fireEvent.click(screen.getByText('Raw supported capabilities'));
    expect(screen.getByText('custom_ping')).toBeTruthy();
  });

  it('cancels revocation without making a request, including Escape', async () => {
    listDevicesMock.mockResolvedValue([{ id: 'temporary-device', label: 'Temporary acceptance device', status: 'online' }]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Devices');
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    let dialog = await screen.findByRole('dialog', { name: 'Revoke device?' });
    expect(within(dialog).getByText('Revoke Temporary acceptance device?')).toBeTruthy();
    expect(revokeDeviceMock).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Revoke device?' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    dialog = await screen.findByRole('dialog', { name: 'Revoke device?' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Revoke device?' })).toBeNull();
    expect(revokeDeviceMock).not.toHaveBeenCalled();
  });

  it('uses the real MUI confirmation with Cancel focus, focus restoration, and safe backdrop dismissal', async () => {
    useRealConfirmation.value = true;
    listDevicesMock.mockResolvedValue([cameraDeviceFixture()]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Devices');
    const revoke = await screen.findByRole('button', { name: 'Revoke' });
    revoke.focus();
    fireEvent.click(revoke);
    let dialog = await screen.findByRole('dialog', { name: 'Revoke device?' });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus());
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Revoke device?' })).toBeNull());
    await waitFor(() => expect(revoke).toHaveFocus());
    fireEvent.click(revoke);
    dialog = await screen.findByRole('dialog', { name: 'Revoke device?' });
    const backdropTarget = dialog.parentElement;
    expect(backdropTarget).toHaveClass('MuiDialog-container');
    fireEvent.mouseDown(backdropTarget!);
    fireEvent.click(backdropTarget!);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Revoke device?' })).toBeNull());
    expect(revokeDeviceMock).not.toHaveBeenCalled();
  });

  it('revokes the confirmed device once and prevents dismissal while pending', async () => {
    let finish!: () => void;
    revokeDeviceMock.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    listDevicesMock.mockResolvedValue([{ id: 'temporary-device', label: 'Temporary acceptance device', status: 'online' }]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Devices');
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    const dialog = await screen.findByRole('dialog', { name: 'Revoke device?' });
    listDevicesMock.mockResolvedValue([{ id: 'different-device', label: 'Different device', status: 'online' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('Different device');
    expect(within(dialog).getByText('Revoke Temporary acceptance device?')).toBeTruthy();
    const confirm = within(dialog).getByRole('button', { name: 'Revoke device' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(revokeDeviceMock).toHaveBeenCalledExactlyOnceWith('temporary-device');
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('dialog', { name: 'Revoke device?' })).toBeTruthy();
    finish();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Revoke device?' })).toBeNull());
  });

  it('reconciles an uncertain revocation before retrying and never displays raw errors', async () => {
    const device = { id: 'temporary-device', label: 'Temporary acceptance device', status: 'online' };
    listDevicesMock.mockResolvedValue([device]);
    revokeDeviceMock.mockRejectedValueOnce(new Error('sensitive-server-error'));
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Devices');
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke device' }));
    await screen.findByText('Could not confirm device revocation. Refresh the device status before retrying.');
    expect(screen.queryByText('sensitive-server-error')).toBeNull();
    listDevicesMock.mockResolvedValue([{ ...device, status: 'revoked' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Revoke device' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Revoke device?' })).toBeNull());
    expect(revokeDeviceMock).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('1 revoked device is hidden.')).toBeTruthy();
  });

  it('hides revoked devices by default and reveals them on request', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    listDevicesMock.mockResolvedValue([
      {
        id: 'device-online',
        label: 'Online actuator',
        status: 'online',
        runtimeKind: 'local_agent',
        trusted: true,
        firstSeenAt: '2026-05-26T10:00:00.000Z',
        createdAt: '2026-05-26T10:00:00.000Z',
        updatedAt: '2026-05-26T10:00:00.000Z',
      },
      {
        id: 'device-revoked',
        label: 'Revoked actuator',
        status: 'revoked',
        runtimeKind: 'local_agent',
        trusted: true,
        firstSeenAt: '2026-05-25T10:00:00.000Z',
        createdAt: '2026-05-25T10:00:00.000Z',
        updatedAt: '2026-05-25T10:00:00.000Z',
      },
    ]);

    render(<ConnectedDevicesSettings />);

    await openFleetTab('Devices');
    expect(await screen.findByText('Online actuator')).toBeTruthy();
    expect(screen.queryByText('Revoked actuator')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Forget' })).toBeNull();
    expect(screen.getByText('1 revoked device is hidden.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Show revoked' }));

    expect(await screen.findByText('Revoked actuator')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hide revoked' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Forget' }));

    expect(await screen.findByRole('dialog', { name: 'Forget revoked device?' })).toBeTruthy();
    expect(screen.getByText('Forget Revoked actuator?')).toBeTruthy();
    expect(screen.getByText(/Security audit records may remain for accountability./)).toBeTruthy();
    expect(deleteDeviceMock).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Forget revoked device?' })).toBeNull());
    expect(deleteDeviceMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Forget' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Forget device' }));

    await waitFor(() => expect(deleteDeviceMock).toHaveBeenCalledWith('device-revoked'));
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('does not render local-agent session fallback data', async () => {
    themeMock.value = 'light';
    listDevicesMock.mockResolvedValue([]);
    listSessionsMock.mockResolvedValue([{
      sessionId: 'session-2',
      status: 'connected',
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
      expiresAt: '2026-05-26T11:00:00.000Z',
      metadata: {
        platform: 'linux',
        allowedRoots: ['/workspace'],
        workingDirectory: '/workspace/app',
        permissions: { read: true, write: false, shell: true, gui: false },
      },
    }]);

    const { getByTestId } = render(<ConnectedDevicesSettings />);

    expect(getByTestId('connected-devices-root').className).toContain('light');
    await openFleetTab('Devices');
    expect(await screen.findByText('No connected devices yet')).toBeTruthy();
    expect(screen.queryByText('Unlinked local-agent session')).toBeNull();
    expect(screen.queryByText('/workspace/app')).toBeNull();
    expect(listSessionsMock).not.toHaveBeenCalled();
  });

  it('renders a themed empty state when there are no devices or sessions', async () => {
    listDevicesMock.mockResolvedValue([]);
    listSessionsMock.mockResolvedValue([]);

    render(<ConnectedDevicesSettings />);

    await openFleetTab('Devices');
    expect(await screen.findByText('No connected devices yet')).toBeTruthy();
    expect(screen.getByText('gaia agent start')).toBeTruthy();
    expect(listSessionsMock).not.toHaveBeenCalled();
  });

  it('creates a connected-device enrollment code from the inline panel', async () => {
    listDevicesMock.mockResolvedValue([]);
    createEnrollmentMock.mockResolvedValue({
      userCode: 'ABCD-2345',
      enrollment: {
        id: 'enrollment-1',
        status: 'pending',
        runtimeKind: 'local_agent',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    });

    render(<ConnectedDevicesSettings />);

    fireEvent.click(await screen.findByRole('button', { name: 'Enroll Device' }));
    fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'Workbench Pi' } });
    fireEvent.change(screen.getByLabelText('Device Kind'), { target: { value: 'workbench_pi' } });
    fireEvent.change(screen.getByLabelText('Device Runtime'), { target: { value: 'workbench-pi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Code' }));

    await waitFor(() => expect(createEnrollmentMock).toHaveBeenCalledWith({
      label: 'Workbench Pi',
      deviceKind: 'workbench_pi',
      deviceName: undefined,
      runtimeKind: 'local_agent',
      transport: 'local_agent_websocket',
      expiresInMinutes: 10,
    }));
    expect(await screen.findByText('ABCD-2345')).toBeTruthy();
    expect(screen.getByText(/yarn device:enroll --runtime workbench-pi --transport local_agent_websocket --code ABCD-2345 --backend/)).toBeTruthy();
    expect(screen.getByText('yarn device:start --runtime workbench-pi --transport local_agent_websocket')).toBeTruthy();
  });

  it('uses device runtime catalog defaults when available', async () => {
    listDevicesMock.mockResolvedValue([]);
    listDeviceRuntimesMock.mockResolvedValue([{
      name: 'pi',
      displayName: 'Raspberry Pi / virtual Pi',
      description: 'Virtual Pi device runtime for demos.',
      defaultDeviceKind: 'raspberry_pi',
      defaultLabel: 'Workbench Raspberry Pi',
      exampleDeviceName: 'workbench-pi',
    }]);
    createEnrollmentMock.mockResolvedValue({
      userCode: 'PI12-3456',
      enrollment: {
        id: 'enrollment-1',
        status: 'pending',
        runtimeKind: 'local_agent',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    });

    render(<ConnectedDevicesSettings />);

    fireEvent.click(await screen.findByRole('button', { name: 'Enroll Device' }));

    const runtimeSelect = await screen.findByRole('combobox', { name: 'Device Runtime' }) as HTMLSelectElement;
    expect(runtimeSelect.value).toBe('pi');
    expect(screen.getByDisplayValue('Workbench Raspberry Pi')).toBeTruthy();
    expect(screen.getByDisplayValue('raspberry_pi')).toBeTruthy();
    expect(screen.getByPlaceholderText('Optional, for example workbench-pi')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Create Code' }));

    await waitFor(() => expect(createEnrollmentMock).toHaveBeenCalledWith({
      label: 'Workbench Raspberry Pi',
      deviceKind: 'raspberry_pi',
      deviceName: undefined,
      runtimeKind: 'local_agent',
      transport: 'local_agent_websocket',
      expiresInMinutes: 10,
    }));
    expect(await screen.findByText(/yarn device:enroll --runtime pi --transport local_agent_websocket --code PI12-3456 --backend/)).toBeTruthy();
  });

  it('creates a local-agent enrollment for a custom runtime when a catalog exists', async () => {
    listDevicesMock.mockResolvedValue([]);
    listDeviceRuntimesMock.mockResolvedValue([{
      name: 'pi',
      displayName: 'Raspberry Pi / virtual Pi',
      runtimeKind: 'local_agent',
      defaultDeviceKind: 'raspberry_pi',
      defaultLabel: 'Workbench Raspberry Pi',
    }]);
    createEnrollmentMock.mockResolvedValue({
      userCode: 'CUST-1234',
      enrollment: {
        id: 'enrollment-1',
        status: 'pending',
        runtimeKind: 'local_agent',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    });

    render(<ConnectedDevicesSettings />);

    fireEvent.click(await screen.findByRole('button', { name: 'Enroll Device' }));
    fireEvent.change(await screen.findByRole('combobox', { name: 'Device Runtime' }), {
      target: { value: '__custom_local_agent_runtime__' },
    });
    fireEvent.change(screen.getByLabelText('Custom runtime name'), { target: { value: 'custom-device' } });
    fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'Demo Custom Controller' } });
    fireEvent.change(screen.getByLabelText('Device Kind'), { target: { value: 'demo_custom_controller' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Code' }));

    await waitFor(() => expect(createEnrollmentMock).toHaveBeenCalledWith({
      label: 'Demo Custom Controller',
      deviceKind: 'demo_custom_controller',
      deviceName: undefined,
      runtimeKind: 'local_agent',
      transport: 'local_agent_websocket',
      expiresInMinutes: 10,
    }));
    expect(await screen.findByText(/yarn device:enroll --runtime custom-device --transport local_agent_websocket --code CUST-1234 --backend/)).toBeTruthy();
    expect(screen.getByText('yarn device:start --runtime custom-device --transport local_agent_websocket')).toBeTruthy();
  });

  it('rejects invalid custom runtime names', async () => {
    listDevicesMock.mockResolvedValue([]);
    listDeviceRuntimesMock.mockResolvedValue([{
      name: 'pi',
      displayName: 'Raspberry Pi / virtual Pi',
      runtimeKind: 'local_agent',
    }]);

    render(<ConnectedDevicesSettings />);

    fireEvent.click(await screen.findByRole('button', { name: 'Enroll Device' }));
    fireEvent.change(await screen.findByRole('combobox', { name: 'Device Runtime' }), {
      target: { value: '__custom_local_agent_runtime__' },
    });
    fireEvent.change(screen.getByLabelText('Custom runtime name'), { target: { value: 'bad runtime' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Code' }));

    expect(await screen.findByText("Runtime names can use letters, numbers, '.', '_', '-', and ':'.")).toBeTruthy();
    expect(createEnrollmentMock).not.toHaveBeenCalled();
  });

  it('shows recent enrollment codes and cancels pending codes', async () => {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();

    listDevicesMock.mockResolvedValue([]);
    listEnrollmentsMock.mockResolvedValue([{
      id: 'enrollment-1',
      status: 'pending',
      runtimeKind: 'local_agent',
      requestedLabel: 'Workbench Pi',
      expiresAt,
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }]);
    revokeEnrollmentMock.mockResolvedValue({
      id: 'enrollment-1',
      status: 'revoked',
      runtimeKind: 'local_agent',
      requestedLabel: 'Workbench Pi',
      expiresAt,
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    });

    render(<ConnectedDevicesSettings />);

    fireEvent.click(await screen.findByRole('button', { name: 'Enroll Device' }));
    expect(await screen.findByText('Recent pairing codes')).toBeTruthy();
    expect(screen.getByText('Workbench Pi')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(revokeEnrollmentMock).toHaveBeenCalledWith('enrollment-1'));
  });

  it('renders device rules and supports pause and delete actions', async () => {
    listDevicesMock.mockResolvedValue([{
      id: 'device-1',
      label: 'Workbench Pi',
      status: 'online',
      runtimeKind: 'local_agent',
      trusted: true,
      firstSeenAt: '2026-05-26T10:00:00.000Z',
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }]);
    listEventRulesMock.mockResolvedValue([{
      id: 'rule-1',
      name: 'Motion alert',
      enabled: true,
      deviceId: 'device-1',
      eventType: 'sensor.motion.detected',
      effects: [{
        id: 'effect-1',
        type: 'notify',
        enabled: true,
        required: true,
        delivery: 'notification_only',
        message: 'Motion detected.',
      }],
      cooldownSeconds: 300,
      failureBackoffSeconds: 60,
      hourlyAttemptLimit: 12,
      lastAttemptedAt: '2026-05-26T10:04:10.000Z',
      attemptCount: 4,
      lastTriggeredAt: '2026-05-26T10:04:00.000Z',
      triggerCount: 3,
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }]);

    render(<ConnectedDevicesSettings />);

    await openFleetTab('Rules');
    expect(await screen.findByText('Motion alert')).toBeTruthy();
    expect(screen.getByText('Workbench Pi - sensor.motion.detected')).toBeTruthy();
    expect(screen.getByText('Notify')).toBeTruthy();
    expect(screen.getByText('4 attempts, 3 successes')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledWith('rule-1', { enabled: false }));

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const confirmation = await screen.findByRole('dialog', { name: 'Delete device rule?' });
    expect(deleteEventRuleMock).not.toHaveBeenCalled();
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Delete rule' }));
    await waitFor(() => expect(deleteEventRuleMock).toHaveBeenCalledWith('rule-1'));
  });

  it('creates an AI-run device rule with dedicated conversation delivery', async () => {
    listDevicesMock.mockResolvedValue([{
      id: 'device-1',
      label: 'Workbench Pi',
      status: 'online',
      runtimeKind: 'local_agent',
      trusted: true,
      eventDescriptors: [{
        event: 'sensor.motion.detected',
        capability: 'motion',
        capabilityLabel: 'Motion',
        label: 'Motion detected',
      }],
      firstSeenAt: '2026-05-26T10:00:00.000Z',
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }]);

    render(<ConnectedDevicesSettings />);

    await openFleetTab('Rules');
    fireEvent.click(await screen.findByRole('button', { name: 'Create rule' }));
    expect(await screen.findByText('Create device rule')).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Motion detected (sensor.motion.detected)' })).toBeTruthy();
    expect(screen.queryByLabelText('Send notification')).toBeNull();

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'After-hours motion summary' } });
    fireEvent.change(screen.getByLabelText('Device'), { target: { value: 'device-1' } });
    fireEvent.change(screen.getByLabelText('Event type'), { target: { value: 'sensor.motion.detected' } });
    fireEvent.change(screen.getByLabelText('Effect type'), { target: { value: 'run_ai' } });
    expect(screen.getByLabelText('Notify on completion')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Event message'), { target: { value: 'Motion was detected.' } });
    fireEvent.change(screen.getByLabelText('AI instructions'), { target: { value: 'Summarize the motion event and tell me whether to check the room.' } });
    fireEvent.change(screen.getByLabelText('Cooldown seconds'), { target: { value: '120' } });
    fireEvent.change(screen.getByLabelText('Failure backoff seconds'), { target: { value: '90' } });
    fireEvent.change(screen.getByLabelText('Hourly attempt limit'), { target: { value: '6' } });

    const createRuleButtons = screen.getAllByRole('button', { name: 'Create rule' });
    fireEvent.click(createRuleButtons[createRuleButtons.length - 1]);

    await waitFor(() => expect(createEventRuleMock).toHaveBeenCalledWith(expect.objectContaining({
      name: 'After-hours motion summary',
      deviceId: 'device-1',
      eventType: 'sensor.motion.detected',
      cooldownSeconds: 120,
      failureBackoffSeconds: 90,
      hourlyAttemptLimit: 6,
      effects: [expect.objectContaining({
        type: 'run_ai',
        enabled: true,
        required: true,
        delivery: 'dedicated_conversation',
        message: 'Motion was detected.',
        instructions: 'Summarize the motion event and tell me whether to check the room.',
        notifyOnCompletion: true,
      })],
    })));
  });

  it.each(['start_stream', 'start_recording', 'analyze_stream'] as const)('creates a bounded %s camera effect through Settings', async operation => {
    listDevicesMock.mockResolvedValue([cameraDeviceFixture()]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Rules');
    fireEvent.click(await screen.findByRole('button', { name: 'Create rule' }));
    changeField('Name', 'Camera on motion');
    changeField('Device', 'camera-1');
    changeField('Event type', 'sensor.motion.detected');
    changeField('Effect type', 'realtime_media');
    changeField('Camera operation', operation);
    changeField('Camera source', 'pi-camera-realtime');
    changeField('Camera profile', '720p15');
    expect((screen.getByLabelText('Maximum camera seconds') as HTMLInputElement).value).toBe('300');
    changeField('Maximum camera seconds', '90');
    if (operation === 'analyze_stream') {
      expect((screen.getByLabelText('Analysis frames') as HTMLInputElement).value).toBe('1');
      expect((screen.getByLabelText('Keep sampled frames in Media Library') as HTMLInputElement).checked).toBe(false);
      changeField('Camera analysis prompt', 'Describe motion in the view.');
      changeField('Analysis frames', '3');
      fireEvent.click(screen.getByLabelText('Keep sampled frames in Media Library'));
    }
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Create rule' }));
    await waitFor(() => expect(createEventRuleMock).toHaveBeenCalledTimes(1));
    const request = createEventRuleMock.mock.calls[0][0];
    expect(request).toMatchObject({ deviceId: 'camera-1', eventType: 'sensor.motion.detected', cooldownSeconds: 300 });
    expect(request.effects).toHaveLength(1);
    expect(request.effects[0]).toMatchObject({
      id: expect.any(String), type: 'realtime_media', operation, target: { kind: 'event_device' },
      sourceId: 'pi-camera-realtime', profileId: '720p15', maximumSeconds: 90,
    });
    if (operation === 'analyze_stream') {
      expect(request.effects[0]).toMatchObject({ prompt: 'Describe motion in the view.', frameCount: 3, retainEvidence: true });
    } else {
      expect(request.effects[0].prompt).toBeUndefined();
      expect(request.effects[0].frameCount).toBeUndefined();
      expect(request.effects[0].retainEvidence).toBeUndefined();
    }
  });

  it.each(['start_stream', 'start_recording', 'analyze_stream'] as const)('round-trips existing %s settings and effect identity through the editor', async operation => {
    const effect = { ...cameraEffectFixture(operation), futureCameraSetting: { preserve: true } };
    await openCameraRuleEditor([effect]);
    expect((screen.getByLabelText('Camera operation') as HTMLSelectElement).value).toBe(operation);
    expect((screen.getByLabelText('Camera profile') as HTMLSelectElement).value).toBe('720p15');
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(JSON.stringify(updateEventRuleMock.mock.calls[0][1].effects))).toEqual([effect]);
  });

  it.each([
    ['Maximum camera seconds', '', 'Camera rule duration must be between 30 and 1,800 seconds.'],
    ['Maximum camera seconds', '1801', 'Camera rule duration must be between 30 and 1,800 seconds.'],
    ['Camera analysis prompt', ' ', 'Camera analysis needs a prompt of 1 to 8,000 characters.'],
    ['Analysis frames', '', 'Camera analysis must use between 1 and 5 frames.'],
    ['Analysis frames', '6', 'Camera analysis must use between 1 and 5 frames.'],
  ])('validates disabled camera settings before saving: %s=%s', async (label, value, error) => {
    await openCameraRuleEditor([
      { ...cameraEffectFixture('analyze_stream'), enabled: false },
      { id: 'notify-effect', type: 'notify', enabled: true, message: 'Motion detected' },
    ]);
    changeField(label, value);
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(await screen.findByText(error)).toBeTruthy();
    expect(updateEventRuleMock).not.toHaveBeenCalled();
  });

  it('preserves valid disabled camera effects when saving an enabled rule', async () => {
    const effects: ConnectedDeviceEventRuleEffect[] = [
      { ...cameraEffectFixture('analyze_stream'), enabled: false },
      { id: 'notify-effect', type: 'notify', enabled: true, required: true, message: 'Motion detected', delivery: 'notification_only' },
    ];
    await openCameraRuleEditor(effects);
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(JSON.stringify(updateEventRuleMock.mock.calls[0][1].effects))).toEqual(effects);
  });

  it.each(['sourceId', 'profileId'] as const)('refuses to save an existing camera effect with an unadvertised %s', async field => {
    await openCameraRuleEditor([{ ...cameraEffectFixture('start_stream'), [field]: 'no-longer-advertised' }]);
    const unavailable = screen.getByRole('option', { name: 'no-longer-advertised (unavailable)' }) as HTMLOptionElement;
    expect(unavailable.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(await screen.findByText('Choose a source and profile currently advertised by the target device.')).toBeTruthy();
    expect(updateEventRuleMock).not.toHaveBeenCalled();
  });

  it('clears a specific camera selection when the target changes and only saves after reselection', async () => {
    const effect = { ...cameraEffectFixture('start_recording'), target: { kind: 'device' as const, deviceId: 'camera-1' } };
    listDevicesMock.mockResolvedValue([cameraDeviceFixture(), cameraDeviceFixture({
      id: 'camera-2', label: 'Second camera', realtimeMediaSources: [{
        sourceId: 'second-source', kinds: ['video'], publisherModes: ['whip'],
        profiles: [{ id: '480p30', kind: 'video', codec: 'h264', width: 640, height: 480, framesPerSecond: 30 }],
      }],
    })]);
    listEventRulesMock.mockResolvedValue([ruleFixture([effect])]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Rules');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Edit' }));
    changeField('Camera device', 'camera-2');
    expect((screen.getByLabelText('Camera source') as HTMLSelectElement).value).toBe('');
    expect((screen.getByLabelText('Camera profile') as HTMLSelectElement).value).toBe('');
    expect(screen.queryByRole('option', { name: /720p15/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(await screen.findByText('Choose a source and profile currently advertised by the target device.')).toBeTruthy();
    expect(updateEventRuleMock).not.toHaveBeenCalled();
    changeField('Camera source', 'second-source');
    changeField('Camera profile', '480p30');
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledTimes(1));
    expect(updateEventRuleMock.mock.calls[0][1].effects[0]).toMatchObject({
      id: effect.id, target: { kind: 'device', deviceId: 'camera-2' }, sourceId: 'second-source', profileId: '480p30',
    });
  });

  it('rejects a stale event-device profile after changing the rule trigger device', async () => {
    listDevicesMock.mockResolvedValue([cameraDeviceFixture(), cameraDeviceFixture({ id: 'sensor-only', label: 'No camera', realtimeMediaSources: [] })]);
    listEventRulesMock.mockResolvedValue([ruleFixture([cameraEffectFixture('start_stream')])]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Rules');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    changeField('Device', 'sensor-only');
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(await screen.findByText('Choose a source and profile currently advertised by the target device.')).toBeTruthy();
    expect(updateEventRuleMock).not.toHaveBeenCalled();
  });

  it.each(['post_message', 'run_ai'] as const)('preserves notification opt-out for edited %s effects', async type => {
    const effect: ConnectedDeviceEventRuleEffect = type === 'run_ai'
      ? { id: 'silent-effect', type, instructions: 'Summarize motion.', notifyOnCompletion: false, delivery: 'dedicated_conversation' }
      : { id: 'silent-effect', type, message: 'Motion detected.', notify: false, delivery: 'dedicated_conversation' };
    await openCameraRuleEditor([effect]);
    expect((screen.getByLabelText(type === 'run_ai' ? 'Notify on completion' : 'Send notification') as HTMLInputElement).checked).toBe(false);
    changeField('Name', 'Unrelated name edit');
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledTimes(1));
    expect(updateEventRuleMock.mock.calls[0][1].effects[0]).toMatchObject(effect);
  });

  it.each(['notify', 'post_message', 'run_ai'] as const)('retains original-conversation delivery when editing an existing %s effect', async type => {
    const effect: ConnectedDeviceEventRuleEffect = type === 'run_ai'
      ? { id: 'origin-effect', type, instructions: 'Summarize motion.', delivery: 'origin_conversation' }
      : { id: 'origin-effect', type, message: 'Motion detected.', delivery: 'origin_conversation' };
    await openCameraRuleEditor([effect], { originConversationId: 'conversation-original' });
    if (type !== 'notify') {
      expect((screen.getByLabelText('Delivery') as HTMLSelectElement).value).toBe('origin_conversation');
      expect((screen.getByRole('option', { name: 'Original conversation' }) as HTMLOptionElement).selected).toBe(true);
    }
    changeField('Name', 'Unrelated name edit');
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledTimes(1));
    expect(updateEventRuleMock.mock.calls[0][1].effects[0]).toMatchObject(effect);
  });

  it.each(['post_message', 'run_ai'] as const)('allows an explicit change from original to dedicated conversation for %s', async type => {
    const effect: ConnectedDeviceEventRuleEffect = type === 'run_ai'
      ? { id: 'origin-effect', type, instructions: 'Summarize motion.', delivery: 'origin_conversation' }
      : { id: 'origin-effect', type, message: 'Motion detected.', delivery: 'origin_conversation' };
    await openCameraRuleEditor([effect], { originConversationId: 'conversation-original' });
    changeField('Delivery', 'dedicated_conversation');
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledTimes(1));
    expect(updateEventRuleMock.mock.calls[0][1].effects[0]).toMatchObject({ ...effect, delivery: 'dedicated_conversation' });
  });

  it.each(['notify', 'post_message', 'run_ai'] as const)('does not offer original-conversation delivery for a new %s effect without conversation context', async type => {
    listDevicesMock.mockResolvedValue([cameraDeviceFixture()]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Rules');
    fireEvent.click(await screen.findByRole('button', { name: 'Create rule' }));
    changeField('Effect type', type);
    expect(screen.queryByRole('option', { name: 'Original conversation' })).toBeNull();
    if (type !== 'notify') {
      expect((screen.getByLabelText('Delivery') as HTMLSelectElement).value).toBe('dedicated_conversation');
    }
    expect(createEventRuleMock).not.toHaveBeenCalled();
  });

  it('preserves structured custom action payloads when parameter metadata is absent', async () => {
    const effect: ConnectedDeviceEventRuleEffect = {
      id: 'custom-action', type: 'invoke_device_action', action: 'custom_capture', target: { kind: 'event_device' },
      payload: { nested: { exposure: 42, safe: true }, sequence: [1, 4], channel: 'camera' },
    };
    await openCameraRuleEditor([effect]);
    expect(screen.getByText(/The existing payload will be preserved/)).toBeTruthy();
    changeField('Name', 'Rename without changing payload');
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledTimes(1));
    expect(updateEventRuleMock.mock.calls[0][1].effects[0]).toMatchObject(effect);
  });

  it('updates an advertised action parameter without losing unknown or structured payload fields', async () => {
    const payload = { brightness: 42, calibration: { preserve: true }, sequence: [3, 7], futureFlag: false };
    listDevicesMock.mockResolvedValue([cameraDeviceFixture({ actionDescriptors: [{
      action: 'lights_set_brightness', capability: 'lights', capabilityLabel: 'Lights', label: 'Set brightness', kind: 'actuator',
      parameters: [{ name: 'brightness', label: 'Brightness', type: 'integer', required: true, min: 0, max: 100 }],
    }] })]);
    listEventRulesMock.mockResolvedValue([ruleFixture([{
      id: 'parameter-effect', type: 'invoke_device_action', action: 'lights_set_brightness', payload, target: { kind: 'event_device' },
    }])]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Rules');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Edit' }));
    expect((screen.getByLabelText('Brightness *') as HTMLInputElement).value).toBe('42');
    changeField('Brightness *', '63');
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledTimes(1));
    expect(updateEventRuleMock.mock.calls[0][1].effects[0].payload).toEqual({ ...payload, brightness: 63 });
  });

  it('preserves nested original values that cannot be represented by primitive descriptor controls', async () => {
    const payload = { calibration: { gain: 2, enabled: true }, sequence: [1, 4] };
    listDevicesMock.mockResolvedValue([cameraDeviceFixture({ actionDescriptors: [{
      action: 'custom_action', capability: 'custom', capabilityLabel: 'Custom', label: 'Custom action', kind: 'actuator',
      parameters: [
        { name: 'calibration', label: 'Calibration', type: 'string' },
        { name: 'sequence', label: 'Sequence', type: 'string' },
      ],
    }] })]);
    listEventRulesMock.mockResolvedValue([ruleFixture([{
      id: 'nested-effect', type: 'invoke_device_action', action: 'custom_action', payload,
    }])]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Rules');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Edit' }));
    expect((screen.getByLabelText('Calibration') as HTMLInputElement).value).toBe('');
    changeField('Name', 'Unrelated name edit');
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledTimes(1));
    expect(updateEventRuleMock.mock.calls[0][1].effects[0].payload).toEqual(payload);
  });

  it('does not resurrect an optional action parameter after the user clears it', async () => {
    listDevicesMock.mockResolvedValue([cameraDeviceFixture({ actionDescriptors: [{
      action: 'custom_action', capability: 'custom', capabilityLabel: 'Custom', label: 'Custom action', kind: 'actuator',
      parameters: [{ name: 'channel', label: 'Channel', type: 'string' }],
    }] })]);
    listEventRulesMock.mockResolvedValue([ruleFixture([{
      id: 'optional-effect', type: 'invoke_device_action', action: 'custom_action', payload: { channel: 'old-channel' },
    }])]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Rules');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Edit' }));
    changeField('Channel', '');
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledTimes(1));
    expect(updateEventRuleMock.mock.calls[0][1].effects[0].payload).toEqual({});
  });

  it('preserves a time-window condition when unrelated camera settings change', async () => {
    const condition = { operator: 'time_window' as const, timezone: 'America/New_York', start: '20:00', end: '06:00' };
    await openCameraRuleEditor([cameraEffectFixture('start_recording')], { condition });
    expect((screen.getByLabelText('Condition') as HTMLSelectElement).value).toBe('preserved');
    expect(screen.queryByLabelText('Payload path')).toBeNull();
    changeField('Maximum camera seconds', '120');
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledTimes(1));
    expect(updateEventRuleMock.mock.calls[0][1]).toMatchObject({ condition, effects: [{ maximumSeconds: 120 }] });
  });

  it.each([true, false, 42, 0, null, { mode: 'quiet' }, ['a', 2], '{"a":1}'].map(value => ({ value })))(
    'preserves the original payload-equals value when only the name changes: $value', async ({ value }) => {
      const condition = { operator: 'payload_equals' as const, path: 'payload.motion', value };
      await openCameraRuleEditor([cameraEffectFixture('start_stream')], { condition });
      expect((screen.getByLabelText('Value') as HTMLInputElement).value).toBe(value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value));
      changeField('Name', 'Only the name changed');
      fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
      await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledTimes(1));
      expect(updateEventRuleMock.mock.calls[0][1].condition).toEqual(condition);
    },
  );

  it.each([{ value: { mode: 'quiet' } }, { value: ['a', 2] }])('round-trips structured conditions and saves edits as JSON', async ({ value }) => {
    const condition = { operator: 'payload_equals' as const, path: 'payload.state', value };
    await openCameraRuleEditor([cameraEffectFixture('start_stream')], { condition });
    expect((screen.getByLabelText('Value') as HTMLInputElement).value).toBe(JSON.stringify(value));
    const updated = { nested: ['ready', false] };
    changeField('Value', '{');
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await screen.findByText('Enter a valid JSON object or array for this condition.');
    expect(updateEventRuleMock).not.toHaveBeenCalled();
    changeField('Value', JSON.stringify(updated));
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledTimes(1));
    expect(updateEventRuleMock.mock.calls[0][1].condition).toEqual({ ...condition, value: updated });
  });

  it('shows a usable example for the selected condition value', async () => {
    const condition = { operator: 'payload_equals' as const, path: 'payload.state', value: { a: 1 } };
    await openCameraRuleEditor([cameraEffectFixture('start_stream')], { condition });
    const field = screen.getByLabelText('Value') as HTMLInputElement;
    changeField('Condition', 'number_greater_than');
    expect(field.placeholder).toBe('70');
    changeField('Condition', 'payload_equals');
    expect(field.placeholder).toBe('motion');
    changeField('Condition', 'payload_equals_json');
    changeField('Value', '');
    changeField('Value', field.placeholder);
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledTimes(1));
    expect(updateEventRuleMock.mock.calls[0][1].condition).toEqual({ ...condition, value: { motion: true } });
  });

  it('allows an explicit switch from a JSON condition to literal text', async () => {
    const condition = { operator: 'payload_equals' as const, path: 'payload.state', value: { a: 1 } };
    await openCameraRuleEditor([cameraEffectFixture('start_stream')], { condition });
    changeField('Condition', 'payload_equals');
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledTimes(1));
    expect(updateEventRuleMock.mock.calls[0][1].condition).toEqual({ ...condition, value: '{"a":1}' });
  });

  it('reorders effects without regenerating their IDs or mixing up their payloads', async () => {
    const first = { id: 'first-effect', type: 'notify' as const, message: 'Before', label: 'First' };
    const second = cameraEffectFixture('start_stream');
    const third = { id: 'third-effect', type: 'invoke_device_action' as const, action: 'custom', payload: { keep: ['this'] }, label: 'Third' };
    const dialog = await openCameraRuleEditor([first, second, third]);
    expect((within(dialog).getByRole('button', { name: 'Move effect 1 up' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(dialog).getByRole('button', { name: 'Move effect 3 down' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move effect 2 up' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move effect 2 down' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledTimes(1));
    const effects = updateEventRuleMock.mock.calls[0][1].effects;
    expect(effects.map((effect: ConnectedDeviceEventRuleEffect) => effect.id)).toEqual([second.id, third.id, first.id]);
    expect(effects[0]).toMatchObject(second);
    expect(effects[1]).toMatchObject(third);
    expect(effects[2]).toMatchObject(first);
  });

  it('allows custom device-rule event types when the runtime has not advertised them yet', async () => {
    listDevicesMock.mockResolvedValue([{
      id: 'device-1',
      label: 'Workbench Pi',
      status: 'online',
      runtimeKind: 'local_agent',
      trusted: true,
      firstSeenAt: '2026-05-26T10:00:00.000Z',
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }]);

    render(<ConnectedDevicesSettings />);

    await openFleetTab('Rules');
    fireEvent.click(await screen.findByRole('button', { name: 'Create rule' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Custom event alert' } });
    fireEvent.change(screen.getByLabelText('Device'), { target: { value: 'device-1' } });
    fireEvent.change(screen.getByLabelText('Event type'), { target: { value: '__custom_event_type__' } });
    fireEvent.change(screen.getByPlaceholderText('sensor.motion.detected'), { target: { value: 'sensor.custom.triggered' } });

    const createRuleButtons = screen.getAllByRole('button', { name: 'Create rule' });
    fireEvent.click(createRuleButtons[createRuleButtons.length - 1]);

    await waitFor(() => expect(createEventRuleMock).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Custom event alert',
      deviceId: 'device-1',
      eventType: 'sensor.custom.triggered',
    })));
  });

  it('creates device-action effects with optional delay and blank payload', async () => {
    listDevicesMock.mockResolvedValue([{
      id: 'device-1',
      label: 'Workbench Pi',
      status: 'online',
      runtimeKind: 'local_agent',
      trusted: true,
      supportedActions: ['lights_turn_off'],
      actionDescriptors: [{
        action: 'lights_turn_off',
        capability: 'lights',
        capabilityLabel: 'Lights',
        label: 'Turn off',
        kind: 'actuator',
      }],
      eventDescriptors: [{
        event: 'sensor.motion.cleared',
        capability: 'motion',
        capabilityLabel: 'Motion',
        label: 'Motion cleared',
      }],
      firstSeenAt: '2026-05-26T10:00:00.000Z',
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }]);

    render(<ConnectedDevicesSettings />);

    await openFleetTab('Rules');
    fireEvent.click(await screen.findByRole('button', { name: 'Create rule' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Turn light off after clear' } });
    fireEvent.change(screen.getByLabelText('Device'), { target: { value: 'device-1' } });
    fireEvent.change(screen.getByLabelText('Event type'), { target: { value: 'sensor.motion.cleared' } });
    fireEvent.change(screen.getByLabelText('Effect type'), { target: { value: 'invoke_device_action' } });
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'lights_turn_off' } });
    fireEvent.click(screen.getByLabelText('Delay before running'));
    fireEvent.change(screen.getByLabelText('Delay seconds'), { target: { value: '4' } });

    const createRuleButtons = screen.getAllByRole('button', { name: 'Create rule' });
    fireEvent.click(createRuleButtons[createRuleButtons.length - 1]);

    await waitFor(() => expect(createEventRuleMock).toHaveBeenCalled());
    const effect = createEventRuleMock.mock.calls[0][0].effects?.[0];
    expect(effect).toEqual(expect.objectContaining({
      type: 'invoke_device_action',
      action: 'lights_turn_off',
      delaySeconds: 4,
      target: { kind: 'event_device' },
    }));
    expect(effect).not.toHaveProperty('payload');
  });

  it('sends custom device actions without payload from Settings', async () => {
    listDevicesMock.mockResolvedValue([{
      id: 'device-1',
      label: 'Workbench Pi',
      status: 'online',
      runtimeKind: 'local_agent',
      trusted: true,
      supportedActions: ['custom_runtime_action'],
      eventDescriptors: [{
        event: 'sensor.motion.detected',
        capability: 'motion',
        capabilityLabel: 'Motion',
        label: 'Motion detected',
      }],
      firstSeenAt: '2026-05-26T10:00:00.000Z',
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }]);

    render(<ConnectedDevicesSettings />);

    await openFleetTab('Rules');
    fireEvent.click(await screen.findByRole('button', { name: 'Create rule' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Custom device action' } });
    fireEvent.change(screen.getByLabelText('Device'), { target: { value: 'device-1' } });
    fireEvent.change(screen.getByLabelText('Event type'), { target: { value: 'sensor.motion.detected' } });
    fireEvent.change(screen.getByLabelText('Effect type'), { target: { value: 'invoke_device_action' } });
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: '__custom_action__' } });
    fireEvent.change(screen.getByPlaceholderText('lights_turn_on'), { target: { value: 'custom_runtime_action' } });

    expect(screen.getByText(/GAIA can only configure action inputs when the device advertises parameter metadata/i)).toBeTruthy();

    const createRuleButtons = screen.getAllByRole('button', { name: 'Create rule' });
    fireEvent.click(createRuleButtons[createRuleButtons.length - 1]);

    await waitFor(() => expect(createEventRuleMock).toHaveBeenCalled());
    const effect = createEventRuleMock.mock.calls[0][0].effects?.[0];
    expect(effect).toEqual(expect.objectContaining({
      type: 'invoke_device_action',
      action: 'custom_runtime_action',
    }));
    expect(effect).not.toHaveProperty('payload');
  });

  it('builds device-action payloads from descriptor parameter controls', async () => {
    listDevicesMock.mockResolvedValue([{
      id: 'device-1',
      label: 'Workbench Pi',
      status: 'online',
      runtimeKind: 'local_agent',
      trusted: true,
      supportedActions: ['lights_set_brightness'],
      actionDescriptors: [{
        action: 'lights_set_brightness',
        capability: 'lights',
        capabilityLabel: 'Lights',
        label: 'Set brightness',
        kind: 'actuator',
        parameters: [{
          name: 'brightness',
          label: 'Brightness',
          type: 'integer',
          required: true,
          min: 0,
          max: 100,
          step: 1,
          unit: '%',
          defaultValue: 100,
        }],
      }],
      eventDescriptors: [{
        event: 'sensor.motion.detected',
        capability: 'motion',
        capabilityLabel: 'Motion',
        label: 'Motion detected',
      }],
      firstSeenAt: '2026-05-26T10:00:00.000Z',
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }]);

    render(<ConnectedDevicesSettings />);

    await openFleetTab('Rules');
    fireEvent.click(await screen.findByRole('button', { name: 'Create rule' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Dim motion light' } });
    fireEvent.change(screen.getByLabelText('Device'), { target: { value: 'device-1' } });
    fireEvent.change(screen.getByLabelText('Event type'), { target: { value: 'sensor.motion.detected' } });
    fireEvent.change(screen.getByLabelText('Effect type'), { target: { value: 'invoke_device_action' } });
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'lights_set_brightness' } });
    fireEvent.change(screen.getByLabelText('Brightness *'), { target: { value: '42' } });

    const createRuleButtons = screen.getAllByRole('button', { name: 'Create rule' });
    fireEvent.click(createRuleButtons[createRuleButtons.length - 1]);

    await waitFor(() => expect(createEventRuleMock).toHaveBeenCalled());
    const effect = createEventRuleMock.mock.calls[0][0].effects?.[0];
    expect(effect).toEqual(expect.objectContaining({
      type: 'invoke_device_action',
      action: 'lights_set_brightness',
      payload: { brightness: 42 },
    }));
  });

  it('treats required boolean device-action parameters as valid when set to false', async () => {
    listDevicesMock.mockResolvedValue([{
      id: 'device-1',
      label: 'Workbench Arduino Controller',
      status: 'online',
      runtimeKind: 'local_agent',
      trusted: true,
      supportedActions: ['led_set_state'],
      actionDescriptors: [{
        action: 'led_set_state',
        capability: 'led',
        capabilityLabel: 'LED',
        label: 'Set built-in LED',
        kind: 'actuator',
        parameters: [{
          name: 'on',
          label: 'On',
          type: 'boolean',
          required: true,
        }],
      }],
      eventDescriptors: [{
        event: 'sensor.motion.cleared',
        capability: 'motion',
        capabilityLabel: 'Motion',
        label: 'Motion cleared',
      }],
      firstSeenAt: '2026-05-26T10:00:00.000Z',
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }]);

    render(<ConnectedDevicesSettings />);

    await openFleetTab('Rules');
    fireEvent.click(await screen.findByRole('button', { name: 'Create rule' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Turn Arduino LED off' } });
    fireEvent.change(screen.getByLabelText('Device'), { target: { value: 'device-1' } });
    fireEvent.change(screen.getByLabelText('Event type'), { target: { value: 'sensor.motion.cleared' } });
    fireEvent.change(screen.getByLabelText('Effect type'), { target: { value: 'invoke_device_action' } });
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'led_set_state' } });

    const onSwitch = screen.getByLabelText('On') as HTMLInputElement;
    expect(onSwitch.checked).toBe(false);

    const createRuleButtons = screen.getAllByRole('button', { name: 'Create rule' });
    fireEvent.click(createRuleButtons[createRuleButtons.length - 1]);

    await waitFor(() => expect(createEventRuleMock).toHaveBeenCalled());
    const effect = createEventRuleMock.mock.calls[0][0].effects?.[0];
    expect(effect).toEqual(expect.objectContaining({
      type: 'invoke_device_action',
      action: 'led_set_state',
      payload: { on: false },
    }));
  });

  it('clears a rule device binding when editing back to any device', async () => {
    listDevicesMock.mockResolvedValue([{
      id: 'device-1',
      label: 'Workbench Pi',
      status: 'online',
      runtimeKind: 'local_agent',
      trusted: true,
      firstSeenAt: '2026-05-26T10:00:00.000Z',
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }]);
    listEventRulesMock.mockResolvedValue([{
      id: 'rule-1',
      name: 'Motion alert',
      enabled: true,
      deviceId: 'device-1',
      eventType: 'sensor.motion.detected',
      effects: [{
        id: 'effect-1',
        type: 'notify',
        enabled: true,
        required: true,
        delivery: 'notification_only',
        message: 'Motion detected.',
      }],
      cooldownSeconds: 300,
      failureBackoffSeconds: 60,
      hourlyAttemptLimit: 12,
      attemptCount: 0,
      triggerCount: 0,
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }]);

    render(<ConnectedDevicesSettings />);

    await openFleetTab('Rules');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Device'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));

    await waitFor(() => expect(updateEventRuleMock).toHaveBeenCalledWith('rule-1', expect.objectContaining({
      deviceId: null,
    })));
  });

  it('validates numeric rule condition values before saving', async () => {
    listDevicesMock.mockResolvedValue([{
      id: 'device-1',
      label: 'Workbench Pi',
      status: 'online',
      runtimeKind: 'local_agent',
      trusted: true,
      firstSeenAt: '2026-05-26T10:00:00.000Z',
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }]);

    render(<ConnectedDevicesSettings />);

    await openFleetTab('Rules');
    fireEvent.click(await screen.findByRole('button', { name: 'Create rule' }));
    fireEvent.change(screen.getByLabelText('Event type'), { target: { value: '__custom_event_type__' } });
    fireEvent.change(screen.getByPlaceholderText('sensor.motion.detected'), { target: { value: 'sensor.temperature.reading' } });
    fireEvent.change(screen.getByLabelText('Condition'), { target: { value: 'number_greater_than' } });
    fireEvent.change(screen.getByLabelText('Payload path'), { target: { value: 'payload.celsius' } });
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: 'not-a-number' } });

    const createRuleButtons = screen.getAllByRole('button', { name: 'Create rule' });
    fireEvent.click(createRuleButtons[createRuleButtons.length - 1]);

    expect(await screen.findByText('Numeric conditions need a valid number.')).toBeTruthy();
    expect(createEventRuleMock).not.toHaveBeenCalled();
  });

  it('requires an explicit runtime choice when multiple runtimes are available', async () => {
    listDevicesMock.mockResolvedValue([]);
    listDeviceRuntimesMock.mockResolvedValue([
      {
        name: 'pi',
        displayName: 'Raspberry Pi / virtual Pi',
        defaultDeviceKind: 'raspberry_pi',
        defaultLabel: 'Workbench Raspberry Pi',
      },
      {
        name: 'lights_bridge',
        displayName: 'Lights bridge',
        defaultDeviceKind: 'lights_bridge',
        defaultLabel: 'Workshop Lights',
      },
    ]);

    render(<ConnectedDevicesSettings />);

    fireEvent.click(await screen.findByRole('button', { name: 'Enroll Device' }));

    const runtimeSelect = await screen.findByRole('combobox', { name: 'Device Runtime' }) as HTMLSelectElement;
    expect(runtimeSelect.value).toBe('');
    expect(screen.queryByDisplayValue('Workbench Raspberry Pi')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Create Code' }));

    expect(await screen.findByText('Choose or enter a device runtime before creating a code.')).toBeTruthy();
    expect(createEnrollmentMock).not.toHaveBeenCalled();
  });

  it('rotates a device key and shows import instructions without guessing an unknown runtime', async () => {
    listDevicesMock.mockResolvedValue([{
      id: 'device-1',
      label: 'Custom device',
      status: 'offline',
      runtimeKind: 'local_agent',
      trusted: true,
      platform: 'linux',
      defaultPermissions: { read: true, write: true, shell: true, gui: true },
      firstSeenAt: '2026-05-26T10:00:00.000Z',
      createdAt: '2026-05-26T10:00:00.000Z',
      updatedAt: '2026-05-26T10:00:00.000Z',
    }]);
    rotateDeviceCredentialMock.mockResolvedValue({
      deviceId: 'device-1',
      keyPrefix: 'gdk_rotated1',
      deviceKey: 'gdk_rotated1_secret',
      credential: {
        id: 'credential-2',
        deviceId: 'device-1',
        method: 'device_key',
        keyPrefix: 'gdk_rotated1',
        scopes: ['local_agent.session:create'],
        createdAt: '2026-05-26T10:00:00.000Z',
        updatedAt: '2026-05-26T10:00:00.000Z',
      },
    });

    render(<ConnectedDevicesSettings />);

    await openFleetTab('Devices');
    expect(await screen.findByText('Custom device')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Rotate key' }));
    expect(await screen.findByText('Rotate device key?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Rotate key now' }));

    await waitFor(() => expect(rotateDeviceCredentialMock).toHaveBeenCalledWith('device-1'));
    expect(await screen.findByText('New device key created')).toBeTruthy();
    expect(screen.getByText('gdk_rotated1_secret')).toBeTruthy();
    expect(screen.getByText(/--runtime <runtime>/)).toBeTruthy();
  });

  it('keeps every access, lifecycle, component and delivery field available in expandable device details', async () => {
    const time = '2026-10-16T12:00:00.000Z';
    listDevicesMock.mockResolvedValue([cameraDeviceFixture({
      label: 'Detailed Pi', platform: 'linux', clientVersion: '1.5.5',
      defaultWorkingDirectory: '/work', defaultAllowedRoots: ['/work', '/captures'],
      health: {
        status: 'online', lastSeenAt: time, lastHeartbeatAt: time, lastEventAt: time,
        activeConnectionCount: 1, recentReconnectCount: 7, artifactPendingCount: 3,
        artifactPendingBytes: 2048, artifactOldestPendingAgeMs: 60_000,
        lastIssue: { eventType: 'device.health.warning', severity: 'warn', occurredAt: time, receivedAt: time },
      },
      components: [{ id: 'camera', label: 'Workbench camera', type: 'camera', role: 'publisher', connection: 'csi', status: 'online', lastSeenAt: time }],
      latestConnection: {
        id: 'connection', sessionId: 'session', status: 'connected', runtimeKind: 'local_agent', transport: 'local_agent_websocket',
        workingDirectory: '/work', allowedRoots: ['/work', '/captures'],
        permissions: { read: true, write: true, shell: false, gui: false },
        connectedAt: time, disconnectedAt: time, lastHeartbeatAt: time, expiresAt: time,
        capabilitySnapshotAcceptedAt: time, createdAt: time, updatedAt: time,
        metadata: {
          runtime: { name: 'linux', instance: 'bench', profile: 'pi-hardware', executionIdentity: 'privileged', effectiveUserClass: 'root', displayBackend: 'headless' },
          eventDeliveryHealth: { pendingCount: 2, pendingBytes: 3072, oldestPendingAgeMs: 30_000, overflowed: true },
        },
      },
    })]);
    listEventsMock.mockResolvedValue([{ id: 'motion', deviceId: 'camera-1', eventType: 'sensor.motion.detected', payload: { motion: true }, severity: 'info', occurredAt: time, receivedAt: time }]);

    render(<ConnectedDevicesSettings />);
    await openFleetTab('Devices');
    const card = await screen.findByRole('article', { name: 'Detailed Pi' });
    const details = card.querySelector('details.connected-device-details')!;

    expect(details).not.toHaveAttribute('open');
    expect(within(card).getByText(/This agent runs with root authority/)).toBeVisible();
    expect(within(card).getByText('Last issue: device.health.warning')).toBeVisible();
    fireEvent.click(within(card).getByText('Device details', { selector: 'summary' }));
    expect(details).toHaveAttribute('open');

    const fields = Object.fromEntries(Array.from(card.querySelectorAll('.connected-device-field')).map(field => [
      field.querySelector('.connected-device-field__label')!.textContent,
      field.querySelector('.connected-device-field__value')!.textContent,
    ]));
    expect(fields).toEqual({
      Runtime: 'linux', Instance: 'bench', Profile: 'pi-hardware', 'Execution Identity': 'Privileged',
      'Effective User': 'Root', 'Display Backend': 'HEADLESS', 'Working Directory': '/work',
      'Allowed Roots': '/work/captures', Permissions: 'readwrite',
      Created: new Date('2026-09-06T12:00:00.000Z').toLocaleString(),
      Connected: new Date(time).toLocaleString(), Disconnected: new Date(time).toLocaleString(),
      'Last Seen': new Date(time).toLocaleString(), Expires: new Date(time).toLocaleString(),
    });
    expect(within(card).getByText('Workbench camera')).toBeVisible();
    expect(within(card).getByText('camera · publisher · csi')).toBeVisible();
    const health = within(card).getByRole('region', { name: 'Device health' });
    expect(health).toHaveTextContent('Reconnects 24h 7');
    expect(health).toHaveTextContent('Pending artifacts 3');
    expect(health).toHaveTextContent('Staged artifact data 2.0 KiB');
    expect(health).toHaveTextContent('Oldest artifact 1 min');
    const delivery = within(card).getByRole('region', { name: 'Event delivery health' });
    expect(delivery).toHaveTextContent('Pending 2');
    expect(delivery).toHaveTextContent('Queued data 3.0 KiB');
    expect(delivery).toHaveTextContent('Oldest pending 30 sec');
    expect(delivery).toHaveTextContent('Outbox full');
    expect(await within(card).findByText('{"motion":true}')).toBeVisible();
    expect(within(card).getByText(/Capability state accepted/)).toBeVisible();
    fireEvent.click(within(card).getByText('Device details', { selector: 'summary' }));
    expect(details).not.toHaveAttribute('open');
    expect(within(card).getByText(/This agent runs with root authority/)).toBeVisible();
  });

  it('filters devices by identity, capabilities and status without changing the fleet overview', async () => {
    listDevicesMock.mockResolvedValue([
      cameraDeviceFixture({ label: 'Workbench Pi', status: 'online', platform: 'linux', actionDescriptors: [{ action: 'lights_turn_on', label: 'Turn on', kind: 'actuator', capability: 'lights', capabilityLabel: 'Lights' }] }),
      cameraDeviceFixture({ id: 'offline', label: 'Garage Arduino', status: 'offline', platform: 'arduino' }),
      cameraDeviceFixture({ id: 'revoked', label: 'Retired Pi', status: 'revoked' }),
    ]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Devices');

    fireEvent.change(screen.getByLabelText('Search devices'), { target: { value: 'lights' } });
    expect(screen.getByRole('article', { name: 'Workbench Pi' })).toBeVisible();
    expect(screen.queryByRole('article', { name: 'Garage Arduino' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Device status'), { target: { value: 'offline' } });
    expect(screen.getByText('No devices match these filters')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getAllByRole('article')).toHaveLength(2);
    fireEvent.change(screen.getByLabelText('Search devices'), { target: { value: 'garage' } });
    await openFleetTab('Overview');
    expect(screen.getByRole('button', { name: /Devices\s*2/ })).toBeVisible();
    await openFleetTab('Devices');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show revoked' }));
    expect(screen.getAllByRole('article')).toHaveLength(3);
  });

  it('does not replace newer event filter results with an older response', async () => {
    let resolveOlder!: (events: unknown[]) => void;
    const older = new Promise<unknown[]>(resolve => { resolveOlder = resolve; });
    const event = (name: string) => ({ id: name, deviceId: 'camera-1', eventType: name, payload: {}, severity: 'info', receivedAt: '2026-10-16T12:00:00.000Z' });
    listFleetEventsMock.mockReturnValueOnce(older).mockResolvedValueOnce([event('newer.event')]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Events');
    await waitFor(() => expect(listFleetEventsMock).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText('Filter events by type'), { target: { value: 'newer' } });
    expect(await screen.findByText('newer.event')).toBeVisible();
    await act(async () => resolveOlder([event('older.event')]));
    expect(screen.queryByText('older.event')).toBeNull();
    expect(screen.getByText('newer.event')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByLabelText('Filter events by type')).toHaveValue('');
  });

  it('does not replace newer command filter results with an older response', async () => {
    let resolveOlder!: (commands: unknown[]) => void;
    const older = new Promise<unknown[]>(resolve => { resolveOlder = resolve; });
    const command = (action: string) => ({ id: action, kind: 'action_audit', action, status: 'success', runtimeKind: 'local_agent', createdAt: '2026-10-16T12:00:00.000Z' });
    listCommandsMock.mockImplementation((options: { action?: string }) => options.action === 'newer'
      ? Promise.resolve([command('newer_action')]) : older);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Commands');

    fireEvent.change(screen.getByLabelText('Filter commands by action'), { target: { value: 'newer' } });
    expect(await screen.findByText('newer_action')).toBeVisible();
    await act(async () => resolveOlder([command('older_action')]));
    expect(screen.queryByText('older_action')).toBeNull();
    expect(screen.getByText('newer_action')).toBeVisible();
  });

  it('keeps a rule when deletion is canceled and displays a failed deletion inside the confirmation', async () => {
    listEventRulesMock.mockResolvedValue([ruleFixture([])]);
    deleteEventRuleMock.mockRejectedValue(new Error('Rule could not be deleted.'));
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Rules');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Delete device rule?' })).getByRole('button', { name: 'Cancel' }));
    expect(deleteEventRuleMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete device rule?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete rule' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Rule could not be deleted.');
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('shows elapsed pairing codes as expired without offering a stale cancel action', async () => {
    listDevicesMock.mockResolvedValue([]);
    listEnrollmentsMock.mockResolvedValue([{
      id: 'expired-code', status: 'pending', runtimeKind: 'local_agent', requestedLabel: 'Expired Pi pairing',
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    }]);
    render(<ConnectedDevicesSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Enroll Device' }));
    const panel = screen.getByRole('dialog', { name: 'Enroll Device' });

    expect(await within(panel).findByText(/expired - expires/)).toBeVisible();
    expect(within(panel).queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(revokeEnrollmentMock).not.toHaveBeenCalled();
  });

  it('keeps a device event loading failure distinct from an empty history and supports retry', async () => {
    const recentEvent = { id: 'recent', deviceId: 'camera-1', eventType: 'sensor.motion.detected', payload: {}, severity: 'info' };
    listDevicesMock.mockResolvedValue([cameraDeviceFixture()]);
    listEventsMock.mockResolvedValue([recentEvent]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Devices');
    fireEvent.click(screen.getByText('Device details', { selector: 'summary' }));
    const viewEvents = await screen.findByRole('button', { name: 'View events' });

    listEventsMock.mockRejectedValueOnce(new Error('Event history is unavailable.'));
    fireEvent.click(viewEvents);
    const dialog = await screen.findByRole('dialog', { name: 'Trixie camera events' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Event history is unavailable.');
    expect(within(dialog).queryByText('No events reported yet.')).toBeNull();

    listEventsMock.mockResolvedValueOnce([recentEvent]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retry' }));
    expect(await within(dialog).findByText('Motion detected')).toBeVisible();
    expect(within(dialog).queryByRole('alert')).toBeNull();
  });
  it('opens matching device lists from fleet totals and resets unrelated filters', async () => {
    listDevicesMock.mockResolvedValue([
      cameraDeviceFixture({ id: 'online', label: 'Online Pi' }),
      cameraDeviceFixture({ id: 'offline', label: 'Offline Pi', status: 'offline' }),
      cameraDeviceFixture({ id: 'revoked', label: 'Retired Pi', status: 'revoked' }),
    ]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Devices');
    expect(screen.getByRole('button', { name: 'Show all devices' })).toHaveAccessibleDescription('3');
    expect(screen.getByRole('button', { name: 'Show online devices' })).toHaveAccessibleDescription('1');
    expect(screen.getByRole('button', { name: 'Show offline devices' })).toHaveAccessibleDescription('1');
    expect(screen.getByRole('button', { name: 'Show device rules' })).toHaveAccessibleDescription('0');
    fireEvent.change(screen.getByLabelText('Search devices'), { target: { value: 'not-found' } });

    fireEvent.click(screen.getByRole('button', { name: 'Show offline devices' }));
    expect(screen.getByLabelText('Search devices')).toHaveValue('');
    expect(screen.getByLabelText('Device status')).toHaveValue('offline');
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByRole('article', { name: 'Offline Pi' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Show online devices' }));
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByRole('article', { name: 'Online Pi' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Show all devices' }));
    expect(screen.getAllByRole('article')).toHaveLength(3);
    expect(screen.getByRole('article', { name: 'Retired Pi' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Show device rules' }));
    expect(screen.getByRole('region', { name: 'Device rules' })).toBeVisible();
  });

  it('expands only the displayed devices and preserves individual choices across refresh and tabs', async () => {
    listDevicesMock.mockResolvedValue([
      cameraDeviceFixture({ id: 'pi', label: 'Workbench Pi' }),
      cameraDeviceFixture({ id: 'arduino', label: 'Garage Arduino', status: 'offline' }),
    ]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Devices');
    fireEvent.change(screen.getByLabelText('Search devices'), { target: { value: 'workbench' } });
    fireEvent.click(screen.getByRole('button', { name: 'Expand all details' }));
    expect(screen.getByRole('article', { name: 'Workbench Pi' }).querySelector('.connected-device-details')).toHaveAttribute('open');

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByRole('article', { name: 'Garage Arduino' }).querySelector('.connected-device-details')).not.toHaveAttribute('open');
    fireEvent.click(screen.getByRole('button', { name: 'Expand all details' }));
    expect(screen.getAllByRole('article').every(card => card.querySelector('.connected-device-details')?.hasAttribute('open'))).toBe(true);

    const card = screen.getByRole('article', { name: 'Workbench Pi' });
    fireEvent.click(within(card).getByText('Device details', { selector: 'summary' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Expand all details' })).toBeVisible());
    fireEvent.click(screen.getByRole('button', { name: /^Refresh$/ }));
    await waitFor(() => expect(listDevicesMock).toHaveBeenCalledTimes(2));
    await openFleetTab('Overview');
    await openFleetTab('Devices');
    expect(screen.getByRole('article', { name: 'Workbench Pi' }).querySelector('.connected-device-details')).not.toHaveAttribute('open');
    expect(screen.getByRole('article', { name: 'Garage Arduino' }).querySelector('.connected-device-details')).toHaveAttribute('open');

    fireEvent.click(screen.getByRole('button', { name: 'Expand all details' }));
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all details' }));
    expect(screen.getAllByRole('article').some(item => item.querySelector('.connected-device-details')?.hasAttribute('open'))).toBe(false);
  });

  it('copies the device identifier and retains a selectable identifier when copying fails', async () => {
    const previousClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    try {
      listDevicesMock.mockResolvedValue([cameraDeviceFixture()]);
      render(<ConnectedDevicesSettings />);
      await openFleetTab('Devices');
      fireEvent.click(screen.getByRole('button', { name: 'Expand all details' }));
      const copyButton = screen.getByRole('button', { name: 'Copy device ID for Trixie camera' });
      fireEvent.click(copyButton);
      expect(await screen.findByText('Device ID copied')).toBeVisible();
      expect(writeText).toHaveBeenCalledWith('camera-1');

      writeText.mockRejectedValueOnce(new Error('Clipboard denied'));
      fireEvent.click(copyButton);
      expect(await screen.findByRole('alert')).toHaveTextContent('Select the device ID above');
      expect(screen.getByText('camera-1', { selector: 'code' })).toBeVisible();
      expect(screen.queryByText('Device ID copied')).toBeNull();
    } finally {
      if (previousClipboard) Object.defineProperty(navigator, 'clipboard', previousClipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('keeps the last successful device-list timestamp when refresh fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-16T20:00:00.000Z'));

    try {
      listDevicesMock.mockResolvedValue([cameraDeviceFixture()]);
      render(<ConnectedDevicesSettings />);
      const freshness = await screen.findByText(/Device list updated/);
      expect(freshness.querySelector('time')).toHaveAttribute('datetime', '2026-10-16T20:00:00.000Z');
      expect(screen.getByText('Recent', { selector: 'strong' })).toBeVisible();
      vi.setSystemTime(new Date('2026-10-16T20:05:00.000Z'));
      listDevicesMock.mockRejectedValueOnce(new Error('Device list unavailable'));
      fireEvent.click(screen.getByRole('button', { name: /^Refresh$/ }));

      expect(await screen.findByRole('alert')).toHaveTextContent('Device list unavailable');
      expect(freshness.querySelector('time')).toHaveAttribute('datetime', '2026-10-16T20:00:00.000Z');
    } finally {
      vi.useRealTimers();
    }
  });

  it('finds devices by advertised event names, labels and capability names', async () => {
    listDevicesMock.mockResolvedValue([cameraDeviceFixture({
      supportedEvents: ['sensor.motion.detected', 'sensor.motion.cleared'],
    })]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Devices');

    for (const query of ['motion', 'Motion detected', 'sensor.motion.detected', 'sensor.motion.cleared']) {
      fireEvent.change(screen.getByLabelText('Search devices'), { target: { value: query } });
      expect(screen.getByRole('article', { name: 'Trixie camera' })).toBeVisible();
    }
  });

  it('searches active connection capabilities and falls back to saved capabilities after disconnect', async () => {
    const device = cameraDeviceFixture({
      actionDescriptors: [{ action: 'saved_action', label: 'Saved action', capability: 'saved', capabilityLabel: 'Saved capability', kind: 'actuator' }],
      latestConnection: {
        id: 'connection', sessionId: 'session', status: 'connected', transport: 'local_agent_websocket',
        runtimeKind: 'local_agent', allowedRoots: [], permissions: { read: true, write: false, shell: false, gui: false },
        createdAt: '2026-10-16T12:00:00.000Z', updatedAt: '2026-10-16T12:00:00.000Z',
        supportedActions: ['current_action'], supportedEvents: ['current.event'],
        actionDescriptors: [{ action: 'current_action', label: 'Current action', capability: 'current', capabilityLabel: 'Current capability', kind: 'actuator' }],
        eventDescriptors: [{ event: 'current.event', label: 'Humidity changed', capability: 'humidity', capabilityLabel: 'Humidity' }],
      },
    });
    listDevicesMock.mockResolvedValue([device]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Devices');

    for (const query of ['current_action', 'Current capability', 'Humidity', 'current.event']) {
      fireEvent.change(screen.getByLabelText('Search devices'), { target: { value: query } });
      expect(screen.getByRole('article', { name: 'Trixie camera' })).toBeVisible();
    }
    fireEvent.change(screen.getByLabelText('Search devices'), { target: { value: 'saved_action' } });
    expect(screen.queryByRole('article', { name: 'Trixie camera' })).toBeNull();

    listDevicesMock.mockResolvedValue([{ ...device, latestConnection: { ...device.latestConnection!, status: 'disconnected' } }]);
    fireEvent.click(screen.getByRole('button', { name: /^Refresh$/ }));
    expect(await screen.findByRole('article', { name: 'Trixie camera' })).toBeVisible();
    fireEvent.change(screen.getByLabelText('Search devices'), { target: { value: 'motion' } });
    expect(screen.getByRole('article', { name: 'Trixie camera' })).toBeVisible();
  });

  it('opens degraded devices and groups failed command statuses without losing device details', async () => {
    listDevicesMock.mockResolvedValue([
      cameraDeviceFixture({ components: [{ id: 'camera', type: 'camera', status: 'degraded', label: 'Camera publisher' }] }),
      cameraDeviceFixture({ id: 'healthy', label: 'Healthy Pi' }),
    ]);
    render(<ConnectedDevicesSettings />);
    await screen.findByText('Device list updated', { exact: false });
    fireEvent.click(screen.getByRole('button', { name: 'Show devices with degraded components' }));
    expect(screen.getByRole('article', { name: 'Trixie camera' })).toBeVisible();
    expect(screen.queryByRole('article', { name: 'Healthy Pi' })).toBeNull();
    expect(screen.getByLabelText('Components needing attention')).toBeChecked();
    expect(screen.getByText('Camera publisher')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Show commands needing attention' }));
    await waitFor(() => expect(listCommandsMock).toHaveBeenLastCalledWith(expect.objectContaining({ statusGroup: 'attention', status: undefined })));
    expect(screen.getByLabelText('Filter commands by status')).toHaveValue('attention');
  });

  it('applies server time bounds and restores filters after following device history links', async () => {
    listDevicesMock.mockResolvedValue([cameraDeviceFixture()]);
    listFleetEventsMock.mockResolvedValue([{
      id: 'event-1', deviceId: 'camera-1', sessionId: 'session', eventType: 'sensor.motion.detected',
      severity: 'info', occurredAt: '2026-10-16T12:00:00Z', receivedAt: '2026-10-16T12:00:01Z',
    }]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Events');
    fireEvent.change(screen.getByLabelText('Filter events by severity'), { target: { value: 'info' } });
    fireEvent.change(screen.getByLabelText('From (local time)'), { target: { value: '2026-10-16T08:00' } });
    fireEvent.change(screen.getByLabelText('Before (local time)'), { target: { value: '2026-10-16T09:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply time range' }));
    const from = new Date('2026-10-16T08:00').toISOString();
    const to = new Date('2026-10-16T09:00').toISOString();
    await waitFor(() => expect(listFleetEventsMock).toHaveBeenLastCalledWith(expect.objectContaining({ from, to, severity: 'info', offset: 0 })));

    fireEvent.click(screen.getByText('Motion detected').closest('summary')!);
    fireEvent.click(screen.getByRole('button', { name: 'View device' }));
    expect(screen.getByLabelText('Search devices')).toHaveValue('camera-1');
    fireEvent.click(screen.getByRole('button', { name: 'Back to Events' }));
    expect(screen.getByLabelText('Filter events by severity')).toHaveValue('info');
    expect(screen.getByLabelText('From (local time)')).toHaveValue('2026-10-16T08:00');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(listFleetEventsMock).toHaveBeenLastCalledWith(expect.not.objectContaining({ from })));
  });

  it('does not submit an inverted time range', async () => {
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Commands');
    fireEvent.change(screen.getByLabelText('From (local time)'), { target: { value: '2026-10-16T09:00' } });
    fireEvent.change(screen.getByLabelText('Before (local time)'), { target: { value: '2026-10-16T08:00' } });
    expect(screen.getByRole('button', { name: 'Apply time range' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('The end must be later than the start.');
  });

  it('retains expanded device details across automatic refreshes', async () => {
    listDevicesMock.mockResolvedValue([cameraDeviceFixture()]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Devices');
    fireEvent.click(screen.getByText('Device details'));
    const details = screen.getByText('Device details').closest('details')!;
    expect(details.open).toBe(true);

    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByLabelText('Auto-refresh'));
      listDevicesMock.mockResolvedValue([cameraDeviceFixture({ label: 'Refreshed Pi' })]);
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(screen.getByRole('article', { name: 'Refreshed Pi' })).toBeVisible();
      expect(details.open).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('pauses automatic history refresh after loading older pages', async () => {
    const events = Array.from({ length: 50 }, (_, index) => ({
      id: `event-${index}`, deviceId: 'camera-1', sessionId: 'session', eventType: 'motion', severity: 'info',
      occurredAt: '2026-10-16T12:00:00Z', receivedAt: '2026-10-16T12:00:01Z',
    }));
    listFleetEventsMock.mockResolvedValueOnce(events).mockResolvedValueOnce([{ ...events[0], id: 'older-event' }]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Events');
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    await screen.findByText(/51 loaded/);
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByLabelText('Auto-refresh'));
      expect(screen.getByText('Auto-refresh paused: you are viewing older history.')).toBeVisible();
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(listFleetEventsMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['background', 'foreground'])('reads fresh state and retains loading when a mutation overlaps an unfinished %s refresh', async refreshKind => {
    const online = cameraDeviceFixture();
    listDevicesMock.mockResolvedValue([online]);
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Devices');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled());

    let finishBackground!: (value: unknown[]) => void;
    listEnrollmentsMock.mockImplementationOnce(() => new Promise(resolve => { finishBackground = resolve; }));
    vi.useFakeTimers();
    try {
      if (refreshKind === 'background') {
        fireEvent.click(screen.getByLabelText('Auto-refresh'));
        await act(() => vi.advanceTimersByTimeAsync(10_000));
      } else {
        await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Refresh' })));
      }
      expect(listDevicesMock).toHaveBeenCalledTimes(2);

      let finishFreshRead!: (value: unknown[]) => void;
      listEnrollmentsMock.mockImplementationOnce(() => new Promise(resolve => { finishFreshRead = resolve; }));
      const offline = { ...online, status: 'offline' };
      listDevicesMock.mockResolvedValue([offline]);
      disconnectDeviceMock.mockResolvedValue(offline);
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Disconnect' })));
      expect(disconnectDeviceMock).toHaveBeenCalledWith(online.id);
      expect(listDevicesMock).toHaveBeenCalledTimes(2);

      await act(async () => finishBackground([]));
      expect(listDevicesMock).toHaveBeenCalledTimes(3);
      expect(screen.getByRole('button', { name: 'Refresh' })).toBeDisabled();
      await act(async () => finishFreshRead([]));
      expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();
      expect(within(screen.getByRole('article', { name: 'Trixie camera' })).getByText(/^offline$/i)).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retains a failed action alert when automatic fleet reads recover', async () => {
    listDevicesMock.mockResolvedValue([cameraDeviceFixture()]);
    disconnectDeviceMock.mockRejectedValueOnce(new Error('Disconnect failed test'));
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Devices');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Disconnect' })));
    expect(screen.getByRole('alert')).toHaveTextContent('Disconnect failed test');

    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByLabelText('Auto-refresh'));
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(listDevicesMock).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('alert')).toHaveTextContent('Disconnect failed test');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['Events', 'Commands', 'Overview'] as const)('queues a fresh %s read behind polling and keeps page Refresh busy', async tab => {
    const historyRead = vi.fn().mockResolvedValue([]);
    if (tab === 'Events') listFleetEventsMock.mockImplementation(historyRead);
    else if (tab === 'Overview') listCommandsMock.mockImplementation(historyRead);
    else listCommandsMock.mockImplementation(options => Object.hasOwn(options, 'status') ? historyRead(options) : Promise.resolve([]));

    render(<ConnectedDevicesSettings />);
    await openFleetTab(tab);
    const panelName = { Events: 'Connected device events', Commands: 'Connected device commands', Overview: 'Connected devices overview' }[tab];
    const panel = screen.getByRole('region', { name: panelName });
    if (tab !== 'Overview') await waitFor(() => expect(within(panel).getByRole('button', { name: 'Refresh' })).toBeEnabled());
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Refresh' })[0]).toBeEnabled());

    let finishBackground!: (value: unknown[]) => void;
    let finishForeground!: (value: unknown[]) => void;
    historyRead.mockImplementationOnce(() => new Promise(resolve => { finishBackground = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { finishForeground = resolve; }));
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByLabelText('Auto-refresh'));
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(historyRead).toHaveBeenCalledTimes(2);

      await act(async () => fireEvent.click(screen.getAllByRole('button', { name: 'Refresh' })[0]));
      expect(historyRead).toHaveBeenCalledTimes(2);
      await act(async () => finishBackground([]));
      expect(historyRead).toHaveBeenCalledTimes(3);
      expect(screen.getAllByRole('button', { name: 'Refresh' })[0]).toBeDisabled();

      const record = tab === 'Events'
        ? { id: 'fresh-row', deviceId: 'camera-1', eventType: 'fresh_history', severity: 'info', receivedAt: '2026-10-16T12:00:00Z' }
        : { id: 'fresh-row', deviceId: 'camera-1', kind: 'action_audit', action: 'fresh_history', status: 'success', createdAt: '2026-10-16T12:00:00Z' };
      await act(async () => finishForeground([record]));
      expect(screen.getByText(/fresh_history/)).toBeVisible();
      expect(screen.getAllByRole('button', { name: 'Refresh' })[0]).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears unapplied date drafts and validation along with the other event filters', async () => {
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Events');
    fireEvent.change(screen.getByLabelText('Filter events by severity'), { target: { value: 'warn' } });
    fireEvent.change(screen.getByLabelText('From (local time)'), { target: { value: '2026-10-16T09:00' } });
    fireEvent.change(screen.getByLabelText('Before (local time)'), { target: { value: '2026-10-16T08:00' } });
    expect(screen.getByRole('alert')).toHaveTextContent('The end must be later than the start.');

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(screen.getByLabelText('From (local time)')).toHaveValue(''));
    expect(screen.getByLabelText('Before (local time)')).toHaveValue('');
    expect(screen.getByLabelText('Filter events by severity')).toHaveValue('');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('loads bookmarked command filters and preserves them through browser navigation', async () => {
    listDevicesMock.mockResolvedValue([cameraDeviceFixture()]);
    renderComponent(<MemoryRouter initialEntries={['/connected-devices?tab=commands&commandDevice=camera-1&commandStatus=attention&action=camera.capture&runtime=local_agent&commandFrom=2026-10-01T00:00:00.000Z&sort=name']}>
      <NavigationProbe />
      <ConnectedDevicesSettings />
    </MemoryRouter>);

    expect(await screen.findByLabelText('Filter commands by device')).toHaveValue('camera-1');
    expect(screen.getByLabelText('Filter commands by status')).toHaveValue('attention');
    await waitFor(() => expect(listCommandsMock).toHaveBeenCalledWith(expect.objectContaining({
      deviceId: 'camera-1', statusGroup: 'attention', action: 'camera.capture', runtimeKind: 'local_agent', from: '2026-10-01T00:00:00.000Z',
    })));

    await openFleetTab('Devices');
    expect(screen.getByLabelText('Sort devices')).toHaveValue('name');
    fireEvent.change(screen.getByLabelText('Sort devices'), { target: { value: 'last-seen' } });
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }));
    await waitFor(() => expect(screen.getByLabelText('Sort devices')).toHaveValue('name'));
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }));
    await waitFor(() => expect(screen.getByLabelText('Filter commands by status')).toHaveValue('attention'));
    fireEvent.click(screen.getByRole('button', { name: 'Browser forward' }));
    await waitFor(() => expect(screen.getByLabelText('Sort devices')).toHaveValue('name'));
  });

  it('opens a bookmarked device with its full details and keeps details collapsible', async () => {
    listDevicesMock.mockResolvedValue([cameraDeviceFixture(), cameraDeviceFixture({ id: 'other', label: 'Other camera' })]);
    renderComponent(<MemoryRouter initialEntries={['/connected-devices?tab=devices&search=camera-1&revoked=1&sort=last-seen']}>
      <ConnectedDevicesSettings />
    </MemoryRouter>);

    const card = await screen.findByRole('article', { name: 'Trixie camera' });
    expect(screen.queryByRole('article', { name: 'Other camera' })).toBeNull();
    const details = card.querySelector('details.connected-device-details');
    expect(details).toHaveAttribute('open');
    fireEvent.click(within(card).getByText('Device details', { exact: true }));
    await waitFor(() => expect(details).not.toHaveAttribute('open'));
  });

  it('does not erase unapplied date inputs when another history filter changes', async () => {
    render(<ConnectedDevicesSettings />);
    await openFleetTab('Events');
    fireEvent.change(screen.getByLabelText('From (local time)'), { target: { value: '2026-10-16T09:00' } });
    fireEvent.change(screen.getByLabelText('Filter events by severity'), { target: { value: 'warn' } });

    expect(screen.getByLabelText('From (local time)')).toHaveValue('2026-10-16T09:00');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(screen.getByLabelText('From (local time)')).toHaveValue(''));
  });

});
