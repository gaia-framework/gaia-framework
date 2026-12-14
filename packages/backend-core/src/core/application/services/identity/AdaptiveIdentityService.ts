import { createHash } from 'node:crypto';
import { inject, injectable, optional } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../infrastructure/di/types.js';
import type { IdentityRepository } from '../../../domain/ports/repositories/identity/IdentityRepository.js';
import type { ContextScopeResolver } from '../../../domain/ports/services/ContextScopeResolver.js';
import { PERSONAL_CONTEXT_SCOPE, type ContextScope } from '../../../domain/models/projects/ContextScope.js';
import type {
  IdentityOwner,
  IdentityMode,
  JournalEntry,
  JournalQuery,
  ReflectionProposal,
} from '../../../domain/models/identity/AdaptiveIdentity.js';
import type { ConversationRecallPreferenceAppService } from '../conversation-recall/ConversationRecallPreferenceAppService.js';
import type { ConversationRecallSearchAppService } from '../conversation-recall/ConversationRecallSearchAppService.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { identityVoiceRoutes } from '../../../domain/models/identity/AdaptiveIdentity.js';
import { selectMemoryBaseline } from '../../../domain/services/memory/MemoryContextSelector.js';
import { formatMemoryContext } from '../../../domain/services/memory/MemoryContextFormatter.js';
import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import { IdentityMetrics } from './IdentityMetrics.js';

@injectable()
export class AdaptiveIdentityService {
  private readonly telemetry: IdentityMetrics;

  constructor(
    @inject(CoreTypes.IdentityRepository) readonly repository: IdentityRepository,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.ContextScopeResolver) private readonly scopes: ContextScopeResolver,
    @inject(CoreTypes.ConversationRecallSearchAppService)
    @optional()
    private readonly recall?: ConversationRecallSearchAppService,
    @inject(CoreTypes.ConversationRecallPreferenceAppService)
    @optional()
    private readonly history?: ConversationRecallPreferenceAppService,
    @inject(CoreTypes.MetricsService) @optional() metrics?: MetricsService,
  ) {
    this.telemetry = new IdentityMetrics(metrics);
  }

  get available() {
    return this.config.getOptionalBoolean('adaptiveIdentity.enabled') === true;
  }

  async settings(owner: IdentityOwner) {
    const settings = await this.policySettings(owner);
    const worker =
      this.available &&
      settings.reflectionConfigured &&
      this.config.getOptionalBoolean('conversationRecall.enabled') !== false
        ? await this.repository.workerStatus(
            owner,
            this.config.getOptionalString('adaptiveIdentity.hostMode') ?? 'inline',
            Date.now(),
            this.config.getOptionalBoolean('conversationRecall.userDefaultEnabled') ?? true,
          )
        : { status: 'unavailable' as const, lastSeenAt: null, oldestPendingAgeMs: null };
    return { ...settings, worker };
  }

  private async policySettings(owner: IdentityOwner) {
    const { mode, revision, conversationLearning, historyOverride } = await this.repository.policy(owner);
    const historyEnabled = (await this.history?.isEnabled(owner.userId)) ?? historyOverride ?? true;
    const reflectionConfigured = !!this.config.getOptionalString('adaptiveIdentity.model');
    return {
      mode,
      revision,
      available: this.available,
      conversationLearningEnabled: conversationLearning,
      historyEnabled,
      reflectionConfigured,
      voiceRoutes: identityVoiceRoutes,
      shadow: this.config.getOptionalBoolean('adaptiveIdentity.shadow') === true,
      learningAvailable: this.available && conversationLearning && historyEnabled && reflectionConfigured,
    };
  }

  async setMode(owner: IdentityOwner, mode: IdentityMode, revision: number) {
    if (mode !== 'off' && !this.available) throw new AppError(409, 'Adaptive Identity is unavailable.');
    await this.repository.changeMode(owner, mode, revision);
    return this.settings(owner);
  }

  async profile(owner: IdentityOwner, projectId?: string) {
    const scope = projectId ? await this.scopes.forProject(owner.userId, projectId) : PERSONAL_CONTEXT_SCOPE;
    return this.scopedProfile(owner, scope);
  }

  async changes(owner: IdentityOwner, projectId?: string, cursor?: string) {
    const scope = projectId ? await this.scopes.forProject(owner.userId, projectId) : PERSONAL_CONTEXT_SCOPE;
    return this.repository.changes(owner, scope, cursor);
  }

  private scopedProfile(owner: IdentityOwner, scope: ContextScope) {
    return this.repository.profile(owner, scope);
  }

  async runtime(userId: string, conversationId?: string, captured?: ContextScope) {
    if (
      !this.available ||
      !conversationId ||
      captured?.fresh ||
      (await this.history?.isEnabled(userId)) === false
    )
      return undefined;
    const owner = await this.repository.participant(userId, conversationId);
    if (!owner) return undefined;
    const scope = await this.scopes.resolve(userId, conversationId, captured);
    const settings = await this.policySettings(owner);
    if (scope.fresh || settings.mode === 'off') return undefined;
    return { owner, scope, settings };
  }

  /** Only active profile traits for this participant and scope, never journal evidence. */
  async companionTraits(userId: string, conversationId: string, scope: ContextScope): Promise<string[]> {
    const active = await this.runtime(userId, conversationId, scope);
    if (!active || active.settings.shadow || !active.settings.historyEnabled) return [];
    const entries = await this.scopedProfile(active.owner, active.scope);
    this.telemetry.checkProjectScope(entries, active.scope);
    return entries.filter(entry => !entry.retired && entry.kind !== 'experience').map(entry => entry.content);
  }

  async context(
    userId: string,
    conversationId: string,
    scope: ContextScope,
    query?: string,
    voiceStartedAt?: number,
  ) {
    return this.telemetry.timeContext(voiceStartedAt === undefined ? 'run' : 'voice', () =>
      this.composeContext(userId, conversationId, scope, query, voiceStartedAt),
    );
  }

  private async composeContext(
    userId: string,
    conversationId: string,
    scope: ContextScope,
    query?: string,
    voiceStartedAt?: number,
  ) {
    const active = await this.runtime(userId, conversationId, scope);
    if (!active) return '';
    const profile = await this.scopedProfile(active.owner, active.scope);
    let recent =
      voiceStartedAt !== undefined && !query
        ? (
            await this.repository.journal(
              active.owner,
              { kind: 'experience', limit: 1, recordedBefore: voiceStartedAt },
              active.scope,
            )
          ).entries
        : await this.findRelevant(active.owner, active.scope, query);
    if (voiceStartedAt !== undefined && recent[0] && !query) {
      const siblings = await this.repository.bySources(active.owner, active.scope, [recent[0].messageId]);
      const evidence = new Set(recent.map((item) => item.evidence));
      for (const sibling of siblings) {
        if (recent.length >= 3) break;
        if (Date.parse(sibling.recordedAt) <= voiceStartedAt && !evidence.has(sibling.evidence)) {
          recent = [...recent, sibling];
          evidence.add(sibling.evidence);
        }
      }
    }
    const byId = new Map([...recent, ...profile.slice(0, 4)].map((entry) => [entry.id, entry]));
    const selection = [...byId.values()].slice(0, 8);
    this.telemetry.checkProjectScope(selection, active.scope);
    if (!selection.length) return '';
    const formatted = formatMemoryContext(
      selectMemoryBaseline(
        selection.map((entry) => ({
          id: entry.id,
          userId,
          updatedAt: new Date(entry.recordedAt),
          content:
            entry.kind +
            ' (' +
            entry.occurredAt.slice(0, 10) +
            '): ' +
            entry.content +
            (voiceStartedAt !== undefined && recent.some((item) => item.id === entry.id)
              ? '\nOwner’s recorded words: ' + entry.evidence.slice(0, 320)
              : ''),
        })),
        7,
        2800,
      ),
    );
    if (!formatted.text) return '';
    return (
      'Your identity journal. These are contextual records; reflections express interpretations. Current instructions take precedence. Use self-memory tools for additional evidence.\n' +
      formatted.text
    );
  }

  private async findRelevant(
    owner: IdentityOwner,
    scope: ContextScope,
    query?: string,
  ): Promise<JournalEntry[]> {
    const keywords =
      query
        ?.toLowerCase()
        .match(/[\p{L}\p{N}]{4,}/gu)
        ?.filter(
          (word) =>
            !['what', 'when', 'which', 'that', 'this', 'with', 'your', 'about', 'have'].includes(word),
        ) ?? [];
    if (!keywords.length) return [];
    const pages = await Promise.all(
      [...new Set(keywords)]
        .slice(0, 4)
        .map((word) => this.repository.journal(owner, { query: word, limit: 4 }, scope)),
    );
    return pages
      .flatMap((page) => page.entries)
      .sort((a, b) => Number(b.projectId === scope.projectId) - Number(a.projectId === scope.projectId))
      .slice(0, 3);
  }

  async validateRun(runId: string, userId: string, conversationId: string | undefined, scope?: ContextScope) {
    const claims = await this.repository.claims(runId);
    if (!claims.length) return;
    const active = await this.runtime(userId, conversationId, scope);
    const revoked = () => this.telemetry.revoked('Identity evidence changed. Start a new Run.');
    if (!active || claims.some((claim) => claim.policyRevision !== active.settings.revision)) throw revoked();
    const traits = claims.some((claim) => claim.profile)
      ? await this.scopedProfile(active.owner, active.scope)
      : [];
    for (const claim of claims) {
      const entry = claim.profile
        ? traits.find((item) => item.id === claim.entryId)
        : await this.repository.entry(active.owner, claim.entryId, active.scope);
      if (!entry || createHash('sha256').update(JSON.stringify(entry)).digest('hex') !== claim.digest)
        throw revoked();
    }
  }

  async tool(
    userId: string,
    conversationId: string | undefined,
    captured: ContextScope | undefined,
    name: string,
    args: {
      query?: string;
      from?: string;
      to?: string;
      kind?: JournalQuery['kind'];
      limit?: number;
      id?: string;
      proposal?: ReflectionProposal;
    },
    runId?: string,
  ) {
    const active = await this.runtime(userId, conversationId, captured);
    if (
      runId &&
      (!conversationId || !(await this.repository.interactiveRun(userId, conversationId, runId)))
    ) {
      throw new AppError(403, 'Identity tools require an interactive conversation.');
    }
    if (!active) throw new AppError(403, 'Adaptive Identity is disabled in this chat.');
    if (runId && name !== 'propose_self_memory' && !(await this.repository.reserveRead(runId)))
      throw new AppError(429, 'Identity recall limit reached for this Run.');
    const remember = async (entries: JournalEntry[], profile = false) => {
      this.telemetry.checkProjectScope(entries, active.scope);
      if (runId) {
        await this.repository.rememberClaims(runId, entries, profile, active.settings.revision);
        await this.validateRun(runId, userId, conversationId, captured);
      } else if (entries.length) {
        // Realtime tools may have a conversation without a durable Run. Recheck after
        // asynchronous recall and before handing any private text to the provider.
        const current = await this.runtime(userId, conversationId, captured);
        if (
          !current ||
          current.owner.assistantId !== active.owner.assistantId ||
          current.settings.revision !== active.settings.revision
        ) {
          throw this.telemetry.revoked('Identity access changed during retrieval.');
        }
        const traits = profile ? await this.scopedProfile(current.owner, current.scope) : [];
        for (const entry of entries) {
          const live = profile
            ? traits.find((item) => item.id === entry.id)
            : await this.repository.entry(current.owner, entry.id, current.scope);
          if (!live || live.revision !== entry.revision)
            throw this.telemetry.revoked('Identity evidence changed during retrieval.');
        }
      }
      return entries;
    };
    if (name === 'get_adaptive_identity')
      return { entries: await remember(await this.scopedProfile(active.owner, active.scope), true) };
    if (name === 'get_self_memory' && args.id) {
      const details = await this.repository.details(active.owner, args.id, active.scope);
      await remember([details.entry, ...details.related.map((item) => item.entry)]);
      return details;
    }
    if (name === 'search_self_memories') {
      let ids: string[] = [];
      if (args.query && this.recall) {
        try {
          const recalled = await this.recall.search({
            userId,
            identityAssistantId: active.owner.assistantId,
            ...(args.from && { dateFrom: new Date(args.from) }),
            ...(args.to && { dateTo: new Date(args.to) }),
            contextScope: active.scope,
            query: args.query,
            maxResults: 5,
            ...(conversationId && { activeContext: { conversationId } }),
          });
          ids = recalled.results.flatMap((hit) => hit.messages.map((message) => message.messageId));
        } catch {
          // Source recall is optional. Journal search also works without a semantic index.
        }
      }
      const nominated = await this.repository.bySources(active.owner, active.scope, ids, args.kind);
      const page = await this.repository.journal(
        active.owner,
        {
          query: args.query,
          kind: args.kind,
          from: args.from,
          to: args.to,
          limit: Math.min(args.limit ?? 5, 8),
        },
        active.scope,
      );
      const tokens = [...new Set(args.query?.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])]
        .filter(
          (word) =>
            !['the', 'and', 'your', 'about', 'that', 'what', 'with', 'memory', 'experience'].includes(word),
        )
        .slice(0, 4);
      const terms =
        tokens.length > 1 || (tokens.length === 1 && tokens[0] !== args.query)
          ? await Promise.all(
              tokens.map((query) =>
                this.repository.journal(
                  active.owner,
                  { query, kind: args.kind, from: args.from, to: args.to, limit: 5 },
                  active.scope,
                ),
              ),
            )
          : [];
      const ranks = new Map<string, { score: number; entry: JournalEntry }>();
      const inRange = nominated.filter(
        (entry) =>
          (!args.from || Date.parse(entry.occurredAt) >= Date.parse(args.from)) &&
          (!args.to || Date.parse(entry.occurredAt) < Date.parse(args.to)),
      );
      for (const ranking of [page.entries, inRange, ...terms.map((result) => result.entries)])
        ranking.forEach((entry, index) => {
          const item = ranks.get(entry.id) ?? { entry, score: 0 };
          item.score += 1 / (61 + index);
          ranks.set(entry.id, item);
        });
      const supplied = new Set(
        runId ? (await this.repository.claims(runId)).map((claim) => claim.entryId) : [],
      );
      const entries = [...ranks.values()]
        .filter(({ entry }) => !supplied.has(entry.id))
        .sort(
          (a, b) =>
            b.score - a.score ||
            Number(b.entry.projectId === active.scope.projectId) -
              Number(a.entry.projectId === active.scope.projectId),
        )
        .slice(0, Math.min(args.limit ?? 5, 8))
        .map((item) => item.entry);
      return { entries: await remember(entries) };
    }
    if (
      name === 'propose_self_memory' &&
      runId &&
      args.proposal &&
      conversationId &&
      active.settings.mode === 'learn' &&
      active.settings.learningAvailable &&
      !this.config.getOptionalBoolean('adaptiveIdentity.shadow')
    ) {
      const saved = await this.repository.propose(active.owner, conversationId, runId, args.proposal);
      return { recorded: saved };
    }
    return { recorded: false };
  }
}
