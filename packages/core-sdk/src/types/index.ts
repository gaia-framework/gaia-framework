export type GaiaAccessTokenProvider = () => string | undefined | Promise<string | undefined>;

export type GaiaCredential =
  | { apiKey: string }
  | { token: string }
  | { getAccessToken: GaiaAccessTokenProvider };

export interface GaiaSessionOptions {
  mode?: 'cookies';
  clientId?: 'gaia-web' | 'gaia-admin-web';
}

export interface GaiaAuthOptions {
  credential?: GaiaCredential;
  session?: GaiaSessionOptions;
}

export interface GaiaFrameworkClientOptions {
  endpoint: string;
  auth?: GaiaAuthOptions;
}

export interface RequestOptions {
  token?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export const normalizeGaiaAuthOptions = (options: GaiaFrameworkClientOptions): GaiaAuthOptions | undefined => {
  return options.auth;
};

export interface ApiResponse {
  [key: string]: any;
}

export type MessageSource = 'discord' | 'web' | 'mobile' | 'telegram' | 'ios-shortcut';
export type MessageRole = 'user' | 'system' | 'assistant';

export type ImageContent = {
  type: 'url' | 'base64';
  data: string;
};

export interface ApiErrorResponse {
  error: string;
  code?: string;
  status: number;
  details?: any;
}
