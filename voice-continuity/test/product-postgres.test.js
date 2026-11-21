'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');

const enabled = !!process.env.AVCP_TEST_DATABASE_URL;
function nextMessage(socket,type,timeout=5000) {
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{socket.off('message',onMessage);reject(new Error('Timed out waiting for '+type));},timeout);
    function onMessage(raw){let message;try{message=JSON.parse(raw.toString());}catch(_){return;}if(message.type!==type)return;clearTimeout(timer);socket.off('message',onMessage);resolve(message);}
    socket.on('message',onMessage);
  });
}
async function freePort(){const s=net.createServer();await new Promise((resolve,reject)=>s.listen(0,'127.0.0.1',e=>e?reject(e):resolve()));const port=s.address().port;await new Promise(resolve=>s.close(resolve));return port;}
function launchServer(port,voiceDir){
  const child=spawn(process.execPath,['server/server.js'],{cwd:path.join(__dirname,'..'),env:Object.assign({},process.env,{PORT:String(port),DATABASE_URL:process.env.AVCP_TEST_DATABASE_URL,
    APP_BASE_URL:'http://localhost:'+port,AVCP_ALLOW_GUEST_IDENTITIES:'true',AVCP_VOICE_DIR:voiceDir}),stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',x=>output+=x);child.stderr.on('data',x=>output+=x);return{child,base:'http://localhost:'+port,getOutput:()=>output};
}
async function waitServer(server){const until=Date.now()+10000;while(Date.now()<until){if(server.child.exitCode!==null)throw new Error('Server exited: '+server.getOutput());try{if((await fetch(server.base+'/api/auth/session')).ok)return;}catch(_){}await new Promise(r=>setTimeout(r,50));}throw new Error('Server did not start: '+server.getOutput());}
async function stopServer(server){if(!server||server.child.exitCode!==null)return;const done=new Promise(resolve=>server.child.once('exit',resolve));server.child.kill();await Promise.race([done,new Promise(resolve=>setTimeout(resolve,4000))]);if(server.child.exitCode===null)server.child.kill('SIGKILL');}
async function connectProduct(token,port,lobby){const socket=new WebSocket('ws://127.0.0.1:'+port);await new Promise((resolve,reject)=>{socket.once('open',resolve);socket.once('error',reject);});const ready=nextMessage(socket,'product-ready');socket.send(JSON.stringify({type:'product-auth',token,lobby}));await ready;return socket;}

test('PostgreSQL product repositories preserve guest/account relationships and voice semantics', { skip: !enabled }, async t => {
  const { createDatabase } = require('../server/db');
  const { migrate } = require('../server/migrate');
  const { importRows } = require('../server/import-product-data');
  const { createPostgresProductStore, conversationIdFor } = require('../server/postgres-product');
  const { createPostgresVoiceStore } = require('../server/postgres-voice-store');
  const pool = createDatabase({ connectionString: process.env.AVCP_TEST_DATABASE_URL });
  const product = createPostgresProductStore(pool), dbIds = [], userIds = [], temp = fs.mkdtempSync(path.join(os.tmpdir(),'avcp-pg-voice-'));
  let server=null;const sockets=[];
  try {
    await migrate(pool);
    const rolledBackId='rollback-'+crypto.randomUUID().replace(/-/g,'');
    const rollbackSource={identities:[{id:rolledBackId,isAccount:false,token:crypto.randomUUID(),user:{displayName:'Rollback',createdAt:Date.now()},createdAt:new Date()}],
      pairings:[[rolledBackId,'missing-reference']],invitations:[],calls:[],validMessages:[],expiredMessages:[],audioFiles:[],orphanAudioFiles:[]};
    await assert.rejects(importRows(pool,rollbackSource,crypto.createHash('sha256').update(rolledBackId).digest('hex'),{directory:temp,manifest:{snapshotSha256:'test'}}));
    assert.equal((await pool.query('SELECT 1 FROM product_identities WHERE id=$1',[rolledBackId])).rowCount,0,
      'a failed import transaction leaves no partial principal rows');
    async function account(name) {
      const id=crypto.randomUUID(); userIds.push(id);
      await pool.query("INSERT INTO users(id,email,password_hash,display_name,email_verified_at) VALUES($1,$2,'test-hash',$3,now())",[id,id+'@example.test',name]);
      return product.ensureAccountUser(id,name);
    }
    const guestTokenA=crypto.randomUUID(),guestTokenB=crypto.randomUUID();
    const guestA=await product.createUser(guestTokenA,'Guest A'); dbIds.push(guestA.id);
    const guestB=await product.createUser(guestTokenB,'Guest B'); dbIds.push(guestB.id);
    const accountA=await account('Account A'), accountB=await account('Account B'); dbIds.push(accountA.id,accountB.id);
    const third=await product.createUser(crypto.randomUUID(),'Unpaired'); dbIds.push(third.id);
    async function pair(a,b) {
      const invitation=await product.createInvitationFor(a);
      return product.pairFor(b,invitation.code);
    }
    const gg=await pair(guestA,guestB), aa=await pair(accountA,accountB), ga=await pair(accountA,guestA);
    assert.equal(gg.contacts[0].conversationId,conversationIdFor(guestA.id,guestB.id));
    assert.equal(aa.contacts[0].conversationId,conversationIdFor(accountA.id,accountB.id));
    assert.equal(ga.contacts.find(c=>c.id===accountA.id).conversationId,conversationIdFor(guestA.id,accountA.id));
    assert.equal((await product.getConversationMembers(third,ga.contacts[0].conversationId)),null);
    const expired=await product.createInvitationFor(guestA);
    const consumed=await product.createInvitationFor(guestA);
    await product.pairFor(guestB,consumed.code);
    await assert.rejects(product.pairFor(third,consumed.code),/invalid, expired/);
    await pool.query('UPDATE product_invitations SET created_at=now()-interval \'2 seconds\',expires_at=now()-interval \'1 second\' WHERE code_hash=$1',
      [require('../server/postgres-product').tokenHash(expired.code)]);
    await assert.rejects(product.pairFor(third,expired.code),/invalid, expired/);
    const record={id:crypto.randomBytes(16).toString('hex'),conversationId:conversationIdFor(guestA.id,guestB.id),callerId:guestA.id,recipientId:guestB.id,
      outcome:'completed',createdAt:Date.now(),startedAt:Date.now(),endedAt:Date.now()+1000,durationMs:1000};
    assert.equal((await product.recordCallHistory(record)).duplicate,false);
    assert.equal((await product.recordCallHistory(record)).duplicate,true);
    for (const outcome of ['missed','declined','busy','cancelled','failed']) {
      const now=Date.now();
      await product.recordCallHistory({id:crypto.randomBytes(16).toString('hex'),conversationId:record.conversationId,
        callerId:guestA.id,recipientId:guestB.id,outcome,createdAt:now,startedAt:null,endedAt:now+1,durationMs:null});
    }
    assert.equal((await product.callHistoryFor(guestB.id))[0].peer.id,guestA.id);
    assert.equal((await product.callHistoryFor(guestA.id)).length,6);
    assert.equal((await product.callHistoryFor(guestA.id)).find(c=>c.outcome==='missed').durationMs,null);
    assert.equal((await product.callHistoryFor(third)).length,0);

    const voice=createPostgresVoiceStore(pool,temp);
    const audio=Buffer.from('postgres external audio bytes');
    const input={id:'pg-voice-'+crypto.randomUUID(),conversationId:record.conversationId,senderId:guestA.id,recipientId:guestB.id,seq:1,durationMs:1200,mimeType:'audio/webm',createdAt:Date.now()};
    const accepted=await voice.put(input,audio);
    assert.equal(accepted.message.state,'accepted');
    assert.equal(accepted.message.digest,crypto.createHash('sha256').update(audio).digest('hex'));
    assert.equal((await voice.put(input,audio)).duplicate,true);
    await assert.rejects(voice.put(input,Buffer.from('other bytes')),/different content/);
    assert.equal(await voice.markDelivered(input.id,guestA.id),null);
    assert.equal((await voice.markDelivered(input.id,guestB.id)).state,'delivered');
    assert.equal((await voice.listFor(guestB.id,'inbox')).some(m=>m.id===input.id),true);
    const expiring={...input,id:'expire-'+crypto.randomUUID(),createdAt:Date.now()};
    await voice.put(expiring,audio);
    await pool.query('UPDATE product_voice_messages SET accepted_at=now()-interval \'2 days\',expires_at=now()-interval \'1 day\' WHERE id=$1',[expiring.id]);
    await voice.purge();
    assert.equal(await voice.get(expiring.id),null);
    assert.equal(await voice.remove(input.id,third),false);
    assert.equal(await voice.remove(input.id,guestA.id),true);
    assert.equal(fs.existsSync(path.join(temp,input.id+'.audio')),false);
    const restarted=createPostgresProductStore(pool);
    assert.equal(await restarted.me(crypto.randomUUID()),null);
    assert.equal((await restarted.meByUserId(guestA.id)).contacts.length,2);

    const port=await freePort();server=launchServer(port,path.join(temp,'http-audio'));await waitServer(server);
    const lobbyA=await connectProduct(guestTokenA,port,true),lobbyB=await connectProduct(guestTokenB,port,true);sockets.push(lobbyA,lobbyB);
    const profile=await fetch(server.base+'/api/me',{headers:{Authorization:'Bearer '+guestTokenA}}).then(r=>r.json());
    assert.equal(profile.user.id,guestA.id);
    const incomingP=nextMessage(lobbyB,'call-incoming');
    const callResponse=await fetch(server.base+'/api/calls',{method:'POST',headers:{Authorization:'Bearer '+guestTokenA,'Content-Type':'application/json'},body:JSON.stringify({contactId:guestB.id})});
    assert.equal(callResponse.status,201);const callPayload=await callResponse.json();
    const callSocketA=await connectProduct(guestTokenA,port,false),callSocketB=await connectProduct(guestTokenB,port,false);sockets.push(callSocketA,callSocketB);
    const joinedA=nextMessage(callSocketA,'joined'),joinedB=nextMessage(callSocketB,'joined');
    callSocketA.send(JSON.stringify({type:'join',callId:callPayload.call.id,room:callPayload.call.room}));
    callSocketB.send(JSON.stringify({type:'join',callId:callPayload.call.id,room:callPayload.call.room}));
    await Promise.all([joinedA,joinedB]);await incomingP;
    const acceptA=nextMessage(lobbyA,'call-accepted'),acceptB=nextMessage(lobbyB,'call-accepted-local');
    lobbyB.send(JSON.stringify({type:'call-accept',callId:callPayload.call.id,continuityEnabled:false}));await Promise.all([acceptA,acceptB]);
    const firstLiveA=nextMessage(lobbyA,'call-live-state'),firstLiveB=nextMessage(lobbyB,'call-live-state');
    callSocketA.send(JSON.stringify({type:'call-live',callId:callPayload.call.id}));await Promise.all([firstLiveA,firstLiveB]);
    const activeA=nextMessage(lobbyA,'call-live-state'),activeB=nextMessage(lobbyB,'call-live-state');
    callSocketB.send(JSON.stringify({type:'call-live',callId:callPayload.call.id}));assert.equal((await activeA).status,'active');assert.equal((await activeB).status,'active');
    const endedB=nextMessage(lobbyB,'call-ended');lobbyA.send(JSON.stringify({type:'call-end',callId:callPayload.call.id,reason:'ended'}));await endedB;
    const history=await fetch(server.base+'/api/call-history',{headers:{Authorization:'Bearer '+guestTokenA}}).then(r=>r.json());
    const storedCall=history.calls.find(item=>item.id===callPayload.call.id);assert.ok(storedCall);assert.equal(storedCall.outcome,'completed');
    await stopServer(server);server=launchServer(port,path.join(temp,'http-audio'));await waitServer(server);
    const restored=await fetch(server.base+'/api/call-history',{headers:{Authorization:'Bearer '+guestTokenA}}).then(r=>r.json());
    assert.ok(restored.calls.some(item=>item.id===callPayload.call.id),'call history remains available after server restart');
    t.diagnostic('Verified three pairing combinations, idempotent history and voice delivery, expiry, authorization, and DB-backed identity persistence.');
  } finally {
    sockets.forEach(socket=>{try{socket.close();}catch(_){}});await stopServer(server);
    if (dbIds.length) {
      const conversations=await pool.query('SELECT DISTINCT conversation_id FROM product_conversation_participants WHERE identity_id=ANY($1::text[])',[dbIds]);
      const conversationIds=conversations.rows.map(row=>row.conversation_id);
      await pool.query('DELETE FROM product_voice_messages WHERE sender_id=ANY($1::text[]) OR recipient_id=ANY($1::text[])',[dbIds]);
      await pool.query('DELETE FROM product_call_history WHERE caller_id=ANY($1::text[]) OR recipient_id=ANY($1::text[])',[dbIds]);
      await pool.query('DELETE FROM product_invitations WHERE owner_id=ANY($1::text[])',[dbIds]);
      await pool.query('DELETE FROM product_pairings WHERE identity_a=ANY($1::text[]) OR identity_b=ANY($1::text[])',[dbIds]);
      await pool.query('DELETE FROM product_conversation_participants WHERE identity_id=ANY($1::text[])',[dbIds]);
      if (conversationIds.length) await pool.query('DELETE FROM product_conversations WHERE id=ANY($1::text[])',[conversationIds]);
      await pool.query('DELETE FROM product_identities WHERE id=ANY($1::text[])',[dbIds]);
    }
    if (userIds.length) await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[userIds]);
    await pool.end(); fs.rmSync(temp,{recursive:true,force:true});
  }
});
