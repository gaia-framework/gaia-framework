import { MsEntraUserRegistrationDto, UserRegistrationDto } from "../../../../core/application/dtos/users/responses/UserDto.js";
import type { ProviderIdentityNamespace } from '../models/UserIdentity.js';
import { ServicePurpose, User, UserType } from "../models/User.js";
import { UserAuthenticator } from '../models/UserAuthenticator.js';
import { UserIdentity } from "../models/UserIdentity.js";
import { AccountAccessRecoveryRequest, AccountAccessRecoveryStatus } from '../models/AccountAccessRecoveryRequest.js';
import { DuplicateAccountSummary } from '../ports/repositories/UserRepository.js';
import type { AssuranceLevel, AssuranceMethod } from '../../../../core/domain/models/Assurance.js';
import type { DatabaseTransactionContext } from '../../../../shared/persistence/DatabaseUnitOfWork.js';

export interface RequestAccountDeletionInput {
  currentPassword?: string;
  verificationToken?: string;
  passkeyVerificationToken?: string;
  totpVerificationToken?: string;
  confirmationText: string;
  authType?: 'apiKey' | 'bearer';
  authIssuedAt?: Date;
  sessionLevel?: AssuranceLevel;
  satisfiedMethods?: AssuranceMethod[];
  satisfiedLevels?: AssuranceLevel[];
}

export interface RequestAccountDeletionResult {
  scheduledFor: Date;
}

export interface ResolveDuplicateAccountInput {
  currentPassword?: string;
  verificationToken?: string;
  passkeyVerificationToken?: string;
  totpVerificationToken?: string;
  confirmationText: string;
  authType?: 'apiKey' | 'bearer';
  authIssuedAt?: Date;
  sessionLevel?: AssuranceLevel;
  satisfiedMethods?: AssuranceMethod[];
  satisfiedLevels?: AssuranceLevel[];
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
  authType?: 'apiKey' | 'bearer';
  authIssuedAt?: Date;
  sessionLevel?: AssuranceLevel;
  satisfiedMethods?: AssuranceMethod[];
  satisfiedLevels?: AssuranceLevel[];
}

export interface SelfServiceActionVerificationInput {
  currentPassword?: string;
  verificationToken?: string;
  passkeyVerificationToken?: string;
  totpVerificationToken?: string;
  authType?: 'apiKey' | 'bearer';
  authIssuedAt?: Date;
  sessionLevel?: AssuranceLevel;
  satisfiedMethods?: AssuranceMethod[];
  satisfiedLevels?: AssuranceLevel[];
}

export interface RequestAccountAccessRecoveryInput {
  email: string;
  recoveryType: 'lost_password' | 'lost_passkey' | 'lost_totp' | 'lost_all_factors' | 'federated_access_lost';
}

export interface AccountAccessRecoveryStatusResult {
  requestId: string;
  userId: string;
  email: string;
  recoveryType: AccountAccessRecoveryRequest['recoveryType'];
  status: AccountAccessRecoveryStatus;
  requiresAdminApproval: boolean;
  availableAt: Date;
  expiresAt: Date;
  createdAt: Date;
  emailVerifiedAt?: Date | null;
  approvedAt?: Date | null;
  rejectedAt?: Date | null;
  rejectionReason?: string | null;
  canceledAt?: Date | null;
  lockedUntil?: Date | null;
  completedAt?: Date | null;
  replacementToken?: string | null;
}

export interface LinkIdentityInput {
  provider: string;
  providerNamespace?: ProviderIdentityNamespace;
  providerUserId: string;
  providerUsername?: string;
  providerDisplayName?: string;
  email?: string;
  passwordHash?: string;
  verifiedAt?: Date;
}

export interface IdentityLinkResult {
  identity: UserIdentity;
  outcome: 'linked' | 'already_linked';
}

export interface UserService {
  registerUser(dto: UserRegistrationDto, ip: string, userAgent: string): Promise<User>;
  registerAppleUser(providerUserId: string, email?: string | null, name?: string): Promise<User>;
  registerMsEntraUser(dto: MsEntraUserRegistrationDto): Promise<User>;
  registerGoogleUser(providerUserId: string, email: string, name: string | undefined, recoveryEmailAuthoritative: boolean, ip?: string, userAgent?: string): Promise<User>;
  addEmailSignInMethod(userId: string, email: string, password: string, ip: string, userAgent: string): Promise<UserIdentity>;
  updateProfileName(userId: string, name: string): Promise<User>;
  confirmEmail(token: string): Promise<void>;
  verifyAccountEmailChange(
    userId: string,
    input: SelfServiceActionVerificationInput,
    ip: string,
    userAgent: string,
  ): Promise<void>;
  validateUser(email: string, password: string): Promise<User | null>;
  validateUserByEmail(email: string, password: string): Promise<User | null>;
  findByUserId(userId: string): Promise<User | null>;
  findByProviderId(provider: any, providerId: any): Promise<User | null>;
  findLinkedExternalUser(provider: string, providerUserId: string): Promise<User | null>;
  findIdentityByProviderUserId(provider: string, providerUserId: string): Promise<UserIdentity | null>;
  findIdentityByProviderEmail(provider: string, email: string): Promise<UserIdentity | null>;
  getUserAuthenticators(userId: string): Promise<UserAuthenticator[]>;
  updateAuthenticatorNickname(userId: string, authenticatorId: string, nickname?: string): Promise<void>;
  revokeUserAuthenticator(userId: string, authenticatorId: string, ip?: string, userAgent?: string): Promise<void>;
  findByRole(role: string): Promise<User[] | null>;
  findByEmail(email: string): Promise<User | null>;
  updateUser(user: User): Promise<void>;
  resolveExternalUser(provider: any, providerId: any, providerUsername: string): Promise<User>;
  getUserProviderSummaries(): Promise<Pick<UserIdentity, 'userId' | 'provider'>[]>;
  getUserIdentities(userId: string): Promise<UserIdentity[]>;
  unlinkIdentity(userId: string, identityId: string): Promise<void>;
  linkIdentity(userId: string, identity: LinkIdentityInput, transaction?: DatabaseTransactionContext): Promise<UserIdentity>;
  linkIdentityWithOutcome(
    userId: string,
    identity: LinkIdentityInput,
    transaction?: DatabaseTransactionContext,
  ): Promise<IdentityLinkResult>;
  claimExternalIdentity(userId: string, identity: {
    provider: string;
    providerUserId: string;
    providerUsername?: string;
    providerDisplayName?: string;
    email?: string;
    verifiedAt?: Date;
  }): Promise<UserIdentity>;
  updateUserRole(userId: string, role: string): Promise<void>;
  getUsers(): Promise<User[]>;
  getActiveBotServiceUserIds(): Promise<string[]>;
  createUser(options: {
    email?: string;
    name: string;
    provider: string;
    role: string;
    createdBy: string;
    type: UserType;
    servicePurpose?: ServicePurpose;
  }, ip?: string, userAgent?: string): Promise<User>;
  deleteUser(userId: string): Promise<void>;
  requestAccountDeletion(userId: string, input: RequestAccountDeletionInput, ip: string, userAgent: string): Promise<RequestAccountDeletionResult>;
  requestAccountAccessRecovery(input: RequestAccountAccessRecoveryInput, ip: string, userAgent: string): Promise<void>;
  getAccountAccessRecoveryStatus(token: string, ip: string, userAgent: string): Promise<AccountAccessRecoveryStatusResult>;
  completeAccountAccessRecovery(token: string, newPassword: string, ip: string, userAgent: string): Promise<void>;
  cancelAccountAccessRecovery(token: string, ip: string, userAgent: string): Promise<void>;
  listPendingAccountAccessRecoveryApprovals(actorUserId: string): Promise<AccountAccessRecoveryStatusResult[]>;
  approveAccountAccessRecoveryRequest(requestId: string, actorUserId: string, ip: string, userAgent: string): Promise<void>;
  rejectAccountAccessRecoveryRequest(requestId: string, actorUserId: string, reason: string | undefined, ip: string, userAgent: string): Promise<void>;
  recoverAccount(token: string, ip: string, userAgent: string): Promise<void>;
  resendAccountRecoveryEmail(email: string, ip: string, userAgent: string): Promise<void>;
  getDuplicateAccountSummary(userId: string): Promise<DuplicateAccountSummary>;
  resolveDuplicateAccount(userId: string, input: ResolveDuplicateAccountInput, ip: string, userAgent: string): Promise<{ summary: DuplicateAccountSummary }>;
  changePassword(userId: string, input: ChangePasswordInput, ip: string, userAgent: string): Promise<void>;
  updatePassword(userId: string, newPassword: string): Promise<void>;
  processAccountAccessRecoveryEffects(limit?: number, abortSignal?: AbortSignal): Promise<number>;
}
