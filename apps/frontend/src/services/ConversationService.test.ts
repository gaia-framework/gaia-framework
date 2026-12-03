import type { GaiaFrameworkClient, UpdateConversationParams } from '@gaia-framework/browser-sdk';
import { describe, expect, it, vi } from 'vitest';
import { ConversationService } from './ConversationService';

describe('ConversationService', () => {
  it.each([undefined, null, { enabled: false }, { enabled: true }] satisfies UpdateConversationParams['delegation'][])(
    'preserves omitted, reset and explicit delegation updates: %j',
    async delegation => {
      const updateConversation = vi.fn().mockResolvedValue({ message: 'Conversation updated successfully' });
      const service = new ConversationService({ conversations: { updateConversation } } as unknown as GaiaFrameworkClient);

      await service.updateConversation('conversation-1', 'Renamed', undefined, 'test/model', delegation);

      const request = updateConversation.mock.calls[0][0];
      expect(request).toMatchObject({ conversationId: 'conversation-1', title: 'Renamed', model: 'test/model' });
      expect(Object.hasOwn(request, 'delegation')).toBe(delegation !== undefined);
      if (delegation !== undefined) expect(request.delegation).toEqual(delegation);
    },
  );
});
