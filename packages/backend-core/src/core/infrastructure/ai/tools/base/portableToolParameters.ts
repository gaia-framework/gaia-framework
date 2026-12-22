import { z } from 'zod';
import type { FunctionToolParameters } from '../../../../domain/models/tools/schemas/FunctionToolSchema.js';

/** Provider schema dialects differ on Unicode classes and lookarounds.
 * Keep the full Zod validation in the handler, including for nested inputs.
 */
export function portableToolParameters(input: z.ZodObject) {
  const { $schema: _dialect, ...parameters } = z.toJSONSchema(input, {
    io: 'input',
    override: ({ jsonSchema }) => {
      if (typeof jsonSchema.pattern === 'string') delete jsonSchema.pattern;
    },
  });

  return parameters as FunctionToolParameters;
}
