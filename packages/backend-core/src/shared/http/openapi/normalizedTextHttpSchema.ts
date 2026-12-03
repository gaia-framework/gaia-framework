import type { z } from 'zod';

type TrimmedTextKind = 'nonblank' | 'allow-empty' | 'email';

function normalizedTextDescription(kind: TrimmedTextKind, limit?: number): string {
  const requirements: Record<TrimmedTextKind, string> = {
    email: 'must be a valid email address',
    nonblank: 'must not be blank',
    'allow-empty': 'may be empty',
  };
  const description = `Leading and trailing whitespace is trimmed; the resulting text ${requirements[kind]}.`;
  if (limit === undefined) return description;
  return description + ` The server limits the trimmed text to ${limit} Unicode code points; ` +
    'supplementary Unicode characters count as one, matching JSON Schema length validation.';
}

function trimmedEmailPattern(source: unknown, limit?: number): string {
  if (typeof source !== 'string' || !source.startsWith('^') || !source.endsWith('$')) {
    throw new Error('Trimmed email contracts require the runtime schema to emit an anchored email pattern');
  }
  const length = limit === undefined ? '' : String.raw`(?=\S{1,${limit}}\s*$)`;
  return String.raw`^\s*${length}(?:${source.slice(1, -1)})\s*$`;
}

function normalizedTextPattern(kind: TrimmedTextKind, limit: number | undefined, source: unknown): string {
  if (kind === 'email') return trimmedEmailPattern(source, limit);
  if (kind === 'allow-empty') {
    return limit === undefined ? String.raw`^[\s\S]*$` : String.raw`^\s*[\s\S]{0,${limit}}\s*$`;
  }
  return limit === undefined ? String.raw`\S` : String.raw`^\s*\S[\s\S]{0,${limit - 1}}\s*$`;
}

function describeTrimmedSchema<T extends z.ZodType>(schema: T, kind: TrimmedTextKind, maximum?: number): T {
  return schema.meta({
    override: ({ jsonSchema }) => {
      const limit = maximum ?? (typeof jsonSchema.maxLength === 'number' ? jsonSchema.maxLength : undefined);
      jsonSchema.pattern = normalizedTextPattern(kind, limit, jsonSchema.pattern);
      jsonSchema.description = normalizedTextDescription(kind, limit);
      delete jsonSchema.minLength;
      delete jsonSchema.maxLength;
      if (kind === 'email') delete jsonSchema.format;
    },
  });
}

/** Describe transport validation after trim without limiting the raw padded input. */
export function describeTrimmedNonblankText<T extends z.ZodType>(schema: T, maximum?: number): T {
  return describeTrimmedSchema(schema, 'nonblank', maximum);
}

/** Trimmed text whose empty normalized value is valid, such as an optional rejection reason. */
export function describeTrimmedText<T extends z.ZodType>(schema: T, maximum?: number): T {
  return describeTrimmedSchema(schema, 'allow-empty', maximum);
}

/** Reuse the runtime email pattern while allowing the outer whitespace removed by its parser. */
export function describeTrimmedEmail<T extends z.ZodType>(schema: T, maximum?: number): T {
  return describeTrimmedSchema(schema, 'email', maximum);
}
