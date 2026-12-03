import { GaiaFrameworkClient } from "@gaia-framework/browser-sdk";
import type {
  ClearMemoriesResult,
  ListMemoriesOptions,
  Memory,
  MemoryPage,
} from "@gaia-framework/browser-sdk";

export class MemoryService {
  constructor(private readonly client: GaiaFrameworkClient) {}

  list(options?: ListMemoriesOptions): Promise<MemoryPage> {
    return this.client.memories.list(options);
  }

  update(memoryId: string, memory: string): Promise<Memory> {
    return this.client.memories.update(memoryId, { memory });
  }

  delete(memoryId: string): Promise<void> {
    return this.client.memories.delete(memoryId);
  }

  create(memory: string, projectId?: string) {
    return this.client.memories.create(memory, projectId);
  }

  move(id: string, projectId: string | null) {
    return this.client.memories.move(id, projectId);
  }

  clear(projectId?: string | null): Promise<ClearMemoriesResult> {
    return this.client.memories.clear(undefined, projectId);
  }
}
