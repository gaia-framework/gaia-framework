import { replaceMarkupWithSpaces } from '../replaceMarkupWithSpaces.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

export const GOOGLE_MAX_CONTENT_BYTES = 10 * 1024 * 1024;
export const GOOGLE_EXCERPT_CHARACTERS = 8_000;
const GOOGLE_BODY_CHARACTERS = 128_000;
const GOOGLE_EXPORT_EXTENSIONS = new Map([
  ['text/plain', '.txt'],
  ['text/csv', '.csv'],
  ['application/pdf', '.pdf'],
  ['image/png', '.png'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx'],
]);

export function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function text(value: unknown, maximum = 2048): string | undefined {
  return typeof value === 'string' ? value.slice(0, maximum) : undefined;
}

export function isResourceId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,4096}$/.test(value);
}

export function resourceId(value: unknown): string {
  if (!isResourceId(value)) {
    throw new AppError(400, 'A valid Google resource ID is required.', { code: 'google_invalid_resource_id' });
  }

  return value;
}

export function boundedString(value: unknown, maximum: number, label: string): string {
  if (typeof value !== 'string' || value.length > maximum)
    throw new AppError(400, `Invalid ${label}.`, { code: 'google_invalid_arguments' });

  return value;
}

export function googleMessage(
  value: unknown,
  range = { offset: 0, limit: GOOGLE_EXCERPT_CHARACTERS }
): Record<string, unknown> {
  const message = object(value);
  const payload = object(message.payload);
  const headers = Array.isArray(payload.headers) ? payload.headers.map(object) : [];
  const header = (name: string) => text(headers.find(item => String(item.name).toLowerCase() === name)?.value);
  const body = collectBody(payload);

  return {
    ...(isResourceId(message.id) ? { id: message.id, url: `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(message.id)}` }
      : { incomplete: true, notice: 'Gmail returned this message without a usable ID or link.' }),
    threadId: text(message.threadId),
    snippet: text(message.snippet, 500),
    from: header('from'),
    to: header('to'),
    cc: header('cc'),
    subject: header('subject'),
    date: header('date'),
    messageId: header('message-id'),
    internalDate: text(message.internalDate),
    labelIds: boundedStringArray(message.labelIds, 40),
    ...excerptRange(body.text, range),
    bodySourceTruncated: body.sourceTruncated,
    attachments: collectAttachments(payload).slice(0, 50),
  };
}

interface CollectedBody {
  text: string;
  sourceTruncated: boolean;
}

function collectBody(payload: Record<string, unknown>, depth = 0): CollectedBody {
  if (isAttachmentPart(payload)) return boundedBody('');
  if (depth > 12) return boundedBody('', true);

  const sourceParts = Array.isArray(payload.parts) ? payload.parts : [];
  const parts = sourceParts.slice(0, 50).map(object);

  if (parts.length) {
    const bodies = selectBodyParts(payload, parts).map(part => collectBody(part, depth + 1));

    return boundedBody(bodies.map(body => body.text).join('\n'),
      sourceParts.length > parts.length || bodies.some(body => body.sourceTruncated));
  }
  if (payload.mimeType !== 'text/plain' && payload.mimeType !== 'text/html') return boundedBody('');

  const data = object(payload.body).data;
  if (typeof data !== 'string' || !data) return boundedBody('');

  const encoded = data.slice(0, GOOGLE_BODY_CHARACTERS * 2);
  const decoded = Buffer.from(encoded, 'base64url').toString('utf8');
  const body = payload.mimeType === 'text/html'
    ? replaceMarkupWithSpaces(decoded.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')).replace(/\s+/g, ' ')
    : decoded;

  return boundedBody(body, encoded.length < data.length);
}

function selectBodyParts(payload: Record<string, unknown>, parts: Record<string, unknown>[]): Record<string, unknown>[] {
  const bodyParts = parts.filter(part => !isAttachmentPart(part));
  if (payload.mimeType !== 'multipart/alternative') return bodyParts;

  const plain = bodyParts.filter(part => part.mimeType === 'text/plain');

  return plain.length ? plain : bodyParts;
}

function isAttachmentPart(payload: Record<string, unknown>): boolean {
  if (typeof payload.filename === 'string' && payload.filename.trim()) return true;

  const headers = Array.isArray(payload.headers) ? payload.headers.map(object) : [];

  return headers.some(header => typeof header.name === 'string' && header.name.toLowerCase() === 'content-disposition'
    && typeof header.value === 'string' && /^\s*attachment(?:\s*;|\s*$)/i.test(header.value));
}

function boundedBody(value: string, sourceTruncated = false): CollectedBody {
  return {
    text: value.slice(0, GOOGLE_BODY_CHARACTERS),
    sourceTruncated: sourceTruncated || value.length > GOOGLE_BODY_CHARACTERS,
  };
}

function collectAttachments(payload: Record<string, unknown>, depth = 0): Record<string, unknown>[] {
  if (depth > 12) return [];

  const body = object(payload.body);

  if (typeof body.attachmentId === 'string' && body.attachmentId.length > 4096) {
    throw new AppError(413, 'Gmail attachment reference exceeds the supported size.', { code: 'google_resource_too_large' });
  }

  if (typeof payload.partId === 'string' && payload.partId.length > 256) {
    throw new AppError(413, 'Gmail message part reference exceeds the supported size.', { code: 'google_resource_too_large' });
  }

  const current = typeof body.attachmentId === 'string' ? [{
    attachmentId: body.attachmentId,
    ...(typeof payload.partId === 'string' ? { partId: payload.partId } : {}),
    name: text(payload.filename, 255) ?? 'attachment',
    mimeType: text(payload.mimeType, 127),
    size: Number(body.size) || 0
  }] : [];
  const parts = Array.isArray(payload.parts) ? payload.parts.slice(0, 50).map(object) : [];

  return [...current, ...parts.flatMap(part => collectAttachments(part, depth + 1))].slice(0, 50);
}

function boundedStringArray(value: unknown, count: number): string[] {
  return Array.isArray(value) ? value.slice(0, count).filter((item): item is string => typeof item === 'string').map(item => item.slice(0, 200)) : [];
}

export function driveFile(value: unknown): Record<string, unknown> {
  const file = object(value);

  return {
    id: text(file.id),
    name: text(file.name, 255),
    mimeType: text(file.mimeType, 127),
    size: text(file.size),
    modifiedTime: text(file.modifiedTime),
    description: text(file.description, 1000),
    webViewLink: typeof file.id === 'string' ? `https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view` : undefined,
    parents: boundedStringArray(file.parents, 20),
    trashed: file.trashed === true
  };
}

export function requestedRange(args: Record<string, unknown>): { offset: number; limit: number } {
  const offset = args.offset ?? 0;
  const limit = args.limit ?? GOOGLE_EXCERPT_CHARACTERS;

  if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0 || offset > GOOGLE_MAX_CONTENT_BYTES
    || typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > GOOGLE_EXCERPT_CHARACTERS) {
    throw new AppError(400, 'Use a nonnegative offset and a limit between 1 and 8000.', { code: 'google_invalid_arguments' });
  }

  return { offset, limit };
}

export function excerptRange(body: string, range: { offset: number; limit: number }): Record<string, unknown> {
  const excerpt = body.slice(range.offset, range.offset + range.limit);
  const next = range.offset + excerpt.length;

  return {
    excerpt,
    offset: range.offset,
    totalCharacters: body.length,
    truncated: next < body.length,
    ...(next < body.length ? { nextOffset: next } : {})
  };
}

export function exportMimeType(fileMimeType: string, requested?: string): string | undefined {
  const defaults: Record<string, string> = {
    'application/vnd.google-apps.document': 'text/plain',
    'application/vnd.google-apps.spreadsheet': 'text/csv',
    'application/vnd.google-apps.presentation': 'text/plain',
    'application/vnd.google-apps.drawing': 'image/png'
  };
  if (!fileMimeType.startsWith('application/vnd.google-apps.')) return undefined;

  const result = requested ?? defaults[fileMimeType];
  if (!result || !GOOGLE_EXPORT_EXTENSIONS.has(result))
    throw new AppError(400, 'Choose a supported Google Workspace export format.', { code: 'google_export_format_required' });

  return result;
}

export function exportDownloadName(name: string, exportedMimeType?: string): string {
  const extension = exportedMimeType ? GOOGLE_EXPORT_EXTENSIONS.get(exportedMimeType) : undefined;
  if (!extension || name.toLowerCase().endsWith(extension)) return name;

  // Download references retain the existing 255-character filename bound.
  return `${name.slice(0, 255 - extension.length)}${extension}`;
}
