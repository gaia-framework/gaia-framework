export interface UpdateConversationDto {
  fresh?: boolean;
  delegation?: { enabled: boolean } | null;
  title?: string;
  instructions?: string | null;
  model?: string;
}
