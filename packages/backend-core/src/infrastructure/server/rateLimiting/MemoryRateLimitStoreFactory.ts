import type { Store } from "express-rate-limit";
import type { RateLimitStoreFactory } from "../../../shared/http/RateLimitStoreFactory.js";

export class MemoryRateLimitStoreFactory implements RateLimitStoreFactory {
  create(_namespace: string): Store | undefined {
    return undefined;
  }
}
