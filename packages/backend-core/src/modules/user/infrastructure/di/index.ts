import { Container } from 'inversify';
import { UsersController } from '../api/v1/controllers/UsersController.js';
import { UsersRouter } from '../api/v1/routers/UsersRouter.js';
import { UserAppService } from '../../application/services/UserAppService.js';
import { UserDao } from '../persistence/dao/UserDao.js';
import { UserIdentityDao } from '../persistence/dao/UserIdentityDao.js';
import { UserAuthenticatorDao } from '../persistence/dao/UserAuthenticatorDao.js';
import { UserPreferencesDao } from '../persistence/dao/UserPreferencesDao.js';
import { AccountAccessRecoveryRequestDao } from '../persistence/dao/AccountAccessRecoveryRequestDao.js';
import { UserRepositoryImpl } from '../persistence/repositories/UserRepositoryImpl.js';
import { AccountAccessRecoveryRequestRepositoryImpl } from '../persistence/repositories/AccountAccessRecoveryRequestRepositoryImpl.js';
import { UserAuthenticatorRepositoryImpl } from '../persistence/repositories/UserAuthenticatorRepositoryImpl.js';
import { UserIdentityRepositoryImpl } from '../persistence/repositories/UserIdentityRepositoryImpl.js';
import { UserPreferencesRepositoryImpl } from '../persistence/repositories/UserPreferencesRepositoryImpl.js';
import UserTypes from './types.js';
import { UserCacheService } from '../../domain/ports/cache/UserCacheService.js';
import { RedisUserCacheService } from '../services/RedisUserCacheService.js';
import { UserTTLCacheService } from '../services/UserTTLCacheService.js';
import { UserRepository } from '../../domain/ports/repositories/UserRepository.js';
import { UserIdentityRepository } from '../../domain/ports/repositories/UserIdentityRepository.js';
import { UserAuthenticatorRepository } from '../../domain/ports/repositories/UserAuthenticatorRepository.js';
import { UserPreferencesRepository } from '../../domain/ports/repositories/UserPreferencesRepository.js';
import { AccountAccessRecoveryRequestRepository } from '../../domain/ports/repositories/AccountAccessRecoveryRequestRepository.js';
import type { EmailAddressReservationRepository } from '../../domain/ports/repositories/EmailAddressReservationRepository.js';
import { EmailAddressReservationRepositoryImpl } from '../persistence/repositories/EmailAddressReservationRepositoryImpl.js';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { KnexUserDao } from '../persistence/dao/knex/KnexUserDao.js';
import { KnexAccountAccessRecoveryRequestDao } from '../persistence/dao/knex/KnexAccountAccessRecoveryRequestDao.js';
import { KnexUserAuthenticatorDao } from '../persistence/dao/knex/KnexUserAuthenticatorDao.js';
import { KnexUserIdentityDao } from '../persistence/dao/knex/KnexUserIdentityDao.js';
import { KnexUserPreferencesDao } from '../persistence/dao/knex/KnexUserPreferencesDao.js';
import { UserAppServiceImpl } from '../../application/services/UserAppServiceImpl.js';
import type { AccountEmailChangeService } from '../../application/services/AccountEmailChangeService.js';
import { AccountEmailChangeServiceImpl } from '../../application/services/AccountEmailChangeServiceImpl.js';
import { UserServiceImpl } from '../../domain/services/UserServiceImpl.js';
import { UserAccessService } from '../../../../shared/application/services/authorization/UserAccessService.js';
import { UserAccessServiceImpl } from '../../application/services/UserAccessServiceImpl.js';
import { SharedTypes } from '../../../../shared/di/types.js';
import { UserDeletionMaintenanceTask } from '../maintenance/UserDeletionMaintenanceTask.js';
import { AccountAccessRecoveryEffectMaintenanceTask } from '../maintenance/AccountAccessRecoveryEffectMaintenanceTask.js';
import type { AccountEmailChangeNotificationRepository } from '../../domain/ports/repositories/AccountEmailChangeNotificationRepository.js';
import { AccountEmailChangeNotificationRepositoryImpl } from '../persistence/repositories/AccountEmailChangeNotificationRepositoryImpl.js';
import { AccountEmailChangeNotificationMaintenanceTask } from '../maintenance/AccountEmailChangeNotificationMaintenanceTask.js';
import type { UserInstructionService } from '../../../../shared/application/services/users/UserInstructionService.js';
import { UserInstructionServiceImpl } from '../../application/services/UserInstructionServiceImpl.js';
import type { BotServiceUserStore } from '../../application/ports/BotServiceUserStore.js';
import { KnexBotServiceUserStore } from '../persistence/BotServiceUserStore.js';
import type { OwnerBootstrapRepository } from '../../domain/ports/repositories/OwnerBootstrapRepository.js';
import { OwnerBootstrapRepositoryImpl } from '../persistence/repositories/OwnerBootstrapRepositoryImpl.js';
import { InitialOwnerBootstrapService } from '../../application/services/InitialOwnerBootstrapService.js';
import type { OwnerSignInCapabilities } from '../../domain/models/OwnerBootstrap.js';

export function resolveOwnerSignInCapabilities(configService: ConfigService): OwnerSignInCapabilities {
  const authenticatorPolicy = configService.getOptional<'all' | 'none' | 'allow'>(
    'auth.webauthn.authenticatorPolicy.mode',
  ) ?? 'all';
  const allowedAaguids = authenticatorPolicy === 'allow'
    ? (configService.getOptionalStringArray(
        'auth.webauthn.authenticatorPolicy.allowedAaguids',
      ) ?? []).map(aaguid => aaguid.toLowerCase())
    : null;
  const passkeyEnabled = Boolean(
    configService.getOptionalBoolean('auth.webauthn.enabled')
    && configService.getOptionalBoolean('auth.clients.web.passkeyLoginEnabled')
    && authenticatorPolicy !== 'none'
    && (allowedAaguids === null || allowedAaguids.length > 0),
  );

  return Object.freeze({
    email: configService.getBoolean('gaiaAuthEmailEnabled'),
    msentra: configService.getBoolean('gaiaAuthAzureEnabled'),
    apple: configService.getBoolean('gaiaAuthAppleEnabled'),
    google: configService.getBoolean('auth.providers.google.enabled'),
    passkey: Object.freeze({
      enabled: passkeyEnabled,
      allowedAaguids: passkeyEnabled && allowedAaguids
        ? Object.freeze(allowedAaguids)
        : null,
    }),
  });
}

export function registerUserModule(container: Container) {
  const configService = container.get<ConfigService>(CoreTypes.ConfigService);
  container.bind<OwnerSignInCapabilities>(UserTypes.OwnerSignInCapabilities)
    .toConstantValue(resolveOwnerSignInCapabilities(configService));

  container.bind<UserAppService>(UserTypes.UserAppService).to(UserAppServiceImpl).inSingletonScope();
  container.bind<AccountEmailChangeService>(UserTypes.AccountEmailChangeService).to(AccountEmailChangeServiceImpl).inSingletonScope();
  
  if (configService.getString('database.type') === 'pg' || configService.getString('database.type') === 'sqlite') {
    container.bind<UserDao>(UserTypes.UserDao).to(KnexUserDao).inSingletonScope();
    container.bind<BotServiceUserStore>(UserTypes.BotServiceUserStore).to(KnexBotServiceUserStore).inSingletonScope();
    container.bind<UserIdentityDao>(UserTypes.UserIdentityDao).to(KnexUserIdentityDao).inSingletonScope();
    container.bind<UserAuthenticatorDao>(UserTypes.UserAuthenticatorDao).to(KnexUserAuthenticatorDao).inSingletonScope();
    container.bind<UserPreferencesDao>(UserTypes.UserPreferencesDao).to(KnexUserPreferencesDao).inSingletonScope();
    container.bind<AccountAccessRecoveryRequestDao>(UserTypes.AccountAccessRecoveryRequestDao).to(KnexAccountAccessRecoveryRequestDao).inSingletonScope();
    container.bind<OwnerBootstrapRepository>(UserTypes.OwnerBootstrapRepository).to(OwnerBootstrapRepositoryImpl).inSingletonScope();
  }

  container.bind<UserRepository>(UserTypes.UserRepository).to(UserRepositoryImpl).inSingletonScope();
  container.bind<UserIdentityRepository>(UserTypes.UserIdentityRepository).to(UserIdentityRepositoryImpl).inSingletonScope();
  container.bind<UserAuthenticatorRepository>(UserTypes.UserAuthenticatorRepository).to(UserAuthenticatorRepositoryImpl).inSingletonScope();
  container.bind<UserPreferencesRepository>(UserTypes.UserPreferencesRepository).to(UserPreferencesRepositoryImpl).inSingletonScope();
  container.bind<AccountAccessRecoveryRequestRepository>(UserTypes.AccountAccessRecoveryRequestRepository).to(AccountAccessRecoveryRequestRepositoryImpl).inSingletonScope();
  container.bind<UserServiceImpl>(UserTypes.UserService).to(UserServiceImpl).inSingletonScope();
  container.bind<EmailAddressReservationRepository>(UserTypes.EmailAddressReservationRepository).to(EmailAddressReservationRepositoryImpl).inSingletonScope();
  container.bind<AccountEmailChangeNotificationRepository>(UserTypes.AccountEmailChangeNotificationRepository).to(AccountEmailChangeNotificationRepositoryImpl).inSingletonScope();
  container.bind<UserDeletionMaintenanceTask>(UserTypes.UserDeletionMaintenanceTask).to(UserDeletionMaintenanceTask).inSingletonScope();
  container.bind<AccountAccessRecoveryEffectMaintenanceTask>(UserTypes.AccountAccessRecoveryEffectMaintenanceTask).to(AccountAccessRecoveryEffectMaintenanceTask).inSingletonScope();
  container.bind<AccountEmailChangeNotificationMaintenanceTask>(UserTypes.AccountEmailChangeNotificationMaintenanceTask).to(AccountEmailChangeNotificationMaintenanceTask).inSingletonScope();
  container.bind<InitialOwnerBootstrapService>(UserTypes.InitialOwnerBootstrapService).to(InitialOwnerBootstrapService).inSingletonScope();
  container.bind<UserAccessService>(SharedTypes.UserAccessService).to(UserAccessServiceImpl).inSingletonScope();
  container.bind<UserInstructionService>(SharedTypes.UserInstructionService).to(UserInstructionServiceImpl).inSingletonScope();

  container.bind<UsersRouter>(UserTypes.UsersRouter).to(UsersRouter).inTransientScope();
  container.bind<UsersController>(UserTypes.UsersController).to(UsersController).inTransientScope();

  if (configService.getBoolean('cache.redis.enabled')) {
    container.bind<UserCacheService>(UserTypes.UserCacheService).to(RedisUserCacheService).inSingletonScope();
  } else {
    container.bind<UserCacheService>(UserTypes.UserCacheService).to(UserTTLCacheService).inSingletonScope();
  }
}
