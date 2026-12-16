import { z } from 'zod';
import { verify, type Bundle } from 'sigstore';
import type { ReleaseGate } from '../../domain/ReleaseGate.js';
import { registryDocument, verifiedPublication } from '../PackageEvidence.js';
import { unverified, verified, type Read } from './GitHub.js';

type Target = Extract<ReleaseGate, { kind: 'provenance' }>;
const predicate = 'https://slsa.dev/provenance/v1';
const issuer = 'https://token.actions.githubusercontent.com';
const tags = z.record(z.string(), z.string());
const bundle = z.looseObject({
  dsseEnvelope: z.object({
    payload: z.string(),
    payloadType: z.literal('application/vnd.in-toto+json'),
    signatures: z.array(z.unknown()).length(1),
  }),
});
const document = z.object({
  attestations: z.array(z.object({ predicateType: z.string(), bundle: z.unknown() })).max(10),
});
const statement = z.object({
  _type: z.literal('https://in-toto.io/Statement/v1'),
  predicateType: z.literal(predicate),
  subject: z.tuple([z.object({ name: z.string(), digest: z.object({ sha512: z.string() }) })]),
  predicate: z.object({
    buildDefinition: z.object({
      buildType: z.literal('https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1'),
      externalParameters: z.object({
        workflow: z.object({
          path: z.string().regex(/^\.github\/workflows\/[A-Za-z0-9_. -]+\.ya?ml$/),
          ref: z.string().regex(/^refs\/(tags|heads)\//),
          repository: z.string(),
        }),
      }),
      internalParameters: z.object({ github: z.object({ repository_id: z.string() }) }),
      resolvedDependencies: z
        .array(z.object({ uri: z.string(), digest: z.object({ gitCommit: z.string() }) }))
        .length(1),
    }),
  }),
});

async function checkStatement(value: unknown, t: Target, id: number, integrity: string) {
  const data = bundle.parse(value);
  const envelope = statement.parse(
    JSON.parse(Buffer.from(data.dsseEnvelope.payload, 'base64').toString('utf8')),
  );
  const build = envelope.predicate.buildDefinition;
  const { repository, path, ref } = build.externalParameters.workflow;
  const dependency = build.resolvedDependencies[0];
  const subject = envelope.subject[0];
  if (
    repository.toLowerCase() !== 'https://github.com/' + t.repo.toLowerCase() ||
    build.internalParameters.github.repository_id !== String(id) ||
    dependency.uri !== 'git+' + repository + '@' + ref ||
    dependency.digest.gitCommit !== t.commit ||
    subject.name !== 'pkg:npm/' + t.coordinate.replace(/^@/, '%40') ||
    subject.digest.sha512 !== Buffer.from(integrity.slice(7), 'base64').toString('hex')
  )
    return false;

  // A payload alone is not proof. Check the certificate, timestamp, transparency log and
  // the workflow's SHA and repository extensions, then compare the complete SAN literally.
  const signer = await verify(value as Bundle, {
    certificateIssuer: issuer,
    certificateOIDs: {
      '1.3.6.1.4.1.57264.1.3': t.commit,
      '1.3.6.1.4.1.57264.1.5': repository.slice('https://github.com/'.length),
      '1.3.6.1.4.1.57264.1.6': ref,
    },
    tlogThreshold: 1,
    ctLogThreshold: 1,
    retry: 0,
    timeout: 5000,
  });
  return signer.identity?.subjectAlternativeName === repository + '/' + path + '@' + ref;
}

export async function verifyProvenance(t: Target, read: Read, signal: AbortSignal) {
  const stop = () =>
    unverified('Could not verify the public npm release, signed GitHub build and exact commit together.');
  try {
    const metadata = await read('', z.object({ id: z.int().positive(), full_name: z.string() }));
    if (metadata.full_name.toLowerCase() !== t.repo.toLowerCase()) return stop();
    const at = t.coordinate.lastIndexOf('@');
    const name = t.coordinate.slice(0, at);
    const version = t.coordinate.slice(at + 1);
    const current = async () =>
      tags.parse(await registryDocument('-/package/' + encodeURIComponent(name) + '/dist-tags', signal))[
        t.distTag
      ] === version;
    if (!(await current()))
      return unverified('The requested npm distribution tag does not select this exact version.');
    const file = await verifiedPublication('npm ' + t.coordinate, signal);
    if (!file.done || !file.published.dist.integrity.startsWith('sha512-')) return stop();
    const url = '-/npm/v1/attestations/' + name.replace('/', '%2f') + '@' + version;
    const records = document
      .parse(await registryDocument(url, signal))
      .attestations.filter((a) => a.predicateType === predicate);
    if (
      records.length !== 1 ||
      !(await checkStatement(records[0].bundle, t, metadata.id, file.published.dist.integrity))
    )
      return stop();
    signal.throwIfAborted();
    if (!(await current())) return stop();
    return verified(
      'Verified ' +
        t.coordinate +
        ' on ' +
        t.distTag +
        ' against signed GitHub provenance for ' +
        t.repo +
        ' at ' +
        t.commit +
        ' and the downloaded tarball ' +
        file.published.dist.integrity +
        '.',
    );
  } catch {
    signal.throwIfAborted();
    return stop();
  }
}
