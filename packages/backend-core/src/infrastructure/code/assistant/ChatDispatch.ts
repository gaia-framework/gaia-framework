import { recoverySummary } from '../../../modules/code/domain/Recovery.js';
import { field, requireCode, type Task } from '../../../modules/code/domain/Session.js';
import { savedChecks } from '../../../modules/code/domain/Routine.js';
import type { CodeHost } from '../CodeHost.js';
import { isChromeRequest } from '../browser/chat/ChromeRequest.js';
import { validateChatCall, type ChatCall } from './ChatTasks.js';

function taskOperation(name: string) {
  if (name === 'start_code_task') return 'create';
  if (name === 'stop_code_task') return 'stop';
  requireCode(name === 'continue_code_task', 'Unknown chat operation');
  return 'turns';
}

function summary(row: Task) {
  return {
    sessionId: row.id, repository: row.repository, host: row.host, branch: row.branchName ?? row.branch,
    state: row.state, version: row.version, updatedAt: row.updatedAt, access: row.accessMode ?? 'workspace',
    attempt: row.state === 'running' ? row.attempt : undefined,
    needsAttention: recoverySummary(row).attentionReason !== 'none',
    savedChecks: savedChecks(row),
  };
}

function targets(host: CodeHost, owner: string, args: ChatCall['args']) {
  const { search = '', cursor = '' } = args;
  requireCode(typeof search === 'string' && search.length <= 180);
  requireCode(typeof cursor === 'string' && /^\d{0,8}$/.test(cursor));
  const offset = Number(cursor);
  const terms = search.trim().toLowerCase().split(/\s+/u);
  const grants = host.grants(owner);
  const available = grants.map(grant => ({
    targetId: grant.id, name: grant.name, baseBranch: grant.branch,
    host: grant.local ? 'Local Agent · ' + grant.local.label : 'Managed Docker',
    githubRepository: grant.github?.repository, checksConfigured: !!grant.test,
  })).filter(entry => {
    const label = (entry.name + ' on ' + entry.host).toLowerCase();
    const fields = [entry.name, entry.host, entry.githubRepository, entry.targetId].join(' ').toLowerCase();
    return terms.join(' ') === label || terms.every(term => fields.includes(term));
  });
  const next = offset + 30;
  return {
    targets: available.slice(offset, next), next: available.length > next ? String(next) : undefined,
    retry: grants.length && !available.length ? 'No match. Search by repository or host alone, or list all approved targets.' : undefined,
    setup: grants.length ? undefined : {
      local: 'Grant the folder and register it from the Local Agent on that computer.',
      managed: host.managedPolicy(owner)
        ? 'Import a repository in GAIA Code using your GAIA GitHub connection.'
        : 'Ask the server operator to grant a managed repository.',
    },
  };
}

// Never forward model arguments as a mutation. A chat cannot mint a paired
// credential, opt into other repositories, approve tools or publish a change.
export async function dispatchChat(host: CodeHost, call: ChatCall, verify: () => Promise<void>) {
  validateChatCall(call);
  const { actor, conversation, args, name, requestId } = call;
  await verify();
  function linked(id: string) {
    const row = host.read(actor, id);
    requireCode(row.origin === conversation && !row.parentTaskId && !row.routine, 'Task unavailable in this chat', 404);
    return row;
  }
  if (name === 'list_code_targets') return targets(host, actor, args);
  if (name === 'list_code_tasks') {
    const page = host.listSessions(actor, args.cursor === '' ? undefined : args.cursor, conversation);
    return { tasks: page.sessions.map(row => summary(linked(row.id))), next: page.next };
  }
  if (name === 'get_code_task_status' || name === 'get_code_task_results') {
    const row = linked(field(args.sessionId, 64));
    if (name === 'get_code_task_status') return summary(row);
    return {
      ...summary(row),
      changedFiles: row.review?.files.length, revision: row.review?.revision,
      pullRequest: row.pullRequest,
      result: row.state === 'review' ? row.message.slice(0, 2000) : undefined,
    };
  }
  return host.write(async () => {
    await verify();
    const operation = taskOperation(name);
    const create = operation === 'create';
    const stop = operation === 'stop';
    const id = create ? undefined : field(args.sessionId, 64);
    if (id) {
      const row = linked(id);
      requireCode(stop || (!row.chatOnly && row.accessMode !== 'full' && !row.permissions?.debug &&
        !row.permissions?.autoApprove && !row.systemLease), 'Continue this session in GAIA Code.', 403);
    }
    const body: Record<string, unknown> = { requestId };
    if (stop) body.attempt = field(args.attempt, 100);
    else {
      const prompt = field(args.task, 4000).trim();
      requireCode(!isChromeRequest(prompt), 'Use GAIA Code to request browser access.', 403);
      body.prompt = prompt;
      if (create) {
        requireCode(args.access === 'workspace' || args.access === 'read', 'Select read or workspace access');
        body.origin = conversation;
        body.targetId = field(args.targetId, 512);
        body.additionalTargetIds = [];
        body.accessMode = args.access;
      } else {
        requireCode(Number.isSafeInteger(args.version) && Number(args.version) > 0);
        body.version = args.version;
      }
    }
    const result = await host.mutate(actor, id, operation, body, false, undefined, { revalidate: verify });
    return summary(linked(result.id));
  });
}
