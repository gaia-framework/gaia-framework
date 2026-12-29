import { createCodeTasksHttpDocument } from '../../code/openapi/CodeTasks.openapi.js';
import { createCodeWorkerHttpDocument } from '../../code/openapi/CodeWorker.openapi.js';
import { copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeOpenApiDocument } from './writeOpenApiDocument.js';
import { createGaiaOpenApiDocument } from './createGaiaOpenApiDocument.js';
import { createColdRecoveryIssuerHttpDocument } from '../../../modules/workspaces/infrastructure/recovery/operator/authority/RecoveryColdMachineAuthority.openapi.js';
import { createColdRecoveryBlobHttpDocument } from '../../../modules/workspaces/infrastructure/recovery/operator/azure/AzureBlobRecoveryWriter.openapi.js';
import { composeHttpDocument } from './composeDocument.js';
import { voiceMediaHostHttpContract } from '../../workers/voice/VoiceMediaHost.openapi.js';
import { workerHealthHttpContract } from '../../server/startWorkerHealthServer.openapi.js';
import { findBackendPackageRoot, readBackendPackageVersion } from './packageMetadata.js';
export { findBackendPackageRoot } from './packageMetadata.js';

export function generateBackendOpenApi(): string {
  const root = findBackendPackageRoot();
  const version = readBackendPackageVersion();
  const output = join(root, 'build/openapi');
  writeOpenApiDocument(output, 'openapi', createGaiaOpenApiDocument({ info: { version } }));
  writeOpenApiDocument(
    output,
    'voice-media-worker',
    composeHttpDocument([{ contract: voiceMediaHostHttpContract, mountPath: '/' }], {
      title: 'GAIA voice media worker HTTP API',
      version,
      description: 'Internal operational listener. Voice WebSocket lanes are a separate protocol.',
    }),
  );
  writeOpenApiDocument(
    output,
    'worker-health',
    composeHttpDocument([{ contract: workerHealthHttpContract, mountPath: '/' }], {
      title: 'GAIA worker health HTTP API',
      version,
      description: 'Operational probes shared by GAIA worker process roles.',
    }),
  );
  writeOpenApiDocument(output, 'cold-recovery-authority', createColdRecoveryIssuerHttpDocument());
  writeOpenApiDocument(output, 'cold-recovery-blob', createColdRecoveryBlobHttpDocument());
  writeOpenApiDocument(output, 'code-tasks', createCodeTasksHttpDocument(version));
  writeOpenApiDocument(output, 'code-worker', createCodeWorkerHttpDocument(version));
  const scalarRoot = new URL('./', import.meta.resolve('@scalar/api-reference'));
  copyFileSync(new URL('browser/standalone.js', scalarRoot), join(output, 'scalar.js'));
  copyFileSync(join(root, 'resources/openapi/SCALAR-LICENSE'), join(output, 'SCALAR-LICENSE'));

  return output;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  console.log(`Generated OpenAPI documents in ${generateBackendOpenApi()}`);
}
