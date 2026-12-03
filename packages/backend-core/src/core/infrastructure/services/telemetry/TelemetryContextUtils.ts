import { createHash } from 'node:crypto';
import type { Request } from 'express';
import type { SocketWrapper } from '../../../../shared/types/SocketWrapper.js';
import type { UserSessionClientClass } from '../../../domain/ports/services/realtime/UserSessionPresenceService.js';

export type TelemetryClientClass = UserSessionClientClass | 'unknown';

const CLIENT_CLASS_HEADER = 'X-Gaia-Client-Class';

export function hashTelemetryIdentifier(value?: string | null): string | null {
  if (!value) {
    return null;
  }

  return createHash('sha256').update(value).digest('hex').slice(0, 12);
}

export function resolveRequestClientClass(req: Pick<Request, 'get' | 'headers'>): TelemetryClientClass {
  const explicitHeader = req.get(CLIENT_CLASS_HEADER) ?? readHeader(req.headers?.['x-gaia-client-class']);
  if (explicitHeader === 'web' || explicitHeader === 'mobile' || explicitHeader === 'desktop') {
    return explicitHeader;
  }

  const userAgent = readHeader(req.headers?.['user-agent'])?.toLowerCase() ?? '';
  if (userAgent.includes('gaiadesktop') || userAgent.includes('winui')) {
    return 'desktop';
  }

  if (
    userAgent.includes('android')
    || userAgent.includes('iphone')
    || userAgent.includes('ipad')
    || userAgent.includes('ios')
    || userAgent.includes('cfnetwork')
  ) {
    return 'mobile';
  }

  if (
    userAgent.includes('mozilla/')
    || userAgent.includes('chrome/')
    || userAgent.includes('safari/')
    || userAgent.includes('firefox/')
    || userAgent.includes('edg/')
  ) {
    return 'web';
  }

  return 'unknown';
}

export function resolveSocketClientClass(socket: Pick<SocketWrapper, 'platform'>): TelemetryClientClass {
  switch (socket.platform) {
    case 'web':
      return 'web';
    case 'ios':
      return 'mobile';
    case 'winui':
      return 'desktop';
    default:
      return 'unknown';
  }
}

function readHeader(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }

  return value ?? null;
}