import type { Watcher, WatcherCheck, WatcherDecision, WatcherEventInput } from "./Watcher.js";

export interface CheckClaim {
  watcher: Watcher;
  checkId: string;
  token: string;
  attempts: number;
  scheduledAt: string;
  observedAt?: string;
  previousAt?: string;
  expiresAt?: string;
  previousEvidence?: string;
  candidate?: string;
  priorMatched: boolean;
  lastAlertAt?: string;
  eventWindowUnavailable: boolean;
}

export interface DeliveryClaim {
  watcher: Watcher;
  checkId: string;
  token: string;
  attempts: number;
  summary: string;
}

export interface CheckSettlement {
  decision: WatcherDecision;
  matched: boolean;
  advanceBaseline: boolean;
}

export interface WatcherRepository {
  create(watcher: Watcher): Promise<void>;
  list(userId: string): Promise<Watcher[]>;
  get(userId: string, id: string): Promise<Watcher | undefined>;
  replace(watcher: Watcher, previous: Watcher, preserveCheckpoint: boolean, protectFinalDelivery?: boolean): Promise<boolean>;
  retryFailedDelivery(watcher: Watcher, now: Date): Promise<Watcher | undefined>;
  remove(userId: string, id: string): Promise<boolean>;
  history(userId: string, id: string, checkId?: string): Promise<WatcherCheck[]>;
  ingestEvent(event: WatcherEventInput, now: Date): Promise<boolean>;
  nextWakeAt(): Promise<string | null>;
  claimCheck(now: Date): Promise<CheckClaim | undefined>;
  renewCheck(claim: CheckClaim, expiresAt: Date): Promise<number>;
  saveCandidate(claim: CheckClaim, candidate: string, now: Date): Promise<boolean>;
  settle(claim: CheckClaim, settlement: CheckSettlement, now: Date): Promise<void>;
  deferEvaluation(claim: CheckClaim, now: Date): Promise<void>;
  failCheck(claim: CheckClaim, reason: string, needsAttention: boolean, now: Date): Promise<void>;
  claimDelivery(now: Date): Promise<DeliveryClaim | undefined>;
  renewDelivery(claim: DeliveryClaim, expiresAt: Date): Promise<number>;
  finishDelivery(claim: DeliveryClaim, id: string, now: Date): Promise<void>;
  failDelivery(claim: DeliveryClaim, reason: string, needsAttention: boolean, now: Date): Promise<void>;
  prune(before: Date, limit: number, evidenceBefore?: Date): Promise<boolean>;
}
