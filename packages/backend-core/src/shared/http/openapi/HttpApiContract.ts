import type { ZodOpenApiComponentsObject, ZodOpenApiPathsObject } from 'zod-openapi';

/** HTTP adapter metadata. Paths are relative to the owning router's mount. */
export interface HttpApiContract {
  router: string;
  paths: ZodOpenApiPathsObject;
  components?: ZodOpenApiComponentsObject;
  tags?: Array<{ name: string; description?: string }>;
}

/** A consumer's static contract can be generated without executing its plugin. */
export interface GaiaOpenApiExtension {
  id: string;
  mountPath: string;
  contract: HttpApiContract;
}

export interface HttpRouterDocumentation {
  openapi: HttpApiContract;
}
