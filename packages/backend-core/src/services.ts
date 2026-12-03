import CoreTypes from './core/infrastructure/di/types.js';
import { LoggerService } from './core/domain/ports/services/LoggerService.js';
import { ConfigService } from '@gaia-framework/config';
import { getActiveContainer } from './infrastructure/runtime/runtimeContext.js';
import { SharedTypes } from './shared/di/types.js';
import { ConnectedDeviceActionsService } from './shared/application/services/devices/ConnectedDeviceActionsService.js';

/**
 * Defines the set of core services available via dependency injection.
 */
export interface Services {
  logger: LoggerService;
  config: ConfigService;
  connectedDeviceActions: ConnectedDeviceActionsService;
}

export const services: Services = {
  get logger(): LoggerService {
    return getActiveContainer().get<LoggerService>(CoreTypes.LoggerService);
  },
  get config(): ConfigService {
    return getActiveContainer().get<ConfigService>(CoreTypes.ConfigService);
  },
  get connectedDeviceActions(): ConnectedDeviceActionsService {
    return getActiveContainer().get<ConnectedDeviceActionsService>(SharedTypes.ConnectedDeviceActionsService);
  },
};
