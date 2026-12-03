export interface BaseChatMessage<TContent> {
  content: TContent;
  role: string;
}