import { Command } from 'commander';
import { randomBytes } from 'node:crypto';
import { injectable } from 'inversify';
import { v4 as uuidv4 } from 'uuid';
import { getDirectoryTree } from '../utils/utils.js';
import * as fs from 'node:fs/promises';

@injectable()
export class UtilsCommand {
  async register(command: Command) {
    const utils = command.command('utils').description('Run various utils for GAIA Framework');

    utils
      .command('generate-uuid')
      .description('Generate a new UUID for any purpose')
      .action(() => {
        const uuid = this.generateUUID();
        console.log(`Generated UUID: ${uuid}`);
      });

    utils
      .command('generate-jwt-secret')
      .description('Generate a new JWT secret for signing tokens')
      .action(() => {
        const secret = this.generateJwtSecret();
        console.log(`Generated JWT secret: ${secret}`);
      });

    utils
      .command('generate-continuation-key')
      .description('Generate a new continuation encryption key; persist it once and share it across API and Run workers')
      .action(() => {
        console.log(this.generateContinuationKey());
      });

    utils
      .command('get-directory-tree')
      .description('Get the directory tree of a given path')
      .option('-d, --dir <dir>', 'The directory path')
      .action(async (options) => {
        const tree = await getDirectoryTree(options.dir ?? process.cwd());
        await fs.writeFile('directory-tree.json', JSON.stringify(tree, null, 2));
      });
  }

  public generateUUID() {
    return uuidv4();
  }

  public generateJwtSecret(): string {
    const secret = randomBytes(32).toString('hex');
    return secret;
  }

  public generateContinuationKey(): string {
    return randomBytes(32).toString('hex');
  }
}
