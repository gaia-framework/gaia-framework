import { Container } from 'inversify';
import TYPES from './types.js';
import { ChatService } from '../services/ChatService.js';
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import { config } from '../config/config.js';
import { ChatCommand } from '../cli/commands/ChatCommand.js';
import { CliClient } from '../cli/CliClient.js';
import { ConversationService } from '../services/ConversationService.js';
import { AgentCommand } from '../cli/commands/AgentCommand.js';
import { ConfigCommand } from '../cli/commands/ConfigCommand.js';
import { UtilsCommand } from '../cli/commands/UtilsCommand.js';
import { AuthCommand } from '../cli/commands/AuthCommand.js';
import { SdkResourceCommand } from '../cli/commands/SdkResourceCommand.js';
import { ComputersCommand } from '../cli/commands/ComputersCommand.js';

const container = new Container();
container.bind(ComputersCommand).toSelf().inSingletonScope();

container.bind<CliClient>(TYPES.CliClient).to(CliClient).inSingletonScope();

container.bind<GaiaFrameworkClient>(TYPES.GaiaFrameworkClient).toDynamicValue(() => {
  const endpoint = `${config.apiBaseUrl}`;
  return new GaiaFrameworkClient({
    endpoint: endpoint,
    auth: {
      credential: { getAccessToken: async () => (await import('../services/AuthStore.js')).getCliAuthToken() },
    },
  });
});

container.bind<ChatService>(TYPES.ChatService).to(ChatService).inSingletonScope();
container.bind<ConversationService>(TYPES.ConversationService).to(ConversationService).inSingletonScope();

container.bind<ChatCommand>(TYPES.ChatCommand).to(ChatCommand).inSingletonScope();
container.bind<AgentCommand>(TYPES.AgentCommand).to(AgentCommand).inSingletonScope();
container.bind<ConfigCommand>(TYPES.ConfigCommand).to(ConfigCommand).inSingletonScope();
container.bind<UtilsCommand>(TYPES.UtilsCommand).to(UtilsCommand).inSingletonScope();
container.bind<SdkResourceCommand>(TYPES.SdkResourceCommand).to(SdkResourceCommand).inSingletonScope();
container.bind<AuthCommand>(TYPES.AuthCommand).to(AuthCommand).inSingletonScope();

export { container };
