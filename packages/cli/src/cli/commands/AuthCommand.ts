import { Command } from "commander";
import { injectable } from "inversify";
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import { createInterface } from 'node:readline/promises';
import { getAuthStatus, getCliAuthToken, loginWithApiKey, loginWithBrowser, logout } from "../../services/AuthStore.js";

@injectable()
export class AuthCommand {
  async register(command: Command) {
    this.registerLogin(command);
    this.registerLogout(command);

    const auth = command.command("auth").description("Manage GAIA CLI authentication");
    this.registerLogin(auth);
    this.registerLogout(auth);
    auth
      .command("status")
      .description("Show GAIA CLI authentication status")
      .action(async (_options, action) => {
        const status = await getAuthStatus(action.optsWithGlobals().profile);
        console.log(status.description);
        if (!status.authenticated) return;

        try {
          const statusClient = new GaiaFrameworkClient({
            endpoint: status.apiUrl,
            auth: {
              credential: { getAccessToken: () => getCliAuthToken(status.profile) },
            },
          });
          const user = await statusClient.users.getMe();
          console.log(`Signed in as: ${normalizeIdentityValue(user?.name, 'Name not set')}`);
          console.log(`Email: ${normalizeIdentityValue(user?.email, 'Email unavailable')}`);
        } catch {
          console.log('Account identity could not be verified because GAIA is unavailable. Local credentials were retained.');
        }
      });
    const sessions = auth.command('sessions').description('Manage signed-in GAIA sessions');
    sessions.command('list').action(async (_options, action) => {
      const client = await this.createProfileClient(action.optsWithGlobals().profile);
      console.table((await client.auth.listSessions()).sessions);
    });
    sessions.command('revoke <id>').action(async (id, _options, action) => {
      const client = await this.createProfileClient(action.optsWithGlobals().profile);
      await client.auth.revokeSession(id);
      console.log('Session revoked.');
    });
    sessions.command('revoke-others').action(async (_options, action) => {
      const client = await this.createProfileClient(action.optsWithGlobals().profile);
      const result = await client.auth.revokeOtherSessions();
      console.log(`${result.revoked} other session(s) revoked.`);
    });
    sessions.command('revoke-all').action(async (_options, action) => {
      const client = await this.createProfileClient(action.optsWithGlobals().profile);
      const result = await client.auth.revokeAllSessions();
      console.log(`${result.revoked} session(s) revoked.`);
    });
    const accountEmail = auth.command('account-email').description('Manage the canonical GAIA account email');
    accountEmail.command('change [email]').action(async (email, _options, action) => {
      const profile = action.optsWithGlobals().profile;
      let client = await this.createProfileClient(profile);
      const status = await client.users.getAccountEmailChangeStatus();
      assertEmailChangeAvailable(status.availability);
      const newEmail = await selectEligibleEmail(status.eligibleEmails, email);
      try {
        console.log(formatPendingEmail(await client.users.requestAccountEmailChange({ newEmail })));
      } catch (error) {
        if (!hasErrorCode(error, 'assurance_required')) throw error;
        console.log('A recent sign-in is required. Opening the GAIA login portal...');
        await loginWithBrowser(profile, false);
        client = await this.createProfileClient(profile);
        console.log(formatPendingEmail(await client.users.requestAccountEmailChange({ newEmail })));
      }
    });
    accountEmail.command('status').action(async (_options, action) => {
      const client = await this.createProfileClient(action.optsWithGlobals().profile);
      console.log(formatPendingEmail(await client.users.getAccountEmailChangeStatus()));
    });
    accountEmail.command('resend').action(async (_options, action) => {
      const client = await this.createProfileClient(action.optsWithGlobals().profile);
      const status = await client.users.getAccountEmailChangeStatus();
      assertEmailChangeAvailable(status.availability);
      console.log(formatPendingEmail(await client.users.resendAccountEmailChange()));
    });
    accountEmail.command('cancel').action(async (_options, action) => {
      const client = await this.createProfileClient(action.optsWithGlobals().profile);
      await client.users.cancelAccountEmailChange();
      console.log('Pending account email change cancelled.');
    });
  }

  private registerLogin(command: Command): void {
    command
      .command("login")
      .description("Authenticate the GAIA CLI")
      .option("--api-key <key>", "Store an API key for CLI authentication")
      .option("--no-browser", "Print the authorization URL instead of opening it")
      .action(async (options, action) => {
        const profile = action.optsWithGlobals().profile;
        if (options.apiKey) {
          await loginWithApiKey(options.apiKey, profile);
          console.log("GAIA CLI API key saved.");
          return;
        }

        if (options.browser !== false) console.log("Opening browser for GAIA login...");
        await loginWithBrowser(profile, options.browser === false);
        console.log("GAIA CLI login complete.");
      });

  }

  private registerLogout(command: Command): void {
    command
      .command("logout")
      .description("Clear GAIA CLI credentials")
      .action(async (_options, action) => {
        await logout(action.optsWithGlobals().profile);
        console.log("GAIA CLI credentials cleared.");
      });

  }

  private async createProfileClient(profileName?: string): Promise<GaiaFrameworkClient> {
    const status = await getAuthStatus(profileName);
    return new GaiaFrameworkClient({
      endpoint: status.apiUrl,
      auth: {
        credential: { getAccessToken: () => getCliAuthToken(status.profile) },
      },
    });
  }
}

function normalizeIdentityValue(value: string | null | undefined, fallback: string): string {
  const normalized = value?.trim();
  return normalized || fallback;
}

async function selectEligibleEmail(
  candidates: ReadonlyArray<{ email: string; providers: readonly string[] }>,
  requested?: string,
): Promise<string> {
  if (candidates.length === 0) throw new Error('Link and verify another email-based sign-in method before changing the account email.');
  if (requested) {
    const match = candidates.find(candidate => candidate.email.toLowerCase() === requested.trim().toLowerCase());
    if (!match) throw new Error(`Choose a verified linked email: ${candidates.map(candidate => candidate.email).join(', ')}`);
    return match.email;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(`Provide one of these verified linked emails: ${candidates.map(candidate => candidate.email).join(', ')}`);
  }
  candidates.forEach((candidate, index) => console.log(`${index + 1}. ${candidate.email} (${candidate.providers.join(', ')})`));
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const choice = Number((await prompt.question('Select account email: ')).trim());
    if (!Number.isInteger(choice) || choice < 1 || choice > candidates.length) throw new Error('Choose a valid linked-email number.');
    return candidates[choice - 1].email;
  } finally {
    prompt.close();
  }
}

function formatPendingEmail(status: { availability: 'available' | 'email_delivery_disabled'; status: 'none' | 'pending'; email?: string; expiresAt?: string; eligibleEmails?: ReadonlyArray<{ email: string }> }): string {
  const availability = status.availability === 'available'
    ? 'Account email changes are available.'
    : 'Account email changes require outbound email delivery on this deployment.';
  if (status.status === 'none') {
    const eligible = status.eligibleEmails?.map(candidate => candidate.email).join(', ');
    const pending = eligible ? `No account email change is pending. Eligible linked emails: ${eligible}.` : 'No account email change is pending. No alternative verified linked email is available.';
    return `${availability} ${pending}`;
  }
  return `${availability} Waiting for confirmation from ${status.email ?? 'the new address'}${status.expiresAt ? ` (expires ${status.expiresAt})` : ''}.`;
}

function assertEmailChangeAvailable(availability: 'available' | 'email_delivery_disabled'): void {
  if (availability === 'email_delivery_disabled') {
    throw new Error('Account email changes require outbound email delivery on this deployment.');
  }
}

function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}
