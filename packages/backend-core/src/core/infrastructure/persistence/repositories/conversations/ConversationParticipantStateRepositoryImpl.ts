import type { ConversationPinChange, PinOutcome } from '../../../../domain/services/conversations/ConversationPins.js';
import { inject, injectable } from "inversify";
import { ConversationParticipantState } from "../../../../domain/models/conversation/ConversationParticipantState.js";
import {
  ConversationParticipantStateRepository,
  MarkConversationReadResult,
} from "../../../../domain/ports/repositories/conversations/ConversationParticipantStateRepository.js";
import CoreTypes from "../../../di/types.js";
import { ConversationParticipantStateDao } from "../../dao/ConversationParticipantStateDao.js";

@injectable()
export class ConversationParticipantStateRepositoryImpl implements ConversationParticipantStateRepository {
  constructor(
    @inject(CoreTypes.ConversationParticipantStateDao)
    private readonly conversationParticipantStateDao: ConversationParticipantStateDao,
  ) {}

  getState(conversationId: string, userId: string): Promise<ConversationParticipantState | null> {
    return this.conversationParticipantStateDao.getState(conversationId, userId);
  }

  getStates(conversationIds: string[], userId: string): Promise<Map<string, ConversationParticipantState>> {
    return this.conversationParticipantStateDao.getStates(conversationIds, userId);
  }

  setConversationPin(change: ConversationPinChange): Promise<PinOutcome> {
    return this.conversationParticipantStateDao.setConversationPin(change);
  }

  bumpSummaryState(conversationId: string, userId: string): Promise<ConversationParticipantState> {
    return this.conversationParticipantStateDao.bumpSummaryState(conversationId, userId);
  }

  bumpSummaryVersion(conversationId: string, userId: string): Promise<number> {
    return this.conversationParticipantStateDao.bumpSummaryVersion(conversationId, userId);
  }

  markConversationRead(
    conversationId: string,
    userId: string,
    readThroughSequence: number | null | undefined,
    lastReadAt: Date,
  ): Promise<MarkConversationReadResult> {
    return this.conversationParticipantStateDao.markConversationRead(
      conversationId,
      userId,
      readThroughSequence,
      lastReadAt,
    );
  }

  advanceReadCursor(
    conversationId: string,
    userId: string,
    lastReadMessageSequence: number,
    lastReadAt: Date,
  ): Promise<ConversationParticipantState> {
    return this.conversationParticipantStateDao.advanceReadCursor(
      conversationId,
      userId,
      lastReadMessageSequence,
      lastReadAt,
    );
  }
}
