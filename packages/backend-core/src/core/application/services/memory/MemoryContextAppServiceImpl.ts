import { PERSONAL_CONTEXT_SCOPE } from '../../../domain/models/projects/ContextScope.js';
import type { ContextScope } from '../../../domain/models/projects/ContextScope.js';
import { inject, injectable } from "inversify";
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
  ) {}

  async composeInstructions(userId: string, instructions?: string | null, contextScope: ContextScope = PERSONAL_CONTEXT_SCOPE): Promise<string> {
    const baseInstructions = instructions?.trim() || this.promptTemplates.defaultSystemMessage;
    if (!(this.configService.getOptionalBoolean("memory.context.enabled") ?? true)) {
      return baseInstructions;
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
    this.metricsService.incrementCounter("gaia.memory.context.requests", 1, { mode });
    this.metricsService.recordHistogram("gaia.memory.context.duration_ms", Date.now() - startedAt, { mode });
    this.metricsService.recordHistogram("gaia.memory.context.total_records", totalRecords, { mode });
    this.metricsService.recordHistogram("gaia.memory.context.included_records", includedRecords, { mode });
  }
}
