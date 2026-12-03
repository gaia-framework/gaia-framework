import { inject, injectable } from "inversify";
import { AllowedUserAppService } from "../../../auth/application/services/access-control/AllowedUserAppService.js";
import { ApiKeyAppService } from "../../../auth/application/services/api-keys/ApiKeyAppService.js";
import { AllowedUser } from "../../../auth/domain/models/AllowedUser.js";
import AuthTypes from "../../../auth/infrastructure/di/types.js";
import { UserAppService } from "../../../user/application/services/UserAppService.js";
import UserTypes from "../../../user/infrastructure/di/types.js";
import {
  AdminAppService,
  type BotServiceCredentialResult,
  type BotServiceSummary,
  type AdminUserSummary,
  type ExternalUserLookupResult,
} from "./AdminAppService.js";
import { ServicePurpose, User, UserType } from "../../../user/domain/models/User.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { LoggerService } from "../../../../main.js";
import { AccountAccessRecoveryStatusResult } from '../../../user/domain/services/UserService.js';
import { BOT_API_KEY_CAPABILITIES } from '../../../auth/domain/models/ApiKey.js';
import type { BotServiceCredentialStore } from '../ports/BotServiceCredentialStore.js';
import AdminTypes from '../../infrastructure/di/types.js';
import { randomUUID } from 'node:crypto';

@injectable()
export class AdminAppServiceImpl implements AdminAppService {
  constructor(
    @inject(UserTypes.UserAppService) private readonly userAppService: UserAppService,
    @inject(AuthTypes.ApiKeyAppService) private readonly apiKeyAppService: ApiKeyAppService,
    @inject(AuthTypes.AllowedUserAppService) private readonly allowedUserAppService: AllowedUserAppService,
    @inject(AdminTypes.BotServiceCredentialStore) private readonly botServiceCredentialStore: BotServiceCredentialStore,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService
  ) {
  }

  async updateUserRole(userId: string, role: string): Promise<void> {
    try {
      await this.userAppService.updateUserRole(userId, role);
    } catch (error) {
      this.loggerService.error("Error updating user role:", error);
      throw error;
    }
  }

  async getUsers(): Promise<AdminUserSummary[]> {
    try {
      const [users, identities] = await Promise.all([
        this.userAppService.getUsers(),
        this.userAppService.getUserProviderSummaries(),
      ]);
      const providersByUser = new Map<string, Set<string>>();
      for (const identity of identities) {
        const providers = providersByUser.get(identity.userId) ?? new Set<string>();
        providers.add(identity.provider);
        providersByUser.set(identity.userId, providers);
      }
      return users.map(user => ({
        id: user.id, name: user.name, email: user.email, role: user.role,
        status: user.status, type: user.type, servicePurpose: user.servicePurpose,
        createdAt: user.createdAt, updatedAt: user.updatedAt, createdBy: user.createdBy,
        providers: [...(providersByUser.get(user.id) ?? [])].sort((left, right) => left.localeCompare(right)),
      }));
    } catch (error) {
      this.loggerService.error("Error fetching users:", error);
      throw error;
    }
  }

  async getApiKeys() {
    try {
      const apiKeys = await this.apiKeyAppService.listAllApiKeys();
      return apiKeys;
    } catch (error) {
      this.loggerService.error("Error fetching API keys:", error);
      throw error;
    }
  }

  async createApiKey(options: {
    userId: string;
    name: string;
    createdBy: string;
  }): Promise<string> {
    try {
      const owner = (await this.userAppService.getUsers()).find(user => user.id === options.userId);
      if (!owner) throw new Error('API key owner not found');
      if (owner.type === 'service' && owner.servicePurpose === 'bot') {
        throw new Error('Bot service credentials must use the fixed bot capability preset');
      }
      const result = await this.apiKeyAppService.createApiKey(options);
      return result.secret;
    } catch (error) {
      this.loggerService.error("Error creating API key:", error);
      throw error;
    }
  }

  async getUser(userId: string): Promise<User | null> {
    return this.userAppService.findByUserId(userId);
  }

  async getBotServices(): Promise<BotServiceSummary[]> {
    const [users, apiKeys] = await Promise.all([
      this.userAppService.getUsers(),
      this.apiKeyAppService.listAllApiKeys(),
    ]);
    return users
      .filter(user => user.type === 'service' && user.servicePurpose === 'bot')
      .map(service => ({
        service: {
          id: service.id,
          name: service.name,
          type: service.type,
          servicePurpose: service.servicePurpose,
          status: service.status,
          createdAt: service.createdAt,
          updatedAt: service.updatedAt,
        },
        credentials: apiKeys
          .filter(key => key.userId === service.id)
          .map(key => ({
            id: key.id,
            userId: key.userId,
            name: key.name,
            createdAt: key.createdAt,
            lastUsedAt: key.lastUsedAt,
            revokedAt: key.revokedAt,
            authorizationMode: key.authorizationMode,
            capabilities: key.capabilities,
          })),
      }));
  }

  async provisionBotService(name: string, createdBy: string): Promise<BotServiceCredentialResult> {
    const now = new Date();
    const service: User = {
      id: randomUUID(),
      name: name.trim(),
      role: 'user',
      createdBy,
      type: 'service',
      servicePurpose: 'bot',
      status: 'active',
      createdAt: now,
      updatedAt: now,
      stateVersion: 0,
    };
    const credential = await this.apiKeyAppService.prepareApiKeyCredential({
      userId: service.id,
      name: `${name.trim()} bot service`,
      createdBy,
      authorizationMode: 'scoped',
      capabilities: [...BOT_API_KEY_CAPABILITIES],
    });
    await this.botServiceCredentialStore.provision(service, credential.apiKey);
    return this.toBotServiceCredential(service, credential.apiKey.id, credential.apiKey.name, credential.secret);
  }

  async rotateBotServiceKey(serviceUserId: string, keyId: string, createdBy: string): Promise<BotServiceCredentialResult> {
    const service = (await this.userAppService.getUsers()).find(user => user.id === serviceUserId);
    if (service?.status !== 'active' || service.type !== 'service' || service.servicePurpose !== 'bot') {
      throw new Error('Bot service not found');
    }
    const currentKey = (await this.apiKeyAppService.listAllApiKeys()).find(key => key.id === keyId);
    if (currentKey?.userId !== service.id || currentKey.authorizationMode !== 'scoped') {
      throw new Error('Bot service key not found');
    }

    const credential = await this.apiKeyAppService.prepareApiKeyCredential({
      userId: service.id,
      name: currentKey.name,
      createdBy,
      authorizationMode: 'scoped',
      capabilities: [...BOT_API_KEY_CAPABILITIES],
    });
    await this.botServiceCredentialStore.rotate(service.id, currentKey.id, credential.apiKey);
    return this.toBotServiceCredential(service, credential.apiKey.id, credential.apiKey.name, credential.secret);
  }

  async revokeApiKey(keyId: string): Promise<void> {
    await this.apiKeyAppService.revokeApiKeyAsAdmin(keyId);
  }

  async deleteBotService(serviceUserId: string, requester: User): Promise<void> {
    const service = await this.userAppService.findByUserId(serviceUserId);
    if (service?.type !== 'service' || service.servicePurpose !== 'bot') {
      throw new Error('Bot service not found');
    }
    await this.deleteUser(serviceUserId, requester);
  }

  private toBotServiceCredential(service: User, id: string, name: string, secret: string): BotServiceCredentialResult {
    return {
      service: {
        id: service.id,
        name: service.name,
        type: service.type,
        servicePurpose: service.servicePurpose,
        status: service.status,
      },
      apiKey: {
        id,
        name,
        authorizationMode: 'scoped',
        capabilities: [...BOT_API_KEY_CAPABILITIES],
        secret,
      },
    };
  }

  async createUser(options: {
    email?: string;
    name: string;
    provider: string;
    role: string;
    createdBy: string;
    type: UserType;
    servicePurpose?: ServicePurpose;
  }): Promise<User> {
    try {
      if (options.type === 'service' && options.servicePurpose === 'bot') {
        throw new Error('Bot services must be provisioned with the fixed bot capability preset');
      }
      return await this.userAppService.createUser(options);
    } catch (error) {
      this.loggerService.error("Error creating user:", error);
      throw error;
    }
  }

  async deleteUser(userId: string, requester: User): Promise<void> {
    const users = await this.userAppService.getUsers();
    const user = users.find(user => user.id === userId);
    if (!user) {
      throw new Error("User not found");
    }

    if (user.role === "owner" && requester.role !== "owner") {
      throw new Error("Only the owner can delete another owner");
    }

    if (user.role === "owner" && userId === requester.id) {
      throw new Error("Owner cannot delete themselves");
    }

    if (requester.role === "user") {
      throw new Error("User cannot delete another user");
    }

    if (user.type === 'service' && user.servicePurpose === 'bot') {
      const deleted = await this.botServiceCredentialStore.deleteService(userId);
      if (!deleted) throw new Error('Bot service not found');
    } else {
      await this.userAppService.deleteUser(userId);
    }
  }

  async listPendingAccountAccessRecoveryApprovals(actorUserId: string): Promise<AccountAccessRecoveryStatusResult[]> {
    return this.userAppService.listPendingAccountAccessRecoveryApprovals(actorUserId);
  }

  async approveAccountAccessRecoveryRequest(requestId: string, actorUserId: string, ip: string, userAgent: string): Promise<void> {
    await this.userAppService.approveAccountAccessRecoveryRequest(requestId, actorUserId, ip, userAgent);
  }

  async rejectAccountAccessRecoveryRequest(requestId: string, actorUserId: string, reason: string | undefined, ip: string, userAgent: string): Promise<void> {
    await this.userAppService.rejectAccountAccessRecoveryRequest(requestId, actorUserId, reason, ip, userAgent);
  }

  async resolveExternalUser(provider: any, providerUserId: any, username: string) {
    try {
      const user: User = await this.userAppService.resolveExternalUser(provider, providerUserId, username);
      return user;
    } catch (error) {
      this.loggerService.error("Error resolving external user:", error);
      throw error;
    }
  }

  async lookupExternalUser(provider: string, providerUserId: string): Promise<ExternalUserLookupResult> {
    try {
      const user = await this.userAppService.findLinkedExternalUser(provider, providerUserId);
      return user ? { linked: true, user: { id: user.id } } : { linked: false };
    } catch (error) {
      this.loggerService.error("Error looking up external user:", error);
      throw error;
    }
  }

  async getAllowedUsers(): Promise<AllowedUser[]> {
    return this.allowedUserAppService.listAllowed();
  }

  async addAllowedUser(email: string, addedBy: string): Promise<void> {
    await this.allowedUserAppService.allowEmail(email, addedBy);
  }

  async removeAllowedUser(email: string): Promise<void> {
    await this.allowedUserAppService.removeEmail(email);
  }
}
