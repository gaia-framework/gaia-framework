export interface UpdateConversationDto {
  delegation?: { enabled: boolean } | null;
  title?: string;
  instructions?: string | null;
  model?: string;
}
