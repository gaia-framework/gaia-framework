export interface CreateConversationDto {
  fresh?: boolean;
  delegation?: { enabled: boolean };
  assistantId?: string | null;
  projectId?: string | null;
  userId: string;
  model: string;
  title: string;
  settings?: any;
  instructions?: string;
  source?: string;
  sourceConversationId?: string;
}
