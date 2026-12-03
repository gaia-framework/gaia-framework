import type { ConfigService } from '@gaia-framework/config';
import {
  GoogleFcmAccessTokenProvider,
  type FcmAccessTokenProvider,
} from './FcmAccessTokenProvider.js';
import { isValidFcmProjectId } from './fcmProjectId.js';

export interface FcmAccessPreflightResult {
  authenticated: true;
  credentialMode: string;
  projectId: string;
}

export type FcmAccessFailureStage =
  | 'azure_subject_token'
  | 'google_sts'
  | 'service_account_impersonation'
  | 'unknown';

export interface FcmAccessFailureSummary {
  authenticated: false;
  stage: FcmAccessFailureStage;
  statusClass?: `http_${number}xx`;
}

export async function runFcmAccessPreflight(
  config: ConfigService,
  accessTokens: FcmAccessTokenProvider = new GoogleFcmAccessTokenProvider(config),
): Promise<FcmAccessPreflightResult> {
  const credentialMode = config
    .getOptionalString('notifications.push.fcm.credentialMode')
    ?.trim() || 'application_default';
  const projectId = config
    .getOptionalString('notifications.push.fcm.projectId')
    ?.trim();
  if (!isValidFcmProjectId(projectId)) throw new Error('FCM project ID is invalid');

  await accessTokens.getAccessToken(true);
  return { authenticated: true, credentialMode, projectId };
}

/**
 * Converts a credential-library failure into bounded operator evidence without
 * retaining or exposing provider response bodies, request headers, or tokens.
 */
export function summarizeFcmAccessFailure(error: unknown): FcmAccessFailureSummary {
  try {
    const requestUrl = readRequestUrl(error);
    const stage = resolveFailureStage(error, requestUrl);
    const statusClass = readStatusClass(error);
    return statusClass
      ? { authenticated: false, stage, statusClass }
      : { authenticated: false, stage };
  } catch {
    return { authenticated: false, stage: 'unknown' };
  }
}

function resolveFailureStage(error: unknown, requestUrl: URL | null): FcmAccessFailureStage {
  if (requestUrl?.hostname === 'sts.googleapis.com' && requestUrl.pathname === '/v1/token') {
    return 'google_sts';
  }
  if (
    requestUrl?.hostname === 'iamcredentials.googleapis.com'
    && requestUrl.pathname.endsWith(':generateAccessToken')
  ) {
    return 'service_account_impersonation';
  }

  const message = readErrorMessage(error);
  if (message.startsWith('Azure managed identity')) return 'azure_subject_token';
  if (message.toLowerCase().includes('unable to impersonate')) return 'service_account_impersonation';
  return 'unknown';
}

function readRequestUrl(error: unknown): URL | null {
  try {
    const direct = readNestedValue(error, ['config', 'url']);
    const response = readNestedValue(error, ['response', 'config', 'url']);
    const candidate = direct ?? response;
    if (typeof candidate !== 'string' && !(candidate instanceof URL)) return null;
    const url = candidate instanceof URL ? candidate : new URL(candidate);
    return url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function readStatusClass(error: unknown): `http_${number}xx` | undefined {
  const value = readNestedValue(error, ['response', 'status']);
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 100 || value > 599) {
    return undefined;
  }
  return `http_${Math.floor(value / 100)}xx`;
}

function readNestedValue(value: unknown, path: readonly string[]): unknown {
  try {
    let current = value;
    for (const segment of path) {
      if (typeof current !== 'object' || current === null || !(segment in current)) return undefined;
      current = (current as Record<string, unknown>)[segment];
    }
    return current;
  } catch {
    return undefined;
  }
}

function readErrorMessage(value: unknown): string {
  try {
    return value instanceof Error ? value.message : '';
  } catch {
    return '';
  }
}
