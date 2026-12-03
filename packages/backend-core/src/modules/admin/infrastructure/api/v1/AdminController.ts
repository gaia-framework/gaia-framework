import { inject, injectable } from "inversify";
import AdminTypes from "../../di/types.js";
import { AdminAppService } from "../../../application/services/AdminAppService.js";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import { UpdateUserRoleRequestSchema } from "./requests/UpdateUserRoleRequestSchema.js";
import { CreateApiKeyRequestSchema, } from "./requests/CreateApiKeyRequestSchema.js";
import { CreateUserRequestSchema } from "./requests/CreateUserRequestSchema.js";
import { ResolveExternalUserRequestSchema } from "./requests/ResolveExternalUserRequestSchema.js";
import { LookupExternalUserRequestSchema } from "./requests/LookupExternalUserRequestSchema.js";
import { AllowedUserRequestSchema } from "./requests/AllowedUserRequestSchema.js";
import { AllowedUserDto } from "../../../application/dtos/requests/AllowedUserDto.js";
import { CreateApiKeyDto } from "../../../application/dtos/requests/CreateApiKeyDto.js";
import { CreateUserDto } from "../../../application/dtos/requests/CreateUserDto.js";
import { ResolveExternalUserRequestDto } from "../../../application/dtos/requests/ResolveExternalUserRequestDto.js";
import { UpdateUserRoleDto } from "../../../application/dtos/requests/UpdateUserRoleDto.js";
import { Request, Response } from "express";
import { AuthenticatedRequest } from "../../../../../shared/types/authTypes.js";
import { User } from "../../../../user/domain/models/User.js";
import { AllowedUser } from "../../../../auth/domain/models/AllowedUser.js";
import {
  AssuranceAction,
  AssuranceContext,
  AssuranceChallengeDetails,
  AssuranceEvaluationResult,
  deriveAssurancePrincipalClass,
} from '../../../../../core/domain/models/Assurance.js';
import { AssuranceEvaluationService } from '../../../../../core/domain/ports/services/assurance/AssuranceEvaluationService.js';
import { ConfigService } from '@gaia-framework/config';
import { AuthTokenAppService } from '../../../../auth/application/services/tokens/AuthTokenAppService.js';
import AuthTypes from '../../../../auth/infrastructure/di/types.js';
import { z } from 'zod';
import crypto from 'node:crypto';
import { SharedTypes } from '../../../../../shared/di/types.js';
import type { OperationsStatusService } from '../../../../../shared/interfaces/OperationsStatusService.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

const PASSKEY_VERIFICATION_HEADER = 'x-passkey-verification-token';

const RejectRecoveryRequestSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

const CreateBotServiceRequestSchema = z.object({
  name: z.string().trim().min(1).max(80),
}).strict();

const RotateBotServiceKeyRequestSchema = z.object({
  keyId: z.string().uuid(),
}).strict();

@injectable()
export class AdminController {
  constructor(
    @inject(AdminTypes.AdminAppService) private readonly adminAppService: AdminAppService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.AssuranceEvaluationService) private readonly assuranceEvaluationService: AssuranceEvaluationService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(AuthTypes.AuthTokenAppService) private readonly authTokenAppService: AuthTokenAppService,
    @inject(SharedTypes.OperationsStatusService) private readonly operationsStatusService: OperationsStatusService,
  ) {
  }

  async updateUserRole(req: AuthenticatedRequest, res: Response): Promise<void> {
    const parseResult = UpdateUserRoleRequestSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error });
      return;
    }

    try {
      const userIdParam = req.params.id as string;
      const { role } = parseResult.data as UpdateUserRoleDto;

      if (!await this.requireAssuranceOrPasskeyVerification(
        req,
        res,
        'admin_role_change',
        'API keys cannot be used for role changes.',
        'Additional verification is required before changing user roles.',
        this.getPasskeyVerificationToken(req),
      )) {
        return;
      }

      await this.adminAppService.updateUserRole(userIdParam, role);
      res.status(200).send("User role updated successfully");
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      this.loggerService.error("Error updating user role:", error);
      res.status(500).send("Internal Server Error");
    }
  }

  async getUsers(_: any, res: Response): Promise<void> {
    try {
      const users: User[] = await this.adminAppService.getUsers();
      res.status(200).json(users);
    } catch (error) {
      this.loggerService.error("Error getting users:", error);
      res.status(500).send("Internal Server Error");
    }
  }

  async listApiKeys(_: any, res: Response): Promise<void> {
    try {
      const apiKeys = await this.adminAppService.getApiKeys();
      res.status(200).json(apiKeys);
    } catch (error) {
      this.loggerService.error("Error getting API keys:", error);
      res.status(500).send("Internal Server Error");
    }
  }

  async createApiKey(req: AuthenticatedRequest, res: Response): Promise<void> {
    const parseResult = CreateApiKeyRequestSchema.safeParse(req.body);
    const createdBy = req.userId;

    if (!createdBy) {
      res.status(401).json({ error: "Unauthorized: Missing userId" });
      return;
    }

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error });
      return;
    }

    try {
      if (!await this.requireAssuranceOrPasskeyVerification(
        req,
        res,
        'admin_credential_management',
        'API keys cannot be used to create admin API keys.',
        'A phishing-resistant session is required before creating admin API keys.',
        this.getPasskeyVerificationToken(req),
      )) {
        return;
      }

      const { userId, name } = parseResult.data as CreateApiKeyDto;
      const apiKey: string = await this.adminAppService.createApiKey({
        userId,
        name,
        createdBy: createdBy
      });
      res.status(201).json({ apiKey });
    } catch (error) {
      this.loggerService.error("Error creating API key:", error);
      res.status(500).send("Internal Server Error");
    }
  }

  async getUser(req: Request, res: Response): Promise<void> {
    const user = await this.adminAppService.getUser(req.params.id as string);
    if (!user) {
      res.status(404).json({ error: 'User not found', code: 'not_found' });
      return;
    }
    res.status(200).json(user);
  }

  getCredentialVerification(req: AuthenticatedRequest, res: Response): void {
    const assurance = this.assuranceEvaluationService.evaluate('admin_credential_management', this.sessionAssuranceContext(req), 'preview');
    if (assurance.reason === 'api_key_disallowed') {
      this.sendAssuranceRequired(res, assurance, 'Interactive administrator sign-in is required.');
      return;
    }

    res.json({
      requiredLevel: assurance.enabled ? assurance.requiredLevel : null,
      satisfied: assurance.satisfied,
      maxAgeMinutes: this.configService.getOptionalNumber('auth.assurance.recentAuthMaxAgeMinutes') ?? 15,
    });
  }

  async listBotServices(_: Request, res: Response): Promise<void> {
    res.status(200).json(await this.adminAppService.getBotServices());
  }

  async getOperationsStatus(_: Request, res: Response): Promise<void> {
    res.status(200).json(await this.operationsStatusService.getStatus());
  }

  async createBotService(req: AuthenticatedRequest, res: Response): Promise<void> {
    const parsed = CreateBotServiceRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }
    if (!req.userId || !await this.requireAssuranceOrPasskeyVerification(
      req,
      res,
      'admin_credential_management',
      'API keys cannot provision bot services.',
      'A phishing-resistant session is required before provisioning bot services.',
      this.getPasskeyVerificationToken(req),
    )) return;

    try {
      const result = await this.adminAppService.provisionBotService(parsed.data.name, req.userId);
      res.status(201).json(result);
    } catch {
      this.loggerService.error('Bot service provisioning failed');
      res.status(500).json({ error: 'Bot service provisioning failed' });
    }
  }

  async rotateBotServiceKey(req: AuthenticatedRequest, res: Response): Promise<void> {
    const parsed = RotateBotServiceKeyRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }
    if (!req.userId || !await this.requireAssuranceOrPasskeyVerification(
      req,
      res,
      'admin_credential_management',
      'API keys cannot rotate bot service credentials.',
      'A phishing-resistant session is required before rotating bot service credentials.',
      this.getPasskeyVerificationToken(req),
    )) return;

    try {
      const result = await this.adminAppService.rotateBotServiceKey(req.params.id as string, parsed.data.keyId, req.userId);
      res.status(201).json(result);
    } catch {
      this.loggerService.error('Bot service key rotation failed');
      res.status(404).json({ error: 'Bot service or key not found' });
    }
  }

  async deleteBotService(req: AuthenticatedRequest, res: Response): Promise<void> {
    const requester = req.user;
    if (!requester || !await this.requireAssuranceOrPasskeyVerification(
      req,
      res,
      'admin_user_deletion',
      'API keys cannot delete bot services.',
      'Additional verification is required before deleting a bot service.',
      this.getPasskeyVerificationToken(req),
    )) return;

    try {
      await this.adminAppService.deleteBotService(req.params.id as string, requester);
      res.status(204).send();
    } catch {
      res.status(404).json({ error: 'Bot service not found', code: 'not_found' });
    }
  }

  async revokeApiKey(req: AuthenticatedRequest, res: Response): Promise<void> {
    if (!await this.requireAssuranceOrPasskeyVerification(
      req,
      res,
      'admin_credential_management',
      'API keys cannot revoke service credentials.',
      'A phishing-resistant session is required before revoking service credentials.',
      this.getPasskeyVerificationToken(req),
    )) return;
    try {
      await this.adminAppService.revokeApiKey(req.params.id as string);
      res.status(204).send();
    } catch {
      res.status(404).json({ error: 'API key not found' });
    }
  }

  async createUser(req: AuthenticatedRequest, res: Response) {
    const parseResult = CreateUserRequestSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error });
      return;
    }

    try {
      const { email, role, provider, name, type, servicePurpose } = parseResult.data as CreateUserDto;
      const createdBy = req.userId;

      if (!createdBy) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      if (role === "owner") {
        res.status(400).send("Cannot create user with owner role");
        return;
      }

      if (role !== 'user') {
        if (!await this.requireAssuranceOrPasskeyVerification(
          req,
          res,
          'admin_role_change',
          'API keys cannot be used to create privileged users.',
          'Additional verification is required before assigning a privileged role.',
          this.getPasskeyVerificationToken(req),
        )) {
          return;
        }
      }

      await this.adminAppService.createUser({
        email,
        role,
        provider,
        name,
        createdBy,
        type,
        servicePurpose,
      });
      res.status(201).send("User created successfully");
    } catch (error) {
      this.loggerService.error("Error creating user:", error);
      res.status(500).send("Internal Server Error");
    }
  }

  async resolveExternalUser(req: Request, res: Response) {
    const parseResult = ResolveExternalUserRequestSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error });
      return;
    }

    try {
      const { provider, providerUserId, username } = parseResult.data as ResolveExternalUserRequestDto;

      this.loggerService.warn("Admin: resolveExternalUser called", {
        provider,
        endpoint: 'external-user-resolutions',
      });

      const foundUser: User = await this.adminAppService.resolveExternalUser(provider, providerUserId, username);
      this.loggerService.warn("Admin: resolveExternalUser completed", {
        provider,
        endpoint: 'external-user-resolutions',
        outcome: 'resolved',
      });
      res.status(200).json(foundUser);
    } catch (error) {
      this.loggerService.error("Error resolving external user:", error);
      res.status(500).send("Internal Server Error");
    }
  }

  async lookupExternalUser(req: Request, res: Response) {
    const parseResult = LookupExternalUserRequestSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error });
      return;
    }

    try {
      const { provider, providerUserId } = parseResult.data;

      this.loggerService.info("Admin: lookupExternalUser called", {
        provider,
        endpoint: 'external-user-lookups',
      });

      const result = await this.adminAppService.lookupExternalUser(provider, providerUserId);
      this.loggerService.info("Admin: lookupExternalUser completed", {
        provider,
        endpoint: 'external-user-lookups',
        outcome: result.linked ? 'linked' : 'not_linked',
      });
      res.status(200).json(result);
    } catch (error) {
      this.loggerService.error("Error looking up external user:", error);
      res.status(500).send("Internal Server Error");
    }
  }

  async deleteUser(req: AuthenticatedRequest, res: Response) {
    try {
      const user = req.user;

      if (!user || (user.role !== "admin" && user.role !== "owner")) {
        res.status(403).send("Forbidden");
        return;
      }

      if (!await this.requireAssuranceOrPasskeyVerification(
        req,
        res,
        'admin_user_deletion',
        'API keys cannot be used to delete users.',
        'A phishing-resistant session is required before deleting a user.',
        this.getPasskeyVerificationToken(req),
      )) {
        return;
      }

      await this.adminAppService.deleteUser(req.params.id as string, user);

      res.status(200).send("User deleted successfully");
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      this.loggerService.error('Admin user deletion failed');
      res.status(500).send('Internal Server Error');
    }
  }

  async removeAllowedUser(req: AuthenticatedRequest, res: Response) {
    const parseResult = AllowedUserRequestSchema.safeParse({ email: req.params.email });

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error });
      return;
    }

    try {
      if (!await this.requireAssuranceOrPasskeyVerification(
        req,
        res,
        'admin_allowlist_write',
        'API keys cannot be used to modify allowed users.',
        'Additional verification is required before modifying allowed users.',
        this.getPasskeyVerificationToken(req),
      )) {
        return;
      }

      const { email } = parseResult.data as AllowedUserDto;
      await this.adminAppService.removeAllowedUser(email);
      res.status(200).send("Allowed user removed");
    } catch (err) {
      this.loggerService.error(JSON.stringify(err));
      res.status(500).send("Error removing allowed user");
    }
  }

  async addAllowedUser(req: AuthenticatedRequest, res: Response) {
    const parseResult = AllowedUserRequestSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error });
      return;
    }

    try {
      const { email } = parseResult.data as AllowedUserDto;
      const addedBy = req.userId;

      if (!addedBy) {
        res.status(401).json({ error: "Unauthorized: Missing userId" });
        return;
      }

      if (!await this.requireAssuranceOrPasskeyVerification(
        req,
        res,
        'admin_allowlist_write',
        'API keys cannot be used to modify allowed users.',
        'Additional verification is required before modifying allowed users.',
        this.getPasskeyVerificationToken(req),
      )) {
        return;
      }

      await this.adminAppService.addAllowedUser(email, addedBy);
      res.status(201).send("Allowed user added");
    } catch (err) {
      this.loggerService.error(JSON.stringify(err));
      res.status(500).send("Error adding allowed user");
    }
  }

  async getAllowedUsers(_: Request, res: Response) {
    try {
      const list: AllowedUser[] = await this.adminAppService.getAllowedUsers();
      res.status(200).json(list);
    } catch (err) {
      this.loggerService.error(JSON.stringify(err));
      res.status(500).send("Error fetching allowed users");
    }
  }

  async listPendingAccountAccessRecoveryApprovals(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      if (!await this.requireAssuranceOrPasskeyVerification(
        req,
        res,
        'admin_account_access_recovery_approval',
        'API keys cannot be used to review privileged recovery requests.',
        'A phishing-resistant session is required before reviewing privileged recovery requests.',
        this.getPasskeyVerificationToken(req),
      )) {
        return;
      }

      const requests = await this.adminAppService.listPendingAccountAccessRecoveryApprovals(req.userId ?? 'unknown');
      res.status(200).json(requests);
    } catch (error) {
      this.loggerService.error('Error listing pending recovery approvals:', error);
      res.status(500).send('Internal Server Error');
    }
  }

  async approveAccountAccessRecoveryRequest(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      if (!await this.requireAssuranceOrPasskeyVerification(
        req,
        res,
        'admin_account_access_recovery_approval',
        'API keys cannot be used to approve privileged recovery requests.',
        'A phishing-resistant session is required before approving a privileged recovery request.',
        this.getPasskeyVerificationToken(req),
      )) {
        return;
      }

      const requestId = req.params.id as string;
      await this.adminAppService.approveAccountAccessRecoveryRequest(
        requestId,
        req.userId ?? 'unknown',
        req.ip || 'unknown',
        req.headers['user-agent'] || 'unknown',
      );
      res.status(200).json({ message: 'Recovery request approved successfully' });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  async rejectAccountAccessRecoveryRequest(req: AuthenticatedRequest, res: Response): Promise<void> {
    const parseResult = RejectRecoveryRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    try {
      if (!await this.requireAssuranceOrPasskeyVerification(
        req,
        res,
        'admin_account_access_recovery_approval',
        'API keys cannot be used to reject privileged recovery requests.',
        'A phishing-resistant session is required before rejecting a privileged recovery request.',
        this.getPasskeyVerificationToken(req),
      )) {
        return;
      }

      const requestId = req.params.id as string;
      await this.adminAppService.rejectAccountAccessRecoveryRequest(
        requestId,
        req.userId ?? 'unknown',
        parseResult.data.reason,
        req.ip || 'unknown',
        req.headers['user-agent'] || 'unknown',
      );
      res.status(200).json({ message: 'Recovery request rejected successfully' });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  private sessionAssuranceContext(req: AuthenticatedRequest): AssuranceContext {
    return {
      userId: req.userId,
      principalClass: req.principalClass ?? deriveAssurancePrincipalClass(req.user),
      role: req.user?.role,
      userType: req.user?.type,
      authType: req.authType,
      authIssuedAt: req.authIssuedAt,
      sessionLevel: req.sessionLevel,
      satisfiedMethods: req.satisfiedMethods,
      satisfiedLevels: req.satisfiedLevels,
    };
  }

  private async requireAssuranceOrPasskeyVerification(
    req: AuthenticatedRequest,
    res: Response,
    action: AssuranceAction,
    apiKeyMessage: string,
    interactiveMessage: string,
    passkeyVerificationToken?: string,
  ): Promise<boolean> {
    const assurance = this.assuranceEvaluationService.evaluate(action, this.sessionAssuranceContext(req));

    if (assurance.satisfied) {
      return true;
    }

    if (assurance.reason === 'api_key_disallowed') {
      this.sendAssuranceRequired(res, assurance, apiKeyMessage);
      return false;
    }

    if (passkeyVerificationToken && req.userId) {
      return this.validatePasskeyVerification(
        req,
        res,
        action,
        passkeyVerificationToken,
        interactiveMessage,
        assurance,
      );
    }

    this.sendAssuranceRequired(res, assurance, interactiveMessage);
    return false;
  }

  private getPasskeyVerificationToken(req: Request): string | undefined {
    const header = req.headers[PASSKEY_VERIFICATION_HEADER];
    return typeof header === 'string' && header.trim().length > 0 ? header.trim() : undefined;
  }

  private async validatePasskeyVerification(
    req: AuthenticatedRequest,
    res: Response,
    action: AssuranceAction,
    passkeyVerificationToken: string,
    interactiveMessage: string,
    initialAssurance: AssuranceEvaluationResult,
  ): Promise<boolean> {
    try {
      const tokenHash = crypto.createHmac('sha256', this.configService.getString('auth.identityLinkTokenHmacKey'))
        .update(passkeyVerificationToken)
        .digest();
      const passkeyVerification = await this.authTokenAppService.findByTokenHash(tokenHash, 'passkey_step_up_verification');
      const cliVerification = passkeyVerification
        ? undefined
        : await this.authTokenAppService.findByTokenHash(tokenHash, 'cli_operation_authorization');
      const verificationRecord = passkeyVerification ?? cliVerification;
      const isCliVerification = verificationRecord?.type === 'cli_operation_authorization';

      if (!verificationRecord
        || verificationRecord.userId !== req.userId
        || verificationRecord.metadata?.requestedAction !== action
        || (isCliVerification && (
          verificationRecord.metadata?.tokenPurpose !== 'operation_verification'
          || verificationRecord.metadata?.clientId !== 'gaia-admin-cli'
          || req.clientId !== 'gaia-admin-cli'
        ))) {
        throw new Error(interactiveMessage);
      }

      const assurance = this.assuranceEvaluationService.evaluate(action, {
        userId: req.userId,
        principalClass: req.principalClass ?? deriveAssurancePrincipalClass(req.user),
        role: req.user?.role,
        userType: req.user?.type,
        authType: req.authType,
        authIssuedAt: req.authIssuedAt,
        satisfiedMethods: ['passkey'],
        satisfiedLevels: ['phishing_resistant'],
      });

      if (!assurance.satisfied) {
        throw new Error(interactiveMessage);
      }

      await this.authTokenAppService.markUsed(
        verificationRecord.id,
        req.ip || 'unknown',
        req.headers['user-agent'] || 'unknown',
      );
      return true;
    } catch {
      this.sendAssuranceRequired(res, initialAssurance, interactiveMessage);
      return false;
    }
  }

  private sendAssuranceRequired(
    res: Response,
    assurance: AssuranceEvaluationResult,
    fallbackMessage: string,
  ): void {
    const message = assurance.action === 'admin_credential_management'
      ? 'Additional verification is required.'
      : fallbackMessage;
    const details: AssuranceChallengeDetails = {
      action: assurance.action,
      requiredLevel: assurance.requiredLevel,
      currentLevel: assurance.currentLevel,
      reason: assurance.reason,
      maxAgeMinutes: this.configService.getOptionalNumber('auth.assurance.recentAuthMaxAgeMinutes') ?? 15,
    };

    res.status(403).json({
      error: message,
      message,
      code: 'assurance_required',
      details,
    });
  }
}
