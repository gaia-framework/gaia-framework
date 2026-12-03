import { inject, injectable } from 'inversify';
import AuthTypes from '../../../infrastructure/di/types.js';
import { PasskeyAaguidCatalogRepository } from '../../../domain/ports/repositories/PasskeyAaguidCatalogRepository.js';
import {
  PasskeyAaguidCatalogService,
  PasskeyAaguidMetadata,
} from './PasskeyAaguidCatalogService.js';
import {
  normalizePasskeyAaguid,
  resolveBuiltinPasskeyAaguidMetadata,
} from './PasskeyAaguidCatalogBuiltins.js';

@injectable()
export class PasskeyAaguidCatalogServiceImpl implements PasskeyAaguidCatalogService {
  constructor(
    @inject(AuthTypes.PasskeyAaguidCatalogRepository)
    private readonly repository: PasskeyAaguidCatalogRepository,
  ) {}

  public async resolve(aaguid?: string): Promise<PasskeyAaguidMetadata | undefined> {
    const normalized = normalizePasskeyAaguid(aaguid);
    if (!normalized) {
      return undefined;
    }

    const entry = await this.repository.findByAaguid(normalized);
    if (entry) {
      return {
        vendorName: entry.vendorName,
        authenticatorName: entry.authenticatorName,
        providerIcon: entry.providerIcon,
        providerLogoLight: entry.providerLogoLight,
        providerLogoDark: entry.providerLogoDark,
      };
    }

    return resolveBuiltinPasskeyAaguidMetadata(normalized);
  }

  public async resolveMany(aaguids: string[]): Promise<Map<string, PasskeyAaguidMetadata>> {
    const normalizedAaguids = [...new Set(aaguids.map((aaguid) => normalizePasskeyAaguid(aaguid)).filter((value): value is string => !!value))];
    const resolved = new Map<string, PasskeyAaguidMetadata>();

    for (const aaguid of normalizedAaguids) {
      const builtin = resolveBuiltinPasskeyAaguidMetadata(aaguid);
      if (builtin) {
        resolved.set(aaguid, builtin);
      }
    }

    const entries = await this.repository.findByAaguids(normalizedAaguids);
    for (const entry of entries) {
      resolved.set(entry.aaguid, {
        vendorName: entry.vendorName,
        authenticatorName: entry.authenticatorName,
        providerIcon: entry.providerIcon,
        providerLogoLight: entry.providerLogoLight,
        providerLogoDark: entry.providerLogoDark,
      });
    }

    return resolved;
  }
}
