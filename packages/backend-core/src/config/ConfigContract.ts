import type { Config as PackageConfig } from '@gaia-framework/config';

// Existing consumers need not implement the package's additional path enumeration method.
export type Config = Omit<PackageConfig, 'keyPaths'>;
