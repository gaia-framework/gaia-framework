import { WebSocketRenewalService } from '../../application/services/sessions/WebSocketRenewalService.js';
import { HumanAuthorizationSessionLookupImpl } from '../services/HumanAuthorizationSessionLookupImpl.js';
import { WebSocketRenewalController } from '../api/v1/controllers/WebSocketRenewalController.js';
import { Container } from 'inversify';
import { AuthAppService } from '../../application/services/auth/AuthAppService.js';
import { AuthAppServiceImpl } from '../../application/services/auth/AuthAppServiceImpl.js';
import { AppleController } from '../api/v1/controllers/AppleController.js';
import { AuthController } from '../api/v1/controllers/AuthController.js';
import { AuthRouter } from '../api/v1/routers/AuthRouter.js';
import { OAuthRouter } from '../api/v1/routers/OAuthRouter.js';
import AuthTypes from './types.js';
import { TokenServiceImpl } from '../services/TokenServiceImpl.js';
import { TokenService } from '../../../../shared/interfaces/TokenService.js';
import { ConfigService } from '@gaia-framework/config';
import { SharedTypes } from '../../../../shared/di/types.js';
import { AppleAuthServiceImpl } from '../../application/services/providers/AppleAuthServiceImpl.js';
import { ApiKeyAppService } from '../../application/services/api-keys/ApiKeyAppService.js';
import { ApiKeyAppServiceImpl } from '../../application/services/api-keys/ApiKeyAppServiceImpl.js';
import { ApiKeyDao } from '../persistence/dao/ApiKeyDao.js';
import { ApiKeyRepositoryImpl } from '../persistence/repositories/ApiKeyRepositoryImpl.js';
import { AppleAuthService } from '../../application/services/providers/AppleAuthService.js';
import { DiscordAuthService } from '../../application/services/providers/DiscordAuthService.js';
import { DiscordAuthServiceImpl } from '../../application/services/providers/DiscordAuthServiceImpl.js';
import { SlackAuthService } from '../../application/services/providers/SlackAuthService.js';
import { SlackAuthServiceImpl } from '../../application/services/providers/SlackAuthServiceImpl.js';
import { TelegramAuthService } from '../../application/services/providers/TelegramAuthService.js';
import { TelegramAuthServiceImpl } from '../../application/services/providers/TelegramAuthServiceImpl.js';
import { ApiKeyRepository } from '../../domain/ports/repositories/ApiKeyRepository.js';
import { AllowedUserDao } from '../persistence/dao/AllowedUserDao.js';
import { AllowedUserRepository } from '../../domain/ports/repositories/AllowedUserRepository.js';
import { AllowedUserRepositoryImpl } from '../persistence/repositories/AllowedUserRepositoryImpl.js';
import { AllowedUserAppServiceImpl } from '../../application/services/access-control/AllowedUserAppServiceImpl.js';
import { AllowedUserAppService } from '../../application/services/access-control/AllowedUserAppService.js';
import { KnexAllowedUserDao } from '../persistence/dao/knex/KnexAllowedUserDao.js';
import { KnexApiKeyDao } from '../persistence/dao/knex/KnexApiKeyDao.js';
import { JwtService } from '../../../../shared/interfaces/JwtService.js';
import { JwtServiceImpl } from '../services/JwtServiceImpl.js';
import { LoggerService } from '../../../../index.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { AuthTokenAppService } from '../../application/services/tokens/AuthTokenAppService.js';
import { AuthTokenAppServiceImpl } from '../../application/services/tokens/AuthTokenAppServiceImpl.js';
import { PasskeyWebAuthnService } from '../../application/services/passkeys/PasskeyWebAuthnService.js';
import { PasskeyWebAuthnServiceImpl } from '../../application/services/passkeys/PasskeyWebAuthnServiceImpl.js';
import { PasskeyAaguidCatalogService } from '../../application/services/passkeys/PasskeyAaguidCatalogService.js';
import { PasskeyAaguidCatalogServiceImpl } from '../../application/services/passkeys/PasskeyAaguidCatalogServiceImpl.js';
import { PasskeyAaguidCatalogSyncService } from '../../application/services/passkeys/PasskeyAaguidCatalogSyncService.js';
import { PasskeyAaguidCatalogSyncServiceImpl } from '../../application/services/passkeys/PasskeyAaguidCatalogSyncServiceImpl.js';
import { AuthTokenDao } from '../persistence/dao/AuthTokenDao.js';
import { KnexAuthTokenDao } from '../persistence/dao/knex/KnexAuthTokenDao.js';
import { AuthTokenRepositoryImpl } from '../persistence/repositories/AuthTokenRepositoryImpl.js';
import { AuthTokenRepository } from '../../domain/ports/repositories/AuthTokenRepository.js';
import { ApiKeyLastUsedThrottleCache } from '../../application/cache/ApiKeyLastUsedThrottleCache.js';
import { ApiKeyLastUsedThrottleRedis } from '../cache/ApiKeyLastUsedThrottleRedis.js';
import { ApiKeyLastUsedThrottleInMemory } from '../cache/ApiKeyLastUsedThrottleInMemory.js';
import { PasskeyAaguidCatalogDao } from '../persistence/dao/PasskeyAaguidCatalogDao.js';
import { KnexPasskeyAaguidCatalogDao } from '../persistence/dao/knex/KnexPasskeyAaguidCatalogDao.js';
import { PasskeyAaguidCatalogRepository } from '../../domain/ports/repositories/PasskeyAaguidCatalogRepository.js';
import { PasskeyAaguidCatalogRepositoryImpl } from '../persistence/repositories/PasskeyAaguidCatalogRepositoryImpl.js';
import { PasskeyAaguidCatalogSyncMaintenanceTask } from '../maintenance/PasskeyAaguidCatalogSyncMaintenanceTask.js';
import { TotpRecoveryCodeDao } from '../persistence/dao/TotpRecoveryCodeDao.js';
import { KnexTotpRecoveryCodeDao } from '../persistence/dao/knex/KnexTotpRecoveryCodeDao.js';
import { TotpRecoveryCodeRepository } from '../../domain/ports/repositories/TotpRecoveryCodeRepository.js';
import { TotpRecoveryCodeRepositoryImpl } from '../persistence/repositories/TotpRecoveryCodeRepositoryImpl.js';
import { TotpService } from '../../application/services/totp/TotpService.js';
import { TotpServiceImpl } from '../../application/services/totp/TotpServiceImpl.js';
import { CliOAuthService } from '../../application/services/oauth/CliOAuthService.js';
import { CliOAuthServiceImpl } from '../../application/services/oauth/CliOAuthServiceImpl.js';
import { OAuthController } from '../api/v1/controllers/OAuthController.js';
import { ExternalSessionExchangeService } from '../../application/services/external-sessions/ExternalSessionExchangeService.js';
import { ExternalSessionExchangeServiceImpl } from '../../application/services/external-sessions/ExternalSessionExchangeServiceImpl.js';
import type { BotServiceApiKeyStore } from '../../application/ports/BotServiceApiKeyStore.js';
import { KnexBotServiceApiKeyStore } from '../persistence/BotServiceApiKeyStore.js';
import type { AuthorizationSessionService } from '../../application/services/sessions/AuthorizationSessionService.js';
import { AuthorizationSessionServiceImpl } from '../../application/services/sessions/AuthorizationSessionServiceImpl.js';
import type { AuthorizationSessionRepository } from '../../domain/ports/repositories/AuthorizationSessionRepository.js';
import { KnexAuthorizationSessionRepository } from '../persistence/repositories/KnexAuthorizationSessionRepository.js';
import type { OAuthAuthorizationCodeRepository } from '../../domain/ports/repositories/OAuthAuthorizationCodeRepository.js';
import { KnexOAuthAuthorizationCodeRepository } from '../persistence/repositories/KnexOAuthAuthorizationCodeRepository.js';
import { BrowserSessionCookieService } from '../api/v1/services/BrowserSessionCookieService.js';
import { GoogleRedirectResultCookieService } from '../api/v1/services/GoogleRedirectResultCookieService.js';
import { AuthorizationSessionInvalidationServiceImpl } from '../../application/services/sessions/AuthorizationSessionInvalidationServiceImpl.js';
import type { AuthorizationSessionStatusPort } from '../../application/services/sessions/AuthorizationSessionStatusPort.js';
import { AuthorizationSessionStatusService } from '../cache/AuthorizationSessionStatusService.js';
import { GoogleAuthController } from '../api/v1/controllers/GoogleAuthController.js';
import type { GoogleAuthService } from '../../application/services/providers/GoogleAuthService.js';
import { GoogleAuthServiceImpl } from '../../application/services/providers/GoogleAuthServiceImpl.js';
import type { GoogleIdentityGateway } from '../../application/ports/GoogleIdentityGateway.js';
import { GoogleIdentityGatewayImpl } from '../providers/GoogleIdentityGatewayImpl.js';
import type { FederatedAuthChallengeRepository } from '../../domain/ports/repositories/FederatedAuthChallengeRepository.js';
import { KnexFederatedAuthChallengeRepository } from '../persistence/repositories/KnexFederatedAuthChallengeRepository.js';
import type { MicrosoftIdentityGateway } from '../../application/ports/MicrosoftIdentityGateway.js';
import { MicrosoftIdentityGatewayImpl } from '../providers/MicrosoftIdentityGatewayImpl.js';
import { resolveMicrosoftIdentityPolicy } from '../providers/MicrosoftIdentityPolicyResolver.js';

function decodePem(value: string | undefined): string {
  return value?.trim() ? Buffer.from(value, 'base64').toString('utf8') : '';
}

function parsePublicKeys(value: string | undefined): Record<string, string> {
  if (!value?.trim())
    return {};

  const parsed: unknown = JSON.parse(value);

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('AUTH_ACCESS_TOKEN_PUBLIC_KEYS_JSON must be an object');

  return Object.fromEntries(Object.entries(parsed).map(([kid, encoded]) => {
    if (!kid || typeof encoded !== 'string' || !encoded)
      throw new Error('Access token public key entries must be non-empty strings');

    return [kid, decodePem(encoded)];
  }));
}

export function registerAuthModule(container: Container) {
  container.bind(SharedTypes.HumanAuthorizationSessionLookup).to(HumanAuthorizationSessionLookupImpl).inSingletonScope();
  const configService = container.get<ConfigService>(CoreTypes.ConfigService);
  resolveMicrosoftIdentityPolicy(configService);

  container.bind<JwtService>(SharedTypes.JwtService).to(JwtServiceImpl).inSingletonScope();

  container.bind<TokenService>(SharedTypes.TokenService).toDynamicValue(() => {
    const logger = container.get<LoggerService>(CoreTypes.LoggerService);

    return new TokenServiceImpl({
      jwtIssuer: configService.getString('auth.jwtIssuer'),
      audience: configService.getOptionalString('auth.accessTokens.audience') ?? 'gaia-api',
      activeKid: configService.getOptionalString('auth.accessTokens.activeKid') ?? '',
      privateKeyPem: decodePem(configService.getOptionalString('auth.accessTokens.privateKeyPemBase64')),
      publicKeys: parsePublicKeys(configService.getOptionalString('auth.accessTokens.publicKeysJson')),
      accessTokenLifetimeSeconds: configService.getOptionalNumber('auth.accessTokens.lifetimeSeconds') ?? 900,
      clockToleranceSeconds: configService.getOptionalNumber('auth.accessTokens.clockToleranceSeconds') ?? 30,
    }, logger);
  });

  container.bind<AuthorizationSessionService>(AuthTypes.AuthorizationSessionService).to(AuthorizationSessionServiceImpl).inSingletonScope();
  container.bind<AuthorizationSessionStatusPort>(AuthTypes.AuthorizationSessionStatusPort).to(AuthorizationSessionStatusService).inSingletonScope();
  container.bind(SharedTypes.AuthorizationSessionInvalidationPort).to(AuthorizationSessionInvalidationServiceImpl).inSingletonScope();
  container.bind<AppleAuthService>(AuthTypes.AppleAuthService).to(AppleAuthServiceImpl).inSingletonScope();
  container.bind<GoogleIdentityGateway>(AuthTypes.GoogleIdentityGateway).to(GoogleIdentityGatewayImpl).inSingletonScope();
  container.bind<MicrosoftIdentityGateway>(AuthTypes.MicrosoftIdentityGateway).to(MicrosoftIdentityGatewayImpl).inSingletonScope();
  container.bind<GoogleAuthService>(AuthTypes.GoogleAuthService).to(GoogleAuthServiceImpl).inSingletonScope();
  container.bind<DiscordAuthService>(AuthTypes.DiscordAuthService).to(DiscordAuthServiceImpl).inSingletonScope();
  container.bind<SlackAuthService>(AuthTypes.SlackAuthService).to(SlackAuthServiceImpl).inSingletonScope();
  container.bind<TelegramAuthService>(AuthTypes.TelegramAuthService).to(TelegramAuthServiceImpl).inSingletonScope();
  container.bind<AuthAppService>(AuthTypes.AuthAppService).to(AuthAppServiceImpl).inSingletonScope();
  container.bind<ExternalSessionExchangeService>(AuthTypes.ExternalSessionExchangeService).to(ExternalSessionExchangeServiceImpl).inSingletonScope();
  container.bind<CliOAuthService>(AuthTypes.CliOAuthService).to(CliOAuthServiceImpl).inSingletonScope();
  container.bind<ApiKeyAppService>(AuthTypes.ApiKeyAppService).to(ApiKeyAppServiceImpl).inSingletonScope();
  container.bind<AllowedUserAppService>(AuthTypes.AllowedUserAppService).to(AllowedUserAppServiceImpl).inSingletonScope();
  container.bind<AuthTokenAppService>(AuthTypes.AuthTokenAppService).to(AuthTokenAppServiceImpl).inSingletonScope();
  container.bind<PasskeyWebAuthnService>(AuthTypes.PasskeyWebAuthnService).to(PasskeyWebAuthnServiceImpl).inSingletonScope();
  container.bind<PasskeyAaguidCatalogService>(AuthTypes.PasskeyAaguidCatalogService).to(PasskeyAaguidCatalogServiceImpl).inSingletonScope();
  container.bind<PasskeyAaguidCatalogSyncService>(AuthTypes.PasskeyAaguidCatalogSyncService).to(PasskeyAaguidCatalogSyncServiceImpl).inSingletonScope();
  container.bind<TotpService>(AuthTypes.TotpService).to(TotpServiceImpl).inSingletonScope();
  container.bind<PasskeyAaguidCatalogSyncMaintenanceTask>(AuthTypes.PasskeyAaguidCatalogSyncMaintenanceTask).to(PasskeyAaguidCatalogSyncMaintenanceTask).inSingletonScope();

  if (configService.getBoolean('cache.redis.enabled')) {
    container.bind<ApiKeyLastUsedThrottleCache>(AuthTypes.ApiKeyLastUsedThrottleCache).to(ApiKeyLastUsedThrottleRedis).inSingletonScope();
  } else {
    container.bind<ApiKeyLastUsedThrottleCache>(AuthTypes.ApiKeyLastUsedThrottleCache).to(ApiKeyLastUsedThrottleInMemory).inSingletonScope();
  }

  container.bind<AuthController>(AuthTypes.AuthController).to(AuthController).inTransientScope();
  container.bind<OAuthController>(AuthTypes.OAuthController).to(OAuthController).inTransientScope();
  container.bind<AppleController>(AuthTypes.AppleController).to(AppleController).inTransientScope();
  container.bind<GoogleAuthController>(AuthTypes.GoogleAuthController).to(GoogleAuthController).inTransientScope();

  container.bind<WebSocketRenewalService>(AuthTypes.WebSocketRenewalService).to(WebSocketRenewalService).inSingletonScope();
  container.bind<WebSocketRenewalController>(AuthTypes.WebSocketRenewalController).to(WebSocketRenewalController);
  container.bind<AuthRouter>(AuthTypes.AuthRouter).to(AuthRouter).inTransientScope();
  container.bind<OAuthRouter>(AuthTypes.OAuthRouter).to(OAuthRouter).inTransientScope();

  if (configService.getString('database.type') === 'pg' || configService.getString('database.type') === 'sqlite') {
    container.bind<ApiKeyDao>(AuthTypes.ApiKeyDao).to(KnexApiKeyDao);
    container.bind<BotServiceApiKeyStore>(AuthTypes.BotServiceApiKeyStore).to(KnexBotServiceApiKeyStore);
    container.bind<AllowedUserDao>(AuthTypes.AllowedUserDao).to(KnexAllowedUserDao);
    container.bind<AuthTokenDao>(AuthTypes.AuthTokenDao).to(KnexAuthTokenDao);
    container.bind<PasskeyAaguidCatalogDao>(AuthTypes.PasskeyAaguidCatalogDao).to(KnexPasskeyAaguidCatalogDao);
    container.bind<TotpRecoveryCodeDao>(AuthTypes.TotpRecoveryCodeDao).to(KnexTotpRecoveryCodeDao);
  }

  container.bind<AuthorizationSessionRepository>(AuthTypes.AuthorizationSessionRepository).to(KnexAuthorizationSessionRepository);
  container.bind<OAuthAuthorizationCodeRepository>(AuthTypes.OAuthAuthorizationCodeRepository).to(KnexOAuthAuthorizationCodeRepository);
  container.bind<FederatedAuthChallengeRepository>(AuthTypes.FederatedAuthChallengeRepository).to(KnexFederatedAuthChallengeRepository);
  container.bind<BrowserSessionCookieService>(AuthTypes.BrowserSessionCookieService).to(BrowserSessionCookieService).inSingletonScope();
  container.bind<GoogleRedirectResultCookieService>(AuthTypes.GoogleRedirectResultCookieService).to(GoogleRedirectResultCookieService).inSingletonScope();
  container.bind<ApiKeyRepository>(AuthTypes.ApiKeyRepository).to(ApiKeyRepositoryImpl);
  container.bind<AllowedUserRepository>(AuthTypes.AllowedUserRepository).to(AllowedUserRepositoryImpl);
  container.bind<AuthTokenRepository>(AuthTypes.AuthTokenRepository).to(AuthTokenRepositoryImpl);
  container.bind<PasskeyAaguidCatalogRepository>(AuthTypes.PasskeyAaguidCatalogRepository).to(PasskeyAaguidCatalogRepositoryImpl);
  container.bind<TotpRecoveryCodeRepository>(AuthTypes.TotpRecoveryCodeRepository).to(TotpRecoveryCodeRepositoryImpl);
}
