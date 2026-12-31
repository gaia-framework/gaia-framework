import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';

type Target = { id: string; name: string; branch: string; [field: string]: unknown };
type DeviceGrant = {
  repository: string;
  folder?: string;
  branch: string;
  revision: string;
  keyFile: string;
  check?: string;
};

export function fingerprint(path: string) {
  const canonical = /^[A-Za-z]:[\\/]/.test(path) ? path.replaceAll('\\', '/').toLowerCase() : path;
  return createHash('sha256').update(canonical.replace(/\/$/, '')).digest('hex');
}

function childOf(folder: string, path: string) {
  const part = relative(folder, path);
  return part && !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
}

function folderInput(action: string, args: string[]) {
  const [group, config, path, user, deviceId, label, apply] = args;
  if (!['link-folder', 'unlink-folder'].includes(action) || !group ||
      !/^[a-z0-9][a-z0-9_-]{0,35}$/.test(group) || !config || !path || !isAbsolute(path) ||
      !user?.trim() || !deviceId?.trim() || !label?.trim() ||
      !(args.length === 6 || (args.length === 7 && apply === '--apply'))) {
    throw new Error('Use link-folder or unlink-folder CONFIG GROUP AGENT_CONFIG FOLDER OWNER_ID DEVICE_ID LABEL [--apply].');
  }
  const folder = action === 'unlink-folder' ? resolve(path) : realpathSync(path);
  const source = resolve(config);
  const binding = fingerprint(JSON.stringify([fingerprint(source), fingerprint(folder), group, user, deviceId]));
  return { group, folder, source, user, deviceId, label, apply, binding };
}

function grantedRoot(folder: string, handle: string, grant: DeviceGrant) {
  const root = realpathSync(grant.repository);
  if (!childOf(folder, root) || relative(grant.repository, root) !== '' || !grant.branch || !grant.revision ||
      !/^[A-Za-z0-9][\w-]{0,62}$/.test(handle) || !isAbsolute(grant.keyFile) ||
      !lstatSync(grant.keyFile).isFile() || lstatSync(grant.keyFile).size !== 32) {
    throw new Error('Inconsistent folder grant. Recheck this folder in the Local Agent.');
  }
  return root;
}

/** Bind only the agent's individually granted Git roots. Never authorize a path prefix. */
export function folderTargets(targets: Target[], action: string, args: string[]) {
  const { group, folder, source, user, deviceId, label, apply, binding } = folderInput(action, args);
  const matched = targets.filter(t => t.folderBinding === binding);
  if (action === 'unlink-folder') {
    for (const target of matched) console.log('Unlink', target.id, target.name);
    return { targets: targets.filter(t => t.folderBinding !== binding), apply: !!apply && matched.length > 0 };
  }

  if (!lstatSync(source).isFile()) throw new Error('Choose a regular Local Agent configuration file.');
  const { grants }: { grants: Record<string, DeviceGrant> } = JSON.parse(readFileSync(source, 'utf8'));
  const added: Target[] = [];
  let found = 0;
  for (const [handle, grant] of Object.entries(grants)) {
    if (!grant.folder || relative(grant.folder, folder) !== '') continue;
    found++;
    const root = grantedRoot(folder, handle, grant);
    const id = group + '-' + fingerprint(binding + ':' + handle).slice(0, 16);
    const existing = targets.find(t => t.id === id);
    if (existing) {
      const local = existing.local as { revision?: string; handle?: string; deviceId?: string } | undefined;
      if (existing.folderBinding !== binding || local?.revision !== grant.revision || local.handle !== handle ||
          local.deviceId !== deviceId || existing.repositoryPathHash !== fingerprint(root) ||
          existing.branch !== grant.branch || existing.repositoryGroup !== group ||
          existing.test !== (grant.check ?? '') || JSON.stringify(existing.users) !== JSON.stringify([user])) {
        throw new Error('An existing target changed. Review and unlink the previous binding first.');
      }
      console.log('Keep', id, root);
      continue;
    }
    console.log('Link', id, root, grant.branch);
    added.push({
      id, name: basename(root), users: [user], branch: grant.branch, test: grant.check ?? '',
      interactive: true, repositoryGroup: group, repositoryPathHash: fingerprint(root), folderBinding: binding,
      local: { deviceId, handle, keyFile: grant.keyFile, revision: grant.revision, label },
    });
  }
  if (!found) throw new Error('No matching folder grants. Approve repositories on the computer first.');
  return { targets: targets.concat(added), apply: !!apply && added.length > 0 };
}
