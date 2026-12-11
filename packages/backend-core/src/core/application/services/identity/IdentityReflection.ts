import {
  supportedProposals,
  type ReflectionProposal,
} from '../../../domain/models/identity/AdaptiveIdentity.js';

export interface TendencyCandidate {
  id: string;
  revision: number;
  kind: string;
  content: string;
  evidence: string;
  occasion?: string;
  sameDestination?: boolean;
  independentConversation?: boolean;
}

export interface ReflectionTask {
  comparisonCandidates?: readonly TendencyCandidate[];
  reserveComparison?: (candidates: readonly Pick<TendencyCandidate, 'id' | 'revision'>[]) => Promise<boolean>;
  messageId: string;
  userId: string;
  lease: string;
  source: string;
  assistantReply?: string;
  actions?: readonly { functionName: string; status: string }[];
}

export interface ReflectionQueue {
  claim(now: number, dailyLimit: number): Promise<ReflectionTask | undefined>;
  finish(task: ReflectionTask, items: ReflectionProposal[], now: number): Promise<number>;
  retry(task: ReflectionTask, now: number): Promise<void>;
}

export class IdentityReflection {
  constructor(
    private readonly queue: ReflectionQueue,
    private readonly propose: (task: ReflectionTask, signal: AbortSignal) => Promise<ReflectionProposal[]>,
    private readonly clock: () => number = Date.now,
    private readonly observed?: (counts: {
      proposed: number;
      unsupported: number;
      accepted: number;
      shadow: boolean;
    }) => void,
  ) {}

  async cycle(signal: AbortSignal, limit: number, shadow: boolean) {
    signal.throwIfAborted();
    const task = await this.queue.claim(this.clock(), limit);
    if (!task) return 'idle';
    try {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
      const proposals = await this.propose(task, deadline);
      deadline.throwIfAborted();
      const accepted = await this.queue.finish(task, shadow ? [] : proposals, this.clock());
      this.observed?.({
        proposed: proposals.length,
        accepted,
        shadow,
        unsupported: proposals.filter((item) => supportedProposals([item], task.source).length === 0).length,
      });
      return 'processed';
    } catch (error) {
      await this.queue.retry(task, this.clock());
      throw error;
    }
  }
}
