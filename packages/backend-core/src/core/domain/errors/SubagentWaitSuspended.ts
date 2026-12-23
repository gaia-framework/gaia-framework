import type { Message, MessageContentInput } from '../models/messages/Message.js';

/** A durable wait yields the Run worker without completing the tool invocation. */
export class SubagentWaitSuspended extends Error {
  constructor(
    public readonly childRunIds: readonly string[],
    public readonly mode: 'tool_wait' | 'join' = 'tool_wait',
    public readonly proposedCompletion?: Message<MessageContentInput>,
    public readonly matchMode: 'any' | 'all' = 'all',
    public readonly decision?: { revision: number; observation: string },
  ) {
    super('The Run is waiting for its subagents.');
    this.name = 'SubagentWaitSuspended';
  }
}
