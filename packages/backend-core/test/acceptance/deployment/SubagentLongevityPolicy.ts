import assert from 'node:assert/strict';
import type { ResolvedRunExecutionSettings } from '../../../src/core/domain/models/runs/RunExecutionSettings.js';

export function durableLongevityProfile(profile: string = 'distributed', workspaceImage?: string) {
  assert(profile === 'distributed' || profile === 'standalone', 'Select distributed or standalone longevity explicitly');
  assert(profile === 'standalone' ? !!workspaceImage : workspaceImage === undefined,
    'Standalone longevity requires a Docker image; distributed longevity forbids Docker workspaces');
  const maxModelRequests = 1000;
  const reservedOutputTokensPerRequest = 8192;
  return { profile, workerReplicas: profile === 'distributed' ? 3 : 1,
    processRole: profile === 'distributed' ? 'api-and-independent-workers' : 'combined-api-inline-worker',
    maxModelRequests, reservedOutputTokensPerRequest,
    maxReservedOutputTokens: maxModelRequests * reservedOutputTokensPerRequest } as const;
}

export function validateLongevityFixtureConfiguration(options: { profile?: string; workspaceImage?: string;
  workerReplicas?: number; liveProvider?: string; modelRequestLimit?: number; durableLongevity?: { pacingMs: number } }): void {
  if (!options.durableLongevity) return;
  assert(options.profile, 'Longevity requires an explicit supported fixture profile');
  const profile = durableLongevityProfile(options.profile, options.workspaceImage);
  assert(!options.liveProvider, 'Controlled longevity cannot select a paid provider');
  assert.equal(options.workerReplicas ?? 1, profile.workerReplicas, 'Longevity replica count must match the selected topology');
  assert(Number.isSafeInteger(options.durableLongevity.pacingMs) && options.durableLongevity.pacingMs >= 1000
    && options.durableLongevity.pacingMs <= 60_000, 'Bounded longevity pacing required');
  assert(Number.isSafeInteger(options.modelRequestLimit) && options.modelRequestLimit! >= 1
    && options.modelRequestLimit! <= profile.maxModelRequests, 'Shared model requests must satisfy the production schema limit');
}

export function durableLongevityPolicy(smoke = false) {
  return { smoke, durationMs: smoke ? 20_000 : 3_600_000, pacingMs: smoke ? 2500 : 30_000,
    observationMs: 150_000, watchdogMs: (smoke ? 20_000 : 3_600_000) + 900_000 };
}

export function assertUnlimitedDurableExecution(value: ResolvedRunExecutionSettings | undefined): void {
  assert.equal(value?.durable, true, 'The actual persisted Run must be durable');
  assert.equal(value.maxToolCallRounds, null, 'No implicit round ceiling is permitted');
  assert.equal(value.maxDurationMs, null, 'No implicit execution duration is permitted');
  assert.equal(value.deadlineAt, undefined, 'The fixture watchdog must not become a Run deadline');
}

export function assertLongevityElapsed(started: number, now: number, durationMs: number, smoke: boolean): void {
  assert(Number.isFinite(started) && Number.isFinite(now));
  assert(now - started >= durationMs, 'Readiness-relative parent and child endurance is too short');
  assert(smoke || durationMs >= 3_600_000, 'A smoke pass cannot certify an hour');
}

export function exactArtifactText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'content' in value && typeof value.content === 'string') return value.content;
  throw new Error('Workspace read did not return exact artifact bytes');
}
