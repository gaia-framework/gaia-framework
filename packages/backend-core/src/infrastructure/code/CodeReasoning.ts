import type { ReasoningEffort } from '../../core/domain/models/llms/LLMSettings.js';
import type { LLMInfo } from '../../core/domain/models/llms/LLMInfo.js';
import type { ModelService } from '../../core/domain/services/models/ModelService.js';
import { CodeError, requireCode } from '../../modules/code/domain/Session.js';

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
      current = Promise.resolve()
        .then(() => this.service().getModelInfo?.(model))
        .then((info) => info?.id === model && !info.disabled ? info : undefined)
        .then((values) => {
          this.cache.set(model, { values, until: Date.now() + 30000 });
          return values;
        })
        .finally(() => this.pending.delete(model));
      this.pending.set(model, current);
    }
    // A slow optional catalog cannot hold up workspace navigation or the Code write queue indefinitely.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        current,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Catalog timeout')), 2000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async capabilities(models: string[]) {
    for (const id of this.cache.keys()) if (!models.includes(id)) this.cache.delete(id);
    const entries = await Promise.all(
      models.map(async (model) => [model, await this.read(model).catch(() => [])] as const),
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
