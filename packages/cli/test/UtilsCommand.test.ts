import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Command } from 'commander';
type UtilsCommandModule = Pick<typeof import('../src/cli/commands/UtilsCommand.js'), 'UtilsCommand'>;

function assertUtilsCommandModule(value: unknown): asserts value is UtilsCommandModule {
  assert(typeof value === 'object' && value !== null && 'UtilsCommand' in value
    && typeof value.UtilsCommand === 'function', 'Built CLI must export UtilsCommand');
}

const builtModule: unknown = await import(new URL('../build/cli/commands/UtilsCommand.js', import.meta.url).href);
assertUtilsCommandModule(builtModule);
const { UtilsCommand } = builtModule;

test('continuation keys are fresh 256-bit hex values and generation requires explicit invocation', async () => {
  const command = new Command();
  const utils = new UtilsCommand();
  const output: unknown[][] = [];
  const originalLog = console.log;
  console.log = (...values: unknown[]) => { output.push(values); };

  try {
    await utils.register(command);
    assert.deepEqual(output, []);
    await command.parseAsync(['utils', 'generate-continuation-key'], { from: 'user' });
    assert.equal(output.length, 1);
    assert.match(String(output[0][0]), /^[a-f0-9]{64}$/);
    assert.notEqual(utils.generateContinuationKey(), output[0][0]);
  }
  finally {
    console.log = originalLog;
  }
});
