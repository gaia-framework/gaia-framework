import { Ajv, type ValidateFunction } from 'ajv';
import { Ajv2019 } from 'ajv/dist/2019.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { fullFormats } from 'ajv-formats/dist/formats.js';
import type { FunctionToolSchema } from '../../../../../../domain/models/tools/schemas/FunctionToolSchema.js';

interface OfferedFunction {
  schema: NonNullable<FunctionToolSchema['parameters']>;
  validate?: ValidateFunction;
}

/** Validates the original authorized declaration, including constraints a provider cannot express on its wire. */
export class GoogleRealtimeToolContracts {
  private readonly functions: Map<string, OfferedFunction>;
  private readonly validators = new Map<typeof Ajv | typeof Ajv2019 | typeof Ajv2020, Ajv | Ajv2019 | Ajv2020>();

  constructor(schemas: readonly FunctionToolSchema[]) {
    this.functions = new Map(schemas.map(schema => [schema.name, { schema: schema.parameters ?? { type: 'object', properties: {} } }]));
  }

  error(name: string, args: unknown): string | undefined {
    const offered = this.functions.get(name);
    if (!offered) return 'Tool execution failed or was not authorized.';
    if (!args || typeof args !== 'object' || Array.isArray(args)) return 'Tool arguments must be an object. Send a new call with the declared parameters.';

    // Compile only tools used in this call. Validation never coerces values, adds defaults, or strips keys.
    const validator = this.validatorFor(offered.schema);
    offered.validate ??= validator.compile(offered.schema);
    if ('$async' in offered.validate) throw new Error('Asynchronous tool argument schemas are unsupported');
    if (offered.validate(args)) return undefined;

    const reason = validator.errorsText(offered.validate.errors, { dataVar: 'arguments' });
    return `Invalid tool arguments: ${reason.slice(0, 512)}. Nothing was executed. Send a new call using the declared field names, types and required arguments.`;
  }

  private validatorFor(schema: object) {
    const dialect = '$schema' in schema ? String(schema.$schema).replace(/#$/, '') : undefined;
    let Validator: typeof Ajv | typeof Ajv2019 | typeof Ajv2020 = Ajv;
    if (dialect === 'https://json-schema.org/draft/2020-12/schema') Validator = Ajv2020;
    if (dialect === 'https://json-schema.org/draft/2019-09/schema') Validator = Ajv2019;

    let validator = this.validators.get(Validator);
    if (!validator) {
      validator = new Validator({ strict: false, formats: fullFormats, logger: false, addUsedSchema: false, ownProperties: true });
      this.validators.set(Validator, validator);
    }
    return validator;
  }
}
