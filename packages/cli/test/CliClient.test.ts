import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
type CliClientModule = Pick<typeof import('../src/cli/CliClient.js'), 'CliClient'>;

function assertCliClientModule(value: unknown): asserts value is CliClientModule {
    assert(typeof value === 'object' && value !== null && 'CliClient' in value
        && typeof value.CliClient === 'function', 'Built CLI must export its typed client');
}

const built: unknown = await import(new URL('../build/cli/CliClient.js', import.meta.url).href);
assertCliClientModule(built);
const { CliClient } = built;

function fixture() {
    const commandCount: ConstructorParameters<typeof CliClient>['length'] = 7;
    const commands = Array.from({ length: commandCount }, () => ({ register: mock.fn((): void | Promise<void> => undefined) }));
    const client = new CliClient(...commands as unknown as ConstructorParameters<typeof CliClient>);
    return { client, commands };
}

test('CLI initialization observes asynchronous command registration in order', async () => {
    const { client, commands } = fixture();
    const order: string[] = [];
    commands[0].register.mock.mockImplementation(() => Promise.resolve().then(() => { order.push('chat ready'); }));
    commands[1].register.mock.mockImplementation(() => { order.push('utils ready'); });
    await client.init();
    assert.deepEqual(order, ['chat ready', 'utils ready']);
    for (const command of commands) assert.equal(command.register.mock.callCount(), 1);
});

for (const index of [0, 1, 3, 5]) {
    test(`CLI rejects registration failure ${index} before parsing a command`, async () => {
        const { client, commands } = fixture();
        const failure = new Error('synthetic registration failure');
        commands[index].register.mock.mockImplementation(() => Promise.reject(failure));
        const parse = mock.method(client.program, 'parseAsync', () => Promise.resolve(client.program));
        try {
            await assert.rejects(client.run(['node', 'gaia']), error => error === failure);
            assert.equal(parse.mock.callCount(), 0);
        } finally {
            parse.mock.restore();
        }
    });
}
