import type { ContextScope } from '../../../models/projects/ContextScope.js';
import type { ToolReference } from '../../../models/tools/ToolReference.js';

/** Resolves GAIA tool authority and preserves native references for validation by the selected provider. */
export interface ToolAvailabilityService {
  resolveForUser(userId: string, tools?: readonly ToolReference[] | null, conversationId?: string, contextScope?: ContextScope): Promise<ToolReference[]>;
}
