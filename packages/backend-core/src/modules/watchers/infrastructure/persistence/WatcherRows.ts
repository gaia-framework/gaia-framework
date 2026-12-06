import type { Watcher, WatcherCheck, WatcherInput } from "../../domain/Watcher.js";
import type { StoredEvidence } from "./WatcherEvidence.js";

export interface WatcherRow {
  id: string;
  userId: string;
  conversationId: string | null;
  definition: string;
  status: Watcher["status"];
  revision: number;
  nextCheckAt: string | null;
  lastGoodCheckId: string | null;
  lastError: string | null;
  lastMatched: boolean | number;
  lastAlertAt: string | null;
  createdAt: string;
  updatedAt: string;
  closedThrough: string;
  readyAt: string | null;
  leaseToken: string | null;
  leaseUntil: string | null;
  sourceDeviceId: string | null;
  sourceEventType: string | null;
  sourceStreamKey: string | null;
}

export interface CheckRow extends WatcherCheck, StoredEvidence {
  occurrenceKey: string;
  expiresAt: string | null;
  eventWindowUnavailable: boolean | number;
  attempts: number;
  deliveryAttempts: number;
  deliveryReadyAt: string | null;
  deliveryToken: string | null;
}

export interface InputRow {
  watcherId: string;
  revision: number;
  eventId: string;
  occurredAt: string;
  receivedAt: string;
  evidence: string;
  evidenceBytes: number;
  expiresAt: string | null;
  checkId: string | null;
}

export function definitionOf(watcher: WatcherInput): WatcherInput {
  const { name, instruction, observe, schedule, repeat, cooldownSeconds, matchBehavior, firstCheck, onMatch, comparison, model,
    lookupTools, actionTools, contextScope } = watcher;
  return { name, instruction, observe, schedule, repeat, cooldownSeconds, matchBehavior, firstCheck, onMatch, comparison, model,
    lookupTools, actionTools, contextScope };
}

export function fromRow(row: WatcherRow): Watcher {
  const { id, userId, conversationId, status, revision, nextCheckAt, lastGoodCheckId, lastError, createdAt, updatedAt } = row;
  return {
    ...JSON.parse(row.definition),
    id, userId, conversationId, status, revision, nextCheckAt, lastGoodCheckId, lastError, createdAt, updatedAt,
  };
}

export function sourceColumns(observe: WatcherInput["observe"]) {
  return {
    sourceDeviceId: observe.kind === "device_event" ? observe.deviceId : null,
    sourceEventType: observe.kind === "device_event" ? observe.eventType : null,
    sourceStreamKey: observe.kind === "device_event" ? observe.streamKey ?? null : null,
  };
}

export const historyColumns: Array<keyof WatcherCheck> = [
  "id", "watcherId", "revision", "scheduledAt", "priorCheckId", "status", "decision", "summary",
  "deliveryStatus", "deliveryId", "completedAt", "observedAt", "gapStartedAt", "gapEndedAt",
];
