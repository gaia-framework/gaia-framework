import { RunRecoveryRequiredError } from '../../../domain/errors/RunRecoveryRequiredError.js';
import type { RunApprovalCheckpoint, RunApprovalProvider } from '../../../domain/models/runs/RunApproval.js';
import type { RunSteeringRequest, RunSteeringSource } from '../../../domain/services/runs/RunSteering.js';

/** Read at a completed tool-batch boundary. Only a fenced context save may advance the cursor. */
export class RunSteeringInput {
  constructor(
    private readonly registry: RunSteeringSource,
    private readonly scope: Omit<RunSteeringRequest, 'after' | 'acknowledgeOnly'>,
    private readonly signal: AbortSignal,
  ) {}

  async read<T>(
    provider: RunApprovalProvider,
    after: number,
    checkpoint: RunApprovalCheckpoint | null,
    encode?: (text: string) => T,
  ) {
    const source = this.registry.current;
    if (!source) return;

    // A direction cannot decide an approval or split a provider's tool call/result exchange.
    if (checkpoint?.status === 'waiting' || checkpoint?.toolCalls?.some(call =>
      call.executionStatus === 'pending' || call.executionStatus === 'executing')) return;

    this.signal.throwIfAborted();
    const messages = await source({ ...this.scope, after });
    this.signal.throwIfAborted();
    if (source !== this.registry.current) return;
    if (!Array.isArray(messages)) throw new RunRecoveryRequiredError();
    if (!messages.length) return;

    let sequence = after;
    for (const entry of messages) {
      if (!Number.isSafeInteger(entry?.sequence) || entry.sequence !== sequence + 1 ||
          typeof entry.text !== 'string' || !entry.text.trim() || entry.text.length > 4000) {
        throw new RunRecoveryRequiredError();
      }
      sequence = entry.sequence;
    }

    // A single user turn keeps the complete batch in the recent suffix during compaction.
    // Some providers interpret a bare follow-up after a tool result as a
    // separate task. Keep the framing at user priority, after wire validation.
    // Two consecutive updates can refer to one another. Preserve their
    // boundaries even on providers that require alternating roles.
    const text = messages.length === 1
      ? 'User update to the current task. Follow this latest direction where it differs from my earlier request.\n\n'
        + messages[0].text
      : 'My updates to the current task, in order. Apply them together. If they conflict, use the latest direction.\n\n'
        + messages.map(item => `User update ${item.sequence}\n${item.text}`).join('\n\n');
    const message = encode ? encode(text) : this.registry.userMessage(provider, text) as T;

    return {
      sequence,
      message,
      acknowledge: async () => {
        // The receipt is idempotent. Retry it once without repeating preparation,
        // model requests or tools. The next read also carries the saved cursor.
        for (let attempt = 0; attempt < 2; attempt++) {
          this.signal.throwIfAborted();
          if (source !== this.registry.current) break;

          try {
            await source({ ...this.scope, after: sequence, acknowledgeOnly: true });
            break;
          } catch {
            // The owner can still reconcile from a successfully completed run.
          }
        }
        this.signal.throwIfAborted();
      },
    };
  }
}
