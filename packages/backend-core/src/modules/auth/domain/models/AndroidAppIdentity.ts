import type { ConfigService } from '@gaia-framework/config';

const ANDROID_PACKAGE_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;
const SHA256_CERTIFICATE_FINGERPRINT_PATTERN = /^(?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$/;

export const ANDROID_APP_LINK_RELATIONS = Object.freeze([
  'delegate_permission/common.handle_all_urls',
  'delegate_permission/common.get_login_creds',
] as const);

export interface AndroidDigitalAssetLinkStatement {
  relation: typeof ANDROID_APP_LINK_RELATIONS;
  target: {
    namespace: 'android_app';
    package_name: string;
    sha256_cert_fingerprints: string[];
  };
}

type AndroidIdentityConfig = Pick<ConfigService, 'getOptionalStringArray'>;

interface AndroidAppIdentityConfiguration {
  packageNames: string[];
  certificateFingerprints: string[];
}

export function createAndroidDigitalAssetLinks(
  config: AndroidIdentityConfig,
): AndroidDigitalAssetLinkStatement[] | null {
  const identity = readAndroidAppIdentityConfiguration(config);
  if (!identity) return null;

  return identity.packageNames.map(packageName => ({
    relation: ANDROID_APP_LINK_RELATIONS,
    target: {
      namespace: 'android_app',
      package_name: packageName,
      sha256_cert_fingerprints: identity.certificateFingerprints,
    },
  }));
}

export function createAndroidWebAuthnOrigins(config: AndroidIdentityConfig): string[] {
  const identity = readAndroidAppIdentityConfiguration(config);
  if (!identity) return [];

  return identity.certificateFingerprints.map(fingerprint => {
    const certificateDigest = Buffer.from(fingerprint.replaceAll(':', ''), 'hex');
    return `android:apk-key-hash:${certificateDigest.toString('base64url')}`;
  });
}

function readAndroidAppIdentityConfiguration(
  config: AndroidIdentityConfig,
): AndroidAppIdentityConfiguration | null {
  const packageNames = unique(config.getOptionalStringArray('auth.clients.mobile.android.packageNames') ?? []);
  const certificateFingerprints = unique(
    config.getOptionalStringArray('auth.clients.mobile.android.certificateSha256Fingerprints') ?? [],
  ).map(value => value.toUpperCase());

  if (packageNames.length === 0 && certificateFingerprints.length === 0) return null;
  if (packageNames.length === 0 || certificateFingerprints.length === 0) {
    throw new Error('Android app identity requires both package names and SHA-256 certificate fingerprints');
  }
  for (const packageName of packageNames) {
    if (!ANDROID_PACKAGE_PATTERN.test(packageName)) {
      throw new Error('Invalid Android package name');
    }
  }
  for (const fingerprint of certificateFingerprints) {
    if (!SHA256_CERTIFICATE_FINGERPRINT_PATTERN.test(fingerprint)) {
      throw new Error('Invalid Android SHA-256 certificate fingerprint');
    }
  }

  return { packageNames, certificateFingerprints };
}

function unique(values: string[]): string[] {
  return [...new Set(values.map(value => value.trim()).filter(Boolean))];
}
