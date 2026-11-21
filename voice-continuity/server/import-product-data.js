'use strict';

// Run separately during a maintenance window: node server/import-product-data.js [--apply]
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createDatabase } = require('./db');
const { conversationIdFor, tokenHash } = require('./postgres-product');

const root = path.join(__dirname, '..');
const dataFile = process.env.AVCP_DATA_FILE || path.join(__dirname, 'data.json');
const voiceDir = process.env.AVCP_VOICE_DIR || path.join(__dirname, 'voice-messages');
const indexFile = path.join(voiceDir, 'index.json');
const reportFile = process.env.AVCP_IMPORT_REPORT || path.join(root, 'server', 'product-import-report.json');
const backupRoot = process.env.AVCP_IMPORT_BACKUP_DIR || path.join(root, 'server', 'migration-backups');
const apply = process.argv.includes('--apply');

function sha(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function parseJsonStrict(text, label) {
  let at=0;
  function ws(){while(/\s/.test(text[at]||'')&&at<text.length)at++;}
  function string(){
    const start=at; if(text[at++]!=='"')throw new Error('Malformed JSON in '+label+'.');
    while(at<text.length){const ch=text[at++];if(ch==='\\'){at++;continue;}if(ch==='"')return JSON.parse(text.slice(start,at));}
    throw new Error('Malformed JSON in '+label+'.');
  }
  function value(){
    ws(); const ch=text[at];
    if(ch==='"')return string();
    if(ch==='{'){
      at++;ws();const out=Object.create(null),keys=new Set();if(text[at]==='}'){at++;return out;}
      while(at<text.length){ws();const key=string();if(keys.has(key))throw new Error('Duplicate JSON key in '+label+'.');keys.add(key);ws();if(text[at++]!==':')throw new Error('Malformed JSON in '+label+'.');out[key]=value();ws();if(text[at]==='}'){at++;return out;}if(text[at++]!==',')throw new Error('Malformed JSON in '+label+'.');}
      throw new Error('Malformed JSON in '+label+'.');
    }
    if(ch==='['){at++;ws();const out=[];if(text[at]===']'){at++;return out;}while(at<text.length){out.push(value());ws();if(text[at]===']'){at++;return out;}if(text[at++]!==',')throw new Error('Malformed JSON in '+label+'.');}throw new Error('Malformed JSON in '+label+'.');}
    const match=/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(at));
    if(!match)throw new Error('Malformed JSON in '+label+'.');at+=match[0].length;return JSON.parse(match[0]);
  }
  const result=value();ws();if(at!==text.length)throw new Error('Malformed JSON in '+label+'.');return result;
}
function asDate(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || !Number.isFinite(new Date(number).getTime())) throw new Error('Invalid timestamp in ' + label + '.');
  return new Date(number);
}
function ensure(condition, message) { if (!condition) throw new Error(message); }
function compactDate(d) { return d instanceof Date ? d.toISOString() : d; }

function collect() {
  const dataBytes = fs.readFileSync(dataFile), indexBytes = fs.readFileSync(indexFile);
  const data = parseJsonStrict(dataBytes.toString('utf8'), 'product source'), index = parseJsonStrict(indexBytes.toString('utf8'), 'voice source');
  ensure(data && data.users && data.tokens && data.invitations, 'Product JSON must contain users, tokens, and invitations objects.');
  data.callHistory = data.callHistory || {};
  ensure(!data.calls || (typeof data.calls === 'object' && Object.keys(data.calls).length === 0), 'Active call snapshots are not importable; drain calls and inspect the source before retrying.');
  ensure(index && index.messages && typeof index.messages === 'object', 'Voice index must contain a messages object.');
  const now = Date.now(), users = Object.entries(data.users), identities = [], tokenOwners = new Map(), seenIds = new Set();
  for (const [token, id] of Object.entries(data.tokens)) {
    ensure(typeof token === 'string' && /^[a-f0-9-]{32,40}$/i.test(token), 'Invalid guest credential in source. Credential value omitted.');
    ensure(data.users[id], 'Guest credential refers to a missing identity.');
    ensure(!tokenOwners.has(id), 'Multiple guest credentials refer to one identity; review source manually.');
    tokenOwners.set(id, token);
  }
  for (const [id, user] of users) {
    ensure(!seenIds.has(id), 'Duplicate identity ID in product source.'); seenIds.add(id);
    ensure(user.id === id, 'Identity key and embedded ID do not agree: ' + id);
    ensure(user && typeof user.displayName === 'string' && user.displayName.trim(), 'Identity has an invalid display name: ' + id);
    ensure(/^(?:[a-f0-9]{32}|[0-9a-f-]{36})$/i.test(id), 'Unsupported product identity ID format: ' + id);
    const isAccount = user.account === true || /^[0-9a-f-]{36}$/i.test(id);
    if (isAccount) {
      ensure(/^[0-9a-f-]{36}$/i.test(id), 'Account identity must preserve a UUID ID.');
      ensure(!tokenOwners.has(id), 'An account identity is also mapped to a guest bearer credential: ' + id);
    } else ensure(tokenOwners.has(id), 'Guest identity has no source credential: ' + id);
    identities.push({ id, user, isAccount, token: tokenOwners.get(id) || null, createdAt: asDate(user.createdAt, 'identity ' + id) });
  }
  const pairMap = new Map(), asymmetric = [];
  for (const [id, user] of users) {
    ensure(Array.isArray(user.contacts || []), 'Contact list is malformed for identity ' + id);
    const contacts = user.contacts || [];
    ensure(new Set(contacts).size === contacts.length, 'Duplicate contact reference for identity ' + id);
    for (const peer of contacts) {
      ensure(data.users[peer], 'Contact references a missing identity: ' + id + ' -> ' + peer);
      ensure(peer !== id, 'Identity references itself as a contact: ' + id);
      if (!(data.users[peer].contacts || []).includes(id)) asymmetric.push({ identityId: id, peerId: peer });
      const [a,b] = [id,peer].sort(); pairMap.set(a + ':' + b, [a,b]);
    }
  }
  ensure(asymmetric.length === 0, 'Asymmetric contacts found (' + asymmetric.length + '); importer will not infer or repair pairings.');
  const invitations = []; let expiredInvitations = 0;
  for (const [code, invitation] of Object.entries(data.invitations)) {
    ensure(invitation && invitation.code === code && data.users[invitation.ownerId], 'Invitation has invalid owner or code-key relationship.');
    const createdAt = asDate(invitation.createdAt, 'invitation'), expiresAt = asDate(invitation.expiresAt, 'invitation expiry');
    ensure(expiresAt > createdAt, 'Invitation expiry precedes its creation.');
    if (expiresAt.getTime() > now) invitations.push({ code, ownerId: invitation.ownerId, createdAt, expiresAt });
    else expiredInvitations++;
  }
  const calls = Object.entries(data.callHistory || {}).map(([key,call])=>{ensure(call && call.id===key,'Call-history key and embedded ID do not agree.');return call;}), callIds = new Set();
  const validOutcomes = new Set(['completed','missed','declined','busy','cancelled','failed']);
  for (const call of calls) {
    ensure(call && /^[a-f0-9]{32}$/.test(call.id) && !callIds.has(call.id), 'Invalid or duplicate call-history ID.'); callIds.add(call.id);
    ensure(data.users[call.callerId] && data.users[call.recipientId] && call.callerId !== call.recipientId, 'Call history references missing/identical participants.');
    ensure(pairMap.has([call.callerId,call.recipientId].sort().join(':')), 'Call history references identities without a paired conversation.');
    const expected = conversationIdFor(call.callerId, call.recipientId);
    ensure(call.conversationId === expected, 'Call history conversation ID does not match its participants.');
    ensure(validOutcomes.has(call.outcome), 'Unsupported call-history outcome: ' + String(call.outcome));
    asDate(call.createdAt, 'call createdAt'); asDate(call.endedAt, 'call endedAt');
    if (call.startedAt != null) asDate(call.startedAt, 'call startedAt');
    ensure(call.startedAt != null || call.durationMs == null, 'Never-connected call has a duration.');
  }
  const messages = Object.values(index.messages), messageIds = new Set(), validMessages = [], expiredMessages = [];
  const audioFiles = fs.readdirSync(voiceDir).filter(name => name.endsWith('.audio'));
  const audioSet = new Set(audioFiles), referencedFiles = new Set();
  for (const [messageKey,message] of Object.entries(index.messages)) {
    ensure(message && message.id===messageKey,'Voice-message key and embedded ID do not agree.');
    ensure(message && /^[A-Za-z0-9_-]{1,128}$/.test(message.id) && !messageIds.has(message.id), 'Invalid or duplicate voice-message ID.'); messageIds.add(message.id);
    ensure(data.users[message.senderId] && data.users[message.recipientId] && message.senderId !== message.recipientId, 'Voice metadata references missing/identical participants.');
    ensure(pairMap.has([message.senderId,message.recipientId].sort().join(':')), 'Voice metadata references identities without a paired conversation.');
    ensure(message.conversationId === conversationIdFor(message.senderId,message.recipientId), 'Voice conversation ID does not match its participants.');
    ensure(Number.isInteger(message.seq) && message.seq > 0 && Number.isInteger(message.durationMs) && message.durationMs > 0, 'Voice metadata has invalid sequence or duration.');
    ensure(Number.isInteger(message.size) && message.size > 0 && /^[a-f0-9]{64}$/i.test(message.digest), 'Voice metadata has invalid size or digest.');
    ensure(['accepted','delivered'].includes(message.state), 'Voice metadata has an unsupported delivery state.');
    ensure(['audio/webm','audio/ogg','audio/mp4'].some(type => message.mimeType === type || String(message.mimeType).startsWith(type + ';')), 'Voice metadata has unsupported MIME type.');
    const createdAt = asDate(message.createdAt, 'voice createdAt'), acceptedAt = asDate(message.acceptedAt, 'voice acceptedAt');
    const expiresAt = asDate(message.expiresAt, 'voice expiresAt');
    ensure(expiresAt.getTime() <= acceptedAt.getTime() + 7 * 24 * 60 * 60 * 1000 + 60_000, 'Voice expiry exceeds the seven-day policy.');
    ensure((message.state === 'delivered') === (message.deliveredAt != null), 'Voice delivery state and timestamp disagree.');
    const file = message.file;
    ensure(typeof file === 'string' && path.basename(file) === file && file === message.id + '.audio', 'Unsafe or inconsistent audio filename.');
    referencedFiles.add(file);
    if (expiresAt.getTime() <= now) { expiredMessages.push(message); continue; }
    ensure(audioSet.has(file), 'Unexpired voice metadata has no audio file: ' + message.id);
    const bytes = fs.readFileSync(path.join(voiceDir,file));
    ensure(bytes.length === message.size, 'Voice audio size does not match metadata: ' + message.id);
    ensure(sha(bytes) === message.digest, 'Voice audio digest does not match metadata: ' + message.id);
    validMessages.push({ message, createdAt, acceptedAt, expiresAt });
  }
  return { dataBytes, indexBytes, data, index, identities, pairings: [...pairMap.values()], invitations,
    expiredInvitations, calls, validMessages, expiredMessages, audioFiles, referencedFiles,
    orphanAudioFiles: audioFiles.filter(file => !referencedFiles.has(file)) };
}

function countSummary(source) {
  return { identities: source.identities.length, guestIdentities: source.identities.filter(x => !x.isAccount).length,
    accountIdentities: source.identities.filter(x => x.isAccount).length, pairings: source.pairings.length,
    conversations: source.pairings.length, activeInvitations: source.invitations.length,
    expiredInvitationsExcluded: source.expiredInvitations, callHistory: source.calls.length,
    activeCallSnapshots: Object.keys(source.data.calls || {}).length,
    voiceMessagesImported: source.validMessages.length, expiredVoiceMessagesExcluded: source.expiredMessages.length,
    audioFiles: source.audioFiles.length, orphanAudioFilesRetained: source.orphanAudioFiles.length };
}

async function backup(source, snapshotHash) {
  fs.mkdirSync(backupRoot, { recursive: true, mode: 0o700 });
  const dir = path.join(backupRoot, new Date().toISOString().replace(/[:.]/g,'-') + '-' + snapshotHash.slice(0,12));
  fs.mkdirSync(dir, { recursive: false, mode: 0o700 });
  const productCopy = path.join(dir, 'data.json'), voiceCopy = path.join(dir, 'voice-messages');
  fs.copyFileSync(dataFile, productCopy, fs.constants.COPYFILE_EXCL);
  fs.cpSync(voiceDir, voiceCopy, { recursive: true, errorOnExist: true, force: false });
  const checkData = fs.readFileSync(productCopy), checkIndex = fs.readFileSync(path.join(voiceCopy,'index.json'));
  ensure(sha(checkData) === sha(source.dataBytes) && sha(checkIndex) === sha(source.indexBytes), 'Backup verification failed.');
  const copiedAudio = fs.readdirSync(voiceCopy).filter(name => name.endsWith('.audio'));
  ensure(copiedAudio.length === source.audioFiles.length, 'Backup audio file count does not match source.');
  const audioHashes = {};
  for (const name of copiedAudio) {
    const originalHash = sha(fs.readFileSync(path.join(voiceDir,name))), backupHash = sha(fs.readFileSync(path.join(voiceCopy,name)));
    ensure(originalHash === backupHash, 'Backup audio verification failed.'); audioHashes[name] = backupHash;
  }
  const manifest = { createdAt: new Date().toISOString(), sourceFiles: { product: path.resolve(dataFile), voiceIndex: path.resolve(indexFile), audioDirectory: path.resolve(voiceDir) },
    productSha256: sha(source.dataBytes), voiceIndexSha256: sha(source.indexBytes), audioSha256: audioHashes,
    snapshotSha256: snapshotHash, counts: countSummary(source) };
  fs.writeFileSync(path.join(dir,'manifest.json'), JSON.stringify(manifest,null,2), { flag:'wx', mode:0o600 });
  fs.chmodSync(path.join(dir,'manifest.json'), 0o600); fs.chmodSync(productCopy, 0o600); fs.chmodSync(path.join(voiceCopy,'index.json'),0o600);
  if (process.platform === 'win32') {
    const identity = execFileSync('whoami',['/user','/fo','csv','/nh'],{encoding:'utf8'});
    const sid = identity.match(/S-1-(?:\d+-)+\d+/);
    ensure(sid, 'Could not identify the current Windows account to secure the backup.');
    execFileSync('icacls',[dir,'/inheritance:r','/grant:r','*'+sid[0]+':(OI)(CI)F','*S-1-5-18:(OI)(CI)F','*S-1-5-32-544:(OI)(CI)F','/T','/C'],{stdio:'pipe'});
  }
  return { directory: dir, manifest };
}

async function importRows(pool, source, snapshotHash, backupInfo) {
  const client = await pool.connect();
  const counts = { identities: 0, conversations: 0, pairings: 0, invitations: 0, callHistory: 0, voiceMessages: 0 };
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [742019261]);
    const ledger = await client.query('SELECT report FROM product_import_ledger WHERE source_key=$1 AND snapshot_sha256=$2', ['legacy-json-product-v1',snapshotHash]);
    if (ledger.rowCount) { await client.query('COMMIT'); return { alreadyImported: true, counts: ledger.rows[0].report.importedCounts || counts }; }
    for (const identity of source.identities) {
      if (identity.isAccount) {
        const exists = await client.query('SELECT id FROM users WHERE id=$1', [identity.id]);
        ensure(exists.rowCount, 'Account product identity has no matching authenticated account: ' + identity.id);
        await client.query(`INSERT INTO product_identities(id,kind,account_user_id,display_name,created_at)
          VALUES($1,'account',$1,$2,$3) ON CONFLICT(id) DO NOTHING`, [identity.id,identity.user.displayName.trim().slice(0,48),identity.createdAt]);
      } else {
        await client.query(`INSERT INTO product_identities(id,kind,guest_token_hash,display_name,created_at)
          VALUES($1,'guest',$2,$3,$4) ON CONFLICT(id) DO NOTHING`, [identity.id,tokenHash(identity.token),identity.user.displayName.trim().slice(0,48),identity.createdAt]);
      }
      const check = await client.query(`SELECT kind,display_name,created_at,guest_token_hash,account_user_id FROM product_identities WHERE id=$1`,[identity.id]);
      const row = check.rows[0];
      ensure(row.kind === (identity.isAccount?'account':'guest') && row.display_name === identity.user.displayName.trim().slice(0,48) &&
        new Date(row.created_at).getTime() === identity.createdAt.getTime() &&
        (identity.isAccount ? row.account_user_id === identity.id : row.guest_token_hash.trim() === tokenHash(identity.token)),
        'Conflicting existing product identity: ' + identity.id);
      counts.identities++;
    }
    for (const [a,b] of source.pairings) {
      const conversationId = conversationIdFor(a,b);
      await client.query('INSERT INTO product_conversations(id,created_at) VALUES($1,NULL) ON CONFLICT(id) DO NOTHING',[conversationId]);
      await client.query('INSERT INTO product_conversation_participants(conversation_id,identity_id,joined_at) VALUES($1,$2,NULL),($1,$3,NULL) ON CONFLICT DO NOTHING',[conversationId,a,b]);
      await client.query('INSERT INTO product_pairings(identity_a,identity_b,conversation_id,created_at) VALUES($1,$2,$3,NULL) ON CONFLICT(identity_a,identity_b) DO NOTHING',[a,b,conversationId]);
      const check = await client.query('SELECT conversation_id FROM product_pairings WHERE identity_a=$1 AND identity_b=$2',[a,b]);
      ensure(check.rowCount === 1 && check.rows[0].conversation_id === conversationId, 'Conflicting existing pairing: ' + conversationId);
      counts.conversations++; counts.pairings++;
    }
    const now = Date.now();
    for (const invite of source.invitations) {
      const result = await client.query(`INSERT INTO product_invitations(code_hash,owner_id,created_at,expires_at)
        VALUES($1,$2,$3,$4) ON CONFLICT(code_hash) DO NOTHING RETURNING code_hash`,[tokenHash(invite.code),invite.ownerId,invite.createdAt,invite.expiresAt]);
      if (!result.rowCount) {
        const existing = await client.query('SELECT owner_id,created_at,expires_at FROM product_invitations WHERE code_hash=$1',[tokenHash(invite.code)]);
        ensure(existing.rowCount && existing.rows[0].owner_id === invite.ownerId && new Date(existing.rows[0].created_at).getTime() === invite.createdAt.getTime() && new Date(existing.rows[0].expires_at).getTime() === invite.expiresAt.getTime(), 'Conflicting invitation record.');
      }
      counts.invitations++;
    }
    for (const call of source.calls) {
      const conv = conversationIdFor(call.callerId,call.recipientId);
      const result = await client.query(`INSERT INTO product_call_history(id,conversation_id,caller_id,recipient_id,outcome,created_at,started_at,ended_at,duration_ms)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(id) DO NOTHING RETURNING id`,[call.id,conv,call.callerId,call.recipientId,call.outcome,
        asDate(call.createdAt,'call'),call.startedAt?asDate(call.startedAt,'call start'):null,asDate(call.endedAt,'call end'),call.startedAt&&Number.isFinite(call.durationMs)?Math.max(0,call.durationMs):null]);
      if (!result.rowCount) {
        const existing = await client.query('SELECT conversation_id,caller_id,recipient_id,outcome,created_at,started_at,ended_at,duration_ms FROM product_call_history WHERE id=$1',[call.id]);
        const row=existing.rows[0]; ensure(row && row.conversation_id===conv && row.caller_id===call.callerId && row.recipient_id===call.recipientId && row.outcome===call.outcome &&
          new Date(row.created_at).getTime()===Number(call.createdAt) && (row.started_at?new Date(row.started_at).getTime():null)===(call.startedAt||null) &&
          new Date(row.ended_at).getTime()===Number(call.endedAt) && (row.duration_ms===null?null:Number(row.duration_ms))===(call.startedAt&&Number.isFinite(call.durationMs)?Math.max(0,call.durationMs):null),'Conflicting call history record: '+call.id);
      }
      counts.callHistory++;
    }
    for (const {message,createdAt,acceptedAt,expiresAt} of source.validMessages) {
      const result=await client.query(`INSERT INTO product_voice_messages(id,conversation_id,sender_id,recipient_id,seq,duration_ms,mime_type,byte_size,digest,audio_storage_key,state,created_at,accepted_at,delivered_at,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$1,$10,$11,$12,$13,$14) ON CONFLICT(id) DO NOTHING RETURNING id`,[message.id,message.conversationId,message.senderId,message.recipientId,message.seq,message.durationMs,message.mimeType,message.size,message.digest,message.state,createdAt,acceptedAt,message.deliveredAt?asDate(message.deliveredAt,'delivery'):null,expiresAt]);
      if (!result.rowCount) {
        const existing=await client.query('SELECT conversation_id,sender_id,recipient_id,seq,duration_ms,mime_type,byte_size,digest,state,expires_at FROM product_voice_messages WHERE id=$1',[message.id]);
        const row=existing.rows[0]; ensure(row && row.conversation_id===message.conversationId && row.sender_id===message.senderId && row.recipient_id===message.recipientId &&
          row.seq===message.seq && row.duration_ms===message.durationMs && row.mime_type===message.mimeType && row.digest.trim()===message.digest && row.byte_size===message.size &&
          row.state===message.state && new Date(row.created_at).getTime()===createdAt.getTime() && new Date(row.accepted_at).getTime()===acceptedAt.getTime() &&
          (row.delivered_at?new Date(row.delivered_at).getTime():null)===(message.deliveredAt?Number(message.deliveredAt):null) && new Date(row.expires_at).getTime()===expiresAt.getTime(),'Conflicting voice message: '+message.id);
      }
      counts.voiceMessages++;
    }
    const destination = await client.query(`SELECT
      (SELECT count(*)::int FROM product_identities) identities,
      (SELECT count(*)::int FROM product_pairings) pairings,
      (SELECT count(*)::int FROM product_conversations) conversations,
      (SELECT count(*)::int FROM product_call_history) calls,
      (SELECT count(*)::int FROM product_voice_messages) voice_messages`);
    const importedCounts = { identities: counts.identities, pairings: counts.pairings, conversations: counts.conversations,
      invitations: counts.invitations, callHistory: counts.callHistory, voiceMessages: counts.voiceMessages };
    const report = { snapshotSha256:snapshotHash, sourceCounts:countSummary(source), importedCounts,
      destinationTableCounts:destination.rows[0], backupDirectory:path.resolve(backupInfo.directory), backupSnapshotSha256:backupInfo.manifest.snapshotSha256,
      expiredInvitationCount:source.expiredInvitations, expiredVoiceMessageCount:source.expiredMessages.length,
      orphanAudioFilesRetained:source.orphanAudioFiles.length, completedAt:new Date(now).toISOString() };
    await client.query('INSERT INTO product_import_ledger(source_key,snapshot_sha256,report) VALUES($1,$2,$3)', ['legacy-json-product-v1',snapshotHash,JSON.stringify(report)]);
    await client.query('COMMIT');
    return { alreadyImported:false, counts:importedCounts, destination:destination.rows[0], report };
  } catch(error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}

async function main() {
  const pool = createDatabase();
  if (!pool) throw new Error('DATABASE_URL is required.');
  let report;
  try {
    const source = collect(), snapshotHash = sha(Buffer.concat([source.dataBytes,Buffer.from('\0'),source.indexBytes,
      ...source.audioFiles.sort().flatMap(file => [Buffer.from('\0'+file+'\0'),fs.readFileSync(path.join(voiceDir,file))])]));
    report={ mode:apply?'apply':'preflight',snapshotSha256:snapshotHash,sourceCounts:countSummary(source),validation:{asymmetricContacts:0,missingReferences:0,invalidAudio:0},backup:null,destination:null };
    if (apply) {
      const backupInfo=await backup(source,snapshotHash); report.backup={directory:path.resolve(backupInfo.directory),manifestSha256:sha(Buffer.from(JSON.stringify(backupInfo.manifest)))};
      report.destination=await importRows(pool,source,snapshotHash,backupInfo);
    } else report.nextAction='Review this report; rerun with --apply during the approved maintenance window to create a verified backup and import transactionally.';
    fs.writeFileSync(reportFile,JSON.stringify(report,null,2),{flag:'w',mode:0o600}); fs.chmodSync(reportFile,0o600);
    console.log(JSON.stringify(report,null,2));
  } finally { await pool.end(); }
}
if (require.main===module) main().catch(error=>{console.error('Product data import stopped: '+error.message);process.exitCode=1;});
module.exports={collect,countSummary,importRows,sha,parseJsonStrict};
