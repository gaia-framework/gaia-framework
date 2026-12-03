import { ConfigService } from "@gaia-framework/config";

export function resolveConfiguredOrigins(configService: ConfigService): string[] {
  return [...new Set([
    configService.getOptionalString("allowedOrigins"),
    configService.getOptionalString("apiBaseUrl"),
    configService.getOptionalString("frontendBaseUrl"),
    ...(configService.getOptionalStringArray("frontendAllowedUrls") ?? []),
  ]
    .flatMap(value => (value ?? "").split(","))
    .map(normalizeConfiguredOrigin)
    .filter((value): value is string => Boolean(value)))];
}

export function resolveConfiguredHttpOrigins(configService: ConfigService): string[] {
  return resolveConfiguredOrigins(configService).filter(value => {
    try {
      const url = new URL(value);
      return (url.protocol === "http:" || url.protocol === "https:") && !value.includes("*");
    } catch {
      return false;
    }
  });
}

function normalizeConfiguredOrigin(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;

  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.origin
      : trimmed;
  } catch {
    return trimmed;
  }
}
