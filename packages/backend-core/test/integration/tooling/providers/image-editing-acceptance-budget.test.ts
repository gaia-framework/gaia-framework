import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import sinon from 'sinon';
import { mkdtemp, readFile, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { it as test, afterEach } from 'mocha';
import {
    createAcceptanceBudget,
    isAcceptanceLockContention,
} from '../../../acceptance/providers/support/ProviderRequestBudget.ts';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
    }
});

interface BudgetFixture {
    requestLimit: number;
    imageLimit: number;
    requests: Array<{
        model?: string;
        images?: number;
        label?: string;
    }>;
}

async function fixture(budget?: BudgetFixture) {
    const directory = await mkdtemp(
        path.join(tmpdir(), 'gaia-image-budget-test-'),
    );
    const budgetPath = path.join(directory, 'budget.json');
    const lockPath = path.join(directory, 'budget.lock');

    cleanups.push(async () => {
        // Only remove the files created by this fixture, never a shared acceptance ledger.
        for (const file of [budgetPath, lockPath]) {
            await unlink(file).catch((error) => {
                if (
                    !(
                        error instanceof Error &&
                        'code' in error &&
                        error.code === 'ENOENT'
                    )
                ) {
                    throw error;
                }
            });
        }

        await rmdir(directory);
    });

    if (budget) {
        await writeFile(budgetPath, JSON.stringify(budget));
    }

    return {
        directory,
        budgetPath,
        lockPath,
        reserve: createAcceptanceBudget(directory),
        read: async (): Promise<BudgetFixture> =>
            JSON.parse(await readFile(budgetPath, 'utf8')),
    };
}

test('concurrent reservations serialize without losing entries or exceeding persisted limits', async function () {
    this.timeout(15000);

    for (let round = 0; round < 4; round++) {
        const f = await fixture({
            requestLimit: 8,
            imageLimit: 8,
            requests: [],
        });

        const results = await Promise.allSettled(
            Array.from({ length: 32 }, (_, index) =>
                createAcceptanceBudget(f.directory)(`model-${index}`, 1),
            ),
        );

        assert.equal(
            results.filter((result) => result.status === 'fulfilled').length,
            8,
        );

        for (const result of results.filter(
            (result) => result.status === 'rejected',
        )) {
            const reason: unknown = result.reason;

            assert(reason instanceof Error);
            assert.match(reason.message, /budget exhausted/);
        }

        const budget = await f.read();

        assert.equal(budget.requests.length, 8);
        assert.equal(
            new Set(budget.requests.map((request) => request.model)).size,
            8,
        );
    }
});

test('only retries known contention and Windows lock handoff denials', () => {
    const failure = (code: string) =>
        Object.assign(new Error('Fixture filesystem error'), { code });

    for (const platform of ['win32', 'linux', 'darwin'] as const) {
        assert.equal(
            isAcceptanceLockContention(failure('EEXIST'), platform),
            true,
        );
        assert.equal(
            isAcceptanceLockContention(failure('EPERM'), platform),
            platform === 'win32',
        );

        for (const code of ['EACCES', 'EIO', 'ENOSPC', 'ENOENT']) {
            assert.equal(
                isAcceptanceLockContention(failure(code), platform),
                false,
            );
        }
    }

    assert.equal(
        isAcceptanceLockContention(new Error('Not a filesystem error')),
        false,
    );
});

test('rejects invalid lock deadlines instead of retrying without a bound', async () => {
    const f = await fixture();

    for (const lockTimeoutMs of [-1, NaN, Infinity, 0.5]) {
        assert.throws(
            () => createAcceptanceBudget(f.directory, { lockTimeoutMs }),
            /Invalid acceptance lock timeout/,
        );
    }
});

test('recovers from a transient Windows exclusive-create denial', async function () {
    if (process.platform !== 'win32') {
        this.skip();
    }

    const f = await fixture();
    const sandbox = sinon.createSandbox();
    const open = sandbox.stub(fs, 'open').callThrough();
    open.onFirstCall().rejects(
        Object.assign(new Error('Temporary lock handoff'), { code: 'EPERM' }),
    );

    try {
        await f.reserve('synthetic');

        sinon.assert.calledTwice(open);
        assert.deepEqual(open.firstCall.args, open.secondCall.args);
        assert.equal((await f.read()).requests.length, 1);
    } finally {
        sandbox.restore();
    }
});

test('bounds persistent Windows denials without changing the ledger', async function () {
    if (process.platform !== 'win32') {
        this.skip();
    }

    const f = await fixture({ requestLimit: 1, imageLimit: 0, requests: [] });
    const before = await readFile(f.budgetPath, 'utf8');
    const sandbox = sinon.createSandbox();
    const denied = Object.assign(new Error('Permanent access denial'), {
        code: 'EPERM',
    });
    const open = sandbox.stub(fs, 'open').rejects(denied);

    try {
        await assert.rejects(
            createAcceptanceBudget(f.directory, { lockTimeoutMs: 50 })(
                'synthetic',
            ),
            (error) =>
                error instanceof Error &&
                error.message.includes('Timed out waiting') &&
                error.cause === denied,
        );

        assert(open.called);
        assert.equal(await readFile(f.budgetPath, 'utf8'), before);
    } finally {
        sandbox.restore();
    }
});

test('does not retry unrelated filesystem failures', async () => {
    const f = await fixture();
    const sandbox = sinon.createSandbox();
    const denied = Object.assign(new Error('Filesystem access failure'), {
        code: 'EACCES',
    });
    const open = sandbox.stub(fs, 'open').rejects(denied);

    try {
        await assert.rejects(f.reserve('synthetic'), denied);

        sinon.assert.calledOnce(open);
    } finally {
        sandbox.restore();
    }
});

test('persisted request and image limits are enforced independently', async () => {
    const request = await fixture({
        requestLimit: 1,
        imageLimit: 40,
        requests: [],
    });

    await request.reserve('first');
    await assert.rejects(request.reserve('second'), /budget exhausted/);

    const image = await fixture({
        requestLimit: 200,
        imageLimit: 1,
        requests: [],
    });

    await image.reserve('first', 1);
    await assert.rejects(image.reserve('second', 1), /budget exhausted/);
    await image.reserve('text-only');

    assert.equal((await image.read()).requests.length, 2);
});

test('a fresh ledger retains the approved ceilings', async () => {
    const f = await fixture();

    await f.reserve('model', 0, 'fixture');

    const budget = await f.read();

    assert.equal(budget.requestLimit, 200);
    assert.equal(budget.imageLimit, 40);
    assert.equal(budget.requests[0].label, 'fixture');
});

test('an explicit tighter request ceiling rejects a legacy larger ledger', async () => {
    const f = await fixture();

    await createAcceptanceBudget(f.directory, { requestLimit: 100 })('model');

    assert.equal((await f.read()).requestLimit, 100);

    const legacy = await fixture({
        requestLimit: 200,
        imageLimit: 40,
        requests: [],
    });

    await assert.rejects(
        createAcceptanceBudget(legacy.directory, { requestLimit: 100 })(
            'model',
        ),
        /Invalid image editing acceptance budget/,
    );
    assert.throws(
        () => createAcceptanceBudget(f.directory, { requestLimit: 201 }),
        /Invalid acceptance request ceiling/,
    );
});

test('supplemental ledgers cannot raise their explicit image ceiling', async () => {
    const f = await fixture();
    const reserve = createAcceptanceBudget(f.directory, {
        requestLimit: 24,
        imageLimit: 1,
    });

    await reserve('image', 1);
    assert.equal((await f.read()).imageLimit, 1);
    await assert.rejects(reserve('another-image', 1), /budget exhausted/);
    await reserve('continuation', 0);

    const raised = await fixture({
        requestLimit: 24,
        imageLimit: 40,
        requests: [],
    });

    await assert.rejects(
        createAcceptanceBudget(raised.directory, {
            requestLimit: 24,
            imageLimit: 10,
        })('image', 1),
        /Invalid image editing acceptance budget/,
    );

    for (const imageLimit of [-1, 41, 0.5, NaN]) {
        assert.throws(
            () => createAcceptanceBudget(f.directory, { imageLimit }),
            /Invalid acceptance image ceiling/,
        );
    }
});

test('lock contention times out without deleting another holder’s lock or changing the ledger', async () => {
    const f = await fixture({
        requestLimit: 200,
        imageLimit: 40,
        requests: [],
    });

    await writeFile(f.lockPath, 'other-holder');

    await assert.rejects(
        createAcceptanceBudget(f.directory, { lockTimeoutMs: 50 })('model'),
        /Timed out waiting/,
    );

    assert.equal(await readFile(f.lockPath, 'utf8'), 'other-holder');
    assert.equal((await f.read()).requests.length, 0);
});

test('stored reservations cannot exceed a tightened image ceiling', async () => {
    const f = await fixture({
        requestLimit: 24,
        imageLimit: 1,
        requests: [{ images: 2 }],
    });
    const before = await readFile(f.budgetPath, 'utf8');

    await assert.rejects(
        createAcceptanceBudget(f.directory, {
            requestLimit: 24,
            imageLimit: 1,
        })('text-only'),
        /Invalid image editing acceptance budget/,
    );

    assert.equal(await readFile(f.budgetPath, 'utf8'), before);
});

test('invalid reservations and corrupt or raised budgets fail closed', async () => {
    const f = await fixture({
        requestLimit: 200,
        imageLimit: 40,
        requests: [],
    });
    for (const images of [-1, NaN, 0.5, Infinity]) {
        await assert.rejects(
            f.reserve('model', images),
            /Invalid acceptance image reservation/,
        );
    }

    for (const budget of [
        { requestLimit: 201, imageLimit: 40, requests: [] },
        { requestLimit: 200, imageLimit: 41, requests: [] },
        { requestLimit: 200, imageLimit: 40, requests: [{ images: -1 }] },
        { requestLimit: 200, imageLimit: 40, requests: [null] },
        null,
    ]) {
        const stored = JSON.stringify(budget);

        await writeFile(f.budgetPath, stored);

        await assert.rejects(
            f.reserve('model'),
            /Invalid image editing acceptance budget/,
        );
        assert.equal(await readFile(f.budgetPath, 'utf8'), stored);
    }

    await writeFile(f.budgetPath, 'not-json');
    await assert.rejects(f.reserve('model'), SyntaxError);
    assert.equal(await readFile(f.budgetPath, 'utf8'), 'not-json');
});
