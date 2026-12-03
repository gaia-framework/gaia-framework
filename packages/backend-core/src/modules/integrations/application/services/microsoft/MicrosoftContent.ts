import { replaceMarkupWithSpaces } from '../replaceMarkupWithSpaces.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

export function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function text(value: unknown, max = 2048): string | undefined {
  return typeof value === 'string' ? value.slice(0, max) : undefined;
}

export function isMicrosoftId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 2048
    && [...value].every(character => {
      const code = character.codePointAt(0) ?? 0;
      return code > 32 && code !== 127;
    });
}

export function id(value: unknown): string {
  if (!isMicrosoftId(value))
    throw invalid('A valid Microsoft resource ID is required.');

  return value;
}

export function encodedId(value: unknown): string {
  return encodeURIComponent(id(value));
}

export function boundedString(value: unknown, maximum: number, name: string): string {
  if (typeof value !== 'string' || value.length > maximum) throw invalid(`Invalid ${name}.`);

  return value;
}

export function optionalAccount(args: Record<string, unknown>): string | undefined {
  return args.providerAccountId === undefined ? undefined : id(args.providerAccountId);
}

export function pageSize(args: Record<string, unknown>): number {
  const value = args.maxResults ?? 10;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 50)
    throw invalid('Use maxResults between 1 and 50.');

  return value;
}

export function excerpt(value: string, args: Record<string, unknown>): Record<string, unknown> {
  const offset = args.offset ?? 0;
  const limit = args.limit ?? 8000;
  if (
    typeof offset !== 'number' ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset > 10 * 1024 * 1024 ||
    typeof limit !== 'number' ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 8000
  )
    throw invalid('Use a nonnegative offset and a limit between 1 and 8000.');

  const content = value.slice(offset, offset + limit);
  const nextOffset = offset + content.length;

  return {
    excerpt: content,
    offset,
    totalCharacters: value.length,
    truncated: nextOffset < value.length,
    ...(nextOffset < value.length ? { nextOffset } : {}),
  };
}

export function message(
  value: unknown,
  args: Record<string, unknown> = {},
): Record<string, unknown> {
  const item = object(value);
  const body = object(item.body);
  const bodyText = typeof body.content === 'string' ? body.content : '';
  const content = bodyText.slice(0, 128_000);
  const plain =
    body.contentType === 'html'
      ? replaceMarkupWithSpaces(content
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ''))
      : content;

  return {
    id: text(item.id),
    conversationId: text(item.conversationId),
    subject: text(item.subject, 998),
    from: object(object(item.from).emailAddress),
    to: recipients(item.toRecipients),
    cc: recipients(item.ccRecipients),
    receivedDateTime: text(item.receivedDateTime),
    hasAttachments: item.hasAttachments === true,
    attachments: Array.isArray(item.attachments)
      ? item.attachments.slice(0, 50).map(attachment)
      : [],
    ...excerpt(plain, args),
    bodySourceTruncated: content.length < bodyText.length,
    url: safeWebUrl(item.webLink),
  };
}

function recipients(value: unknown) {
  return Array.isArray(value)
    ? value.slice(0, 100).map((item) => object(object(item).emailAddress))
    : [];
}

export function attachment(value: unknown): Record<string, unknown> {
  const item = object(value);

  return {
    id: text(item.id),
    name: text(item.name, 255),
    mimeType: text(item.contentType, 127),
    size: Number(item.size) || 0,
    isInline: item.isInline === true,
    supported: item['@odata.type'] === '#microsoft.graph.fileAttachment',
  };
}

export function driveItem(value: unknown): Record<string, unknown> {
  const item = object(value);

  return {
    id: text(item.id),
    name: text(item.name, 255),
    size: Number(item.size) || 0,
    mimeType: text(object(item.file).mimeType, 127),
    folder: Boolean(item.folder),
    childCount: Number(object(item.folder).childCount) || 0,
    modifiedTime: text(item.lastModifiedDateTime),
    driveId: text(object(item.parentReference).driveId),
    url: safeWebUrl(item.webUrl),
  };
}

export function safeWebUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;

  try {
    const url = new URL(value);

    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function invalid(message: string): AppError {
  return new AppError(400, message, { code: 'microsoft_invalid_arguments' });
}
