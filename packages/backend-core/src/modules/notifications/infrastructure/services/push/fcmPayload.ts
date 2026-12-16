import type { Notification } from '../../../domain/models/Notification.js';
import { buildNotificationPushPayload } from './pushPayload.js';

const SAFE_IDENTIFIER = /^[A-Za-z0-9._:-]{1,160}$/;

export interface FcmDataPayload {
  schemaVersion: string;
  notificationId: string;
  type: string;
  title: string;
  preview: string;
  url: string;
  conversationId?: string;
}

export function buildFcmDataPayload(notification: Notification): FcmDataPayload {
  const payload = buildNotificationPushPayload(notification);
  const notificationId = safeIdentifier(notification.id, 'notification ID');
  const type = safeIdentifier(notification.type, 'notification type');
  const url = safeUrl(payload.data.url);
  const conversationId = resolveConversationId(notification);

  const data: FcmDataPayload = {
    schemaVersion: '1',
    notificationId,
    type,
    title: sanitizeText(payload.title, 128),
    preview: sanitizeText(payload.body, 512),
    url,
    ...(conversationId ? { conversationId } : {}),
  };

  if (Buffer.byteLength(JSON.stringify(data), 'utf8') > 3_500) {
    throw new Error('FCM data payload exceeds the safe size limit');
  }
  return data;
}

function resolveConversationId(notification: Notification): string | undefined {
  if (notification.type === 'insight.available' || notification.type === 'activity.updated') return undefined;
  const value = notification.action?.type === 'open_conversation'
    ? notification.action.targetId
    : notification.metadata?.conversationId;
  return typeof value === 'string' && value ? safeIdentifier(value, 'conversation ID') : undefined;
}

function safeIdentifier(value: string, label: string): string {
  if (!SAFE_IDENTIFIER.test(value)) throw new Error(`Invalid ${label}`);
  return value;
}

function safeUrl(value: string | null): string {
  if (!value) return '';
  if (!value.startsWith('/') || value.startsWith('//') || value.length > 2_048) {
    throw new Error('Invalid notification URL');
  }
  const parsed = new URL(value, 'https://app.example.test');
  if (parsed.origin !== 'https://app.example.test') throw new Error('Invalid notification URL');
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

function sanitizeText(value: string, maximumLength: number): string {
  const printable = Array.from(value, character => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 31 || codePoint === 127 ? ' ' : character;
  }).join('');
  return printable
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maximumLength);
}
