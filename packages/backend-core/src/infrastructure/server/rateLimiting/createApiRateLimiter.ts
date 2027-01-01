import type { LoggerService } from '../../../core/domain/ports/services/LoggerService.js';
import type { RateLimitStoreFactory } from '../../../shared/http/RateLimitStoreFactory.js';
import { createGaiaRateLimiter } from './createGaiaRateLimiter.js';

export function createApiRateLimiter(factory: RateLimitStoreFactory, logger: Pick<LoggerService, 'warn'>) {
  const namespace = 'api-global';
  const store = factory.create(namespace);
  if (store) {
    // Credits run after the response finishes, outside the request's error
    // handler. If the store disconnects, leave the request counted.
    const decrement = store.decrement.bind(store);
    store.decrement = async (key) => {
      try {
        await decrement(key);
      } catch {
        logger.warn('[RateLimit] Could not credit a completed device transfer');
      }
    };
  }

  return createGaiaRateLimiter({
    namespace,
    failurePolicy: 'open',
    windowMs: 60_000,
    max: 1000,
    // Multiple paired devices can share a network. Retain the IP charge
    // until a paired call accepts the frame against its own budget.
    skipSuccessfulRequests: true,
    requestWasSuccessful: (_req, res) => (res.statusCode === 200 && res.locals.acceptedCodeAudioFrame === true) ||
      ((res.statusCode === 206 || res.statusCode === 204) && res.locals.acceptedGitRange === true),
    message: 'Too many requests from this IP, please try again after some time.',
    headers: true,
    handler: (_req, res, _, options) => {
      logger.warn('[RateLimit] Global API request limit reached');
      res.status(options.statusCode || 429).json({ error: options.message });
    },
  }, { create: () => store });
}
