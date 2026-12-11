import type { ContextScope } from '../../../../domain/models/projects/ContextScope.js';
import type { ToolAvailabilityRequest } from './Tool.js';

export function createAvailabilityRequest(
  userId: string,
  conversationId?: string,
  contextScope?: ContextScope,
): ToolAvailabilityRequest {
  const snapshots = new Map<object, Promise<unknown>>();

  return {
    userId,
    conversationId,
    contextScope,
    snapshot<T>(service: object, read: () => Promise<T>): Promise<T> {
      const existing = snapshots.get(service);
      if (existing) return existing as Promise<T>;

      const pending = Promise.resolve().then(read);
      snapshots.set(service, pending);

      return pending;
    },
  };
}
