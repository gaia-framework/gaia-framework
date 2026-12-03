import { AllowedUser } from "../../../auth/domain/models/AllowedUser.js";
import { ServicePurpose, User, UserType } from "../../../user/domain/models/User.js";
import { AccountAccessRecoveryStatusResult } from '../../../user/domain/services/UserService.js';
import type { BotApiKeyCapability } from '../../../auth/domain/models/ApiKey.js';

export interface BotServiceCredentialResult {
  service: Pick<User, 'id' | 'name' | 'type' | 'servicePurpose' | 'status'>;
  apiKey: {
    id: string;
    name: string;
    authorizationMode: 'scoped';
    capabilities: BotApiKeyCapability[];
    secret: string;
  };
}

export interface BotServiceSummary {
  service: Pick<User, 'id' | 'name' | 'type' | 'servicePurpose' | 'status' | 'createdAt' | 'updatedAt'>;
  credentials: Array<{
    id: string;
    userId: string;
    name: string;
    createdAt: Date;
    lastUsedAt?: Date;
    revokedAt?: Date;
    authorizationMode: 'full' | 'scoped';
    capabilities: BotApiKeyCapability[];
  }>;
}

export type ExternalUserLookupResult =
  | { linked: true; user: Pick<User, 'id'> }
  | { linked: false };

export type AdminUserSummary = Pick<User, 'id' | 'email' | 'name' | 'role' | 'status' | 'type' | 'servicePurpose' | 'createdAt' | 'updatedAt' | 'createdBy'> & { providers: string[] };

export interface AdminAppService {
  resolveExternalUser(provider: string, providerUserId: string, username: string): Promise<User>;
  lookupExternalUser(provider: string, providerUserId: string): Promise<ExternalUserLookupResult>;
  getUsers(): Promise<AdminUserSummary[]>;
  getUser(userId: string): Promise<User | null>;
  getBotServices(): Promise<BotServiceSummary[]>;
  getApiKeys(): Promise<Array<{
    id: string;
    userId: string;
    name: string;
    createdAt: Date;
    lastUsedAt?: Date;
    revokedAt?: Date;
    authorizationMode: 'full' | 'scoped';
    capabilities: BotApiKeyCapability[];
  }>>;
  createApiKey(options: {
    userId: string;
    name: string;
    createdBy: string;
  }): Promise<string>;
  provisionBotService(name: string, createdBy: string): Promise<BotServiceCredentialResult>;
  rotateBotServiceKey(serviceUserId: string, keyId: string, createdBy: string): Promise<BotServiceCredentialResult>;
  deleteBotService(serviceUserId: string, requester: User): Promise<void>;
  revokeApiKey(keyId: string): Promise<void>;
  createUser(options: {
    email?: string;
    name: string;
    provider: string;
    role: string;
    createdBy: string;
    type: UserType;
    servicePurpose?: ServicePurpose;
  }): Promise<User>;
  updateUserRole(userId: string, role: string): Promise<void>;
  deleteUser(userId: string, requester: User): Promise<void>;
  listPendingAccountAccessRecoveryApprovals(actorUserId: string): Promise<AccountAccessRecoveryStatusResult[]>;
  approveAccountAccessRecoveryRequest(requestId: string, actorUserId: string, ip: string, userAgent: string): Promise<void>;
  rejectAccountAccessRecoveryRequest(requestId: string, actorUserId: string, reason: string | undefined, ip: string, userAgent: string): Promise<void>;
  getAllowedUsers(): Promise<AllowedUser[]>;
  addAllowedUser(email: string, addedBy: string): Promise<void>;
  removeAllowedUser(email: string): Promise<void>;
}
