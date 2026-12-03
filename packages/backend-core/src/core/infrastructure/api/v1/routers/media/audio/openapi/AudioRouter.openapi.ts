import type { ZodOpenApiPathsObject, ZodOpenApiPathItemObject, ZodOpenApiOperationObject } from 'zod-openapi';
import type { HttpApiContract } from '../../../../../../../../shared/http/openapi/HttpApiContract.js';
import { speechHttpContract } from './SpeechRouter.openapi.js';
import { voiceHttpContract } from './VoiceRouter.openapi.js';

function aliasPaths(prefix: string, contract: HttpApiContract): ZodOpenApiPathsObject {
  return Object.fromEntries(
    Object.entries(contract.paths).map(([path, item]) => {
      const aliased = { ...item } as ZodOpenApiPathItemObject;
      for (const method of ['get', 'post', 'delete'] as const) {
        const operation = aliased[method] as ZodOpenApiOperationObject | undefined;
        if (operation)
          aliased[method] = {
            ...operation,
            operationId: `${operation.operationId}AudioAlias`,
            description: `${operation.description ?? ''}\nAlias under /audio.`.trim(),
          };
      }
      return [`${prefix}${path === '/' ? '' : path}`, aliased];
    }),
  );
}

export const audioHttpContract: HttpApiContract = {
  router: 'AudioRouter',
  paths: { ...aliasPaths('/speech', speechHttpContract), ...aliasPaths('/voices', voiceHttpContract) },
};
