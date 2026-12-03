import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import type {
  OperationsStatusService,
  OperationsStatusSnapshot,
} from '../../shared/interfaces/OperationsStatusService.js';
import CoreTypes from '../../core/infrastructure/di/types.js';
import { gaiaProcessHealth } from './GaiaProcessHealth.js';

@injectable()
export class GaiaOperationsStatusService implements OperationsStatusService {
  constructor(@inject(CoreTypes.ConfigService) private readonly configService: ConfigService) {}

  async getStatus(): Promise<OperationsStatusSnapshot> {
    const readiness = await gaiaProcessHealth.getReadiness();
    return {
      version: process.env.GAIA_VERSION ?? process.env.npm_package_version ?? 'unknown',
      commit: process.env.GAIA_GIT_COMMIT ?? null,
      deploymentMode: this.configService.getOptionalString('runtime.deploymentMode') ?? 'standalone',
      processRole: readiness.processRole ?? this.configService.getOptionalString('runtime.processRole') ?? 'combined',
      migrationMode: process.env.DATABASE_MIGRATIONS_MODE ?? 'auto',
      ready: readiness.ready,
      dependencies: readiness.dependencies,
      observedAt: new Date().toISOString(),
    };
  }
}
