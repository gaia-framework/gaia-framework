import { z } from 'zod';
import type { ZodOpenApiResponseObject } from 'zod-openapi';
import { jsonResponse } from '../../../../../shared/http/openapi/contractHelpers.js';

export const deskPermissions = z.object({
  granted: z.array(z.string()),
  enabled: z.array(z.string()),
  missing: z.array(z.string()),
  isDefaultFor: z.array(z.string()),
}).optional();

/** Provider controllers sanitize failures; Microsoft also retains structured retry details. */
export function workspaceFailureResponses(
  provider: 'google' | 'microsoft',
): Record<string, ZodOpenApiResponseObject> {
  const name = provider === 'google' ? 'Google' : 'Microsoft';
  const schema = z.object({
    error: z.string(),
    code: z.string().optional(),
    details: z.unknown().optional(),
  });
  const failure = (description: string, message: string, code?: string) =>
    jsonResponse(schema, description, { error: message, ...(code ? { code } : {}) });

  return {
    400: failure(
      'Invalid arguments or provider request.',
      `Invalid ${name} integration request.`,
      `${provider}_invalid_arguments`,
    ),
    401: failure('Authentication required.', 'Unauthorized.'),
    403: failure(
      'Capability disabled, missing permission or reconnect required.',
      `Reconnect ${name} to continue.`,
      `${provider}_reconnect_required`,
    ),
    404: failure(
      'Account, transaction or resource unavailable, or integration disabled.',
      `${name} account not found.`,
      'not_found',
    ),
    409: failure(
      'Account policy, credentials or referenced resource changed; refresh before retrying.',
      provider === 'google' ? 'Google account changed. Retry the settings change.' : 'Microsoft account changed. Retry the operation.',
      `${provider}_account_changed`,
    ),
    413: failure(
      'A provider response or download exceeds its size bound.',
      provider === 'google' ? 'Google resource exceeds the download limit.' : 'Microsoft content exceeds the 10 MiB limit.',
      `${provider}_resource_too_large`,
    ),
    429: {
      ...failure(
        'Provider or integration rate limit exceeded.',
        `Too many ${name} integration changes from this IP, please try again later.`,
      ),
      headers: {
        'Retry-After': {
          schema: { type: 'number', minimum: 0 },
          description: 'Optional retry delay in seconds, returned by the rejecting limiter or Microsoft provider failure.',
        },
      },
    },
    500: failure(
      'Unexpected failure with private provider details omitted.',
      `${name} integration request failed.`,
      `${provider}_internal_error`,
    ),
    502: failure(
      'Upstream provider transport or response failure.',
      provider === 'google' ? 'Google request failed.' : 'Microsoft Graph request failed.',
      provider === 'google' ? 'google_transport_error' : 'microsoft_graph_error',
    ),
    503: failure(
      'Provider credential refresh or supporting service temporarily unavailable.',
      'Integration request could not be completed.',
    ),
    default: failure(
      'Other provider rejection, preserving its HTTP status with a sanitized error body. Microsoft may include details.retryAfterSeconds and Retry-After when supplied by the provider.',
      provider === 'google' ? 'Google request could not be completed.' : 'Microsoft request could not be completed.',
    ),
  };
}
