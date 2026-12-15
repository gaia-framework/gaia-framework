import { isDeepStrictEqual } from 'node:util';
import type { ToolExecutionContext } from '../../../../core/domain/models/tools/ToolExecutionContext.js';
import { evidenceCounts, evidenceReport } from '../../application/initiative/Report.js';
import { isLinked, automationPlan, describePlan } from '../../application/initiative/LinkedPlan.js';
import { AutomationRun } from './AutomationRun.js';
import type { ConfigService } from '@gaia-framework/config';
import type { Container } from 'inversify';
import type { Knex } from 'knex';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import {
  canDelegate,
  checklist,
  delegationInput,
  eligible,
  prepareChecklist,
  type Authority,
} from '../../application/initiative/ChecklistPolicy.js';
import type { Account, Item, Preview } from '../../application/Ports.js';
import { iso, modelBudget, type Candidate } from '../../domain/Insight.js';
import { awake, hash } from '../../application/Selection.js';
import { assertUpcoming } from '../../application/initiative/ReminderSchedule.js';
import { KnexInsightRepository } from '../persistence/KnexInsightRepository.js';
import { ChecklistRun } from './ChecklistRun.js';
import { KnexChecklistStore, stale, type Context, type Receipt } from './KnexChecklistStore.js';

function choices(owner: Account, candidate: Candidate, policy: Authority, context: Context): string[] {
  const actions = context.checklist ? ['revoke_checklist_refresh'] : ['allow_checklist_refresh'];
  const grant = context.checklist;
  const report = context.report;
  actions.push(report ? 'revoke_report_refresh' : 'allow_report_refresh');
  if (report?.prepared != null && report.plan === evidenceCounts(candidate, Number(report.prepared)))
    actions.unshift('review_report');
  if (grant?.prepared != null && grant.plan === prepareChecklist(candidate, Number(grant.prepared))) {
    actions.unshift('review_checklist');
  }
  if (canDelegate(owner, candidate, policy)) actions.push('delegate_checklist');
  return actions;
}

function describe(
  action: string,
  candidate: Candidate,
  policy: Authority,
  { checklist: grant, report }: Context,
): string {
  switch (action) {
    case 'allow_report_refresh':
      return 'Refresh a private evidence report for this exact insight. Count and date its current authorized records up to four times in 24 hours, at least six hours apart. No model, delivery, extra source reads or changes to those records. Revoke here. Changes to the evidence or settings end the grant.';
    case 'revoke_report_refresh':
      return 'Stop automatic comparison and remove this evidence report. The original records remain.';
    case 'review_report':
      return 'Review this private report. Permission ends at ' + iso(Number(report?.expires)) + '.';
    case 'allow_checklist_refresh':
      return (
        'Let GAIA prepare a private checklist for this exact insight for up to 24 hours, or until it changes or expires. ' +
        'Steps reflect its topic, confirmed deadline and available sources. ' +
        'At most four local checks, at least six hours apart. No model, tools, messages or additional source reads. ' +
        'Revoke on this insight. Changing settings also ends the permission.'
      );
    case 'revoke_checklist_refresh':
      return 'Stop automatic checklist preparation and remove this checklist. Your original sources will remain.';
    case 'review_checklist':
      return (
        'Open the private checklist for this insight. Permission ends at ' + iso(Number(grant?.expires)) + '.'
      );
    case 'delegate_checklist':
      return (
        'Start one Run for your account in a new Fresh chat. The chat and draft will remain in your history. ' +
        'The following data goes to ' +
        policy.model +
        ' for a private checklist. Provider charges may apply. ' +
        'One request, 600 output tokens, up to 60 seconds. No tools or additional agents.\n\n' +
        delegationInput(candidate)
      );
    default:
      throw stale();
  }
}

export class InitiativeService {
  private readonly store: KnexChecklistStore;
  private readonly repository: KnexInsightRepository;
  private readonly runs: ChecklistRun;
  private readonly automation: AutomationRun;

  constructor(
    private readonly container: Container,
    private readonly clock = Date.now,
  ) {
    const db = container.get<Knex>(CoreTypes.KnexClient);
    this.store = new KnexChecklistStore(db);
    this.repository = new KnexInsightRepository(db);
    this.runs = new ChecklistRun(container, this.repository, this.store, clock);
    this.automation = new AutomationRun(container, db, this.repository, clock);
  }

  private policy(owner: Account): Authority {
    const config = this.container.get<ConfigService>(CoreTypes.ConfigService);
    const prefix = 'proactiveIntelligence.';
    return {
      enabled:
        config.getOptionalBoolean(prefix + 'enabled') === true &&
        config.getOptionalBoolean(prefix + 'shadow') !== true &&
        !owner.settings.shadow &&
        config.getOptionalBoolean(prefix + 'actionsEnabled') === true,
      model:
        config.getOptionalBoolean(prefix + 'personalizationEnabled') === false
          ? ''
          : (config.getOptionalString(prefix + 'model') ?? ''),
      modelLimit: modelBudget(owner.settings, config.getOptionalNumber(prefix + 'dailyModelLimit') ?? 100),
    };
  }

  async actions(owner: Account, candidate: Candidate): Promise<string[]> {
    const policy = this.policy(owner);
    const now = this.clock();
    if (!eligible(owner, candidate, policy, now)) return [];
    const context = await this.store.lookup(owner, candidate, now);
    if (!context) return [];
    const result = choices(owner, candidate, policy, context);
    const linked = this.automation.offered(owner, candidate, policy);
    if (linked.length && (await this.automation.canStart(owner.userId, context.item.id, candidate)))
      result.push(...linked);
    return result;
  }

  private async current(owner: Account, candidate: Candidate, action: string) {
    const policy = this.policy(owner);
    const now = this.clock();
    if (!eligible(owner, candidate, policy, now)) throw stale();
    const context = await this.store.lookup(owner, candidate, now);
    if (!context) throw stale();
    const allowed = isLinked(action)
      ? this.automation.offered(owner, candidate, policy)
      : choices(owner, candidate, policy, context);
    if (!allowed.includes(action)) throw stale();
    return { policy, context };
  }

  async describe(owner: Account, candidate: Candidate, action: string, previewId: string): Promise<string> {
    const { context, policy } = await this.current(owner, candidate, action);
    await this.store.bind(owner, candidate, context, policy, action, previewId);
    if (isLinked(action)) {
      const intent = await this.repository.intent(owner.userId, previewId);
      if (!intent || intent.action !== action) throw stale();
      return describePlan(candidate, intent, policy);
    }
    return describe(action, candidate, policy, context);
  }

  async execute(owner: Account, candidate: Candidate, intent: Preview): Promise<Receipt> {
    assertUpcoming(intent.remindAt, this.clock());
    const { context, policy } = await this.current(owner, candidate, intent.action);
    await this.store.admit(owner, candidate, context, policy, intent, this.clock());

    if (isLinked(intent.action)) return this.delegate(owner, candidate, intent, policy);
    switch (intent.action) {
      case 'allow_report_refresh':
        return {
          status: 'granted',
          summary: 'The next eligible check will prepare the private report. Revoke access on this insight.',
        };
      case 'revoke_report_refresh':
        return { status: 'revoked', summary: 'Automatic report refresh stopped.' };
      case 'review_report':
        return { status: 'reviewed', summary: evidenceReport(candidate, Number(context.report?.prepared)) };
      case 'allow_checklist_refresh':
        return {
          status: 'granted',
          summary: 'The next eligible check will prepare a private checklist. You can revoke access here.',
        };
      case 'revoke_checklist_refresh':
        return { status: 'revoked', summary: 'Automatic checklist preparation stopped.' };
      case 'review_checklist':
        return { status: 'reviewed', summary: checklist(candidate, Number(context.checklist?.prepared)) };
      case 'delegate_checklist':
        return this.delegate(owner, candidate, intent, policy);
      default:
        throw stale();
    }
  }

  private async delegate(
    owner: Account,
    candidate: Candidate,
    intent: Preview,
    policy: Authority,
  ): Promise<Receipt> {
    const validate = async () => {
      assertUpcoming(intent.remindAt, this.clock());
      const latest = await this.repository.account(owner.userId);
      if (latest.revision !== owner.revision || this.clock() >= Number(intent.expires)) throw stale();
      const current = await this.current(latest, candidate, intent.action);
      if (
        current.policy.model !== policy.model ||
        current.policy.modelLimit !== policy.modelLimit ||
        current.context.item.revision !== intent.revision ||
        current.context.item.id !== intent.itemId
      )
        throw stale();
    };

    let receipt: Receipt;
    try {
      const driver = isLinked(intent.action) ? this.automation : this.runs;
      receipt = await driver.start(owner, candidate, intent, policy, validate);
    } catch {
      // An admission can outlive the HTTP call. Never repeat it after an ambiguous outcome.
      receipt = {
        status: 'uncertain',
        summary: 'GAIA could not verify the Run outcome. Check your chats before attempting another action.',
      };
    }
    await this.store.finish(intent, receipt);
    return receipt;
  }

  async automationAvailable(userId: string, conversationId: string) {
    return this.automation.available(userId, conversationId);
  }

  async prepared(owner: Account, candidate: Candidate, intent: Preview) {
    const { policy } = await this.current(owner, candidate, intent.action);
    return {
      intentId: intent.id,
      action: intent.action,
      parameters: automationPlan(candidate, intent, policy.model),
    };
  }

  async dispatch(
    owner: Account,
    candidate: Candidate,
    intent: Preview,
    input: unknown,
    ctx: ToolExecutionContext,
  ) {
    const { policy } = await this.current(owner, candidate, intent.action);
    if (!isDeepStrictEqual(input, await this.prepared(owner, candidate, intent))) throw stale();
    return this.automation.dispatch(owner, candidate, intent, policy, ctx);
  }

  async applyStanding(owner: Account, candidate: Candidate, item: Item, now: number): Promise<void> {
    const policy = this.policy(owner);
    if (owner.userId !== item.userId || item.digest !== hash(candidate) || !awake(item, now)) return;
    if (item.projectId !== candidate.projectId || item.assistantId !== candidate.assistantId) return;
    if (!eligible(owner, candidate, policy, now)) return;
    await this.store.prepare(owner, candidate, item, policy, now);
    if (this.automation.offered(owner, candidate, policy).length) {
      await this.automation.canStart(owner.userId, item.id, candidate);
    }
  }

  async activity(owner: Account, item: Item) {
    return this.store.activity(owner, item, (runId, chatId) => this.runs.status(owner.userId, runId, chatId));
  }
}
