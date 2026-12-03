import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { generateBackendOpenApi } from '../../packages/backend-core/src/infrastructure/api/openapi/generate.js';
import { writeOpenApiDocument } from '../../packages/backend-core/src/infrastructure/api/openapi/writeOpenApiDocument.js';
import { createFcmPreflightHttpDocument } from '../../apps/backend/src/commands/fcm-preflight-health-server.openapi.js';
import { createCliLoopbackHttpDocument } from '../../packages/cli-core/src/auth/OAuthBrowserFlow.openapi.js';
import { createBrowserStartupHttpDocument } from '../../apps/workspace-executor/src/isolated/workload/browser/BrowserStartupPage.openapi.js';

import { createGatewayDocument } from '../../apps/mcp-gateway/server.openapi.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
generateBackendOpenApi();

for (const service of [
  { directory: 'apps/mcp-gateway', name: 'mcp-gateway', createDocument: createGatewayDocument },
  { directory: 'apps/backend', name: 'fcm-preflight', createDocument: createFcmPreflightHttpDocument },
  { directory: 'packages/cli-core', name: 'cli-loopback', createDocument: createCliLoopbackHttpDocument },
]) {
  const { version } = JSON.parse(readFileSync(join(root, service.directory, 'package.json'), 'utf8')) as {
    version: string;
  };
  const document = service.createDocument(version);
  writeOpenApiDocument(join(root, service.directory, 'build/openapi'), service.name, document);
}

writeOpenApiDocument(join(root, 'apps/workspace-executor/build/openapi'), 'browser-startup', createBrowserStartupHttpDocument());

console.log('Generated the GAIA HTTP service specifications.');
