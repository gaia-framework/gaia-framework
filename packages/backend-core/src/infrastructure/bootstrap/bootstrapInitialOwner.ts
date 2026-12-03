import type { InitialOwnerBootstrapService } from '../../modules/user/application/services/InitialOwnerBootstrapService.js';
import UserTypes from '../../modules/user/infrastructure/di/types.js';
import { getActiveConfigService, getActiveContainer } from '../runtime/runtimeContext.js';

export async function bootstrapInitialOwner(): Promise<void> {
  const container = getActiveContainer();
  const config = getActiveConfigService();
  const service = container.get<InitialOwnerBootstrapService>(UserTypes.InitialOwnerBootstrapService);

  await service.bootstrapInitialOwner({
    email: config.getString('initialOwnerEmail') || undefined,
    password: config.getString('initialOwnerPassword') || undefined,
  });
}
