import winston from 'winston';
import { LoggerFactory } from './base/LoggerFactory.js';
import { ConfigService } from '@gaia-framework/config';

export class WinstonLoggerFactory implements LoggerFactory<winston.Logger> {
  constructor(private readonly configService: ConfigService) {}

  createLogger(): winston.Logger {
    const logLevel = this.configService.getString('logging.level');
    const nodeEnv = this.configService.getString('nodeEnv');
    const serviceName = this.configService.getOptionalString('service.name') || 'backend';
    const logFormat = winston.format.printf(
      ({ level, message, timestamp, service, ...meta }) => {
        // Pulls the ID from the active ALS store
        const metaString =
          typeof meta === 'string'
            ? meta
            : Object.keys(meta).length
              ? JSON.stringify(meta)
              : '';

        const logParts = [
          `[${timestamp}]`,
          `[${level}]`,
          service ? `[${service}]` : undefined,
          message,
          metaString,
        ].filter(Boolean);

        return logParts.join(' ');
      },
    );

    return winston.createLogger({
      level: logLevel,
      defaultMeta: { service: serviceName },
      format: winston.format.combine(
        winston.format.timestamp(),
        logFormat, // this is used by default for transports unless overridden
      ),
      transports: [
        new winston.transports.Console({
          level: logLevel,
          format: nodeEnv === 'production'
            ? winston.format.combine(
              winston.format.timestamp(),
              winston.format.json(),
            )
            : winston.format.combine(
              winston.format.colorize(),
              winston.format.timestamp(),
              logFormat,
            ),
        }),
        new winston.transports.DailyRotateFile({
          filename: 'logs/error-%DATE%.log',
          datePattern: 'YYYY-MM-DD',
          level: 'error',
          format: winston.format.combine(
            winston.format.timestamp(),
            winston.format.json(),
          ),
        }),
        new winston.transports.DailyRotateFile({
          filename: 'logs/combined-%DATE%.log',
          datePattern: 'YYYY-MM-DD',
          format: winston.format.combine(
            winston.format.timestamp(),
            winston.format.json(),
          ),
        }),
      ],
    });
  }
}