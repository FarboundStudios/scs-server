import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import WebSocket from 'ws';
import {createHash,randomBytes} from 'node:crypto';
import {mkdir,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAdmission} from '../server/system/access.mjs';
import {createConsoleControl,readControl} from '../server/system/console-control.mjs';
import {createOperatorApi} from '../server/system/operator-api.mjs';
import {gameKeepsRules} from '../server/system/operator-rules.mjs';
import {createRelay} from '../server/system/server.mjs';
import {createClient} from '../client/client.mjs';
import {IDENTITY_HEADER,createIdentityKey,keyFingerprint,signIdentity,tokenFingerprint} from '../server/shared/identity.mjs';
import {GAME_VERSION} from '../server/shared/protocol.mjs';

// Signed identities, Steam accounts, the password, the list of players and the operator API, used at the same time.
const ID='76561198000000001',PASSWORD='convoy-2026',NS='http://specs.openid.net/auth/2.0',random=()=>randomBytes(32).toString('hex');
const until=async(check,what)=>{for(let i=0;i<300;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}assert.fail('Timed out: '+what);};
async function folder(t){const path=await mkdtemp(join(tmpdir(),'hvmp-together-'));t.after(()=>rm(path,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return path;}
/** The client saves the pass on its own, so a test that comes back waits for the file. */
const passSaved=root=>until(async()=>{try{const passes=join(root,'steam-passes'),[file]=await readdir(passes);return JSON.parse(await readFile(join(passes,file),'utf8')).pass;}catch{return null;}},'the saved pass');
async function freePort(){const probe=net.createServer().listen(0,'127.0.0.1');await new Promise(r=>probe.once('listening',r));const {port}=probe.address();await new Promise(r=>probe.close(r));return port;}
/** Confirms everything it is asked: what makes an answer valid is in steam-accounts.test.mjs. */
const steamFetch=async()=>new Response('ns:'+NS+'\nis_valid:true\n');
const steamAnswer=(steamId,server)=>{const claim='https://steamcommunity.com/openid/id/'+steamId;return {'openid.ns':NS,'openid.mode':'id_res','openid.op_endpoint':'https://steamcommunity.com/openid/login','openid.claimed_id':claim,'openid.identity':claim,
 'openid.return_to':'http://127.0.0.1:50123/callback?'+new URLSearchParams({state:'f'.repeat(32),server}),'openid.response_nonce':new Date().toISOString().slice(0,19)+'Z'+randomBytes(8).toString('hex'),'openid.assoc_handle':'handle',
 'openid.signed':'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle','openid.sig':random()};};
async function steamServer(t,options={}){
 const port=await freePort(),origin='http://127.0.0.1:'+port,asked=[],relay=await createRelay({host:'127.0.0.1',port,log:()=>{},steam:{origins:[origin],key:randomBytes(32),fetchImpl:steamFetch},...options});t.after(()=>relay.close());
 const enter=async(over={})=>{const client=await createClient({name:'Alice',host:'127.0.0.1',port,localWebsocket:true,telemetryPort:0,monitorPort:false,ticketProvider:async server=>{asked.push(server);return steamAnswer(ID,server);},...over});
  let closed;const close=()=>closed??=client.close();t.after(close);return {status:client.status,close};};
 const leave=async client=>{await client.close();await until(()=>!relay.sessions.size,'the player leaving');};
 return {port,origin,relay,asked,enter,leave,session:()=>[...relay.sessions.values()][0]};
}

test('a signed identity, a Steam account and a password all count in the same join',async t=>{
 const f=await steamServer(t,{requireSignedIdentities:true,admission:createAdmission({password:PASSWORD})}),identityDirectory=await folder(t);
 const wrong=await f.enter({identityDirectory,password:'another-one'});await until(()=>wrong.status.refusal,'the refusal');
 assert.equal(wrong.status.refusal.code,'password_wrong');assert.deepEqual(f.asked,[]);await wrong.close();
 const first=await f.enter({identityDirectory,password:PASSWORD});await until(()=>first.status.connected,'the first join');
 const {identityHash,keyHash,steamId}=f.session();assert.equal(steamId,ID);assert.equal(identityHash,keyHash);assert.deepEqual(f.asked,[f.origin]);await passSaved(identityDirectory);await f.leave(first);
 // The pass is tied to the signed identity, so it still works, also under another name.
 const again=await f.enter({identityDirectory,name:'Renamed',password:PASSWORD});await until(()=>again.status.connected,'the second join');
 assert.equal(f.session().identityHash,identityHash);assert.equal(f.asked.length,1);await f.leave(again);
 // Somebody else on that server needs their own Steam sign-in.
 const other=await f.enter({identityDirectory:await folder(t),password:PASSWORD});await until(()=>other.status.connected,'another player');assert.equal(f.asked.length,2);
});

test('a player from before is linked and signs in with Steam in one join',async t=>{
 const f=await steamServer(t),identityDirectory=await folder(t),token=random(),own=join(identityDirectory,'identities',createHash('sha256').update('alice').digest('hex').slice(0,32));
 await mkdir(own,{recursive:true});await writeFile(join(own,'player-identity.json'),JSON.stringify({token})+'\n');
 for(const visit of ['first','second']){
  const client=await f.enter({identityDirectory});await until(()=>client.status.connected,'the '+visit+' join');
  assert.equal(f.session().identityHash,tokenFingerprint(token));assert.equal(f.session().steamId,ID);assert.equal(f.asked.length,1);await passSaved(identityDirectory);await f.leave(client);
 }
});

test('a place on the list needs a signature made for this server',async t=>{
 const here='https://here.example',mine=createIdentityKey(),token=random(),older=createIdentityKey(),fingerprint=keyFingerprint(mine.key);
 const relay=await createRelay({host:'127.0.0.1',port:0,log:()=>{},publicAddresses:[here],admission:createAdmission({players:[fingerprint,tokenFingerprint(token)].join(',')})});t.after(()=>relay.close());
 const enter=async(name,build)=>{
  const ws=new WebSocket(`ws://127.0.0.1:${relay.address.port}/heavymp`),messages=[];t.after(()=>ws.terminate());let nonce;ws.on('error',()=>{});ws.on('upgrade',response=>{nonce=response.headers[IDENTITY_HEADER];});
  ws.on('message',data=>messages.push(...data.toString().trim().split('\n').map(line=>JSON.parse(line))));await new Promise(r=>ws.once('open',r));
  ws.send(JSON.stringify({type:'join',protocol:1,gameVersion:GAME_VERSION,room:'HeavyMP',name,capabilities:{serverPassword:1},...build(nonce)})+'\n');
  return until(()=>messages.find(m=>['welcome','error'].includes(m.type)),'an answer');
 };
 const passedOn=await enter('Passed on',nonce=>({identityProof:signIdentity(mine,{nonce,address:'https://evil.example'})}));assert.deepEqual([passedOn.code,passedOn.reason],['not_listed',fingerprint]);
 assert.equal((await enter('Mine',nonce=>({identityProof:signIdentity(mine,{nonce,address:here})}))).type,'welcome');
 // The owner listed the old fingerprint of this player, who has a key now.
 assert.equal((await enter('Older',nonce=>({identity:token,identityProof:signIdentity(older,{nonce,address:here,previous:tokenFingerprint(token)})}))).type,'welcome');
 const stranger=createIdentityKey();assert.equal((await enter('Stranger',nonce=>({identityProof:signIdentity(stranger,{nonce,address:here})}))).code,'not_listed');
});

test('a ban from the operator API also covers the Steam account of a connected player',async t=>{
 const f=await steamServer(t),directory=await folder(t),file=join(directory,'manager','moderation.json');
 const control=await createConsoleControl(f.relay,{directory,api:createOperatorApi(f.relay,{rules:await gameKeepsRules({file,relay:f.relay}),log:()=>{},server:{id:'eu1'}})});t.after(()=>control.close());
 const {port,token}=await readControl(directory),call=async(method,path,body)=>(await fetch(`http://127.0.0.1:${port}${path}`,{method,headers:{authorization:'Bearer '+token},body:body&&JSON.stringify(body)})).json();
 const player=await f.enter({identityDirectory:await folder(t)});await until(()=>player.status.connected,'the join');
 const [{fingerprint,steamId}]=(await call('GET','/v1/players')).players;assert.equal(steamId,ID);
 const end=Date.now()+3600000,made=await call('POST','/v1/bans',{fingerprint,until:end,reason:'Ramming'});assert.deepEqual([made.ban.fingerprint,made.ban.steamId],[fingerprint,ID]);
 await until(()=>player.status.refusal?.code==='banned','the kick');await player.close();
 // A new identity does not help, and a longer ban for a player who has left keeps their account.
 const longer=await call('POST','/v1/bans',{fingerprint,until:end+1000,reason:'Again'});assert.equal(longer.ban.steamId,ID);
 assert.deepEqual((await call('GET','/v1/bans')).bans.map(b=>[b.fingerprint,b.steamId,b.reason]),[[fingerprint,ID,'Again']]);
 const back=await f.enter({name:'Other',identityDirectory:await folder(t)});await until(()=>back.status.refusal,'the refusal');assert.equal(back.status.refusal.code,'banned');await back.close();
 assert.equal((await call('DELETE','/v1/bans/'+fingerprint)).removed,true);
 const forgiven=await f.enter({name:'Other',identityDirectory:await folder(t)});await until(()=>forgiven.status.connected,'the return');
});
