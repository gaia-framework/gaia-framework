import { createHash } from 'node:crypto';

/** Protected local operator policy. This is never a Run, publisher, or machine credential. */
export interface GuiRuntimePolicy {
  readonly version: 1;
  readonly architecture: 'linux/amd64' | 'linux/arm64';
  readonly supervisorImage: string;
  readonly workloadImage: string;
  readonly publicHttps?: { readonly excludedDomains: readonly string[]; readonly excludedIpv4: readonly string[] };
  readonly destinations: readonly { readonly host: string; readonly ipv4: readonly string[] }[];
}

export function guiObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function guiKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
}

export function guiHostname(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 253 && value === value.toLowerCase()
    && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value)
    && !['localhost', 'local', 'internal', 'invalid', 'test'].some(suffix => value === suffix || value.endsWith('.' + suffix));
}

/** Deliberately conservative IPv4-only public endpoint profile; special-purpose space is denied. */
export function publicGuiIPv4(value: unknown): value is string {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value)) return false;
  const octets = value.split('.').map(Number);
  if (octets.some(part => part > 255)) return false;
  const [a, b, c] = octets;

  return !(a === 0 || a === 10 || a === 127 || a >= 224
    || a === 100 && b >= 64 && b <= 127 || a === 169 && b === 254
    || a === 172 && b >= 16 && b <= 31 || a === 192 && (b === 0 || b === 168 || b === 88 && c === 99 || b === 31 && c === 196 || b === 52 && c === 193 || b === 175 && c === 48)
    || a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)
    || a === 203 && b === 0 && c === 113 || value === '168.63.129.16');
}

function image(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[a-zA-Z0-9./:_-]+@)?sha256:[a-f0-9]{64}$/.test(value);
}

function parsePublicHttps(value: unknown): NonNullable<GuiRuntimePolicy['publicHttps']> {
  if (!guiObject(value) || !guiKeys(value, ['excludedDomains', 'excludedIpv4'])) throw new Error('Invalid public HTTPS policy');
  const { excludedDomains, excludedIpv4 } = value;
  if (!Array.isArray(excludedDomains) || excludedDomains.length > 64 || !excludedDomains.every(guiHostname)
    || !Array.isArray(excludedIpv4) || excludedIpv4.length > 64 || !excludedIpv4.every(publicGuiIPv4)) {
    throw new Error('Invalid public HTTPS exclusions');
  }
  return Object.freeze({ excludedDomains: Object.freeze([...excludedDomains]), excludedIpv4: Object.freeze([...excludedIpv4]) });
}

export function parseGuiRuntimePolicy(value: unknown): GuiRuntimePolicy {
  if (!guiObject(value)) throw new Error('Invalid GUI runtime policy');
  const fields = ['version', 'architecture', 'supervisorImage', 'workloadImage', 'destinations'];
  const publicHttps = Object.hasOwn(value, 'publicHttps') ? parsePublicHttps(value.publicHttps) : undefined;
  if (!guiKeys(value, publicHttps ? [...fields, 'publicHttps'] : fields)
    || value.version !== 1 || value.architecture !== 'linux/amd64' && value.architecture !== 'linux/arm64'
    || !image(value.supervisorImage) || !image(value.workloadImage) || !Array.isArray(value.destinations)
    || value.destinations.length > 16) throw new Error('Invalid GUI runtime policy');
  const destinations = value.destinations.map((row: unknown) => {
    if (!guiObject(row) || !guiKeys(row, ['host', 'ipv4']) || !guiHostname(row.host)
      || !Array.isArray(row.ipv4) || row.ipv4.length < 1 || row.ipv4.length > 8
      || !row.ipv4.every(publicGuiIPv4) || new Set(row.ipv4).size !== row.ipv4.length) throw new Error('Invalid GUI endpoint');
    return Object.freeze({ host: row.host, ipv4: Object.freeze([...row.ipv4]) });
  });
  if (new Set(destinations.map(row => row.host)).size !== destinations.length) throw new Error('Duplicate GUI endpoint');
  const result: GuiRuntimePolicy = Object.freeze({ version: 1, architecture: value.architecture,
    supervisorImage: value.supervisorImage, workloadImage: value.workloadImage, destinations: Object.freeze(destinations),
    ...(publicHttps && { publicHttps }) });
  if (Buffer.byteLength(JSON.stringify(result)) > 4096) throw new Error('GUI policy exceeds its bound');

  return result;
}

export function guiPolicyDigest(policy: GuiRuntimePolicy): string {
  return createHash('sha256').update(JSON.stringify(parseGuiRuntimePolicy(policy))).digest('hex');
}

export function assertGuiImages(policy: GuiRuntimePolicy | undefined,
  images: { supervisor: string; workload: string }, architecture?: string): GuiRuntimePolicy {
  if (!policy) throw new Error('GUI operator policy is required');
  const captured = parseGuiRuntimePolicy(policy);
  if (captured.supervisorImage !== images.supervisor || captured.workloadImage !== images.workload
    || architecture !== undefined && captured.architecture !== architecture) throw new Error('GUI image profile differs');
  return captured;
}
