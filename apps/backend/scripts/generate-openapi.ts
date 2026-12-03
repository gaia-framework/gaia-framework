import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { writeOpenApiDocument } from '@gaia-framework/backend-core/openapi';

// The operational listener has a plain-data contract and does not start the application.
const { createFcmPreflightHttpDocument } = await import(
  new URL('../build/commands/fcm-preflight-health-server.openapi.js', import.meta.url).href
);

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

const document = createFcmPreflightHttpDocument(version);
const directory = new URL('../build/openapi/', import.meta.url);

writeOpenApiDocument(fileURLToPath(directory), 'fcm-preflight', document);
