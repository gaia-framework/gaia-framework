import type { ContextScope } from "../../../core/domain/models/projects/ContextScope.js";
import type { GitHubPullRequestRef } from "../../../shared/integrations/github/GitHubPullRequestRef.js";

export type WatcherSource =
  | { kind: "tool"; function: string; arguments: Record<string, unknown>; toolId?: string }
  | { kind: "device_event"; deviceId: string; eventType: string; streamKey?: string };

export type WatcherSchedule =
  | { intervalSeconds: number }
  | { recurrenceRule: string; timezone: string };

export interface WatcherComparison {
  field: string;
  operator: "below" | "above" | "equals";
  value: number | string | boolean;
  unit?: string;
}

export interface WatcherInput {
  name?: string;
  instruction: string;
  observe: WatcherSource;
  schedule?: WatcherSchedule;
  repeat?: "once" | "ongoing";
  cooldownSeconds?: number;
  matchBehavior?: "condition" | "transition" | "new_match";
  firstCheck?: "evaluate" | "baseline";
  onMatch?: "notify" | "run";
  comparison?: WatcherComparison;
  model?: string;
  lookupTools?: string[];
  actionTools?: string[];
  /** Bound from the owning conversation by the server. */
  contextScope?: ContextScope;
}

export type WatcherPatch = Omit<Partial<WatcherInput>, "schedule" | "comparison"> & {
  schedule?: WatcherSchedule | null;
  comparison?: WatcherComparison | null;
};

export type WatcherStatus = "active" | "paused" | "completed" | "needs_attention";

export interface Watcher extends WatcherInput {
  id: string;
  userId: string;
  conversationId: string | null;
  name: string;
  repeat: NonNullable<WatcherInput["repeat"]>;
  matchBehavior: NonNullable<WatcherInput["matchBehavior"]>;
  firstCheck: NonNullable<WatcherInput["firstCheck"]>;
  onMatch: NonNullable<WatcherInput["onMatch"]>;
  status: WatcherStatus;
  revision: number;
  nextCheckAt: string | null;
  lastGoodCheckId: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WatcherDecision {
  decision: "notify" | "quiet" | "insufficient_evidence";
  summary: string;
  items?: WatcherMatchItem[];
}

/** A bounded projection of an identified addition explicitly selected by the evaluator. */
export interface WatcherMatchItem {
  reviewTarget?: GitHubPullRequestRef;
  id: string;
  number?: number;
  title?: string;
  htmlUrl?: string;
  state?: string;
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
  status: "processing" | "completed" | "failed" | "cancelled";
  decision: WatcherDecision["decision"] | null;
  summary: string | null;
  deliveryStatus: "pending" | "dispatching" | "delivered" | "cancelled" | "failed" | null;
  deliveryId: string | null;
  completedAt: string | null;
}

export interface WatcherEventInput {
  id: string;
  sourceEventId?: string;
  userId: string;
  deviceId: string;
  eventType: string;
  streamKey?: string | null;
  payload?: unknown;
  occurredAt: Date;
  receivedAt: Date;
  expiresAt?: Date | null;
}
