import type { Store } from "express-rate-limit";

export interface RateLimitStoreFactory {
  create(namespace: string): Store | undefined;
}
