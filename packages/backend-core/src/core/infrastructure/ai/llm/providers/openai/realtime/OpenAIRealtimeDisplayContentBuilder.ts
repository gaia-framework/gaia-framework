import type { ContentItem } from '../../../../../../domain/models/messages/Message.js';
import { RealtimeToolInvocationBuilder } from '../../../base/realtime/RealtimeToolInvocationBuilder.js';
import { ContentPart, ConversationItem, ResponseOutputAudioTranscriptDeltaEvent, ResponseOutputTextDeltaEvent } from './types.js';

export class OpenAIRealtimeDisplayContentBuilder extends RealtimeToolInvocationBuilder {
  buildIntermediateContentItemId(event: ResponseOutputTextDeltaEvent | ResponseOutputAudioTranscriptDeltaEvent): string {
    return this.buildStableId('rt:content:intermediate_text', this.providerId, event.response_id, event.item_id, event.content_index);
  }

  buildTextContentItemId(event: ResponseOutputTextDeltaEvent | ResponseOutputAudioTranscriptDeltaEvent): string {
    return this.buildStableId('rt:content:text', this.providerId, event.response_id, event.item_id, event.content_index);
  }

  buildTextContentItemIdForOutput(responseId: string, providerOutputItemId: string, contentIndex: number = 0): string {
    return this.buildStableId('rt:content:text', this.providerId, responseId, providerOutputItemId, contentIndex);
  }

  getOutputItemPhase(item: ConversationItem | undefined): string | undefined {
    const phase = (item as { phase?: unknown } | undefined)?.phase;
    return typeof phase === 'string' ? phase : undefined;
  }

  buildIntermediateContentItems(
    messageOutputs: ConversationItem[],
    responseId: string,
  ): ContentItem[] {
    return messageOutputs.flatMap((item): ContentItem[] => {
      if (this.getOutputItemPhase(item) !== 'commentary') {
        return [];
      }

      const text = this.getAssistantMessageText([item]);
      if (!text.trim()) {
        return [];
      }

      return [{
        type: 'intermediate_text',
        contentItemId: this.buildStableId('rt:content:intermediate_text', this.providerId, responseId, item.id, 0),
        text,
      }];
    });
  }

  buildTextContentItems(
    messageOutputs: ConversationItem[],
    responseId: string,
  ): ContentItem[] {
    return messageOutputs.flatMap((item): ContentItem[] => {
      if (this.getOutputItemPhase(item) === 'commentary') {
        return [];
      }

      const text = this.getAssistantMessageText([item]);
      if (!text.trim()) {
        return [];
      }

      return [{
        type: 'text',
        contentItemId: this.buildTextContentItemIdForOutput(responseId, item.id, 0),
        text,
      }];
    });
  }

  removeIntermediateContentRepresentedByFinalText(content: ContentItem[]): ContentItem[] {
    const finalTextItems = content.filter((item) => item.type === 'text' && 'text' in item && typeof item.text === 'string' && item.text.trim());
    if (finalTextItems.length === 0) {
      return content;
    }

    return content.filter((item) => {
      if (item.type !== 'intermediate_text' || !('text' in item) || typeof item.text !== 'string') {
        return true;
      }

      return !finalTextItems.some((finalTextItem) => this.isTextRepresentedByText(item.text, 'text' in finalTextItem ? finalTextItem.text : undefined));
    });
  }

  getContentItemIdentity(contentItem: ContentItem): string | undefined {
    if (contentItem.type === 'tool_invocation') {
      return `tool_invocation:${contentItem.toolInvocationId}`;
    }

    if ('contentItemId' in contentItem && contentItem.contentItemId) {
      return `${contentItem.type}:${contentItem.contentItemId}`;
    }

    if ('text' in contentItem && typeof contentItem.text === 'string') {
      return `${contentItem.type}:${contentItem.text.trim()}`;
    }

    return undefined;
  }

  getAssistantMessageText(messageOutputs: ConversationItem[]): string {
    const text = messageOutputs
      .flatMap(item => item.content.map(contentPart => this.getContentPartText(contentPart)))
      .filter((contentText): contentText is string => Boolean(contentText))
      .join('\n');

    return text || 'No response from Azure OpenAI';
  }

  private normalizeRepresentedText(text?: string): string {
    return (text ?? '').replace(/\s+/g, ' ').trim();
  }

  private isTextRepresentedByText(candidateText: string | undefined, representativeText: string | undefined): boolean {
    const candidate = this.normalizeRepresentedText(candidateText);
    const representative = this.normalizeRepresentedText(representativeText);
    if (!candidate || !representative) {
      return false;
    }

    return representative === candidate || representative.includes(candidate);
  }

  private getContentPartText(contentPart: ContentPart): string | undefined {
    return contentPart.transcript ?? contentPart.text ?? undefined;
  }
}