import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import type { Message } from '../messages/Message.js';
import { createHash } from 'node:crypto';

/** Internal proposal. Only a freshly admitted Run can consume it. */
export interface VoiceFirstToolProposal {
  runId: string;
  messageId: string;
  contextRevision: number;
  sourceHash: string;
  caption?: {
    entryId: string;
    revision: number;
    following?: Array<{
      entryId: string;
      messageId: string;
      revision: number;
      /** Present only for intervening assistant speech. Older records contain only user captions. */
      assistantTextHash?: string;
    }>;
  };
  contextHash: string;
  schemaHash: string;
  name: string;
  arguments: string;
  /** The requested answer needs only the tool’s committed, user-facing receipt. */
  receiptAnswersRequest?: true;
}

export function voiceCaptionGroup(proposal: VoiceFirstToolProposal): string[] | undefined {
  const following = proposal.caption?.following;
  return following?.length ? [proposal.messageId, ...following.filter(part => !part.assistantTextHash).map(part => part.messageId)] : undefined;
}

/** Presentation only. The replacement Run still plans, authorizes and executes its own call. */
export interface VoiceCorrectedToolAnswer {
  runId: string;
  name: string;
  argumentsHash: string;
  schemaHash: string;
  sourceHash: string;
}

export function isLaterVoiceAcknowledgment(message: Message, trigger?: Message): boolean {
  return trigger?.role === 'user' && trigger.voice?.kind === 'spoken'
    && trigger.sequence !== undefined && message.sequence !== undefined && message.sequence > trigger.sequence
    && message.role === 'assistant' && message.voice?.kind === 'spoken'
    && message.voice.sessionId === trigger.voice.sessionId && message.content.every(item => item.type === 'text');
}

export function voiceProposalHash(value: unknown): string {
  // Database JSON may reorder object keys. Array order and scalar types are significant.
  const json = JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => compareOrdinalStrings(a, b)));
  });

  return createHash('sha256').update(json).digest('hex');
}
