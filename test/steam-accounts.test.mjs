import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {randomBytes} from 'node:crypto';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createSteamAccounts,steamPassKey,PASS_DAYS} from '../server/system/steam-accounts.mjs';
import {createRelay} from '../server/system/server.mjs';
import {prepareServer} from '../server/system/bootstrap.mjs';
import {ManagerModeration,validRules} from '../server/system/manager/moderation.mjs';
import {identityHash} from '../server/system/vtc.mjs';
import {readLines,send,GAME_VERSION} from '../server/shared/protocol.mjs';
import {createClient} from '../client/client.mjs';
import {steamSignIn} from '../client/steam.mjs';

const ID='76561198000000001',OTHER='76561198000000002',HERE='https://server.example.org',ELSEWHERE='https://other.example.org';
const PROVIDER='https://steamcommunity.com/openid/login',NS='http://specs.openid.net/auth/2.0';
const token=()=>randomBytes(32).toString('hex');
const waitFor=async(check,timeout=4000)=>{const end=performance.now()+timeout;while(!check()){if(performance.now()>end)throw Error('Timed out');await new Promise(r=>setTimeout(r,10));}};
async function folder(t){const directory=await mkdtemp(join(tmpdir(),'hvmp-steam-'));t.after(()=>rm(directory,{recursive:true,force:true}));return directory;}

// Stands in for Steam: it only confirms an answer it signed, unchanged and once.
function fakeSteam({now=Date.now,online=true}={}){
 const signed=new Map(),steam={asked:0,online,
  signIn(steamId,server,over={}){
   const claim='https://steamcommunity.com/openid/id/'+steamId,sig=token();
   const answer={state:'f'.repeat(32),server,'openid.ns':NS,'openid.mode':'id_res','openid.op_endpoint':PROVIDER,'openid.claimed_id':claim,'openid.identity':claim,
    'openid.return_to':'http://127.0.0.1:50123/callback?'+new URLSearchParams({state:'f'.repeat(32),server}),
    'openid.response_nonce':new Date(now()).toISOString().slice(0,19)+'Z'+randomBytes(8).toString('hex'),'openid.assoc_handle':'handle',
    'openid.signed':'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle','openid.sig':sig,...over};
   signed.set(sig,{answer:{...answer},used:false});return answer;
  },
  async fetch(url,{method,body}){
   steam.asked++;assert.equal(url,PROVIDER);assert.equal(method,'POST');if(!steam.online)throw Error('offline');
   const p=new URLSearchParams(body),known=signed.get(p.get('openid.sig'));assert.equal(p.get('openid.mode'),'check_authentication');
   const same=known&&!known.used&&Object.entries(known.answer).every(([k,v])=>!k.startsWith('openid.')||k==='openid.mode'||p.get(k)===v);
   if(same)known.used=true;return new Response('ns:'+NS+'\nis_valid:'+Boolean(same)+'\n');
  }};
 return steam;
}
function accounts({key=randomBytes(32),origins=[HERE],...options}={}){
 let time=Date.parse('2026-11-05T12:00:00Z');const now=()=>time,steam=fakeSteam({now,...options}),logs=[];
 return {steam,logs,advance:ms=>{time+=ms;},...createSteamAccounts({origins,key,now,fetchImpl:steam.fetch,log:text=>logs.push(text)})};
}

test('an answer signed by Steam for this server gives its SteamID, once',async()=>{
 const f=accounts(),answer=f.steam.signIn(ID,HERE);
 assert.deepEqual(await f.confirm(answer),{steamId:ID});
 assert.deepEqual(await f.confirm(answer),{code:'steam_refused'});
 assert.equal(f.steam.asked,1,'a repeated answer is refused without asking Steam');
 const twice=f.steam.signIn(ID,HERE),both=await Promise.all([f.confirm(twice),f.confirm(twice)]);
 assert.deepEqual(both,[{steamId:ID},{code:'steam_refused'}]);
});
test('an answer for another server, another page or another sign-in is refused before asking Steam',async()=>{
 const f=accounts();
 const returns=address=>({'openid.return_to':address});
 for(const answer of [f.steam.signIn(ID,ELSEWHERE),
  f.steam.signIn(ID,HERE,returns('http://127.0.0.1:50123/callback?state=1')),
  f.steam.signIn(ID,HERE,returns('http://127.0.0.1:50123/callback?server='+encodeURIComponent(HERE)+'&server='+encodeURIComponent(ELSEWHERE))),
  f.steam.signIn(ID,HERE,returns('https://evil.example/callback?server='+encodeURIComponent(HERE))),
  f.steam.signIn(ID,HERE,returns(HERE+'/manager/auth/callback?state=1&server='+encodeURIComponent(HERE)))])assert.deepEqual(await f.confirm(answer),{code:'steam_refused'});
 assert.equal(f.steam.asked,0);
 assert.equal(f.logs.length,1);assert.match(f.logs[0],/connected to https:\/\/other\.example\.org.+address of this server is https:\/\/server\.example\.org/);
});
test('altered, old, incomplete and malformed answers are refused',async()=>{
 const f=accounts(),altered=f.steam.signIn(ID,HERE);
 for(const field of ['openid.claimed_id','openid.identity'])altered[field]=altered[field].replace(ID,OTHER);
 assert.deepEqual(await f.confirm(altered),{code:'steam_refused'});assert.equal(f.steam.asked,1,'only Steam can tell that this one was changed');
 const old=f.steam.signIn(ID,HERE);f.advance(600001);assert.deepEqual(await f.confirm(old),{code:'steam_refused'});
 const {'openid.sig':sig,...unsigned}=f.steam.signIn(ID,HERE);assert(sig);assert.deepEqual(await f.confirm(unsigned),{code:'steam_refused'});
 for(const answer of [undefined,null,'openid.mode=id_res',[],{},{'openid.mode':['id_res']},{...f.steam.signIn(ID,HERE),'openid.signed':'signed'},{...f.steam.signIn(ID,HERE),'openid.op_endpoint':'https://evil.example/'},
  Object.fromEntries(Array.from({length:30},(_,i)=>['openid.x'+i,'1']))])assert.deepEqual(await f.confirm(answer),{code:'steam_refused'});
});
test('without Steam nobody new gets in, the answer stays usable and passes keep working',async()=>{
 const f=accounts({online:false}),identity=identityHash(token()),answer=f.steam.signIn(ID,HERE);
 assert.deepEqual(await f.confirm(answer),{code:'steam_unavailable'});
 assert.equal(f.read(f.pass(ID,identity),identity),ID);
 f.steam.online=true;assert.deepEqual(await f.confirm(answer),{steamId:ID});
});
test('questions to Steam have a limit that recovers',async()=>{
 const f=accounts(),forged=()=>({...f.steam.signIn(ID,HERE),'openid.sig':'forged'});let busy=0;
 for(let i=0;i<50;i++)if((await f.confirm(forged())).code==='server_busy')busy++;
 assert.equal(f.steam.asked,30);assert.equal(busy,20);
 f.advance(1000);assert.deepEqual(await f.confirm(f.steam.signIn(ID,HERE)),{steamId:ID});
});
test('a pass works until it expires, only here, only unchanged and only with its identity',()=>{
 const key=randomBytes(32),f=accounts({key}),identity=identityHash(token()),pass=f.pass(ID,identity);
 assert.equal(f.read(pass,identity),ID);
 assert.equal(f.read(pass,identityHash(token())),null);assert.equal(f.read(pass,null),null);
 assert.equal(accounts().read(pass,identity),null,'another server has another key');
 const [version,steamId,expires,seal]=pass.split('.');
 for(const changed of [[version,OTHER,expires,seal],[version,steamId,String(Number(expires)+1),seal],[version,steamId,expires,(seal[0]==='A'?'B':'A')+seal.slice(1)],[version,steamId,expires],['2',steamId,expires,seal]])assert.equal(f.read(changed.join('.'),identity),null);
 for(const value of [undefined,null,'',{},pass+'x'.repeat(100)])assert.equal(f.read(value,identity),null);
 f.advance(PASS_DAYS*86400000-1000);assert.equal(f.read(pass,identity),ID);
 f.advance(1000);assert.equal(f.read(pass,identity),null);
});

async function relayFixture(t,{required=true,...options}={}){
 const steam=fakeSteam(),steamOptions={origins:[HERE],key:randomBytes(32),fetchImpl:steam.fetch};
 const relay=await createRelay({host:'127.0.0.1',port:0,plaintext:true,log:()=>{},...(required?{steam:steamOptions}:{}),...options});t.after(()=>relay.close());
 async function join(name,{identity=token(),proof,capabilities={steam:1},...over}={}){
  const socket=net.connect(relay.address.port,'127.0.0.1');t.after(()=>socket.destroy());socket.on('error',()=>{});let pass=null;
  const answer=await new Promise(resolve=>{readLines(socket,m=>{if(m.type==='steam_pass')pass=m.pass;else if(['welcome','error'].includes(m.type))resolve(m);});socket.on('connect',()=>send(socket,{type:'join',protocol:1,gameVersion:GAME_VERSION,room:'HeavyMP',name,identity,capabilities,...(proof?{steam:proof}:{}),...over}));});
  return {...answer,socket,identity,pass};
 }
 return {relay,steam,steamOptions,join};
}
const rule=over=>({kind:'ban',until:Date.now()+60000,reason:'Ramming',...over});

test('by default nothing changes: no capability, and a proof or a declared SteamID is ignored',async t=>{
 const {relay,steam,join}=await relayFixture(t,{required:false});
 const player=await join('Alice',{steamId:ID,proof:{answer:steam.signIn(ID,HERE),pass:'1.'+ID+'.9999999999.'+'A'.repeat(43)}});
 assert.equal(player.type,'welcome');assert.equal(player.steamId,null);assert.equal(player.pass,null);assert.equal('steam' in player.capabilities,false);
 assert.equal([...relay.sessions.values()][0].steamId,null);assert.equal(steam.asked,0);
});
test('a server that requires Steam lets in proven accounts only',async t=>{
 const {relay,steam,join}=await relayFixture(t);
 assert.equal((await join('Old',{capabilities:{}})).code,'update_required','launchers without support already explain this code');
 assert.equal((await join('Missing')).code,'steam_required');
 assert.equal((await join('Declared',{steamId:ID,proof:{steamId:ID}})).code,'steam_required');
 assert.equal((await join('Forged',{proof:{pass:'1.'+ID+'.9999999999.'+'A'.repeat(43)}})).code,'steam_required');
 assert.equal((await join('Elsewhere',{proof:{answer:steam.signIn(ID,ELSEWHERE)}})).code,'steam_refused');
 assert.equal(steam.asked,0);assert.equal(relay.sessions.size,0);
 const first=await join('Alice',{steamId:OTHER,proof:{answer:steam.signIn(ID,HERE)}});
 assert.equal(first.type,'welcome');assert.equal(first.steamId,ID);assert.equal(first.capabilities.steam,1);
 first.socket.destroy();await waitFor(()=>!relay.sessions.size);
 const back=await join('Alice',{identity:first.identity,proof:{pass:first.pass}});
 assert.equal(back.type,'welcome');assert.equal(back.steamId,ID);assert.equal(back.pass,null);assert.equal(steam.asked,1,'the pass needs no question to Steam');
 assert.equal((await join('Thief',{proof:{pass:first.pass}})).code,'steam_required');
 relay.server.close();
});
test('a Steam outage refuses new sign-ins with its own code',async t=>{
 const {steam,join}=await relayFixture(t);steam.online=false;
 assert.equal((await join('Alice',{proof:{answer:steam.signIn(ID,HERE)}})).code,'steam_unavailable');
});
test('a player refused after signing in keeps the pass',async t=>{
 const {relay,steam,join}=await relayFixture(t);let release;
 const original=steam.fetch,slow=await relayFixture(t,{steam:{origins:[HERE],key:randomBytes(32),fetchImpl:async(...args)=>{await new Promise(r=>{release=r;});return original(...args);}}});
 const waiting=slow.join('Alice',{proof:{answer:steam.signIn(ID,HERE)}});await waitFor(()=>release);const answerFirst=release;release=null;
 const second=slow.join('Alice',{proof:{answer:steam.signIn(OTHER,HERE)}});await waitFor(()=>release);
 answerFirst();assert.equal((await waiting).type,'welcome');release();const refused=await second;
 assert.equal(refused.code,'name_taken');assert(refused.pass);
 assert.equal((await slow.join('Bob',{identity:refused.identity,proof:{pass:refused.pass}})).steamId,OTHER);assert.equal(relay.sessions.size,0);
});
test('a ban by Steam account holds with a new fingerprint, at the door and while playing',async t=>{
 const {relay,steam,join}=await relayFixture(t);
 const player=await join('Alice',{proof:{answer:steam.signIn(ID,HERE)}}),friend=await join('Bob',{proof:{answer:steam.signIn(OTHER,HERE)}});
 let live=null;readLines(player.socket,m=>{if(m.type==='error')live=m;});
 relay.managerApplyRules([rule({steamId:ID})]);
 await waitFor(()=>live);assert.equal(live.code,'banned');assert.equal(live.reason,'Ramming');await waitFor(()=>relay.sessions.size===1);
 assert.equal((await join('Alice',{identity:player.identity,proof:{pass:player.pass}})).code,'banned');
 const fresh=await join('Someone',{proof:{answer:steam.signIn(ID,HERE)}});
 assert.equal(fresh.code,'banned');assert.notEqual(fresh.identity,player.identity);
 assert.equal(friend.socket.destroyed,false);assert.equal(relay.sessions.size,1);
 relay.managerApplyRules([]);assert.equal((await join('Alice',{identity:player.identity,proof:{pass:player.pass}})).type,'welcome');
});
test('a rule with a fingerprint and an account applies to either; mutes, kicks and warnings reach the account',async t=>{
 const {relay,steam,join}=await relayFixture(t);
 const player=await join('Alice',{proof:{answer:steam.signIn(ID,HERE)}});
 relay.managerApplyRules([rule({kind:'mute',steamId:ID})]);
 const shown=relay.managerSnapshot().players[0];assert.equal(shown.steamId,ID);assert(shown.mutedUntil>Date.now());
 assert.deepEqual(relay.managerModerate({identity:null,steamId:ID,action:'warn',reason:'Slow down'}),{ok:true});
 assert.deepEqual(relay.managerKick(OTHER,'Bye'),{ok:false,error:'player_not_found'});assert.deepEqual(relay.managerKick(ID,'Bye'),{ok:true});
 await waitFor(()=>!relay.sessions.size);
 relay.managerApplyRules([rule({identity:identityHash(player.identity),steamId:ID})]);
 assert.equal((await join('Same PC',{identity:player.identity,proof:{answer:steam.signIn(OTHER,HERE)}})).code,'banned');
 assert.equal((await join('Same account',{proof:{answer:steam.signIn(ID,HERE)}})).code,'banned');
});
test('the public player list and the chat do not reveal SteamIDs',async t=>{
 const {relay,steam}=await relayFixture(t,{plaintext:false});
 const {WebSocket,createWebSocketStream}=await import('ws'),ws=new WebSocket('ws://127.0.0.1:'+relay.address.port+'/heavymp');
 const socket=createWebSocketStream(ws);socket.on('error',()=>{});t.after(()=>ws.terminate());await new Promise(r=>ws.once('open',r));
 let chat=null;const welcome=new Promise(resolve=>readLines(socket,m=>{if(m.type==='welcome')resolve(m);else if(m.type==='chat_message'&&!m.message.system)chat=m.message;}));
 send(socket,{type:'join',protocol:1,gameVersion:GAME_VERSION,room:'HeavyMP',name:'Alice',identity:token(),capabilities:{steam:1,chat:1},steam:{answer:steam.signIn(ID,HERE)}});
 const {id,steamId}=await welcome;assert.equal(steamId,ID);
 const text=await (await fetch('http://127.0.0.1:'+relay.address.port+'/players')).text();assert.equal(JSON.parse(text).players[0].id,id);assert(!text.includes(ID));
 send(socket,{type:'chat',text:'Hello',channel:'global'});await waitFor(()=>chat);assert.equal(chat.text,'Hello');assert.equal(chat.senderId,id);assert(!JSON.stringify(chat).includes(ID));
 assert.equal((await (await fetch('http://127.0.0.1:'+relay.address.port+'/health')).json()).capabilities.steam,1);
});

test('the client asks for the sign-in once, keeps the pass and shows why it stopped',async t=>{
 const steam=fakeSteam(),directory=await folder(t),key=randomBytes(32),probe=net.createServer().listen(0,'127.0.0.1');await new Promise(r=>probe.once('listening',r));
 const port=probe.address().port,origin='http://127.0.0.1:'+port;await new Promise(r=>probe.close(r));
 const relay=await createRelay({host:'127.0.0.1',port,plaintext:true,log:()=>{},steam:{origins:[origin],key,fetchImpl:steam.fetch}});t.after(()=>relay.close());
 const asked=[],config={host:'127.0.0.1',port,plaintext:true,name:'Alice',telemetryPort:0,monitorPort:false,identityDirectory:directory};
 const open=async over=>{const client=await createClient({...config,...over});let closed;const close=()=>closed??=client.close();t.after(close);return {status:client.status,close};};
 const ticketProvider=async server=>{asked.push(server);return steam.signIn(ID,server);};
 const first=await open({ticketProvider});await waitFor(()=>first.status.connected);
 assert.deepEqual(asked,[origin]);assert.equal(first.status.steamId,ID);assert.equal(first.status.steamSignIn,false);
 let files=[];for(let i=0;i<200&&!files.length;i++){files=await readdir(join(directory,'steam-passes')).catch(()=>[]);await new Promise(r=>setTimeout(r,10));}
 assert.equal(files.length,1);await first.close();await waitFor(()=>!relay.sessions.size);
 const second=await open({ticketProvider});await waitFor(()=>second.status.connected);assert.equal(asked.length,1);await second.close();await waitFor(()=>!relay.sessions.size);
 const without=await open({});await waitFor(()=>without.status.refusal);assert.equal(without.status.refusal.code,'update_required');
 // On the same computer, another name is still the same player, with the same pass.
 const bob=await open({name:'Bob',ticketProvider});await waitFor(()=>bob.status.connected);assert.equal(asked.length,1);await bob.close();await waitFor(()=>!relay.sessions.size);
 const cancelled=await open({name:'Bob',identityDirectory:await folder(t),ticketProvider:async()=>{throw Error('Steam sign-in cancelled.');}});
 await waitFor(()=>/did not finish the Steam sign-in.+cancelled/.test(cancelled.status.error));assert.equal(relay.sessions.size,0);
 const wrong=await open({name:'Carol',identityDirectory:await folder(t),ticketProvider:async()=>steam.signIn(ID,ELSEWHERE)});
 await waitFor(()=>wrong.status.refusal);assert.equal(wrong.status.refusal.code,'steam_refused');
});
test('a server that keeps asking opens the browser only once',async t=>{
 let joins=0,asked=0;const server=net.createServer(socket=>{socket.on('error',()=>{});readLines(socket,m=>{if(m.type==='join'){joins++;send(socket,{type:'error',code:'steam_required'});}});}).listen(0,'127.0.0.1');
 await new Promise(r=>server.once('listening',r));t.after(()=>server.close());
 const client=await createClient({host:'127.0.0.1',port:server.address().port,plaintext:true,name:'Alice',telemetryPort:0,monitorPort:false,ticketProvider:async()=>{asked++;return {};}});t.after(()=>client.close());
 await waitFor(()=>client.status.refusal);assert.equal(client.status.refusal.code,'steam_required');assert.equal(asked,1);assert.equal(joins,2);
});
test('a client that can sign in still joins a server that does not ask for it',async t=>{
 const {relay}=await relayFixture(t,{required:false});let asked=0;
 const client=await createClient({host:'127.0.0.1',port:relay.address.port,plaintext:true,name:'Alice',telemetryPort:0,monitorPort:false,ticketProvider:async()=>{asked++;}});t.after(()=>client.close());
 await waitFor(()=>client.status.connected);assert.equal(asked,0);assert.equal(client.status.steamId,null);
});
test('the included sign-in only takes the answer to its own question',async()=>{
 let page;const pending=steamSignIn(HERE,{open:url=>{page=new URL(url);}});await waitFor(()=>page);
 const returnTo=page.searchParams.get('openid.return_to'),callback=new URL(returnTo);
 assert.equal(page.origin+page.pathname,PROVIDER);assert.equal(callback.hostname,'127.0.0.1');assert.equal(callback.searchParams.get('server'),HERE);assert(returnTo.startsWith(page.searchParams.get('openid.realm')+'/'));
 assert.equal((await fetch(callback.origin+'/other')).status,404);
 const forged=new URL(returnTo);forged.searchParams.set('state','0'.repeat(32));forged.searchParams.set('openid.return_to',returnTo);assert.equal((await fetch(forged)).status,404);
 for(const [k,v]of Object.entries({'openid.mode':'id_res','openid.return_to':returnTo,'openid.sig':'signature'}))callback.searchParams.set(k,v);
 assert.equal((await fetch(callback)).status,200);const answer=await pending;assert.equal(answer['openid.return_to'],returnTo);assert.equal(answer['openid.sig'],'signature');
 await assert.rejects(steamSignIn(HERE,{open:()=>{},timeoutMs:20}),/timed out/);
});

test('STEAM_REQUIRED is off by default, needs the public address and keeps its key',async t=>{
 const directory=await folder(t),env={DATA_DIR:directory,MAP_MANIFEST:'none',NO_COLLISION_ZONES_ENABLED:'false',MOD_VEHICLE_POLICY:'off'},prepare=over=>prepareServer({...env,...over},()=>{});
 assert.equal((await prepare({})).steam,null);assert(!(await readdir(directory)).includes('steam-pass.key'));
 await assert.rejects(prepare({STEAM_REQUIRED:'maybe'}),/STEAM_REQUIRED must be true or false/);
 await assert.rejects(prepare({STEAM_REQUIRED:'true'}),/STEAM_REQUIRED needs the public address/);
 const first=await prepare({STEAM_REQUIRED:'true',PUBLIC_HOST:'Server.example.org',MANAGER_PUBLIC_URL:HERE});assert.deepEqual(first.steam.origins,[HERE]);
 const second=await prepare({STEAM_REQUIRED:'true',PUBLIC_HOST:'play.example.org',PUBLIC_PORT:'8443',MANAGER_PUBLIC_URL:HERE});
 assert.deepEqual(second.steam.origins,[HERE,'https://play.example.org:8443']);assert(second.steam.key.equals(first.steam.key));assert.equal(first.steam.key.length,32);
 await writeFile(join(directory,'steam-pass.key'),'damaged');await assert.rejects(steamPassKey(directory),/steam-pass\.key is damaged/);
});
test('the Manager bans a fingerprint, a Steam account or both, and lifts them',async t=>{
 const file=join(await folder(t),'moderation.json'),sent=[],identity='a'.repeat(64),again='b'.repeat(64);
 const store=new ManagerModeration({file,logs:{audit:async()=>{}},lock:{run:work=>work()},supervisor:{state:'running',command:async(name,args)=>{sent.push([name,args]);return {ok:true};}}});await store.open();
 const apply=data=>store.apply({revision:store.get().revision,reason:'Ramming',minutes:10,...data},ID);
 for(const target of [{},{identity:'',steamId:''},{steamId:'123'},{steamId:Number(ID)},{identity:'short',steamId:ID}])await assert.rejects(apply({action:'ban',...target}),/invalid_moderation/);
 await apply({action:'ban',identity,steamId:ID});await apply({action:'ban',identity,steamId:ID,minutes:20});await apply({action:'ban',identity:'',steamId:ID});await apply({action:'mute',identity:again,steamId:''});
 const saved=JSON.parse(await readFile(file,'utf8'));assert.deepEqual(saved.rules.map(r=>[r.kind,r.identity,r.steamId]),[['ban',identity,ID],['ban',undefined,ID],['mute',again,undefined]]);
 assert.equal(validRules(saved),saved.rules);assert.equal(sent.at(-1)[1].rules.length,3);assert.equal(store.get().rules.length,3);
 await apply({action:'warn',steamId:ID});assert.deepEqual(sent.at(-1),['moderate',{identity:null,steamId:ID,action:'warn',reason:'Ramming'}]);
 await apply({action:'unban',identity:'',steamId:ID});assert.deepEqual(store.get().rules.map(r=>r.kind),['mute']);
});
