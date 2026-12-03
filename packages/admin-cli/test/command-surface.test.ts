import assert from 'node:assert/strict';
import test from 'node:test';
import { globalOptions } from '../src/runtime/CommandSupport.ts';

type AdminProgramModule = Pick<typeof import('../src/AdminCliApplication.js'), 'createAdminProgram'>;

function assertAdminProgramModule(value: unknown): asserts value is AdminProgramModule {
    assert(typeof value === 'object' && value !== null && 'createAdminProgram' in value
        && typeof value.createAdminProgram === 'function', 'Built admin CLI must export its typed program factory');
}

const builtAdminModule: unknown = await import(new URL('../build/AdminCliApplication.js', import.meta.url).href);

assertAdminProgramModule(builtAdminModule);

const { createAdminProgram } = builtAdminModule;

test('administrator commands honor browser and credential storage preferences independently', async () => {
    for (const flags of [[], ['--no-browser'], ['--no-store'], ['--no-browser', '--no-store']]) {
        const program = createAdminProgram();
        const auth = program.commands.find(command => command.name() === 'auth');
        const login = auth?.commands.find(command => command.name() === 'login');
        assert(login);
        login.action(() => {
            assert.deepEqual(globalOptions(login), {
                profile: 'qa',
                json: true,
                noBrowser: flags.includes('--no-browser'),
                noStore: flags.includes('--no-store'),
            });
        });
        await program.parseAsync(['--profile', 'qa', '--json', 'auth', 'login', ...flags], { from: 'user' });
    }
});

test('gaia-admin exposes only management-plane groups', () => {
    const program = createAdminProgram();
    const names = program.commands.map(command => command.name());
    for (const name of ['auth', 'config', 'users', 'allowed-users', 'bot-services', 'credentials', 'recovery', 'operations']) {
        assert.ok(names.includes(name));
    }
    for (const name of ['chat', 'runs', 'media', 'agent'])
        assert.ok(!names.includes(name));
    const config = program.commands.find(command => command.name() === 'config');
    assert(config);
    assert.deepEqual(config.commands.map(command => command.name()), ['set', 'get', 'list']);
});

test('structured credential output requires a protected secret file', async () => {
    await assert.rejects(createAdminProgram().exitOverride().parseAsync([
        'node',
        'gaia-admin',
        '--json',
        'bot-services',
        'create',
        'test-bot',
    ]), /requires --secret-file/);
});

test('credential revocation requires explicit confirmation outside a TTY', async () => {
    await assert.rejects(createAdminProgram().exitOverride().parseAsync([
        'node',
        'gaia-admin',
        'credentials',
        'revoke',
        'key-1',
    ]), /Interactive confirmation is required/);
});
