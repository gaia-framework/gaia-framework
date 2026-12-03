const supported = new Set(['cpuset', 'cpu', 'io', 'memory', 'hugetlb', 'pids', 'rdma', 'misc']);

/** Kernel order is retained: existing native birth digests must never be rewritten. */
export function parseNativeCgroupControllers(raw: string): string[] {
  if (raw.length > 4096 || raw.includes('\0')) throw unavailable();
  const names = raw.trim() === '' ? [] : raw.trim().split(/\s+/);
  if (names.some(name => !supported.has(name)) || new Set(names).size !== names.length) throw unavailable();
  return names;
}

export function nativeCgroupControllerEnableCommand(availableRaw: string, enabledRaw: string): string | undefined {
  const available = parseNativeCgroupControllers(availableRaw), enabled = parseNativeCgroupControllers(enabledRaw);
  if (!['cpu', 'memory', 'pids'].every(name => available.includes(name)) || enabled.some(name => !available.includes(name))) throw unavailable();
  const missing = available.filter(name => !enabled.includes(name));
  return missing.length ? missing.map(name => '+' + name).join(' ') + '\n' : undefined;
}

export function requireCompleteNativeCgroupControllers(availableRaw: string, enabledRaw: string): void {
  if (nativeCgroupControllerEnableCommand(availableRaw, enabledRaw) !== undefined) throw unavailable();
}

/** Owned standard OS boot setup; the runtime independently checks the actual kernel result. */
export function nativeCgroupControllerBootConfiguration(availableRaw: string): string {
  const available = parseNativeCgroupControllers(availableRaw);
  nativeCgroupControllerEnableCommand(availableRaw, '');
  return '# GAIA native capacity: additive root controllers before ordinary service startup.\n'
    + 'w /sys/fs/cgroup/cgroup.subtree_control - - - - ' + available.map(name => '+' + name).join(' ') + '\n';
}

function unavailable(): Error { return new Error('Native capacity requires the stable complete supported cgroup2 controller set'); }
