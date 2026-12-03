import type { TimingAnchor, installDesktopTimingAnchor } from './desktop-timing-anchor.ts';
import type { installDesktopFrameChronology } from './desktop-timing-frames.ts';
import type { installDesktopRtcTiming } from './desktop-timing-rtc.ts';
import type { RemoteTrack, Room } from 'livekit-client';

type ChronologyFactory = ReturnType<typeof installDesktopFrameChronology>;
type FrameChronology = ReturnType<ChronologyFactory>;
type RtcStats = NonNullable<Awaited<ReturnType<NonNullable<ReturnType<typeof installDesktopRtcTiming>>>>>;

export interface NativeSample {
  kind: string;
  ms: number;
  eventWall: number;
  guestEvent: number;
  releaseToFrameMs?: number;
}

export interface TimedInput {
  kind: string;
  eventWall: number;
  httpsFrameWall: number;
  guestStamp: number;
  color: string;
}

export interface WheelKeySample {
  ms: number;
  events: TimedInput[];
  httpsFrames?: ReturnType<FrameChronology['report']>;
  guestScrollToInputMs?: number;
  browserGestureGapMs?: number;
}

export interface ReceivedFrame {
  row: number;
  stamp: number;
  when: number;
  color?: string;
  hasLetter?: boolean;
  receiver?: { received?: number; composed: number; processingMs?: number; rtpTimestamp?: number };
}

export interface QaRoomAdapter {
  start: (rate: number) => Promise<{ url: string; token: string; publisher: string }>;
  stop: () => Promise<void>;
}

interface InputEntry {
  action: string;
  time: number;
  transport?: 'socket';
  id?: string;
  operationId?: string;
  messageType?: string;
  afterOperationId?: string;
  expectedValue?: boolean;
  sequence?: number;
  edgeCount?: number;
  close?: boolean;
  replyAt?: number;
  ingressWall?: number;
  commandId?: string;
  accepted?: boolean;
  success?: boolean;
  unconfirmed?: boolean;
}

export interface PaintSample {
  previous: number | null;
  frames: number;
  presentations: number;
  maxGapMs: number;
  gapsOverOneSecond: number;
  gaps: { resumedAt: string; ms: number }[];
  provider?: 'https' | 'livekit';
  trackId?: string;
  rtcProof?: { trackId: string; stats: RtcStats };
  checkingRtc?: boolean;
  nextRtcCheck?: number;
  decoded?:
    | { provider: 'livekit'; drawn: number }
    | { provider?: 'https'; drawn: number; timestampUs: number; submitted: number; encodedBytes: number };
}

export interface ProbeState {
  initial: boolean;
  changed: boolean;
  invalidStamp: boolean;
  inputWall?: number;
  last?: boolean;
  equivalentAnchor?: TimingAnchor;
  guestOffset?: number;
  decoded?: boolean;
}

type MovedFixture = { discarded: string; previousAnchor: TimingAnchor; observedAnchor: TimingAnchor };
type GestureResult = {
  start: number;
  wall: number;
  released?: number;
  ms: number;
  releaseMs?: number;
  stages?: Record<string, unknown>;
};
export type WheelKeyResult = (
  | { error: string }
  | MovedFixture
  | {
      sent: number;
      pointerSamples: number;
      origin: number;
      wheelStart: number;
      keyStart: number;
      wheelFrame: number;
      keyFrame: number;
      wheelStamp: number;
      keyStamp: number;
      wheelColor?: string;
      keyColor?: string;
      guestScrollToInputMs: number;
    }
) & { httpsFrames?: ReturnType<FrameChronology['report']> };

export interface ComparisonState {
  received: ReceivedFrame[];
  wheelKeyFrames: ReceivedFrame[];
  frames: number;
  valid: boolean;
  room: Room;
  track?: RemoteTrack;
  hintError?: string;
}

// Only the synthetic timing page installs these hooks. No GAIA application relies on them.
declare global {
  const LivekitClient: typeof import('livekit-client');
  interface Window {
    gaiaTimingAnchor: ReturnType<typeof installDesktopTimingAnchor>;
    gaiaCreateFrameChronology: ChronologyFactory;
    gaiaCompoundFrames?: FrameChronology;
    gaiaDesktopRtcStats?: NonNullable<ReturnType<typeof installDesktopRtcTiming>>;
    gaiaPaintSample: PaintSample;
    gaiaProbeState: ProbeState;
    gaiaTiming: Promise<GestureResult | MovedFixture | null>;
    gaiaWheelKeyResult: Promise<WheelKeyResult>;
    gaiaWheelBegin: Promise<void>;
    gaiaStableFixture?: { anchor: TimingAnchor; since: number };
    gaiaLastKeyMarker?: { color: boolean; stamp: number };
    gaiaInputStarts: InputEntry[];
    gaiaPointerSamples: InputEntry[];
    gaiaTimingSocket: WebSocket;
    gaiaInterruptedSocket?: WebSocket;
    gaiaTimingChannelReady?: boolean;
    gaiaWheelSuccessorReady?: boolean;
    gaiaWheelKeyActive?: number;
    interruptSuccessorAck?: boolean;
    interruptedSuccessorCommand?: string;
    interruptWheelAck?: boolean;
    interruptedWheelCommand?: string;
    desktopPair: ComparisonState;
  }
}
