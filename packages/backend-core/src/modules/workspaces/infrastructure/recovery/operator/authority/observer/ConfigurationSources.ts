// Fixed UTF-8 fragments for the enrolled recovery observer. Whitespace is part of its signed program.

// Original SOURCE-only engine/catalog/normal-configuration collectors.
// The original full source and counterpart R owners remain retained outside this product slice.

export const COLD_NORMAL_CONFIG_FIELD_PROJECTION_SOURCE = String.raw`
const nodeRuntimeTypes=require('node:util').types;
const {createHash}=require('node:crypto');
const COLD_SOURCE_SECTION_LIMITS=Object.freeze({slots:10*1024*1024});
const coldShape=requireFixed,coldRecord=shape,coldSha=sha;
function coldInteger(value,maximum=Number.MAX_SAFE_INTEGER){natural(value,maximum);return value;}
function coldArray(value,parse){requireFixed(Array.isArray(value));return value.map(parse);}
function coldUnique(values){requireFixed(new Set(values).size===values.length);}
function coldFreezeProjection(value){if(value===null||typeof value!=='object')return;for(const child of Object.values(value))coldFreezeProjection(child);Object.freeze(value);}
function canonicalRecoveryColdWireJSON(value){return Buffer.from(JSON.stringify(canonical(value)));}
function normalConfigurationHash(domain, value) {
  const encoded = JSON.stringify(value); coldShape(typeof encoded === 'string');
  return createHash('sha256').update(domain + '\0').update(encoded).digest('hex');
}
function normalConfigurationProperty(key) { return normalConfigurationHash('GAIA-COLD-NORMAL-CONFIG-PROPERTY-1', key); }
function normalConfigurationChild(parent, property) {
  return normalConfigurationHash('GAIA-COLD-NORMAL-CONFIG-CELL-1', [parent,
    typeof property === 'string' ? 'property' : property === null ? 'root' : 'index', property]);
}
/** Pure address derivation only. The policy owner must restrict transformations to its fixed approved paths. */
function recoveryColdNormalConfigurationCellIdentity(path) {
  coldShape(path.length <= 128); let identity = normalConfigurationChild(null, null);
  for (const segment of path) {
    coldShape(typeof segment === 'string' || Number.isSafeInteger(segment) && segment >= 0);
    identity = normalConfigurationChild(identity, typeof segment === 'string' ? normalConfigurationProperty(segment) : segment);
  }
  return identity;
}
function normalConfigurationProjectionRoot(validatedSha256, cells) {
  return createHash('sha256').update(canonicalRecoveryColdWireJSON(['GAIA-COLD-NORMAL-CONFIG-FIELDS-1', validatedSha256, cells])).digest('hex');
}
/** Complete own-data JSON values from the genuine producer's private validated tree. No scalar value,
 * dynamic property name, environment or account-key plaintext appears in the returned projection.
 * This function is DATA, not source/producer/native authority. Raw original bytes remain in the artifact/loan. */
function projectRecoveryColdNormalConfiguration(input) {
  coldShape(input !== null && typeof input === 'object' && !nodeRuntimeTypes.isProxy(input) && !Array.isArray(input));
  const cells = [], ancestors = new Set();
  const visit = (value, parent, property, ordinal, depth) => {
    coldShape(depth <= 128 && cells.length < 65536);
    if (value !== null && typeof value === 'object') coldShape(!nodeRuntimeTypes.isProxy(value));
    const propertySha256 = typeof property === 'string' ? normalConfigurationProperty(property) : null;
    const identity = normalConfigurationChild(parent, propertySha256 ?? property), children = [];
    const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    coldShape(kind === 'object' || kind === 'array' || kind === 'null' || kind === 'string' || kind === 'number' || kind === 'boolean');
    if (typeof value === 'number') coldShape(Number.isFinite(value) && !Object.is(value, -0));
    const container = kind === 'object' || kind === 'array';
    const scalar = container ? undefined : JSON.stringify(value);
    coldShape(container || typeof scalar === 'string');
    const cell = { identity, parent, propertySha256, ordinal, kind,
      valueBytes: scalar === undefined ? 0 : Buffer.byteLength(scalar),
      valueSha256: scalar === undefined ? null : normalConfigurationHash('GAIA-COLD-NORMAL-CONFIG-VALUE-1', value), children };
    cells.push(cell);
    if (!container) return value;
    coldShape(value !== null && typeof value === 'object' && !nodeRuntimeTypes.isProxy(value) && !ancestors.has(value));
    const prototype = Object.getPrototypeOf(value);
    coldShape(Array.isArray(value) ? prototype === Array.prototype : prototype === Object.prototype || prototype === null);
    ancestors.add(value);
    try {
      const keys = Reflect.ownKeys(value), isArray = Array.isArray(value);
      coldShape(keys.every(key => typeof key === 'string'));
      const names = isArray ? keys.filter(key => key !== 'length') : keys;
      if (Array.isArray(value)) coldShape(names.length === value.length && names.every((key, index) => key === String(index)));
      const copy = isArray ? [] : {};
      for (let index = 0; index < names.length; index++) {
        const name = names[index]; coldShape(typeof name === 'string');
        const descriptor = Object.getOwnPropertyDescriptor(value, name);
        coldShape(descriptor && Object.hasOwn(descriptor, 'value') && descriptor.enumerable);
        const segment = isArray ? index : name, id = normalConfigurationChild(identity, isArray ? index : normalConfigurationProperty(name));
        children.push(id);
        const child = visit(descriptor.value, identity, segment, index, depth + 1);
        Object.defineProperty(copy, name, { value: child, enumerable: true, configurable: true, writable: true });
      }
      return copy;
    } finally { ancestors.delete(value); }
  };
  const copy = visit(input, null, null, 0, 0), encoded = JSON.stringify(copy); coldShape(typeof encoded === 'string');
  const bytes = Buffer.from(encoded); coldShape(bytes.length <= 262144);
  const validatedSha256 = createHash('sha256').update(bytes).digest('hex');
  return parseRecoveryColdNormalConfigurationProjection({ version: 1, profile: 'gaia-normal-config-complete-field-projection-v1',
    validatedSha256, cells, semanticSha256: normalConfigurationProjectionRoot(validatedSha256, cells) });
}
/** Shape/completeness/root verification only; caller-supplied hashes never mint original observation authority. */
function parseRecoveryColdNormalConfigurationProjection(input) {
  const root = coldRecord(input, ['version', 'profile', 'validatedSha256', 'cells', 'semanticSha256']);
  coldShape(root.version === 1 && root.profile === 'gaia-normal-config-complete-field-projection-v1');
  const validatedSha256 = coldSha(root.validatedSha256), cells = coldArray(root.cells, input => {
    const cell = coldRecord(input, ['identity', 'parent', 'propertySha256', 'ordinal', 'kind', 'valueBytes', 'valueSha256', 'children']);
    coldShape(cell.kind === 'object' || cell.kind === 'array' || cell.kind === 'null' || cell.kind === 'boolean' || cell.kind === 'number' || cell.kind === 'string');
    const value = { identity: coldSha(cell.identity), parent: cell.parent === null ? null : coldSha(cell.parent),
      propertySha256: cell.propertySha256 === null ? null : coldSha(cell.propertySha256), ordinal: coldInteger(cell.ordinal), kind: cell.kind,
      valueBytes: coldInteger(cell.valueBytes, 262144), valueSha256: cell.valueSha256 === null ? null : coldSha(cell.valueSha256),
      children: coldArray(cell.children, coldSha) };
    const container = value.kind === 'object' || value.kind === 'array';
    coldShape(container ? value.valueBytes === 0 && value.valueSha256 === null : value.valueSha256 !== null && value.children.length === 0);
    if (value.kind === 'null') coldShape(value.valueBytes === 4 && value.valueSha256 === normalConfigurationHash('GAIA-COLD-NORMAL-CONFIG-VALUE-1', null));
    if (value.kind === 'boolean') coldShape([true, false].some(actual => Buffer.byteLength(JSON.stringify(actual)) === value.valueBytes
      && normalConfigurationHash('GAIA-COLD-NORMAL-CONFIG-VALUE-1', actual) === value.valueSha256));
    if (value.kind === 'number') coldShape(value.valueBytes > 0);
    if (value.kind === 'string') coldShape(value.valueBytes >= 2);
    return value;
  });
  coldShape(cells.length > 0 && cells.length <= 65536); coldUnique(cells.map(cell => cell.identity));
  const byId = new Map(cells.map(cell => [cell.identity, cell])), order = [], visited = new Set();
  const visit = (id, parent, ordinal, depth) => {
    const cell = byId.get(id); coldShape(cell && !visited.has(id) && depth <= 128 && cell.parent === (parent?.identity ?? null) && cell.ordinal === ordinal);
    if (parent === null) coldShape(cell.propertySha256 === null && cell.identity === normalConfigurationChild(null, null) && cell.kind === 'object');
    else {
      coldShape(parent.kind === 'object' || parent.kind === 'array');
      coldShape(parent.kind === 'object' ? cell.propertySha256 !== null : cell.propertySha256 === null);
      coldShape(cell.identity === normalConfigurationChild(parent.identity, parent.kind === 'array' ? ordinal : cell.propertySha256));
    }
    visited.add(id); order.push(id); cell.children.forEach((child, index) => visit(child, cell, index, depth + 1));
  };
  visit(cells[0].identity, null, 0, 0); coldShape(order.length === cells.length && order.every((id, index) => id === cells[index].identity));
  const semanticSha256 = coldSha(root.semanticSha256); coldShape(semanticSha256 === normalConfigurationProjectionRoot(validatedSha256, cells));
  const result = { version: 1, profile: 'gaia-normal-config-complete-field-projection-v1', validatedSha256, cells, semanticSha256 };
  coldShape(Buffer.byteLength(JSON.stringify(result)) <= COLD_SOURCE_SECTION_LIMITS.slots); coldFreezeProjection(result); return result;
}

`;

/** Consume the SAME original nonroot child output; never reevaluate maintained configuration as root. */
export const COLD_NORMAL_RESULT_READER_SOURCE = String.raw`
function normalResultFileStat(stat) {
  return {dev:String(stat.dev),ino:String(stat.ino),mode:Number(stat.mode),uid:Number(stat.uid),gid:Number(stat.gid),
    nlink:Number(stat.nlink),size:String(stat.size),mtimeNs:String(stat.mtimeNs),ctimeNs:String(stat.ctimeNs)};
}
function normalResultNativeStat(value) {
  shape(value,['dev','ino','mode','uid','gid','nlink','size','mtimeNs','ctimeNs']);
  for(const key of ['dev','ino','size','mtimeNs','ctimeNs'])requireFixed(typeof value[key]==='string'&&/^(0|[1-9][0-9]*)$/.test(value[key]));
  requireFixed(value.mode===0o100600&&value.uid===0&&value.gid===0&&value.nlink===1);
  return value;
}
function normalResultBinding(begin, tool, evidence) {
  const normal=shape(evidence,['version','profile','descriptor','originalChild','acknowledgement','result']);
  requireFixed(normal.version===1&&normal.profile==='gaia-original-normal-configuration-native-result-v1'&&['source-Q','target-R'].includes(begin.purpose));
  const d=shape(normal.descriptor,['reference','value']),reference=shape(d.reference,['bytes','sha256']);
  natural(reference.bytes,131072);requireFixed(reference.bytes>0);sha(reference.sha256);
  const descriptor=normalChildDescriptor(d.value),descriptorRaw=Buffer.from(JSON.stringify(canonical(descriptor)));
  requireFixed(descriptorRaw.length===reference.bytes&&digest(descriptorRaw)===reference.sha256
    &&descriptor.purpose===begin.purpose&&descriptor.operationId===begin.projectionContext.operationId
    &&descriptor.sourceCutSha256===begin.sourceCutSha256&&descriptor.sourceImagesSha256===begin.sourceImagesSha256
    &&descriptor.actualNativeBirthBindingSha256===begin.actualNativeBindingSha256
    &&descriptor.toolProfile.sha256===descriptor.cleanReceiverProfile.runtime.toolProfileSha256
    &&descriptor.toolProfile.sha256===begin.toolProfileSha256
    &&descriptor.sourceRuntimeWrapper.sha256===begin.sourceDeploymentInput.sha256
    &&descriptor.sourceRuntimeWrapper.bytes===begin.sourceDeploymentInput.bytes
    &&tool.version===3&&descriptor.moduleCatalog.sha256===tool.normalConfiguration.catalog.sha256
    &&descriptor.moduleCatalog.bytes===tool.normalConfiguration.catalog.bytes);
  const child=shape(normal.originalChild,['pid','exitCode','argvSha256','stdout','stderr']);pid(child.pid);sha(child.argvSha256);
  requireFixed(child.exitCode===0);
  for(const key of ['stdout','stderr']){shape(child[key],['bytes','sha256']);natural(child[key].bytes,4096);sha(child[key].sha256);}
  requireFixed(child.stderr.bytes===0&&child.stderr.sha256===digest(Buffer.alloc(0)));
  const ack=shape(normal.acknowledgement,['version','profile','purpose','operationId','descriptorSha256','result','process','writerClose']);
  shape(ack.process,['pid','ppid']);shape(ack.writerClose,['entered','returned']);
  requireFixed(ack.version===1&&ack.profile==='gaia-original-normal-configuration-result-ack-v1'
    &&ack.purpose===descriptor.purpose&&ack.operationId===descriptor.operationId&&ack.descriptorSha256===reference.sha256
    &&ack.process.pid===child.pid&&ack.process.ppid===process.ppid&&ack.writerClose.entered===true&&ack.writerClose.returned===true);
  const ackBytes=Buffer.from(JSON.stringify(canonical(ack))+'\n');
  requireFixed(ackBytes.length<=4096&&ackBytes.length===child.stdout.bytes&&digest(ackBytes)===child.stdout.sha256);
  const result=shape(normal.result,['bytes','sha256','birth','current']);natural(result.bytes,1048576);requireFixed(result.bytes>0);sha(result.sha256);
  const birth=normalResultNativeStat(result.birth),current=normalResultNativeStat(result.current);
  requireFixed(birth.size==='0'&&current.size===String(result.bytes)
    &&['dev','ino','mode','uid','gid','nlink'].every(key=>birth[key]===current[key])
    &&JSON.stringify(canonical(ack.result))===JSON.stringify(canonical(result)));
  return {descriptor,descriptorSha256:reference.sha256,child,ack,result};
}
function normalResultData(bytes, accepted, begin, sourceOriginal, originalExecution) {
  const value=normalChildStrictJson(bytes);
  shape(value,['version','profile','purpose','operationId','sourceImagesSha256','sourceCutSha256','actualNativeBirthBindingSha256',
    'toolProfileSha256','moduleCatalogSha256','sourceRuntimeWrapperSha256','credentialQualificationSha256','executionInputSha256',
    'validated','validatedSha256','normalEnvironment','executionEnvironment','actualProcess']);
  const d=accepted.descriptor;
  requireFixed(value.version===2&&value.profile==='gaia-original-normal-configuration-result-v2'&&value.purpose===begin.purpose&&value.purpose===d.purpose
    &&value.operationId===begin.projectionContext.operationId&&value.sourceImagesSha256===begin.sourceImagesSha256&&value.sourceCutSha256===begin.sourceCutSha256
    &&value.actualNativeBirthBindingSha256===begin.actualNativeBindingSha256
    &&value.toolProfileSha256===d.toolProfile.sha256&&value.moduleCatalogSha256===d.moduleCatalog.sha256
    &&value.sourceRuntimeWrapperSha256===d.sourceRuntimeWrapper.sha256&&value.credentialQualificationSha256===d.credentialQualification.sha256
    &&value.executionInputSha256===d.executionInput.sha256&&digest(Buffer.from(JSON.stringify(value.validated)))===sha(value.validatedSha256)
    &&Buffer.from(JSON.stringify(value)+'\n').equals(bytes));
  const actual=shape(value.actualProcess,['pid','ppid','executable','argv','execArgv','platform','nodeVersion','credentials','native','mountNamespaceId','lsmLabel','kernel',...(d.version===2?['receiverLaunch']:[])]);
  requireFixed(actual.pid===accepted.child.pid&&actual.ppid===accepted.ack.process.ppid&&actual.ppid===process.ppid
    &&actual.executable==='/opt/gaia/node/bin/node'&&actual.platform==='linux'&&actual.nodeVersion==='v24.22.1'
    &&actual.mountNamespaceId===d.view.mountNamespaceId&&actual.mountNamespaceId!==require('node:fs').readlinkSync('/proc/self/ns/mnt')
    &&Array.isArray(actual.argv)&&actual.argv.length>=12&&actual.argv.length<=523
    &&actual.argv[0]===actual.executable&&actual.argv[1]==='/opt/gaia-recovery/collector/current.cjs'&&actual.argv[2]==='--original-normal-configuration'
    &&actual.argv.slice(3).every(fd=>typeof fd==='string'&&/^[1-9][0-9]*$/.test(fd)&&Number.isSafeInteger(Number(fd))&&Number(fd)>=3)
    &&new Set(actual.argv.slice(3)).size===actual.argv.length-3);
  const source=originalExecution;
  const original=sourceOriginal.original.backend.record,sourceBackendRecordSha256=digest(Buffer.from(JSON.stringify(original)+'\n'));
  requireFixed(original&&Array.isArray(original.environment),'COLD_ORIGINAL_FIRST_LOAD_ENVIRONMENT_REQUIRED');
  requireFixed(source&&source.process&&source.validatedSha256,'COLD_PURPOSE_SPECIFIC_ORIGINAL_EXECUTION_REQUIRED');
  requireFixed(JSON.stringify(actual.credentials)===JSON.stringify(source.process.credentials)
    &&JSON.stringify(actual.execArgv)===JSON.stringify(source.process.execArgv)
    &&JSON.stringify(value.validated)===JSON.stringify(source.validated)&&value.validatedSha256===source.validatedSha256);
  const native=shape(actual.native,['uid','gid','groups','capEffective','capPermitted','capInheritable','capAmbient','noNewPrivs','seccomp','seccompFilters']);
  requireFixed(Array.isArray(native.uid)&&native.uid.length===4&&native.uid.every(uid=>uid===actual.credentials.uid)
    &&Array.isArray(native.gid)&&native.gid.length===4&&native.gid.every(gid=>gid===actual.credentials.gid)
    &&Array.isArray(native.groups)&&native.groups.length<=4096&&native.groups.every(gid=>Number.isSafeInteger(gid)&&gid>=0&&gid<=4294967295)
    &&['capEffective','capPermitted','capInheritable','capAmbient'].every(key=>native[key]==='0000000000000000')
    &&native.noNewPrivs===1&&(d.version===2?native.seccomp===2&&native.seccompFilters===d.receiverLaunch.seccomp.filters:native.seccomp===0&&native.seccompFilters===0));
  if(d.version===2)requireOriginalNormalReceiverResult(actual.receiverLaunch,d,native,actual.ppid);
  shape(actual.kernel,['release','version']);text(actual.kernel.release,256);text(actual.kernel.version,4096);text(actual.lsmLabel,4096);
  // Both vectors are separately bound: Q's public logical projection is genuine H FIRST-load
  // DATA, while actual Q pre/post samples prove the physical observer environment. R is its
  // independently derived current phase, never H's execution environment.
  const expectedNormal=projectRecoveryColdNormalEnvironment(begin.purpose==='source-Q'?original.environment:source.environment,sourceBackendRecordSha256);
  const expectedActual=projectRecoveryColdNormalEnvironment(source.environment,sourceBackendRecordSha256);
  requireFixed(JSON.stringify(value.normalEnvironment)===JSON.stringify(expectedNormal),'COLD_COMPLETE_NORMAL_ENVIRONMENT_PROJECTION_DIFFERS');
  const sampled=shape(value.executionEnvironment,['version','profile','sourceBackendRecordSha256','inputEnvironmentSha256','beforeSha256','afterSha256','projectionSha256']);
  const expectedEnvironmentSha256=digest(Buffer.from(JSON.stringify(source.environment)));
  requireFixed(sampled.version===1&&sampled.profile==='gaia-original-normal-environment-sampling-v1'
    &&sampled.sourceBackendRecordSha256===sourceBackendRecordSha256&&sampled.inputEnvironmentSha256===expectedEnvironmentSha256
    &&sampled.beforeSha256===expectedEnvironmentSha256&&sampled.afterSha256===expectedEnvironmentSha256
    &&sampled.projectionSha256===expectedActual.semanticSha256,'COLD_ACTUAL_ORIGINAL_ENVIRONMENT_SAMPLING_DIFFERS');
  // Full raw-group/LSM/profile/ancestor checks are performed by the SAME actual child/native parent;
  // this bound result corroborates that retained owner, never reconstructs permissions as root.
  return value;
}
function readOriginalNormalResultFD(number, accepted) {
  const native=require('node:fs');
  requireFixed(typeof number==='string'&&/^[1-9][0-9]*$/.test(number));const fd=Number(number);natural(fd,2147483647);requireFixed(fd>=3);
  if(!lifetime.inheritedFiles)lifetime.inheritedFiles=[];
  requireFixed(!lifetime.inheritedFiles.some(record=>record.fd===fd),'COLD_ORIGINAL_NORMAL_RESULT_FD_ALREADY_RETAINED');
  const record={fd,entered:true,returned:false,closeEntered:false,closeReturned:false,closePromise:undefined};
  lifetime.inheritedFiles.push(record);
  const before=native.fstatSync(fd,{bigint:true});record.original=before;
  requireFixed(before.isFile()&&JSON.stringify(normalResultFileStat(before))===JSON.stringify(accepted.result.current));
  const fdinfo=native.readFileSync('/proc/self/fdinfo/'+fd,'utf8');requireFixed(Buffer.byteLength(fdinfo)<=65536);
  const flag=fdinfo.split('\n').filter(line=>line.startsWith('flags:'));requireFixed(flag.length===1&&/^flags:\s+[0-7]+$/.test(flag[0])
    &&(BigInt('0o'+flag[0].split(/\s+/)[1])&3n)===0n,'COLD_ORIGINAL_NORMAL_RESULT_READONLY_FD_REQUIRED');
  const bytes=Buffer.alloc(accepted.result.bytes);let offset=0;
  while(offset<bytes.length){const count=native.readSync(fd,bytes,offset,bytes.length-offset,offset);requireFixed(count>0);offset+=count;}
  requireFixed(native.readSync(fd,Buffer.alloc(1),0,1,offset)===0&&digest(bytes)===accepted.result.sha256
    &&identity(native.fstatSync(fd,{bigint:true}))===identity(before));
  record.returned=true;return {record,bytes,accepted};
}
function recheckOriginalNormalResultFD(held) {
  requireFixed(held.record.returned&&!held.record.closeEntered&&!held.record.closeReturned);
  const native=require('node:fs'),before=native.fstatSync(held.record.fd,{bigint:true});
  requireFixed(identity(before)===identity(held.record.original));
  if(held.executionFile){
    const input=held.executionFile;
    requireFixed(identity(native.fstatSync(input.file.fd,{bigint:true}))===identity(input.original)
      &&identity(native.lstatSync(input.path,{bigint:true}))===identity(input.original));
    const actual=Buffer.alloc(input.bytes.length);let position=0;
    while(position<actual.length){const count=native.readSync(input.file.fd,actual,position,actual.length-position,position);requireFixed(count>0);position+=count;}
    requireFixed(actual.equals(input.bytes)&&native.readSync(input.file.fd,Buffer.alloc(1),0,1,position)===0
      &&identity(native.fstatSync(input.file.fd,{bigint:true}))===identity(input.original));
  }
  const bytes=Buffer.alloc(held.bytes.length);let offset=0;
  while(offset<bytes.length){const count=native.readSync(held.record.fd,bytes,offset,bytes.length-offset,offset);requireFixed(count>0);offset+=count;}
  requireFixed(bytes.equals(held.bytes)&&native.readSync(held.record.fd,Buffer.alloc(1),0,1,offset)===0
    &&identity(native.fstatSync(held.record.fd,{bigint:true}))===identity(before));
}
async function closeOriginalNormalResultFD(held) {
  const record=held.record;
  if(record.closeEntered){requireFixed(record.closePromise!==undefined);await record.closePromise;return;}
  recheckOriginalNormalResultFD(held);record.closeEntered=true;
  record.closePromise=new Promise((resolve,reject)=>require('node:fs').close(record.fd,error=>{
    if(error!==null&&error!==undefined){first(error);reject(error);}else{record.closeReturned=true;resolve();}
  }));lifetime.attempts.push(record.closePromise);await record.closePromise;
}
function parseOriginalNormalExecutionFile(bytes,descriptor) {
  requireFixed(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=1048576
    &&bytes.length===descriptor.executionInput.bytes&&digest(bytes)===descriptor.executionInput.sha256
    &&(descriptor.purpose==='target-R'?descriptor.executionInput.origin==='recipient-derived':descriptor.purpose==='source-Q'&&descriptor.executionInput.origin==='source-original'));
  const value=normalChildStrictJson(bytes);requireFixed(Buffer.from(JSON.stringify(value)+'\n').equals(bytes));
  const result=normalExecutionRecord(value);
  if(descriptor.purpose==='source-Q')requireFixed(result.version===2&&result.profile==='gaia-original-source-normal-execution-v2');
  return result;
}
async function readOriginalNormalConfigurationResult(begin,tool,evidence,sourceOriginal,inherited = undefined) {
  const accepted=normalResultBinding(begin,tool,evidence);requireFixed(accepted.descriptor.version===2,'COLD_ORIGINAL_FIXED_LAUNCH_RESULT_REQUIRED');
  let held;
  if(inherited===undefined)held=readOriginalNormalResultFD(process.env.GAIA_COLD_NORMAL_RESULT_FD,accepted);
  else{requireFixed(inherited.bytes&&inherited.original&&!inherited.closeEntered&&!inherited.closed
    &&JSON.stringify(normalResultFileStat(inherited.original))===JSON.stringify(accepted.result.current)
    &&inherited.bytes.length===accepted.result.bytes&&digest(inherited.bytes)===accepted.result.sha256);
    inherited.returned=true;held={record:inherited,bytes:inherited.bytes,accepted};}
  normalChildUUID(begin.projectionContext.operationId);
  const path=begin.purpose==='source-Q'?'/run/gaia-recovery/original-normal-execution-input.json'
    :'/run/gaia-recovery/private/'+begin.projectionContext.operationId+'/recipient-execution.json';
  const input=await protectedFile(path,1048576,accepted.descriptor.executionInput.sha256);held.executionFile=input;
  requireFixed((input.original.mode&0o777n)===0o400n);
  const execution=parseOriginalNormalExecutionFile(input.bytes,accepted.descriptor);
  if(begin.purpose==='source-Q'){
    const original=normalExecutionFromOriginalRecord(sourceOriginal.original.backend.record);
    requireFixed(JSON.stringify(execution.loaderEnvironment)===JSON.stringify(original.environment)
      &&execution.originalRecordSha256===digest(Buffer.from(JSON.stringify(sourceOriginal.original.backend.record)+'\n')));
    for(const name of ['origin','process','cwd','loadOptions','originalObjectInput','validated','validatedSha256'])
      requireFixed(JSON.stringify(execution[name])===JSON.stringify(original[name]));
    requireOriginalConfigurationPhaseEnvironment(execution.environment,execution.loaderEnvironment,accepted.descriptor);
  }
  held.value=normalResultData(held.bytes,accepted,begin,sourceOriginal,execution);
  // The raw validated tree and environment stay private. Only complete commitments leave.
  held.projection=projectRecoveryColdNormalConfiguration(held.value.validated);
  held.normalEnvironment=held.value.normalEnvironment;recheckOriginalNormalResultFD(held);return held;
}
`;

/** Pure byte-snapshot adapter. It cannot open, close, mutate or name a live host filesystem. */
export const COLD_ORIGINAL_RUNTIME_INPUT_SOURCE = String.raw`
function originalRuntimeJson(bytes) {
  requireFixed(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=262144);
  const decoded=new TextDecoder('utf-8',{fatal:true}).decode(bytes),value=JSON.parse(decoded);
  requireFixed(Buffer.from(JSON.stringify(value)+'\n').equals(bytes),'COLD_ORIGINAL_RUNTIME_EXACT_BYTES_REQUIRED');return value;
}
function originalAuthorityInput(value) {
  shape(value,['reference','bytes','original']);shape(value.reference,['path','sha256']);
  text(value.reference.path,4096);requireFixed(value.reference.path.startsWith('/')&&!value.reference.path.includes('\\')
    &&value.reference.path.slice(1).split('/').every(part=>part&&part!=='.'&&part!=='..'));sha(value.reference.sha256);
  natural(value.bytes,262144);requireFixed(value.bytes>0);
  const native=shape(value.original,['dev','ino','ctimeNs','mtimeNs','uid','gid','mode','nlink']);
  for(const name of['dev','ino','ctimeNs','mtimeNs'])requireFixed(typeof native[name]==='string'&&/^(0|[1-9][0-9]{0,29})$/.test(native[name]));
  requireFixed(native.uid===0&&native.gid===0&&native.mode===256&&native.nlink===1);return value;
}
function originalBackendCredentials(value,platform) {
  shape(value,['availability','platform','uid','euid','gid','egid','groups']);
  requireFixed(value.platform===platform);
  if(value.availability==='unavailable'){
    requireFixed(['uid','euid','gid','egid','groups'].every(name=>value[name]===null));return value;
  }
  requireFixed(value.availability==='observed'&&platform==='linux'&&Array.isArray(value.groups)&&value.groups.length<=4096);
  for(const name of['uid','euid','gid','egid'])natural(value[name],4294967295);
  const groups=new Set();for(const group of value.groups){natural(group,4294967295);requireFixed(!groups.has(group));groups.add(group);}
  return value;
}
function originalBackendRuntimeRecord(value) {
  shape(value,['version','profile','loadOrdinal','factory','origin','process','cwd','environment','loadOptions','originalObjectInput','validated','validatedSha256']);
  requireFixed(value.version===1&&value.profile==='gaia-actual-normal-configuration-v1');natural(value.loadOrdinal,Number.MAX_SAFE_INTEGER);requireFixed(value.loadOrdinal>0);
  requireFixed(['createConfig','createConfigService','loadConfigObjectFromFiles','createConfigFromFiles','createConfigServiceFromFiles'].includes(value.factory)
    &&['files','object'].includes(value.origin));
  const process=shape(value.process,['pid','ppid','executable','argv','execArgv','platform','nodeVersion','credentials']);
  requireFixed(Array.isArray(process.execArgv)&&process.execArgv.length<=4096&&process.execArgv.every(argument=>typeof argument==='string'));
  originalBackendCredentials(process.credentials,process.platform);
  natural(process.pid,2147483647);natural(process.ppid,2147483647);requireFixed(process.pid>0);text(process.executable,4096);text(process.platform,64);text(process.nodeVersion,64);
  requireFixed(Array.isArray(process.argv)&&process.argv.length<=4096&&process.argv.every(argument=>typeof argument==='string'));
  text(value.cwd,4096);requireFixed(Array.isArray(value.environment)&&value.environment.length<=65536);const names=new Set();
  for(const variable of value.environment){shape(variable,['name','value']);requireFixed(typeof variable.name==='string'&&variable.name.length>0
    &&!variable.name.includes('=')&&!variable.name.includes('\0')&&typeof variable.value==='string'&&!names.has(variable.name));names.add(variable.name);}
  requireFixed(value.validated!==null&&typeof value.validated==='object'&&!Array.isArray(value.validated));
  requireFixed(digest(Buffer.from(JSON.stringify(value.validated)))===sha(value.validatedSha256));
  return value;
}
function originalFilesystemNamespace(value) {
  shape(value,['profile','mountNamespaceId','bindings']);
  requireFixed(value.profile==='gaia-original-source-filesystem-namespace-v1'&&typeof value.mountNamespaceId==='string'
    &&/^mnt:\[[1-9][0-9]{0,29}\]$/.test(value.mountNamespaceId)&&Array.isArray(value.bindings)&&value.bindings.length>0&&value.bindings.length<=128);
  const named=(value,absolute)=>{
    requireFixed(typeof value==='string'&&Buffer.byteLength(value)<=4096&&!value.includes('\\')
      &&![...value].some(character=>{const code=character.charCodeAt(0);return code<=31||code===127;}));
    if(absolute){requireFixed(value.startsWith('/'));if(value==='/')return value;}
    else if(value==='')return value;
    requireFixed((absolute?value.slice(1):value).split('/').every(part=>part&&part!=='.'&&part!=='..')&&(absolute||!value.startsWith('/')));return value;
  };
  let previous;
  for(const binding of value.bindings){shape(binding,['originalPrefix','rootOrdinal','relativePrefix','filesystemUuid']);
    named(binding.originalPrefix,true);named(binding.relativePrefix,false);natural(binding.rootOrdinal,15);
    requireFixed(typeof binding.filesystemUuid==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(binding.filesystemUuid)
      &&(previous===undefined||Buffer.compare(Buffer.from(previous),Buffer.from(binding.originalPrefix))<0));previous=binding.originalPrefix;
  }
  return value;
}
function originalConfigurationSourceLocation(namespace,layout,absolute) {
  originalFilesystemNamespace(namespace);
  requireFixed(typeof absolute==='string'&&absolute.startsWith('/')&&require('node:path').posix.resolve(absolute)===absolute
    &&!absolute.includes('\\')&&![...absolute].some(character=>{const code=character.charCodeAt(0);return code<=31||code===127;}));
  const matches=namespace.bindings.filter(binding=>binding.originalPrefix==='/'||absolute===binding.originalPrefix||absolute.startsWith(binding.originalPrefix+'/'))
    .sort((a,b)=>b.originalPrefix.length-a.originalPrefix.length);
  requireFixed(matches.length>0,'COLD_ORIGINAL_CONFIG_PATH_UNCOVERED');const binding=matches[0];
  const root=layout.roots.find(root=>root.ordinal===binding.rootOrdinal);
  requireFixed(root&&root.filesystemUuid===binding.filesystemUuid&&['source-full','quarantine-original'].includes(root.scope),
    'COLD_ORIGINAL_CONFIG_FILESYSTEM_BINDING_DIFFERS');
  const remainder=absolute.slice(binding.originalPrefix.length),suffix=binding.originalPrefix==='/'?absolute.slice(1)
    :remainder.startsWith('/')?remainder.slice(1):remainder;
  const relative=[binding.relativePrefix,suffix].filter(Boolean).join('/');
  requireFixed(relative.split('/').every(part=>part!=='.'&&part!=='..')&&!relative.startsWith('/'));
  // This is only a path/namespace projection. Actual private original FD ownership is required
  // separately before a maintained-loader read; the returned root object is never a capability.
  return {root,relativePath:relative};
}
function originalPostgresConfigurationClosure(pg) {
  requireFixed(Array.isArray(pg.files)&&pg.files.length<=4096&&Array.isArray(pg.directories)&&pg.directories.length<=4096
    &&Array.isArray(pg.includes)&&pg.includes.length<=4096);
  const path=value=>{text(value,4096);requireFixed(!value.startsWith('/')&&!value.includes('\\')
    &&value.split('/').every(part=>part&&part!=='.'&&part!=='..')
    &&![...value].some(character=>{const code=character.charCodeAt(0);return code<=31||code===127;}));return value;};
  const root=value=>{natural(value,15);return value;},key=value=>String(value.rootOrdinal)+'\0'+value.relativePath;
  const compare=(a,b)=>a.rootOrdinal-b.rootOrdinal||Buffer.compare(Buffer.from(a.relativePath),Buffer.from(b.relativePath));
  const attributes=['filesystemUuid','inode','mtimeNs','ctimeNs','uid','gid','mode','nlink'];
  const native=value=>{
    requireFixed(typeof value.present==='boolean');
    if(!value.present){for(const name of attributes)requireFixed(value[name]===null);return;}
    requireFixed(typeof value.filesystemUuid==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.filesystemUuid));
    for(const name of['inode','mtimeNs','ctimeNs'])requireFixed(typeof value[name]==='string'&&/^(0|[1-9][0-9]*)$/.test(value[name]));
    natural(value.uid,4294967295);natural(value.gid,4294967295);natural(value.mode,4095);natural(value.nlink,Number.MAX_SAFE_INTEGER);requireFixed(value.nlink>0);
  };
  const files=new Map(),directories=new Map(),referenced=new Set(),usedDirectories=new Set(),roles=new Map();let previous;
  for(const file of pg.files){
    shape(file,['rootOrdinal','relativePath','role','present','filesystemUuid','inode','mtimeNs','ctimeNs','uid','gid','mode','nlink','bytes','sha256']);
    root(file.rootOrdinal);path(file.relativePath);native(file);natural(file.bytes,Number.MAX_SAFE_INTEGER);
    requireFixed(['postgresql-main','postgresql-auto','postgresql-hba','postgresql-ident','postgresql-include'].includes(file.role)
      &&(!previous||compare(previous,file)<0));previous=file;
    if(file.present)sha(file.sha256);else requireFixed(file.bytes===0&&file.sha256===null);
    requireFixed(!files.has(key(file)));files.set(key(file),file);
    if(file.role!=='postgresql-include'){requireFixed(!roles.has(file.role));roles.set(file.role,file);}
  }
  requireFixed(roles.size===4);
  previous=undefined;
  for(const directory of pg.directories){
    shape(directory,['rootOrdinal','relativePath','present','filesystemUuid','inode','mtimeNs','ctimeNs','uid','gid','mode','nlink','entries','selectedFiles']);
    root(directory.rootOrdinal);path(directory.relativePath);native(directory);
    requireFixed((!previous||compare(previous,directory)<0)&&!files.has(key(directory)));previous=directory;
    requireFixed(Array.isArray(directory.entries)&&directory.entries.length<=4096&&Array.isArray(directory.selectedFiles)&&directory.selectedFiles.length<=4096);const entries=new Map();let priorName;
    for(const entry of directory.entries){shape(entry,['name','kind']);text(entry.name,4096);
      requireFixed(entry.name!=='.'&&entry.name!=='..'&&!entry.name.includes('/')&&!entry.name.includes('\\')
        &&![...entry.name].some(character=>{const code=character.charCodeAt(0);return code<=31||code===127;})
        &&['regular','directory','symlink','special'].includes(entry.kind)
        &&(priorName===undefined||Buffer.compare(Buffer.from(priorName),Buffer.from(entry.name))<0));
      priorName=entry.name;entries.set(entry.name,entry.kind);
    }
    const selected=new Set();for(const name of directory.selectedFiles){requireFixed(typeof name==='string'&&!selected.has(name)&&entries.get(name)==='regular');selected.add(name);
      const id=String(directory.rootOrdinal)+'\0'+directory.relativePath+'/'+name,file=files.get(id);
      requireFixed(file&&file.present&&file.role==='postgresql-include');referenced.add(id);
    }
    if(!directory.present)requireFixed(directory.entries.length===0&&directory.selectedFiles.length===0);
    directories.set(key(directory),directory);
  }
  const edges=new Set();
  for(const edge of pg.includes){
    shape(edge,['fromRootOrdinal','fromRelativePath','kind','targetRootOrdinal','targetRelativePath','ordinal','present']);
    root(edge.fromRootOrdinal);root(edge.targetRootOrdinal);path(edge.fromRelativePath);path(edge.targetRelativePath);natural(edge.ordinal,Number.MAX_SAFE_INTEGER);
    requireFixed(['include','include_if_exists','include_dir'].includes(edge.kind)&&typeof edge.present==='boolean');
    const from=String(edge.fromRootOrdinal)+'\0'+edge.fromRelativePath,target=String(edge.targetRootOrdinal)+'\0'+edge.targetRelativePath;
    requireFixed(files.get(from)?.present&&!edges.has(from+'\0'+edge.ordinal));edges.add(from+'\0'+edge.ordinal);
    if(edge.kind==='include_dir'){
      const directory=directories.get(target);requireFixed(directory&&directory.present===edge.present);usedDirectories.add(target);
    }else{
      const file=files.get(target);requireFixed(file&&file.present===edge.present
        &&(edge.kind==='include_if_exists'||edge.present));referenced.add(target);
    }
  }
  requireFixed([...files].every(([id,file])=>file.role!=='postgresql-include'||referenced.has(id))
    &&[...directories.keys()].every(id=>usedDirectories.has(id)),'COLD_ORIGINAL_PG_INCLUDE_CLOSURE_REFUSED');
  const visiting=new Set(),visited=new Set();
  const visit=(id,depth)=>{
    requireFixed(depth<=32&&!visiting.has(id),'COLD_ORIGINAL_PG_INCLUDE_CYCLE');if(visited.has(id))return;
    visiting.add(id);
    for(const edge of pg.includes.filter(edge=>String(edge.fromRootOrdinal)+'\0'+edge.fromRelativePath===id&&edge.present)){
      const target=String(edge.targetRootOrdinal)+'\0'+edge.targetRelativePath;
      if(edge.kind==='include_dir')for(const name of directories.get(target).selectedFiles)visit(target+'/'+name,depth+1);
      else visit(target,depth+1);
    }
    visiting.delete(id);visited.add(id);
  };
  for(const [id,file]of files)if(file.present&&file.role!=='postgresql-include')visit(id,0);
  requireFixed([...files].every(([id,file])=>!file.present||visited.has(id)),'COLD_UNREACHABLE_ORIGINAL_PG_INCLUDE');
  return pg;
}
function originalSourceExecutionContext(value,record,service){
 shape(value,['version','profile','backendRecordSha256','unit','bootId','invocationId','controlGroup','systemdExecTask','nodeTask','stdout','stderr','journal']);
 requireFixed(value.version===1&&value.profile==='gaia-qualified-original-backend-environment-context-v1'
  &&value.backendRecordSha256===digest(Buffer.from(JSON.stringify(record)+'\n'))&&value.unit===service.serviceId&&value.bootId===service.processBootId
  &&value.invocationId===service.invocationId&&Buffer.byteLength(JSON.stringify(value)+'\n')<=16384);
 requireFixed(typeof value.controlGroup==='string'&&Buffer.byteLength(value.controlGroup)<=4096&&value.controlGroup.startsWith('/')
  &&!value.controlGroup.includes('\\')&&!value.controlGroup.includes('\0')&&value.controlGroup.split('/').slice(1).every(part=>part&&part!=='.'&&part!=='..')
  &&value.controlGroup.split('/').at(-1)===service.serviceId);
 for(const task of [value.systemdExecTask,value.nodeTask]){shape(task,['pid','startTimeTicks']);
  requireFixed(task.pid===record.process.pid&&task.pid===service.processId&&task.startTimeTicks===service.processStartTicks);}
 for(const stream of [value.stdout,value.stderr]){shape(stream,['kind','dev','ino']);requireFixed(['pipe','journal','other'].includes(stream.kind)
  &&/^(0|[1-9][0-9]{0,29})$/.test(stream.dev)&&/^(0|[1-9][0-9]{0,29})$/.test(stream.ino));}
 if(value.journal!==null){shape(value.journal,['descriptor','dev','ino']);requireFixed(['stdout','stderr'].includes(value.journal.descriptor));
  const stream=value.journal.descriptor==='stderr'?value.stderr:value.stdout;requireFixed(stream.kind==='journal'&&stream.dev===value.journal.dev
   &&stream.ino===value.journal.ino&&(value.stderr.kind!=='journal'||value.journal.descriptor==='stderr'));
 }else requireFixed(value.stdout.kind!=='journal'&&value.stderr.kind!=='journal');
 const env=new Map(record.environment.map(row=>[row.name,row.value]));requireFixed(env.get('INVOCATION_ID')===value.invocationId
  &&env.get('SYSTEMD_EXEC_PID')===String(value.systemdExecTask.pid)&&(env.get('JOURNAL_STREAM')===undefined?value.journal===null:
   value.journal!==null&&env.get('JOURNAL_STREAM')===value.journal.dev+':'+value.journal.ino));return value;
}
function originalSourceRuntimeRecord(value) {
  shape(value,['version','profile','deploymentId','sourceVmId','sourceDatabaseProfile','backend','postgres']);
  const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
  requireFixed((value.version===1&&value.profile==='gaia-original-source-runtime-input-v1'||value.version===2&&value.profile==='gaia-original-source-runtime-input-v2')&&uuid(value.deploymentId)&&uuid(value.sourceVmId)
    &&value.sourceDatabaseProfile==='trusted-source-authenticated-backup-v1');
  shape(value.backend,['service','record','filesystemNamespace','permissionQualifier','ancestorContext',...(value.version===2?['executionContext']:[])]);originalBackendRuntimeRecord(value.backend.record);
  for(const name of ['permissionQualifier','ancestorContext']){originalAuthorityInput(value.backend[name]);requireFixed(value.backend[name].bytes<=65536);}
  originalFilesystemNamespace(value.backend.filesystemNamespace);
  const service=shape(value.backend.service,['machineId','computerId','assignmentGeneration','serviceId','instanceId','invocationId','processBootId','processStartTicks',
    'processId','sourceReleaseSha256','executableSha256','producerSourceSha256','producerCompiledSha256']);
  requireFixed(uuid(service.machineId)&&uuid(service.computerId)&&uuid(service.processBootId));
  text(service.serviceId,4096);text(service.instanceId,4096);requireFixed(typeof service.invocationId==='string'&&/^[a-f0-9]{32}$/.test(service.invocationId));
  requireFixed(typeof service.processStartTicks==='string'&&/^(0|[1-9][0-9]*)$/.test(service.processStartTicks));
  natural(service.assignmentGeneration,2147483647);natural(service.processId,2147483647);
  requireFixed(service.assignmentGeneration>0&&service.processId>0&&service.processId===value.backend.record.process.pid&&value.backend.record.process.platform==='linux');
  for(const name of['sourceReleaseSha256','executableSha256','producerSourceSha256','producerCompiledSha256'])sha(service[name]);
  if(value.version===2)originalSourceExecutionContext(value.backend.executionContext,value.backend.record,service);
  const pg=shape(value.postgres,['profile','toolProfileSha256','schemaProfileSha256','qualification','files','directories','includes']);
  requireFixed(pg.profile==='independently-approved-original-postgres-configuration-v1');sha(pg.toolProfileSha256);sha(pg.schemaProfileSha256);
  const qualification=shape(pg.qualification,['profile','postgresBuildSha256','parserProfileSha256','configurationSha256','maxIdentifierLength','input']);
  requireFixed(qualification.profile==='gaia-qualified-original-postgres-configuration-v1'&&qualification.maxIdentifierLength===63);
  for(const name of['postgresBuildSha256','parserProfileSha256','configurationSha256'])sha(qualification[name]);originalAuthorityInput(qualification.input);
  originalPostgresConfigurationClosure(pg);
  const configuration=Buffer.from(JSON.stringify(canonical({files:pg.files,directories:pg.directories,includes:pg.includes})));
  requireFixed(configuration.length<=262144&&digest(configuration)===qualification.configurationSha256,'COLD_ORIGINAL_PG_CONFIGURATION_DIGEST_DIFFERS');
  return value;
}
function decodeOriginalSourceRuntimeWrapper(bytes,begin) {
  const wrapper=originalRuntimeJson(bytes);
  shape(wrapper,['version','profile','purpose','operationId','sourceCutSha256','sourceImagesSha256','actualNativeBirthBindingSha256',
    'originalInputReference','originalInputSha256','originalInputBytes','privateOriginalInput']);
  requireFixed(wrapper.version===1&&wrapper.profile==='gaia-original-source-runtime-wrapper-v1'&&wrapper.purpose===begin.purpose
    &&wrapper.operationId===begin.projectionContext.operationId&&wrapper.sourceCutSha256===begin.sourceCutSha256
    &&wrapper.sourceImagesSha256===begin.sourceImagesSha256&&wrapper.actualNativeBirthBindingSha256===begin.actualNativeBindingSha256);
  const reference=originalAuthorityInput(wrapper.originalInputReference);natural(wrapper.originalInputBytes,262144);requireFixed(wrapper.originalInputBytes>0);
  requireFixed(typeof wrapper.privateOriginalInput==='string');const originalBytes=Buffer.from(wrapper.privateOriginalInput,'base64');
  requireFixed(originalBytes.toString('base64')===wrapper.privateOriginalInput&&originalBytes.length===wrapper.originalInputBytes
    &&reference.bytes===originalBytes.length&&digest(originalBytes)===sha(wrapper.originalInputSha256)&&reference.reference.sha256===wrapper.originalInputSha256);
  const original=originalSourceRuntimeRecord(originalRuntimeJson(originalBytes));
  requireFixed(original.backend.service.machineId===begin.projectionContext.sourceMachineId&&original.backend.service.computerId===begin.projectionContext.computerId);
  const ordered={version:1,profile:'gaia-original-source-runtime-wrapper-v1',purpose:wrapper.purpose,operationId:wrapper.operationId,
    sourceCutSha256:wrapper.sourceCutSha256,sourceImagesSha256:wrapper.sourceImagesSha256,actualNativeBirthBindingSha256:wrapper.actualNativeBirthBindingSha256,
    originalInputReference:reference,originalInputSha256:wrapper.originalInputSha256,originalInputBytes:wrapper.originalInputBytes,privateOriginalInput:wrapper.privateOriginalInput};
  requireFixed(Buffer.from(JSON.stringify(ordered)+'\n').equals(bytes),'COLD_SOURCE_RUNTIME_WRAPPER_ORDER_REQUIRED');
  return {wrapper,original,originalBytes};
}
async function readOriginalSourceRuntimeInput(begin) {
  const reference=shape(begin.sourceDeploymentInput,['profile','sha256','bytes']);
  requireFixed(reference.profile==='gaia-original-source-runtime-wrapper-v1');natural(reference.bytes,262144);requireFixed(reference.bytes>0);sha(reference.sha256);
  const held=await protectedFile('/run/gaia-recovery/original-backend-deployment-input.json',reference.bytes,reference.sha256);
  requireFixed(held.bytes.length===reference.bytes&&held.original.uid===0n&&held.original.gid===0n&&(held.original.mode&0o7777n)===0o400n);
  const decoded=decodeOriginalSourceRuntimeWrapper(held.bytes,begin);
  // A-side native/control admission establishes independent approval BEFORE engine startup. This
  // actual held guest file only corroborates its exact current bytes/birth; it cannot mint approval.
  return {held,...decoded};
}
`;

/** Fixed module-format adapter over clean held code. No source bytes or credentials are interpolated into executable code. */
export const COLD_NORMAL_CONFIGURATION_GRAPH_SOURCE = String.raw`
function normalExecutionRecord(value) {
  const sourcePhase=Object.hasOwn(value,'version');
  shape(value,[...(sourcePhase?['version','profile']:[]),'origin','process','cwd','environment',...(sourcePhase?['loaderEnvironment']:[]),
    'loadOptions','originalObjectInput','validated','validatedSha256',...(sourcePhase?['originalRecordSha256','phaseObservationSha256']:[])]);
  if(sourcePhase){requireFixed(value.version===2&&value.profile==='gaia-original-source-normal-execution-v2');
    sha(value.originalRecordSha256);sha(value.phaseObservationSha256);}

  requireFixed(['files','object'].includes(value.origin));shape(value.process,['platform','argv','execArgv','credentials']);
  requireFixed(Array.isArray(value.process.execArgv)&&(value.process.execArgv.length===0
    ||value.process.execArgv.length===1&&value.process.execArgv[0]==='--expose-gc'),'COLD_UNSUPPORTED_ORIGINAL_NODE_FLAGS');
  requireFixed(value.process.platform==='linux'&&Array.isArray(value.process.argv)&&value.process.argv.length>0
    &&value.process.argv.length<=4096&&value.process.argv.every(argument=>typeof argument==='string'));
  originalBackendCredentials(value.process.credentials,'linux');requireFixed(value.process.credentials.availability==='observed');
  text(value.cwd,4096);requireFixed(Array.isArray(value.environment)&&value.environment.length<=4096);
  for(const environment of [value.environment,...(sourcePhase?[value.loaderEnvironment]:[])]){
    requireFixed(Array.isArray(environment)&&environment.length<=4096);const names=new Set();
    for(const variable of environment){shape(variable,['name','value']);
      requireFixed(typeof variable.name==='string'&&variable.name.length>0&&!variable.name.includes('=')&&!variable.name.includes('\0')
        &&typeof variable.value==='string'&&!variable.value.includes('\0')&&Buffer.from(variable.name).toString('utf8')===variable.name
        &&Buffer.from(variable.value).toString('utf8')===variable.value&&!names.has(variable.name));names.add(variable.name);}
  }
  requireFixed(value.validated!==null&&typeof value.validated==='object'&&!Array.isArray(value.validated)
    &&digest(Buffer.from(JSON.stringify(value.validated)))===sha(value.validatedSha256));
  requireFixed(value.origin==='object'&&value.originalObjectInput!==null&&typeof value.originalObjectInput==='object'&&!Array.isArray(value.originalObjectInput)
    ||value.origin==='files'&&value.originalObjectInput===null);
  return value;
}
function normalExecutionFromOriginalRecord(value) {
  originalBackendRuntimeRecord(value);
  return normalExecutionRecord({origin:value.origin,process:{platform:value.process.platform,argv:value.process.argv,execArgv:value.process.execArgv,credentials:value.process.credentials},
    cwd:value.cwd,environment:value.environment,loadOptions:value.loadOptions,originalObjectInput:value.originalObjectInput,
    validated:value.validated,validatedSha256:value.validatedSha256});
}
function originalNormalReplayOptions(input) {
  const record=Object.hasOwn(input,'profile')&&input.profile!=='gaia-original-source-normal-execution-v2'?normalExecutionFromOriginalRecord(input):normalExecutionRecord(input);
  const path=require('node:path');
  requireFixed(record.process.platform==='linux'&&record.process.credentials.availability==='observed'
    &&record.process.credentials.platform==='linux'&&record.cwd.startsWith('/')&&path.posix.resolve(record.cwd)===record.cwd,
    'COLD_UNSUPPORTED_ORIGINAL_CONFIG_PLATFORM');
  const options=record.loadOptions;requireFixed(options&&typeof options==='object'&&!Array.isArray(options)
    &&Object.keys(options).every(name=>['basePath','envName','argv','strictFiles','safeErrors','strictPaths','strictGetters','immutable','cache'].includes(name)),
    'COLD_UNSUPPORTED_ORIGINAL_CONFIG_OPTIONS');
  const readerOptions={};for(const name of['strictFiles','safeErrors','strictPaths','strictGetters','immutable','cache']){
    requireFixed(options[name]===undefined||typeof options[name]==='boolean');if(options[name]!==undefined)readerOptions[name]=options[name];
  }
  requireFixed(options.basePath===undefined||typeof options.basePath==='string');
  requireFixed(options.envName===undefined||typeof options.envName==='string');
  requireFixed(options.argv===undefined||Array.isArray(options.argv)&&options.argv.every(value=>typeof value==='string'));
  const dynamicStartup=new Set(['NODE_OPTIONS','NODE_PATH','NODE_ICU_DATA','NODE_EXTRA_CA_CERTS',
    'LD_PRELOAD','LD_LIBRARY_PATH','LD_AUDIT','LD_DEBUG','GCONV_PATH','LOCPATH','OPENSSL_CONF','OPENSSL_ENGINES']);
  requireFixed(record.environment.every(value=>!value.value.includes('\0')
    &&Buffer.from(value.name).toString('utf8')===value.name&&Buffer.from(value.value).toString('utf8')===value.value
    &&(!dynamicStartup.has(value.name)||value.value==='')),'COLD_UNSUPPORTED_ORIGINAL_DYNAMIC_STARTUP');
  const sourcePhase=record.version===2&&record.profile==='gaia-original-source-normal-execution-v2';
  const env=Object.fromEntries((sourcePhase?record.loaderEnvironment:record.environment).map(variable=>[variable.name,variable.value]));
  const base=options.basePath||env.GAIA_FRAMEWORK_CONFIG_DIR||record.cwd;
  return {basePath:path.posix.resolve(record.cwd,base),envName:(options.envName??env.GAIA_ENV??env.NODE_ENV??'development').trim(),
    argv:[...(options.argv??record.process.argv.slice(2))],env,...(sourcePhase?{inheritProcessEnv:false}:{}),...readerOptions};
}
function originalNormalHookFailureOwner() {
  let failed=false,error;
  return Object.freeze({
    call(invoke,args){
      if(failed)throw error;
      try{return invoke(...args);}
      catch(actual){if(!failed){failed=true;error=actual;}first(actual);throw actual;}
    },
    assert(){if(failed)throw error;}
  });
}
async function observeOriginalNormalValidatedTree(backend, raw) {
  requireFixed(typeof backend.createConfig==='function' && typeof backend.withOriginalBackendConfigurationObservation==='function'
    && typeof backend.assertOriginalBackendConfigurationObservation==='function','COLD_GENUINE_CONFIG_PRODUCER_REQUIRED');
  // This is the clean Q replay's ACTUAL maintained validation/result association. Its process/origin
  // fields are never substituted for the independently authenticated original H producer record.
  const reader=backend.createConfig(raw);
  return backend.withOriginalBackendConfigurationObservation(reader,async loan=>{
    backend.assertOriginalBackendConfigurationObservation(loan);
    requireFixed(loan.record.version===1 && loan.record.profile==='gaia-actual-normal-configuration-v1');
    const validated=loan.record.validated;
    requireFixed(validated!==null && typeof validated==='object' && !Array.isArray(validated) && Object.isFrozen(validated));
    const bytes=Buffer.from(JSON.stringify(validated),'utf8');
    requireFixed(bytes.length<=262144 && crypto.createHash('sha256').update(bytes).digest('hex')===loan.record.validatedSha256);
    backend.assertOriginalBackendConfigurationObservation(loan);
    return validated;
  });
}
async function loadOriginalNormalConfigurationGraph(accepted, snapshot, originalRecord) {
  originalRecord=Object.hasOwn(originalRecord,'profile')&&originalRecord.profile!=='gaia-original-source-normal-execution-v2'?normalExecutionFromOriginalRecord(originalRecord):normalExecutionRecord(originalRecord);
  const originalOptions=originalNormalReplayOptions(originalRecord);
  requireFixed(acceptedFixedCollectorProfiles.has(accepted) && accepted.tool.version === 3, 'COLD_ACTUAL_NORMAL_PROFILE_OWNER_REQUIRED');
  if(lifetime.failed)throw lifetime.firstError;
  const normal = accepted.tool.normalConfiguration;
  shape(normal, ['version','profile','root','catalog','backendConfigEntry','configPackageEntry','dotenvEntry']);
  requireFixed(normal.version === 1 && normal.profile === 'gaia-maintained-normal-config-v1'
    && normal.root === '/opt/gaia-recovery/normal-config' && normal.backendConfigEntry === 'backend/config/config.js'
    && normal.configPackageEntry === 'config/index.js' && normal.dotenvEntry === 'dotenv/index.js');
  shape(normal.catalog, ['path','sha256','bytes']);
  requireFixed(normal.catalog.path === '/opt/gaia-recovery/profiles/normal-config-modules.json');
  natural(normal.catalog.bytes,1048576);requireFixed(normal.catalog.bytes>0);sha(normal.catalog.sha256);
  // These are SAME inherited actual files registered by the fixed native-child branch.
  // Never reopen root0400 inputs/code paths after the real service credential drop.
  const heldCatalog = accepted.normalCatalog;
  requireFixed(heldCatalog && !heldCatalog.closed && heldCatalog.bytes.length===normal.catalog.bytes
    &&digest(heldCatalog.bytes)===normal.catalog.sha256 && accepted.normalModules instanceof Map);
  const catalog=normalChildStrictJson(heldCatalog.bytes);shape(catalog,['version','profile','packages','modules']);
  requireFixed((catalog.version===1&&catalog.profile==='gaia-maintained-normal-config-module-catalog-v1')
    &&Array.isArray(catalog.packages)&&catalog.packages.length>0&&catalog.packages.length<=256
    &&Array.isArray(catalog.modules)&&catalog.modules.length>0&&catalog.modules.length<=512);
  const ordered=(values)=>values.every((value,index)=>index===0||Buffer.compare(Buffer.from(values[index-1]),Buffer.from(value))<0);
  const packages=new Map();
  for(const value of catalog.packages){
    shape(value,['name','version','manifestSha256','exportConditionsSha256','lockIdentitySha256']);
    text(value.name,256);text(value.version,128);sha(value.manifestSha256);sha(value.exportConditionsSha256);sha(value.lockIdentitySha256);
    requireFixed(!packages.has(value.name));packages.set(value.name,value);
  }
  requireFixed(ordered([...packages.keys()]));
  for(const [name,version]of[['@gaia-framework/config','0.3.0'],['dotenv','18.0.8'],['js-yaml','5.5.0'],['smol-toml','1.9.1']])requireFixed(packages.get(name)?.version===version);
  const modules=new Map(),paths=new Set();let bytes=0;
  const moduleName=value=>{text(value,4096);requireFixed(/^[A-Za-z0-9@_.-]+(?:\/[A-Za-z0-9@_.-]+)*$/.test(value)
    &&value.split('/').every(part=>part!=='.'&&part!=='..')&&value!=='original-files');return value;};
  const builtin=new Set(['node:assert','node:assert/strict','node:buffer','node:crypto','node:events','node:os','node:path','node:util','node:url']);
  for(const value of catalog.modules){
    shape(value,['id','relativePath','format','sourceSha256','sha256','bytes','imports']);moduleName(value.id);moduleName(value.relativePath);
    requireFixed(['module','commonjs','json'].includes(value.format));sha(value.sourceSha256);sha(value.sha256);natural(value.bytes,2097152);requireFixed(value.bytes>0);
    requireFixed(!modules.has(value.id)&&!paths.has(value.relativePath)&&Array.isArray(value.imports)&&value.imports.length<=128);
    const specifiers=new Set();for(const edge of value.imports){shape(edge,['specifier','target']);text(edge.specifier,4096);text(edge.target,4096);requireFixed(!specifiers.has(edge.specifier));specifiers.add(edge.specifier);}
    requireFixed(ordered([...specifiers]));bytes+=value.bytes;requireFixed(bytes<=32*1024*1024);paths.add(value.relativePath);modules.set(value.id,{descriptor:value,held:null,url:null});
  }
  requireFixed(ordered([...modules.keys()]));
  for(const value of modules.values())for(const edge of value.descriptor.imports){
    if(edge.specifier==='fs'||edge.specifier==='node:fs')requireFixed(edge.target==='original-files');
    else requireFixed(edge.target!=='original-files'&&(modules.has(edge.target)||builtin.has(edge.target)));
  }
  for(const id of[normal.backendConfigEntry,normal.configPackageEntry,normal.dotenvEntry])requireFixed(modules.has(id));
  // Preload/hash every actual clean compiled file BEFORE any maintained config code is evaluated.
  // The externally qualified image/catalog binds corresponding source/export/lock/build evidence.
  requireFixed(accepted.normalModules.size===modules.size);
  for(const value of modules.values()){
    value.held=accepted.normalModules.get(value.descriptor.id);
    requireFixed(value.held && !value.held.closed && value.held.bytes.length===value.descriptor.bytes
      &&digest(value.held.bytes)===value.descriptor.sha256);
  }
  const moduleApi=require('node:module'),urls=require('node:url');
  const prefix=urls.pathToFileURL(normal.root+'/.original-scope-'+crypto.randomUUID()+'/').href;
  const stateURL=prefix+'__original_snapshot_state.mjs',facadeURL=prefix+'__original_snapshot_fs.mjs';
  const byURL=new Map();for(const value of modules.values()){value.url=prefix+value.descriptor.id;byURL.set(value.url,value);}
  const fixedParent=urls.pathToFileURL('/opt/gaia-recovery/collector/current.cjs').href;
  let active=true,hook,originalSnapshot,graphFailed=false,graphError;
  const hookFailures=originalNormalHookFailureOwner();
  const resolveOriginal=(specifier,context,nextResolve)=>{
    requireFixed(active,'COLD_NORMAL_MODULE_SCOPE_CLOSED');
    if(context.parentURL===fixedParent&&(specifier===stateURL||byURL.has(specifier)))return{url:specifier,shortCircuit:true};
    if(context.parentURL===facadeURL&&specifier===stateURL)return{url:stateURL,shortCircuit:true};
    if(context.parentURL===stateURL&&['node:path','node:buffer'].includes(specifier))return nextResolve(specifier,context);
    const parent=byURL.get(context.parentURL);
    if(parent){
      const edge=parent.descriptor.imports.find(edge=>edge.specifier===specifier);requireFixed(edge,'COLD_UNDECLARED_NORMAL_MODULE_IMPORT');
      if(edge.target==='original-files')return{url:facadeURL,shortCircuit:true};
      if(modules.has(edge.target))return{url:modules.get(edge.target).url,shortCircuit:true};
      requireFixed(builtin.has(edge.target));return nextResolve(edge.target,context);
    }
    requireFixed(!specifier.startsWith(prefix),'COLD_FOREIGN_NORMAL_MODULE_ENTRY');
    return nextResolve(specifier,context);
  };
  const loadOriginal=(url,context,nextLoad)=>{
    requireFixed(active,'COLD_NORMAL_MODULE_SCOPE_CLOSED');
    if(url===stateURL)return{format:'module',shortCircuit:true,source:normalSnapshotStateModuleSource};
    if(url===facadeURL)return{format:'module',shortCircuit:true,source:'import {snapshot} from '+JSON.stringify(stateURL)+';\n'
      +'export const existsSync=(...args)=>snapshot.existsSync(...args);\n'
      +'export const readFileSync=(...args)=>snapshot.readFileSync(...args);\n'
      +'export const realpathSync=(...args)=>snapshot.realpathSync(...args);\n'
      +'Object.defineProperty(realpathSync,"native",{value:realpathSync});\n'
      +'export default Object.freeze({existsSync,readFileSync,realpathSync});\n'};
    const value=byURL.get(url);if(value)return{format:value.descriptor.format,shortCircuit:true,source:value.held.bytes};
    requireFixed(!url.startsWith(prefix),'COLD_UNKNOWN_NORMAL_MODULE_LOAD');return nextLoad(url,context);
  };
  try{
    const resolve=(...args)=>hookFailures.call(resolveOriginal,args),load=(...args)=>hookFailures.call(loadOriginal,args);
    hook=moduleApi.registerHooks({resolve,load});
    const state=await import(stateURL);hookFailures.assert();
    originalSnapshot=makeOriginalNativeConfigurationView();originalSnapshot.initialize(snapshot);state.initialize(originalSnapshot);
    const backend=await import(modules.get(normal.backendConfigEntry).url);hookFailures.assert();
    requireFixed(typeof backend.loadConfigObjectFromFiles==='function');
    shape(originalOptions,['basePath','envName','argv','env',...(originalRecord.version===2?['inheritProcessEnv']:[]),...['strictFiles','safeErrors','strictPaths','strictGetters','immutable','cache'].filter(name=>Object.hasOwn(originalOptions,name))]);
    if(originalRecord.version===2)requireFixed(originalOptions.inheritProcessEnv===false);
    requireFixed(typeof originalOptions.basePath==='string'&&originalOptions.basePath.startsWith('/')
      &&typeof originalOptions.envName==='string'&&Array.isArray(originalOptions.argv)&&originalOptions.argv.every(value=>typeof value==='string')
      &&originalOptions.env&&typeof originalOptions.env==='object'&&!Array.isArray(originalOptions.env));
    // These actual public package options are forwarded by the unchanged backend public wrapper.
    // It fixes the genuine GAIA names and original normalization/schema; no private validator is copied.
    let result,failed=false,error;
    try{result=originalRecord.origin==='object'?originalRecord.originalObjectInput
      :backend.loadConfigObjectFromFiles(originalOptions);}
    catch(actual){failed=true;error=actual;}
    hookFailures.assert();originalSnapshot.assertActive();if(failed)throw error;
    const validated=await observeOriginalNormalValidatedTree(backend,result);
    requireFixed(JSON.stringify(validated)===JSON.stringify(originalRecord.validated),'COLD_ORIGINAL_EFFECTIVE_CONFIG_REPLAY_DIFFERS');
    hookFailures.assert();originalSnapshot.assertActive();
    const actualFs=require('node:fs');
    for(const held of[heldCatalog,...[...modules.values()].map(value=>value.held)])requireFixed(!held.closed
      &&identity(held.original)===identity(actualFs.fstatSync(held.fd,{bigint:true})),'COLD_ORIGINAL_CLEAN_MODULE_CHANGED');
    return validated;
  }catch(error){
    try{hookFailures.assert();}catch(original){graphFailed=true;graphError=original;first(original);throw original;}
    graphFailed=true;graphError=error;first(error);throw error;
  }finally{
    // Deregistration is not native/FD settlement; SAME held originals remain in lifetime until consumer-END.
    let cleanupFailed=false,cleanupError;
    try{if(originalSnapshot)originalSnapshot.end();}
    catch(error){cleanupFailed=true;cleanupError=error;first(error);}
    try{if(hook)hook.deregister();}
    catch(error){
      lifetime.attempts.push({normalGraphHook:hook,originalFailed:graphFailed,originalError:graphError,cleanupError:error});
      if(!cleanupFailed){cleanupFailed=true;cleanupError=error;}first(error);
    }finally{active=false;}
    if(graphFailed)throw graphError;if(cleanupFailed)throw cleanupError;
  }
}
`;

/** Native-backed loader view. It delegates real filesystem permission/error behavior under the
 * actual child credentials; input metadata is corroboration, never a native membership mint. */
export const COLD_NORMAL_NATIVE_VIEW_SOURCE = String.raw`
function makeOriginalNativeConfigurationView() {
  const native=require('node:fs'),path=require('node:path');let state=null;
  const refuse=()=>{const error=new Error('COLD_NORMAL_NATIVE_VIEW_REFUSED');if(state&&!state.failed){state.failed=true;state.error=error;}throw error;};
  const check=value=>{if(!value)refuse();};
  const active=()=>{check(state&&state.active);if(state.failed)throw state.error;return state;};
  const absolute=value=>{check(typeof value==='string'&&value.startsWith('/')&&!value.includes('\\')&&!value.includes('\0')
    &&path.posix.resolve(value)===value);return value;};
  const beneath=(value,prefix)=>value===prefix||value.startsWith(prefix+'/');
  const nativeIdentity=value=>JSON.stringify([String(value.dev),String(value.ino),String(value.mode),String(value.uid),String(value.gid)]);
  const ownCredentials=()=>{check(process.platform==='linux'&&process.getuid&&process.geteuid&&process.getgid&&process.getegid&&process.getgroups);
    return {availability:'observed',platform:'linux',uid:process.getuid(),euid:process.geteuid(),gid:process.getgid(),egid:process.getegid(),groups:process.getgroups()};};
  const initialize=input=>{
    check(state===null);const recipient=input.purpose==='target-R';
    shape(input,recipient?['purpose','cwd','credentials','mountNamespaceId','recipientView']:['cwd','credentials','mountNamespaceId','bindings']);absolute(input.cwd);
    originalBackendCredentials(input.credentials,'linux');check(input.credentials.availability==='observed');
    check(JSON.stringify(ownCredentials())===JSON.stringify(input.credentials)&&process.cwd()===input.cwd);
    check(typeof input.mountNamespaceId==='string'&&/^mnt:\[[1-9][0-9]{0,29}\]$/.test(input.mountNamespaceId)
      &&native.readlinkSync('/proc/self/ns/mnt')===input.mountNamespaceId);
    const selected=recipient?(()=>{const view=normalChildRecipientView(input.recipientView);check(view.cwd===input.cwd&&view.mountNamespaceId===input.mountNamespaceId);
      return ['/app/apps/backend','/etc/gaia-recovery/backend'].map(prefix=>{const born=view.directories.find(row=>row.path===prefix);check(born);return {originalPrefix:prefix,dev:born.dev,ino:born.ino};});})():input.bindings;
    check(Array.isArray(selected)&&selected.length>0&&selected.length<=128);
    const forbidden=['/proc','/sys','/dev','/run','/opt/gaia','/opt/gaia-recovery','/usr','/bin','/sbin','/lib','/lib64','/etc/ld.so.preload','/etc/ld.so.cache'];
    const bindings=[];let previous;
    for(const value of selected){shape(value,recipient?['originalPrefix','dev','ino']:['originalPrefix','rootOrdinal','relativePrefix','filesystemUuid','dev','ino']);
      absolute(value.originalPrefix);check(value.originalPrefix!=='/'&&!forbidden.some(root=>beneath(value.originalPrefix,root)||beneath(root,value.originalPrefix)));
      if(!recipient){
      natural(value.rootOrdinal,15);check(typeof value.relativePrefix==='string'&&(value.relativePrefix===''||!value.relativePrefix.startsWith('/')
        &&value.relativePrefix.split('/').every(part=>part&&part!=='.'&&part!=='..')));
      check(typeof value.filesystemUuid==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.filesystemUuid));
      }
      for(const name of['dev','ino'])check(typeof value[name]==='string'&&/^(0|[1-9][0-9]*)$/.test(value[name]));
      check(previous===undefined||Buffer.compare(Buffer.from(previous),Buffer.from(value.originalPrefix))<0);
      check(!bindings.some(binding=>beneath(value.originalPrefix,binding.originalPrefix)||beneath(binding.originalPrefix,value.originalPrefix)));
      const actual=native.statSync(value.originalPrefix,{bigint:true});check(actual.isDirectory()&&String(actual.dev)===value.dev&&String(actual.ino)===value.ino);
      bindings.push({...value,identity:nativeIdentity(actual)});previous=value.originalPrefix;
    }
    state={active:true,failed:false,error:undefined,cwd:input.cwd,credentials:input.credentials,mountNamespaceId:input.mountNamespaceId,bindings};
  };
  const checkedPath=value=>{const current=active();check(typeof value==='string'&&value.length>0&&!value.includes('\\')&&!value.includes('\0'));
    const absolute=path.posix.resolve(current.cwd,value);check(current.bindings.some(binding=>beneath(absolute,binding.originalPrefix)));return absolute;};
  const ordinaryPathError=error=>{if(error&&typeof error==='object'&&['ENOENT','ENOTDIR','EACCES','EPERM','ELOOP','ENAMETOOLONG'].includes(error.code))return true;return false;};
  const failed=error=>{const current=active();if(!current.failed){current.failed=true;current.error=error;}throw error;};
  const resolved=name=>{
    const input=checkedPath(name);let actual;
    try{actual=native.realpathSync(input);}catch(error){if(!ordinaryPathError(error))failed(error);throw error;}
    checkedPath(actual);return {input,actual};
  };
  const existsSync=name=>{
    const input=checkedPath(name);
    try{resolved(input);}catch(error){if(!ordinaryPathError(error))throw error;return false;}
    return native.existsSync(input);
  };
  const readFileSync=(name,options)=>{const value=resolved(name);
    try{return native.readFileSync(value.input,options);}catch(error){if(!ordinaryPathError(error))failed(error);throw error;}};
  const realpathSync=(name,options)=>{const value=resolved(name);
    try{const actual=native.realpathSync(value.input,options);checkedPath(Buffer.isBuffer(actual)?actual.toString('utf8'):actual);return actual;}
    catch(error){if(!ordinaryPathError(error))failed(error);throw error;}};
  Object.defineProperty(realpathSync,'native',{value:realpathSync});
  const assertActive=()=>{const current=active();check(JSON.stringify(ownCredentials())===JSON.stringify(current.credentials)
      &&process.cwd()===current.cwd&&native.readlinkSync('/proc/self/ns/mnt')===current.mountNamespaceId);
    for(const binding of current.bindings)check(nativeIdentity(native.statSync(binding.originalPrefix,{bigint:true}))===binding.identity);};
  const end=()=>{const current=state;check(current&&current.active);let failed=false,error;
    try{assertActive();}catch(actual){failed=true;error=actual;}finally{current.active=false;}
    if(failed)throw error;};
  return Object.freeze({initialize,existsSync,readFileSync,realpathSync,assertActive,end});
}
`;

export const COLD_NORMAL_ENVIRONMENT_PROJECTION_SOURCE = String.raw`
function normalEnvironmentHash(kind,value){return crypto.createHash('sha256').update('GAIA-COLD-NORMAL-ENV-'+kind+'-1\0').update(Buffer.from(value,'utf8')).digest('hex');}
function normalEnvironmentRoot(recordSha256,cells){return crypto.createHash('sha256').update('GAIA-COLD-NORMAL-ENVIRONMENT-1\0').update(JSON.stringify([recordSha256,cells])).digest('hex');}
function projectRecoveryColdNormalEnvironment(environment,sourceBackendRecordSha256){
  sha(sourceBackendRecordSha256);requireFixed(Array.isArray(environment)&&environment.length<=4096);const names=new Set();
  const cells=environment.map((input,ordinal)=>{
    shape(input,['name','value']);requireFixed(typeof input.name==='string'&&input.name.length>0&&!input.name.includes('=')&&!input.name.includes('\0')
      &&typeof input.value==='string'&&!input.value.includes('\0')&&Buffer.from(input.name,'utf8').toString('utf8')===input.name
      &&Buffer.from(input.value,'utf8').toString('utf8')===input.value&&!names.has(input.name));names.add(input.name);
    const valueBytes=Buffer.byteLength(input.value);requireFixed(valueBytes<=1048576);
    return {ordinal,nameSha256:normalEnvironmentHash('NAME',input.name),valueSha256:normalEnvironmentHash('VALUE',input.value),valueBytes,
      phaseManagerRole:input.name==='INVOCATION_ID'?'invocation-id':input.name==='SYSTEMD_EXEC_PID'?'systemd-exec-pid':input.name==='JOURNAL_STREAM'?'journal-stream':null};
  });
  const result={version:1,profile:'gaia-complete-normal-application-environment-v1',sourceBackendRecordSha256,cells,semanticSha256:normalEnvironmentRoot(sourceBackendRecordSha256,cells)};
  requireFixed(Buffer.byteLength(JSON.stringify(result))<=10*1024*1024);return result;
}
function originalNormalEnvironmentSample(execution,sourceBackendRecordSha256){
  const environment=Object.entries(process.env).map(([name,value])=>({name,value}));
  // Read the real Node environment only. A copied input vector supplies the independently
  // required expectation, never the observation or a replacement global process.env.
  requireFixed(JSON.stringify(environment)===JSON.stringify(execution.environment),'COLD_ACTUAL_COMPLETE_CHILD_ENVIRONMENT_CHANGED');
  const projection=projectRecoveryColdNormalEnvironment(environment,sourceBackendRecordSha256);
  return {environmentSha256:digest(Buffer.from(JSON.stringify(environment))),projectionSha256:projection.semanticSha256,projection};
}
`;
