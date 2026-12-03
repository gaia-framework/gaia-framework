import { inject, injectable } from 'inversify';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import { SharedTypes } from '../../../../../shared/di/types.js';
import type { TokenService } from '../../../../../shared/interfaces/TokenService.js';
import type { UserAppService } from '../../../../user/application/services/UserAppService.js';
import UserTypes from '../../../../user/infrastructure/di/types.js';
import type { ApiKeyAppService } from '../api-keys/ApiKeyAppService.js';
import AuthTypes from '../../../infrastructure/di/types.js';
import type { BotApiKeyCapability } from '../../../domain/models/ApiKey.js';
import type {
  ExternalSessionExchangeInput,
  ExternalSessionExchangeResult,
  ExternalSessionExchangeService,
} from './ExternalSessionExchangeService.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

const DELEGATED_TOKEN_TTL_SECONDS = 15 * 60;

@injectable()
export class ExternalSessionExchangeServiceImpl implements ExternalSessionExchangeService {
  constructor(
    @inject(UserTypes.UserAppService) private readonly users: UserAppService,
    @inject(AuthTypes.ApiKeyAppService) private readonly apiKeys: ApiKeyAppService,
    @inject(SharedTypes.TokenService) private readonly tokens: TokenService,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
  ) {}

  async exchange(input: ExternalSessionExchangeInput): Promise<ExternalSessionExchangeResult> {
    if (input.actor.status !== 'active'
      || input.actor.type !== 'service'
      || input.actor.servicePurpose !== 'bot'
      || !await this.isDelegatedActorActive(input.actor.id, input.actorApiKeyId)) {
      throw new AppError(403, 'Bot service authorization required', {
        code: 'bot_service_authorization_required',
        details: { retryable: false },
      });
    }

    const linkedUser = await this.users.findLinkedExternalUser(input.provider, input.providerUserId);
    if (linkedUser?.status !== 'active' || linkedUser.type !== 'user') {
      this.logger.info('[ExternalSessionExchange] Exchange completed', {
        provider: input.provider,
        outcome: 'not_linked',
      });
      return { linked: false };
    }

    const accessToken = this.tokens.generateBearerToken({
      sub: linkedUser.id,
      gaiaSessionVersion: linkedUser.authSessionVersion ?? 0,
      act: { sub: input.actor.id, api_key_id: input.actorApiKeyId },
      gaiaExternalProvider: input.provider,
      gaiaAssuranceLevel: 'baseline',
      amr: ['apiKey', 'externalIdentity'],
      token_use: 'external_service_session',
    }, DELEGATED_TOKEN_TTL_SECONDS);

    this.logger.info('[ExternalSessionExchange] Exchange completed', {
      provider: input.provider,
      outcome: 'linked',
    });
    return {
      linked: true,
      user: { id: linkedUser.id },
      access_token: accessToken.token,
      token_type: 'bearer',
      expires_in: 900,
    };
  }

  async isDelegatedActorActive(actorServiceUserId: string, apiKeyId: string): Promise<boolean> {
    const [actor, apiKey] = await Promise.all([
      this.users.findByUserId(actorServiceUserId),
      this.apiKeys.findById(apiKeyId),
    ]);
    return actor?.status === 'active'
      && actor.type === 'service'
      && actor.servicePurpose === 'bot'
      && apiKey?.userId === actorServiceUserId
      && apiKey.authorizationMode === 'scoped'
      && !apiKey.revokedAt
      && this.hasCapability(apiKey.capabilities, 'bot:exchange-external-user');
  }

  private hasCapability(
    capabilities: readonly BotApiKeyCapability[] | undefined,
    required: BotApiKeyCapability,
  ): boolean {
    return capabilities?.includes(required) ?? false;
  }
}
