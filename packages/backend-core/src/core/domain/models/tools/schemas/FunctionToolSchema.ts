export interface FunctionToolSchema {
  name: string;
  description: string;
  parameters?: FunctionToolParameters | Record<string, never>;
}

export type FunctionToolSchemaMap<TKey extends string = string> = Record<TKey, FunctionToolSchema>;

export type NamedFunctionToolSchemaMap<TKey extends string = string> = {
  [K in TKey]: FunctionToolSchema & { name: K };
};

export function defineFunctionToolSchemas<const TSchemaMap extends NamedFunctionToolSchemaMap<Extract<keyof TSchemaMap, string>>>(
  schemas: TSchemaMap,
): TSchemaMap {
  return schemas;
}

export interface FunctionToolParameters {
  type: 'object';
  properties: Record<string, FunctionToolParameterProperty>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface FunctionToolParameterProperty {
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  type?: string;
  description?: string;
  pattern?: string;
  enum?: string[];
  format?: string;
  items?: FunctionToolParameterProperty;
  properties?: Record<string, FunctionToolParameterProperty>;
  required?: string[];
  oneOf?: FunctionToolParameterSchemaAlternative[];
  anyOf?: FunctionToolParameterSchemaAlternative[];
}

export type FunctionToolParameterSchemaAlternative = Partial<FunctionToolParameterProperty> & {
  required?: string[];
  description?: string;
};
