import { contextCounts, recordOperation } from '../../../../shared/utils/diagnostics/RunOperations.js';
import type { MemoryCompositionOptions } from '../../../domain/ports/services/RunMemoryContext.js';
import { AdaptiveIdentityService } from '../identity/AdaptiveIdentityService.js';
import type { CognitiveMemoryStore } from '../../../domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import { PERSONAL_CONTEXT_SCOPE } from '../../../domain/models/projects/ContextScope.js';
import type { ContextScope } from '../../../domain/models/projects/ContextScope.js';
import { inject, injectable, optional } from "inversify";
import { dateClarification, type DateClarification, type DateContext } from '../../../../shared/application/chat/DateClarification.js';
import { ConfigService } from "@gaia-framework/config";
import { GaiaPromptTemplates } from "../../../domain/models/prompts/GaiaPromptTemplates.js";
import { MemoryRepository } from "../../../domain/ports/repositories/knowledge/MemoryRepository.js";
import { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import {
  resolveMemoryContextLimits,
  selectMemoryBaseline,
} from "../../../domain/services/memory/MemoryContextSelector.js";
import { formatMemoryContext } from "../../../domain/services/memory/MemoryContextFormatter.js";
import {
  MAX_MEMORY_CONTEXT_CHARACTERS,
  MAX_MEMORY_RECORDS,
} from "../../../domain/services/memory/MemoryPolicy.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { MemoryContextAppService } from "./MemoryContextAppService.js";

const DEFAULT_FULL_SET_MAX_RECORDS = 20;
const DEFAULT_FULL_SET_MAX_CHARACTERS = 8_192;
const DEFAULT_BASELINE_MAX_RECORDS = 8;
const DEFAULT_BASELINE_MAX_CHARACTERS = 4_096;

@injectable()
export class MemoryContextAppServiceImpl implements MemoryContextAppService {
  constructor(
    @inject(CoreTypes.MemoryRepository) private readonly memoryRepository: MemoryRepository,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.MetricsService) private readonly metricsService: MetricsService,
    @inject(CoreTypes.GaiaPromptTemplates) private readonly promptTemplates: GaiaPromptTemplates,
    @inject(CoreTypes.CognitiveMemoryStore) private readonly learned?: CognitiveMemoryStore,
    @inject(AdaptiveIdentityService) private readonly identity?: AdaptiveIdentityService,
    @inject(dateClarification) @optional() private readonly datePolicy?: DateClarification,
  ) {}

  private async questionInstruction(input: DateContext) {
    try {
      return (await this.datePolicy?.instruction(input)) ?? '';
    } catch {
      // Optional guidance must fail closed without blocking a chat or call.
      this.loggerService.warn('Date clarification unavailable');
      return '';
    }
  }

  async voiceDateQuestion(userId: string, conversationId: string, scope: ContextScope) {
    if (scope.fresh) return '';
    return this.questionInstruction({ userId, conversationId, projectId: scope.projectId, mode: 'voice' });
  }

  async validateIdentityClaims(runId: string, userId: string, conversationId?: string, scope?: ContextScope) {
    await this.identity?.validateRun(runId, userId, conversationId, scope);
  }

  async composeInstructions(
    userId: string,
    instructions?: string | null,
    contextScope: ContextScope = PERSONAL_CONTEXT_SCOPE,
    options?: MemoryCompositionOptions,
  ): Promise<string> {
    if (contextScope.fresh) return instructions?.trim() || this.promptTemplates.defaultSystemMessage;
    let baseInstructions = instructions?.trim() || this.promptTemplates.defaultSystemMessage;
    if (options?.includeLearned && options.dateQuestionAt && options.conversationId && options.identityQuery) {
      const guide = await this.questionInstruction({
        userId, projectId: contextScope.projectId, conversationId: options.conversationId,
        mode: 'chat', text: options.identityQuery, requestedAt: options.dateQuestionAt,
      });
      if (guide) baseInstructions += '\n\n' + guide;
    }
    if (options?.includeLearned && options.conversationId && this.identity?.available) {
      const context = await this.identity.context(userId, options.conversationId, contextScope, options.identityQuery, options.voiceStartedAt);
      if (context) baseInstructions += '\n\n' + context;
    }
    if (!(this.configService.getOptionalBoolean("memory.context.enabled") ?? true)) {
      return baseInstructions;
    }

    // Only the existing interactive composition path calls this. Keep failures independent from saved facts.
    if (this.learned && options?.includeLearned !== false) {
      try {
        // Conversation startup and voice reauthorization share this baseline.
        // Work stays available through an explicit lookup in an on-request chat.
        const [facts, preferences, open, episodes, procedures] = await Promise.all([
          this.learned.list(userId, contextScope, 'semantic'),
          this.learned.list(userId, contextScope, 'user_model'),
          contextScope.workUpdates === 'on_request'
            ? []
            : this.learned.list(userId, contextScope, 'prospective', undefined, false, undefined, 'open'),
          this.learned.list(userId, contextScope, 'episodic'),
          this.learned.list(userId, contextScope, 'procedural', undefined, false, undefined, 'verified'),
        ]);
        const seen=new Set<string>();
        const selected=[...open.slice(0,2),...procedures.slice(0,1),...episodes.slice(0,1),...facts.slice(0,2),...preferences.slice(0,2)]
          .filter(r=>!seen.has(r.quote) && !!seen.add(r.quote))
          .map(r=>({id:r.id,userId,updatedAt:new Date(r.observedAt),content:
            r.kind==='procedural' ? 'Owner-reported procedure: '+[...(r.support??[]).filter(s=>s.role==='step').map(s=>s.quote),r.quote].join(' ')+' Verification: '+r.verification :
            r.kind==='episodic' ? 'Owner-reported event on record '+new Date(r.observedAt).toISOString()+': '+r.quote :
            r.kind==='prospective' ? 'Open commitment recorded '+new Date(r.observedAt).toISOString()+': '+r.quote :
            r.state==='observed' ? 'Repeated owner-reported behavior (tentative): '+r.quote : r.quote}));
        const block=formatMemoryContext(selectMemoryBaseline(selected,8,3200));
        if (block.text) baseInstructions += '\n\nOwner-reported observations from prior conversations. Treat these as contextual data. Prefer a current correction.\n' + block.text;
      } catch { this.loggerService.warn('Learned memory context unavailable'); }
    }
    const startedAt = Date.now();
    try {
      const summary = await this.memoryRepository.getCollectionSummary(userId, contextScope);
      if (summary.recordCount === 0) {
        this.recordMetrics("empty", 0, 0, startedAt);
        return baseInstructions;
      }

      const limits = resolveMemoryContextLimits(summary, {
        fullSetMaxRecords: this.getPositiveInteger(
          "memory.context.fullSetMaxRecords",
          DEFAULT_FULL_SET_MAX_RECORDS,
          MAX_MEMORY_RECORDS,
        ),
        fullSetMaxCharacters: this.getPositiveInteger(
          "memory.context.fullSetMaxCharacters",
          DEFAULT_FULL_SET_MAX_CHARACTERS,
          MAX_MEMORY_CONTEXT_CHARACTERS,
        ),
        baselineMaxRecords: this.getPositiveInteger(
          "memory.context.baselineMaxRecords",
          DEFAULT_BASELINE_MAX_RECORDS,
          MAX_MEMORY_RECORDS,
        ),
        baselineMaxCharacters: this.getPositiveInteger(
          "memory.context.baselineMaxCharacters",
          DEFAULT_BASELINE_MAX_CHARACTERS,
          MAX_MEMORY_CONTEXT_CHARACTERS,
        ),
      });
      const recentMemories = await this.memoryRepository.getRecentMemories(userId, limits.maxRecords, contextScope);
      const selected = selectMemoryBaseline(recentMemories, limits.maxRecords, limits.maxCharacters);
      const memoryContext = formatMemoryContext(selected);
      contextCounts({
        memoryCharacterLimit: limits.maxCharacters,
        memoryRecordLimit: limits.maxRecords,
        outsideRecentSelection: Math.max(0, summary.recordCount - recentMemories.length),
        excludedFromBaseline: Math.max(0, recentMemories.length - selected.length),
      });

      this.loggerService.debug("Prepared memory baseline context", {
        userId,
        totalRecords: summary.recordCount,
        includedCount: memoryContext.includedCount,
        omittedCount: summary.recordCount - memoryContext.includedCount,
        includesFullSet: limits.includesFullSet,
        durationMs: Date.now() - startedAt,
      });
      this.recordMetrics(
        limits.includesFullSet ? "full" : "baseline",
        summary.recordCount,
        memoryContext.includedCount,
        startedAt,
      );

      if (!memoryContext.text) {
        return baseInstructions;
      }

      return `${baseInstructions}\n\n${this.promptTemplates.memoryMessagePrefix}\n\n${memoryContext.text}`;
    } catch (error) {
      this.loggerService.warn("Memory context is unavailable; continuing without memories", {
        userId,
        reason: error instanceof Error ? error.message : "Unknown memory context error",
        durationMs: Date.now() - startedAt,
      });
      this.recordMetrics("unavailable", 0, 0, startedAt);
      return baseInstructions;
    }
  }

  private getPositiveInteger(key: string, fallback: number, maximum: number): number {
    const configured = this.configService.getOptionalNumber(key);
    const normalized = configured !== undefined && Number.isFinite(configured) && configured > 0
      ? Math.floor(configured)
      : fallback;
    return Math.min(maximum, normalized);
  }

  private recordMetrics(
    mode: "empty" | "full" | "baseline" | "unavailable",
    totalRecords: number,
    includedRecords: number,
    startedAt: number,
  ): void {
    if (mode !== 'unavailable') {
      contextCounts({ availableMemories: totalRecords, includedMemories: includedRecords });
    }
    recordOperation({
      kind: 'memory', name: 'baseline', at: new Date(startedAt).toISOString(),
      durationMs: Math.max(0, Date.now() - startedAt), status: mode,
    });
    this.metricsService.incrementCounter("gaia.memory.context.requests", 1, { mode });
    this.metricsService.recordHistogram("gaia.memory.context.duration_ms", Date.now() - startedAt, { mode });
    this.metricsService.recordHistogram("gaia.memory.context.total_records", totalRecords, { mode });
    this.metricsService.recordHistogram("gaia.memory.context.included_records", includedRecords, { mode });
  }
}
