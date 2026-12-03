import { Command } from 'commander';
import { CliProfileStore, createOneTimeSecretSink, writeOutput } from '@gaia-framework/cli-core';
import { createAdminCliContext, type AdminCliGlobalOptions } from './runtime/AdminCliContext.js';
import { confirmDestructiveAction, globalOptions, promptForValue } from './runtime/CommandSupport.js';
import { getAdminCliVersion } from './version.js';

export function createAdminProgram(): Command {
  const program = new Command()
    .name('gaia-admin')
    .description('GAIA Framework management-plane CLI')
    .version(getAdminCliVersion())
    .option('--profile <name>', 'Use a named administrator profile')
    .option('--no-browser', 'Print browser authorization URLs instead of opening them')
    .option('--no-store', 'Keep the administrator session in memory only')
    .option('--json', 'Write structured JSON output');

  registerAuth(program);
  registerConfig(program);
  registerUsers(program);
  registerAllowedUsers(program);
  registerBotServices(program);
  registerCredentials(program);
  registerRecovery(program);
  registerOperations(program);
  return program;
}

function registerConfig(program: Command): void {
  const profiles = new CliProfileStore('admin-cli');
  const config = program.command('config').description('Manage GAIA Admin CLI profiles');

  config.command('set')
    .requiredOption('--api-url <url>', 'Complete GAIA API root, for example http://localhost:3001/api/v1')
    .option('--default', 'Make this the default administrator profile')
    .action(async (options, command) => {
      const profileName = globalOptions(command).profile ?? 'default';
      await profiles.set({ name: profileName, apiUrl: options.apiUrl }, Boolean(options.default));
      writeOutput(await profiles.resolve(profileName), outputFormat(globalOptions(command)));
    });

  config.command('get').action(async (_options, command) => {
    const profile = await profiles.resolve(globalOptions(command).profile);
    writeOutput(profile, outputFormat(globalOptions(command)));
  });

  config.command('list').action(async (_options, command) => {
    writeOutput(await profiles.list(), outputFormat(globalOptions(command)));
  });
}

function registerAuth(program: Command): void {
  const auth = program.command('auth');
  auth.command('login').action(async (_options, command) => {
    const context = await createAdminCliContext(globalOptions(command));
    const result = await context.auth.login({ noBrowser: globalOptions(command).noBrowser });
    writeOutput({ authenticated: true, persistent: result.persistent }, outputFormat(globalOptions(command)));
  });
  auth.command('logout').action(async (_options, command) => {
    const context = await createAdminCliContext(globalOptions(command));
    await context.auth.logout();
    writeOutput({ authenticated: false }, outputFormat(globalOptions(command)));
  });
  auth.command('status').action(async (_options, command) => {
    const context = await createAdminCliContext(globalOptions(command));
    const status = await context.auth.status();
    let name: string | null = null;
    let email: string | null = null;
    let identityVerified = false;

    if (status.authenticated) {
      try {
        const user = await context.statusClient.users.getMe();
        if (user) {
          name = normalizeNullableIdentityValue(user.name);
          email = normalizeNullableIdentityValue(user.email);
          identityVerified = true;
        }
      } catch {
        // Status is observational: an unavailable API must not clear local credentials or start login.
      }
    }

    const format = outputFormat(globalOptions(command));
    const isJson = format === 'json';
    writeOutput({
      ...status,
      authenticationMethod: status.authenticated ? 'browser login' : null,
      name: isJson ? name : name ?? 'Name not set',
      email: isJson ? email : email ?? 'Email unavailable',
      identityVerified,
      identityStatus: status.authenticated && !identityVerified
        ? 'Local session exists, but the account identity could not be verified.'
        : undefined,
    }, format);
  });
  const sessions = auth.command('sessions').description('Manage administrator authorization sessions');
  sessions.command('list').action((_options, command) => withContext(command, context => context.client.auth.listSessions()));
  sessions.command('revoke <id>').action(async (id, _options, command) => withContext(command, async context => {
    await context.client.auth.revokeSession(id);
    return { revoked: true, sessionId: id };
  }));
  sessions.command('revoke-others').action((_options, command) => withContext(command, context => context.client.auth.revokeOtherSessions()));
  sessions.command('revoke-all').action((_options, command) => withContext(command, context => context.client.auth.revokeAllSessions()));
  const accountEmail = auth.command('account-email').description('Manage the canonical administrator account email');
  accountEmail.command('change [email]').action(async (email, _options, command) => withContext(command, async context => {
    const status = await context.client.users.getAccountEmailChangeStatus();
    assertAccountEmailChangeAvailable(status.availability);
    const eligibleEmails = status.eligibleEmails.map(candidate => candidate.email);
    if (eligibleEmails.length === 0) throw new Error('Link and verify another email-based sign-in method before changing the account email.');
    const newEmail = email ?? await promptForValue(`Verified linked email (${eligibleEmails.join(', ')}): `);
    const selected = eligibleEmails.find(candidate => candidate.toLowerCase() === newEmail.trim().toLowerCase());
    if (!selected) throw new Error(`Choose a verified linked email: ${eligibleEmails.join(', ')}`);
    return context.protectedOperation('account_email_change', token => context.client.users.requestAccountEmailChange({
      newEmail: selected,
      passkeyVerificationToken: token,
    }));
  }));
  accountEmail.command('status').action((_options, command) => withContext(command, context => context.client.users.getAccountEmailChangeStatus()));
  accountEmail.command('resend').action(async (_options, command) => withContext(command, async context => {
    const status = await context.client.users.getAccountEmailChangeStatus();
    assertAccountEmailChangeAvailable(status.availability);
    return context.client.users.resendAccountEmailChange();
  }));
  accountEmail.command('cancel').action(async (_options, command) => withContext(command, async context => {
    await context.client.users.cancelAccountEmailChange();
    return { cancelled: true };
  }));
}

function registerUsers(program: Command): void {
  const users = program.command('users');
  users.command('list').action((_options, command) => withContext(command, context => context.client.admin.listUsers()));
  users.command('get <id>').action((id, _options, command) => withContext(command, context => context.client.admin.getUser(id)));
  users.command('create')
    .requiredOption('--name <name>').requiredOption('--provider <provider>').requiredOption('--role <role>')
    .option('--email <email>').option('--type <type>', 'user or service', 'user')
    .action(async (options, command) => withContext(command, async context => context.protectedOperation('admin_role_change', token => context.client.admin.createUser({
      name: options.name, provider: options.provider, role: options.role, email: options.email, type: options.type,
    }, { passkeyVerificationToken: token }))));
  users.command('set-role <id> <role>').action(async (id, role, _options, command) => withContext(command, async context => context.protectedOperation('admin_role_change', token => context.client.admin.setUserRole(id, role, { passkeyVerificationToken: token }))));
  users.command('delete <id>').option('--yes').action(async (id, options, command) => {
    await confirmDestructiveAction(`Delete user ${id}?`, options.yes);
    await withContext(command, async context => context.protectedOperation('admin_user_deletion', token => context.client.admin.deleteUser(id, { passkeyVerificationToken: token })));
  });
}

function registerAllowedUsers(program: Command): void {
  const allowed = program.command('allowed-users');
  allowed.command('list').action((_options, command) => withContext(command, context => context.client.admin.listAllowedUsers()));
  allowed.command('add <email>').action(async (email, _options, command) => withContext(command, async context => context.protectedOperation('admin_allowlist_write', token => context.client.admin.addAllowedUser(email, { passkeyVerificationToken: token }))));
  allowed.command('remove <email>').action(async (email, _options, command) => withContext(command, async context => context.protectedOperation('admin_allowlist_write', token => context.client.admin.removeAllowedUser(email, { passkeyVerificationToken: token }))));
}

function registerBotServices(program: Command): void {
  const bots = program.command('bot-services');
  bots.command('list').action((_options, command) => withContext(command, context => context.client.admin.listBotServices()));
  bots.command('create <name>').option('--secret-file <path>').action(async (name, options, command) => {
    const global = globalOptions(command);
    await withSecretOutput(options.secretFile, global.json, async () => {
      const context = await createAdminCliContext(globalOptions(command));
      const result = await context.protectedOperation('admin_credential_management', token => context.client.admin.createBotService(name, { passkeyVerificationToken: token }));
      return {
        secret: result.apiKey.secret,
        output: global.json
          ? { service: result.service, apiKey: { ...result.apiKey, secret: '[REDACTED]' } }
          : formatBotServiceCredential(result),
      };
    }, output => writeOutput(output, outputFormat(globalOptions(command))));
  });
  bots.command('rotate <serviceId> <keyId>').option('--secret-file <path>').action(async (serviceId, keyId, options, command) => {
    const global = globalOptions(command);
    await withSecretOutput(options.secretFile, global.json, async () => {
      const context = await createAdminCliContext(globalOptions(command));
      const result = await context.protectedOperation('admin_credential_management', token => context.client.admin.rotateBotServiceKey(serviceId, keyId, { passkeyVerificationToken: token }));
      return {
        secret: result.apiKey.secret,
        output: global.json
          ? { service: result.service, apiKey: { ...result.apiKey, secret: '[REDACTED]' } }
          : formatBotServiceCredential(result),
      };
    }, output => writeOutput(output, outputFormat(globalOptions(command))));
  });
  bots.command('revoke <keyId>').option('--yes').action(async (keyId, options, command) => {
    await confirmDestructiveAction(`Revoke Bot Service credential ${keyId}?`, options.yes);
    await withContext(command, async context => context.protectedOperation('admin_credential_management', token => context.client.admin.revokeApiKey(keyId, { passkeyVerificationToken: token })));
  });
  bots.command('delete <serviceId>').option('--yes').action(async (serviceId, options, command) => {
    await confirmDestructiveAction(`Delete Bot Service ${serviceId}?`, options.yes);
    await withContext(command, async context => context.protectedOperation('admin_user_deletion', token => context.client.admin.deleteBotService(serviceId, { passkeyVerificationToken: token })));
  });
}

function formatBotServiceCredential(result: {
  service: { id: string; name?: string; status: string };
  apiKey: { id: string; name: string; authorizationMode: string; capabilities: string[] };
}) {
  return {
    serviceId: result.service.id,
    serviceName: result.service.name ?? '',
    serviceStatus: result.service.status,
    keyId: result.apiKey.id,
    keyName: result.apiKey.name,
    authority: result.apiKey.authorizationMode,
    capabilities: result.apiKey.capabilities.join(', '),
  };
}

function registerCredentials(program: Command): void {
  const credentials = program.command('credentials');
  credentials.command('list').action((_options, command) => withContext(command, context => context.client.admin.listApiKeys()));
  credentials.command('create <userId> <name>').option('--secret-file <path>').action(async (userId, name, options, command) => {
    const global = globalOptions(command);
    await withSecretOutput(options.secretFile, global.json, async () => {
      const context = await createAdminCliContext(globalOptions(command));
      const result = await context.protectedOperation('admin_credential_management', token => context.client.admin.createApiKey(userId, name, { passkeyVerificationToken: token }));
      return { secret: result.apiKey, output: { created: true, secret: '[REDACTED]' } };
    }, output => writeOutput(output, outputFormat(globalOptions(command))));
  });
  credentials.command('revoke <keyId>').option('--yes').action(async (keyId, options, command) => {
    await confirmDestructiveAction(`Revoke credential ${keyId}?`, options.yes);
    await withContext(command, async context => context.protectedOperation('admin_credential_management', token => context.client.admin.revokeApiKey(keyId, { passkeyVerificationToken: token })));
  });
}

function registerRecovery(program: Command): void {
  const recovery = program.command('recovery');
  recovery.command('list').action(async (_options, command) => withContext(command, async context => context.protectedOperation('admin_account_access_recovery_approval', token => context.client.admin.listRecoveryRequests({ passkeyVerificationToken: token }))));
  recovery.command('get <id>').action(async (id, _options, command) => withContext(command, async context => {
    const requests = await context.protectedOperation('admin_account_access_recovery_approval', token => context.client.admin.listRecoveryRequests({ passkeyVerificationToken: token }));
    const request = requests.find(item => item.requestId === id);
    if (!request) throw new Error('Recovery request not found.');
    return request;
  }));
  recovery.command('approve <id>').action(async (id, _options, command) => withContext(command, async context => context.protectedOperation('admin_account_access_recovery_approval', token => context.client.admin.approveRecoveryRequest(id, { passkeyVerificationToken: token }))));
  recovery.command('reject <id>').option('--reason <reason>').action(async (id, options, command) => withContext(command, async context => context.protectedOperation('admin_account_access_recovery_approval', token => context.client.admin.rejectRecoveryRequest(id, options.reason, { passkeyVerificationToken: token }))));
}

function registerOperations(program: Command): void {
  program.command('operations').command('status').action((_options, command) => withContext(command, context => context.client.admin.getOperationsStatus()));
}

async function withContext(command: Command, operation: (context: Awaited<ReturnType<typeof createAdminCliContext>>) => Promise<unknown>): Promise<void> {
  const options = globalOptions(command);
  const context = await createAdminCliContext(options);
  const result = await operation(context);
  if (result !== undefined) writeOutput(result, outputFormat(options));
}

function outputFormat(options: AdminCliGlobalOptions): 'json' | 'table' {
  return options.json ? 'json' : 'table';
}

function normalizeNullableIdentityValue(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

function assertAccountEmailChangeAvailable(
  availability: 'available' | 'email_delivery_disabled',
): void {
  if (availability === 'email_delivery_disabled') {
    throw new Error('Account email changes require outbound email delivery on this deployment.');
  }
}

async function withSecretOutput<T>(
  secretFile: string | undefined,
  structuredOutput: boolean | undefined,
  operation: () => Promise<{ secret: string; output: T }>,
  report: (output: T) => void,
): Promise<void> {
  if (structuredOutput && !secretFile) {
    throw new Error('Structured credential output requires --secret-file so stdout remains valid JSON.');
  }
  const sink = await createOneTimeSecretSink(secretFile);
  try {
    const result = await operation();
    await sink.write(result.secret);
    report(result.output);
  } catch (error) {
    await sink.abort();
    throw error;
  }
}
