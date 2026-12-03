// Fixed UTF-8 fragments for the enrolled recovery observer. Whitespace is part of its signed program.

// This literal is shipped as part of the pinned collector; it imports Node builtins only.
// No caller supplies SQL, executable paths, commands, loader flags or a PostgresSnapshot implementation.
export const COLD_COLLECTOR_ENGINE_SOURCE = String.raw`'use strict';
const fs = require('node:fs/promises');
const constants = require('node:fs').constants;
const net = require('node:net');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const retained = new Set();
const lifetime = { firstError: undefined, failed: false, attempts: [], files: [], sockets: [], children: [] };
retained.add(lifetime);
function requireFixed(value, message) { if (!value) throw new Error(message || 'COLD_COLLECTOR_REFUSED'); }
function first(error) { if (!lifetime.failed) { lifetime.failed = true; lifetime.firstError = error; } }
function digest(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function shape(value, keys) {
  requireFixed(value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)));
  return value;
}
function text(value, maximum) {
  requireFixed(typeof value === 'string' && value.length > 0 && !value.includes('\0')
    && Buffer.byteLength(value) <= maximum && Buffer.from(value).toString('utf8') === value); return value;
}
function sha(value) { requireFixed(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)); return value; }
function natural(value, maximum) { requireFixed(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maximum); return value; }
function canonical(value, depth = 0) {
  requireFixed(depth < 64);
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string') { requireFixed(!value.includes('\0') && Buffer.from(value).toString('utf8') === value); return value; }
  if (typeof value === 'number') { requireFixed(Number.isSafeInteger(value) && !Object.is(value, -0)); return value; }
  if (Array.isArray(value)) return value.map(item => canonical(item, depth + 1));
  requireFixed(value && Object.getPrototypeOf(value) === Object.prototype);
  const result = {};
  for (const key of Object.keys(value).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
    requireFixed(!key.includes('\0') && Buffer.from(key).toString('utf8') === key);
    const descriptor = Object.getOwnPropertyDescriptor(value, key); requireFixed(descriptor && Object.hasOwn(descriptor, 'value'));
    Object.defineProperty(result, key, { value: canonical(descriptor.value, depth + 1), enumerable: true });
  }
  return result;
}
function json(bytes) {
  const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes), value = JSON.parse(decoded);
  requireFixed(Buffer.from(JSON.stringify(canonical(value))).equals(bytes)); return value;
}
function identity(stat) {
  return [stat.dev, stat.ino, stat.mode, stat.nlink, stat.uid, stat.gid, stat.size, stat.mtimeNs, stat.ctimeNs, stat.birthtimeNs].map(String).join(':');
}
async function protectedFile(path, maximum, expectedSha) {
  const pieces = path.split('/'); requireFixed(pieces[0] === '' && pieces.every((value, index) => index === 0 || value && value !== '.' && value !== '..'));
  for (let index = 2; index < pieces.length; index++) {
    const parent = pieces.slice(0, index).join('/'), info = await fs.lstat(parent, { bigint: true });
    requireFixed(info.isDirectory() && !info.isSymbolicLink() && info.uid === 0n && (info.mode & 0o022n) === 0n);
  }
  const attempt = fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  lifetime.attempts.push(attempt);
  const file = await attempt; lifetime.files.push({ file, closed: false, closing: undefined });
  const before = await file.stat({ bigint: true });
  requireFixed(before.isFile() && before.nlink === 1n && before.uid === 0n && (before.mode & 0o022n) === 0n
    && before.size >= 0n && before.size <= BigInt(maximum));
  requireFixed(identity(before) === identity(await fs.lstat(path, { bigint: true })));
  const bytes = Buffer.alloc(Number(before.size)); let offset = 0;
  while (offset < bytes.length) { const result = await file.read(bytes, offset, bytes.length - offset, offset); requireFixed(result.bytesRead > 0); offset += result.bytesRead; }
  const extra = Buffer.alloc(1); requireFixed((await file.read(extra, 0, 1, offset)).bytesRead === 0);
  requireFixed(identity(before) === identity(await file.stat({ bigint: true })) && identity(before) === identity(await fs.lstat(path, { bigint: true })));
  if (expectedSha !== undefined) requireFixed(digest(bytes) === sha(expectedSha));
  return { file, bytes, original: before, path };
}
class Bytes {
  constructor(stream) { this.stream = stream; this.iterator = stream[Symbol.asyncIterator](); this.pending = Buffer.alloc(0); this.total = 0; }
  async read(length) {
    natural(length, 2147483647); const parts = []; let copied = 0;
    while (copied < length) {
      if (this.pending.length === 0) {
        const next = await this.iterator.next(); requireFixed(!next.done && Buffer.isBuffer(next.value) && next.value.length > 0, 'COLD_ORIGINAL_CHANNEL_EOF');
        this.pending = next.value;
      }
      const size = Math.min(length - copied, this.pending.length); parts.push(this.pending.subarray(0, size));
      this.pending = this.pending.subarray(size); copied += size; this.total += size;
      requireFixed(Number.isSafeInteger(this.total));
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts, length);
  }
}
function attachOriginalSocket(number) {
  requireFixed(typeof number === 'string' && /^[1-9][0-9]*$/.test(number)); const fd = Number(number); natural(fd, 2147483647); requireFixed(fd >= 3);
  const socket = new net.Socket({ fd, readable: true, writable: true, allowHalfOpen: true });
  const owner = { socket, error: undefined, failed: false, closeSeen: false, closed: new Promise(resolve => socket.once('close', resolve)) };
  socket.on('error', error => { if (!owner.failed) { owner.failed = true; owner.error = error; } first(error); });
  socket.once('close', () => { owner.closeSeen = true; }); lifetime.sockets.push(owner);
  return owner;
}
async function writeOriginal(owner, bytes) {
  if (owner.failed) throw owner.error;
  const pending = new Promise((resolve, reject) => owner.socket.write(bytes, error => error ? reject(error) : resolve()));
  lifetime.attempts.push(pending); await pending; if (owner.failed) throw owner.error;
}
function cstring(value) { text(value, 1048576); return Buffer.concat([Buffer.from(value), Buffer.from([0])]); }
function pgMessage(tag, bytes) { const length = Buffer.alloc(4); length.writeUInt32BE(bytes.length + 4); return Buffer.concat([Buffer.from(tag), length, bytes]); }
function quoteIdentifier(value) { text(value, 63); return '"' + value.replaceAll('"', '""') + '"'; }
function quoteLiteral(value) { text(value, 1048576); return "'" + value.replaceAll("'", "''") + "'"; }
class Postgres {
  constructor(owner) { this.owner = owner; this.bytes = new Bytes(owner.socket); this.ready = false; this.transaction = false; this.querying = false; this.broken = false; this.lastReady = 'I'; this.lastCommand = null; }
  async header() {
    const header = await this.bytes.read(5), length = header.readUInt32BE(1);
    requireFixed(length >= 4 && length <= 2147483647, 'COLD_PG_MESSAGE_FRAME_REFUSED');
    return { tag: String.fromCharCode(header[0]), bytes: length - 4 };
  }
  async packet(maximum = 32 * 1024 * 1024) {
    requireFixed(Number.isSafeInteger(maximum) && maximum >= 0 && maximum <= 32 * 1024 * 1024, 'COLD_PG_PACKET_BOUND_REFUSED');
    const header = await this.header();
    requireFixed(header.bytes <= maximum, 'COLD_PG_CONTROL_MESSAGE_BOUND');
    return { tag: header.tag, body: await this.bytes.read(header.bytes) };
  }
  commandTag(body) {
    requireFixed(body.length >= 2 && body.length <= 1025 && body[body.length - 1] === 0
      && body.subarray(0, body.length - 1).indexOf(0) === -1, 'COLD_PG_COMMAND_TAG_REFUSED');
    const value = new TextDecoder('utf8', { fatal: true }).decode(body.subarray(0, body.length - 1));
    requireFixed(Buffer.from(value).equals(body.subarray(0, body.length - 1)), 'COLD_PG_COMMAND_TAG_UTF8_REFUSED');
    return value;
  }
  fail(packet) {
    const error = new Error('COLD_ORIGINAL_POSTGRES_REFUSAL');
    // Preserve bounded original raw ErrorResponse separately, without printing SQL/messages/secrets.
    Object.defineProperty(error, 'originalProtocolError', { value: Buffer.from(packet.body) }); return error;
  }
  async start(profile) {
    requireFixed([16, 17, 18].includes(profile.major), 'COLD_PG_SUPPORTED_MAJOR_REQUIRED');
    const recoveryTimeouts = '-c statement_timeout=0 -c idle_in_transaction_session_timeout=0'
      + (profile.major >= 17 ? ' -c transaction_timeout=0' : '');
    const params = Buffer.concat([cstring('user'), cstring(profile.loginRole), cstring('database'), cstring(profile.database),
      cstring('client_encoding'), cstring('UTF8'), cstring('options'),
      cstring('-c session_preload_libraries= -c local_preload_libraries= -c search_path=pg_catalog -c row_security=off -c default_transaction_read_only=on -c standard_conforming_strings=on -c synchronous_commit=on -c jit=off ' + recoveryTimeouts), Buffer.from([0])]);
    const header = Buffer.alloc(8); header.writeUInt32BE(params.length + 8); header.writeUInt32BE(196608, 4);
    await writeOriginal(this.owner, Buffer.concat([header, params])); let authenticated = false;
    for (;;) {
      const packet = await this.packet();
      if (packet.tag === 'R') { requireFixed(packet.body.length === 4 && packet.body.readUInt32BE() === 0, 'COLD_PG_AUTHENTICATION_REFUSED'); authenticated = true; }
      else if (packet.tag === 'Z') { requireFixed(authenticated && packet.body.equals(Buffer.from('I'))); this.ready = true; break; }
      else if (packet.tag === 'E') throw this.fail(packet);
      else requireFixed(['S', 'K', 'N'].includes(packet.tag), 'COLD_PG_STARTUP_PACKET_REFUSED');
    }
    await this.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    requireFixed(this.lastReady === 'T' && this.lastCommand.commandTags.length === 1 && this.lastCommand.commandTags[0] === 'BEGIN'); this.transaction = true;
  }
  async query(sql) {
    requireFixed(this.ready && !this.querying && !this.broken, 'COLD_PG_QUERY_CONCURRENCY_REFUSED'); this.querying = true;
    let completed = false, failed = false, originalError, observedBytes = 0;
    const command = { kind: 'query', sql, writeStarted: true, writeAcknowledged: false, readyObserved: false,
      readyState: null, commandTags: [], refused: false, originalError: undefined };
    this.lastCommand = command; lifetime.attempts.push(command);
    try {
      await writeOriginal(this.owner, pgMessage('Q', cstring(sql))); command.writeAcknowledged = true; const rows = []; let fields;
      for (;;) {
        requireFixed(observedBytes + 5 <= 2 * 1024 * 1024, 'COLD_PG_METADATA_BUDGET_REFUSED');
        const packet = await this.packet(2 * 1024 * 1024 - observedBytes - 5), body = packet.body;
        observedBytes += body.length + 5;
        requireFixed(observedBytes <= 2 * 1024 * 1024, 'COLD_PG_METADATA_BUDGET_REFUSED');
        if (packet.tag === 'T') {
          requireFixed(body.length >= 2); fields = body.readUInt16BE();
        } else if (packet.tag === 'D') {
          requireFixed(fields !== undefined && body.length >= 2 && body.readUInt16BE() === fields); const values = []; let offset = 2;
          for (let index = 0; index < fields; index++) {
            requireFixed(offset + 4 <= body.length); const size = body.readInt32BE(offset); offset += 4;
            requireFixed(size >= -1 && (size === -1 || offset + size <= body.length));
            values.push(size === -1 ? null : Buffer.from(body.subarray(offset, offset + size))); if (size !== -1) offset += size;
          }
          requireFixed(offset === body.length); rows.push(values);
          requireFixed(observedBytes <= 2 * 1024 * 1024, 'COLD_PG_METADATA_BUDGET_REFUSED');
        } else if (packet.tag === 'E') { if (!failed) { failed = true; originalError = this.fail(packet); command.refused = true; command.originalError = originalError; } }
        else if (packet.tag === 'Z') { requireFixed(body.length === 1 && [84, 73, 69].includes(body[0])); completed = true; this.lastReady = String.fromCharCode(body[0]); command.readyObserved = true; command.readyState = this.lastReady; if (failed) throw originalError; requireFixed(this.lastReady !== 'E'); return rows; }
        else if (packet.tag === 'C') { requireFixed(command.commandTags.length < 256, 'COLD_PG_COMMAND_TAG_COUNT'); command.commandTags.push(this.commandTag(body)); }
        else requireFixed(['S', 'N'].includes(packet.tag), 'COLD_PG_QUERY_PACKET_REFUSED');
      }
    } catch (error) { if (failed) throw originalError; throw error; }
    finally { this.querying = false; if (!completed) this.broken = true; }
  }
  async json(sql) {
    const rows = await this.query(sql); requireFixed(rows.length === 1 && rows[0].length === 1 && rows[0][0] !== null);
    return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(rows[0][0]));
  }
  async *copy(sql) {
    requireFixed(this.ready && this.transaction && !this.querying && !this.broken, 'COLD_PG_COPY_CONCURRENCY_REFUSED'); this.querying = true;
    let started = false, ended = false, completed = false, failed = false, originalError;
    try {
      await writeOriginal(this.owner, pgMessage('Q', cstring(sql)));
      for (;;) {
        const header = await this.header();
        if (header.tag === 'd') {
          requireFixed(started && !ended); let remaining = header.bytes;
          while (remaining > 0) { const chunk = await this.bytes.read(Math.min(65536, remaining)); remaining -= chunk.length; yield chunk; }
          continue;
        }
        requireFixed(header.bytes <= 32 * 1024 * 1024, 'COLD_PG_CONTROL_MESSAGE_BOUND');
        const packet = { tag: header.tag, body: await this.bytes.read(header.bytes) };
        if (packet.tag === 'H') { requireFixed(!started && packet.body.length >= 3 && packet.body[0] === 1); started = true; }
        else if (packet.tag === 'c') { requireFixed(started && !ended && packet.body.length === 0); ended = true; }
        else if (packet.tag === 'E') { if (!failed) { failed = true; originalError = this.fail(packet); } }
        else if (packet.tag === 'Z') { requireFixed(packet.body.length === 1 && [84, 69].includes(packet.body[0])); completed = true; this.lastReady = String.fromCharCode(packet.body[0]); if (failed) throw originalError; requireFixed(ended && this.lastReady === 'T'); return; }
        else requireFixed(['C', 'S', 'N'].includes(packet.tag), 'COLD_PG_COPY_PACKET_REFUSED');
      }
    } catch (error) { if (failed) throw originalError; throw error; }
    finally { this.querying = false; if (!completed) this.broken = true; }
  }
  async settle() {
    requireFixed(!this.querying && this.transaction && !this.broken);
    const rollback = this.query('ROLLBACK'), command = this.lastCommand; lifetime.attempts.push(rollback);
    await rollback;
    requireFixed(this.lastCommand === command && command.writeAcknowledged && command.readyObserved && command.readyState === 'I'
      && command.refused === false && command.commandTags.length === 1 && command.commandTags[0] === 'ROLLBACK', 'COLD_ORIGINAL_ROLLBACK_ACK_REQUIRED');
    this.transaction = false;
    await writeOriginal(this.owner, pgMessage('X', Buffer.alloc(0))); this.owner.socket.end();
    requireFixed(this.bytes.pending.length === 0, 'COLD_PG_TRAILING_PROTOCOL_BYTES');
    const eof = await this.bytes.iterator.next(); requireFixed(eof.done, 'COLD_PG_TERMINAL_EOF_REQUIRED');
    await this.owner.closed;
    if (this.owner.failed) throw this.owner.error; requireFixed(this.owner.closeSeen);
  }
  settleOriginalCommitted(command) {
    requireFixed(this.ready && !this.querying && !this.transaction && !this.broken && !this.committedSettlementEntered,
      'COLD_COMMITTED_ORIGINAL_SETTLEMENT_STATE_REQUIRED');
    requireFixed(command === this.lastCommand && command.kind === 'query' && command.sql === 'COMMIT'
      && command.writeAcknowledged && command.readyObserved && command.readyState === 'I' && this.lastReady === 'I'
      && command.refused === false && command.commandTags.length === 1 && command.commandTags[0] === 'COMMIT',
      'COLD_COMMITTED_SAME_ORIGINAL_COMMAND_REQUIRED');
    // One original COMMIT completion owner. Unknown close never authorizes another Terminate/end.
    this.committedSettlementEntered = true;
    const accepted = { kind: 'original-committed-settlement', command, owner: this.owner, pending: undefined, eofObserved: false, closeObserved: false };
    this.committedSettlement = accepted; lifetime.attempts.push(accepted);
    const pending = (async () => {
    await writeOriginal(this.owner, pgMessage('X', Buffer.alloc(0))); this.owner.socket.end();
    requireFixed(this.bytes.pending.length === 0, 'COLD_PG_TRAILING_PROTOCOL_BYTES');
    const eof = await this.bytes.iterator.next(); requireFixed(eof.done, 'COLD_PG_TERMINAL_EOF_REQUIRED'); accepted.eofObserved = true;
    await this.owner.closed;
    if (this.owner.failed) throw this.owner.error; requireFixed(this.owner.closeSeen); accepted.closeObserved = true;
    })();
    accepted.pending = pending; lifetime.attempts.push(pending); return pending;
  }
}
`;

export const COLD_COLLECTOR_EVIDENCE_SOURCE = String.raw`
function decimal(value) { requireFixed(typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value)); return value; }
function pid(value) { natural(value, 2147483647); requireFixed(value > 0); return value; }
function relativePath(value) { text(value, 4096); requireFixed(!value.startsWith('/') && !value.includes('\\') && value.split('/').every(part => part && part !== '.' && part !== '..')); return value; }
async function originalWorkingDirectory(value, expected) {
  shape(value, ['path', 'dev', 'ino']); requireFixed(value.path === expected); decimal(value.dev); decimal(value.ino);
  const actual = await fs.stat(value.path, { bigint: true }); requireFixed(actual.isDirectory() && String(actual.dev) === value.dev && String(actual.ino) === value.ino);
}
const originalEngineSocketFds = new WeakMap();
function attachOriginalEngineSocket(number) {
  requireFixed(typeof number === 'string' && /^[1-9][0-9]*$/.test(number));
  const fd = Number(number); natural(fd, 2147483647); requireFixed(fd >= 3);
  const before = require('node:fs').fstatSync(fd, {bigint:true}); requireFixed(before.isSocket());
  const owner = attachOriginalSocket(number);
  const after = require('node:fs').fstatSync(fd, {bigint:true});
  requireFixed(after.isSocket() && before.dev === after.dev && before.ino === after.ino);
  originalEngineSocketFds.set(owner, Object.freeze({fd,dev:String(before.dev),ino:String(before.ino)}));
  return owner;
}
async function originalProcessSocket(value, expectedPath, uid, gid, originalOwner) {
  shape(value, ['pid', 'argvSha256', 'socket']); pid(value.pid); sha(value.argvSha256);
  const socket = shape(value.socket, ['path', 'endpointStat', 'connectionStat', 'peerPid', 'peerUid', 'peerGid']);
  const endpoint = shape(socket.endpointStat, ['dev','ino']), connection = shape(socket.connectionStat, ['dev','ino']);
  decimal(endpoint.dev); decimal(endpoint.ino); decimal(connection.dev); decimal(connection.ino);
  requireFixed(socket.path === expectedPath && socket.peerPid === value.pid && socket.peerUid === uid && socket.peerGid === gid);
  const binding = originalEngineSocketFds.get(originalOwner);
  requireFixed(binding && !originalOwner.failed && !originalOwner.closeSeen, 'COLD_ORIGINAL_ENGINE_SOCKET_OWNER_REQUIRED');
  const connected = require('node:fs').fstatSync(binding.fd, {bigint:true});
  requireFixed(connected.isSocket() && String(connected.dev) === binding.dev && String(connected.ino) === binding.ino
    && connection.dev === binding.dev && connection.ino === binding.ino, 'COLD_ORIGINAL_ENGINE_CONNECTION_CHANGED');
  const actual = await fs.lstat(expectedPath, { bigint: true });
  requireFixed(actual.isSocket() && actual.uid === BigInt(uid) && actual.gid === BigInt(gid)
    && String(actual.dev) === endpoint.dev && String(actual.ino) === endpoint.ino, 'COLD_ORIGINAL_ENGINE_ENDPOINT_CHANGED');
  const after = require('node:fs').fstatSync(binding.fd, {bigint:true});
  requireFixed(!originalOwner.failed && !originalOwner.closeSeen && after.isSocket()
    && String(after.dev) === binding.dev && String(after.ino) === binding.ino);
}
function originalEngineConfiguration(records, layout) {
  requireFixed(Array.isArray(records) && records.length > 0); let previous;
  for (const record of records) {
    shape(record, ['rootOrdinal','relativePath','present','bytes','sha256']);
    natural(record.rootOrdinal,15); relativePath(record.relativePath); natural(record.bytes, Number.MAX_SAFE_INTEGER);
    requireFixed(layout.roots.some(root => root.ordinal === record.rootOrdinal) && typeof record.present === 'boolean');
    if (record.present) sha(record.sha256); else requireFixed(record.bytes === 0 && record.sha256 === null);
    if (previous) requireFixed(record.rootOrdinal > previous.rootOrdinal || record.rootOrdinal === previous.rootOrdinal
      && Buffer.compare(Buffer.from(previous.relativePath),Buffer.from(record.relativePath)) < 0);
    previous = record;
  }
}
async function readOriginalEngineEvidence(begin, tool, layout, originalPostgres, originalRedis, sourceOriginal, inheritedEvidence = undefined, inheritedNormalResult = undefined) {
  const held = inheritedEvidence===undefined?await protectedFile('/run/gaia-recovery/original-engine-evidence.json', 1048576):inheritedEvidence;
  requireFixed((held.original.mode & 0o777n) === 0o400n);
  requireFixed(begin.purpose==='source-Q'&&inheritedEvidence===undefined&&inheritedNormalResult===undefined,'Only original source Q engine evidence');
  const decoded=json(held.bytes);
  const evidence = shape(decoded, ['version', 'nonce', 'purpose', 'sourceImagesSha256', 'sourceCutSha256', 'actualNativeBindingSha256', 'mounts', 'postgres', 'redis', 'normalConfiguration']);
  requireFixed(evidence.version===3 && evidence.nonce === begin.nonce && evidence.purpose === begin.purpose
    && evidence.sourceImagesSha256 === begin.sourceImagesSha256 && evidence.sourceCutSha256 === begin.sourceCutSha256
    && evidence.actualNativeBindingSha256 === begin.actualNativeBindingSha256);
  requireFixed(Array.isArray(evidence.mounts)); const seen = new Set();
  for (const mount of evidence.mounts) {
    shape(mount, ['rootOrdinal', 'scope', 'attachmentOrdinal', 'controllerNumber', 'controllerLocation', 'leg', 'filesystemUuid', 'device', 'rootDev', 'rootIno', 'readonly', 'originalFileId', 'initialSha256']);
    natural(mount.rootOrdinal, 15); natural(mount.attachmentOrdinal, 15); natural(mount.controllerNumber, 63); natural(mount.controllerLocation, 255);
    requireFixed(['source-full', 'quarantine-original'].includes(mount.scope)
      && ['observation-working', 'engine-working'].includes(mount.leg)
      && typeof mount.readonly === 'boolean' && /^[0-9]+:[0-9]+$/.test(mount.device));
    text(mount.filesystemUuid, 128); text(mount.originalFileId, 256); sha(mount.initialSha256); decimal(mount.rootDev); decimal(mount.rootIno);
    const id = mount.rootOrdinal + ':' + mount.leg; requireFixed(!seen.has(id)); seen.add(id);
  }
  for (const root of layout.roots) {
    const leg = 'observation-working';
    const selected = evidence.mounts.filter(mount => mount.rootOrdinal === root.ordinal && mount.leg === leg);
    requireFixed(selected.length === 1); const mount = selected[0];
    requireFixed(mount.scope === root.scope && mount.filesystemUuid === root.filesystemUuid && mount.attachmentOrdinal === root.nativeAttachmentOrdinal && mount.readonly === (leg === 'observation-working'));
    const actual = await fs.stat(root.mountpoint, { bigint: true });
    requireFixed(actual.isDirectory() && String(actual.dev) === mount.rootDev && String(actual.ino) === mount.rootIno);
  }
  const pg = shape(evidence.postgres, ['binarySha256', 'uid', 'gid', 'sourceConfiguration', 'workingDirectory', 'singleUser', 'postmaster']);
  requireFixed(pg.binarySha256 === tool.postgres.binarySha256 && pg.uid === tool.postgres.uid && pg.gid === tool.postgres.gid);
  originalEngineConfiguration(pg.sourceConfiguration, layout);
  await originalWorkingDirectory(pg.workingDirectory, '/run/gaia-recovery/work/postgres/data');
  const single = shape(pg.singleUser, ['pid', 'argvSha256', 'exitCode', 'stdoutSha256', 'stderrSha256', 'stdoutBytes', 'stderrBytes']);
  pid(single.pid); sha(single.argvSha256); requireFixed(single.exitCode === 0); sha(single.stdoutSha256); sha(single.stderrSha256);
  natural(single.stdoutBytes, Number.MAX_SAFE_INTEGER); natural(single.stderrBytes, Number.MAX_SAFE_INTEGER);
  await originalProcessSocket(pg.postmaster, '/run/gaia-recovery/work/postgres/socket/.s.PGSQL.5432', tool.postgres.uid, tool.postgres.gid, originalPostgres);
  const redis = shape(evidence.redis, ['binarySha256', 'uid', 'gid', 'persistenceProfileSha256', 'workingDirectory', 'process']);
  requireFixed(redis.binarySha256 === tool.redis.binarySha256 && redis.uid === tool.redis.uid && redis.gid === tool.redis.gid
    && redis.persistenceProfileSha256 === tool.redis.persistenceProfileSha256);
  await originalWorkingDirectory(redis.workingDirectory, '/run/gaia-recovery/work/redis/data');
  await originalProcessSocket(redis.process, '/run/gaia-recovery/work/redis/redis.sock', tool.redis.uid, tool.redis.gid, originalRedis);
  requireFixed(pg.singleUser.pid !== pg.postmaster.pid && pg.postmaster.pid !== redis.process.pid);
  const normalConfiguration = await readOriginalNormalConfigurationResult(begin, tool, evidence.normalConfiguration, sourceOriginal, inheritedNormalResult);
  return { held, evidence, normalConfiguration, sha256: digest(held.bytes) };
}
async function recheckOriginalEngineEvidence(accepted) {
  recheckOriginalNormalResultFD(accepted.normalConfiguration);
  const actual = accepted.held.fd===undefined?await accepted.held.file.stat({ bigint: true }):require('node:fs').fstatSync(accepted.held.fd,{bigint:true});
  requireFixed(identity(actual) === identity(accepted.held.original)
    && identity(await fs.lstat(accepted.held.path, { bigint: true })) === identity(accepted.held.original));
  const bytes = Buffer.alloc(Number(actual.size)); let offset = 0;
  while (offset < bytes.length) { const count=accepted.held.fd===undefined?(await accepted.held.file.read(bytes,offset,bytes.length-offset,offset)).bytesRead:require('node:fs').readSync(accepted.held.fd,bytes,offset,bytes.length-offset,offset);requireFixed(count>0);offset+=count; }
  const eof=accepted.held.fd===undefined?(await accepted.held.file.read(Buffer.alloc(1),0,1,offset)).bytesRead:require('node:fs').readSync(accepted.held.fd,Buffer.alloc(1),0,1,offset);
  requireFixed(digest(bytes)===accepted.sha256&&eof===0);
}
`;

export const COLD_COLLECTOR_STREAMING_ROOT_SOURCE = String.raw`
function uint64(value) {
  requireFixed(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
  const encoded = Buffer.alloc(8); encoded.writeBigUInt64BE(BigInt(value)); return encoded;
}
function framed(bytes) { return Buffer.concat([uint64(bytes.length), bytes]); }
function utf8Frame(value) { return framed(Buffer.from(value, 'utf8')); }
function cellMetadata(column, type, missing, bytes) {
  text(column, 63); text(type, 127); natural(bytes, 2147483647);
  requireFixed(typeof missing === 'boolean' && (!missing || bytes === 0));
  return Buffer.concat([utf8Frame(column), utf8Frame(type), Buffer.from([missing ? 0 : 1]), uint64(bytes)]);
}
class StreamingRelationRoot {
  constructor(projectionSha256, schemaSha256, relation) {
    sha(projectionSha256); sha(schemaSha256); text(relation, 127);
    this.relation = relation;
    this.hash = crypto.createHash('sha256').update(Buffer.from('GAIA-COLD-PG-IMMUTABLE-2\0'))
      .update(utf8Frame(projectionSha256)).update(utf8Frame(schemaSha256)).update(utf8Frame(relation));
    this.rows = 0; this.bytes = 0; this.active = null; this.finished = false;
  }
  record(bytes) {
    requireFixed(!this.finished && Number.isSafeInteger(this.bytes + bytes.length));
    this.hash.update(bytes); this.bytes += bytes.length;
  }
  beginRow(slot, keyBytes, immutableColumns) {
    requireFixed(!this.finished && this.active === null && typeof slot === 'boolean');
    natural(keyBytes, Number.MAX_SAFE_INTEGER); natural(immutableColumns, 32767);
    this.active = { keyRemaining: keyBytes, expectedColumns: immutableColumns, columns: 0, valueRemaining: 0, keyEnded: false };
    this.record(Buffer.from([slot ? 1 : 0])); this.record(uint64(keyBytes));
  }
  keyChunk(bytes) {
    const row = this.active; requireFixed(row && !row.keyEnded && Buffer.isBuffer(bytes) && bytes.length <= row.keyRemaining);
    this.record(bytes); row.keyRemaining -= bytes.length;
  }
  endKey() {
    const row = this.active; requireFixed(row && !row.keyEnded && row.keyRemaining === 0);
    row.keyEnded = true;
    this.record(Buffer.from('GAIA-COLD-PG-CELLS-1\0')); this.record(utf8Frame(this.relation)); this.record(uint64(row.expectedColumns));
  }
  column(column, type, missing, bytes) {
    const row = this.active;
    requireFixed(row && row.keyEnded && row.valueRemaining === 0 && row.columns < row.expectedColumns);
    this.record(cellMetadata(column, type, missing, bytes)); row.columns++; row.valueRemaining = bytes;
  }
  valueChunk(bytes) {
    const row = this.active; requireFixed(row && row.keyEnded && Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= row.valueRemaining);
    this.record(bytes); row.valueRemaining -= bytes.length;
  }
  endRow() {
    const row = this.active; requireFixed(row && row.keyEnded && row.keyRemaining === 0 && row.valueRemaining === 0
      && row.columns === row.expectedColumns && Number.isSafeInteger(this.rows + 1));
    this.rows++; this.active = null;
  }
  finish() {
    requireFixed(!this.finished && this.active === null); this.finished = true;
    this.hash.update(uint64(this.rows)).update(uint64(this.bytes));
    return { relation: this.relation, rows: this.rows, bytes: this.bytes, immutableSha256: this.hash.digest('hex') };
  }
}
class CopyBinaryReader {
  constructor(source) { this.reader = new Bytes(source); this.started = false; this.ended = false; this.fields = 0; this.remaining = 0; }
  async start() {
    requireFixed(!this.started); this.started = true;
    requireFixed((await this.reader.read(11)).equals(Buffer.from([80, 71, 67, 79, 80, 89, 10, 255, 13, 10, 0])));
    const header = await this.reader.read(8); requireFixed(header.readUInt32BE(0) === 0 && header.readUInt32BE(4) === 0, 'COLD_COPY_FLAGS_REFUSED');
  }
  async row(expectedFields) {
    requireFixed(this.started && !this.ended && this.fields === 0 && this.remaining === 0);
    const number = (await this.reader.read(2)).readInt16BE();
    if (number === -1) {
      this.ended = true; requireFixed(this.reader.pending.length === 0);
      const end = await this.reader.iterator.next(); requireFixed(end.done, 'COLD_COPY_TRAILING_BYTES'); return false;
    }
    requireFixed(number === expectedFields && number > 0); this.fields = number; return true;
  }
  async field() {
    requireFixed(!this.ended && this.fields > 0 && this.remaining === 0);
    const bytes = (await this.reader.read(4)).readInt32BE(); requireFixed(bytes >= -1);
    this.fields--; this.remaining = bytes === -1 ? 0 : bytes; return { missing: bytes === -1, bytes: this.remaining };
  }
  async consume(use) {
    while (this.remaining > 0) { const bytes = await this.reader.read(Math.min(65536, this.remaining)); this.remaining -= bytes.length; await use(bytes); }
  }
  async boundedField(maximum) {
    const field = await this.field(); requireFixed(field.bytes <= maximum); if (field.missing) return null;
    const parts = []; await this.consume(bytes => parts.push(bytes)); return Buffer.concat(parts, field.bytes);
  }
}
`;

export const COLD_COLLECTOR_CONTROL_AND_FRAMES_SOURCE = String.raw`
class OriginalCollectorInput {
  constructor(stream) { this.reader = new Bytes(stream); this.firstRead = false; this.endRead = false; }
  async record() {
    const chunks = []; let bytes = 0;
    for (;;) {
      if (this.reader.pending.length === 0) {
        const result = await this.reader.iterator.next();
        requireFixed(!result.done && Buffer.isBuffer(result.value) && result.value.length > 0, 'COLD_ORIGINAL_INPUT_EOF');
        this.reader.pending = result.value;
      }
      const at = this.reader.pending.indexOf(10), length = at === -1 ? this.reader.pending.length : at;
      const part = this.reader.pending.subarray(0, length); bytes += length;
      requireFixed(bytes <= 65536, 'COLD_ORIGINAL_INPUT_BOUND'); chunks.push(part);
      this.reader.pending = this.reader.pending.subarray(length + (at === -1 ? 0 : 1));
      if (at !== -1) return json(Buffer.concat(chunks, bytes));
    }
  }
  async begin() {
    requireFixed(!this.firstRead); this.firstRead = true; const begin = await this.record();
    shape(begin, ['version', 'type', 'nonce', 'purpose', 'toolProfileSha256', 'schemaProfileSha256', 'layoutProfileSha256',
      'sourceImagesSha256', 'sourceCutSha256', 'actualNativeBindingSha256', 'expectedStatePolicySha256', 'projectionContext', 'sourceDeploymentInput','sourceContract']);
    requireFixed(begin.version === 2 && begin.type === 'collector-begin' && /^[A-Za-z0-9_-]{43}$/.test(begin.nonce)
      && begin.purpose==='source-Q');
    for (const name of ['toolProfileSha256', 'schemaProfileSha256', 'layoutProfileSha256', 'sourceImagesSha256', 'sourceCutSha256', 'actualNativeBindingSha256']) sha(begin[name]);
    requireFixed(begin.expectedStatePolicySha256===null);
    const contract=shape(begin.sourceContract,['version','profile','sourceCutSha256','physicalManifestSha256','sourceIdentitySha256','source']);
    requireFixed(contract.version===1&&contract.profile==='gaia-current-physical-source-contract-v1'&&contract.sourceCutSha256===begin.sourceCutSha256);
    for(const name of ['sourceCutSha256','physicalManifestSha256','sourceIdentitySha256'])sha(contract[name]);
    requireFixed(digest(canonicalRecoveryColdWireJSON(contract.source))===contract.sourceIdentitySha256);
    const sourceInput=shape(begin.sourceDeploymentInput,['profile','sha256','bytes']);
    requireFixed(sourceInput.profile==='gaia-original-source-runtime-wrapper-v1');sha(sourceInput.sha256);
    natural(sourceInput.bytes,262144);requireFixed(sourceInput.bytes>0);
    const context = shape(begin.projectionContext, ['version', 'computerId', 'sourceMachineId', 'recipientMachineId', 'operationId']);
    requireFixed(context.version === 1);
    const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
    requireFixed(uuid(context.computerId) && uuid(context.sourceMachineId) && uuid(context.operationId)
      && (begin.purpose === 'source-Q' ? context.recipientMachineId === null : uuid(context.recipientMachineId)));
    return Object.freeze(begin);
  }
  async end(begin, streamSha256) {
    requireFixed(this.firstRead && !this.endRead); this.endRead = true;
    const end = await this.record(); shape(end, ['version', 'type', 'nonce', 'streamSha256']);
    requireFixed(end.version === 2 && end.type === 'consumer-end' && end.nonce === begin.nonce && end.streamSha256 === sha(streamSha256));
    requireFixed(this.reader.pending.length === 0, 'COLD_ORIGINAL_INPUT_TRAILING_RECORD');
    // Sender positively closes its SAME original input pipe after the acknowledged END write.
    // Do not return/destroy the iterator or manufacture EOF.
    const closed = await this.reader.iterator.next(); requireFixed(closed.done, 'COLD_ORIGINAL_INPUT_TRAILING_BYTES');
  }
}
function retainOriginalPipe(stream) {
  const state = { stream, failed: false, error: undefined };
  stream.on('error', error => { if (!state.failed) { state.failed = true; state.error = error; } first(error); });
  return state;
}
async function originalPipeWrite(owner, bytes) {
  if (owner.failed) throw owner.error;
  const pending = new Promise((resolve, reject) => owner.stream.write(bytes, error => error ? reject(error) : resolve()));
  lifetime.attempts.push(pending); await pending; if (owner.failed) throw owner.error;
}
class OriginalCollectorFrames {
  constructor(owner) { this.owner = owner; this.hash = crypto.createHash('sha256'); this.started = false; this.next = 0; this.wireBytes = 0; this.totalBytes = 0; this.ended = false; }
  async bytes(bytes, hash = true) {
    requireFixed(this.wireBytes + bytes.length <= 16 * 1024 * 1024, 'COLD_RAW_STREAM_BOUND');
    await originalPipeWrite(this.owner, bytes); this.wireBytes += bytes.length; if (hash) this.hash.update(bytes);
  }
  async frame(tag, payload, hash = true) {
    requireFixed(Buffer.isBuffer(payload) && payload.length + 1 <= 1048576);
    const prefix = Buffer.alloc(5); prefix.writeUInt32BE(payload.length + 1); prefix[4] = tag;
    await this.bytes(prefix, hash); await this.bytes(payload, hash);
  }
  async start() { requireFixed(!this.started); this.started = true; await this.bytes(Buffer.from('GCOBS002')); }
  async record(kind, identity, maximum, value) {
    requireFixed(this.started && !this.ended);
    const fixed = [ ['engine', 'actual-original-collector', 1048576], ['catalog', 'sourceProjection.catalog', 2 * 1024 * 1024],
      ['indices', 'sourceProjection.indices', 1048576], ['slots', 'sourceProjection.slots-and-complete-blob-rows-v1', 10 * 1024 * 1024],
      ['effects', 'sourceProjection.effects', 1048576] ];
    requireFixed(this.next < fixed.length); const expected = fixed[this.next];
    requireFixed(kind === expected[0] && identity === expected[1] && maximum === expected[2]);
    const ordinal = ++this.next, raw = Buffer.from(JSON.stringify(canonical(value)));
    requireFixed(raw.length <= maximum); const recordSha256 = digest(raw);
    await this.frame(1, Buffer.from(JSON.stringify(canonical({ version: 2, ordinal, kind, identity }))));
    for (let offset = 0; offset < raw.length; offset += 65536) {
      const index = Buffer.alloc(4); index.writeUInt32BE(ordinal);
      await this.frame(2, Buffer.concat([index, raw.subarray(offset, offset + 65536)]));
    }
    await this.frame(3, Buffer.from(JSON.stringify(canonical({ version: 2, ordinal, bytes: String(raw.length), sha256: recordSha256 }))));
    this.totalBytes += raw.length;
  }
  async finish() {
    requireFixed(this.started && !this.ended && this.next === 5); this.ended = true;
    const streamSha256 = this.hash.digest('hex');
    await this.frame(4, Buffer.from(JSON.stringify(canonical({ version: 2, records: 5, totalBytes: String(this.totalBytes), sha256: streamSha256 }))), false);
    return streamSha256;
  }
}
`;

export const COLD_COLLECTOR_PROFILE_SOURCE = String.raw`
const acceptedFixedCollectorProfiles = new WeakSet();
function fixedRuntime(value, engine, version, path) {
  shape(value, ['engine', 'version', 'architecture', 'binarySha256', 'path']);
  requireFixed(value.engine === engine && value.version === version && value.architecture === 'x64' && value.path === path); sha(value.binarySha256);
}
function fixedCurrentNativeDataProfile(value){
  shape(value,['version','profile','releaseId','manifestSha256','bootstrapManifestSha256','bootstrapVerifierSha256','entrySha256','entryBytes','signedArtifactQualificationSha256','sourceSigningKeys']);
  requireFixed(value.version===1&&value.profile==='gaia-current-signed-native-data-reader-v1');
  requireFixed(typeof value.releaseId==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.releaseId));
  for(const name of ['manifestSha256','bootstrapManifestSha256','bootstrapVerifierSha256','entrySha256','signedArtifactQualificationSha256'])sha(value[name]);
  natural(value.entryBytes,1048576);requireFixed(value.entryBytes>0);
  requireFixed(Array.isArray(value.sourceSigningKeys)&&value.sourceSigningKeys.length>0&&value.sourceSigningKeys.length<=8);
  const keys=new Set();for(const key of value.sourceSigningKeys){shape(key,['spkiDerBase64','sha256']);sha(key.sha256);text(key.spkiDerBase64,8192);
    const raw=Buffer.from(key.spkiDerBase64,'base64');requireFixed(raw.length>0&&raw.length<=4096&&raw.toString('base64')===key.spkiDerBase64&&digest(raw)===key.sha256&&!keys.has(key.sha256));
    requireFixed(crypto.createPublicKey({key:raw,format:'der',type:'spki'}).asymmetricKeyType==='ed25519');keys.add(key.sha256);}
  return value;
}
function fixedCollectorTool(value) {
  requireFixed(value && typeof value === 'object' && !Array.isArray(value) && value.version === 3);
  shape(value, ['version', 'collectorSha256', 'runtime', 'filesystemPython', 'postgres', 'redis',
    'schemaProfileSha256', 'layoutProfileSha256', 'applicationSchemaSha256', 'semanticProjectionSha256',
    'normalConfiguration','nativeData']);
  if(value.version === 3) {
    const normal=shape(value.normalConfiguration,['version','profile','root','catalog','backendConfigEntry','configPackageEntry','dotenvEntry']);
    requireFixed(normal.version===1 && normal.profile==='gaia-maintained-normal-config-v1' && normal.root==='/opt/gaia-recovery/normal-config'
      && normal.backendConfigEntry==='backend/config/config.js' && normal.configPackageEntry==='config/index.js' && normal.dotenvEntry==='dotenv/index.js');
    shape(normal.catalog,['path','sha256','bytes']);requireFixed(normal.catalog.path==='/opt/gaia-recovery/profiles/normal-config-modules.json');
    sha(normal.catalog.sha256);natural(normal.catalog.bytes,1048576);requireFixed(normal.catalog.bytes>0);
  }
  fixedCurrentNativeDataProfile(value.nativeData);
  requireFixed(value.version === 3 && value.semanticProjectionSha256 === sha(value.collectorSha256));
  for (const field of ['schemaProfileSha256', 'layoutProfileSha256', 'applicationSchemaSha256']) sha(value[field]);
  fixedRuntime(value.runtime, 'node', '24.22.1', '/opt/gaia/node/bin/node');
  fixedRuntime(value.filesystemPython, 'python', '3.12.10', '/opt/gaia-recovery/python/bin/python3');
  const pg = shape(value.postgres, ['major', 'version', 'binarySha256', 'architecture', 'blockBytes', 'walSegmentBytes',
    'extensions', 'database', 'loginRole', 'uid', 'gid']);
  requireFixed([16,17,18].includes(pg.major) && pg.architecture === 'x64'); text(pg.version, 256); sha(pg.binarySha256);
  requireFixed([1024,2048,4096,8192,16384,32768].includes(pg.blockBytes));
  natural(pg.walSegmentBytes, 1024 ** 3); requireFixed(pg.walSegmentBytes >= 1024 ** 2 && (pg.walSegmentBytes & (pg.walSegmentBytes - 1)) === 0);
  text(pg.database, 63); text(pg.loginRole, 63); natural(pg.uid, 2147483647); natural(pg.gid, 2147483647); requireFixed(pg.uid > 0 && pg.gid > 0);
  requireFixed(Array.isArray(pg.extensions)); const names = new Set();
  for (const extension of pg.extensions) {
    shape(extension, ['name', 'version', 'librarySha256']); text(extension.name, 63); text(extension.version, 128); sha(extension.librarySha256);
    requireFixed(!names.has(extension.name)); names.add(extension.name);
  }
  const redis = shape(value.redis, ['version', 'binarySha256', 'persistenceProfileSha256', 'uid', 'gid', 'databases', 'persistence']);
  text(redis.version, 256); sha(redis.binarySha256); sha(redis.persistenceProfileSha256);
  natural(redis.uid, 2147483647); natural(redis.gid, 2147483647); requireFixed(redis.uid > 0 && redis.gid > 0);
  requireFixed(Array.isArray(redis.databases) && redis.databases.length > 0 && redis.databases.length <= 65536);
  let previous = -1; for (const database of redis.databases) { natural(database, 65535); requireFixed(database > previous); previous = database; }
  shape(redis.persistence, ['mode', 'rdb', 'aofManifest']);
  requireFixed(['rdb', 'aof-rdb'].includes(redis.persistence.mode) && redis.persistence.rdb === 'dump.rdb'
    && (redis.persistence.mode === 'rdb' ? redis.persistence.aofManifest === null : redis.persistence.aofManifest === 'appendonly.aof.manifest'));
  return value;
}
function fixedProtectedSourceRoles(value, roots) {
  shape(value,['version','profile','retainedData','originalAgentConfiguration','signedDistribution',...(Object.hasOwn(value,'backendCarriers')?['backendCarriers']:[])]);
  requireFixed(value.version===1&&value.profile==='gaia-maintained-agent-retained-file-roles-v1');
  const data=shape(value.retainedData,['rootOrdinal','filesystemUuid','originalMountpoint']);natural(data.rootOrdinal,15);
  const root=roots.find(root=>root.ordinal===data.rootOrdinal);requireFixed(root&&root.participant==='execution'&&data.filesystemUuid===root.filesystemUuid);
  text(data.originalMountpoint,4096);requireFixed(data.originalMountpoint.startsWith('/')&&!data.originalMountpoint.includes('\\')
    &&data.originalMountpoint.split('/').slice(1).every(part=>part&&part!=='.'&&part!=='..'));
  const config=shape(value.originalAgentConfiguration,['rootOrdinal','relativePath','bytes','sha256']);natural(config.rootOrdinal,15);
  requireFixed(roots.some(root=>root.ordinal===config.rootOrdinal&&root.participant==='execution'));text(config.relativePath,4096);relativePath(config.relativePath);
  natural(config.bytes,1048576);requireFixed(config.bytes>0);sha(config.sha256);
  const distribution=shape(value.signedDistribution,['rootOrdinal','descriptorRelativePath','signatureRelativePath']);natural(distribution.rootOrdinal,15);
  requireFixed(roots.some(root=>root.ordinal===distribution.rootOrdinal&&root.participant==='execution'));
  relativePath(distribution.descriptorRelativePath);relativePath(distribution.signatureRelativePath);
  if(value.backendCarriers!==undefined){requireFixed(Array.isArray(value.backendCarriers)&&value.backendCarriers.length===2);
    let previous;const paths=new Set();for(const carrier of value.backendCarriers){shape(carrier,['role','rootOrdinal','relativePath','bytes','sha256','unit','entrypoint']);
      requireFixed(['backend-software','backend-unit'].includes(carrier.role)&&(previous===undefined||previous<carrier.role));previous=carrier.role;
      natural(carrier.rootOrdinal,15);requireFixed(roots.some(root=>root.ordinal===carrier.rootOrdinal&&root.participant==='azure-backend'));
      relativePath(carrier.relativePath);requireFixed(!paths.has(carrier.rootOrdinal+':'+carrier.relativePath));paths.add(carrier.rootOrdinal+':'+carrier.relativePath);
      natural(carrier.bytes,1048576);requireFixed(carrier.bytes>0);sha(carrier.sha256);
      text(carrier.unit,255);requireFixed(/^[A-Za-z0-9_.-]+\.service$/.test(carrier.unit));
      text(carrier.entrypoint,4096);requireFixed(carrier.entrypoint.startsWith('/')&&require('node:path').posix.resolve(carrier.entrypoint)===carrier.entrypoint);}}
  return value;
}
function fixedCollectorLayout(value) {
  requireFixed(value&&value.version===3&&value.profile==='gaia-current-composite-source-layout-v1');
  shape(value, ['version','profile','roots','postgres','redis','protectedSourceRoles']); requireFixed(Array.isArray(value.roots)
    && value.roots.length > 0 && value.roots.length <= 16);
  const paths = new Set(); let previous = -1;
  for (const root of value.roots) {
    shape(root, ['ordinal','participant','originalMountpoint','scope','filesystemUuid','mountpoint','nativeAttachmentOrdinal']);
    natural(root.ordinal, 15); requireFixed(root.ordinal > previous); previous = root.ordinal;
    requireFixed(['source-full','quarantine-original'].includes(root.scope)&&['azure-backend','execution'].includes(root.participant));
    requireFixed(typeof root.filesystemUuid === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(root.filesystemUuid));
    text(root.mountpoint, 4096); requireFixed(root.mountpoint.startsWith('/') && !root.mountpoint.includes('\\')
      && root.mountpoint.split('/').slice(1).every(part => part && part !== '.' && part !== '..'));
    text(root.originalMountpoint,4096);requireFixed(root.originalMountpoint==='/'||root.originalMountpoint.startsWith('/')&&!root.originalMountpoint.startsWith('//')&&!root.originalMountpoint.includes('\\')&&root.originalMountpoint.split('/').slice(1).every(part=>part&&part!=='.'&&part!=='..'));
    natural(root.nativeAttachmentOrdinal, 18); requireFixed(!paths.has(root.mountpoint));
    paths.add(root.mountpoint);
  }
  for (const engine of [value.postgres, value.redis]) {
    shape(engine, ['rootOrdinal', 'relativeDataDirectory']); requireFixed(value.roots.some(root => root.ordinal === engine.rootOrdinal&&root.participant==='azure-backend'));
    text(engine.relativeDataDirectory,1024);relativePath(engine.relativeDataDirectory);
  }
  requireFixed(new Set(value.roots.map(root=>root.participant)).size===2&&new Set(value.roots.map(root=>root.filesystemUuid)).size===value.roots.length,'COLD_SOURCE_FILESYSTEM_UUID_ALIAS');
  fixedProtectedSourceRoles(value.protectedSourceRoles,value.roots);
  requireFixed(value.postgres.rootOrdinal !== value.redis.rootOrdinal || value.postgres.relativeDataDirectory !== value.redis.relativeDataDirectory);
  return value;
}
async function readFixedCollectorProfiles(begin) {
  requireFixed(process.platform === 'linux' && process.arch === 'x64' && process.version === 'v24.22.1'
    && process.getuid() === 0 && process.geteuid() === 0 && process.execPath === '/opt/gaia/node/bin/node' && process.argv.length === 2
    && process.argv[1] === '/opt/gaia-recovery/collector/current.cjs');
  const toolFile = await protectedFile('/opt/gaia-recovery/profiles/tool.json', 1048576, begin.toolProfileSha256);
  const tool = fixedCollectorTool(json(toolFile.bytes));
  requireFixed(tool.schemaProfileSha256 === begin.schemaProfileSha256 && tool.layoutProfileSha256 === begin.layoutProfileSha256);
  const schemaFile = await protectedFile('/opt/gaia-recovery/profiles/schema.json', 2 * 1024 * 1024, begin.schemaProfileSha256);
  const layoutFile = await protectedFile('/opt/gaia-recovery/profiles/layout.json', 1048576, begin.layoutProfileSha256);
  const schema = json(schemaFile.bytes), layout = fixedCollectorLayout(json(layoutFile.bytes));
  requireFixed(layout.version===3,'COLD_COMPLETE_CURRENT_SOURCE_LAYOUT_REQUIRED');
  const program = await protectedFile('/opt/gaia-recovery/collector/current.cjs', 2 * 1024 * 1024, tool.collectorSha256);
  const node = await protectedFile(tool.runtime.path, 256 * 1024 * 1024, tool.runtime.binarySha256);
  const python = await protectedFile(tool.filesystemPython.path, 256 * 1024 * 1024, tool.filesystemPython.binarySha256);
  // The complete enrolled native image authenticates interpreter libraries/configuration as well as these actual held binaries.
  const accepted = { tool, schema, layout, originals: [toolFile, schemaFile, layoutFile, program, node, python] };
  acceptedFixedCollectorProfiles.add(accepted); return accepted;
}
async function recheckFixedCollectorProfiles(accepted) {
  for (const held of accepted.originals) requireFixed(identity(held.original) === identity(await held.file.stat({ bigint: true }))
    && identity(held.original) === identity(await fs.lstat(held.path, { bigint: true })));
}
`;

export const COLD_COLLECTOR_DIGEST_SORT_SOURCE = String.raw`
let originalSortDirectory, originalSortOrdinal = 0;
const originalSortFiles = [];
async function originalSortParent() {
  if (originalSortDirectory) return originalSortDirectory;
  const parentAttempt = fs.open('/run/gaia-recovery/work', constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  lifetime.attempts.push(parentAttempt); const parent = await parentAttempt;
  lifetime.files.push({ file: parent, closed: false, closing: undefined });
  const info = await parent.stat({ bigint: true }); requireFixed(info.isDirectory() && info.uid === 0n && (info.mode & 0o077n) === 0n);
  const path = '/proc/self/fd/' + parent.fd + '/collector-sort';
  const creation = fs.mkdir(path, { mode: 0o700 }); lifetime.attempts.push(creation); await creation;
  const opened = fs.open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  lifetime.attempts.push(opened); const file = await opened;
  lifetime.files.push({ file, closed: false, closing: undefined });
  const original = await file.stat({ bigint: true });
  requireFixed(original.isDirectory() && original.uid === 0n && (original.mode & 0o077n) === 0n
    && identity(original) === identity(await fs.lstat(path, { bigint: true })));
  originalSortDirectory = { file, original, parent }; return originalSortDirectory;
}
async function soleOriginalFileClose(owner) {
  requireFixed(owner.file && !owner.closed && owner.closing === undefined, 'COLD_ORIGINAL_CLOSE_ALREADY_ENTERED');
  owner.closing = owner.file.close(); lifetime.attempts.push(owner.closing); await owner.closing; owner.closed = true;
}
async function createOriginalSortRun() {
  const directory = await originalSortParent(), name = String(originalSortOrdinal++).padStart(10, '0') + '.run';
  requireFixed(Number.isSafeInteger(originalSortOrdinal));
  const path = '/proc/self/fd/' + directory.file.fd + '/' + name;
  const attempt = fs.open(path, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  const owner = { path, file: undefined, closed: false, closing: undefined, original: undefined, bytes: 0, sha256: undefined, hash: crypto.createHash('sha256') };
  originalSortFiles.push(owner); lifetime.attempts.push(attempt); owner.file = await attempt; lifetime.files.push(owner);
  const original = await owner.file.stat({ bigint: true });
  requireFixed(original.isFile() && original.uid === 0n && original.nlink === 1n && (original.mode & 0o077n) === 0n && original.size === 0n);
  requireFixed(identity(original) === identity(await fs.lstat(path, { bigint: true }))); owner.original = original; return owner;
}
async function writeOriginalRun(owner, bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    const write = owner.file.write(bytes, offset, bytes.length - offset, owner.bytes);
    lifetime.attempts.push(write); const result = await write; requireFixed(result.bytesWritten > 0);
    owner.hash.update(bytes.subarray(offset, offset + result.bytesWritten));
    offset += result.bytesWritten; owner.bytes += result.bytesWritten; requireFixed(Number.isSafeInteger(owner.bytes));
  }
}
async function sealOriginalRun(owner) {
  const flush = owner.file.sync(); lifetime.attempts.push(flush); await flush;
  const info = await owner.file.stat({ bigint: true });
  requireFixed(info.dev === owner.original.dev && info.ino === owner.original.ino && info.nlink === 1n
    && info.size === BigInt(owner.bytes) && identity(info) === identity(await fs.lstat(owner.path, { bigint: true })));
  owner.original = info; owner.sha256 = owner.hash.digest('hex'); await soleOriginalFileClose(owner); return owner;
}
async function readOriginalRun(run) {
  requireFixed(run.closed && run.bytes % 32 === 0 && identity(run.original) === identity(await fs.lstat(run.path, { bigint: true })));
  const attempt = fs.open(run.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  lifetime.attempts.push(attempt); const file = await attempt;
  const owner = { file, closed: false, closing: undefined, position: 0, original: run.original, run, previous: null, hash: crypto.createHash('sha256') };
  lifetime.files.push(owner); requireFixed(identity(owner.original) === identity(await file.stat({ bigint: true }))); return owner;
}
async function nextOriginalDigest(owner) {
  requireFixed(!owner.closed);
  if (owner.position === owner.run.bytes) {
    const extra = await owner.file.read(Buffer.alloc(1), 0, 1, owner.position); requireFixed(extra.bytesRead === 0);
    requireFixed(identity(owner.original) === identity(await owner.file.stat({ bigint: true }))
      && identity(owner.original) === identity(await fs.lstat(owner.run.path, { bigint: true })));
    requireFixed(owner.hash.digest('hex') === owner.run.sha256, 'COLD_ORIGINAL_SORT_RUN_HASH_CHANGED');
    await soleOriginalFileClose(owner); return null;
  }
  const bytes = Buffer.alloc(32); let offset = 0;
  while (offset < 32) { const result = await owner.file.read(bytes, offset, 32 - offset, owner.position + offset); requireFixed(result.bytesRead > 0); offset += result.bytesRead; }
  owner.hash.update(bytes); owner.position += 32; requireFixed(owner.previous === null || Buffer.compare(owner.previous, bytes) <= 0); owner.previous = bytes; return bytes;
}
async function mergeOriginalRuns(runs, consume) {
  requireFixed(runs.length > 0 && runs.length <= 16);
  const readers = [], heads = [];
  for (const run of runs) { const reader = await readOriginalRun(run); readers.push(reader); heads.push(await nextOriginalDigest(reader)); }
  for (;;) {
    let selected = -1;
    for (let index = 0; index < heads.length; index++) if (heads[index] !== null
      && (selected === -1 || Buffer.compare(heads[index], heads[selected]) < 0)) selected = index;
    if (selected === -1) break;
    await consume(heads[selected]); heads[selected] = await nextOriginalDigest(readers[selected]);
  }
  requireFixed(readers.every(reader => reader.closed));
}
class OriginalDigestSorter {
  constructor(domain, unique = false) { text(domain, 128); requireFixed(typeof unique === 'boolean'); this.unique = unique; this.domain = domain; this.pending = []; this.runs = []; this.count = 0; this.finished = false; }
  async add(bytes) {
    requireFixed(!this.finished && Buffer.isBuffer(bytes) && bytes.length === 32 && Number.isSafeInteger(this.count + 1));
    this.pending.push(Buffer.from(bytes)); this.count++;
    if (this.pending.length === 32768) await this.flush();
  }
  async flush() {
    if (!this.pending.length) return;
    this.pending.sort(Buffer.compare); const run = await createOriginalSortRun();
    await writeOriginalRun(run, Buffer.concat(this.pending)); this.pending = []; this.runs.push(await sealOriginalRun(run));
  }
  async finish() {
    requireFixed(!this.finished); this.finished = true;
    const hash = crypto.createHash('sha256').update(utf8Frame(this.domain)).update(uint64(this.count));
    let previous;
    const consume = bytes => { requireFixed(!this.unique || previous === undefined || !previous.equals(bytes), 'COLD_DUPLICATE_REDIS_IDENTITY'); previous = bytes; hash.update(bytes); };
    if (!this.runs.length) { this.pending.sort(Buffer.compare); for (const bytes of this.pending) consume(bytes); return hash.digest(); }
    await this.flush();
    while (this.runs.length > 16) {
      const output = [];
      for (let index = 0; index < this.runs.length; index += 16) {
        const run = await createOriginalSortRun(); await mergeOriginalRuns(this.runs.slice(index, index + 16), bytes => writeOriginalRun(run, bytes));
        output.push(await sealOriginalRun(run));
      }
      this.runs = output;
    }
    await mergeOriginalRuns(this.runs, consume); return hash.digest();
  }
}
async function removeOriginalSortFiles() {
  // Only these actually born private scratch files may be removed, after every original writer/reader positively closed.
  for (const run of originalSortFiles) {
    requireFixed(run.closed && identity(run.original) === identity(await fs.lstat(run.path, { bigint: true })));
    const remove = fs.unlink(run.path); lifetime.attempts.push(remove); await remove;
  }
}
`;

export const COLD_CONTEXTUAL_STATISTIC_SOURCE = String.raw`
// Capture-only native polymorphic roles, never an application anyarray restore codec.
// The fixed PG18 sender runs only under independently qualified same-build source code.
// attmissingval additionally prequalifies every observed declared type BEFORE sending.
const originalAttributeMissingTypes=new WeakMap();
async function qualifyOriginalAttributeMissingSenders(pg,types){
 const rows=await pg.json("SELECT COALESCE(pg_catalog.jsonb_agg(t.oid ORDER BY t.oid COLLATE \"C\"),'[]'::jsonb) FROM (SELECT DISTINCT atttypid::text AS oid FROM pg_catalog.pg_attribute WHERE attmissingval IS NOT NULL) t");
 requireFixed(Array.isArray(rows)&&rows.length<=16384&&Buffer.byteLength(JSON.stringify(rows))<=262144,'COLD_ATTRIBUTE_MISSING_TYPE_BOUND');
 const observed=new Set();
 for(const oid of rows){requireFixed(typeof oid==='string'&&/^[1-9][0-9]{0,9}$/.test(oid)&&BigInt(oid)<=4294967295n&&!observed.has(oid));
  const actual=[...types.values()].filter(type=>type.oid===oid);requireFixed(actual.length===1,'COLD_ATTRIBUTE_MISSING_TYPE_UNKNOWN');
  fixedBinarySender(actual[0].schema+'.'+actual[0].name,types);observed.add(oid);
 }
 originalAttributeMissingTypes.set(types,observed);
}
function originalStatisticSender(relation,column,types){
 const statistic=relation.identity==='pg_catalog.pg_statistic'&&/^stavalues[1-5]$/.test(column.name),
  missingAttribute=relation.identity==='pg_catalog.pg_attribute'&&column.name==='attmissingval';
 requireFixed((statistic||missingAttribute&&originalAttributeMissingTypes.has(types))&&column.type==='pg_catalog.anyarray'
  &&column.codec==='postgres-binary-v1','COLD_CONTEXTUAL_ANYARRAY_REFUSED');
 const type=types.get(column.type);requireFixed(type&&type.oid==='2277'&&type.sendSchema==='pg_catalog'&&type.sendLanguage==='internal'
  &&type.sendLibrary===null&&type.sendName==='anyarray_send'&&type.sendSymbol==='anyarray_send'&&type.element===null&&type.base===null,
  'COLD_NATIVE_ANYARRAY_SENDER_QUALIFICATION_REFUSED');
 return 'pg_catalog.anyarray_send';
}
class OriginalStatisticArrayBytes {
 constructor(types,bytes,missingAttributeTypes=undefined){this.types=types;this.bytes=bytes;this.missingAttributeTypes=missingAttributeTypes;this.seen=0;this.pending=Buffer.alloc(0);this.header=null;this.dimensions=0;this.items=1n;this.remaining=0n;this.valueRemaining=0;this.sawNull=false;this.phase='header';}
 chunk(chunk){
  requireFixed(Buffer.isBuffer(chunk)&&this.seen+chunk.length<=this.bytes);this.seen+=chunk.length;let at=0;
  while(at<chunk.length){
   if(this.phase==='value'){const take=Math.min(this.valueRemaining,chunk.length-at);this.valueRemaining-=take;at+=take;if(this.valueRemaining===0)this.phase=this.remaining===0n?'done':'length';continue;}
   requireFixed(this.phase!=='done','COLD_STATISTIC_ARRAY_TRAILING_BYTES');
   const need=this.phase==='header'?12:this.phase==='dimensions'?8:4;
   const take=Math.min(need-this.pending.length,chunk.length-at);this.pending=Buffer.concat([this.pending,chunk.subarray(at,at+take)]);at+=take;
   if(this.pending.length<need)continue;const data=this.pending;this.pending=Buffer.alloc(0);
   if(this.phase==='header'){
    const ndim=data.readInt32BE(0),hasNull=data.readInt32BE(4),element=data.readUInt32BE(8);
    requireFixed(ndim>=0&&ndim<=6&&(hasNull===0||hasNull===1)&&element>0);
    if(this.missingAttributeTypes!==undefined)requireFixed(this.missingAttributeTypes instanceof Set&&ndim===1&&this.missingAttributeTypes.has(String(element)),'COLD_ATTRIBUTE_MISSING_ARRAY_TYPE');
    const actual=[...this.types.values()].filter(type=>type.oid===String(element));requireFixed(actual.length===1,'COLD_STATISTIC_ARRAY_ELEMENT_TYPE_UNKNOWN');
    // Resolve exactly the observed native element's qualified sender; never blanket anyarray.
    fixedBinarySender(actual[0].schema+'.'+actual[0].name,this.types);
    this.header={ndim,hasNull,element};this.dimensions=ndim;
    if(ndim===0){this.items=0n;this.remaining=0n;this.phase='done';}else this.phase='dimensions';
   }else if(this.phase==='dimensions'){
    const count=data.readInt32BE(0),lowerBound=data.readInt32BE(4);requireFixed(count>=0);
    if(this.missingAttributeTypes!==undefined)requireFixed(count===1&&lowerBound===1,'COLD_ATTRIBUTE_MISSING_ARRAY_SHAPE');
    this.items*=BigInt(count);
    requireFixed(this.items<=2147483647n,'COLD_STATISTIC_ARRAY_DIMENSION_BOUND');
    if(--this.dimensions===0){this.remaining=this.items;this.phase=this.remaining===0n?'done':'length';}
   }else{
    requireFixed(this.remaining>0n);this.remaining--;const bytes=data.readInt32BE(0);requireFixed(bytes>=-1);
    if(bytes===-1){this.sawNull=true;requireFixed(this.header.hasNull===1);}else this.valueRemaining=bytes;
    this.phase=this.valueRemaining?'value':this.remaining===0n?'done':'length';
   }
   if(this.phase==='length'&&this.remaining===0n)this.phase='done';
  }
 }
 finish(){requireFixed(this.seen===this.bytes&&this.pending.length===0&&this.phase==='done'&&this.header!==null,'COLD_STATISTIC_ARRAY_INCOMPLETE');return this.header;}
}
`;
