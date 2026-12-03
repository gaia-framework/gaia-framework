#!/usr/bin/env node
import { constants, type BigIntStats } from 'node:fs';
import { open, lstat, realpath, type FileHandle } from 'node:fs/promises';
import { dirname, posix } from 'node:path';
import { createHash, X509Certificate, createPrivateKey, createPublicKey } from 'node:crypto';
import { isIP } from 'node:net';
import type { RecoveryColdAuthorityProtectedInput } from './deployment/RecoveryDeploymentPlan.js';
import type { RecoveryBoundFile, RecoveryHeldDirectory } from './bundle/RecoveryPrivateFiles.js';
import type {
  ColdOriginalCertificate,
  ColdPrincipalPurpose,
  RecoveryAzureColdControl,
  RecoveryColdNonadmittingSourceEnrollment
} from './azure/RecoveryAzureColdControl.js';
import type {
  RecoveryColdMachineBootstrapAuthority,
  RecoveryColdMachineAuthority
} from './authority/RecoveryColdMachineAuthority.js';
import type {
  RecoveryColdAuthorityInputs,
  RecoveryOriginalCurrentColdBase
} from './deployment/RecoveryDeploymentHost.js';

const STARTUP = '/etc/gaia/recovery/cold-authority.json';
const PRINCIPALS = ['fence', 'snapshotCapture', 'snapshotRead', 'authority'] as const;
interface InputReference {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}
interface ColdAuthorityBootstrapStartup {
  readonly version: 2;
  readonly role: 'independent-cold-authority-initial-source-enrollment';
  readonly captureInstruction?: InputReference;
  readonly bootstrapEnrollment: InputReference;
  readonly staticEnrollment: Readonly<RecoveryColdAuthorityProtectedInput>;
  readonly sourceRuntimeDirectory: Readonly<{ path: string; device: string; inode: string }>;
  readonly store: Readonly<{ root: string; device: string; inode: string; ledgerDirectory: string }>;
  readonly catalogDirectory: string;
  readonly certificates: Readonly<Record<ColdPrincipalPurpose, InputReference>>;
  readonly issuerKey: InputReference;
  readonly tls: Readonly<{ ca: InputReference; server: InputReference }>;
  readonly listen: Readonly<{ writerAddress: string; deliveryAddress: string; issuerAddress: string }>;
}
interface OriginalInput {
  readonly path: string;
  opening?: Promise<FileHandle>;
  file?: FileHandle;
  original?: RecoveryBoundFile;
}
interface StartupOwner {
  readonly originals: OriginalInput[];
  readonly keeper: ReturnType<typeof setInterval>;
  first?: { actual: unknown };
  runtimeDirectoryOpening?: Promise<RecoveryHeldDirectory>;
  runtimeDirectory?: RecoveryHeldDirectory;
  catalogDirectoryOpening?: Promise<RecoveryHeldDirectory>;
  catalogDirectory?: RecoveryHeldDirectory;
  bootstrapOpening?: Promise<RecoveryColdMachineBootstrapAuthority>;
  bootstrap?: RecoveryColdMachineBootstrapAuthority;
  enrollmentOpening?: Promise<RecoveryColdNonadmittingSourceEnrollment>;
  enrollmentOwner?: RecoveryColdNonadmittingSourceEnrollment;
  baseOpening?: Promise<RecoveryOriginalCurrentColdBase>;
  base?: RecoveryOriginalCurrentColdBase;
  controlOpening?: Promise<RecoveryAzureColdControl>;
  control?: RecoveryAzureColdControl;
  handover?: Promise<RecoveryColdMachineAuthority>;
}
const originalOwners = new Set<StartupOwner>();
type OriginalWholeMaterials = NonNullable<RecoveryColdAuthorityInputs['wholeTransformMaterials']>;
type OriginalWholeMaterial = Readonly<{ file: FileHandle; binding: RecoveryBoundFile; path: string }>;
const originalWholeMaterials = new WeakMap<
  OriginalWholeMaterials,
  {
    owner: StartupOwner;
    entries: readonly (readonly [
      import('./deployment/RecoveryDeploymentPlan.js').CurrentWholeTransformMaterialRole,
      OriginalWholeMaterial
    ])[];
  }
>();
/** Assertion only. There is deliberately no public material-loan constructor. */
export async function assertOriginalWholeTransformStartupMaterials(materials: OriginalWholeMaterials): Promise<void> {
  const original = originalWholeMaterials.get(materials);
  requireInput(
    original && originalOwners.has(original.owner),
    'SAME original StartupOwner material inputs before getters'
  );
  await assertOriginalInputs(original.owner);
  requireInput(
    materials.size === original.entries.length &&
      original.entries.every(([role, value]) => materials.get(role) === value),
    'Original pre-FIRST material map was changed'
  );
}

function requireInput(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function path(value: unknown): string {
  requireInput(
    typeof value === 'string' &&
      posix.isAbsolute(value) &&
      posix.normalize(value) === value &&
      value !== '/' &&
      // eslint-disable-next-line no-control-regex -- Reject control characters in protected paths.
      !/[\x00-\x1f\x7f\\]/.test(value) &&
      Buffer.byteLength(value) <= 2048,
    'Canonical protected independent-A path required'
  );
  return value;
}

export async function parseInitialColdAuthorityStartup(
  value: unknown
): Promise<Readonly<ColdAuthorityBootstrapStartup>> {
  const { deploymentRecord, deploymentDigest, parseRecoveryColdAuthorityProtectedInput } =
    await import('./deployment/RecoveryDeploymentPlan.js');
  const optional =
    value !== null && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'captureInstruction');
  const row = deploymentRecord(value, [
    ...(optional ? ['captureInstruction'] : []),
    'version',
    'role',
    'bootstrapEnrollment',
    'staticEnrollment',
    'sourceRuntimeDirectory',
    'store',
    'catalogDirectory',
    'certificates',
    'issuerKey',
    'tls',
    'listen'
  ]);
  requireInput(
    row.version === 2 && row.role === 'independent-cold-authority-initial-source-enrollment',
    'Exact initial NONADMITTING V2 mode required'
  );
  const ref = (value: unknown, maximum = 65536): InputReference => {
    const r = deploymentRecord(value, ['path', 'sha256', 'bytes']);
    requireInput(
      Number.isSafeInteger(r.bytes) && Number(r.bytes) > 0 && Number(r.bytes) <= maximum,
      'Bounded protected reference required'
    );
    return Object.freeze({ path: path(r.path), sha256: deploymentDigest(r.sha256), bytes: Number(r.bytes) });
  };
  const captureInstruction = optional ? ref(row.captureInstruction) : undefined;
  const bootstrapEnrollment = ref(row.bootstrapEnrollment, 262144),
    staticEnrollment = parseRecoveryColdAuthorityProtectedInput(row.staticEnrollment),
    directory = deploymentRecord(row.sourceRuntimeDirectory, ['path', 'device', 'inode']),
    store = deploymentRecord(row.store, ['root', 'device', 'inode', 'ledgerDirectory']),
    certs = deploymentRecord(row.certificates, PRINCIPALS),
    tls = deploymentRecord(row.tls, ['ca', 'server']),
    listen = deploymentRecord(row.listen, ['writerAddress', 'deliveryAddress', 'issuerAddress']);
  requireInput(staticEnrollment.bytes <= 262144, 'Complete protected static enrollment must fit256KiB');
  for (const original of [directory, store])
    for (const n of ['device', 'inode'])
      requireInput(
        typeof original[n] === 'string' && /^(0|[1-9]\d{0,31})$/.test(original[n] as string),
        'Actual directory identity required'
      );
  for (const n of ['writerAddress', 'deliveryAddress', 'issuerAddress'])
    requireInput(
      typeof listen[n] === 'string' && isIP(listen[n] as string) === 4 && listen[n] !== '0.0.0.0',
      'Explicit A IPv4 interface required'
    );
  const certificates = Object.freeze(
      Object.fromEntries(PRINCIPALS.map((n) => [n, ref(certs[n])])) as Record<ColdPrincipalPurpose, InputReference>
    ),
    issuerKey = ref(row.issuerKey),
    tlsInputs = Object.freeze({ ca: ref(tls.ca), server: ref(tls.server) }),
    storeInput = Object.freeze({
      root: path(store.root),
      device: store.device as string,
      inode: store.inode as string,
      ledgerDirectory: path(store.ledgerDirectory)
    }),
    catalogDirectory = path(row.catalogDirectory),
    sourceRuntimeDirectory = Object.freeze({
      path: path(directory.path),
      device: directory.device as string,
      inode: directory.inode as string
    }),
    refs = [
      ...(captureInstruction ? [captureInstruction] : []),
      bootstrapEnrollment,
      { path: staticEnrollment.reference.path },
      ...Object.values(certificates),
      issuerKey,
      tlsInputs.ca,
      tlsInputs.server
    ],
    roots = [storeInput.root, storeInput.ledgerDirectory, catalogDirectory, sourceRuntimeDirectory.path];
  requireInput(new Set(refs.map((r) => r.path)).size === refs.length, 'Original protected references must be distinct');
  requireInput(
    new Set(roots).size === roots.length &&
      !roots.some((a, i) => roots.some((b, j) => i !== j && (a.startsWith(b + '/') || b.startsWith(a + '/')))),
    'Independent roots must be disjoint'
  );
  requireInput(
    refs.every((r) => !roots.some((root) => r.path === root || r.path.startsWith(root + '/'))),
    'Protected originals cannot alias mutable roots'
  );

  return Object.freeze({
    version: 2,
    role: 'independent-cold-authority-initial-source-enrollment',
    bootstrapEnrollment,
    staticEnrollment,
    sourceRuntimeDirectory,
    store: storeInput,
    catalogDirectory,
    certificates,
    issuerKey,
    tls: tlsInputs,
    listen: Object.freeze({
      writerAddress: listen.writerAddress as string,
      deliveryAddress: listen.deliveryAddress as string,
      issuerAddress: listen.issuerAddress as string
    }),
    ...(captureInstruction ? { captureInstruction } : {})
  });
}

function fingerprint(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs, stat.mode, stat.nlink, stat.uid, stat.gid].join(
    ':'
  );
}

async function protectedAncestors(file: string): Promise<void> {
  let at = dirname(file);
  for (;;) {
    const stat = await lstat(at, { bigint: true });
    requireInput(
      stat.isDirectory() &&
        !stat.isSymbolicLink() &&
        stat.uid === 0n &&
        (stat.mode & 0o022n) === 0n &&
        (await realpath(at)) === at,
      'Independent A input ancestor is replaceable or foreign'
    );
    const parent = dirname(at);
    if (parent === at) {
      return;
    }
    at = parent;
  }
}

async function readOriginal(
  owner: StartupOwner,
  expected: InputReference
): Promise<{ bytes: Buffer; original: OriginalInput }> {
  const original: OriginalInput = { path: expected.path };
  owner.originals.push(original);
  await protectedAncestors(expected.path);
  const named = await lstat(expected.path, { bigint: true });
  requireInput(
    named.isFile() &&
      !named.isSymbolicLink() &&
      named.uid === 0n &&
      named.nlink === 1n &&
      (named.mode & 0o777n) === 0o400n &&
      named.size === BigInt(expected.bytes) &&
      (await realpath(expected.path)) === expected.path,
    'Fixed input must be original root-owned0400, single-link, bounded and canonical'
  );
  original.opening = open(expected.path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const file = await original.opening;
  original.file = file; // Keep returned actual before metadata/hash/parse.
  const held = await file.stat({ bigint: true });
  requireInput(fingerprint(named) === fingerprint(held), 'Opened original independent input differs');
  const bytes = Buffer.alloc(expected.bytes);
  let offset = 0;
  while (offset < bytes.length) {
    const read = await file.read(bytes, offset, bytes.length - offset, offset);
    requireInput(
      read.bytesRead > 0 && read.bytesRead <= bytes.length - offset,
      'Original independent input is truncated'
    );
    offset += read.bytesRead;
  }
  requireInput(
    (await file.read(Buffer.alloc(1), 0, 1, offset)).bytesRead === 0 &&
      createHash('sha256').update(bytes).digest('hex') === expected.sha256,
    'Original independent input EOF/hash differs'
  );
  const { bindPrivateFile } = await import('./bundle/RecoveryPrivateFiles.js');
  original.original = await bindPrivateFile(file, { bytes: expected.bytes, sha256: expected.sha256 });
  requireInput(
    fingerprint(await lstat(expected.path, { bigint: true })) === fingerprint(named),
    'Named original input changed'
  );
  await protectedAncestors(expected.path);
  return { bytes, original };
}

async function readText(owner: StartupOwner, reference: InputReference): Promise<string> {
  const actual = await readOriginal(owner, reference);
  return new TextDecoder('utf-8', { fatal: true }).decode(actual.bytes);
}

async function assertOriginalInputs(owner: StartupOwner): Promise<void> {
  const { assertBoundPrivateFile, assertRecoveryDirectory } = await import('./bundle/RecoveryPrivateFiles.js');
  for (const original of owner.originals) {
    requireInput(original.file && original.original, 'Unreturned original protected input acquisition remains unknown');
    await assertBoundPrivateFile(original.file, original.original);
    requireInput(
      fingerprint(await lstat(original.path, { bigint: true })) === fingerprint(original.original.stat),
      'Original protected independent input was replaced'
    );
    await protectedAncestors(original.path);
  }
  if (owner.runtimeDirectory) await assertRecoveryDirectory(owner.runtimeDirectory);
  if (owner.catalogDirectory) await assertRecoveryDirectory(owner.catalogDirectory);
}

function startupReference(bytes: Buffer): InputReference {
  requireInput(bytes.length > 0 && bytes.length <= 65536, 'Bounded fixed protected A startup file required');
  return { path: STARTUP, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

async function runOriginalInitialColdAuthority(
  owner: StartupOwner,
  startup: Readonly<ColdAuthorityBootstrapStartup>
): Promise<never> {
  const host = await import('./deployment/RecoveryDeploymentHost.js');
  const { bindRecoveryDirectory, assertRecoveryDirectory } = await import('./bundle/RecoveryPrivateFiles.js');
  const { RecoveryColdNonadmittingSourceEnrollment, RecoveryAzureColdControl } =
    await import('./azure/RecoveryAzureColdControl.js');
  const {
    RecoveryColdMachineBootstrapAuthority,
    withOriginalColdUploadedSourceConfiguration,
    withOriginalColdSourceEnrollmentAdministration,
    completeOriginalColdSourceEnrollmentAdministration
  } = await import('./authority/RecoveryColdMachineAuthority.js');
  const { RecoveryCatalogFiles } = await import('./catalog/RecoveryCatalogFiles.js');
  const {
    parseRecoveryColdIssuerBootstrapEnrollmentV2,
    parseRecoveryColdEnrollmentStatic,
    parseCurrentColdCaptureInstruction,
    CURRENT_WHOLE_TRANSFORM_MATERIAL_ROLES
  } = await import('./deployment/RecoveryDeploymentPlan.js');
  const {
    withOriginalRecoveryColdSourceRuntimeMaterializationInput,
    withOriginalRecoveryColdMaterializedSourceRuntime
  } = host;
  requireInput(process.getgid?.() === 0, 'Initial source-runtime owner requires actual independent root group');
  const bootstrapText = await readText(owner, startup.bootstrapEnrollment),
    bootstrapEnrollment = parseRecoveryColdIssuerBootstrapEnrollmentV2(JSON.parse(bootstrapText)),
    staticText = await readText(owner, {
      path: startup.staticEnrollment.reference.path,
      sha256: startup.staticEnrollment.reference.sha256,
      bytes: startup.staticEnrollment.bytes
    }),
    enrollment = parseRecoveryColdEnrollmentStatic(JSON.parse(staticText));
  requireInput(
    JSON.stringify(bootstrapEnrollment) + '\n' === bootstrapText && JSON.stringify(enrollment) + '\n' === staticText,
    'Initial protected enrollment bytes must be canonical JSON+ONE LF'
  );
  const staticOriginal = owner.originals.at(-1)!;
  requireInput(staticOriginal.file && staticOriginal.original, 'Actual independently protected static input required');
  const staticStat = await staticOriginal.file.stat({ bigint: true });
  for (const key of ['dev', 'ino', 'ctimeNs', 'mtimeNs'] as const)
    requireInput(
      staticStat[key].toString() === startup.staticEnrollment.original[key],
      'Original protected static enrollment native identity differs'
    );
  requireInput(
    staticStat.gid === 0n &&
      enrollment.deploymentId === bootstrapEnrollment.deploymentId &&
      enrollment.normalIo.enrollmentId === bootstrapEnrollment.enrollmentId &&
      enrollment.sourceVm.vmId === bootstrapEnrollment.sourceVmId &&
      enrollment.sourceDatabaseProfile === bootstrapEnrollment.sourceDatabaseProfile &&
      JSON.stringify(enrollment.currentIssuer) === JSON.stringify(bootstrapEnrollment.currentIssuer),
    'Original bootstrap/static deployment/issuer association differs'
  );
  let captureInputs: Pick<
    RecoveryColdAuthorityInputs,
    'captureInstruction' | 'captureKey' | 'sourceQCredential' | 'sourceQKnownHosts' | 'wholeTransformMaterials'
  > = {};
  if (startup.captureInstruction) {
    const held = await readOriginal(owner, startup.captureInstruction),
      instruction = parseCurrentColdCaptureInstruction(held.bytes);
    requireInput(
      held.original.file && held.original.original,
      'Actual original protected capture instruction required'
    );
    const captureKey = await readOriginal(owner, instruction.outputs.key);
    requireInput(
      captureKey.original.file && captureKey.original.original,
      'Actual independently escrowed capture key required'
    );
    const roots = [
      startup.store.root,
      startup.store.ledgerDirectory,
      startup.catalogDirectory,
      startup.sourceRuntimeDirectory.path,
      instruction.outputs.sourceDirectory.path,
      instruction.outputs.receiptDirectory.path,
      instruction.outputs.ciphertextDirectory.path,
      instruction.execution.transferDirectory.path,
      instruction.execution.host.receiptDirectory.path,
      ...(instruction.inspection ? [instruction.inspection.host.receiptDirectory.path] : [])
    ];
    requireInput(
      new Set(roots).size === roots.length &&
        !roots.some((a, i) => roots.some((b, j) => i !== j && (a.startsWith(b + '/') || b.startsWith(a + '/')))),
      'Capture output roots must be disjoint from original A/catalog/runtime roots'
    );
    const refs = [
      ...owner.originals.map((row) => row.path),
      startup.issuerKey.path,
      ...Object.values(startup.certificates).map((row) => row.path),
      startup.tls.ca.path,
      startup.tls.server.path,
      instruction.execution.host.credential.path,
      instruction.execution.host.knownHosts.path,
      ...(instruction.inspection
        ? [instruction.inspection.host.credential.path, instruction.inspection.host.knownHosts.path]
        : [])
    ];
    requireInput(
      new Set(refs).size === refs.length &&
        refs.every((ref) => !roots.some((root) => ref === root || ref.startsWith(root + '/'))),
      'Original capture and A inputs must be distinct and outside all mutable roots'
    );
    let qInputs: Pick<RecoveryColdAuthorityInputs, 'sourceQCredential' | 'sourceQKnownHosts'> = {};
    if (instruction.inspection) {
      const credential = await readOriginal(owner, instruction.inspection.host.credential),
        known = await readOriginal(owner, instruction.inspection.host.knownHosts);
      requireInput(
        credential.original.file && credential.original.original && known.original.file && known.original.original,
        'Actual original source-Q transport inputs required'
      );
      qInputs = {
        sourceQCredential: Object.freeze({
          file: credential.original.file,
          binding: credential.original.original,
          path: credential.original.path
        }),
        sourceQKnownHosts: Object.freeze({
          file: known.original.file,
          binding: known.original.original,
          path: known.original.path
        })
      };
    }
    const wholeTransformMaterials = new Map<
      import('./deployment/RecoveryDeploymentPlan.js').CurrentWholeTransformMaterialRole,
      Readonly<{ file: FileHandle; binding: RecoveryBoundFile; path: string }>
    >();
    if (instruction.transformation)
      for (const role of CURRENT_WHOLE_TRANSFORM_MATERIAL_ROLES) {
        const selected = instruction.transformation[role];
        requireInput(
          !refs.includes(selected.path) &&
            !roots.some((root) => selected.path === root || selected.path.startsWith(root + '/')),
          'Transform material must be a distinct protected original outside every mutable output'
        );
        const original = await readOriginal(owner, selected);
        requireInput(
          original.original.file && original.original.original,
          'SAME actual protected transform material FD required before FIRST'
        );
        wholeTransformMaterials.set(
          role,
          Object.freeze({
            file: original.original.file,
            binding: original.original.original,
            path: original.original.path
          })
        );
      }
    if (instruction.transformation) {
      originalWholeMaterials.set(wholeTransformMaterials, {
        owner,
        entries: Object.freeze([...wholeTransformMaterials])
      });
      await assertOriginalWholeTransformStartupMaterials(wholeTransformMaterials);
    }
    captureInputs = Object.freeze({
      ...qInputs,
      ...(instruction.transformation ? { wholeTransformMaterials } : {}),
      captureInstruction: Object.freeze({
        file: held.original.file,
        binding: held.original.original,
        path: held.original.path
      }),
      captureKey: Object.freeze({
        file: captureKey.original.file,
        binding: captureKey.original.original,
        path: captureKey.original.path
      })
    });
  }
  const certificates = {} as Record<ColdPrincipalPurpose, ColdOriginalCertificate>;
  for (const purpose of PRINCIPALS) {
    const input = await readOriginal(owner, startup.certificates[purpose]),
      approved = enrollment.principalCertificates[purpose];
    requireInput(
      input.original.file &&
        input.original.original &&
        startup.certificates[purpose].sha256 === approved.materialSha256,
      'Initial actual explicit certificate differs from independent static enrollment'
    );
    certificates[purpose] = Object.freeze({
      tenantId: enrollment.tenantId,
      principalId: purpose === 'authority' ? enrollment.authority.principalId : enrollment.principals[purpose],
      clientId: approved.clientId,
      certificateSha256: approved.certificateSha256,
      file: input.original.file,
      binding: input.original.original
    });
  }
  const issuer = await readOriginal(owner, startup.issuerKey),
    ca = await readText(owner, startup.tls.ca),
    server = await readText(owner, startup.tls.server);
  requireInput(issuer.original.file && issuer.original.original, 'Initial original issuer signing file unavailable');
  const leafText = server.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
  requireInput(leafText && leafText.length > 0, 'Explicit initial issuer TLS leaf required');
  const leaf = new X509Certificate(leafText[0]),
    key = createPrivateKey(server);
  requireInput(
    createHash('sha256').update(leaf.raw).digest('hex') === bootstrapEnrollment.currentIssuer.serverCertificateSha256 &&
      createPublicKey(key)
        .export({ type: 'spki', format: 'der' })
        .equals(leaf.publicKey.export({ type: 'spki', format: 'der' })),
    'Initial original TLS leaf/key differs from independent enrollment'
  );
  const tls = Object.freeze({ ca, cert: server, key: server }),
    directoryInput = startup.sourceRuntimeDirectory;
  await protectedAncestors(startup.catalogDirectory + '/original-catalog-entry');
  owner.catalogDirectoryOpening = bindRecoveryDirectory(startup.catalogDirectory);
  const catalogDirectory = await owner.catalogDirectoryOpening;
  owner.catalogDirectory = catalogDirectory;
  await assertRecoveryDirectory(catalogDirectory);
  requireInput(
    catalogDirectory.original.uid === 0n &&
      catalogDirectory.original.gid === 0n &&
      (catalogDirectory.original.mode & 0o7777n) === 0o700n,
    'Actual original root0700 Catalog required'
  );
  const catalog = new RecoveryCatalogFiles(catalogDirectory.path, catalogDirectory);
  await protectedAncestors(directoryInput.path + '/original-runtime-input');
  const named = await lstat(directoryInput.path, { bigint: true });
  requireInput(
    named.isDirectory() &&
      !named.isSymbolicLink() &&
      named.uid === 0n &&
      named.gid === 0n &&
      (named.mode & 0o7777n) === 0o700n &&
      named.dev.toString() === directoryInput.device &&
      named.ino.toString() === directoryInput.inode,
    'Actual independently enrolled existing root0700 source-runtime directory required'
  );
  owner.runtimeDirectoryOpening = bindRecoveryDirectory(directoryInput.path);
  const directory = await owner.runtimeDirectoryOpening;
  owner.runtimeDirectory = directory;
  requireInput(
    directory.original.dev === named.dev && directory.original.ino === named.ino,
    'Original runtime directory changed before acquisition'
  );
  await assertRecoveryDirectory(directory);
  await assertOriginalInputs(owner);
  owner.bootstrapOpening = RecoveryColdMachineBootstrapAuthority.openInitialSourceEnrollment(
    bootstrapEnrollment,
    Object.freeze({ file: issuer.original.file, binding: issuer.original.original }),
    Object.freeze({ address: startup.listen.issuerAddress, tls }),
    catalog
  );
  const bootstrap = await owner.bootstrapOpening;
  owner.bootstrap = bootstrap;
  // The listener above has only fixed source challenge/upload and authenticated administration.
  // No ACTIVE Control/Blob/DB/source-cut/recipient/Run object exists before this genuine bridge.
  return await withOriginalColdUploadedSourceConfiguration(bootstrap, (upload) =>
    withOriginalColdSourceEnrollmentAdministration(bootstrap, upload, (administration) =>
      withOriginalRecoveryColdSourceRuntimeMaterializationInput(
        administration,
        startup.staticEnrollment,
        async (materialization) => {
          requireInput(
            JSON.stringify(materialization.enrollment) === JSON.stringify(enrollment),
            'Actual independent materialization static enrollment changed'
          );
          owner.enrollmentOpening = RecoveryColdNonadmittingSourceEnrollment.open(
            materialization,
            certificates.authority,
            catalog
          );
          const nonadmitting = await owner.enrollmentOpening;
          owner.enrollmentOwner = nonadmitting;
          const pending = await nonadmitting.createOriginalPending();
          return await withOriginalRecoveryColdMaterializedSourceRuntime(
            pending,
            materialization,
            directory,
            async (sourceRuntime) => {
              const result = await nonadmitting.activateOriginal(sourceRuntime);
              // This awaits original admin HTTP/socket closure and fixed external Catalog publication.
              const completion = await completeOriginalColdSourceEnrollmentAdministration(
                bootstrap,
                administration,
                materialization,
                result
              );
              await assertOriginalInputs(owner);
              await assertRecoveryDirectory(directory);
              const input: RecoveryColdAuthorityInputs = Object.freeze({
                ...captureInputs,
                admissionCatalog: catalog,
                certificates: Object.freeze(certificates),
                sourceRuntimeInput: Object.freeze({ file: sourceRuntime.file, binding: sourceRuntime.binding }),
                issuerKey: Object.freeze({ file: issuer.original.file!, binding: issuer.original.original! }),
                issuerListen: Object.freeze({ address: startup.listen.issuerAddress, tls }),
                blobListen: Object.freeze({
                  writerAddress: startup.listen.writerAddress,
                  deliveryAddress: startup.listen.deliveryAddress,
                  tls
                })
              });
              owner.baseOpening = host.openOriginalCurrentColdEnrolledBase(
                input,
                bootstrap,
                upload,
                completion,
                nonadmitting
              );
              const base = await owner.baseOpening;
              owner.base = base;
              owner.controlOpening = RecoveryAzureColdControl.openOriginalCurrentBase(base);
              const control = await owner.controlOpening;
              owner.control = control;
              owner.handover = host.completeOriginalCurrentColdBaseHandover(base, control);
              await owner.handover;
              await host.assertOriginalCurrentColdBase(base);
              await assertOriginalInputs(owner);
              await assertRecoveryDirectory(directory);
              // Source FIRST is now genuinely active on the SAME original listener/input lifetime.
              // Same original A process owns normal source I/O before the optional,
              // independently protected fixed-time physical/source Q capture and
              // optional deterministic preparation. Neither creates R/admission custody.
              await control.openOriginalCurrentSourceRole();
              const { AzureBlobRecoveryWriter } = await import('./azure/AzureBlobRecoveryWriter.js');
              const active = await host.readOriginalCurrentColdBase(base);
              const writer = await AzureBlobRecoveryWriter.open(active.originalEnrollment, control, input.blobListen);
              if (startup.captureInstruction) {
                const captured = await host.captureOriginalCurrentColdPhysical(base, control, writer);
                await assertOriginalInputs(owner);
                await assertRecoveryDirectory(directory);
                await new Promise<void>((resolve, reject) =>
                  process.stdout.write(JSON.stringify(captured) + '\n', (error) => (error ? reject(error) : resolve()))
                );
              }
              // Keep the SAME FIRST/control/input owner. The bounded result does not
              // release sources, mint R custody, or reinterpret an original unknown.

              return await new Promise<never>(() => {});
            }
          );
        }
      )
    )
  );
}

/** Effectful entry only. All input opens are fixed root-protected originals. Unknown work remains held. */
export async function runOriginalColdAuthority(): Promise<never> {
  requireInput(
    process.platform === 'linux' && process.getuid?.() === 0 && process.getgid?.() === 0,
    'Independent A requires explicit Linux root'
  );
  const owner: StartupOwner = {
    originals: [],
    keeper: setInterval(() => {
      void owner.originals.length;
    }, 250)
  };
  originalOwners.add(owner);
  try {
    await protectedAncestors(STARTUP);
    const stat = await lstat(STARTUP, { bigint: true });
    requireInput(
      stat.isFile() &&
        !stat.isSymbolicLink() &&
        stat.uid === 0n &&
        stat.gid === 0n &&
        stat.nlink === 1n &&
        (stat.mode & 0o7777n) === 0o400n &&
        stat.size > 0n &&
        stat.size <= 65536n,
      'Fixed original root0400 startup required'
    );
    const original: OriginalInput = { path: STARTUP };
    owner.originals.push(original);
    original.opening = open(STARTUP, constants.O_RDONLY | constants.O_NOFOLLOW);
    const file = await original.opening;
    original.file = file;
    requireInput(
      fingerprint(await file.stat({ bigint: true })) === fingerprint(stat),
      'Original startup inode differs'
    );
    const bytes = Buffer.alloc(Number(stat.size));
    let at = 0;
    while (at < bytes.length) {
      const read = await file.read(bytes, at, bytes.length - at, at);
      requireInput(read.bytesRead > 0, 'Original startup truncated');
      at += read.bytesRead;
    }
    requireInput((await file.read(Buffer.alloc(1), 0, 1, at)).bytesRead === 0, 'Original startup has extra bytes');
    const { bindPrivateFile } = await import('./bundle/RecoveryPrivateFiles.js');
    original.original = await bindPrivateFile(file, startupReference(bytes));
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      value: unknown = JSON.parse(text);
    await assertOriginalInputs(owner);
    if (value && typeof value === 'object' && Reflect.get(value, 'version') === 2) {
      const startup = await parseInitialColdAuthorityStartup(value);
      requireInput(JSON.stringify(startup) + '\n' === text, 'Canonical closed V2 startup required');
      return await runOriginalInitialColdAuthority(owner, startup);
    }
    const host = await import('./deployment/RecoveryDeploymentHost.js'),
      { parseCurrentColdAuthorityStartup } = await import('./deployment/RecoveryDeploymentPlan.js');
    const startup = parseCurrentColdAuthorityStartup(bytes);
    requireInput(JSON.stringify(startup) + '\n' === text, 'Canonical explicit current-read startup required');
    const loan = await host.openOriginalCurrentColdAuthorityInputs();
    const { RecoveryAzureColdControl } = await import('./azure/RecoveryAzureColdControl.js');
    const { RecoveryColdMachineAuthority } = await import('./authority/RecoveryColdMachineAuthority.js');
    const control = await RecoveryAzureColdControl.openOriginalCurrentRead(loan);
    await RecoveryColdMachineAuthority.openOriginalCurrentRead(control, loan);
    await assertOriginalInputs(owner);
    return await new Promise<never>(() => {});
  } catch (error_) {
    owner.first ??= { actual: error_ };
    return await new Promise<never>(() => {});
  }
}
export const COLD_AUTHORITY_HELP =
  'Usage: gaia-recovery --help | --run-cold-authority\n' +
  '--run-cold-authority requires explicit Linux root and fixed protected /etc/gaia/recovery/cold-authority.json.\n' +
  'Initial mode supplies genuine NONADMITTING FIRST, optional protected physical/source-Q capture, incomplete deterministic recipient preparation and explicit authenticated restore-input staging; current-read mode attests durable accepted state only. No implicit restore, retry or native admission.\n';
export function requireColdDeploymentInvocation(argv: readonly string[]): void {
  requireInput(
    argv.length === 1 && argv[0] === '--run-cold-authority',
    'Explicit --run-cold-authority required; no default effects'
  );
}

/** Import-safe: help and invocation validation perform no config/filesystem/SQL/cloud/listener work. */
export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  if (argv.length === 1 && argv[0] === '--help') {
    await new Promise<void>((resolve, reject) =>
      process.stdout.write(COLD_AUTHORITY_HELP, (error) => (error ? reject(error) : resolve()))
    );
    return;
  }
  requireColdDeploymentInvocation(argv);
  await runOriginalColdAuthority();
}
// The SAME entry's private input assertions are imported by its active owners.
// Do not hold ESM evaluation on the permanent main task: that would deadlock a
// genuine owner importing the assertion. Actual tasks/keepers retain lifetime.
if (import.meta.main)
  void main().catch(() => {
    process.exitCode = 1;
    process.stderr.write('Recovery deployment operator refused.\n');
  });
