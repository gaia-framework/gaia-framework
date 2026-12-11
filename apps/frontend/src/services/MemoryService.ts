import { GaiaFrameworkClient } from "@gaia-framework/browser-sdk";
import type {
  ClearMemoriesResult,
  ListMemoriesOptions,
  Memory,
  MemoryPage,
} from "@gaia-framework/browser-sdk";

export class MemoryService {
  constructor(private readonly client: GaiaFrameworkClient) {}

  identity(assistantId?: string) { return this.client.identity.forAssistant(assistantId); }

  getChatDefault() { return this.client.memories.getChatDefault(); }
  setChatDefault(fresh: boolean) { return this.client.memories.setChatDefault(fresh); }
  getLearning() { return this.client.memories.getLearning(); }
  setLearning(enabled: boolean) { return this.client.memories.setLearning(enabled); }
  organize(projectId:string|null) { return this.client.memories.organize(projectId); }
  listLearned(cursor?:string) { return this.client.memories.listLearned({cursor}); }
  manageLearned(id:string,changes:{content?:string;pinned?:boolean;state?:'open'|'completed'|'cancelled'}) { return this.client.memories.manageLearned(id,changes); }
  forgetLearned(id: string) { return this.client.memories.forgetLearned(id); }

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
