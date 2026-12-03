import 'reflect-metadata';

import { Command } from 'commander';
import { inject, injectable } from 'inversify';
import { ChatCommand } from './commands/ChatCommand.js';
import { ConfigCommand } from './commands/ConfigCommand.js';
import TYPES from '../di/types.js';
import { UtilsCommand } from './commands/UtilsCommand.js';
import { AgentCommand } from './commands/AgentCommand.js';
import { AuthCommand } from './commands/AuthCommand.js';
import { SdkResourceCommand } from './commands/SdkResourceCommand.js';
import { ComputersCommand } from './commands/ComputersCommand.js';
import { getCliVersion } from '../version.js';

@injectable()
export class CliClient {
  program: Command;

  constructor(
    @inject(TYPES.ChatCommand) private readonly chatCommand: ChatCommand,
    @inject(TYPES.UtilsCommand) private readonly utilsCommand: UtilsCommand,
    @inject(TYPES.ConfigCommand) private readonly configCommand: ConfigCommand,
    @inject(TYPES.AgentCommand) private readonly agentCommand: AgentCommand,
    @inject(TYPES.SdkResourceCommand) private readonly sdkResourceCommand: SdkResourceCommand,
    @inject(TYPES.AuthCommand) private readonly authCommand: AuthCommand,
    @inject(ComputersCommand) private readonly computersCommand: ComputersCommand,
  ) {
    this.program = new Command();

    this.program
      .name('gaia')
      .version(getCliVersion())
      .description(`A CLI tool for GAIA Framework`)
      .option('--profile <name>', 'Use a named GAIA profile');
  }

  public async init() {
    await this.chatCommand.register(this.program);
    await this.utilsCommand.register(this.program);
    this.configCommand.register(this.program);
    await this.authCommand.register(this.program);
    await this.agentCommand.register(this.program);
    this.sdkResourceCommand.register(this.program);
    this.computersCommand.register(this.program);
  }

  public async run(args: string[]): Promise<void> {
    await this.init();

    await this.program.parseAsync(args);
  }
}
