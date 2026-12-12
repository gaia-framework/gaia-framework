import { AIExecutionFailure, createAIExecutionFailure } from '../../errors/AIExecutionFailure.js';
import type { LoggerService } from '../../ports/services/LoggerService.js';

type CatalogSource = { readonly id: string };

// Listing must finish even when an extension never settles. Inference has its own deadlines.
const DISCOVERY_TIMEOUT_MS = 15_000;

function warnUnavailable(logger: LoggerService | undefined, provider: string, failure: unknown) {
  // Provider exceptions can include request headers or upstream response bodies.
  logger?.warn('Model catalog provider is unavailable', {
    provider,
    ...(failure instanceof AIExecutionFailure && { code: failure.code }),
  });
}

async function loadWithDeadline<T>(load: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(createAIExecutionFailure('provider_timeout')), DISCOVERY_TIMEOUT_MS);
  });
  try {
    return await Promise.race([load(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverProviderModels<P extends CatalogSource, T>(
  providers: readonly P[],
  load: (provider: P) => Promise<T[]>,
  logger: LoggerService,
): Promise<{ models: T[]; complete: boolean }> {
  const results = await Promise.allSettled(
    providers.map(provider => loadWithDeadline(() => load(provider))),
  );
  const models: T[] = [];
  let complete = true;
  for (const [index, result] of results.entries()) {
    if (result.status === 'fulfilled') {
      models.push(...result.value);
    } else {
      complete = false;
      warnUnavailable(logger, providers[index].id, result.reason);
    }
  }
  return { models, complete };
}

export function providerHasModel(
  provider: CatalogSource & { getModels(): readonly { id: string }[] },
  model: string,
  logger?: LoggerService,
): boolean {
  try {
    return provider.getModels().some(candidate => candidate.id === model);
  } catch (error) {
    warnUnavailable(logger, provider.id, error);
    return false;
  }
}

export function collectProviderModels<P extends CatalogSource, T>(
  providers: Iterable<P>,
  load: (provider: P) => readonly T[],
  logger?: LoggerService,
): T[] {
  const models: T[] = [];
  for (const provider of providers) {
    try {
      models.push(...load(provider));
    } catch (error) {
      warnUnavailable(logger, provider.id, error);
    }
  }
  return models;
}
