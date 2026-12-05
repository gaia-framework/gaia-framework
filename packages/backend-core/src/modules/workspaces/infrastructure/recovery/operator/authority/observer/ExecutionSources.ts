// Fixed UTF-8 fragments for the enrolled recovery observer. Whitespace is part of its signed program.

export const COLD_CURRENT_NATIVE_DATA_SOURCE = String.raw`
const originalCurrentNativeReaders=new WeakMap();
const CURRENT_NATIVE_ASSETS=Object.freeze({root:'/opt/gaia-recovery/current-agent-data',bootstrap:'/opt/gaia-recovery/current-agent-data/trusted-bootstrap',
 release:'/opt/gaia-recovery/current-agent-data/guest-release',entry:'/opt/gaia-recovery/current-agent-data/recovery-agent/current-native-data.mjs'});
async function originalCurrentNativeReader(accepted){
 requireFixed(acceptedFixedCollectorProfiles.has(accepted)&&accepted.tool.version===3);
 let owner=originalCurrentNativeReaders.get(accepted);
 if(!owner){
  owner={first:null,api:null,bootstrap:null,actual:undefined,originals:[]};originalCurrentNativeReaders.set(accepted,owner);lifetime.attempts.push(owner);
  owner.actual=(async()=>{
   const profile=fixedCurrentNativeDataProfile(accepted.tool.nativeData);
   // The trusted bootstrap is an independent qualified CLEAN-image code input,
   // never code taken from either captured source filesystem. Its exact entry
   // is retained before import; its full tree and the reader's entire signed
   // artifact are checked with the maintained verifier before any DATA import.
   const verifier=await protectedFile(CURRENT_NATIVE_ASSETS.bootstrap+'/apps/workspace-machine-agent/dist/release/verifyMachineAgentRelease.js',1048576,profile.bootstrapVerifierSha256);
   owner.originals.push(verifier);
   const bootstrap=await import(require('node:url').pathToFileURL(verifier.path).href);requireFixed(typeof bootstrap.verifyReleaseTree==='function');owner.bootstrap=bootstrap;
   await bootstrap.verifyReleaseTree(CURRENT_NATIVE_ASSETS.bootstrap,profile.bootstrapManifestSha256);
   // Release manifests identify content by their exact SHA; releaseId is the independently
   // qualified distribution selection, not a field invented inside that signed manifest.
   const manifest=await bootstrap.verifyReleaseTree(CURRENT_NATIVE_ASSETS.release,profile.manifestSha256);
   requireFixed(manifest.protocolVersion===1&&manifest.agentStateVersion===1&&manifest.nodeMajor===24&&manifest.architecture==='linux/amd64');
   const entry=await protectedFile(CURRENT_NATIVE_ASSETS.entry,1048576,profile.entrySha256);owner.originals.push(entry);
   requireFixed(entry.bytes.length===profile.entryBytes);
   const api=await import(require('node:url').pathToFileURL(CURRENT_NATIVE_ASSETS.entry).href);
   for(const name of ['ColdCurrentNativeCaptureSourceSchema','MachineAssignmentSchema'])requireFixed(api[name]&&typeof api[name].parse==='function');
   for(const name of ['parseMachineAgentConfig','parseAnyStoredMachineOperationRecord','parseInstalledMachineRelease','parseMachineServiceInstallation',
    'protectedCapacityPolicyChain','parseStoredManagedWorkspace','inspectHistoricalManualNativeHostRecoveryData','parseOriginalNativeCapacityPolicyBytes',
    'assertOriginalNativeCapacityPhaseMember','readOriginalNativeCapacityPhaseFamily','manualNativeRetainedStorageGeneration','assertManualNativeStorageOwner',
    'parsePublishedDescriptor','parseMachineBootstrapState'])requireFixed(typeof api[name]==='function');
   requireFixed(typeof api.ProtectedMachineCapacitySnapshot==='function'&&typeof api.ProtectedStateDirectory==='function'&&typeof api.MachineIdentity.loadExisting==='function');
   owner.api=api;await recheckOriginalCurrentNativeReader(accepted);return api;
  })();void owner.actual.catch(actual=>{owner.first??={actual};first(actual);});
 }
 requireFixed(!owner.first);return owner.actual;
}
async function recheckOriginalCurrentNativeReader(accepted){
 const owner=originalCurrentNativeReaders.get(accepted);requireFixed(owner&&!owner.first&&owner.bootstrap);
 const profile=fixedCurrentNativeDataProfile(accepted.tool.nativeData);
 await owner.bootstrap.verifyReleaseTree(CURRENT_NATIVE_ASSETS.bootstrap,profile.bootstrapManifestSha256);
 const manifest=await owner.bootstrap.verifyReleaseTree(CURRENT_NATIVE_ASSETS.release,profile.manifestSha256);requireFixed(manifest.protocolVersion===1&&manifest.agentStateVersion===1&&manifest.nodeMajor===24&&manifest.architecture==='linux/amd64');
 for(const held of owner.originals){requireFixed(!held.closed&&identity(held.original)===identity(await held.file.stat({bigint:true}))
  &&identity(held.original)===identity(await fs.lstat(held.path,{bigint:true})));}
}
function currentSourceLocation(layout,participant,original){
 requireFixed(typeof original==='string'&&original.startsWith('/')&&!original.includes('\\')&&original.split('/').slice(1).every(part=>part&&part!=='.'&&part!=='..'));
 const roots=layout.roots.filter(root=>root.participant===participant&&(root.originalMountpoint==='/'||original===root.originalMountpoint||original.startsWith(root.originalMountpoint+'/')))
  .sort((a,b)=>b.originalMountpoint.length-a.originalMountpoint.length);
 requireFixed(roots.length>0&&(roots.length===1||roots[0].originalMountpoint.length>roots[1].originalMountpoint.length));
 const root=roots[0],relative=original.slice(root.originalMountpoint==='/'?1:root.originalMountpoint.length+1);
 return{root,path:root.mountpoint+(relative?'/'+relative:''),original};
}
function currentNamedLocation(layout,role,pathField){
 const root=layout.roots.find(root=>root.ordinal===role.rootOrdinal);requireFixed(root&&root.participant==='execution');relativePath(role[pathField]);
 return{root,path:root.mountpoint+'/'+role[pathField],original:(root.originalMountpoint==='/'?'':root.originalMountpoint)+'/'+role[pathField]};
}
async function inspectOriginalCurrentNativeData(accepted,begin){
 const api=await originalCurrentNativeReader(accepted),contract=begin.sourceContract;
 const expected=api.ColdCurrentNativeCaptureSourceSchema.parse(contract.source);
 requireFixed(digest(canonicalRecoveryColdWireJSON(expected))===contract.sourceIdentitySha256&&contract.sourceCutSha256===begin.sourceCutSha256);
 const layout=accepted.layout,roles=layout.protectedSourceRoles,retained=layout.roots.find(row=>row.ordinal===roles.retainedData.rootOrdinal);
 requireFixed(retained&&retained.participant==='execution'&&retained.filesystemUuid===expected.data.filesystemUuid
  &&retained.originalMountpoint===expected.data.mountpoint&&roles.retainedData.originalMountpoint===expected.data.mountpoint);
 const configAt=currentNamedLocation(layout,roles.originalAgentConfiguration,'relativePath');
 const configFile=await protectedFile(configAt.path,1048576,expected.configurationSha256);
 requireFixed(configFile.bytes.length===roles.originalAgentConfiguration.bytes&&digest(configFile.bytes)===roles.originalAgentConfiguration.sha256);
 const config=api.parseMachineAgentConfig(configFile.bytes.toString('utf8'));
 requireFixed(config.guiDelivery===undefined&&config.pendingCapacityPolicyHandoff===true&&config.nativeCapacityPolicySha256===expected.native.policySha256
  &&config.disk.filesystemUuid===expected.data.filesystemUuid&&config.disk.mountpoint===expected.data.mountpoint
  &&api.machineAgentConfigDigest(config)===expected.policy.configDigest);
 const directory=require('node:path').dirname(configAt.path),snapshot=new api.ProtectedMachineCapacitySnapshot();
 const stateRoot=retained.mountpoint+'/machine-agent',rawNamespaces={},cuts=[],operations=new Map(),workspaces=new Map(),families=new Map();let failure;
 const raw=async(name,maximum=65536)=>{const value=await snapshot.file(directory+'/'+name);requireFixed(Buffer.byteLength(value)<=maximum);return value;};
 const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
 const assignment=row=>{const value=api.MachineAssignmentSchema.parse(row);requireFixed(same(value,expected.assignment));return value;};
 const remember=(name,cut)=>{requireFixed(cuts.length<128);cuts.push({namespace:name,kind:cut.kind,present:cut.present,entries:String(cut.entries),bytes:String(cut.bytes),sha256:cut.sha256});};
 const collect=async(name,visit)=>{const rows=[];remember(name,await snapshot.history(stateRoot+'/'+name,async entry=>{
   requireFixed(rows.length<8192);rows.push({name:entry.name,bytes:entry.bytes,sha256:entry.sha256,raw:entry.text});await visit(entry);
  },true));rawNamespaces[name]=rows;};
 let result;
 try{
  const serviceRaw=await raw('service.json'),service=api.parseMachineServiceInstallation(serviceRaw);
  requireFixed(digest(Buffer.from(serviceRaw))===expected.native.serviceSha256&&service.installationId===expected.native.policy.installationId
   &&service.configurationSha256===expected.configurationSha256&&service.bootstrapAuthoritySha256===expected.software.bootstrapStateSha256&&same(service.assignment,expected.assignment));
  const managedBase='/var/lib/gaia-machine-installations/'+service.installationId,releaseBase=currentSourceLocation(layout,'execution',managedBase+'/release-root').path;
  requireFixed(configAt.original===managedBase+'/input/config.json','Only explicit current managed native installation, never standalone adoption');
  const selectedRaw=await raw('release.json'),selected=api.parseInstalledMachineRelease(selectedRaw);
  requireFixed(digest(Buffer.from(selectedRaw))===expected.software.selectionSha256&&selected.releaseId===expected.software.releaseId&&selected.manifestSha256===expected.software.manifestSha256);
  const policyRaw=await raw('native-capacity.json',16384),nativePolicy=api.parseOriginalNativeCapacityPolicyBytes(Buffer.from(policyRaw));
  requireFixed(digest(Buffer.from(policyRaw))===expected.native.policySha256&&same(nativePolicy,expected.native.policy)
   &&nativePolicy.build.agentReleaseSha256===selected.manifestSha256&&nativePolicy.build.independentlyQualifiedNativeProfileSha256===expected.native.qualifiedPlatformSha256
   &&same(expected.policy.assignment,expected.assignment)&&same(expected.policy.total,nativePolicy.total)&&same(config.capacity,nativePolicy.total));
  for(const[name,hash]of[['native-capacity-preparation-entered.json',expected.native.preparationEnteredSha256],['native-capacity-prepared.json',expected.native.preparationSha256]])
   requireFixed(digest(Buffer.from(await raw(name)))===hash);
  const rootNames=await snapshot.entries(stateRoot),allowed=new Set(['identity','workspaces','operations','workspace-admission-fences','fences','machine-capacity','machine-capacity-reconciled','machine-capacity-armed','machine-capacity-active']);
  requireFixed(rootNames.every(name=>allowed.has(name)));
  const identityRows=await snapshot.identityNamespace(stateRoot+'/identity');
  requireFixed(digest(Buffer.from(identityRows.get('machine.json')))===expected.identityStateSha256&&digest(Buffer.from(identityRows.get('assignment.json')))===expected.assignmentStateSha256);
  assignment(JSON.parse(identityRows.get('assignment.json')));
  const identityValue=await api.MachineIdentity.loadExisting(new api.ProtectedStateDirectory(stateRoot));
  requireFixed(identityValue.machineId===expected.assignment.machineId&&digest(Buffer.from(identityValue.publicKey))===expected.publicKeySha256&&identityValue.publicKey===service.publicKey);
  const pending=await snapshot.namespace(stateRoot+'/machine-capacity'),policyChain=api.protectedCapacityPolicyChain(pending);
  requireFixed(same(policyChain.current.handoff.policy,expected.policy)&&policyChain.policies.every(row=>same(assignment(row.assignment),expected.assignment)));
  const inputNames=await snapshot.entries(directory);let maintenance=null;
  if(inputNames.includes('manual-native-host-recovery.json'))maintenance=await api.inspectHistoricalManualNativeHostRecoveryData(directory,expected.bootId,contract.sourceCutSha256);
  else requireFixed(await api.completedManualNativeHostRecovery(directory)===undefined,'Initial source requires positive absence of every orphan marker/history');
  await collect('operations',async entry=>{requireFixed(entry.name.endsWith('.json'));const id=entry.name.slice(0,-5),value=api.parseAnyStoredMachineOperationRecord(entry.text,id);assignment(value.operation.binding);
   if(value.version===3&&value.retirement){requireFixed(value.operation.kind!=='workspace.ensure');api.assertActiveCapacityRetirement(value.operation,value.retirement);}operations.set(id,value);});
  await collect('workspaces',async entry=>{requireFixed(entry.name.endsWith('.json'));const value=api.parseStoredManagedWorkspace(entry.text,entry.name.slice(0,-5));assignment(value.binding);
   const ensure=operations.get(value.operationId);requireFixed(ensure&&ensure.operation.kind==='workspace.ensure'&&same(ensure.operation.binding,value.binding)
    &&api.machineCapacitySpecDigest(ensure.operation.spec)===api.machineCapacitySpecDigest(value.spec));workspaces.set(value.binding.workspaceId,value);});
  for(const name of ['workspace-admission-fences','fences','machine-capacity-reconciled','machine-capacity-armed'])await collect(name,async entry=>{
   // Raw immutable before-images and their qualified source predicate are retained;
   // no fence/receipt here is promoted into an original physical closure capability.
   JSON.parse(entry.text);
  });
  await collect('machine-capacity-active',async entry=>{const record=await api.assertOriginalNativeCapacityPhaseMember(snapshot,stateRoot+'/machine-capacity-active',entry);
   let family=families.get(record.activationId);if(!family){requireFixed(families.size<8192);family={records:[],raw:[]};families.set(record.activationId,family);}family.records.push(record);family.raw.push(entry);});
  const phaseFamilies=[];let sourcePublished=false;
  for(const[id,family]of families){
   const head=family.records.find(row=>row.kind==='header');requireFixed(head&&family.records.filter(row=>row.kind==='header').length===1);assignment(head.header.policy.assignment);
   requireFixed(policyChain.policies.some(row=>api.machineCapacityPolicyDigest(row)===head.header.policyDigest));
   const pages=family.records.filter(row=>row.kind==='page').sort((a,b)=>a.page.ordinal-b.page.ordinal),assembly=new api.ActiveCapacityChallengePages(head.header);
   for(const page of pages)assembly.add(page.page);
   const arm=family.records.find(row=>row.kind==='arm'),active=family.records.find(row=>row.kind==='active'),sealed=family.records.find(row=>row.kind==='sealed');
   if(arm){assembly.finish(id,head.header.heldSetRevision);const headRaw=family.raw.find(row=>row.name===id+'.header.json');
    requireFixed(arm.headerSha256===headRaw.sha256&&arm.pagesSha256===api.activeCapacityValueDigest(pages.map(row=>family.raw.find(entry=>entry.name===id+'.page-'+String(row.page.ordinal).padStart(3,'0')+'.json').sha256)));api.nativeCapacityReadyData(head.header,arm, family.raw.find(row=>row.name===id+'.arm.json').sha256);}
   requireFixed(!sealed||active);let complete=null;
   if(active){complete=await api.readOriginalNativeCapacityPhaseFamily(snapshot,stateRoot+'/machine-capacity-active',id);
    requireFixed(family.records.length===head.header.pageCount+3+(sealed?1:0));
    if(complete.arm.nativeBirth.bootId===expected.bootId&&same(complete.header.policy,expected.policy)
     &&same(complete.header.current.assignment,expected.assignment)&&complete.header.current.credentialEpoch===expected.credentialEpoch)sourcePublished=true;
   }else requireFixed(family.records.length===1+pages.length+(arm?1:0));
   phaseFamilies.push({activationId:id,complete:complete!==null,sealed:Boolean(sealed),unknown:!complete,records:family.records});
  }
  requireFixed(sourcePublished,'An actual source current native publication is required; Q kernel/process facts are never substituted');
  const owners=[];remember('managed-workspaces',await snapshot.historyStorageOwners(retained.mountpoint+'/managed-workspaces',async(workspaceId,entry)=>{
   requireFixed(owners.length<8192);api.assertManualNativeStorageOwner(JSON.parse(entry.text),expected.assignment,workspaceId);
   const workspace=workspaces.get(workspaceId);let generation=workspace?.binding.workspaceGeneration;
   if(generation===undefined){requireFixed(maintenance);const recovered=maintenance.recovery,current=recovered.cut;
    const owner=current.preserved.storageOwners.find(row=>row.workspaceId===workspaceId);requireFixed(owner&&owner.ownerSha256===entry.sha256);
    for(const preserved of current.preserved.namespaces.find(row=>row.name==='operations').rows){const found=rawNamespaces.operations.find(row=>row.name===preserved.name);requireFixed(found&&found.sha256===preserved.sha256&&found.bytes===preserved.bytes);}
    generation=api.manualNativeRetainedStorageGeneration(current,workspaceId,service,recovered.physicalHistory.map(row=>row.cut));
   }
   requireFixed(Number.isSafeInteger(generation)&&generation>0);owners.push({workspaceId,generation,bytes:entry.bytes,sha256:entry.sha256,raw:entry.text});
  },true));
  // Immutable complete original software is checked by CLEAN trusted code. No
  // code, service, namespace or initializer from the captured source is executed.
  const verifier=originalCurrentNativeReaders.get(accepted).bootstrap;
  const sourceManifest=await verifier.verifyReleaseTree(releaseBase+'/releases/'+selected.releaseId,selected.manifestSha256);
  const bootstrapRaw=await snapshot.file(releaseBase+'/bootstrap-current.json'),bootstrap=api.parseMachineBootstrapState(bootstrapRaw);
  requireFixed(digest(Buffer.from(bootstrapRaw))===expected.software.bootstrapStateSha256&&bootstrap.manifestSha256===expected.software.bootstrapManifestSha256);
  await verifier.verifyReleaseTree(releaseBase+'/launcher',bootstrap.manifestSha256);
  const bootstrapReceipt=await snapshot.file(releaseBase+'/bootstrap-history/'+bootstrap.operationId+'.installed.json');
  requireFixed(digest(Buffer.from(bootstrapReceipt))===expected.software.bootstrapReceiptSha256);const bootReceipt=JSON.parse(bootstrapReceipt);
  for(const[name,value]of Object.entries({...bootstrap,status:'installed',role:'trusted-bootstrap'}))requireFixed(bootReceipt[name]===value);
  let installationReceipt;
  await snapshot.history(releaseBase+'/installation-history',async entry=>{if(entry.sha256===expected.software.installationReceiptSha256){requireFixed(!installationReceipt);
   const value=shape(JSON.parse(entry.text),['version','status','operationId','releaseId','manifestSha256']);
   requireFixed(value.version===1&&value.status==='installed'&&value.releaseId===selected.releaseId&&value.manifestSha256===selected.manifestSha256&&entry.name===value.operationId+'.installed.json');installationReceipt={name:entry.name,raw:entry.text};}});
  requireFixed(installationReceipt);
  const distribution=roles.signedDistribution,descriptorFile=await protectedFile(currentNamedLocation(layout,distribution,'descriptorRelativePath').path,65536,expected.software.descriptorSha256),
   signatureFile=await protectedFile(currentNamedLocation(layout,distribution,'signatureRelativePath').path,64,expected.software.signatureSha256);
  const descriptor=api.parsePublishedDescriptor(descriptorFile.bytes),key=accepted.tool.nativeData.sourceSigningKeys.find(row=>row.sha256===expected.software.signingPublicKeySha256);
  requireFixed(key&&signatureFile.bytes.length===64&&crypto.verify(null,Buffer.concat([api.PUBLISHER_DOMAIN,descriptorFile.bytes]),crypto.createPublicKey({key:Buffer.from(key.spkiDerBase64,'base64'),type:'spki',format:'der'}),signatureFile.bytes));
  requireFixed(descriptor.manifest.sha256===selected.manifestSha256);for(const name of ['sourceRevision','architecture','nodeMajor','protocolVersion','agentStateVersion','imageId'])requireFixed(descriptor[name]===sourceManifest[name]);
  await snapshot.verify();await recheckOriginalCurrentNativeReader(accepted);
  result={version:1,profile:'gaia-current-native-source-inspection-data-v1',sourceContract:contract,inputDirectory:require('node:path').dirname(configAt.original),physicalReleaseRoot:managedBase+'/release-root',retainedData:{filesystemUuid:retained.filesystemUuid,originalMountpoint:retained.originalMountpoint,rootOrdinal:retained.ordinal},configurationDigest:api.machineAgentConfigDigest(config),
   service,identity:{machineId:identityValue.machineId,publicKey:identityValue.publicKey,raw:identityRows.get('machine.json'),assignmentRaw:identityRows.get('assignment.json')},
   policy:expected.policy,policyRows:[...pending].map(([name,raw])=>({name,raw})),namespaces:rawNamespaces,phaseFamilies,storageOwners:owners,
   recovered:maintenance?{sourceBootId:maintenance.sourceBootId,sourceCutSha256:maintenance.sourceCutSha256,approvalSha256:maintenance.recovery.approvalSha256,local:maintenance.recovery.local,completion:maintenance.recovery.completion,cut:maintenance.recovery.cut,maintenance:maintenance.recovery.maintenance??null,physicalHistory:maintenance.recovery.physicalHistory.map(row=>({approvalSha256:row.approvalSha256,cut:row.cut,local:row.local,completion:row.completion}))}:null,software:{selectionRaw:selectedRaw,bootstrapRaw,bootstrapReceipt,installationReceipt},cuts};
  requireFixed(Buffer.byteLength(JSON.stringify(result))<=8*1024*1024,'Complete native source DATA exceeds private slot budget');
 }catch(actual){failure={actual};first(actual);}
 try{await snapshot.close();}catch(actual){failure??={actual};first(actual);}
 if(failure)throw failure.actual;return result;
}
`;

export const COLD_ORIGINAL_EFFECT_PREDICATES_SOURCE = String.raw`
function originalCheckpointEffect(row, originalVoiceClaims) {
  requireFixed(row && typeof row==='object' && typeof row.id==='string' && typeof row.runId==='string'
    && typeof row.provider==='string' && typeof row.durableExecution==='boolean'
    && ['waiting','approved','rejected','executing','context_wait','consumed'].includes(row.status)
    && Array.isArray(originalVoiceClaims));
  const calls=typeof row.toolCalls==='string'?JSON.parse(row.toolCalls):row.toolCalls;
  requireFixed(Array.isArray(calls) && calls.length<=65536);
  const ids=new Set();let terminal=0,unaccepted=0,unknown=0;
  for(const call of calls){
    requireFixed(call && typeof call==='object' && typeof call.providerCallId==='string' && call.providerCallId.length>0
      && !ids.has(call.providerCallId) && typeof call.approvalRequired==='boolean'
      && ['not_required','pending','approved','rejected'].includes(call.approvalStatus)
      && ['pending','executing','succeeded','failed','skipped'].includes(call.executionStatus));
    sha(call.toolArgumentsHash);ids.add(call.providerCallId);
    // The actual DAO records immutable canonical terminal results, independent of optional output.
    // In particular a failed or consumed CHECKPOINT STATUS never substitutes for these call states.
    if(['succeeded','failed','skipped'].includes(call.executionStatus)){terminal+=1;continue;}
    const acceptedVoice=originalVoiceClaims.some(claim=>claim.runId===row.runId && claim.providerCallId===call.providerCallId);
    // Actual durable claim persists executing BEFORE callback; preadmission defer additionally
    // refuses any original voice claim. No wallclock, expired lease or approval decision is evidence.
    if(row.durableExecution && call.executionStatus==='pending' && !acceptedVoice)unaccepted+=1;
    else unknown+=1;
  }
  return {terminal,unaccepted,unknown,disposition:unknown?'accepted-outcome-unknown':unaccepted?'original-unaccepted':'original-terminal'};
}
function originalCheckpointInvocationEffect(row, checkpoints, originalVoiceClaims) {
  requireFixed(row && typeof row.id==='string' && typeof row.runId==='string' && Array.isArray(checkpoints)
    && (row.providerRefs===null || Array.isArray(row.providerRefs)));
  const provider=value=>value==='google'?'google_generate_content':value==='vertex'?'vertex_generate_content':['anthropic','azure_anthropic'].includes(value)?'anthropic_messages':value;
  const refs=row.providerRefs||[],matches=[];
  for(const checkpoint of checkpoints){
    if(checkpoint.runId!==row.runId)continue;
    const calls=typeof checkpoint.toolCalls==='string'?JSON.parse(checkpoint.toolCalls):checkpoint.toolCalls;
    requireFixed(Array.isArray(calls));
    for(const call of calls)if(refs.some(ref=>ref && ref.providerToolCallId===call.providerCallId && provider(ref.provider)===checkpoint.provider))matches.push({checkpoint,call});
  }
  // Actual lifecycle refuses ambiguous canonical identities; a display status cannot repair them.
  requireFixed(matches.length<=1,'COLD_AMBIGUOUS_ORIGINAL_CHECKPOINT_IDENTITY');
  if(matches.length===0)return 'accepted-outcome-unknown';
  const actual=matches[0];
  return originalCheckpointEffect({...actual.checkpoint,toolCalls:[actual.call]},originalVoiceClaims).disposition;
}
function originalRoutedInvocationEffect(row) {
  requireFixed(row && typeof row.invocationId==='string' && typeof row.status==='string');sha(row.requestHash);
  requireFixed(['pending','dispatched','succeeded','failed','timed_out','outcome_unknown'].includes(row.status));
  // A successful original response may legitimately serialize no result, leaving resultHash NULL.
  if(row.status==='succeeded' && row.completedAt!==null && row.completedAt!==undefined){
    requireFixed(row.resultHash===null || row.resultHash===undefined || /^[a-f0-9]{64}$/.test(row.resultHash));
    return 'original-terminal';
  }
  // No inference from failed/timed-out/pending names, deadline expiry, or a missing result hash.
  return 'accepted-outcome-unknown';
}
function originalWebhookEffect(delivery, runs) {
  requireFixed(delivery && typeof delivery.id==='string' && Array.isArray(runs));
  const matches=runs.filter(run=>run.triggerKind==='webhook_delivery' && run.triggerId===delivery.id);
  requireFixed(matches.length<=1,'COLD_AMBIGUOUS_ORIGINAL_WEBHOOK_RUN');
  if(matches.length!==1)return 'accepted-outcome-unknown';
  const run=matches[0],clear=value=>value.processingToken===null && value.processingOwnerId===null && value.processingLeaseExpiresAt===null;
  if(delivery.status==='processed' && delivery.processedAt!==null && delivery.processedAt!==undefined
    && run.status==='succeeded' && run.finishedAt!==null && run.finishedAt!==undefined && clear(delivery) && clear(run))return 'original-terminal';
  if(['received','queued'].includes(delivery.status) && run.status==='queued' && delivery.attempts===0 && run.attempts===0
    && clear(delivery) && clear(run))return 'original-unaccepted';
  return 'accepted-outcome-unknown';
}
`;

export const COLD_COMPLETE_EFFECT_SCAN_SOURCE = String.raw`
// Canonical DAO identities from current76 public source. Every other once-only relation remains
// explicit unknown; an external schema domain never turns an accepted outcome into unaccepted.
const ORIGINAL_ROUTED_EFFECT_TABLES=new Set(['public.connected_device_routed_invocations','public.workspace_routed_invocations',
 'public.workspace_machine_routed_invocations','public.bot_delivery_routed_invocations']);
function originalEffectProfile(relation){
 const names={'public.run_approval_checkpoints':'checkpoint','public.tool_invocations':'tool-invocation',
  'public.voice_tool_operations':'provider','public.webhook_deliveries':'webhook','public.execution_runs':'webhook',
  'public.workspace_machine_operations':'machine-operation'};
 return ORIGINAL_ROUTED_EFFECT_TABLES.has(relation.identity)?'routed-invocation':names[relation.identity]
  ??(relation.domains.includes('once-only')?'provider':null);
}
function originalEffectContextSQL(relation,catalog){
 const origin=originalEffectProfile(relation);if(origin===null)return 'NULL::pg_catalog.bytea';
 const own=name=>{requireFixed(relation.columns.some(column=>column.name===name),'COLD_EFFECT_SOURCE_COLUMN_MISSING');return 'cold_source_row.'+quoteIdentifier(name);};
 const fields=names=>'pg_catalog.jsonb_build_object('+names.flatMap(name=>[quoteLiteral(name),own(name)]).join(',')+')';
 const requireRelation=(name,columns)=>{const found=catalog.relations.find(row=>row.identity===name);requireFixed(found&&columns.every(name=>found.columns.some(column=>column.name===name)),
  'COLD_EFFECT_SOURCE_RELATION_MISSING');return qualifiedSqlRelation(name);};
 let row='NULL::pg_catalog.jsonb',context="'[]'::pg_catalog.jsonb";
 if(relation.identity==='public.run_approval_checkpoints'){
  row=fields(['id','runId','provider','durableExecution','status','toolCalls']);
  const table=requireRelation('public.voice_tool_operations',['runId','providerCallId']);
  context="COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('runId',claim.\"runId\",'providerCallId',claim.\"providerCallId\")) FROM "+table+' AS claim WHERE claim."runId"='+own('runId')+"),'[]'::pg_catalog.jsonb)";
 }else if(relation.identity==='public.tool_invocations'){
  row=fields(['id','runId','providerRefs']);
  const table=requireRelation('public.run_approval_checkpoints',['id','runId','provider','durableExecution','status','toolCalls']);
  const claims=requireRelation('public.voice_tool_operations',['runId','providerCallId']);
  context="pg_catalog.jsonb_build_object('checkpoints',COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',cp.id,'runId',cp.\"runId\",'provider',cp.provider,'durableExecution',cp.\"durableExecution\",'status',cp.status,'toolCalls',cp.\"toolCalls\")) FROM "+table+' AS cp WHERE cp."runId"='+own('runId')+"),'[]'::pg_catalog.jsonb),'claims',COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('runId',cl.\"runId\",'providerCallId',cl.\"providerCallId\")) FROM "+claims+' AS cl WHERE cl."runId"='+own('runId')+"),'[]'::pg_catalog.jsonb))";
 }else if(ORIGINAL_ROUTED_EFFECT_TABLES.has(relation.identity))row=fields(['invocationId','status','requestHash','resultHash','completedAt']);
 else if(relation.identity==='public.voice_tool_operations')row=fields(['id','state']);
 else if(relation.identity==='public.webhook_deliveries'){
  row=fields(['id','status','processedAt','attempts','processingToken','processingOwnerId','processingLeaseExpiresAt']);
  const table=requireRelation('public.execution_runs',['id','triggerKind','triggerId','status','finishedAt','attempts','processingToken','processingOwnerId','processingLeaseExpiresAt']);
  context="COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',er.id,'triggerKind',er.\"triggerKind\",'triggerId',er.\"triggerId\",'status',er.status,'finishedAt',er.\"finishedAt\",'attempts',er.attempts,'processingToken',er.\"processingToken\",'processingOwnerId',er.\"processingOwnerId\",'processingLeaseExpiresAt',er.\"processingLeaseExpiresAt\")) FROM "+table+' AS er WHERE er."triggerKind"=\'webhook_delivery\' AND er."triggerId"='+own('id')+"),'[]'::pg_catalog.jsonb)";
 }else if(relation.identity==='public.execution_runs')row=fields(['id','status','triggerKind','triggerId','finishedAt','attempts','processingToken','processingOwnerId','processingLeaseExpiresAt']);
 else if(relation.identity==='public.workspace_machine_operations')row=fields(['id','state','requestDigest']);
 return "pg_catalog.jsonb_send(pg_catalog.jsonb_build_object('row',"+row+",'context',"+context+'))';
}
function originalEffectDisposition(relation,payload){
 if(payload===null)return 'not-effect';const data=shape(payload,['row','context']),row=data.row;
 if(relation.identity==='public.run_approval_checkpoints')return originalCheckpointEffect(row,data.context).disposition;
 if(relation.identity==='public.tool_invocations'){
  const context=shape(data.context,['checkpoints','claims']);return originalCheckpointInvocationEffect(row,context.checkpoints,context.claims);
 }
 if(ORIGINAL_ROUTED_EFFECT_TABLES.has(relation.identity))return originalRoutedInvocationEffect(row);
 if(relation.identity==='public.voice_tool_operations'){
  requireFixed(row&&typeof row.id==='string'&&['started','completed','uncertain','not_executed'].includes(row.state));
  // Only genuine repository.finish completed or not_executed seals this original claim.
  return ['completed','not_executed'].includes(row.state)?'original-terminal':'accepted-outcome-unknown';
 }
 if(relation.identity==='public.webhook_deliveries')return originalWebhookEffect(row,data.context);
 // An execution row alone, a prepared machine intent, a failed/expired lease, and an unclassified
 // provider relation do not prove that an effect was never accepted. Retain complete unknowns.
 return 'accepted-outcome-unknown';
}
class OriginalSqlEffectInventory {
 constructor(relation){this.relation=relation;this.origin=originalEffectProfile(relation);this.rows=0;this.notEffect=0;this.terminal=0;this.unknown=0;this.unaccepted=0;this.explicit=[];
  this.hash=crypto.createHash('sha256').update('GAIA-COLD-ORIGINAL-SQL-EFFECT-RECORDS-1\0'+relation.identity+'\0');
  this.predicateSha256=digest(Buffer.from(originalEffectContextSQL.toString()+originalEffectDisposition.toString()+originalCheckpointEffect.toString()
   +originalCheckpointInvocationEffect.toString()+originalRoutedInvocationEffect.toString()+originalWebhookEffect.toString()));}
 add(recordSha256,payload,budget){
  this.rows++;this.hash.update(framed(Buffer.from(recordSha256,'hex')));const disposition=originalEffectDisposition(this.relation,payload);
  if(disposition==='not-effect'){this.notEffect++;return;}if(disposition==='original-terminal'){this.terminal++;return;}
  if(disposition==='original-unaccepted')this.unaccepted++;else this.unknown++;
  requireFixed(this.origin!==null);const effect={inventoryIdentity:'sql:'+this.relation.identity,origin:this.origin,disposition,
   identity:this.relation.identity+':'+String(this.rows)+':'+recordSha256,originalRecordSha256:recordSha256,
   requestSha256:disposition==='original-unaccepted'?digest(Buffer.from(JSON.stringify(canonical(payload.row)))):null,
   resultSha256:null,predicateSha256:this.predicateSha256,originalAuthoritySha256:disposition==='original-unaccepted'?recordSha256:null};
  const bytes=Buffer.byteLength(JSON.stringify(effect))+1;budget.effectBytes=(budget.effectBytes??2)+bytes;
  requireFixed(budget.effectBytes<=1048576,'COLD_COMPLETE_EFFECT_RECORDS_BOUND');this.explicit.push(effect);
 }
 finish(root){requireFixed(root.rows===this.rows);return {inventory:{identity:'sql:'+this.relation.identity,source:'sql',sourceIdentity:this.relation.identity,
  origin:this.origin,sourceRootSha256:root.immutableSha256,records:this.rows,originalRecordsSha256:this.hash.digest('hex'),predicateSha256:this.predicateSha256,
  notEffectRecords:this.notEffect,terminalRecords:this.terminal,unacceptedRecords:this.unaccepted,unknownRecords:this.unknown,explicitTerminalRecords:0,
  explicitRecordsSha256:digest(Buffer.from(JSON.stringify(['gaia-cold-effect-explicit-v1',this.explicit])))},effects:this.explicit};}
}
`;

export const COLD_CURRENT_SOURCE_MAIN_SOURCE = String.raw`
function currentSourceOriginalPath(layout,record){
 const root=layout.roots.find(row=>row.ordinal===record.rootOrdinal);requireFixed(root);const path=new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(Buffer.from(record.pathBase64,'base64'));
 requireFixed(Buffer.from(path).toString('base64')===record.pathBase64);return {root,path,original:(root.originalMountpoint==='/'?'':root.originalMountpoint)+'/'+path};
}
function currentSourceFileRole(layout,native,record){
 const {root,path,original}=currentSourceOriginalPath(layout,record);
 if(root.participant==='azure-backend')for(const carrier of layout.protectedSourceRoles.backendCarriers??[])if(carrier.role==='backend-unit'){
  const stems=['service',carrier.unit,...carrier.unit.split('-').slice(0,-1).map((_,index)=>carrier.unit.split('-').slice(0,index+1).join('-')+'-.service')];
  for(const base of ['/etc/systemd/system/','/run/systemd/system/','/usr/local/lib/systemd/system/','/usr/lib/systemd/system/','/lib/systemd/system/'])
   for(const stem of stems){const prefix=base+stem+'.d';requireFixed(original!==prefix&&!original.startsWith(prefix+'/'),'COLD_BACKEND_UNIT_DROPINS_UNSUPPORTED');}
 }
 if(root.participant==='azure-backend'&&layout.protectedSourceRoles.backendCarriers!==undefined
   &&original.startsWith('/etc/gaia-recovery/backend/')&&/^config(?:\..+)?\.(?:yaml|yml|json)$/.test(original.slice('/etc/gaia-recovery/backend/'.length)))
  requireFixed(original==='/etc/gaia-recovery/backend/config.yaml','COLD_BACKEND_CONFIGURATION_OVERLAY_UNSUPPORTED');
 if(record.kind==='directory')return null;
 const selected=layout.protectedSourceRoles,distribution=selected.signedDistribution;
 if(root.ordinal===distribution.rootOrdinal&&path===distribution.descriptorRelativePath)return {role:'signed-descriptor',mutable:false};
 if(root.ordinal===distribution.rootOrdinal&&path===distribution.signatureRelativePath)return {role:'signed-signature',mutable:false};
 if(root.participant==='execution'){
  const input=native.inputDirectory+'/',data=native.sourceContract.source.data.mountpoint,state=data+'/machine-agent/';
  if(original.startsWith(input)){
   const name=original.slice(input.length),fixed={'config.json':'agent-configuration','service.json':'agent-service','native-capacity.json':'native-policy',
    'native-capacity-preparation-entered.json':'native-preparation-entered','native-capacity-prepared.json':'native-preparation-result','release.json':'software-selection'};
   return {role:fixed[name]??'source-capacity-history',mutable:name!=='release.json'};
  }
  if(original.startsWith(state)){
   const name=original.slice(state.length);return {role:name==='identity/machine.json'?'agent-identity':name==='identity/assignment.json'?'agent-assignment':
    name.startsWith('operations/')?'source-operation-history':name.startsWith('workspaces/')?'workspace-history':'source-capacity-history',mutable:true};
  }
  if(original.startsWith(data+'/managed-workspaces/')&&/^[a-f0-9-]{36}\/owner\.json$/.test(original.slice((data+'/managed-workspaces/').length)))return {role:'workspace-owner',mutable:true};
  const release=native.physicalReleaseRoot;
  if(original===release+'/bootstrap-current.json')return {role:'bootstrap-state',mutable:false};
  if(original.startsWith(release+'/bootstrap-history/')&&original.endsWith('.installed.json'))return {role:'bootstrap-receipt',mutable:false};
  if(original.startsWith(release+'/installation-history/')&&original.endsWith('.installed.json'))return {role:'installed-receipt',mutable:false};
  if(original===release+'/launcher/release-manifest.json')return {role:'bootstrap-manifest',mutable:false};
  if(original===release+'/releases/'+native.sourceContract.source.software.releaseId+'/release-manifest.json')return {role:'signed-manifest',mutable:false};
 }
 if(root.participant==='azure-backend'){
  const selectedCarrier=(selected.backendCarriers??[]).filter(carrier=>carrier.rootOrdinal===root.ordinal&&carrier.relativePath===path);
  requireFixed(selectedCarrier.length<=1);if(selectedCarrier.length===1)return {role:selectedCarrier[0].role,mutable:false,expected:selectedCarrier[0]};
  const role={'/etc/gaia-recovery/backend/config.yaml':'backend-configuration','/etc/gaia-recovery/backend/execution.json':'backend-execution',
   '/etc/gaia/recovery-owned-machine-authority.json':'backend-authority'}[original];if(role)return {role,mutable:true};
 }
 return null;
}
function assertCurrentBackendUnit(text,arguments_){
 const commands=text.split(/\r?\n/).filter(line=>/^[\t ]*Exec[A-Za-z0-9]*[\t ]*=/.test(line));
 requireFixed(arguments_.every(value=>typeof value==='string'&&/^[A-Za-z0-9/_.:@=+-]+$/.test(value))&&commands.length===1
  &&commands[0]==='ExecStart='+arguments_.join(' '),'COLD_QUALIFIED_ORIGINAL_UNIT_ENTRY_DIFFERS');
}
async function collectCurrentSourceFilesystem(accepted,budget,native,engines,originalBackend){
 const roots=accepted.layout.roots,rootByOrdinal=new Map(roots.map(root=>[root.ordinal,root])),fullScanRoots=[],immutableFileTrees=[],originalFileTrees=[],partitions=[],authorityFiles=[],seen=new Set();
 const commandEffects=[];let active;
 await withOriginalFilesystemRecords(accepted,async record=>{
  if(record.type==='root'){
   requireFixed(!active);const root=rootByOrdinal.get(record.ordinal);requireFixed(root&&!seen.has(root.ordinal));seen.add(root.ordinal);
   active={root,stack:[{path:'',record,lastName:null}],partition:new OriginalFilesystemPartition(root,record,accepted.layout,accepted.tool,engines.postgresStorage,
    engines.postgresConfiguration,engines.redisStorage,engines.redisManifest,null,native),hash:crypto.createHash('sha256'),nodes:0,bytes:0};
   active.hash.update(framed(Buffer.from(JSON.stringify(canonical(record)))));return;
  }
  if(record.type==='node'){
   requireFixed(active&&active.root.ordinal===record.rootOrdinal);const {path}=originalScannedChild(active.stack,record);active.partition.add(record);
   active.hash.update(framed(Buffer.from(JSON.stringify(canonical(record)))));active.nodes++;if(record.kind==='file')active.bytes+=Number(BigInt(record.bytes));
   requireFixed(Number.isSafeInteger(active.bytes));const role=currentSourceFileRole(accepted.layout,native,record);
   if(role){requireFixed(record.kind==='file'&&record.links==='1'&&record.uid==='0'&&(BigInt(record.mode)&0o022n)===0n&&authorityFiles.length<512,'COLD_COMPLETE_CURRENT_AUTHORITY_FILE_BOUND');
    const {original}=currentSourceOriginalPath(accepted.layout,record),bytes=await readOriginalScannedProtectedFile(active.root,record,active.stack.map(row=>row.record),1048576);
    const row={role:role.role,mutable:role.mutable,filesystemUuid:active.root.filesystemUuid,path:original,rootOrdinal:active.root.ordinal,relativePath:path,
     bytes:bytes.length,sha256:digest(bytes),uid:Number(record.uid),gid:Number(record.gid),mode:Number(BigInt(record.mode)&0o7777n),rawBase64:bytes.toString('base64')};
    if(role.expected){requireFixed(row.bytes===role.expected.bytes&&row.sha256===role.expected.sha256,'COLD_QUALIFIED_BACKEND_CARRIER_DIFFERS');
      const text=new TextDecoder('utf8',{fatal:true}).decode(bytes);
      if(role.role==='backend-software'){const manifest=normalChildStrictJson(bytes);requireFixed(manifest.name==='@gaia-framework/backend-core'&&typeof manifest.version==='string',
        'COLD_ACTUAL_BACKEND_PACKAGE_MANIFEST_REQUIRED');}
      else{const arguments_=[originalBackend.record.process.executable,...originalBackend.record.process.execArgv,...originalBackend.record.process.argv.slice(1)];
        assertCurrentBackendUnit(text,arguments_);}}
    budget.bytes+=Buffer.byteLength(JSON.stringify(row))+1;requireFixed(budget.bytes<=10*1024*1024,'COLD_COMPLETE_SOURCE_AUTHORITY_BYTES_BOUND');authorityFiles.push(row);bytes.fill(0);
   }
   const location=currentSourceOriginalPath(accepted.layout,record),commandPrefix=native.sourceContract.source.data.mountpoint+'/managed-workspaces/';
   if(active.root.participant==='execution'&&location.original.startsWith(commandPrefix)&&/^[a-f0-9-]{36}\/supervisor\/commands(?:\/|$)/.test(location.original.slice(commandPrefix.length))&&record.kind!=='directory'){
    // A pathname/JSON status or missing journal cannot certify never-executed.
    // The complete physical byte/census commitment is preserved as unknown.
    requireFixed(record.kind==='file'&&commandEffects.length<8192,'COLD_COMMAND_JOURNAL_CENSUS_BOUND');
    const relative=location.original.slice(commandPrefix.length),metadata=/^[a-f0-9-]{36}\/supervisor\/commands\/(?:gui-activity-v1|gui-uncontained-v1|working-directory\.json)$/.test(relative);
    if(!metadata){const row={inventoryIdentity:'filesystem:current-workspace-command-journals',origin:'command-journal',disposition:'accepted-outcome-unknown',
     identity:active.root.filesystemUuid+':'+location.original,originalRecordSha256:record.contentSha256,requestSha256:null,resultSha256:null,
     predicateSha256:digest(Buffer.from(collectCurrentSourceFilesystem.toString())),originalAuthoritySha256:null};
     budget.effectBytes+=Buffer.byteLength(JSON.stringify(row))+1;requireFixed(budget.effectBytes<=1048576);commandEffects.push(row);}
   }
   if(record.kind==='directory')active.stack.push({path,record,lastName:null});return;
  }
  if(record.type==='root-end'){
   requireFixed(active&&active.root.ordinal===record.ordinal);const partition=active.partition.finish();fullScanRoots.push({identity:active.root.filesystemUuid,
    rootOrdinal:active.root.ordinal,participant:active.root.participant,nodes:active.nodes,bytes:active.bytes,sha256:active.hash.digest('hex')});
   immutableFileTrees.push(partition.immutableTree);originalFileTrees.push(partition.originalTree);partitions.push({filesystemUuid:active.root.filesystemUuid,
    directoryPolicy:partition.directoryPolicy,rolesSha256:partition.rolesSha256,transformed:partition.transformed,engineFiles:partition.engineFiles,preparationFiles:partition.preparationFiles,engines:partition.engines});active=undefined;return;
  }
  requireFixed(record.type==='complete'&&!active&&seen.size===roots.length);
 });
 requireFixed(seen.size===roots.length&&!active&&new Set(authorityFiles.map(row=>row.filesystemUuid+row.path)).size===authorityFiles.length);
 const named=(path,hash)=>{const rows=authorityFiles.filter(row=>row.path===path&&row.sha256===hash);requireFixed(rows.length===1,'COLD_NATIVE_SCANNED_AUTHORITY_PREFIX_DIFFERS');return rows[0];};
 const expected=native.sourceContract.source,data=expected.data.mountpoint;
 named(native.inputDirectory+'/config.json',expected.configurationSha256);named(native.inputDirectory+'/service.json',expected.native.serviceSha256);
 named(data+'/machine-agent/identity/machine.json',expected.identityStateSha256);named(data+'/machine-agent/identity/assignment.json',expected.assignmentStateSha256);
 for(const [namespace,rows]of Object.entries(native.namespaces))for(const row of rows)named(data+'/machine-agent/'+namespace+'/'+row.name,row.sha256);
 for(const row of native.storageOwners)named(data+'/managed-workspaces/'+row.workspaceId+'/owner.json',row.sha256);
 const roleSet=new Set(authorityFiles.map(row=>row.role));for(const role of ['agent-identity','agent-assignment','agent-configuration','agent-service','native-policy','native-preparation-entered',
  'native-preparation-result','software-selection','signed-descriptor','signed-signature','signed-manifest','installed-receipt','bootstrap-state','bootstrap-manifest','bootstrap-receipt'])requireFixed(roleSet.has(role),'COLD_CURRENT_SOURCE_ROLE_MISSING');
 return {version:1,profile:'gaia-current-composite-source-filesystem-v1',fullScanRoots,immutableFileTrees,originalFileTrees,
  commandEffects,filesystemPartitionPolicy:{version:1,profile:'gaia-current-source-filesystem-partition-v1',roots:partitions},authorityFiles};
}
async function joinCurrentSourceSql(accepted,pg,catalog,roots,slots,native){
 const expected=native.sourceContract.source,a=expected.assignment,uuid=value=>{requireFixed(typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value));return quoteLiteral(value)+'::pg_catalog.uuid';};
 const read=async(name,key,value)=>{requireFixed(Object.hasOwn(CURRENT_SOURCE_SQL_SELECTORS,'public.'+name));const rel=catalog.relations.find(row=>row.identity==='public.'+name),column=rel?.columns.find(column=>column.name===key);
  requireFixed(column&&['pg_catalog.uuid','pg_catalog.text','pg_catalog.varchar'].includes(column.type));uuid(value);
  const raw=await pg.query('SELECT pg_catalog.to_jsonb(s)::pg_catalog.text FROM ONLY '+qualifiedSqlRelation('public.'+name)+' AS s WHERE '+quoteIdentifier(key)+'='+(column.type==='pg_catalog.uuid'?uuid(value):quoteLiteral(value))+' ORDER BY pg_catalog.to_jsonb(s)::pg_catalog.text');
  requireFixed(raw.length<=512);return raw.map(row=>{requireFixed(row.length===1&&Buffer.isBuffer(row[0])&&row[0].length>0&&row[0].length<=1048576);
   return {row:normalChildStrictJson(row[0]),rawBase64:row[0].toString('base64'),rowSha256:digest(row[0])};});};
 const one=rows=>{requireFixed(rows.length===1);return rows[0];},computer=one(await read('workspace_computers','id',a.computerId)),machine=one(await read('workspace_execution_machines','id',a.machineId));
 requireFixed(computer.row.userId===a.userId&&computer.row.assignmentGeneration===a.assignmentGeneration
  &&Number.isSafeInteger(computer.row.revision)&&computer.row.revision>0&&computer.row.status!=='deleted');
 requireFixed(machine.row.id===a.machineId&&machine.row.computerId===a.computerId&&machine.row.assignmentGeneration===a.assignmentGeneration&&machine.row.userId===a.userId&&machine.row.credentialEpoch===expected.credentialEpoch
  &&machine.row.publicKey===native.identity.publicKey&&machine.row.status==='enrolled'&&machine.row.revokedAt===null,'COLD_NATIVE_CURRENT_SQL_IDENTITY_DIFFERS');
 const registrations=await read('workspace_machine_capacity_registrations','computerId',a.computerId),policies=await read('workspace_machine_capacity_policies','computerId',a.computerId),
  registration=one(registrations.filter(row=>row.row.id===expected.policy.id)),policy=one(policies.filter(row=>row.row.id===expected.policy.id&&row.row.revision===expected.policy.revision));
 const api=await originalCurrentNativeReader(accepted);
 requireFixed(JSON.stringify(canonical(policy.row.policy))===JSON.stringify(canonical(expected.policy))&&policy.row.digest===api.machineCapacityPolicyDigest(expected.policy)
  &&policy.row.configDigest===expected.policy.configDigest&&registration.row.machineId===a.machineId&&registration.row.userId===a.userId,
  'COLD_NATIVE_CURRENT_SQL_POLICY_REGISTRATION_DIFFERS');
 const credentials=await read('workspace_machine_credentials','machineId',a.machineId),connections=await read('workspace_machine_connections','machineId',a.machineId),heads=await read('workspace_machine_connection_heads','machineId',a.machineId),
  reservations=await read('workspace_machine_capacity_reservations','computerId',a.computerId),operations=await read('workspace_machine_operations','computerId',a.computerId),
  routed=await read('workspace_machine_routed_invocations','targetId',a.machineId);
 // Guest and SQL outcomes are separately factual. In particular SQL prepared/null
 // may coexist with guest unknown/no-code; never normalize either into the other.
 const guest=new Map(native.namespaces.operations.map(entry=>[entry.name.slice(0,-5),entry]));
 for(const actual of operations){const row=actual.row;requireFixed(row.computerId===a.computerId&&row.userId===a.userId);
  if(guest.has(row.id)){requireFixed(row.machineId===a.machineId&&row.assignmentGeneration===a.assignmentGeneration);}${' '}
  if(guest.has(row.id)){const entry=guest.get(row.id),parsed=api.parseAnyStoredMachineOperationRecord(entry.raw,row.id);requireFixed(row.requestDigest===parsed.operation.requestDigest
   &&JSON.stringify(canonical(row.operation))===JSON.stringify(canonical(parsed.operation)));}}
 for(const entry of guest){requireFixed(operations.filter(row=>row.row.id===entry[0]&&row.row.machineId===a.machineId&&row.row.assignmentGeneration===a.assignmentGeneration).length===1,'COLD_GUEST_OPERATION_SQL_PREFIX_MISSING');}
 for(const row of reservations){requireFixed(row.row.computerId===a.computerId&&row.row.userId===a.userId&&['held','released'].includes(row.row.accounting));
  const ensure=operations.find(op=>op.row.id===row.row.ensureOperationId);requireFixed(ensure&&ensure.row.operation.kind==='workspace.ensure','COLD_ORIGINAL_HELD_ENSURE_MISSING');}
 const tableRoot=name=>{const rows=roots.filter(row=>row.relation==='public.'+name);requireFixed(rows.length===1);return rows[0];};
 for(const name of Object.keys(CURRENT_SOURCE_SQL_SELECTORS).map(name=>name.slice(7)))tableRoot(name);
 const completeRows=slots.filter(row=>Object.hasOwn(CURRENT_SOURCE_SQL_SELECTORS,row.relation));requireFixed(completeRows.length<=512);
 return {version:1,profile:'gaia-current-native-source-sql-v1',source:{...expected,computerRevision:computer.row.revision,registrationId:registration.row.id,
  registrationRowSha256:registration.rowSha256},computer,machine,registrations,policies,credentials,connections,heads,reservations,operations,routed,
  rows:completeRows,relationRoots:Object.keys(CURRENT_SOURCE_SQL_SELECTORS).map(name=>tableRoot(name.slice(7)))};
}
async function runOriginalCurrentSourceCollector(){
 requireFixed(process.argv.length===2&&process.argv[1]==='/opt/gaia-recovery/collector/current.cjs','COLD_CURRENT_ROOT_FIXED_MODE_REQUIRED');
 const input=new OriginalCollectorInput(process.stdin),begin=await input.begin();requireFixed(begin.purpose==='source-Q'&&begin.sourceContract,'COLD_CURRENT_SOURCE_CONTRACT_REQUIRED');
 const accepted=await readFixedCollectorProfiles(begin),source=await readOriginalSourceRuntimeInput(begin),tool=accepted.tool;
 requireFixed(tool.version===3&&accepted.layout.version===3);const native=await inspectOriginalCurrentNativeData(accepted,begin);
 const pgOwner=attachOriginalEngineSocket(process.env.GAIA_COLD_PG_FD),redisOwner=attachOriginalEngineSocket(process.env.GAIA_COLD_REDIS_FD),
  evidence=await readOriginalEngineEvidence(begin,tool,accepted.layout,pgOwner,redisOwner,source),pg=new Postgres(pgOwner),redis=new OriginalRedis(redisOwner);
 await pg.start(tool.postgres);
 const identity=await originalPostgresIdentity(pg,tool,evidence),catalog=await qualifiedOriginalCatalog(pg,accepted.schema,tool.postgres.major),
  storage=await collectOriginalPostgresStorage(pg,tool,identity),history=await collectOriginalCommitHistory(pg,storage.commitRange),
  redisStorage=await collectOriginalRedisStorage(redis,tool,'/run/gaia-recovery/work/redis/data'),manifestBytes=await originalReadonlyManifest(accepted),
  manifest=manifestBytes===null?null:originalRedisManifest(manifestBytes),recordSha256=digest(Buffer.from(JSON.stringify(source.original.backend.record)+'\n')),
  normalEnvironment=projectRecoveryColdNormalEnvironment(source.original.backend.record.environment,recordSha256);
 for(const carrier of accepted.layout.protectedSourceRoles.backendCarriers??[]){
  requireFixed(source.original.version===2&&carrier.unit===source.original.backend.executionContext.unit
    &&source.original.backend.record.process.argv[1]===carrier.entrypoint,'COLD_BACKEND_CARRIER_ORIGINAL_FIRST_CONTEXT_DIFFERS');
  if(carrier.role==='backend-unit')requireFixed(carrier.relativePath.split('/').at(-1)===source.original.backend.executionContext.unit,
    'COLD_QUALIFIED_ORIGINAL_UNIT_IDENTITY_DIFFERS');
 }
 const indexBudget={bytes:2},budget={bytes:Buffer.byteLength(JSON.stringify({normalConfiguration:evidence.normalConfiguration.projection,normalEnvironment,native}))+128,
  effectBytes:2,keyInventoryBytes:2},roots=[],rows=[],indices=[],sqlKeys=[],inventories=[],effects=[],blobRows={media:[],references:[],webhooks:[],additional:[]};
 requireFixed(budget.bytes<=10*1024*1024);
 for(const relation of catalog.relations){const observed=await collectOriginalRelation(pg,relation,catalog,begin,tool.semanticProjectionSha256,tool.applicationSchemaSha256,budget);
  roots.push(observed.root);rows.push(...observed.slots);sqlKeys.push(...observed.machineKeys);inventories.push(observed.effect.inventory);effects.push(...observed.effect.effects);
  const group={'public.media':'media','public.media_references':'references','public.webhook_deliveries':'webhooks'}[relation.identity];if(group)blobRows[group]=observed.blobRows;
  for(const key of [...(relation.primaryKey.length?[{index:'PRIMARY',columns:relation.primaryKey}]:[]),...relation.uniqueKeys.map(key=>({index:key.name,columns:key.columns}))])
   indices.push(await collectNamedIndex(pg,relation,key,catalog.codecs,indexBudget));
 }
 const pgBinding=accepted.layout.postgres,prefix=pgBinding.relativeDataDirectory+'/',postgresConfiguration=evidence.evidence.postgres.sourceConfiguration
  .filter(row=>row.rootOrdinal===pgBinding.rootOrdinal&&row.relativePath.startsWith(prefix)).map(row=>({path:row.relativePath.slice(prefix.length),present:row.present,bytes:row.bytes,sha256:row.sha256}));
 const files=await collectCurrentSourceFilesystem(accepted,budget,native,{postgresStorage:storage,postgresConfiguration,redisStorage,redisManifest:manifestBytes},source.original.backend),
  sql=await joinCurrentSourceSql(accepted,pg,catalog,roots,rows,native),snapshot=await collectOriginalRedisSnapshot(redis,tool,budget),normalKeys=originalNormalApplicationKeys(source),
  secret=normalChildStrictJson(Buffer.from(native.identity.raw)),material=crypto.createPrivateKey(secret.privateKey),publicMaterial=crypto.createPublicKey(material).export({format:'der',type:'spki'});
 requireFixed(material.asymmetricKeyType==='ed25519');
 const nativeKey={origin:'filesystem',identity:'filesystem:'+native.retainedData.filesystemUuid+':'+native.sourceContract.source.data.mountpoint+'/machine-agent/identity/machine.json',
  role:'machine-signing',algorithm:'ed25519-pkcs8-der',publicKeySha256:digest(publicMaterial),secretMaterialSha256:digest(material.export({format:'der',type:'pkcs8'})),keyringIdentitySha256:null},
  keyInventory=originalSortedKeyInventory([...sqlKeys,nativeKey,...normalKeys.entries]);
 const filesystemEffects=[];for(const entry of native.namespaces.operations){const value=normalChildStrictJson(Buffer.from(entry.raw)),record=value.operation;
  requireFixed(record&&typeof record.id==='string'&&typeof record.requestDigest==='string');
  // Even a protected guest state name is not a generic execution/retirement proof.
  // Only the official complete typed retirement checked above is terminal evidence;
  // every other machine effect retains its original unknown, including SQL prepared.
  const disposition=value.retirement?'original-terminal':'accepted-outcome-unknown',effect={inventoryIdentity:'filesystem:current-native-operations',origin:'machine-operation',disposition,
   identity:record.id,originalRecordSha256:entry.sha256,requestSha256:record.requestDigest,resultSha256:null,predicateSha256:digest(Buffer.from(inspectOriginalCurrentNativeData.toString())),originalAuthoritySha256:null};
  budget.effectBytes+=Buffer.byteLength(JSON.stringify(effect))+1;requireFixed(budget.effectBytes<=1048576);filesystemEffects.push(effect);}
 effects.push(...filesystemEffects,...files.commandEffects);inventories.push({identity:'filesystem:current-native-operations',source:'filesystem',sourceIdentity:native.retainedData.filesystemUuid,
  origin:'machine-operation',sourceRootSha256:native.cuts.find(row=>row.namespace==='operations').sha256,records:filesystemEffects.length,
  originalRecordsSha256:digest(Buffer.from(JSON.stringify(native.namespaces.operations.map(row=>({name:row.name,sha256:row.sha256}))))),
  predicateSha256:digest(Buffer.from(inspectOriginalCurrentNativeData.toString())),notEffectRecords:0,terminalRecords:filesystemEffects.filter(row=>row.disposition==='original-terminal').length,
  unacceptedRecords:0,unknownRecords:filesystemEffects.filter(row=>row.disposition==='accepted-outcome-unknown').length,explicitTerminalRecords:filesystemEffects.filter(row=>row.disposition==='original-terminal').length,
  explicitRecordsSha256:digest(Buffer.from(JSON.stringify(['gaia-cold-effect-explicit-v1',filesystemEffects])))});
 inventories.push({identity:'filesystem:current-workspace-command-journals',source:'filesystem',sourceIdentity:native.retainedData.filesystemUuid,origin:'command-journal',
  sourceRootSha256:files.originalFileTrees.find(row=>row.identity===native.retainedData.filesystemUuid).semanticSha256,records:files.commandEffects.length,
  originalRecordsSha256:digest(Buffer.from(JSON.stringify(files.commandEffects.map(row=>({identity:row.identity,sha256:row.originalRecordSha256}))))),
  predicateSha256:digest(Buffer.from(collectCurrentSourceFilesystem.toString())),notEffectRecords:0,terminalRecords:0,unacceptedRecords:0,
  unknownRecords:files.commandEffects.length,explicitTerminalRecords:0,explicitRecordsSha256:digest(Buffer.from(JSON.stringify(['gaia-cold-effect-explicit-v1',files.commandEffects])))});
 const facts=parseOriginalSourceEngineFacts({version:1,profile:'gaia-recovered-source-engine-facts-v1',postgres:{storage,originalCommitHistory:history,
  typeOids:[...catalog.codecs.values()].map(type=>({identity:type.schema+'.'+type.name,oid:type.oid})).sort((a,b)=>Buffer.compare(Buffer.from(a.identity),Buffer.from(b.identity)))},redis:{storage:redisStorage,manifest}}),
  retainedRoot=files.immutableFileTrees.find(row=>row.identity===native.retainedData.filesystemUuid);requireFixed(retainedRoot);
 const currentSource={...sql.source,data:{...sql.source.data,preservedRootSha256:retainedRoot.semanticSha256}};
 const outputCatalog={schemaSha256:tool.applicationSchemaSha256,relations:catalog.relations,objects:catalog.objects,immutableRelations:roots,
  immutableFileTrees:files.immutableFileTrees,originalFileTrees:files.originalFileTrees,filesystemPartitionPolicy:files.filesystemPartitionPolicy,
  engineFacts:facts,currentNativeSource:currentSource,sequences:catalog.sequences,migrationLedger:catalog.migrationLedger,
  effectInventory:inventories.sort((a,b)=>Buffer.compare(Buffer.from(a.identity),Buffer.from(b.identity))),...keyInventory};
 const payload={version:1,profile:'gaia-current-composite-source-semantic-data-v1',sourceContract:begin.sourceContract,source:currentSource,
  slots:{rows,authorityFiles:files.authorityFiles,redis:snapshot.rows,normalConfiguration:evidence.normalConfiguration.projection,normalEnvironment},
  blobRows,native,sql,fullScanRoots:files.fullScanRoots};
 const sourceKey=Buffer.from(native.identity.publicKey,'base64url');requireFixed(sourceKey.length===32&&sourceKey.toString('base64url')===native.identity.publicKey);
 const engine={version:3,profile:'gaia-current-composite-source-engine-v1',purpose:'source-Q',sourceImagesSha256:begin.sourceImagesSha256,sourceCutSha256:begin.sourceCutSha256,
  actualNativeBirthBindingSha256:begin.actualNativeBindingSha256,sourceContract:begin.sourceContract,toolProfileSha256:begin.toolProfileSha256,schemaProfileSha256:begin.schemaProfileSha256,
  layoutProfileSha256:begin.layoutProfileSha256,actualToolProfile:tool,
  postgres:{major:identity.major,buildSha256:identity.buildSha256,systemIdentifier:identity.systemIdentifier,databaseOid:identity.databaseOid,databaseName:identity.databaseName,
   recoveryEvidenceSha256:identity.recoveryEvidenceSha256,snapshotId:identity.snapshotId,schemaSha256:tool.applicationSchemaSha256,originalSettingsSha256:identity.originalSettingsSha256},
  applicationKeys:{sourceAzureAccountKeyMaterialSha256:normalKeys.azureMaterialSha256,sourceMachinePublicKeyRaw32Sha256:digest(sourceKey),sourceMachinePublicKeyTextSha256:digest(Buffer.from(native.identity.publicKey)),
   completeSourceKeyInventorySha256:keyInventory.sourceKeyInventorySha256}};
 for(const [value,maximum]of [[engine,1048576],[outputCatalog,2097152],[indices,1048576],[payload,10485760],[effects,1048576]])requireFixed(Buffer.byteLength(JSON.stringify(canonical(value)))<=maximum);
 await recheckOriginalEngineEvidence(evidence);await recheckFixedCollectorProfiles(accepted);await recheckOriginalCurrentNativeReader(accepted);
 const frames=new OriginalCollectorFrames(retainOriginalPipe(process.stdout));await frames.start();
 for(const [kind,name,maximum,value]of [['engine','actual-original-collector',1048576,engine],['catalog','sourceProjection.catalog',2097152,outputCatalog],
  ['indices','sourceProjection.indices',1048576,indices],['slots','sourceProjection.slots',10485760,payload],['effects','sourceProjection.effects',1048576,effects]])await frames.record(kind,name,maximum,value);
 const streamSha256=await frames.finish();await input.end(begin,streamSha256);
 await recheckOriginalEngineEvidence(evidence);await recheckFixedCollectorProfiles(accepted);await recheckOriginalCurrentNativeReader(accepted);
 await pg.settle();await settleOriginalRedis(redis);await closeOriginalNormalResultFD(evidence.normalConfiguration);await removeOriginalSortFiles();await closeOriginalCollectorFiles();
 if(lifetime.failed)throw lifetime.firstError;requireFixed(lifetime.files.every(owner=>owner.closed));return {streamSha256,records:5};
}

`;
