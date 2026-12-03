import type { ContextScopeResolver } from '../../../domain/ports/services/ContextScopeResolver.js';
import { PERSONAL_CONTEXT_SCOPE } from '../../../domain/models/projects/ContextScope.js';

/** Ordinary-context collaborator for existing isolated service tests. Scope authorization has separate real-repository coverage. */
export const personalContextScopes: ContextScopeResolver = {
  resolve: async (_userId, _conversationId, captured) => {
    if (captured?.mode === 'project-only') throw new Error('Use a scoped resolver fixture for Project-only execution');
    return captured ?? PERSONAL_CONTEXT_SCOPE;
  },
  forProject: async (_userId, projectId) => {
    if (projectId) throw new Error('Use a scoped resolver fixture for project management');
    return PERSONAL_CONTEXT_SCOPE;
  },
};
