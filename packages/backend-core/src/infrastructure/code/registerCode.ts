import { DeviceAccess } from './DeviceAccess.js';
import { codeWebOrigin } from './workspace/ChatSession.js';
import { workspaceOptions } from './workspace/WorkspaceAccess.js';
import { githubActions, withGithubActions } from '../../modules/code/domain/GithubActions.js';
import { DebugError, adapters } from '@gaia-framework/action-executor-core/debug';
import { chatTasks } from './assistant/ChatTasks.js';
import { codeDelegation } from './assistant/CodeDelegation.js';
import type { ConfigService } from '@gaia-framework/config';
import {
  checkPrincipal,
  checkRecentLogin,
  CodeAuthenticationRequired,
} from '../../modules/code/domain/CodeAccess.js';
import type { AuthenticatedRequest } from '../../shared/types/authTypes.js';
import type { AuthorizationSessionService } from '../../modules/auth/application/services/sessions/AuthorizationSessionService.js';
import AuthTypes from '../../modules/auth/infrastructure/di/types.js';
import { codeObservation } from './assistant/CodeObservation.js';
import { WorkflowRunner } from '../../modules/code/application/WorkflowRunner.js';
import { WorkflowStore } from '../../modules/code/infrastructure/persistence/WorkflowStore.js';
import { CodeAutomation } from '../../modules/code/application/CodeAutomation.js';
import { approvedRoutines } from '../../modules/code/domain/Routine.js';
import { RoutineStore } from '../../modules/code/infrastructure/persistence/RoutineStore.js';
import type { UserService } from '../../modules/user/domain/services/UserService.js';
import UserTypes from '../../modules/user/infrastructure/di/types.js';
import { Repository } from '../../modules/code/infrastructure/repository/Repository.js';
import { Terminals } from '../../modules/code/infrastructure/repository/Terminal.js';
import { digest } from '../../modules/code/infrastructure/persistence/Journal.js';
import express from 'express';
import type { GaiaBackendBuilder } from '../builders/GaiaBackendBuilder.js';
import type { AuthMiddleware } from '../../core/infrastructure/api/v1/middleware/AuthMiddleware.js';
import Types from '../../core/infrastructure/di/types.js';
import { getActiveContainer } from '../runtime/runtimeContext.js';
import { Computers } from './browser/targets/Computers.js';
import { isChromeRequest } from './browser/chat/ChromeRequest.js';
import { pollDesktop } from './browser/desktop/DesktopBridge.js';
import { DesktopShares } from './browser/desktop/DesktopShares.js';
import { browserError } from './browser/BrowserHub.js';
import { CodeHost } from './CodeHost.js';
import { agentThread } from './agents/AgentThread.js';
import { CodeSpeech, isSpeechRoute } from './speech/CodeSpeech.js';
import { CodeError, field, requireCode, project, projectSummary, type Task } from '../../modules/code/domain/Session.js';

/** Explicit installation into the checkout owner (combined or distributed API). Disabled unless called. */
function decodeBranchTarget(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new CodeError(400, 'Invalid target');
  }
}

export async function registerCode(builder: GaiaBackendBuilder, configFile: string) {
  const host = await CodeHost.open(configFile, authority);
  const policy = () => CodeHost.policy(host.config());
  // The first hash binds account and operator policy. Losing a target narrows
  // access immediately. New or changed grants need explicit reverification.
  function scope(owner: string, role: string | undefined) {
    const targets = host.grants(owner).filter(target => !target.managedRepositoryId);
    return [digest(policy().deploymentId), digest(JSON.stringify([role, policy(), host.models(), host.managedPolicy(owner), host.canChat(owner)])),
      ...targets.map(target => digest(JSON.stringify(target)))];
  }
  async function authority(owner: string, session?: string): Promise<string> {
    const user = await getActiveContainer().get<UserService>(UserTypes.UserService).findByUserId(owner);
    requireCode(user?.status === 'active' && user.type === 'user', 'Code session revoked', 401);
    const p = policy();
    requireCode(!p.roles.length || p.roles.includes(user.role), 'Role cannot access Code', 403);
    if (session) {
      const service = getActiveContainer().get<AuthorizationSessionService>(AuthTypes.AuthorizationSessionService);
      const version = user.authSessionVersion ?? 0;
      const stable = session.startsWith('device:') || session.startsWith('verify:');
      const device = stable ? devices.get(session.slice(7)) : undefined;
      requireCode(!device || device.owner === owner, 'Device removed', 401);
      const active = device
        ? await service.getDeviceOrigin(owner, device.session, version)
        : await service.getCurrent(owner, session, version);
      requireCode(active, 'Authorization session ended. Pair again.', 401);
      checkPrincipal(p, user.role, active.assuranceLevel, active.clientId);
      if (device) requireCode(device.scope[0] === digest(p.deploymentId), 'Deployment changed', 401);
      if (device && session.startsWith('device:')) {
        const current = scope(owner, user.role);
        requireCode(current[1] === device.scope[1] && current.slice(2).every(target => device.scope.includes(target)),
          'Code permissions changed. Verify this device in Assistant.', 403);
      }
    }
    const targets = host.grants(owner);
    requireCode(targets.length || host.canChat(owner), 'Code unavailable', 403);
    return digest(
      // Bind to the operator's import policy. Adding or removing the user's own
      // snapshots must not revoke the connection that just performed the edit.
      JSON.stringify([owner, user.authSessionVersion ?? 0, user.role,
        targets.filter(target => !target.managedRepositoryId), host.models(), p,
        ...(host.managedPolicy(owner) ? [host.managedPolicy(owner)] : [])]),
    );
  }
  async function authorize(token: string, kind: 'pair' | 'access') {
    const binding = host.journal.credential(token, kind);
    requireCode(binding.session, 'Pair again to bind this device to an active GAIA session', 401);
    requireCode(
      binding.authority === (await authority(binding.owner, binding.session)),
      'Code access changed. Pair again.',
      401,
    );
    if (kind === 'access') host.journal.resolve(token, kind);
    return binding;
  }
  function sessionVerifier(token: string, owner: string, trustedId?: string) {
    const hash = digest(token);
    const trusted = trustedId && devices.get(trustedId);
    const granted = trusted && host.journal.activeDevice(hash).authority;
    const bindingForJob = () => {
      if (!trusted) return host.journal.activeDevice(hash);
      const device = devices.get(trusted.id);
      requireCode(trusted.revision === device.revision, 'Review authorization again', 403);
      return { ...device, authority: granted, session: 'device:' + device.id };
    };
    return async () => {
      const binding = bindingForJob();
      requireCode(binding.owner === owner && binding.session, 'Reconnect to Code', 401);
      requireCode(
        binding.authority === (await authority(owner, binding.session)),
        'Code access changed',
        401,
      );
      bindingForJob();
      checkRecentLogin(policy(), binding.authenticatedAt);
    };
  }

  async function hostedChecks(owner: string, id: string) {
    const row = host.read(owner, id);
    requireCode(row.github && row.pushed, 'No hosted publication', 409);
    const data = await host.publisher(row).ci();
    const current = host.read(owner, id);
    requireCode(current.version === row.version && current.pushed === data.sha, 'Publication changed', 409);
    return data;
  }
  const routines = new RoutineStore(host.journal.db);
  const workflows = new WorkflowRunner(new WorkflowStore(host.journal.db, id => devices.get(id)), {
    latest: (owner, id, revision) => routines.recent(owner, id, revision)[0],
    authority,
    read: (owner, id) => host.read(owner, id),
    hash: digest,
    write: (work) => host.write(work),
    catalog: (owner) => approvedRoutines(host.config(), owner, host.models(), digest),
    launch: (owner, routine, requestId) =>
      host.mutate(
        owner,
        undefined,
        'create',
        {
          targetId: routine.targetId,
          model: routine.model,
          prompt: routine.prompt,
          requestId,
        },
        true,
        routine,
      ),
  });
  const automation = new CodeAutomation(routines, {
    workflows,
    authority,
    read: (owner, id) => host.read(owner, id),
    hash: digest,
    write: (work) => host.write(work),
    catalog: (owner) => approvedRoutines(host.config(), owner, host.models(), digest),
    launch: (owner, routine, requestId, paired) =>
      host.mutate(
        owner,
        undefined,
        'create',
        {
          targetId: routine.targetId,
          model: routine.model,
          prompt: routine.prompt,
          requestId,
        },
        paired,
        routine,
      ),
  });
  const chatDelegation = host.config().chatDelegation === true;
  if (chatDelegation)
    builder.addTool(
      codeDelegation({
        enabled: () => host.config().chatDelegation === true,
        authority: (actor, conversation) => host.authorizeDraft(actor, conversation),
      }),
    );
  const registeredStatusTools = host.config().statusTools === true;
  const chatPolicy = host.chatPolicy();
  if (chatPolicy) builder.addTool(chatTasks(
    chatPolicy, call => host.chatTask(call), !registeredStatusTools, () => host.chatPolicy() === chatPolicy,
  ));
  if (registeredStatusTools)
    builder.addTool(
      codeObservation({
        enabled: () => host.config().statusTools === true,
        authority,
        read: (owner, id) => host.read(owner, id),
        ci: hostedChecks,
        routine: (owner, id, revision) => automation.observe(owner, id, revision),
      }),
    );
  const terminals = new Terminals(host.lifetimeSignal);
  const speech = new CodeSpeech(host);
  const needsRecentLogin = (path: string, body: Record<string, unknown>) =>
    ((typeof body.prompt === 'string' && isChromeRequest(body.prompt.trim())) ||
      body.allowDebug === true ||
      (path.endsWith('/browser') && (body.op === 'open' || body.op === 'release')) ||
      (path.endsWith('/approval') && body.decision === 'approve') ||
      (path.endsWith('/shell') && body.op === 'debug' && (body.action === 'start' || body.action === 'restart')) ||
      path === '/pairings' || path === '/devices/approve' ||
      (path === '/workflow' && !body.cancel) ||
      (path === '/schedules' && !body.cancel) ||
      (path.endsWith('/actions') &&
        typeof body.action === 'string' &&
        ['commit', 'push', 'draft', 'ready', 'merge', 'restore'].includes(body.action)));
  const sessionResources = new Set([
    'turns', 'actions', 'stop', 'queue', 'steer', 'answer', 'approval', 'permissions', 'rename',
    'side', 'diff', 'stream', 'restore-preview', 'tree', 'location', 'freshness', 'ci', 'file',
    'terminal', 'shell', 'browser', 'rebase', 'events',
  ]);
  const router = express.Router();
  router.get('/git-transfer/:id', host.transfers.handle);
  router.put('/git-transfer/:id', host.transfers.handle);
  router.use(express.json({ limit: '512kb' }));
  const computers = new Computers(host.lifetimeSignal);
  const disconnect = async (key: string) => {
    computers.revoke(key);
    speech.disconnect(key);
    await host.browsers.disconnect(key);
    await terminals.disconnect(key);
  };
  const devices = new DeviceAccess(host, authority, async (owner, sessions) => {
    const container = getActiveContainer();
    const user = await container.get<UserService>(UserTypes.UserService).findByUserId(owner);
    requireCode(user?.status === 'active', 'Account unavailable', 401);
    const service = container.get<AuthorizationSessionService>(AuthTypes.AuthorizationSessionService);
    const active = await Promise.all(sessions.map(session =>
      service.getDeviceOrigin(owner, session, user.authSessionVersion ?? 0)));
    return new Set(sessions.filter((_, i) => !active[i]));
  }, disconnect);
  const desktop = new DesktopShares(() => host.config().targets, host.lifetimeSignal);
  router.post('/browser-bridge', pollDesktop(desktop));
  router.use(async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const publicReply = await devices.publicRoute(req);
      if (publicReply !== undefined) {
        res.json(publicReply);
        return;
      }
      if (req.path === '/exchange' && req.method === 'POST') {
        const code = field(req.body?.code, 100);
        host.journal.checkPair(code);
        const token = await host.write(async () => {
          const binding = await authorize(code, 'pair');
          return host.journal.issue(
            binding.owner,
            'access',
            binding.authority,
            binding.session,
            policy().accessSeconds,
            binding.authenticatedAt,
            { renewalSeconds: CodeHost.renewalSeconds(host.config()) },
          );
        });
        computers.bind(code, token.token);
        res.json(token);
        return;
      }
      if (req.headers.authorization?.startsWith('Bearer gc_')) {
        const token = req.headers.authorization.slice(7);
        res.locals.codeToken = token;
        const binding = await authorize(token, 'access');
        res.locals.codeOwner = binding.owner;
        res.locals.trustedId = binding.deviceId;
        if (req.path === '/capabilities')
          res.locals.draftScope = digest(
            JSON.stringify(['code-drafts-v1', policy().deploymentId, binding.authority]),
          );
        next();
        return;
      }
      await getActiveContainer()
        .get<AuthMiddleware>(Types.AuthMiddleware)
        .authenticateHumanSession(req, res, () => {
          const principal = req as AuthenticatedRequest;
          res.locals.codeOwner = principal.userId;
          res.locals.codeSession = principal.sessionId;
          next();
        });
    } catch (e) {
      next(e);
    }
  });
  router.use(async (req, res, next) => {
    try {
      const owner: string = res.locals.codeOwner,
        token = res.locals.codeToken;
      const trustedId: string | undefined = res.locals.trustedId;
      const deviceKey: string = trustedId ?? (token ? digest(token) : '');
      const principal = req as AuthenticatedRequest;
      if (!token) checkPrincipal(policy(), principal.role, principal.sessionLevel, principal.clientId);
      const grants = host.grants(owner);
      const allowedComputers = () => grants.flatMap(g => g.interactive ? g.browser?.computers ?? [] : []);
      requireCode(owner && (grants.length || host.canChat(owner)), 'Code unavailable', 403);
      const path = req.path.replace(/%2d/gi, '-').replace(/%5f/gi, '_'),
        post = req.method === 'POST',
        body = req.body ?? {};
      requireCode(post || req.method === 'GET', 'Unsupported method', 405);
      let reply: unknown;
      const send = (value: unknown) => {
        const response = withGithubActions(value, grants, !!token);
        if (post) reply = response;
        else res.json(response);
      };
      const sensitive = post && needsRecentLogin(path, body);
      const recheck = async () => {
        const binding = token ? await authorize(token, 'access') : undefined;
        if (!token) {
          requireCode(res.locals.codeSession, 'Sign in again', 401);
          checkPrincipal(policy(), principal.role, principal.sessionLevel, principal.clientId);
          await authority(owner, res.locals.codeSession);
        }
        if (sensitive)
          checkRecentLogin(policy(), token ? binding?.authenticatedAt : principal.authenticatedAt);
      };
      const verifySession = token ? sessionVerifier(token, owner, trustedId) : undefined;
      const verifyRepositories = async () => {
        if (trustedId && verifySession) return verifySession();
        await recheck();
        if (verifySession) await verifySession();
        else checkRecentLogin(policy(), principal.authenticatedAt);
      };

      // A local agent or Git operation can finish after the device was revoked
      // or another turn replaced the checkout. Verify both before sending bytes.
      const sendCheckoutRead = async (
        { id, version }: Pick<Task, 'id' | 'version'>,
        value: unknown,
        changed = 'Task changed',
      ) => {
        await recheck();
        requireCode(host.read(owner, id).version === version, changed, 409);
        send(value);
      };

      const browserRequest = async (id: string) => {
        requireCode(post && token && verifySession, 'Pair a Code client first.', 403);
        res.setHeader('Cache-Control', 'no-store');
        const task = host.read(owner, id);
        const grant = host.authorize(task);
        requireCode(task.accessMode !== 'read' && grant.interactive && grant.browser && !task.routine, 'Browser unavailable.', 403);
        const key = deviceKey;
        try {
          const result = await host.browsers.request({
            key, grant, task, desktop, computers, repository: host.repository(task),
            verify: async () => {
              await verifySession();
              host.read(owner, id);
            },
          }, body);
          // Discovery can return desktop targets without an active browser session.
          if (body.op === 'list') {
            await recheck();
            host.read(owner, id);
          }
          send(result);
        } catch (error) {
          browserError(error);
        }
      };

      const submitMutation = async (id: string, kind: string) => {
        requireCode(['turns', 'actions', 'stop', 'queue', 'steer', 'file', 'terminal', 'rebase'].includes(kind));
        const bound = token ? undefined : await authority(owner, res.locals.codeSession);
        const revalidate = async () => {
          await recheck();
          if (!token)
            requireCode(
              bound === (await authority(owner, res.locals.codeSession)),
              'Account permissions changed',
              403,
            );
        };
        // Only the interactive HTTP composer can bind a reviewed push to a
        // turn. Voice, linked tasks and queued prompts carry no such authority.
        const verifyJob = async () => {
          // Only an accepted job may outlive its HTTP credential. Check the
          // original scope, device revision and login age at each sensitive step.
          if (trustedId && verifySession) return verifySession();
          await revalidate();
          if (verifySession) await verifySession();
          else checkRecentLogin(policy(), principal.authenticatedAt);
        };
        const verifyPublication = kind === 'turns' && body.githubHead !== undefined ? verifyJob : undefined;
        send(
          await host.mutate(owner, id, kind, body, !!token, undefined, {
            verifyPublication,
            verifyRepositories: verifyJob,
            revalidate,
            verifySession,
            deviceKey: token ? deviceKey : undefined,
            desktop,
          }),
        );
      };

      const streamSession = async (id: string, row: ReturnType<CodeHost['read']>) => {
        // Bounded, resumable change notifications. Fetch the authorized snapshot after each change.
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
        let sent = -1;
        const update = async (version: number) => {
          try {
            if (token) await authorize(token, 'access');
            else await authority(owner, res.locals.codeSession);
            if (res.writableEnded || version <= sent) return;
            sent = version;
            host.authorize(row);
            res.write('data: ' + version + '\n\n');
          } catch {
            res.end();
          }
        };
        const timer = setTimeout(() => res.end(), 30000);
        const off = () => {
          clearTimeout(timer);
          host.journal.changes.off(id, update);
        };
        res.once('close', off);
        host.journal.changes.on(id, update);
        await update(row.version);
      };

      const readSession = async (id: string, kind: string) => {
        const row = host.read(owner, id);
        if (!kind) {
          const browserActivity = token ? host.browsers.active(id, deviceKey)?.summary : undefined;
          const related = host.relatedTasks(row);
          send({ ...project(row, true), githubMonitor: host.monitor.status(row), browserActivity, relatedTasks: related.length ? related : undefined });
          return;
        }
        if (kind === 'stream') return streamSession(id, row);
        if (kind === 'events') {
          const after = Number(req.query.after ?? 0);
          requireCode(Number.isSafeInteger(after) && after >= 0);
          const events = host.journal.events(id, after);
          send({ events, cursor: events.at(-1)?.seq ?? after });
          return;
        }
        requireCode(token && host.authorize(row).interactive, 'Paired access required', 403);
        requireCode(row.state === 'review', 'Checkout busy', 409);
        const repo = host.repository(row);
        if (kind === 'location') {
          requireCode(!(repo instanceof Repository), 'Local target required', 403);
          return sendCheckoutRead(row, await repo.location());
        }
        if (kind === 'restore-preview') {
          return sendCheckoutRead(row, await repo.previewRestore(field(req.query.checkpoint, 64)));
        }

        const readTree = async () => {
          const { q = '', limit = '250', cursor } = req.query;
          if (req.query.limit === undefined && req.query.q === undefined && cursor === undefined) {
            return sendCheckoutRead(row, { files: (await repo.entries()).map((e) => e.path) });
          }
          requireCode(
            typeof limit === 'string' &&
              /^[1-9]\d{0,2}$/.test(limit) &&
              Number(limit) <= 500 &&
              typeof q === 'string' &&
              q.length <= 512 &&
              (cursor === undefined ||
                (typeof cursor === 'string' && cursor.length <= 128 && cursor.length > 0)),
            'Invalid file page',
          );
          const page = await repo.page({ session: id, limit: Number(limit), q, cursor });
          requireCode(!page.stale, 'Files changed. Start again from the first page.', 409);
          return sendCheckoutRead(row, page);
        };
        const readFile = async () => {
          const filePath = field(req.query.path, 512);
          if (req.query.merge !== undefined) {
            requireCode(
              req.query.merge === 'target' && repo instanceof Repository,
              'Managed branch comparison required',
              403,
            );
            return sendCheckoutRead(row, await repo.mergePreview(filePath));
          } else {
            const read = new AbortController();
            const cancel = () => read.abort();
            res.once('close', cancel);
            try {
              const file = await repo.file(filePath, read.signal);
              if (read.signal.aborted) return;
              await sendCheckoutRead(row, file);
            } finally {
              res.off('close', cancel);
            }
          }
        };
        if (kind === 'tree') return readTree();
        if (kind === 'file') return readFile();
        next();
      };

      const sessionRequest = async () => {
        const match = /^\/sessions\/([\w-]+)(?:\/([\w-]+))?$/.exec(path);
        requireCode(match && (!match[2] || sessionResources.has(match[2])), 'Missing route', 404);
        const [, id, kind] = match;
        const conversationRequest = async () => {
          if (post && kind === 'permissions') {
            requireCode(token, 'Paired access required', 403);
            send(host.revokePermissions(owner, id, body));
            return;
          }
          if (post && kind === 'approval') {
            send(await host.decideApproval(owner, id, body, recheck));
            return;
          }
          if (post && (kind === 'rename' || kind === 'answer')) {
            await recheck();
            send(host.updateConversation(owner, id, kind, body, token ? deviceKey : undefined));
            return;
          }
          if (!post && kind === 'ci') {
            return sendCheckoutRead(host.read(owner, id), await hostedChecks(owner, id));
          }
          if (kind === 'side') {
            host.read(owner, id);
            send(post ? await host.discuss(owner, id, body) : host.journal.discussion(id));
            return;
          }
          if (!post && kind === 'freshness') {
            const result = await host.freshness(owner, id);
            return sendCheckoutRead({ id, version: result.version }, result, 'Review changed');
          }
        };
        const reviewRequest = async () => {
          if (!post && kind === 'diff') {
            const task = host.read(owner, id);
            requireCode(task.state === 'review', 'Checkout unavailable', 409);
            const repo = host.repository(task);
            if (req.query.scope === 'range') {
              requireCode(
                token && repo instanceof Repository && host.authorize(task).interactive,
                'Managed access required',
                403,
              );
              return sendCheckoutRead(task, await repo.range(field(req.query.from, 64), field(req.query.to, 64)));
            }
            return sendCheckoutRead(task, await repo.scoped(field(req.query.scope, 30)));
          }
          if (kind === 'rebase' && (!post || body.apply !== true)) {
            const task = host.read(owner, id);
            const repo = host.repository(task);
            requireCode(
              token && host.authorize(task).interactive && repo instanceof Repository,
              'Paired managed checkout required',
              403,
            );
            return sendCheckoutRead(task, await repo.rebase(post ? body : undefined), 'Session changed');
          }
        };
        const shellRequest = async () => {
          const task = host.read(owner, id);
          const grant = host.authorize(task);
          requireCode(task.accessMode !== 'read' && token && grant.interactive && grant.shell, 'Terminal unavailable', 403);
          const repo = host.repository(task);
          if (!(repo instanceof Repository)) {
            requireCode(
              task.state === 'review' &&
                task.review &&
                (body.op !== 'open' || body.version === task.version) &&
                ['open', 'debug', 'read', 'close'].includes(field(body.op)),
              'Only isolated debugging is supported',
              403,
            );
            send(await repo.debug(deviceKey, body));
            return;
          }
          send(await terminals.request(task, deviceKey, repo, host.config().image, body));
        };

        if (kind === 'browser') return browserRequest(id);
        if (
          (post && ['permissions', 'approval', 'rename', 'answer'].includes(kind)) ||
          (!post && ['ci', 'freshness'].includes(kind)) ||
          kind === 'side'
        ) return conversationRequest();
        if ((!post && kind === 'diff') || (kind === 'rebase' && (!post || body.apply !== true))) return reviewRequest();
        if (post && kind === 'shell') return shellRequest();
        if (post) return submitMutation(id, kind);
        return readSession(id, kind);
      };

      const readSessionResource = async () => {
        const attachment = /^\/sessions\/([a-zA-Z0-9_-]+)\/attachments\/([a-f0-9-]{36})$/.exec(path);
        if (attachment) {
          const task = host.read(owner, attachment[1]);
          const read = new AbortController();
          const cancel = () => read.abort();
          res.once('close', cancel);
          try {
            const chunk = await host.media.read(task, attachment[2], req.query.offset ?? '0', read.signal);
            await recheck();
            host.read(owner, task.id);
            if (!read.signal.aborted) send(chunk);
          } finally {
            res.off('close', cancel);
          }
          return;
        }
        const agent = /^\/sessions\/([a-zA-Z0-9_-]+)\/agents\/([a-f0-9-]{36})$/.exec(path);
        if (agent) {
          const task = host.read(owner, agent[1]);
          const result = await agentThread(host.journal, task, req.query.activity, agent[2], req.query.before);
          await recheck();
          host.read(owner, task.id);
          send(result);
          return;
        }
        const history = /^\/sessions\/([a-zA-Z0-9_-]+)\/history$/.exec(path);
        if (history) {
          const task = host.read(owner, history[1]);
          send(host.journal.turns.page(task, req.query));
          return;
        }
        const detail = /^\/sessions\/([a-zA-Z0-9_-]+)\/activity\/([a-f0-9-]{36})$/.exec(path);
        if (detail) {
          send(host.journal.activityDetail(host.read(owner, detail[1]), detail[2]));
          return;
        }
        return sessionRequest();
      };

      const speechRequest = async () => {
        requireCode(token, 'Pair a Code client to use speech.', 403);
        if (path === '/voice/start') await recheck();
        send(
          await speech.handle({
            owner,
            device: deviceKey,
            path,
            req,
            res,
            recheck,
            verify: sessionVerifier(token, owner),
          }),
        );
        // Only a frame accepted by the paired device's active, rate-limited
        // call earns credit. Typed commands still count against the API limit.
        if (path === '/voice/exchange' && body.text === undefined) {
          res.locals.acceptedCodeAudioFrame = true;
        }
      };

      const githubRoutes = async () => {
        if (path === '/github/repositories') {
          return send(await host.githubRepositories(owner, post ? body : req.query, post, async () => {
            await recheck();
            await verifyRepositories();
          }));
        }
        requireCode(!token, 'Manage GitHub access in GAIA integrations.', 403);
        if (post) await verifyRepositories();
        return send(host.githubSettings(owner, post ? body : undefined));
      };

      const dispatch = async () => {
        if (isSpeechRoute(path)) return speechRequest();
        if (post) await recheck();
        if (path === '/github/repositories' || path === '/github/preferences') return githubRoutes();
        const targets = grants.map((grant) => {
          const { id, name, branch, interactive, shell, local, agentDebug } = grant;
          return {
            ...workspaceOptions(grant, grants, !!token),
            githubRepository: grant.github?.repository,
            githubAccess: grant.github?.access,
            githubAccount: grant.github?.account === true || undefined,
            autoApproveTools: token && path === '/capabilities' ? host.sessionTools(grant) : undefined,
            id,
            name,
            branch,
            shell: !!(token && interactive && shell),
            agentDebug: !!(
              token &&
              interactive &&
              shell &&
              !local &&
              agentDebug === true &&
              adapters().length
            ),
            local: !!local,
            host: local ? 'Local Agent · ' + local.label : 'Managed Docker',
            interactive: !!interactive,
          };
        });
        const availableActions = () => [
          'comment',
          'rerun',
          'commit',
          ...(token && targets.some((t) => t.interactive)
            ? ['stage', 'unstage', 'stageHunk', 'unstageHunk', 'restore', 'recover', 'snapshot']
            : []),
          ...new Set(grants.flatMap(g => g.publish ? ['push'] : githubActions(g, !!token))),
        ];
        const availableChatPolicy = () => {
          if (token || !chatPolicy || host.chatPolicy() !== chatPolicy) return undefined;
          return chatPolicy;
        };
        const sendCapabilities = async () => {
          const taskPolicy = availableChatPolicy();
          const models = host.models();
          const statusTools = !token && registeredStatusTools && host.config().statusTools === true;
          const config = statusTools
            ? getActiveContainer().get<ConfigService>(Types.ConfigService)
            : undefined;
          send({
            enabled: true,
            version: 1,
            canPair: !token,
            pairingComputers: !token && allowedComputers().length
              ? await computers.available(principal, allowedComputers()).catch(() => [])
              : undefined,
            questions: true,
            groupedQuestions: true,
            browserSessions: !!token && grants.some(g => g.interactive && !!g.browser),
            steering: true,
            toolApprovals: true,
            sessionPermissions: !!token,
            renameSessions: true,
            draftScope: res.locals.draftScope,
            chatDelegation: !token && chatDelegation && host.config().chatDelegation === true,
            chatTasks: !!taskPolicy,
            chatTaskPolicy: taskPolicy,
            statusTools,
            statusAlerts: statusTools && config?.getOptionalBoolean('watchers.enabled') !== false,
            statusWorkflows: statusTools && config?.getOptionalBoolean('workflows.enabled') !== false,
            ci: grants.some((g) => !!g.github),
            routines: automation.available(owner),
            workflows: !!token && automation.available(owner),
            vt: !!token && targets.some((t) => t.interactive && t.shell),
            customBranches: true,
            canCreate: true,
            canReview: true,
            projects: true,
            linkedChecks: !!token,
            checkBatches: !!token,
            ranges: !!token,
            rebase: !!token && grants.some((g) => !!g.interactive && !g.local),
            mergePreview: !!token && grants.some((g) => !!g.interactive && !g.local),
            extensions: token ? host.extensions(owner) : undefined,
            archive: true,
            failureRecovery: true,
            reviewScopes: true,
            repositoryOptional: true,
            managedRepositories: !!host.managedPolicy(owner) || undefined,
            webOrigin: codeWebOrigin(host.config().webOrigin),
            turnModels: true,
            worktreeStatus: true,
            sideChat: true,
            interactive: !!token && targets.some((t) => t.interactive),
            actions: availableActions(),
            targets,
            model: host.config().model,
            models,
            reasoningEfforts: await host.reasoning.capabilities(models),
            mediaInputs: await host.media.capabilities(models),
            delegationModes: host.delegationModes(),
            agentEdits: host.supportsAgentEdits(),
            sharedAgentEdits: host.supportsAgentEdits(),
            localAgentEdits: host.supportsAgentEdits(),
          });
        };
        const projects = () => {
          if (
            post &&
            ['linkChecks', 'unlinkChecks', 'saveCheckBatch', 'forgetCheckBatch'].includes(body.action)
          )
            requireCode(token, 'Pair first', 403);
          if (post && body.action === 'archive') {
            const session = host.read(owner, field(body.sessionId, 80));
            requireCode(
              session.version === body.sessionVersion && !['running', 'stopping'].includes(session.state),
              'Task changed or still active',
              409,
            );
          }
          send(
            post
              ? host.journal.organization(owner, (id) => host.read(owner, id), body)
              : host.listProjects(owner),
          );
        };
        const sessions = async () => {
          if (post) {
            res.status(202);
            send(
              await host.mutate(
                owner,
                undefined,
                'create',
                body,
                !!token,
                undefined,
                { verifySession, verifyRepositories, deviceKey: token ? deviceKey : undefined, desktop },
              ),
            );
            return;
          }
          // A paired Code credential cannot probe private Assistant conversation bindings.
          requireCode(!token || req.query.origin === undefined, 'Chat binding requires Assistant', 403);
          const origin = req.query.origin === undefined ? undefined : field(req.query.origin, 100);
          const page = host.listSessions(owner, req.query.cursor, origin);
          send({ sessions: page.sessions.map((s) => projectSummary(s, !token)), next: page.next });
        };
        const manageDevices = async () => {
          requireCode(!token, 'Manage paired sessions in Assistant', 403);
          if (path === '/devices/approve') {
            requireCode(post, 'Approval requires POST', 405);
            return send(await devices.approve(owner, body, res.locals.codeSession, principal.authenticatedAt,
              () => scope(owner, principal.role)));
          }
          if (post) await devices.remove(owner, field(body.id, 64));
          return send(await devices.list(owner));
        };
        const pairDevice = async () => {
          requireCode(!token, 'Create pairings in Assistant', 403);
          const computer = body.computerId ? computers.authorize(
            principal, field(body.computerId, 128), allowedComputers(),
          ) : undefined;
          const { token: code, expiresAt } = host.journal.issue(
            owner,
            'pair',
            await authority(owner, res.locals.codeSession),
            res.locals.codeSession,
            policy().pairingSeconds,
            principal.authenticatedAt,
          );
          if (computer) computers.offer(code, computer, expiresAt);
          send({ code, expiresAt });
        };
        const deviceRoutes = async () => {
          if (post && path === '/renew' && token) {
            send(host.journal.renew(token, policy().accessSeconds, CodeHost.renewalSeconds(host.config()) > 0));
            return;
          }
          if (post && path === '/logout' && token) {
            if (trustedId) await devices.remove(owner, trustedId);
            else {
              host.journal.revoke(token);
              await disconnect(deviceKey);
            }
            return send({});
          }
          if (post && path === '/devices/enroll') {
            requireCode(token && !trustedId, 'Use a temporary pairing first', 403);
            await devices.prune(owner);
            return send(host.journal.trusted.enroll(owner, deviceKey, body, devices.policy()));
          }
          if (path === '/devices' || path === '/devices/approve') return manageDevices();
          if (post && path === '/pairings') return pairDevice();
        };
        const automationRoutes = async () => {
          if (path === '/workflow') {
            requireCode(token, 'Pair first', 403);
            send(workflows.request(owner, deviceKey, post ? body : undefined));
            return;
          }
          if (path === '/routines') {
            res.status(post ? 202 : 200);
            send(post ? await automation.run(owner, body, !!token) : automation.list(owner));
            return;
          }
          if (post && path === '/schedules') {
            requireCode(!token, 'Manage schedules from Assistant', 403);
            send(await automation.schedule(owner, body));
          }
        };
        const workspaceRoutes = async () => {
          if (!post && path === '/capabilities') {
            return sendCapabilities();
          }
          if (!post && ['/locations', '/repositories'].includes(path)) {
            send({ targets });
            return;
          }
          const branchPath = /^\/targets\/([^/]+)\/branches$/.exec(path);
          if (!post && branchPath) {
            requireCode(token, 'Pairing required', 403);
            const target = decodeBranchTarget(branchPath[1]);
            const result = await host.branches(owner, field(target, 80));
            await recheck();
            send(result);
            return;
          }
          if (!post && path === '/repositories/status') {
            requireCode(token, 'Pairing required', 403);
            const status = await host.inspectLocal(owner, field(req.query.target, 80),
              req.query.baseBranch === undefined ? undefined : field(req.query.baseBranch, 128));
            await recheck();
            send(status);
            return;
          }
          if (path === '/projects') {
            return projects();
          }
          if (path === '/sessions') {
            return sessions();
          }
          if (post && path === '/attachments') {
            send(await host.upload(owner, body));
            return;
          }
          requireCode(false, 'Missing route', 404);
        };

        if (path === '/devices' || (post && ['/pairings', '/devices/enroll', '/devices/approve'].includes(path)) ||
          (post && token && (path === '/renew' || path === '/logout'))) return deviceRoutes();
        if (path === '/workflow' || path === '/routines' || (post && path === '/schedules')) return automationRoutes();
        if (!path.startsWith('/sessions/')) return workspaceRoutes();
        return post ? sessionRequest() : readSessionResource();
      };
      if (post && path !== '/attachments' && !path.endsWith('/shell') && !path.endsWith('/browser') && !isSpeechRoute(path))
        await host.write(dispatch);
      else await dispatch();
      if (post && reply !== undefined) res.json(reply);
    } catch (e) {
      next(e);
    }
  });
  const errors: express.ErrorRequestHandler = (error, _req, res, _next) => {
    if (res.destroyed) return;
    if (error instanceof CodeAuthenticationRequired || error instanceof DebugError)
      res.status(error.status).json({ error: error.message, reason: error.reason });
    else if (error instanceof CodeError) res.status(error.status).json({ error: error.message });
    else res.status(500).json({ error: 'Code request could not be completed.' });
  };
  router.use(errors);
  builder.addTool(host.tool).addTool(host.debuggerTool).addTool(host.browserTool)
    .addTool(host.workerDraftTool).addTool(host.workerReviewTool).registerRouter('/code', router);
  return { host, automation };
}
