import { startLeaseHeartbeat } from "../../../shared/runtime/leases/LeaseHeartbeat.js";
import { boundedEvidence, LEASE_MS, WATCHER_HISTORY_MS, WatcherEvidenceUnavailable } from "../domain/WatcherPolicy.js";
import type { WatcherDecision } from "../domain/Watcher.js";
import type { CheckClaim, CheckSettlement, DeliveryClaim, WatcherRepository } from "../domain/WatcherRepository.js";
import { WatcherAttentionRequired, WatcherEvaluationPending, type WatcherRuntime } from "./WatcherRuntime.js";

const BATCH_SIZE = 25;
const RETAIN_SUPERSEDED_EVIDENCE_MS = 86_400_000;

export class WatcherWorker {
  private nextRetentionAt = 0;

  constructor(
    private readonly repository: WatcherRepository,
    private readonly runtime: WatcherRuntime,
    private readonly now: () => Date,
  ) {}

  async runCycle(signal?: AbortSignal): Promise<number> {
    let count = 0;

    for (let i = 0; i < BATCH_SIZE; i++) {
      signal?.throwIfAborted();
      const delivery = await this.repository.claimDelivery(this.now());

      if (delivery) {
        await this.processDelivery(delivery, signal);
        count++;
      }

      const claim = await this.repository.claimCheck(this.now());

      if (claim) {
        await this.processCheck(claim, signal);
        count++;
      }

      if (!delivery && !claim) break;
    }

    const now = this.now();

    if (now.getTime() >= this.nextRetentionAt) {
      const more = await this.repository.prune(
        new Date(now.getTime() - WATCHER_HISTORY_MS),
        200,
        new Date(now.getTime() - RETAIN_SUPERSEDED_EVIDENCE_MS),
      );
      this.nextRetentionAt = now.getTime() + (more ? 1_000 : 3_600_000);
    }

    return count;
  }

  private async processCheck(claim: CheckClaim, stop?: AbortSignal): Promise<void> {
    const heartbeat = this.heartbeat(claim.checkId, expiry => this.repository.renewCheck(claim, expiry));
    const signal = stop ? AbortSignal.any([stop, heartbeat.signal]) : heartbeat.signal;

    try {
      signal.throwIfAborted();
      const result = await this.evaluate(claim, signal);
      signal.throwIfAborted();
      await heartbeat.assertOwned();
      await this.repository.settle(claim, result, this.now());
    } catch (error) {
      if (!signal.aborted && error instanceof WatcherEvidenceUnavailable) {
        await this.repository.settle(claim, {
          decision: { decision: "insufficient_evidence", summary: error.message },
          matched: false,
          advanceBaseline: false,
        }, this.now());
      } else if (!signal.aborted && error instanceof WatcherEvaluationPending) {
        await this.repository.deferEvaluation(claim, this.now());
      } else if (!signal.aborted) {
        const attention = error instanceof WatcherAttentionRequired;
        await this.repository.failCheck(claim, attention ? error.message.slice(0, 240) : "Watcher check could not complete", attention, this.now());
      }
    } finally {
      await heartbeat.stop();
    }
  }

  private async evaluate(claim: CheckClaim, signal: AbortSignal): Promise<CheckSettlement> {
    const watcher = claim.watcher;

    const expired = () => Boolean(claim.expiresAt && claim.expiresAt <= this.now().toISOString());
    const unavailable: CheckSettlement = {
      decision: { decision: "insufficient_evidence", summary: "This device observation is incomplete or expired." },
      advanceBaseline: false,
      matched: false,
    };

    if (claim.eventWindowUnavailable || expired()) {
      return unavailable;
    }

    let candidate = claim.candidate;
    let observedAt = claim.observedAt ?? claim.scheduledAt;

    if (candidate === undefined) {
      candidate = boundedEvidence(await this.runtime.observe(watcher, signal));
      signal.throwIfAborted();

      const sampled = this.now();
      observedAt = sampled.toISOString();
      if (!await this.repository.saveCandidate(claim, candidate, sampled)) {
        throw new Error("Watcher check lease lost");
      }
    }

    const first = !watcher.lastGoodCheckId;
    const baselineOnly = first && watcher.firstCheck === "baseline";
    const establishBaseline: WatcherDecision = { decision: "quiet", summary: "Starting observation saved." };

    if (baselineOnly && watcher.matchBehavior !== "transition") {
      return { decision: establishBaseline, matched: false, advanceBaseline: true };
    }

    const previous = claim.previousEvidence === undefined ? undefined : JSON.parse(claim.previousEvidence);
    const decision = await this.runtime.evaluate(watcher, previous, JSON.parse(candidate), signal, claim.checkId, {
      observedAt, previousAt: claim.previousAt,
    });
    if (expired()) return unavailable;
    const matched = decision.decision === "notify";

    if (decision.decision === "insufficient_evidence") {
      return { decision, matched: false, advanceBaseline: false };
    }

    if (baselineOnly) return { decision: establishBaseline, matched, advanceBaseline: true };

    if (matched && watcher.matchBehavior === "transition" && claim.priorMatched) {
      return {
        decision: { decision: "quiet", summary: "The condition remains true." },
        matched,
        advanceBaseline: true,
      };
    }

    if (matched && watcher.cooldownSeconds && claim.lastAlertAt
      && this.now().getTime() < Date.parse(claim.lastAlertAt) + watcher.cooldownSeconds * 1000) {
      return {
        decision: { decision: "quiet", summary: "The condition matched during the alert cooldown." },
        matched,
        advanceBaseline: true,
      };
    }

    return { decision, matched, advanceBaseline: true };
  }

  private async processDelivery(claim: DeliveryClaim, stop?: AbortSignal): Promise<void> {
    const heartbeat = this.heartbeat(claim.checkId, expiry => this.repository.renewDelivery(claim, expiry));
    const signal = stop ? AbortSignal.any([stop, heartbeat.signal]) : heartbeat.signal;

    try {
      signal.throwIfAborted();
      const receipt = await this.runtime.deliver(claim.watcher, claim.checkId, claim.summary, signal);
      await heartbeat.assertOwned();
      await this.repository.finishDelivery(claim, receipt, this.now());
    } catch (error) {
      if (!signal.aborted) {
        const attention = error instanceof WatcherAttentionRequired;
        await this.repository.failDelivery(claim, attention ? error.message.slice(0, 240) : "Watcher delivery could not complete", attention, this.now());
      }
    } finally {
      await heartbeat.stop();
    }
  }

  private heartbeat(checkId: string, renew: (expiresAt: Date) => Promise<number>) {
    return startLeaseHeartbeat({
      targetIds: [checkId],
      leaseDurationMs: LEASE_MS,
      renew: (_ids, expiresAt) => renew(expiresAt),
      lostError: "watcher_lease_lost",
      renewalError: "watcher_lease_renewal_failed",
    });
  }
}
