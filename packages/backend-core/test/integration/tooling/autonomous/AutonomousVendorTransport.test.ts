import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import OpenAI from 'openai';
import { AutonomousPaidBudget } from '../../../acceptance/runs/AutonomousPaidBudget.ts';
import { AutonomousBackendProcess } from '../../../acceptance/runs/AutonomousBackendProcess.ts';
import {
  assertAutonomousTransportSucceeded, autonomousTransportFailure, observeAutonomousVendorFetch,
  type AutonomousTransportFailure
} from '../../../acceptance/runs/AutonomousVendorTransport.ts';

describe('Autonomous provider transport evidence', function() {
  this.timeout(20_000);
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-transport-offline-'));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('reproduces two hidden SDK retries using a local server and retains their causes before deletion', async () => {
    const bodies: string[] = [];
    const server = createServer(async (request, response) => {
      let body = '';

      for await (const chunk of request)
        body += String(chunk);

      bodies.push(body);

      if (bodies.length <= 2) {
        // The server has received the whole body but closes before sending headers.
        // A fetch exception therefore cannot be treated as proof of non-acceptance.
        request.socket.destroy();

        return;
      }

      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        id: 'resp_offline',
        object: 'response',
        status: 'completed',
        output: [],
        usage: { input_tokens: 7, output_tokens: 3 }
      }));
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const file = join(directory, 'budget.json');
    const diagnosticFile = join(directory, 'private-errors.json');

    await writeFile(file, JSON.stringify({
      requests: 0,
      compactions: 0,
      inputBytes: 0,
      reservedOutputTokens: 0,
      inputTokens: 0,
      outputTokens: 0
    }));
    const budget = new AutonomousPaidBudget(file, undefined, { file: diagnosticFile });
    const observations: AutonomousTransportFailure[] = [];
    const client = new OpenAI({
      apiKey: 'offline-unused',
      baseURL: `http://127.0.0.1:${port}`,
      fetch: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));

        assert.equal(url.origin, `http://127.0.0.1:${port}`, 'Offline test may only contact its own local server');
        await budget.reserve(String(init?.body), false, 32);
        const response = await observeAutonomousVendorFetch(fetch, budget, input, init ?? {}, value => observations.push(value));

        budget.capture(response.clone());

        return response;
      }
    });

    try {
      const result = await client.responses.create({ model: 'offline-fixture', input: 'offline request', max_output_tokens: 32 });

      assert.equal(result.status, 'completed');
      await budget.drain();
      assert.equal(bodies.length, 3);
      assert.equal(new Set(bodies).size, 1);
      assert.equal(observations.length, 2);
      assert(observations.every(value => value.errorName === 'TypeError' && value.transportCode === 'UND_ERR_SOCKET'));
      assert.throws(() => assertAutonomousTransportSucceeded([{ observations }]), /preserve the unknown outcome/);
      const diagnostics = JSON.parse(await readFile(diagnosticFile, 'utf8'));

      assert.equal(diagnostics.length, 2);
      assert(diagnostics.every((value: { stage: string; errors: { name: string; code?: string }[] }) =>
        value.stage === 'vendor.fetch' && value.errors[0].name === 'TypeError' && value.errors[1].code === 'UND_ERR_SOCKET'));
      const ledger = JSON.parse(await readFile(file, 'utf8'));

      assert.equal(ledger.requests, 3);
      assert.equal(ledger.accountedRequests, 1);
      assert.equal(ledger.unaccountedRequests, 2);
      assert.equal(ledger.inputTokens, 7);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('keeps credentials, endpoints and arbitrary error text out of IPC evidence', () => {
    const secret = 'private-secret-do-not-publish';
    const cause = Object.assign(new Error(`https://${secret}.example`), { code: secret });
    const error = new TypeError(`Bearer ${secret}`, { cause });
    const result = autonomousTransportFailure(error);

    assert.equal(result.errorName, 'TypeError');
    assert.equal(result.transportCode, undefined);
    assert(!JSON.stringify(result).includes(secret));
    Object.assign(cause, { cause: error });
    assert.equal(autonomousTransportFailure(error).transportCode, undefined);
  });

  it('preserves the original abort and does not initiate another fetch itself', async () => {
    const error = new DOMException('Cancelled offline', 'AbortError');
    let calls = 0;
    const stages: string[] = [];
    const budget = {
      observeFailure: async <T>(stage: string, work: () => Promise<T>) => {
        stages.push(stage);

        return work();
      }
    };
    const observations: AutonomousTransportFailure[] = [];

    await assert.rejects(observeAutonomousVendorFetch(async () => {
      calls++;

      throw error;
    }, budget,
      'http://127.0.0.1/offline', {}, value => observations.push(value)), value => value === error);
    assert.equal(calls, 1);
    assert.deepEqual(stages, ['vendor.fetch']);
    assert.equal(observations[0].errorName, 'AbortError');
    assert.doesNotThrow(() => assertAutonomousTransportSucceeded([{ observations: [{ kind: 'ready' }] }]));
  });

  for (const fail of [false, true]) {
    it(`${fail ? 'rejects' : 'confirms'} the child wire drain before allowing owner deletion`, async () => {
      const path = join(directory, 'backend-control.mjs');

      await writeFile(path, `process.send({kind:'ready'});
process.on('message', message => {
  if (message === 'drain-paid-budget') process.send({kind:${JSON.stringify(fail ? 'paid-budget-drain-failed' : 'paid-budget-drained')}});
  if (message === 'shutdown') { process.disconnect(); process.exit(0); }
});`);
      const child = new AutonomousBackendProcess([], { entrypoint: pathToFileURL(path) });
      let ownerDeleted = false;
      const finish = async () => {
        await child.drainPaidBudget();
        ownerDeleted = true;
      };

      try {
        await child.ready();

        if (fail) await assert.rejects(finish(), /failed while waiting for paid-budget-drained/);
        else await finish();

        assert.equal(ownerDeleted, !fail);
      } finally {
        await child.stop();
      }
    });
  }
});
