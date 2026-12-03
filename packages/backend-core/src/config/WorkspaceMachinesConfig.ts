import { z } from 'zod';
import { X509Certificate } from 'node:crypto';
import { supportsGuiWorkspaceReservation } from '@gaia-framework/workspace-machine-protocol';

const pinnedImage = z.string().regex(/^sha256:[a-f0-9]{64}$/, 'Machine images must use a pinned SHA-256 identity');
export const WorkspaceMachineProfileSchema = z.object({
  architecture: z.enum(['linux/amd64', 'linux/arm64']),
  supervisorImage: pinnedImage,
  workloadImage: pinnedImage,
  cpuMillis: z.coerce.number().int().min(100).max(64_000),
  memoryBytes: z.coerce.number().int().min(134_217_728).max(274_877_906_944),
  guiProfile: z.literal('gui-v1').optional(),
  guiActivityVersion: z.literal(1).optional(),
  desktopMaxFps: z.literal(60).optional(),
}).strict().superRefine((profile, context) => {
  if (profile.desktopMaxFps && profile.guiProfile !== 'gui-v1') {
    context.addIssue({ code: 'custom', path: ['desktopMaxFps'], message: 'High frame rate requires a GUI machine profile' });
  }
  if (profile.guiActivityVersion === 1 && profile.guiProfile !== 'gui-v1') {
    context.addIssue({ code: 'custom', path: ['guiActivityVersion'], message: 'GUI activity tracking requires a private GUI profile' });
  }
  if (profile.guiProfile === 'gui-v1' && !supportsGuiWorkspaceReservation(profile)) {
    context.addIssue({ code: 'custom', path: ['guiProfile'], message: 'GUI machine profile is below the supported workspace minimum' });
  }
});

function managementAudience(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'wss:' && !url.username && !url.password && !url.search && !url.hash
      && url.pathname === '/workspace-machines/connect';
  } catch { return false; }
}

function managementEnabled(value: unknown): unknown {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

export const WorkspaceMachinesSchema = z.object({
  enabled: z.preprocess(managementEnabled, z.boolean()).default(false),
  initialNativeCapacity: z.object({ enabled: z.preprocess(managementEnabled, z.boolean()).default(false) }).strict().optional(),
  audience: z.string().check(z.url()).refine(managementAudience, 'Machine audience must be the dedicated WSS management path').optional(),
  authorityKey: z.string().refine(value => {
    const key = Buffer.from(value, 'base64');
    try { return key.length === 32 && key.toString('base64') === value; }
    finally { key.fill(0); }
  }, 'Machine authority requires a canonical base64 256-bit key').optional(),
  enrollmentSeconds: z.coerce.number().int().min(1).max(600).default(300),
  credentialSeconds: z.coerce.number().int().min(1).max(300).default(300),
  callbackCaPem: z.string().max(16_384).refine(value => {
    try {
      new X509Certificate(value);
      return !value.includes('PRIVATE KEY');
    }
    catch { return false; }
  }, 'Machine callback CA must be a public X.509 certificate').optional(),
}).strict().superRefine((value, context) => {
  if (!value.enabled) {
    if (value.initialNativeCapacity?.enabled) context.addIssue({ code: 'custom', path: ['initialNativeCapacity', 'enabled'], message: 'Initial native capacity requires enabled machine management' });
    return;
  }
  for (const field of ['audience', 'authorityKey'] as const) {
    if (!value[field]) context.addIssue({ code: 'custom', path: [field], message: 'Enabled machine management requires this setting' });
  }
});
