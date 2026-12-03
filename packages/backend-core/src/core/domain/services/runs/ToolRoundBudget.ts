import { createAIExecutionFailure } from '../../errors/AIExecutionFailure.js';
import type { ToolExecutionContext } from '../../models/tools/ToolExecutionContext.js';

export function getToolRoundBudget(
  maximum: number | null,
  context?: ToolExecutionContext,
  completedRounds = 0,
): ToolRoundBudget {
  if (context?.executionSession) {
    return context.executionSession.toolRoundBudget;
  }

  const override = context?.execution?.maxToolCallRounds;

  return new ToolRoundBudget(override === undefined ? maximum : override, completedRounds);
}

/** One round requests tools or approves a corrective model continuation using the same budget. */
export class ToolRoundBudget {
  private rounds: number;

  constructor(
    private readonly maximum: number | null,
    completedRounds = 0,
  ) {
    if (maximum !== null && (!Number.isSafeInteger(maximum) || maximum < 1)) {
      throw new Error('The tool-round limit must be a positive safe integer or null');
    }

    if (!Number.isSafeInteger(completedRounds) || completedRounds < 0) {
      throw new Error('Consumed tool rounds must be a nonnegative safe integer');
    }

    this.rounds = completedRounds;
  }

  get consumed(): number {
    return this.rounds;
  }

  get remaining(): number {
    return this.maximum === null ? Number.POSITIVE_INFINITY : Math.max(0, this.maximum - this.rounds);
  }

  /** Consume for tools or an approved correction, leaving an ordinary final answer possible. */
  consume(): void {
    if (this.maximum !== null && this.rounds >= this.maximum) {
      throw createAIExecutionFailure('tool_round_limit_exceeded');
    }

    this.rounds += 1;
  }
}
