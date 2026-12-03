import type { RealtimeMediaProvider } from "./RealtimeMediaProvider.js";
import type { RealtimeMediaStagingStore } from "./RealtimeMediaStagingStore.js";

export interface RealtimeMediaFactoryConfiguration {
  provider: "livekit";
  deployment: "self_hosted" | "cloud";
  apiUrl: string;
  websocketUrl: string;
  webhookPublicUrl: string;
  apiKey: string;
  apiSecret: string;
  staging: Readonly<{
    provider: "s3" | "azure";
    bucketOrContainer: string;
    endpoint: string;
    region: string;
    accessKey: string;
    secretKey: string;
    accountName: string;
    accountKey: string;
    forcePathStyle: boolean;
  }>;
}

export type RealtimeMediaProviderFactory = (
  runtime: Readonly<{ configuration: Readonly<RealtimeMediaFactoryConfiguration> }>,
) => RealtimeMediaProvider | Promise<RealtimeMediaProvider>;

export type RealtimeMediaStagingStoreFactory = (
  runtime: Readonly<{ configuration: Readonly<RealtimeMediaFactoryConfiguration> }>,
) => RealtimeMediaStagingStore | Promise<RealtimeMediaStagingStore>;
