import type { ContextScope } from '../../models/projects/ContextScope.js';

export interface ContextScopeResolver {
  resolve(userId: string, conversationId?: string | null, captured?: ContextScope): Promise<ContextScope>;
  forProject(userId: string, projectId?: string | null): Promise<ContextScope>;
}
