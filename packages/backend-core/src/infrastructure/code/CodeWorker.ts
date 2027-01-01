import { checkTimeoutMs, checkoutTransferMs, gitTransferTimeoutMs } from '@gaia-framework/action-executor-core/checkout';
import { githubCommandHelp } from '../../modules/code/infrastructure/repository/GithubOperations.js';
import { relatedActions } from './workspace/RelatedRepositories.js';
import { browserTool } from './browser/Tool.js';
import { debugTools } from './workspace/DebugTools.js';
import { chatTasks, readChatPolicy, type ChatCall } from './assistant/ChatTasks.js';
import { codeDelegation } from './assistant/CodeDelegation.js';
import { createServer, request } from 'node:https';
import { readFileSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { CodeError, requireCode } from '../../modules/code/domain/Session.js';
import type { ToolSpec } from '../../core/infrastructure/ai/tools/base/ToolSpec.js';
import type { RunSteering, RunSteeringMessage, RunSteeringRequest } from '../../core/domain/services/runs/RunSteering.js';

export type WorkspaceCall = {
  actor: string;
  conversation: string;
  runId: string;
  args: { action: string; path: string; content: string; revision: string };
};

type Execute = (call: WorkspaceCall) => Promise<unknown>;

export function repositoryTool(execute: Execute): ToolSpec {
  return {
    id: 'gaiaCodeRepository',
    description: 'Server-bound GAIA Code workspace',
    isEnabled: true,
    requiresExplicitSelection: true,
    functions: [
      {
        schema: {
          name: 'code_workspace',
          description:
            'In chat without a checkout use repository_select to suggest an approved target in path. Otherwise inspect or edit the private task checkout. list takes a path substring, read returns content and revision, write replaces or adds a text file, check runs configured tests, diff shows changes, report records final summary. ' +
            'For an explicit branch name, repository_branch takes the name in revision on a new checkout. For an explicit request, repository_commit commits locally, repository_push commits and pushes without opening a PR, repository_draft commits, pushes and opens a draft. Use the single requested endpoint and a title in content. ' +
            'For explicit multi-repository tasks with access, call repository_list, repository_start per other target, repository_status, then repository_draft for each requested draft or repository_pr for each explicitly requested non-draft PR including current (empty path and revision for current, target ID and checked revision for others). Report after handling all targets. ' +
            'github_list takes pulls or issues in content. For a requested same-repo PR use github_checkout on a fresh clean task with the number in path. Preview first then repeat with the exact head in revision to import files onto the isolated task branch. ' +
            'git_sync uses JSON content, empty path and revision, for a clean unpublished task. For the latest from GitHub or origin use {"operation":"pull","source":"github"} to preview a fast-forward directly from the configured starting branch, or "rebase" to replay task commits. Keep source:"github" on every call. This leaves the host branch untouched. Use "fetch" for inspection only. Omit source only for the approved host branch, where merge is also supported on non-GitHub targets. For comparison alone use {"operation":"fetch","checkGithub":true}. ' +
            'Preview first. Only apply a requested update with the same operation, source, apply:true and expectedBase set to the exact returned source SHA. Stop on denied, diverged or current. Preview again on source-changed. For conflicts preview again with expectedBase and accumulated choices:[{id,side:target|task}] on managed or resolutions:[{path,take:base|task}] on local. Never guess conflict decisions. Run check after applying. ' +
            githubCommandHelp + ' ' +
            'Other actions starting with github_ take empty path, content and revision. github_status reads hosted CI. github_review reads the linked PR. ' +
            'Only on a direct user request to change that PR, use github_ready to mark the draft ready for review or github_merge to merge an already ready PR. Use only the action authorized this turn. A successful request executes at turn completion. Never claim success in advance. ' +
            'In an interactive main task, use progress for brief user-facing milestones in content while you continue working. Do not include internal reasoning, source code or sensitive data. ' +
            'For ask, put one nonblocking question in content. Set path to an empty string or a JSON array of up to five suggested answers. ' +
            'For 2–5 independent clarifications needed together, use askGroup once. Set content to a JSON array, e.g. [{"text":"Which region?","options":["East","West"]},{"text":"Which format?"}]. Use at most five short choices per question. Ask dependent questions separately after their prerequisites. ' +
            'Only one question or group can be open per task. After asking, continue independent work and call pollAnswer once before dependent edits or report. Group answers arrive together in answers, including skips. If a follow-up already contains the answers, use them directly. Do not busy-wait. Never request credentials or permissions. Use empty strings for irrelevant parameters.',
          parameters: {
            type: 'object',
            properties: {
              action: {
                type: 'string',
                enum: ['repository_select', 'list', 'read', 'write', 'check', 'diff', 'workspace_command', 'github_operation', 'github_monitor', 'github_list', 'github_checkout', 'git_sync', ...relatedActions, 'github_status', 'github_review', 'github_ready', 'github_merge', 'ask', 'askGroup', 'pollAnswer', 'progress', 'report'],
              },
              path: { type: 'string' },
              content: { type: 'string' },
              revision: { type: 'string' },
            },
            required: ['action', 'path', 'content', 'revision'],
            additionalProperties: false,
          },
        },

        handler: (args, actor, conversation, context) => {
          requireCode(
            context?.execution?.durable && context.runId && conversation,
            'Code tool unavailable',
            403,
          );
          requireCode(args.action !== 'browser' && args.action !== 'debug', 'Use the selected tool.', 403);
          return execute({ args, actor, conversation, runId: context.runId });
        },
      },
    ],
  };
}

// Use a deployment-specific CA. Each process receives only its own key pair.
function channel(role: 'owner' | 'worker') {
  const dir = process.env.GAIA_CODE_WORKER_TLS_DIR;
  const port = Number(process.env.GAIA_CODE_WORKER_PORT);
  if (!dir || !isAbsolute(dir) || !Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error('Configure the private Code worker port and TLS directory');
  return {
    port,
    host: '127.0.0.1',
    ca: readFileSync(join(dir, 'ca.pem')),
    cert: readFileSync(join(dir, role + '.pem')),
    key: readFileSync(join(dir, role + '.key')),
    rejectUnauthorized: true,
    minVersion: 'TLSv1.3' as const,
  };
}

async function decode(stream: AsyncIterable<Buffer>, max: number) {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > max) throw new Error('Code message too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function codeWorkerBrowserTool() {
  return browserTool(transport('/workspace'));
}

export function codeWorkerDebugTool() {
  return debugTools(transport('/workspace'));
}

export function codeWorkerTool(): ToolSpec {
  const post = transport('/workspace');
  return repositoryTool(post);
}

export function distributedChatTools(): ToolSpec[] {
  const policy = readChatPolicy(process.env.GAIA_CODE_CHAT_TASKS);
  return policy ? [distributedDraftTool(), chatTasks(policy, transport('/chat-task'))] : [distributedDraftTool()];
}

export function distributedDraftTool(): ToolSpec {
  const verify = transport('/draft-access');
  return codeDelegation({
    enabled: () => process.env.GAIA_CODE_CHAT_DELEGATION === 'true',
    async authority(actor, conversation) {
      const result = await verify({ actor, conversation });
      requireCode(result?.allowed === true, 'Code draft unavailable', 403);
      return actor;
    },
  });
}

// Only the authenticated run worker can read guidance. It isn't a model tool.
export function codeWorkerSteering(): RunSteering {
  const post = transport('/guidance');
  return async (request) => {
    const { messages } = await post(request);
    requireCode(Array.isArray(messages), 'Missing steering response', 503);
    return messages as RunSteeringMessage[];
  };
}

type WorkerPath = '/chat-task' | '/workspace' | '/draft-access' | '/guidance';

function transport(path: WorkerPath) {
  const options = channel('worker');
  return (call: object) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const req = request(
        {
          ...options,
          method: 'POST',
          path,
          agent: false,
          signal: AbortSignal.timeout(transportTimeout(path, call)),
        },
        (response) => {
          if (response.statusCode !== 200) {
            response.resume();
            const status = response.statusCode ?? 500;
            reject(path === '/chat-task' && status >= 400 && status < 500
              ? new CodeError(status, 'Chat task declined')
              : new Error('Code owner declined the call. Check task state before retrying.'));
            return;
          }
          void decode(response, 4 * 1024 * 1024).then(resolve, reject);
        },
      );
      req.on('error', () => reject(new Error('Code owner unavailable. Check the task before retrying.')));
      req.end(JSON.stringify(call));
    });
}

const transferActions = new Set(['git_sync', 'repository_push', 'repository_draft', 'repository_pr']);

export function transportTimeout(path: WorkerPath, call: object) {
  if (path === '/chat-task') return 180_000;
  if (path !== '/workspace') return 10_000;
  const { args } = call as Partial<WorkspaceCall>;
  // The owner may need to prepare a pack, stream it, verify against the
  // approved base, and transfer it to GitHub in a single worker call.
  if (args && transferActions.has(args.action)) return 4 * gitTransferTimeoutMs + 60_000;
  if (args?.action !== 'check') return 180_000;
  // The owner may dispatch a local check or run a managed build after transferring the worktree.
  return Math.max(420_000, checkoutTransferMs + checkTimeoutMs('managed')) + 15_000;
}

function validateWorkspaceCall(call: WorkspaceCall) {
  requireCode(
    call &&
      [call.actor, call.conversation, call.runId].every(
        (v) => typeof v === 'string' && v.length > 0 && v.length <= 512,
      ) &&
      call.args &&
      [call.args.action, call.args.path, call.args.content, call.args.revision].every(
        (v) => typeof v === 'string',
      ),
    'Invalid call',
  );
}

function validateGuidance(data: RunSteeringRequest) {
  requireCode(data &&
    [data.actor, data.conversation, data.runId].every((id) => typeof id === 'string' && id.length > 0 && id.length <= 512) &&
    Number.isSafeInteger(data.after) && data.after >= 0 &&
    (data.acknowledgeOnly === undefined || typeof data.acknowledgeOnly === 'boolean'));
}

export async function serveCodeWorker(execute: Execute, draft?: (actor: string, conversation: string) => Promise<void>, steering?: RunSteering, chat?: (call: ChatCall) => Promise<unknown>) {
  const options = channel('owner');
  const server = createServer(
    { ...options, requestCert: true, requestTimeout: 15000, headersTimeout: 8000 },
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/json');
      try {
        requireCode(req.method === 'POST', 'Invalid call');
        if (req.url === '/guidance') {
          const data: RunSteeringRequest = await decode(req, 8192);
          requireCode(steering);
          validateGuidance(data);
          res.end(JSON.stringify({ messages: await steering(data) }));
          return;
        }
        if (req.url === '/chat-task') {
          requireCode(chat, 'Chat tasks unavailable', 403);
          const call: ChatCall = await decode(req, 32768);
          res.end(JSON.stringify(await chat(call)));
          return;
        }
        if (req.url === '/draft-access') {
          const data = await decode(req, 8192);
          requireCode(
            draft && [data?.actor, data?.conversation].every(
              id => typeof id === 'string' && id.length > 0 && id.length <= 512,
            ),
          );
          await draft(data.actor, data.conversation);
          res.end(JSON.stringify({ allowed: true }));
          return;
        }
        requireCode(req.url === '/workspace', 'Invalid call');
        const call: WorkspaceCall = await decode(req, 2 * 1024 * 1024);
        validateWorkspaceCall(call);
        const result = await execute(call);
        res.end(JSON.stringify(result));
      } catch (error) {
        if (req.url === '/chat-task') {
          // Only known denials are safe to report as completed observations.
          const denied = error instanceof CodeError && error.status >= 400 && error.status < 500;
          res.writeHead(denied ? error.status : 500).end('{}');
          return;
        }
        res.writeHead(403).end('{}');
      }
    },
  );
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  return server;
}
