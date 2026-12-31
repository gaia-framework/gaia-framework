import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { UserAppService } from '../../../src/modules/user/application/services/UserAppService.js';
import type { RunAppService } from '../../../src/core/application/services/runs/RunAppService.js';
import type { ConversationAppService } from '../../../src/core/application/services/conversations/ConversationAppService.js';
import type { Container } from 'inversify';
import type { ToolSpec } from '../../../src/core/infrastructure/ai/tools/base/ToolSpec.js';
import type { WorkspaceToolService } from '../../../src/core/infrastructure/ai/tools/implementations/workspace/WorkspaceToolService.js';
import type { TaskDefinitionService } from '../../../src/core/application/services/tasks/TaskDefinitionService.js';
import type { WorkspaceRunAppService } from '../../../src/shared/application/services/workspaces/WorkspaceRunAppService.js';
import { SessionJournal } from './fixtures/SessionJournal.ts';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preview } from './fixtures/preview.ts';
import { authorizeCode, codeProfile } from '../../../src/modules/code/domain/CodeProfile.ts';
import { evidence, repair, reproduce, rerun, fixturePatch } from './fixtures/calendar.ts';

const canary = randomUUID();
let vendorCalls = 0;

export async function vendorRequest(
  send: typeof fetch,
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
) {
  const body = input instanceof Request ? await input.clone().text() : String(init?.body);
  assert(!body.includes(canary), 'Personal data crossed the execution boundary');
  if (body.startsWith('{')) {
    const payload = JSON.parse(body);
    const functions = (payload.tools ?? []).map((t: { name: string }) => t.name);
    if (functions.length) assert.deepEqual(functions, [codeProfile.functionName]);
  }
  assert(++vendorCalls <= 16, 'Acceptance request budget exceeded');
  const response = await send(input, init);
  console.info('Model HTTP', response.status);
  return response;
}

type RequestJson = (path: string, body?: unknown) => Promise<Record<string, unknown>>;

async function until<T>(read: () => Promise<T | undefined>, label: string) {
  const end = Date.now() + 150_000;
  while (Date.now() < end) {
    const value = await read();
    if (value !== undefined) return value;
    await delay(250);
  }
  throw new Error('Timeout waiting for ' + label);
}

export function createPilot(owned: Set<string>, container: () => Container) {
  let conversation: string;
  let executionOwner: string;
  let workspace: string | undefined;
  let services: WorkspaceRunAppService;
  let tools: WorkspaceToolService;
  let during: (owner: string) => Promise<void>;
  const snapshots: ReturnType<typeof evidence>[] = [];
  const runners = new Set<string>();
  const tool: ToolSpec = {
    id: codeProfile.tool,
    description: 'Bounded Calendar test checkout',
    isEnabled: true,
    requiresExplicitSelection: true,
    functions: [
      {
        schema: {
          name: codeProfile.functionName,
          description:
            'Reproduce the failing test once, repair the calendar with a timezone, or rerun checks on the retained edit. For reproduce and rerun pass an empty source. For repair supply the complete calendar.js file. Use one expression exports.day = iso => new Intl.DateTimeFormat(locale, options).format(new Date(iso)); with a literal locale and an object literal containing timeZone, year, month and day string options. Output YYYY-MM-DD.',
          parameters: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['reproduce', 'repair', 'rerun'] },
              source: { type: 'string' },
            },
            required: ['action', 'source'],
            additionalProperties: false,
          },
        },
        handler: async ({ action, source }, owner, id, context) => {
          assert(
            executionOwner &&
              owner === executionOwner &&
              conversation &&
              id === conversation &&
              context?.runId &&
              context.execution?.durable,
          );
          assert.equal(action, ['reproduce', 'repair'][snapshots.length] ?? 'rerun');
          if (action === 'reproduce') {
            assert(!workspace);
            const started = await tools.startRun({}, owner, id, context);
            workspace = started.runId;
            owned.add(started.runId);
            await during(owner);
          }
          assert(workspace);
          const active = await services.inspectOwnedRun!(workspace, owner);
          assert(active.runnerId && active.parentRunId === context.runId);
          runners.add(active.runnerId);
          let command = rerun;
          if (action === 'reproduce') command = reproduce;
          if (action === 'repair') command = repair(source);
          const result = (await tools.exec(workspace, command, owner, context)) as {
            stdout: string;
            stderr?: string;
          };
          if (!result.stdout?.includes('--- end ---'))
            console.warn('Fixture command', result.stderr?.slice(-250));
          const snapshot = evidence(result.stdout);
          snapshots.push(snapshot);
          console.log('Calendar', action, snapshot.checks[0].status);
          return { output: result.stdout };
        },
      },
    ],
  };

  async function prove(
    api: RequestJson,
    workspaceService: WorkspaceRunAppService,
    live: boolean,
    port: number,
    voice?: (id: string) => Promise<void>,
  ) {
    const { default: types } = await import(
      new URL('../../../build/src/core/infrastructure/di/types.js', import.meta.url).href
    );
    services = workspaceService;
    tools = container().get<WorkspaceToolService>(types.WorkspaceToolService);
    const tasks = container().get<TaskDefinitionService>(types.TaskDefinitionService);
    const fixture = 'workspace-fixture/actions';
    const model = live ? 'openai/gpt-6-luna' : fixture;
    const users = container().get<UserAppService>(types.UserAppService);
    const runs = container().get<RunAppService>(types.RunAppService);
    const conversations = container().get<ConversationAppService>(types.ConversationAppService);
    const candidate = (await users.findByRole('owner'))?.[0];
    assert(candidate);
    const personal = candidate;
    const actor = await users.createUser({
      name: 'Isolated Calendar',
      provider: 'service',
      role: 'user',
      type: 'service',
      createdBy: personal.id,
    });
    executionOwner = actor.id;
    const chat = await api('/conversations', { title: 'Personal', instructions: canary, model: fixture });
    const grants = [codeProfile.functionName];
    const profile = authorizeCode(
      {
        enabled: true,
        entitled: true,
        durable: true,
        model,
        availableModels: [fixture, 'openai/gpt-6-luna'],
        grants: { installation: grants, account: grants, session: grants, executor: grants },
      },
      'calendar',
      1,
    );
    const store = join(process.env.GAIA_FRAMEWORK_CONFIG_DIR!, 'code.sqlite');
    const journal = new SessionJournal(store);
    try {
      const card = {
        owner: personal.id,
        chat: String(chat.id),
        requestId: randomUUID(),
        target: 'calendar',
        prompt: 'Fix the timezone test',
      };
      const first = journal.admit(card);
      assert(first.start);
      const repeated = journal.admit(card);
      assert(!repeated.start && repeated.session.id === first.session.id);
      const execution = await conversations.createConversation(
        {
          userId: actor.id,
          title: 'Calendar execution',
          model,
          fresh: true,
          delegation: { enabled: false },
          instructions:
            'Use calendar_checkout only. Follow the requested steps in order, then report test evidence succinctly.',
        },
        undefined,
        { conversationId: first.session.conversation },
      );
      assert(typeof chat.id === 'string' && typeof execution.id === 'string' && execution.id !== chat.id);
      conversation = execution.id;
      assert.equal(conversation, first.session.conversation);
      await assert.rejects(api('/conversations/' + conversation + '/messages'), /: (403|404) /);
      assert(!JSON.stringify(await api('/conversations')).includes(conversation));
      console.log('Private conversation hidden from personal list and direct reads');

      async function wait(runId: unknown, internal = false) {
        assert(typeof runId === 'string');
        return until(async () => {
          const state = internal ? await runs.getRun(runId, actor.id) : await api('/runs/' + runId);
          assert(state);
          if (state.status === 'completed') return runId;
          if (
            ['failed', 'cancelled', 'timeout', 'interrupted'].includes(String(state.status)) ||
            state.statusDetail === 'waiting_for_approval'
          )
            throw new Error(
              'Run ' +
                state.status +
                ' ' +
                state.statusDetail +
                ' ' +
                ('errorMessage' in state ? state.errorMessage : ''),
            );
        }, 'terminal Run');
      }
      async function sample() {
        for (const route of ['/conversations', '/notifications', '/voice/models']) {
          const start = performance.now();
          await api(route);
          console.info(route, Math.round(performance.now() - start), 'ms');
        }
      }
      async function chatAndReminder(label: string) {
        if (voice) {
          const phone = await api('/conversations', {
            title: 'Voice coexistence',
            model: 'openai/gpt-6-luna',
          });
          assert(typeof phone.id === 'string');
          await voice(phone.id);
        }
        const started = performance.now();
        const marker = label + canary;
        const task = await tasks.createTask(
          personal.id,
          {
            executionMode: 'message',
            conversationRoutingPolicy: 'reply_to_origin',
            deliveryChannels: ['conversation'],
            schedule: { dueAt: new Date(Date.now() + 3500) },
            payload: { kind: 'message', content: [{ type: 'text', text: marker }] },
          },
          { conversationId: String(chat.id) },
        );
        const personalRun = await api('/runs', {
          conversationId: chat.id,
          model: fixture,
          tools: [],
          providerStreamingEnabled: true,
          content: [{ type: 'text', text: '[]' }],
        });
        await wait(personalRun.runId);
        const chatMs = Math.round(performance.now() - started);
        await sample();
        await until(async () => {
          const records = await tasks.listExecutions(task.id, personal.id);
          if (!records.length || records[0].status === 'running') return;
          assert.equal(records.length, 1);
          assert.equal(records[0].status, 'completed');
          const transcript = await api('/conversations/' + chat.id + '/messages');
          assert(JSON.stringify(transcript).includes(marker));
          return true;
        }, 'personal reminder');
        console.log(label, { chatMs, reminderMs: Math.round(performance.now() - started) });
        return task.id;
      }
      // Use a separate conversation so the failure cannot become context for the repair.
      const outage = await conversations.createConversation({
        userId: actor.id,
        title: 'Offline provider check',
        model: fixture,
        fresh: true,
      });
      const unavailable = await runs.createRun({
        ...profile,
        userId: actor.id,
        conversationId: outage.id,
        model: fixture,
        providerStreamingEnabled: true,
        content: [{ type: 'text', text: 'fixture:provider-offline' }],
      });
      await assert.rejects(wait(unavailable.runId, true), /Run failed/);
      assert.equal(owned.size, 0);
      assert.equal(snapshots.length, 0);
      console.info('Provider failure left the checkout untouched');
      await chatAndReminder('before');
      let reminder = '';
      during = async (owner) => {
        assert(workspace);
        await assert.rejects(services.inspectOwnedRun!(workspace, personal.id));
        const wrongChat = await conversations.createConversation({
          userId: owner,
          model: fixture,
          title: 'Unrelated',
        });
        for (const candidate of [conversation, wrongChat.id]) {
          const competitor = await runs
            .createRun({
              userId: owner,
              conversationId: candidate,
              model: fixture,
              content: [{ type: 'text', text: '[]' }],
              tools: [],
              execution: { durable: true },
              workspaceIds: [workspace],
              providerStreamingEnabled: true,
            })
            .then(
              async (result) =>
                until(async () => {
                  const run = await runs.getRun(result.runId, owner);
                  if (run && ['completed', 'failed', 'cancelled', 'interrupted'].includes(run.status))
                    return run.status;
                }, 'competing writer'),
              () => 'rejected',
            );
          console.info(candidate === conversation ? 'Competing writer' : 'Wrong conversation', competitor);
          assert(['failed', 'rejected'].includes(competitor));
        }
        assert.equal((await services.getRun(workspace))?.status, 'running');
        assert.throws(
          () =>
            journal.admit({
              ...card,
              requestId: randomUUID(),
              followUp: { id: first.session.id, version: 1 },
            }),
          /busy/,
        );
        reminder = await chatAndReminder('during');
      };

      async function turn(prompt: string, actions: string[], online = live) {
        const steps = actions.map((action) => ({
          name: 'calendar_checkout',
          args: { action, source: action === 'repair' ? fixturePatch : '' },
        }));
        const created = await runs.createRun({
          userId: actor.id,
          conversationId: conversation,
          ...profile,
          model: online ? profile.model : fixture,
          content: [{ type: 'text', text: online ? prompt : JSON.stringify(steps) }],
          providerStreamingEnabled: true,
          workspaceIds: workspace ? [workspace] : undefined,
        });
        await wait(created.runId, true);
        assert.equal(await runs.getRun(created.runId, personal.id), null);
        assert(workspace, 'Model did not invoke checkout');
        return until(async () => {
          const retained = await services.getRun(workspace!);
          if (retained?.status === 'retained' && !retained.runnerId) return retained;
        }, 'stop compute');
      }
      const a = await turn(
        'Reproduce the failing timezone test. Then repair it with the correct time zone from the assertion. Do not call rerun.',
        ['reproduce', 'repair'],
      );
      assert.equal(snapshots.length, 2);
      assert.equal(snapshots[0].checks[0].status, 'failed');
      assert.equal(snapshots[1].checks[0].status, 'passed');
      assert.equal(snapshots[0].base, snapshots[1].base);
      const review = journal.settle(first.session, snapshots[1]);
      const followUp = {
        ...card,
        requestId: randomUUID(),
        prompt: 'Rerun checks',
        followUp: { id: review.id, version: review.version },
      };
      const resumed = journal.admit(followUp);
      assert(resumed.start);
      const b = await turn(
        'Run only rerun on the saved checkout. Verify whether the change is still present.',
        ['rerun'],
      );
      assert.equal(a.storageId, b.storageId);
      assert(a.storageId && a.parentRunId !== b.parentRunId && runners.size === 2);
      assert.equal(snapshots[1].revision, snapshots[2].revision);
      assert.equal(snapshots[2].checks[0].status, 'passed');
      const saved = journal.settle(resumed.session, snapshots[2]);
      const secondClient = new SessionJournal(store);
      try {
        const replay = secondClient.admit(followUp);
        assert(!replay.start);
        assert.deepEqual(replay.session, saved);
        assert.equal(secondClient.read(card.owner, saved.id).version, 4);
        assert.throws(() => secondClient.read(actor.id, saved.id), /Unknown/);
        assert.throws(() => secondClient.admit({ ...followUp, requestId: randomUUID() }), /Stale/);
      } finally {
        secondClient.close();
      }
      assert.equal((await tasks.listExecutions(reminder, personal.id)).length, 1);
      const completed = (await runs.listRuns(conversation, actor.id)).filter(
        (run) => run.status === 'completed',
      );
      assert.equal(completed.length, 2);
      const { default: Docker } = await import('dockerode');
      const docker = new Docker();
      await docker.getVolume(a.storageId).inspect();
      assert(
        !(await docker.listContainers({ all: true })).some((c) =>
          c.Names.some((n) => n.includes(workspace!)),
        ),
      );
      assert(!live || vendorCalls > 0);
      console.log(JSON.stringify({ model, vendorCalls, computeReplaced: true, review: snapshots[2] }));
      if (port)
        await preview({
          port,
          assets: fileURLToPath(new URL('../../../../../apps/code-frontend/dist/', import.meta.url)),
          journal,
          id: saved.id,
          owner: personal.id,
          model,
          firstCheck: snapshots[0],
          rerun: async () => {
            const total = snapshots.length;
            const next = await turn('Rerun checks', ['rerun'], false);
            assert.equal(next.storageId, b.storageId);
            assert.equal(snapshots.length, total + 1);
            assert.equal(snapshots[total].revision, snapshots[1].revision);
            return snapshots[total];
          },
        });
    } finally {
      journal.close();
    }
  }
  return { tool, prove };
}
