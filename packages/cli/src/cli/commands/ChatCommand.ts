import { Command } from 'commander';
import { injectable, inject } from 'inversify';
import { ChatService } from '../../services/ChatService.js';
import * as readline from 'node:readline';
import { ConversationService } from '../../services/ConversationService.js';
import TYPES from '../../di/types.js';

@injectable()
export class ChatCommand {
  constructor(
    @inject(TYPES.ChatService) private readonly chatService: ChatService,
    @inject(TYPES.ConversationService) private readonly conversationService: ConversationService
  ) {
  }

  async register(
    command: Command,
  ): Promise<void> {
    const chat = command
      .command('chat')
      .description('Interact with the chat system');

    chat
      .command('init')
      .description('Start a new chat conversation in REPL mode')
      .option('-t, --title <title>', 'The title of the conversation')
      .option('-m, --model <model>', 'The model to use', 'openai/gpt-6.2-sol')
      .option('--stream', 'Enable streaming responses')
      .action(async (options) => {
        const conversationId = await this.createConversation(options.title, options.model);
        await this.startRepl(conversationId, options.model, options.stream);
      });

    chat
      .command('send')
      .description('Send a one-off message to the chat service (non-interactive)')
      .option('-m, --message <message>', 'The message to send')
      .option('--model <model>', 'The model to use', 'openai/gpt-6.2-sol')
      .option('-t, --title <title>', 'The title to use when creating a new conversation')
      .option('--conversation-id <id>', 'Use an existing conversation ID')
      .option('--format <format>', 'Output format: text | json', 'text')
      .action(async (options) => {
        if (!options.message) {
          console.error('❌ You must provide a message using -m or --message');
          process.exit(1);
        }

        let conversationId = options.conversationId;

        if (!conversationId) {
          conversationId = await this.createConversation(options.title, options.model);
          console.log(`🧠 Created new conversation: ${conversationId}`);
        }

        const cliMessage = {
          message: options.message,
          options: {
            model: options.model,
            conversationId
          }
        };

        try {
          const response = await this.chatService.sendMessage(cliMessage);

          if (options.format === 'json') {
            console.log(JSON.stringify({ response, conversationId }, null, 2));
          } else {
            console.log(response);
          }
        } catch (err: any) {
          console.error('❌ Error:', err.message);
          process.exit(1);
        }
      });
  }

  private async createConversation(title?: string, model?: string) {
    const conversation = await this.conversationService.createConversation(
      title || 'Untitled Conversation',
      model || 'openai/gpt-6.2-sol'
    );

    console.log(`🧠 Conversation created. ID: ${conversation.id}`);

    return conversation.id;
  }

  private async startRepl(conversationId: string, model: string, stream: boolean) {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      prompt: '> ',
    });

    console.log(`🧠 New conversation started. ID: ${conversationId}`);
    console.log(`Type "exit" to end.\n`);

    rl.prompt();

    rl.on('line', async (line: any) => {
      const input = line.trim();
      if (input.toLowerCase() === 'exit') {
        console.log('👋 Conversation ended.');
        rl.close();
        return;
      }

      console.log();

      try {
        const cliMessage = {
          message: input,
          options: {
            model,
            conversationId
          }
        };

        if (stream) {
          await this.chatService.sendMessageStream(cliMessage);
        } else {
          const response = await this.chatService.sendMessage(cliMessage);
          console.log(`\n${response}\n`);
        }
      } catch (err: any) {
        console.error('❌ Error:', err.message);
      }

      rl.prompt();
    });
  }
}
