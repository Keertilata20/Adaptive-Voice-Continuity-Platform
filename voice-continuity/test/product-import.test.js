'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');

test('legacy import preflight preserves pair IDs and excludes expired messages without deleting source files',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'avcp-import-fixture-'));
  const oldData=process.env.AVCP_DATA_FILE,oldVoice=process.env.AVCP_VOICE_DIR;
  const voiceDir=path.join(dir,'voice'); fs.mkdirSync(voiceDir);
  const ids=['a'.repeat(32),'b'.repeat(32)],tokens=['1'.repeat(32),'2'.repeat(32)];
  const bytes=Buffer.from('voice fixture'),digest=crypto.createHash('sha256').update(bytes).digest('hex');
  const now=Date.now(),expiredId='expired-fixture';
  const data={users:{[ids[0]]:{id:ids[0],displayName:'A',createdAt:now,contacts:[ids[1]]},[ids[1]]:{id:ids[1],displayName:'B',createdAt:now,contacts:[ids[0]]}},
    tokens:{[tokens[0]]:ids[0],[tokens[1]]:ids[1]},invitations:{},callHistory:{}};
  const message={id:'valid-fixture',conversationId:require('../server/postgres-product').conversationIdFor(...ids),senderId:ids[0],recipientId:ids[1],seq:1,durationMs:1000,mimeType:'audio/webm',size:bytes.length,digest,state:'delivered',acceptedAt:now,createdAt:now,deliveredAt:now,expiresAt:now+86400000,file:'valid-fixture.audio'};
  const expired={...message,id:expiredId,file:expiredId+'.audio',acceptedAt:now-9*86400000,createdAt:now-9*86400000,deliveredAt:now-8.5*86400000,expiresAt:now-8*86400000};
  fs.writeFileSync(path.join(dir,'data.json'),JSON.stringify(data));
  fs.writeFileSync(path.join(voiceDir,'index.json'),JSON.stringify({messages:{[message.id]:message,[expired.id]:expired}}));
  fs.writeFileSync(path.join(voiceDir,message.file),bytes); fs.writeFileSync(path.join(voiceDir,expired.file),Buffer.from('expired but retained'));
  process.env.AVCP_DATA_FILE=path.join(dir,'data.json'); process.env.AVCP_VOICE_DIR=voiceDir;
  try {
    delete require.cache[require.resolve('../server/import-product-data')];
    const importer=require('../server/import-product-data');
    assert.throws(()=>importer.parseJsonStrict('{"id":1,"id":2}','duplicate fixture'),/Duplicate JSON key/);
    const snapshot=importer.collect();
    assert.equal(importer.countSummary(snapshot).pairings,1);
    assert.equal(importer.countSummary(snapshot).voiceMessagesImported,1);
    assert.equal(importer.countSummary(snapshot).expiredVoiceMessagesExcluded,1);
    assert.equal(importer.countSummary(snapshot).orphanAudioFilesRetained,0);
    assert.equal(fs.existsSync(path.join(voiceDir,expired.file)),true);
  } finally {
    if(oldData===undefined)delete process.env.AVCP_DATA_FILE;else process.env.AVCP_DATA_FILE=oldData;
    if(oldVoice===undefined)delete process.env.AVCP_VOICE_DIR;else process.env.AVCP_VOICE_DIR=oldVoice;
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('legacy import preflight refuses asymmetric contacts and missing audio',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'avcp-import-invalid-'));
  const oldData=process.env.AVCP_DATA_FILE,oldVoice=process.env.AVCP_VOICE_DIR;
  const voiceDir=path.join(dir,'voice');fs.mkdirSync(voiceDir);
  const a='a'.repeat(32),b='b'.repeat(32),tokenA='1'.repeat(32),tokenB='2'.repeat(32);
  fs.writeFileSync(path.join(dir,'data.json'),JSON.stringify({users:{[a]:{id:a,displayName:'A',createdAt:Date.now(),contacts:[b]},[b]:{id:b,displayName:'B',createdAt:Date.now(),contacts:[]}},tokens:{[tokenA]:a,[tokenB]:b},invitations:{},callHistory:{}}));
  fs.writeFileSync(path.join(voiceDir,'index.json'),JSON.stringify({messages:{}}));
  process.env.AVCP_DATA_FILE=path.join(dir,'data.json');process.env.AVCP_VOICE_DIR=voiceDir;
  try {
    delete require.cache[require.resolve('../server/import-product-data')];
    const importer=require('../server/import-product-data');
    assert.throws(()=>importer.collect(),/Asymmetric contacts/);
    const data={users:{[a]:{id:a,displayName:'A',createdAt:Date.now(),contacts:[b]},[b]:{id:b,displayName:'B',createdAt:Date.now(),contacts:[a]}},tokens:{[tokenA]:a,[tokenB]:b},invitations:{},callHistory:{}};
    fs.writeFileSync(path.join(dir,'data.json'),JSON.stringify(data));
    const conversationId=require('../server/postgres-product').conversationIdFor(a,b),now=Date.now();
    fs.writeFileSync(path.join(voiceDir,'index.json'),JSON.stringify({messages:{'missing-audio':{id:'missing-audio',conversationId,senderId:a,recipientId:b,seq:1,durationMs:1000,mimeType:'audio/webm',size:4,digest:'0'.repeat(64),state:'accepted',acceptedAt:now,createdAt:now,deliveredAt:null,expiresAt:now+86400000,file:'missing-audio.audio'}}}));
    delete require.cache[require.resolve('../server/import-product-data')];
    assert.throws(()=>require('../server/import-product-data').collect(),/no audio file/);
  } finally {
    if(oldData===undefined)delete process.env.AVCP_DATA_FILE;else process.env.AVCP_DATA_FILE=oldData;
    if(oldVoice===undefined)delete process.env.AVCP_VOICE_DIR;else process.env.AVCP_VOICE_DIR=oldVoice;
    fs.rmSync(dir,{recursive:true,force:true});
  }
});
