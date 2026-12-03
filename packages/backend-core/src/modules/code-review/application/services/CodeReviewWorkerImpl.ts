import { inject, injectable } from "inversify";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import type { CodeReviewRepository } from "../../domain/ports/CodeReviewRepository.js";
import type { CodeReviewRuntimeConfig } from "../ports/CodeReviewRuntimeConfig.js";
import { CodeReviewApplicationTypes } from "../di/types.js";
import type { CodeReviewWorker, CodeReviewWorkerCycleResult } from "./CodeReviewWorker.js";
import { ProcessCodeReviewAppService } from "./ProcessCodeReviewAppService.js";

@injectable()
export class CodeReviewWorkerImpl implements CodeReviewWorker {
  constructor(
    @inject(CodeReviewApplicationTypes.CodeReviewRepository)
    private readonly repository: CodeReviewRepository,
    @inject(CodeReviewApplicationTypes.ProcessCodeReviewAppService)
    private readonly processor: ProcessCodeReviewAppService,
    @inject(CodeReviewApplicationTypes.CodeReviewRuntimeConfig)
    private readonly runtime: CodeReviewRuntimeConfig,
    @inject(CodeReviewApplicationTypes.LoggerService)
    private readonly logger: LoggerService,
  ) {}

  async runCycle(hostAbortSignal?: AbortSignal): Promise<CodeReviewWorkerCycleResult> {
    const config = this.runtime.worker();
    let processed = 0;
    let failed = 0;
    for (let index = 0; index < config.batchSize; index += 1) {
      if (hostAbortSignal?.aborted) break;
      const leaseRequestedAt = new Date();
      let lease: Awaited<ReturnType<CodeReviewRepository["leaseNext"]>>;
      try {
        lease = await this.acquireLeaseUntilAborted(
          leaseRequestedAt,
          config.leaseDurationMs,
          config.maxAttempts,
          hostAbortSignal,
        );
      } catch (error) {
        failed += 1;
        this.logger.warn("[CodeReviewWorker] Review lease acquisition failed", {
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
        break;
      }
      if (!lease) break;
      if (hostAbortSignal?.aborted) {
        await this.releaseLeaseAfterShutdown(lease.review.id, lease.leaseToken);
        break;
      }
      if (lease.leaseExpiresAt.getTime() <= Date.now()) {
        failed += 1;
        this.logger.warn("[CodeReviewWorker] Refusing to process an already-expired lease");
        break;
      }
      const abort = new AbortController();
      let confirmedLeaseExpiresAt = lease.leaseExpiresAt.getTime();
      let heartbeatInFlight = false;
      let invocationFinished = false;
      let leaseDeadline: ReturnType<typeof setTimeout> | undefined;
      const abortForLeaseExpiry = () => {
        abort.abort(new Error("Code-review heartbeat confirmation expired"));
      };
      const scheduleLeaseDeadline = () => {
        if (leaseDeadline) clearTimeout(leaseDeadline);
        leaseDeadline = setTimeout(
          abortForLeaseExpiry,
          Math.max(0, confirmedLeaseExpiresAt - Date.now()),
        );
        leaseDeadline.unref?.();
      };
      const abortForHostShutdown = () => {
        abort.abort(hostAbortSignal?.reason ?? new Error("Code-review worker host is stopping"));
      };
      hostAbortSignal?.addEventListener("abort", abortForHostShutdown, { once: true });
      if (hostAbortSignal?.aborted) abortForHostShutdown();
      scheduleLeaseDeadline();
      const heartbeatIntervalMs = Math.min(1_000, Math.max(1, Math.floor(config.leaseDurationMs / 3)));
      const heartbeat = setInterval(() => {
        if (abort.signal.aborted) return;
        if (heartbeatInFlight) return;
        heartbeatInFlight = true;
        const expiresAt = new Date(Date.now() + config.leaseDurationMs);
        void this.repository.heartbeat(lease.review.id, lease.leaseToken, expiresAt)
          .then(retained => {
            if (invocationFinished) return;
            if (!retained) {
              abort.abort(new Error("Code-review lease was lost"));
              return;
            }
            confirmedLeaseExpiresAt = expiresAt.getTime();
            scheduleLeaseDeadline();
          })
          .catch(error => {
            if (invocationFinished) return;
            this.logger.warn("[CodeReviewWorker] Heartbeat failed; retaining the last confirmed lease", {
              errorType: error instanceof Error ? error.name : "UnknownError",
            });
          })
          .finally(() => {
            heartbeatInFlight = false;
          });
      }, heartbeatIntervalMs);
      heartbeat.unref?.();
      try {
        await this.processor.process(lease, abort.signal);
        invocationFinished = true;
        if (abort.signal.aborted) {
          if (hostAbortSignal?.aborted) {
            await this.releaseLeaseAfterShutdown(lease.review.id, lease.leaseToken);
            break;
          }
          failed += 1;
          this.logger.warn("[CodeReviewWorker] Review processing ended after its lease was cancelled");
          continue;
        }
        processed += 1;
      } catch (error) {
        if (hostAbortSignal?.aborted) {
          await this.releaseLeaseAfterShutdown(lease.review.id, lease.leaseToken);
          break;
        }
        failed += 1;
        this.logger.warn("[CodeReviewWorker] Review processing failed", {
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
      } finally {
        invocationFinished = true;
        clearInterval(heartbeat);
        if (leaseDeadline) clearTimeout(leaseDeadline);
        hostAbortSignal?.removeEventListener("abort", abortForHostShutdown);
      }
    }
    return Object.freeze({ processed, failed });
  }

  private async acquireLeaseUntilAborted(
    now: Date,
    leaseDurationMs: number,
    maxAttempts: number,
    hostAbortSignal?: AbortSignal,
  ): Promise<Awaited<ReturnType<CodeReviewRepository["leaseNext"]>>> {
    const leasePromise = this.repository.leaseNext(now, leaseDurationMs, maxAttempts);
    if (!hostAbortSignal) return leasePromise;
    if (hostAbortSignal.aborted) {
      this.releaseLateLease(leasePromise);
      return undefined;
    }

    let stopWaiting: (() => void) | undefined;
    const aborted = new Promise<undefined>(resolve => {
      stopWaiting = () => resolve(undefined);
      hostAbortSignal.addEventListener("abort", stopWaiting, { once: true });
    });
    let lease: Awaited<ReturnType<CodeReviewRepository["leaseNext"]>>;
    try {
      lease = await Promise.race([leasePromise, aborted]);
    } finally {
      if (stopWaiting) hostAbortSignal.removeEventListener("abort", stopWaiting);
    }
    if (lease === undefined && hostAbortSignal.aborted) {
      this.releaseLateLease(leasePromise);
    }
    return lease;
  }

  private releaseLateLease(
    leasePromise: ReturnType<CodeReviewRepository["leaseNext"]>,
  ): void {
    void leasePromise
      .then(lease => {
        if (!lease) return;
        return this.releaseLeaseAfterShutdown(lease.review.id, lease.leaseToken);
      })
      .catch(error => {
        this.logger.warn("[CodeReviewWorker] Lease acquisition failed after host shutdown", {
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
      });
  }

  private async releaseLeaseAfterShutdown(reviewId: string, leaseToken: string): Promise<void> {
    try {
      await this.repository.releaseReviewLease(reviewId, leaseToken);
    } catch (error) {
      this.logger.warn("[CodeReviewWorker] Failed to release review lease during host shutdown", {
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }
}
