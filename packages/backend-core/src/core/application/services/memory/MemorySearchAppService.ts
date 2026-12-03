import { MemorySearchInput, MemorySearchOutput } from "../../../domain/models/memories/MemorySearch.js";

export interface MemorySearchAppService {
  search(userId: string, input: MemorySearchInput): Promise<MemorySearchOutput>;
  validateSemanticConfiguration(): Promise<boolean>;
}
