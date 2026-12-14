import type { MemoryEvidence } from '../../../domain/models/memories/ConsolidatedMemory.js';
import { includeExplicitPromise, recoverClockPromise } from '../../../domain/models/memories/ExplicitPromise.js';
import type { CognitiveMemoryStore } from '../../../domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import {
  validateClaims,
  includeExplicitOutcomes,
} from '../../../domain/models/memories/ConsolidatedMemory.js';

export interface MemoryProposalProvider {
  propose(evidence: MemoryEvidence, signal: AbortSignal): Promise<unknown>;
}

export class MemoryConsolidation {
  constructor(
    private readonly store: CognitiveMemoryStore,
    private readonly provider: MemoryProposalProvider,
    private readonly clock: () => number = Date.now,
    private readonly settings: {
      clockGrant?: (e: MemoryEvidence) => Promise<number | undefined>;
      onRequest?: (lag: number) => void;
      onCommit?: (userId: string) => Promise<void>;
      dailyLimit?: number;
      useStoredEmbeddings?: boolean;
      onProposal?: (proposed: number, accepted: number) => void;
      onFailure?: (e: unknown) => void;
      shadow?: boolean;
    } = {},
  ) {}

  async runCycle(signal: AbortSignal, limit = 4) {
    let processed = 0,
      failed = 0;
    for (let i = 0; i < Math.min(16, limit); i++) {
      signal.throwIfAborted();
      const evidence = await this.store.lease(
        this.clock(),
        this.settings.dailyLimit,
        this.settings.useStoredEmbeddings,
      );
      if (!evidence) break;
      try {
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(90000)]);
        this.settings.onRequest?.(Math.max(0, this.clock() - evidence.observedAt));
        const response = await this.provider.propose(evidence, deadline);
        deadline.throwIfAborted();
        const validated = validateClaims(evidence.text, response, evidence.sources);
        const items = await recoverClockPromise(
          evidence,
          includeExplicitPromise(evidence, validated),
          this.settings.clockGrant,
        );
        deadline.throwIfAborted();
        this.settings.onProposal?.(
          typeof response === 'object' && response && 'items' in response && Array.isArray(response.items)
            ? response.items.length
            : 0,
          items.length,
        );
        if (
          await this.store.finish(
            evidence,
            includeExplicitOutcomes(evidence, items),
            this.clock(),
            this.settings.shadow,
          )
        ) {
          processed++;
          if (!this.settings.shadow) await this.settings.onCommit?.(evidence.userId);
        }
      } catch (error) {
        this.settings.onFailure?.(error);
        await this.store.retry(evidence, this.clock());
        failed++;
        signal.throwIfAborted();
      }
    }
    return { processed, failed };
  }
}
