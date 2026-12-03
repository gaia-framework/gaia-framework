import { Command } from 'commander';
import { inject, injectable } from 'inversify';
import type { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import TYPES from '../../di/types.js';
import { downloadMediaToFile } from '../../services/MediaDownloadService.js';

const parseLimit = (value: string): number => {
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new Error('--limit must be an integer between 1 and 200');
  }
  return limit;
};

@injectable()
export class SdkResourceCommand {
  constructor(@inject(TYPES.GaiaFrameworkClient) private readonly client: GaiaFrameworkClient) {}

  register(program: Command): void {
    this.registerRuns(program);
    this.registerConversations(program);
    this.registerAssistants(program);
    this.registerMedia(program);
  }

  private registerRuns(program: Command): void {
    const runs = program.command('runs');
    runs.command('list')
      .requiredOption('--conversation-id <id>')
      .option('--limit <count>', 'maximum Runs to return', '50')
      .action(async options => this.print(await this.client.runs.listRuns(
        options.conversationId,
        { limit: parseLimit(options.limit) },
      )));
    runs.command('get <id>').action(async id => this.print(await this.client.runs.getRun(id)));
    runs.command('cancel <id>').action(async id => this.print(await this.client.runs.cancelRun(id)));
    runs.command('approve <runId> <approvalId>').action(async (runId, approvalId) => this.print(await this.client.runs.approveRunApproval(runId, approvalId)));
    runs.command('reject <runId> <approvalId>').action(async (runId, approvalId) => this.print(await this.client.runs.rejectRunApproval(runId, approvalId)));
  }

  private registerConversations(program: Command): void {
    const conversations = program.command('conversations');
    conversations.command('list').action(async () => this.print(await this.client.conversations.getConversations()));
    conversations.command('get <id>').action(async id => this.print(await this.client.conversations.getConversationById(id)));
    conversations.command('create').requiredOption('--title <title>').requiredOption('--model <model>')
      .option('--assistant-id <id>').option('--instructions <text>')
      .action(async options => this.print(await this.client.conversations.createConversation({
        title: options.title,
        model: options.model,
        assistantId: options.assistantId,
        instructions: options.instructions,
      })));
    conversations.command('delete <id>').action(async id => this.print(await this.client.conversations.deleteConversation(id)));
  }

  private registerAssistants(program: Command): void {
    const assistants = program.command('assistants');
    assistants.command('list').action(async () => this.print(await this.client.assistants.getAssistants()));
    assistants.command('get <id>').action(async id => this.print(await this.client.assistants.getAssistant(id)));
  }

  private registerMedia(program: Command): void {
    const media = program.command('media');
    media.command('list').option('--type <type>').option('--limit <number>', undefined, '50')
      .action(async options => this.print(await this.client.media.listMedia({ type: options.type, limit: Number(options.limit) })));
    media.command('get <id>').action(async id => this.print(await this.client.media.getMedia(id)));
    media.command('download <id> <path>').action(async (id, path) => {
      const item = await this.client.media.getMedia(id);
      await downloadMediaToFile(item.signedUrl, path);
      this.print({ id, path });
    });
  }

  private print(value: unknown): void {
    process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  }
}
