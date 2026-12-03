import type { Span } from "@opentelemetry/api";
import type { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { isPrivateResourceTelemetry } from "../../shared/utils/diagnostics/PrivateResourceTelemetry.js";
import { isIntegrationRequestPath, sanitizeRequestPathForObservability } from "../../shared/http/sanitizeRequestPathForObservability.js";

// Includes the maintained HTTP instrumentation defaults, plus OAuth and provider download credentials.
export const sensitiveTelemetryQueryParams = [
  "sig",
  "Signature",
  "AWSAccessKeyId",
  "X-Goog-Signature",
  "X-Amz-Signature",
  "X-Amz-Credential",
  "X-Amz-Security-Token",
  "code",
  "state",
  "receipt",
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "client_secret",
  "authkey",
  "tempauth",
  "accessToken",
  "api_key",
  "key",
];
const sensitiveQueryNames = new Set(
  sensitiveTelemetryQueryParams.map((key) => key.toLowerCase()),
);
const providerHost =
  /(?:^|\.)(?:googleapis\.com|googleusercontent\.com|graph\.microsoft\.com|login\.microsoftonline\.com|sharepoint\.com|1drv\.com|onedrive\.com|livefilestore\.com)$/i;

/** Only observability attributes change; requests, approvals, history and memory retain their contents. */
export function integrationTelemetryUrl(
  value: string,
  privateResource = false,
): string {
  const relative = value.startsWith("/");
  let url: URL;

  try {
    url = new URL(value, "https://observability.invalid");
  } catch {
    return value;
  }

  const provider = providerHost.test(url.hostname);
  const integration = isIntegrationRequestPath(url.pathname);
  const signed = [...url.searchParams.keys()].some((key) =>
    sensitiveQueryNames.has(key.toLowerCase()),
  );
  if (
    !privateResource &&
    !provider &&
    !signed &&
    !integration
  )
    return value;

  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  // Provider paths can themselves contain account email addresses or signed content capabilities.
  if (
    privateResource ||
    provider ||
    (signed && !integration)
  )
    url.pathname = "/:integration-resource";
  else
    url.pathname = sanitizeRequestPathForObservability(url.pathname);

  return relative ? url.pathname : url.toString();
}

export function integrationTelemetryAttributes(
  value: string,
  privateResource = false,
): Record<string, string> {
  const safe = integrationTelemetryUrl(value, privateResource);
  if (safe === value) return {};

  const url = new URL(safe, "https://observability.invalid");

  return {
    "url.full": safe,
    "http.url": safe,
    "url.path": url.pathname,
    "url.query": url.search.slice(1),
    "http.target": url.pathname,
  };
}

export function redactIntegrationHttpSpan(span: Span, value: string): void {
  span.setAttributes(
    integrationTelemetryAttributes(value, isPrivateResourceTelemetry()),
  );
}

/** Official HTTP request/start-span hooks run after built-in URL attributes are calculated. */
export function integrationAutoInstrumentationConfig(): NonNullable<
  Parameters<typeof getNodeAutoInstrumentations>[0]
> {
  return {
    // Query values include account email, OAuth transaction secrets and encrypted cache writes.
    "@opentelemetry/instrumentation-pg": { enhancedDatabaseReporting: false },
    "@opentelemetry/instrumentation-http": {
      redactedQueryParams: sensitiveTelemetryQueryParams,
      redactedQueryParamsServer: sensitiveTelemetryQueryParams,
      requestHook: (span, request) => {
        const path = "path" in request ? request.path : request.url;
        const host =
          "getHeader" in request
            ? request.getHeader("host")
            : request.headers.host;

        if (path)
          redactIntegrationHttpSpan(
            span,
            host ? `https://${host}${path}` : path,
          );
      },
    },
    "@opentelemetry/instrumentation-undici": {
      startSpanHook: (request) =>
        integrationTelemetryAttributes(
          new URL(request.path, request.origin).toString(),
        ),
    },
  };
}
