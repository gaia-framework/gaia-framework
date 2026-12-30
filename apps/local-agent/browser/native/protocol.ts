export interface Extensions {
  extensionId: string;
  chatExtensionId?: string;
  allowTaskRequests?: boolean;
  allowStoreExtension?: boolean;
}

export interface SitePolicy {
  origins: string[];
  allowSelectedHttps?: boolean;
}

export interface BridgeConfig extends Extensions, SitePolicy {
  host: string;
  endpoint: string;
  keyFile: string;
}

interface DirectoryItem {
  id: string;
  site: string;
  title: string;
}

export interface ClientMessage {
  id?: string;
  listen?: boolean;
  origin?: string;
  request?: string;
  frame?: unknown;
  rejected?: boolean;
  pending?: boolean;
  failed?: boolean;
  denied?: boolean;
  ambiguous?: boolean;
  items?: DirectoryItem[];
}

export interface PollResult {
  id: string;
  sequence: number;
  stop?: boolean;
  controller?: 'human' | 'agent';
  command?: { id: string; input: unknown };
  waiting?: string;
  lookup?: SitePolicy & { id: string; selector: { list?: boolean } };
}
