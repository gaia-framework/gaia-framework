import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionQuality } from 'livekit-client';

const liveKit = vi.hoisted(() => {
  const participant = { identity: 'opaque-device-participant' };
  const track = { participant, publication: { trackSid: 'opaque-track' }, source: 'camera' };
  const roomHandlers = new Map<string, () => void>();
  const room = {
    on: vi.fn((event: string, handler: () => void) => {
      roomHandlers.set(event, handler);
      return room;
    }),
    off: vi.fn((event: string) => {
      roomHandlers.delete(event);
      return room;
    }),
  };
  return {
    participant,
    track,
    room,
    roomHandlers,
    quality: vi.fn(() => ({ quality: ConnectionQuality.Excellent })),
    setLogLevel: vi.fn(),
    roomProps: undefined as undefined | {
      token: string;
      onConnected?: () => void;
      onDisconnected?: () => void;
    },
  };
});

const realtimeMediaService = vi.hoisted(() => ({
  capabilities: vi.fn(),
  listSessions: vi.fn(),
  listRecordings: vi.fn(),
  listAnalyses: vi.fn(),
  captureSnapshot: vi.fn(),
  viewerGrant: vi.fn(),
}));

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock('@livekit/components-react', () => ({
  LiveKitRoom: (props: { children: React.ReactNode; token: string; onConnected?: () => void; onDisconnected?: () => void }) => {
    liveKit.roomProps = props;
    return <>{props.children}</>;
  },
  VideoTrack: () => <video data-testid="live-video" />,
  isTrackReference: (value: unknown) => value === liveKit.track,
  useConnectionQualityIndicator: liveKit.quality,
  useParticipants: () => [liveKit.participant],
  useRoomContext: () => liveKit.room,
  useTracks: () => [liveKit.track],
  setLogLevel: liveKit.setLogLevel,
}));

vi.mock('../../../../../hooks/useServices', () => ({
  useServices: () => ({ realtimeMediaService }),
}));

vi.mock('react-toastify', () => ({ toast }));

import { RealtimeMediaFleet, RealtimeMediaViewerErrorBoundary, SubscribedVideo, realtimeMediaViewerGrantFailure } from './RealtimeMediaFleet';

const session = {
  id: 'session-1',
  deviceId: 'device-1',
  sourceId: 'pi-camera',
  state: 'live',
};

const devices = [{
  id: 'device-1',
  label: 'Raspberry Pi',
  status: 'online',
  transport: 'websocket',
  realtimeMediaSources: [{
    sourceId: 'pi-camera',
    label: 'Pi camera',
    publisherModes: ['whip'],
    profiles: [{ id: '720p15', width: 1_280, height: 720, framesPerSecond: 15 }],
  }],
}];

beforeEach(() => {
  realtimeMediaService.capabilities.mockResolvedValue({ enabled: true, ready: true, visionEnabled: false });
  realtimeMediaService.listSessions.mockResolvedValue([session]);
  realtimeMediaService.listRecordings.mockResolvedValue([]);
  realtimeMediaService.listAnalyses.mockResolvedValue([]);
  realtimeMediaService.captureSnapshot.mockResolvedValue({ mediaId: 'media-1' });
  realtimeMediaService.viewerGrant.mockResolvedValue({
    websocketUrl: 'wss://gaia.example.test',
    token: 'viewer-grant-1',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  liveKit.quality.mockClear();
  liveKit.room.on.mockClear();
  liveKit.room.off.mockClear();
  liveKit.roomHandlers.clear();
  liveKit.roomProps = undefined;
});

describe('RealtimeMediaFleet viewer', () => {
  it('binds connection quality to the publishing participant', () => {
    render(<SubscribedVideo />);

    expect(screen.getByTestId('live-video')).toBeInTheDocument();
    expect(liveKit.quality).toHaveBeenCalledWith({ participant: liveKit.participant });
    expect(screen.getByText(/1 participant.*Excellent connection/)).toBeInTheDocument();
  });

  it('contains provider rendering failures instead of blanking the page', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const BrokenViewer = () => {
      throw new Error('provider detail must not be displayed');
    };

    render(
      <RealtimeMediaViewerErrorBoundary>
        <BrokenViewer />
      </RealtimeMediaViewerErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('The live viewer could not be displayed.');
    expect(screen.queryByText(/provider detail/)).not.toBeInTheDocument();
  });

  it('rejects an insecure viewer endpoint before exposing its token to LiveKit', () => {
    expect(realtimeMediaViewerGrantFailure({
      websocketUrl: 'ws://192.168.1.3:7880',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }, 'https:')).toBe('viewer_endpoint_insecure');

    expect(realtimeMediaViewerGrantFailure({
      websocketUrl: 'wss://gaia.example.test',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }, 'https:')).toBeUndefined();
  });

  it('rejects an expired viewer grant before connecting', () => {
    expect(realtimeMediaViewerGrantFailure({
      websocketUrl: 'wss://gaia.example.test',
      expiresAt: new Date(1_000).toISOString(),
    }, 'https:', 2_000)).toBe('viewer_grant_expired');
  });

  it('renews the viewer grant and reconnects without closing the modal', async () => {
    realtimeMediaService.viewerGrant
      .mockResolvedValueOnce({
        websocketUrl: 'wss://gaia.example.test',
        token: 'viewer-grant-1',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })
      .mockResolvedValueOnce({
        websocketUrl: 'wss://gaia.example.test',
        token: 'viewer-grant-2',
        expiresAt: new Date(Date.now() + 120_000).toISOString(),
      });
    render(<RealtimeMediaFleet devices={devices as never} theme={'dark' as never} />);

    fireEvent.click(await screen.findByRole('button', { name: 'View' }));
    await waitFor(() => expect(liveKit.roomProps?.token).toBe('viewer-grant-1'));

    act(() => liveKit.roomHandlers.get('reconnecting')?.());

    expect(await screen.findByText('Reconnecting to live video...')).toBeInTheDocument();
    await waitFor(() => expect(realtimeMediaService.viewerGrant).toHaveBeenCalledTimes(2), { timeout: 2_500 });
    await waitFor(() => expect(liveKit.roomProps?.token).toBe('viewer-grant-2'));
    expect(screen.queryByText('Reconnecting to live video...')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Live view')).toBeInTheDocument();
  });

  it('ends viewer recovery when the session reaches a terminal state', async () => {
    realtimeMediaService.listSessions
      .mockResolvedValueOnce([session])
      .mockResolvedValueOnce([session])
      .mockResolvedValue([{ ...session, state: 'expired', failureCode: 'maximum_duration' }]);
    render(<RealtimeMediaFleet devices={devices as never} theme={'dark' as never} />);

    fireEvent.click(await screen.findByRole('button', { name: 'View' }));
    await waitFor(() => expect(liveKit.roomProps?.token).toBe('viewer-grant-1'));
    act(() => liveKit.roomHandlers.get('reconnecting')?.());
    expect(screen.getByText('Reconnecting to live video...')).toBeInTheDocument();

    expect(await screen.findByText(
      'The live stream reached its maximum duration and ended.',
      undefined,
      { timeout: 6_500 },
    )).toBeInTheDocument();
    expect(screen.queryByText('Reconnecting to live video...')).not.toBeInTheDocument();
    expect(screen.queryByTestId('live-video')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  }, 10_000);

  it('distinguishes device lease expiry from the configured maximum duration', async () => {
    realtimeMediaService.listSessions
      .mockResolvedValueOnce([session])
      .mockResolvedValueOnce([session])
      .mockResolvedValue([{ ...session, state: 'expired', failureCode: 'lease_expired' }]);
    render(<RealtimeMediaFleet devices={devices as never} theme={'dark' as never} />);

    fireEvent.click(await screen.findByRole('button', { name: 'View' }));
    await waitFor(() => expect(liveKit.roomProps?.token).toBe('viewer-grant-1'));
    act(() => liveKit.roomHandlers.get('reconnecting')?.());

    expect(await screen.findByText(
      'The live stream ended because its device connection lease expired.',
      undefined,
      { timeout: 6_500 },
    )).toBeInTheDocument();
  }, 10_000);

  it('confirms when a snapshot is saved to Media Library', async () => {
    render(<RealtimeMediaFleet devices={devices as never} theme={'dark' as never} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Snapshot' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Snapshot saved to Media Library.'));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('renders the analysis prompt on the themed live surface when vision is enabled', async () => {
    realtimeMediaService.capabilities.mockResolvedValue({ enabled: true, ready: true, visionEnabled: true });
    render(<RealtimeMediaFleet devices={devices as never} theme={'dark' as never} />);

    const prompt = await screen.findByLabelText('Analysis prompt');
    expect(prompt).toHaveClass('form-control');
    expect(prompt.closest('.realtime-media-analysis')).toBeTruthy();
    expect(prompt.closest('.realtime-media-fleet')).toBeTruthy();
    expect(screen.getByLabelText('Keep sampled frames in Media Library')).toBeInTheDocument();
  });

  it('shows bounded snapshot failure feedback', async () => {
    realtimeMediaService.captureSnapshot.mockRejectedValueOnce(new Error('provider details'));
    render(<RealtimeMediaFleet devices={devices as never} theme={'dark' as never} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Snapshot' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Snapshot could not be captured.'));
    expect(screen.getByRole('alert')).toHaveTextContent('Realtime media operation could not be completed.');
    expect(screen.queryByText('provider details')).not.toBeInTheDocument();
  });
});

it('explains an unavailable publisher even when no source is advertised', async () => {
  realtimeMediaService.listSessions.mockResolvedValue([]);
  render(<RealtimeMediaFleet devices={[{
    ...devices[0], realtimeMediaSources: [],
    components: [{ id: 'camera', type: 'camera', role: 'realtime_media_publisher', status: 'degraded', details: { reason: 'realtime_media_camera_unavailable' } }],
  }] as never} theme="dark" />);
  expect(await screen.findByText(/The camera could not be opened/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
});

it('explains an offline camera and preserves device navigation', async () => {
  realtimeMediaService.listSessions.mockResolvedValue([]);
  const onOpenDevice = vi.fn();
  render(<RealtimeMediaFleet devices={[{ ...devices[0], status: 'offline' }] as never} theme="dark" onOpenDevice={onOpenDevice} />);
  expect(await screen.findByText(/Device is offline/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'View device' }));
  expect(onOpenDevice).toHaveBeenCalledWith('device-1');
});

it('retains a failed operation message when a concurrent status poll succeeds', async () => {
  vi.useFakeTimers();
  try {
    render(<RealtimeMediaFleet devices={devices as never} theme="dark" />);
    await act(async () => undefined);
    expect(screen.getByRole('button', { name: 'Snapshot' })).toBeVisible();

    let finishPoll!: (value: unknown[]) => void;
    realtimeMediaService.listSessions.mockImplementationOnce(() => new Promise(resolve => { finishPoll = resolve; }));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    realtimeMediaService.captureSnapshot.mockRejectedValueOnce(new Error('private provider detail'));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Snapshot' })));
    expect(screen.getByRole('alert')).toHaveTextContent('Realtime media operation could not be completed.');

    await act(async () => finishPoll([session]));
    expect(screen.getByRole('alert')).toHaveTextContent('Realtime media operation could not be completed.');
    expect(screen.queryByText('private provider detail')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
