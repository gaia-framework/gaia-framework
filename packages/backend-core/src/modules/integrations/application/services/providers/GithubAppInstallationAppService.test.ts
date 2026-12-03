import { expect } from "chai";
import sinon from "sinon";
import type { GithubAppInstallationSource } from "../../ports/providers/GithubAppInstallationSource.js";
import type { GithubAppInstallation } from "../../../domain/models/GithubAppInstallation.js";
import type { GithubAppInstallationRepository } from "../../../domain/ports/repositories/GithubAppInstallationRepository.js";
import { GithubAppInstallationAppService } from "./GithubAppInstallationAppService.js";

function installation(
  id: string,
  status: GithubAppInstallation["status"] = "active",
): GithubAppInstallation {
  return Object.freeze({
    appProfile: "codeReview",
    providerInstallationId: id,
    providerAccountId: `account-${id}`,
    providerAccountLogin: `owner-${id}`,
    providerAccountType: "Organization",
    repositorySelection: "selected",
    permissions: Object.freeze({ contents: "read" }),
    status,
    statusChangedAt: new Date("2026-07-20T12:00:00.000Z"),
    installedAt: new Date("2026-07-20T12:00:00.000Z"),
  });
}

describe("GithubAppInstallationAppService", () => {
  afterEach(() => sinon.restore());

  it("reconciles current installations and marks every missing non-deleted installation unavailable", async () => {
    sinon.useFakeTimers({ now: new Date("2026-07-21T00:00:00.000Z") });
    const repository: GithubAppInstallationRepository = {
      upsert: sinon.stub().resolves(),
      reconcileSnapshot: sinon.stub().resolves({ activeCount: 1, unavailableCount: 2 }),
      get: sinon.stub().resolves(undefined),
      list: sinon.stub().resolves([
        installation("1"),
        installation("2"),
        installation("5", "suspended"),
        installation("4", "deleted"),
      ]),
      updateStatus: sinon.stub().resolves(),
    };
    const source: GithubAppInstallationSource = {
      list: sinon.stub().resolves([
        installation("1"),
        installation("3", "suspended"),
      ]),
      getById: sinon.stub().resolves(undefined),
      getForRepository: sinon.stub().resolves(installation("1")),
    };
    const service = new GithubAppInstallationAppService(repository, source);

    const result = await service.reconcile("codeReview");

    expect(result).to.deep.equal({ activeCount: 1, unavailableCount: 2 });
    sinon.assert.notCalled(repository.upsert as sinon.SinonStub);
    sinon.assert.calledOnceWithExactly(repository.list as sinon.SinonStub, "codeReview");
    sinon.assert.notCalled(repository.updateStatus as sinon.SinonStub);
    sinon.assert.calledOnce(repository.reconcileSnapshot as sinon.SinonStub);
    const snapshot = (repository.reconcileSnapshot as sinon.SinonStub).firstCall.args[0] as {
      installations: readonly GithubAppInstallation[];
      snapshotStartedAt: Date;
      verifiedAt: Date;
    };
    expect(snapshot.installations).to.have.length(2);
    expect(snapshot.snapshotStartedAt.toISOString()).to.equal("2026-07-21T00:00:00.000Z");
    expect(snapshot.verifiedAt.toISOString()).to.equal("2026-07-21T00:00:00.000Z");
    const active = snapshot.installations[0]!;
    expect(active.statusChangedAt.toISOString()).to.equal("2026-07-20T12:00:00.000Z");
    expect(active.lastVerifiedAt?.getTime()).to.be.greaterThan(active.statusChangedAt.getTime());
    const suspended = snapshot.installations[1]!;
    expect(suspended.status).to.equal("suspended");
  });

  it("reverifies a persisted installation omitted from the paginated snapshot", async () => {
    sinon.useFakeTimers({ now: new Date("2026-07-21T00:00:00.000Z") });
    const omitted = installation("2");
    const repository = {
      list: sinon.stub().resolves([installation("1"), omitted]),
      reconcileSnapshot: sinon.stub().resolves({ activeCount: 2, unavailableCount: 0 }),
    } as unknown as GithubAppInstallationRepository;
    const source = {
      list: sinon.stub().resolves([installation("1")]),
      getById: sinon.stub().resolves(omitted),
    } as unknown as GithubAppInstallationSource;
    const service = new GithubAppInstallationAppService(repository, source);

    const result = await service.reconcile("codeReview");

    expect(result).to.deep.equal({ activeCount: 2, unavailableCount: 0 });
    sinon.assert.calledOnceWithExactly(source.getById as sinon.SinonStub, "codeReview", "2");
    const snapshot = (repository.reconcileSnapshot as sinon.SinonStub).firstCall.args[0] as {
      installations: readonly GithubAppInstallation[];
    };
    expect(snapshot.installations.map(item => item.providerInstallationId)).to.deep.equal(["1", "2"]);
  });

  it("fails before provider calls when omitted installation re-verification is unbounded", async () => {
    const repository = {
      list: sinon.stub().resolves(Array.from(
        { length: 101 },
        (_, index) => installation(String(index + 1)),
      )),
      reconcileSnapshot: sinon.stub(),
    } as unknown as GithubAppInstallationRepository;
    const source = {
      list: sinon.stub().resolves([]),
      getById: sinon.stub(),
    } as unknown as GithubAppInstallationSource;
    const service = new GithubAppInstallationAppService(repository, source);

    await expectRejected(service.reconcile("codeReview"), "re-verification limit");

    sinon.assert.notCalled(source.getById as sinon.SinonStub);
    sinon.assert.notCalled(repository.reconcileSnapshot as sinon.SinonStub);
  });

  it("reverifies omitted installations with bounded concurrency", async () => {
    let inFlight = 0;
    let maximumInFlight = 0;
    const persisted = Array.from({ length: 12 }, (_, index) => installation(String(index + 1)));
    const repository = {
      list: sinon.stub().resolves(persisted),
      reconcileSnapshot: sinon.stub().resolves({ activeCount: 12, unavailableCount: 0 }),
    } as unknown as GithubAppInstallationRepository;
    const source = {
      list: sinon.stub().resolves([]),
      getById: sinon.stub().callsFake(async (_profile: string, id: string) => {
        inFlight += 1;
        maximumInFlight = Math.max(maximumInFlight, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        return persisted.find(item => item.providerInstallationId === id);
      }),
    } as unknown as GithubAppInstallationSource;
    const service = new GithubAppInstallationAppService(repository, source);

    await service.reconcile("codeReview");

    expect(maximumInFlight).to.equal(5);
    expect((source.getById as sinon.SinonStub).callCount).to.equal(12);
  });

  it("resolves and persists the installation that covers a repository", async () => {
    sinon.useFakeTimers({ now: new Date("2026-07-21T00:00:00.000Z") });
    const expected = installation("8");
    let persisted: GithubAppInstallation | undefined;
    const repository = {
      upsert: sinon.stub().callsFake(async (value: GithubAppInstallation) => { persisted = value; }),
      get: sinon.stub().callsFake(async () => persisted),
    } as unknown as GithubAppInstallationRepository;
    const source = {
      getForRepository: sinon.stub().resolves(expected),
    } as unknown as GithubAppInstallationSource;
    const service = new GithubAppInstallationAppService(repository, source);

    const resolved = await service.requireRepositoryAccess("codeReview", "fork-owner", "fork-repo");
    expect(resolved).to.include({
      appProfile: expected.appProfile,
      providerInstallationId: expected.providerInstallationId,
      status: "active",
    });
    expect(resolved.statusChangedAt.toISOString()).to.equal("2026-07-20T12:00:00.000Z");
    expect(resolved.lastVerifiedAt?.getTime()).to.be.greaterThan(resolved.statusChangedAt.getTime());
    sinon.assert.calledOnceWithExactly(source.getForRepository as sinon.SinonStub, "codeReview", "fork-owner", "fork-repo");
    sinon.assert.calledOnceWithExactly(repository.upsert as sinon.SinonStub, resolved);
  });

  it("rejects a stale active source result when newer durable lifecycle state wins", async () => {
    sinon.useFakeTimers({ now: new Date("2026-07-21T00:00:00.000Z") });
    const durable = Object.freeze({
      ...installation("8", "suspended"),
      statusChangedAt: new Date("2026-07-20T14:00:00.000Z"),
      suspendedAt: new Date("2026-07-20T14:00:00.000Z"),
    });
    const repository = {
      upsert: sinon.stub().resolves(),
      get: sinon.stub().resolves(durable),
    } as unknown as GithubAppInstallationRepository;
    const source = {
      getForRepository: sinon.stub().resolves(installation("8", "active")),
    } as unknown as GithubAppInstallationSource;
    const service = new GithubAppInstallationAppService(repository, source);

    await expectRejected(
      service.requireRepositoryAccess("codeReview", "fork-owner", "fork-repo"),
      "installation is unavailable",
    );
  });

  it("rejects repository and reconciliation results from another App profile", async () => {
    const mismatched = Object.freeze({
      ...installation("9"),
      appProfile: "interactive",
    });
    const repository = {
      upsert: sinon.stub().resolves(),
      reconcileSnapshot: sinon.stub().resolves({ activeCount: 0, unavailableCount: 0 }),
      list: sinon.stub().resolves([]),
    } as unknown as GithubAppInstallationRepository;
    const source = {
      getForRepository: sinon.stub().resolves(mismatched),
      list: sinon.stub().resolves([mismatched]),
    } as unknown as GithubAppInstallationSource;
    const service = new GithubAppInstallationAppService(repository, source);

    await expectRejected(
      service.requireRepositoryAccess("codeReview", "owner", "repository"),
      "mismatched App profile",
    );
    await expectRejected(service.reconcile("codeReview"), "mismatched App profile");
    sinon.assert.notCalled(repository.upsert as sinon.SinonStub);
    sinon.assert.notCalled(repository.reconcileSnapshot as sinon.SinonStub);
  });
});

async function expectRejected(promise: Promise<unknown>, message: string): Promise<void> {
  let failure: unknown;
  try {
    await promise;
  } catch (error) {
    failure = error;
  }
  expect(failure).to.be.instanceOf(Error);
  expect((failure as Error).message).to.include(message);
}
