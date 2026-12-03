import { randomUUID } from 'node:crypto';
import { Command } from 'commander';
import { inject, injectable } from 'inversify';
import type { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import TYPES from '../../di/types.js';

@injectable()
export class ComputersCommand {
  constructor(@inject(TYPES.GaiaFrameworkClient) private readonly client: GaiaFrameworkClient) {}

  register(program: Command): void {
    const computers = program.command('computers').description('Manage your Computers and inspect their workspaces');
    computers.command('list').option('--cursor <id>').option('--limit <count>', 'page size from 1 to 100', '50')
      .action(async options => this.print(await this.client.computers.list(this.page(options))));
    computers.command('default <id>').description('Save your default Computer for future Runs')
      .option('--conversation <id>', 'save a Computer override for this conversation')
      .action(async (id, options) => this.print(await this.client.computers.setPreference(id, options.conversation)));
    computers.command('clear-default').description('Clear your default Computer or a conversation override')
      .option('--conversation <id>', 'clear this conversation override')
      .action(async options => this.print(await this.client.computers.setPreference(null, options.conversation)));
    computers.command('personal').description('Resolve My Computer without starting a VM')
      .action(async () => this.print(await this.client.computers.personal()));
    computers.command('get <id>').action(async id => this.print(await this.client.computers.inspect(id)));
    computers.command('create').requiredOption('--name <name>').option('--profile-id <id>', 'operator-configured execution profile')
      .action(async options => this.print(await this.client.computers.create({ name: options.name, profileId: options.profileId })));
    computers.command('workspaces <id>').option('--cursor <id>').option('--limit <count>', 'page size from 1 to 100', '50')
      .action(async (id, options) => this.print(await this.client.computers.workspaces(id, this.page(options))));
    for (const action of ['start', 'drain', 'stop', 'delete'] as const) {
      computers.command(`${action} <id>`).option('--operation-id <uuid>', 'reuse this ID when retrying the same request')
        .action(async (id, options) => {
          const operationId: string = options.operationId ?? randomUUID();
          process.stderr.write(`Operation ID: ${operationId}\n`);
          this.print(await this.client.computers.operate(id, action, operationId));
        });
    }
  }

  private page(options: { cursor?: string; limit: string }) {
    const limit = Number(options.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('--limit must be between 1 and 100');
    return { limit, cursor: options.cursor };
  }

  private print(value: unknown): void { process.stdout.write(`${JSON.stringify(value, null, 2)}\n`); }
}
