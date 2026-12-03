import { ApiKey, ApiKeyCreate } from "../../../domain/models/ApiKey.js";

export interface ApiKeyDao {
  create(apiKey: ApiKeyCreate): Promise<ApiKey>;
  findById(id: string): Promise<ApiKey | null>;
  findByUserId(userId: string): Promise<ApiKey[]>;
  findByHashedSecret(hashedSecret: string): Promise<ApiKey | null>;
  findAll(): Promise<ApiKey[]>;
  revoke(id: string): Promise<void>;
  delete(id: string): Promise<void>;
  update(id: string, updates: Partial<ApiKey>): Promise<void>;
  touchLastUsedAt(id: string, lastUsedAt: Date): Promise<boolean>;
}
