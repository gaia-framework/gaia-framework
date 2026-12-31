import readline from "node:readline";
import os from "node:os";
import {
  configureCode,
  createLocalAgentSession,
  LocalAgentHeartbeatLogMode,
  LocalAgentLifecycleEvent,
  startLocalAgent,
  startLocalAgentService,
} from "@gaia-framework/local-agent";
import { isFolderCommand, runFolderCommand } from "./code/FolderCommand.js";

function readArg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

function hasArg(name: string): boolean {
  return process.argv.includes(name);
}

function readRepeatedArg(name: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < process.argv.length; index++) {
    if (process.argv[index] === name && process.argv[index + 1]) {
      values.push(process.argv[index + 1]);
    }
  }
  return values;
}

function resolveHeartbeatLogMode(): LocalAgentHeartbeatLogMode {
  if (hasArg("--trace-heartbeats") || process.env.LOCAL_AGENT_TRACE_HEARTBEATS === "true") {
    return "trace";
  }

  if (hasArg("--verbose-heartbeats") || process.env.LOCAL_AGENT_VERBOSE_HEARTBEATS === "true") {
    return "verbose";
  }

  return "normal";
}

function shouldPrintLifecycleEvents(): boolean {
  return hasArg("--lifecycle-events") || process.env.LOCAL_AGENT_LIFECYCLE_EVENTS === "true";
}

function writeLifecycleEvent(event: LocalAgentLifecycleEvent): void {
  console.log(`LOCAL_AGENT_LIFECYCLE ${JSON.stringify(event)}`);
}

async function promptForSessionId(): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    rl.question("Enter the session ID provided by GAIA: ", (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

function codeConfiguration() {
  const codeConfig = readArg("--code-config");
  if (hasArg("--require-code-only") && (!codeConfig || codeConfig.startsWith("--"))) {
    throw new Error("Code-only mode requires a private Code configuration");
  }
  if (hasArg("--code-config") && !codeConfig) throw new Error("Missing Code configuration");
  return codeConfig;
}

async function changeGrant(codeConfig: string | undefined) {
  const handle = readArg("--code-grant") ?? readArg("--code-revoke");
  if (!codeConfig || !handle || hasArg("--code-grant") === hasArg("--code-revoke"))
    throw new Error("Specify a private configuration and one grant or revocation.");
  const revision = await configureCode(
    codeConfig,
    handle,
    hasArg("--code-revoke")
      ? undefined
      : {
          repository: readArg("--repository") ?? "",
          worktrees: readArg("--worktrees") ?? "",
          branch: readArg("--branch") ?? "",
          debug: hasArg("--allow-debug"),
          check: readArg("--check"),
          githubRepository: readArg("--github-repository"),
          image: readArg("--image"),
        },
  );
  console.log(revision ? "Grant revision " + revision : "Grant revoked");
}

function allowedPaths(rootDir: string) {
  if (hasArg("--unrestricted") || process.env.LOCAL_AGENT_UNRESTRICTED === "true") return ["*"];
  const cliAllowedRoots = readRepeatedArg("--allow-root");
  const envAllowedRoots = process.env.LOCAL_AGENT_ALLOWED_ROOTS?.split(";")
    .map((root) => root.trim())
    .filter(Boolean);
  return cliAllowedRoots.length > 0 ? cliAllowedRoots : (envAllowedRoots ?? [rootDir]);
}

function canReconnect(codeConfig: string | undefined) {
  if (hasArg("--no-reconnect")) return false;
  if (hasArg("--reconnect")) return true;
  return process.env.LOCAL_AGENT_RECONNECT === undefined ? !!codeConfig : process.env.LOCAL_AGENT_RECONNECT === "true";
}

function codeConnectionOptions(codeConfig: string | undefined) {
  const codeOnly = !!codeConfig && hasArg("--require-code-only");
  const allowCodeBranches = hasArg("--allow-code-branches");
  if (allowCodeBranches && !codeOnly) throw new Error("Branch selection requires Code-only mode.");
  const allowCodeSystemAccess = hasArg("--allow-code-system-access");
  if (allowCodeSystemAccess && (!codeOnly || hasArg("--deny-shell") || process.env.LOCAL_AGENT_DENY_SHELL === "true")) {
    throw new Error("Full access requires a Code-only session with commands enabled.");
  }
  const registerCodeFolders = hasArg("--register-code-folders");
  if (registerCodeFolders && !codeOnly) throw new Error("Folder registration requires Code-only mode.");
  return { allowCodeBranches, allowCodeSystemAccess, registerCodeFolders };
}

function connectionPermissions(codeConfig: string | undefined) {
  return {
    read: !hasArg("--deny-read") && process.env.LOCAL_AGENT_DENY_READ !== "true",
    write: !hasArg("--deny-write") && process.env.LOCAL_AGENT_DENY_WRITE !== "true",
    shell: !hasArg("--deny-shell") && process.env.LOCAL_AGENT_DENY_SHELL !== "true",
    gui: !codeConfig && !hasArg("--deny-gui") && process.env.LOCAL_AGENT_DENY_GUI !== "true",
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (isFolderCommand(args)) {
    await runFolderCommand(args);
    return;
  }
  if (hasArg("--capabilities-json")) {
    console.log(JSON.stringify({ version: 1, signedCodeWorkspace: true, requireCodeOnly: true, registerCodeFolders: true, registerCodeRepository: true, allowCodeBranches: true, allowCodeSystemAccess: true }));
    return;
  }
  const codeConfig = codeConfiguration();
  const { allowCodeBranches, allowCodeSystemAccess, registerCodeFolders } = codeConnectionOptions(codeConfig);
  if (hasArg("--code-grant") || hasArg("--code-revoke")) {
    await changeGrant(codeConfig);
    return;
  }
  const autoSession = hasArg("--auto-session") || process.env.LOCAL_AGENT_AUTO_SESSION === "true";
  const reconnectEnabled = !allowCodeBranches && !allowCodeSystemAccess && canReconnect(codeConfig);
  const sessionId =
    readArg("--session-id") ??
    process.env.LOCAL_AGENT_SESSION_ID ??
    (autoSession ? undefined : await promptForSessionId());
  const backendApiUrl =
    readArg("--backend-api-url") ?? process.env.BACKEND_API_URL ?? "http://localhost:3001/api/v1";
  const backendWsUrl = readArg("--backend-ws-url") ?? process.env.BACKEND_WS_URL;
  const rootDir = readArg("--root-dir") ?? process.env.LOCAL_AGENT_ROOT_DIR ?? process.cwd();
  const allowedRoots = allowedPaths(rootDir);
  const workingDirectory = readArg("--working-directory") ?? process.env.LOCAL_AGENT_WORKING_DIRECTORY;
  const apiAccessKey =
    readArg("--api-key") ?? process.env.LOCAL_AGENT_API_ACCESS_TOKEN ?? process.env.API_KEY;
  const deviceKey = readArg("--device-key") ?? process.env.LOCAL_AGENT_DEVICE_KEY;
  const deviceId = readArg("--device-id") ?? process.env.LOCAL_AGENT_DEVICE_ID;
  const deviceKind = readArg("--device-kind") ?? process.env.LOCAL_AGENT_DEVICE_KIND;
  const sharedOptions = {
    codeConfig,
    registerCodeFolders,
    allowCodeBranches,
    allowCodeSystemAccess,
    backendApiUrl,
    backendWsUrl,
    rootDir,
    allowedRoots,
    workingDirectory,
    permissions: connectionPermissions(codeConfig),
    apiAccessKey,
    deviceKey,
    deviceId,
    deviceKind,
    onLifecycleEvent: shouldPrintLifecycleEvents() ? writeLifecycleEvent : undefined,
    heartbeatLogMode: resolveHeartbeatLogMode(),
  };

  if (autoSession) {
    if (!apiAccessKey && !deviceKey) {
      throw new Error(
        "LOCAL_AGENT_API_ACCESS_TOKEN, LOCAL_AGENT_DEVICE_KEY, or API_KEY is required when using --auto-session",
      );
    }

    await startLocalAgentService({
      ...sharedOptions,
      createSession: async () => {
        const session = await createLocalAgentSession({
          backendApiUrl,
          apiAccessKey,
          deviceKey,
          label: `GAIA local agent on ${os.hostname()}`,
        });
        return { sessionId: session.sessionId };
      },
      reconnect: { enabled: reconnectEnabled },
    });
    return;
  }

  if (!sessionId) {
    throw new Error("A session id is required unless --auto-session is used.");
  }

  if (reconnectEnabled) {
    await startLocalAgentService({ ...sharedOptions, sessionId, reconnect: { enabled: true } });
    return;
  }
  await startLocalAgent({
    ...sharedOptions,
    sessionId,
    exitOnClose: true,
  });
}

main().catch((error) => {
  console.error("Failed to start local agent:", error);
  process.exit(1);
});
