export interface PasskeyAaguidMetadata {
  vendorName?: string;
  authenticatorName?: string;
  providerIcon?: string;
  providerLogoLight?: string;
  providerLogoDark?: string;
}

export interface PasskeyAaguidCatalogService {
  resolve(aaguid?: string): Promise<PasskeyAaguidMetadata | undefined>;
  resolveMany(aaguids: string[]): Promise<Map<string, PasskeyAaguidMetadata>>;
}
