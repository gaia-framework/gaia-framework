import type { ContinuityService as ActivityContinuity } from '../../delegation/application/continuity/ContinuityService.js';
import { MailBriefings } from './mail/MailBriefings.js';
import { MailFollowUps } from './mail/MailFollowUps.js';
import { investigating } from './continuity/GoalProgress.js';
import { SpokenBriefing, type VoiceRequest } from './continuity/SpokenBriefing.js';
import { interruptionHold } from './Availability.js';
import { defaultPolicy, restrictPolicy } from '../domain/reliability/Policy.js';
import { available, describe, dispatchPlan, validateResponse, reasonToHold } from './reliability/Alerts.js';
import type { Reaction } from './reliability/Contract.js';
import { ContinuityService } from './continuity/ContinuityService.js';
import { reducesAccess, unavailableGrant } from '../domain/Consent.js';
import { visible as categoryVisible, deliveryOpen, voiceOpen } from '../domain/CategoryPolicy.js';
import { InsightOperations } from './Operations.js';
import { InsightReview } from './Review.js';
import { allowsSpeech } from '../domain/Interruption.js';
import type { ToolExecutionContext } from '../../../core/domain/models/tools/ToolExecutionContext.js';
import { isLinked } from './initiative/LinkedPlan.js';
import { assertUpcoming, reminderSchedule, type ActionRequest } from './initiative/ReminderSchedule.js';
import { randomUUID } from 'node:crypto';
import { AppError } from '../../../shared/types/errorTypes.js';
import {
  iso,
  day,
  personal,
  sameDestination,
  modelBudget,
  type Preferences,
  type Feedback,
  type InsightSettings,
  type Scope,
} from '../domain/Insight.js';
import { projectAllowed } from '../domain/reliability/Policy.js';
import {
  forecast,
  includeCapacity,
  emptyCapacity,
  routineAllowance,
} from '../domain/reliability/Forecast.js';
import { quiet, isBriefingSlot, localTime } from '../domain/Timing.js';
import {
  collect,
  destination,
  match,
  present,
  respond,
  prioritize,
  awake,
  effectiveItem,
  type Match,
} from './Selection.js';
import type { Repository, Sources, Account, SourceDiagnostic } from './Ports.js';
import type { Page } from './Inputs.js';

const missing = () => new AppError(404, 'Insight unavailable');
const stale = () => new AppError(409, 'This changed. Refresh and try again.');
export class InsightService {
  private investigationsAllowed(account: Account) {
    return (
      this.config.enabled &&
      !this.config.shadow &&
      investigating(account) &&
      account.settings.categories.includes('dependency')
    );
  }

  async delegationRepositories(owner: string, scope: { projectId?: string; assistantId?: string }) {
    const account = await this.db.account(owner);
    const destination = { projectId: scope.projectId ?? null, assistantId: scope.assistantId ?? null };
    if (!this.investigationsAllowed(account) || !(await this.sources.valid(owner, destination))) return [];
    const sources = account.settings.sources;
    if (scope.projectId && !sources.includes('project:' + scope.projectId)) return [];
    if (scope.assistantId && !sources.includes('assistant:' + scope.assistantId)) return [];
    return sources.filter((id) => id.startsWith('github:'));
  }

  private selectedCalendars(account: Account) {
    const s = account.settings;
    if (
      !this.config.enabled ||
      this.config.shadow ||
      !s.enabled ||
      s.paused ||
      s.shadow ||
      !s.categories.includes('meeting')
    )
      return [];
    return s.sources.filter((id) => id.startsWith('calendar:'));
  }

  async delegationCalendars(owner: string) {
    return this.selectedCalendars(await this.db.account(owner));
  }

  async delegationAppointments(owner: string) {
    const account = await this.db.account(owner);
    if (!this.selectedCalendars(account).length || !this.sources.appointments)
      return { items: [], incomplete: false };
    const result = await this.sources.appointments(account, this.clock());
    const allowed = await this.delegationCalendars(owner);
    return {
      items: result.items.filter((row) => allowed.includes(row.source)),
      incomplete: result.incomplete,
    };
  }

  // Assignment updates share the normal interruption budget. They never
  // spend a protected priority slot or bypass quiet hours for an urgent item.
  async reserveActivityAlert(
    userId: string,
    scope: Scope,
    notice: string,
    current: () => Promise<boolean>,
    call?: VoiceRequest,
  ) {
    const a = await this.db.account(userId);
    const p = a.settings;
    const config = this.config;
    if (
      !config.enabled ||
      config.shadow ||
      !deliveryOpen(config) ||
      (!call && config.notificationsEnabled === false) ||
      !p.enabled ||
      p.shadow ||
      p.paused ||
      !projectAllowed(p, scope) ||
      !p.dailyLimit
    )
      return false;
    const open = async (now: number) =>
      !quiet(p, now) &&
      (p.level !== 'minimal' || isBriefingSlot(p, now)) &&
      (call
        ? this.canBrief(a) && (await this.sources.voiceAllowed(userId, call.conversationId, call.sessionId))
        : (await this.sources.channels(userId)).push && (await this.sources.hasPushEndpoint?.(userId))) &&
      !(await interruptionHold(this.sources, a, now, call?.sessionId));
    if (!(await open(this.clock()))) return false;
    const capacity = emptyCapacity();
    if (p.reliability?.predictiveAlerts) {
      for (const destination of await this.sources.destinations(a)) {
        if (!projectAllowed(p, destination)) continue;
        const now = this.clock();
        const active = await this.current(a, destination, now);
        const entries = prioritize(active, a, now, config.personalizationEnabled);
        includeCapacity(
          capacity,
          forecast(
            config,
            p,
            entries,
            active.map((m) => m.candidate),
            now,
            a.continuity?.smartCatchUp,
          ).capacity,
        );
      }
    }
    const now = this.clock();
    const { limit, routineLimit } = routineAllowance(
      Math.min(config.dailyNotificationLimit, p.dailyLimit),
      capacity,
      now,
      p.reliability?.reserve,
    );
    if (!limit || !routineLimit || !(await open(now)) || !(await current())) return false;
    return this.db.reserve(
      userId,
      a.revision,
      'assignment:' + notice,
      'alert:' + localTime(now, p.timeZone).date,
      limit,
      now,
      3600000,
      routineLimit,
    );
  }

  async delegationGoals(owner: string) {
    const account = await this.db.account(owner);
    return account.continuity?.goals ?? [];
  }

  async validScope(owner: string, scope: Scope) {
    return this.sources.valid(owner, scope);
  }

  async checkDelegation(owner: string, goal: import('../domain/continuity/Continuity.js').Goal) {
    const account = await this.db.account(owner);
    if (!this.investigationsAllowed(account) || !this.sources.checkSteps)
      return new Map<string, { done: boolean; detail: string }>();
    return this.sources.checkSteps(account, goal, [goal]);
  }

  get continuity() {
    return new ContinuityService(this.db, this.sources, this.config, this.clock);
  }
  get review() {
    return new InsightReview(
      this.db,
      this.sources,
      this.config,
      this.clock,
      this.current.bind(this),
      this.display.bind(this),
    );
  }
  get mailBriefings() {
    return new MailBriefings(this.db, this.sources, this.config, this.clock);
  }

  get mailFollowUps() {
    return new MailFollowUps(this.db, this.sources, this.config, this.clock);
  }

  get operations() {
    return new InsightOperations(this.db, this.sources, this.config, this.clock);
  }
  constructor(
    private readonly db: Repository,
    private readonly sources: Sources,
    readonly config: InsightSettings,
    private readonly clock = Date.now,
    private readonly activity?: () => Pick<ActivityContinuity, 'spoken'>,
  ) {}
  async status(userId: string) {
    const now = this.clock();
    const { heartbeat, due, failed } = await this.db.health(userId);
    const c = this.config;
    const { settings } = await this.db.account(userId);
    const delivery = c.enabled && !c.shadow && deliveryOpen(c);
    return {
      available: c.enabled,
      reviewEnabled: true,
      continuityEnabled: true,
      reliabilityEnabled: true,
      automaticRemindersEnabled:
        c.actionsEnabled && c.automaticRemindersEnabled !== false && c.memoryEnabled !== false,
      shadow: c.shadow || !!settings.shadow,
      serverShadow: c.shadow,
      notificationCeiling: Math.min(c.dailyNotificationLimit, 100),
      timedReminders: true,
      running:
        c.enabled && !failed && !!heartbeat && now - heartbeat < Math.max(120000, c.reconcileIntervalMs * 3),
      oldestDueSeconds: due === null ? null : Math.max(0, Math.floor((now - due) / 1000)),
      modelEnabled: c.personalizationEnabled !== false && !!c.model && c.dailyModelLimit > 0,
      modelRequestCeiling: c.dailyModelLimit,
      actionsEnabled: c.actionsEnabled,
      notificationsEnabled: delivery && c.notificationsEnabled !== false,
      voiceEnabled: voiceOpen(c),
      serverTime: iso(now),
    };
  }
  async catalog(userId: string, destinationsOnly = false) {
    const { settings } = await this.db.account(userId);
    const sources = this.config.enabled
      ? await this.sources.catalog(userId, !destinationsOnly && settings.enabled && !settings.paused)
      : [];
    if (destinationsOnly) {
      return {
        sources: sources.filter(
          (s) => ['project', 'assistant'].includes(s.kind) && settings.sources.includes(s.id),
        ),
      };
    }
    const visible = new Set(sources.map((s) => s.id));
    const missing = settings.sources
      .map((id, position) => unavailableGrant(id, position))
      .filter((s) => !visible.has(s.id));
    return { sources: [...sources, ...missing] };
  }
  async settings(userId: string) {
    const a = await this.db.account(userId);
    const effective = {
      ...a.settings,
      dailyLimit: Math.min(a.settings.dailyLimit, this.config.dailyNotificationLimit),
      dailyModelLimit: modelBudget(a.settings, this.config.dailyModelLimit),
      ...(await this.sources.channels(userId)),
    };
    this.applyDeploymentPolicy(effective);
    effective.reliability = restrictPolicy(effective.reliability ?? defaultPolicy(), effective);
    return effective;
  }
  async save(userId: string, changes: Partial<Preferences> & { revision: number }) {
    const a = await this.db.account(userId);
    if (changes.revision !== a.revision) throw stale();
    const current = { ...a.settings, ...(await this.sources.channels(userId)) };
    const settings = { ...current, ...changes, revision: a.revision + 1 };
    if (!this.config.enabled && !reducesAccess(current, settings)) throw missing();
    this.validateChannels(current, settings);
    this.applyDeploymentPolicy(settings);
    if (changes.dailyLimit !== undefined)
      settings.dailyLimit = Math.min(settings.dailyLimit, this.config.dailyNotificationLimit);
    if (changes.focusUntil && changes.focusUntil !== current.focusUntil) {
      const value = Date.parse(changes.focusUntil);
      if (!(value > this.clock() && value <= this.clock() + day * 31))
        throw new AppError(400, 'Choose a focus period of up to 31 days.');
      settings.focusUntil = iso(value);
    }
    if (changes.dailyModelLimit !== undefined) {
      settings.dailyModelLimit = modelBudget(settings, this.config.dailyModelLimit);
    }
    if (changes.sources && settings.enabled) await this.checkSources(a, settings);
    this.normalizeConsent(settings);
    this.normalizeReliability(settings, current);
    const channels = settings.enabled
      ? { toast: changes.toast, push: changes.push }
      : { toast: false, push: false };
    if (!(await this.db.save(a, settings, this.clock(), channels))) throw stale();
    await this.db.changed?.(userId, 'preferences');
    return this.settings(userId);
  }

  private normalizeReliability(p: Preferences, previous: Preferences) {
    const r = p.reliability;
    if (!r) return;
    if (!p.enabled) {
      p.reliability = defaultPolicy();
      return;
    }
    const allowed = restrictPolicy(
      {
        ...r,
        learnBehavior: r.learnBehavior ?? previous.reliability?.learnBehavior,
        predictiveAlerts: r.predictiveAlerts ?? previous.reliability?.predictiveAlerts,
      },
      p,
    );
    if (r.learnBehavior && !previous.reliability?.learnBehavior && !allowed.learnBehavior)
      throw new AppError(400, 'Enable personalization before learning from actions.');
    if (r.predictiveAlerts && !previous.reliability?.predictiveAlerts && !allowed.predictiveAlerts)
      throw new AppError(400, 'Enable deadline planning before using predictive alerts.');
    if (
      r.autoReminders &&
      !previous.reliability?.autoReminders &&
      (!this.config.actionsEnabled ||
        this.config.memoryEnabled === false ||
        this.config.automaticRemindersEnabled === false ||
        !allowed.autoReminders ||
        p.shadow ||
        p.paused ||
        this.config.shadow)
    )
      throw new AppError(
        400,
        'Enable actions, activity and learned commitments before authorizing reminders.',
      );
    if (
      r.discoverDependencies &&
      !previous.reliability?.discoverDependencies &&
      !allowed.discoverDependencies
    )
      throw new AppError(400, 'Select GitHub repositories, dependencies and investigation permission.');
    if (r.learnOutcomes && !previous.reliability?.learnOutcomes && !allowed.learnOutcomes)
      throw new AppError(400, 'Personalization is required for learning.');
    p.reliability = allowed;
  }
  private applyDeploymentPolicy(settings: Preferences) {
    if (this.config.personalizationEnabled === false) {
      settings.personalize = false;
      settings.reflectOnFeedback = false;
      settings.model = false;
    }
    if (this.config.deliveryEnabled === false) {
      settings.voice = false;
      settings.briefingTime = null;
    }
  }

  private async checkSources(a: Account, settings: Preferences) {
    const granted = new Set(a.settings.sources);
    const added = settings.sources.filter((id) => !granted.has(id));
    if (added.length) {
      const ids = new Set((await this.catalog(a.userId)).sources.map((s) => s.id));
      if (added.some((id) => !ids.has(id))) throw new AppError(400, 'Review source access before saving.');
    }
    settings.sources = [...new Set(settings.sources)];
  }

  private validateChannels(current: Preferences, next: Preferences) {
    if (!next.enabled) return;
    const voice = next.voice && !current.voice;
    const channels = ['push', 'toast'] as const;
    const notification = channels.some((key) => next[key] && !current[key]);
    const disabled = !deliveryOpen(this.config);
    if (
      (voice && !voiceOpen(this.config)) ||
      (notification && (disabled || this.config.notificationsEnabled === false))
    )
      throw new AppError(400, 'This delivery channel is paused by the server.');
  }

  private normalizeConsent(settings: Preferences) {
    if (!settings.enabled || !settings.sources.includes('identity') || !settings.personalize)
      settings.reflectOnFeedback = false;
    if (
      !settings.enabled ||
      !settings.sources.includes('learned') ||
      !settings.categories.includes('commitment')
    )
      settings.clarifyDates = false;
    if (!settings.enabled || !settings.sources.includes('recall') || !settings.investigate)
      settings.semantic = false;
    if (!settings.enabled) {
      settings.focusUntil = null;
      settings.respectAvailability = false;
      settings.shadow = false;
      settings.sources = [];
      settings.toast = false;
      settings.push = false;
      settings.briefingTime = null;
      settings.voice = false;
      settings.investigate = false;
      settings.model = false;
      settings.personalize = false;
    }
  }

  async refresh(userId: string, target: Partial<Scope>) {
    const a = await this.db.account(userId);
    if (!this.config.enabled || a.settings.paused || !a.settings.enabled) return { queued: 0 };
    if (!(await this.sources.valid(userId, destination(target)))) throw missing();
    const now = this.clock();
    if (
      !(await this.db.reserve(
        userId,
        a.revision,
        'refresh:' + Math.floor(now / 30000),
        'refresh:' + Math.floor(now / day),
        144,
        now,
        30000,
      ))
    )
      return { queued: 0 };
    await this.db.request(userId, now);
    return { queued: 1 };
  }
  async current(a: Account, s: Scope, now: number, report?: (event: SourceDiagnostic) => void) {
    if (
      this.config.shadow ||
      a.settings.shadow ||
      !this.config.enabled ||
      a.settings.paused ||
      !a.settings.enabled
    )
      return [];
    const candidates = await collect(this.sources, a, s, now, this.config, report, undefined, {
      db: this.db,
    });
    if (!candidates.length) return [];
    const live = candidates.filter((c) => categoryVisible(this.config, c.kind));
    const result = match(await this.db.items(a.userId, s), live, now);
    if ((await this.db.account(a.userId)).revision !== a.revision) return [];
    return result;
  }
  private async display(a: Account, item: Match, now: number) {
    const visible = { ...present(item.row, item.candidate, now), ...describe(a, item, now) };
    const initiative = this.sources.initiative;
    if (item.candidate.historical || !this.config.actionsEnabled || !initiative || !awake(item.row, now))
      return visible;
    const extras = await initiative.actions(a, item.candidate);
    return {
      ...visible,
      actions: [...visible.actions, ...extras],
      activity: await initiative.activity(a, item.row),
    };
  }
  private pageStart(selected: Match[], after?: string) {
    if (!after) return 0;
    const start = selected.findIndex((x) => x.row.id === after) + 1;
    if (!start) throw stale();
    return start;
  }

  async briefingItems(userId: string, scope: { projectId?: string; assistantId?: string }) {
    const account = await this.db.account(userId);
    const now = this.clock();
    let partial = false;
    const matches = await this.current(account, destination(scope), now, (event) => {
      if (event.status !== 'ok') partial = true;
    });
    if (partial || (await this.db.account(userId)).revision !== account.revision) throw stale();
    return prioritize(matches, account, now, this.config.personalizationEnabled)
      .filter((m) => !m.candidate.historical)
      .map(({ row, candidate: c }) => ({
        id: row.id,
        updatedAt: iso(row.updatedAt),
        title: c.title,
        summary: c.summary,
        why: c.why,
        urgent: c.urgent,
      }));
  }

  async list(userId: string, page: Page, brief = false) {
    const a = await this.db.account(userId),
      now = this.clock();
    const matches = await this.current(a, destination(page), now);
    const rows = brief ? matches.filter((x) => !x.candidate.historical) : matches;
    const selected =
      page.history === 'true' && !brief
        ? rows.filter((x) => !awake(x.row, now))
        : prioritize(rows, a, now, this.config.personalizationEnabled);
    const start = this.pageStart(selected, page.after);
    const items = await Promise.all(
      selected.slice(start, start + (brief ? 5 : (page.limit ?? 30))).map((x) => this.display(a, x, now)),
    );
    if ((await this.db.account(userId)).revision !== a.revision) throw stale();
    return {
      items,
      nextCursor: !brief && selected.length > start + items.length ? (items.at(-1)?.id ?? null) : null,
    };
  }
  private async find(userId: string, id: string, revision?: number) {
    const record = await this.db.item(userId, id);
    if (!record) throw missing();
    const account = await this.db.account(userId);
    const found = (await this.current(account, destination(record), this.clock())).find(
      (x) => x.row.id === id,
    );
    if (!found) throw missing();
    if (revision !== undefined && revision !== found.row.revision) throw stale();
    return { ...found, account };
  }
  async automationAvailable(userId: string, conversationId: string) {
    return (await this.sources.initiative?.automationAvailable(userId, conversationId)) ?? false;
  }

  private async automationIntent(userId: string, intentId: string, action: string) {
    const intent = await this.db.intent(userId, intentId);
    const initiative = this.sources.initiative;
    if (!initiative || !intent?.used || intent.action !== action || !isLinked(action)) throw stale();
    const { account, candidate } = await this.find(userId, intent.itemId, intent.revision);
    if (intent.epoch !== account.revision || Number(intent.expires) <= this.clock()) throw stale();
    assertUpcoming(intent.remindAt, this.clock());
    return { initiative, account, candidate, intent };
  }

  async approvedAutomation(
    userId: string,
    intentId: string,
    action: string,
    input?: unknown,
    ctx?: ToolExecutionContext,
  ) {
    const current = await this.automationIntent(userId, intentId, action).catch((error: unknown) => {
      // Before the dispatch claim a withdrawn approval has a definite outcome.
      // Never convert errors from the native handler into a safe rejection.
      if (ctx && error instanceof AppError && [404, 409].includes(error.statusCode)) return null;
      throw error;
    });
    if (!current)
      return {
        action,
        status: 'not_created',
        summary: 'The suggestion changed or expired before approval. No automation was created.',
      };
    const { initiative, account, candidate, intent } = current;
    if (!ctx) return initiative.prepared(account, candidate, intent);
    const scope = ctx.contextScope;
    if (!scope || scope.fresh) throw stale();
    if (!sameDestination({ projectId: scope.projectId, assistantId: null }, candidate)) throw stale();
    return initiative.dispatch(account, candidate, intent, input, ctx);
  }

  async get(userId: string, id: string) {
    const found = await this.find(userId, id);
    const item = await this.display(found.account, found, this.clock());
    const revisions = await this.db.review.revisions(userId, id);
    if ((await this.db.account(userId)).revision !== found.account.revision) throw stale();
    const latest = await this.db.item(userId, id);
    if (
      !latest ||
      latest.revision !== found.row.revision ||
      effectiveItem(latest, this.clock()).state !== found.row.state ||
      latest.expires <= this.clock()
    )
      throw missing();
    if (!(await this.sources.valid(userId, destination(latest)))) throw missing();
    return { ...item, revisions };
  }
  async response(userId: string, id: string, input: Reaction) {
    const found = await this.find(userId, id, input.revision);
    this.applyDeploymentPolicy(found.account.settings);
    if (!found.account.settings.personalize && found.account.settings.reliability)
      found.account.settings.reliability.learnOutcomes = false;
    validateResponse(found.account, found, input);
    if (!(await this.db.alerts.respond(found.account, found.row, found.candidate, input, this.clock())))
      throw stale();
    await this.db.changed?.(userId, 'items');
    return this.get(userId, id);
  }
  async feedback(userId: string, id: string, f: Feedback) {
    const { row, candidate, account } = await this.find(userId, id, f.revision);
    const now = this.clock();
    const updated = respond(row, f, now);
    if (f.action === 'snooze' && (!updated.snooze || updated.snooze <= now || updated.snooze >= row.expires))
      throw new AppError(400, 'Choose a future time before this insight expires.');
    const settings = { ...account.settings };
    this.applyDeploymentPolicy(settings);
    const context = { account: { ...account, settings }, candidate, action: f.action };
    if (!(await this.db.feedback(updated, row.revision, context))) throw stale();
    await this.db.changed?.(userId, 'items');
    const result = await this.display(account, { row: updated, candidate }, now);
    if ((await this.db.account(userId)).revision !== account.revision) throw stale();
    return result;
  }
  async clear(userId: string) {
    const cleared = await this.db.clear(userId, this.clock());
    if (cleared) await this.db.changed?.(userId, 'withdrawal');
    return { cleared };
  }
  private async checkAction(item: Match & { account: Account }, action: string) {
    if (item.candidate.historical || !this.config.actionsEnabled || !awake(item.row, this.clock()))
      throw missing();
    if (item.candidate.actions.includes(action)) return;
    const extra = await this.sources.initiative?.actions(item.account, item.candidate);
    if (!extra?.includes(action)) throw missing();
  }
  async preview(userId: string, itemId: string, request: ActionRequest) {
    const { revision, action } = request;
    const found = await this.find(userId, itemId, revision);
    await this.checkAction(found, action);
    const now = this.clock();
    const schedule = reminderSchedule(request, found.candidate, found.account.settings.timeZone, now);
    const id = randomUUID(),
      expires = Math.min(
        now + 300000,
        found.row.expires,
        schedule.remindAt ? Date.parse(schedule.remindAt) : Infinity,
      );
    await this.db.preview({
      ...schedule,
      id,
      userId,
      itemId,
      revision,
      action,
      epoch: found.account.revision,
      expires,
      used: false,
    });
    const description = found.candidate.actions.includes(action)
      ? undefined
      : await this.sources.initiative?.describe(found.account, found.candidate, action, id);
    return {
      id,
      title: found.candidate.title,
      description:
        description ??
        (action === 'investigate'
          ? found.account.settings.semantic
            ? 'Search up to three authorized excerpts. The configured embedding provider may receive the first 180 characters of this item. A lexical search is used when unavailable or over budget.'
            : 'Search up to three matching conversation excerpts in this destination once. Nothing will be sent.'
          : 'Prepare a private draft using the evidence shown here. Nothing will be sent or scheduled.'),
      expiresAt: iso(expires),
      requiresApproval: true,
    };
  }
  async confirm(
    userId: string,
    itemId: string,
    { revision, previewId }: { revision: number; previewId: string },
  ) {
    const intent = await this.db.intent(userId, previewId);
    if (!intent || intent.used || intent.itemId !== itemId || intent.revision !== revision) throw stale();
    assertUpcoming(intent.remindAt, this.clock());
    const found = await this.find(userId, itemId, revision);
    await this.checkAction(found, intent.action);
    if (intent.epoch !== found.account.revision || !(await this.db.consume(intent, this.clock())))
      throw stale();
    if (!found.candidate.actions.includes(intent.action) && this.sources.initiative) {
      return this.sources.initiative.execute(found.account, found.candidate, intent);
    }
    const summary =
      intent.action === 'investigate'
        ? await this.investigate(found, intent.id)
        : [
            'Draft for review',
            found.candidate.title,
            ...new Set([found.candidate.summary, ...found.candidate.evidence.map((e) => e.excerpt)]),
            'Confirm the current status before taking action.',
          ].join('\n');
    if ((await this.find(userId, itemId, revision)).account.revision !== intent.epoch) throw stale();
    if (
      intent.action === 'investigate' &&
      this.config.personalizationEnabled !== false &&
      found.account.settings.reliability?.learnBehavior
    ) {
      await this.db.investigated?.(found.account, found.row, found.candidate, this.clock());
    }
    return { status: 'completed', summary };
  }
  private async investigate(found: Match & { account: Account }, id: string) {
    const a = found.account,
      now = this.clock();
    const limit = modelBudget(a.settings, this.config.dailyModelLimit);
    const semantic = Boolean(
      a.settings.semantic &&
      a.settings.sources.includes('recall') &&
      a.settings.investigate &&
      limit > 0 &&
      (await this.db.reserve(
        a.userId,
        a.revision,
        'query:' + id,
        'model:' + localTime(now, a.settings.timeZone).date,
        limit,
        now,
        0,
      )),
    );
    if ((await this.db.account(a.userId)).revision !== a.revision) throw stale();
    return this.sources.investigate(
      { ...a, settings: { ...a.settings, semantic } },
      destination(found.row),
      found.candidate,
    );
  }
  private canOffer(p: Preferences) {
    return (
      voiceOpen(this.config) &&
      !p.shadow &&
      p.dailyLimit > 0 &&
      p.enabled &&
      !p.paused &&
      p.voice &&
      p.level !== 'minimal'
    );
  }

  private canBrief(a: Account) {
    return !!a.continuity?.spokenBriefings && this.canOffer(a.settings);
  }

  async briefingEnabled(userId: string) {
    if (!voiceOpen(this.config)) return false;
    return this.canBrief(await this.db.account(userId));
  }

  async voice(userId: string, request: VoiceRequest) {
    const a = await this.db.account(userId),
      p = a.settings,
      now = this.clock();
    const none = { announcement: null };
    if (('offerId' in request || request.briefing) && this.canBrief(a)) {
      const reply = await new SpokenBriefing(
        this.db,
        this.sources,
        this.config,
        this.clock,
        this.current.bind(this),
      ).handle(a, request);
      if (!this.activity || reply.announcement || 'briefing' in reply) return reply;
      const allowed = async () =>
        !quiet(p, this.clock()) &&
        (await this.sources.voiceAllowed(userId, request.conversationId, request.sessionId)) &&
        !(await interruptionHold(this.sources, a, this.clock(), request.sessionId)) &&
        (await this.db.account(userId)).revision === a.revision;
      if (!(await allowed())) return none;
      const result = await this.activity().spoken(userId, request, a.revision, (key, current) =>
        this.reserveActivityAlert(userId, personal, key, current, request),
      );
      return (await allowed()) ? result : none;
    }
    if ('offerId' in request || !this.canOffer(p)) return none;
    if (!(await this.sources.voiceAllowed(userId, request.conversationId, request.sessionId))) return none;
    const primary = prioritize(
      await this.current(a, personal, now),
      a,
      now,
      this.config.personalizationEnabled,
    ).find((item) => available(a, item, now, false) && allowsSpeech(item.candidate, p));
    if (!primary) return none;
    const hold = await interruptionHold(this.sources, a, this.clock(), request.sessionId);
    if (!(await this.sources.voiceAllowed(userId, request.conversationId, request.sessionId))) return none;
    const dispatch = this.clock();
    if (
      reasonToHold(a, primary, dispatch, hold) ||
      primary.row.expires <= dispatch ||
      Date.parse(primary.candidate.expiresAt) <= dispatch
    )
      return none;
    const plan = dispatchPlan(
      a,
      primary,
      dispatch,
      Math.min(p.dailyLimit, this.config.dailyNotificationLimit),
    );
    const allowed = await this.db.reserve(
      userId,
      a.revision,
      plan.key,
      'alert:' + localTime(dispatch, p.timeZone).date + ':priority',
      plan.limit,
      dispatch,
      plan.gap,
    );
    if (!allowed || !(await this.db.notify(primary.row, dispatch, { voice: true, urgent: true })))
      return none;
    return { announcement: 'There is a time-sensitive item in your Insights. Would you like to review it?' };
  }
}
