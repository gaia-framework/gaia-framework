import cors from 'cors';
import type { RequestHandler } from 'express';
import { ConfigService } from "@gaia-framework/config";
import { LoggerService } from "../../core/domain/ports/services/LoggerService.js";
import { getActiveConfigService } from "../runtime/runtimeContext.js";
import { AppError } from "../../shared/types/errorTypes.js";
import { resolveConfiguredOrigins } from "../../config/resolveConfiguredOrigins.js";
import { withoutTrailingSlashes } from '../../config/apiPathPrefix.js';

const GOOGLE_IDENTITY_POST_ORIGINS = new Set(['https://accounts.google.com', 'null']);

interface CorsRequestMetadata {
  readonly method: string;
  readonly path: string;
  get(name: string): string | undefined;
}

export function isGoogleIdentityRedirectPost(
  req: CorsRequestMetadata,
  configService: ConfigService,
): boolean {
  const origin = req.get('Origin');
  if (req.method !== 'POST' || !origin || !GOOGLE_IDENTITY_POST_ORIGINS.has(origin)) return false;
  const configuredRedirect = configService.getOptionalString('auth.providers.google.redirectUri');
  if (!configuredRedirect) return false;
  try {
    return req.path === new URL(configuredRedirect).pathname;
  } catch {
    return false;
  }
}

/** Provider form navigations validate their own credentials and do not use CORS response headers. */
export function providerAwareCors(logger: LoggerService, config: ConfigService): RequestHandler {
  const checkOrigin = cors(createCorsOptions(logger, config));
  return (req, res, next) => {
    if (isGoogleIdentityRedirectPost(req, config)) return next();
    if (req.method === 'POST' && req.get('Origin') === 'https://appleid.apple.com'
      && req.is('application/x-www-form-urlencoded')
      && req.path === withoutTrailingSlashes(config.getString('apiBasePath')) + '/auth/apple/callback') {
      const callback = config.getOptionalString('auth.providers.apple.callbackUrl');
      if (callback && URL.canParse(callback) && new URL(callback).pathname === req.path) return next();
    }
    return checkOrigin(req, res, next);
  };
}

export function createCorsOptions(
  logger: LoggerService,
  configService: ConfigService = getActiveConfigService(),
) {
  return {
    origin: (origin: any, callback: any) => {
      logger.debug(`Performing CORS validation for request origin: ${origin}`);
      const allowedOrigins = resolveConfiguredOrigins(configService);

      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        logger.warn(`Rejected request origin '${origin}'. Allowed origins: ${allowedOrigins.join(', ')}`);
        callback(new AppError(403, 'Request origin is not allowed.', { code: 'origin_not_allowed' }));
      }
    },
    // Allow credentials (cookies, auth headers)
    credentials: true,
    // Allow all required HTTP methods
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    // Allow required headers
    allowedHeaders: [
      'X-GAIA-Capabilities', // Older browser SDKs still send this header on Run creation.
      'Content-Type',
      'Authorization',
      'X-Requested-With',
      'Client-Mutation-Id',
      'Idempotency-Key',
      'X-GAIA-Client',
      'X-GAIA-CSRF',
      'X-Passkey-Verification-Token',
    ],
  };
}
