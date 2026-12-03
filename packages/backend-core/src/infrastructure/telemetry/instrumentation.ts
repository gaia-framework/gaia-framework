import { createConfigServiceFromFiles } from '../../config/config.js';
import type { ConfigService } from '@gaia-framework/config';
import { getActiveRuntimeContext } from '../runtime/runtimeContext.js';
import { GaiaTelemetryLifecycle } from './GaiaTelemetryLifecycle.js';

const lifecycle = new GaiaTelemetryLifecycle();

export function resolveRuntimeConfigService(configService?: ConfigService): ConfigService {
  if (configService) {
    return configService;
  }

  try {
    return getActiveRuntimeContext().configService;
  } catch {
    return createConfigServiceFromFiles();
  }
}

export async function initializeGaiaTelemetry(configService?: ConfigService): Promise<void> {
  await lifecycle.initialize(async () => {
    const resolvedConfigService = resolveRuntimeConfigService(configService);
    if (!resolvedConfigService.getBoolean('logging.providers.otel.enabled')) {
      return undefined;
    }

    const { createGaiaTelemetrySdk } = await import('./createGaiaTelemetrySdk.js');
    return createGaiaTelemetrySdk(resolvedConfigService);
  });
}

export async function shutdownGaiaTelemetry(): Promise<void> {
  await lifecycle.shutdown();
}
