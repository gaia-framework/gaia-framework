export interface RealtimeVoiceInfo {
  id: string;
  displayName: string;
  type?: string;
  tone?: string;
  description?: string;
}

export interface RealtimeModelInfo {
  id: string;
  displayName: string;
}

export interface RealtimeProviderInfo {
  name: string;
  enabled: boolean;
  defaultModel: string;
  models: RealtimeModelInfo[];
  defaultVoice: string;
  voices: RealtimeVoiceInfo[];
}

export interface GetRealtimeProvidersResponse {
  providers: RealtimeProviderInfo[];
}
