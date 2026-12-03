import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import { LiveKitRoom, VideoTrack, isTrackReference, setLogLevel, useConnectionQualityIndicator, useParticipants, useRoomContext, useTracks } from '@livekit/components-react';
import type { TrackReference } from '@livekit/components-react';
import { ConnectionQuality, RoomEvent, Track } from 'livekit-client';
import { toast } from 'react-toastify';
import type { ConnectedDevice, RealtimeMediaAnalysis, RealtimeMediaCapabilities, RealtimeMediaRecording, RealtimeMediaSession, RealtimeMediaViewerGrant } from '@gaia-framework/browser-sdk';
import { useServices } from '../../../../../hooks/useServices';
import logger from '../../../../../utils/logger';
import type { Theme } from '../../../../../contexts/ThemeContext';
import '@livekit/components-styles';
import './RealtimeMediaFleet.css';
import {
  ACTIVE_REALTIME_MEDIA_STATES,
  realtimeMediaFailureMessage,
  realtimeMediaRefreshInterval,
  selectSession,
  streamStatus,
  realtimeMediaStartBlocker,
} from './realtimeMediaPresentation';

// LiveKit diagnostics may include provider URLs or opaque identifiers. GAIA emits
// only the allowlisted viewer categories below.
setLogLevel('silent');

export function RealtimeMediaFleet({ devices, theme, onOpenDevice }: {
  readonly devices: readonly ConnectedDevice[];
  readonly theme: Theme;
  readonly onOpenDevice?: (deviceId: string) => void;
}) {
  const { realtimeMediaService } = useServices();
  const [capabilities, setCapabilities] = useState<RealtimeMediaCapabilities>();
  const [sessions, setSessions] = useState<RealtimeMediaSession[]>([]);
  const [viewer, setViewer] = useState<{ session: RealtimeMediaSession; grant: RealtimeMediaViewerGrant }>();
  const [viewerError, setViewerError] = useState<string>();
  const [viewerEnded, setViewerEnded] = useState<string>();
  const [viewerConnected, setViewerConnected] = useState(false);
  const [viewerRecovering, setViewerRecovering] = useState(false);
  const [viewerRecoveryAttempt, setViewerRecoveryAttempt] = useState(0);
  const [recordings, setRecordings] = useState<Record<string, RealtimeMediaRecording>>({});
  const [analyses, setAnalyses] = useState<Record<string, RealtimeMediaAnalysis>>({});
  const [busy, setBusy] = useState<string>();
  const [statusError, setStatusError] = useState<string>();
  const [operationError, setOperationError] = useState<string>();
  const [retry, setRetry] = useState(0);
  const [analysisPrompt, setAnalysisPrompt] = useState('Describe important activity in this camera view.');
  const [retainEvidence, setRetainEvidence] = useState(false);
  const [selections, setSelections] = useState<Record<string, { sourceId: string; profileId: string }>>({});
  const refreshInFlight = useRef<Promise<RealtimeMediaSession[]> | undefined>(undefined);
  const reportedViewerFailure = useRef<RealtimeMediaViewerFailureCategory | undefined>(undefined);
  const viewerClosing = useRef(false);
  const viewerGeneration = useRef(0);
  const viewerGrantInFlight = useRef(false);

  const closeViewer = useCallback(() => {
    viewerClosing.current = true;
    viewerGeneration.current += 1;
    setViewer(undefined);
    setViewerError(undefined);
    setViewerEnded(undefined);
    setViewerConnected(false);
    setViewerRecovering(false);
    setViewerRecoveryAttempt(0);
    reportedViewerFailure.current = undefined;
  }, []);

  const failViewer = useCallback((category: RealtimeMediaViewerFailureCategory) => {
    if (reportedViewerFailure.current) return;
    reportedViewerFailure.current = category;
    logger.warn('Realtime media viewer failed.', { category });
    setViewerEnded(undefined);
    setViewerError(VIEWER_FAILURE_MESSAGES[category]);
  }, []);

  const recoverViewer = useCallback((category: RealtimeMediaViewerFailureCategory) => {
    if (viewerClosing.current) return;
    logger.warn('Realtime media viewer reconnecting.', { category });
    reportedViewerFailure.current = undefined;
    setViewerError(undefined);
    setViewerEnded(undefined);
    setViewerConnected(false);
    setViewerRecovering(true);
    setViewerRecoveryAttempt(current => Math.max(1, current));
  }, []);

  const refreshStatus = useCallback((): Promise<RealtimeMediaSession[]> => {
    if (refreshInFlight.current) return refreshInFlight.current;
    const request = (async () => {
      const nextSessions = await realtimeMediaService.listSessions();
      const activeSessions = nextSessions.filter(session => ACTIVE_REALTIME_MEDIA_STATES.has(session.state));
      const durableState = await Promise.all(activeSessions.map(async session => {
        const [sessionRecordings, sessionAnalyses] = await Promise.all([
          realtimeMediaService.listRecordings(session.id).catch(() => []),
          realtimeMediaService.listAnalyses(session.id).catch(() => []),
        ]);
        return { sessionId: session.id, recording: sessionRecordings[0], analysis: sessionAnalyses[0] };
      }));
      setSessions(nextSessions);
      setRecordings(Object.fromEntries(durableState.filter(item => item.recording).map(item => [item.sessionId, item.recording!])));
      setAnalyses(Object.fromEntries(durableState.filter(item => item.analysis).map(item => [item.sessionId, item.analysis!])));
      return nextSessions;
    })().finally(() => {
      refreshInFlight.current = undefined;
    });
    refreshInFlight.current = request;
    return request;
  }, [realtimeMediaService]);

  useEffect(() => {
    let canceled = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const [nextCapabilities, nextSessions] = await Promise.all([
          realtimeMediaService.capabilities(),
          refreshStatus(),
        ]);
        if (!canceled) {
          setCapabilities(nextCapabilities);
          setStatusError(undefined);
          timer = window.setTimeout(() => void poll(), realtimeMediaRefreshInterval(nextSessions));
        }
      } catch {
        if (!canceled) {
          setStatusError('Realtime media status could not be loaded.');
          timer = window.setTimeout(() => void poll(), 30_000);
        }
      }
    };
    void poll();
    return () => {
      canceled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [realtimeMediaService, refreshStatus, retry]);

  const viewerSession = viewer
    ? sessions.find(candidate => candidate.id === viewer.session.id)
    : undefined;
  const viewerSessionState = viewerSession?.state;
  const viewerSessionFailureCode = viewerSession?.failureCode;

  useEffect(() => {
    if (!viewer || !viewerSessionState || ACTIVE_REALTIME_MEDIA_STATES.has(viewerSessionState)) return;
    viewerClosing.current = true;
    viewerGeneration.current += 1;
    setViewer(undefined);
    setViewerError(undefined);
    setViewerConnected(false);
    setViewerRecovering(false);
    setViewerRecoveryAttempt(0);
    setViewerEnded(viewerSessionEndedMessage(viewerSessionState, viewerSessionFailureCode));
    reportedViewerFailure.current = undefined;
  }, [viewer, viewerSessionFailureCode, viewerSessionState]);

  useEffect(() => {
    if (viewer && (!viewerSessionState || ACTIVE_REALTIME_MEDIA_STATES.has(viewerSessionState)) && capabilities?.ready === false) {
      recoverViewer('provider_connection_failed');
    }
  }, [capabilities?.ready, recoverViewer, viewer, viewerSessionState]);

  useEffect(() => {
    if (!viewer || !viewerRecovering || capabilities?.ready !== true || viewerSessionState !== 'live') return;
    const generation = viewerGeneration.current;
    const timer = window.setTimeout(() => {
      if (viewerGrantInFlight.current || viewerClosing.current || generation !== viewerGeneration.current) return;
      viewerGrantInFlight.current = true;
      void realtimeMediaService.viewerGrant(viewer.session.id).then(grant => {
        if (viewerClosing.current || generation !== viewerGeneration.current) return;
        const invalidGrant = realtimeMediaViewerGrantFailure(grant);
        if (invalidGrant) {
          setViewerRecovering(false);
          failViewer(invalidGrant);
          return;
        }
        reportedViewerFailure.current = undefined;
        setViewer(current => current ? { session: current.session, grant } : current);
        setViewerError(undefined);
        setViewerConnected(false);
        setViewerRecovering(false);
        setViewerRecoveryAttempt(0);
      }).catch(() => {
        if (viewerClosing.current || generation !== viewerGeneration.current) return;
        logger.warn('Realtime media viewer grant refresh failed.', { category: 'provider_connection_failed' });
        setViewerRecoveryAttempt(current => current + 1);
      }).finally(() => {
        viewerGrantInFlight.current = false;
      });
    }, viewerRecoveryDelay(viewerRecoveryAttempt));
    return () => window.clearTimeout(timer);
  }, [capabilities?.ready, failViewer, realtimeMediaService, viewer, viewerRecovering, viewerRecoveryAttempt, viewerSessionState]);

  const sourceDevices = devices.filter(device => (device.realtimeMediaSources?.length ?? 0) > 0
    || device.components?.some(component => component.role === 'realtime_media_publisher'));

  const run = async (key: string, operation: () => Promise<unknown>, feedback?: { success?: string; failure?: string }) => {
    setBusy(key);
    setOperationError(undefined);
    try {
      await operation();
      await refreshStatus();
      if (feedback?.success) toast.success(feedback.success);
    } catch {
      setOperationError('Realtime media operation could not be completed.');
      if (feedback?.failure) toast.error(feedback.failure);
      await refreshStatus().catch(() => undefined);
    } finally {
      setBusy(undefined);
    }
  };

  if (!capabilities && statusError) return (
    <Alert variant="danger">{statusError} <Button variant="secondary" size="sm" onClick={() => setRetry(value => value + 1)}>Retry</Button></Alert>
  );
  if (!capabilities) return <div className="realtime-media-state"><Spinner size="sm" /> Loading live media...</div>;
  if (!capabilities.enabled) return <Alert variant="secondary">Realtime media is disabled for this deployment. Ask your administrator to enable realtime media and configure LiveKit.</Alert>;

  return (
    <section className="realtime-media-fleet" aria-label="Live connected-device media">
      {!capabilities.ready && <Alert variant="warning">Realtime media provider is unavailable. Active streams are reconnecting. Ask your administrator to check the LiveKit configuration and service health.</Alert>}
      {statusError && <Alert variant="danger">{statusError} <Button variant="secondary" size="sm" onClick={() => setRetry(value => value + 1)}>Retry</Button></Alert>}
      {operationError && <Alert variant="danger">{operationError}</Alert>}
      {sourceDevices.length === 0 && <p className="realtime-media-state">No live camera sources are registered. Connect a device with a realtime media publisher to get started.</p>}
      <div className="realtime-media-list">
        {sourceDevices.map(device => {
          const sources = device.realtimeMediaSources ?? [];
          const selected = selections[device.id];
          const source = sources.find(candidate => candidate.sourceId === selected?.sourceId) ?? sources[0];
          const profile = source?.profiles.find(candidate => candidate.id === selected?.profileId) ?? source?.profiles[0];
          const session = source ? selectSession(sessions, device.id, source.sourceId, true) : undefined;
          const latestSession = source ? selectSession(sessions, device.id, source.sourceId) : undefined;
          const status = streamStatus(session, capabilities.ready);
          const startBlocker = realtimeMediaStartBlocker(device, capabilities)
            || (!profile ? 'The selected source has no streaming profile. Choose another source or check the device publisher configuration.' : undefined);
          const failureMessage = !session && latestSession?.state === 'failed'
            ? realtimeMediaFailureMessage(latestSession.failureCode)
            : undefined;
          const selectSource = (sourceId: string) => {
            const nextSource = sources.find(candidate => candidate.sourceId === sourceId);
            setSelections(current => ({ ...current, [device.id]: { sourceId, profileId: nextSource?.profiles[0]?.id ?? '' } }));
          };
          const selectProfile = (profileId: string) => {
            if (!source) return;
            setSelections(current => ({ ...current, [device.id]: { sourceId: source.sourceId, profileId } }));
          };
          return (
            <article className="realtime-media-row" key={device.id}>
              <div className="realtime-media-row__identity">
                <strong>{device.label || device.deviceName || 'Connected device'}</strong>
                <span>
                  {source?.label || source?.sourceId || 'Camera unavailable'}{profile ? ` · ${profileLabel(profile)}` : ''}
                  {source?.publisherModes.length ? ` · ${source.publisherModes.map(mode => mode.toUpperCase()).join(', ')}` : ''}
                  {` · Device ${device.status === 'online' ? 'online' : device.status ?? 'unknown'} · ${transportLabel(device.transport)}`}
                </span>
                {!session && (sources.length > 1 || (source?.profiles.length ?? 0) > 1) && (
                  <div className="realtime-media-row__selectors">
                    {sources.length > 1 && (
                      <Form.Group controlId={`realtime-media-source-${device.id}`}>
                        <Form.Label>Source</Form.Label>
                        <Form.Select size="sm" aria-label={`Source for ${device.label || device.deviceName || 'connected device'}`} value={source?.sourceId ?? ''} onChange={event => selectSource(event.target.value)}>
                          {sources.map(candidate => <option key={candidate.sourceId} value={candidate.sourceId}>{candidate.label || candidate.sourceId}</option>)}
                        </Form.Select>
                      </Form.Group>
                    )}
                    {(source?.profiles.length ?? 0) > 1 && (
                      <Form.Group controlId={`realtime-media-profile-${device.id}`}>
                        <Form.Label>Profile</Form.Label>
                        <Form.Select size="sm" aria-label={`Profile for ${device.label || device.deviceName || 'connected device'}`} value={profile?.id ?? ''} onChange={event => selectProfile(event.target.value)}>
                          {source?.profiles.map(candidate => <option key={candidate.id} value={candidate.id}>{profileLabel(candidate)}</option>)}
                        </Form.Select>
                      </Form.Group>
                    )}
                  </div>
                )}
                {session && (recordings[session.id] || analyses[session.id]) && (
                  <span>
                    {recordings[session.id] && `Recording: ${recordings[session.id].state}`}
                    {recordings[session.id] && analyses[session.id] && ' · '}
                    {analyses[session.id] && `Analysis: ${analyses[session.id].state}`}
                  </span>
                )}
                {failureMessage && <span className="realtime-media-row__failure">Last streaming attempt failed: {failureMessage} Check the device camera and publisher prerequisites, then try again.</span>}
                {!session && startBlocker && <p id={`media-start-blocker-${device.id}`} className="realtime-media-row__blocker">{startBlocker}</p>}
              </div>
              <span className={`realtime-media-status realtime-media-status--${status.state}`}>{status.label}</span>
              <div className="realtime-media-row__actions">
                {onOpenDevice && <Button size="sm" variant="secondary" onClick={() => onOpenDevice(device.id)}>View device</Button>}
                {!session && (
                  <Button size="sm" aria-describedby={startBlocker ? `media-start-blocker-${device.id}` : undefined} disabled={Boolean(startBlocker) || busy === device.id} onClick={() => {
                    if (!source || !profile || startBlocker) return;
                    void run(device.id, () => realtimeMediaService.createSession({
                      deviceId: device.id,
                      sourceId: source.sourceId,
                      profileId: profile.id,
                      idempotencyKey: crypto.randomUUID(),
                    }));
                  }}>Start</Button>
                )}
                {session && (
                  <>
                    <Button size="sm" variant="secondary" disabled={!capabilities.ready || busy === session.id} onClick={() => void run(session.id, async () => {
                      setViewerError(undefined);
                      setViewerEnded(undefined);
                      setViewerConnected(false);
                      setViewerRecovering(false);
                      setViewerRecoveryAttempt(0);
                      reportedViewerFailure.current = undefined;
                      viewerClosing.current = false;
                      viewerGeneration.current += 1;
                      const grant = await realtimeMediaService.viewerGrant(session.id);
                      const invalidGrant = realtimeMediaViewerGrantFailure(grant);
                      setViewer({ session, grant });
                      if (invalidGrant) failViewer(invalidGrant);
                    })}>View</Button>
                    <Button size="sm" variant="secondary" disabled={!capabilities.ready || busy === `snapshot-${session.id}`} onClick={() => void run(
                      `snapshot-${session.id}`,
                      () => realtimeMediaService.captureSnapshot(session.id),
                      { success: 'Snapshot saved to Media Library.', failure: 'Snapshot could not be captured.' },
                    )}>Snapshot</Button>
                    {!recordings[session.id] || !['starting', 'recording'].includes(recordings[session.id].state) ? (
                      <Button size="sm" variant="secondary" disabled={!capabilities.ready || busy === `record-${session.id}`} onClick={() => void run(`record-${session.id}`, async () => {
                        const recording = await realtimeMediaService.startRecording(session.id);
                        setRecordings(current => ({ ...current, [session.id]: recording }));
                      })}>Record</Button>
                    ) : (
                      <Button size="sm" variant="secondary" disabled={!capabilities.ready || busy === `record-${session.id}`} onClick={() => void run(`record-${session.id}`, async () => {
                        const recording = await realtimeMediaService.stopRecording(recordings[session.id].id);
                        setRecordings(current => ({ ...current, [session.id]: recording }));
                      })}>Finish recording</Button>
                    )}
                    {capabilities.visionEnabled && (
                      <Button size="sm" variant="secondary" disabled={!capabilities.ready || busy === `analyze-${session.id}` || !analysisPrompt.trim()} onClick={() => void run(`analyze-${session.id}`, async () => {
                        const analysis = await realtimeMediaService.analyze(session.id, { prompt: analysisPrompt, frameCount: 3, retainEvidence });
                        setAnalyses(current => ({ ...current, [session.id]: analysis }));
                      })}>Analyze</Button>
                    )}
                    <Button size="sm" variant="danger" disabled={busy === `stop-${session.id}`} onClick={() => void run(`stop-${session.id}`, () => realtimeMediaService.stopSession(session.id))}>Stop</Button>
                  </>
                )}
              </div>
            </article>
          );
        })}
        {sourceDevices.length === 0 && <div className="realtime-media-state">No connected device currently advertises a live media source.</div>}
      </div>
      {capabilities.visionEnabled && (
        <Form.Group className="realtime-media-analysis" controlId="realtime-media-analysis-prompt">
          <Form.Label>Analysis prompt</Form.Label>
          <Form.Control value={analysisPrompt} maxLength={8000} onChange={event => setAnalysisPrompt(event.target.value)} />
          <Form.Check className="mt-2" checked={retainEvidence} onChange={event => setRetainEvidence(event.target.checked)} label="Keep sampled frames in Media Library" />
        </Form.Group>
      )}
      <Modal show={Boolean(viewer || viewerEnded)} onHide={closeViewer} centered size="xl" aria-labelledby="realtime-media-viewer-title" contentClassName={`realtime-media-viewer-modal realtime-media-viewer-modal--${theme}`}>
        <Modal.Header closeButton><Modal.Title id="realtime-media-viewer-title">Live view</Modal.Title></Modal.Header>
        <Modal.Body>
          {viewerError && <Alert variant="danger">{viewerError}</Alert>}
          {viewerEnded && <Alert variant="info">{viewerEnded}</Alert>}
          {viewerRecovering && <Alert variant="warning"><Spinner size="sm" /> Reconnecting to live video...</Alert>}
          {viewer && !viewerError && !viewerRecovering && (
            <RealtimeMediaViewerErrorBoundary onFailure={() => failViewer('render_error')}>
              <LiveKitRoom
                key={viewer.grant.expiresAt}
                serverUrl={viewer.grant.websocketUrl}
                token={viewer.grant.token}
                connect
                video={false}
                audio={false}
                onConnected={() => {
                  setViewerConnected(true);
                  setViewerRecoveryAttempt(0);
                }}
                onError={() => recoverViewer(viewerConnected ? 'subscription_failed' : 'provider_connection_failed')}
                onDisconnected={() => {
                  if (!viewerClosing.current) recoverViewer('provider_connection_failed');
                }}
              >
                <ViewerRecoveryObserver onRecovering={recoverViewer} />
                <SubscribedVideo onTrackUnavailable={recoverViewer} />
              </LiveKitRoom>
            </RealtimeMediaViewerErrorBoundary>
          )}
        </Modal.Body>
        <Modal.Footer>
          <span className="realtime-media-viewer-modal__hint">Closing the viewer keeps the device stream running.</span>
          <Button variant="secondary" onClick={closeViewer}>Close view</Button>
        </Modal.Footer>
      </Modal>
    </section>
  );
}

function ViewerRecoveryObserver({ onRecovering }: {
  readonly onRecovering: (category: RealtimeMediaViewerFailureCategory) => void;
}) {
  const room = useRoomContext();
  useEffect(() => {
    const recover = () => onRecovering('provider_connection_failed');
    room.on(RoomEvent.Reconnecting, recover);
    room.on(RoomEvent.SignalReconnecting, recover);
    return () => {
      room.off(RoomEvent.Reconnecting, recover);
      room.off(RoomEvent.SignalReconnecting, recover);
    };
  }, [onRecovering, room]);
  return null;
}

export function SubscribedVideo({ onTrackUnavailable }: {
  readonly onTrackUnavailable?: (category: RealtimeMediaViewerFailureCategory) => void;
} = {}) {
  const tracks = useTracks([Track.Source.Camera], { onlySubscribed: true });
  const participants = useParticipants();
  const track = tracks.find((candidate): candidate is TrackReference => isTrackReference(candidate));
  const reportedUnavailable = useRef(false);

  useEffect(() => {
    if (track || reportedUnavailable.current || !onTrackUnavailable) return;
    const timer = window.setTimeout(() => {
      if (reportedUnavailable.current) return;
      reportedUnavailable.current = true;
      onTrackUnavailable(participants.length === 0 ? 'no_published_participant' : 'video_track_unavailable');
    }, 15_000);
    return () => window.clearTimeout(timer);
  }, [onTrackUnavailable, participants.length, track]);

  return track
    ? <ParticipantVideo track={track} participantCount={participants.length} />
    : <div className="realtime-media-state">Waiting for the device video track...</div>;
}

function ParticipantVideo({
  track,
  participantCount,
}: {
  readonly track: TrackReference;
  readonly participantCount: number;
}) {
  const { quality } = useConnectionQualityIndicator({ participant: track.participant });
  return (
    <div className="realtime-media-video">
      <VideoTrack trackRef={track} />
      <div className="realtime-media-video__status">{participantCount} participant{participantCount === 1 ? '' : 's'} · {qualityLabel(quality)}</div>
    </div>
  );
}

export type RealtimeMediaViewerFailureCategory =
  | 'viewer_endpoint_insecure'
  | 'viewer_grant_expired'
  | 'provider_connection_failed'
  | 'no_published_participant'
  | 'video_track_unavailable'
  | 'subscription_failed'
  | 'render_error';

const VIEWER_FAILURE_MESSAGES: Record<RealtimeMediaViewerFailureCategory, string> = {
  viewer_endpoint_insecure: 'The live viewer endpoint is not secure for this page. Ask the deployment operator to configure a WSS endpoint.',
  viewer_grant_expired: 'The live viewer authorization expired. Close this window and try again.',
  provider_connection_failed: 'The live media provider could not be reached. Close this window and try again.',
  no_published_participant: 'The device has not published video yet. Close this window and try again shortly.',
  video_track_unavailable: 'The device connected without an available camera track. Close this window and try again.',
  subscription_failed: 'The camera track could not be subscribed. Close this window and try again.',
  render_error: 'The live viewer could not be displayed. Close this window and try again.',
};

function viewerSessionEndedMessage(state: RealtimeMediaSession['state'], failureCode?: string | null) {
  if (state === 'expired' && failureCode === 'maximum_duration') return 'The live stream reached its maximum duration and ended.';
  if (state === 'expired' && failureCode === 'lease_expired') return 'The live stream ended because its device connection lease expired.';
  if (state === 'expired') return 'The live stream expired and ended.';
  if (state === 'failed') return 'The live stream ended because the device publisher failed.';
  return 'The live stream has stopped.';
}

function viewerRecoveryDelay(attempt: number) {
  return Math.min(1_000 * (2 ** Math.max(0, attempt - 1)), 5_000);
}

export function realtimeMediaViewerGrantFailure(
  grant: Pick<RealtimeMediaViewerGrant, 'websocketUrl' | 'expiresAt'>,
  pageProtocol = window.location.protocol,
  now = Date.now(),
): RealtimeMediaViewerFailureCategory | undefined {
  if (!Number.isFinite(Date.parse(grant.expiresAt)) || Date.parse(grant.expiresAt) <= now) return 'viewer_grant_expired';
  try {
    const endpoint = new URL(grant.websocketUrl);
    if (!['ws:', 'wss:'].includes(endpoint.protocol)) return 'viewer_endpoint_insecure';
    if (endpoint.username || endpoint.password || endpoint.hash) return 'viewer_endpoint_insecure';
    if (pageProtocol === 'https:' && endpoint.protocol !== 'wss:') return 'viewer_endpoint_insecure';
  } catch {
    return 'viewer_endpoint_insecure';
  }
  return undefined;
}

export class RealtimeMediaViewerErrorBoundary extends Component<{
  readonly children: ReactNode;
  readonly onFailure?: () => void;
}, { readonly failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    // Provider details can contain connection identifiers, so the UI emits only bounded text.
    this.props.onFailure?.();
  }

  render() {
    return this.state.failed
      ? <Alert variant="danger">{VIEWER_FAILURE_MESSAGES.render_error}</Alert>
      : this.props.children;
  }
}

function qualityLabel(quality: ConnectionQuality) {
  if (quality === ConnectionQuality.Excellent) return 'Excellent connection';
  if (quality === ConnectionQuality.Good) return 'Good connection';
  if (quality === ConnectionQuality.Poor) return 'Poor connection';
  return 'Connection quality pending';
}

function transportLabel(transport: ConnectedDevice['transport']) {
  if (transport === 'mqtt') return 'MQTT';
  if (transport === 'embedded_http') return 'Embedded HTTP';
  return 'WebSocket';
}

function profileLabel(profile: NonNullable<ConnectedDevice['realtimeMediaSources']>[number]['profiles'][number]) {
  const dimensions = profile.width && profile.height ? `${profile.width}x${profile.height}` : profile.id;
  return profile.framesPerSecond ? `${dimensions} · ${profile.framesPerSecond} FPS` : dimensions;
}
