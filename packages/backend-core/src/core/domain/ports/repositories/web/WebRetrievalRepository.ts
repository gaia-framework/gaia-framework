import type { WebCapture, WebScope, WebSearchRequest } from '../../../models/web/WebCapture.js';

export interface WebReservationInput {
  scope: WebScope;
  toolInvocationId: string;
  operation: string;
  requestHash: string;
  /** Immutable effective inputs for a search, independent of mutable display arguments and returned snippets. */
  canonicalSearchRequest?: WebSearchRequest;
  attemptOrdinal?: 1 | 2;
  provider?: 'tavily' | 'firecrawl';
  estimatedCostUsd?: number;
  maxProviderCalls?: number;
  maxEstimatedCostUsd?: number;
}

export interface WebReservation {
  status: 'reserved' | 'accepted' | 'unavailable' | 'budget_exceeded' | 'fallback_ready';
  claimVersion?: number;
  result?: unknown;
}

/** Private immutable output actually returned by an authorized managed invocation. */
export interface WebEvidenceObservation {
  readonly toolInvocationId: string;
  readonly result: unknown;
  readonly canonicalSearchRequest?: WebSearchRequest;
}

/** Paid attempts are subordinate to the canonical tool invocation, never display upserts. */
export interface WebRetrievalRepository {
  reserve(input: WebReservationInput): Promise<WebReservation>;
  getAcceptedSearchRequest(scope: WebScope, toolInvocationId: string): Promise<WebSearchRequest | null>;
  markDispatched(scope: WebScope, toolInvocationId: string, claimVersion: number): Promise<number | null>;
  accept(scope: WebScope, toolInvocationId: string, claimVersion: number, captures: readonly WebCapture[], result: unknown): Promise<boolean>;
  fail(scope: WebScope, toolInvocationId: string, claimVersion: number, status: 'failed' | 'outcome_unknown', fallbackEligible?: boolean): Promise<boolean>;
  getCapture(scope: WebScope, id: string): Promise<WebCapture | null>;
  recordCaptureRead(scope: WebScope, toolInvocationId: string, sourceRef: string, result?: unknown): Promise<boolean>;
  listEvidenceObservations(scope: WebScope, toolInvocationIds: readonly string[]): Promise<WebEvidenceObservation[]>;
  listRunCaptures(scope: WebScope): Promise<WebCapture[]>;
  /** Accepted managed activity remains detectable after empty results or removal of capture authority. */
  hasAcceptedRetrieval(scope: WebScope): Promise<boolean>;
  listConversationCaptures(scope: WebScope): Promise<WebCapture[]>;
  pruneExpired(now: Date, limit: number): Promise<number>;
}
