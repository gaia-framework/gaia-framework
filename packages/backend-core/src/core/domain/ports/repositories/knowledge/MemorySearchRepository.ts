import type { Memory } from '../../../models/memories/Memory.js';
import type { ContextScope } from '../../../models/projects/ContextScope.js';
import {
  MemorySemanticSearchInput,
  RankedMemoryCandidate,
} from "../../../models/memories/MemorySearch.js";

export interface MemorySearchRepository {
  searchLexical(userId: string, query: string, limit: number, contextScope?: ContextScope): Promise<RankedMemoryCandidate[]>;
  revalidate(userId: string, memories: readonly Memory[], contextScope: ContextScope): Promise<readonly Memory[]>;
  searchSemantic(input: MemorySemanticSearchInput): Promise<RankedMemoryCandidate[]>;
}
