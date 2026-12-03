import { Memory } from "../../../domain/models/memories/Memory.js";
import { MemoryDto } from "../../dtos/index.js";

export class MemoryMapper {
  static toDto(memory: Memory): MemoryDto {
    return {
      id: memory.id,
      content: memory.content,
      userId: memory.userId,
      projectId: memory.projectId ?? null,
      sourceConversationId: memory.sourceConversationId ?? null,
      createdAt: memory.createdAt,
      updatedAt: memory.updatedAt,
    };
  }

  static toDomain(dto: MemoryDto): Memory {
    return {
      id: dto.id,
      content: dto.content,
      userId: dto.userId,
      projectId: dto.projectId ?? null,
      sourceConversationId: dto.sourceConversationId ?? null,
      createdAt: dto.createdAt,
      updatedAt: dto.updatedAt,
    }
  }
}