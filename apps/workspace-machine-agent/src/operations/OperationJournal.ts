import { ProtectedMachineCapacitySnapshot } from '../workspaces/ProtectedMachineCapacitySnapshot.js';
import { timingSafeEqual, randomUUID } from 'node:crypto';
import {
  ActiveCapacityObservationSchema,
  ActiveCapacityOperationSchema,
  MachineAssignmentSchema,
  MachineOperationObservationSchema,
  MachineOperationSchema,
  operationDigest,
  type ActiveCapacityObservation,
  type ActiveCapacityOperation,
  type AgentToServer,
  type MachineAssignment,
  type MachineOperation,
} from '@gaia-framework/workspace-machine-protocol';
import { constants } from 'node:fs';
import { mkdir, lstat, rename, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { ProtectedFileCustody } from '../state/ProtectedFileCustody.js';
import { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';

type JournalObservation = Pick<Extract<AgentToServer, { kind: 'operation.observed' }>, 'state' | 'code'>;

export interface OperationRecord extends JournalObservation {
  operation: MachineOperation;
  acceptedAt: string;
  observedAt?: string;
}

/** Pure original journal decoding, available to the held-file power reader without hidden FS ownership. */
export function parseStoredOperationRecord(contents: string, id: string): OperationRecord {
  const record: unknown = JSON.parse(contents);
  if (!record || typeof record !== 'object' || !('operation' in record) || !('state' in record) || !('acceptedAt' in record)) throw new Error('Invalid operation state');
  const operation = MachineOperationSchema.parse(record.operation), state = record.state;
  if (operation.id !== id || !(state === 'accepted' || state === 'running' || state === 'stopped'
    || state === 'deleted' || state === 'outcome_unknown' || state === 'rejected')
    || typeof record.acceptedAt !== 'string' || !Number.isFinite(Date.parse(record.acceptedAt))) throw new Error('Invalid operation state');
  const { requestDigest, ...request } = operation;
  if (operationDigest(request) !== requestDigest) throw new Error('Invalid operation receipt digest');

  const code = MachineOperationObservationSchema.shape.code.parse('code' in record ? record.code : undefined);
  return { operation, state, acceptedAt: record.acceptedAt, ...(code !== undefined && { code }),
    ...('observedAt' in record && typeof record.observedAt === 'string' ? { observedAt: record.observedAt } : {}) };
}

/** One service process holds the installation's flock; this journal survives that process. */
export class OperationJournal {
  private readonly pending = new Map<string, Promise<OperationRecord>>();
  private readonly activePending = new Map<string, Promise<ActiveOperationRecord>>();

  constructor(private readonly state: ProtectedStateDirectory) {}

  async accept(input: MachineOperation, assignment: MachineAssignment): Promise<OperationRecord> {
    const operation = this.validate(input, assignment);
    return this.serialize(operation.id, () => this.acceptOnce(operation));
  }

  async run(input: MachineOperation, assignment: MachineAssignment, handler: {
    start(operation: MachineOperation): Promise<JournalObservation | JournalObservation['state']>;
    reconcile(operation: MachineOperation): Promise<JournalObservation | JournalObservation['state']>;
  }): Promise<OperationRecord> {
    const operation = this.validate(input, assignment);
    return this.serialize(operation.id, async () => {
      const saved = await this.read(operation.id);
      const record = await this.acceptOnce(operation);
      if (record.state !== 'accepted') return record;
      try {
        const observation = saved ? await handler.reconcile(operation) : await handler.start(operation);
        return await this.observeOnce(operation, typeof observation === 'string' ? { state: observation } : observation);
      } catch (error) {
        await this.observeOnce(operation, { state: 'outcome_unknown', code: 'internal_error' });
        throw error;
      }
    });
  }

  runActive(input: ActiveCapacityOperation, inputAssignment: MachineAssignment, handlers: {
    start(operation: ActiveCapacityOperation): Promise<ActiveCapacityObservation>;
    reconcile(operation: ActiveCapacityOperation): Promise<ActiveCapacityObservation>;
  }): Promise<ActiveOperationRecord> {
    const operation = ActiveCapacityOperationSchema.parse(input), assignment = MachineAssignmentSchema.parse(inputAssignment);
    if (!Object.entries(assignment).every(([key,value]) => operation.binding[key as keyof typeof assignment] === value)) throw new Error('Active operation assignment differs');
    const prior = this.activePending.get(operation.id);
    if (prior) return prior.then(record => {
      if (record.operation.requestDigest !== operation.requestDigest) {
      throw new Error('Active operation identity conflict');
    }
    return record;
    });
    const original = Promise.resolve().then(async () => {
      const existing = await this.readActive(operation.id);
      if (existing && existing.operation.requestDigest !== operation.requestDigest) throw new Error('Active operation identity conflict');
      if (existing && existing.state !== 'accepted') return existing;
      const accepted: ActiveOperationRecord = existing ?? { version: 3, operation, state: 'accepted', acceptedAt: new Date().toISOString() };
      if (!existing) await writeActiveJournalRecord(this.state.root, accepted, undefined);
      try {
        const observed = ActiveCapacityObservationSchema.parse(await (existing ? handlers.reconcile(operation) : handlers.start(operation)));
        if (observed.operationId !== operation.id || observed.requestDigest !== operation.requestDigest) throw new Error('Active observation binding differs');
        const result: ActiveOperationRecord = { ...accepted, state: observed.state, observedAt: new Date().toISOString(),
          ...(observed.code ? { code: observed.code } : {}), ...(observed.retirement ? { retirement: observed.retirement } : {}) };
        await writeActiveJournalRecord(this.state.root, result, accepted);
        originalClosedActiveJournalResults.set(result, { operationDigest: operation.requestDigest, bytes: JSON.stringify(result) });
        return result;
      } catch (error) {
        const unknown: ActiveOperationRecord = { ...accepted, state: 'outcome_unknown', observedAt: new Date().toISOString() };
        try { await writeActiveJournalRecord(this.state.root, unknown, accepted); }
        catch (journalError) { throw new AggregateError([error,journalError], 'Original active operation and journal settlement failed'); }
        throw error;
      }
    });
    this.activePending.set(operation.id,original);
    void original.catch(()=>undefined);
    void original.then(()=>{if(this.activePending.get(operation.id)===original)this.activePending.delete(operation.id);},
      ()=>{if(this.activePending.get(operation.id)===original)this.activePending.delete(operation.id);});

    return original;
  }

  async readActive(id: string): Promise<ActiveOperationRecord | undefined> {
    if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Invalid active journal identity');
    const snapshot = new ProtectedMachineCapacitySnapshot(), errors: unknown[] = [];
    let bytes: string | undefined;
    try {
      const entry = await snapshot.historyOptionalPoint(join(this.state.root, 'operations'), id + '.json', true);
      bytes = entry?.text;
      await snapshot.verify();
    } catch (error_) { errors.push(error_); }
    try { await snapshot.close(); } catch (error_) { errors.push(error_); }
    if (errors.length) throw errors.length === 1 ? errors[0] : new AggregateError(errors, 'Original active journal read failed');

    return bytes === undefined ? undefined : parseStoredActiveOperationRecord(bytes, id);
  }

  private validate(input: MachineOperation, assignment: MachineAssignment): MachineOperation {
    const operation = MachineOperationSchema.parse(input);
    this.assertAssignment(operation, assignment);
    const { requestDigest, ...request } = operation;
    if (!timingSafeEqual(Buffer.from(operationDigest(request), 'hex'), Buffer.from(requestDigest, 'hex'))) throw new Error('operation_digest_conflict');
    return operation;
  }

  async read(operationId: string): Promise<OperationRecord | undefined> {
    const contents = await this.state.read('operations', `${operationId}.json`);
    return contents === undefined ? undefined : parseStoredOperationRecord(contents, operationId);
  }

  async observe(operation: MachineOperation, state: OperationRecord['state']): Promise<OperationRecord> {
    return this.serialize(operation.id, () => this.observeOnce(operation, { state }));
  }

  private async observeOnce(operation: MachineOperation, observation: JournalObservation): Promise<OperationRecord> {
    const record = await this.read(operation.id);
    if (!record) throw new Error('Operation was not accepted');
    this.assertSameRequest(record, operation);
    if (['outcome_unknown', 'rejected', 'deleted', 'stopped', 'running'].includes(record.state)) {
      if (record.state !== observation.state || (observation.code !== undefined && record.code !== observation.code)) {
        throw new Error('Operation outcome is sealed');
      }
      return record;
    }
    const observed = { ...record, ...observation, observedAt: new Date().toISOString() };
    await this.state.replace('operations', `${operation.id}.json`, JSON.stringify(observed));

    return observed;
  }

  private async serialize(id: string, action: () => Promise<OperationRecord>): Promise<OperationRecord> {
    const before = this.pending.get(id) ?? Promise.resolve();
    const promise = before.catch(() => {}).then(action);
    this.pending.set(id, promise);
    try { return await promise; }
    finally { if (this.pending.get(id) === promise) this.pending.delete(id); }
  }

  private async acceptOnce(operation: MachineOperation): Promise<OperationRecord> {
    const record: OperationRecord = { operation, state: 'accepted', acceptedAt: new Date().toISOString() };
    if (await this.state.create('operations', `${operation.id}.json`, JSON.stringify(record))) return record;
    const saved = await this.read(operation.id);
    if (!saved) throw new Error('Accepted operation state is unavailable');
    this.assertSameRequest(saved, operation);
    return saved;
  }

  private assertAssignment(operation: MachineOperation, assignment: MachineAssignment): void {
    const binding = operation.binding;
    if (binding.machineId !== assignment.machineId || binding.userId !== assignment.userId || binding.computerId !== assignment.computerId) throw new Error('operation_binding_conflict');
    if (binding.assignmentGeneration !== assignment.assignmentGeneration) throw new Error('operation_stale_generation');
  }

  private assertSameRequest(record: OperationRecord, operation: MachineOperation): void {
    if (record.operation.requestDigest !== operation.requestDigest) throw new Error('operation_id_conflict');
  }
}

export interface ActiveOperationRecord {
  version: 3; operation: ActiveCapacityOperation; state: ActiveCapacityObservation['state']; acceptedAt: string; observedAt?: string;
  code?: ActiveCapacityObservation['code']; retirement?: ActiveCapacityObservation['retirement'];
}

/** Explicit new decoder; old parseStoredOperationRecord remains exact and never treats pending-v2 as executable. */
export function parseStoredActiveOperationRecord(contents: string, id: string): ActiveOperationRecord {
  if (Buffer.byteLength(contents)>65536) throw new Error('Active journal exceeds its bound');
  const raw: unknown=JSON.parse(contents);
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Invalid active journal');
  const value=raw as Record<string,unknown>;
  if(value.version!==3||Object.keys(value).some(key=>!['version','operation','state','acceptedAt','observedAt','code','retirement'].includes(key))
    ||typeof value.acceptedAt!=='string'||!Number.isFinite(Date.parse(value.acceptedAt))
    ||value.observedAt!==undefined&&(typeof value.observedAt!=='string'||!Number.isFinite(Date.parse(value.observedAt))))throw new Error('Invalid active journal');
  const operation=ActiveCapacityOperationSchema.parse(value.operation);
  if(operation.id!==id)throw new Error('Active journal identity differs');
  const observation=ActiveCapacityObservationSchema.parse({operationId:id,requestDigest:operation.requestDigest,state:value.state,
    ...(value.code===undefined?{}:{code:value.code}),...(value.retirement===undefined?{}:{retirement:value.retirement})});

  return {version:3,operation,state:observation.state,acceptedAt:value.acceptedAt,
    ...(typeof value.observedAt==='string'?{observedAt:value.observedAt}:{}),...(observation.code?{code:observation.code}:{}),
    ...(observation.retirement?{retirement:observation.retirement}:{})};
}

export function parseAnyStoredMachineOperationRecord(contents: string,id: string): OperationRecord|ActiveOperationRecord {
  const value:unknown=JSON.parse(contents);
  if(value&&typeof value==='object'&&'version'in value){
    if(value.version!==3) {
      throw new Error('Unsupported journal record version');
    }
    return parseStoredActiveOperationRecord(contents,id);
  }
  return parseStoredOperationRecord(contents,id);
}

async function writeActiveJournalRecord(root: string, value: ActiveOperationRecord, previous: ActiveOperationRecord|undefined): Promise<void> {
  const bytes=JSON.stringify(value), id=value.operation.id;
  parseStoredActiveOperationRecord(bytes,id);
  const custody=new ProtectedFileCustody();
  const errors:unknown[]=[];
  const directory=join(root,'operations'), path=join(directory,id+'.json');
  let temporary:string|undefined;
  try{
    const rootFile=await custody.file(root,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW), rootBefore=await rootFile.stat({bigint:true});
    if(!rootBefore.isDirectory()||rootBefore.uid!==0n||(rootBefore.mode&0o7777n)!==0o700n)throw new Error('Active journal root is unsafe');
    try{
      await mkdir(directory,{mode:0o700});
      await rootFile.sync();
    }catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    const parent=await custody.file(directory,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW), parentBefore=await parent.stat({bigint:true});
    if(!parentBefore.isDirectory()||parentBefore.uid!==0n||(parentBefore.mode&0o7777n)!==0o700n)throw new Error('Active journal namespace is unsafe');
    let old:FileHandle|undefined, oldIdentity:string|undefined;
    if(previous){
      old=await custody.file(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      const before=await old.stat({bigint:true});
      journalFile(before);
      oldIdentity=journalIdentity(before);
      if(await journalRead(old)!==JSON.stringify(previous)||journalIdentity(await lstat(path,{bigint:true}))!==oldIdentity)throw new Error('Original accepted journal changed');
      if(previous.operation.requestDigest!==value.operation.requestDigest||previous.acceptedAt!==value.acceptedAt||previous.state!=='accepted')throw new Error('Active journal outcome is sealed');
      temporary=join(directory,id+'.'+randomUUID()+'.pending');
    }
    const output=await custody.file(temporary??path,constants.O_RDWR|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
    await output.writeFile(bytes,'utf8');
    await output.sync();
    const outputBefore=await output.stat({bigint:true});
    journalFile(outputBefore);
    if(await journalRead(output)!==bytes)throw new Error('Original active journal readback differs');
    if(temporary){
      if(!old||journalIdentity(await old.stat({bigint:true}))!==oldIdentity||journalIdentity(await lstat(path,{bigint:true}))!==oldIdentity)throw new Error('Original journal compare-and-swap differs');
      await rename(temporary,path);
    }
    await parent.sync();
    const outputAfter=await output.stat({bigint:true});
    if([outputAfter.dev,outputAfter.ino,outputAfter.mode,outputAfter.uid,outputAfter.nlink,outputAfter.size,outputAfter.mtimeNs].join(':')
      !==[outputBefore.dev,outputBefore.ino,outputBefore.mode,outputBefore.uid,outputBefore.nlink,outputBefore.size,outputBefore.mtimeNs].join(':')
      ||journalIdentity(await lstat(path,{bigint:true}))!==journalIdentity(outputAfter))throw new Error('Actual journal output changed');
    const rootAfter=await lstat(root,{bigint:true}), parentAfter=await lstat(directory,{bigint:true});
    if(rootAfter.dev!==rootBefore.dev||rootAfter.ino!==rootBefore.ino||parentAfter.dev!==parentBefore.dev||parentAfter.ino!==parentBefore.ino)throw new Error('Original journal directories changed');
  }catch(error){errors.push(error);}
  // Interrupted temporary bytes are intentionally retained, and the full source reader refuses that unknown member.
  try{await custody.finish();}catch(error){errors.push(error);}
  if(errors.length===1) {
    throw errors[0];
  }
  if(errors.length)throw new AggregateError(errors,'Original active journal operation failed');
}

function journalIdentity(s: import('node:fs').BigIntStats):string{return[s.dev,s.ino,s.mode,s.uid,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');}

function journalFile(s: import('node:fs').BigIntStats):void{if(!s.isFile()||s.uid!==0n||s.nlink!==1n||(s.mode&0o7777n)!==0o600n||s.size>65536n)throw new Error('Active journal record is unsafe');}

async function journalRead(file:FileHandle):Promise<string>{
  const buffer=Buffer.alloc(65537);
  let at=0;
  while(at<buffer.length){
    const read=await file.read(buffer,at,buffer.length-at,at);
    if(!read.bytesRead) {
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer.subarray(0,at));
  }
  at+=read.bytesRead;
  }
  throw new Error('Active journal exceeds its bound');
}

const originalClosedActiveJournalResults = new WeakMap<ActiveOperationRecord, { operationDigest: string; bytes: string }>();
/** The actual returned result follows the owning journal's readback/fsync/sole-close, never a copied DTO. */
export function assertOriginalClosedActiveJournalResult(result: ActiveOperationRecord, operation: ActiveCapacityOperation): void {
  const original = originalClosedActiveJournalResults.get(result);
  if (!original || original.operationDigest !== operation.requestDigest || original.bytes !== JSON.stringify(result)
    || result.operation.id !== operation.id || result.operation.requestDigest !== operation.requestDigest) throw new Error('Original active journal closure differs');
}
