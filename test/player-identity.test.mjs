import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket,{WebSocketServer} from 'ws';
import http from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createClient} from '../client/client.mjs';
import {playerIdentity} from '../client/identity.mjs';
import {createRelay} from '../server/system/server.mjs';
import {identityHash} from '../server/system/vtc.mjs';
import {createPlayerIdentities,publicAddresses,signedIdentitiesSetting} from '../server/system/player-identity.mjs';
import {IDENTITY_HEADER,createIdentityKey,keyFingerprint,signIdentity,tokenFingerprint,verifyIdentity} from '../server/shared/identity.mjs';
import {GAME_VERSION} from '../server/shared/protocol.mjs';

const pause=ms=>new Promise(r=>setTimeout(r,ms)),random=()=>randomBytes(32).toString('hex');
const until=async(check,what)=>{for(let i=0;i<200;i++){if(check())return;await pause(20);}assert.fail('Timed out: '+what);};
const sha=text=>createHash('sha256').update(text).digest('hex').slice(0,32);
async function folder(t){const path=await mkdtemp(join(tmpdir(),'hvmp-identity-'));t.after(()=>rm(path,{recursive:true,force:true}));return path;}
async function olderFile(root,name,token){const dir=join(root,'identities',sha(name.toLowerCase()));await mkdir(dir,{recursive:true});await writeFile(join(dir,'player-identity.json'),JSON.stringify({token})+'\n');}
async function relayFor(t,options={}){const log=[],relay=await createRelay({host:'127.0.0.1',port:0,log:line=>log.push(String(line)),...options});let open=true;const close=async()=>{if(open){open=false;await relay.close();}};t.after(close);return {relay,log,close,port:relay.address.port,players:()=>[...relay.sessions.values()]};}
// A raw connection: `join` builds the message from the nonce the server gave.
function raw(t,port){
 const ws=new WebSocket(`ws://127.0.0.1:${port}/heavymp`),messages=[];t.after(()=>ws.terminate());let nonce;
 ws.on('upgrade',response=>{nonce=response.headers[IDENTITY_HEADER];});ws.on('error',()=>{});
 let text='';ws.on('message',data=>{text+=data;const lines=text.split('\n');text=lines.pop();messages.push(...lines.filter(Boolean).map(line=>JSON.parse(line)));});
 const send=message=>ws.send(JSON.stringify(message)+'\n');
 return {messages,send,close:()=>ws.close(),open:new Promise(resolve=>ws.once('open',()=>resolve(nonce))),
  join:(name,extra)=>send({type:'join',protocol:1,gameVersion:GAME_VERSION,room:'HeavyMP',name,capabilities:{},...extra}),
  async first(skip=0){await until(()=>messages.length>skip,'an answer');return messages[skip];}};
}
async function joined(t,port,name,build){const c=raw(t,port),nonce=await c.open;c.join(name,build(nonce));return {...c,nonce,answer:await c.first()};}
async function player(t,port,options){const client=await createClient({name:'Driver',host:'127.0.0.1',port,localWebsocket:true,telemetryPort:0,monitorPort:0,...options});let open=true;const close=async()=>{if(open){open=false;await client.close();}};t.after(close);return {client,close};}

test('a signature is valid for one connection, one address and one key',()=>{
 const key=createIdentityKey(),nonce=random(),address='https://play.example.org',previous=random(),proof=signIdentity(key,{nonce,address,previous});
 assert.deepEqual(verifyIdentity(proof,nonce),{fingerprint:keyFingerprint(key.key),address,previous});
 assert.equal(verifyIdentity(proof,random()),null);assert.equal(verifyIdentity(proof,undefined),null);
 for(const change of [{address:'https://other.example.org'},{previous:random()},{previous:null},{key:createIdentityKey().key},{signature:'0'.repeat(128)},{signature:'zz'},{signature:7},{key:null},{key:['a']},{address:5},{address:'x\ny'},{address:'https://play.example.org/path'},{address:'https://'+'a'.repeat(400)},{previous:undefined},{previous:{}}])assert.equal(verifyIdentity({...proof,...change},nonce),null,JSON.stringify(change).slice(0,60));
 for(const odd of [null,undefined,'x',5,[],{}])assert.equal(verifyIdentity(odd,nonce),null);
 // A public key sent as an old token must not become that player.
 assert.notEqual(tokenFingerprint(key.key),keyFingerprint(key.key));assert.equal(tokenFingerprint(previous),identityHash(previous));
});

test('a new player never sends a secret, and is the same player everywhere',async t=>{
 const root=await folder(t),servers=[await relayFor(t),await relayFor(t)],seen=[];
 for(const server of servers){const {client,close}=await player(t,server.port,{identityDirectory:root});await until(()=>client.status.connected,'joining');seen.push(server.players()[0].identityHash);await close();}
 const mine=await playerIdentity(root,'Driver');assert.deepEqual(seen,[mine.fingerprint,mine.fingerprint]);
 const stored=JSON.parse(await readFile(join(root,'identities',sha('account:'),'player-identity.json'),'utf8'));assert.equal(stored.tokenUsed,false);
 // Not even when a server asks for the token.
 const heard=[],wss=await fakeServer(t,true,(message,reply)=>{heard.push(message);if(message.type==='join')reply({type:'identity_request'});});
 await player(t,wss.port,{identityDirectory:root});await until(()=>heard.length,'the join');await pause(200);
 assert.deepEqual(heard.map(m=>m.type),['join']);assert.equal(heard[0].identity,undefined);assert.ok(!JSON.stringify(heard).includes(stored.token)&&!JSON.stringify(heard).includes(stored.secret));
});

async function fakeServer(t,signed,onMessage){
 const server=http.createServer(),wss=new WebSocketServer({server});if(signed)wss.on('headers',headers=>headers.push(IDENTITY_HEADER+': '+random()));
 wss.on('connection',ws=>{let text='';ws.on('message',data=>{text+=data;const lines=text.split('\n');text=lines.pop();for(const line of lines)if(line)onMessage(JSON.parse(line),reply=>ws.send(JSON.stringify(reply)+'\n'));});});
 await new Promise(done=>server.listen(0,'127.0.0.1',done));t.after(()=>{for(const ws of wss.clients)ws.terminate();server.close();});return {port:server.address().port};
}

test('a server cannot use what a player sent it to join another one',async t=>{
 const root=await folder(t),mine=await playerIdentity(root,'Driver'),address='https://play.example.org';
 const {port,players,log}=await relayFor(t,{localStaff:[mine.fingerprint],publicAddresses:[address]});
 // What a dishonest server has: the signature for its own connection.
 const old=mine.prove(random(),'https://evil.example.org');
 assert.equal((await joined(t,port,'Replay',()=>({identityProof:old}))).answer.code,'identity_invalid');
 assert.equal((await joined(t,port,'Unsigned',()=>({identity:mine.fingerprint}))).answer.type,'welcome');
 assert.equal(players().find(s=>s.name==='Unsigned').staff,false);
 // Passing on the text of the real server while the player is connected: the signed address gives it away.
 const relayed=await joined(t,port,'Relayed',nonce=>({identityProof:mine.prove(nonce,'https://evil.example.org')}));
 assert.equal(relayed.answer.type,'welcome');assert.equal(players().find(s=>s.name==='Relayed').staff,false);assert.ok(log.some(line=>line.includes('evil.example.org')));
 relayed.close();await until(()=>!players().some(s=>s.name==='Relayed'),'leaving');
 assert.equal((await joined(t,port,'Real',nonce=>({identityProof:mine.prove(nonce,address)}))).answer.type,'welcome');assert.equal(players().find(s=>s.name==='Real').staff,true);
});

test('a player from before keeps their place, and their token stops working',async t=>{
 const root=await folder(t),data=await folder(t),token=random(),old=identityHash(token),database=join(data,'missions.sqlite');await olderFile(root,'Driver',token);
 let server=await relayFor(t,{dispatchDatabase:database,localStaff:[old]});
 const before=await joined(t,server.port,'Driver',()=>({identity:token}));assert.equal(before.answer.type,'welcome');assert.equal(server.players()[0].identityHash,old);
 before.close();await until(()=>!server.players().length,'leaving');
 for(let round=0;round<2;round++){
  const {client,close}=await player(t,server.port,{identityDirectory:root});await until(()=>client.status.connected,'joining');
  assert.equal(server.players()[0].identityHash,old);assert.equal(server.players()[0].staff,true);await close();await until(()=>!server.players().length,'leaving');
  assert.equal((await joined(t,server.port,'Thief',()=>({identity:token}))).answer.code,'update_required');
  // Somebody with the stolen token cannot link it to a key of their own either.
  const key=createIdentityKey(),thief=await joined(t,server.port,'Thief',nonce=>({identityProof:signIdentity(key,{nonce,address:'http://127.0.0.1',previous:old}),identity:token}));
  assert.equal(thief.answer.type,'welcome');assert.equal(server.players()[0].staff,false);assert.equal(server.players()[0].identityHash,keyFingerprint(key.key));
  await server.close();if(!round)server=await relayFor(t,{dispatchDatabase:database,localStaff:[old]});
 }
});

test('the token is asked for once, and only the right one links an old fingerprint',async t=>{
 const {port,players}=await relayFor(t),token=random(),key=createIdentityKey(),proof=nonce=>({identityProof:signIdentity(key,{nonce,address:'http://127.0.0.1',previous:identityHash(token)})});
 for(const [reply,code] of [[random(),'identity_invalid'],[undefined,'identity_invalid'],[{},'identity_invalid']]){
  const c=await joined(t,port,'Driver',proof);assert.equal(c.answer.type,'identity_request');c.send({type:'identity_link',token:reply});assert.equal((await c.first(1)).code,code);
 }
 const twice=await joined(t,port,'Driver',proof);twice.join('Driver',proof(twice.nonce));assert.equal((await twice.first(1)).code,'identity_invalid');
 const early=raw(t,port);await early.open;early.send({type:'identity_link',token});assert.equal((await early.first()).code,'protocol');
 const good=await joined(t,port,'Driver',proof);good.send({type:'identity_link',token});assert.equal((await good.first(1)).type,'welcome');assert.equal(players()[0].identityHash,identityHash(token));
});

test('a ban follows the player to the new key and to another name',async t=>{
 const root=await folder(t),token=random();await olderFile(root,'Driver',token);
 const rule={identity:identityHash(token),kind:'ban',until:Date.now()+3600000,reason:'Test',actor:'owner',createdAt:new Date().toISOString()};
 for(const requireSignedIdentities of [false,true]){
  const {port,players}=await relayFor(t,{managerRules:[rule],requireSignedIdentities});
  const {client}=await player(t,port,{identityDirectory:root,name:'Somebody Else'});await until(()=>client.status.ban,'the ban');assert.equal(client.status.refusal.code,'banned');assert.equal(players().length,0);
 }
});

test('an owner can refuse tokens altogether',async t=>{
 const {port}=await relayFor(t,{requireSignedIdentities:true}),token=random(),key=createIdentityKey();
 assert.equal((await joined(t,port,'Older',()=>({identity:token}))).answer.code,'update_required');
 assert.equal((await joined(t,port,'Nobody',()=>({}))).answer.code,'update_required');
 assert.equal((await joined(t,port,'Current',nonce=>({identityProof:signIdentity(key,{nonce,address:'http://127.0.0.1',previous:identityHash(token)})}))).answer.type,'welcome');
 assert.deepEqual(['true','1','false','0','',undefined].map(value=>signedIdentitiesSetting(value)),[true,true,false,false,false,false]);assert.throws(()=>signedIdentitiesSetting('maybe'),/REQUIRE_SIGNED_IDENTITIES/);
});

test('links are kept when there is no room for more',()=>{
 const identities=createPlayerIdentities({maxLinks:1}),link=token=>{const key=createIdentityKey(),nonce=random();return identities.resolve({identityProof:signIdentity(key,{nonce,address:'http://127.0.0.1',previous:identityHash(token)}),identity:token},nonce);};
 const first=random(),second=random();assert.equal(link(first).identity,identityHash(first));assert.notEqual(link(second).identity,identityHash(second));
 assert.equal(identities.resolve({identity:first}).code,'update_required');assert.equal(identities.resolve({identity:second}).identity,identityHash(second));identities.close();
});

test('the addresses of the server come from its settings',()=>{
 assert.deepEqual(publicAddresses({MANAGER_PUBLIC_URL:'http://127.0.0.1:30007'},'localhost',443),[]);
 assert.deepEqual(publicAddresses({MANAGER_PUBLIC_URL:'https://play.example.org'},'play.example.org',443),['https://play.example.org']);
 assert.deepEqual(publicAddresses({},'game.example.org',8443),['https://game.example.org:8443']);assert.deepEqual(publicAddresses({MANAGER_PUBLIC_URL:'nonsense'},'2001:db8::1',443),['https://[2001:db8::1]']);
});

test('an updated client still joins an older server with its token',async t=>{
 const root=await folder(t),token=random(),heard=[];await olderFile(root,'Driver',token);const {port}=await fakeServer(t,false,message=>heard.push(message));
 await player(t,port,{identityDirectory:root});await until(()=>heard.length,'the join');assert.equal(heard[0].identity,token);assert.equal(heard[0].identityProof,undefined);
});

test('visiting an older server does not make a new player somebody else on the others',async t=>{
 const root=await folder(t),here='https://a.example',older='https://b.example',servers=createPlayerIdentities(),olderServer=createPlayerIdentities();t.after(()=>{servers.close();olderServer.close();});
 const visit=(server,who,address)=>{const nonce=random(),msg={identityProof:who.prove(nonce,address)},answer=server.resolve(msg,nonce);return answer.ask?server.resolve({...msg,identity:who.token(address)},nonce):answer;};
 const before=visit(servers,await playerIdentity(root,'Ann'),here).identity,token=(await playerIdentity(root,'Ann')).token(older);
 for(let i=0;i<100;i++){const saved=await readFile(join(root,'identities',sha('account:'),'player-identity.json'),'utf8').then(JSON.parse).catch(()=>null);if(saved?.tokenSentTo)break;await pause(20);}
 assert.equal(visit(servers,await playerIdentity(root,'Ann'),here).identity,before);
 // Once the older server updates, it still knows the player.
 assert.equal(visit(olderServer,await playerIdentity(root,'Ann'),older).identity,identityHash(token));
});

test('one identity for each account, whatever the name',async t=>{
 const root=await folder(t),tokens={anna:random(),bob:random()};await olderFile(root,'Anna',tokens.anna);await pause(30);await olderFile(root,'Bob',tokens.bob);
 const anna=await playerIdentity(root,'Anna');assert.equal(anna.previous,identityHash(tokens.anna));
 assert.equal((await playerIdentity(root,'Renamed')).fingerprint,anna.fingerprint);
 // The launcher starts to give accounts: the first one keeps the identity, the next one its own old token.
 const first=await playerIdentity(root,'Renamed','76561198000000001'),second=await playerIdentity(root,'Unknown','76561198000000002'),third=await playerIdentity(root,'Anna','76561198000000003');
 assert.equal(first.fingerprint,anna.fingerprint);assert.equal(second.previous,identityHash(tokens.bob));assert.equal(new Set([first,second,third].map(p=>p.previous)).size,3);
 assert.equal(third.prove(random(),'https://a.example').previous,null);assert.equal((await playerIdentity(root,'Whatever','76561198000000002')).fingerprint,second.fingerprint);
 const together=await Promise.all([1,2,3,4].map(()=>playerIdentity(root,'Anna','76561198000000004')));assert.equal(new Set(together.map(p=>p.fingerprint)).size,1);
 await writeFile(join(root,'identities',sha('account:76561198000000004'),'player-identity.json'),'{"version":2,"token":"x"}');await assert.rejects(playerIdentity(root,'Anna','76561198000000004'),/Invalid local/);
});

test('the client uses only the folders a launcher ships',async()=>{
 const client=new URL('../client/',import.meta.url);
 for(const file of (await readdir(client)).filter(name=>name.endsWith('.mjs')&&name!=='fingerprint.mjs'))assert.ok(!/from\s*'\.\.\/server\/(?!shared\/)/.test(await readFile(new URL(file,client),'utf8')),file);
});
