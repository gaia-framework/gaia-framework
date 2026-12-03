import type { Theme } from "../contexts/ThemeContext";

export interface ChatMessage {
  role: any;
  content: MessageContentItem[];
}

export interface MessageContentItem {
  type: string;
  text?: string;
  url?: string;
}

export type Base64File = {
  type: string;
  data: string;
};

export interface Image {
  type: string;
  data: string;
}

export type SetLoading = (loading: boolean) => void;

export interface Settings {
  instructions: string;
  theme: Theme;
  selectedModel: string;
  currentVoice: string;
  currentVoicePlatform: string;
  enabledTools?: { [toolName: string]: boolean };
}

export interface Tool {
  name: string;
  description: string;
  provider: string;
}


export interface User {
  id: string;
  name?: string;
  email?: string;
  provider?: string;
  providers?: string[];
  providerId?: string;
  status: string;
  role?: string;
  type?: "user" | "service";
  servicePurpose?: 'general' | 'bot' | null;
  createdAt: string;
}

export interface ApiKey {
  id: string;
  name: string;
  userId: string;
  createdAt: Date;
  lastUsedAt?: Date;
  revokedAt?: Date;
  authorizationMode: 'full' | 'scoped';
  capabilities: string[];
}
