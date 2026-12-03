import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { createHash, createPublicKey, X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';
import { posix } from 'node:path';
import { z } from 'zod';
import {
  ColdCurrentNativeCaptureSourceSchema,
  ColdCurrentNativePlanSchema,
  type ColdCurrentNativePlan
} from '@gaia-framework/workspace-machine-protocol';
import {
  RECOVERY_COMPONENTS,
  requireDigest,
  requireRecovery,
  requireUuid,
  type RecoveryRecordReference
} from '../catalog/RecoveryCoordinator.js';
import type { RecoveryComponent } from '../bundle/RecoveryBundle.js';
import { verifyColdConfigurationIssuerMessageV2 } from '@gaia-framework/workspace-machine-protocol';
import type { BackendConfigurationObservationRecord } from '../../../../../../config/config.js';

/* Exact original pure enrollment declarations; no legacy native runtime/admission is selected. */

export const DEPLOYMENT_WRITER_DOMAINS = [
  'api',
  'workers',
  'postgres',
  'redis',
  'blobs',
  'configuration',
  'machines',
  'privileged-control'
] as const;

export const DEPLOYMENT_RESOURCE_KINDS = [
  'control-plane',
  'postgres',
  'redis',
  'blob',
  'configuration',
  'key-custody',
  'machine-data',
  'catalog'
] as const;

export type DeploymentWriterDomain = (typeof DEPLOYMENT_WRITER_DOMAINS)[number];

export type DeploymentResourceKind = (typeof DEPLOYMENT_RESOURCE_KINDS)[number];

export type RecoveryDeploymentPurpose = 'capture' | 'restore';

export interface RecoveryDeploymentResource {
  reference: string;
  kind: DeploymentResourceKind;
  role: 'source' | 'target' | 'external';
  physicalIdentity: string;
  incarnation: string;
  component: RecoveryComponent | 'none';
}

export interface RecoveryDeploymentWriterInventory {
  domain: DeploymentWriterDomain;
  references: string[];
  declarationSha256: string;
}

/** These declarations are an independently selected approval INPUT, never writer/fence proof. */
export interface RecoveryDeploymentProfile {
  version: 1;
  deploymentId: string;
  revision: number;
  purpose: RecoveryDeploymentPurpose;
  planSha256: string;
  operatorApprovalSha256: string;
  expectedAdmissionRevision: number;
  ledger: { reference: string; device: string; inode: string };
  resources: RecoveryDeploymentResource[];
  writers: RecoveryDeploymentWriterInventory[];
}

export function deploymentRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  requireRecovery(typeof value === 'object' && value !== null && !Array.isArray(value), 'Deployment object required');
  requirePlainObject(value);
  const row = value as Record<string, unknown>,
    actual = Object.keys(row);
  requireRecovery(
    actual.length === keys.length && actual.every((key) => keys.includes(key)),
    'Deployment object fields differ'
  );
  return row;
}

export function deploymentText(value: unknown): string {
  requireRecovery(typeof value === 'string' && value.length > 0 && value.length <= 512, 'Invalid deployment reference');
  requireRecovery(
    [...value].every((character) => {
      const code = character.codePointAt(0)!;
      return code >= 32 && code !== 127;
    }),
    'Unsafe deployment reference'
  );
  return value;
}

export function deploymentDigest(value: unknown): string {
  const result = deploymentText(value);
  requireDigest(result);
  return result;
}

export function deploymentUuid(value: unknown): string {
  const result = deploymentText(value);
  requireUuid(result);
  return result;
}

function positiveRevision(value: unknown): number {
  requireRecovery(
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < Number.MAX_SAFE_INTEGER,
    'Invalid deployment revision'
  );
  return value;
}

function parseResources(value: unknown): RecoveryDeploymentResource[] {
  requireRecovery(
    Array.isArray(value) && value.length >= DEPLOYMENT_RESOURCE_KINDS.length && value.length <= 64,
    'Complete bounded deployment resources required'
  );
  const rows = value.map(parseResource);
  requireRecovery(new Set(rows.map((row) => row.reference)).size === rows.length, 'Duplicate deployment resource');
  requireRecovery(
    new Set(rows.map((row) => row.physicalIdentity)).size === rows.length,
    'Aliased deployment resources'
  );
  return rows;
}

function parseResource(value: unknown): RecoveryDeploymentResource {
  const row = deploymentRecord(value, ['reference', 'kind', 'role', 'physicalIdentity', 'incarnation', 'component']);
  const kind = deploymentText(row.kind),
    role = deploymentText(row.role),
    component = deploymentText(row.component);
  requireRecovery(
    (DEPLOYMENT_RESOURCE_KINDS as readonly string[]).includes(kind),
    'Unknown deployment resource kind'
  );
  requireRecovery(role === 'source' || role === 'target' || role === 'external', 'Invalid resource role');
  requireRecovery(
    component === 'none' || RECOVERY_COMPONENTS.some((item) => item === component),
    'Unknown recovery component'
  );
  requireComponentKind(kind, component);

  return {
    reference: deploymentText(row.reference),
    kind: kind as DeploymentResourceKind,
    role,
    physicalIdentity: deploymentText(row.physicalIdentity),
    incarnation: deploymentText(row.incarnation),
    component: component as RecoveryComponent | 'none'
  };
}

function parseWriters(value: unknown): RecoveryDeploymentWriterInventory[] {
  requireRecovery(
    Array.isArray(value) && value.length === DEPLOYMENT_WRITER_DOMAINS.length,
    'Every writer domain is required'
  );
  return value.map((item, index) => {
    const row = deploymentRecord(item, ['domain', 'references', 'declarationSha256']);
    requireRecovery(row.domain === DEPLOYMENT_WRITER_DOMAINS[index], 'Writer inventory order or membership differs');
    requireRecovery(Array.isArray(row.references) && row.references.length <= 256, 'Invalid writer inventory bound');
    const references = row.references.map(deploymentText);
    requireRecovery(new Set(references).size === references.length, 'Duplicate writer identity');
    return {
      domain: DEPLOYMENT_WRITER_DOMAINS[index],
      references,
      declarationSha256: deploymentDigest(row.declarationSha256)
    };
  });
}

function requireProfileInventory(profile: Pick<RecoveryDeploymentProfile, 'resources' | 'writers'>): void {
  for (const kind of DEPLOYMENT_RESOURCE_KINDS) {
    requireRecovery(
      profile.resources.some((row) => row.kind === kind),
      'Missing deployment resource kind'
    );
  }
  for (const kind of ['control-plane', 'catalog', 'key-custody'] as const) {
    requireRecovery(
      profile.resources.filter((row) => row.kind === kind).every((row) => row.role === 'external'),
      'Control, catalog and escrow must be declared external'
    );
  }
  requireRecovery(profile.writers.at(-1)!.references.length > 0, 'Independent privileged control inventory required');
}

function freezeValue(value: unknown): void {
  if (typeof value !== 'object' || value === null) return;
  for (const item of Object.values(value)) freezeValue(item);
  Object.freeze(value);
}

function requireComponentKind(kind: string, component: string): void {
  const kinds: Record<RecoveryComponent, DeploymentResourceKind> = {
    'machine-data': 'machine-data',
    'application-database': 'postgres',
    'redis-data': 'redis',
    'backend-config': 'configuration',
    'blob-data': 'blob'
  };
  if (component === 'none') return;
  const entry = Object.entries(kinds).find(([name]) => name === component);
  requireRecovery(entry?.[1] === kind, 'Component resource kind differs');
}

function requirePlainObject(value: object): void {
  requireRecovery(
    Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null,
    'Plain deployment object required'
  );
}

/** Shipped bootstrap/runtime source identities and actual independently qualified golden-image inputs.
 * No hash is guessed here, and validating this schema is not image/native execution qualification. */
export interface RecoveryColdGuestBootstrap {
  version: 2;
  os: 'ubuntu-24.04';
  architecture: 'x64';
  python: { version: '3.12.10'; path: '/opt/gaia-recovery/python/bin/python3'; binarySha256: string };
  node: { version: '24.22.1'; path: '/opt/gaia/node/bin/node'; binarySha256: string };
  bootstrap: {
    path: '/opt/gaia-recovery/bootstrap/cold_recovery_guest_bootstrap.py';
    sourceSha256: string;
    unitPath: '/etc/systemd/system/gaia-cold-recovery-bootstrap.service';
    unitSha256: string;
  };
}

export interface RecoveryColdCleanImage {
  path: string;
  volume: string;
  fileId: string;
  created: string;
  hostUuid: string;
  bytes: number;
  sha256: string;
  aclSha256: string;
}

export interface RecoveryColdDiagnosticRuntime {
  image: RecoveryColdCleanImage;
  memoryBytes: number;
  cpuCount: number;
  generation: 2;
  toolProfileSha256: string;
  schemaProfileSha256: string;
  layoutProfileSha256: string;
  guestBootstrap: RecoveryColdGuestBootstrap;
}

/** An approval input, not evidence that any provider exclusion has happened. */
export interface RecoveryColdEnrollment {
  version: 1;
  profile: 'cold-hyperv-blockblob-v1';
  deploymentId: string;
  revision: number;
  tenantId: string;
  subscriptionId: string;
  location: string;
  sourceVm: { resourceId: string; vmId: string };
  /** Explicit operator/A trust boundary, never a source SQL response or caller attestation. */
  sourceDatabaseProfile: 'trusted-source-authenticated-backup-v1';
  /** Operation-independent actual producer/config qualification input held outside H by A. */
  sourceRuntimeInput: RecoveryColdAuthorityProtectedInput;
  sourceDisks: Array<{ resourceId: string; uniqueId: string; lun: number; os: boolean }>;
  captureResourceGroup: string;
  diskAccess: string;
  diskPrivateEndpoint: string;
  protection: { stackResourceId: string; sourceResourceGroup: string; trustedPrincipalIds: string[] };
  independentNetwork: { virtualNetworkId: string; subnetId: string; originalNicIds: string[] };
  authority: { account: string; resourceId: string; container: string; blob: string; principalId: string };
  principals: { fence: string; snapshotCapture: string; snapshotRead: string };
  principalCertificates: Record<
    'fence' | 'snapshotCapture' | 'snapshotRead' | 'authority',
    {
      clientId: string;
      certificateSha256: string;
      materialSha256: string;
    }
  >;
  normalIo: {
    enrollmentId: string;
    clientCertificateSha256: string;
    writerOrigin: string;
    readOrigin: string;
    recipientReadOrigin: string;
    allowedReadOrigins: string[];
  };
  currentIssuer: {
    origin: string;
    audience: string;
    addresses: string[];
    signingPublicKey: string;
    serverCertificateSha256: string;
    /** Explicit SERVER trust selection; never inferred from the issuer's client-authentication CA. */
    serverTrustCaPem: string;
    adminCertificateSha256: string[];
    sourceBackendCertificateSha256: string;
    recipientBackendCertificateSha256: string;
  };
  blob: {
    sourceAccount: string;
    recipientAccount: string;
    sourceResourceId: string;
    recipientResourceId: string;
    sourceEndpoint: string;
    recipientEndpoint: string;
    containers: string[];
    webhookContainer: string;
    privateEndpointIds: string[];
  };
  trustedObserver: {
    imageSha256: string;
    collectorSha256: string;
    toolProfileSha256: string;
    schemaProfileSha256: string;
    nativePolicySha256: string;
    originalParent: { path: string; volume: string; fileId: string; created: string; hostUuid: string };
    runtime: RecoveryColdDiagnosticRuntime;
  };
  resources: RecoveryDeploymentResource[];
  writers: RecoveryDeploymentWriterInventory[];
  operatorApprovalSha256: string;
}

export interface RecoveryColdAuthorityProtectedInput {
  reference: RecoveryRecordReference;
  bytes: number;
  original: { dev: string; ino: string; ctimeNs: string; mtimeNs: string; uid: 0; gid: 0; mode: 0o400; nlink: 1 };
}

export function parseRecoveryColdEnrollment(input: unknown): RecoveryColdEnrollment {
  return parseColdEnrollmentProfile(input, 'active');
}

/** Closed, NON-ADMITTING administration data before the actual source-runtime file is born.
 * This type cannot be passed to an active Control/issuer factory, which still requires a real FD. */
export type RecoveryColdEnrollmentStatic = Omit<RecoveryColdEnrollment, 'sourceRuntimeInput'>;

function parseColdEnrollmentProfile(input: unknown, mode: 'active'): RecoveryColdEnrollment;

// eslint-disable-next-line no-redeclare -- TypeScript overload for the non-admitting static profile.
function parseColdEnrollmentProfile(input: unknown, mode: 'static'): RecoveryColdEnrollmentStatic;

// eslint-disable-next-line no-redeclare -- Implementation of the active and static overloads.
function parseColdEnrollmentProfile(
  input: unknown,
  mode: 'active' | 'static'
): RecoveryColdEnrollment | RecoveryColdEnrollmentStatic {
  const row = deploymentRecord(input, [
    'version',
    'profile',
    'deploymentId',
    'revision',
    'tenantId',
    'subscriptionId',
    'location',
    'sourceVm',
    'sourceDatabaseProfile',
    ...(mode === 'active' ? ['sourceRuntimeInput'] : []),
    'sourceDisks',
    'captureResourceGroup',
    'diskAccess',
    'diskPrivateEndpoint',
    'protection',
    'independentNetwork',
    'authority',
    'principals',
    'principalCertificates',
    'normalIo',
    'currentIssuer',
    'blob',
    'trustedObserver',
    'resources',
    'writers',
    'operatorApprovalSha256'
  ]);
  requireRecovery(
    row.version === 1 && row.profile === 'cold-hyperv-blockblob-v1',
    'Explicit supported cold profile required'
  );
  requireRecovery(
    row.sourceDatabaseProfile === 'trusted-source-authenticated-backup-v1',
    'Independent operator-enrolled trusted source database profile required; hostile-internals authentication is unsupported'
  );
  const subscriptionId = deploymentUuid(row.subscriptionId),
    source = deploymentRecord(row.sourceVm, ['resourceId', 'vmId']);
  const principals = deploymentRecord(row.principals, ['fence', 'snapshotCapture', 'snapshotRead']);
  const declaredCertificates = deploymentRecord(row.principalCertificates, [
    'fence',
    'snapshotCapture',
    'snapshotRead',
    'authority'
  ]);
  const principalCertificates = {} as RecoveryColdEnrollment['principalCertificates'];
  for (const purpose of ['fence', 'snapshotCapture', 'snapshotRead', 'authority'] as const) {
    const certificate = deploymentRecord(declaredCertificates[purpose], [
      'clientId',
      'certificateSha256',
      'materialSha256'
    ]);
    principalCertificates[purpose] = {
      clientId: deploymentUuid(certificate.clientId),
      certificateSha256: deploymentDigest(certificate.certificateSha256),
      materialSha256: deploymentDigest(certificate.materialSha256)
    };
  }
  const authority = deploymentRecord(row.authority, ['account', 'resourceId', 'container', 'blob', 'principalId']);
  const protection = deploymentRecord(row.protection, [
    'stackResourceId',
    'sourceResourceGroup',
    'trustedPrincipalIds'
  ]);
  const network = deploymentRecord(row.independentNetwork, ['virtualNetworkId', 'subnetId', 'originalNicIds']);
  const normal = deploymentRecord(row.normalIo, [
    'enrollmentId',
    'clientCertificateSha256',
    'writerOrigin',
    'readOrigin',
    'recipientReadOrigin',
    'allowedReadOrigins'
  ]);
  const issuer = deploymentRecord(row.currentIssuer, [
    'origin',
    'audience',
    'addresses',
    'signingPublicKey',
    'serverCertificateSha256',
    'serverTrustCaPem',
    'adminCertificateSha256',
    'sourceBackendCertificateSha256',
    'recipientBackendCertificateSha256'
  ]);
  const issuerOrigin = coldOrigin(issuer.origin),
    issuerAudience = deploymentText(issuer.audience);
  requireRecovery(
    issuerAudience === 'wss:' + issuerOrigin.slice('https:'.length) + '/v1/cold-authority/machine',
    'Exact independently enrolled cold-management audience required'
  );
  const issuerPublicKey = deploymentText(issuer.signingPublicKey),
    issuerPublicBytes = Buffer.from(issuerPublicKey, 'base64url');
  requireRecovery(
    issuerPublicBytes.length === 32 && issuerPublicBytes.toString('base64url') === issuerPublicKey,
    'Canonical independent A issuer Ed25519 public key required'
  );
  const blob = deploymentRecord(row.blob, [
    'sourceAccount',
    'recipientAccount',
    'sourceResourceId',
    'recipientResourceId',
    'sourceEndpoint',
    'recipientEndpoint',
    'containers',
    'webhookContainer',
    'privateEndpointIds'
  ]);
  const observer = deploymentRecord(row.trustedObserver, [
    'imageSha256',
    'collectorSha256',
    'toolProfileSha256',
    'schemaProfileSha256',
    'nativePolicySha256',
    'originalParent',
    'runtime'
  ]);
  requireRecovery(
    Array.isArray(row.sourceDisks) && row.sourceDisks.length > 0 && row.sourceDisks.length <= 64,
    'Complete bounded original source disk set required'
  );
  const sourceDisks = row.sourceDisks.map((item) => {
    const disk = deploymentRecord(item, ['resourceId', 'uniqueId', 'lun', 'os']);
    requireRecovery(
      typeof disk.os === 'boolean' &&
        Number.isSafeInteger(disk.lun) &&
        (disk.lun as number) >= -1 &&
        (disk.lun as number) <= 63,
      'Invalid original disk location'
    );
    requireRecovery(disk.os === (disk.lun === -1), 'Original OS disk must have the reserved OS position');
    return {
      resourceId: coldArmResource(disk.resourceId, subscriptionId, 'Microsoft.Compute', 'disks'),
      uniqueId: deploymentUuid(disk.uniqueId),
      lun: disk.lun as number,
      os: disk.os
    };
  });
  requireRecovery(
    sourceDisks.filter((disk) => disk.os).length === 1 &&
      new Set(sourceDisks.map((disk) => disk.resourceId)).size === sourceDisks.length &&
      new Set(sourceDisks.map((disk) => disk.uniqueId)).size === sourceDisks.length &&
      new Set(sourceDisks.map((disk) => disk.lun)).size === sourceDisks.length,
    'Source disk set is incomplete or aliased'
  );
  const sourceAccount = coldAccount(blob.sourceAccount),
    recipientAccount = coldAccount(blob.recipientAccount);
  const authorityAccount = coldAccount(authority.account);
  requireRecovery(
    new Set([sourceAccount, recipientAccount, authorityAccount]).size === 3,
    'Source, recipient and authority Blob accounts must be distinct'
  );
  const containers = coldStrings(blob.containers, 1, 16, coldContainer);
  const webhookContainer = coldContainer(blob.webhookContainer);
  requireRecovery(
    containers.includes(webhookContainer),
    'Webhook container must be in the complete canonical namespace'
  );
  const parent = parseColdNativeParent(observer.originalParent);
  const networkId = coldArmResource(network.virtualNetworkId, subscriptionId, 'Microsoft.Network', 'virtualNetworks');
  const subnetId = deploymentText(network.subnetId);
  requireRecovery(
    subnetId.startsWith(networkId + '/subnets/') &&
      /^[A-Za-z0-9_.()-]{1,80}$/.test(subnetId.slice((networkId + '/subnets/').length)),
    'Exact independent private subnet required'
  );
  const stackResourceId = deploymentText(protection.stackResourceId);
  const stackPrefix = '/subscriptions/' + subscriptionId + '/providers/Microsoft.Resources/deploymentStacks/';
  requireRecovery(
    stackResourceId.startsWith(stackPrefix) &&
      /^[A-Za-z0-9_.()-]{1,80}$/.test(stackResourceId.slice(stackPrefix.length)) &&
      !/[.]$/.test(stackResourceId),
    'Subscription-level source protection stack required'
  );
  const sourceRuntimeInput =
    mode === 'active' ? parseRecoveryColdAuthorityProtectedInput(row.sourceRuntimeInput) : undefined;
  const result: RecoveryColdEnrollmentStatic = {
    version: 1,
    profile: 'cold-hyperv-blockblob-v1',
    deploymentId: deploymentUuid(row.deploymentId),
    revision: positiveRevision(row.revision),
    tenantId: deploymentUuid(row.tenantId),
    subscriptionId,
    location: coldLabel(row.location),
    sourceDatabaseProfile: 'trusted-source-authenticated-backup-v1',
    ...(sourceRuntimeInput ? { sourceRuntimeInput } : {}),
    sourceVm: {
      resourceId: coldArmResource(source.resourceId, subscriptionId, 'Microsoft.Compute', 'virtualMachines'),
      vmId: deploymentUuid(source.vmId)
    },
    sourceDisks,
    captureResourceGroup: coldResourceGroup(row.captureResourceGroup, subscriptionId),
    diskAccess: coldArmResource(row.diskAccess, subscriptionId, 'Microsoft.Compute', 'diskAccesses'),
    diskPrivateEndpoint: coldArmResource(
      row.diskPrivateEndpoint,
      subscriptionId,
      'Microsoft.Network',
      'privateEndpoints'
    ),
    protection: {
      stackResourceId,
      sourceResourceGroup: coldResourceGroup(protection.sourceResourceGroup, subscriptionId),
      trustedPrincipalIds: coldStrings(protection.trustedPrincipalIds, 4, 5, deploymentUuid)
    },
    independentNetwork: {
      virtualNetworkId: networkId,
      subnetId,
      originalNicIds: coldStrings(network.originalNicIds, 1, 16, (value) =>
        coldArmResource(value, subscriptionId, 'Microsoft.Network', 'networkInterfaces')
      )
    },
    authority: {
      account: authorityAccount,
      resourceId: coldArmResource(authority.resourceId, subscriptionId, 'Microsoft.Storage', 'storageAccounts'),
      container: coldContainer(authority.container),
      blob: coldBlobName(authority.blob),
      principalId: deploymentUuid(authority.principalId)
    },
    principals: {
      fence: deploymentUuid(principals.fence),
      snapshotCapture: deploymentUuid(principals.snapshotCapture),
      snapshotRead: deploymentUuid(principals.snapshotRead)
    },
    principalCertificates,
    normalIo: {
      enrollmentId: deploymentUuid(normal.enrollmentId),
      clientCertificateSha256: deploymentDigest(normal.clientCertificateSha256),
      writerOrigin: coldOrigin(normal.writerOrigin),
      readOrigin: coldOrigin(normal.readOrigin),
      recipientReadOrigin: coldOrigin(normal.recipientReadOrigin),
      allowedReadOrigins: coldStrings(normal.allowedReadOrigins, 1, 16, coldOrigin)
    },
    currentIssuer: {
      origin: issuerOrigin,
      audience: issuerAudience,
      addresses: coldStrings(issuer.addresses, 1, 4, coldIssuerIpv4).sort(compareOrdinalStrings),
      signingPublicKey: issuerPublicKey,
      serverCertificateSha256: deploymentDigest(issuer.serverCertificateSha256),
      serverTrustCaPem: parseRecoveryColdIssuerServerTrustCa(issuer.serverTrustCaPem),
      adminCertificateSha256: coldStrings(issuer.adminCertificateSha256, 1, 5, deploymentDigest),
      sourceBackendCertificateSha256: deploymentDigest(issuer.sourceBackendCertificateSha256),
      recipientBackendCertificateSha256: deploymentDigest(issuer.recipientBackendCertificateSha256)
    },
    blob: {
      sourceAccount,
      recipientAccount,
      sourceResourceId: coldArmResource(blob.sourceResourceId, subscriptionId, 'Microsoft.Storage', 'storageAccounts'),
      recipientResourceId: coldArmResource(
        blob.recipientResourceId,
        subscriptionId,
        'Microsoft.Storage',
        'storageAccounts'
      ),
      sourceEndpoint: coldBlobEndpoint(blob.sourceEndpoint, sourceAccount),
      recipientEndpoint: coldBlobEndpoint(blob.recipientEndpoint, recipientAccount),
      containers,
      webhookContainer,
      privateEndpointIds: coldStrings(blob.privateEndpointIds, 1, 16, (value) =>
        coldArmResource(value, subscriptionId, 'Microsoft.Network', 'privateEndpoints')
      )
    },
    trustedObserver: {
      imageSha256: deploymentDigest(observer.imageSha256),
      collectorSha256: deploymentDigest(observer.collectorSha256),
      toolProfileSha256: deploymentDigest(observer.toolProfileSha256),
      schemaProfileSha256: deploymentDigest(observer.schemaProfileSha256),
      nativePolicySha256: deploymentDigest(observer.nativePolicySha256),
      originalParent: parent,
      runtime: parseColdDiagnosticRuntime(observer.runtime, parent)
    },
    resources: parseResources(row.resources),
    writers: parseWriters(row.writers),
    operatorApprovalSha256: deploymentDigest(row.operatorApprovalSha256)
  };
  requireProfileInventory(result);
  requireRecovery(
    result.trustedObserver.runtime.image.sha256 === result.trustedObserver.imageSha256 &&
      result.trustedObserver.runtime.toolProfileSha256 === result.trustedObserver.toolProfileSha256 &&
      result.trustedObserver.runtime.schemaProfileSha256 === result.trustedObserver.schemaProfileSha256,
    'Q actual clean image/tool/schema descriptor differs from its exact enrollment commitments'
  );
  requireRecovery(
    result.resources.length === 8 && result.resources.every((row) => row.role !== 'target'),
    'Cold enrollment contains original source and independent authority only; recipient is a separate later reservation'
  );
  for (const component of RECOVERY_COMPONENTS)
    requireRecovery(
      result.resources.filter((row) => row.role === 'source' && row.component === component).length === 1,
      'Exactly one enrolled source component observation required'
    );
  for (const kind of ['control-plane', 'catalog', 'key-custody'] as const)
    requireRecovery(
      result.resources.filter((row) => row.role === 'external' && row.kind === kind).length === 1,
      'Exactly one independently hosted original authority resource of each kind required'
    );
  requireRecovery(
    result.sourceVm.resourceId.startsWith(result.protection.sourceResourceGroup + '/providers/') &&
      result.sourceDisks.every((disk) =>
        disk.resourceId.startsWith(result.protection.sourceResourceGroup + '/providers/')
      ),
    'Original VM and disks require the enrolled protected source resource group'
  );
  requireRecovery(
    result.captureResourceGroup !== result.protection.sourceResourceGroup,
    'Immutable capture objects cannot share the source workload resource scope'
  );
  for (const [id, account] of [
    [result.blob.sourceResourceId, sourceAccount],
    [result.blob.recipientResourceId, recipientAccount],
    [result.authority.resourceId, authorityAccount]
  ])
    requireRecovery(id.endsWith('/storageAccounts/' + account), 'Original account resource ID/name differs');
  requireRecovery(
    new Set([...Object.values(result.principals), result.authority.principalId]).size === 4,
    'Cold control, snapshot capture, snapshot read and journal roles require distinct explicit principals'
  );
  for (const principal of [...Object.values(result.principals), result.authority.principalId])
    requireRecovery(
      result.protection.trustedPrincipalIds.includes(principal),
      'All explicit A principals require independent stack exclusion enrollment'
    );
  requireRecovery(
    new Set([result.normalIo.writerOrigin, result.normalIo.readOrigin, result.normalIo.recipientReadOrigin]).size === 3,
    'Old source, new recipient and writer origins require immutable distinct routes'
  );
  requireRecovery(
    ![result.normalIo.writerOrigin, result.normalIo.readOrigin, result.normalIo.recipientReadOrigin].includes(
      result.currentIssuer.origin
    ),
    'Independent current-principal issuer cannot share a Blob delivery/writer origin'
  );
  const certificates = [
    ...result.currentIssuer.adminCertificateSha256,
    result.currentIssuer.sourceBackendCertificateSha256,
    result.currentIssuer.recipientBackendCertificateSha256,
    result.currentIssuer.serverCertificateSha256,
    result.normalIo.clientCertificateSha256,
    ...Object.values(result.principalCertificates).map((value) => value.certificateSha256)
  ];
  requireRecovery(
    new Set(certificates).size === certificates.length,
    'A administration, backend classification, server and Blob writer certificate roles must be distinct'
  );
  requireRecovery(
    new Set(Object.values(result.principalCertificates).map((value) => value.clientId)).size === 4 &&
      new Set(Object.values(result.principalCertificates).map((value) => value.materialSha256)).size === 4,
    'Explicit independent A client/certificate material bindings cannot alias another role'
  );
  freezeValue(result);
  if (mode === 'active') {
    requireRecovery(sourceRuntimeInput, 'Actual approved source-runtime reference required in active enrollment');
    const active: RecoveryColdEnrollment = { ...result, sourceRuntimeInput };
    freezeValue(active);
    return active;
  }

  return result;
}

function parseColdNativeParent(input: unknown): RecoveryColdEnrollment['trustedObserver']['originalParent'] {
  const row = deploymentRecord(input, ['path', 'volume', 'fileId', 'created', 'hostUuid']);
  requireRecovery(
    typeof row.path === 'string' &&
      // eslint-disable-next-line no-control-regex -- Reject control characters in protected input.
      /^[A-Z]:\\(?:[^<>:"/\\|?*\x00-\x1f]+\\)*[^<>:"/\\|?*\x00-\x1f]+$/.test(row.path) &&
      row.path
        .split('\\')
        .slice(1)
        .every((part) => part !== '.' && part !== '..' && !/[. ]$/.test(part)),
    'Supported canonical local DOS parent required'
  );
  requireRecovery(
    typeof row.created === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/.test(row.created),
    'Original native directory creation time required'
  );
  requireRecovery(
    typeof row.volume === 'string' &&
      /^[a-f0-9]{8}$/.test(row.volume) &&
      typeof row.fileId === 'string' &&
      /^[a-f0-9]{16}$/.test(row.fileId),
    'Exact enrolled cold native volume/file ID required'
  );

  return {
    path: row.path,
    volume: row.volume,
    fileId: row.fileId,
    created: row.created,
    hostUuid: deploymentUuid(row.hostUuid)
  };
}

function coldArmResource(value: unknown, subscription: string, provider: string, kind: string): string {
  const text = deploymentText(value),
    prefix = '/subscriptions/' + subscription + '/resourceGroups/';
  const suffix = '/providers/' + provider + '/' + kind + '/';
  requireRecovery(text.startsWith(prefix) && text.includes(suffix), 'Foreign or unsupported ARM resource');
  const rest = text.slice(prefix.length).split(suffix);
  requireRecovery(
    rest.length === 2 &&
      rest.every(
        (part) => /^[A-Za-z0-9_.()-]{1,90}$/.test(part) && part !== '.' && part !== '..' && !part.endsWith('.')
      ),
    'Exact ARM resource required'
  );

  return text;
}

function coldResourceGroup(value: unknown, subscription: string): string {
  const text = deploymentText(value),
    prefix = '/subscriptions/' + subscription + '/resourceGroups/';
  requireRecovery(
    text.startsWith(prefix) && /^[A-Za-z0-9_.()-]{1,90}$/.test(text.slice(prefix.length)) && !text.endsWith('.'),
    'Exact protected capture resource group required'
  );
  return text;
}

function coldAccount(value: unknown): string {
  const text = deploymentText(value);
  requireRecovery(/^[a-z0-9]{3,24}$/.test(text), 'Invalid Azure account');
  return text;
}

function coldContainer(value: unknown): string {
  const text = deploymentText(value);
  requireRecovery(/^[a-z0-9](?:[a-z0-9]|-(?!-)){1,61}[a-z0-9]$/.test(text), 'Invalid private container');
  return text;
}

function coldLabel(value: unknown): string {
  const text = deploymentText(value);
  requireRecovery(/^[a-z0-9-]{1,64}$/.test(text), 'Invalid fixed cloud location');
  return text;
}

function coldBlobName(value: unknown): string {
  const text = deploymentText(value);
  requireRecovery(
    !text.startsWith('/') &&
      text.split('/').every((part) => part && part !== '.' && part !== '..') &&
      !/[\\?#]/.test(text),
    'Invalid fixed authority Blob name'
  );
  return text;
}

function coldOrigin(value: unknown): string {
  const text = deploymentText(value),
    url = new URL(text);
  requireRecovery(
    url.protocol === 'https:' &&
      url.origin === text &&
      !url.username &&
      !url.password &&
      !url.hostname.endsWith('.blob.core.windows.net'),
    'Explicit independent HTTPS origin required'
  );
  return text;
}

function coldBlobEndpoint(value: unknown, account: string): string {
  const text = deploymentText(value);
  requireRecovery(
    text === 'https://' + account + '.blob.core.windows.net',
    'Exact canonical Azure Blob endpoint required'
  );
  return text;
}

function coldStrings(value: unknown, low: number, high: number, parse: (value: unknown) => string): string[] {
  requireRecovery(
    Array.isArray(value) && value.length >= low && value.length <= high,
    'Invalid bounded cold identity set'
  );
  const result = value.map(parse);
  requireRecovery(new Set(result).size === result.length, 'Duplicate cold identity');
  return result;
}

export function parseColdGuestBootstrap(input: unknown): RecoveryColdGuestBootstrap {
  const row = deploymentRecord(input, ['version', 'os', 'architecture', 'python', 'node', 'bootstrap']);
  const python = deploymentRecord(row.python, ['version', 'path', 'binarySha256']);
  const node = deploymentRecord(row.node, ['version', 'path', 'binarySha256']);
  const bootstrap = deploymentRecord(row.bootstrap, ['path', 'sourceSha256', 'unitPath', 'unitSha256']);
  requireRecovery(
    row.version === 2 &&
      row.os === 'ubuntu-24.04' &&
      row.architecture === 'x64' &&
      python.version === '3.12.10' &&
      python.path === '/opt/gaia-recovery/python/bin/python3' &&
      node.version === '24.22.1' &&
      node.path === '/opt/gaia/node/bin/node' &&
      bootstrap.path === '/opt/gaia-recovery/bootstrap/cold_recovery_guest_bootstrap.py' &&
      bootstrap.unitPath === '/etc/systemd/system/gaia-cold-recovery-bootstrap.service',
    'Explicit shipped fixed Python bootstrap/Node collector Linux profile required'
  );

  return {
    version: 2,
    os: 'ubuntu-24.04',
    architecture: 'x64',
    python: {
      version: '3.12.10',
      path: '/opt/gaia-recovery/python/bin/python3',
      binarySha256: deploymentDigest(python.binarySha256)
    },
    node: { version: '24.22.1', path: '/opt/gaia/node/bin/node', binarySha256: deploymentDigest(node.binarySha256) },
    bootstrap: {
      path: '/opt/gaia-recovery/bootstrap/cold_recovery_guest_bootstrap.py',
      sourceSha256: deploymentDigest(bootstrap.sourceSha256),
      unitPath: '/etc/systemd/system/gaia-cold-recovery-bootstrap.service',
      unitSha256: deploymentDigest(bootstrap.unitSha256)
    }
  };
}

function parseColdDiagnosticRuntime(
  input: unknown,
  parent: RecoveryColdEnrollment['trustedObserver']['originalParent']
): RecoveryColdDiagnosticRuntime {
  const row = deploymentRecord(input, [
    'image',
    'memoryBytes',
    'cpuCount',
    'generation',
    'toolProfileSha256',
    'schemaProfileSha256',
    'layoutProfileSha256',
    'guestBootstrap'
  ]);
  const image = deploymentRecord(row.image, [
    'path',
    'volume',
    'fileId',
    'created',
    'hostUuid',
    'bytes',
    'sha256',
    'aclSha256'
  ]);
  const identity = parseColdNativeParent({
    path: image.path,
    volume: image.volume,
    fileId: image.fileId,
    created: image.created,
    hostUuid: image.hostUuid
  });
  requireRecovery(
    /\.vhdx$/i.test(identity.path) &&
      identity.hostUuid === parent.hostUuid &&
      identity.path.toLowerCase() !== parent.path.toLowerCase() &&
      !identity.path.toLowerCase().startsWith(parent.path.toLowerCase() + '\\') &&
      (identity.volume !== parent.volume || identity.fileId !== parent.fileId) &&
      Number.isSafeInteger(image.bytes) &&
      (image.bytes as number) > 0 &&
      (image.bytes as number) <= 2 ** 40,
    'Original independently qualified Q clean image must exist outside its mutation parent'
  );
  requireRecovery(
    row.generation === 2 &&
      Number.isSafeInteger(row.memoryBytes) &&
      (row.memoryBytes as number) >= 4 * 1024 ** 3 &&
      (row.memoryBytes as number) <= 2 ** 40 &&
      (row.memoryBytes as number) % 1024 ** 2 === 0 &&
      Number.isSafeInteger(row.cpuCount) &&
      (row.cpuCount as number) >= 2 &&
      (row.cpuCount as number) <= 64,
    'Actual approved Q resource budget required before effects'
  );

  return {
    image: {
      ...identity,
      bytes: image.bytes as number,
      sha256: deploymentDigest(image.sha256),
      aclSha256: deploymentDigest(image.aclSha256)
    },
    memoryBytes: row.memoryBytes as number,
    cpuCount: row.cpuCount as number,
    generation: 2,
    toolProfileSha256: deploymentDigest(row.toolProfileSha256),
    schemaProfileSha256: deploymentDigest(row.schemaProfileSha256),
    layoutProfileSha256: deploymentDigest(row.layoutProfileSha256),
    guestBootstrap: parseColdGuestBootstrap(row.guestBootstrap)
  };
}

/** Exact enrolled management routes; this validates input, never actual native network authority. */
function coldIssuerIpv4(input: unknown): string {
  const value = deploymentText(input),
    parts = value.split('.');
  requireRecovery(
    parts.length === 4 &&
      parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255) &&
      Number(parts[0]) > 0 &&
      Number(parts[0]) < 224 &&
      parts[0] !== '127' &&
      !(parts[0] === '169' && parts[1] === '254'),
    'Exact unicast enrolled A IPv4 route required'
  );
  return value;
}

export function parseRecoveryColdAuthorityProtectedInput(value: unknown): RecoveryColdAuthorityProtectedInput {
  const r = deploymentRecord(value, ['reference', 'bytes', 'original']),
    ref = deploymentRecord(r.reference, ['path', 'sha256']),
    o = deploymentRecord(r.original, ['dev', 'ino', 'ctimeNs', 'mtimeNs', 'uid', 'gid', 'mode', 'nlink']);
  requireRecovery(
    typeof ref.path === 'string' &&
      ref.path.startsWith('/') &&
      Buffer.byteLength(ref.path) <= 4096 &&
      // eslint-disable-next-line no-control-regex -- Reject control characters in protected paths.
      !/[\x00-\x1f\x7f\\]/.test(ref.path) &&
      ref.path
        .slice(1)
        .split('/')
        .every((part) => part !== '' && part !== '.' && part !== '..'),
    'Canonical independent A original input path required'
  );
  requireRecovery(
    Number.isSafeInteger(r.bytes) &&
      (r.bytes as number) > 0 &&
      (r.bytes as number) <= 262144 &&
      o.uid === 0 &&
      o.gid === 0 &&
      o.mode === 0o400 &&
      o.nlink === 1,
    'Root-only exact bounded independent A original input required'
  );
  for (const key of ['dev', 'ino', 'ctimeNs', 'mtimeNs'])
    requireRecovery(
      typeof o[key] === 'string' && /^(0|[1-9]\d{0,29})$/.test(o[key] as string),
      'Exact original A input native identity required'
    );

  return {
    reference: { path: ref.path, sha256: deploymentDigest(ref.sha256) },
    bytes: r.bytes as number,
    original: {
      dev: o.dev as string,
      ino: o.ino as string,
      ctimeNs: o.ctimeNs as string,
      mtimeNs: o.mtimeNs as string,
      uid: 0,
      gid: 0,
      mode: 0o400,
      nlink: 1
    }
  };
}

/** Explicit public server trust material. Matching it to actual hostname/leaf remains the real TLS owner's job. */
export function parseRecoveryColdIssuerServerTrustCa(value: unknown): string {
  requireRecovery(
    typeof value === 'string' &&
      Buffer.byteLength(value) > 0 &&
      Buffer.byteLength(value) <= 8192 &&
      !value.includes('PRIVATE KEY'),
    'Explicit bounded public independent-issuer server trust required'
  );
  const blocks = value.match(/-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----/g) ?? [];
  requireRecovery(
    blocks.length >= 1 &&
      blocks.length <= 8 &&
      blocks.reduce((rest, block) => rest.replace(block, ''), value).trim() === '',
    'Only explicitly selected public server-trust certificates are allowed'
  );
  try {
    for (const block of blocks) new X509Certificate(block);
  } catch {
    throw new Error('Independent issuer public server trust certificate is invalid');
  }

  return value;
}

/** Current-mode portion of the maintained cold plan owner. Historical operator
 * plans remain in their original retained source; they are never reinterpreted
 * as this current-native profile. No plan parsing produces custody. */
const uuid = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const utc = z
  .string()
  .check(z.iso.datetime({ precision: 3 }))
  .refine((value) => new Date(value).toISOString() === value);
const publicKey = z
  .string()
  .length(43)
  .refine((value) => {
    const raw = Buffer.from(value, 'base64url');
    return raw.length === 32 && raw.toString('base64url') === value;
  });
const path = z
  .string()
  .min(2)
  .max(2048)
  .refine(
    (value) =>
      posix.isAbsolute(value) &&
      posix.normalize(value) === value &&
      value !== '/' &&
      !value.includes('\\') &&
      !/[\u0000-\u001f\u007f]/.test(value) // eslint-disable-line no-control-regex -- Protected paths reject controls.
  );
export const CurrentColdInputReferenceSchema = z
  .object({ path, bytes: z.number().int().positive().max(262144), sha256: digest })
  .strict();
export type CurrentColdInputReference = z.infer<typeof CurrentColdInputReferenceSchema>;
const privateAddress = z.string().refine((value) => {
  if (isIP(value) !== 4) return false;
  const parts = value.split('.').map(Number);
  return (
    parts[0] === 10 || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) || (parts[0] === 192 && parts[1] === 168)
  );
});
const origin = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === 'https:' && url.origin === value && !url.username && !url.password && isIP(url.hostname) === 0
      );
    } catch {
      return false;
    }
  });
const computeResource = (kind: 'virtualMachines' | 'disks') =>
  z
    .string()
    .max(2048)
    .regex(
      new RegExp(
        '^/subscriptions/[a-f0-9-]{36}/resourceGroups/[^/?#]+/providers/Microsoft\\.Compute/' + kind + '/[^/?#]+$'
      )
    );
const certificate = z
  .object({
    tenantId: uuid,
    clientId: uuid,
    principalId: uuid,
    certificateSha256: digest,
    input: CurrentColdInputReferenceSchema
  })
  .strict();

export const CurrentColdEnrollmentSchema = z
  .object({
    version: z.literal(1),
    profile: z.literal('gaia-current-native-cold-enrollment-v1'),
    deploymentId: uuid,
    enrollmentId: uuid,
    issuerPublicKey: publicKey,
    issuer: z
      .object({
        origin,
        addresses: z.array(privateAddress).min(1).max(8),
        serverCertificateSha256: digest,
        sourceBackendCertificateSha256: digest,
        recipientBackendCertificateSha256: digest
      })
      .strict(),
    source: z
      .object({
        vmResourceId: computeResource('virtualMachines'),
        vmId: uuid,
        originalEnrollment: CurrentColdInputReferenceSchema,
        disks: z
          .array(
            z
              .object({
                resourceId: computeResource('disks'),
                uniqueId: uuid,
                role: z.enum(['os', 'data']),
                lun: z.number().int().min(0).max(63).nullable()
              })
              .strict()
          )
          .min(1)
          .max(64),
        trustApproval: z
          .object({
            profile: z.literal('trusted-source-authenticated-backup-v1'),
            approvalSha256: digest,
            originalSourceRuntimeInput: CurrentColdInputReferenceSchema,
            qualifiedSourceSoftwareSha256: digest,
            qualifiedSourceSchemaSha256: digest,
            qualifiedSourceToolsSha256: digest
          })
          .strict()
      })
      .strict(),
    authorityBlob: z
      .object({
        account: z.string().regex(/^[a-z0-9]{3,24}$/),
        container: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/),
        name: z
          .string()
          .min(1)
          .max(256)
          .refine((value) => {
            try {
              return coldBlobName(value) === value;
            } catch {
              return false;
            }
          }),
        addresses: z.array(privateAddress).min(1).max(8)
      })
      .strict(),
    principals: z
      .object({ fence: certificate, snapshotCapture: certificate, snapshotRead: certificate, authority: certificate })
      .strict()
  })
  .strict()
  .superRefine((value, context) => {
    const fail = (ok: boolean, message: string) => {
      if (!ok) context.addIssue({ code: 'custom', message });
    };
    fail(
      value.source.disks.filter((row) => row.role === 'os' && row.lun === null).length === 1 &&
        value.source.disks.every((row) => (row.role === 'os' ? row.lun === null : row.lun !== null)),
      'Complete actual OS/data disk roles required'
    );
    fail(
      new Set(value.source.disks.map((row) => row.resourceId)).size === value.source.disks.length &&
        new Set(value.source.disks.map((row) => row.uniqueId)).size === value.source.disks.length,
      'Azure source disk membership differs'
    );
    fail(
      new Set(Object.values(value.principals).map((row) => row.principalId)).size === 4 &&
        new Set(Object.values(value.principals).map((row) => row.certificateSha256)).size === 4,
      'Four independently enrolled narrow certificate principals are required'
    );
    fail(
      new Set(value.issuer.addresses).size === value.issuer.addresses.length &&
        new Set(value.authorityBlob.addresses).size === value.authorityBlob.addresses.length,
      'Exact unique private endpoint addresses required'
    );
  });
export type CurrentColdEnrollment = z.infer<typeof CurrentColdEnrollmentSchema>;
export const CurrentColdAuthorityStartupSchema = z
  .object({
    version: z.literal(1),
    profile: z.literal('gaia-current-native-cold-authority-startup-v1'),
    role: z.literal('independent-current-native-cold-authority'),
    enrollment: CurrentColdInputReferenceSchema,
    plan: CurrentColdInputReferenceSchema,
    signedFirstEnrollment: CurrentColdInputReferenceSchema,
    catalog: z
      .object({ path, device: z.string().regex(/^[0-9]{1,32}$/), inode: z.string().regex(/^[0-9]{1,32}$/) })
      .strict(),
    issuerKey: CurrentColdInputReferenceSchema,
    tls: z.object({ ca: CurrentColdInputReferenceSchema, server: CurrentColdInputReferenceSchema }).strict(),
    originalTaskDeadlineUtc: utc
  })
  .strict()
  .superRefine((value, context) => {
    const refs = [
      value.enrollment,
      value.plan,
      value.signedFirstEnrollment,
      value.issuerKey,
      value.tls.ca,
      value.tls.server
    ];
    if (
      new Set(refs.map((row) => row.path)).size !== refs.length ||
      refs.some((row) => row.path === value.catalog.path || row.path.startsWith(value.catalog.path + '/'))
    )
      context.addIssue({ code: 'custom', message: 'Independent protected originals/catalog roles must be disjoint' });
  });
export type CurrentColdAuthorityStartup = z.infer<typeof CurrentColdAuthorityStartupSchema>;

/** Exact original enrollment file bytes are separate from the NEW wrapper.
 * FIRST uses the ORIGINAL semantic enrollment digest, not either file raw SHA.
 * Returned data is not a held-FD, original collector or cloud custody capability. */
export function verifyOriginalCurrentSourceEnrollment(
  raw: Uint8Array,
  enrollment: CurrentColdEnrollment,
  plan: ColdCurrentNativePlan,
  originalEnrollmentRaw: Uint8Array
): Readonly<RecoveryColdEnrollment> {
  if (!raw.byteLength || raw.byteLength > 16384) throw new Error('Original source enrollment record bound differs');
  const original = readOriginalCurrentColdEnrollment(originalEnrollmentRaw, enrollment),
    originalSha256 = recoveryDeploymentDigest(original);
  const p = verifyColdConfigurationIssuerMessageV2(raw, enrollment.issuerPublicKey);
  if (
    p.profile !== 'gaia-source-configuration-active-v2' ||
    p.deploymentId !== enrollment.deploymentId ||
    p.enrollmentId !== enrollment.enrollmentId ||
    p.sourceVmId !== enrollment.source.vmId ||
    p.enrollmentSha256 !== originalSha256 ||
    p.sourceRuntimeInputSha256 !== enrollment.source.trustApproval.originalSourceRuntimeInput.sha256 ||
    createHash('sha256').update(raw).digest('hex') !== plan.authority.sourceRuntimeEnrollmentSha256 ||
    Date.parse(p.expiresAt) <= Date.parse(p.issuedAt)
  )
    throw new Error('Genuine original source FIRST enrollment does not match current A/plan');

  return original;
}

export function readOriginalCurrentColdEnrollment(
  raw: Uint8Array,
  wrapperInput: CurrentColdEnrollment
): Readonly<RecoveryColdEnrollment> {
  const wrapper = CurrentColdEnrollmentSchema.parse(wrapperInput),
    expected = wrapper.source.originalEnrollment;
  if (
    raw.byteLength !== expected.bytes ||
    raw.byteLength > 262144 ||
    createHash('sha256').update(raw).digest('hex') !== expected.sha256
  )
    throw new Error('Protected ORIGINAL full enrollment bytes differ');
  const original = parseRecoveryColdEnrollment(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)));
  if (!Buffer.from(JSON.stringify(original) + '\n').equals(Buffer.from(raw)))
    throw new Error('Original enrollment canonical bytes differ');
  const disks = original.sourceDisks.map((row) => ({
    resourceId: row.resourceId,
    uniqueId: row.uniqueId,
    role: row.os ? 'os' : 'data',
    lun: row.os ? null : row.lun
  }));
  if (
    original.deploymentId !== wrapper.deploymentId ||
    original.normalIo.enrollmentId !== wrapper.enrollmentId ||
    original.sourceVm.vmId !== wrapper.source.vmId ||
    original.sourceVm.resourceId !== wrapper.source.vmResourceId ||
    JSON.stringify(disks) !== JSON.stringify(wrapper.source.disks) ||
    original.sourceDatabaseProfile !== wrapper.source.trustApproval.profile ||
    original.operatorApprovalSha256 !== wrapper.source.trustApproval.approvalSha256 ||
    original.sourceRuntimeInput.reference.path !== wrapper.source.trustApproval.originalSourceRuntimeInput.path ||
    original.sourceRuntimeInput.bytes !== wrapper.source.trustApproval.originalSourceRuntimeInput.bytes ||
    original.sourceRuntimeInput.reference.sha256 !== wrapper.source.trustApproval.originalSourceRuntimeInput.sha256 ||
    original.trustedObserver.toolProfileSha256 !== wrapper.source.trustApproval.qualifiedSourceToolsSha256 ||
    original.trustedObserver.schemaProfileSha256 !== wrapper.source.trustApproval.qualifiedSourceSchemaSha256 ||
    original.currentIssuer.signingPublicKey !== wrapper.issuerPublicKey ||
    original.currentIssuer.origin !== wrapper.issuer.origin ||
    JSON.stringify(original.currentIssuer.addresses) !== JSON.stringify(wrapper.issuer.addresses) ||
    original.currentIssuer.serverCertificateSha256 !== wrapper.issuer.serverCertificateSha256 ||
    original.currentIssuer.sourceBackendCertificateSha256 !== wrapper.issuer.sourceBackendCertificateSha256 ||
    original.currentIssuer.recipientBackendCertificateSha256 !== wrapper.issuer.recipientBackendCertificateSha256 ||
    original.authority.account !== wrapper.authorityBlob.account ||
    original.authority.container !== wrapper.authorityBlob.container ||
    original.authority.blob !== wrapper.authorityBlob.name
  )
    throw new Error('Current wrapper cannot replace original cloud/source/issuer enrollment');
  for (const purpose of ['fence', 'snapshotCapture', 'snapshotRead', 'authority'] as const) {
    const next = wrapper.principals[purpose],
      prior = original.principalCertificates[purpose];
    if (
      next.tenantId !== original.tenantId ||
      next.principalId !== (purpose === 'authority' ? original.authority.principalId : original.principals[purpose]) ||
      next.clientId !== prior.clientId ||
      next.certificateSha256 !== prior.certificateSha256 ||
      next.input.sha256 !== prior.materialSha256
    )
      throw new Error('Current wrapper cannot substitute original independently enrolled Azure principal/key');
  }

  return original;
}

export function parseCurrentColdAuthorityStartup(raw: Uint8Array): CurrentColdAuthorityStartup {
  return parseCanonicalProtectedColdInput(raw, CurrentColdAuthorityStartupSchema, 16384);
}

export function parseCurrentColdEnrollment(raw: Uint8Array): CurrentColdEnrollment {
  return parseCanonicalProtectedColdInput(raw, CurrentColdEnrollmentSchema, 65536);
}

export function assertCurrentColdPlanEnrollment(
  plan: unknown,
  enrollment: CurrentColdEnrollment,
  enrollmentBytes: Uint8Array
): ColdCurrentNativePlan {
  const p = ColdCurrentNativePlanSchema.parse(plan),
    sha = createHash('sha256').update(enrollmentBytes).digest('hex');
  if (
    p.authority.deploymentId !== enrollment.deploymentId ||
    p.authority.enrollmentId !== enrollment.enrollmentId ||
    p.authority.enrollmentSha256 !== sha ||
    p.target.principalCertificateSha256 !== enrollment.issuer.recipientBackendCertificateSha256 ||
    p.authority.issuerPublicKeySha256 !==
      createHash('sha256').update(Buffer.from(enrollment.issuerPublicKey, 'base64url')).digest('hex')
  )
    throw new Error('Current-native plan differs from independently enrolled A');
  return p;
}

function parseCanonicalProtectedColdInput<T>(raw: Uint8Array, schema: z.ZodType<T>, maximum: number): T {
  if (!raw.byteLength || raw.byteLength > maximum) throw new Error('Protected cold input byte cap differs');
  const value = schema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)));
  if (!Buffer.from(JSON.stringify(value) + '\n').equals(Buffer.from(raw)))
    throw new Error('Canonical protected cold JSON plus one LF required');
  return value;
}

/* Exact original FIRST/service/PostgreSQL provenance DATA types and codecs. */

/** Canonical approval/report digest ONLY. Never substitutes for legacy operation/receipt digests. */
export function recoveryDeploymentDigest(value: unknown): string {
  const bytes = JSON.stringify(canonical(value, new Set<object>(), 0));
  requireRecovery(Buffer.byteLength(bytes) <= 262144, 'Deployment record exceeds its finite bound');
  return createHash('sha256').update(bytes).digest('hex');
}

function canonicalCollection(value: object, ancestors: Set<object>, depth: number): unknown {
  if (Array.isArray(value)) {
    requireRecovery(
      value.length <= 4096 && Object.keys(value).length === value.length,
      'Deployment array exceeds bound or is sparse'
    );
    return value.map((item) => canonical(item, ancestors, depth + 1));
  }
  requirePlainObject(value);
  const entries: Array<[string, unknown]> = [],
    keys = Object.keys(value).sort(compareOrdinalStrings);
  requireRecovery(keys.length <= 256, 'Deployment object exceeds bound');
  for (const key of keys) entries.push([key, canonical((value as Record<string, unknown>)[key], ancestors, depth + 1)]);

  return Object.fromEntries(entries);
}

export interface RecoveryColdSourceServiceIdentity {
  readonly machineId: string;
  readonly computerId: string;
  readonly assignmentGeneration: number;
  readonly serviceId: string;
  readonly instanceId: string;
  readonly invocationId: string;
  readonly processBootId: string;
  readonly processStartTicks: string;
  readonly processId: number;
  readonly sourceReleaseSha256: string;
  readonly executableSha256: string;
  readonly producerSourceSha256: string;
  readonly producerCompiledSha256: string;
}

export type RecoveryColdPostgresConfigurationRole =
  'postgresql-main' | 'postgresql-auto' | 'postgresql-hba' | 'postgresql-ident' | 'postgresql-include';

export interface RecoveryColdApprovedPostgresFile {
  readonly rootOrdinal: number;
  readonly relativePath: string;
  readonly role: RecoveryColdPostgresConfigurationRole;
  readonly present: boolean;
  readonly filesystemUuid: string | null;
  readonly inode: string | null;
  readonly mtimeNs: string | null;
  readonly ctimeNs: string | null;
  readonly uid: number | null;
  readonly gid: number | null;
  readonly mode: number | null;
  readonly nlink: number | null;
  readonly bytes: number;
  readonly sha256: string | null;
}

export interface RecoveryColdApprovedPostgresDirectory {
  readonly rootOrdinal: number;
  readonly relativePath: string;
  readonly present: boolean;
  readonly filesystemUuid: string | null;
  readonly inode: string | null;
  readonly mtimeNs: string | null;
  readonly ctimeNs: string | null;
  readonly uid: number | null;
  readonly gid: number | null;
  readonly mode: number | null;
  readonly nlink: number | null;
  readonly entries: readonly Readonly<{ name: string; kind: 'regular' | 'directory' | 'symlink' | 'special' }>[];
  readonly selectedFiles: readonly string[];
}

export interface RecoveryColdApprovedPostgresInclude {
  readonly fromRootOrdinal: number;
  readonly fromRelativePath: string;
  readonly kind: 'include' | 'include_if_exists' | 'include_dir';
  readonly targetRootOrdinal: number;
  readonly targetRelativePath: string;
  readonly ordinal: number;
  readonly present: boolean;
}

/** Authenticated original H namespace, distinct from the diagnostic mount aliases.
 * Each source prefix maps to the qualified selected root's relative prefix; native joins exact root/FS identities. */
export interface RecoveryColdSourceFilesystemNamespace {
  readonly profile: 'gaia-original-source-filesystem-namespace-v1';
  readonly mountNamespaceId: string;
  readonly bindings: readonly Readonly<{
    originalPrefix: string;
    rootOrdinal: number;
    relativePrefix: string;
    filesystemUuid: string;
  }>[];
}

/** Operation-independent expected ORIGINAL source input, held and currently approved OUTSIDE H.
 * Data codecs never grant source/native/current-A authority. The original backend record is produced
 * by the maintained actual normal factory; the service envelope is independently joined at A. */
export interface RecoveryColdOriginalSourceRuntimeRecord {
  readonly version: 1;
  readonly profile: 'gaia-original-source-runtime-input-v1';
  readonly deploymentId: string;
  readonly sourceVmId: string;
  readonly sourceDatabaseProfile: 'trusted-source-authenticated-backup-v1';
  readonly backend: Readonly<{
    service: Readonly<RecoveryColdSourceServiceIdentity>;
    record: Readonly<BackendConfigurationObservationRecord>;
    filesystemNamespace: Readonly<RecoveryColdSourceFilesystemNamespace>;
    permissionQualifier: Readonly<RecoveryColdAuthorityProtectedInput>;
    ancestorContext: Readonly<RecoveryColdAuthorityProtectedInput>;
  }>;
  readonly postgres: Readonly<{
    profile: 'independently-approved-original-postgres-configuration-v1';
    toolProfileSha256: string;
    schemaProfileSha256: string;
    qualification: Readonly<{
      profile: 'gaia-qualified-original-postgres-configuration-v1';
      postgresBuildSha256: string;
      parserProfileSha256: string;
      configurationSha256: string;
      maxIdentifierLength: 63;
      input: Readonly<RecoveryColdAuthorityProtectedInput>;
    }>;
    files: readonly RecoveryColdApprovedPostgresFile[];
    directories: readonly RecoveryColdApprovedPostgresDirectory[];
    includes: readonly RecoveryColdApprovedPostgresInclude[];
  }>;
}

/** Historical V1 public type remains available; V2 adds original observed context DATA only. */
export type RecoveryColdOriginalSourceRuntimeRecordV1 = RecoveryColdOriginalSourceRuntimeRecord;

export interface RecoveryColdOriginalSourceRuntimeRecordV2 extends Omit<
  RecoveryColdOriginalSourceRuntimeRecord,
  'version' | 'profile' | 'backend'
> {
  readonly version: 2;
  readonly profile: 'gaia-original-source-runtime-input-v2';
  readonly backend: RecoveryColdOriginalSourceRuntimeRecord['backend'] &
    Readonly<{
      executionContext: Readonly<import('@gaia-framework/workspace-machine-protocol').ColdSourceExecutionContext>;
    }>;
}

export type RecoveryColdSourceRuntimeRecord =
  RecoveryColdOriginalSourceRuntimeRecord | RecoveryColdOriginalSourceRuntimeRecordV2;

/** Root-only external qualification original. Parsing a reference does not qualify historical service facts. */
export function parseRecoveryColdNormalQualificationInputReference(
  value: unknown
): RecoveryColdAuthorityProtectedInput {
  const input = parseRecoveryColdAuthorityProtectedInput(value);
  requireRecovery(input.bytes <= 65536, 'Complete native qualification/ancestor input exceeds64KiB');
  return input;
}

/* Original strict V2 NONADMITTING bootstrap codecs; no legacy native admission. */

export interface RecoveryColdProtectedInput {
  reference: RecoveryRecordReference;
  bytes: number;
  original: { dev: string; ino: string; ctimeNs: string; mtimeNs: string; uid: 0; gid: 10001; mode: 0o440; nlink: 1 };
}

/** Independently enrolled, operation-independent bootstrap facts only. There is deliberately no
 * sourceRuntimeInput, cut, recipient, native birth or admission capability in this profile. */
export interface RecoveryColdIssuerBootstrapEnrollment {
  readonly version: 1;
  readonly profile: 'gaia-cold-issuer-bootstrap-v1';
  readonly deploymentId: string;
  readonly enrollmentId: string;
  readonly sourceVmId: string;
  readonly sourceDatabaseProfile: 'trusted-source-authenticated-backup-v1';
  readonly currentIssuer: Readonly<RecoveryColdEnrollment['currentIssuer']>;
  readonly sourceService: Readonly<
    Pick<
      RecoveryColdSourceServiceIdentity,
      | 'machineId'
      | 'computerId'
      | 'assignmentGeneration'
      | 'serviceId'
      | 'instanceId'
      | 'sourceReleaseSha256'
      | 'executableSha256'
      | 'producerSourceSha256'
      | 'producerCompiledSha256'
    >
  >;
}

export function parseRecoveryColdIssuerBootstrapEnrollment(
  input: unknown
): Readonly<RecoveryColdIssuerBootstrapEnrollment> {
  const row = deploymentRecord(input, [
    'version',
    'profile',
    'deploymentId',
    'enrollmentId',
    'sourceVmId',
    'sourceDatabaseProfile',
    'currentIssuer',
    'sourceService'
  ]);
  requireRecovery(
    row.version === 1 &&
      row.profile === 'gaia-cold-issuer-bootstrap-v1' &&
      row.sourceDatabaseProfile === 'trusted-source-authenticated-backup-v1',
    'Non-admitting trusted-source bootstrap profile required'
  );
  const issuer = deploymentRecord(row.currentIssuer, [
    'origin',
    'audience',
    'addresses',
    'signingPublicKey',
    'serverCertificateSha256',
    'serverTrustCaPem',
    'adminCertificateSha256',
    'sourceBackendCertificateSha256',
    'recipientBackendCertificateSha256'
  ]);
  const origin = coldOrigin(issuer.origin),
    audience = deploymentText(issuer.audience),
    signingPublicKey = deploymentText(issuer.signingPublicKey),
    publicBytes = Buffer.from(signingPublicKey, 'base64url');
  requireRecovery(
    audience === 'wss:' + origin.slice('https:'.length) + '/v1/cold-authority/machine' &&
      publicBytes.length === 32 &&
      publicBytes.toString('base64url') === signingPublicKey,
    'Exact bootstrap issuer audience/key required'
  );
  const service = deploymentRecord(row.sourceService, [
    'machineId',
    'computerId',
    'assignmentGeneration',
    'serviceId',
    'instanceId',
    'sourceReleaseSha256',
    'executableSha256',
    'producerSourceSha256',
    'producerCompiledSha256'
  ]);
  requireRecovery(
    Number.isSafeInteger(service.assignmentGeneration) && (service.assignmentGeneration as number) > 0,
    'Original independently enrolled source assignment required'
  );
  const result: RecoveryColdIssuerBootstrapEnrollment = {
    version: 1,
    profile: 'gaia-cold-issuer-bootstrap-v1',
    deploymentId: deploymentUuid(row.deploymentId),
    enrollmentId: deploymentUuid(row.enrollmentId),
    sourceVmId: deploymentUuid(row.sourceVmId),
    sourceDatabaseProfile: 'trusted-source-authenticated-backup-v1',
    currentIssuer: {
      origin,
      audience,
      addresses: coldStrings(issuer.addresses, 1, 4, coldIssuerIpv4).sort(compareOrdinalStrings),
      signingPublicKey,
      serverCertificateSha256: deploymentDigest(issuer.serverCertificateSha256),
      serverTrustCaPem: parseRecoveryColdIssuerServerTrustCa(issuer.serverTrustCaPem),
      adminCertificateSha256: coldStrings(issuer.adminCertificateSha256, 1, 5, deploymentDigest),
      sourceBackendCertificateSha256: deploymentDigest(issuer.sourceBackendCertificateSha256),
      recipientBackendCertificateSha256: deploymentDigest(issuer.recipientBackendCertificateSha256)
    },
    sourceService: {
      machineId: deploymentUuid(service.machineId),
      computerId: deploymentUuid(service.computerId),
      assignmentGeneration: service.assignmentGeneration as number,
      serviceId: deploymentText(service.serviceId),
      instanceId: deploymentText(service.instanceId),
      sourceReleaseSha256: deploymentDigest(service.sourceReleaseSha256),
      executableSha256: deploymentDigest(service.executableSha256),
      producerSourceSha256: deploymentDigest(service.producerSourceSha256),
      producerCompiledSha256: deploymentDigest(service.producerCompiledSha256)
    }
  };
  const peers = [
    result.currentIssuer.serverCertificateSha256,
    result.currentIssuer.sourceBackendCertificateSha256,
    result.currentIssuer.recipientBackendCertificateSha256,
    ...result.currentIssuer.adminCertificateSha256
  ];
  requireRecovery(
    new Set(peers).size === peers.length,
    'Bootstrap source/backend/server/admin certificate roles must be distinct'
  );
  freezeBootstrapConfiguration(result);
  requireRecovery(
    Buffer.byteLength(JSON.stringify(result) + '\n') <= 262144,
    'Bootstrap enrollment exceeds fixed protected input cap'
  );
  return result;
}

function freezeBootstrapConfiguration(value: unknown): void {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(freezeBootstrapConfiguration);
    Object.freeze(value);
  }
}

/** Explicit initial-enrollment successor. The original v1 parser above never accepts these fields.
 * This validates independently protected DATA, not accepted TLS/admin/private-key custody. */
export interface RecoveryColdIssuerBootstrapEnrollmentV2 {
  readonly version: 2;
  readonly profile: 'gaia-cold-issuer-bootstrap-v2';
  readonly bootstrapAttemptId: string;
  readonly deploymentId: string;
  readonly enrollmentId: string;
  readonly sourceVmId: string;
  readonly sourceDatabaseProfile: 'trusted-source-authenticated-backup-v1';
  readonly currentIssuer: RecoveryColdIssuerBootstrapEnrollment['currentIssuer'];
  readonly sourceService: RecoveryColdIssuerBootstrapEnrollment['sourceService'];
  readonly sourceSubject: Readonly<{
    machineId: string;
    computerId: string;
    userId: string;
    publicKey: string;
    publicKeySha256: string;
    assignmentGeneration: number;
  }>;
  readonly keyDomains: Readonly<{
    server: Readonly<{ certificateSha256: string; spkiSha256: string }>;
    issuerSigning: Readonly<{ spkiSha256: string }>;
    sourceBackend: Readonly<{ certificateSha256: string; spkiSha256: string }>;
    recipientBackend: Readonly<{ certificateSha256: string; spkiSha256: string }>;
    machineManagement: readonly Readonly<{ spkiSha256: string }>[];
    administrators: readonly Readonly<{ certificateSha256: string; spkiSha256: string }>[];
  }>;
}

export function parseRecoveryColdIssuerBootstrapEnrollmentV2(
  input: unknown
): Readonly<RecoveryColdIssuerBootstrapEnrollmentV2> {
  const row = deploymentRecord(input, [
    'version',
    'profile',
    'bootstrapAttemptId',
    'deploymentId',
    'enrollmentId',
    'sourceVmId',
    'sourceDatabaseProfile',
    'currentIssuer',
    'sourceService',
    'sourceSubject',
    'keyDomains'
  ]);
  requireRecovery(
    row.version === 2 && row.profile === 'gaia-cold-issuer-bootstrap-v2',
    'Explicit initial enrollment bootstrap-v2 required'
  );
  const original = parseRecoveryColdIssuerBootstrapEnrollment({
    version: 1,
    profile: 'gaia-cold-issuer-bootstrap-v1',
    deploymentId: row.deploymentId,
    enrollmentId: row.enrollmentId,
    sourceVmId: row.sourceVmId,
    sourceDatabaseProfile: row.sourceDatabaseProfile,
    currentIssuer: row.currentIssuer,
    sourceService: row.sourceService
  });
  const subject = deploymentRecord(row.sourceSubject, [
    'machineId',
    'computerId',
    'userId',
    'publicKey',
    'publicKeySha256',
    'assignmentGeneration'
  ]);
  const publicKey = deploymentText(subject.publicKey),
    raw = Buffer.from(publicKey, 'base64url');
  requireRecovery(
    raw.length === 32 && raw.toString('base64url') === publicKey,
    'Original application public key must be canonical raw Ed25519'
  );
  const publicKeySha256 = deploymentDigest(subject.publicKeySha256);
  requireRecovery(
    createHash('sha256').update(raw).digest('hex') === publicKeySha256,
    'Original application public material hash differs'
  );
  const sourceSubject = {
    machineId: deploymentUuid(subject.machineId),
    computerId: deploymentUuid(subject.computerId),
    userId: deploymentText(subject.userId),
    publicKey,
    publicKeySha256,
    assignmentGeneration: subject.assignmentGeneration as number
  };
  requireRecovery(
    sourceSubject.userId.length <= 4096 &&
      sourceSubject.machineId === original.sourceService.machineId &&
      sourceSubject.computerId === original.sourceService.computerId &&
      sourceSubject.assignmentGeneration === original.sourceService.assignmentGeneration,
    'Independently enrolled original application subject and service differ'
  );
  const domains = deploymentRecord(row.keyDomains, [
    'server',
    'issuerSigning',
    'sourceBackend',
    'recipientBackend',
    'machineManagement',
    'administrators'
  ]);
  const certificateDomain = (value: unknown): Readonly<{ certificateSha256: string; spkiSha256: string }> => {
    const entry = deploymentRecord(value, ['certificateSha256', 'spkiSha256']);
    return Object.freeze({
      certificateSha256: deploymentDigest(entry.certificateSha256),
      spkiSha256: deploymentDigest(entry.spkiSha256)
    });
  };
  const signingDomain = (value: unknown): Readonly<{ spkiSha256: string }> => {
    const entry = deploymentRecord(value, ['spkiSha256']);
    return Object.freeze({ spkiSha256: deploymentDigest(entry.spkiSha256) });
  };
  const server = certificateDomain(domains.server),
    issuerSigning = signingDomain(domains.issuerSigning),
    sourceBackend = certificateDomain(domains.sourceBackend),
    recipientBackend = certificateDomain(domains.recipientBackend);
  requireRecovery(
    server.certificateSha256 === original.currentIssuer.serverCertificateSha256 &&
      sourceBackend.certificateSha256 === original.currentIssuer.sourceBackendCertificateSha256 &&
      recipientBackend.certificateSha256 === original.currentIssuer.recipientBackendCertificateSha256,
    'Certificate domains must bind exact independently enrolled role leaves'
  );
  const spki = (key: string): string =>
    createHash('sha256')
      .update(
        createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key }, format: 'jwk' }).export({
          format: 'der',
          type: 'spki'
        })
      )
      .digest('hex');
  requireRecovery(
    issuerSigning.spkiSha256 === spki(original.currentIssuer.signingPublicKey),
    'Issuer signing domain differs from actual enrolled material'
  );
  requireRecovery(
    Array.isArray(domains.machineManagement) &&
      domains.machineManagement.length <= 128 &&
      Array.isArray(domains.administrators) &&
      domains.administrators.length >= 1 &&
      domains.administrators.length <= 5,
    'Complete bounded independently enrolled management/admin domains required'
  );
  const machineManagement = domains.machineManagement.map(signingDomain),
    administrators = domains.administrators.map(certificateDomain);
  requireRecovery(
    new Set(machineManagement.map((value) => value.spkiSha256)).size === machineManagement.length,
    'Duplicate management domain inventory refused'
  );
  const adminCertificates = administrators.map((value) => value.certificateSha256);
  requireRecovery(
    new Set(adminCertificates).size === administrators.length &&
      adminCertificates.length === original.currentIssuer.adminCertificateSha256.length &&
      original.currentIssuer.adminCertificateSha256.every((value) => adminCertificates.includes(value)),
    'Every allowed admin certificate must have exactly one independently enrolled key domain'
  );
  const outsideAdmin = new Set([
    server.spkiSha256,
    issuerSigning.spkiSha256,
    sourceBackend.spkiSha256,
    recipientBackend.spkiSha256,
    spki(publicKey),
    ...machineManagement.map((value) => value.spkiSha256)
  ]);
  const adminKeys = new Set<string>();
  for (const admin of administrators) {
    requireRecovery(
      !outsideAdmin.has(admin.spkiSha256) && !adminKeys.has(admin.spkiSha256),
      'An administrator leaf sharing application/server/issuer/backend/management/admin key material cannot authorize enrollment'
    );
    adminKeys.add(admin.spkiSha256);
  }
  const bootstrapAttemptId = deploymentUuid(row.bootstrapAttemptId);
  requireRecovery(
    ![
      original.deploymentId,
      original.enrollmentId,
      original.sourceVmId,
      sourceSubject.machineId,
      sourceSubject.computerId,
      original.sourceService.instanceId
    ].includes(bootstrapAttemptId),
    'Independent bootstrap attempt cannot be an application/deployment/VM/service instance identity'
  );
  const result: RecoveryColdIssuerBootstrapEnrollmentV2 = {
    version: 2,
    profile: 'gaia-cold-issuer-bootstrap-v2',
    bootstrapAttemptId,
    deploymentId: original.deploymentId,
    enrollmentId: original.enrollmentId,
    sourceVmId: original.sourceVmId,
    sourceDatabaseProfile: original.sourceDatabaseProfile,
    currentIssuer: original.currentIssuer,
    sourceService: original.sourceService,
    sourceSubject,
    keyDomains: { server, issuerSigning, sourceBackend, recipientBackend, machineManagement, administrators }
  };
  freezeBootstrapConfiguration(result);
  requireRecovery(
    Buffer.byteLength(JSON.stringify(result) + '\n') <= 262144,
    'Complete bootstrap-v2 input exceeds protected cap'
  );
  return result;
}

export function parseRecoveryColdEnrollmentStatic(input: unknown): RecoveryColdEnrollmentStatic {
  return parseColdEnrollmentProfile(input, 'static');
}

function canonical(value: unknown, ancestors: Set<object>, depth: number): unknown {
  requireRecovery(depth <= 16, 'Deployment value nesting exceeds bound');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    requireRecovery(Number.isSafeInteger(value), 'Unsafe deployment numeric value');
    return value;
  }
  requireRecovery(
    typeof value === 'object' && value !== undefined && !ancestors.has(value),
    'Unsupported deployment value'
  );
  ancestors.add(value);
  try {
    return canonicalCollection(value, ancestors, depth);
  } finally {
    ancestors.delete(value);
  }
}

/** Explicit current composite capture DATA. Native machine files belong to the
 * separately enrolled execution participant; Azure source disks never imply
 * that physical custody. Only Host's same-original base factory grants use. */
const currentCaptureDirectory = z
  .object({ path, device: z.string().regex(/^(0|[1-9][0-9]{0,29})$/), inode: z.string().regex(/^[1-9][0-9]{0,29}$/) })
  .strict();
export const CurrentExecutionCaptureHostSchema = z
  .object({
    host: z
      .string()
      .regex(/^[A-Za-z0-9_.:-]{1,253}$/)
      .refine((value) => !value.startsWith('-')),
    port: z.number().int().min(1).max(65535),
    user: z
      .string()
      .regex(/^[A-Za-z0-9_.-]{1,64}$/)
      .refine((value) => !value.startsWith('-')),
    hostKeyAlias: z
      .string()
      .regex(/^[A-Za-z0-9_.:-]{1,253}$/)
      .refine((value) => !value.startsWith('-')),
    hostUuid: z.string().check(z.uuid()),
    principalSid: z.string().regex(/^S-1-5-[0-9-]{1,180}$/),
    scriptSha256: digest,
    readerScriptSha256: digest,
    topologySha256: digest,
    topologyTemplateSha256: digest,
    selectionSha256: digest,
    originalSha256: digest,
    sshSha256: digest,
    credential: CurrentColdInputReferenceSchema,
    knownHosts: CurrentColdInputReferenceSchema,
    receiptDirectory: currentCaptureDirectory
  })
  .strict();
const currentSourceQHost = CurrentExecutionCaptureHostSchema.omit({
  scriptSha256: true,
  readerScriptSha256: true,
  topologySha256: true,
  topologyTemplateSha256: true,
  selectionSha256: true,
  originalSha256: true
})
  .extend({ importerSha256: digest, protectScriptSha256: digest, nativePolicySha256: digest })
  .strict();
export const CurrentColdSourceQInstructionSchema = z
  .object({ version: z.literal(1), profile: z.literal('gaia-current-composite-source-q-v1'), host: currentSourceQHost })
  .strict();

/** Local protected preparation inputs only. These bytes grant no recipient
 * observation, FIRST, installation, key-possession or admission authority. */
export const CurrentWholeTransformInputsSchema = z
  .object({
    version: z.literal(1),
    profile: z.literal('gaia-current-whole-deployment-transform-inputs-v1'),
    recipientEndpoint: z
      .string()
      .check(z.url())
      .refine((value) => {
        const endpoint = new URL(value);
        return (
          endpoint.protocol === 'wss:' && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash
        );
      }),
    recipientKey: CurrentColdInputReferenceSchema,
    recipientTls: CurrentColdInputReferenceSchema,
    recipientBlobKey: CurrentColdInputReferenceSchema
  })
  .strict()
  .superRefine((input, context) => {
    const refs = Object.values(input).filter((value): value is CurrentColdInputReference => typeof value === 'object');
    if (new Set(refs.map((ref) => ref.path)).size !== refs.length)
      context.addIssue({ code: 'custom', message: 'Independent transform material inputs must not alias' });
  });
export type CurrentWholeTransformInputs = z.infer<typeof CurrentWholeTransformInputsSchema>;
export const CURRENT_WHOLE_TRANSFORM_MATERIAL_ROLES = Object.freeze([
  'recipientKey',
  'recipientTls',
  'recipientBlobKey'
] as const);
export type CurrentWholeTransformMaterialRole = (typeof CURRENT_WHOLE_TRANSFORM_MATERIAL_ROLES)[number];

export const CurrentColdCaptureInstructionSchema = z
  .object({
    version: z.literal(1),
    profile: z.literal('gaia-current-native-composite-capture-instruction-v1'),
    operationId: z.string().check(z.uuid()),
    backupId: z.string().check(z.uuid()),
    deploymentId: z.string().check(z.uuid()),
    enrollmentId: z.string().check(z.uuid()),
    staticEnrollmentSha256: digest,
    operatorApprovalSha256: digest,
    notBeforeUtc: z.string().check(z.iso.datetime({ precision: 3 })),
    deadlineUtc: z.string().check(z.iso.datetime({ precision: 3 })),
    inspection: CurrentColdSourceQInstructionSchema.optional(),
    transformation: CurrentWholeTransformInputsSchema.optional(),
    restoreInputStaging: z.literal(true).optional(),
    execution: z
      .object({
        host: CurrentExecutionCaptureHostSchema,
        vm: z
          .object({
            id: z.string().check(z.uuid()),
            configurationId: z
              .string()
              .min(1)
              .max(512)
              // eslint-disable-next-line no-control-regex -- Reject controls in the protected VM configuration identity.
              .regex(/^[^\u0000-\u001f\u007f]+$/),
            creationTime: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(?:\d{4})?Z$/)
          })
          .strict(),
        source: ColdCurrentNativeCaptureSourceSchema,
        machineDataReference: z.string().min(1).max(256),
        exportReference: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/),
        transferDirectory: currentCaptureDirectory
      })
      .strict(),
    outputs: z
      .object({
        sourceDirectory: currentCaptureDirectory,
        receiptDirectory: currentCaptureDirectory,
        ciphertextDirectory: currentCaptureDirectory,
        ciphertextName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/),
        keyId: z.string().min(1).max(256),
        key: CurrentColdInputReferenceSchema
      })
      .strict()
  })
  .strict()
  .superRefine((instruction, context) => {
    const fail = (message: string) => context.addIssue({ code: 'custom', message });
    if (Date.parse(instruction.notBeforeUtc) >= Date.parse(instruction.deadlineUtc))
      fail('Planned capture must precede its original deadline');
    const inputs = [
      instruction.outputs.key,
      instruction.execution.host.credential,
      instruction.execution.host.knownHosts,
      ...(instruction.inspection
        ? [instruction.inspection.host.credential, instruction.inspection.host.knownHosts]
        : []),
      ...(instruction.transformation
        ? CURRENT_WHOLE_TRANSFORM_MATERIAL_ROLES.map((role) => instruction.transformation![role])
        : [])
    ];
    if (instruction.transformation && !instruction.inspection)
      fail('Whole-deployment preparation requires the SAME actual source inspection');
    if (instruction.restoreInputStaging && !instruction.transformation)
      fail('Explicit restore-input staging requires the SAME whole preparation and source inspection');
    if (new Set(inputs.map((input) => input.path)).size !== inputs.length)
      fail('Distinct original key/transport inputs required');
    if (instruction.outputs.key.bytes !== 32) fail('Original capture key must be exactly 32 bytes');
    const directories = [
      instruction.execution.host.receiptDirectory,
      instruction.execution.transferDirectory,
      instruction.outputs.sourceDirectory,
      instruction.outputs.receiptDirectory,
      instruction.outputs.ciphertextDirectory,
      ...(instruction.inspection ? [instruction.inspection.host.receiptDirectory] : [])
    ];
    if (
      inputs.some((input) =>
        directories.some((directory) => input.path === directory.path || input.path.startsWith(directory.path + '/'))
      )
    )
      fail('Protected originals must be outside capture outputs');
    const identities = directories.map((directory) => directory.device + ':' + directory.inode);
    if (new Set(identities).size !== identities.length) fail('Independent capture directory roles must not alias');
    for (let index = 0; index < directories.length; index++)
      for (let other = index + 1; other < directories.length; other++) {
        const a = directories[index].path,
          b = directories[other].path;
        if (a === b || a.startsWith(b + '/') || b.startsWith(a + '/'))
          fail('Capture directories must be disjoint original parents');
      }
    if (
      instruction.execution.source.assignment.machineId === instruction.operationId ||
      instruction.backupId === instruction.operationId
    )
      fail('Original machine, capture and backup identities must remain distinct');
  });
export type CurrentColdCaptureInstruction = z.infer<typeof CurrentColdCaptureInstructionSchema>;
export type CurrentExecutionCaptureHost = z.infer<typeof CurrentExecutionCaptureHostSchema>;
export function parseCurrentColdCaptureInstruction(raw: Uint8Array): CurrentColdCaptureInstruction {
  return parseCanonicalProtectedColdInput(raw, CurrentColdCaptureInstructionSchema, 65536);
}
