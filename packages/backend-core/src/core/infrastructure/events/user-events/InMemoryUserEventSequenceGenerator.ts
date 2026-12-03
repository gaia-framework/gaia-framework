import { injectable } from "inversify";
import { UserEventSequenceGenerator } from "../../../domain/services/user-events/UserEventSequenceGenerator.js";

@injectable()
export class InMemoryUserEventSequenceGenerator
  implements UserEventSequenceGenerator
{
  private readonly sequences = new Map<string, number>();

  async next(userId: string): Promise<number> {
    const current = this.sequences.get(userId) ?? 0;
    const nextValue = current + 1;
    this.sequences.set(userId, nextValue);
    return nextValue;
  }
}