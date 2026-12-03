import assert from 'node:assert/strict';
import {
  randomUUID,
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  generateKeyPairSync,
  X509Certificate
} from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rename, open } from 'node:fs/promises';
import { tmpdir, networkInterfaces } from 'node:os';
import { createServer } from 'node:net';
import { constants } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { RecoveryCatalogFiles } from './RecoveryCatalogFiles.js';
import {
  fixture as currentNativeFixture,
  acceptance as currentNativeAcceptance,
  readback as currentNativeReadback
} from '../authority/ColdCurrentNativeRecovery.test.fixture.js';
import {
  ColdCurrentNativeOfflineIntentSchema,
  coldCurrentNativeDigest,
  coldCurrentNativeOfflineIntentSigningBytes
} from '@gaia-framework/workspace-machine-protocol';

const linux = { skip: process.platform !== 'linux' };

test(
  'Linux current-native offline intent and final catalog are immutable independent phases with actual protected-file readback',
  linux,
  async () => {
    // These signed plans are controlled model fixtures, NOT actual A custody or
    // source/target observations. Only the original filesystem behavior is real.
    const f = currentNativeFixture(),
      p = f.plan,
      directory = await mkdtemp(join(tmpdir(), 'gaia-current-native-catalog-'));
    const catalog = new RecoveryCatalogFiles(directory),
      approvedAt = '2026-11-16T01:01:30.000Z';
    const intent = ColdCurrentNativeOfflineIntentSchema.parse({
      version: 1,
      profile: 'gaia-cold-current-native-offline-intent-v1',
      operationId: p.operationId,
      deploymentId: p.authority.deploymentId,
      enrollmentId: p.authority.enrollmentId,
      enrollmentSha256: p.authority.enrollmentSha256,
      sourceRuntimeEnrollmentSha256: p.authority.sourceRuntimeEnrollmentSha256,
      recipientId: p.target.recipientId,
      recipientPrincipalCertificateSha256: p.target.principalCertificateSha256,
      recipientPublicKeySha256: createHash('sha256').update(Buffer.from(p.target.publicKey, 'base64url')).digest('hex'),
      planSha256: coldCurrentNativeDigest(p),
      backupCutSha256: p.backup.consistentCutSha256,
      finalRetirementSha256: coldCurrentNativeDigest(p.retirement),
      transformationSha256: coldCurrentNativeDigest(p.transformation),
      priorCatalog: p.authority.priorCatalog,
      approvedAt,
      originalTaskDeadlineUtc: '2026-11-16T01:01:50.000Z',
      offlineOnly: true,
      admissionGranted: false
    });
    const signed = {
      intent,
      signature: sign(null, coldCurrentNativeOfflineIntentSigningBytes(intent), f.issuer.privateKey).toString(
        'base64url'
      )
    };
    const accepted = currentNativeAcceptance(f, currentNativeReadback(p, true)),
      targetSha = coldCurrentNativeDigest(currentNativeReadback(p, true));
    await assert.rejects(
      catalog.appendCurrentNativeAcceptedCompletion(p, accepted.signed, accepted.currentA, targetSha)
    );
    assert.deepEqual(await readdir(directory), []);
    const suppliedPlan = structuredClone(p),
      suppliedIntent = structuredClone(signed);
    const appendIntent = catalog.appendCurrentNativeOfflineIntent(
      suppliedPlan,
      suppliedIntent,
      f.issuerPublicKey,
      Date.parse(approvedAt)
    );
    // The actual async owner has entered its first filesystem await. Mutating
    // caller-held values must not alter ANY bytes selected for durable append.
    suppliedPlan.target.recipientId = randomUUID();
    suppliedIntent.intent.recipientId = randomUUID();
    suppliedIntent.signature = 'A'.repeat(86);
    const appended = await appendIntent;
    const original = await readFile(appended.path);
    assert.deepEqual(
      await catalog.readCurrentNativeOfflineIntent(p, f.issuerPublicKey, Date.parse(approvedAt)),
      signed
    );
    assert.deepEqual(
      await catalog.appendCurrentNativeOfflineIntent(p, signed, f.issuerPublicKey, Date.parse(approvedAt)),
      appended
    );
    assert.deepEqual(await readFile(appended.path), original);
    const changed = { ...intent, originalTaskDeadlineUtc: '2026-11-16T01:03:00.000Z' },
      changedSigned = {
        intent: changed,
        signature: sign(null, coldCurrentNativeOfflineIntentSigningBytes(changed), f.issuer.privateKey).toString(
          'base64url'
        )
      };
    await assert.rejects(
      catalog.appendCurrentNativeOfflineIntent(p, changedSigned, f.issuerPublicKey, Date.parse(approvedAt)),
      /Immutable/
    );
    assert.equal(
      (await readdir(directory)).some((name) => name.endsWith('.accepted.json')),
      false
    );
    // Acceptance is a historical signed fact after actual CAS; it does not turn
    // an expired intent into a new live transformation authorization.
    await assert.rejects(
      catalog.readCurrentNativeOfflineIntent(p, f.issuerPublicKey, Date.parse(intent.originalTaskDeadlineUtc)),
      /expired/
    );
    const suppliedCompletionPlan = structuredClone(p),
      suppliedCompletion = structuredClone(accepted.signed),
      suppliedAuthority = structuredClone(accepted.currentA);
    const appendAccepted = catalog.appendCurrentNativeAcceptedCompletion(
      suppliedCompletionPlan,
      suppliedCompletion,
      suppliedAuthority,
      targetSha
    );
    suppliedCompletionPlan.operationId = randomUUID();
    suppliedCompletion.completion.recipientId = randomUUID();
    suppliedCompletion.signature = 'A'.repeat(86);
    suppliedAuthority.issuerPublicKey = 'A'.repeat(43);
    await appendAccepted;
    assert.deepEqual(await catalog.readCurrentNativeAcceptedCompletion(p), accepted.signed);
    assert.deepEqual(await readFile(appended.path), original);
  }
);

import { bindRecoveryDirectory, bindPrivateFile } from '../bundle/RecoveryPrivateFiles.js';

test('Linux same-original catalog loan refuses named replacement before calling a consumer', linux, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-original-catalog-')),
    held = await bindRecoveryDirectory(directory),
    catalog = new RecoveryCatalogFiles(directory, held);
  let entered = false;
  try {
    await catalog.withOriginalHeldDirectory(async (original) => {
      assert.equal(original.file, held.file);
      assert.equal(original.original.ino, held.original.ino);
    });
    await rename(directory, directory + '.retained');
    await mkdir(directory, { mode: 0o700 });
    await assert.rejects(
      catalog.withOriginalHeldDirectory(async () => {
        entered = true;
      })
    );
    assert.equal(entered, false);
    assert.deepEqual(await readdir(directory), []);
  } finally {
    await held.file.close();
  }
});

test(
  'Linux initial current base cannot be minted from DATA or invoke caller input getters before genuine FIRST membership',
  linux,
  async () => {
    const host = await import('../deployment/RecoveryDeploymentHost.js');
    let getterEntered = false;
    const hostile = Object.defineProperties(
      {},
      {
        sourceRuntimeInput: {
          get() {
            getterEntered = true;
            throw new Error('caller runtime getter must not run');
          }
        },
        admissionCatalog: {
          get() {
            getterEntered = true;
            throw new Error('caller catalog getter must not run');
          }
        }
      }
    );
    type Args = Parameters<typeof host.openOriginalCurrentColdEnrolledBase>;
    await assert.rejects(
      host.openOriginalCurrentColdEnrolledBase(
        hostile as Args[0],
        {} as Args[1],
        {} as Args[2],
        {} as Args[3],
        {} as Args[4]
      )
    );
    assert.equal(getterEntered, false);
    const authority = await import('../authority/RecoveryColdMachineAuthority.js'),
      directory = await mkdtemp(join(tmpdir(), 'gaia-foreign-original-catalog-')),
      held = await bindRecoveryDirectory(directory),
      foreign = new RecoveryCatalogFiles(directory, held);
    let borrowed = false;
    const originalLoan = foreign.withOriginalHeldDirectory.bind(foreign);
    foreign.withOriginalHeldDirectory = async (work) => {
      borrowed = true;
      return originalLoan(work);
    };
    try {
      // A concrete valid held0700 directory still cannot substitute for private FIRST membership.
      await assert.rejects(
        authority.assertOriginalColdSourceEnrollmentCatalog({} as Args[1], {} as Args[2], {} as Args[3], foreign)
      );
      assert.equal(borrowed, false);
      assert.deepEqual(await readdir(directory), []);
    } finally {
      await held.file.close();
    }
  }
);

/* Exact retained public TLS TEST fixtures, never deployment credentials. */

// Official Node.js v24.22.1 PUBLIC TEST fixtures only; never operator credentials.
// https://github.com/nodejs/node/tree/v24.22.1/test/fixtures/keys (agent1, agent6, ca1, ca3).
const bootstrapPublicServerCertificate =
  '-----BEGIN CERTIFICATE-----\nMIID6DCCAtCgAwIBAgIUFH02wcL3Qgben6tfIibXitsApCYwDQYJKoZIhvcNAQEL\nBQAwejELMAkGA1UEBhMCVVMxCzAJBgNVBAgMAkNBMQswCQYDVQQHDAJTRjEPMA0G\nA1UECgwGSm95ZW50MRAwDgYDVQQLDAdOb2RlLmpzMQwwCgYDVQQDDANjYTExIDAe\nBgkqhkiG9w0BCQEWEXJ5QHRpbnljbG91ZHMub3JnMCAXDTIyMDkwMzIxNDAzN1oY\nDzIyOTYwNjE3MjE0MDM3WjB9MQswCQYDVQQGEwJVUzELMAkGA1UECAwCQ0ExCzAJ\nBgNVBAcMAlNGMQ8wDQYDVQQKDAZKb3llbnQxEDAOBgNVBAsMB05vZGUuanMxDzAN\nBgNVBAMMBmFnZW50MTEgMB4GCSqGSIb3DQEJARYRcnlAdGlueWNsb3Vkcy5vcmcw\nggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQDUVjIK+yDTgnCT3CxChO0E\n37q9VuHdrlKeKLeQzUJW2yczSfNzX/0zfHpjY+zKWie39z3HCJqWxtiG2wxiOI8c\n3WqWOvzVmdWADlh6EfkIlg+E7VC6JaKDA+zabmhPvnuu3JzogBMnsWl68lCXzuPx\ndeQAmEwNtqjrh74DtM+Ud0ulb//Ixjxo1q3rYKu+aaexSramuee6qJta2rjrB4l8\nB/bU+j1mDf9XQQfSjo9jRnp4hiTFdBl2k+lZzqE2L/rhu6EMjA2IhAq/7xA2MbLo\n9cObVUin6lfoo5+JKRgT9Fp2xEgDOit+2EA/S6oUfPNeLSVUqmXOSWlXlwlb9Nxr\nAgMBAAGjYTBfMF0GCCsGAQUFBwEBBFEwTzAjBggrBgEFBQcwAYYXaHR0cDovL29j\nc3Aubm9kZWpzLm9yZy8wKAYIKwYBBQUHMAKGHGh0dHA6Ly9jYS5ub2RlanMub3Jn\nL2NhLmNlcnQwDQYJKoZIhvcNAQELBQADggEBAMM0mBBjLMt9pYXePtUeNO0VTw9y\nFWCM8nAcAO2kRNwkJwcsispNpkcsHZ5o8Xf5mpCotdvziEWG1hyxwU6nAWyNOLcN\nG0a0KUfbMO3B6ZYe1GwPDjXaQnv75SkAdxgX5zOzca3xnhITcjUUGjQ0fbDfwFV5\nix8mnzvfXjDONdEznVa7PFcN6QliFUMwR/h8pCRHtE5+a10OSPeJSrGG+FtrGnRW\nG1IJUv6oiGF/MvWCr84REVgc1j78xomGANJIu2hN7bnD1nEMON6em8IfnDOUtynV\n9wfWTqiQYD5Zifj6WcGa0aAHMuetyFG4lIfMAHmd3gaKpks7j9l26LwRPvI=\n-----END CERTIFICATE-----\n';

const bootstrapPublicServerKey =
  '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA1FYyCvsg04Jwk9wsQoTtBN+6vVbh3a5Snii3kM1CVtsnM0nz\nc1/9M3x6Y2Psylont/c9xwialsbYhtsMYjiPHN1qljr81ZnVgA5YehH5CJYPhO1Q\nuiWigwPs2m5oT757rtyc6IATJ7FpevJQl87j8XXkAJhMDbao64e+A7TPlHdLpW//\nyMY8aNat62CrvmmnsUq2prnnuqibWtq46weJfAf21Po9Zg3/V0EH0o6PY0Z6eIYk\nxXQZdpPpWc6hNi/64buhDIwNiIQKv+8QNjGy6PXDm1VIp+pX6KOfiSkYE/RadsRI\nAzorfthAP0uqFHzzXi0lVKplzklpV5cJW/TcawIDAQABAoIBAAvbtHfAhpjJVBgt\n15rvaX04MWmZjIugzKRgib/gdq/7FTlcC+iJl85kSUF7tyGl30n62MxgwqFhAX6m\nhQ6HMhbelrFFIhGbwbyhEHfgwROlrcAysKt0pprCgVvBhrnNXYLqdyjU3jz9P3LK\nTY3s0/YMK2uNFdI+PTjKH+Z9Foqn9NZUnUonEDepGyuRO7fLeccWJPv2L4CR4a/5\nku4VbDgVpvVSVRG3PSVzbmxobnpdpl52og+T7tPx1cLnIknPtVljXPWtZdfekh2E\neAp2KxCCHOKzzG3ItBKsVu0woeqEpy8JcoO6LbgmEoVnZpgmtQClbBgef8+i+oGE\nBgW9nmECgYEA8gA63QQuZOUC56N1QXURexN2PogF4wChPaCTFbQSJXvSBkQmbqfL\nqRSD8P0t7GOioPrQK6pDwFf4BJB01AvkDf8Z6DxxOJ7cqIC7LOwDupXocWX7Q0Qk\nO6cwclBVsrDZK00v60uRRpl/a39GW2dx7IiQDkKQndLh3/0TbMIWHNcCgYEA4J6r\nyinZbLpKw2+ezhi4B4GT1bMLoKboJwpZVyNZZCzYR6ZHv+lS7HR/02rcYMZGoYbf\nn7OHwF4SrnUS7vPhG4g2ZsOhKQnMvFSQqpGmK1ZTuoKGAevyvtouhK/DgtLWzGvX\n9fSahiq/UvfXs/z4M11q9Rv9ztPCmG1cwSEHlo0CgYEAogQNZJK8DMhVnYcNpXke\n7uskqtCeQE/Xo06xqkIYNAgloBRYNpUYAGa/vsOBz1UVN/kzDUi8ezVp0oRz8tLT\nJ5u2WIi+tE2HJTiqF3UbOfvK1sCT64DfUSCpip7GAQ/tFNRkVH8PD9kMOYfILsGe\nv+DdsO5Xq5HXrwHb02BNNZkCgYBsl8lt33WiPx5OBfS8pu6xkk+qjPkeHhM2bKZs\nnkZlS9j0KsudWGwirN/vkkYg8zrKdK5AQ0dqFRDrDuasZ3N5IA1M+V88u+QjWK7o\nB6pSYVXxYZDv9OZSpqC+vUrEQLJf+fNakXrzSk9dCT1bYv2Lt6ox/epix7XYg2bI\nZ/OHMQKBgQC2FUGhlndGeugTJaoJ8nhT/0VfRUX/h6sCgSerk5qFr/hNCBV4T022\nx0NDR2yLG6MXyqApJpG6rh3QIDElQoQCNlI3/KJ6JfEfmqrLLN2OigTvA5sE4fGU\nDp/ha8OQAx95EwXuaG7LgARduvOIK3x8qi8KsZoUGJcg2ywurUbkWA==\n-----END RSA PRIVATE KEY-----\n';

const bootstrapPublicRootCa =
  '-----BEGIN CERTIFICATE-----\nMIIDlDCCAnygAwIBAgIUSrFsjf1qfQ0t/KvfnEsOksatAikwDQYJKoZIhvcNAQEL\nBQAwejELMAkGA1UEBhMCVVMxCzAJBgNVBAgMAkNBMQswCQYDVQQHDAJTRjEPMA0G\nA1UECgwGSm95ZW50MRAwDgYDVQQLDAdOb2RlLmpzMQwwCgYDVQQDDANjYTExIDAe\nBgkqhkiG9w0BCQEWEXJ5QHRpbnljbG91ZHMub3JnMCAXDTIyMDkwMzIxNDAzN1oY\nDzIyOTYwNjE3MjE0MDM3WjB6MQswCQYDVQQGEwJVUzELMAkGA1UECAwCQ0ExCzAJ\nBgNVBAcMAlNGMQ8wDQYDVQQKDAZKb3llbnQxEDAOBgNVBAsMB05vZGUuanMxDDAK\nBgNVBAMMA2NhMTEgMB4GCSqGSIb3DQEJARYRcnlAdGlueWNsb3Vkcy5vcmcwggEi\nMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQDNvf4OGGep+ak+4DNjbuNgy0S/\nAZPxahEFp4gpbcvsi9YLOPZ31qpilQeQf7d27scIZ02Qx1YBAzljxELB8H/ZxuYS\ncQK0s+DNP22xhmgwMWznO7TezkHP5ujN2UkbfbUpfUxGFgncXeZf9wR7yFWppeHi\nRWNBOgsvY7sTrS12kXjWGjqntF7xcEDHc7h+KyF6ZjVJZJCnP6pJEQ+rUjd51eCZ\nXt4WjowLnQiCS1VKzXiP83a++Ma1BKKkUitTR112/Uwd5eGoiByhmLzb/BhxnHJN\n07GXjhlMItZRm/jfbZsx1mwnNOO3tx4r08l+DaqkinIadvazs+1ugCaKQn8xAgMB\nAAGjEDAOMAwGA1UdEwQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAFqG0RXURDam\n56x5accdg9sY5zEGP5VQhkK3ZDc2NyNNa25rwvrjCpO+e0OSwKAmm4aX6iIf2woY\nwF2f9swWYzxn9CG4fDlUA8itwlnHxupeL4fGMTYb72vf31plUXyBySRsTwHwBloc\nF7KvAZpYYKN9EMH1S/267By6H2I33BT/Ethv//n8dSfmuCurR1kYRaiOC4PVeyFk\nB3sj8TtolrN0y/nToWUhmKiaVFnDx3odQ00yhmxR3t21iB7yDkko6D8Vf2dVC4j/\nYYBVprXGlTP/hiYRLDoP20xKOYznx5cvHPJ9p+lVcOZUJsJj/Iy750+2n5UiBmXt\nlz88C25ucKA=\n-----END CERTIFICATE-----\n';

const bootstrapPublicClientChain =
  '-----BEGIN CERTIFICATE-----\nMIIDfDCCAmSgAwIBAgIUW3XXftx/tbf6nxQk2kxk+4Fdy94wDQYJKoZIhvcNAQEL\nBQAwejELMAkGA1UEBhMCVVMxCzAJBgNVBAgMAkNBMQswCQYDVQQHDAJTRjEPMA0G\nA1UECgwGSm95ZW50MRAwDgYDVQQLDAdOb2RlLmpzMQwwCgYDVQQDDANjYTMxIDAe\nBgkqhkiG9w0BCQEWEXJ5QHRpbnljbG91ZHMub3JnMCAXDTIyMDkwMzIxNDAzN1oY\nDzIyOTYwNjE3MjE0MDM3WjB0MQswCQYDVQQGEwJIVTERMA8GA1UEBwwIQnVkYXBl\nc3QxETAPBgNVBAoMCFRyZXNvcml0MRYwFAYDVQQDDA3DgWTDoW0gTGlwcGFpMScw\nJQYJKoZIhvcNAQkBFhhhZGFtLmxpcHBhaUB0cmVzb3JpdC5jb20wggEiMA0GCSqG\nSIb3DQEBAQUAA4IBDwAwggEKAoIBAQDL+3lXygi/1QUopZMz1aW6eMvhbCWfm8/F\na8rkI6Rc+7LNEWdG37c2V/kgh+xRjFKuwRfh0BWX4xDo77asV2ejTaz6yI5DrSJO\npaQdcKxgH9xqFsG96U+ODoqykXYSfO9E5qweFDZVPlUky18Ofv1k+dxQBSDAKJe3\ne9MSt3jgQ0vD3ZQIl9A2TOfRVJIbYcm0EQthQxpZSMA15W5FTdjMc4wB3i5tanH6\nNdKYV5L0cWGiLXAXkRYGmj/iQMSHipSazEHJAmmixuBa1HLGdwaUFziQ6syI0I2x\nbBqJkyj2OhiNWTFcGWHoQP1DePDfqcF5MIfDej7mRwnaL3qD27cFAgMBAAEwDQYJ\nKoZIhvcNAQELBQADggEBAFhJ0t5egdr3Z2zWuYmM+YQzOeLaGtfTQST7H5W64Ckx\nOHwkYH1LjO5pGs+HGvbaA0DIocCB6fliWaf+kxUo7t+wyHr1Dnr5Po3ZvpHe6AU5\ni/J9bmFUk1oE28Ijgk8ktL77Lj8baihcaq1ca0o03zM16MEaA7eiT95ds2QDXgPL\n8hdCsOHiEOllspcYRl3uh1WQQjzLOZmCi4dZI+nuTQ2rviD0T5KYZYJY4nzTssEK\nyzfYeUUwUu14J1wYGTgTxKXAWjN0IkxFNq1hX6rC/2U819sVEYF8uWUp9dWJ1slT\nz09yT9qZWiF5tebRaRNL1al/IjWkmN39W9DGEFMX2Vk=\n-----END CERTIFICATE-----\n-----BEGIN CERTIFICATE-----\nMIIDlDCCAnygAwIBAgIUFH02wcL3Qgben6tfIibXitsApCUwDQYJKoZIhvcNAQEL\nBQAwejELMAkGA1UEBhMCVVMxCzAJBgNVBAgMAkNBMQswCQYDVQQHDAJTRjEPMA0G\nA1UECgwGSm95ZW50MRAwDgYDVQQLDAdOb2RlLmpzMQwwCgYDVQQDDANjYTExIDAe\nBgkqhkiG9w0BCQEWEXJ5QHRpbnljbG91ZHMub3JnMCAXDTIyMDkwMzIxNDAzN1oY\nDzIyOTYwNjE3MjE0MDM3WjB6MQswCQYDVQQGEwJVUzELMAkGA1UECAwCQ0ExCzAJ\nBgNVBAcMAlNGMQ8wDQYDVQQKDAZKb3llbnQxEDAOBgNVBAsMB05vZGUuanMxDDAK\nBgNVBAMMA2NhMzEgMB4GCSqGSIb3DQEJARYRcnlAdGlueWNsb3Vkcy5vcmcwggEi\nMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQC76GtbMvRM7E1diL6l/Y4qQuDK\nubmGWYOpz7kkUcApfJTa8gIhQvfvNdU/itpLIf1Nhmp9cDRk3BV6gU3P4SetVP+V\nx3PSiZ6MJDbQXETn7cLJIewtMexGf8wJldTJ3wcv6/1dZDU3RM3ME7XCgNGBXPOj\nc/TOz2StEGf4iwXKE7MHV0D2/hquOwuctqLjV969w8jea6BNqQjcKbq5Y17V4sxH\nAO+epbpC88byAaMgmRcqlM660zpKdcsfjQZ/4Vzoce9OOSd/+aHdwLZM3BVL6vAI\n09UqkaB+3M4n2pK6dPCQtimbaDyo7QZYgWpmp3/YDN1Hhh6IBoMoQqSu+/DFAgMB\nAAGjEDAOMAwGA1UdEwQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAJwGWU3qa5eT\nEEP/IXeZUJuZhqND+kBvBPPUYTeCXSbVRI2c6WaU7NZUqYkDz+lVrAMMG+eGPCW1\n8h8DehudZLNDvrz8uEPsYbgvZD+grFRmWh5kUdc2yz6gVVzTTGwy7ARgSoebUqK0\nO4uI8BW/UlF+OpGSpimMBnHqAq13k1Eb9kjckyZw2qIhW02mCsv9PnVQ8waDUq+C\n3No8ZoNqgQVVOFSuJz9wxGFPdt0KhizYMh0n+BP7U5srTn0LwWBEXoPsHBWhudTC\nNWYtx++OIWK/3QEufal83p2W3ICxAW3yqY7Qy03Z2LW07BDDdAmoFN9NTYuZKGd4\nDQYB7oHNx8E=\n-----END CERTIFICATE-----\n';

// Third independently keyed PUBLIC upstream TEST peer only; production CA/key scope is unchanged.
const bootstrapPublicAdminCertificate =
  '-----BEGIN CERTIFICATE-----\nMIIEYzCCA0ugAwIBAgIUeDAG+o11vU6VBF7j7ALuBgnQQsIwDQYJKoZIhvcNAQEL\nBQAwejELMAkGA1UEBhMCVVMxCzAJBgNVBAgMAkNBMQswCQYDVQQHDAJTRjEPMA0G\nA1UECgwGSm95ZW50MRAwDgYDVQQLDAdOb2RlLmpzMQwwCgYDVQQDDANjYTIxIDAe\nBgkqhkiG9w0BCQEWEXJ5QHRpbnljbG91ZHMub3JnMCAXDTI0MDgyNzIyNTg0NFoY\nDzIyOTgwNjExMjI1ODQ0WjB9MQswCQYDVQQGEwJVUzELMAkGA1UECAwCQ0ExCzAJ\nBgNVBAcMAlNGMQ8wDQYDVQQKDAZKb3llbnQxEDAOBgNVBAsMB05vZGUuanMxDzAN\nBgNVBAMMBmFnZW50NDEgMB4GCSqGSIb3DQEJARYRcnlAdGlueWNsb3Vkcy5vcmcw\nggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQD2Whf5tCrajVKH6na9+c28\nOz+W8J7G4opYKy38tlnI+F3rLC5SizSXGzQA3sHhxjngCrQ5QR+hfug8HFLesi5N\n1TBZyzDP0mDY+dQQC96Qm0VLvy/vs5ECqd6ATJ5DOknWL4xhn8RueunqbY+3XVSu\n9CmRJWh/N6utlvFIEEhGbamJqdy1o+6icve3JXXWRlveLlgP2zQn6DcDnU99QI4H\na6Y+fMOB4ACX3sXD8T7RtC7QLnsSPzoDER9ISduP2X5kqQMy5dBNkpWWhj4Rz/rC\nPabT8AESxY32HqpDSlvigHXnMUGmAJ5HNa5F8va2v3qcbBiNCIzd0DMSS9KYMXdP\nAgMBAAGjgdswgdgwEwYDVR0lBAwwCgYIKwYBBQUHAwIwHQYDVR0OBBYEFF1UHW4p\nD6zk376eyKXCjPGn7HWKMIGhBgNVHSMEgZkwgZahfqR8MHoxCzAJBgNVBAYTAlVT\nMQswCQYDVQQIDAJDQTELMAkGA1UEBwwCU0YxDzANBgNVBAoMBkpveWVudDEQMA4G\nA1UECwwHTm9kZS5qczEMMAoGA1UEAwwDY2EyMSAwHgYJKoZIhvcNAQkBFhFyeUB0\naW55Y2xvdWRzLm9yZ4IUbKHjIQTDgd+EaViM+kg/1MGqqrswDQYJKoZIhvcNAQEL\nBQADggEBABgvOfGvXKVWIiPxTiQXcS76gwrxb7GdoW1WNrM/nqjqEl19gw/EopZi\nRkRXyXE2NXHIrlr+b+QAIcIPNYhwWzMPzMIgwddlKjWVqZB+YOk8lbGJeCEBXQN2\nn6m2H4ILw83jg7XMeLr9hCRsn9ooC1EBzwN4N729lVya7V0zoFryBM/yYB5sTx/u\n4xUBKC7XFZXTtDE2KuBq9b0PTV3jSNfhHfHLEOCp55i/H9MFz8cbk3kd+6aKYwDC\nLt09Y55fd3Bo1eTENNZ5FOgzFj2P50orIvSHHqIiYESegE3E7mzM08E4ek1ID5ub\nSQU4LdYnC+Mo3MPoWJfQgiPLtxC3EyI=\n-----END CERTIFICATE-----\n';

test(
  'Linux original nonadmitting bootstrap binds its SAME Catalog instance and held directory before any FIRST completion',
  linux,
  async (context) => {
    if (process.getuid?.() !== 0) {
      context.skip('Requires original root Linux Catalog/key owner');
      return;
    }
    const address = Object.values(networkInterfaces())
      .flatMap((rows) => rows ?? [])
      .filter(
        (row) =>
          row.family === 'IPv4' &&
          !row.internal &&
          !row.address.startsWith('169.254.') &&
          !row.address.startsWith('127.')
      )
      .map((row) => row.address)
      .sort()[0];
    if (!address) {
      context.skip('Requires actual nonloopback TEST IPv4 interface');
      return;
    }
    const probe = createServer();
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen({ host: address, port: 0, exclusive: true }, resolve);
    });
    const bound = probe.address();
    assert(bound && typeof bound !== 'string');
    const port = bound.port;
    await new Promise<void>((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
    const directory = await mkdtemp(join(tmpdir(), 'gaia-bootstrap-catalog-')),
      otherPath = await mkdtemp(join(tmpdir(), 'gaia-bootstrap-foreign-')),
      held = await bindRecoveryDirectory(directory),
      foreignHeld = await bindRecoveryDirectory(otherPath),
      catalog = new RecoveryCatalogFiles(directory, held),
      sameFdOtherCatalog = new RecoveryCatalogFiles(directory, held),
      foreign = new RecoveryCatalogFiles(otherPath, foreignHeld);
    const signing = generateKeyPairSync('ed25519'),
      application = generateKeyPairSync('ed25519'),
      keyBytes = Buffer.from(signing.privateKey.export({ format: 'pem', type: 'pkcs8' })),
      keyPath = directory + '/issuer.pem';
    await writeFile(keyPath, keyBytes, { mode: 0o400, flag: 'wx' });
    const key = await open(keyPath, constants.O_RDONLY | constants.O_NOFOLLOW),
      binding = await bindPrivateFile(key, {
        bytes: keyBytes.length,
        sha256: createHash('sha256').update(keyBytes).digest('hex')
      });
    const server = new X509Certificate(bootstrapPublicServerCertificate),
      client = new X509Certificate(bootstrapPublicClientChain),
      admin = new X509Certificate(bootstrapPublicAdminCertificate),
      hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex'),
      fingerprint = (value: X509Certificate) => hash(value.raw),
      spki = (value: X509Certificate) => hash(value.publicKey.export({ format: 'der', type: 'spki' })),
      id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
      publicKey = application.publicKey.export({ format: 'jwk' }).x!;
    const enrollment = {
      version: 2,
      profile: 'gaia-cold-issuer-bootstrap-v2',
      bootstrapAttemptId: id(95),
      deploymentId: id(90),
      enrollmentId: id(91),
      sourceVmId: id(92),
      sourceDatabaseProfile: 'trusted-source-authenticated-backup-v1',
      currentIssuer: {
        origin: 'https://agent1:' + port,
        audience: 'wss://agent1:' + port + '/v1/cold-authority/machine',
        addresses: [address],
        signingPublicKey: signing.publicKey.export({ format: 'jwk' }).x!,
        serverCertificateSha256: fingerprint(server),
        serverTrustCaPem: bootstrapPublicRootCa,
        sourceBackendCertificateSha256: fingerprint(client),
        recipientBackendCertificateSha256: hash('distinct TEST recipient certificate'),
        adminCertificateSha256: [fingerprint(admin)]
      },
      sourceService: {
        machineId: id(93),
        computerId: id(94),
        assignmentGeneration: 1,
        serviceId: 'synthetic-public-test.service',
        instanceId: 'synthetic-unit-only',
        sourceReleaseSha256: hash('TEST release'),
        executableSha256: hash('TEST executable'),
        producerSourceSha256: hash('TEST producer'),
        producerCompiledSha256: hash('TEST compiled')
      },
      sourceSubject: {
        machineId: id(93),
        computerId: id(94),
        userId: 'synthetic|original',
        publicKey,
        publicKeySha256: hash(Buffer.from(publicKey, 'base64url')),
        assignmentGeneration: 1
      },
      keyDomains: {
        server: { certificateSha256: fingerprint(server), spkiSha256: spki(server) },
        issuerSigning: { spkiSha256: hash(signing.publicKey.export({ format: 'der', type: 'spki' })) },
        sourceBackend: { certificateSha256: fingerprint(client), spkiSha256: spki(client) },
        recipientBackend: {
          certificateSha256: hash('distinct TEST recipient certificate'),
          spkiSha256: hash('distinct TEST recipient key')
        },
        machineManagement: [],
        administrators: [{ certificateSha256: fingerprint(admin), spkiSha256: spki(admin) }]
      }
    };
    const authority = await import('../authority/RecoveryColdMachineAuthority.js'),
      owner = await authority.RecoveryColdMachineBootstrapAuthority.openInitialSourceEnrollment(
        enrollment,
        { file: key, binding },
        {
          address,
          tls: { ca: bootstrapPublicRootCa, cert: bootstrapPublicServerCertificate, key: bootstrapPublicServerKey }
        },
        catalog
      );
    try {
      await authority.assertOriginalColdBootstrapCatalog(owner, catalog);
      await assert.rejects(
        authority.assertOriginalColdBootstrapCatalog(owner, sameFdOtherCatalog),
        /SAME privately captured FIRST Catalog/
      );
      await assert.rejects(
        authority.assertOriginalColdBootstrapCatalog(owner, foreign),
        /SAME privately captured FIRST Catalog/
      );
      // The real nonadmitting listener is NOT a completed FIRST/admin result or Azure custody.
      await assert.rejects(
        authority.assertOriginalColdSourceEnrollmentCatalog(owner, {} as never, {} as never, catalog)
      );
      assert.deepEqual(await readdir(otherPath), []);
    } finally {
      await owner.closeNonAdmittingObservations();
      await key.close();
      await held.file.close();
      await foreignHeld.file.close();
      keyBytes.fill(0);
    }
  }
);

// Current physical Q codecs are DATA only; original FIRST/base/FD membership is
// exercised separately, and these tests never claim cloud or native custody.
test('physical Q instruction binds closed participants, protected schedule and disjoint original directories', async () => {
  const { CurrentColdCaptureInstructionSchema, parseCurrentColdCaptureInstruction } =
    await import('../deployment/RecoveryDeploymentPlan.js');
  const f = currentNativeFixture(),
    source = f.plan.source;
  const { computerRevision, registrationId, registrationRowSha256, data, ...fixed } = source;
  void computerRevision;
  void registrationId;
  void registrationRowSha256;
  const { preservedRootSha256, ...mount } = data;
  void preservedRootSha256;
  const directory = (name: string, index: number) => ({
      path: '/var/lib/q-test/' + name,
      device: '1',
      inode: String(index)
    }),
    ref = (name: string, bytes = 128) => ({ path: '/etc/gaia/recovery/' + name, sha256: 'a'.repeat(64), bytes });
  const input = {
    version: 1,
    profile: 'gaia-current-native-composite-capture-instruction-v1',
    operationId: '10000000-0000-4000-8000-000000000001',
    backupId: '10000000-0000-4000-8000-000000000002',
    deploymentId: '10000000-0000-4000-8000-000000000003',
    enrollmentId: '10000000-0000-4000-8000-000000000004',
    staticEnrollmentSha256: 'a'.repeat(64),
    operatorApprovalSha256: 'b'.repeat(64),
    notBeforeUtc: '2026-11-16T12:00:00.000Z',
    deadlineUtc: '2026-11-16T13:00:00.000Z',
    execution: {
      host: {
        host: 'execution-fence.test',
        port: 22,
        user: 'original-owner',
        hostKeyAlias: 'execution-fence-pinned',
        hostUuid: '10000000-0000-4000-8000-000000000005',
        principalSid: 'S-1-5-21-123-456-789-1001',
        scriptSha256: 'a'.repeat(64),
        readerScriptSha256: 'b'.repeat(64),
        topologySha256: 'c'.repeat(64),
        topologyTemplateSha256: 'd'.repeat(64),
        selectionSha256: 'e'.repeat(64),
        originalSha256: 'f'.repeat(64),
        sshSha256: '1'.repeat(64),
        credential: ref('execution-key'),
        knownHosts: ref('known-hosts'),
        receiptDirectory: directory('native-receipts', 1)
      },
      vm: {
        id: '10000000-0000-4000-8000-000000000006',
        configurationId: 'original-configuration',
        creationTime: '2026-11-16T01:00:00.0000000Z'
      },
      source: { ...fixed, data: mount },
      machineDataReference: 'original-enrolled-machine-data',
      exportReference: 'original-export',
      transferDirectory: directory('transfer', 2)
    },
    outputs: {
      sourceDirectory: directory('source', 3),
      receiptDirectory: directory('receipts', 4),
      ciphertextDirectory: directory('cipher', 5),
      ciphertextName: 'physical.capture',
      keyId: 'independent-escrow',
      key: ref('capture-key', 32)
    }
  };
  const parsed = CurrentColdCaptureInstructionSchema.parse(input);
  assert.deepEqual(parseCurrentColdCaptureInstruction(Buffer.from(JSON.stringify(parsed) + '\n')), parsed);
  assert.equal(CurrentColdCaptureInstructionSchema.safeParse({ ...input, restoreInputStaging: true }).success, false);
  const host = input.execution.host,
    restorable = {
      ...input,
      restoreInputStaging: true,
      inspection: {
        version: 1,
        profile: 'gaia-current-composite-source-q-v1',
        host: {
          host: host.host,
          port: host.port,
          user: host.user,
          hostKeyAlias: host.hostKeyAlias,
          hostUuid: host.hostUuid,
          principalSid: host.principalSid,
          sshSha256: host.sshSha256,
          credential: ref('q-key'),
          knownHosts: ref('q-known-hosts'),
          receiptDirectory: directory('q-receipts', 6),
          importerSha256: '1'.repeat(64),
          protectScriptSha256: '2'.repeat(64),
          nativePolicySha256: '3'.repeat(64)
        }
      },
      transformation: {
        version: 1,
        profile: 'gaia-current-whole-deployment-transform-inputs-v1',
        recipientEndpoint: 'wss://recipient.test/machine',
        recipientKey: ref('new-machine'),
        recipientTls: ref('new-tls'),
        recipientBlobKey: ref('new-blob')
      }
    };
  assert.equal(CurrentColdCaptureInstructionSchema.safeParse(restorable).success, true);
  for (const changed of [
    { ...restorable, restoreInputStaging: false },
    { ...restorable, recipientBootId: 'invented' },
    { ...restorable, recipientImport: { accepted: true } },
    { ...restorable, transformation: undefined }
  ])
    assert.equal(CurrentColdCaptureInstructionSchema.safeParse(changed).success, false);
  for (const mutate of [
    (v: typeof input) => {
      v.notBeforeUtc = v.deadlineUtc;
    },
    (v: typeof input) => {
      v.outputs.key.bytes = 31;
    },
    (v: typeof input) => {
      v.outputs.sourceDirectory = v.outputs.ciphertextDirectory;
    },
    (v: typeof input) => {
      v.execution.host.credential.path = v.outputs.sourceDirectory.path + '/key';
    },
    (v: typeof input) => {
      v.outputs.ciphertextDirectory.path = v.execution.transferDirectory.path + '/nested';
    },
    (v: typeof input) => {
      Reflect.set(v.execution.source, 'registrationRowSha256', 'f'.repeat(64));
    },
    (v: typeof input) => {
      Reflect.set(v, 'preservedRootSha256', 'f'.repeat(64));
    }
  ]) {
    const changed = structuredClone(input);
    mutate(changed);
    assert.equal(CurrentColdCaptureInstructionSchema.safeParse(changed).success, false);
  }
  await assert.rejects(async () =>
    parseCurrentColdCaptureInstruction(Buffer.from(JSON.stringify(parsed, null, 2) + '\n'))
  );
});
test('physical Q rejects cloned base, scope and result before caller data or methods can claim original ownership', async () => {
  const host = await import('../deployment/RecoveryDeploymentHost.js');
  let read = false;
  const fake = Object.defineProperty({}, 'instruction', {
    get() {
      read = true;
      throw new Error('caller getter');
    }
  });
  const control = {} as import('../azure/RecoveryAzureColdControl.js').RecoveryAzureColdControl;
  await assert.rejects(
    host.openOriginalCurrentColdCapture(
      fake as import('../deployment/RecoveryDeploymentHost.js').RecoveryOriginalCurrentColdBase,
      control
    )
  );
  await assert.rejects(
    host.readOriginalCurrentColdCapture(
      fake as import('../deployment/RecoveryDeploymentHost.js').RecoveryOriginalCurrentColdCapture,
      control
    )
  );
  await assert.rejects(
    host.assertOriginalCurrentPhysicalCaptureResult(
      fake as import('../deployment/RecoveryDeploymentHost.js').RecoveryCurrentPhysicalCaptureResult,
      fake as import('../deployment/RecoveryDeploymentHost.js').RecoveryOriginalCurrentColdCapture,
      control
    )
  );
  assert.equal(read, false);
});

/** Pure preparation DATA fixture. It does not represent accepted FIRST/Q/A/R
 * custody; those cannot be manufactured by the producer's public pure API. */
async function wholePreparationDataFixture() {
  const { NativeCapacityStaticPolicySchema, originalNativeCapacityPolicyBytes, MachineCapacityPolicySchema } =
    await import('@gaia-framework/workspace-machine-protocol');
  const { BackendConfigSchema } = await import('../../../../../../config/schema.js');
  const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
    hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex'),
    encode = (value: unknown) => Buffer.from(JSON.stringify(value) + '\n'),
    sourceKey = generateKeyPairSync('ed25519'),
    recipientKey = generateKeyPairSync('ed25519'),
    assignment = { machineId: id(2), computerId: id(3), userId: 'owner', assignmentGeneration: 1 },
    total = { cpuMillis: 2000, memoryBytes: 2147483648 };
  const nativePolicy = NativeCapacityStaticPolicySchema.parse({
    version: 1,
    profile: 'linux-native-cgroup2-systemd-docker-v1',
    installationId: id(6),
    total,
    hostReserve: { cpuMillis: 1000, memoryBytes: 1073741824 },
    build: {
      kernelRelease: '6.8.0-147-generic',
      kernelImageSha256: hash('kernel'),
      systemdVersion: '255',
      systemdExecutableSha256: hash('systemd'),
      dockerVersion: '29.1.3',
      dockerExecutableSha256: hash('docker'),
      containerdExecutableSha256: hash('containerd'),
      runcExecutableSha256: hash('runc'),
      nodeExecutableSha256: hash('node'),
      agentReleaseSha256: hash('manifest'),
      sliceTemplateSha256: hash('slice'),
      daemonConfigurationSha256: hash('daemon'),
      independentlyQualifiedNativeProfileSha256: hash('qualification')
    },
    domain: {
      cgroupVersion: 2,
      cgroupDriver: 'systemd',
      sliceUnit: 'gaiaworkloads.slice',
      cpuPeriodMicros: 100000,
      memorySwapMax: '0',
      pidsMax: 4096
    }
  });
  const nativePolicyRaw = originalNativeCapacityPolicyBytes(nativePolicy),
    nativeSha = hash(nativePolicyRaw),
    config = {
      version: 1,
      endpoint: 'wss://source.example.test/machine',
      disk: { mountpoint: '/srv/data', filesystemUuid: id(7), minimumAvailableBytes: 1 },
      images: {
        architecture: 'linux/amd64',
        allowed: { supervisor: ['qa@sha256:' + hash('supervisor')], workload: ['qa@sha256:' + hash('workload')] }
      },
      capacity: total,
      pendingCapacityPolicyHandoff: true,
      nativeCapacityPolicySha256: nativeSha
    },
    configDigest = hash(
      JSON.stringify({
        version: 1,
        endpoint: config.endpoint,
        caPem: null,
        disk: config.disk,
        images: config.images,
        capacity: total,
        pendingCapacityPolicyHandoff: true,
        nativeCapacityPolicySha256: nativeSha
      })
    ),
    policy = MachineCapacityPolicySchema.parse({
      version: 1,
      id: id(4),
      revision: 1,
      assignment,
      configDigest,
      total,
      placement: { profileId: 'native', profileRevision: 'qualified' },
      approvedSpecDigest: hash('spec')
    }),
    identity = {
      version: 1,
      machineId: assignment.machineId,
      publicKey: sourceKey.publicKey.export({ format: 'jwk' }).x!,
      privateKey: sourceKey.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
    },
    service = {
      version: 1,
      installationId: id(6),
      assignment,
      publicKey: identity.publicKey,
      configurationSha256: hash(encode(config)),
      bootstrapAuthoritySha256: hash('bootstrap')
    };
  const validated = BackendConfigSchema.parse({
    database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
    cache: { redis: { enabled: false } },
    objectStorage: {
      enabled: true,
      provider: 'azure',
      azure: {
        mode: 'recovery-owned',
        accountName: 'sourceacct',
        accountKey: Buffer.alloc(64, 1).toString('base64'),
        container: 'private',
        recoveryOwned: {
          sourceAccount: 'sourceacct',
          recipientAccount: 'recipientacct',
          role: 'source',
          enrollmentId: id(9),
          generation: '7',
          writerOrigin: 'https://writer.example.test',
          readOrigin: 'https://source-read.example.test',
          containers: 'private',
          allowedReadOrigins: 'https://app.example.test',
          serverCertificateSha256: hash('server'),
          tlsCa: 'SYNTHETIC_PUBLIC_TEST_CA',
          tlsCertificate: 'SYNTHETIC_PUBLIC_TEST_CERT',
          tlsPrivateKey: 'SYNTHETIC_PUBLIC_TEST_KEY'
        }
      }
    }
  });
  const inputRoot = '/var/lib/gaia-machine-installations/' + id(6) + '/input',
    files: Array<Record<string, unknown>> = [];
  const file = (role: string, path: string, raw: Buffer, mutable = true, filesystemUuid = id(8)) => {
    const backendGroupRead = ['backend-configuration', 'backend-execution', 'backend-authority'].includes(role);
    files.push({
      role,
      path,
      filesystemUuid,
      bytes: raw.length,
      sha256: hash(raw),
      uid: 0,
      gid: backendGroupRead ? 10001 : 0,
      mode: backendGroupRead ? 0o440 : 0o600,
      rawBase64: raw.toString('base64'),
      mutable
    });
    return hash(raw);
  };
  const identitySha = file(
      'agent-identity',
      '/srv/data/machine-agent/identity/machine.json',
      encode(identity),
      true,
      id(7)
    ),
    assignmentSha = file(
      'agent-assignment',
      '/srv/data/machine-agent/identity/assignment.json',
      encode(assignment),
      true,
      id(7)
    );
  file('agent-configuration', inputRoot + '/config.json', encode(config));
  file('agent-service', inputRoot + '/service.json', encode(service));
  file('native-policy', inputRoot + '/native-capacity.json', nativePolicyRaw);
  file(
    'native-preparation-entered',
    inputRoot + '/native-capacity-preparation-entered.json',
    encode({ source: 'old entered' })
  );
  file('native-preparation-result', inputRoot + '/native-capacity-prepared.json', encode({ source: 'old prepared' }));
  file(
    'source-operation-history',
    '/srv/data/machine-agent/operations/' + id(10) + '.json',
    encode({ state: 'outcome_unknown' }),
    true,
    id(7)
  );
  file(
    'workspace-owner',
    '/srv/data/managed-workspaces/' + id(11) + '/owner.json',
    encode({ ...assignment, workspaceId: id(11) }),
    true,
    id(7)
  );
  file('backend-configuration', '/etc/gaia-recovery/backend/config.yaml', encode(validated));
  file(
    'backend-unit',
    '/etc/systemd/system/backend.service',
    Buffer.from('ExecStart=/opt/node /opt/backend/main.js\n'),
    false
  );
  file(
    'backend-software',
    '/opt/backend/package.json',
    encode({ name: '@gaia-framework/backend-core', version: 'test' }),
    false
  );
  const source = {
    assignment,
    bootId: id(12),
    publicKeySha256: hash(Buffer.from(identity.publicKey, 'utf8')),
    credentialEpoch: 1,
    computerRevision: 2,
    policy,
    registrationId: policy.id,
    registrationRowSha256: hash('registration'),
    identityStateSha256: identitySha,
    assignmentStateSha256: assignmentSha,
    configurationSha256: hash(encode(config)),
    software: {},
    native: { policy: nativePolicy, policySha256: nativeSha, serviceSha256: hash(encode(service)) },
    data: { mountpoint: '/srv/data', filesystemUuid: id(7), preservedRootSha256: hash('preserved') }
  };
  const originalRow = (value: Record<string, unknown>) => {
    const raw = Buffer.from(JSON.stringify(value));
    return { row: value, rawBase64: raw.toString('base64'), rowSha256: hash(raw) };
  };
  const computer = originalRow({
      id: assignment.computerId,
      userId: 'owner',
      assignmentGeneration: 1,
      revision: 2,
      status: 'ready'
    }),
    machine = originalRow({
      id: assignment.machineId,
      computerId: assignment.computerId,
      userId: 'owner',
      assignmentGeneration: 1,
      credentialEpoch: 1,
      publicKey: identity.publicKey
    }),
    operation = originalRow({ id: id(10), status: 'outcome_unknown', result: null }),
    sql = {
      computer,
      machine,
      registrations: [],
      policies: [],
      credentials: [],
      connections: [],
      heads: [],
      reservations: [],
      operations: [operation],
      routed: [],
      rows: [{}, {}, {}]
    };
  const baseline = {
    source,
    streamSha256: hash('wire'),
    physicalManifestSha256: hash('physical'),
    engine: {},
    indices: [],
    effects: [{ id: id(10), disposition: 'accepted-outcome-unknown' }],
    catalog: {
      immutableRelations: [{ sha256: hash('relations') }],
      immutableFileTrees: [{ sha256: hash('files') }],
      originalFileTrees: [{ sha256: hash('raw-files') }],
      filesystemPartitionPolicy: {},
      sourceKeyInventory: []
    },
    payload: {
      sql,
      slots: { authorityFiles: files, normalConfiguration: { validatedSha256: hash(JSON.stringify(validated)) } },
      native: { namespaces: { operations: [{ name: id(10) + '.json', state: 'outcome_unknown' }] } }
    }
  };
  const sourceRuntime = {
    version: 2,
    backend: {
      service: { ...assignment, serviceId: 'backend.service', instanceId: 'original' },
      record: {
        validated,
        origin: 'files',
        factory: 'createConfigServiceFromFiles',
        loadOptions: { basePath: '/etc/gaia-recovery/backend' },
        environment: []
      }
    }
  } as unknown as import('../deployment/RecoveryDeploymentPlan.js').RecoveryColdSourceRuntimeRecord;
  const ref = (name: string) => ({ path: '/etc/gaia/recovery/' + name, bytes: 32, sha256: hash(name) });

  return {
    operationId: id(1),
    baseline,
    sourceRuntime,
    selection: {
      version: 1 as const,
      profile: 'gaia-current-whole-deployment-transform-inputs-v1' as const,
      recipientEndpoint: 'wss://recipient.example.test/machine',
      recipientKey: ref('key'),
      recipientTls: ref('tls'),
      recipientBlobKey: ref('blob')
    },
    materials: {
      recipientKey: Buffer.from(recipientKey.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()),
      recipientTls: encode({ certificateChain: 'SYNTHETIC_TEST_CERT', privateKey: 'SYNTHETIC_TEST_KEY' }),
      recipientBlobKey: Buffer.from(Buffer.alloc(64, 2).toString('base64'))
    },
    authority: {
      recipientAccount: 'recipientacct',
      recipientReadOrigin: 'https://recipient-read.example.test',
      recipientCertificateSha256: hash('newcert'),
      recipientGeneration: 8,
      authority: { revision: 2, etag: '"original-head"', entrySha256: hash('authority') }
    }
  };
}

test('whole preparation produces actual deterministic bytes, preserves unknowns and cannot be a final executable plan', async () => {
  const { deriveCurrentWholeDeploymentPreparation, parseCurrentWholeDeploymentPreparation } =
      await import('../deployment/RecoveryDeploymentReconciliation.js'),
    input = await wholePreparationDataFixture(),
    original = structuredClone(input.baseline),
    result = deriveCurrentWholeDeploymentPreparation(input);
  assert.equal(result.finalMapReady, false);
  assert.equal(result.phase, 'deterministic-bytes-prepared-unadmitted');
  const backend = result.files.find(
    (file) => file.map.role === 'backend-configuration' && file.map.action === 'replace'
  )!;
  assert.deepEqual([backend.map.source!.uid, backend.map.source!.gid, backend.map.source!.mode], [0, 10001, 0o440]);
  assert.deepEqual([backend.map.target.uid, backend.map.target.gid, backend.map.target.mode], [0, 10001, 0o440]);
  const backendArchive = result.files.find(
    (file) => file.map.role === 'backend-configuration' && file.map.action === 'archive'
  )!;
  assert.deepEqual({ ...backendArchive.map.source!, path: backendArchive.map.target.path }, backendArchive.map.target);
  assert.equal(
    JSON.parse(Buffer.from(backend.payloadBase64!, 'base64').toString()).objectStorage.azure.recoveryOwned.generation,
    '8'
  );
  const wrongGeneration = await wholePreparationDataFixture();
  wrongGeneration.authority.recipientGeneration = 2;
  assert.throws(() => deriveCurrentWholeDeploymentPreparation(wrongGeneration), /supported source Azure mode/);
  assert.deepEqual(input.baseline, original);
  assert.equal(result.recipient.assignment.assignmentGeneration, 2);
  assert.equal(result.recipient.installationId, input.baseline.source.native.policy.installationId);
  const identity = result.files.find((file) => file.map.role === 'agent-identity' && file.map.action === 'replace')!;
  const parsed = JSON.parse(Buffer.from(identity.payloadBase64!, 'base64').toString());
  assert.equal(parsed.publicKey, result.recipient.publicKey);
  assert.equal(
    createHash('sha256').update(Buffer.from(identity.payloadBase64!, 'base64')).digest('hex'),
    identity.map.target.sha256
  );
  assert(result.files.some((file) => file.map.role === 'native-policy' && file.map.action === 'preserve'));
  assert(result.files.some((file) => file.map.role === 'native-policy' && file.map.action === 'archive'));
  assert(!result.files.some((file) => file.map.role === 'native-preparation-result' && file.map.action !== 'archive'));
  const unknown = result.sql.find((row) => row.relation === 'workspace_machine_operations')!;
  assert.equal(unknown.action, 'preserve');
  assert.deepEqual(unknown.changes, {});
  assert.equal(unknown.source!.row.status, 'outcome_unknown');
  for (const role of ['accepted-origin', 'pending-policy', 'backend-first-receipt']) {
    const record = result.files.find((file) => file.map.role === role)!;
    assert.equal(record.map.action, 'absent-until-accepted');
    assert.equal(record.payloadBase64, null);
    assert.equal(record.map.target.sha256, null);
  }
  const { ColdCurrentNativePlanSchema } = await import('@gaia-framework/workspace-machine-protocol');
  assert.equal(ColdCurrentNativePlanSchema.safeParse(result).success, false);
  assert.deepEqual(parseCurrentWholeDeploymentPreparation(Buffer.from(JSON.stringify(result) + '\n')), result);
  assert.throws(() => parseCurrentWholeDeploymentPreparation(Buffer.from(JSON.stringify(result, null, 2) + '\n')));
  for (const mutate of [
    (value: Record<string, unknown>) => Reflect.set(value, 'finalMapReady', true),
    (value: Record<string, unknown>) => Reflect.set(value.recipient as object, 'bootId', 'invented'),
    (value: Record<string, unknown>) => Reflect.set(value.backend as object, 'actualTargetExecutionObserved', true),
    (value: Record<string, unknown>) => Reflect.set(value, 'requiredOriginalRecipientFacts', [])
  ]) {
    const changed = JSON.parse(JSON.stringify(result)) as Record<string, unknown>;
    mutate(changed);
    assert.throws(() => parseCurrentWholeDeploymentPreparation(Buffer.from(JSON.stringify(changed) + '\n')));
  }
  assert.deepEqual(deriveCurrentWholeDeploymentPreparation(input), result);
});

test('whole preparation rejects source byte/census/owner mismatch and unsupported environment contributions', async () => {
  const { deriveCurrentWholeDeploymentPreparation } = await import('../deployment/RecoveryDeploymentReconciliation.js');
  for (const mutate of [
    (input: Awaited<ReturnType<typeof wholePreparationDataFixture>>) => {
      input.baseline.payload.slots.authorityFiles[0].sha256 = 'f'.repeat(64);
    },
    (input: Awaited<ReturnType<typeof wholePreparationDataFixture>>) => {
      input.baseline.payload.sql.rows.pop();
    },
    (input: Awaited<ReturnType<typeof wholePreparationDataFixture>>) => {
      input.baseline.source.native.policy.installationId = '00000000-0000-4000-8000-000000000099';
    },
    (input: Awaited<ReturnType<typeof wholePreparationDataFixture>>) => {
      input.selection.recipientEndpoint = 'wss://source.example.test/machine';
    },
    (input: Awaited<ReturnType<typeof wholePreparationDataFixture>>) => {
      Reflect.set(input.sourceRuntime.backend.record, 'environment', [{ name: 'GAIA_CONFIG', value: '{}' }]);
    }
  ]) {
    const input = await wholePreparationDataFixture();
    mutate(input);
    assert.throws(() => deriveCurrentWholeDeploymentPreparation(input));
  }
});

test('whole preparation compares the captured source public-key TEXT domain and refuses its actual private key', async () => {
  const { deriveCurrentWholeDeploymentPreparation } = await import('../deployment/RecoveryDeploymentReconciliation.js'),
    input = await wholePreparationDataFixture(),
    identity = input.baseline.payload.slots.authorityFiles.find((file) => file.role === 'agent-identity')!,
    stored = JSON.parse(Buffer.from(String(identity.rawBase64), 'base64').toString()) as { privateKey: string };
  input.materials.recipientKey = Buffer.from(stored.privateKey);
  assert.throws(() => deriveCurrentWholeDeploymentPreparation(input), /New recipient key must differ from source/);
});

test('whole preparation refuses a historical machine key from every captured raw, SPKI and PKCS8 domain', async () => {
  const { deriveCurrentWholeDeploymentPreparation } = await import('../deployment/RecoveryDeploymentReconciliation.js');
  for (const domain of ['raw32', 'spki', 'pkcs8'] as const) {
    const input = await wholePreparationDataFixture(),
      key = createPrivateKey(input.materials.recipientKey),
      publicKey = createPublicKey(key),
      hash = (raw: Buffer) => createHash('sha256').update(raw).digest('hex'),
      raw = publicKey.export({ format: 'jwk' }).x!;
    (input.baseline.catalog.sourceKeyInventory as unknown[]).push({
      origin: 'filesystem',
      identity: 'retained-historical-key',
      role: 'machine-signing',
      algorithm: domain === 'raw32' ? 'ed25519-raw32' : 'ed25519-pkcs8-der',
      publicKeySha256:
        domain === 'pkcs8'
          ? null
          : hash(
              domain === 'raw32' ? Buffer.from(raw, 'base64url') : publicKey.export({ format: 'der', type: 'spki' })
            ),
      secretMaterialSha256: domain === 'pkcs8' ? hash(key.export({ format: 'der', type: 'pkcs8' })) : null,
      keyringIdentitySha256: null
    });
    assert.throws(() => deriveCurrentWholeDeploymentPreparation(input), /every original source key domain/);
  }
});

test('whole preparation rejects fabricated original Q and publish objects before getters or effects', async () => {
  const producer = await import('../deployment/RecoveryDeploymentReconciliation.js'),
    host = await import('../deployment/RecoveryDeploymentHost.js');
  let accessed = false;
  const fake = new Proxy(
    {},
    {
      get() {
        accessed = true;
        throw new Error('caller getter');
      }
    }
  );
  await assert.rejects(
    producer.prepareOriginalCurrentWholeDeployment(
      fake as import('../deployment/RecoveryDeploymentHost.js').RecoveryOriginalCurrentSourceQ,
      fake as import('../authority/RecoveryColdSourceObserver.js').RecoveryCurrentSemanticSource
    )
  );
  await assert.rejects(
    host.withOriginalCurrentWholeTransformInputs(
      fake as import('../deployment/RecoveryDeploymentHost.js').RecoveryOriginalCurrentSourceQ,
      async () => {
        accessed = true;
      }
    )
  );
  const catalog = new RecoveryCatalogFiles(join(tmpdir(), 'forged-current-preparation-catalog'));
  await assert.rejects(
    catalog.withOriginalCurrentWholePreparation(
      fake as import('../deployment/RecoveryDeploymentHost.js').RecoveryOriginalCurrentSourceQ,
      fake as import('./RecoveryCatalogFiles.js').RecoveryCurrentWholePreparationResult,
      async () => {
        accessed = true;
      }
    )
  );
  assert.equal(accessed, false);
});

test('whole preparation carrier selection uses actual fixed Q codecs and refuses foreign roots or aliases', async () => {
  const observer = await import('../authority/RecoveryColdSourceObserver.js'),
    { createRequire } = await import('node:module');
  // Definitions only, from the SAME emitted collector library. No original
  // collector main, source program, child, network or filesystem function runs.
  const parse = new Function(
    'require',
    observer.recoveryColdSourceObserverLibrarySource().toString() + '\nreturn fixedProtectedSourceRoles;'
  )(createRequire(import.meta.url)) as (input: unknown, roots: unknown) => unknown;
  const roots = [
    { ordinal: 0, participant: 'azure-backend', filesystemUuid: '00000000-0000-4000-8000-000000000001' },
    { ordinal: 1, participant: 'execution', filesystemUuid: '00000000-0000-4000-8000-000000000002' }
  ];
  const carrier = (role: string, path: string) => ({
      role,
      rootOrdinal: 0,
      relativePath: path,
      bytes: 32,
      sha256: 'a'.repeat(64),
      unit: 'backend.service',
      entrypoint: '/opt/gaia/backend/main.js'
    }),
    input = {
      version: 1,
      profile: 'gaia-maintained-agent-retained-file-roles-v1',
      retainedData: { rootOrdinal: 1, filesystemUuid: roots[1].filesystemUuid, originalMountpoint: '/srv/data' },
      originalAgentConfiguration: {
        rootOrdinal: 1,
        relativePath: 'var/lib/gaia/input/config.json',
        bytes: 32,
        sha256: 'a'.repeat(64)
      },
      signedDistribution: {
        rootOrdinal: 1,
        descriptorRelativePath: 'public/release.json',
        signatureRelativePath: 'public/signature.json'
      },
      backendCarriers: [
        carrier('backend-software', 'opt/gaia/backend/package.json'),
        carrier('backend-unit', 'etc/systemd/system/backend.service')
      ]
    };
  assert.equal(parse(input, roots), input);
  for (const mutate of [
    (value: typeof input) => {
      value.backendCarriers[0].rootOrdinal = 1;
    },
    (value: typeof input) => {
      value.backendCarriers[0].unit = 'backend@slot.service';
    },
    (value: typeof input) => {
      value.backendCarriers[1].relativePath = value.backendCarriers[0].relativePath;
    },
    (value: typeof input) => {
      value.backendCarriers[0].entrypoint = '/opt/../foreign/main.js';
    },
    (value: typeof input) => {
      Reflect.set(value.backendCarriers[0], 'qualifiedByCaller', true);
    }
  ]) {
    const changed = structuredClone(input);
    mutate(changed);
    assert.throws(() => parse(changed, roots));
  }
});

test('whole preparation actual Q unit guard permits only its sole exact literal ExecStart', async () => {
  const observer = await import('../authority/RecoveryColdSourceObserver.js'),
    { createRequire } = await import('node:module'),
    validate = new Function(
      'require',
      observer.recoveryColdSourceObserverLibrarySource().toString() + '\nreturn assertCurrentBackendUnit;'
    )(createRequire(import.meta.url)) as (unit: string, argv: string[]) => void,
    argv = ['/opt/node', '/opt/backend/main.js'],
    unit = '[Service]\nExecStart=' + argv.join(' ') + '\n';
  assert.doesNotThrow(() => validate(unit, argv));
  for (const extra of [
    'ExecCondition=/opt/other',
    ' ExecStartPre=/opt/other',
    'ExecStop =/opt/other',
    '\tExecReload\t=/opt/other',
    'ExecStartPost=',
    'ExecStart=',
    'ExecStart=/opt/other'
  ])
    assert.throws(() => validate(unit + extra + '\n', argv), /UNIT_ENTRY_DIFFERS/);
  assert.throws(() => validate(' ExecStart=' + argv.join(' ') + '\n', argv), /UNIT_ENTRY_DIFFERS/);
});
