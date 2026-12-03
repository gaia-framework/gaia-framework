import { rateLimit, Options, RateLimitRequestHandler } from "express-rate-limit";
import type { RateLimitStoreFactory } from "../../../shared/http/RateLimitStoreFactory.js";
import { MemoryRateLimitStoreFactory } from "./MemoryRateLimitStoreFactory.js";

export type RateLimitFailurePolicy = "open" | "closed";

export type GaiaRateLimitOptions = Partial<Options> & {
  readonly namespace: string;
  readonly failurePolicy: RateLimitFailurePolicy;
};

const standaloneStoreFactory = new MemoryRateLimitStoreFactory();

export function createGaiaRateLimiter(
  options: GaiaRateLimitOptions,
  storeFactory?: RateLimitStoreFactory,
): RateLimitRequestHandler {
  const { namespace, failurePolicy, ...rateLimitOptions } = options;
  const factory = storeFactory ?? standaloneStoreFactory;
  const store = factory.create(namespace);

  return rateLimit({
    ...rateLimitOptions,
    ...(store ? { store } : {}),
    passOnStoreError: failurePolicy === "open",
  });
}
