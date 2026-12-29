import { z } from 'zod';
import { hostedDataDiskSkus } from '../shared/domain/models/workspaces/Computer.js';

const uuid = z.string().check(z.uuid());
const resource = '[A-Za-z0-9_().-]+';
const sub = '/subscriptions/[a-f0-9-]{36}/resourceGroups/' + resource + '/providers/';
function resourceId(providerPath: string) {
  return z.string().max(1024).regex(new RegExp('^' + sub + providerPath + '$', 'i'));
}

const profileIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);
const vmSizeSchema = z.string().regex(/^Standard_[A-Za-z0-9_]+$/);
const label = z.string().trim().min(1).max(80);
const galleryVersion = resourceId(String.raw`Microsoft\.Compute/galleries/` + resource + '/images/' + resource + String.raw`/versions/[0-9]+\.[0-9]+\.[0-9]+`);
const hardware = z.object({ vcpus: z.number().int().positive(), memoryGiB: z.number().positive() }).strict().optional();
const dataDiskGiB = z.coerce.number().int().min(16).max(1024);
const dataDiskSku = z.enum(hostedDataDiskSkus);
const fleetLimit = z.union([z.literal('unlimited'), z.coerce.number().int().min(1).max(10000)]);
const storageLimit = z.union([z.literal('unlimited'), z.coerce.number().int().min(16).max(10240000)]);
const costEstimate = z.string().trim().min(1).max(180);

export const AzureHostedComputersSchema = z.object({
  profileId: profileIdSchema,
  displayName: label.optional(), hardware,
  costEstimate: costEstimate.optional(),
  additionalSizes: z.array(z.object({
    profileId: profileIdSchema, displayName: label, vmSize: vmSizeSchema, costEstimate, hardware, imageVersionId: galleryVersion.optional(),
    dataDiskGiB: dataDiskGiB.optional(), dataDiskSku: dataDiskSku.optional(),
  }).strict()).min(1).max(16).optional(),
  subscriptionId: uuid, resourceGroup: z.string().regex(/^[A-Za-z0-9_()-][A-Za-z0-9_.()-]{0,89}$/),
  location: z.string().regex(/^[a-z0-9]+$/), vmSize: vmSizeSchema,
  subnetId: resourceId(String.raw`Microsoft\.Network/virtualNetworks/` + resource + '/subnets/' + resource),
  securityGroupId: resourceId(String.raw`Microsoft\.Network/networkSecurityGroups/` + resource),
  imageVersionId: galleryVersion,
  guestReleaseSha256: z.string().regex(/^[a-f0-9]{64}$/),
  operatorPublicKey: z.string().max(4096).regex(/^(?:ssh-rsa|ssh-ed25519) [a-zA-Z0-9+/]+=*$/),
  dataDiskGiB, dataDiskSku: dataDiskSku.default('StandardSSD_LRS'),
  idleDeallocateMinutes: z.coerce.number().int().min(1).max(43_200).optional(),
  tenantId: uuid,
  allocatorClientId: uuid,
  allocatorCredential: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('managed-identity') }).strict(),
    z.object({ kind: z.literal('workload-identity'), tokenFile: z.string().min(1) }).strict(),
    z.object({ kind: z.literal('certificate'), certificatePath: z.string().min(1) }).strict(),
  ]),
  guestAudience: z.string().regex(/^api:\/\/[a-f0-9-]{36}$/i),
  limits: z.object({
    maxComputers: fleetLimit,
    maxActiveVms: fleetLimit,
    maxRetainedGiB: storageLimit,
  }).strict(),
}).strict().superRefine((value, ctx) => {
  const ids = [value.profileId, ...(value.additionalSizes ?? []).map(size => size.profileId)];
  if (new Set(ids).size !== ids.length || ((value.additionalSizes?.length ?? 0) > 0 && !value.costEstimate)) {
    ctx.addIssue({ code: 'custom', path: ['additionalSizes'], message: 'Use unique profile IDs and provide a cost estimate for each hosted size including the primary size' });
  }
  for (const field of ['subnetId', 'securityGroupId', 'imageVersionId'] as const) {
    if (!value[field].toLowerCase().startsWith('/subscriptions/' + value.subscriptionId.toLowerCase() + '/')) {
      ctx.addIssue({ code: 'custom', path: [field], message: 'Azure resource must belong to the approved subscription' });
    }
  }
  for (const [index, size] of (value.additionalSizes ?? []).entries()) {
    if (size.dataDiskGiB !== undefined && value.limits.maxRetainedGiB !== 'unlimited' && size.dataDiskGiB > value.limits.maxRetainedGiB) {
      ctx.addIssue({ code: 'custom', path: ['additionalSizes', index, 'dataDiskGiB'], message: 'The retained storage limit must admit one disk of this size' });
    }
    if (size.imageVersionId && !size.imageVersionId.toLowerCase().startsWith('/subscriptions/' + value.subscriptionId.toLowerCase() + '/')) {
      ctx.addIssue({ code: 'custom', path: ['additionalSizes', index, 'imageVersionId'], message: 'Gallery version must belong to the approved subscription' });
    }
  }
  const { maxRetainedGiB, maxActiveVms, maxComputers } = value.limits;
  if ((maxRetainedGiB !== 'unlimited' && maxRetainedGiB < value.dataDiskGiB)
    || (maxActiveVms !== 'unlimited' && maxComputers !== 'unlimited' && maxActiveVms > maxComputers)) {
    ctx.addIssue({ code: 'custom', path: ['limits'], message: 'Limits must admit one DATA disk and bound the active VM count' });
  }
});
export type AzureHostedComputersConfig = z.infer<typeof AzureHostedComputersSchema>;

/** Every size shares the installation's cloud identity, signed agent release and quota ledger. */
export function hostedSizePolicies(config: AzureHostedComputersConfig): AzureHostedComputersConfig[] {
  return [config, ...(config.additionalSizes ?? []).map(size => ({
    ...config, ...size, hardware: size.hardware, imageVersionId: size.imageVersionId ?? config.imageVersionId,
    dataDiskGiB: size.dataDiskGiB ?? config.dataDiskGiB, dataDiskSku: size.dataDiskSku ?? config.dataDiskSku,
  }))];
}
