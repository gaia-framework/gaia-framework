import { injectable } from "inversify";
import { RunEventSequenceGenerator } from "../../../domain/services/runs/RunEventSequenceGenerator.js";

@injectable()
export class InMemoryRunEventSequenceGenerator
  implements RunEventSequenceGenerator
{
  private readonly sequences = new Map<string, number>();

  async initialize(runId: string, initialSequence = 0): Promise<void> {
    this.sequences.set(runId, Math.max(this.sequences.get(runId) ?? 0, initialSequence));
  }

  async next(runId: string): Promise<number> {
    const current = this.sequences.get(runId) ?? 0;
    const nextValue = current + 1;
    this.sequences.set(runId, nextValue);
    return nextValue;
  }

  async clear(runId: string): Promise<void> {
    this.sequences.delete(runId);
  }
}