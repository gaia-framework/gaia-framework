import type { ReasoningEffort } from '../../../core/domain/models/llms/LLMSettings.js';
import type { LLMInfo } from '../../../core/domain/models/llms/LLMInfo.js';
import type { ModelService } from '../../../core/domain/services/models/ModelService.js';
import { CodeError, requireCode } from '../../../modules/code/domain/Session.js';

const levels: readonly ReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** Share the Assistant catalog, including provider-specific overrides. Never infer levels from a model name. */
export class CodeReasoning {
  private readonly pending = new Map<string, Promise<LLMInfo | undefined>>();
  private readonly cache = new Map<string, { until: number; values: LLMInfo | undefined }>();

  constructor(private readonly service: () => Pick<ModelService, 'getModelInfo'>) {}

  private async read(model: string) {
    const info = await this.modelInfo(model);
    if (!info || info.supportsReasoning === false) return [];
    return levels.filter((level) => info.supportedReasoningEfforts?.includes(level));
  }

  async modelInfo(model: string) {
    const cached = this.cache.get(model);
    if (cached && cached.until > Date.now()) return cached.values;
    let current = this.pending.get(model);
    if (!current) {
      current = this.lookup(model).finally(() => this.pending.delete(model));
      this.pending.set(model, current);
    }
    return current;
  }

  private async lookup(model: string) {
    // Bound the shared request so a timeout frees the next caller to retry.
    // A late response must never replace a newer cache entry.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const info = await Promise.race([
        this.service().getModelInfo?.(model),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Catalog timeout')), 2000);
        }),
      ]);
      const values = info?.id === model && !info.disabled ? info : undefined;
      this.cache.set(model, { values, until: Date.now() + 30000 });
      return values;
    } finally {
      clearTimeout(timer);
    }
  }

  async capabilities(models: string[]) {
    const requested = new Set(models);
    for (const id of this.cache.keys()) if (!requested.has(id)) this.cache.delete(id);
    const entries = await Promise.all(
      Array.from(requested, async (model) => [model, await this.read(model).catch(() => [])] as const),
    );
    return Object.fromEntries(entries.filter(([, values]) => values.length));
  }

  async select(model: string, requested: unknown): Promise<ReasoningEffort | undefined> {
    if (requested === null || requested === undefined) return undefined;
    const level = levels.find((value) => value === requested);
    requireCode(level, 'Invalid reasoning effort', 422);
    const supported = await this.read(model).catch(() => {
      throw new CodeError(503, 'Cannot confirm reasoning settings. Retry or choose Auto.');
    });
    requireCode(supported.includes(level), 'Choose a reasoning level supported by this model or Auto.', 422);
    return level;
  }
}
