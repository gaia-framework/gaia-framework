export interface ToolInfo {
  id: string;
  description: string;
  provider: string;
  functions: FunctionToolSchema[];
}

export interface FunctionToolSchema {
  name: string;
  description: string;
  parameters?: FunctionToolParameters | Record<string, never>;
}

export interface FunctionToolParameters {
  type: 'object';
  properties: Record<string, FunctionToolParameterProperty>;
  required?: string[];
}

export interface FunctionToolParameterProperty {
  type: string;
  description?: string;
  pattern?: string;
  enum?: string[];
  format?: string;
  items?: FunctionToolParameterProperty;
}