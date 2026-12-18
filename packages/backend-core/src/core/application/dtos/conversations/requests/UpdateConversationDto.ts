export interface UpdateConversationDto {
  workUpdates?: 'inherit' | 'on_request';
  fresh?: boolean;
  delegation?: { enabled: boolean } | null;
  title?: string;
  instructions?: string | null;
  model?: string;
}
