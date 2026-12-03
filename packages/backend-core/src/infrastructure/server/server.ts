import { apiPathPrefix } from '../../config/apiPathPrefix.js';
import express, { Express } from 'express';
import { createServer as createHttpServer, Server as HttpServer, Server } from 'node:http';
import { createServer as createHttpsServer, Server as HttpsServer } from 'node:https';
import { Socket } from 'node:net';
import { readFileSync } from 'node:fs';
import helmet from "helmet";
import cookieParser from "cookie-parser";
import bodyParser from "body-parser";
import { providerAwareCors } from './cors.js';
import { createApiJsonParser } from './createApiJsonParser.js';
import router from '../api/v1/router.js';
import type { GaiaBackendOptions } from '../types/GaiaBackendOptions.js';
import { configureOpenApiDocumentation } from '../api/openapi/OpenApiDocumentation.js';
import logger from '../../core/infrastructure/api/v1/middleware/loggerMiddleware.js';
import { RootTypes } from '../di/types.js';
import { WebSocketServer } from '../websockets/WebSocketServer.js';
import { MetricsMiddleware } from '../../modules/admin/infrastructure/api/v1/middleware/metricsMiddleware.js';
import AdminTypes from '../../modules/admin/infrastructure/di/types.js';
import { LoggerService } from '../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../core/infrastructure/di/types.js';
import { HttpMetricsMiddleware } from '../api/v1/middleware/HttpMetricsMiddleware.js';
import { DatabaseClient } from '../persistence/client/DatabaseClient.js';
import { WebhookTypes } from '../../modules/webhooks/infrastructure/di/types.js';
import { WebhookRouter } from '../../modules/webhooks/infrastructure/api/WebhookRouter.js';
import { WorkerHostHandle } from '../../shared/runtime/workers/WorkerHostHandle.js';
import { shutdownGaiaTelemetry } from '../telemetry/instrumentation.js';
import { getActiveContainer } from '../runtime/runtimeContext.js';
import { ConfigService } from '@gaia-framework/config';
import { installResponseFinishListenerDiagnostics } from './responseFinishListenerDiagnostics.js';
import { responseListenerBudget } from './responseListenerBudget.js';
import { CodeReviewWebhookRouter } from '../../modules/code-review/infrastructure/api/CodeReviewWebhookRouter.js';
import { CodeReviewTypes } from '../../modules/code-review/infrastructure/di/types.js';
import { gaiaProcessHealth } from '../runtime/GaiaProcessHealth.js';
import { createGaiaRateLimiter } from './rateLimiting/createGaiaRateLimiter.js';
import { SharedTypes } from '../../shared/di/types.js';
import type { RateLimitStoreFactory } from '../../shared/http/RateLimitStoreFactory.js';
import { sanitizeRequestPathForObservability } from '../../shared/http/sanitizeRequestPathForObservability.js';
import AuthTypes from '../../modules/auth/infrastructure/di/types.js';
import { OAuthController } from '../../modules/auth/infrastructure/api/v1/controllers/OAuthController.js';
import { createAndroidDigitalAssetLinks } from '../../modules/auth/domain/models/AndroidAppIdentity.js';

export interface ServerStartOptions {
  workerHosts?: WorkerHostHandle[];
}

export interface ManagedServerStartOptions {
  registerProcessHandlers?: boolean;
  onShutdown?: () => Promise<void>;
}

export interface ManagedServerHandle {
  server: HttpServer | HttpsServer;
  shutdown(): Promise<void>;
}

export interface AppleAppSiteAssociation {
  webcredentials: { apps: string[] };
  applinks: {
    apps: string[];
    details: Array<{ appID: string; paths: string[] }>;
  };
}

export function createAppleAppSiteAssociation(
  configService: Pick<ConfigService, 'getOptionalString'>,
): AppleAppSiteAssociation | null {
  const teamId = configService.getOptionalString('auth.providers.apple.teamId')
    ?? configService.getOptionalString('notifications.push.apns.teamId');
  const bundleId = configService.getOptionalString('auth.providers.apple.bundleId')
    ?? configService.getOptionalString('notifications.push.apns.bundleId');

  if (!teamId || !bundleId)
    return null;

  const appID = `${teamId}.${bundleId}`;

  return {
    webcredentials: { apps: [appID] },
    applinks: {
      apps: [],
      details: [
        {
          appID,
          paths: [
            '/oauth/native/ios/callback',
            '/account-access/native/ios/callback',
          ],
        }
      ],
    },
  };
}

export function buildExpressApp(loggerService: LoggerService, openapi?: GaiaBackendOptions['openapi']): Express {
  const container = getActiveContainer();
  const app = express();
  const configService = container.get<ConfigService>(CoreTypes.ConfigService);
  const codeReviewWebhookRouter = container.get<CodeReviewWebhookRouter>(CodeReviewTypes.CodeReviewWebhookRouter);
  const oauthController = container.get<OAuthController>(AuthTypes.OAuthController);

  if (
    configService.getOptionalBoolean('observability.debug.responseFinishListeners.enabled') === true ||
    process.env.GAIA_DEBUG_RESPONSE_FINISH_LISTENERS === 'true'
  ) {
    installResponseFinishListenerDiagnostics(loggerService, {
      threshold: configService.getOptionalNumber('observability.debug.responseFinishListeners.threshold') ?? 10,
    });
  }

  if (configService.getBoolean('logging.providers.otel.enabled')) {
    app.use(responseListenerBudget({
      maxListeners: configService.getOptionalNumber('logging.providers.otel.responseMaxListeners') ?? 64,
    }));
  }

  const metricsMiddleware = container.get<MetricsMiddleware>(AdminTypes.MetricsMiddleware);
  const requestDurationMiddleware = container.get<HttpMetricsMiddleware>(RootTypes.HttpMetricsMiddleware);
  const rateLimitStoreFactory = container.get<RateLimitStoreFactory>(SharedTypes.RateLimitStoreFactory);

  app.get('/health', (_, res) => {
    res.status(200).send('OK');
  });

  app.get('/health/live', (_request, response) => {
    response.status(gaiaProcessHealth.isLive() ? 200 : 500).json({
      status: "live",
    });
  });

  app.get('/health/ready', async (_request, response) => {
    const snapshot = await gaiaProcessHealth.getReadiness();
    response.status(snapshot.ready ? 200 : 503).json(snapshot);
  });

  app.get("/", (_, res) => {
    res.status(200).json({ message: "Welcome to the GAIA Framework API" });
  });

  app.get('/.well-known/apple-app-site-association', (_req, res) => {
    const association = createAppleAppSiteAssociation(configService);

    if (!association) {
      res.status(404).json({ error: 'Apple app association is not configured' });

      return;
    }

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.status(200).send(association);
  });

  app.get('/.well-known/assetlinks.json', (_req, res) => {
    const association = createAndroidDigitalAssetLinks(configService);

    if (!association) {
      res.status(404).json({ error: 'Android app association is not configured' });

      return;
    }

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.status(200).send(association);
  });

  app.get('/.well-known/oauth-authorization-server', (req, res) => oauthController.authorizationServerMetadata(req, res));
  app.get('/.well-known/jwks.json', (req, res) => oauthController.jwks(req, res));

  const trustProxyValue = process.env.TRUST_PROXY;

  if (trustProxyValue) {
    app.set("trust proxy", parseTrustProxy(trustProxyValue));
  }

  const apiLimiter = createGaiaRateLimiter({
    namespace: "api-global",
    failurePolicy: "open",
    windowMs: 1 * 60 * 1000,
    max: 1000,
    message: 'Too many requests from this IP, please try again after some time.',
    headers: true,
    handler: (req, res, _, options) => {
      let userId = 'unauthenticated';

      if ('userId' in req && typeof req.userId === 'string') {
        userId = req.userId;
      }

      const requestPath = sanitizeRequestPathForObservability(req.path);
      loggerService.warn(`[RateLimit] Limit hit for IP: ${req.ip}, path: ${requestPath}, userId: ${userId}`);
      res.status(options.statusCode || 429).json({ error: options.message });
    }
  }, rateLimitStoreFactory);

  app.use((req, res, next) => {
    if (req.path === '/health' || req.path === '/health/live' || req.path === '/health/ready') {
      return next();
    }

    return apiLimiter(req, res, next);
  });

  const apiBasePath = apiPathPrefix(configService.getString('apiBasePath'));
  const webhooksRouter = container.get<WebhookRouter>(WebhookTypes.WebhookRouter);

  app.use(
    helmet({
      frameguard: { action: 'deny' },
      // Only set in production if localhost isn't working
      hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
      noSniff: true,
    })
  );
  app.disable('x-powered-by');
  app.use(providerAwareCors(loggerService, configService));
  app.use(cookieParser());
  app.use(
    `${apiBasePath}/webhooks`,
    logger(loggerService),
    metricsMiddleware.middleware,
    requestDurationMiddleware.middleware,
    webhooksRouter.router
  );
  app.use(
    `${apiBasePath}/code-reviews/webhooks`,
    logger(loggerService),
    metricsMiddleware.middleware,
    requestDurationMiddleware.middleware,
    codeReviewWebhookRouter.router,
  );
  app.use(createApiJsonParser(apiBasePath));
  app.use(express.urlencoded({ limit: '25mb', extended: true }));
  app.use(bodyParser.raw({ type: 'application/octet-stream', limit: '25mb' }));
  app.use(logger(loggerService));
  app.use(metricsMiddleware.middleware);
  app.use(requestDurationMiddleware.middleware);

  app.use(apiBasePath, router());

  configureOpenApiDocumentation(app, {
    ...openapi,
    enabled: configService.getBoolean('openapi.enabled'),
    apiBasePath: apiBasePath || '/',
  });

  return app;
}

// Start HTTP or HTTPS server with the configured app
export function startManagedServer(
  app: Express,
  loggerService: LoggerService,
  options?: ManagedServerStartOptions,
): ManagedServerHandle {
  const container = getActiveContainer();
  const port = resolveServerPort(process.env.PORT);
  const host = process.env.HOST;
  const shutdownDrainTimeoutMs = 5_000;

  const configureServerTimeouts = (server: HttpServer | HttpsServer) => {
    server.keepAliveTimeout = 60_000;
    server.headersTimeout = 65_000;
  };

  const startHttpsServer = (app: Express): HttpsServer => {
    const sslOptions = {
      key: readFileSync(process.env.SSL_KEY_PATH || '/mnt/tls/tls.key'),
      cert: readFileSync(process.env.SSL_CERT_PATH || '/mnt/tls/tls.crt'),
    };
    const server = createHttpsServer(sslOptions, app);
    configureServerTimeouts(server);

    if (host) {
      return server.listen(port, host, () => {
        loggerService.info(`HTTPS server running on ${host}:${port}`);
      });
    }

    return server.listen(port, () => {
      loggerService.info(`HTTPS server running on port ${port} (all interfaces)`);
    });
  };

  const startHttpServer = (app: Express): HttpServer => {
    const server = createHttpServer(app);
    configureServerTimeouts(server);

    if (host) {
      return server.listen(port, host, () => {
        loggerService.info(`HTTP server running on ${host}:${port}`);
      });
    }

    return server.listen(port, () => {
      loggerService.info(`HTTP server running on port ${port} (all interfaces)`);
    });
  };

  let server: HttpServer | HttpsServer;

  if (process.env.NODE_ENV === 'production' && process.env.USE_HTTPS === 'true') {
    server = startHttpsServer(app);
  } else {
    server = startHttpServer(app);
  }

  const activeSockets = new Set<Socket>();
  server.on('connection', (socket: Socket) => {
    activeSockets.add(socket);
    socket.on('close', () => {
      activeSockets.delete(socket);
    });
  });

  // Updates the container with the server instance, needed for injection in other classes
  container.bind<Server>(RootTypes.Server).toConstantValue(server);

  const webSocketServer = container.get<WebSocketServer>(RootTypes.WebsocketServer);
  webSocketServer.setup();

  let shutdownPromise: Promise<void> | undefined;
  let shutdownSignal: 'SIGINT' | 'SIGTERM' | undefined;
  let shutdownSignalCount = 0;
  let manualInterruptCount = 0;
  let forceClosedActiveConnections = false;

  const forceCloseActiveServerConnections = (reason: string, signal: 'SIGINT' | 'SIGTERM' | 'manual') => {
    if (forceClosedActiveConnections) {
      return;
    }

    forceClosedActiveConnections = true;
    const remainingSocketCount = activeSockets.size;

    loggerService.warn(reason, {
      remainingSocketCount,
      shutdownDrainTimeoutMs,
      signal,
    });

    server.closeAllConnections?.();

    for (const socket of activeSockets) {
      socket.destroy();
    }
  };

  const shutdown = async () => {
    if (!shutdownPromise) {
      gaiaProcessHealth.beginDrain();
      shutdownPromise = new Promise<void>((resolve, reject) => {
        const websocketDrain = webSocketServer.close();
        server.closeIdleConnections?.();

        const forceCloseTimer = setTimeout(() => {
          if (activeSockets.size > 0) {
            forceCloseActiveServerConnections(
              'Force-closing remaining server sockets after graceful shutdown timeout',
              shutdownSignal ?? 'manual',
            );
          }
        }, shutdownDrainTimeoutMs);

        server.close(() => {
          void (async () => {
            try {
              clearTimeout(forceCloseTimer);
              loggerService.info('HTTP server closed');

              await websocketDrain;

              if (options?.onShutdown) {
                await options.onShutdown();
              }

              resolve();
            } catch (error) {
              reject(error);
            }
          })();
        });
      }).finally(() => {
        if (options?.registerProcessHandlers !== false) {
          process.off('SIGINT', handleSigint);
          process.off('SIGTERM', handleSigterm);
        }
      });
    }

    await shutdownPromise;
  };

  const handleShutdownSignal = (signal: 'SIGINT' | 'SIGTERM') => {
    shutdownSignalCount += 1;

    if (shutdownPromise) {
      if (signal === 'SIGINT') {
        manualInterruptCount += 1;
      }

      const logContext = {
        pid: process.pid,
        uptimeSeconds: Math.floor(process.uptime()),
        port,
        host: host ?? 'all-interfaces',
        signal,
        shutdownSignal: shutdownSignal ?? 'manual',
        shutdownSignalCount,
        manualInterruptCount,
      };

      if (signal === 'SIGINT' && manualInterruptCount === 1) {
        loggerService.warn(
          `${signal} signal received while shutdown is already in progress: force-closing active server connections`,
          logContext
        );
        forceCloseActiveServerConnections(
          'Force-closing active server sockets after repeated manual interrupt',
          signal,
        );

        return;
      }

      if (signal === 'SIGINT' && manualInterruptCount >= 2) {
        loggerService.error(`${signal} signal received again while shutdown is already in progress: exiting immediately`, logContext);
        process.exit(1);
      }

      loggerService.info(
        `${signal} signal received while shutdown is already in progress; continuing graceful shutdown`,
        logContext
      );

      return;
    }

    shutdownSignal = signal;

    if (signal === 'SIGINT') {
      manualInterruptCount = 0;
    }

    loggerService.info(`${signal} signal received in server: shutting down gracefully`, {
      pid: process.pid,
      uptimeSeconds: Math.floor(process.uptime()),
      port,
      host: host ?? 'all-interfaces',
      signal,
      shutdownSignalCount,
    });

    void shutdown()
      .then(() => {
        process.exit(0);
      })
      .catch((error) => {
        loggerService.error('Failed during server shutdown', {
          error: error instanceof Error ? error.message : String(error),
          signal,
        });
        process.exit(1);
      });
  };

  const handleSigint = () => {
    handleShutdownSignal('SIGINT');
  };

  const handleSigterm = () => {
    handleShutdownSignal('SIGTERM');
  };

  if (options?.registerProcessHandlers !== false) {
    process.on('SIGINT', handleSigint);
    process.on('SIGTERM', handleSigterm);
  }

  return { server, shutdown };
}

export function resolveServerPort(value?: string): number {
  if (value === undefined || value.trim() === "")
    return 3001;

  const port = Number(value);

  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("PORT must be an integer between 0 and 65535");
  }

  return port;
}

export function startServer(
  app: Express,
  loggerService: LoggerService,
  dbClient?: DatabaseClient,
  options?: ServerStartOptions,
): HttpServer | HttpsServer {
  const workerHosts = options?.workerHosts ?? [];

  return startManagedServer(app, loggerService, {
    registerProcessHandlers: true,
    onShutdown: async () => {
      if (workerHosts.length > 0) {
        await Promise.allSettled(workerHosts.map((workerHost) => workerHost.stop()));
      }

      if (dbClient) {
        await dbClient.disconnect();
      }

      await shutdownGaiaTelemetry();
    },
  }).server;
}

function parseTrustProxy(value: any) {
  if (value == null || value === "")
    return false;
  if (value === "true")
    return true;
  if (value === "false")
    return false;

  // number of hops
  if (/^\d+$/.test(value))
    return Number(value);

  // allow comma-separated IPs/subnets, e.g. "10.0.0.0/8,192.168.0.0/16"
  return value.split(",").map((s: any) => s.trim()).filter(Boolean);
}
