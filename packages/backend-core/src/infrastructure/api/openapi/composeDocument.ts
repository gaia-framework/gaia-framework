import { isDeepStrictEqual } from 'node:util';
import { createDocument, type ZodOpenApiComponentsObject, type ZodOpenApiPathsObject } from 'zod-openapi';
import type { GaiaOpenApiExtension, HttpApiContract } from '../../../shared/http/openapi/HttpApiContract.js';
import { httpSecuritySchemes } from './httpSecurity.js';

export interface MountedHttpContract {
  contract: HttpApiContract;
  mountPath: string;
}

export interface HttpDocumentOptions {
  title: string;
  version: string;
  description?: string;
  servers?: Array<{ url: string; description?: string }>;
}

function trimPathSlashes(part: string): string {
  let start = 0;
  let end = part.length;

  while (start < end && part[start] === '/') start++;
  while (end > start && part[end - 1] === '/') end--;

  return part.slice(start, end);
}

export function joinHttpPaths(...parts: string[]): string {
  const path = parts.map(trimPathSlashes).filter(Boolean).join('/');

  return `/${path}`.replace(/:([A-Za-z]\w*)/g, '{$1}');
}

function mergeComponents(target: ZodOpenApiComponentsObject, source: ZodOpenApiComponentsObject): void {
  for (const [kind, entries] of Object.entries(source)) {
    const groups = target as Record<string, Record<string, unknown>>;
    const group = (groups[kind] ??= {});

    for (const [name, entry] of Object.entries(entries ?? {})) {
      if (Object.hasOwn(group, name) && group[name] !== entry) {
        if (!isDeepStrictEqual(group[name], entry)) {
          throw new Error(`OpenAPI component conflict: ${kind}.${name}`);
        }
      }

      group[name] = entry;
    }
  }
}

const methods = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);

function registerPathTemplate(path: string, pathTemplates: Map<string, string>): void {
  const template = path.replace(/\{[^{}]+\}/gu, '{}');
  const existing = pathTemplates.get(template);

  // OpenAPI forbids equivalent paths that differ only in parameter names, even across methods.
  if (existing && existing !== path) {
    throw new Error(`OpenAPI path template conflict: ${path} is equivalent to ${existing}`);
  }

  pathTemplates.set(template, path);
}

function mergePaths(
  paths: ZodOpenApiPathsObject,
  mounted: MountedHttpContract,
  operationIds: Set<string>,
  pathTemplates: Map<string, string>,
): void {
  for (const [relativePath, item] of Object.entries(mounted.contract.paths)) {
    const path = joinHttpPaths(mounted.mountPath, relativePath);
    registerPathTemplate(path, pathTemplates);

    if (!item || '$ref' in item) {
      throw new Error(`OpenAPI path must have inline operations: ${mounted.contract.router} ${path}`);
    }

    const destination = (paths[path] ??= {});

    for (const [key, value] of Object.entries(item)) {
      if (Object.hasOwn(destination, key)) {
        throw new Error(`OpenAPI path conflict: ${key.toUpperCase()} ${path}`);
      }

      if (methods.has(key)) {
        const operation = value as { operationId?: string };

        if (!operation.operationId || operationIds.has(operation.operationId)) {
          throw new Error(`Missing or duplicate OpenAPI operationId: ${operation.operationId ?? path}`);
        }

        operationIds.add(operation.operationId);
      }

      Object.assign(destination, { [key]: value });
    }
  }
}

type HttpTags = Map<string, { name: string; description?: string }>;

function collectOperationTags(tags: HttpTags, operation: { tags?: string[] }): void {
  for (const name of operation.tags ?? []) {
    if (!tags.has(name)) tags.set(name, { name });
  }
}

function collectTags(tags: HttpTags, contract: HttpApiContract): void {
  for (const tag of contract.tags ?? []) tags.set(tag.name, tag);

  for (const item of Object.values(contract.paths)) {
    for (const [method, operation] of Object.entries(item ?? {})) {
      if (!methods.has(method)) continue;

      collectOperationTags(tags, operation as { tags?: string[] });
    }
  }
}

function removeUnusedDefaultSecuritySchemes(paths: ZodOpenApiPathsObject, components: ZodOpenApiComponentsObject): void {
  // Operational listeners should not advertise authentication schemes they never use.
  const usedSecurity = new Set<string>();

  for (const item of Object.values(paths)) {
    for (const [method, operation] of Object.entries(item ?? {})) {
      if (!methods.has(method)) continue;
      const requirements = (operation as { security?: Array<Record<string, string[]>> }).security ?? [];
      requirements.flatMap(requirement => Object.keys(requirement)).forEach(name => usedSecurity.add(name));
    }
  }

  for (const name of Object.keys(httpSecuritySchemes)) {
    if (!usedSecurity.has(name)) delete components.securitySchemes?.[name];
  }
}

/** Compose static HTTP metadata without importing application bootstrap or loading configuration. */
export function composeHttpDocument(
  mounts: readonly MountedHttpContract[],
  options: HttpDocumentOptions,
): ReturnType<typeof createDocument> {
  const paths: ZodOpenApiPathsObject = {};
  const components: ZodOpenApiComponentsObject = { securitySchemes: { ...httpSecuritySchemes } };
  const tags: HttpTags = new Map();
  const operationIds = new Set<string>();
  const pathTemplates = new Map<string, string>();

  for (const mounted of mounts) {
    mergePaths(paths, mounted, operationIds, pathTemplates);
    mergeComponents(components, mounted.contract.components ?? {});

    collectTags(tags, mounted.contract);
  }

  removeUnusedDefaultSecuritySchemes(paths, components);

  return createDocument({
    openapi: '3.1.1',
    info: {
      title: options.title,
      version: options.version,
      description: options.description,
      license: { name: 'MIT', identifier: 'MIT' },
    },
    servers: options.servers ?? [{ url: '/' }],
    tags: [...tags.values()],
    paths,
    components,
  });
}

export function extensionMounts(
  apiBasePath: string,
  extensions: readonly GaiaOpenApiExtension[],
): MountedHttpContract[] {
  const ids = new Set<string>();

  return extensions.map((extension) => {
    if (!extension.id.trim() || ids.has(extension.id)) {
      throw new Error(`Missing or duplicate OpenAPI extension id: ${extension.id}`);
    }

    ids.add(extension.id);

    return { contract: extension.contract, mountPath: joinHttpPaths(apiBasePath, extension.mountPath) };
  });
}
