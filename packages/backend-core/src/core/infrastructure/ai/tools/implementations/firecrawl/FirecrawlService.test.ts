import { expect } from "chai";
import { rejects } from "node:assert/strict";
import { createServer } from 'node:http';
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { FirecrawlService } from "./FirecrawlService.js";

const api = "https://api.firecrawl.dev/v2";
const job = "abf7b3f3-9cd6-45d1-9347-5eddf05b9e18";
const statusUrl = `${api}/crawl/${job}`;
const secret = "fixture-firecrawl-secret";
const page = (name: string) => ({ markdown: `# ${name}`, metadata: {
  title: name, sourceURL: `https://example.com/${name}`, statusCode: 200,
} });
const started = () => Response.json({ success: true, id: job, url: statusUrl });
const status = (state: string, data: unknown[] = [], next?: string) => Response.json({
  success: true, status: state, total: data.length, completed: data.length,
  creditsUsed: data.length, expiresAt: "2026-10-21T12:00:00.000Z", data, ...(next ? { next } : {}),
});

function safeError(error: unknown): boolean {
  expect(error).to.be.instanceOf(Error);
  expect((error as Error).message).not.to.include(secret);
  expect((error as Error).message).not.to.include("private-provider-detail");

  return true;
}

describe("FirecrawlService v2", () => {
  const sandbox = sinon.createSandbox();
  const create = () => {
    const config = sandbox.createStubInstance(ConfigService);

    config.getString.withArgs("integrations.firecrawl.apiKey").returns(secret);
    config.getOptionalString.withArgs("integrations.firecrawl.apiKey").returns(secret);

    const fetch = sandbox.stub(globalThis, "fetch").callsFake(async (_input, init) => {
      if (init?.method === "DELETE") return Response.json({ success: true });

      throw new Error("Unexpected mock dispatch");
    });

    return { config, service: new FirecrawlService(config), fetch };
  };

  afterEach(() => sandbox.restore());

  it("scrapes v2 markdown using the existing configured credential and JSON-string result", async () => {
    const { service, fetch } = create();

    fetch.resolves(Response.json({ success: true, data: page("one") }));

    expect(await service.scrapeUrl({ url: "https://example.com/one" })).to.equal(JSON.stringify("# one"));
    sinon.assert.calledOnce(fetch);

    const [url, init] = fetch.firstCall.args as [string, RequestInit];

    expect(String(url)).to.equal(`${api}/scrape`);
    expect(init.method).to.equal("POST");
    expect(init.redirect).to.equal("error");
    expect(new Headers(init.headers).get("authorization")).to.equal(`Bearer ${secret}`);
    expect(JSON.parse(String(init.body))).to.deep.include({ url: "https://example.com/one", formats: ["markdown"], onlyMainContent: true });
    expect(init.signal).to.be.instanceOf(AbortSignal);
  });

  for (const fixture of [
    { success: false, error: `private-provider-detail ${secret}`, data: page("one") },
    { success: true, data: { markdown: 42 } },
    { success: true, data: { content: "legacy v0 content" } },
  ]) {
    it("rejects unsuccessful or malformed HTTP-200 scrape data", async () => {
      const { service, fetch } = create();

      fetch.resolves(Response.json(fixture));
      await rejects(service.scrapeUrl({ url: "https://example.com/one" }), safeError);

      sinon.assert.calledOnce(fetch);
    });
  }

  it("sanitizes HTTP, invalid JSON and network failures without retrying scrape POSTs", async () => {
    const { service, fetch } = create();

    fetch.onCall(0).resolves(new Response(`private-provider-detail ${secret}`, { status: 429, statusText: "private-provider-detail" }));
    fetch.onCall(1).resolves(new Response("not-json"));
    fetch.onCall(2).rejects(new Error(`private-provider-detail ${secret}`));

    for (let attempt = 0; attempt < 3; attempt++) {
      await rejects(service.scrapeUrl({ url: "https://example.com/one" }), safeError);
      expect(fetch.callCount).to.equal(attempt + 1);
    }
  });

  for (const cancelOutcome of ['pending', 'rejected'] as const) {
    it(`disposes a stalled HTTP error body without awaiting ${cancelOutcome} cancellation`, async () => {
      const clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { service, fetch } = create();
      const cancel = sandbox.stub().callsFake(() => cancelOutcome === 'pending'
        ? new Promise<void>(() => {}) : Promise.reject(new Error('private-provider-detail')));
      const response = new Response(new ReadableStream({ cancel }), { status: 429 });

      fetch.resolves(response);

      await rejects(service.scrapeUrl({ url: 'https://example.com' }), /HTTP 429/);
      await clock.tickAsync(0);

      sinon.assert.calledOnce(cancel);
      expect(fetch.firstCall.args[1]?.signal?.aborted).to.equal(true);
      expect(clock.countTimers()).to.equal(0);
    });
  }

  it('closes a real streamed HTTP error connection before its body finishes', async () => {
    const nativeFetch = globalThis.fetch;
    let peerClosed!: () => void;
    const closed = new Promise<void>(resolve => { peerClosed = resolve; });
    const server = createServer((_request, response) => {
      response.on('close', peerClosed);
      response.writeHead(429, { 'Content-Type': 'text/plain' });
      response.write(`private-provider-detail ${secret}`);
    });
    let deadline: ReturnType<typeof setTimeout> | undefined;

    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));

      const address = server.address();

      if (!address || typeof address === 'string') throw new Error('Expected local HTTP fixture');

      const { service, fetch } = create();

      fetch.callsFake(async (_url, init) => nativeFetch(`http://127.0.0.1:${address.port}`, init));

      await rejects(service.scrapeUrl({ url: 'https://example.com' }), error => {
        safeError(error);

        return error instanceof Error && /HTTP 429/.test(error.message);
      });
      await Promise.race([closed, new Promise<never>((_resolve, reject) => {
        deadline = setTimeout(() => reject(new Error('Provider error connection stayed open')), 2000);
      })]);

      sinon.assert.calledOnce(fetch);
    } finally {
      clearTimeout(deadline);
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('disposes polling and DELETE error bodies while preserving the original crawl failure', async () => {
    const clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { service, fetch } = create();
    const cancelPoll = sandbox.stub().resolves();
    const cancelCleanup = sandbox.stub().returns(new Promise<void>(() => {}));

    fetch.onCall(0).resolves(started());
    fetch.onCall(1).resolves(new Response(new ReadableStream({ cancel: cancelPoll }), { status: 429 }));
    fetch.onCall(2).resolves(new Response(new ReadableStream({ cancel: cancelCleanup }), { status: 503 }));

    await rejects(service.crawlUrl({ url: 'https://example.com' }), /HTTP 429/);
    await clock.tickAsync(0);

    sinon.assert.calledOnce(cancelPoll);
    sinon.assert.calledOnce(cancelCleanup);
    expect(fetch.thirdCall.args[1]?.method).to.equal('DELETE');
    expect(fetch.secondCall.args[1]?.signal?.aborted).to.equal(true);
    expect(fetch.thirdCall.args[1]?.signal?.aborted).to.equal(true);
    expect(clock.countTimers()).to.equal(0);
  });

  it('releases malformed-success and timed-out body requests without changing their failure', async () => {
    const clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { service, fetch } = create();

    fetch.onCall(0).resolves(new Response('not-json'));
    await rejects(service.scrapeUrl({ url: 'https://example.com' }), /invalid response/);

    expect(fetch.firstCall.args[1]?.signal?.aborted).to.equal(true);

    fetch.onCall(1).callsFake(async (_url, init) => new Response(new ReadableStream({
      start(controller) {
        init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), { once: true });
      },
    })));

    const rejection = rejects(service.scrapeUrl({ url: 'https://example.com' }), /request timed out/);

    await clock.tickAsync(30_000);
    await rejection;

    expect(fetch.secondCall.args[1]?.signal?.aborted).to.equal(true);
    expect(clock.countTimers()).to.equal(0);
  });

  it("uses the v2 crawl envelope, immediate status GET and bounded optional limit", async () => {
    const { service, fetch } = create();

    fetch.onCall(0).resolves(started());
    fetch.onCall(1).resolves(status("completed", [page("one"), page("two")]));

    expect(JSON.parse(await service.crawlUrl({ url: "https://example.com", limit: 2 }))).to.deep.equal([page("one"), page("two")]);

    const [url, init] = fetch.firstCall.args as [string, RequestInit];

    expect(String(url)).to.equal(`${api}/crawl`);
    expect(JSON.parse(String(init.body))).to.deep.equal({ url: "https://example.com/", limit: 2, scrapeOptions: { formats: ["markdown"], onlyMainContent: true } });
    expect(String(fetch.secondCall.args[0])).to.equal(statusUrl);
    expect(fetch.secondCall.args[1]?.method).to.equal("GET");
  });

  it("preserves the existing 1000-page default while validating requested limits before dispatch", async () => {
    const { service, fetch } = create();

    fetch.onCall(0).resolves(started());
    fetch.onCall(1).resolves(status("completed", []));
    await service.crawlUrl({ url: "https://example.com" });

    expect(JSON.parse(String(fetch.firstCall.args[1]?.body)).limit).to.equal(1000);

    for (const limit of [0, -1, 1.5, 1001, NaN]) {
      await rejects(service.crawlUrl({ url: "https://example.com", limit }));
    }

    expect(fetch.callCount).to.equal(2);
  });

  it("waits for one poll at a time and collects only completed data", async () => {
    const clock = sandbox.useFakeTimers({ now: 0, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { service, fetch } = create();
    let release!: (value: Response) => void;

    fetch.onCall(0).resolves(started());
    fetch.onCall(1).returns(new Promise<Response>(resolve => { release = resolve; }));
    fetch.onCall(2).resolves(status("completed", [page("one"), page("two")]));

    const pending = service.crawlUrl({ url: "https://example.com", limit: 2 });

    await clock.tickAsync(15_000);

    expect(fetch.callCount).to.equal(2);
    release(status("scraping", [page("one")]));
    await clock.tickAsync(4999);

    expect(fetch.callCount).to.equal(2);
    await clock.tickAsync(1);

    expect(JSON.parse(await pending)).to.deep.equal([page("one"), page("two")]);
    expect(fetch.callCount).to.equal(3);
    expect(clock.countTimers()).to.equal(0);
  });

  for (const state of ["failed", "cancelled", "canceled", "unknown-state"]) {
    it(`stops polling on ${state} and attempts cleanup of the confirmed job once`, async () => {
      const { service, fetch } = create();

      fetch.onCall(0).resolves(started());
      fetch.onCall(1).resolves(status(state));
      await rejects(service.crawlUrl({ url: "https://example.com" }), safeError);

      expect(fetch.callCount).to.equal(3);
      expect(fetch.thirdCall.args[1]?.method).to.equal("DELETE");
    });
  }

  for (const fixture of [
    { success: false, id: job, error: "private-provider-detail" },
    { success: true },
    { success: true, jobId: job },
    { success: true, id: "not-a-job-id" },
  ]) {
    it("rejects an unsuccessful or malformed crawl start before status polling", async () => {
      const { service, fetch } = create();

      fetch.resolves(Response.json(fixture));
      await rejects(service.crawlUrl({ url: "https://example.com" }), safeError);

      sinon.assert.calledOnce(fetch);
    });
  }

  for (const fixture of [
    { success: false, status: "completed", data: [page("one")] },
    { success: true, status: "completed", data: { markdown: "wrong collection" } },
    { success: true, status: "completed", data: [{ markdown: 42 }] },
  ]) {
    it("rejects malformed or unsuccessful crawl status results", async () => {
      const { service, fetch } = create();

      fetch.onCall(0).resolves(started());
      fetch.onCall(1).resolves(Response.json(fixture));
      await rejects(service.crawlUrl({ url: "https://example.com" }), safeError);

      expect(fetch.callCount).to.equal(3);
      expect(fetch.thirdCall.args[1]?.method).to.equal("DELETE");
    });
  }

  it("follows authenticated same-job completed pagination without dropping documents", async () => {
    const { service, fetch } = create();

    fetch.onCall(0).resolves(started());
    fetch.onCall(1).resolves(status("completed", [page("one")], `${statusUrl}?skip=1`));
    fetch.onCall(2).resolves(status("completed", [page("two")]));

    expect(JSON.parse(await service.crawlUrl({ url: "https://example.com", limit: 2 }))).to.deep.equal([page("one"), page("two")]);
    expect(String(fetch.thirdCall.args[0])).to.equal(`${statusUrl}?skip=1`);

    const options = fetch.thirdCall.args[1];

    expect(options?.method).to.equal("GET");
    expect(options?.redirect).to.equal("error");
    expect(new Headers(options?.headers).get("authorization")).to.equal(`Bearer ${secret}`);
  });

  for (const next of [
    "https://attacker.example/v2/crawl/another?skip=1",
    "http://api.firecrawl.dev/v2/crawl/another?skip=1",
    `${api}/crawl/another?skip=1`,
    `https://user:password@api.firecrawl.dev/v2/crawl/${job}?skip=1`,
    `${statusUrl}?skip=1#fragment`, `${statusUrl}?skip=-1`, `${statusUrl}?skip=1&skip=2`,
  ]) {
    it("rejects unsafe pagination before forwarding the credential", async () => {
      const { service, fetch } = create();

      fetch.onCall(0).resolves(started());
      fetch.onCall(1).resolves(status("completed", [page("one")], next));
      await rejects(service.crawlUrl({ url: "https://example.com", limit: 2 }), safeError);

      expect(fetch.callCount).to.equal(3);
      expect(String(fetch.thirdCall.args[0])).to.equal(statusUrl);
      expect(fetch.thirdCall.args[1]?.method).to.equal("DELETE");
    });
  }

  it("rejects pagination cycles without dispatching a page twice", async () => {
    const { service, fetch } = create();
    const next = `${statusUrl}?skip=1`;

    fetch.onCall(0).resolves(started());
    fetch.onCall(1).resolves(status("completed", [page("one")], next));
    fetch.onCall(2).resolves(status("completed", [page("two")], next));
    await rejects(service.crawlUrl({ url: "https://example.com", limit: 3 }), safeError);

    expect(fetch.callCount).to.equal(4);
    expect(fetch.lastCall.args[1]?.method).to.equal("DELETE");
  });

  it("does not return documents beyond the requested crawl limit", async () => {
    const { service, fetch } = create();

    fetch.onCall(0).resolves(started());
    fetch.onCall(1).resolves(status("completed", [page("one"), page("two")], `${statusUrl}?skip=2`));
    fetch.onCall(2).resolves(status("completed", [page("three")]));
    await rejects(service.crawlUrl({ url: "https://example.com", limit: 2 }), safeError);

    expect(fetch.callCount).to.equal(4);
    expect(fetch.lastCall.args[1]?.method).to.equal("DELETE");
  });

  for (const failure of ["HTTP 429", "network", "invalid JSON"]) {
    it(`cleans up a known job after a ${failure} polling failure without retrying`, async () => {
      const { service, fetch } = create();

      fetch.onCall(0).resolves(started());

      if (failure === "network") fetch.onCall(1).rejects(new Error(`private-provider-detail ${secret}`));
      else fetch.onCall(1).resolves(failure === "HTTP 429"
        ? new Response(`private-provider-detail ${secret}`, { status: 429 }) : new Response("not-json"));

      await rejects(service.crawlUrl({ url: "https://example.com" }), safeError);

      expect(fetch.callCount).to.equal(3);
      expect(fetch.thirdCall.args[1]?.method).to.equal("DELETE");
      expect(String(fetch.thirdCall.args[0])).to.equal(statusUrl);
    });
  }

  for (const operation of ["scrapeUrl", "crawlUrl"] as const) {
    it(`does not dispatch ${operation} for an already aborted invocation`, async () => {
      const { service, fetch } = create();
      const controller = new AbortController();
      const reason = new Error("owner cancellation");

      controller.abort(reason);
      await rejects(service[operation]({ url: "https://example.com", abortSignal: controller.signal }), error => error === reason);

      sinon.assert.notCalled(fetch);
    });

    it(`rejects unsafe ${operation} targets before provider dispatch`, async () => {
      const { service, fetch } = create();

      for (const url of ["http://127.0.0.1/", "https://user:password@example.com/", "file:///tmp/private"]) {
        await rejects(service[operation]({ url }));
      }

      sinon.assert.notCalled(fetch);
    });
  }

  it("aborts an active crawl and cancels the confirmed remote job once with independent control", async () => {
    const clock = sandbox.useFakeTimers({ now: 0, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { service, fetch } = create();
    const controller = new AbortController();

    fetch.onCall(0).resolves(started());
    fetch.onCall(1).callsFake((_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }));
    fetch.onCall(2).resolves(Response.json({ success: true }));

    const reason = new Error("owner cancellation");
    const rejection = rejects(service.crawlUrl({ url: "https://example.com", abortSignal: controller.signal }), error => error === reason);

    await clock.tickAsync(0);
    controller.abort(reason);
    await rejection;

    expect(fetch.callCount).to.equal(3);
    expect(String(fetch.thirdCall.args[0])).to.equal(statusUrl);
    expect(fetch.thirdCall.args[1]?.method).to.equal("DELETE");
    expect(fetch.thirdCall.args[1]?.signal?.aborted).to.equal(false);
    expect(clock.countTimers()).to.equal(0);
  });

  it("cancels a confirmed creation response when caller cancellation races body decoding", async () => {
    const { service, fetch } = create();
    const controller = new AbortController();
    const reason = new Error("owner cancellation");
    const response = started();

    sandbox.stub(response, "json").callsFake(async () => {
      controller.abort(reason);

      return { success: true, id: job, url: statusUrl };
    });
    fetch.onCall(0).resolves(response);
    fetch.onCall(1).resolves(Response.json({ success: true }));
    await rejects(service.crawlUrl({ url: "https://example.com", abortSignal: controller.signal }), error => error === reason);

    expect(fetch.callCount).to.equal(2);
    expect(fetch.secondCall.args[1]?.method).to.equal("DELETE");
    expect(String(fetch.secondCall.args[0])).to.equal(statusUrl);
  });

  it("times out a held request, attempts bounded cleanup once and clears its timers", async () => {
    const clock = sandbox.useFakeTimers({ now: 0, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { service, fetch } = create();

    fetch.onCall(0).resolves(started());
    fetch.onCall(1).callsFake((_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }));
    fetch.onCall(2).resolves(Response.json({ success: true }));

    const rejection = rejects(service.crawlUrl({ url: "https://example.com" }));

    await clock.tickAsync(30_001);
    await rejection;

    expect(fetch.callCount).to.equal(3);
    expect(fetch.thirdCall.args[1]?.method).to.equal("DELETE");
    expect(clock.countTimers()).to.equal(0);
  });

  it("retains the original cancellation when remote cleanup reaches its own deadline", async () => {
    const clock = sandbox.useFakeTimers({ now: 0, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { service, fetch } = create();
    const controller = new AbortController();

    fetch.onCall(0).resolves(started());
    fetch.callsFake((_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }));

    const reason = new Error("owner cancellation");
    const rejection = rejects(service.crawlUrl({ url: "https://example.com", abortSignal: controller.signal }), error => error === reason);

    await clock.tickAsync(0);
    controller.abort(reason);
    await clock.tickAsync(4999);

    expect(fetch.callCount).to.equal(3);
    expect(fetch.thirdCall.args[1]?.signal?.aborted).to.equal(false);
    await clock.tickAsync(1);
    await rejection;

    expect(fetch.thirdCall.args[1]?.signal?.aborted).to.equal(true);
    expect(clock.countTimers()).to.equal(0);
  });

  it("preserves the polling failure when a later caller abort races remote cleanup", async () => {
    const clock = sandbox.useFakeTimers({ now: 0, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { service, fetch } = create();
    const controller = new AbortController();
    let finishCleanup!: (value: Response) => void;

    fetch.onCall(0).resolves(started());
    fetch.onCall(1).resolves(new Response("private-provider-detail", { status: 429 }));
    fetch.onCall(2).returns(new Promise<Response>(resolve => { finishCleanup = resolve; }));

    const rejection = rejects(service.crawlUrl({ url: "https://example.com", abortSignal: controller.signal }), /HTTP 429/);

    await clock.tickAsync(0);

    expect(fetch.thirdCall.args[1]?.method).to.equal("DELETE");
    controller.abort(new Error("later owner cancellation"));

    expect(fetch.thirdCall.args[1]?.signal?.aborted).to.equal(false);
    finishCleanup(Response.json({ success: true }));
    await rejection;

    expect(fetch.callCount).to.equal(3);
    expect(clock.countTimers()).to.equal(0);
  });

  it("enforces the overall crawl deadline even while individual polls remain successful", async () => {
    const clock = sandbox.useFakeTimers({ now: 0, toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { service, fetch } = create();

    fetch.onCall(0).resolves(started());
    fetch.callsFake(async (_input, init) => init?.method === "DELETE"
      ? Response.json({ success: true }) : status("scraping"));

    const rejection = rejects(service.crawlUrl({ url: "https://example.com" }));

    await clock.tickAsync(600_001);
    await rejection;

    expect(fetch.getCalls().filter(call => call.args[1]?.method === "POST")).to.have.length(1);
    expect(fetch.getCalls().filter(call => call.args[1]?.method === "DELETE")).to.have.length(1);

    const calls = fetch.callCount;

    await clock.tickAsync(60_000);

    expect(fetch.callCount).to.equal(calls);
    expect(clock.countTimers()).to.equal(0);
  });
});
