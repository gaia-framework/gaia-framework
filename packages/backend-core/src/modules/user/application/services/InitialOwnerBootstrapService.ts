import bcrypt from 'bcrypt';
import { randomUUID } from 'node:crypto';
import { inject, injectable } from 'inversify';
import { z } from 'zod';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { OwnerBootstrapError } from '../../domain/errors/OwnerAuthorityErrors.js';
import type {
  InitialOwnerCandidate,
  OwnerSignInCapabilities,
} from '../../domain/models/OwnerBootstrap.js';
import type { OwnerBootstrapRepository } from '../../domain/ports/repositories/OwnerBootstrapRepository.js';
import UserTypes from '../../infrastructure/di/types.js';
import { validateOwnerPassword } from '../../domain/services/OwnerPasswordPolicy.js';
import { GLOBAL_IDENTITY_NAMESPACE } from '../../domain/models/UserIdentity.js';

const emailSchema = z.string().trim().email();

export interface InitialOwnerBootstrapInput {
  email?: string;
  password?: string;
}

export interface OfflineOwnerRecoveryInput {
  email: string;
  password: string;
}

export interface OfflineOwnerPasswordResetInput {
  email: string;
  password: string;
}

@injectable()
export class InitialOwnerBootstrapService {
  constructor(
    @inject(UserTypes.OwnerBootstrapRepository)
    private readonly repository: OwnerBootstrapRepository,
    @inject(CoreTypes.LoggerService)
    private readonly logger: LoggerService,
    @inject(UserTypes.OwnerSignInCapabilities)
    private readonly signInCapabilities: OwnerSignInCapabilities,
  ) {}

  async bootstrapInitialOwner(input: InitialOwnerBootstrapInput): Promise<void> {
    const inspection = await this.repository.inspect();
    if (inspection.bootstrap.completedAt) {
      this.assertOwnerAuthority(inspection.hasActiveSignInCapableOwner);
      this.warnAboutRetainedCredentials(input);
      return;
    }

    if (inspection.hasOwnerRecord) {
      const result = await this.repository.bootstrap();
      this.logger.info('Sealed initial owner bootstrap for an existing installation.', {
        outcome: result.status,
      });
      this.assertOwnerAuthority((await this.repository.inspect()).hasActiveSignInCapableOwner);
      this.warnAboutRetainedCredentials(input);
      return;
    }

    const candidate = await this.createCandidate(input);
    const result = await this.repository.bootstrap(candidate);
    this.logger.info('Initial owner bootstrap completed.', { outcome: result.status });
    this.assertOwnerAuthority((await this.repository.inspect()).hasActiveSignInCapableOwner);
    this.warnAboutRetainedCredentials(input);
  }

  async recoverOwner(input: OfflineOwnerRecoveryInput): Promise<void> {
    const candidate = await this.createCandidate(input);
    await this.repository.recover(candidate);
    this.logger.warn('Offline owner recovery completed. Review authority and enroll durable sign-in methods.');
  }

  async resetOwnerPassword(input: OfflineOwnerPasswordResetInput): Promise<void> {
    if (!this.signInCapabilities.email) {
      throw new OwnerBootstrapError(
        'Offline owner password reset requires email authentication. Set GAIA_AUTH_EMAIL_ENABLED=true before continuing.',
      );
    }
    const emailResult = emailSchema.safeParse(input.email);
    if (!emailResult.success) throw new OwnerBootstrapError('Owner password reset input is invalid.');
    const password = validateOwnerPassword(input.password);
    const email = emailResult.data.toLowerCase();
    const target = await this.repository.inspectPasswordResetTarget(email);
    const newPasswordHash = await bcrypt.hash(password, 10);
    await this.repository.resetPassword({
      ...target,
      email,
      newPasswordHash,
    });
    this.logger.warn('Offline owner password reset completed. Review independent owner credentials before restarting GAIA.');
  }

  private async createCandidate(input: InitialOwnerBootstrapInput): Promise<InitialOwnerCandidate> {
    if (!this.signInCapabilities.email) {
      throw new OwnerBootstrapError(
        'Owner password bootstrap and offline recovery require email authentication. Set GAIA_AUTH_EMAIL_ENABLED=true before continuing.',
      );
    }
    if (!input.email || !input.password) {
      throw new OwnerBootstrapError(
        'Initial owner bootstrap requires INITIAL_OWNER_EMAIL and INITIAL_OWNER_PASSWORD.',
      );
    }

    const emailResult = emailSchema.safeParse(input.email);
    if (!emailResult.success) {
      throw new OwnerBootstrapError('Initial owner bootstrap credentials are invalid.');
    }
    const password = validateOwnerPassword(input.password);

    const now = new Date();
    const userId = randomUUID();
    return {
      user: {
        id: userId,
        email: emailResult.data.toLowerCase(),
        name: 'owner',
        status: 'active',
        role: 'owner',
        type: 'user',
        servicePurpose: null,
        createdAt: now,
        updatedAt: now,
        stateVersion: 0,
        authSessionVersion: 0,
      },
      identity: {
        id: randomUUID(),
        userId,
        provider: 'email',
        providerNamespace: GLOBAL_IDENTITY_NAMESPACE,
        providerUserId: emailResult.data.toLowerCase(),
        email: emailResult.data.toLowerCase(),
        passwordHash: await bcrypt.hash(password, 10),
        verifiedAt: now,
        createdAt: now,
        updatedAt: now,
      },
      password,
    };
  }

  private assertOwnerAuthority(hasActiveSignInCapableOwner: boolean): void {
    if (!hasActiveSignInCapableOwner) {
      throw new OwnerBootstrapError(
        'Owner bootstrap is sealed but no active owner has a usable sign-in method. Stop API processes and run owner:recover.',
      );
    }
  }

  private warnAboutRetainedCredentials(input: InitialOwnerBootstrapInput): void {
    if (input.email || input.password) {
      this.logger.warn(
        'Initial owner bootstrap is sealed. Remove INITIAL_OWNER_EMAIL and INITIAL_OWNER_PASSWORD from deployment configuration.',
      );
    }
  }
}
