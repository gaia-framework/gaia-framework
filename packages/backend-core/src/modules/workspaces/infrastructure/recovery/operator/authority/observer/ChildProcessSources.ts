// Fixed UTF-8 fragments for the enrolled recovery observer. Whitespace is part of its signed program.

/** Same-process inherited clean FD primitives; never cross-process native membership. */
export const COLD_NORMAL_CHILD_IO_SOURCE = String.raw`
// Fixed original child primitives. All selected input FDs are inherited from the SAME native
// child factory; this code verifies bytes/roles but never mints native/session membership.
const normalChildOriginals = { files: [], output: null, failed: false, error: undefined };
retained.add(normalChildOriginals);
function normalChildFirst(error) {
  if (!normalChildOriginals.failed) { normalChildOriginals.failed = true; normalChildOriginals.error = error; }
  first(error);
}
function normalChildStrictJson(bytes) {
  requireFixed(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 1048576);
  requireFixed(!(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf));
  const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  let position = 0, nodes = 0;
  const numberPattern = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
  const space = () => { while (position < source.length && [32,9,10,13].includes(source.charCodeAt(position))) position++; };
  const string = () => {
    const begin = position++; requireFixed(source[begin] === '"');
    while (position < source.length) {
      const code = source.charCodeAt(position++);
      if (code === 34) return JSON.parse(source.slice(begin, position));
      requireFixed(code >= 32);
      if (code === 92) {
        requireFixed(position < source.length);
        const escape = source[position++];
        if (escape === 'u') { requireFixed(/^[a-fA-F0-9]{4}$/.test(source.slice(position, position + 4))); position += 4; }
        else requireFixed(['"','\\','/','b','f','n','r','t'].includes(escape));
      }
    }
    requireFixed(false, 'COLD_NORMAL_UNTERMINATED_JSON_STRING');
  };
  const value = depth => {
    requireFixed(depth <= 128 && ++nodes <= bytes.length + 1); space();
    if (source[position] === '"') return string();
    if (source[position] === '{') {
      position++; space(); const result = {}, keys = new Set();
      if (source[position] === '}') { position++; return result; }
      while (true) {
        requireFixed(keys.size < 65536 && source[position] === '"'); const key = string();
        requireFixed(!keys.has(key), 'COLD_NORMAL_DUPLICATE_JSON_KEY'); keys.add(key); space(); requireFixed(source[position++] === ':');
        const item = value(depth + 1); Object.defineProperty(result, key, { value: item, enumerable: true, writable: true, configurable: true });
        space(); const separator = source[position++]; if (separator === '}') return result;
        requireFixed(separator === ','); space();
      }
    }
    if (source[position] === '[') {
      position++; space(); const result = []; if (source[position] === ']') { position++; return result; }
      while (true) {
        requireFixed(result.length < 65536); result.push(value(depth + 1)); space();
        const separator = source[position++]; if (separator === ']') return result; requireFixed(separator === ',');
      }
    }
    for (const [token, actual] of [['true',true],['false',false],['null',null]]) {
      if (source.startsWith(token, position)) { position += token.length; return actual; }
    }
    numberPattern.lastIndex = position; const matched = numberPattern.exec(source);
    requireFixed(matched); position += matched[0].length; const number = Number(matched[0]);
    requireFixed(Number.isFinite(number) && !Object.is(number, -0)); return number;
  };
  const result = value(0); space(); requireFixed(position === source.length); return result;
}
function normalChildFd(value) {
  requireFixed(typeof value === 'string' && /^[1-9][0-9]{0,9}$/.test(value));
  const fd = Number(value); natural(fd, 2147483647); requireFixed(fd >= 3); return fd;
}
function normalChildFileFlags(fd) {
  const native = require('node:fs'), bytes = native.readFileSync('/proc/self/fdinfo/' + fd);
  requireFixed(bytes.length <= 4096); const lines = bytes.toString('ascii').split('\n').filter(line => line.startsWith('flags:'));
  requireFixed(lines.length === 1 && /^flags:\s+[0-7]+$/.test(lines[0]));
  return BigInt('0o' + lines[0].trim().split(/\s+/)[1]);
}
function normalChildReadInherited(fd, maximum, expected) {
  const native = require('node:fs');
  // Register the original numeric inherited owner BEFORE the first fstat/read/role check.
  const held = { fd, bytes: null, original: null, closed: false, closeEntered: false, closeReturned: false };
  normalChildOriginals.files.push(held); lifetime.files.push(held);
  try {
    const before = native.fstatSync(fd, { bigint: true }); held.original = before;
    requireFixed(before.isFile() && before.uid === 0n && before.nlink === 1n && (before.mode & 0o022n) === 0n
      && before.size > 0n && before.size <= BigInt(maximum) && (normalChildFileFlags(fd) & 3n) === 0n);
    if (expected !== undefined) {
      shape(expected, ['sha256','bytes']); sha(expected.sha256); natural(expected.bytes, maximum);
      requireFixed(BigInt(expected.bytes) === before.size);
    }
    const bytes = Buffer.alloc(Number(before.size)); let position = 0;
    while (position < bytes.length) {
      const actual = native.readSync(fd, bytes, position, bytes.length - position, position);
      requireFixed(actual > 0 && actual <= bytes.length - position); position += actual;
    }
    const eof = Buffer.alloc(1); requireFixed(native.readSync(fd, eof, 0, 1, position) === 0);
    requireFixed(identity(before) === identity(native.fstatSync(fd, { bigint: true })));
    if (expected !== undefined) requireFixed(digest(bytes) === expected.sha256);
    held.bytes = bytes; return held;
  } catch (error) { normalChildFirst(error); throw error; }
}
function normalChildCheckOriginals() {
  const native = require('node:fs');
  if (normalChildOriginals.failed) throw normalChildOriginals.error;
  for (const held of normalChildOriginals.files) {
    requireFixed(!held.closeEntered && !held.closed && held.bytes !== null
      && identity(held.original) === identity(native.fstatSync(held.fd, { bigint: true }))
      && (normalChildFileFlags(held.fd) & 3n) === 0n);
    if(held.path!==undefined)requireFixed(native.realpathSync(held.path)===held.path
      &&identity(native.lstatSync(held.path,{bigint:true}))===identity(held.original));
  }
}
function normalChildFileStat(stat) {
  return {dev:String(stat.dev),ino:String(stat.ino),mode:Number(stat.mode),uid:Number(stat.uid),gid:Number(stat.gid),
    nlink:Number(stat.nlink),size:String(stat.size),mtimeNs:String(stat.mtimeNs),ctimeNs:String(stat.ctimeNs)};
}
function normalChildWriteResult(fd, bytes) {
  const native = require('node:fs');
  const owner = { fd, birth: null, current: null, bytes: null, writeEntered: false, fsyncReturned: false,
    readbackReturned: false, closeEntered: false, closeReturned: false };
  normalChildOriginals.output = owner; lifetime.files.push(owner);
  try {
    owner.birth = native.fstatSync(fd, { bigint: true }); const birth = owner.birth;
    requireFixed(birth.isFile() && birth.uid === 0n && birth.gid === 0n && birth.nlink === 1n
      && (birth.mode & 0o7777n) === 0o600n && birth.size === 0n && (normalChildFileFlags(fd) & 3n) === 2n
      && Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 1048576);
    owner.bytes = bytes; owner.writeEntered = true; let position = 0;
    while (position < bytes.length) {
      const actual = native.writeSync(fd, bytes, position, bytes.length - position, position);
      requireFixed(actual > 0 && actual <= bytes.length - position); position += actual;
    }
    native.fsyncSync(fd); owner.fsyncReturned = true;
    const current = native.fstatSync(fd, { bigint: true }); owner.current = current;
    requireFixed(current.dev === birth.dev && current.ino === birth.ino && current.mode === birth.mode
      && current.uid === birth.uid && current.gid === birth.gid && current.nlink === birth.nlink
      && current.size === BigInt(bytes.length));
    const readback = Buffer.alloc(bytes.length); position = 0;
    while (position < readback.length) {
      const actual = native.readSync(fd, readback, position, readback.length - position, position);
      requireFixed(actual > 0 && actual <= readback.length - position); position += actual;
    }
    const eof = Buffer.alloc(1); requireFixed(native.readSync(fd, eof, 0, 1, position) === 0 && bytes.equals(readback)
      && identity(current) === identity(native.fstatSync(fd, { bigint: true })));
    owner.readbackReturned = true;
    const result = {bytes:bytes.length,sha256:digest(readback),birth:normalChildFileStat(birth),current:normalChildFileStat(current)};
    owner.closeEntered = true; native.closeSync(fd); owner.closeReturned = true;
    return result;
  } catch (error) { normalChildFirst(error); throw error; }
}

`;

export const COLD_NORMAL_CHILD_POSTEXEC_SOURCE = String.raw`
function normalChildOriginalText(value, maximum) {
  text(value, maximum); requireFixed(![...value].some(character => character.charCodeAt(0) <= 31 || character.charCodeAt(0) === 127)); return value;
}
function normalChildUUID(value) { requireFixed(typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value)); return value; }
function normalChildSelectedRuntime(purpose, runtime) {
  const q = purpose === 'source-Q'; requireFixed(q || purpose === 'target-R');
  shape(runtime, q ? ['image','memoryBytes','cpuCount','generation','toolProfileSha256','schemaProfileSha256','layoutProfileSha256','guestBootstrap']
    : ['image','backendReleaseSha256','agentReleaseSha256','toolProfileSha256','layoutProfileSha256','memoryBytes','cpuCount','generation','backendUid','backendGid','schemaProfileSha256','guestBootstrap','initialAgentRelease']);
  const image = shape(runtime.image,['path','volume','fileId','created','hostUuid','bytes','sha256','aclSha256']);
  requireFixed(typeof image.path === 'string' && /^[A-Z]:\\(?:[^<>:"/\\|?*\x00-\x1f]+\\)*[^<>:"/\\|?*\x00-\x1f]+$/.test(image.path)
    && image.path.split('\\').slice(1).every(part => part !== '.' && part !== '..' && !/[. ]$/.test(part)) && /\.vhdx$/i.test(image.path)
    && typeof image.volume === 'string' && /^[a-f0-9]{8}$/.test(image.volume) && typeof image.fileId === 'string' && /^[a-f0-9]{16}$/.test(image.fileId)
    && typeof image.created === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/.test(image.created));
  normalChildUUID(image.hostUuid); natural(image.bytes,2**40); requireFixed(image.bytes>0); sha(image.sha256);sha(image.aclSha256);
  requireFixed(runtime.generation===2);natural(runtime.memoryBytes,2**40);natural(runtime.cpuCount,64);
  requireFixed(runtime.memoryBytes>=4*1024**3&&runtime.memoryBytes%(1024**2)===0&&runtime.cpuCount>=2);
  for(const name of ['toolProfileSha256','schemaProfileSha256','layoutProfileSha256'])sha(runtime[name]);
  if(!q){requireFixed(runtime.backendUid===10001&&runtime.backendGid===10001);sha(runtime.backendReleaseSha256);sha(runtime.agentReleaseSha256);
    shape(runtime.initialAgentRelease,['sourceReleaseId','manifestSha256']);normalChildUUID(runtime.initialAgentRelease.sourceReleaseId);sha(runtime.initialAgentRelease.manifestSha256);}
  const guest=shape(runtime.guestBootstrap,['version','os','architecture','python','node','bootstrap']);
  requireFixed(guest.version===2&&guest.os==='ubuntu-24.04'&&guest.architecture==='x64');
  for(const [name,version,path] of [['node','24.22.1','/opt/gaia/node/bin/node'],['python','3.12.10','/opt/gaia-recovery/python/bin/python3']]){
    shape(guest[name],['version','path','binarySha256']);requireFixed(guest[name].version===version&&guest[name].path===path);sha(guest[name].binarySha256);}
  shape(guest.bootstrap,['path','sourceSha256','unitPath','unitSha256']);
  requireFixed(guest.bootstrap.path==='/opt/gaia-recovery/bootstrap/cold_recovery_guest_bootstrap.py'
    &&guest.bootstrap.unitPath==='/etc/systemd/system/gaia-cold-recovery-bootstrap.service');sha(guest.bootstrap.sourceSha256);sha(guest.bootstrap.unitSha256);
  return runtime;
}
function normalChildSourceQualificationCommon(value, source) {
  shape(value.sourceService,['unit','invocationId']);normalChildOriginalText(value.sourceService.unit,255);
  requireFixed(/^[\x21-\x7e]+$/.test(value.sourceService.unit)&&!value.sourceService.unit.includes('/')
    &&value.sourceService.unit===source.backend.service.serviceId&&value.sourceService.invocationId===source.backend.service.invocationId
    &&typeof value.sourceService.invocationId==='string'&&/^[a-f0-9]{32}$/.test(value.sourceService.invocationId));
  requireFixed(value.backendRecordSha256===digest(Buffer.from(JSON.stringify(source.backend.record)+'\n')));
  originalFilesystemNamespace(value.filesystemNamespace);
  requireFixed(JSON.stringify(value.filesystemNamespace)===JSON.stringify(source.backend.filesystemNamespace));
}
const normalReceiverStaticProperties=["Id","Names","LoadState","FragmentPath","SourcePath","DropInPaths","Transient","NeedDaemonReload","Type","User","Group","UMask","WorkingDirectory","RootDirectory","RootImage","ExecStartPre","ExecStartPost","ExecCondition","Environment","EnvironmentFiles","PassEnvironment","UnsetEnvironment","NoNewPrivileges","SystemCallFilter","SystemCallArchitectures","SystemCallErrorNumber","SystemCallLog","ProtectKernelTunables","ProtectKernelModules","ProtectControlGroups","PrivateTmp","ProtectHome","PrivateUsers","PrivateNetwork","ProtectSystem","RestrictAddressFamilies","RestrictNamespaces","MemoryDenyWriteExecute","RestrictRealtime","RestrictSUIDSGID","LockPersonality","Personality","ProtectKernelLogs","ProtectClock","PrivateDevices","AppArmorProfile","SELinuxContext","SmackProcessLabel","CapabilityBoundingSet","AmbientCapabilities","SecureBits","RestrictFileSystems","InaccessiblePaths","ReadOnlyPaths","ReadWritePaths","BindPaths","BindReadOnlyPaths","RuntimeDirectory","RuntimeDirectoryMode"];
function normalReceiverPath(value) {
  normalChildOriginalText(value,4096);requireFixed(value.startsWith('/')&&require('node:path').posix.resolve(value)===value&&!value.includes('\\'));
  return value;
}
function normalReceiverSortedPaths(rows) {
  let previous;for(const row of rows){const bytes=Buffer.from(row.path);requireFixed(previous===undefined||Buffer.compare(previous,bytes)<0);previous=bytes;}
}
function normalChildReceiverQualification(value, qualification, descriptor) {
  shape(value,['version','profile','purpose','cleanReceiverProfileSha256','kernel','files','configuration','expectedUnitProperties','manager','expectedReceiverFilters']);
  requireFixed(value.version===1&&value.profile==='gaia-clean-systemd255-native-deny-v1'&&value.purpose===descriptor.purpose
    &&value.cleanReceiverProfileSha256===descriptor.cleanReceiverProfile.sha256&&value.expectedReceiverFilters===qualification.seccomp.receiverFilters);
  const kernel=shape(value.kernel,['architecture','release','version','notesSha256','commandLineSha256']);
  requireFixed(kernel.architecture==='x86_64'&&kernel.release===qualification.receiverKernel.release&&kernel.version===qualification.receiverKernel.version);
  sha(kernel.notesSha256);sha(kernel.commandLineSha256);
  requireFixed(Array.isArray(value.files)&&value.files.length>0&&value.files.length<=512);
  for(const row of value.files){shape(row,['role','path','bytes','sha256']);normalReceiverPath(row.path);natural(row.bytes,Number.MAX_SAFE_INTEGER);sha(row.sha256);
    requireFixed(row.bytes>0&&['kernel-boot','kernel-config','pid1','systemd-executor','libseccomp','systemctl','loader','shared-library'].includes(row.role));
    if(row.role==='systemctl')requireFixed(row.path==='/usr/bin/systemctl');}
  normalReceiverSortedPaths(value.files);
  for(const role of ['kernel-boot','kernel-config','pid1','libseccomp','systemctl'])requireFixed(value.files.some(row=>row.role===role));
  for(const role of ['pid1','systemctl','systemd-executor'])requireFixed(value.files.filter(row=>row.role===role).length<=1);
  const configuration=shape(value.configuration,['files','directories']);
  requireFixed(Array.isArray(configuration.files)&&configuration.files.length>0&&configuration.files.length<=128
    &&Array.isArray(configuration.directories)&&configuration.directories.length<=128);
  for(const row of configuration.files){shape(row,['role','path','present','bytes','sha256']);normalReceiverPath(row.path);natural(row.bytes,Number.MAX_SAFE_INTEGER);
    requireFixed(['bootstrap-unit','manager-main','manager-dropin'].includes(row.role)&&typeof row.present==='boolean');
    if(row.present){requireFixed(row.bytes>0);sha(row.sha256);}else requireFixed(row.bytes===0&&row.sha256===null);}
  normalReceiverSortedPaths(configuration.files);
  const units=configuration.files.filter(row=>row.role==='bootstrap-unit');
  requireFixed(units.length===1&&units[0].present&&units[0].path==='/etc/systemd/system/gaia-cold-recovery-bootstrap.service'
    &&units[0].sha256===descriptor.cleanReceiverProfile.runtime.guestBootstrap.bootstrap.unitSha256);
  for(const row of configuration.directories){shape(row,['path','entries']);normalReceiverPath(row.path);requireFixed(Array.isArray(row.entries)&&row.entries.length<=512);
    let previous;for(const entry of row.entries){shape(entry,['name','kind']);normalChildOriginalText(entry.name,255);
      requireFixed(entry.name!=='.'&&entry.name!=='..'&&!entry.name.includes('/')&&['regular','directory'].includes(entry.kind));
      const bytes=Buffer.from(entry.name);requireFixed(previous===undefined||Buffer.compare(previous,bytes)<0);previous=bytes;}
    if(row.path.endsWith('/gaia-cold-recovery-bootstrap.service.d'))requireFixed(row.entries.length===0);}
  normalReceiverSortedPaths(configuration.directories);
  requireFixed(Array.isArray(value.expectedUnitProperties)&&value.expectedUnitProperties.length===normalReceiverStaticProperties.length);
  const omitted=new Set(['ExecStartPre','ExecStartPost','ExecCondition','EnvironmentFiles','BindPaths','BindReadOnlyPaths']);
  for(let index=0;index<normalReceiverStaticProperties.length;index++){
    const row=shape(value.expectedUnitProperties[index],['name','representation','value']);requireFixed(row.name===normalReceiverStaticProperties[index]);
    if(row.representation==='omitted-empty-native')requireFixed(omitted.has(row.name)&&row.value===null);
    else requireFixed(row.representation==='line'&&typeof row.value==='string'&&Buffer.byteLength(row.value)<=4096&&!/[\x00\r\n]/.test(row.value));
  }
  const property=name=>value.expectedUnitProperties.find(row=>row.name===name).value;
  for(const [name,expected] of [['Id','gaia-cold-recovery-bootstrap.service'],['LoadState','loaded'],['FragmentPath',units[0].path],
    ['DropInPaths',''],['Transient','no'],['NeedDaemonReload','no'],['Type','exec'],['NoNewPrivileges','yes'],
    ['SystemCallArchitectures','native'],['ProtectKernelTunables','yes'],['ProtectKernelModules','yes'],['SystemCallFilter','~']])requireFixed(property(name)===expected);
  const manager=shape(value.manager,['systemdVersion','pid1CommandLineSha256','globalSystemCallArchitectures']);normalChildOriginalText(manager.systemdVersion,1024);
  requireFixed(/^255(?:[ .-]|$)/.test(manager.systemdVersion)&&Array.isArray(manager.globalSystemCallArchitectures)&&manager.globalSystemCallArchitectures.length===0);
  sha(manager.pid1CommandLineSha256);return value;
}
function normalChildReceiverLaunch(value, descriptor, qualified) {
  shape(value,['version','profile','qualificationSha256','cleanReceiverProfileSha256','bootId','kernel','pid1','bootstrap',
    'configurationSha256','executableClosureSha256','effectiveUnitPropertiesSha256','observation','seccomp']);
  requireFixed(value.version===1&&value.profile==='gaia-original-clean-systemd-launch-v1'
    &&value.qualificationSha256===descriptor.credentialQualification.sha256&&value.cleanReceiverProfileSha256===descriptor.cleanReceiverProfile.sha256);
  normalChildUUID(value.bootId);
  const kernel=shape(value.kernel,['architecture','release','version','notesSha256','commandLineSha256']);
  requireFixed(kernel.architecture==='x86_64');normalChildOriginalText(kernel.release,256);normalChildOriginalText(kernel.version,1024);
  sha(kernel.notesSha256);sha(kernel.commandLineSha256);
  const init=shape(value.pid1,['pid','startTimeTicks','executableSha256','commandLineSha256']);requireFixed(init.pid===1);
  const parent=shape(value.bootstrap,['pid','startTimeTicks','invocationId','controlGroup','executableSha256','commandLineSha256']);
  natural(parent.pid,2147483647);requireFixed(parent.pid>1&&typeof parent.invocationId==='string'&&/^[a-f0-9]{32}$/.test(parent.invocationId));
  for(const row of [init,parent]){requireFixed(typeof row.startTimeTicks==='string'&&/^[1-9][0-9]{0,29}$/.test(row.startTimeTicks));sha(row.executableSha256);sha(row.commandLineSha256);}
  normalReceiverPath(parent.controlGroup);
  requireFixed(parent.controlGroup.endsWith('/gaia-cold-recovery-bootstrap.service')
    &&parent.executableSha256===descriptor.cleanReceiverProfile.runtime.guestBootstrap.python.binarySha256);
  const observation=shape(value.observation,['stdoutBytes','stdoutSha256','childReceiptSha256']);natural(observation.stdoutBytes,65536);requireFixed(observation.stdoutBytes>0);
  sha(observation.stdoutSha256);sha(observation.childReceiptSha256);
  const seccomp=shape(value.seccomp,['mode','filters']);requireFixed(seccomp.mode===2);natural(seccomp.filters,4294967295);requireFixed(seccomp.filters>0);
  for(const name of ['configurationSha256','executableClosureSha256','effectiveUnitPropertiesSha256'])sha(value[name]);
  if(qualified){
    requireFixed(JSON.stringify(canonical(kernel))===JSON.stringify(canonical(qualified.kernel))
      &&init.executableSha256===qualified.files.find(row=>row.role==='pid1').sha256&&init.commandLineSha256===qualified.manager.pid1CommandLineSha256
      &&seccomp.filters===qualified.expectedReceiverFilters
      &&value.configurationSha256===digest(Buffer.from(JSON.stringify(canonical(qualified.configuration))))
      &&value.executableClosureSha256===digest(Buffer.from(JSON.stringify(canonical(qualified.files))))
      &&value.effectiveUnitPropertiesSha256===digest(Buffer.from(JSON.stringify(canonical(qualified.expectedUnitProperties)))));
  }
  return value;
}
function normalChildTaskStat(bytes, expectedPid) {
  requireFixed(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=65536);
  const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes),end=raw.lastIndexOf(') '),start=raw.indexOf(' (');
  requireFixed(start>0&&end>start&&raw.slice(0,start)===String(expectedPid)&&raw.endsWith('\n'));
  const fields=raw.slice(end+2,-1).split(' ');requireFixed(fields.length>=20&&/^[A-Za-z]$/.test(fields[0])
    &&/^(0|[1-9][0-9]*)$/.test(fields[1])&&/^[1-9][0-9]{0,29}$/.test(fields[19]));
  return {pid:expectedPid,ppid:Number(fields[1]),startTimeTicks:fields[19]};
}
function normalChildOwnControlGroup(bytes) {
  requireFixed(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=65536);
  const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);requireFixed(raw.startsWith('0::/')&&raw.endsWith('\n')&&raw.indexOf('\n')===raw.length-1);
  return normalReceiverPath(raw.slice(3,-1));
}
function observeOriginalNormalReceiverLaunch(descriptor, qualification, native, actual) {
  const qualified=normalChildReceiverQualification(qualification.receiverLaunch,qualification,descriptor);
  const launch=normalChildReceiverLaunch(descriptor.receiverLaunch,descriptor,qualified),parent=launch.bootstrap;
  const before=normalChildTaskStat(native.readFileSync('/proc/'+process.ppid+'/stat'),process.ppid);
  requireFixed(process.ppid===parent.pid&&before.startTimeTicks===parent.startTimeTicks
    &&normalChildOwnControlGroup(native.readFileSync('/proc/self/cgroup'))===parent.controlGroup
    &&native.readFileSync('/proc/sys/kernel/random/boot_id','utf8')===launch.bootId+'\n'
    &&actual.seccomp===2&&actual.seccompFilters===qualified.expectedReceiverFilters);
  const after=normalChildTaskStat(native.readFileSync('/proc/'+process.ppid+'/stat'),process.ppid);
  requireFixed(after.pid===before.pid&&after.startTimeTicks===before.startTimeTicks);
  return {profile:'gaia-original-clean-systemd-launch-v1',launchSha256:digest(Buffer.from(JSON.stringify(canonical(launch)))),
    parentPid:process.ppid,parentStartTimeTicks:before.startTimeTicks,controlGroup:parent.controlGroup,seccomp:{mode:actual.seccomp,filters:actual.seccompFilters}};
}
function requireOriginalNormalReceiverResult(value, descriptor, native, parentPid) {
  shape(value,['profile','launchSha256','parentPid','parentStartTimeTicks','controlGroup','seccomp']);shape(value.seccomp,['mode','filters']);
  const launch=normalChildReceiverLaunch(descriptor.receiverLaunch,descriptor);
  requireFixed(value.profile===launch.profile&&value.launchSha256===digest(Buffer.from(JSON.stringify(canonical(launch))))
    &&value.parentPid===parentPid&&value.parentPid===launch.bootstrap.pid&&value.parentStartTimeTicks===launch.bootstrap.startTimeTicks
    &&value.controlGroup===launch.bootstrap.controlGroup&&value.seccomp.mode===2&&value.seccomp.filters===launch.seccomp.filters
    &&native.seccomp===value.seccomp.mode&&native.seccompFilters===value.seccomp.filters);
  return value;
}

function normalChildQualification(value, source, execution, receiverSHA) {
  const hardened=value&&value.version===2;
  shape(value,['version','profile','backendRecordSha256','sourceService','filesystemNamespace','credentials','sourceKernel','privileges','receiverKernel','cleanReceiverProfileSha256','seccomp','lsm',...(hardened?['receiverLaunch']:[])]);
  requireFixed((hardened?value.profile==='gaia-original-service-native-permission-qualification-v2':value.version===1&&value.profile==='gaia-original-service-native-permission-qualification-v1')&&value.cleanReceiverProfileSha256===receiverSHA);
  normalChildSourceQualificationCommon(value,source);
  const c=shape(value.credentials,['uid','euid','fsuid','gid','egid','fsgid','rawSupplementaryGroups']);
  for(const name of ['uid','euid','fsuid','gid','egid','fsgid'])natural(c[name],4294967295);
  requireFixed(c.uid>0&&c.uid===c.euid&&c.uid===c.fsuid&&c.gid>0&&c.gid===c.egid&&c.gid===c.fsgid
    &&Array.isArray(c.rawSupplementaryGroups)&&c.rawSupplementaryGroups.length<=65536);
  for(const group of c.rawSupplementaryGroups)natural(group,4294967295);
  requireFixed(new Set(c.rawSupplementaryGroups).size===c.rawSupplementaryGroups.length);
  const expected=execution.process.credentials;originalBackendCredentials(expected,'linux');
  requireFixed(expected.availability==='observed'&&expected.uid===c.uid&&expected.euid===c.euid&&expected.gid===c.gid&&expected.egid===c.egid);
  for(const kernel of [value.sourceKernel,value.receiverKernel]){shape(kernel,['release','version']);normalChildOriginalText(kernel.release,256);normalChildOriginalText(kernel.version,1024);}
  shape(value.privileges,['capEffective','capPermitted','capInheritable','capAmbient','noNewPrivs']);
  for(const name of ['capEffective','capPermitted','capInheritable','capAmbient'])requireFixed(value.privileges[name]==='0000000000000000');
  requireFixed(value.privileges.noNewPrivs===1);shape(value.seccomp,['sourceMode','sourceFilters','receiverMode','receiverFilters']);
  requireFixed(value.seccomp.sourceMode===0&&value.seccomp.sourceFilters===0);
  if(hardened){requireFixed(value.seccomp.receiverMode===2);natural(value.seccomp.receiverFilters,4294967295);requireFixed(value.seccomp.receiverFilters>0);}
  else for(const name of ['receiverMode','receiverFilters'])requireFixed(value.seccomp[name]===0);
  if(value.lsm?.kind==='unconfined')shape(value.lsm,['kind']);else{
    const l=shape(value.lsm,['kind','profileName','profileSha256','rawPolicySha256','rawPolicyAbi']);normalChildOriginalText(l.profileName,255);
    requireFixed(l.kind==='apparmor-enforce'&&!/[\s:&]/u.test(l.profileName)&&!l.profileName.includes('//'));sha(l.profileSha256);sha(l.rawPolicySha256);natural(l.rawPolicyAbi,4294967295);
  }
  return value;
}
function normalChildAncestor(value, source, view) {
  shape(value,['version','profile','backendRecordSha256','sourceService','filesystemNamespace','viewPrefixes','rows']);
  requireFixed(value.version===1&&value.profile==='gaia-qualified-original-service-ancestor-context-v1');normalChildSourceQualificationCommon(value,source);
  requireFixed(Array.isArray(value.viewPrefixes)&&value.viewPrefixes.length>0&&value.viewPrefixes.length<=128&&Array.isArray(view.bindings)
    &&view.bindings.length===value.viewPrefixes.length);
  const mapping=path=>{
    const matches=source.backend.filesystemNamespace.bindings.filter(row=>row.originalPrefix==='/'||path===row.originalPrefix||path.startsWith(row.originalPrefix+'/'))
      .sort((a,b)=>b.originalPrefix.length-a.originalPrefix.length);requireFixed(matches.length>0);const selected=matches[0];
    const tail=path===selected.originalPrefix?'':path.slice(selected.originalPrefix==='/'?1:selected.originalPrefix.length+1);
    return {rootOrdinal:selected.rootOrdinal,relativePath:[selected.relativePrefix,tail].filter(Boolean).join('/'),filesystemUuid:selected.filesystemUuid};
  };
  const expected=new Set(['/']);let previous;
  for(let index=0;index<value.viewPrefixes.length;index++){
    const row=shape(value.viewPrefixes[index],['originalPrefix','rootOrdinal','relativePrefix','filesystemUuid']);normalChildOriginalText(row.originalPrefix,4096);
    const path=row.originalPrefix;requireFixed(path.startsWith('/')&&path!=='/'&&require('node:path').posix.resolve(path)===path&&!path.includes('\\'));
    requireFixed(previous===undefined||Buffer.compare(Buffer.from(previous),Buffer.from(path))<0);
    requireFixed(!value.viewPrefixes.slice(0,index).some(prior=>path.startsWith(prior.originalPrefix+'/')));previous=path;
    const original=mapping(path);requireFixed(row.rootOrdinal===original.rootOrdinal&&row.relativePrefix===original.relativePath&&row.filesystemUuid===original.filesystemUuid);
    const actual=view.bindings[index];for(const name of ['originalPrefix','rootOrdinal','relativePrefix','filesystemUuid'])requireFixed(actual[name]===row[name]);
    let part='';for(const name of path.slice(1).split('/')){part+='/'+name;expected.add(part);}
  }
  const paths=[...expected].sort((a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b)));
  requireFixed(Array.isArray(value.rows)&&value.rows.length===paths.length);
  for(let index=0;index<paths.length;index++){
    const row=shape(value.rows[index],['path','rootOrdinal','relativePath','filesystemUuid','inode','mtimeNs','ctimeNs','uid','gid','mode','nlink','xattrs']);
    requireFixed(row.path===paths[index]);const mapped=mapping(row.path);
    requireFixed(row.rootOrdinal===mapped.rootOrdinal&&row.relativePath===mapped.relativePath&&row.filesystemUuid===mapped.filesystemUuid);
    for(const name of ['inode','mtimeNs','ctimeNs'])requireFixed(typeof row[name]==='string'&&/^(0|[1-9][0-9]{0,29})$/.test(row[name]));
    natural(row.uid,4294967295);natural(row.gid,4294967295);natural(row.mode,0o177777);natural(row.nlink,4294967295);
    requireFixed((row.mode&0o170000)===0o040000&&row.nlink>0&&Array.isArray(row.xattrs));let prior;
    for(const item of row.xattrs){shape(item,['name','bytes','valueBase64']);normalChildOriginalText(item.name,255);natural(item.bytes,65536);
      requireFixed(typeof item.valueBase64==='string');const raw=Buffer.from(item.valueBase64,'base64');
      requireFixed(raw.length===item.bytes&&raw.toString('base64')===item.valueBase64
        &&(prior===undefined||Buffer.compare(Buffer.from(prior),Buffer.from(item.name))<0));prior=item.name;}
  }
  return value;
}
function normalChildRecipientAncestor(value, source, receiver) {
  shape(value,['version','profile','backendRecordSha256','sourceService','filesystemNamespace','cleanImage','carrier','cwd','directories']);
  requireFixed(value.version===1&&value.profile==='gaia-qualified-recipient-clean-carrier-ancestors-v1'&&receiver.purpose==='target-R');
  // These common fields remain SOURCE lineage. They never rename H's mount namespace to R.
  normalChildSourceQualificationCommon(value,source);
  const image=shape(value.cleanImage,['imageSha256','rootFilesystemUuid','cleanReceiverProfileSha256']);
  requireFixed(image.imageSha256===receiver.runtime.image.sha256&&image.cleanReceiverProfileSha256===receiver.sha256);
  normalChildUUID(image.rootFilesystemUuid);
  const carrier=shape(value.carrier,['directory','configurationPath','executionPath','fileUid','fileGid','fileMode']);
  requireFixed(carrier.directory==='/etc/gaia-recovery/backend'&&carrier.configurationPath==='/etc/gaia-recovery/backend/config.yaml'
    &&carrier.executionPath==='/etc/gaia-recovery/backend/execution.json'&&carrier.fileUid===0&&carrier.fileGid===10001&&carrier.fileMode===0o100440
    &&value.cwd==='/app/apps/backend');
  const paths=['/','/app','/app/apps','/app/apps/backend','/etc','/etc/gaia-recovery','/etc/gaia-recovery/backend'];
  requireFixed(Array.isArray(value.directories)&&value.directories.length===paths.length);
  for(let index=0;index<paths.length;index++){
    const row=shape(value.directories[index],['path','uid','gid','mode','xattrs']);natural(row.mode,0o177777);
    requireFixed(row.path===paths[index]&&row.uid===0&&(row.gid===0||row.gid===10001)&&(row.mode&0o170000)===0o040000
      &&(row.mode&0o022)===0&&Array.isArray(row.xattrs));let previous;
    for(const item of row.xattrs){
      shape(item,['name','bytes','valueBase64']);normalChildOriginalText(item.name,255);natural(item.bytes,65536);
      requireFixed(typeof item.valueBase64==='string');const raw=Buffer.from(item.valueBase64,'base64');
      requireFixed(raw.length===item.bytes&&raw.toString('base64')===item.valueBase64
        &&(previous===undefined||Buffer.compare(Buffer.from(previous),Buffer.from(item.name))<0));previous=item.name;
    }
  }
  return value;
}

function normalChildProcStatus(bytes, expectedSeccomp = { mode: 0, filters: 0 }) {
  requireFixed(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=65536);const rows=new Map();
  for(const line of bytes.toString('utf8').split('\n')){if(!line)continue;const split=line.indexOf(':');requireFixed(split>0);
    const name=line.slice(0,split);requireFixed(!rows.has(name));rows.set(name,line.slice(split+1).trim());}
  const numbers=name=>{const value=rows.get(name);requireFixed(typeof value==='string'&&/^(?:[0-9]+(?:\s+[0-9]+)*)?$/.test(value));
    return value===''?[]:value.split(/\s+/).map(part=>{requireFixed(/^(0|[1-9][0-9]*)$/.test(part));return natural(Number(part),4294967295);});};
  const uid=numbers('Uid'),gid=numbers('Gid'),groups=numbers('Groups');requireFixed(uid.length===4&&gid.length===4);
  for(const name of ['CapEff','CapPrm','CapInh','CapAmb'])requireFixed(rows.get(name)==='0000000000000000');
  requireFixed(rows.get('NoNewPrivs')==='1'&&[0,2].includes(expectedSeccomp.mode));natural(expectedSeccomp.filters,4294967295);
  requireFixed((expectedSeccomp.mode===0?expectedSeccomp.filters===0:expectedSeccomp.filters>0)
    &&rows.get('Seccomp')===String(expectedSeccomp.mode)&&rows.get('Seccomp_filters')===String(expectedSeccomp.filters));
  return {uid,gid,groups,capEffective:rows.get('CapEff'),capPermitted:rows.get('CapPrm'),capInheritable:rows.get('CapInh'),capAmbient:rows.get('CapAmb'),
    noNewPrivs:1,seccomp:expectedSeccomp.mode,seccompFilters:expectedSeccomp.filters};
}
function normalChildMounts(bytes) {
  requireFixed(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=1048576);const mounts=[];
  const unescape=value=>{requireFixed(!/\\(?![0-7]{3})/.test(value));return value.replace(/\\([0-7]{3})/g,(_,octal)=>String.fromCharCode(parseInt(octal,8)));};
  for(const line of bytes.toString('utf8').split('\n')){if(!line)continue;const fields=line.split(' '),separator=fields.indexOf('-');requireFixed(separator>=6&&fields.length>=separator+4);
    mounts.push({path:unescape(fields[4]),options:fields[5].split(','),superOptions:fields[separator+3].split(','),filesystem:fields[separator+1]});}
  return mounts;
}
function normalChildRecipientView(value) {
  shape(value,['profile','mountNamespaceId','cwd','cleanRoot','directories','carrierFiles']);
  requireFixed(value.profile==='gaia-recipient-clean-carrier-view-v1'&&value.cwd==='/app/apps/backend'
    &&typeof value.mountNamespaceId==='string'&&/^mnt:\[[1-9][0-9]{0,29}\]$/.test(value.mountNamespaceId));
  const root=shape(value.cleanRoot,['filesystemUuid','dev','ino']);normalChildUUID(root.filesystemUuid);
  const nativeID=row=>{for(const name of ['dev','ino'])requireFixed(typeof row[name]==='string'&&/^(0|[1-9][0-9]{0,29})$/.test(row[name]));};
  nativeID(root);
  const paths=['/','/app','/app/apps','/app/apps/backend','/etc','/etc/gaia-recovery','/etc/gaia-recovery/backend'];
  requireFixed(Array.isArray(value.directories)&&value.directories.length===paths.length);
  for(let index=0;index<paths.length;index++){
    const row=shape(value.directories[index],['path','dev','ino']);nativeID(row);requireFixed(row.path===paths[index]&&row.dev===root.dev);
    if(index===0)requireFixed(row.ino===root.ino);
  }
  const files=['/etc/gaia-recovery/backend/config.yaml','/etc/gaia-recovery/backend/execution.json'];
  requireFixed(Array.isArray(value.carrierFiles)&&value.carrierFiles.length===files.length);
  for(let index=0;index<files.length;index++){
    const row=shape(value.carrierFiles[index],['path','dev','ino']);nativeID(row);requireFixed(row.path===files[index]&&row.dev===root.dev);
  }
  requireFixed(value.carrierFiles[0].ino!==value.carrierFiles[1].ino);return value;
}
function assertOriginalRecipientChildVFS(view,ancestor,native,mounts) {
  normalChildRecipientView(view);
  requireFixed(view.cleanRoot.filesystemUuid===ancestor.cleanImage.rootFilesystemUuid);
  const root=native.lstatSync('/',{bigint:true});requireFixed(root.isDirectory()&&!root.isSymbolicLink()
    &&String(root.dev)===view.cleanRoot.dev&&String(root.ino)===view.cleanRoot.ino);
  const roots=mounts.filter(row=>row.path==='/');requireFixed(roots.length===1&&roots[0].filesystem==='ext4');
  for(const path of ['/app/apps/backend','/etc/gaia-recovery/backend']){
    const rows=mounts.filter(row=>row.path===path);requireFixed(rows.length===1&&rows[0].filesystem==='ext4'
      &&['ro','nosuid','nodev','noexec'].every(flag=>rows[0].options.includes(flag))
      &&!mounts.some(row=>row.path.startsWith(path+'/')));
  }
  for(let index=0;index<ancestor.directories.length;index++){
    const expected=ancestor.directories[index],born=view.directories[index],actual=native.lstatSync(expected.path,{bigint:true});
    requireFixed(born.path===expected.path&&actual.isDirectory()&&!actual.isSymbolicLink()&&String(actual.dev)===born.dev&&String(actual.ino)===born.ino
      &&Number(actual.uid)===expected.uid&&Number(actual.gid)===expected.gid&&Number(actual.mode)===expected.mode
      &&native.realpathSync(expected.path)===expected.path);native.accessSync(expected.path,native.constants.X_OK);
  }
  for(const born of view.carrierFiles){
    const actual=native.lstatSync(born.path,{bigint:true});requireFixed(actual.isFile()&&!actual.isSymbolicLink()
      &&String(actual.dev)===born.dev&&String(actual.ino)===born.ino&&actual.mode===0o100440n&&actual.uid===0n&&actual.gid===10001n&&actual.nlink===1n
      &&native.realpathSync(born.path)===born.path);native.accessSync(born.path,native.constants.R_OK);
  }
  // Parent compares complete original clean-image DAC/ACL/xattrs before/after, using SAME held
  // current R files. Node verifies its real post-exec VFS; it never constructs H inode aliases.
}

function assertOriginalNormalChildPostExec(descriptor, qualification, ancestor, execution) {
  const native=require('node:fs'),os=require('node:os');
  requireFixed(process.platform==='linux'&&process.arch==='x64'&&process.version==='v24.22.1'&&process.execPath==='/opt/gaia/node/bin/node'
    &&process.argv[1]==='/opt/gaia-recovery/collector/current.cjs'&&process.argv[2]==='--original-normal-configuration'
    &&JSON.stringify(process.execArgv)===JSON.stringify(execution.process.execArgv));
  const hardened=descriptor.version===2;requireFixed(!hardened||qualification.version===2);
  const actual=normalChildProcStatus(native.readFileSync('/proc/self/status'),hardened?{mode:2,filters:qualification.seccomp.receiverFilters}:{mode:0,filters:0});
  const receiverLaunch=hardened?observeOriginalNormalReceiverLaunch(descriptor,qualification,native,actual):undefined;
  const c=qualification.credentials;requireFixed(actual.uid.every(value=>value===c.uid)&&actual.gid.every(value=>value===c.gid)
    &&JSON.stringify(actual.groups)===JSON.stringify(c.rawSupplementaryGroups));
  const expected=execution.process.credentials,observed={availability:'observed',platform:'linux',uid:process.getuid(),euid:process.geteuid(),gid:process.getgid(),egid:process.getegid(),groups:process.getgroups()};
  requireFixed(JSON.stringify(observed)===JSON.stringify(expected)&&os.release()===qualification.receiverKernel.release&&os.version()===qualification.receiverKernel.version);
  requireFixed(native.readlinkSync('/proc/self/ns/mnt')===descriptor.view.mountNamespaceId&&process.cwd()===descriptor.view.cwd&&execution.cwd===descriptor.view.cwd);
  const label=native.readFileSync('/proc/self/attr/current','utf8');requireFixed(Buffer.byteLength(label)<=4096);
  requireFixed(label===(qualification.lsm.kind==='unconfined'?'unconfined\n':qualification.lsm.profileName+' (enforce)\n'));
  const env=Object.entries(process.env).sort((a,b)=>Buffer.compare(Buffer.from(a[0]),Buffer.from(b[0]))),
    originalEnv=execution.environment.map(row=>[row.name,row.value]).sort((a,b)=>Buffer.compare(Buffer.from(a[0]),Buffer.from(b[0])));
  requireFixed(JSON.stringify(env)===JSON.stringify(originalEnv),'COLD_ACTUAL_NORMAL_CHILD_ENVIRONMENT_DIFFERS');
  const mounts=normalChildMounts(native.readFileSync('/proc/self/mountinfo'));
  if(descriptor.purpose==='target-R')assertOriginalRecipientChildVFS(descriptor.view,ancestor,native,mounts);
  else {
  for(const binding of descriptor.view.bindings){
    const at=mounts.filter(mount=>mount.path===binding.originalPrefix);requireFixed(at.length===1&&at[0].filesystem==='ext4'
      &&['ro','nosuid','nodev','noexec'].every(option=>at[0].options.includes(option)));
    requireFixed(!mounts.some(mount=>mount.path.startsWith(binding.originalPrefix+'/')));
    const stat=native.statSync(binding.originalPrefix,{bigint:true});requireFixed(stat.isDirectory()&&String(stat.dev)===binding.dev&&String(stat.ino)===binding.ino);
  }
  for(const row of ancestor.rows){
    const stat=native.lstatSync(row.path,{bigint:true});requireFixed(stat.isDirectory()&&!stat.isSymbolicLink()
      &&Number(stat.uid)===row.uid&&Number(stat.gid)===row.gid&&Number(stat.mode)===row.mode);
    requireFixed(native.realpathSync(row.path)===row.path);native.accessSync(row.path,native.constants.X_OK);
    const mounted=descriptor.view.bindings.find(binding=>binding.originalPrefix===row.path);
    if(mounted)requireFixed(String(stat.ino)===row.inode&&Number(stat.nlink)===row.nlink&&String(stat.mtimeNs)===row.mtimeNs&&String(stat.ctimeNs)===row.ctimeNs);
    // Python independently compares complete original ACL/xattr bytes before/after.
    // Node uses real credential VFS, never hand-parsed ACLs or root-read source FDs.
  }
  }
  return {pid:process.pid,ppid:process.ppid,executable:process.execPath,argv:[...process.argv],execArgv:[...process.execArgv],platform:process.platform,
    nodeVersion:process.version,credentials:observed,native:actual,mountNamespaceId:descriptor.view.mountNamespaceId,lsmLabel:label,
    kernel:{release:os.release(),version:os.version()},...(hardened?{receiverLaunch}: {})};
}

`;

export const COLD_NORMAL_CHILD_ENTRY_SOURCE = String.raw`
let normalChildEntered = false;

function normalChildDescriptor(value) {
  shape(value,['version','profile','purpose','operationId','sourceImagesSha256','sourceCutSha256','actualNativeBirthBindingSha256',
    'toolProfile','moduleCatalog','sourceRuntimeWrapper','credentialQualification','executionInput','view','cleanReceiverProfile','ancestorContext',...(value.version===2?['receiverLaunch']:[])]);
  requireFixed((value.version===2?value.profile==='gaia-original-normal-configuration-child-v2':value.version===1&&value.profile==='gaia-original-normal-configuration-child-v1')
    &&['source-Q','target-R'].includes(value.purpose));normalChildUUID(value.operationId);
  for(const name of ['sourceImagesSha256','sourceCutSha256','actualNativeBirthBindingSha256'])sha(value[name]);
  for(const [name,maximum] of [['toolProfile',1048576],['moduleCatalog',1048576],['sourceRuntimeWrapper',262144],['credentialQualification',65536],['ancestorContext',65536]]){
    shape(value[name],['sha256','bytes']);sha(value[name].sha256);natural(value[name].bytes,maximum);requireFixed(value[name].bytes>0);
  }
  shape(value.executionInput,['sha256','bytes','origin']);sha(value.executionInput.sha256);natural(value.executionInput.bytes,1048576);requireFixed(value.executionInput.bytes>0);
  requireFixed(value.executionInput.origin===(value.purpose==='source-Q'?'source-original':'recipient-derived'));
  shape(value.cleanReceiverProfile,['purpose','runtime','sha256']);requireFixed(value.cleanReceiverProfile.purpose===value.purpose);
  normalChildSelectedRuntime(value.purpose,value.cleanReceiverProfile.runtime);
  const receiver=Buffer.from(JSON.stringify(canonical({version:1,profile:'gaia-cold-normal-configuration-clean-receiver-v1',
    purpose:value.purpose,runtime:value.cleanReceiverProfile.runtime})));
  requireFixed(receiver.length<=262144&&digest(receiver)===sha(value.cleanReceiverProfile.sha256));
  if(value.version===2)normalChildReceiverLaunch(value.receiverLaunch,value);
  if(value.purpose==='target-R'){normalChildRecipientView(value.view);return value;}
  shape(value.view,['mountNamespaceId','cwd','bindings']);requireFixed(typeof value.view.mountNamespaceId==='string'
    &&/^mnt:\[[1-9][0-9]{0,29}\]$/.test(value.view.mountNamespaceId));normalChildOriginalText(value.view.cwd,4096);
  requireFixed(value.view.cwd.startsWith('/')&&require('node:path').posix.resolve(value.view.cwd)===value.view.cwd
    &&!value.view.cwd.includes('\\')&&Array.isArray(value.view.bindings)&&value.view.bindings.length>0&&value.view.bindings.length<=128);
  const forbidden=['/proc','/sys','/dev','/run','/opt/gaia','/opt/gaia-recovery','/usr','/bin','/sbin','/lib','/lib64','/etc/ld.so.preload','/etc/ld.so.cache'];
  if(value.version===2)forbidden.push('/home','/root');
  let previous;
  for(const binding of value.view.bindings){
    shape(binding,['originalPrefix','rootOrdinal','relativePrefix','filesystemUuid','dev','ino']);normalChildOriginalText(binding.originalPrefix,4096);
    const path=binding.originalPrefix;
    requireFixed(path!=='/'&&path.startsWith('/')&&require('node:path').posix.resolve(path)===path&&!path.includes('\\')
      &&!forbidden.some(root=>path===root||path.startsWith(root+'/')||root.startsWith(path+'/'))
      &&(previous===undefined||Buffer.compare(Buffer.from(previous),Buffer.from(path))<0)
      &&!value.view.bindings.some(other=>other!==binding&&path.startsWith(other.originalPrefix+'/')));previous=path;
    natural(binding.rootOrdinal,15);requireFixed(typeof binding.relativePrefix==='string'&&(binding.relativePrefix===''
      ||!binding.relativePrefix.startsWith('/')&&!binding.relativePrefix.includes('\\')&&binding.relativePrefix.split('/').every(part=>part&&part!=='.'&&part!=='..')));
    normalChildUUID(binding.filesystemUuid);
    for(const name of ['dev','ino'])requireFixed(typeof binding[name]==='string'&&/^(0|[1-9][0-9]{0,29})$/.test(binding[name]));
  }
  return value;
}
function normalChildDecodeSourceWrapper(bytes, descriptor) {
  // Strict token decoding first prevents duplicate/BOM normalization; retained SHA covers RAW bytes.
  normalChildStrictJson(bytes);const wrapper=originalRuntimeJson(bytes);
  shape(wrapper,['version','profile','purpose','operationId','sourceCutSha256','sourceImagesSha256','actualNativeBirthBindingSha256',
    'originalInputReference','originalInputSha256','originalInputBytes','privateOriginalInput']);
  requireFixed(wrapper.version===1&&wrapper.profile==='gaia-original-source-runtime-wrapper-v1'
    &&wrapper.purpose===descriptor.purpose&&wrapper.operationId===descriptor.operationId
    &&wrapper.sourceCutSha256===descriptor.sourceCutSha256&&wrapper.sourceImagesSha256===descriptor.sourceImagesSha256
    &&wrapper.actualNativeBirthBindingSha256===descriptor.actualNativeBirthBindingSha256);
  originalAuthorityInput(wrapper.originalInputReference);natural(wrapper.originalInputBytes,262144);requireFixed(wrapper.originalInputBytes>0);
  requireFixed(typeof wrapper.privateOriginalInput==='string');const raw=Buffer.from(wrapper.privateOriginalInput,'base64');
  requireFixed(raw.length===wrapper.originalInputBytes&&raw.toString('base64')===wrapper.privateOriginalInput
    &&digest(raw)===sha(wrapper.originalInputSha256)&&wrapper.originalInputReference.bytes===raw.length
    &&wrapper.originalInputReference.reference.sha256===wrapper.originalInputSha256);
  normalChildStrictJson(raw);const original=originalSourceRuntimeRecord(originalRuntimeJson(raw));return {wrapper,original};
}

function requireOriginalConfigurationPhaseEnvironment(actual, template, descriptor) {
  requireFixed(descriptor.version===2&&descriptor.receiverLaunch&&Array.isArray(actual)&&Array.isArray(template));
  const manager=new Set(['INVOCATION_ID','SYSTEMD_EXEC_PID','JOURNAL_STREAM']);
  const independent=rows=>rows.filter(row=>!manager.has(row.name));
  requireFixed(JSON.stringify(independent(actual))===JSON.stringify(independent(template)),'COLD_UNRELATED_ENVIRONMENT_CHANGED');
  const byName=new Map();for(const row of actual){shape(row,['name','value']);requireFixed(!byName.has(row.name));byName.set(row.name,row.value);}
  requireFixed(byName.get('INVOCATION_ID')===descriptor.receiverLaunch.bootstrap.invocationId
    &&byName.get('SYSTEMD_EXEC_PID')===String(descriptor.receiverLaunch.bootstrap.pid)&&!byName.has('JOURNAL_STREAM'),
    'COLD_ORIGINAL_CONFIG_PHASE_MANAGER_ENVIRONMENT_DIFFERS');
  // Preserve the exact existing order and values of all surviving original cells. Only absent
  // current manager fields may be appended by the actual JS/native phase owner.
  const expected=[];const seen=new Set();
  for(const row of template){if(row.name==='JOURNAL_STREAM')continue;
    expected.push(manager.has(row.name)?{name:row.name,value:byName.get(row.name)}:row);seen.add(row.name);}
  for(const name of ['INVOCATION_ID','SYSTEMD_EXEC_PID'])if(!seen.has(name))expected.push({name,value:byName.get(name)});
  requireFixed(JSON.stringify(actual)===JSON.stringify(expected),'COLD_PHASE_ENVIRONMENT_ORDER_CHANGED');
}
function normalChildOpenRecipientPath(path, maximum) {
  requireFixed(path==='/etc/gaia-recovery/backend/execution.json'||path==='/app/apps/backend/build/start.js');
  const native=require('node:fs'),attempt={path,entered:true,returned:false,fd:undefined};
  if(!normalChildOriginals.pathAttempts)normalChildOriginals.pathAttempts=[];
  normalChildOriginals.pathAttempts.push(attempt);lifetime.attempts.push(attempt);
  try{
    attempt.fd=native.openSync(path,native.constants.O_RDONLY|native.constants.O_NOFOLLOW|native.constants.O_NONBLOCK);
    attempt.returned=true;const held=normalChildReadInherited(attempt.fd,maximum);held.path=path;
    requireFixed(native.realpathSync(path)===path&&identity(native.lstatSync(path,{bigint:true}))===identity(held.original));return held;
  }catch(error){normalChildFirst(error);throw error;}
}
function requireOriginalRecipientServiceInput(descriptor, execution, source) {
  requireFixed(descriptor.purpose==='target-R'&&execution.origin==='files'&&execution.originalObjectInput===null
    &&execution.cwd==='/app/apps/backend'&&Object.keys(execution.loadOptions).length===0);
  const held=normalChildOpenRecipientPath('/etc/gaia-recovery/backend/execution.json',65536),service=normalChildStrictJson(held.bytes);
  shape(service,['version','profile','backendReleaseSha256','entrypoint','node','cwd','execArgv','argv','environment','uid','gid','serviceUnit']);
  shape(service.entrypoint,['path','sourceSha256','compiledSha256']);shape(service.node,['path','version','binarySha256']);
  const runtime=descriptor.cleanReceiverProfile.runtime;
  requireFixed(service.version===1&&service.profile==='gaia-cold-recipient-normal-backend-execution-v1'
    &&service.backendReleaseSha256===runtime.backendReleaseSha256&&service.cwd==='/app/apps/backend'
    &&service.serviceUnit==='gaia-cold-backend.service'&&service.uid===10001&&service.gid===10001
    &&service.uid===execution.process.credentials.uid&&service.gid===execution.process.credentials.gid
    &&service.entrypoint.path==='/app/apps/backend/build/start.js'
    &&service.entrypoint.sourceSha256==='95e8c05473b623c82b5218b57fc8d12ab46760967a66c855f96d1849ea871e7b'
    &&service.node.path==='/opt/gaia/node/bin/node'&&service.node.version==='24.22.1'&&service.node.binarySha256===runtime.guestBootstrap.node.binarySha256
    &&JSON.stringify(service.execArgv)===JSON.stringify(['--expose-gc'])&&JSON.stringify(service.execArgv)===JSON.stringify(execution.process.execArgv)
    &&JSON.stringify(service.argv)===JSON.stringify(['/opt/gaia/node/bin/node','/app/apps/backend/build/start.js','--config','/etc/gaia-recovery/backend/config.yaml'])
    &&JSON.stringify(service.argv)===JSON.stringify(execution.process.argv)&&JSON.stringify(service.environment)===JSON.stringify(execution.environment)
    &&Buffer.from(JSON.stringify(service)+'\n').equals(held.bytes));
  // H's record supplies only genuine original-lineage/support evidence, never R's selected environment.
  const sourceNode=source.backend.record.environment.filter(row=>row.name==='NODE_ENV');
  requireFixed(sourceNode.length===1&&sourceNode[0].value==='production');
  requireFixed(Array.isArray(service.environment)&&service.environment.length>0&&service.environment.length<=4096);
  const names=new Set();for(const row of service.environment){shape(row,['name','value']);
    requireFixed(typeof row.name==='string'&&/^[A-Za-z_][A-Za-z0-9_]*$/.test(row.name)&&Buffer.byteLength(row.name)<=255
      &&typeof row.value==='string'&&!row.value.includes('\0')&&Buffer.from(row.value).toString('utf8')===row.value&&!names.has(row.name)
      &&row.name!=='GAIA_CONFIG'&&!row.name.startsWith('GAIA_CONFIG_'));names.add(row.name);
  }
  requireFixed(service.environment.some(row=>row.name==='NODE_ENV'&&row.value==='production'));
  const born=descriptor.view.carrierFiles.find(row=>row.path===held.path);
  requireFixed(born&&String(held.original.dev)===born.dev&&String(held.original.ino)===born.ino
    &&held.original.mode===0o100440n&&held.original.gid===10001n);
  // Read the fixed maintained entrypoint as DATA under the actual R principal, never evaluate it here.
  const entry=normalChildOpenRecipientPath('/app/apps/backend/build/start.js',2097152);
  requireFixed(digest(entry.bytes)===sha(service.entrypoint.compiledSha256));normalChildCheckOriginals();return service;
}

function normalChildCloseInputs() {
  const native=require('node:fs');
  for(const held of normalChildOriginals.files){
    requireFixed(!held.closeEntered&&!held.closed);held.closeEntered=true;
    try{native.closeSync(held.fd);held.closeReturned=true;held.closed=true;}
    catch(error){normalChildFirst(error);throw error;}
  }
}
async function runOriginalNormalConfigurationChild() {
  requireFixed(!normalChildEntered);normalChildEntered=true;
  // SAME inherited descriptors are remembered before any file/role inspection. No path is reopened.
  const inherited=process.argv.slice(3).map(raw=>({raw,fd:undefined}));normalChildOriginals.inherited=inherited;
  requireFixed(inherited.length>=9&&inherited.length<=520);
  for(const record of inherited)record.fd=normalChildFd(record.raw);
  const fds=inherited.map(record=>record.fd);requireFixed(new Set(fds).size===fds.length);
  const descriptorFile=normalChildReadInherited(fds[0],131072);
  const descriptor=normalChildDescriptor(json(descriptorFile.bytes));
  requireFixed(descriptor.version===2,'COLD_ORIGINAL_FIXED_LAUNCH_DESCRIPTOR_REQUIRED');
  requireFixed(descriptorFile.original.gid===0n&&(descriptorFile.original.mode&0o7777n)===0o400n);
  const toolFile=normalChildReadInherited(fds[1],1048576,descriptor.toolProfile),tool=fixedCollectorTool(normalChildStrictJson(toolFile.bytes));
  requireFixed(tool.version===3&&tool.runtime.binarySha256===descriptor.cleanReceiverProfile.runtime.guestBootstrap.node.binarySha256
    &&descriptor.toolProfile.sha256===descriptor.cleanReceiverProfile.runtime.toolProfileSha256
    &&tool.schemaProfileSha256===descriptor.cleanReceiverProfile.runtime.schemaProfileSha256
    &&tool.layoutProfileSha256===descriptor.cleanReceiverProfile.runtime.layoutProfileSha256);
  requireFixed(descriptor.moduleCatalog.bytes===tool.normalConfiguration.catalog.bytes&&descriptor.moduleCatalog.sha256===tool.normalConfiguration.catalog.sha256);
  const catalogFile=normalChildReadInherited(fds[2],1048576,descriptor.moduleCatalog),catalog=normalChildStrictJson(catalogFile.bytes);
  shape(catalog,['version','profile','packages','modules']);requireFixed(Array.isArray(catalog.modules)&&catalog.modules.length>0&&catalog.modules.length<=512
    &&fds.length===8+catalog.modules.length);
  const wrapperFile=normalChildReadInherited(fds[3],262144,descriptor.sourceRuntimeWrapper),source=normalChildDecodeSourceWrapper(wrapperFile.bytes,descriptor).original;
  const qualifierFile=normalChildReadInherited(fds[4],65536,descriptor.credentialQualification);
  const ancestorFile=normalChildReadInherited(fds[5],65536,descriptor.ancestorContext);
  const executionFile=normalChildReadInherited(fds[6],1048576,{sha256:descriptor.executionInput.sha256,bytes:descriptor.executionInput.bytes});
  for(const held of [wrapperFile,qualifierFile,ancestorFile,executionFile])requireFixed(held.original.gid===0n&&(held.original.mode&0o7777n)===0o400n);
  const executionValue=normalChildStrictJson(executionFile.bytes);
  requireFixed(Buffer.from(JSON.stringify(executionValue)+'\n').equals(executionFile.bytes),'COLD_EXACT_EXECUTION_INPUT_BYTES_REQUIRED');
  const execution=normalExecutionRecord(executionValue);originalNormalReplayOptions(execution);
  if(descriptor.purpose==='source-Q'){
    requireFixed(execution.version===2&&execution.profile==='gaia-original-source-normal-execution-v2','COLD_CURRENT_Q_PHASE_EXECUTION_REQUIRED');
    const original=normalExecutionFromOriginalRecord(source.backend.record);
    requireFixed(JSON.stringify(execution.loaderEnvironment)===JSON.stringify(original.environment)
      &&execution.originalRecordSha256===digest(Buffer.from(JSON.stringify(source.backend.record)+'\n')),'COLD_ORIGINAL_Q_RECORD_BINDING_CHANGED');
    for(const name of ['origin','process','cwd','loadOptions','originalObjectInput','validated','validatedSha256'])
      requireFixed(JSON.stringify(execution[name])===JSON.stringify(original[name]),'COLD_ORIGINAL_Q_LOADER_PROVENANCE_CHANGED');
    requireOriginalConfigurationPhaseEnvironment(execution.environment,execution.loaderEnvironment,descriptor);
    requireFixed(descriptor.credentialQualification.sha256===source.backend.permissionQualifier.reference.sha256
      &&descriptor.credentialQualification.bytes===source.backend.permissionQualifier.bytes
      &&descriptor.ancestorContext.sha256===source.backend.ancestorContext.reference.sha256&&descriptor.ancestorContext.bytes===source.backend.ancestorContext.bytes);
  }
  // target-R's original wrapper remains SOURCE reference only. Its execution FD is a separately
  // derived, native-held recipient input; it is never chosen from this source wrapper/environment.
  const qualification=normalChildQualification(normalChildStrictJson(qualifierFile.bytes),source,execution,descriptor.cleanReceiverProfile.sha256);
  requireFixed(qualification.version===2);normalChildReceiverQualification(qualification.receiverLaunch,qualification,descriptor);
  normalChildReceiverLaunch(descriptor.receiverLaunch,descriptor,qualification.receiverLaunch);
  const ancestor=descriptor.purpose==='source-Q'?normalChildAncestor(normalChildStrictJson(ancestorFile.bytes),source,descriptor.view)
    :normalChildRecipientAncestor(normalChildStrictJson(ancestorFile.bytes),source,descriptor.cleanReceiverProfile);
  assertOriginalNormalChildPostExec(descriptor,qualification,ancestor,execution);
  const sourceBackendRecordSha256=digest(Buffer.from(JSON.stringify(source.backend.record)+'\n'));
  const beforeEnvironment=originalNormalEnvironmentSample(execution,sourceBackendRecordSha256);
  if(descriptor.purpose==='target-R')requireOriginalRecipientServiceInput(descriptor,execution,source);
  const modules=new Map();let moduleBytes=0;
  for(let index=0;index<catalog.modules.length;index++){
    const definition=catalog.modules[index];shape(definition,['id','relativePath','format','sourceSha256','sha256','bytes','imports']);
    natural(definition.bytes,2097152);requireFixed(definition.bytes>0);moduleBytes+=definition.bytes;requireFixed(moduleBytes<=33554432&&!modules.has(definition.id));
    modules.set(definition.id,normalChildReadInherited(fds[index+8],2097152,{sha256:definition.sha256,bytes:definition.bytes}));
  }
  normalChildCheckOriginals();
  const accepted={tool,normalCatalog:catalogFile,normalModules:modules};acceptedFixedCollectorProfiles.add(accepted);
  const snapshot=descriptor.purpose==='source-Q'?{cwd:descriptor.view.cwd,credentials:execution.process.credentials,mountNamespaceId:descriptor.view.mountNamespaceId,bindings:descriptor.view.bindings}
    :{purpose:'target-R',cwd:descriptor.view.cwd,credentials:execution.process.credentials,mountNamespaceId:descriptor.view.mountNamespaceId,recipientView:descriptor.view};
  const validated=await loadOriginalNormalConfigurationGraph(accepted,snapshot,execution);
  const actualProcess=assertOriginalNormalChildPostExec(descriptor,qualification,ancestor,execution);normalChildCheckOriginals();
  const afterEnvironment=originalNormalEnvironmentSample(execution,sourceBackendRecordSha256);
  requireFixed(beforeEnvironment.environmentSha256===afterEnvironment.environmentSha256&&beforeEnvironment.projectionSha256===afterEnvironment.projectionSha256);
  const normalEnvironment=descriptor.purpose==='source-Q'?projectRecoveryColdNormalEnvironment(source.backend.record.environment,sourceBackendRecordSha256):afterEnvironment.projection;
  const executionEnvironment={version:1,profile:'gaia-original-normal-environment-sampling-v1',sourceBackendRecordSha256,
    inputEnvironmentSha256:digest(Buffer.from(JSON.stringify(execution.environment))),beforeSha256:beforeEnvironment.environmentSha256,
    afterSha256:afterEnvironment.environmentSha256,projectionSha256:afterEnvironment.projectionSha256};
  const result={version:2,profile:'gaia-original-normal-configuration-result-v2',purpose:descriptor.purpose,operationId:descriptor.operationId,
    sourceImagesSha256:descriptor.sourceImagesSha256,sourceCutSha256:descriptor.sourceCutSha256,actualNativeBirthBindingSha256:descriptor.actualNativeBirthBindingSha256,
    toolProfileSha256:descriptor.toolProfile.sha256,moduleCatalogSha256:descriptor.moduleCatalog.sha256,
    sourceRuntimeWrapperSha256:descriptor.sourceRuntimeWrapper.sha256,credentialQualificationSha256:descriptor.credentialQualification.sha256,
    executionInputSha256:descriptor.executionInput.sha256,validated,validatedSha256:digest(Buffer.from(JSON.stringify(validated))),normalEnvironment,executionEnvironment,actualProcess};
  const bytes=Buffer.from(JSON.stringify(result)+'\n');requireFixed(bytes.length<=1048576);
  normalChildCloseInputs();
  const written=normalChildWriteResult(fds[7],bytes);
  const acknowledgement=Buffer.from(JSON.stringify(canonical({version:1,profile:'gaia-original-normal-configuration-result-ack-v1',
    purpose:descriptor.purpose,operationId:descriptor.operationId,descriptorSha256:digest(descriptorFile.bytes),result:written,
    process:{pid:process.pid,ppid:process.ppid},writerClose:{entered:true,returned:true}}))+'\n');
  requireFixed(acknowledgement.length<=4096);
  const write=new Promise((resolve,reject)=>process.stdout.write(acknowledgement,error=>error?reject(error):resolve()));
  lifetime.attempts.push(write);await write;
}
function holdOriginalNormalChild(error) {
  normalChildFirst(error);
  // No retry, disposal, native signal or exit can certify an unknown inherited IO/close outcome.
  // The native parent still owns this SAME child and all input/output originals.
  const keeper=setInterval(()=>{},1000);normalChildOriginals.keeper=keeper;
}

`;

export const COLD_ORIGINAL_FILESYSTEM_CHILD_OWNER_SOURCE = String.raw`
async function withOriginalFilesystemRecords(accepted, consume) {
  requireFixed(acceptedFixedCollectorProfiles.has(accepted));
  const roots=accepted.layout.roots.map(root=>({ordinal:root.ordinal,mountpoint:root.mountpoint}));
  const input=Buffer.from(JSON.stringify(canonical({version:1,roots})));
  requireFixed(input.length<=1048576);
  const owner={spawnEntered:false,spawnReturned:false,child:undefined,errorSeen:false,error:undefined,
    exitSeen:false,exitCode:undefined,exitSignal:undefined,closeSeen:false,closeCode:undefined,closeSignal:undefined,
    stdoutEnded:false,stdoutClosed:false,stderrEnded:false,stderrClosed:false,stdinFinished:false,stdinClosed:false,
    acceptedComplete:false,reads:{stderr:undefined,stdout:undefined,consumer:undefined,drain:undefined},writes:[],stderrBytes:0,stderrParts:[]};
  lifetime.children.push(owner);
  const fail=error=>{if(!owner.errorSeen){owner.errorSeen=true;owner.error=error;}first(error);};
  let resolveClose;
  const closed=new Promise(resolve=>{resolveClose=resolve;});owner.closed=closed;lifetime.attempts.push(closed);
  try{
    owner.spawnEntered=true;
    const child=childProcess.spawn(accepted.tool.filesystemPython.path,['-I','-S','-B','-c',fixedFilesystemProgramSource],
      {cwd:'/',env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C.UTF-8'},stdio:['pipe','pipe','pipe']});
    owner.child=child;owner.spawnReturned=true;
    child.on('error',fail);
    child.once('exit',(code,signal)=>{owner.exitSeen=true;owner.exitCode=code;owner.exitSignal=signal;});
    child.once('close',(code,signal)=>{owner.closeSeen=true;owner.closeCode=code;owner.closeSignal=signal;resolveClose();});
    requireFixed(child.stdin&&child.stdout&&child.stderr);
    child.stdout.on('error',fail);child.stderr.on('error',fail);child.stdin.on('error',fail);
    child.stdout.once('end',()=>{owner.stdoutEnded=true;});child.stdout.once('close',()=>{owner.stdoutClosed=true;});
    child.stderr.once('end',()=>{owner.stderrEnded=true;});child.stderr.once('close',()=>{owner.stderrClosed=true;});
    child.stdin.once('finish',()=>{owner.stdinFinished=true;});child.stdin.once('close',()=>{owner.stdinClosed=true;});
    const reader=new Bytes(child.stdout);owner.reader=reader;
    const read=length=>{
      const call={entered:true,pending:undefined};owner.reads.stdout=call;
      call.pending=reader.read(length);return call.pending;
    };
    const stderrIterator=child.stderr[Symbol.asyncIterator]();owner.stderrIterator=stderrIterator;
    const stderr=(async()=>{
      try{
        for(;;){
          const call={entered:true,pending:undefined};owner.reads.stderr=call;call.pending=stderrIterator.next();const next=await call.pending;if(next.done)break;
          requireFixed(Buffer.isBuffer(next.value));owner.stderrBytes+=next.value.length;
          if(owner.stderrBytes<=65536)owner.stderrParts.push(Buffer.from(next.value));
          else fail(new Error('COLD_FILESYSTEM_STDERR_BOUND'));
        }
      }catch(error){fail(error);throw error;}
    })();owner.stderrRead=stderr;lifetime.attempts.push(stderr);
    // Retain the original drain immediately; an early rejection cannot become unhandled while
    // the SAME stdout/child is still settling. The observed error itself remains in owner.error.
    void stderr.catch(()=>{});
    const output=(async()=>{
      let rootIndex=0,activeRoot=false,complete=false;
      const decimal=value=>requireFixed(typeof value==='string'&&/^(0|[1-9][0-9]*)$/.test(value));
      const base64=value=>{
        requireFixed(typeof value==='string');const bytes=Buffer.from(value,'base64');
        requireFixed(bytes.toString('base64')===value);return bytes;
      };
      try{
        for(;;){
          const header=await read(4),bytes=header.readUInt32BE();requireFixed(bytes>0&&bytes<=1048576);
          const raw=await read(bytes),record=json(raw);requireFixed(!complete);
          if(record.type==='root'){
            shape(record,['type','ordinal','device','inode','mode','uid','gid','links','bytes','mtimeNanoseconds','atimeNanoseconds','ctimeNanoseconds','xattrsSha256','aclSha256']);requireFixed(!activeRoot&&rootIndex<roots.length&&record.ordinal===roots[rootIndex].ordinal);
            for(const name of ['device','inode','mode','uid','gid','links','bytes'])decimal(record[name]);
            for(const name of ['mtimeNanoseconds','atimeNanoseconds','ctimeNanoseconds'])requireFixed(typeof record[name]==='string'&&/^(0|-?[1-9][0-9]*)$/.test(record[name]));
            sha(record.xattrsSha256);sha(record.aclSha256);activeRoot=true;
          }else if(record.type==='node'){
            shape(record,['type','rootOrdinal','pathBase64','kind','uid','gid','mode','links','bytes','mtimeNanoseconds','atimeNanoseconds','ctimeNanoseconds',
              'xattrsSha256','aclSha256','contentSha256','linkTargetBase64','hardlinkIdentity','device','inode','specialDevice']);
            requireFixed(activeRoot&&record.rootOrdinal===roots[rootIndex].ordinal);
            const path=base64(record.pathBase64);requireFixed(path.length>0&&path[0]!==47&&!path.includes(0)
              &&!path.toString('latin1').split('/').some(part=>part===''||part==='.'||part==='..'));
            requireFixed(Buffer.from(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(path)).equals(path));
            requireFixed(['directory','file','symlink','socket','fifo'].includes(record.kind));
            for(const name of ['uid','gid','mode','links','bytes','device','inode','specialDevice'])decimal(record[name]);
            for(const name of ['mtimeNanoseconds','atimeNanoseconds','ctimeNanoseconds'])requireFixed(typeof record[name]==='string'&&/^(0|-?[1-9][0-9]*)$/.test(record[name]));
            sha(record.xattrsSha256);sha(record.aclSha256);
            if(record.kind==='file'||record.kind==='symlink')sha(record.contentSha256);else requireFixed(record.contentSha256===null);
            if(record.kind==='symlink'){const target=base64(record.linkTargetBase64);requireFixed(Buffer.from(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(target)).equals(target));}else requireFixed(record.linkTargetBase64===null);
            if(record.kind==='file')requireFixed(base64(record.hardlinkIdentity).length>0);else requireFixed(record.hardlinkIdentity===null);
          }else if(record.type==='root-end'){
            shape(record,['type','ordinal']);requireFixed(activeRoot&&record.ordinal===roots[rootIndex].ordinal);activeRoot=false;rootIndex++;
          }else{
            shape(record,['type','roots']);requireFixed(record.type==='complete'&&!activeRoot&&rootIndex===roots.length&&record.roots===roots.length);
            complete=true;owner.acceptedComplete=true;
          }
          if(!owner.errorSeen){const call={entered:true,pending:undefined};owner.reads.consumer=call;call.pending=consume(record);await call.pending;}
          if(complete){
            requireFixed(reader.pending.length===0);const pending=reader.iterator.next();owner.reads.stdout=pending;
            const eof=await pending;requireFixed(eof.done,'COLD_FILESYSTEM_TRAILING_BYTES');break;
          }
        }
      }catch(error){
        fail(error);
        // A rejected record/consumer never stops or signals the original producer. Drain the
        // SAME iterator to actual EOF so it can close naturally; admission stays permanently failed.
        try{for(;;){const pending=reader.iterator.next();owner.reads.drain=pending;const next=await pending;if(next.done)break;}}
        catch(originalDrainError){fail(originalDrainError);throw originalDrainError;}
      }
    })();owner.stdoutRead=output;lifetime.attempts.push(output);void output.catch(()=>{});
    const written=new Promise((resolve,reject)=>{
      try{child.stdin.end(input,error=>error!==undefined&&error!==null?reject(error):resolve());}
      catch(error){reject(error);}
    });owner.writes.push(written);lifetime.attempts.push(written);void written.catch(fail);
    // No deadline/abort/kill/maxBuffer disposal is used. The fixed outer owner alone decides
    // eligibility while these SAME original process/pipes settle to natural closure.
    const settled=await Promise.allSettled([written,output,stderr,closed]);
    for(const result of settled)if(result.status==='rejected')fail(result.reason);
    if(owner.errorSeen)throw owner.error;
    requireFixed(owner.spawnReturned&&owner.exitSeen&&owner.closeSeen&&owner.exitCode===0&&owner.closeCode===0
      &&owner.exitSignal===null&&owner.closeSignal===null&&owner.acceptedComplete
      &&owner.stdoutEnded&&owner.stdoutClosed&&owner.stderrEnded&&owner.stderrClosed&&owner.stdinFinished&&owner.stdinClosed);
    return owner;
  }catch(error){
    fail(error);
    // A synchronous spawn rejection or unreturned pipe/close acquisition is not a no-child ACK.
    // The root collector's permanent failure owner retains this complete original attempt.
    throw owner.error;
  }
}

`;
