import { inject, injectable } from 'inversify';
import { MsEntraUserRegistrationDto } from '../../../../core/application/dtos/users/responses/UserDto.js';
import { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { UserService } from '../../domain/services/UserService.js';
import UserTypes from '../../infrastructure/di/types.js';
import { UserRegistrationDto } from '../dtos/requests/UserRegistrationDto.js';
import { UserAppService } from './UserAppService.js';
import { UserAuthenticator } from '../../domain/models/UserAuthenticator.js';
import { ServicePurpose, User, UserType } from '../../domain/models/User.js';
import { UserIdentity } from '../../domain/models/UserIdentity.js';
import { DuplicateAccountSummary } from '../../domain/ports/repositories/UserRepository.js';
import { AccountAccessRecoveryStatusResult, ChangePasswordInput, RequestAccountAccessRecoveryInput, RequestAccountDeletionInput, RequestAccountDeletionResult, ResolveDuplicateAccountInput } from '../../domain/services/UserService.js';
import type { UserInstructionService } from '../../../../shared/application/services/users/UserInstructionService.js';
import { SharedTypes } from '../../../../shared/di/types.js';
import { toUserInstructionsResponseDto, type UserInstructionsResponseDto } from '../dtos/responses/UserInstructionsResponseDto.js';

@injectable()
export class UserAppServiceImpl implements UserAppService {
  constructor(
    @inject(UserTypes.UserService) private readonly userService: UserService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(SharedTypes.UserInstructionService) private readonly userInstructionService: UserInstructionService,
  ) {
  }

  async registerUser(dto: UserRegistrationDto, ip: string, userAgent: string): Promise<User> {
    this.loggerService.info(`Registering User: ${dto.email}`);
    return this.userService.registerUser(dto, ip, userAgent);
  }

  async registerMsEntraUser(dto: MsEntraUserRegistrationDto): Promise<User> {
    return this.userService.registerMsEntraUser(dto);
  }

  async registerAppleUser(providerUserId: string, email?: string | null, name?: string): Promise<string> {
    const user = await this.userService.registerAppleUser(providerUserId, email, name);
    return user.id;
  }

  async addEmailSignInMethod(userId: string, email: string, password: string, ip: string, userAgent: string): Promise<UserIdentity> {
    this.loggerService.info(`Adding email sign-in method for user ${userId}`);
    return this.userService.addEmailSignInMethod(userId, email, password, ip, userAgent);
  }

  async updateProfileName(userId: string, name: string): Promise<User> {
    this.loggerService.info(`Updating profile name for user ${userId}`);
    return this.userService.updateProfileName(userId, name);
  }

  async confirmEmail(token: string): Promise<void> {
    await this.userService.confirmEmail(token);
  }

  async resolveExternalUser(provider: any, providerId: any, providerUsername: string) {
    return await this.userService.resolveExternalUser(provider, providerId, providerUsername);
  }

  async findLinkedExternalUser(provider: string, providerUserId: string): Promise<User | null> {
    return this.userService.findLinkedExternalUser(provider, providerUserId);
  }

  async findByUserId(userId: string): Promise<User | null> {
    return this.userService.findByUserId(userId);
  }

  async getUserProviderSummaries(): Promise<Pick<UserIdentity, 'userId' | 'provider'>[]> {
    return this.userService.getUserProviderSummaries();
  }

  async getUserIdentities(userId: string): Promise<UserIdentity[]> {
    return this.userService.getUserIdentities(userId);
  }

  async getUserAuthenticators(userId: string): Promise<UserAuthenticator[]> {
    return this.userService.getUserAuthenticators(userId);
  }

  async updateAuthenticatorNickname(userId: string, authenticatorId: string, nickname?: string): Promise<void> {
    await this.userService.updateAuthenticatorNickname(userId, authenticatorId, nickname);
  }

  async unlinkIdentity(userId: string, identityId: string): Promise<void> {
    await this.userService.unlinkIdentity(userId, identityId);
  }

  async revokeUserAuthenticator(userId: string, authenticatorId: string, ip?: string, userAgent?: string): Promise<void> {
    await this.userService.revokeUserAuthenticator(userId, authenticatorId, ip, userAgent);
  }

  async findByRole(role: string): Promise<User[] | null> {
    return await this.userService.findByRole(role);
  }

  async updateUserRole(userId: string, role: string): Promise<void> {
    this.loggerService.info(`Updating user ${userId} to role ${role}`);
    await this.userService.updateUserRole(userId, role);
  }

  async getUsers(): Promise<User[]> {
    return await this.userService.getUsers();
  }

  async registerGoogleUser(
    providerUserId: string,
    email: string,
    name: string | undefined,
    recoveryEmailAuthoritative: boolean,
    ip?: string,
    userAgent?: string,
  ): Promise<string> {
    const user = await this.userService.registerGoogleUser(
      providerUserId,
      email,
      name,
      recoveryEmailAuthoritative,
      ip,
      userAgent,
    );
    return user.id;
  }

  async getActiveBotServiceUserIds(): Promise<string[]> {
    return await this.userService.getActiveBotServiceUserIds();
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
      return await this.userService.createUser(options);
    } catch (error: any) {
      this.loggerService.error(`Error creating user: ${error.message}`);
      throw error;
    }
  }

  async deleteUser(userId: string): Promise<void> {
    await this.userService.deleteUser(userId);
  }

  async requestAccountDeletion(userId: string, input: RequestAccountDeletionInput, ip: string, userAgent: string): Promise<RequestAccountDeletionResult> {
    return this.userService.requestAccountDeletion(userId, input, ip, userAgent);
  }

  async requestAccountAccessRecovery(input: RequestAccountAccessRecoveryInput, ip: string, userAgent: string): Promise<void> {
    await this.userService.requestAccountAccessRecovery(input, ip, userAgent);
  }

  async getAccountAccessRecoveryStatus(token: string, ip: string, userAgent: string): Promise<AccountAccessRecoveryStatusResult> {
    return this.userService.getAccountAccessRecoveryStatus(token, ip, userAgent);
  }

  async completeAccountAccessRecovery(token: string, newPassword: string, ip: string, userAgent: string): Promise<void> {
    await this.userService.completeAccountAccessRecovery(token, newPassword, ip, userAgent);
  }

  async cancelAccountAccessRecovery(token: string, ip: string, userAgent: string): Promise<void> {
    await this.userService.cancelAccountAccessRecovery(token, ip, userAgent);
  }

  async listPendingAccountAccessRecoveryApprovals(actorUserId: string): Promise<AccountAccessRecoveryStatusResult[]> {
    return this.userService.listPendingAccountAccessRecoveryApprovals(actorUserId);
  }

  async approveAccountAccessRecoveryRequest(requestId: string, actorUserId: string, ip: string, userAgent: string): Promise<void> {
    await this.userService.approveAccountAccessRecoveryRequest(requestId, actorUserId, ip, userAgent);
  }

  async rejectAccountAccessRecoveryRequest(requestId: string, actorUserId: string, reason: string | undefined, ip: string, userAgent: string): Promise<void> {
    await this.userService.rejectAccountAccessRecoveryRequest(requestId, actorUserId, reason, ip, userAgent);
  }

  async recoverAccount(token: string, ip: string, userAgent: string): Promise<void> {
    await this.userService.recoverAccount(token, ip, userAgent);
  }

  async resendAccountRecoveryEmail(email: string, ip: string, userAgent: string): Promise<void> {
    await this.userService.resendAccountRecoveryEmail(email, ip, userAgent);
  }

  async getDuplicateAccountSummary(userId: string): Promise<DuplicateAccountSummary> {
    return this.userService.getDuplicateAccountSummary(userId);
  }

  async resolveDuplicateAccount(userId: string, input: ResolveDuplicateAccountInput, ip: string, userAgent: string): Promise<{ summary: DuplicateAccountSummary }> {
    return this.userService.resolveDuplicateAccount(userId, input, ip, userAgent);
  }

  async changePassword(userId: string, input: ChangePasswordInput, ip: string, userAgent: string): Promise<void> {
    await this.userService.changePassword(userId, input, ip, userAgent);
  }

  async getCustomInstructions(userId: string): Promise<UserInstructionsResponseDto> {
    return toUserInstructionsResponseDto(await this.userInstructionService.get(userId));
  }

  async replaceCustomInstructions(userId: string, instructions: string | null): Promise<UserInstructionsResponseDto> {
    return toUserInstructionsResponseDto(await this.userInstructionService.replace(userId, instructions));
  }
}
