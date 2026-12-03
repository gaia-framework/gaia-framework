import { types as runtimeTypes } from 'node:util';
import { createHash } from 'node:crypto';
import {
  createConfig as createPackageConfig,
  createConfigService as createPackageConfigService,
  createConfigFromFiles as createPackageConfigFromFiles,
  createConfigServiceFromFiles as createPackageConfigServiceFromFiles,
  loadConfigLayersFromFiles as loadPackageConfigLayersFromFiles,
  loadConfigObjectFromFiles as loadPackageConfigObjectFromFiles,
  resetConfigServiceCacheForTests as resetPackageConfigServiceCacheForTests,
  type ConfigReader,
  type ConfigService,
  type ConfigData,
  type ConfigSchema,
  type LoadConfigOptions as PackageLoadConfigOptions,
} from '@gaia-framework/config';
import { BackendConfigSchema, type BackendConfig } from './schema.js';

export type LoadConfigOptions = Pick<PackageLoadConfigOptions, 'basePath' | 'envName' | 'argv'
  | 'strictFiles' | 'safeErrors' | 'strictPaths' | 'strictGetters' | 'immutable' | 'cache'>;

const gaiaLoadOptions = {
  configDirEnvVar: 'GAIA_FRAMEWORK_CONFIG_DIR',
  envNameEnvVar: 'GAIA_ENV',
  envOverrideObjectVar: 'GAIA_CONFIG',
  envOverridePrefix: 'GAIA_CONFIG_',
  fileBaseName: 'config',
  fileFormat: 'yaml',
} as const;

function isMapping(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeLegacyRuntimeExecutorConfig(raw: unknown): unknown {
  if (!isMapping(raw)) {
    return raw;
  }

  const runtimeExecutor = isMapping(raw.runtimeExecutor) ? { ...raw.runtimeExecutor } : {};
  if (runtimeExecutor.enabled === undefined && raw.runtimeExecutorEnabled !== undefined) {
    runtimeExecutor.enabled = raw.runtimeExecutorEnabled;
  }
  if (runtimeExecutor.mode === undefined && raw.runtimeExecutorMode !== undefined) {
    runtimeExecutor.mode = raw.runtimeExecutorMode;
  }

  return { ...raw, runtimeExecutor };
}

function validateConfig(raw: unknown): BackendConfig {
  const result = BackendConfigSchema.safeParse(normalizeLegacyRuntimeExecutorConfig(raw));
  if (!result.success) {
    const issues = result.error.issues
      .map(issue => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('\n');
    console.error(`Config validation error(s):\n${issues}`);
    throw new Error('Invalid configuration. See above for details.');
  }

  // Deliberate NEW recovery-owned profile contract: the FINAL actually used validated tree is
  // immutable. Legacy cloud/azurite/default profiles keep their existing mutable/cache behavior.
  if (isRecoveryOwnedConfigurationData(result.data)) freezeRecoveryConfigurationData(result.data);
  const active = configurationFactoryFrames.at(-1);
  if (active) active.validated.push(result.data);
  return result.data;
}

const gaiaSchema: ConfigSchema<BackendConfig> = {
  safeParse(input) {
    return { success: true, data: validateConfig(input) };
  },
};

// File factories historically validate both the loaded object and the reader input.
// Keep that behavior and stable schema identity for the package's service cache.
const gaiaFileSchema: ConfigSchema<BackendConfig> = {
  safeParse(input) {
    return gaiaSchema.safeParse(validateConfig(input));
  },
};

export function resetConfigServiceCacheForTests(): void {
  if (process.env.GAIA_ENV !== 'test' && process.env.NODE_ENV !== 'test') {
    throw new Error('The configuration cache may only be reset in a test environment.');
  }

  resetPackageConfigServiceCacheForTests();
}

export function createConfig(config: unknown): ConfigReader {
  return observeConfigurationFactory('createConfig', config, undefined, () => createPackageConfig(config, gaiaSchema));
}

export function createConfigService(configOrReader: unknown): ConfigService {
  return observeConfigurationFactory('createConfigService', configOrReader, undefined, () => createPackageConfigService(configOrReader, gaiaSchema));
}

export function loadConfigLayersFromFiles(options: LoadConfigOptions = {}): ConfigData {
  return loadPackageConfigLayersFromFiles({ ...options, ...gaiaLoadOptions });
}

export function loadConfigObjectFromFiles(options: LoadConfigOptions = {}): ConfigData {
  return observeConfigurationFactory('loadConfigObjectFromFiles', undefined, options, () => loadPackageConfigObjectFromFiles({ ...options, ...gaiaLoadOptions, schema: gaiaSchema }));
}

export function createConfigFromFiles(options: LoadConfigOptions = {}): ConfigReader {
  return observeConfigurationFactory('createConfigFromFiles', undefined, options, () => createPackageConfigFromFiles({ ...options, ...gaiaLoadOptions, schema: gaiaFileSchema }));
}

export function createConfigServiceFromFiles(options: LoadConfigOptions = {}): ConfigService {
  return observeConfigurationFactory('createConfigServiceFromFiles', undefined, options, () => createPackageConfigServiceFromFiles({ ...options, ...gaiaLoadOptions, schema: gaiaFileSchema }));
}

export type BackendConfigurationJson = null | boolean | number | string
  | readonly BackendConfigurationJson[] | { readonly [key:string]:BackendConfigurationJson };
/** groups is the ACTUAL Node process.getgroups() observation (including effective GID).
 * It is not the raw kernel supplementary vector. Native replay requires its independently
 * qualified raw vector/LSM profile and must compare Node observations separately. */
export type BackendConfigurationCredentials =
  | Readonly<{availability:'observed';platform:'linux';uid:number;euid:number;gid:number;egid:number;groups:readonly number[]}>
  | Readonly<{availability:'unavailable';platform:string;uid:null;euid:null;gid:null;egid:null;groups:null}>;
export interface BackendConfigurationObservationRecord {
  readonly version:1;readonly profile:'gaia-actual-normal-configuration-v1';readonly loadOrdinal:number;
  readonly factory:string;readonly origin:'files'|'object';
  readonly process:Readonly<{pid:number;ppid:number;executable:string;argv:readonly string[];execArgv:readonly string[];platform:string;nodeVersion:string;
    credentials:BackendConfigurationCredentials}>;
  readonly cwd:string;readonly environment:readonly Readonly<{name:string;value:string}>[];
  readonly loadOptions:BackendConfigurationJson;readonly originalObjectInput:BackendConfigurationJson;
  readonly validated:BackendConfigurationJson;readonly validatedSha256:string;
}
const originalBackendConfigurationBrand:unique symbol=Symbol('actual-original-normal-config-observation');
export interface OriginalBackendConfigurationObservation {
  readonly [originalBackendConfigurationBrand]:true;
  readonly record:Readonly<BackendConfigurationObservationRecord>;readonly sha256:string;readonly bytes:number;
}
interface ConfigurationFactoryFrame {readonly factory:string;readonly validated:BackendConfig[];readonly inherited?:ConfigurationResultOrigin;before?:BackendConfigurationJson;
  originalObjectInput?:BackendConfigurationJson;loadOptions?:BackendConfigurationJson;first?:{actual:unknown};}
interface ConfigurationResultOrigin {readonly record:Readonly<BackendConfigurationObservationRecord>;readonly wire:string;
  readonly data:BackendConfig;readonly validatedJson:string;readonly sha256:string;}
const configurationFactoryFrames:ConfigurationFactoryFrame[]=[];
const configurationResultOrigins=new WeakMap<object,ConfigurationResultOrigin>();
const activeConfigurationLoans=new WeakMap<OriginalBackendConfigurationObservation,{readonly origin:ConfigurationResultOrigin;active:boolean;completed:boolean}>();
let originalConfigurationLoadOrdinal=0;
function configurationRefusal():never {throw new Error('Original immutable recovery configuration provenance is unavailable or changed');}
const CONFIGURATION_OBSERVATION_BYTES=262144;
const CONFIGURATION_OBSERVATION_NODES=16384;
const CONFIGURATION_OBSERVATION_BREADTH=4096;
interface ConfigurationBudget {nodes:number;bytes:number;}

function configurationCharge(budget:ConfigurationBudget,bytes:number):void {
  if(!Number.isSafeInteger(bytes)||bytes<0||bytes>CONFIGURATION_OBSERVATION_BYTES-budget.bytes)configurationRefusal();
  budget.bytes+=bytes;
}

/** Exact JSON UTF8 accounting, stopping BEFORE retaining/encoding an oversized value. No huge
 * stringify/Buffer allocation or full UTF8 scan is needed to learn that a string exceeds the cap. */
function configurationStringCharge(value:string,budget:ConfigurationBudget):void {
  configurationCharge(budget,2);
  for (const character of value) {
    const point = character.codePointAt(0)!;
    if (point === 34 || point === 92 || [8, 9, 10, 12, 13].includes(point)) configurationCharge(budget, 2);
    else if (point < 32) configurationCharge(budget, 6);
    else if (point < 128) configurationCharge(budget, 1);
    else if (point < 2048) configurationCharge(budget, 2);
    else if (point >= 0xd800 && point <= 0xdfff) configurationCharge(budget, 6);
    else if (point <= 0xffff) configurationCharge(budget, 3);
    else configurationCharge(budget, 4);
  }
}

/** JSON own-data only, with bounded nodes/breadth/UTF8 BEFORE each retained output entry.
 * The single budget includes ONE final LF. Arrays are length-checked before enumeration/copy;
 * objects stream their enumerable keys rather than materializing a huge key/value array first. */
function configurationJson(value:unknown,ancestors=new Set<object>(),depth=0,
  budget?: ConfigurationBudget): BackendConfigurationJson {
  budget ??= { nodes: 0, bytes: 1 };
  if(depth>128||++budget.nodes>CONFIGURATION_OBSERVATION_NODES)configurationRefusal();
  if(value===null){configurationCharge(budget,4);return null;}
  if(typeof value==='boolean'){configurationCharge(budget,value?4:5);return value;}
  if(typeof value==='string'){configurationStringCharge(value,budget);return value;}
  if(typeof value==='number'){
    if(!Number.isFinite(value)||Object.is(value,-0)) {
      configurationRefusal();
    }
    configurationCharge(budget,String(value).length);return value;
  }
  if(typeof value!=='object'||value===undefined||runtimeTypes.isProxy(value)||ancestors.has(value))configurationRefusal();
  if(!Array.isArray(value)&&Object.getPrototypeOf(value)!==Object.prototype&&Object.getPrototypeOf(value)!==null)configurationRefusal();
  ancestors.add(value);
  configurationCharge(budget,2);
  try{
    if(Array.isArray(value)){
      if(value.length>CONFIGURATION_OBSERVATION_BREADTH)configurationRefusal();
      const out:BackendConfigurationJson[]=[];
      for(let index=0;index<value.length;index++){
        if(index>0) {
          configurationCharge(budget,1);
        }
        const property=Object.getOwnPropertyDescriptor(value,String(index));
        if(!property||!Object.hasOwn(property,'value')||!property.enumerable)configurationRefusal();
        const child=configurationJson(property.value,ancestors,depth+1,budget);out.push(child);
      }
      if(Object.getOwnPropertyNames(value).length!==value.length+1||Object.getOwnPropertySymbols(value).length>0)configurationRefusal();
      return out;
    }
    const out:Record<string,BackendConfigurationJson>={};let count=0;
    for(const key in value){
      if(!Object.hasOwn(value,key))continue;
      if(++count>CONFIGURATION_OBSERVATION_BREADTH)configurationRefusal();
      if(count>1) {
        configurationCharge(budget,1);
      }
      configurationStringCharge(key,budget);configurationCharge(budget,1);
      const property=Object.getOwnPropertyDescriptor(value,key);
      if(!property||!Object.hasOwn(property,'value')||!property.enumerable)configurationRefusal();
      const child=configurationJson(property.value,ancestors,depth+1,budget);
      Object.defineProperty(out,key,{value:child,enumerable:true});
    }
    if(Object.getOwnPropertyNames(value).length!==count||Object.getOwnPropertySymbols(value).length>0)configurationRefusal();
    return out;
  }finally{ancestors.delete(value);}
}

function freezeRecoveryConfigurationData(value:unknown):void {
  const validated=configurationJson(value); // Entire bounded actual tree succeeds BEFORE ANY partial freeze.
  const active=configurationFactoryFrames.at(-1);
  if(active){
    if(active.first||active.before===undefined||active.loadOptions===undefined||active.originalObjectInput===undefined)configurationRefusal();
    // Charge the COMPLETE final producer wire (including duplicate object-input semantics), not
    // just the tree. Fixed64 digest/max ordinal here are size bounds, never fabricated evidence.
    configurationJson(active.inherited?{...active.inherited.record,validated,validatedSha256:'0'.repeat(64)}:
      {version:1,profile:'gaia-actual-normal-configuration-v1',loadOrdinal:Number.MAX_SAFE_INTEGER,
        factory:active.factory,origin:'object', // longer than files: conservative ONE-byte bound, not an evidence label
        ...(active.before as Readonly<Record<string,BackendConfigurationJson>>),
        loadOptions:active.loadOptions,originalObjectInput:active.originalObjectInput,validated,validatedSha256:'0'.repeat(64)});
  }
  const freeze=(node:unknown):void=>{if(node!==null&&typeof node==='object'){
    for(const child of Object.values(node)) {
      freeze(child);
    }
    Object.freeze(node);}};
  freeze(value);
}

function configurationDigest(value:string):string {return createHash('sha256').update(value).digest('hex');}

function configurationCredentials():BackendConfigurationCredentials {
  if(process.platform!=='linux'||!process.getuid||!process.geteuid||!process.getgid||!process.getegid||!process.getgroups)
    return {availability:'unavailable',platform:process.platform,uid:null,euid:null,gid:null,egid:null,groups:null};
  const uid=process.getuid(),euid=process.geteuid(),gid=process.getgid(),egid=process.getegid(),groups=process.getgroups();
  const valid=(value:number)=>Number.isSafeInteger(value)&&value>=0&&value<=4294967295;
  if(![uid,euid,gid,egid].every(valid)||groups.length>CONFIGURATION_OBSERVATION_BREADTH
    ||!groups.every(valid)||new Set(groups).size!==groups.length)configurationRefusal();

  return {availability:'observed',platform:'linux',uid,euid,gid,egid,groups:[...groups]};
}

function configurationRuntimeInput():BackendConfigurationJson {
  const environment:BackendConfigurationJson[]=[],budget:ConfigurationBudget={nodes:0,bytes:3};
  let names=0;
  // Count native enumerable names before materializing the bounded actual property-order list.
  for(const name in process.env)if(Object.hasOwn(process.env,name)&&++names>CONFIGURATION_OBSERVATION_BREADTH)configurationRefusal();
  const originalNames=Object.getOwnPropertyNames(process.env);
  if(originalNames.length!==names||originalNames.length>CONFIGURATION_OBSERVATION_BREADTH)configurationRefusal();
  for(const name of originalNames){
    const property=Object.getOwnPropertyDescriptor(process.env,name);
    if(!property||!Object.hasOwn(property,'value')||typeof property.value!=='string')configurationRefusal();
    if(environment.length>0)configurationCharge(budget,1);
    const entry=configurationJson({name,value:property.value},new Set(),0,budget);environment.push(entry);
  }

  return configurationJson({process:{pid:process.pid,ppid:process.ppid,executable:process.execPath,
    argv:configurationJson(process.argv),execArgv:configurationJson(process.execArgv),platform:process.platform,nodeVersion:process.version,credentials:configurationCredentials()},cwd:process.cwd(),environment});
}

function isRecoveryOwnedConfigurationData(data:BackendConfig):boolean {
  return data.objectStorage?.enabled===true&&data.objectStorage.provider==='azure'&&data.objectStorage.azure?.mode==='recovery-owned';
}

/** Inspect only own literal data; ordinary object factories neither snapshot environment nor retain provenance. */
function mayRequireRecoveryConfiguration(input:unknown):boolean {
  const own=(value:unknown,key:string):unknown=>{
    if(value===null||typeof value!=='object'||runtimeTypes.isProxy(value))return undefined;
    const field=Object.getOwnPropertyDescriptor(value,key);return field&&Object.hasOwn(field,'value')?field.value:undefined;
  };
  const storage=own(input,'objectStorage'),azure=own(storage,'azure'),enabled=own(storage,'enabled');
  return own(storage,'provider')==='azure'&&own(azure,'mode')==='recovery-owned'&&enabled!==undefined&&enabled!==false;
}

function observedObject(value:unknown):object|undefined{return value!==null&&typeof value==='object'?value:undefined;}

function observeConfigurationFactory<T>(factory:string,input:unknown,options:LoadConfigOptions|undefined,invoke:()=>T):T {
  const originalInput=observedObject(input),inherited=originalInput?configurationResultOrigins.get(originalInput):undefined;
  if(options===undefined&&!inherited&&!mayRequireRecoveryConfiguration(input))return invoke();
  const frame:ConfigurationFactoryFrame={factory,validated:[],inherited};
  try{
    frame.before=configurationRuntimeInput();frame.loadOptions=configurationJson(options??{});
    frame.originalObjectInput=options===undefined&&!inherited?configurationJson(input):null;
  }catch(error_){frame.first={actual: error_};}
  configurationFactoryFrames.push(frame);
  let result:T;
  try{result=invoke();}finally{configurationFactoryFrames.pop();}
  // The actual original package exception remains unchanged. Provenance failure NEVER substitutes a
  // second load/reset or an ordinary-mode failure, and never overwrites a cached object's first origin.
  const object=observedObject(result);
  if(!object||configurationResultOrigins.has(object))return result;
  const actualData=frame.validated.at(-1)??inherited?.data;
  if(!actualData||!isRecoveryOwnedConfigurationData(actualData)){frame.before=undefined;frame.originalObjectInput=undefined;frame.loadOptions=undefined;frame.validated.length=0;return result;}
  try{
    if(frame.first||frame.before===undefined||frame.loadOptions===undefined||frame.originalObjectInput===undefined)configurationRefusal();
    if(JSON.stringify(frame.before)!==JSON.stringify(configurationRuntimeInput()))configurationRefusal();
    const data=actualData;
    if(!data||!isRecoveryOwnedConfigurationData(data)||!Object.isFrozen(data))return result;
    const validated=configurationJson(data),validatedJson=JSON.stringify(validated);
    if(inherited&&validatedJson!==inherited.validatedJson)configurationRefusal();
    const runtime=frame.before as {readonly process:BackendConfigurationObservationRecord['process'];readonly cwd:string;
      readonly environment:BackendConfigurationObservationRecord['environment']};
    if(!Number.isSafeInteger(++originalConfigurationLoadOrdinal))configurationRefusal();
    // Known wrapped readers/raw validated objects inherit the original actually loaded inputs;
    // later callers' current environment cannot re-label an already used configuration object.
    const record:BackendConfigurationObservationRecord=inherited?{...inherited.record,validated,validatedSha256:configurationDigest(validatedJson)}:
      {version:1,profile:'gaia-actual-normal-configuration-v1',loadOrdinal:originalConfigurationLoadOrdinal,factory,
        origin:options===undefined?'object':'files',process:runtime.process,cwd:runtime.cwd,environment:runtime.environment,
        loadOptions:frame.loadOptions,originalObjectInput:frame.originalObjectInput,validated,validatedSha256:configurationDigest(validatedJson)};
    freezeRecoveryConfigurationData(record);const wire=JSON.stringify(record)+'\n';
    if(Buffer.byteLength(wire)>262144)configurationRefusal();
    configurationResultOrigins.set(object,{record,wire,data,validatedJson,sha256:configurationDigest(wire)});
  }catch{/* Original ordinary result stays intact; an unavailable origin cannot be borrowed for recovery. */}

  return result;
}

function assertConfigurationOrigin(origin:ConfigurationResultOrigin):void {
  if(!isRecoveryOwnedConfigurationData(origin.data)||!Object.isFrozen(origin.data)
    ||JSON.stringify(configurationJson(origin.data))!==origin.validatedJson
    ||JSON.stringify(origin.record)+'\n'!==origin.wire||configurationDigest(origin.wire)!==origin.sha256)configurationRefusal();
}

/** Actual producer association only. A current TLS/service/native enrollment is required separately;
 * this private loan is never a caller assertion of independent trust or deployment membership. */
export async function withOriginalBackendConfigurationObservation<T>(config:ConfigReader|ConfigService,
  use:(loan:OriginalBackendConfigurationObservation)=>Promise<T>):Promise<T>{
  const origin=configurationResultOrigins.get(config);
  if(!origin) {
    configurationRefusal();
  }
  assertConfigurationOrigin(origin);
  const loan:OriginalBackendConfigurationObservation=Object.freeze({[originalBackendConfigurationBrand]:true as const,
    record:origin.record,sha256:origin.sha256,bytes:Buffer.byteLength(origin.wire)});
  const state={origin,active:true,completed:false};
  activeConfigurationLoans.set(loan,state);
  try{assertOriginalBackendConfigurationObservation(loan);const result=await use(loan);assertOriginalBackendConfigurationObservation(loan);state.completed=true;return result;}
  finally{state.active=false;}
}

export function assertOriginalBackendConfigurationObservation(loan:OriginalBackendConfigurationObservation):void {
  const state=activeConfigurationLoans.get(loan);
  if(!state?.active||loan.record!==state.origin.record||loan.sha256!==state.origin.sha256
    ||loan.bytes!==Buffer.byteLength(state.origin.wire)) {
    configurationRefusal();
  }
  assertConfigurationOrigin(state.origin);
}

/** Startup-only current environment assertion. FIRST-cache provenance is never overwritten.
 * It claims no continuous/capture-time environment observation and adds no ordinary-factory I/O. */
export function assertOriginalBackendConfigurationStartupEnvironment(loan:OriginalBackendConfigurationObservation):void{
  assertOriginalBackendConfigurationObservation(loan); // Private membership before loan fields/current capture.
  const first=configurationRuntimeInput(),firstEnvironment=configurationRecord(first).environment;
  assertOriginalBackendConfigurationObservation(loan);
  const second=configurationRuntimeInput(),secondEnvironment=configurationRecord(second).environment,
    original=JSON.stringify(loan.record.environment);
  if(JSON.stringify(firstEnvironment)!==original||JSON.stringify(secondEnvironment)!==original)configurationRefusal();
  assertOriginalBackendConfigurationObservation(loan);
}

/** Read-only completed startup receipt. It cannot serialize inputs or reopen an active producer loan. */
export function assertCompletedBackendConfigurationStartup(config:ConfigService,loan:OriginalBackendConfigurationObservation):void {
  const state=activeConfigurationLoans.get(loan),origin=configurationResultOrigins.get(config);
  if(!state||state.active||!state.completed||origin!==state.origin||loan.record!==origin.record
    ||loan.sha256!==origin.sha256||loan.bytes!==Buffer.byteLength(origin.wire))configurationRefusal();
  assertConfigurationOrigin(origin);
  const first=configurationRuntimeInput(),second=configurationRuntimeInput();
  const current=configurationRecord(first);
  if(JSON.stringify(first)!==JSON.stringify(second)||JSON.stringify(current.environment)!==JSON.stringify(loan.record.environment)
    ||JSON.stringify(current.process)!==JSON.stringify(loan.record.process)||current.cwd!==loan.record.cwd)configurationRefusal();
}

export function serializeOriginalBackendConfigurationObservation(loan:OriginalBackendConfigurationObservation):Buffer {
  assertOriginalBackendConfigurationObservation(loan);
  return Buffer.from(activeConfigurationLoans.get(loan)!.origin.wire);
}

/** Pure bounded JSON accounting only; never a factory, native or provenance capability. */
export function measureBackendConfigurationJson(value:unknown):Readonly<{bytes:number;nodes:number}>{
  const budget:ConfigurationBudget={nodes:0,bytes:1};
  configurationJson(value,new Set(),0,budget);
  return Object.freeze({bytes:budget.bytes,nodes:budget.nodes});
}

function configurationRecord(value:BackendConfigurationJson,keys?:readonly string[]):Readonly<Record<string,BackendConfigurationJson>>{
  if(value===null||typeof value!=='object'||Array.isArray(value))configurationRefusal();
  if(keys&&(Object.keys(value).length!==keys.length||keys.some(key=>!Object.hasOwn(value,key))))configurationRefusal();
  return value as Readonly<Record<string,BackendConfigurationJson>>;
}

function configurationString(value:BackendConfigurationJson):string {
  if(typeof value!=='string'||value.includes('\0')) {
    configurationRefusal();
  }
  return value;
}

function configurationStrings(value:BackendConfigurationJson):readonly string[]{
  if(!Array.isArray(value)) {
    configurationRefusal();
  }
  return value.map(configurationString);
}

/** Bounded data-only WIRE codec shared by A and the clean observer. It never enrolls a service,
 * creates a private origin/result association, or converts a serialized record into a producer loan. */
export function parseBackendConfigurationObservationRecord(input:unknown):Readonly<BackendConfigurationObservationRecord>{
  const data=configurationJson(input),row=configurationRecord(data,['version','profile','loadOrdinal','factory','origin',
    'process','cwd','environment','loadOptions','originalObjectInput','validated','validatedSha256']);
  if(row.version!==1||row.profile!=='gaia-actual-normal-configuration-v1'||!Number.isSafeInteger(row.loadOrdinal)
    ||typeof row.loadOrdinal!=='number'||row.loadOrdinal<=0)configurationRefusal();
  const factory=configurationString(row.factory),origin=row.origin;
  if(!['createConfig','createConfigService','loadConfigObjectFromFiles','createConfigFromFiles','createConfigServiceFromFiles'].includes(factory)
    ||origin!=='object'&&origin!=='files'||(factory==='createConfig'||factory==='createConfigService')!==(origin==='object'))configurationRefusal();
  const processRecord=configurationRecord(row.process,['pid','ppid','executable','argv','execArgv','platform','nodeVersion','credentials']);
  const pid=processRecord.pid,ppid=processRecord.ppid;
  if(typeof pid!=='number'||!Number.isSafeInteger(pid)||pid<=0||pid>2147483647
    ||typeof ppid!=='number'||!Number.isSafeInteger(ppid)||ppid<0||ppid>2147483647)configurationRefusal();
  const nodeVersion=configurationString(processRecord.nodeVersion),platform=configurationString(processRecord.platform);
  if(!/^v\d+\.\d+\.\d+$/.test(nodeVersion)||!/^[a-z0-9-]{1,20}$/.test(platform))configurationRefusal();
  const argv=configurationStrings(processRecord.argv),execArgv=configurationStrings(processRecord.execArgv);
  const native=configurationRecord(processRecord.credentials,['availability','platform','uid','euid','gid','egid','groups']);
  if(native.platform!==platform)configurationRefusal();
  let credentials:BackendConfigurationCredentials;
  if(native.availability==='unavailable'){
    if(['uid','euid','gid','egid','groups'].some(name=>native[name]!==null))configurationRefusal();
    credentials={availability:'unavailable',platform,uid:null,euid:null,gid:null,egid:null,groups:null};
  }else{
    if(native.availability!=='observed'||platform!=='linux'||!Array.isArray(native.groups))configurationRefusal();
    const id=(value:BackendConfigurationJson):number=>{if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0||value>4294967295) {
      configurationRefusal();
    }
    return value;};
    const groups=native.groups.map(id);if(groups.length>4096||new Set(groups).size!==groups.length)configurationRefusal();
    credentials={availability:'observed',platform:'linux',uid:id(native.uid),euid:id(native.euid),gid:id(native.gid),egid:id(native.egid),groups};
  }
  if(argv.length<1||argv[0].length===0||!Array.isArray(row.environment))configurationRefusal();
  const names=new Set<string>(),environment=row.environment.map(value=>{
    const entry=configurationRecord(value,['name','value']),name=configurationString(entry.name),valueText=configurationString(entry.value);
    if(name.length===0||name.includes('=')||names.has(name)) {
      configurationRefusal();
    }
    names.add(name);return {name,value:valueText};
  });
  const options=configurationRecord(row.loadOptions);
  const flags=['strictFiles','safeErrors','strictPaths','strictGetters','immutable','cache'];
  if(Object.keys(options).some(key=>!['basePath','envName','argv',...flags].includes(key)))configurationRefusal();
  if(options.basePath!==undefined)configurationString(options.basePath);
  if(options.envName!==undefined)configurationString(options.envName);
  if(options.argv!==undefined)configurationStrings(options.argv);
  if(flags.some(key=>options[key]!==undefined&&typeof options[key]!=='boolean'))configurationRefusal();
  if(origin==='files'&&row.originalObjectInput!==null)configurationRefusal();
  if(origin==='object')configurationRecord(row.originalObjectInput);
  const validated=configurationRecord(row.validated),storage=configurationRecord(validated.objectStorage),azure=configurationRecord(storage.azure);
  if(azure.mode!=='recovery-owned'||typeof row.validatedSha256!=='string'||!/^[a-f0-9]{64}$/.test(row.validatedSha256)
    ||configurationDigest(JSON.stringify(validated))!==row.validatedSha256)configurationRefusal();
  const result:BackendConfigurationObservationRecord={version:1,profile:'gaia-actual-normal-configuration-v1',loadOrdinal:row.loadOrdinal,
    factory,origin,process:{pid,ppid,executable:configurationString(processRecord.executable),argv,execArgv,platform,nodeVersion,credentials},
    cwd:configurationString(row.cwd),environment,loadOptions:options,originalObjectInput:row.originalObjectInput,
    validated,validatedSha256:row.validatedSha256};
  freezeRecoveryConfigurationData(result);
  return result;
}
