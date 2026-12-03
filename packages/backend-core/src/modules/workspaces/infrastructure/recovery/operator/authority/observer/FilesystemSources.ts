// Fixed UTF-8 fragments for the enrolled recovery observer. Whitespace is part of its signed program.

/** Fixed Python from the SAME qualified bootstrap image; no imports from captured source directories. */
export const COLD_COLLECTOR_FILESYSTEM_SOURCE = String.raw`
import os, sys, stat, json, hashlib, base64, threading
open_files = {}
unreturned_opens = {}
first_error = None
uncertain_close = False
close_attempts = set()
open_scans = {}
scan_close_attempts = set()
name_lists = {}
retained_name_bytes = 0

def require(value):
    if not value:
        raise RuntimeError('COLD_FILESYSTEM_OBSERVATION_REFUSED')

def integer(value):
    require(type(value) is int and value >= 0)
    return str(value)

def b64(value):
    return base64.b64encode(value).decode('ascii')

def frame(value):
    return len(value).to_bytes(8, 'big') + value

def same(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_nlink, info.st_uid, info.st_gid,
            info.st_size, info.st_atime_ns, info.st_mtime_ns, info.st_ctime_ns)

def owned_open(path, flags, parent=None):
    global uncertain_close, first_error
    attempt = {'entered': True, 'returned': False}
    token = id(attempt)
    unreturned_opens[token] = attempt
    try:
        descriptor = os.open(path, flags, dir_fd=parent)
    except BaseException as error:
        attempt['error'] = error
        if first_error is None:
            first_error = error
        uncertain_close = True
        raise
    else:
        open_files[descriptor] = descriptor
        attempt['descriptor'] = descriptor
        attempt['returned'] = True
        del unreturned_opens[token]
        return descriptor

def close_owned(descriptor):
    global uncertain_close
    require(descriptor in open_files and descriptor not in close_attempts)
    close_attempts.add(descriptor)
    try:
        os.close(descriptor)
    except BaseException:
        uncertain_close = True
        raise
    else:
        del open_files[descriptor]
        close_attempts.remove(descriptor)


def owned_names(descriptor):
    global uncertain_close, retained_name_bytes, first_error
    owner = {'entered': True, 'iterator': None}
    token = id(owner)
    open_scans[token] = owner
    values = []
    name_lists[id(values)] = [values, 0]
    try:
        owner['iterator'] = os.scandir(descriptor)
        for entry in owner['iterator']:
            value = os.fsencode(entry.name)
            require(value not in (b'.', b'..') and b'/' not in value and b'\0' not in value)
            # Fixed collector memory bound across ALL still-live recursive directory snapshots.
            # Refuse before retaining excess names; never truncate the original namespace.
            charge = len(value) + 64
            require(retained_name_bytes + charge <= 32 * 1024 * 1024)
            retained_name_bytes += charge
            name_lists[id(values)][1] += charge
            values.append(value)
        values.sort()
        require(len(set(values)) == len(values))
        return values
    except BaseException as error:
        owner['error'] = error
        if first_error is None:
            first_error = error
        raise
    finally:
        if owner['iterator'] is None:
            uncertain_close = True
        else:
            scan_close_attempts.add(token)
            try:
                owner['iterator'].close()
            except BaseException as error:
                owner['close_error'] = error
                if first_error is None:
                    first_error = error
                uncertain_close = True
                raise
            else:
                del open_scans[token]
                scan_close_attempts.remove(token)

def release_names(values):
    global retained_name_bytes
    owner = name_lists.pop(id(values))
    require(owner[0] is values)
    retained_name_bytes -= owner[1]
    require(retained_name_bytes >= 0)

def recheck_names(descriptor, original):
    observed = owned_names(descriptor)
    try:
        require(observed == original)
    finally:
        release_names(observed)

def xattrs(parent, name):
    # Parent is an actual retained directory FD. Never follow a final symlink.
    path = b'/proc/self/fd/' + str(parent).encode('ascii') + b'/' + name
    names = sorted((os.fsencode(value) for value in os.listxattr(path, follow_symlinks=False)))
    require(len(set(names)) == len(names))
    all_hash = hashlib.sha256(b'GAIA-COLD-XATTRS-1\0')
    acl_hash = hashlib.sha256(b'GAIA-COLD-ACL-1\0')
    for attribute in names:
        value = os.getxattr(path, attribute, follow_symlinks=False)
        encoded = frame(attribute) + frame(value)
        all_hash.update(encoded)
        if attribute in (b'system.posix_acl_access', b'system.posix_acl_default'):
            acl_hash.update(encoded)
    return all_hash.hexdigest(), acl_hash.hexdigest()

def emit(value):
    data = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')
    require(len(data) <= 1048576)
    sys.stdout.buffer.write(len(data).to_bytes(4, 'big'))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()

def walk(parent, name, relative, root, hardlinks):
    before = os.stat(name, dir_fd=parent, follow_symlinks=False)
    path = relative + (b'/' if relative else b'') + name
    require(path.decode('utf-8', errors='strict').encode('utf-8') == path)
    attributes, acl = xattrs(parent, name)
    kind = 'other'
    content_sha = None
    link_target = None
    children = None
    if stat.S_ISDIR(before.st_mode):
        kind = 'directory'
        descriptor = owned_open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_NONBLOCK, parent)
        require(same(before) == same(os.fstat(descriptor)))
        children = owned_names(descriptor)
        require(len(set(children)) == len(children) and all(value not in (b'.', b'..') and b'/' not in value and b'\0' not in value for value in children))
        emit({'type': 'node', 'rootOrdinal': root, 'pathBase64': b64(path), 'kind': kind,
              'uid': integer(before.st_uid), 'gid': integer(before.st_gid), 'mode': integer(before.st_mode),
              'links': integer(before.st_nlink), 'bytes': integer(before.st_size), 'mtimeNanoseconds': str(before.st_mtime_ns), 'atimeNanoseconds': str(before.st_atime_ns), 'ctimeNanoseconds': str(before.st_ctime_ns),
              'xattrsSha256': attributes, 'aclSha256': acl, 'contentSha256': None, 'linkTargetBase64': None,
              'hardlinkIdentity': None, 'device': integer(before.st_dev), 'inode': integer(before.st_ino),
              'specialDevice': integer(before.st_rdev)})
        for child in children:
            walk(descriptor, child, path, root, hardlinks)
        recheck_names(descriptor, children)
        release_names(children)
        require(same(before) == same(os.fstat(descriptor)))
        close_owned(descriptor)
    else:
        hardlink_identity = None
        if stat.S_ISREG(before.st_mode):
            kind = 'file'
            descriptor = owned_open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, parent)
            require(same(before) == same(os.fstat(descriptor)))
            content = hashlib.sha256()
            observed = 0
            while True:
                block = os.read(descriptor, 1048576)
                if not block:
                    break
                observed += len(block)
                require(observed <= before.st_size)
                content.update(block)
            require(observed == before.st_size and same(before) == same(os.fstat(descriptor)))
            content_sha = content.hexdigest()
            close_owned(descriptor)
            identity = (before.st_dev, before.st_ino)
            group = hardlinks.get(identity)
            if group is None:
                group = {'first': path, 'observed': 0, 'expected': before.st_nlink}
                hardlinks[identity] = group
            require(group['expected'] == before.st_nlink)
            group['observed'] += 1
            hardlink_identity = b64(group['first'])
        elif stat.S_ISLNK(before.st_mode):
            kind = 'symlink'
            link_target = os.readlink(name, dir_fd=parent)
            require(type(link_target) is bytes)
            require(link_target.decode('utf-8', errors='strict').encode('utf-8') == link_target)
            content_sha = hashlib.sha256(frame(link_target)).hexdigest()
            link_target = b64(link_target)
        elif stat.S_ISSOCK(before.st_mode):
            kind = 'socket'
        elif stat.S_ISFIFO(before.st_mode):
            kind = 'fifo'
        elif stat.S_ISCHR(before.st_mode) or stat.S_ISBLK(before.st_mode):
            # No supported cold profile maps a captured device inode to live receiver devices.
            # The immutable artifact remains retained; logical collection refuses, never omits it.
            require(False)
        else:
            require(False)
        emit({'type': 'node', 'rootOrdinal': root, 'pathBase64': b64(path), 'kind': kind,
              'uid': integer(before.st_uid), 'gid': integer(before.st_gid), 'mode': integer(before.st_mode),
              'links': integer(before.st_nlink), 'bytes': integer(before.st_size), 'mtimeNanoseconds': str(before.st_mtime_ns), 'atimeNanoseconds': str(before.st_atime_ns), 'ctimeNanoseconds': str(before.st_ctime_ns),
              'xattrsSha256': attributes, 'aclSha256': acl, 'contentSha256': content_sha,
              'linkTargetBase64': link_target, 'hardlinkIdentity': hardlink_identity,
              'device': integer(before.st_dev), 'inode': integer(before.st_ino), 'specialDevice': integer(before.st_rdev)})
    require(same(before) == same(os.stat(name, dir_fd=parent, follow_symlinks=False)))
    require((attributes, acl) == xattrs(parent, name))

def main():
    require(sys.version_info[:3] == (3, 12, 10) and sys.flags.isolated == 1 and sys.flags.no_site == 1 and sys.dont_write_bytecode)
    raw = sys.stdin.buffer.read(1048577)
    require(len(raw) <= 1048576)
    value = json.loads(raw.decode('utf8'), object_pairs_hook=closed_pairs, parse_constant=lambda value: (_ for _ in ()).throw(ValueError('nonfinite')))
    require(type(value) is dict and set(value) == {'version', 'roots'} and type(value['version']) is int and value['version'] == 1)
    roots = value['roots']
    require(type(roots) is list and 1 <= len(roots) <= 16)
    previous = -1
    for root in roots:
        require(type(root) is dict and set(root) == {'ordinal', 'mountpoint'})
        ordinal, mountpoint = root['ordinal'], root['mountpoint']
        require(type(ordinal) is int and previous < ordinal <= 15 and type(mountpoint) is str and mountpoint.startswith('/'))
        previous = ordinal
        require(os.path.realpath(mountpoint) == mountpoint and '\0' not in mountpoint)
        descriptor = owned_open(mountpoint, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_NONBLOCK)
        original = os.fstat(descriptor)
        require(same(original) == same(os.stat(mountpoint, follow_symlinks=False)))
        # Native bootstrap validates actual readonly/engine-independent mount and original attachment before this child.
        # fstatvfs is an independent readonly observation; no mount/repair/permissions action is performed here.
        require(os.fstatvfs(descriptor).f_flag & os.ST_RDONLY)
        names = owned_names(descriptor)
        hardlinks = {}
        root_attributes, root_acl = xattrs(descriptor, b'')
        emit({'type': 'root', 'ordinal': ordinal, 'device': integer(original.st_dev), 'inode': integer(original.st_ino),
              'mode': integer(original.st_mode), 'uid': integer(original.st_uid), 'gid': integer(original.st_gid),
              'links': integer(original.st_nlink), 'bytes': integer(original.st_size),
              'mtimeNanoseconds': str(original.st_mtime_ns), 'atimeNanoseconds': str(original.st_atime_ns), 'ctimeNanoseconds': str(original.st_ctime_ns), 'xattrsSha256': root_attributes, 'aclSha256': root_acl})
        for name in names:
            walk(descriptor, name, b'', ordinal, hardlinks)
        recheck_names(descriptor, names)
        release_names(names)
        require(all(group['observed'] == group['expected'] for group in hardlinks.values()))
        require(same(original) == same(os.fstat(descriptor)) and same(original) == same(os.stat(mountpoint, follow_symlinks=False)))
        require((root_attributes, root_acl) == xattrs(descriptor, b''))
        close_owned(descriptor)
        emit({'type': 'root-end', 'ordinal': ordinal})
    require(not open_scans and not name_lists and retained_name_bytes == 0)
    emit({'type': 'complete', 'roots': len(roots)})

def closed_pairs(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result)
        result[key] = value
    return result

try:
    main()
except BaseException as error:
    if first_error is None:
        first_error = error
finally:
    for descriptor in list(open_files):
        if descriptor in close_attempts:
            continue
        try:
            close_owned(descriptor)
        except BaseException as error:
            if first_error is None:
                first_error = error
    try:
        sys.stdout.buffer.flush()
    except BaseException as error:
        if first_error is None:
            first_error = error
if uncertain_close or open_files or open_scans or unreturned_opens:
    # Never terminate an original possibly-open descriptor owner or retry a failed close.
    while True:
        threading.Event().wait(1)
if first_error is not None:
    # Bounded constant refusal, while the original object/traceback remains in this original child until positive closure.
    sys.stderr.write('COLD_ORIGINAL_FILESYSTEM_OBSERVATION_FAILED\n')
    sys.stderr.flush()
    raise first_error
`;

export const COLD_ORIGINAL_ENGINE_FILE_CLASSIFICATION_SOURCE = String.raw`
// Closed PG18 storage classification from actual same-engine catalog/control facts.
// Returned roles are DATA only. Native copy lineage and actual process ownership
// remain required by the enclosing observer before any comparison or mutation.
class OriginalPostgresFilePartition {
  constructor(storage,tool,configuration){
    requireFixed(storage&&storage.profile==='gaia-original-postgres18-storage-facts-v1'&&tool.postgres.major===18);
    this.storage=storage;this.tool=tool;this.configuration=configuration;this.forks=new Map();this.seenMain=new Set();this.finished=false;
    this.paths=new Map(storage.relations.filter(row=>row.path!==null).map(row=>[row.path,row]));
    requireFixed(this.paths.size===storage.relations.filter(row=>row.path!==null).length);
    this.databaseOids=new Set(storage.databases.map(row=>row.oid));requireFixed(this.databaseOids.has(storage.databaseOid));
    this.block=BigInt(storage.control.init.database_block_size);this.segment=this.block*BigInt(storage.control.init.blocks_per_segment);
    this.wal=BigInt(storage.control.init.bytes_per_wal_segment);
    requireFixed(this.block>0n&&this.segment>0n&&this.wal>0n&&4294967296n%this.wal===0n);
    this.directories=new Set(['','global','base','pg_wal','pg_wal/archive_status','pg_wal/summaries','pg_commit_ts','pg_dynshmem',
      'pg_notify','pg_serial','pg_snapshots','pg_subtrans','pg_twophase','pg_multixact','pg_multixact/members','pg_multixact/offsets',
      'pg_replslot','pg_tblspc','pg_stat','pg_stat_tmp','pg_xact','pg_logical','pg_logical/snapshots','pg_logical/mappings',
      ...storage.databases.map(row=>'base/'+row.oid)]);
    this.seenDirectories=new Set();this.requiredFiles=new Set(['PG_VERSION','global/pg_control','global/pg_filenode.map',
      'base/'+storage.databaseOid+'/PG_VERSION','base/'+storage.databaseOid+'/pg_filenode.map']);
    requireFixed(Array.isArray(configuration)&&configuration.length<=4096);
    const names=new Set();
    for(const row of configuration){
      requireFixed(row&&typeof row.path==='string'&&row.path.split('/').every(part=>part&&part!=='.'&&part!=='..')
        &&!names.has(row.path)&&typeof row.present==='boolean');names.add(row.path);
      if(row.present){natural(row.bytes,Number.MAX_SAFE_INTEGER);sha(row.sha256);this.requiredFiles.add(row.path);}
      else requireFixed(row.bytes===0&&row.sha256===null);
    }
    this.observedFiles=new Set();this.metadataBytes=0;
  }
  role(path,record){
    requireFixed(!this.finished&&typeof path==='string'&&(path===''||path.split('/').every(part=>part&&part!=='.'&&part!=='..')));
    requireFixed(record.uid===String(this.tool.postgres.uid)&&record.gid===String(this.tool.postgres.gid));
    const mode=BigInt(record.mode),size=BigInt(record.bytes);
    requireFixed((mode&0o022n)===0n&&(mode&0o7000n)===0n);
    if(record.kind==='directory'){
      requireFixed((mode&0o170000n)===0o040000n);
      requireFixed(this.directories.has(path)&&!this.seenDirectories.has(path),'COLD_UNKNOWN_POSTGRES_DIRECTORY');
      this.seenDirectories.add(path);return {kind:'immutable-directory',owner:'postgres',identity:path};
    }
    requireFixed(record.kind==='file'&&record.links==='1'&&(mode&0o170000n)===0o100000n,'COLD_POSTGRES_STORAGE_ALIAS_OR_KIND');
    requireFixed(!this.observedFiles.has(path));
    this.metadataBytes+=Buffer.byteLength(path)+128;requireFixed(this.metadataBytes<=2*1024*1024,'COLD_ENGINE_FILE_MEMBERSHIP_BOUND');
    this.observedFiles.add(path);
    const immutable=()=>({kind:'immutable-file',owner:'postgres',identity:path});
    const engine=kind=>({kind:'engine-file',owner:'postgres',identity:path,engineKind:kind});
    if(path==='PG_VERSION'||/^base\/[1-9][0-9]*\/PG_VERSION$/.test(path)){
      if(path!=='PG_VERSION')requireFixed(this.databaseOids.has(path.split('/')[1]));
      requireFixed(size===3n&&record.contentSha256===digest(Buffer.from('18\n')));return immutable();
    }
    const config=this.configuration.find(value=>value.path===path);
    if(config){requireFixed(config.present&&size===BigInt(config.bytes)&&record.contentSha256===config.sha256);return immutable();}
    const other=/^base\/([1-9][0-9]*)\/(.+)$/.exec(path);
    if(other&&other[1]!==this.storage.databaseOid){
      requireFixed(this.databaseOids.has(other[1])&&(/^[1-9][0-9]*(?:_(?:fsm|vm))?(?:\.[1-9][0-9]*)?$/.test(other[2])
        ||['pg_filenode.map','pg_internal.init'].includes(other[2])),'COLD_OTHER_DATABASE_UNKNOWN_STORAGE');
      return immutable();
    }
    if(path==='global/pg_control'){requireFixed(size===8192n);return engine('control');}
    if(path==='global/pg_filenode.map'||path==='base/'+this.storage.databaseOid+'/pg_filenode.map'){
      requireFixed(size===524n);return engine('relation-map');
    }
    const fork=/^((?:global|base\/[1-9][0-9]*)\/[1-9][0-9]*)(?:_(fsm|vm))?(?:\.([1-9][0-9]*))?$/.exec(path);
    if(fork){
      const relation=this.paths.get(fork[1]);requireFixed(relation,'COLD_UNMAPPED_POSTGRES_FILENODE');
      const suffix=fork[2]||'main';
      if(suffix==='vm')requireFixed(relation.accessMethod==='2'&&['r','t','m'].includes(relation.kind));
      if(suffix==='fsm')requireFixed(relation.kind!=='S');
      requireFixed(size%this.block===0n&&size<=this.segment);
      const number=fork[3]===undefined?0n:BigInt(fork[3]);requireFixed(number<=4294967295n);
      const group=relation.path+'\0'+suffix;let parts=this.forks.get(group);if(!parts){parts=new Map();this.forks.set(group,parts);}
      requireFixed(!parts.has(number));parts.set(number,size);
      if(suffix==='main'&&number===0n)this.seenMain.add(relation.path);
      return engine('relation-'+suffix);
    }
    const wal=/^pg_wal\/([0-9A-F]{8})([0-9A-F]{8})([0-9A-F]{8})$/.exec(path);
    if(wal){requireFixed(BigInt('0x'+wal[1])>0n&&BigInt('0x'+wal[3])<4294967296n/this.wal&&size===this.wal);return engine('wal');}
    const history=/^pg_wal\/([0-9A-F]{8})\.history$/.exec(path);
    if(history){requireFixed(BigInt('0x'+history[1])>0n);return immutable();}
    const slru=/^(pg_xact|pg_subtrans|pg_commit_ts|pg_serial|pg_multixact\/offsets|pg_multixact\/members)\/([0-9A-F]{4,6})$/.exec(path);
    const notify=/^pg_notify\/([0-9A-F]{15})$/.exec(path);
    if(slru||notify){
      if(slru)requireFixed(BigInt('0x'+slru[2]).toString(16).toUpperCase().padStart(4,'0')===slru[2]);
      requireFixed(size>0n&&size%this.block===0n&&size<=32n*this.block);return engine(notify?'notify':'slru');
    }
    if(['global/pg_internal.init','base/'+this.storage.databaseOid+'/pg_internal.init','pg_stat/pgstat.stat'].includes(path))return engine('runtime-cache');
    if(path==='postmaster.pid'||path==='postmaster.opts')return {kind:'preparation-file',owner:'postgres',identity:path};
    // Unknowns include pending files, archive/replication/prepared-state members,
    // unqualified extensions and unobserved logical-replication checkpoints.
    throw new Error('COLD_UNCLASSIFIED_POSTGRES_STORAGE');
  }
  finish(){
    requireFixed(!this.finished);this.finished=true;
    for(const required of this.requiredFiles)requireFixed(this.observedFiles.has(required),'COLD_POSTGRES_REQUIRED_STORAGE_MISSING');
    for(const path of this.paths.keys())requireFixed(this.seenMain.has(path),'COLD_POSTGRES_MAIN_FORK_MISSING');
    for(const [group,parts]of this.forks){
      const ordered=[...parts.keys()].sort((a,b)=>a<b?-1:a>b?1:0);
      for(let index=0;index<ordered.length;index++){
        requireFixed(ordered[index]===BigInt(index),'COLD_POSTGRES_FORK_SEGMENT_GAP');
        if(index<ordered.length-1)requireFixed(parts.get(ordered[index])===this.segment,'COLD_POSTGRES_NONFINAL_SHORT_SEGMENT');
      }
    }
    return {files:this.observedFiles.size,directories:this.seenDirectories.size,relations:this.seenMain.size};
  }
}

function originalRedisManifest(bytes){
  requireFixed(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=1048576);
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  requireFixed(Buffer.from(text).equals(bytes)&&text.endsWith('\n'));
  const rows=[],names=new Set();let base=0,lastIncrement=0n;
  for(const line of text.slice(0,-1).split('\n')){
    requireFixed(Buffer.byteLength(line)<=1024);
    const match=/^file (appendonly\.aof\.([1-9][0-9]*)\.(?:base\.(?:rdb|aof)|incr\.aof)) seq ([1-9][0-9]*) type ([bih])$/.exec(line);
    requireFixed(match&&match[2]===match[3]&&BigInt(match[3])<=9223372036854775807n&&!names.has(match[1]));
    const type=match[4],sequence=BigInt(match[3]);names.add(match[1]);
    if(type==='b'){requireFixed(++base===1&&match[1].includes('.base.'));}
    if(type==='i'){requireFixed(match[1].endsWith('.incr.aof')&&sequence>lastIncrement);lastIncrement=sequence;}
    rows.push({name:match[1],sequence:match[3],type});
  }
  return {sha256:digest(bytes),bytes:bytes.length,entries:rows};
}
async function collectOriginalRedisStorage(redis,tool,expectedDirectory){
  requireFixed(tool.redis.version==='7.2.7','COLD_REDIS_STORAGE_BUILD_UNQUALIFIED');
  requireFixed(typeof expectedDirectory==='string'&&expectedDirectory.startsWith('/')&&!expectedDirectory.includes('\0'));
  const names=['dir','dbfilename','appendfilename','appenddirname','appendonly','save','auto-aof-rewrite-percentage',
    'appendfsync','aof-load-truncated','maxmemory','maxmemory-policy'];
  const response=await redis.command(['CONFIG','GET',...names]);
  requireFixed(response&&response.kind==='array'&&Array.isArray(response.values));
  const reply=response.values;requireFixed(reply.length===names.length*2);
  const values=new Map();
  for(let index=0;index<reply.length;index+=2){const key=redisAscii(reply[index]);requireFixed(names.includes(key)&&!values.has(key));
    values.set(key,redisAscii(reply[index+1]));}
  const expected={dir:expectedDirectory,dbfilename:'dump.rdb',appendfilename:'appendonly.aof',appenddirname:'appendonlydir',
    appendonly:tool.redis.persistence.mode==='rdb'?'no':'yes',save:'','auto-aof-rewrite-percentage':'0',appendfsync:'no',
    'aof-load-truncated':'no',maxmemory:'0','maxmemory-policy':'noeviction'};
  for(const key of names)requireFixed(values.get(key)===expected[key],'COLD_REDIS_STORAGE_RUNTIME_DIFFERS');
  return {version:1,profile:'gaia-original-redis727-storage-facts-v1',mode:tool.redis.persistence.mode,
    directory:expectedDirectory,configuration:[...values].sort((a,b)=>Buffer.compare(Buffer.from(a[0]),Buffer.from(b[0])))};
}
class OriginalRedisFilePartition {
  constructor(facts,tool,manifestBytes){
    requireFixed(facts&&facts.profile==='gaia-original-redis727-storage-facts-v1'&&tool.redis.version==='7.2.7'
      &&facts.mode===tool.redis.persistence.mode&&['rdb','aof-rdb'].includes(facts.mode));
    this.facts=facts;this.tool=tool;this.finished=false;this.seen=new Set();this.seenDirectories=new Set();
    if(facts.mode==='rdb'){requireFixed(manifestBytes===null);this.manifest=null;}
    else this.manifest=originalRedisManifest(manifestBytes);
    this.members=new Map(this.manifest?this.manifest.entries.map(row=>[row.name,row]):[]);
  }
  role(path,record){
    requireFixed(!this.finished&&record.uid===String(this.tool.redis.uid)&&record.gid===String(this.tool.redis.gid));
    const mode=BigInt(record.mode),size=BigInt(record.bytes);requireFixed((mode&0o022n)===0n&&(mode&0o7000n)===0n);
    if(record.kind==='directory'){
      requireFixed((mode&0o170000n)===0o040000n&&(path===''||(path==='appendonlydir'&&this.manifest!==null))&&!this.seenDirectories.has(path));
      this.seenDirectories.add(path);return {kind:'immutable-directory',owner:'redis',identity:path};
    }
    requireFixed(record.kind==='file'&&(mode&0o170000n)===0o100000n&&record.links==='1'&&!this.seen.has(path));this.seen.add(path);
    if(path==='dump.rdb'){
      requireFixed(size>=9n);return {kind:this.manifest===null?'engine-file':'immutable-file',owner:'redis',identity:path,engineKind:'rdb'};
    }
    requireFixed(this.manifest!==null,'COLD_UNCLASSIFIED_REDIS_STORAGE');
    if(path==='appendonlydir/appendonly.aof.manifest'){
      requireFixed(size===BigInt(this.manifest.bytes)&&record.contentSha256===this.manifest.sha256);
      return {kind:'engine-file',owner:'redis',identity:path,engineKind:'aof-manifest'};
    }
    requireFixed(path.startsWith('appendonlydir/')&&this.members.has(path.slice('appendonlydir/'.length)),'COLD_UNDECLARED_REDIS_PERSISTENCE_MEMBER');
    return {kind:'engine-file',owner:'redis',identity:path,engineKind:'aof-'+this.members.get(path.slice('appendonlydir/'.length)).type};
  }
  finish(){
    requireFixed(!this.finished);this.finished=true;
    if(this.manifest===null)requireFixed(this.seen.has('dump.rdb'));
    else{
      requireFixed(this.seen.has('appendonlydir/appendonly.aof.manifest'));
      for(const name of this.members.keys())requireFixed(this.seen.has('appendonlydir/'+name),'COLD_REDIS_MANIFEST_MEMBER_MISSING');
    }
    return {files:this.seen.size,manifestSha256:this.manifest===null?null:this.manifest.sha256};
  }
}

`;

export const COLD_ORIGINAL_FILESYSTEM_PARTITION_SOURCE = String.raw`
// Complete fixed I/T/engine coverage. This is a semantic DATA reducer: the outer
// collector must still join the original native loan, copy lineage and exact
// source-derived directory policy before using any recipient comparison.
class OriginalFilesystemPartition {
  constructor(root,record,layout,tool,pgStorage,pgConfiguration,redisFacts,redisManifest,sourceDirectoryPolicy,currentNative){
    requireFixed(layout.version===3&&layout.roots.some(value=>value.ordinal===root.ordinal&&value.filesystemUuid===root.filesystemUuid));
    this.root=root;this.layout=layout;this.currentNative=currentNative;this.complete=new OriginalFilesystemTreeRoot(root,record);
    this.directoryMetadata=new Map();this.mutableParents=new Set();this.normalizedParents=null;
    this.metadataBytes=0;this.nodes=0;this.bytes=0;this.transformed=0;this.engineFiles=0;this.preparationFiles=0;this.finished=false;
    this.filesHash=crypto.createHash('sha256').update('GAIA-COLD-IMMUTABLE-NONDIRECTORIES-1\0');
    this.rolesHash=crypto.createHash('sha256').update('GAIA-COLD-EXPLICIT-FILESYSTEM-ROLES-1\0');
    this.engines=[];
    for(const [owner,binding]of [['postgres',layout.postgres],['redis',layout.redis]]){
      requireFixed(typeof binding.relativeDataDirectory==='string'&&binding.relativeDataDirectory.length>0
        &&binding.relativeDataDirectory.split('/').every(part=>part&&part!=='.'&&part!=='..'));
      if(binding.rootOrdinal===root.ordinal)this.engines.push({owner,prefix:binding.relativeDataDirectory,
        partition:owner==='postgres'?new OriginalPostgresFilePartition(pgStorage,tool,pgConfiguration)
          :new OriginalRedisFilePartition(redisFacts,tool,redisManifest),seen:false});
    }
    if(this.engines.length===2){const [left,right]=this.engines.map(value=>value.prefix);
      requireFixed(left!==right&&!left.startsWith(right+'/')&&!right.startsWith(left+'/'),'COLD_ENGINE_ROOTS_OVERLAP');}
    if(sourceDirectoryPolicy!==null){
      requireFixed(Array.isArray(sourceDirectoryPolicy));this.normalizedParents=new Set();
      let previous=null;
      for(const path of sourceDirectoryPolicy){
        requireFixed(typeof path==='string'&&(path===''||path.split('/').every(part=>part&&part!=='.'&&part!=='..')));
        requireFixed(previous===null||Buffer.compare(Buffer.from(previous),Buffer.from(path))<0);previous=path;
        this.normalizedParents.add(path);this.charge(Buffer.byteLength(path)+64);
      }
    }
    this.directory('',record);
  }
  charge(bytes){this.metadataBytes+=bytes;requireFixed(this.metadataBytes<=2*1024*1024,'COLD_PARTITION_DIRECTORY_METADATA_BOUND');}
  directory(path,record){
    const metadata=this.complete.metadata(record,path,'directory');
    requireFixed(!this.directoryMetadata.has(path));this.charge(Buffer.byteLength(JSON.stringify(metadata))+64);
    this.directoryMetadata.set(path,metadata);this.nodes++;
  }
  role(path,record){
    const engine=this.engines.find(value=>path===value.prefix||path.startsWith(value.prefix+'/'));
    if(engine){
      if(path===engine.prefix){requireFixed(record.kind==='directory');engine.seen=true;}
      return engine.partition.role(path===engine.prefix?'':path.slice(engine.prefix.length+1),record);
    }
    const protectedRole=currentSourceFileRole(this.layout,this.currentNative,record);
    if(protectedRole?.mutable){requireFixed(record.kind==='file');return {kind:'transformed-file',owner:protectedRole.role,identity:path};}
    return {kind:record.kind==='directory'?'immutable-directory':'immutable-file',owner:'ordinary',identity:path};
  }
  add(record){
    requireFixed(!this.finished);this.complete.add(record);
    const path=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.from(record.pathBase64,'base64'));
    const role=this.role(path,record);
    this.rolesHash.update(framed(Buffer.from(JSON.stringify(canonical({pathBase64:record.pathBase64,...role})))));
    if(record.kind==='directory'){this.directory(path,record);return;}
    if(['engine-file','preparation-file','transformed-file'].includes(role.kind)){
      const parent=path.split('/').slice(0,-1).join('/');requireFixed(this.directoryMetadata.has(parent));
      if(this.normalizedParents!==null)requireFixed(this.normalizedParents.has(parent),'COLD_NEW_MUTABLE_DIRECTORY_NOT_IN_ORIGINAL_POLICY');
      if(!this.mutableParents.has(parent)){this.charge(Buffer.byteLength(parent)+64);this.mutableParents.add(parent);}
    }
    if(role.kind==='engine-file'){this.engineFiles++;return;}
    if(role.kind==='preparation-file'){this.preparationFiles++;return;}
    const metadata=this.complete.metadata(record,path,record.kind);
    if(role.kind==='transformed-file'){
      // Only the complete independently verified replacement may alter these
      // fields. UID/GID/mode/ACL/xattrs/link groups and membership remain in I.
      metadata.bytes='0';metadata.mtimeNanoseconds='0';metadata.contentSha256='0'.repeat(64);this.transformed++;
    }
    if(record.kind==='file'&&role.kind!=='transformed-file'){
      const bytes=BigInt(record.bytes);requireFixed(bytes<=BigInt(Number.MAX_SAFE_INTEGER-this.bytes));this.bytes+=Number(bytes);
    }
    this.nodes++;requireFixed(Number.isSafeInteger(this.nodes));
    this.filesHash.update(framed(Buffer.from(JSON.stringify(canonical(metadata)))));
  }
  finish(){
    requireFixed(!this.finished);this.finished=true;const originalTree=this.complete.finish();
    const engines=this.engines.map(value=>{requireFixed(value.seen,'COLD_ENGINE_DIRECTORY_MISSING');return {owner:value.owner,...value.partition.finish()};});
    const parents=this.normalizedParents===null?this.mutableParents:this.normalizedParents;
    for(const path of parents)requireFixed(this.directoryMetadata.has(path),'COLD_ORIGINAL_MUTABLE_PARENT_MISSING');
    const directoriesHash=crypto.createHash('sha256').update('GAIA-COLD-IMMUTABLE-DIRECTORIES-1\0');
    for(const [path,original]of this.directoryMetadata){
      const metadata={...original};
      if(parents.has(path)){metadata.bytes='0';metadata.mtimeNanoseconds='0';}
      // ctime/atime/dev/ino are already excluded only from the portable semantic
      // representation; the separate raw native full scan retains those fields.
      directoriesHash.update(framed(Buffer.from(JSON.stringify(canonical(metadata)))));
    }
    const directoryPolicy=[...parents].sort((a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b)));
    const filesSha256=this.filesHash.digest('hex'),directoriesSha256=directoriesHash.digest('hex');
    const semanticSha256=digest(Buffer.from(JSON.stringify(canonical({domain:'GAIA-COLD-IMMUTABLE-FILESYSTEM-PARTITION-1',
      filesystemUuid:this.root.filesystemUuid,directoryPolicy,filesSha256,directoriesSha256,nodes:this.nodes,bytes:this.bytes}))));
    return {originalTree,immutableTree:{identity:this.root.filesystemUuid,nodes:this.nodes,bytes:this.bytes,semanticSha256},
      directoryPolicy,rolesSha256:this.rolesHash.digest('hex'),transformed:this.transformed,engineFiles:this.engineFiles,
      preparationFiles:this.preparationFiles,engines};
  }
}
`;

export const COLD_ORIGINAL_ENGINE_FACTS_CODEC_SOURCE = String.raw`
function engineFactDecimal(value, maximum = 18446744073709551615n) {
  requireFixed(typeof value==='string'&&/^(0|[1-9][0-9]*)$/.test(value)&&BigInt(value)<=maximum);return value;
}
function engineFactRows(value, keys, limit = 65536) {
  requireFixed(Array.isArray(value)&&value.length<=limit);return value.map(row=>shape(row,keys));
}
function engineFactScalars(value, spec) {
  const result=shape(value,Object.keys(spec));
  for(const [name,kind]of Object.entries(spec)){
    const cell=result[name];
    if(kind==='decimal')engineFactDecimal(cell);
    else if(kind==='number')natural(cell,2147483647);
    else if(kind==='boolean')requireFixed(typeof cell==='boolean');
    else if(kind==='timestamp')requireFixed(typeof cell==='string'&&/^[0-9a-f]{16}$/.test(cell));
    else if(kind==='lsn')requireFixed(typeof cell==='string'&&/^[0-9A-F]+\/[0-9A-F]+$/.test(cell));
    else if(kind==='xid')requireFixed(typeof cell==='string'&&/^(0|[1-9][0-9]*):(0|[1-9][0-9]*)$/.test(cell));
    else text(cell,4096);
  }
  return result;
}
function parseOriginalSourceEngineFacts(input, historyReference = undefined) {
  requireFixed(Buffer.byteLength(JSON.stringify(input))<=2097152);
  const value=shape(input,['version','profile','postgres','redis']);
  requireFixed(value.version===1&&value.profile==='gaia-recovered-source-engine-facts-v1');
  const pg=shape(value.postgres,['storage','originalCommitHistory','typeOids']),storage=shape(pg.storage,
    ['version','profile','systemIdentifier','databaseOid','control','databases','tablespaces','relations','commitRange']);
  requireFixed(storage.version===1&&storage.profile==='gaia-original-postgres18-storage-facts-v1');
  engineFactDecimal(storage.systemIdentifier);engineFactDecimal(storage.databaseOid,4294967295n);requireFixed(storage.systemIdentifier!=='0'&&storage.databaseOid!=='0');
  requireFixed(Array.isArray(pg.typeOids)&&pg.typeOids.length>0&&pg.typeOids.length<=65536);let previousType=null;const typeIds=new Set();
  for(const row of pg.typeOids){shape(row,['identity','oid']);text(row.identity,128);engineFactDecimal(row.oid,4294967295n);requireFixed(row.oid!=='0'&&!typeIds.has(row.oid)
    &&(previousType===null||Buffer.compare(Buffer.from(previousType),Buffer.from(row.identity))<0));previousType=row.identity;typeIds.add(row.oid);}
  const control=shape(storage.control,['system','init','checkpoint','recovery','inRecovery','snapshotXmin','snapshotXmax']);
  const system=engineFactScalars(control.system,{controlVersion:'number',catalogVersion:'number',systemIdentifier:'decimal',controlLastModified:'timestamp'});
  requireFixed(system.controlVersion===1800&&system.catalogVersion>0&&system.systemIdentifier===storage.systemIdentifier);
  const init=engineFactScalars(control.init,{max_data_alignment:'number',database_block_size:'number',blocks_per_segment:'number',wal_block_size:'number',bytes_per_wal_segment:'number',
    max_identifier_length:'number',max_index_columns:'number',max_toast_chunk_size:'number',large_object_chunk_size:'number',float8_pass_by_value:'boolean',data_page_checksum_version:'number',default_char_signedness:'boolean'});
  requireFixed(init.max_data_alignment===8&&init.float8_pass_by_value===true&&init.max_identifier_length===63
    &&init.database_block_size>0&&init.blocks_per_segment>0&&init.wal_block_size>0&&init.bytes_per_wal_segment>0
    &&init.bytes_per_wal_segment%init.wal_block_size===0&&init.data_page_checksum_version<=1);
  const checkpoint=engineFactScalars(control.checkpoint,{checkpoint_lsn:'lsn',redo_lsn:'lsn',redo_wal_file:'text',timeline_id:'decimal',prev_timeline_id:'decimal',full_page_writes:'boolean',next_xid:'xid',next_oid:'decimal',
    next_multixact_id:'decimal',next_multi_offset:'decimal',oldest_xid:'decimal',oldest_xid_dbid:'decimal',oldest_active_xid:'decimal',oldest_multi_xid:'decimal',oldest_multi_dbid:'decimal',
    oldest_commit_ts_xid:'decimal',newest_commit_ts_xid:'decimal',checkpoint_time:'timestamp'});
  requireFixed(/^[0-9A-F]{24}$/.test(checkpoint.redo_wal_file)&&checkpoint.timeline_id!=='0'&&checkpoint.full_page_writes===true);
  const recovery=engineFactScalars(control.recovery,{min_recovery_end_lsn:'lsn',min_recovery_end_timeline:'decimal',backup_start_lsn:'lsn',backup_end_lsn:'lsn',end_of_backup_record_required:'boolean'});
  requireFixed(control.inRecovery===false&&recovery.end_of_backup_record_required===false);
  engineFactDecimal(control.snapshotXmin,9223372036854775807n);engineFactDecimal(control.snapshotXmax,9223372036854775807n);
  requireFixed(BigInt(control.snapshotXmin)>0n&&BigInt(control.snapshotXmin)<=BigInt(control.snapshotXmax));
  let previous=0n;const databases=engineFactRows(storage.databases,['oid','name','tablespace','allowConnections','template','frozenXid','minimumMultixact']);
  requireFixed(databases.length>0);
  for(const row of databases){engineFactDecimal(row.oid,4294967295n);requireFixed(BigInt(row.oid)>previous);previous=BigInt(row.oid);text(row.name,63);
    engineFactDecimal(row.tablespace,4294967295n);engineFactDecimal(row.frozenXid,4294967295n);engineFactDecimal(row.minimumMultixact,4294967295n);
    requireFixed(typeof row.allowConnections==='boolean'&&typeof row.template==='boolean');}
  requireFixed(databases.some(row=>row.oid===storage.databaseOid&&row.allowConnections));
  const tablespaces=engineFactRows(storage.tablespaces,['oid','name','location'],2);
  requireFixed(tablespaces.length===2&&tablespaces[0].oid==='1663'&&tablespaces[0].name==='pg_default'&&tablespaces[0].location===''
    &&tablespaces[1].oid==='1664'&&tablespaces[1].name==='pg_global'&&tablespaces[1].location==='');
  previous=0n;const paths=new Set(),relations=engineFactRows(storage.relations,['oid','schema','name','kind','persistence','shared','catalogFilenode','actualFilenode','path',
    'tablespace','accessMethod','accessMethodName','accessMethodType','toastRelation','rowType','rewrite','hasTriggers']);
  for(const row of relations){engineFactDecimal(row.oid,4294967295n);requireFixed(BigInt(row.oid)>previous);previous=BigInt(row.oid);text(row.schema,63);text(row.name,63);
    requireFixed(['r','i','S','t','v','m','c','f','p','I'].includes(row.kind)&&row.persistence==='p'&&typeof row.shared==='boolean'&&typeof row.hasTriggers==='boolean');
    for(const name of ['catalogFilenode','tablespace','accessMethod','toastRelation','rowType','rewrite'])engineFactDecimal(row[name],4294967295n);
    requireFixed(row.rewrite==='0'&&['0','1663','1664'].includes(row.tablespace));
    const methods={'2':['heap','t'],'403':['btree','i'],'405':['hash','i'],'783':['gist','i'],'2742':['gin','i'],'4000':['spgist','i'],'3580':['brin','i']};
    if(row.accessMethod==='0')requireFixed(row.accessMethodName===null&&row.accessMethodType===null);
    else{const method=methods[row.accessMethod];requireFixed(method&&row.accessMethodName===method[0]&&row.accessMethodType===method[1]);}
    if(['r','t','m'].includes(row.kind))requireFixed(row.accessMethod==='2');
    if(row.kind==='i')requireFixed(row.accessMethodType==='i');if(row.kind==='S')requireFixed(row.accessMethod==='0');
    if(['r','i','S','t','m'].includes(row.kind)){
      engineFactDecimal(row.actualFilenode,4294967295n);const path=row.shared?'global/'+row.actualFilenode:'base/'+storage.databaseOid+'/'+row.actualFilenode;
      requireFixed(row.path===path&&!paths.has(path)&&(row.catalogFilenode==='0'||row.catalogFilenode===row.actualFilenode));paths.add(path);
    }else requireFixed(row.actualFilenode===null&&row.path===null&&row.catalogFilenode==='0');
  }
  const range=originalCommitHistoryRange(control.snapshotXmax,checkpoint.oldest_commit_ts_xid,checkpoint.newest_commit_ts_xid);
  requireFixed(JSON.stringify(canonical(range))===JSON.stringify(canonical(storage.commitRange)));
  const history=shape(pg.originalCommitHistory,['version','profile','sourceLiveNextFullXid','oldestAvailableXid','newestAvailableXid','originalRangeStartFullXid','originalRangeEndFullXid','rows','bytes','semanticSha256']);
  requireFixed(history.version===1&&history.profile==='gaia-recovered-original-commit-history-v1');
  const historyRange=historyReference===undefined?range:originalCommitHistoryRange(historyReference.sourceLiveNextFullXid,historyReference.oldestAvailableXid,historyReference.newestAvailableXid);
  for(const [key,expected]of Object.entries(historyRange))requireFixed(history[key]===expected);
  natural(history.bytes,Number.MAX_SAFE_INTEGER);requireFixed(history.bytes>=35*historyRange.rows&&history.bytes<=47*historyRange.rows);sha(history.semanticSha256);
  const redis=shape(value.redis,['storage','manifest']),facts=shape(redis.storage,['version','profile','mode','directory','configuration']);
  requireFixed(facts.version===1&&facts.profile==='gaia-original-redis727-storage-facts-v1'&&['rdb','aof-rdb'].includes(facts.mode));
  text(facts.directory,4096);requireFixed(facts.directory.startsWith('/')&&!facts.directory.includes('\0'));
  requireFixed(Array.isArray(facts.configuration)&&facts.configuration.length===11);const names=['aof-load-truncated','appenddirname','appendfilename','appendfsync','appendonly','auto-aof-rewrite-percentage','dbfilename','dir','maxmemory','maxmemory-policy','save'];
  const expected=['no','appendonlydir','appendonly.aof','no',facts.mode==='rdb'?'no':'yes','0','dump.rdb',facts.directory,'0','noeviction',''];
  for(let i=0;i<names.length;i++)requireFixed(Array.isArray(facts.configuration[i])&&facts.configuration[i].length===2&&facts.configuration[i][0]===names[i]&&facts.configuration[i][1]===expected[i]);
  if(facts.mode==='rdb')requireFixed(redis.manifest===null);
  else{
    const manifest=shape(redis.manifest,['sha256','bytes','entries']);sha(manifest.sha256);natural(manifest.bytes,2097152);requireFixed(manifest.bytes>0);
    const entries=engineFactRows(manifest.entries,['name','sequence','type']);const names=new Set();let bases=0,last=0n;
    for(const row of entries){text(row.name,1024);engineFactDecimal(row.sequence,9223372036854775807n);
      requireFixed(['b','i','h'].includes(row.type)&&row.sequence!=='0'&&!names.has(row.name)&&new RegExp('^appendonly\\.aof\\.'+row.sequence+'\\.(base\\.(rdb|aof)|incr\\.aof)$').test(row.name));names.add(row.name);
      if(row.type==='b')requireFixed(++bases===1&&row.name.includes('.base.'));
      if(row.type==='i'){requireFixed(row.name.endsWith('.incr.aof')&&BigInt(row.sequence)>last);last=BigInt(row.sequence);}
    }
  }
  return JSON.parse(JSON.stringify(value));
}
`;

export const COLD_CURRENT_SOURCE_FILES_SOURCE = String.raw`
function originalScannedStat(info,record) {
  for(const [actual,field]of[['dev','device'],['ino','inode'],['mode','mode'],['nlink','links'],['uid','uid'],['gid','gid'],['size','bytes'],['mtimeNs','mtimeNanoseconds'],['ctimeNs','ctimeNanoseconds']])
    requireFixed(String(info[actual])===record[field],'COLD_ORIGINAL_SCANNED_FILE_CHANGED');
}
async function readOriginalScannedProtectedFile(root,record,ancestors,maximum) {
  const owner={opens:[],files:[],closes:[],failed:false,error:undefined,uncertain:false};lifetime.attempts.push(owner);
  const remember=error=>{if(!owner.failed){owner.failed=true;owner.error=error;}first(error);};
  const opened=async(path,flags,expected)=>{
    const attempt={path,entered:true,returned:false,promise:undefined};owner.opens.push(attempt);lifetime.attempts.push(attempt);
    try{attempt.promise=fs.open(path,flags);const file=await attempt.promise;attempt.file=file;attempt.returned=true;
      const held={file,closed:false,closeEntered:false,closing:undefined};owner.files.push(held);lifetime.files.push(held);
      const info=await file.stat({bigint:true});originalScannedStat(info,expected);return file;
    }catch(error){if(!attempt.returned)owner.uncertain=true;remember(error);throw error;}
  };
  let bytes;
  try{
    const parts=Buffer.from(record.pathBase64,'base64').toString('utf8').split('/');
    requireFixed(parts.length>0&&parts.length<=4096&&record.kind==='file'&&BigInt(record.bytes)<=BigInt(maximum));
    let parent=await opened(root.mountpoint,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW|constants.O_NONBLOCK,ancestors[0]);
    for(let index=0;index<parts.length-1;index++){
      const expected=ancestors[index+1];requireFixed(expected&&expected.pathBase64===Buffer.from(parts.slice(0,index+1).join('/')).toString('base64'));
      parent=await opened('/proc/self/fd/'+parent.fd+'/'+parts[index],constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW|constants.O_NONBLOCK,expected);
    }
    const file=await opened('/proc/self/fd/'+parent.fd+'/'+parts.at(-1),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK,record);
    const info=await file.stat({bigint:true});requireFixed(info.isFile()&&info.uid===0n&&(info.mode&0o022n)===0n&&info.nlink===1n);
    bytes=Buffer.alloc(Number(info.size));let offset=0;
    while(offset<bytes.length){const result=await file.read(bytes,offset,bytes.length-offset,offset);requireFixed(result.bytesRead>0);offset+=result.bytesRead;}
    requireFixed((await file.read(Buffer.alloc(1),0,1,offset)).bytesRead===0&&digest(bytes)===record.contentSha256);
    for(let index=0;index<owner.files.length;index++)originalScannedStat(await owner.files[index].file.stat({bigint:true}),index===owner.files.length-1?record:ancestors[index]);
  }catch(error){remember(error);}
  finally{
    for(const held of owner.files.toReversed()){
      requireFixed(!held.closed&&!held.closeEntered&&held.closing===undefined);held.closeEntered=true;try{held.closing=held.file.close();owner.closes.push(held.closing);lifetime.attempts.push(held.closing);
        await held.closing;held.closed=true;}catch(error){owner.uncertain=true;remember(error);}
    }
  }
  // Unknown acquisition/close never becomes cleanup ACK. Root keeps this exact owner and all
  // original outer engine/native loans; admission cannot reach COMPLETE/consumer-END.
  if(owner.uncertain){owner.mustRetain=true;for(;;)await new Promise(resolve=>setTimeout(resolve,1000));}
  if(owner.failed)throw owner.error;return bytes;
}

// Python walks sorted siblings depth first, not globally sorted full path bytes.
// Keep the actual ancestor stack: a closed subtree cannot be reopened or impersonated.
function originalScannedChild(stack, record) {
  requireFixed(Array.isArray(stack)&&stack.length>0);
  const bytes=Buffer.from(record.pathBase64,'base64');
  requireFixed(bytes.toString('base64')===record.pathBase64&&bytes.length>0&&!bytes.includes(0));
  const path=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  requireFixed(Buffer.from(path).equals(bytes));
  const parts=path.split('/');requireFixed(parts.every(part=>part&&part!=='.'&&part!=='..'));
  const parent=parts.slice(0,-1).join('/');
  while(stack.length>1&&stack.at(-1).path!==parent)stack.pop();
  const ancestor=stack.at(-1);requireFixed(ancestor.path===parent,'COLD_FILESYSTEM_SCAN_PARENT_MEMBERSHIP');
  const name=Buffer.from(parts.at(-1));
  requireFixed(ancestor.lastName===null||Buffer.compare(ancestor.lastName,name)<0,'COLD_FILESYSTEM_SCAN_SIBLING_ORDER');
  ancestor.lastName=name;
  return {path,parts};
}

// Complete portable ORIGINAL tree, distinct from the later I/T/engine partition.
// Device/inode/atime/ctime remain in fullScanRoots and original native custody.
// No pathname, file content, mode, link relationship, ACL or xattr is omitted here.
class OriginalFilesystemTreeRoot {
  constructor(root,record){
    requireFixed(root.ordinal===record.ordinal&&typeof root.filesystemUuid==='string'
      &&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(root.filesystemUuid));
    this.root=root;this.stack=[{path:'',record,lastName:null}];this.nodes=0;this.bytes=0;this.finished=false;
    this.hardlinks=new Map();this.metadataBytes=0;
    this.hash=crypto.createHash('sha256').update(Buffer.from('GAIA-COLD-PORTABLE-ORIGINAL-FILESYSTEM-1\0'));
    this.hash.update(framed(Buffer.from(root.filesystemUuid)));
    this.hash.update(framed(Buffer.from(JSON.stringify(canonical(this.metadata(record,'','directory'))))));
  }
  metadata(record,path,kind){
    for(const field of ['uid','gid','mode','links','bytes'])requireFixed(typeof record[field]==='string'&&/^(0|[1-9][0-9]*)$/.test(record[field]));
    requireFixed(typeof record.mtimeNanoseconds==='string'&&/^(0|-?[1-9][0-9]*)$/.test(record.mtimeNanoseconds));
    sha(record.aclSha256);sha(record.xattrsSha256);
    const tag=BigInt(record.mode)&0o170000n;
    const expected={directory:0o040000n,file:0o100000n,symlink:0o120000n,socket:0o140000n,fifo:0o010000n};
    requireFixed(expected[kind]===tag&&BigInt(record.links)>0n);
    const value={pathBase64:Buffer.from(path).toString('base64'),kind,uid:record.uid,gid:record.gid,
      mode:record.mode,links:record.links,bytes:record.bytes,mtimeNanoseconds:record.mtimeNanoseconds,
      aclSha256:record.aclSha256,xattrsSha256:record.xattrsSha256,contentSha256:null,linkTargetBase64:null,hardlinkIdentity:null};
    if(kind==='file'||kind==='symlink')value.contentSha256=sha(record.contentSha256);
    if(kind==='symlink'){
      requireFixed(typeof record.linkTargetBase64==='string');const link=Buffer.from(record.linkTargetBase64,'base64');
      requireFixed(link.toString('base64')===record.linkTargetBase64&&!link.includes(0));
      requireFixed(digest(framed(link))===record.contentSha256);value.linkTargetBase64=record.linkTargetBase64;
    }
    if(kind==='file'){
      requireFixed(typeof record.hardlinkIdentity==='string');const group=Buffer.from(record.hardlinkIdentity,'base64');
      requireFixed(group.length>0&&group.toString('base64')===record.hardlinkIdentity);value.hardlinkIdentity=record.hardlinkIdentity;
    }
    return value;
  }
  add(record){
    requireFixed(!this.finished&&record.type==='node'&&record.rootOrdinal===this.root.ordinal);
    const {path}=originalScannedChild(this.stack,record),value=this.metadata(record,path,record.kind);
    if(record.kind==='file'){
      // Same scan identity is checked locally, never exported as a cross-host equality key.
      requireFixed(typeof record.device==='string'&&/^(0|[1-9][0-9]*)$/.test(record.device)
        &&typeof record.inode==='string'&&/^[1-9][0-9]*$/.test(record.inode));
      const id=record.device+':'+record.inode,prior=this.hardlinks.get(record.hardlinkIdentity);
      const identity={id,links:record.links,bytes:record.bytes,mode:record.mode,uid:record.uid,gid:record.gid,
        mtimeNanoseconds:record.mtimeNanoseconds,aclSha256:record.aclSha256,xattrsSha256:record.xattrsSha256,contentSha256:record.contentSha256};
      if(prior){
        requireFixed(JSON.stringify(prior.identity)===JSON.stringify(identity));prior.observed++;
        requireFixed(BigInt(prior.observed)<=BigInt(prior.identity.links));
        if(BigInt(prior.observed)===BigInt(prior.identity.links)){
          this.hardlinks.delete(record.hardlinkIdentity);this.metadataBytes-=prior.charge;
        }
      }else{
        requireFixed(record.hardlinkIdentity===record.pathBase64);
        // Single-link files need no retained group. Completed groups cannot reopen because
        // their first path has already passed the strict preorder membership check.
        if(BigInt(record.links)>1n){
          const charge=Buffer.byteLength(JSON.stringify(identity))+record.hardlinkIdentity.length+64;
          requireFixed(this.metadataBytes+charge<=2*1024*1024,'COLD_PORTABLE_HARDLINK_METADATA_BOUND');
          this.metadataBytes+=charge;this.hardlinks.set(record.hardlinkIdentity,{identity,observed:1,charge});
        }
      }
      const size=BigInt(record.bytes);requireFixed(size<=BigInt(Number.MAX_SAFE_INTEGER-this.bytes));this.bytes+=Number(size);
    }
    requireFixed(Number.isSafeInteger(this.nodes+1));this.nodes++;
    this.hash.update(framed(Buffer.from(JSON.stringify(canonical(value)))));
    if(record.kind==='directory')this.stack.push({path,record,lastName:null});
  }
  finish(){
    requireFixed(!this.finished);this.finished=true;
    requireFixed(this.hardlinks.size===0&&this.metadataBytes===0,'COLD_PORTABLE_HARDLINK_MEMBERSHIP_INCOMPLETE');
    this.hash.update(uint64(this.nodes)).update(uint64(this.bytes));
    return {identity:this.root.filesystemUuid,nodes:this.nodes,bytes:this.bytes,semanticSha256:this.hash.digest('hex')};
  }
}


async function originalReadonlyManifest(accepted){
 const tool=accepted.tool;if(tool.redis.persistence.mode==='rdb')return null;
 const root=accepted.layout.roots.find(row=>row.ordinal===accepted.layout.redis.rootOrdinal);requireFixed(root&&(root.scope==='source-full'||accepted.preTransform===true&&['recipient-effective','quarantine-original'].includes(root.scope)));
 const relative=accepted.layout.redis.relativeDataDirectory+'/appendonlydir/appendonly.aof.manifest';
 const pieces=relative.split('/');requireFixed(pieces.every(part=>part&&part!=='.'&&part!=='..'));
 const hold=async(path,flags)=>{const pending=fs.open(path,flags);lifetime.attempts.push(pending);const file=await pending;
  const owner={file,closed:false,closing:undefined};lifetime.files.push(owner);return file;};
 let parent=await hold(root.mountpoint,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
 const rootStat=await parent.stat({bigint:true});requireFixed(rootStat.isDirectory()&&identity(rootStat)===identity(await fs.lstat(root.mountpoint,{bigint:true})));
 const ancestors=[];
 for(let i=0;i<pieces.length-1;i++){
  const path='/proc/self/fd/'+parent.fd+'/'+pieces[i],file=await hold(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
  const info=await file.stat({bigint:true});requireFixed(info.isDirectory()&&info.dev===rootStat.dev&&identity(info)===identity(await fs.lstat(path,{bigint:true})));
  ancestors.push({file,info,path});parent=file;
 }
 const path='/proc/self/fd/'+parent.fd+'/'+pieces[pieces.length-1],file=await hold(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 const info=await file.stat({bigint:true});requireFixed(info.isFile()&&info.dev===rootStat.dev&&info.nlink===1n&&info.uid===BigInt(tool.redis.uid)
  &&info.gid===BigInt(tool.redis.gid)&&info.size>0n&&info.size<=2097152n&&identity(info)===identity(await fs.lstat(path,{bigint:true})));
 const bytes=Buffer.alloc(Number(info.size));let offset=0;
 while(offset<bytes.length){const pending=file.read(bytes,offset,bytes.length-offset,offset);lifetime.attempts.push(pending);const read=await pending;requireFixed(read.bytesRead>0);offset+=read.bytesRead;}
 const eof=file.read(Buffer.alloc(1),0,1,offset);lifetime.attempts.push(eof);requireFixed((await eof).bytesRead===0
  &&identity(info)===identity(await file.stat({bigint:true}))&&identity(info)===identity(await fs.lstat(path,{bigint:true})));
 for(const held of ancestors)requireFixed(identity(held.info)===identity(await held.file.stat({bigint:true}))&&identity(held.info)===identity(await fs.lstat(held.path,{bigint:true})));
 originalRedisManifest(bytes);return bytes;
}
function originalNormalApplicationKeys(source){
 const record=source.original.backend.record,validated=record.validated,azure=validated?.objectStorage?.azure,recovery=azure?.recoveryOwned;
 requireFixed(azure&&typeof azure.accountKey==='string'&&recovery&&typeof recovery.tlsCertificate==='string'&&typeof recovery.tlsPrivateKey==='string');
 requireFixed(azure.connectionString===undefined||azure.connectionString===null||typeof azure.connectionString==='string'&&azure.connectionString.trim()==='');
 const encoded=azure.accountKey.trim(),material=Buffer.from(encoded,'base64');requireFixed(/^[A-Za-z0-9+/]{86}==$/.test(encoded)&&material.length===64&&material.toString('base64')===encoded);
 const originalRecordSha256=digest(Buffer.from(JSON.stringify(record)+'\n'));
 const key=crypto.createPrivateKey(recovery.tlsPrivateKey),publicKey=crypto.createPublicKey(key),certificate=new crypto.X509Certificate(recovery.tlsCertificate);
 const spki=publicKey.export({format:'der',type:'spki'});requireFixed(Buffer.from(certificate.publicKey.export({format:'der',type:'spki'})).equals(spki));
 const entry=(path,role,algorithm,publicKeySha256,secretMaterialSha256)=>({origin:'configuration',identity:'normal-config:'+originalRecordSha256+':'+recoveryColdNormalConfigurationCellIdentity(path),
  role,algorithm,publicKeySha256,secretMaterialSha256,keyringIdentitySha256:null});
 return {azureMaterialSha256:digest(material),entries:[entry(['objectStorage','azure','accountKey'],'azure-blob-account-key','azure-storage-raw64',null,digest(material)),
  entry(['objectStorage','azure','recoveryOwned','tlsPrivateKey'],'source-client-tls',key.asymmetricKeyType+'-pkcs8-der',digest(spki),digest(key.export({format:'der',type:'pkcs8'}))) ]};
}
function originalSortedKeyInventory(rows){
 const key=row=>Buffer.from(JSON.stringify(canonical([row.origin,row.identity,row.role,row.algorithm])));
 const result=rows.map(row=>({origin:row.origin,identity:row.identity,role:row.role,algorithm:row.algorithm,publicKeySha256:row.publicKeySha256,
  secretMaterialSha256:row.secretMaterialSha256,keyringIdentitySha256:row.keyringIdentitySha256})).sort((a,b)=>Buffer.compare(key(a),key(b)));
 for(let i=1;i<result.length;i++)requireFixed(Buffer.compare(key(result[i-1]),key(result[i]))<0,'COLD_DUPLICATE_SOURCE_KEY_IDENTITY');
 requireFixed(Buffer.byteLength(JSON.stringify(result))<=2097152);return {sourceKeyInventory:result,sourceKeyInventorySha256:digest(Buffer.from(JSON.stringify(['gaia-cold-source-key-inventory-v1',result])))};
}
async function closeOriginalCollectorFiles(){
 for(let i=lifetime.files.length-1;i>=0;i--){const owner=lifetime.files[i];if(owner.closed)continue;
  requireFixed(!owner.closing,'COLD_ORIGINAL_FILE_CLOSE_ALREADY_ENTERED');
  const pending=owner.file.close();owner.closing=pending;lifetime.attempts.push(pending);await pending;owner.closed=true;
 }
}
function holdOriginalCollector(error){first(error);if(!lifetime.keeper)lifetime.keeper=setInterval(()=>{},1000);}

`;
