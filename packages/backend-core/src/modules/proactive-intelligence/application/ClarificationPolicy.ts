import type { DateClarification, DateContext } from '../../../shared/application/chat/DateClarification.js';
import { chatQuestion, mayClarify, voiceQuestion } from '../domain/DateClarification.js';
import { visible } from '../domain/CategoryPolicy.js';
import { undatedClock } from '../domain/MemoryRules.js';
import type { InsightSettings, Scope } from '../domain/Insight.js';
import type { Account } from './Ports.js';

export class ClarificationPolicy implements DateClarification {
  constructor(
    private readonly config: InsightSettings,
    private readonly read: (userId: string) => Promise<Account>,
    private readonly resolve: (input: DateContext) => Promise<Scope | undefined>,
  ) {}

  async instruction(input: DateContext) {
    if ((await this.eligibleSince(input)) === undefined) return;
    return input.mode === 'voice' ? voiceQuestion : chatQuestion;
  }

  async eligibleSince(input: DateContext) {
    const c = this.config;
    if (!c.enabled || c.shadow || !c.memoryEnabled || !visible(c, 'commitment')) return;
    if (input.mode === 'chat' && !undatedClock(input.text)) return;
    const { settings, revision } = await this.read(input.userId);
    if (!settings.clarifyDates || settings.paused || settings.shadow) return;
    const scope = await this.resolve(input);
    if (!scope || !mayClarify(settings, scope)) return;
    const current = await this.read(input.userId);
    if (current.revision !== revision || !mayClarify(current.settings, scope)) return;
    if (input.mode === 'chat') {
      const grants = current.grantedAt;
      const start = Math.max(
        current.since,
        grants?.clarifyDates ?? Infinity,
        grants?.learned ?? 0,
        grants?.['project:' + scope.projectId] ?? 0,
        grants?.['assistant:' + scope.assistantId] ?? 0,
      );
      return input.requestedAt >= start ? start : undefined;
    }
    return current.since;
  }
}
