import type { CreateConnectedDeviceEventRuleRequest } from '../../clients/ConnectedDevicesClient';

type ToolObservation = { kind: 'tool'; function: string; arguments: Record<string, unknown> };
type DeviceEventObservation = { kind: 'device_event'; deviceId: string; eventType: string; streamKey?: string };

type DeviceRuleObservation = { kind: 'device_rule'; effects: NonNullable<CreateConnectedDeviceEventRuleRequest['effects']> } &
  Omit<CreateConnectedDeviceEventRuleRequest, 'name' | 'enabled' | 'originConversationId'>;

export type WatcherObservation = (ToolObservation & { toolId?: string }) | DeviceEventObservation | DeviceRuleObservation;

export type WatcherSchedule =
  | { intervalSeconds: number }
  | { recurrenceRule: string; timezone: string };

export interface WatcherComparison {
  field: string;
  operator: 'below' | 'above' | 'equals';
  value: number | string | boolean;
  unit?: string;
}

export interface CreateWatcherParams {
  name?: string;
  conversationId?: string;
  observe: ToolObservation | DeviceEventObservation | (DeviceRuleObservation & { deviceId: string });
  schedule?: WatcherSchedule;
  instruction: string;
  repeat?: 'once' | 'ongoing';
  cooldownSeconds?: number;
  matchBehavior?: 'condition' | 'transition' | 'new_match';
  firstCheck?: 'evaluate' | 'baseline';
  comparison?: WatcherComparison;
  onMatch?: 'notify' | 'run';
  lookupTools?: string[];
  actionTools?: string[];
  model?: string;
}

export type UpdateWatcherParams = Partial<Omit<CreateWatcherParams, 'conversationId' | 'schedule' | 'comparison'>> & {
  schedule?: WatcherSchedule | null;
  comparison?: WatcherComparison | null;
};

export interface Watcher extends Omit<CreateWatcherParams, 'observe' | 'conversationId'> {
  observe: WatcherObservation;
  id: string;
  userId: string;
  conversationId: string | null;
  contextScope?: { version: 1; projectId: string | null; mode: 'default' | 'project-only' };
  engine?: 'watcher' | 'device_rule';
  name: string;
  repeat: NonNullable<CreateWatcherParams['repeat']>;
  matchBehavior: NonNullable<CreateWatcherParams['matchBehavior']>;
  firstCheck: NonNullable<CreateWatcherParams['firstCheck']>;
  onMatch: NonNullable<CreateWatcherParams['onMatch']>;
  revision: number;
  status: 'active' | 'paused' | 'completed' | 'needs_attention';
  nextCheckAt: string | null;
  lastGoodCheckId: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WatcherCheck {
  id: string;
  watcherId: string;
  revision: number;
  scheduledAt: string;
  observedAt: string | null;
  gapStartedAt: string | null;
  gapEndedAt: string | null;
  priorCheckId: string | null;
  status: 'processing' | 'completed' | 'failed' | 'cancelled';
  decision: 'notify' | 'quiet' | 'insufficient_evidence' | null;
  summary: string | null;
  deliveryStatus: 'pending' | 'dispatching' | 'delivered' | 'cancelled' | 'failed' | null;
  deliveryId: string | null;
  completedAt: string | null;
}
