import express, { type Express } from 'express';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { dump } from 'js-yaml';
import type { GaiaOpenApiExtension } from '../../../shared/http/openapi/HttpApiContract.js';
import { createGaiaOpenApiDocument, type GaiaOpenApiOptions } from './createGaiaOpenApiDocument.js';
import { joinHttpPaths } from './composeDocument.js';

interface DocumentationState extends Pick<GaiaOpenApiOptions, 'info' | 'servers'> {
  apiBasePath: string;
  extensions: GaiaOpenApiExtension[];
  serialized?: { json: string; yaml: string };
}

const states = new WeakMap<Express, DocumentationState>();

function serialize(state: DocumentationState) {
  if (!state.serialized) {
    const document = createGaiaOpenApiDocument({
      apiBasePath: state.apiBasePath, info: state.info, servers: state.servers, extensions: state.extensions,
    });
    state.serialized = {
      json: `${JSON.stringify(document, null, 2)}\n`,
      yaml: dump(document, { noRefs: true, lineWidth: 120 }),
    };
  }

  return state.serialized;
}

export function registerOpenApiExtension(app: Express, extension: GaiaOpenApiExtension): void {
  const state = states.get(app);

  if (!state) {
    return;
  }

  const extensions = [...state.extensions, extension];
  // Validate before changing the served contract, including conflicts with core operations.
  createGaiaOpenApiDocument({ apiBasePath: state.apiBasePath, info: state.info, servers: state.servers, extensions });
  state.extensions = extensions;
  state.serialized = undefined;
}

function scalarAssetPath(): string {
  const asset = new URL('../../../../openapi/scalar.js', import.meta.url);

  if (existsSync(asset)) {
    return fileURLToPath(asset);
  }

  // Source-mode development still serves the installed, locked local bundle.
  const entrypoint = createRequire(import.meta.url).resolve('@scalar/api-reference');
  return fileURLToPath(new URL('browser/standalone.js', pathToFileURL(entrypoint)));
}

function htmlAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** Mount only when explicitly enabled. API authentication is not changed by these public routes. */
export function configureOpenApiDocumentation(
  app: Express,
  options: { enabled: boolean; apiBasePath: string } & Pick<GaiaOpenApiOptions, 'info' | 'servers'>,
): void {
  if (!options.enabled) {
    return;
  }

  const state: DocumentationState = {
    apiBasePath: options.apiBasePath,
    info: options.info ? { ...options.info } : undefined,
    servers: options.servers?.map(server => ({ ...server })),
    extensions: [],
  };
  states.set(app, state);
  const router = express.Router();

  router.get('/openapi.json', (_request, response) => {
    response.type('application/json').send(serialize(state).json);
  });

  router.get('/openapi.yaml', (_request, response) => {
    response.type('application/yaml').send(serialize(state).yaml);
  });

  router.get('/docs/scalar.js', (_request, response) => {
    response.type('application/javascript').send(readFileSync(scalarAssetPath()));
  });

  router.get('/docs/config.js', (_request, response) => {
    const configuration = {
      url: joinHttpPaths(options.apiBasePath, '/openapi.json'),
      persistAuth: false,
      telemetry: false,
      agent: { disabled: true },
      proxyUrl: '',
      showDeveloperTools: 'never',
      hideClientButton: true,
      withDefaultFonts: false,
    };
    const json = JSON.stringify(configuration).replaceAll('<', String.raw`\u003c`);
    response.type('application/javascript').send(`Scalar.createApiReference('#app', ${json});\n`);
  });

  router.get('/docs', (_request, response) => {
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
    const assets = htmlAttribute(joinHttpPaths(options.apiBasePath, '/docs'));
    response
      .type('html')
      .send(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${htmlAttribute(state.info?.title ?? 'GAIA API reference')}</title></head><body><div id="app"></div><script src="${assets}/scalar.js"></script><script src="${assets}/config.js"></script></body></html>`,
      );
  });

  app.use(options.apiBasePath, router);
}
