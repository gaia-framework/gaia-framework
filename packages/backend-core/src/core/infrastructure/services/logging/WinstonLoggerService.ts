import { flushLatencyDiagnostics } from '../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { inject, injectable } from 'inversify';
import * as winston from 'winston';
import 'winston-daily-rotate-file';
import { LoggerService } from '../../../domain/ports/services/LoggerService.js';
import { WinstonLoggerFactory } from '../../logging/WinstonLoggerFactory.js';
import { LoggerFactory } from '../../logging/base/LoggerFactory.js';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../di/types.js';

/**
 * WinstonLoggerService class provides logging functionality using winston library.
 */
@injectable()
export class WinstonLoggerService implements LoggerService {
  private readonly logger: winston.Logger;

  constructor(
    @inject(CoreTypes.ConfigService) configService: ConfigService
  ) {
    const factory: LoggerFactory<winston.Logger> = new WinstonLoggerFactory(configService);
    this.logger = factory.createLogger();
  }

  public isDebugEnabled(): boolean {
    return this.logger.isDebugEnabled();
  }

  public info(message: string, ...meta: any[]) {
    this.logger.info(message, ...meta);
  }

  public warn(message: string, ...meta: any[]) {
    this.logger.warn(message, ...meta);
  }

  public error(message: string, ...meta: any[]) {
    this.logger.error(message, ...meta);
  }

  public debug(message: string, ...meta: any[]) {
    this.logger.debug(message, ...meta);
  }

  public async shutdown(): Promise<void> {
    flushLatencyDiagnostics();
    this.logger.close();
  }
}
