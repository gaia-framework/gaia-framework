import type { ContextScope } from '../../../domain/models/projects/ContextScope.js';
export interface MemoryContextAppService {
  composeInstructions(userId: string, instructions?: string | null, contextScope?: ContextScope): Promise<string>;
}
