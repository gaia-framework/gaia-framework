import { VoicePlaybackMeasurement } from '../../telemetry/VoicePlaybackMeasurement';
import type { CameraStreamOptions } from './streamCallVideo';
import type { DecideMotion } from '../../utils/voice/companionDirection';
import { VoicePresence } from '../../utils/voice/VoicePresence';
import { VoiceCaptionPreviews } from '../../utils/voice/VoiceCaptionPreviews';
import { companionActivity } from '../../utils/voice/companionActivity';
import { voiceTiming } from '../../utils/voice/voiceTiming';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserVoiceMediaSession, LiveVoiceSession, VoiceConnectionRecovery, RecoverableVoiceMediaError } from '@gaia-framework/browser-sdk';
import type { VoiceDelegationMode, VoiceModel, VoiceSessionEvent, VoiceTranscriptEntry, VoiceMediaGrant } from '@gaia-framework/browser-sdk';
import type { VoicePendingRequest, VoiceToolReceipt } from '@gaia-framework/browser-sdk';
import { useBriefingReply } from './useBriefingReply';
import { useInsightVoiceOffer } from './useInsightVoiceOffer';
import { useServices } from '../useServices';
import type { Image } from '../../types';
import { mergeVoiceRequests } from '../../utils/voice/voiceRequests';
import { voiceRequestPresentation } from '../../services/voice/VoiceRequestPresentation';

type ReceiptBoard = ReadonlyMap<string, Pick<VoiceToolReceipt, 'revision' | 'confirmation'>>;
export type VoiceEndNotice = 'failure' | 'duration_limit';

interface VideoSharing {
  generation: number;
  streamOptions?: CameraStreamOptions;
  providerDelegation: boolean;
  send: (jpeg: string) => boolean;
}

function mergeReceipts(previous: ReceiptBoard, receipts: VoiceToolReceipt[]): ReceiptBoard {
  let updated: Map<string, Pick<VoiceToolReceipt, 'revision' | 'confirmation'>> | undefined;
  for (const { resourceId, revision, confirmation } of receipts) {
    if (revision <= ((updated ?? previous).get(resourceId)?.revision ?? 0)) continue;
    updated ??= new Map(previous);
    updated.set(resourceId, { revision, confirmation });
  }

  return updated ?? previous;
}

interface Options {
  onCaption(entry: VoiceTranscriptEntry): void;
  onCaptionPersisted?(entry: VoiceTranscriptEntry, sequence: number): void;
  onStatus(status: string): void;
  onModel(model: string): void;
  startMicrophone(): Promise<boolean>;
  stopMicrophone(): void;
  purgeMicrophone(): void;
  muteMicrophone(muted: boolean): void;
  onTypedMessage?(messageId: string, text: string, images?: Image[]): void;
}

function observePlaybackOverload(error: unknown): void {
  try {
    if (!error || typeof error !== 'object' || !('audioDiagnostics' in error))
      return;

    const snapshot = error.audioDiagnostics;

    if (!snapshot || typeof snapshot !== 'object')
      return;

    const source = snapshot as Record<string, unknown>;
    const fields: Record<string, number | boolean> = {};

    for (const key of ['receivedSequence', 'playedSamples', 'queuedSamples', 'discardedSamples', 'incomingSamples', 'contextTime']) {
      const value = source[key];

      if (typeof value === 'number' && Number.isFinite(value))
        fields[key] = value;
    }

    for (const key of ['contextRunning', 'contextSuspended']) {
      if (typeof source[key] === 'boolean')
        fields[key] = source[key];
    }

    if (Object.keys(fields).length)
      voiceTiming('playback.overload', fields);
  } catch { /* Optional diagnostics cannot interrupt terminal failure handling. */ }
}

function selectedDelegation(model: VoiceModel, mode: VoiceDelegationMode | undefined, recovering: boolean) {
  if (recovering || model.capabilities?.delegatedWork === false) return undefined;

  const modes = model.capabilities?.delegationModes;
  return mode && modes?.length && !modes.includes(mode) ? modes[0] : mode;
}

export function useLiveVoiceProtocol(options: Options) {
  const { realtimeService, mediaService, insightsService, runChatService, subagentsService } = useServices();
  const teams = subagentsService?.teams;
  const [playback] = useState(() => new VoicePlaybackMeasurement(runChatService?.experience));
  const callbacks = useRef(options);
  callbacks.current = options;
  const session = useRef<LiveVoiceSession | undefined>(undefined);
  const player = useRef<BrowserVoiceMediaSession | undefined>(undefined);
  const selectedModel = useRef<VoiceModel | undefined>(undefined);
  const fallback = useRef(false);
  const rtcReadiness = useRef({ browser: false, worker: false });
  const closeTransport = useRef<() => void>(() => undefined);
  const generation = useRef(0);
  const reports = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const lastRtcReport = useRef(0);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const closeRequested = useRef(false);
  const captions = useRef(new Map<string, { entry?: VoiceTranscriptEntry; sequence?: number }>());
  const outputMutedRef = useRef(false);
  const microphoneMutedRef = useRef(false);
  const connectTransport = useRef<() => void>(() => undefined);
  const recoverySessionId = useRef<string | undefined>(undefined);
  const conversation = useRef<string | undefined>(undefined);
  const service = useRef(realtimeService);
  service.current = realtimeService;
  const [sessionId, setSessionId] = useState<string>();
  const decideCompanion = useCallback<DecideMotion>(async (request, signal) => {
    if (!sessionId || closeRequested.current || signal.aborted) return;
    return service.current.decideCompanion(sessionId, request, signal);
  }, [sessionId]);
  const [recording, setRecording] = useState(false);
  const [recordingStatus, setRecordingStatus] = useState('off');
  const [microphoneMuted, setMicrophoneMuted] = useState(false);
  const [outputMuted, setOutputMuted] = useState(false);
  const [receipts, setReceipts] = useState<ReceiptBoard>(new Map());
  const [taskIds, setTaskIds] = useState<string[]>([]);
  const [pendingRequests, setPendingRequests] = useState<VoicePendingRequest[]>([]);
  const [error, setError] = useState<string>();
  const [endNotice, setEndNotice] = useState<VoiceEndNotice>();
  const [entries, setEntries] = useState<VoiceTranscriptEntry[]>([]);
  const [previews] = useState(() => new VoiceCaptionPreviews());
  const [presence] = useState(() => new VoicePresence());
  const [pendingText, setPendingText] = useState(false);
  const [running, setRunning] = useState(false);
  const [finalSnapshot, setFinalSnapshot] = useState(0);
  const [videoSharing, setVideoSharing] = useState<VideoSharing>();
  const requestedDelegation = useRef<VoiceDelegationMode | undefined>(undefined);
  const [restoredContext, setRestoredContext] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const available = running && !error && !pendingText && !recording && !autoplayBlocked
    && !microphoneMuted && !outputMuted && !pendingRequests.length;
  const isIdle = useCallback(() => Boolean(session.current?.ready && !closeRequested.current
    && !microphoneMutedRef.current && !outputMutedRef.current && player.current?.playbackIdle), []);
  const briefing = useBriefingReply({
    service: insightsService,
    conversationId: conversation.current,
    sessionId,
    available,
    isIdle,
  });
  const observeBriefingCaption = briefing.caption;
  const observeInput = useInsightVoiceOffer({
    onOffer: briefing.offer,
    onInput: briefing.input,
    service: insightsService,
    conversationId: conversation.current,
    sessionId,
    last: entries.at(-1),
    available,
    isIdle,
  });
  useEffect(() => {
    voiceTiming('react.voice.state_committed', { sessionId, tasks: taskIds.length, captions: entries.length }, 250);
  }, [sessionId, taskIds, entries]);
  useEffect(() => {
    if (sessionId && conversation.current)
      voiceRequestPresentation.update(conversation.current, sessionId, pendingRequests);
  }, [sessionId, pendingRequests]);

  const stopMedia = useCallback(() => {
    setVideoSharing(undefined);
    previews.clear();
    presence.clear();
    rtcReadiness.current = { browser: false, worker: false };
    callbacks.current.stopMicrophone();
    playback.clear();
    player.current?.clear();
    const report = player.current?.report();

    try {
      if (report && report.receivedSequence >= 0)
        session.current?.reportPlayback(report);
    } catch { /* Socket may already be closed. */ }

    if (reports.current)
      clearInterval(reports.current);

    const media = player.current;
    player.current = undefined;
    void media?.close();
  }, [playback, presence, previews]);

  const [recovery] = useState(() => new VoiceConnectionRecovery({
    prepare: async (id, signal) => {
      if (!id) {
        await service.current.listModels(signal);

        return;
      }

      const state = await service.current.getVoiceSession(id, signal);

      if (state.session.conversationId !== conversation.current || state.session.status === 'closed') {
        throw Object.assign(new Error('Voice session has ended'), { status: 410 });
      }

      // Wait for the old owner to finish closing (or its lease to expire) before
      // opening another provider epoch. The overall recovery deadline stays bounded.
      if (Number(state.session.leaseExpiresAt) > Date.now())
        return { retryAfterMs: 500 };
    },
    connect: id => {
      recoverySessionId.current = id;
      connectTransport.current();
    },
    disconnect: () => {
      stopMedia();
      session.current?.transportClosed();
      closeTransport.current();
      setRunning(false);
      setRecording(false);
    },
    recovering: () => callbacks.current.onStatus('Reconnecting'),
    failed: message => {
      // Terminal failure has the same lifecycle fence as End Call. Late state
      // events cannot revive it; only another explicit Connect clears the fence.
      closeRequested.current = true;
      setEndNotice('failure');
      setError(message);
      callbacks.current.onStatus('Disconnected');
    },
  }));

  const restoreRtcReadiness = useCallback(() => {
    const identity = session.current?.sessionIdentity;

    if (closeRequested.current || !session.current?.ready || !identity
      || !rtcReadiness.current.browser || !rtcReadiness.current.worker)
      return;

    recovery.ready(identity.sessionId);
    callbacks.current.onStatus('Ready');
    const media = player.current;
    void media?.ready('webrtc').catch(() => {
      if (media === player.current && !closeRequested.current)
        recovery.fail('Unable to start the microphone.');
    });
  }, [recovery]);

  const suspendRtcReadiness = useCallback(() => {
    previews.clear();
    const media = player.current;
    void media?.ready('webrtc', false).catch(() => {
      if (media === player.current && !closeRequested.current)
        recovery.fail('Unable to pause the microphone.');
    });
    recovery.reconnecting();
  }, [recovery, previews]);

  const captionPersisted = useCallback((messageId: string, sequence: number) => {
    const previous = captions.current.get(messageId);
    if (!Number.isSafeInteger(sequence) || sequence < 1 || previous?.sequence === sequence)
      return;

    captions.current.set(messageId, { ...previous, sequence });
    if (previous?.entry)
      callbacks.current.onCaptionPersisted?.(previous.entry, sequence);
  }, []);

  const caption = useCallback((entry: VoiceTranscriptEntry, source: 'snapshot' | 'live') => {
    if (!entry.id)
      return;

    const key = entry.messageId || entry.id;
    const previous = captions.current.get(key);
    if (entry.revision > (previous?.entry?.revision ?? 0)) {
      observeBriefingCaption(entry, !previous?.entry, source === 'live');
      captions.current.set(key, { ...previous, entry });
      setEntries(rows => [...rows.filter(row => row.id !== entry.id), entry].sort((a, b) => a.index - b.index));
      callbacks.current.onCaption(entry);
      if (source === 'live' && !closeRequested.current && typeof entry.text === 'string' && (!previous?.entry || previous.entry.partial)
        && !(entry.speaker === 'assistant' ? outputMutedRef.current : microphoneMutedRef.current))
        presence.caption(entry.speaker, entry.text, entry.partial, !!player.current?.isRtc, key, Boolean(previous?.entry?.text?.trim()));

      if (!previous?.entry && previous?.sequence !== undefined)
        callbacks.current.onCaptionPersisted?.(entry, previous.sequence);
    }

    if (typeof entry.messageSequence === 'number')
      captionPersisted(key, entry.messageSequence);
  }, [captionPersisted, presence, observeBriefingCaption]);

  const configureVideo = useCallback((model: VoiceModel) => {
    const connection = session.current;
    const current = generation.current;

    const selected = selectedModel.current;
    if (!connection || selected?.id !== model.id || selected.capabilities?.continuousVideo !== true
      || model.capabilities?.continuousVideo !== true) {
      setVideoSharing(undefined);
      return;
    }

    // A recovered call can keep its session ID. Consent belongs to this connection only.
    const fps = Math.min(selected.capabilities.videoStreamFps ?? 0, model.capabilities.videoStreamFps ?? 0);
    const streaming = Number.isInteger(fps) && fps > 0 && fps <= 60;
    if (!streaming && (model.provider === 'openai' || selected.capabilities.videoStreamFps !== undefined
      || model.capabilities.videoStreamFps !== undefined)) {
      setVideoSharing(undefined);
      return;
    }

    const active = () => current === generation.current && !closeRequested.current;
    setVideoSharing({
      generation: current,
      streamOptions: streaming
        ? { fps, sendFrame: frame => active() && connection.videoFrame(frame) }
        : undefined,
      providerDelegation: requestedDelegation.current !== 'client'
        && model.capabilities.delegationModes?.includes('responses') === true,
      send: jpeg => !streaming && active() && connection.video(jpeg),
    });
  }, []);

  const receive = useCallback((event: VoiceSessionEvent) => {
    const payload = event.payload;
    const timingEntry = payload.entry && typeof payload.entry === 'object'
      ? payload.entry as Record<string, unknown> : undefined;
    voiceTiming(event.type, {
      sessionId: event.sessionId,
      epoch: event.epoch,
      generation: event.generation,
      commandId: event.commandId,
      entryId: typeof timingEntry?.id === 'string' ? timingEntry.id : undefined,
      revision: typeof timingEntry?.revision === 'number' ? timingEntry.revision : undefined,
      runId: typeof payload.runId === 'string' ? payload.runId : undefined
    }, event.type === 'voice.audio.delta' ? 1000 : event.type.includes('caption') ? 250 : 0);

    // Drain durable captions, clips and task events after End Call, but never
    // let delayed media/status events revive a call the user has already ended.
    if (closeRequested.current
      && ['voice.session.ready', 'voice.session.media', 'voice.session.media.state', 'voice.audio.delta', 'voice.session.state'].includes(event.type))
      return;

    switch (event.type) {
      case 'voice.session.media':
        {
          recovery.admitted(event.sessionId);
          setSessionId(event.sessionId);
          const grant = payload.grant as VoiceMediaGrant;
          const current = generation.current;
          const media = player.current;

          if (!media) {
            recovery.fail('Microphone initialization is unavailable.');
            break;
          }

          void media.connect(grant).then(() => {
            if (current === generation.current && media === player.current)
              session.current?.mediaReady(grant.mediaGeneration);
          }).catch(error => {
            if (current !== generation.current || media !== player.current)
              return;

            if (error instanceof RecoverableVoiceMediaError) {
              if (selectedModel.current?.appTransports?.websocketFallbackEnabled && !fallback.current)
                fallback.current = true;

              recovery.lost();
            } else
              recovery.fail('The voice media connection could not be established.');
          });
          break;
        }
      case 'voice.session.media.state':
        if (!player.current?.isRtc || payload.mediaGeneration !== player.current.mediaGeneration)
          break;

        if (payload.state === 'connected') {
          rtcReadiness.current.worker = true;
          restoreRtcReadiness();
        } else if (payload.state === 'reconnecting' || payload.state === 'disconnected') {
          rtcReadiness.current.worker = false;
          suspendRtcReadiness();

          if (payload.state === 'disconnected')
            recovery.lost();
        }

        break;
      case 'voice.session.ready':
        rtcReadiness.current.worker = true;
        setSessionId(event.sessionId);
        setRunning(true);
        setError(undefined);
        setRestoredContext(payload.restoredContext === true);
        {
          const recording = payload.recording as { fullCallActive?: boolean } | undefined;
          setRecording(recording?.fullCallActive === true);
          setRecordingStatus(current => recording?.fullCallActive === true && current === 'off' ? 'active' : current);
        }
        session.current?.muteMicrophone(microphoneMutedRef.current);
        session.current?.output(outputMutedRef.current);
        configureVideo(payload.model as VoiceModel);
        callbacks.current.onModel((payload.model as VoiceModel).providerModel);

        if (payload.transport === 'webrtc')
          restoreRtcReadiness();
        else {
          recovery.ready(event.sessionId);
          const connection = session.current;
          void callbacks.current.startMicrophone().then(started => {
            if (started && connection?.ready && session.current === connection && !closeRequested.current)
              callbacks.current.onStatus('Ready');
          });
        }

        reports.current = setInterval(() => {
          const report = player.current?.report();

          if (report) playback.progress(report.playedSamples, outputMutedRef.current);
          if (report)
            voiceTiming('playback.pcm', { ...report, sessionId: event.sessionId }, 1000);

          try {
            if (report && report.receivedSequence >= 0)
              session.current?.reportPlayback(report);
          }
          catch {
            recovery.lost();
          }

          if (player.current?.isRtc && performance.now() - lastRtcReport.current > 2000) {
            lastRtcReport.current = performance.now();
            const media = player.current;
            const connection = session.current;
            void media.stats().then(stats => {
              if (stats && player.current === media && session.current === connection) {
                voiceTiming('playback.rtc', { ...stats, sessionId: event.sessionId });
                connection?.reportRtcPlayback(stats);
              }
            }).catch(() => { /* Missing aggregate statistics are not a media failure. */ });
          }
        }, 250);
        break;
      case 'voice.audio.delta':
        if (player.current) {
          playback.enqueue(player.current, event.sessionId, String(payload.audio), Number(payload.audioSequence), outputMutedRef.current);
        }
        if (!outputMutedRef.current)
          presence.output(String(payload.audio), Number(payload.audioSequence), () => player.current?.report());
        break;
      case 'voice.playback.clear':
        if (payload.reason === 'interrupted') previews.clear('assistant');
        presence.clear(true);
        playback.clear();
        player.current?.clear();
        break;
      case 'voice.caption.preview':
        if (session.current?.ready && !closeRequested.current && rtcReadiness.current.worker
          && (!player.current?.isRtc || rtcReadiness.current.browser))
          previews.update(payload);
        break;
      case 'voice.session.state':
        if (payload.state === 'closing') {
          stopMedia();
          setRunning(false);
          callbacks.current.onStatus('Closing');
        }

        break;
      case 'message.persisted':
        if (payload.provenance === 'spoken' && typeof payload.messageId === 'string' && typeof payload.sequence === 'number') {
          captionPersisted(payload.messageId, payload.sequence);
          break;
        }

        if (payload.provenance === 'typed' && typeof payload.messageId === 'string' && Array.isArray(payload.content)) {
          const messageId = payload.messageId;
          const text = payload.content.filter(item => item.type === 'text').map(item => item.text).join('');
          const notify = callbacks.current.onTypedMessage;
          const current = generation.current;
          notify?.(messageId, text);
          const mediaIds = payload.content.flatMap(item => item.type === 'image' && typeof item.mediaId === 'string' ? [item.mediaId] : []);

          if (mediaIds.length)
            void Promise.all(mediaIds.map(async mediaId => {
              const preview = service.current.takeVoiceImagePreview(event.sessionId, mediaId);

              if (preview)
                return preview;

              const media = await mediaService.getMedia(mediaId, AbortSignal.timeout(10_000));

              return {
                mediaId,
                type: media.mimeType,
                data: media.signedUrl,
                urlExpiresAt: media.signedUrlExpiresAt
              };
            })).then(images => {
              if (current === generation.current)
                notify?.(messageId, text, images);
            })
              .catch(() => {
                if (current === generation.current)
                  setError('The image was saved, but its preview could not be loaded.');
              });
        }

        break;
      case 'conversation.entry.added':
      case 'conversation.entry.updated':
        {
          const entry = payload.entry as unknown as VoiceTranscriptEntry;
          caption(entry, 'live');

          if (typeof payload.entry === 'object' && payload.entry && 'voiceClip' in payload.entry) {
            window.dispatchEvent(new CustomEvent('gaia:voice-clip-updated', { detail: { sessionId: event.sessionId, entryId: entry.id } }));
          }

          break;
        }
      case 'voice.recording.updated':
        setRecording(!closeRequested.current && payload.fullCallActive === true);
        setRecordingStatus(payload.fullCallActive === true && payload.status === 'available' ? 'active' : String(payload.status));
        break;
      case 'voice.tool.committed': {
        const { resourceId, revision, confirmation } = payload;
        if (typeof resourceId === 'string' && typeof revision === 'number' && Number.isSafeInteger(revision)
          && revision > 0 && typeof confirmation === 'string') {
          setReceipts(previous => mergeReceipts(previous, [{ resourceId, revision, confirmation }]));
        }
        break;
      }
      case 'voice.task.associated':
      case 'voice.task.event':
      case 'voice.task.result':
        if (event.type !== 'voice.task.event') presence.task(event.type === 'voice.task.associated');
        if (typeof payload.runId === 'string')
          setTaskIds(previous => previous.includes(payload.runId as string)
            ? previous : [...previous, payload.runId as string]);

        if (typeof payload.runId === 'string') {
          const activity = companionActivity(event.type, payload);
          if (activity) presence.activity(payload.runId, activity);
          const taskEvent = payload.event as { type?: string } | undefined;

          if (event.type !== 'voice.task.event'
            || /^(approval\.|run\.(completed|failed|cancelled))/.test(taskEvent?.type ?? '')) {
            window.dispatchEvent(new CustomEvent('gaia:voice-task-updated', { detail: { runId: payload.runId } }));
          }
        }

        break;
      case 'voice.request.updated':
        {
          const request = payload.request as unknown as VoicePendingRequest;

          if (request?.id && Number.isInteger(request.revision))
            setPendingRequests(previous => mergeVoiceRequests(previous, [request]));

          window.dispatchEvent(new CustomEvent('gaia:voice-request-updated', { detail: { sessionId: event.sessionId } }));
          break;
        }
      case 'voice.session.closed':
        stopMedia();
        setRecording(false);
        setRunning(false);

        if (closeTimer.current)
          clearTimeout(closeTimer.current);

        setFinalSnapshot(value => value + 1);

        if (payload.state === 'disconnected' && !closeRequested.current)
          recovery.lost();
        else {
          // Expiry is a clean server close. Notify an absent caller, but never
          // turn a delayed close after End Call into an unsolicited notice.
          if (!closeRequested.current && payload.reason === 'duration_limit')
            setEndNotice('duration_limit');
          closeRequested.current = true;
          recovery.stop();
          callbacks.current.onStatus('Disconnected');
          closeTransport.current();
        }

        break;
      case 'voice.error':
        if (payload.code === 'voice_session_owned' && payload.fatal && !closeRequested.current) {
          // Another owner may still be draining. This is a recoverable admission
          // conflict, not a terminal error in the user's conversation.
          recovery.lost();
          break;
        }

        setError(typeof payload.message === 'string' ? payload.message : 'The voice session needs attention.');

        if (payload.fatal && !closeRequested.current) {
          recovery.fail(typeof payload.message === 'string' ? payload.message : 'The voice session needs attention.');
        }

        break;
    }
  }, [playback, presence, previews, stopMedia, caption, captionPersisted, recovery, mediaService, restoreRtcReadiness, suspendRtcReadiness, configureVideo]);

  const preparePlayback = useCallback((model?: VoiceModel) => {
    void teams?.supportsLiveProtocol();
    if (model)
      selectedModel.current = model;

    if (!player.current) {
      const media = new BrowserVoiceMediaSession({
        state: state => {
          if (player.current !== media)
            return;

          rtcReadiness.current.browser = state === 'ready';

          if (state === 'ready') {
            if (session.current?.ready && media.mediaGeneration)
              session.current.mediaReady(media.mediaGeneration);

            restoreRtcReadiness();
          } else if (state === 'reconnecting')
            suspendRtcReadiness();
          else if (state === 'disconnected' && session.current?.ready)
            recovery.lost();
        },
        autoplayBlocked: () => setAutoplayBlocked(true),
        error: () => recovery.fail('The voice media connection needs attention.'),
      });
      player.current = media;
    }

    const media = player.current;
    const transport = !fallback.current && selectedModel.current?.appTransports?.preferred === 'webrtc' ? 'webrtc' : 'websocket';
    void media.prepare(transport).catch(() => {
      if (media === player.current)
        recovery.fail('Unable to initialize microphone or audio playback.');
    });
  }, [recovery, restoreRtcReadiness, suspendRtcReadiness, teams]);

  const open = useCallback((
    model: VoiceModel,
    conversationId: string,
    voice: string | undefined,
    send: (data: string | Uint8Array) => void,
    buffered: () => number,
    close: () => void,
    tools?: Array<{ name: string }>,
    voiceInstructions?: string,
    delegationMode?: VoiceDelegationMode
  ) => {
    if (closeRequested.current) {
      close();
      callbacks.current.onStatus('Disconnected');

      return;
    }

    generation.current++;
    session.current?.transportClosed();

    if (closeTimer.current)
      clearTimeout(closeTimer.current);

    closeTransport.current = close;
    conversation.current = conversationId;
    selectedModel.current = model;

    if (!player.current && (recoverySessionId.current || model.appTransports?.preferred === 'webrtc'))
      preparePlayback(model);

    previews.clear();
    presence.clear();
    playback.clear();
    player.current?.reset();

    if (!recoverySessionId.current) {
      captions.current.clear();
      setEntries([]);
      setSessionId(undefined);
      setReceipts(new Map());
      setTaskIds([]);
      setPendingRequests([]);
      microphoneMutedRef.current = false;
      outputMutedRef.current = false;
      setMicrophoneMuted(false);
      setOutputMuted(false);
    }

    callbacks.current.muteMicrophone(microphoneMutedRef.current);
    setRecording(false);
    setRecordingStatus('off');
    setError(undefined);
    setPendingText(false);
    setVideoSharing(undefined);
    const mode = selectedDelegation(model, delegationMode, !!recoverySessionId.current);
    if (!recoverySessionId.current)
      requestedDelegation.current = mode;

    session.current = new LiveVoiceSession({
      send,
      get bufferedAmount() {
        return buffered();
      },
      close
    }, receive);
    const connection = session.current;
    const configure = (supported: boolean) => {
      if (session.current !== connection || closeRequested.current) return;
      connection.configure({
        conversationId,
        modelId: model.id,
        voice,
        recoverSessionId: recoverySessionId.current,
        delegationMode: mode,
        // A replacement restores GAIA's original selection, even if settings changed during the call.
        tools: recoverySessionId.current ? undefined : tools,
        clientCapabilities: {
          transports: model.appTransports && !fallback.current ? ['websocket' as const, 'webrtc' as const] : ['websocket' as const],
          subagents: true,
          ...(supported && { agentTeams: true }),
        },
        voiceInstructions: recoverySessionId.current ? undefined : voiceInstructions
      });
    };
    if (teams) void teams.supportsLiveProtocol().then(configure);
    else configure(false);
  }, [playback, presence, previews, receive, preparePlayback, teams]);

  const accept = useCallback((data: string) => {
    try {
      session.current?.accept(data);
    }
    catch (error) {
      observePlaybackOverload(error);
      setError(error instanceof Error ? error.message : 'Invalid voice event');
      recovery.fail(error instanceof Error ? error.message : 'Invalid voice event');
    }
  }, [recovery]);

  const capture = useCallback((pcm: Uint8Array) => {
    observeInput(pcm);
    if (!microphoneMutedRef.current) presence.input(pcm);
    voiceTiming('capture.callback', { bytes: pcm.byteLength }, 1000);

    try {
      session.current?.audio(pcm, performance.now());
    }
    catch {
      recovery.lost();
    }
  }, [recovery, observeInput, presence]);

  const close = useCallback(() => {
    if (closeRequested.current)
      return;

    closeRequested.current = true;
    recovery.stop();
    fallback.current = false;
    stopMedia();
    session.current?.close();
    setRecording(false);
    setRunning(false);
    callbacks.current.onStatus('Disconnected');
    const current = generation.current;
    // Audio is already stopped. Keep control events briefly for per-clip replay readiness.
    closeTimer.current = setTimeout(() => {
      if (generation.current === current)
        closeTransport.current();
    }, 30_000);
  }, [stopMedia, recovery]);

  const sendText = useCallback(async (text: string, imageMediaIds?: string[]) => {
    const current = generation.current;
    const connection = session.current;

    if (!connection?.ready)
      throw new Error('Voice input is not ready.');

    setPendingText(true);

    try {
      await connection.text(text, imageMediaIds);
    }
    catch (error) {
      if (current === generation.current)
        setError('Text delivery was not confirmed. Check the conversation before sending again.');

      throw error;
    } finally {
      if (current === generation.current)
        setPendingText(false);
    }
  }, []);

  const transportClosed = useCallback(() => {
    stopMedia();
    session.current?.transportClosed();

    if (closeRequested.current)
      callbacks.current.onStatus('Disconnected');
    else
      recovery.lost();
  }, [stopMedia, recovery]);

  useEffect(() => {
    if (!sessionId)
      return;

    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let pending = false;
    const current = generation.current;

    const poll = async () => {
      if (pending || abort.signal.aborted)
        return;

      pending = true;
      clearTimeout(timer);

      try {
        const state = await realtimeService.getVoiceSession(sessionId, abort.signal);

        if (abort.signal.aborted || current !== generation.current
          || state.session.conversationId !== conversation.current)
          return;

        state.entries.forEach(entry => caption(entry, 'snapshot'));
        const receipts = state.receipts ?? [];
        if (receipts.length)
          setReceipts(previous => mergeReceipts(previous, receipts));
        setPendingRequests(previous => mergeVoiceRequests(previous, state.pendingRequests ?? []));
        setTaskIds(previous => {
          const next = [...new Set([...previous, ...state.tasks.flatMap(task => task.runId ? [task.runId] : [])])];

          return next.length === previous.length ? previous : next;
        });
      } catch (error) {
        if (abort.signal.aborted || current !== generation.current)
          return;

        if ([401, 403, 404].includes((error as { status?: number }).status ?? 0) && running)
          recovery.fail('The call is no longer authorized or available.');
      } finally {
        pending = false;
      }

      // Captions, clips and tasks arrive over the call socket. The snapshot is
      // reconciliation after admission/recovery, on return, and occasionally.
      if (!abort.signal.aborted && running)
        timer = setTimeout(poll, 30_000);
    };

    const resume = () => {
      if (running && document.visibilityState === 'visible')
        void poll();
    };

    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    void poll();

    return () => {
      abort.abort();
      clearTimeout(timer);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [sessionId, running, finalSnapshot, caption, realtimeService, recovery]);

  useEffect(() => () => {
    generation.current++;
    stopMedia();
    recovery.stop();

    if (closeTimer.current)
      clearTimeout(closeTimer.current);

    if (reports.current)
      clearInterval(reports.current);

    session.current?.close();
    closeTransport.current();
    void player.current?.close();
  }, [recovery, stopMedia]);

  const begin = useCallback((connect: () => void) => {
    setEndNotice(undefined);
    generation.current++;
    clearTimeout(closeTimer.current);
    callbacks.current.stopMicrophone();
    playback.clear();
    player.current?.clear();
    session.current?.transportClosed();
    closeTransport.current();
    closeRequested.current = false;
    fallback.current = false;
    connectTransport.current = connect;
    recovery.begin();
  }, [playback, recovery]);

  return {
    sessionId,
    conversationId: conversation.current,
    recording,
    recordingStatus,
    microphoneMuted,
    outputMuted,
    receipts,
    taskIds,
    pendingRequests,
    briefing: briefing.pending ? { count: briefing.pending.count, answer: briefing.answer } : undefined,
    entries,
    previews,
    decideCompanion,
    presence,
    error,
    endNotice,
    pendingText,
    restoredContext,
    refreshRequests: () => setFinalSnapshot(value => value + 1),
    begin,
    fail: (message: string) => recovery.fail(message),
    open,
    accept,
    capture,
    close,
    preparePlayback,
    stopMedia,
    transportClosed,
    sendText,
    videoSharing,
    setRecording: (enabled: boolean) => {
      try {
        session.current?.record(enabled);
      } catch {
        recovery.lost();
      }
    },
    setMicrophoneMuted: (muted: boolean) => {
      microphoneMutedRef.current = muted;
      if (muted) {

        presence.clear();
      }
      callbacks.current.purgeMicrophone();
      setMicrophoneMuted(muted);
      callbacks.current.muteMicrophone(muted);
      void player.current?.setMicrophoneMuted(muted);

      try {
        session.current?.muteMicrophone(muted);
      } catch {
        recovery.lost();
      }
    },
    setOutputMuted: (muted: boolean) => {
      outputMutedRef.current = muted;

      if (muted) {
        presence.clear();
        playback.clear();
        player.current?.clear();
      }

      player.current?.setOutputMuted(muted);
      setOutputMuted(muted);

      try {
        session.current?.output(muted);
      } catch {
        recovery.lost();
      }
    },
    autoplayBlocked,
    resumeAudio: () => {
      setAutoplayBlocked(false);
      void player.current?.resumePlayback();
    },
  };
}
