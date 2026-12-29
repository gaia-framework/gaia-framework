import { Command } from 'commander';
import { inject, injectable } from 'inversify';
import os from 'node:os';
import readline from 'node:readline';
import { config } from '../../config/config.js';
import TYPES from '../../di/types.js';
import { ChatService } from '../../services/ChatService.js';
import { ConversationService } from '../../services/ConversationService.js';
import { LocalAgentHeartbeatLogMode, LocalAgentLifecycleEvent, LocalAgentRuntime, startLocalAgent, startLocalAgentService } from '@gaia-framework/local-agent';
import { clearStoredLocalAgentDeviceId, getCliAuthToken, getLocalAgentDeviceIdentityKey, readStoredLocalAgentDeviceId, writeStoredLocalAgentDeviceId } from '../../services/AuthStore.js';
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import { sanitizeCliError } from '@gaia-framework/cli-core';

let cliReconnectInProgress = false;

@injectable()
export class AgentCommand {
  constructor(
    @inject(TYPES.ChatService) private readonly chatService: ChatService,
    @inject(TYPES.ConversationService) private readonly conversationService: ConversationService
  ) { }

  async register(command: Command) {
    const assistants = command.command('agent').description('Interact with local agent');

    assistants
      .command('start')
      .description('Start local agent')
      .option('--session-id <sessionId>', 'The session id')
      .option('--root-dir <rootDir>', 'Root directory for local agent actions')
      .option('--allow-root <path>', 'Allowed filesystem/shell root. Can be repeated.', collectOption, [] as string[])
      .option('--working-directory <path>', 'Initial local-agent working directory')
      .option('--unrestricted', 'Allow filesystem and shell actions to use any local path')
      .option('--deny-read', 'Deny local-agent read/list/cwd/os actions')
      .option('--deny-write', 'Deny local-agent write/delete/move actions')
      .option('--deny-shell', 'Deny local-agent shell command actions')
      .option('--deny-gui', 'Deny local-agent GUI actions')
      .option('--backend-api-url <backendApiUrl>', 'Backend API URL including version path')
      .option('--backend-ws-url <backendWsUrl>', 'Backend WebSocket URL for local agent route')
      .option('--label <label>', 'Label for an auto-created local-agent session')
      .option('--expires-in-minutes <minutes>', 'Expiration in minutes for an auto-created local-agent session')
      .option('--reset-device', 'Forget the stored connected device id and register as a new device')
      .option('--verbose-heartbeats', 'Log periodic local-agent heartbeat health summaries')
      .option('--trace-heartbeats', 'Log every local-agent heartbeat')
      .option('--prompt-session-id', 'Prompt for a session id instead of auto-creating one')
      .action(async (options) => {
        try {
          const backendApiUrl = options.backendApiUrl ?? getBackendApiUrl();
          const apiAccessKey = await getCliAuthToken();
          const deviceIdentityKey = getLocalAgentDeviceIdentityKey(apiAccessKey);
          const deviceId = resolveDeviceId(options, deviceIdentityKey);
          const startOptions = {
            backendApiUrl,
            backendWsUrl: options.backendWsUrl,
            apiAccessKey,
            rootDir: options.rootDir,
            allowedRoots: resolveAllowedRoots(options),
            workingDirectory: options.workingDirectory,
            permissions: resolvePermissions(options),
            deviceId,
            onDeviceRegistered: async (registeredDeviceId: string) => writeStoredLocalAgentDeviceId(registeredDeviceId, deviceIdentityKey),
            onLifecycleEvent: logCliLifecycleEvent,
            heartbeatLogMode: resolveHeartbeatLogMode(options),
          };

          if (options.sessionId || options.promptSessionId) {
            const sessionId = await resolveSessionId(options, backendApiUrl, apiAccessKey);
            console.log('Verifying session ID and connecting local agent...');
            await startLocalAgent({
              ...startOptions,
              sessionId,
              exitOnClose: true,
            });
            return;
          }

          console.log('Starting local agent service...');
          await startLocalAgentService({
            ...startOptions,
            createSession: async () => {
              const session = await createLocalAgentSession(backendApiUrl, apiAccessKey, {
                label: options.label || `GAIA CLI local agent on ${os.hostname()}`,
                expiresInMinutes: parseExpiresInMinutes(options.expiresInMinutes),
              });
              console.log(`Created local agent session: ${session.sessionId}`);
              return { sessionId: session.sessionId };
            },
            reconnect: { enabled: true },
          });
        } catch (error) {
          process.stderr.write(`${sanitizeCliError(error)}\n`);
          process.exitCode = 1;
        }
      });

    assistants
      .command('sessions')
      .description('List local agent sessions for the authenticated user')
      .option('--backend-api-url <backendApiUrl>', 'Backend API URL including version path')
      .action(async (options) => {
        try {
          const sessions = await listLocalAgentSessions(
            options.backendApiUrl ?? getBackendApiUrl(),
            await getCliAuthToken(),
          );

          if (sessions.length === 0) {
            console.log('No local agent sessions found.');
            return;
          }

          printSessionList(sessions);
        } catch (error) {
          process.stderr.write(`${sanitizeCliError(error)}\n`);
          process.exitCode = 1;
        }
      });

    assistants
      .command('status')
      .description('Show local agent session status')
      .argument('<sessionId>', 'The local agent session id')
      .option('--backend-api-url <backendApiUrl>', 'Backend API URL including version path')
      .action(async (sessionId, options) => {
        try {
          const session = await getLocalAgentSession(
            options.backendApiUrl ?? getBackendApiUrl(),
            await getCliAuthToken(),
            sessionId,
          );
          printSession(session);
        } catch (error) {
          process.stderr.write(`${sanitizeCliError(error)}\n`);
          process.exitCode = 1;
        }
      });

    assistants
      .command('chat')
      .description('Start REPL chat and connect agent using /session <id>')
      .option('--model <model>', 'Model to use', 'openai/gpt-6.2-sol')
      .option('--root-dir <rootDir>', 'Root directory for local agent actions')
      .option('--allow-root <path>', 'Allowed filesystem/shell root. Can be repeated.', collectOption, [] as string[])
      .option('--working-directory <path>', 'Initial local-agent working directory')
      .option('--unrestricted', 'Allow filesystem and shell actions to use any local path')
      .option('--deny-read', 'Deny local-agent read/list/cwd/os actions')
      .option('--deny-write', 'Deny local-agent write/delete/move actions')
      .option('--deny-shell', 'Deny local-agent shell command actions')
      .option('--deny-gui', 'Deny local-agent GUI actions')
      .option('--reset-device', 'Forget the stored connected device id and register as a new device')
      .option('--verbose-heartbeats', 'Log periodic local-agent heartbeat health summaries')
      .option('--trace-heartbeats', 'Log every local-agent heartbeat')
      .action(async (options) => {
        const model = options.model;
        const conversation = await this.conversationService.createConversation('Agent Chat', model);
        const conversationId = conversation.id;

        console.log(`Chat started. Conversation ID: ${conversationId}`);
        console.log('Ask your AI to start a session. Then type: /session YOUR_SESSION_ID');
        console.log('Type "exit" to quit.\n');

        let runtime: LocalAgentRuntime | null = null;

        const rl = readline.createInterface({
          input: process.stdin,
          output: process.stdout,
          prompt: '> ',
        });

        process.on('SIGINT', () => {
          console.log('\nCtrl+C detected. Cleaning up...');
          runtime?.stop();
          rl.close();
          process.exit(0);
        });

        rl.prompt();

        rl.on('line', async (line: string) => {
          const input = line.trim();

          if (input.toLowerCase() === 'exit') {
            console.log('Exiting...');
            runtime?.stop();
            rl.close();
            return;
          }

          if (input.startsWith('/session ')) {
            const sessionId = input.split(' ')[1];
            if (!sessionId) {
              console.error('Invalid session ID format. Usage: /session SESSION_ID');
              rl.prompt();
              return;
            }

            try {
              const apiAccessKey = await getCliAuthToken();
              const deviceIdentityKey = getLocalAgentDeviceIdentityKey(apiAccessKey);
              console.log(`Verifying session ID: ${sessionId}`);
              runtime = await startLocalAgent({
                sessionId,
                backendApiUrl: getBackendApiUrl(),
                apiAccessKey,
                rootDir: options.rootDir,
                allowedRoots: resolveAllowedRoots(options),
                workingDirectory: options.workingDirectory,
                permissions: resolvePermissions(options),
                deviceId: resolveDeviceId(options, deviceIdentityKey),
                onDeviceRegistered: async (deviceId) => writeStoredLocalAgentDeviceId(deviceId, deviceIdentityKey),
                onLifecycleEvent: logCliLifecycleEvent,
                heartbeatLogMode: resolveHeartbeatLogMode(options),
              });
              console.log('Local agent connected.\n');
            } catch (error) {
              process.stderr.write(`Failed to start local agent: ${sanitizeCliError(error)}\n`);
            }

            rl.prompt();
            return;
          }

          try {
            const cliMessage = {
              message: input,
              options: {
                model,
                conversationId
              }
            };

            const response = await this.chatService.sendMessage(cliMessage);
            console.log(`\nGAIA:\n${response}\n`);
          } catch (error: unknown) {
            process.stderr.write(`Chat error: ${sanitizeCliError(error)}\n`);
          }

          rl.prompt();
        });
      });
  }
}

function logCliLifecycleEvent(event: LocalAgentLifecycleEvent): void {
  if (event.state === "reconnecting") {
    cliReconnectInProgress = true;
    console.warn("Local Agent reconnecting...");
    return;
  }

  if (event.state === "retry_waiting") {
    cliReconnectInProgress = true;
    console.warn(event.message);
    return;
  }

  if ((event.state === "connected" || event.state === "registered") && cliReconnectInProgress) {
    cliReconnectInProgress = false;
    console.log("Local Agent reconnected.");
    return;
  }

  if (event.severity !== "warn" && event.severity !== "error") {
    return;
  }

  const label = mapLifecycleReasonForCli(event.reason);
  const writer = event.severity === "error" ? console.error : console.warn;
  writer(`Local Agent ${label}: ${event.message}`);
}

function mapLifecycleReasonForCli(reason: string): string {
  switch (reason) {
    case "backend_unreachable":
      return "backend unreachable";
    case "session_verification_failed":
      return "session verification failed";
    case "session_expired":
      return "session expired";
    case "auth_failed":
      return "authentication failed";
    case "device_revoked":
      return "device revoked";
    case "websocket_closed":
      return "websocket closed";
    case "websocket_error":
      return "websocket error";
    case "transport_closed":
      return "transport closed";
    case "permission_denied":
      return "permission denied";
    case "normal":
      return "reconnecting";
    default:
      return "warning";
  }
}

function resolveDeviceId(options: any, deviceIdentityKey: string): string | undefined {
  if (options.resetDevice) {
    clearStoredLocalAgentDeviceId(deviceIdentityKey);
    return undefined;
  }

  return readStoredLocalAgentDeviceId(deviceIdentityKey);
}

function resolveHeartbeatLogMode(options: any): LocalAgentHeartbeatLogMode {
  if (options.traceHeartbeats) return "trace";
  if (options.verboseHeartbeats) return "verbose";
  return "normal";
}

interface LocalAgentSessionRecord {
  sessionId: string;
  status: string;
  label?: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  metadata?: {
    workingDirectory?: string;
    deviceName?: string;
    platform?: string;
  };
}

async function resolveSessionId(options: any, backendApiUrl: string, apiAccessKey: string): Promise<string> {
  if (options.sessionId) return options.sessionId;
  if (options.promptSessionId) return promptForSessionId();

  const session = await createLocalAgentSession(backendApiUrl, apiAccessKey, {
    label: options.label || `GAIA CLI local agent on ${os.hostname()}`,
    expiresInMinutes: parseExpiresInMinutes(options.expiresInMinutes),
  });
  console.log(`Created local agent session: ${session.sessionId}`);
  return session.sessionId;
}

async function getSessionId(passedId?: string): Promise<string> {
  if (passedId) return passedId;

  return promptForSessionId();
}

async function promptForSessionId(): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    rl.question('Enter the session ID provided by GAIA: ', (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

async function createLocalAgentSession(
  backendApiUrl: string,
  apiAccessKey: string,
  options: { label?: string; expiresInMinutes?: number },
): Promise<LocalAgentSessionRecord> {
  return createLocalAgentSdk(backendApiUrl, apiAccessKey).connectedDevices.createLocalAgentSession(options);
}

async function listLocalAgentSessions(backendApiUrl: string, apiAccessKey: string): Promise<LocalAgentSessionRecord[]> {
  return createLocalAgentSdk(backendApiUrl, apiAccessKey).connectedDevices.listLocalAgentSessions();
}

async function getLocalAgentSession(backendApiUrl: string, apiAccessKey: string, sessionId: string): Promise<LocalAgentSessionRecord> {
  return createLocalAgentSdk(backendApiUrl, apiAccessKey).connectedDevices.getLocalAgentSession(sessionId);
}

function createLocalAgentSdk(backendApiUrl: string, apiAccessKey: string): GaiaFrameworkClient {
  return new GaiaFrameworkClient({
    endpoint: backendApiUrl,
    auth: { credential: { getAccessToken: () => Promise.resolve(apiAccessKey) } },
  });
}

function parseExpiresInMinutes(value?: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error('--expires-in-minutes must be a positive integer');
  }

  return parsed;
}

function printSessionList(sessions: LocalAgentSessionRecord[]): void {
  console.table(sessions.map(session => ({
    sessionId: session.sessionId,
    label: session.label ?? '',
    status: session.status,
    device: session.metadata?.deviceName ?? '',
    workingDirectory: session.metadata?.workingDirectory ?? '',
    updatedAt: session.updatedAt,
    expiresAt: session.expiresAt,
  })));
}

function printSession(session: LocalAgentSessionRecord): void {
  console.log(JSON.stringify(session, null, 2));
}

function getBackendApiUrl(): string {
  let end = config.apiBaseUrl.length;
  while (end > 0 && config.apiBaseUrl[end - 1] === '/') end -= 1;
  return config.apiBaseUrl.slice(0, end);
}

function collectOption(value: string, previous: string[]): string[] {
  previous.push(value);
  return previous;
}

function resolveAllowedRoots(options: any): string[] | undefined {
  if (options.unrestricted) {
    return ["*"];
  }

  if (options.allowRoot?.length) {
    return options.allowRoot;
  }

  return [options.rootDir ?? process.cwd()];
}

function resolvePermissions(options: any) {
  return {
    read: options.denyRead !== true,
    write: options.denyWrite !== true,
    shell: options.denyShell !== true,
    gui: options.denyGui !== true,
  };
}
