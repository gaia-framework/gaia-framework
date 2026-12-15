import { randomUUID } from 'node:crypto';
import { canInterrupt } from '../../domain/CategoryPolicy.js';
import { holdForBriefing } from '../../domain/Interruption.js';
import { forecast, routineAllowance } from '../../domain/reliability/Forecast.js';
import { personal, type InsightSettings } from '../../domain/Insight.js';
import { localTime } from '../../domain/Timing.js';
import { interruptionHold } from '../Availability.js';
import type { Account, Repository, Sources } from '../Ports.js';
import { available, dispatchPlan, reasonToHold } from '../reliability/Alerts.js';
import { digest, prioritize, type Match } from '../Selection.js';
import { currentGoals } from '../../domain/continuity/Continuity.js';
import { investigating } from './GoalProgress.js';
import { resolveSituations } from './Situations.js';

type Call = { conversationId: string; sessionId: string };
type Reply = Call & { offerId: string; answer: 'accept' | 'decline' };
export type VoiceRequest = (Call & { briefing?: boolean }) | Reply;
const none = { announcement: null };
const announcement = 'I have a short briefing for you. Would you like to hear it?';
// The 64-character intent stores two hashes. Declines can check the call
// without rereading private sources. Acceptance also checks the ranked evidence.
function callPrefix(call: Call) {
  return 'voice:' + digest([call.sessionId, call.conversationId]).slice(0, 28) + ':';
}
function seal(call: Call, entries: Match[]) {
  const evidence = entries.map(({ row, candidate }) => [
    row.id,
    row.digest,
    row.revision,
    candidate.planningNote,
  ]);
  return callPrefix(call) + digest(evidence).slice(0, 29);
}
function phrase(text: string) {
  return text
    .replace(/https?:\/\/\S+/gi, 'link in Insights')
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function shorten(text: string, max: number) {
  if (text.length <= max) return text;
  const end = text.lastIndexOf(' ', max - 2);
  return text.slice(0, end > 0 ? end : max - 2).trimEnd() + '…';
}

function compose(a: Account, entries: Match[]) {
  const detailed = a.continuity?.briefingLength === 'detailed';
  const links = resolveSituations(entries, currentGoals(a.continuity, personal), investigating(a));
  const spoken: string[] = [];
  let previous: string | undefined;
  for (const entry of entries) {
    const c = entry.candidate,
      goal = links.get(entry);
    const heading = goal && previous !== goal.id ? 'For ' + phrase(goal.title) + '. ' : '';
    previous = goal?.id;
    const qualifier = c.classification === 'verified' ? '' : 'For review. ';
    const summary = phrase(
      ['commitment', 'follow_up'].includes(c.kind) ? c.summary : c.title + '. ' + c.summary,
    );
    const explanation = detailed ? ' ' + phrase(c.investigation || c.planningNote || c.why) : '';
    const text = heading + qualifier + summary + explanation;
    const max = detailed ? 215 : 160;
    spoken.push(shorten(text, max));
  }
  const intro = entries.length === 1 ? 'One update. ' : entries.length + ' updates. ';
  return intro + spoken.join(' ') + ' You can ask me to review the evidence.';
}

export class SpokenBriefing {
  constructor(
    private readonly db: Repository,
    private readonly sources: Sources,
    private readonly config: InsightSettings,
    private readonly clock: () => number,
    private readonly current: (a: Account, s: typeof personal, now: number) => Promise<Match[]>,
  ) {}

  private async authorized(a: Account, call: Call) {
    return (
      (await this.sources.voiceAllowed(a.userId, call.conversationId, call.sessionId)) &&
      (await this.db.account(a.userId)).revision === a.revision
    );
  }

  async handle(a: Account, call: VoiceRequest) {
    if (!this.db.acceptBriefing || !a.continuity?.spokenBriefings || !(await this.authorized(a, call)))
      return none;
    if ('offerId' in call && call.answer === 'decline') return this.decline(a, call);
    const all = await this.current(a, personal, this.clock());
    const hold = await interruptionHold(this.sources, a, this.clock(), call.sessionId);
    const now = this.clock();
    const live = prioritize(all, a, now, this.config.personalizationEnabled);
    const p = a.settings;
    const projection = forecast(
      this.config,
      p,
      live,
      all.map((m) => m.candidate),
      now,
      a.continuity.smartCatchUp,
    );
    const selected = live
      .filter((m) => {
        const start = projection.starts.get(m.row.id);
        return (
          canInterrupt(this.config, m.candidate.kind) &&
          available(a, m, now, false, start) &&
          !holdForBriefing(this.config, p, a.continuity, m, false, start) &&
          !reasonToHold(a, m, now, hold) &&
          m.row.expires > now &&
          Date.parse(m.candidate.expiresAt) > now
        );
      })
      .slice(0, a.continuity.briefingLength === 'detailed' ? 5 : 3);
    if (!selected.length || !(await this.authorized(a, call))) return none;
    if ('offerId' in call) return this.accept(a, call, selected);
    const primary = selected[0];
    const limit = Math.min(p.dailyLimit, this.config.dailyNotificationLimit);
    const plan = dispatchPlan(a, primary, now, limit);
    const ordinary = plan.routineLimit !== undefined;
    if (ordinary)
      Object.assign(plan, routineAllowance(limit, projection.capacity, now, p.reliability?.reserve));
    const bucket = 'alert:' + localTime(now, p.timeZone).date + (ordinary ? '' : ':priority');
    if (
      !(await this.db.reserve(
        a.userId,
        a.revision,
        'voice:' + digest([primary.row.id, primary.row.revision]),
        bucket,
        plan.limit,
        now,
        plan.gap,
        plan.routineLimit,
      ))
    )
      return none;
    const offerId = randomUUID();
    await this.db.preview({
      id: offerId,
      userId: a.userId,
      epoch: a.revision,
      itemId: primary.row.id,
      action: seal(call, selected),
      revision: primary.row.revision,
      used: false,
      expires: now + 60000,
    });
    return { announcement, offerId, count: selected.length };
  }
  private async decline(a: Account, call: Reply) {
    const intent = await this.db.intent(a.userId, call.offerId);
    if (intent?.action.startsWith(callPrefix(call)) && intent.epoch === a.revision)
      await this.db.consume(intent, this.clock());
    return none;
  }
  private async accept(a: Account, call: Reply, entries: Match[]) {
    const intent = await this.db.intent(a.userId, call.offerId);
    if (
      !intent ||
      intent.epoch !== a.revision ||
      intent.action !== seal(call, entries) ||
      intent.itemId !== entries[0].row.id ||
      intent.used
    )
      return none;
    if (!(await this.authorized(a, call))) return none;
    const now = this.clock();
    if (
      Number(intent.expires) <= now ||
      entries.some((m) => m.row.expires <= now || Date.parse(m.candidate.expiresAt) <= now)
    )
      return none;
    const batch = entries.map(({ row, candidate }) => ({ row, urgent: candidate.urgent }));
    if (!(await this.db.acceptBriefing?.(intent, batch, now))) return none;
    return { announcement: null, briefing: compose(a, entries) };
  }
}
