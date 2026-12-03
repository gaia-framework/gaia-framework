import type { ConfigService } from '@gaia-framework/config';

/** Configuration selection is independent of worker startup and the application container. */
export function resolveUserEventsDeliveryMode(configService: ConfigService): 'direct' | 'durable' {
  const configuredMode = configService.getOptionalString('userEvents.deliveryMode') ?? 'auto';

  if (configuredMode === 'direct' || configuredMode === 'durable') {
    return configuredMode;
  }

  return configService.getBoolean('cache.redis.enabled') ? 'durable' : 'direct';
}
