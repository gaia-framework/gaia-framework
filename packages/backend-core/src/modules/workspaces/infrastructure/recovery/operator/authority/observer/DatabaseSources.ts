// Fixed UTF-8 fragments for the enrolled recovery observer. Whitespace is part of its signed program.

export const COLD_COLLECTOR_SQL_ROWS_SOURCE = String.raw`
function qualifiedSqlRelation(name) {
  text(name, 127); const parts = name.split('.'); requireFixed(parts.length === 2 && parts.every(part => /^[A-Za-z_][A-Za-z0-9_]*$/.test(part)));
  return parts.map(quoteIdentifier).join('.');
}
function selectedRowKey(relation) {
  if (relation.primaryKey.length) return { index: 'PRIMARY', columns: relation.primaryKey };
  const qualified = relation.uniqueKeys.filter(index => index.columns.every(name => relation.columns.some(column => column.name === name && !column.nullable)))
    .sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
  return qualified.length ? { index: qualified[0].name, columns: qualified[0].columns } : { index: 'FULL_ROW', columns: relation.columns.map(column => column.name) };
}
function keyPrefix(relation, selected) {
  return Buffer.concat([Buffer.from('GAIA-COLD-PG-KEY-1\0'), utf8Frame(selected.index),
    Buffer.from('GAIA-COLD-PG-CELLS-1\0'), utf8Frame(relation.identity), uint64(selected.columns.length)]);
}
function binaryExpression(relation, column, codecs) {
  if(column.codec==='postgres-native-acl-v1'){
    requireFixed(column.type==='pg_catalog._aclitem'&&nativeCatalogAclColumns[relation.identity]===column.name);
    return 'pg_catalog.jsonb_send('+originalAclSQL(quoteIdentifier(column.name))+')';
  }
  requireFixed(column.codec==='postgres-binary-v1');
  if(column.type==='pg_catalog.anyarray')return originalStatisticSender(relation,column,codecs)+'('+quoteIdentifier(column.name)+')';
  return fixedBinarySender(column.type, codecs)+'('+quoteIdentifier(column.name)+')';
}
async function consumeOriginalCatalogCell(reader, column, field, consumer, major, relation = undefined, codecs = undefined) {
  if(column.type==='pg_catalog.anyarray'){
    requireFixed(major===18&&relation&&codecs);originalStatisticSender(relation,column,codecs);
    if(field.missing){await reader.consume(consumer);return;}
    requireFixed(field.bytes>=12);const missingAttribute=relation.identity==='pg_catalog.pg_attribute'&&column.name==='attmissingval';
    if(missingAttribute)requireFixed(field.bytes<=1048576,'COLD_ATTRIBUTE_MISSING_ARRAY_BOUND');
    const validator=new OriginalStatisticArrayBytes(codecs,field.bytes,missingAttribute?originalAttributeMissingTypes.get(codecs):undefined);
    await reader.consume(bytes=>{validator.chunk(bytes);consumer(bytes);});validator.finish();return;
  }
  if(column.codec!=='postgres-native-acl-v1'){await reader.consume(consumer);return;}
  requireFixed(!field.missing&&field.bytes>=2&&field.bytes<=1048576,'COLD_NATIVE_ACL_CELL_BUDGET');
  const parts=[];let count=0;await reader.consume(bytes=>{count+=bytes.length;requireFixed(count<=field.bytes);parts.push(Buffer.from(bytes));});
  const bytes=Buffer.concat(parts,count);requireFixed(count===field.bytes&&bytes[0]===1,'COLD_NATIVE_JSONB_ACL_VERSION');
  requireOriginalNativeAcl(normalChildStrictJson(bytes.subarray(1)),major);consumer(bytes);
}
function keyCopyStatement(relation, selected, codecs, withValues, effectExpression = undefined) {
  requireFixed(selected.columns.length > 0);
  const columns = selected.columns.map(name => { const column = relation.columns.find(column => column.name === name); requireFixed(column); return column; });
  const values = columns.map(column => binaryExpression(relation, column, codecs));
  const fixedBytes = keyPrefix(relation, selected).length + columns.reduce((sum, column) => sum + cellMetadata(column.name, column.type, false, 0).length, 0);
  const size = fixedBytes + '::bigint' + values.map(value => '+COALESCE(pg_catalog.octet_length(' + value + ')::bigint,0)').join('');
  const order = values.flatMap(value => ['(' + value + ' IS NOT NULL)::integer ASC',
    'COALESCE(pg_catalog.octet_length(' + value + '),0) ASC', value + ' ASC NULLS FIRST']).join(',');
  // Each key cell is separately framed by COPY. No bytea concatenation imposes a whole-row allocation/1GiB limit.
  const projection = [size, ...values, ...(withValues ? relation.columns.map(column => binaryExpression(relation, column, codecs)) : []), ...(effectExpression===undefined?[]:[effectExpression])];
  return 'COPY (SELECT ' + projection.join(',') + ' FROM ONLY ' + qualifiedSqlRelation(relation.identity) + ' AS cold_source_row ORDER BY ' + order + ') TO STDOUT WITH (FORMAT binary)';
}
async function streamedKey(reader, relation, selected, root, captureMaximum) {
  const rawSize = await reader.boundedField(8); requireFixed(rawSize && rawSize.length === 8);
  const size = rawSize.readBigInt64BE(); requireFixed(size >= 0n && size <= BigInt(Number.MAX_SAFE_INTEGER));
  let seen = 0, captured = [], capturedBytes = 0;
  const emit = bytes => {
    seen += bytes.length; requireFixed(seen <= Number(size)); if (root) root.keyChunk(bytes);
    if (captureMaximum !== null) { capturedBytes += bytes.length; requireFixed(capturedBytes <= captureMaximum, 'COLD_KEY_INVENTORY_BUDGET'); captured.push(Buffer.from(bytes)); }
  };
  emit(keyPrefix(relation, selected));
  for (const name of selected.columns) {
    const column = relation.columns.find(column => column.name === name); requireFixed(column);
    const field = await reader.field(); requireFixed(!field.missing || column.nullable);
    emit(cellMetadata(column.name, column.type, field.missing, field.bytes)); await reader.consume(emit);
  }
  requireFixed(seen === Number(size)); return { bytes: seen, key: captureMaximum === null ? null : Buffer.concat(captured, capturedBytes) };
}
async function collectNamedIndex(pg, relation, selected, codecs, budget) {
  const reader = new CopyBinaryReader(pg.copy(keyCopyStatement(relation, selected, codecs, false))); await reader.start();
  const keysBase64 = []; let previous;
  while (await reader.row(1 + selected.columns.length)) {
    const observed = await streamedKey(reader, relation, selected, null, 1024 * 1024);
    const key = observed.key; requireFixed(key); const encoded = key.toString('base64');
    budget.bytes += Buffer.byteLength(encoded) + 3; requireFixed(budget.bytes <= 1024 * 1024, 'COLD_INDEX_SECTION_BUDGET');
    requireFixed(previous === undefined || Buffer.compare(previous, key) <= 0); previous = key; keysBase64.push(encoded);
  }
  return { relation: relation.identity, index: selected.index, keysBase64 };
}
function boundedSourceRow(relation, values) {
  requireFixed(values.length === relation.columns.length);
  return { relation: relation.identity, cells: values.map((value, index) => ({ column: relation.columns[index].name,
    type: relation.columns[index].type, bytes: value === null ? 0 : value.length, valueBase64: value === null ? null : value.toString('base64') })) };
}
function encodedSourceKey(relation, selected, row) {
  const cells = selected.columns.map(name => { const cell = row.cells.find(cell => cell.column === name); requireFixed(cell); return cell; });
  return Buffer.concat([keyPrefix(relation, selected), ...cells.flatMap(cell => [cellMetadata(cell.column, cell.type, cell.valueBase64 === null, cell.bytes),
    ...(cell.valueBase64 === null ? [] : [Buffer.from(cell.valueBase64, 'base64')])])]);
}
const CURRENT_SOURCE_SQL_SELECTORS=Object.freeze({
 'public.workspace_computers':['id','computerId'],
 'public.workspace_execution_machines':['id','sourceMachineId'],
 'public.workspace_machine_capacity_policies':['computerId','computerId'],
 'public.workspace_machine_capacity_registrations':['computerId','computerId'],
 'public.workspace_machine_credentials':['machineId','sourceMachineId'],
 'public.workspace_machine_connections':['machineId','sourceMachineId'],
 'public.workspace_machine_connection_heads':['machineId','sourceMachineId'],
 'public.workspace_machine_capacity_reservations':['computerId','computerId'],
 'public.workspace_machine_operations':['computerId','computerId'],
 'public.workspace_machine_routed_invocations':['targetId','sourceMachineId'],
});
function sourceMutableColumns(identity,relation){
 // All full before-cells remain exact private slots. The later strict map must
 // preserve or explicitly transform each selected row; no partial before-row.
 return CURRENT_SOURCE_SQL_SELECTORS[identity]?relation.columns.map(column=>column.name):[];
}
async function originalFixedSlotRows(pg,relation,begin,catalog){
 const selector=CURRENT_SOURCE_SQL_SELECTORS[relation.identity];if(!selector)return [];
 const target=begin.projectionContext[selector[1]];requireFixed(typeof target==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(target));
 const key=relation.columns.find(column=>column.name===selector[0]);requireFixed(key&&['pg_catalog.uuid','pg_catalog.text','pg_catalog.varchar'].includes(key.type));
 const fields=relation.columns.map(column=>binaryExpression(relation,column,catalog.codecs)),
  statement='COPY (SELECT '+fields.join(',')+' FROM ONLY '+qualifiedSqlRelation(relation.identity)+' WHERE '+quoteIdentifier(selector[0])+'='+quoteLiteral(target)
   +(key.type==='pg_catalog.uuid'?'::pg_catalog.uuid':'')+') TO STDOUT WITH (FORMAT binary)';
 const reader=new CopyBinaryReader(pg.copy(statement));await reader.start();const rows=[];let bytes=0;
 while(await reader.row(fields.length)){requireFixed(rows.length<512,'COLD_COMPLETE_CURRENT_SOURCE_ROW_LIMIT');const cells=[];
  for(const column of relation.columns){const value=await reader.boundedField(1048576);requireFixed(value!==null||column.nullable);bytes+=value===null?0:value.length;requireFixed(bytes<=8*1024*1024);cells.push(value);}
  rows.push(boundedSourceRow(relation,cells));}
 if(['public.workspace_computers','public.workspace_execution_machines'].includes(relation.identity))requireFixed(rows.length===1,'COLD_EXACT_CURRENT_SOURCE_ASSIGNMENT_REQUIRED');
 return rows;
}
async function collectOriginalRelation(pg,relation,catalog,begin,projectionSha256,schemaSha256,slotBudget){
 const selected=selectedRowKey(relation),slots=await originalFixedSlotRows(pg,relation,begin,catalog);
 requireFixed(!slots.length||selected.index!=='FULL_ROW');const sourceSlots=new Map(slots.map(row=>[encodedSourceKey(relation,selected,row).toString('base64'),row]));
 requireFixed(sourceSlots.size===slots.length);for(const row of slots){slotBudget.bytes+=Buffer.byteLength(JSON.stringify(row));requireFixed(slotBudget.bytes<=10485760);}
 const captureBlob=['public.media','public.media_references','public.webhook_deliveries'].includes(relation.identity),blobRows=[],machineKeys=[],captureMachineKeys=relation.identity==='public.workspace_execution_machines';
 if(captureMachineKeys)requireFixed(relation.columns.some(column=>column.name==='publicKey'&&['pg_catalog.text','pg_catalog.varchar'].includes(column.type)));
 const retainBlobBytes=bytes=>{natural(bytes,10485760);slotBudget.bytes+=bytes;requireFixed(slotBudget.bytes<=10485760,'COLD_COMPLETE_SOURCE_SLOT_AND_BLOB_BOUND');};
 if(captureBlob)retainBlobBytes(2);
 const effects=new OriginalSqlEffectInventory(relation),statement=keyCopyStatement(relation,selected,catalog.codecs,true,originalEffectContextSQL(relation,catalog)),
  reader=new CopyBinaryReader(pg.copy(statement));await reader.start();
 const root=new StreamingRelationRoot(projectionSha256,schemaSha256,relation.identity),observed=new Set();let previousKey;
 while(await reader.row(2+selected.columns.length+relation.columns.length)){
  const rawLength=await reader.boundedField(8);requireFixed(rawLength&&rawLength.length===8);const length=rawLength.readBigInt64BE();requireFixed(length>=0n&&length<=BigInt(Number.MAX_SAFE_INTEGER));
  const captureKey=selected.index!=='FULL_ROW',streaming=!captureKey,keyParts=[];let keyBytes=keyPrefix(relation,selected).length;
  if(captureKey)keyParts.push(keyPrefix(relation,selected));else{root.beginRow(false,Number(length),relation.columns.length);root.keyChunk(keyPrefix(relation,selected));}
  for(const name of selected.columns){const column=relation.columns.find(column=>column.name===name);requireFixed(column);const field=await reader.field();requireFixed(!field.missing||column.nullable);
   const metadata=cellMetadata(column.name,column.type,field.missing,field.bytes);keyBytes+=metadata.length;if(streaming)root.keyChunk(metadata);else keyParts.push(metadata);
   await reader.consume(bytes=>{keyBytes+=bytes.length;if(streaming)root.keyChunk(bytes);else{requireFixed(keyBytes<=1048576,'COLD_ROW_KEY_BOUND');keyParts.push(Buffer.from(bytes));}});}
  requireFixed(keyBytes===Number(length));const key=captureKey?Buffer.concat(keyParts,keyBytes):null;
  if(key!==null){requireFixed(previousKey===undefined||Buffer.compare(previousKey,key)<0,'COLD_DUPLICATE_OR_DISORDERED_KEY');previousKey=key;}
  const id=key===null?null:key.toString('base64'),slot=id===null?undefined:sourceSlots.get(id);if(slot){requireFixed(!observed.has(id));observed.add(id);}
  const mutable=slot?sourceMutableColumns(relation.identity,relation):[];
  if(!streaming){root.beginRow(Boolean(slot),keyBytes,relation.columns.length-mutable.length);root.keyChunk(key);}root.endKey();
  const capturedCells=captureBlob?[]:null,originalRecordHash=crypto.createHash('sha256').update(framed(Buffer.from(relation.identity)));
  if(captureBlob){const maximum=relation.identity==='public.media'?256:4096;requireFixed(blobRows.length<maximum,'COLD_COMPLETE_BLOB_ROWS_COUNT');retainBlobBytes(Buffer.byteLength(JSON.stringify({relation:relation.identity,cells:[]}))+1);}
  for(let index=0;index<relation.columns.length;index++){
   const column=relation.columns[index],field=await reader.field();requireFixed(!field.missing||column.nullable);const included=!mutable.includes(column.name),original=slot?slot.cells[index]:undefined;
   originalRecordHash.update(cellMetadata(column.name,column.type,field.missing,field.bytes));
   if(original)requireFixed(original.column===column.name&&original.type===column.type&&original.bytes===field.bytes&&(original.valueBase64===null)===field.missing);
   const expected=original&&original.valueBase64!==null?Buffer.from(original.valueBase64,'base64'):null;let offset=0;
   const capturedMachineKey=captureMachineKeys&&column.name==='publicKey';if(capturedMachineKey)requireFixed(!field.missing&&field.bytes===43&&key!==null,'COLD_ORIGINAL_MACHINE_KEY_CELL_REFUSED');
   const capturedParts=capturedCells||capturedMachineKey?[]:null;
   if(captureBlob){const encodedBytes=field.missing?0:4*Math.ceil(field.bytes/3);retainBlobBytes(Buffer.byteLength(JSON.stringify({column:column.name,type:column.type,bytes:field.bytes,valueBase64:null}))+(field.missing?0:encodedBytes-2)+(index?1:0));}
   if(included)root.column(column.name,column.type,field.missing,field.bytes);
   await consumeOriginalCatalogCell(reader,column,field,bytes=>{
    if(expected){requireFixed(bytes.equals(expected.subarray(offset,offset+bytes.length)),'COLD_SLOT_CHANGED_IN_ORIGINAL_SNAPSHOT');offset+=bytes.length;}
    if(included)root.valueChunk(bytes);originalRecordHash.update(bytes);if(capturedParts)capturedParts.push(Buffer.from(bytes));
   },catalog.actualPostgresMajor,relation,catalog.codecs);
   if(capturedMachineKey){const encoded=Buffer.concat(capturedParts,field.bytes).toString('utf8'),material=Buffer.from(encoded,'base64url');
    requireFixed(/^[A-Za-z0-9_-]{43}$/.test(encoded)&&material.length===32&&material.toString('base64url')===encoded,'COLD_ORIGINAL_MACHINE_KEY_ENCODING_REFUSED');
    const entry={origin:'sql',identity:relation.identity+':'+key.toString('base64'),role:'machine-signing',algorithm:'ed25519-raw32',publicKeySha256:digest(material),secretMaterialSha256:null,keyringIdentitySha256:null};
    slotBudget.keyInventoryBytes=(slotBudget.keyInventoryBytes??2)+Buffer.byteLength(JSON.stringify(entry))+1;requireFixed(slotBudget.keyInventoryBytes<=2097152,'COLD_COMPLETE_HISTORICAL_MACHINE_KEYS_BOUND');machineKeys.push(entry);}
   if(capturedCells)capturedCells.push({column:column.name,type:column.type,bytes:field.bytes,valueBase64:field.missing?null:Buffer.concat(capturedParts,field.bytes).toString('base64')});
  }
  const effectField=await reader.boundedField(1048576);let effectPayload=null;if(effectField!==null){requireFixed(effectField.length>1&&effectField[0]===1);effectPayload=normalChildStrictJson(effectField.subarray(1));}
  effects.add(originalRecordHash.digest('hex'),effectPayload,slotBudget);if(captureBlob)blobRows.push({relation:relation.identity,cells:capturedCells});root.endRow();
 }
 requireFixed(observed.size===sourceSlots.size,'COLD_COMPLETE_CURRENT_SOURCE_SLOT_NOT_OBSERVED');const actualRoot=root.finish();return {root:actualRoot,slots,blobRows,machineKeys,effect:effects.finish(actualRoot)};
}
`;

export const COLD_ORIGINAL_COMMIT_HISTORY_SOURCE = String.raw`
function originalCommitHistoryRange(sourceLiveNextFullXid,oldestAvailableXid,newestAvailableXid) {
  const number=(value,max)=>{requireFixed(typeof value==='string'&&/^(0|[1-9][0-9]*)$/.test(value));const parsed=BigInt(value);requireFixed(parsed<=max);return parsed;};
  const next=number(sourceLiveNextFullXid,9223372036854775807n),oldest=number(oldestAvailableXid,4294967295n),newest=number(newestAvailableXid,4294967295n);
  requireFixed(next>=3n&&((oldest===0n)===(newest===0n)));
  const empty=()=>({sourceLiveNextFullXid,oldestAvailableXid,newestAvailableXid,originalRangeStartFullXid:null,originalRangeEndFullXid:null,rows:0});
  if(oldest===0n)return empty();requireFixed(oldest>=3n&&newest>=3n);const modulus=4294967296n,next32=next%modulus;
  if(oldest===next32&&newest===next32)return empty();
  const lift=xid=>{const distance=(next32-xid+modulus)%modulus;requireFixed(distance<2147483648n&&next>=distance);return next-distance;};
  const start=lift(oldest),observedEnd=lift(newest);let end=observedEnd>=next?next-1n:observedEnd;
  while(end%modulus<3n&&end>=start)end--;const count=end-start+1n-(start/modulus===end/modulus?0n:3n);
  requireFixed(start<next&&start>=3n&&end>=start&&count>0n&&count<=1000000n);
  return {sourceLiveNextFullXid,oldestAvailableXid,newestAvailableXid,originalRangeStartFullXid:String(start),originalRangeEndFullXid:String(end),rows:Number(count)};
}
async function collectOriginalCommitHistory(pg,rangeInput) {
  const range=originalCommitHistoryRange(rangeInput.sourceLiveNextFullXid,rangeInput.oldestAvailableXid,rangeInput.newestAvailableXid);
  requireFixed(JSON.stringify(range)===JSON.stringify(rangeInput),'COLD_EXACT_ORIGINAL_HISTORY_RANGE_REQUIRED');
  const hash=crypto.createHash('sha256').update(Buffer.from('GAIA-COLD-ORIGINAL-COMMIT-HISTORY-1\0'))
    .update(framed(Buffer.from(JSON.stringify(range))));let rows=0,bytes=0;
  if(range.rows){
    // Only canonical bounded decimal values derived above enter this ONE fixed readonly SQL.
    // Native scalar function has one composite row even when its timestamp/origin fields are NULL.
    const sql='COPY (WITH s AS MATERIALIZED (SELECT full_xid FROM pg_catalog.generate_series('
      +range.originalRangeStartFullXid+'::bigint,'+range.originalRangeEndFullXid+'::bigint) AS generated(full_xid)'
      +' WHERE full_xid%4294967296>=3) SELECT pg_catalog.int8send(s.full_xid),pg_catalog.timestamptz_send(h.timestamp),pg_catalog.oidsend(h.roident)'
      +' FROM s LEFT JOIN LATERAL pg_catalog.pg_xact_commit_timestamp_origin(((s.full_xid%4294967296)::text)::pg_catalog.xid) AS h ON true'
      +' ORDER BY s.full_xid) TO STDOUT WITH (FORMAT binary)';
    const reader=new CopyBinaryReader(pg.copy(sql));await reader.start();let expectedXid=BigInt(range.originalRangeStartFullXid);
    while(await reader.row(3)){
      while(expectedXid%4294967296n<3n)expectedXid++;
      requireFixed(rows<range.rows);const key=await reader.boundedField(8);requireFixed(key&&key.length===8
        &&key.readBigInt64BE()===expectedXid,'COLD_ORIGINAL_HISTORY_XID_ORDER');expectedXid++;
      const timestamp=await reader.boundedField(8),origin=await reader.boundedField(4);
      requireFixed((timestamp===null||timestamp.length===8)&&(origin===null||origin.length===4));
      for(const value of[key,timestamp,origin]){
        const cell=Buffer.concat([Buffer.from([value===null?0:1]),uint64(value===null?0:value.length),...(value===null?[]:[value])]);
        hash.update(cell);bytes+=cell.length;requireFixed(Number.isSafeInteger(bytes));
      }
      rows++;
    }
    requireFixed(rows===range.rows,'COLD_ORIGINAL_HISTORY_MISSING_ROWS');
  }
  hash.update(uint64(rows)).update(uint64(bytes));
  return {version:1,profile:'gaia-recovered-original-commit-history-v1',...range,bytes,semanticSha256:hash.digest('hex')};
}
`;

export const COLD_COLLECTOR_SQL_SEQUENCE_SOURCE = String.raw`
async function originalSequences(pg, actualPostgresMajor) {
  const definitions = await pg.json("SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('identity',n.nspname||'.'||c.relname,'ownerRelation',CASE WHEN ac.oid IS NULL THEN NULL ELSE an.nspname||'.'||ac.relname END,'ownerColumn',a.attname,'dataType',tn.nspname||'.'||t.typname,'start',q.seqstart::text,'increment',q.seqincrement::text,'minimum',q.seqmin::text,'maximum',q.seqmax::text,'cache',q.seqcache::text,'cycle',q.seqcycle,'defaultExpression',pg_catalog.pg_get_expr(ad.adbin,ad.adrelid),'owner',pg_catalog.pg_get_userbyid(c.relowner),'acl',"+originalAclSQL('c.relacl')+") ORDER BY n.nspname COLLATE \"C\",c.relname COLLATE \"C\"),'[]'::jsonb) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_sequence q ON q.seqrelid=c.oid JOIN pg_catalog.pg_type t ON t.oid=q.seqtypid JOIN pg_catalog.pg_namespace tn ON tn.oid=t.typnamespace LEFT JOIN pg_catalog.pg_depend dep ON dep.classid='pg_catalog.pg_class'::pg_catalog.regclass AND dep.objid=c.oid AND dep.objsubid=0 AND dep.refclassid='pg_catalog.pg_class'::pg_catalog.regclass AND dep.refobjsubid>0 AND dep.deptype IN ('a','i') LEFT JOIN pg_catalog.pg_class ac ON ac.oid=dep.refobjid LEFT JOIN pg_catalog.pg_namespace an ON an.oid=ac.relnamespace LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid=ac.oid AND a.attnum=dep.refobjsubid LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid=a.attrelid AND ad.adnum=a.attnum WHERE c.relkind='S' AND n.nspname NOT IN ('pg_catalog','information_schema','pg_toast') AND n.nspname !~ '^pg_(temp|toast_temp)_'");
  requireFixed(Array.isArray(definitions)); const sequences = [], objects = [], names = new Set();
  const signed = value => { requireFixed(typeof value === 'string' && /^(0|-?[1-9][0-9]*)$/.test(value)
    && BigInt(value) >= -9223372036854775808n && BigInt(value) <= 9223372036854775807n); return value; };
  for (const definition of definitions) {
    shape(definition, ['identity', 'ownerRelation', 'ownerColumn', 'dataType', 'start', 'increment', 'minimum', 'maximum', 'cache', 'cycle', 'defaultExpression', 'owner', 'acl']);
    requireOriginalNativeAcl(definition.acl, actualPostgresMajor);
    const name = definition.identity; qualifiedSqlRelation(name); requireFixed(!names.has(name)); names.add(name);
    requireFixed((definition.ownerRelation === null) === (definition.ownerColumn === null));
    if (definition.ownerRelation !== null) { qualifiedSqlRelation(definition.ownerRelation); text(definition.ownerColumn, 63); }
    requireFixed(['pg_catalog.int2', 'pg_catalog.int4', 'pg_catalog.int8'].includes(definition.dataType)
      && typeof definition.cycle === 'boolean');
    for (const field of ['start','increment','minimum','maximum','cache']) signed(definition[field]);
    requireFixed(BigInt(definition.minimum) < BigInt(definition.maximum) && BigInt(definition.increment) !== 0n
      && BigInt(definition.cache) > 0n && BigInt(definition.start) >= BigInt(definition.minimum) && BigInt(definition.start) <= BigInt(definition.maximum));
    const state = await pg.json("SELECT pg_catalog.jsonb_build_object('lastValue',last_value::text,'isCalled',is_called) FROM " + qualifiedSqlRelation(name));
    shape(state, ['lastValue','isCalled']); signed(state.lastValue); requireFixed(typeof state.isCalled === 'boolean'
      && BigInt(state.lastValue) >= BigInt(definition.minimum) && BigInt(state.lastValue) <= BigInt(definition.maximum));
    const defaultExpressionSha256 = definition.defaultExpression === null ? null : digest(Buffer.from(text(definition.defaultExpression, 1048576)));
    const sequence = { identity: name, ownerRelation: definition.ownerRelation, ownerColumn: definition.ownerColumn, dataType: definition.dataType,
      start: definition.start, increment: definition.increment, minimum: definition.minimum, maximum: definition.maximum, cache: definition.cache,
      lastValue: state.lastValue, cycle: definition.cycle, isCalled: state.isCalled, defaultExpressionSha256 };
    sequences.push(sequence);
    // Dynamic sequence state is separate from the immutable schema definition; only its approved exact one-nextval may change on R.
    objects.push({ kind: 'sequence', identity: name, semanticSha256: digest(Buffer.from(JSON.stringify(canonical(definition)))) });
  }
  const owned = sequences.filter(sequence => sequence.ownerRelation === 'public.knex_migrations' && sequence.ownerColumn === 'id');
  requireFixed(owned.length === 1, 'COLD_ORIGINAL_MIGRATION_SEQUENCE_REQUIRED');
  const sequence = owned[0]; requireFixed(sequence.dataType === 'pg_catalog.int4' && sequence.increment === '1'
    && sequence.minimum === '1' && sequence.maximum === '2147483647' && sequence.cache === '1' && !sequence.cycle
    && sequence.defaultExpressionSha256 !== null, 'COLD_UNSUPPORTED_MIGRATION_SEQUENCE');
  return { sequences, objects, migrationLedger: { relation: 'public.knex_migrations', sequence } };
}
`;

export const COLD_COLLECTOR_REDIS_SOURCE = String.raw`
function redisCommand(parts) {
  requireFixed(Array.isArray(parts) && parts.length > 0);
  const output = [Buffer.from('*' + parts.length + '\r\n')];
  for (const part of parts) {
    const bytes = Buffer.isBuffer(part) ? part : Buffer.from(String(part));
    output.push(Buffer.from('$' + bytes.length + '\r\n'), bytes, Buffer.from('\r\n'));
  }
  return Buffer.concat(output);
}
function redisDecimal(bytes) {
  const value = bytes.toString('ascii'); requireFixed(/^(0|-?[1-9][0-9]*)$/.test(value)
    && Buffer.from(value).equals(bytes) && BigInt(value) >= -9223372036854775808n && BigInt(value) <= 9223372036854775807n); return value;
}
function redisAscii(reply) {
  requireFixed(reply && ['bulk','simple'].includes(reply.kind) && reply.bytes !== null);
  const value = reply.bytes.toString('ascii'); requireFixed(Buffer.from(value).equals(reply.bytes)); return value;
}
const originalRedisRefusals = new WeakMap();
class OriginalRedis {
  constructor(owner) { this.owner = owner; this.bytes = new Bytes(owner.socket); this.pending = false; this.broken = false; }
  async line() {
    const data = [];
    for (;;) {
      const next = await this.bytes.read(1); requireFixed(data.length < 1048576, 'COLD_REDIS_LINE_BOUND');
      if (next[0] === 13) { requireFixed((await this.bytes.read(1))[0] === 10); return Buffer.from(data); }
      requireFixed(next[0] !== 10); data.push(next[0]);
    }
  }
  async header() {
    const tag = (await this.bytes.read(1))[0], line = await this.line();
    if (tag === 45) { const error = new Error('COLD_ORIGINAL_REDIS_REFUSAL');
      Object.defineProperty(error, 'originalProtocolError', { value: line }); originalRedisRefusals.set(error, line); throw error; }
    if (tag === 43) return { kind: 'simple', bytes: line };
    if (tag === 58) return { kind: 'integer', value: redisDecimal(line) };
    requireFixed(tag === 36 || tag === 42, 'COLD_REDIS_PROTOCOL_REFUSED');
    const value = redisDecimal(line), size = BigInt(value);
    requireFixed(size >= -1n && size <= (tag === 36 ? 536870912n : 2147483647n));
    return { kind: tag === 36 ? 'bulk' : 'array', size: Number(size) };
  }
  async reply(maximum = 1048576, budget = { bytes: 0 }, depth = 0) {
    requireFixed(depth < 64); const header = await this.header(); budget.bytes++;
    requireFixed(budget.bytes <= maximum, 'COLD_REDIS_METADATA_BOUND');
    if (header.kind === 'bulk') {
      if (header.size === -1) return { kind: 'bulk', bytes: null };
      budget.bytes += header.size; requireFixed(budget.bytes <= maximum, 'COLD_REDIS_METADATA_BOUND');
      const bytes = await this.bytes.read(header.size); requireFixed((await this.bytes.read(2)).equals(Buffer.from('\r\n'))); return { kind: 'bulk', bytes };
    }
    if (header.kind === 'array') {
      if (header.size === -1) return { kind: 'array', values: null };
      const values = []; for (let index = 0; index < header.size; index++) values.push(await this.reply(maximum, budget, depth + 1));
      return { kind: 'array', values };
    }
    if (header.kind === 'simple') { budget.bytes += header.bytes.length; requireFixed(budget.bytes <= maximum); }
    return header;
  }
  async command(parts, maximum) {
    requireFixed(!this.pending && !this.broken); this.pending = true; let complete = false;
    try { await writeOriginal(this.owner, redisCommand(parts)); const value = await this.reply(maximum); complete = true; return value; }
    finally { this.pending = false; if (!complete) this.broken = true; }
  }
  async queue(parts) { requireFixed(redisAscii(await this.command(parts)) === 'QUEUED'); }
  async integer() { const header = await this.header(); requireFixed(header.kind === 'integer'); return header.value; }
  async array() { const header = await this.header(); requireFixed(header.kind === 'array' && header.size >= 0); return header.size; }
  async bulkFingerprint() {
    const header = await this.header(); requireFixed(header.kind === 'bulk');
    const hash = crypto.createHash('sha256').update(Buffer.from('GAIA-COLD-REDIS-BULK-1\0')).update(Buffer.from([header.size === -1 ? 0 : 1]));
    if (header.size === -1) return { hash: hash.digest(), bytes: 0, missing: true };
    hash.update(uint64(header.size)); let remaining = header.size;
    while (remaining) { const bytes = await this.bytes.read(Math.min(65536, remaining)); remaining -= bytes.length; hash.update(bytes); }
    requireFixed((await this.bytes.read(2)).equals(Buffer.from('\r\n')));
    return { hash: hash.digest(), bytes: header.size, missing: false };
  }
  async scalarFingerprint() {
    const header = await this.header();
    if (header.kind === 'integer') return { hash: crypto.createHash('sha256').update(Buffer.from('GAIA-COLD-REDIS-INTEGER-1\0')).update(utf8Frame(header.value)).digest(), bytes: Buffer.byteLength(header.value) };
    requireFixed(header.kind === 'bulk' || header.kind === 'simple');
    if (header.kind === 'simple') return { hash: crypto.createHash('sha256').update(Buffer.from('GAIA-COLD-REDIS-SIMPLE-1\0')).update(framed(header.bytes)).digest(), bytes: header.bytes.length };
    const hash = crypto.createHash('sha256').update(Buffer.from('GAIA-COLD-REDIS-BULK-1\0')).update(Buffer.from([header.size === -1 ? 0 : 1]));
    if (header.size === -1) return { hash: hash.digest(), bytes: 0 };
    hash.update(uint64(header.size)); let left = header.size;
    while (left) { const chunk = await this.bytes.read(Math.min(left, 65536)); left -= chunk.length; hash.update(chunk); }
    requireFixed((await this.bytes.read(2)).equals(Buffer.from('\r\n'))); return { hash: hash.digest(), bytes: header.size };
  }
  async sequence(domain, columns) {
    const count = await this.array(); requireFixed(count % columns === 0);
    const hash = crypto.createHash('sha256').update(utf8Frame(domain)).update(uint64(count)); let bytes = 0;
    for (let index = 0; index < count; index++) { const cell = await this.bulkFingerprint(); requireFixed(!cell.missing); hash.update(cell.hash); bytes += cell.bytes; requireFixed(Number.isSafeInteger(bytes)); }
    return { hash: hash.digest(), bytes, empty: count === 0 };
  }
  async unordered(domain, pair) {
    const count = await this.array(); requireFixed(!pair || count % 2 === 0); const sort = new OriginalDigestSorter(domain, !pair);
    const fields = pair ? new OriginalDigestSorter('GAIA-COLD-REDIS-HASH-FIELD-IDENTITIES', true) : null; let bytes = 0;
    for (let index = 0; index < count; index += pair ? 2 : 1) {
      const left = await this.bulkFingerprint(); requireFixed(!left.missing); bytes += left.bytes;
      if (pair) { await fields.add(left.hash); const right = await this.bulkFingerprint(); requireFixed(!right.missing); bytes += right.bytes;
        await sort.add(crypto.createHash('sha256').update(Buffer.from('GAIA-COLD-REDIS-HASH-PAIR-1\0')).update(left.hash).update(right.hash).digest()); }
      else await sort.add(left.hash);
      requireFixed(Number.isSafeInteger(bytes));
    }
    if (fields) await fields.finish();
    return { hash: await sort.finish(), bytes, empty: count === 0 };
  }
  async streamEntries() {
    const entries = await this.array(), hash = crypto.createHash('sha256').update(Buffer.from('GAIA-COLD-REDIS-STREAM-ENTRIES-1\0')).update(uint64(entries)); let bytes = 0;
    for (let index = 0; index < entries; index++) {
      requireFixed(await this.array() === 2);
      const id = await this.bulkFingerprint(); requireFixed(!id.missing); hash.update(id.hash); bytes += id.bytes;
      const fields = await this.sequence('GAIA-COLD-REDIS-STREAM-FIELDS-1', 2); hash.update(fields.hash); bytes += fields.bytes;
    }
    requireFixed(Number.isSafeInteger(bytes)); return { hash: hash.digest(), bytes };
  }
  async streamPending(columns) {
    requireFixed(columns === 3 || columns === 4);
    const count = await this.array(), hash = crypto.createHash('sha256').update(utf8Frame('GAIA-COLD-REDIS-STREAM-PENDING-' + columns)).update(uint64(count)); let bytes = 0;
    for (let index = 0; index < count; index++) {
      requireFixed(await this.array() === columns);
      const id = await this.bulkFingerprint(); requireFixed(!id.missing); hash.update(id.hash); bytes += id.bytes;
      if (columns === 4) { const consumer = await this.bulkFingerprint(); requireFixed(!consumer.missing); hash.update(consumer.hash); bytes += consumer.bytes; }
      for (let column = columns - 2; column < columns; column++) {
        const value = await this.integer(); requireFixed(BigInt(value) >= 0n);
        hash.update(utf8Frame(value)); bytes += Buffer.byteLength(value);
      }
    }
    requireFixed(Number.isSafeInteger(bytes)); return { hash: hash.digest(), bytes };
  }
  async streamMap(kind) {
    const count = await this.array(); requireFixed(count % 2 === 0 && count <= 32); const fields = [], physical = [], seen = new Set(); let bytes = 0;
    const required = kind === 'stream' ? ['length','last-generated-id','entries','groups']
      : kind === 'group' ? ['name','last-delivered-id','pel-count','pending','consumers'] : ['name','seen-time','pel-count','pending'];
    const allowed = kind === 'stream' ? ['length','radix-tree-keys','radix-tree-nodes','last-generated-id','max-deleted-entry-id','entries-added','recorded-first-entry-id','entries','groups']
      : kind === 'group' ? ['name','last-delivered-id','entries-read','lag','pel-count','pending','consumers'] : ['name','seen-time','active-time','pel-count','pending'];
    for (let index = 0; index < count; index += 2) {
      const field = redisAscii(await this.reply(128)); requireFixed(allowed.includes(field) && !seen.has(field)); seen.add(field);
      let value;
      if (field === 'entries') value = await this.streamEntries();
      else if (field === 'groups' || field === 'consumers') {
        const count = await this.array(), sort = new OriginalDigestSorter('GAIA-COLD-REDIS-STREAM-' + field.toUpperCase()); let size = 0;
        for (let index = 0; index < count; index++) { const child = await this.streamMap(field === 'groups' ? 'group' : 'consumer'); await sort.add(child.hash); size += child.bytes; }
        value = { hash: await sort.finish(), bytes: size };
      } else if (field === 'pending') value = await this.streamPending(kind === 'group' ? 4 : 3);
      else value = await this.scalarFingerprint();
      const record = { field, hash: value.hash };
      // Radix layout counters are actual physical evidence, not logical value bytes. No logical data field is dropped.
      if (field === 'radix-tree-keys' || field === 'radix-tree-nodes') physical.push(record);
      else { fields.push(record); bytes += Buffer.byteLength(field) + value.bytes; requireFixed(Number.isSafeInteger(bytes)); }
    }
    requireFixed(required.every(field => seen.has(field)));
    const hash = crypto.createHash('sha256').update(utf8Frame('GAIA-COLD-REDIS-' + kind.toUpperCase() + '-1'));
    fields.sort((a, b) => Buffer.compare(Buffer.from(a.field), Buffer.from(b.field)));
    for (const field of fields) hash.update(utf8Frame(field.field)).update(field.hash);
    return { hash: hash.digest(), bytes, physical };
  }
  async value(type) {
    if (type === 'string') return this.bulkFingerprint();
    if (type === 'list') return this.sequence('GAIA-COLD-REDIS-LIST-1', 1);
    if (type === 'set') return this.unordered('GAIA-COLD-REDIS-SET-1', false);
    if (type === 'hash') return this.unordered('GAIA-COLD-REDIS-HASH-1', true);
    if (type === 'zset') return this.sequence('GAIA-COLD-REDIS-ZSET-MEMBER-SCORE-1', 2);
    requireFixed(type === 'stream'); return this.streamMap('stream');
  }
}
`;

export const COLD_COLLECTOR_REDIS_SNAPSHOT_SOURCE = String.raw`
function redisArray(reply) { requireFixed(reply && reply.kind === 'array' && Array.isArray(reply.values)); return reply.values; }
function redisIntegerReply(reply) { requireFixed(reply && reply.kind === 'integer'); return reply.value; }
function redisBulk(reply) { requireFixed(reply && reply.kind === 'bulk' && Buffer.isBuffer(reply.bytes)); return reply.bytes; }
function redisInfo(bytes) {
  const values = new Map();
  for (const line of bytes.toString('utf8').split('\r\n')) {
    if (!line || line.startsWith('# ')) continue;
    const at = line.indexOf(':'); requireFixed(at > 0); const key = line.slice(0, at);
    requireFixed(/^[a-zA-Z0-9_]+$/.test(key) && !values.has(key)); values.set(key, line.slice(at + 1));
  }
  return values;
}
async function originalRedisIdentity(redis, tool) {
  requireFixed(redisAscii(await redis.command(['PING'])) === 'PONG');
  const info = redisInfo(redisBulk(await redis.command(['INFO', 'ALL'])));
  requireFixed(info.get('redis_version') === tool.redis.version && info.get('arch_bits') === '64'
    && info.get('redis_mode') === 'standalone' && info.get('role') === 'master' && info.get('connected_slaves') === '0'
    && info.get('loading') === '0' && info.get('rdb_bgsave_in_progress') === '0' && info.get('aof_rewrite_in_progress') === '0',
    'COLD_REDIS_ACTUAL_ENGINE_PROFILE_REFUSED');
  const maxmemory = redisArray(await redis.command(['CONFIG', 'GET', 'maxmemory']));
  requireFixed(maxmemory.length === 2 && redisAscii(maxmemory[0]) === 'maxmemory' && redisAscii(maxmemory[1]) === '0');
  const databases = redisArray(await redis.command(['CONFIG', 'GET', 'databases']));
  requireFixed(databases.length === 2 && redisAscii(databases[0]) === 'databases');
  const count = redisAscii(databases[1]); requireFixed(/^[1-9][0-9]*$/.test(count) && BigInt(count) <= 65536n
    && tool.redis.databases.length === Number(count) && tool.redis.databases.every((value, index) => value === index),
    'COLD_INCOMPLETE_REDIS_DATABASE_PROFILE');
  requireFixed(redisArray(await redis.command(['MODULE', 'LIST'])).length === 0, 'COLD_UNQUALIFIED_REDIS_MODULE');
  requireFixed(redisArray(await redis.command(['FUNCTION', 'LIST', 'WITHCODE'])).length === 0, 'COLD_UNQUALIFIED_REDIS_FUNCTION_LIBRARY');
  const id = redisIntegerReply(await redis.command(['CLIENT', 'ID'])); requireFixed(BigInt(id) > 0n);
  const clients = redisBulk(await redis.command(['CLIENT', 'LIST'])).toString('utf8').split('\n').filter(Boolean);
  requireFixed(clients.length === 1 && clients[0].split(' ').includes('id=' + id), 'COLD_REDIS_NOT_SOLE_ORIGINAL_CLIENT');
  const persistence = tool.redis.persistence;
  requireFixed(info.get('aof_enabled') === (persistence.mode === 'rdb' ? '0' : '1'));
  return { version: info.get('redis_version'), buildSha256: tool.redis.binarySha256,
    runId: text(info.get('run_id'), 128), processId: text(info.get('process_id'), 32), clientId: id,
    persistenceProfileSha256: tool.redis.persistenceProfileSha256, databases: [...tool.redis.databases] };
}
function fixedRedisValueCommand(type, key) {
  if (type === 'string') return ['GET', key];
  if (type === 'list') return ['LRANGE', key, '0', '-1'];
  if (type === 'set') return ['SMEMBERS', key];
  if (type === 'hash') return ['HGETALL', key];
  if (type === 'zset') return ['ZRANGE', key, '0', '-1', 'WITHSCORES'];
  requireFixed(type === 'stream', 'COLD_REDIS_TYPE_REFUSED'); return ['XINFO', 'STREAM', key, 'FULL', 'COUNT', '0'];
}
async function discoverOriginalRedisKeys(redis, tool) {
  const databases = []; let totalBytes = 0;
  for (const database of tool.redis.databases) {
    requireFixed(redisAscii(await redis.command(['SELECT', String(database)])) === 'OK');
    const keys = new Map(); let cursor = '0';
    do {
      const reply = redisArray(await redis.command(['SCAN', cursor, 'COUNT', '1024'], 10 * 1024 * 1024)); requireFixed(reply.length === 2);
      cursor = redisAscii(reply[0]); requireFixed(/^(0|[1-9][0-9]*)$/.test(cursor) && BigInt(cursor) <= 18446744073709551615n);
      for (const keyReply of redisArray(reply[1])) {
        const key = redisBulk(keyReply), encoded = key.toString('base64');
        if (!keys.has(encoded)) { totalBytes += encoded.length + 256; requireFixed(totalBytes <= 10 * 1024 * 1024, 'COLD_REDIS_KEY_INVENTORY_BOUND'); keys.set(encoded, Buffer.from(key)); }
      }
    } while (cursor !== '0');
    const candidates = [];
    for (const key of [...keys.values()].sort(Buffer.compare)) {
      const type = redisAscii(await redis.command(['TYPE', key]));
      if (type === 'none') continue;
      requireFixed(['string','list','set','hash','zset','stream'].includes(type), 'COLD_REDIS_TYPE_REFUSED');
      candidates.push({ key, type });
    }
    databases.push({ database, candidates });
  }
  return databases;
}
async function collectOriginalRedisSnapshot(redis, tool, slotBudget = undefined) {
  const identity = await originalRedisIdentity(redis, tool), databases = await discoverOriginalRedisKeys(redis, tool);
  requireFixed(redisAscii(await redis.command(['MULTI'])) === 'OK');
  let commands = 1; await redis.queue(['TIME']);
  for (const group of databases) {
    await redis.queue(['SELECT', String(group.database)]); await redis.queue(['KEYS', '*']); commands += 2;
    for (const candidate of group.candidates) {
      await redis.queue(['TYPE', candidate.key]); await redis.queue(['PEXPIRETIME', candidate.key]);
      await redis.queue(fixedRedisValueCommand(candidate.type, candidate.key)); commands += 3;
    }
  }
  requireFixed(!redis.pending && !redis.broken); redis.pending = true; let complete = false;
  try {
    await writeOriginal(redis.owner, redisCommand(['EXEC'])); requireFixed(await redis.array() === commands, 'COLD_REDIS_EXEC_SHAPE_REFUSED');
    const time = redisArray(await redis.reply(128)); requireFixed(time.length === 2);
    const seconds = redisAscii(time[0]), microseconds = redisAscii(time[1]);
    requireFixed(/^(0|[1-9][0-9]*)$/.test(seconds) && /^(0|[1-9][0-9]*)$/.test(microseconds)
      && BigInt(microseconds) < 1000000n);
    const clock = { seconds, microseconds, milliseconds: String(BigInt(seconds) * 1000n + BigInt(microseconds) / 1000n) };
    const rows = [], physical = []; let outputBytes = 0;
    for (const group of databases) {
      requireFixed(redisAscii(await redis.reply(128)) === 'OK');
      const completeKeys = redisArray(await redis.reply(10 * 1024 * 1024)).map(redisBulk).sort(Buffer.compare);
      for (let index = 1; index < completeKeys.length; index++) requireFixed(Buffer.compare(completeKeys[index - 1], completeKeys[index]) < 0);
      const observed = [];
      for (const candidate of group.candidates) {
        const type = redisAscii(await redis.reply(128)), expiry = await redis.integer();
        let value, missingStream = false;
        try { value = await redis.value(candidate.type); }
        catch (error) {
          const original = error !== null && typeof error === 'object' ? originalRedisRefusals.get(error) : undefined;
          if (type === 'none' && candidate.type === 'stream' && original && original.equals(Buffer.from('ERR no such key'))) missingStream = true;
          else throw error;
        }
        if (type === 'none') {
          requireFixed(expiry === '-2', 'COLD_REDIS_ABSENCE_EXPIRY_MISMATCH');
          requireFixed(missingStream || value && (value.missing || value.empty === true), 'COLD_REDIS_ABSENT_VALUE_MISMATCH'); continue;
        }
        requireFixed(type === candidate.type && value && !value.missing && (expiry === '-1' || BigInt(expiry) >= 0n), 'COLD_REDIS_SNAPSHOT_CHANGED');
        const row = { database: group.database, keyBase64: candidate.key.toString('base64'), type,
          valueBytes: value.bytes, semanticSha256: value.hash.toString('hex'), expiresAtMilliseconds: expiry === '-1' ? null : expiry };
        outputBytes += Buffer.byteLength(JSON.stringify(row)); requireFixed(outputBytes <= 10 * 1024 * 1024, 'COLD_REDIS_SECTION_BOUND');
        if(slotBudget!==undefined){slotBudget.bytes+=Buffer.byteLength(JSON.stringify(row))+1;requireFixed(slotBudget.bytes<=10485760,'COLD_COMBINED_SOURCE_SLOT_BOUND');}
        rows.push(row); observed.push(candidate.key);
        if (value.physical) physical.push({ database: group.database, keyBase64: row.keyBase64,
          fields: value.physical.map(field => ({ field: field.field, sha256: field.hash.toString('hex') })) });
      }
      requireFixed(observed.length === completeKeys.length && observed.every((key, index) => key.equals(completeKeys[index])),
        'COLD_REDIS_FINAL_COMPLETE_KEYSET_MISMATCH');
    }
    requireFixed(redis.bytes.pending.length === 0, 'COLD_REDIS_UNSOLICITED_BYTES'); complete = true;
    return { identity, clock, rows, physical };
  } finally { redis.pending = false; if (!complete) redis.broken = true; }
}
async function settleOriginalRedis(redis) {
  requireFixed(!redis.pending && !redis.broken);
  requireFixed(redisAscii(await redis.command(['QUIT'])) === 'OK'); redis.owner.socket.end();
  requireFixed(redis.bytes.pending.length === 0); const eof = await redis.bytes.iterator.next(); requireFixed(eof.done);
  await redis.owner.closed; if (redis.owner.failed) throw redis.owner.error; requireFixed(redis.owner.closeSeen);
}
`;

export const COLD_ORIGINAL_PG_STORAGE_SOURCE = String.raw`
const ORIGINAL_PG18_DATABASES_SQL = "SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('oid',d.oid::text,'name',d.datname,'tablespace',d.dattablespace::text,'allowConnections',d.datallowconn,'template',d.datistemplate,'frozenXid',d.datfrozenxid::text,'minimumMultixact',d.datminmxid::text) ORDER BY d.oid),'[]'::jsonb) FROM pg_catalog.pg_database AS d";
const ORIGINAL_PG18_TABLESPACES_SQL = "SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('oid',t.oid::text,'name',t.spcname,'location',pg_catalog.pg_tablespace_location(t.oid)) ORDER BY t.oid),'[]'::jsonb) FROM pg_catalog.pg_tablespace AS t";
const ORIGINAL_PG18_STORAGE_RELATIONS_SQL = "SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('oid',c.oid::text,'schema',n.nspname,'name',c.relname,'kind',c.relkind,'persistence',c.relpersistence,'shared',c.relisshared,'catalogFilenode',c.relfilenode::text,'actualFilenode',pg_catalog.pg_relation_filenode(c.oid)::text,'path',pg_catalog.pg_relation_filepath(c.oid),'tablespace',c.reltablespace::text,'accessMethod',c.relam::text,'accessMethodName',am.amname,'accessMethodType',am.amtype,'toastRelation',c.reltoastrelid::text,'rowType',c.reltype::text,'rewrite',c.relrewrite::text,'hasTriggers',c.relhastriggers) ORDER BY c.oid),'[]'::jsonb) FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid=c.relnamespace LEFT JOIN pg_catalog.pg_am AS am ON am.oid=c.relam";
function originalStorageOid(value, zero=false) {
  requireFixed(typeof value==='string'&&/^(0|[1-9][0-9]*)$/.test(value)&&BigInt(value)<=4294967295n&&(zero||value!=='0'));
  return value;
}
function originalStorageLsn(value) {
  requireFixed(typeof value==='string'&&/^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/.test(value));return value;
}
function originalStorageTimestamp(value) {
  // SQL timestamps are native binary-send bytes here, never parsed/rounded through Date.
  requireFixed(typeof value==='string'&&/^[a-f0-9]{16}$/.test(value));return value;
}
function originalStorageControl(value, identity) {
  shape(value,['system','init','checkpoint','recovery','inRecovery','snapshotXmin','snapshotXmax']);
  shape(value.system,['controlVersion','catalogVersion','systemIdentifier','controlLastModified']);
  requireFixed(value.system.controlVersion===1800&&value.system.systemIdentifier===identity.systemIdentifier);
  originalStorageTimestamp(value.system.controlLastModified);
  natural(value.system.catalogVersion,2147483647);requireFixed(value.system.catalogVersion>0);
  shape(value.init,['max_data_alignment','database_block_size','blocks_per_segment','wal_block_size','bytes_per_wal_segment',
    'max_identifier_length','max_index_columns','max_toast_chunk_size','large_object_chunk_size','float8_pass_by_value',
    'data_page_checksum_version','default_char_signedness']);
  for(const name of ['max_data_alignment','database_block_size','blocks_per_segment','wal_block_size','bytes_per_wal_segment',
    'max_identifier_length','max_index_columns','max_toast_chunk_size','large_object_chunk_size']){
    natural(value.init[name],2147483647);requireFixed(value.init[name]>0);
  }
  requireFixed(value.init.max_data_alignment===8&&value.init.float8_pass_by_value===true&&typeof value.init.default_char_signedness==='boolean'
    &&value.init.database_block_size===identity.blockBytes&&value.init.bytes_per_wal_segment===identity.walSegmentBytes
    &&value.init.max_identifier_length===63&&Number.isSafeInteger(value.init.blocks_per_segment*value.init.database_block_size)
    &&value.init.bytes_per_wal_segment%value.init.wal_block_size===0);
  natural(value.init.data_page_checksum_version,1);
  shape(value.checkpoint,['checkpoint_lsn','redo_lsn','redo_wal_file','timeline_id','prev_timeline_id','full_page_writes','next_xid','next_oid',
    'next_multixact_id','next_multi_offset','oldest_xid','oldest_xid_dbid','oldest_active_xid','oldest_multi_xid','oldest_multi_dbid',
    'oldest_commit_ts_xid','newest_commit_ts_xid','checkpoint_time']);
  originalStorageLsn(value.checkpoint.checkpoint_lsn);originalStorageLsn(value.checkpoint.redo_lsn);
  requireFixed(typeof value.checkpoint.redo_wal_file==='string'&&/^[0-9A-F]{24}$/.test(value.checkpoint.redo_wal_file));
  for(const name of ['timeline_id','prev_timeline_id','next_oid','next_multixact_id','next_multi_offset','oldest_xid','oldest_xid_dbid',
    'oldest_active_xid','oldest_multi_xid','oldest_multi_dbid','oldest_commit_ts_xid','newest_commit_ts_xid']) {
    // The fixed SQL below casts each native integer/XID to decimal TEXT before JSON construction.
    originalStorageOid(value.checkpoint[name],true);
  }
  requireFixed(value.checkpoint.timeline_id!=='0'&&value.checkpoint.full_page_writes===true);
  requireFixed(typeof value.checkpoint.next_xid==='string'&&/^[0-9]+:[0-9]+$/.test(value.checkpoint.next_xid));
  const next=value.checkpoint.next_xid.split(':');requireFixed(next.every(part=>/^(0|[1-9][0-9]*)$/.test(part)));
  originalStorageOid(next[0],true);originalStorageOid(next[1],true);
  originalStorageTimestamp(value.checkpoint.checkpoint_time);
  shape(value.recovery,['min_recovery_end_lsn','min_recovery_end_timeline','backup_start_lsn','backup_end_lsn','end_of_backup_record_required']);
  for(const name of ['min_recovery_end_lsn','backup_start_lsn','backup_end_lsn'])originalStorageLsn(value.recovery[name]);
  originalStorageOid(value.recovery.min_recovery_end_timeline,true);
  requireFixed(value.inRecovery===false&&value.recovery.end_of_backup_record_required===false);
  requireFixed(typeof value.snapshotXmax==='string'&&/^[1-9][0-9]*$/.test(value.snapshotXmax)&&BigInt(value.snapshotXmax)<=9223372036854775807n);
  requireFixed(typeof value.snapshotXmin==='string'&&/^[1-9][0-9]*$/.test(value.snapshotXmin)&&BigInt(value.snapshotXmin)<=BigInt(value.snapshotXmax));
  return value;
}
// Fixed casts avoid JSON number ambiguity for every uint32 field; native checkpoint timestamp
// is retained as timestamptz_send hex. No date parser or caller-selected catalog function exists.
const ORIGINAL_PG18_CONTROL_EXACT_SQL = "SELECT pg_catalog.jsonb_build_object('system',pg_catalog.jsonb_build_object('controlVersion',s.pg_control_version,'catalogVersion',s.catalog_version_no,'systemIdentifier',s.system_identifier::text,'controlLastModified',pg_catalog.encode(pg_catalog.timestamptz_send(s.pg_control_last_modified),'hex')),'init',pg_catalog.to_jsonb(i),'checkpoint',pg_catalog.jsonb_build_object('checkpoint_lsn',c.checkpoint_lsn::text,'redo_lsn',c.redo_lsn::text,'redo_wal_file',c.redo_wal_file,'timeline_id',c.timeline_id::text,'prev_timeline_id',c.prev_timeline_id::text,'full_page_writes',c.full_page_writes,'next_xid',c.next_xid,'next_oid',c.next_oid::text,'next_multixact_id',c.next_multixact_id::text,'next_multi_offset',c.next_multi_offset::text,'oldest_xid',c.oldest_xid::text,'oldest_xid_dbid',c.oldest_xid_dbid::text,'oldest_active_xid',c.oldest_active_xid::text,'oldest_multi_xid',c.oldest_multi_xid::text,'oldest_multi_dbid',c.oldest_multi_dbid::text,'oldest_commit_ts_xid',c.oldest_commit_ts_xid::text,'newest_commit_ts_xid',c.newest_commit_ts_xid::text,'checkpoint_time',pg_catalog.encode(pg_catalog.timestamptz_send(c.checkpoint_time),'hex')),'recovery',pg_catalog.jsonb_build_object('min_recovery_end_lsn',r.min_recovery_end_lsn::text,'min_recovery_end_timeline',r.min_recovery_end_timeline::text,'backup_start_lsn',r.backup_start_lsn::text,'backup_end_lsn',r.backup_end_lsn::text,'end_of_backup_record_required',r.end_of_backup_record_required),'inRecovery',pg_catalog.pg_is_in_recovery(),'snapshotXmin',pg_catalog.pg_snapshot_xmin(pg_catalog.pg_current_snapshot())::text,'snapshotXmax',pg_catalog.pg_snapshot_xmax(pg_catalog.pg_current_snapshot())::text) FROM pg_catalog.pg_control_system() AS s CROSS JOIN pg_catalog.pg_control_init() AS i CROSS JOIN pg_catalog.pg_control_checkpoint() AS c CROSS JOIN pg_catalog.pg_control_recovery() AS r";
async function collectOriginalPostgresStorage(pg,tool,identity) {
  requireFixed(tool.postgres.major===18&&identity.major===18,'COLD_STORAGE_BUILD_PROFILE_REQUIRES_POSTGRES18');
  const control=originalStorageControl(await pg.json(ORIGINAL_PG18_CONTROL_EXACT_SQL),identity);
  const databases=await pg.json(ORIGINAL_PG18_DATABASES_SQL),tablespaces=await pg.json(ORIGINAL_PG18_TABLESPACES_SQL),relations=await pg.json(ORIGINAL_PG18_STORAGE_RELATIONS_SQL);
  requireFixed(Array.isArray(databases)&&databases.length>0&&Array.isArray(tablespaces)&&Array.isArray(relations));
  let prior=0n;const databaseOids=new Set();
  for(const row of databases){
    shape(row,['oid','name','tablespace','allowConnections','template','frozenXid','minimumMultixact']);
    originalStorageOid(row.oid);requireFixed(BigInt(row.oid)>prior);prior=BigInt(row.oid);databaseOids.add(row.oid);
    text(row.name,63);originalStorageOid(row.tablespace);originalStorageOid(row.frozenXid,true);originalStorageOid(row.minimumMultixact,true);
    requireFixed(typeof row.allowConnections==='boolean'&&typeof row.template==='boolean');
  }
  const current=databases.filter(row=>row.oid===identity.databaseOid);requireFixed(current.length===1&&current[0].name===identity.databaseName&&current[0].allowConnections);
  prior=0n;const tablespaceOids=new Set();
  for(const row of tablespaces){shape(row,['oid','name','location']);originalStorageOid(row.oid);requireFixed(BigInt(row.oid)>prior);prior=BigInt(row.oid);
    text(row.name,63);requireFixed(row.location===''&&((row.oid==='1663'&&row.name==='pg_default')||(row.oid==='1664'&&row.name==='pg_global')),
      'COLD_EXTERNAL_TABLESPACE_STORAGE_PROFILE_REFUSED');tablespaceOids.add(row.oid);}
  requireFixed(tablespaces.length===2);for(const row of databases)requireFixed(tablespaceOids.has(row.tablespace));
  prior=0n;const storagePaths=new Set();
  for(const row of relations){
    shape(row,['oid','schema','name','kind','persistence','shared','catalogFilenode','actualFilenode','path','tablespace','accessMethod','accessMethodName','accessMethodType','toastRelation','rowType','rewrite','hasTriggers']);
    originalStorageOid(row.oid);requireFixed(BigInt(row.oid)>prior);prior=BigInt(row.oid);text(row.schema,63);text(row.name,63);
    requireFixed(['r','i','S','t','v','m','c','f','p','I'].includes(row.kind)&&row.persistence==='p'&&typeof row.shared==='boolean'&&typeof row.hasTriggers==='boolean');
    for(const name of ['catalogFilenode','tablespace','accessMethod','toastRelation','rowType','rewrite'])originalStorageOid(row[name],true);
    requireFixed(row.rewrite==='0'&&(row.tablespace==='0'||tablespaceOids.has(row.tablespace)));
    const methods={2:['heap','t'],403:['btree','i'],405:['hash','i'],783:['gist','i'],2742:['gin','i'],4000:['spgist','i'],3580:['brin','i']};
    if(row.accessMethod==='0')requireFixed(row.accessMethodName===null&&row.accessMethodType===null);
    else{const method=methods[row.accessMethod];requireFixed(method&&row.accessMethodName===method[0]&&row.accessMethodType===method[1],
      'COLD_UNQUALIFIED_POSTGRES_ACCESS_METHOD');}
    const stored=['r','i','S','t','m'].includes(row.kind);
    if(['r','t','m'].includes(row.kind))requireFixed(row.accessMethod==='2');
    if(row.kind==='i')requireFixed(row.accessMethodType==='i');
    if(row.kind==='S')requireFixed(row.accessMethod==='0');
    if(!stored){requireFixed(row.actualFilenode===null&&row.path===null&&row.catalogFilenode==='0');continue;}
    originalStorageOid(row.actualFilenode);requireFixed(typeof row.path==='string'&&!storagePaths.has(row.path));storagePaths.add(row.path);
    const expected=row.shared?'global/'+row.actualFilenode:'base/'+identity.databaseOid+'/'+row.actualFilenode;
    requireFixed(row.path===expected,'COLD_NATIVE_RELATION_FILEPATH_BINDING_REFUSED');
    if(row.catalogFilenode!=='0')requireFixed(row.catalogFilenode===row.actualFilenode);
  }
  const commitRange=originalCommitHistoryRange(control.snapshotXmax,control.checkpoint.oldest_commit_ts_xid,control.checkpoint.newest_commit_ts_xid);
  const result={version:1,profile:'gaia-original-postgres18-storage-facts-v1',systemIdentifier:identity.systemIdentifier,databaseOid:identity.databaseOid,
    control,databases,tablespaces,relations,commitRange};
  requireFixed(Buffer.byteLength(JSON.stringify(canonical(result)))<=2097152,'COLD_STORAGE_CATALOG_METADATA_BOUND');
  return result;
}
`;
