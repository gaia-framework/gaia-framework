import { PasskeyAaguidMetadata } from './PasskeyAaguidCatalogService.js';

export interface BuiltinPasskeyAaguidCatalogEntry extends PasskeyAaguidMetadata {
  aaguid: string;
}

const AAGUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const BUILTIN_CATALOG_ENTRIES: BuiltinPasskeyAaguidCatalogEntry[] = [
  {
    aaguid: '08987058-cadc-4b81-b6e1-30de50dcbe96',
    vendorName: 'Microsoft',
    authenticatorName: 'Windows Hello',
  },
  {
    aaguid: 'bada5566-a7aa-401f-bd96-45619a55120d',
    vendorName: '1Password',
    authenticatorName: '1Password',
  },
];

const BUILTIN_CATALOG = new Map(
  BUILTIN_CATALOG_ENTRIES.map((entry) => [entry.aaguid, entry]),
);

export function normalizePasskeyAaguid(aaguid?: string): string | undefined {
  const normalized = aaguid?.trim().toLowerCase();
  if (!normalized || !AAGUID_PATTERN.test(normalized)) {
    return undefined;
  }

  return normalized;
}

export function resolveBuiltinPasskeyAaguidMetadata(aaguid?: string): PasskeyAaguidMetadata | undefined {
  const normalized = normalizePasskeyAaguid(aaguid);
  if (!normalized) {
    return undefined;
  }

  const entry = BUILTIN_CATALOG.get(normalized);
  if (!entry) {
    return undefined;
  }

  return {
    vendorName: entry.vendorName,
    authenticatorName: entry.authenticatorName,
    providerIcon: entry.providerIcon,
    providerLogoLight: entry.providerLogoLight,
    providerLogoDark: entry.providerLogoDark,
  };
}

export function listBuiltinPasskeyAaguidCatalogEntries(): BuiltinPasskeyAaguidCatalogEntry[] {
  return BUILTIN_CATALOG_ENTRIES.map((entry) => ({ ...entry }));
}