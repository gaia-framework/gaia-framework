import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import {
  MachineCapacityArmSchema, MachineCapacityReconciliationSchema, assertMachineCapacityArm,
  assertClosedCapacityRecordBytes, type MachineCapacityArm, type MachineCapacityReconciliation,
  nativeCapacityPhaseBytes, nativeCapacityPhaseName, parseNativeCapacityPhaseBytes,
  ActiveCapacityChallengePages, activeCapacityValueDigest, activeCapacityNativeBoundaryDigest,
  nativeCapacityReadyData, type CapacityChallengeHeader, type ActiveCapacityHeldWriter,
  type NativeCapacityPhaseRecord,
} from '@gaia-framework/workspace-machine-protocol';
import type { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import { parsePendingMachineCapacityRecord, protectedCapacityPolicyChain } from './PendingMachineCapacityPolicyStore.js';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { constants } from 'node:fs';
import { mkdir, type FileHandle } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { ProtectedFileCustody } from '../state/ProtectedFileCustody.js';
import type { NativeActivationSourceAudit } from './native-capacity/LinuxNativeMachineCapacityReconciliationSource.js';
import { assertOriginalLinuxMachineCapacityConfinement, assertOriginalNativeCapacityObservation, assertOriginalMachineCapacityDomain,
  type OriginalLinuxMachineCapacityConfinement, type OriginalMachineCapacityDomain } from './LinuxMachineCapacityConfinement.js';
import type { ProtectedMachineCapacitySnapshot, ProtectedCapacityHistoryEntry } from './ProtectedMachineCapacitySnapshot.js';

/** Immutable closed records under the existing exclusive operation lock.
 * The original pending policy is never replaced and no active record can be written.
 */
export class ProtectedMachineCapacityActivationStore {
  constructor(private readonly state: ProtectedStateDirectory) {}

  async reconcile(input: MachineCapacityReconciliation, assertCurrent: () => void): Promise<void> {
    const value = MachineCapacityReconciliationSchema.parse(input);
    assertClosedCapacityRecordBytes(value);
    await this.withPending(value, assertCurrent, () =>
      this.persist('machine-capacity-reconciled', JSON.stringify(value), assertCurrent));
  }

  /** Caller must obtain the arm from the future authenticated SQL owner; this store grants no SQL authority. */
  async recordArm(input: MachineCapacityReconciliation, inputArm: MachineCapacityArm, assertCurrent: () => void): Promise<void> {
    const reconciliation = MachineCapacityReconciliationSchema.parse(input), arm = MachineCapacityArmSchema.parse(inputArm);
    assertClosedCapacityRecordBytes(reconciliation);
    assertClosedCapacityRecordBytes(arm);
    assertMachineCapacityArm(reconciliation, arm);
    await this.withPending(reconciliation, assertCurrent, () =>
      this.withReconciliation(reconciliation, assertCurrent, () =>
        this.persist('machine-capacity-armed', JSON.stringify(arm), assertCurrent)));
  }

  private async withPending(value: MachineCapacityReconciliation, assertCurrent: () => void, action: () => Promise<void>) {
    assertCurrent();
    const observed = await this.state.readExistingDirectory('machine-capacity', async (names, readRecord) => {
      const original = new Map<string, { raw: string; identity: string }>(), rows = new Map<string, string>();
      for (const name of names) {
        const identity = await this.identity('machine-capacity', name), raw = await readRecord(name);
        if (await this.identity('machine-capacity', name) !== identity) throw unavailable();
        original.set(name, { raw, identity });
        rows.set(name, raw);
      }
      const pending = names.length === 1 && names[0] === 'policy.json'
        ? parsePendingMachineCapacityRecord(rows.get('policy.json')!) : protectedCapacityPolicyChain(rows).current;
      if (pending.handoff.policyDigest !== value.policyDigest
        || JSON.stringify(pending.handoff.policy) !== JSON.stringify(value.policy)) throw unavailable();
      assertCurrent();
      await action();
      assertCurrent();
      for (const [name, prior] of original) if (await readRecord(name) !== prior.raw
        || await this.identity('machine-capacity', name) !== prior.identity) throw unavailable();
      return true;
    });
    if (observed !== true) throw unavailable();
    assertCurrent();
  }

  private async withReconciliation(value: MachineCapacityReconciliation, assertCurrent: () => void, action: () => Promise<void>) {
    const found = await this.state.readExistingDirectory('machine-capacity-reconciled', async (names, readRecord) => {
      if (names.length !== 1 || names[0] !== 'record.json') throw unavailable();
      const identity = await this.identity('machine-capacity-reconciled', 'record.json'), bytes = JSON.stringify(value);
      if (await readRecord('record.json') !== bytes) throw unavailable();
      assertCurrent();
      await action();
      assertCurrent();
      if (await readRecord('record.json') !== bytes
        || await this.identity('machine-capacity-reconciled', 'record.json') !== identity) throw unavailable();
      return true;
    });
    if (found !== true) throw unavailable();
  }

  private async identity(namespace: string, name: string): Promise<string> {
    const value = await lstat(join(this.state.root, namespace, name), { bigint: true });
    if (!value.isFile() || value.nlink !== 1n) throw unavailable();
    return [value.dev, value.ino, value.mode, value.nlink, value.size, value.mtimeNs, value.ctimeNs, value.birthtimeNs].map(String).join(':');
  }

  private async persist(namespace: string, bytes: string, assertCurrent: () => void): Promise<void> {
    const original = await this.record(namespace);
    assertCurrent();
    if (original !== undefined && original !== bytes) throw unavailable();
    if (original === undefined) await this.state.createNewNamespaceRecord(namespace, 'record.json', bytes);
    assertCurrent();
    await this.state.syncExistingRecord(namespace, 'record.json', bytes);
    assertCurrent();
  }

  private record(namespace: string): Promise<string | undefined> {
    return this.state.readExistingDirectory(namespace, async (names, readRecord) => {
      if (names.length !== 1 || names[0] !== 'record.json') throw unavailable();
      return readRecord('record.json');
    });
  }
}

function unavailable(): Error { return new Error('Protected closed capacity activation differs'); }


interface OriginalPhaseOwner { current:OriginalLinuxMachineCapacityConfinement; root:string; name:string; record:NativeCapacityPhaseRecord; boundaryDigest:string;
  reference:{bytes:number;sha256:string;dev:string;ino:string;mode:string;uid:string;gid:string;nlink:string;mtimeNs:string;ctimeNs:string}; }
const originalPhaseOwners=new WeakMap<OriginalNativeCapacityPhaseReceipt,OriginalPhaseOwner>();
/** A positive writer+directory close receipt, minted by the fixed owning FD operation only. */
export class OriginalNativeCapacityPhaseReceipt {
  private constructor(){}

  static async write(current:OriginalLinuxMachineCapacityConfinement,input:NativeCapacityPhaseRecord,onWriteAttempt?:()=>void):Promise<OriginalNativeCapacityPhaseReceipt>{
    await assertOriginalLinuxMachineCapacityConfinement(current);
    const bytes=nativeCapacityPhaseBytes(input),record=parseNativeCapacityPhaseBytes(bytes,nativeCapacityPhaseName(input));
    const root=current.protectedStateRoot,name=nativeCapacityPhaseName(record),directory=join(root,'machine-capacity-active'),path=join(directory,name);
    const custody=new ProtectedFileCustody();
    let reference:OriginalPhaseOwner['reference']|undefined;
    const errors:unknown[]=[];
    try{
      const rootFile=await custody.file(root,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW),rootBefore=await rootFile.stat({bigint:true});
      phaseDirectory(rootBefore);
      // Failure from this point can leave durable state without a returned receipt.
      // The original coordinator retains this fact even when write/sync/close refuses.
      onWriteAttempt?.();
      try{
        await mkdir(directory,{mode:0o700});
        await rootFile.sync();
      }catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
      const parent=await custody.file(directory,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW),parentBefore=await parent.stat({bigint:true});
      phaseDirectory(parentBefore);
      await assertOriginalLinuxMachineCapacityConfinement(current);
      // Exclusive fixed record creation; even identical-byte EEXIST is not adopted as this original write.
      const file=await custody.file(path,constants.O_RDWR|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
      await file.writeFile(bytes);
      await file.sync();
      await parent.sync();
      const info=await file.stat({bigint:true});
      phaseFile(info);
      if(!(await phaseRead(file)).equals(bytes)||phaseIdentity(await lstat(path,{bigint:true}))!==phaseIdentity(info))throw unavailable();
      const afterRoot=await lstat(root,{bigint:true}),afterParent=await lstat(directory,{bigint:true});
      if(afterRoot.dev!==rootBefore.dev||afterRoot.ino!==rootBefore.ino||afterParent.dev!==parentBefore.dev||afterParent.ino!==parentBefore.ino)throw unavailable();
      // The original owner closes both descriptors and verifies full confinement before publishing this receipt.
      reference={bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),dev:String(info.dev),ino:String(info.ino),mode:String(info.mode),
        uid:String(info.uid),gid:String(info.gid),nlink:String(info.nlink),mtimeNs:String(info.mtimeNs),ctimeNs:String(info.ctimeNs)};
    }catch(error){errors.push(error);}
    try{await custody.finish();}catch(error){errors.push(error);}
    if(errors.length===1) {
      throw errors[0];
    }
    if(errors.length)throw new AggregateError(errors,'Original native capacity phase write failed');
    if(!reference) {
      throw unavailable();
    }
    await assertOriginalLinuxMachineCapacityConfinement(current);
    const receipt=new OriginalNativeCapacityPhaseReceipt();
    originalPhaseOwners.set(receipt,{current,root,name,record,reference,boundaryDigest:activeCapacityNativeBoundaryDigest(current.birth)});
    Object.freeze(receipt);
    return receipt;
  }

  get record():NativeCapacityPhaseRecord{
    const value=originalPhaseOwners.get(this);
    if(!value) {
    throw unavailable();
  }
  return structuredClone(value.record);
  }

  get reference():OriginalPhaseOwner['reference']{
    const value=originalPhaseOwners.get(this);
    if(!value) {
    throw unavailable();
  }
  return {...value.reference};
  }
}

export async function writeOriginalNativeCapacityPhase(current:OriginalLinuxMachineCapacityConfinement,record:NativeCapacityPhaseRecord,onWriteAttempt?:()=>void):Promise<OriginalNativeCapacityPhaseReceipt>{
  return OriginalNativeCapacityPhaseReceipt.write(current,record,onWriteAttempt);
}

export async function assertOriginalNativeCapacityPhaseReceipt(receipt:OriginalNativeCapacityPhaseReceipt,current:OriginalLinuxMachineCapacityConfinement):Promise<void>{
  const original=originalPhaseOwners.get(receipt);
  if(!original||original.current!==current||original.root!==current.protectedStateRoot)throw unavailable();
  await assertOriginalLinuxMachineCapacityConfinement(current);
  await verifyRetainedPhaseFileAndConfinement(original,current);
}

/** A NEW bounded actual observation joins the SAME retained domain and original positive write receipt.
 * It does not extend the old observation clock or adopt a JSON receipt from disk. */
export async function assertOriginalNativeCapacityPhaseReceiptInDomain(receipt:OriginalNativeCapacityPhaseReceipt,
  current:OriginalLinuxMachineCapacityConfinement,domain:OriginalMachineCapacityDomain,audit?:NativeActivationSourceAudit):Promise<void>{
  const original=originalPhaseOwners.get(receipt);
  if(!original||original.root!==current.protectedStateRoot
    ||original.boundaryDigest!==activeCapacityNativeBoundaryDigest(current.birth))throw unavailable();
  // The domain check verifies current confinement and the original domain descriptor before this read.
  await assertOriginalMachineCapacityDomain(domain,current,audit);
  await verifyRetainedPhaseFileAndConfinement(original,current,audit);
}

async function verifyRetainedPhaseFileAndConfinement(original:OriginalPhaseOwner,current:OriginalLinuxMachineCapacityConfinement,audit?:NativeActivationSourceAudit):Promise<void>{
  const custody=new ProtectedFileCustody();
  const errors:unknown[]=[];
  try{
    const path=join(original.root,'machine-capacity-active',original.name),file=await custody.file(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const before=await file.stat({bigint:true});
    phaseFile(before);
    if(String(before.dev)!==original.reference.dev||String(before.ino)!==original.reference.ino||String(before.mode)!==original.reference.mode
      ||String(before.mtimeNs)!==original.reference.mtimeNs||String(before.ctimeNs)!==original.reference.ctimeNs
      ||createHash('sha256').update(await phaseRead(file)).digest('hex')!==original.reference.sha256
      ||phaseIdentity(await lstat(path,{bigint:true}))!==phaseIdentity(before))throw unavailable();
  }catch(error){errors.push(error);}
  try{await custody.finish();}catch(error){errors.push(error);}
  if(errors.length===1) {
    throw errors[0];
  }
  if(errors.length)throw new AggregateError(errors,'Original native phase receipt changed');
  await assertOriginalNativeCapacityObservation(current,audit);
}

function phaseIdentity(info:import('node:fs').BigIntStats):string{return[info.dev,info.ino,info.mode,info.uid,info.gid,info.nlink,info.size,info.mtimeNs,info.ctimeNs].join(':');}

function phaseFile(info:import('node:fs').BigIntStats):void{if(!info.isFile()||info.uid!==0n||info.nlink!==1n||(info.mode&0o7777n)!==0o600n||info.size>65536n)throw unavailable();}

function phaseDirectory(info:import('node:fs').BigIntStats):void{if(!info.isDirectory()||info.uid!==0n||(info.mode&0o7777n)!==0o700n)throw unavailable();}

async function phaseRead(file:FileHandle):Promise<Buffer>{
  const buffer=Buffer.alloc(65537);
  let at=0;
  while(at<buffer.length){
    const read=await file.read(buffer,at,buffer.length-at,at);
    if(!read.bytesRead) {
    return buffer.subarray(0,at);
  }
  at+=read.bytesRead;
  }
  throw unavailable();
}

export interface DecodedNativeCapacityPhaseFamily {
  header:CapacityChallengeHeader;heldWriters:readonly ActiveCapacityHeldWriter[];
  arm:Extract<NativeCapacityPhaseRecord,{kind:'arm'}>;active:Extract<NativeCapacityPhaseRecord,{kind:'active'}>;
  headerSha256:string;armSha256:string;activeSha256:string;sealed:boolean;
}

/** Complete strict DATA decoding only. Files/receipts supplied by callers cannot mint the native private loan. */
export function parseNativeCapacityPhaseFamily(rows:ReadonlyMap<string,string>):ReadonlyMap<string,DecodedNativeCapacityPhaseFamily>{
  const parsed=new Map<string,{record:NativeCapacityPhaseRecord;sha256:string}>();
  const groups=new Set<string>();
  for(const[name,text]of rows){
    const bytes=Buffer.from(text),record=parseNativeCapacityPhaseBytes(bytes,name);
    parsed.set(name,{record,sha256:createHash('sha256').update(bytes).digest('hex')});
    groups.add(record.activationId);
  }
  const result=new Map<string,DecodedNativeCapacityPhaseFamily>();
  for(const id of [...groups].sort(compareOrdinalStrings)){
    const head=parsed.get(id+'.header.json'),armRow=parsed.get(id+'.arm.json'),activeRow=parsed.get(id+'.active.json');
    if(head?.record.kind !== 'header'||armRow?.record.kind !== 'arm'||activeRow?.record.kind !== 'active')throw unavailable();
    const header=head.record.header,complete=new ActiveCapacityChallengePages(header),pageSha:string[]=[];
    for(let ordinal=0;ordinal<header.pageCount;ordinal++){
      const row=parsed.get(id+'.page-'+String(ordinal).padStart(3,'0')+'.json');
      if(row?.record.kind !== 'page')throw unavailable();
      complete.add(row.record.page);
      pageSha.push(row.sha256);
    }
    const heldWriters=complete.finish(header.activationId,header.heldSetRevision),arm=armRow.record,active=activeRow.record;
    if(arm.headerSha256!==head.sha256||arm.pagesSha256!==activeCapacityValueDigest(pageSha)
      ||arm.heldSetSha256!==header.heldSetSha256||active.armSha256!==armRow.sha256
      ||active.commit.nativeReadySha256!==activeCapacityValueDigest(nativeCapacityReadyData(header,arm,armRow.sha256))
      ||active.commit.reference.policyDigest!==header.policyDigest||active.commit.reference.nativeBoundaryDigest!==activeCapacityNativeBoundaryDigest(arm.nativeBirth)
      ||active.commit.heldSetRevision!==header.heldSetRevision||active.commit.heldSetSha256!==header.heldSetSha256
      ||JSON.stringify(active.commit.current)!==JSON.stringify(header.current))throw unavailable();
    const seal=parsed.get(id+'.sealed.json');
    if(seal){if(seal.record.kind!=='sealed'||seal.record.activeSha256!==activeRow.sha256
      ||seal.record.physical.connectionId!==header.current.connectionId||seal.record.physical.generation!==header.current.connectionGeneration
      ||seal.record.physical.credentialEpoch!==header.current.credentialEpoch)throw unavailable();}
    const expected=header.pageCount+3+(seal?1:0);
    if([...parsed.values()].filter(value=>value.record.activationId===id).length!==expected)throw unavailable();
    result.set(id,{header,heldWriters,arm,active,headerSha256:head.sha256,armSha256:armRow.sha256,activeSha256:activeRow.sha256,sealed:Boolean(seal)});
  }

  return result;
}

/** Bounded ONE-family point joins. Complete enumeration separately proves that no member is omitted. */
export async function readOriginalNativeCapacityPhaseFamily(snapshot: ProtectedMachineCapacitySnapshot, path: string,
  activationId: string): Promise<DecodedNativeCapacityPhaseFamily> {
  if (!/^[a-f0-9-]{36}$/i.test(activationId)) throw unavailable();
  const rows = new Map<string, string>();
  const header = await snapshot.historyPoint(path, activationId + '.header.json');
  const parsed = parseNativeCapacityPhaseBytes(Buffer.from(header.text), header.name);
  if (parsed.kind !== 'header' || parsed.activationId !== activationId) throw unavailable();
  rows.set(header.name, header.text);
  for (let ordinal = 0; ordinal < parsed.header.pageCount; ordinal++) {
    const entry = await snapshot.historyPoint(path, activationId + '.page-' + String(ordinal).padStart(3, '0') + '.json');
    rows.set(entry.name, entry.text);
  }
  for (const kind of ['arm', 'active'] as const) {
    const entry = await snapshot.historyPoint(path, activationId + '.' + kind + '.json');
    rows.set(entry.name, entry.text);
  }
  const sealed = await snapshot.historyOptionalPoint(path, activationId + '.sealed.json');
  if (sealed) rows.set(sealed.name, sealed.text);
  const family = parseNativeCapacityPhaseFamily(rows).get(activationId);
  if (!family) {
    throw unavailable();
  }

  return family;
}

export async function assertOriginalNativeCapacityPhaseMember(snapshot: ProtectedMachineCapacitySnapshot, path: string,
  entry: ProtectedCapacityHistoryEntry): Promise<NativeCapacityPhaseRecord> {
  snapshot.assertOriginalHistoryEntry(entry);
  const record = parseNativeCapacityPhaseBytes(Buffer.from(entry.text), entry.name);
  const head = await snapshot.historyPoint(path, record.activationId + '.header.json');
  const header = parseNativeCapacityPhaseBytes(Buffer.from(head.text), head.name);
  if (header.kind !== 'header' || header.activationId !== record.activationId
    || record.kind === 'page' && record.page.ordinal >= header.header.pageCount) throw unavailable();

  return record;
}

/** Point join after the SAME snapshot already verified every complete family in its full phase traversal. */
export async function readOriginalNativeCapacityPhaseReference(snapshot: ProtectedMachineCapacitySnapshot, path: string, id: string) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw unavailable();
  const h = await snapshot.historyPoint(path, id + '.header.json'), a = await snapshot.historyPoint(path, id + '.arm.json'),
    c = await snapshot.historyPoint(path, id + '.active.json'), z = await snapshot.historyPoint(path, id + '.sealed.json');
  const header = parseNativeCapacityPhaseBytes(Buffer.from(h.text), h.name), arm = parseNativeCapacityPhaseBytes(Buffer.from(a.text), a.name),
    active = parseNativeCapacityPhaseBytes(Buffer.from(c.text), c.name), seal = parseNativeCapacityPhaseBytes(Buffer.from(z.text), z.name);
  if (header.kind !== 'header' || arm.kind !== 'arm' || active.kind !== 'active' || seal.kind !== 'sealed'
    || arm.headerSha256 !== h.sha256 || active.armSha256 !== a.sha256 || seal.activeSha256 !== c.sha256
    || seal.physical.connectionId !== header.header.current.connectionId || seal.physical.generation !== header.header.current.connectionGeneration
    || seal.physical.credentialEpoch !== header.header.current.credentialEpoch
    || active.commit.nativeReadySha256 !== activeCapacityValueDigest(nativeCapacityReadyData(header.header, arm, a.sha256))) throw unavailable();

  return { header: header.header, reference: active.commit.reference };
}
