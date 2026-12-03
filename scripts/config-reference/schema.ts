import * as z from 'zod/v4/core';

export interface Setting {
  path: string;
  type: string;
  presence: 'Optional' | 'Must be omitted' | 'Required in parent' | 'Map entry' | 'Array item' | 'Stock only' | 'Varies by variant';
  core?: unknown;
  stock?: unknown;
  stockItems?: unknown[];
  emptyConfig?: unknown;
  description?: string;
  conditions?: string[];
}

type Schema = z.$ZodType;

function definition(schema: Schema) {
  return (schema as z.$ZodTypes)._zod.def;
}

// A preprocessor describes its parsed output; a final transform accepts its input shape.
function unwrapped(schema: Schema): Schema {
  const def = definition(schema);
  switch (def.type) {
    case 'default': case 'prefault': case 'optional': case 'nullable': case 'readonly':
      return unwrapped(def.innerType);
    case 'lazy': return unwrapped(def.getter());
    case 'pipe':
      return unwrapped(definition(def.out).type === 'transform' ? def.in : def.out);
    default: return schema;
  }
}

function typeOf(schema: Schema): string {
  const outer = definition(schema);
  if (outer.type === 'nullable') return typeOf(outer.innerType) + ' or null';
  if ('innerType' in outer) return typeOf(outer.innerType);
  const inner = unwrapped(schema);
  const def = definition(inner);
  switch (def.type) {
    case 'object': return 'object';
    case 'record': return 'named map';
    case 'array': return 'array of ' + typeOf(def.element);
    case 'enum': return Object.values(def.entries).map(v => JSON.stringify(v)).join(' | ');
    case 'literal': return def.values.map(v => JSON.stringify(v)).join(' | ');
    case 'union': {
      const alternatives = new Set<string>(def.options.map(typeOf));
      return [...alternatives].join(' | ');
    }
    case 'any': case 'unknown': return 'any value';
    case 'never': return 'no accepted value';
    case 'boolean': return 'boolean';
    case 'number': case 'string': {
      const json = z.toJSONSchema(inner);
      const bounds = [
        json.minimum !== undefined && '≥ ' + json.minimum,
        json.maximum !== undefined && '≤ ' + json.maximum,
        json.exclusiveMinimum !== undefined && '> ' + json.exclusiveMinimum,
        json.exclusiveMaximum !== undefined && '< ' + json.exclusiveMaximum,
        json.minLength !== undefined && 'min length ' + json.minLength,
        json.maxLength !== undefined && 'max length ' + json.maxLength,
        json.format, json.pattern && 'pattern ' + json.pattern,
      ].filter(Boolean);
      return [json.type ?? def.type, ...bounds].join(' · ');
    }
    default: throw new Error('Unsupported configuration schema type: ' + def.type);
  }
}

function fieldPresence(path: string, optional: boolean): Setting['presence'] {
  if (path.endsWith('[]')) return 'Array item';
  if (path.endsWith('.*')) return 'Map entry';
  return optional ? 'Optional' : 'Required in parent';
}

function* settings(schema: Schema, path: string): Generator<Setting> {
  // An optional never field reserves an old key so the validator can explain its replacement.
  const def = definition(schema);
  if (def.type === 'optional' && definition(def.innerType).type === 'never') {
    const rejected = z.safeParse(def.innerType, null);
    yield {
      path, type: typeOf(def.innerType), presence: 'Must be omitted',
      description: rejected.error?.issues[0]?.message,
    };
    return;
  }
  const omitted = z.safeParse(schema, undefined);
  const description = z.globalRegistry.get(schema)?.description ?? z.globalRegistry.get(unwrapped(schema))?.description;
  yield {
    path,
    type: typeOf(schema),
    presence: fieldPresence(path, omitted.success),
    ...(omitted.success && omitted.data !== undefined && { core: omitted.data }),
    ...(description && { description }),
  };
  yield* children(schema, path);
}

interface Variant {
  when: string;
  row: Setting;
}

function mergeVariants(variants: Variant[], branchCount: number, discriminatorPath?: string): Setting {
  const first = variants[0].row;
  const types = new Set(variants.map(({ row }) => row.type));
  const samePresence = variants.every(({ row }) => row.presence === first.presence);
  const sameDefault = variants.every(({ row }) => JSON.stringify(row.core) === JSON.stringify(first.core));
  const sameDescription = variants.every(({ row }) => row.description === first.description);
  const notes: string[] = [];
  if (variants.length < branchCount) {
    notes.push('Available when ' + variants.map(({ when }) => when).join(' or ') + '.');
  }
  for (const { when, row } of variants) {
    const details: string[] = [];
    if (types.size > 1 && row.path !== discriminatorPath) details.push(row.type);
    if (!samePresence) details.push(row.presence);
    if (!sameDefault) details.push(row.core === undefined ? 'No field default' : 'Default ' + JSON.stringify(row.core));
    if (!sameDescription && row.description) details.push(row.description);
    if (details.length) notes.push(when + ' — ' + details.join(' · '));
    for (const condition of row.conditions ?? []) notes.push(when + ' — ' + condition);
  }

  return {
    path: first.path,
    type: [...types].join(' | '),
    presence: samePresence ? first.presence : 'Varies by variant',
    ...(sameDefault && first.core !== undefined && { core: first.core }),
    ...(sameDescription && first.description && { description: first.description }),
    ...(notes.length && { conditions: notes }),
  };
}

function* children(schema: Schema, path: string): Generator<Setting> {
  const def = definition(unwrapped(schema));
  const prefix = path && path + '.';
  if (def.type === 'object') {
    for (const [name, child] of Object.entries(def.shape)) yield* settings(child, prefix + name);
  } else if (def.type === 'record') {
    yield* settings(def.valueType, prefix + '*');
  } else if (def.type === 'array') {
    yield* settings(def.element, path + '[]');
  } else if (def.type === 'union') {
    const byPath = new Map<string, Variant[]>();
    const discriminator = 'discriminator' in def && typeof def.discriminator === 'string' ? def.discriminator : undefined;
    const discriminatorPath = discriminator && prefix + discriminator;
    for (const [index, option] of def.options.entries()) {
      const branch = definition(unwrapped(option));
      const tag = discriminator && branch.type === 'object' && branch.shape[discriminator];
      const when = tag ? discriminatorPath + ' = ' + typeOf(tag) : (path || 'configuration') + ' matches alternative ' + (index + 1);
      for (const row of children(option, path)) {
        const alternatives = byPath.get(row.path) ?? [];
        alternatives.push({ when, row });
        byPath.set(row.path, alternatives);
      }
    }
    for (const alternatives of byPath.values()) yield mergeVariants(alternatives, def.options.length, discriminatorPath);
  }
}

export function schemaSettings(root: Schema): Map<string, Setting> {
  const rows = new Map<string, Setting>();
  const baseline = z.safeParse(root, {});
  for (const row of children(root, '')) {
    const { path } = row;
    const baselineValue = baseline.success ? path.split('.').reduce<unknown>((value, key) =>
      value && typeof value === 'object' ? Reflect.get(value, key) : undefined, baseline.data) : undefined;
    if (baselineValue !== undefined && JSON.stringify(baselineValue) !== JSON.stringify(row.core)) row.emptyConfig = baselineValue;
    rows.set(path, row);
  }
  return rows;
}

export function schemaPath(path: string, fields: Map<string, Setting>): string | undefined {
  let resolved = '';
  for (const name of path.split('.')) {
    const prefix = resolved && resolved + '.';
    const exact = prefix + name;
    const wildcard = prefix + '*' + (name.endsWith('[]') ? '[]' : '');
    if (fields.has(exact)) resolved = exact;
    else if (fields.has(wildcard)) resolved = wildcard;
    else return undefined;
  }
  return resolved;
}

function stockType(value: unknown): string {
  if (Array.isArray(value)) return 'array';
  return value === null ? 'null' : typeof value;
}

function comparePaths(a: Setting, b: Setting): number {
  if (a.path === b.path) return 0;
  return a.path < b.path ? -1 : 1;
}

export function joinStock(fields: Map<string, Setting>, stock: Record<string, unknown>): Setting[] {
  const rows = new Map<string, Setting>();
  for (const [path, row] of fields) {
    if (row.presence !== 'Must be omitted') rows.set(path, { ...row });
  }
  function add(path: string, match: string | undefined, value: unknown, listItem = false): void {
    const schema = match ? fields.get(match) : undefined;
    if (schema?.presence === 'Must be omitted') {
      throw new Error(`Bundled configuration contains retired setting ${path}. ${schema.description}`);
    }
    const row = rows.get(path) ?? {
      ...(schema || { type: stockType(value), presence: 'Stock only' as const }),
      path,
    };
    if (listItem) {
      row.stockItems ??= [];
      row.stockItems.push(value);
    } else {
      row.stock = value;
    }
    rows.set(path, row);
    addChildren(path, match, value, listItem);
  }
  function addChildren(path: string, match: string | undefined, value: unknown, listItem: boolean): void {
    if (Array.isArray(value)) {
      for (const item of value) add(path + '[]', match && match + '[]', item, true);
    } else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        const childPath = key.includes('.') ? path + '[' + JSON.stringify(key) + ']' : path + '.' + key;
        const exact = match + '.' + key;
        const template = fields.has(exact) ? exact : match && match + '.*';
        add(childPath, template, child, listItem);
      }
    }
  }
  for (const [name, value] of Object.entries(stock)) add(name, name, value);
  return [...rows.values()].sort(comparePaths);
}
