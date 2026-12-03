import { BaseChatMessage } from "../BaseChatMessage.js";

export enum BasicRoles {
  User = "user",
  Assistant = "assistant",
  System = "system"
}

export type BasicChatMessageContent = string;

// Transient text-only provider message used by adapters such as DeepSeek and Cloudflare.
export class BasicChatMessage implements BaseChatMessage<BasicChatMessageContent> {
  constructor(public content: string, public role: BasicRoles) { }
}