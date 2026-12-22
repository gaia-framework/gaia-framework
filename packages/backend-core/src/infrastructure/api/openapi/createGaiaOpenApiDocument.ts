import { coreHttpContracts } from '../../../core/infrastructure/api/v1/openapi/coreContracts.js';
import type { GaiaOpenApiExtension } from '../../../shared/http/openapi/HttpApiContract.js';
import { composeHttpDocument, extensionMounts, joinHttpPaths, type MountedHttpContract } from './composeDocument.js';
import { deviceMediaHttpContracts } from './deviceMediaContracts.js';
import { moduleHttpContracts } from './moduleContracts.js';
import { rootHttpContract } from './root.openapi.js';
import { documentationHttpContract } from './documentation.openapi.js';
import { readBackendPackageVersion } from './packageMetadata.js';
import { addRequestParserResponses } from './requestParserResponses.js';
import { addRateLimitResponses } from './rateLimitResponses.js';
import { gaiaRouterMounts } from '../v1/gaiaRouterMounts.js';

export interface GaiaOpenApiOptions {
  apiBasePath?: string;
  info?: { title?: string; version?: string; description?: string };
  servers?: Array<{ url: string; description?: string }>;
  extensions?: readonly GaiaOpenApiExtension[];
}

export { gaiaRouterMounts };

export function getGaiaHttpContracts() {
  return [...coreHttpContracts, ...moduleHttpContracts, ...deviceMediaHttpContracts];
}

/** These adapters register directly on IntegrationsRouter through mount(router, ...). */
const integrationAdapterMounts: Readonly<Record<string, string>> = {
  DeskController: gaiaRouterMounts.IntegrationsRouter,
  GoogleIntegrationsController: gaiaRouterMounts.IntegrationsRouter,
  MicrosoftIntegrationsController: gaiaRouterMounts.IntegrationsRouter,
};

export function getGaiaContractMounts(apiBasePath = '/api/v1'): MountedHttpContract[] {
  const mounts = getGaiaHttpContracts().map((contract) => {
    const mountPath = gaiaRouterMounts[contract.router] ?? integrationAdapterMounts[contract.router];

    if (!mountPath) {
      throw new Error(`No HTTP mount declared for ${contract.router}`);
    }

    return { contract, mountPath: joinHttpPaths(apiBasePath, mountPath) };
  });

  return [
    { contract: rootHttpContract, mountPath: '/' },
    ...mounts,
    { contract: documentationHttpContract, mountPath: apiBasePath },
  ];
}

export function createGaiaOpenApiDocument(options: GaiaOpenApiOptions = {}): ReturnType<typeof composeHttpDocument> {
  const apiBasePath = options.apiBasePath ?? '/api/v1';
  const mounts = getGaiaContractMounts(apiBasePath);
  const allMounts = [...mounts, ...extensionMounts(apiBasePath, options.extensions ?? [])];

  const document = composeHttpDocument(
    allMounts,
    {
      title: options.info?.title ?? 'GAIA Framework HTTP API',
      version: options.info?.version ?? readBackendPackageVersion(),
      description:
        options.info?.description ??
        'Complete GAIA HTTP contract. Optional operations describe their configuration prerequisites. WebSocket, MQTT and media session protocols are documented separately. Authentication is operation-specific.',
      servers: options.servers,
    },
  );

  addRequestParserResponses(document, mounts);
  // Root health/discovery handlers are registered before the shared limiter in server.ts.
  addRateLimitResponses(document, allMounts.filter(({ contract }) => contract !== rootHttpContract));
  return document;
}
