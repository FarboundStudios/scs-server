import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseEnv} from 'node:util';
import WebSocket from 'ws';
import {createAdmission,serverPassword,allowedPlayers,PASSWORD_MASK} from '../server/system/access.mjs';
import {prepareServer} from '../server/system/bootstrap.mjs';
import {createServerLogger} from '../server/system/logger.mjs';
import {createRelay} from '../server/system/server.mjs';
import {identityHash} from '../server/system/vtc.mjs';
import {describeInstance} from '../server/system/manager/discovery.mjs';
import {ManagerLogs} from '../server/system/manager/logs.mjs';
import {ManagerSettings} from '../server/system/manager/settings.mjs';
import {startServerManager} from '../server/system/manager/main.mjs';
import {LocalDrafts} from '../server/system/manager/assets/drafts.mjs';
import {settingsMarkup} from '../server/system/manager/assets/settings-view.mjs';
import {createClient} from '../client/client.mjs';
import {discoverCommunityServer} from '../launcher/server-discovery.mjs';
import {DISCOVERY_PATH} from '../server/shared/discovery.mjs';
import {describeRefusal,refusalNotice,FATAL_REFUSALS} from '../server/shared/refusals.mjs';
import {GAME_VERSION,PROTOCOL} from '../server/shared/protocol.mjs';

const PASSWORD='Convoy-Málaga=42';
const token=()=>randomBytes(32).toString('hex');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(check){const end=Date.now()+5000;while(!check()){if(Date.now()>end)throw Error('Condition not reached');await pause(10);}}
const temporary=async t=>{const directory=await mkdtemp(join(tmpdir(),'hvmp-password-'));t.after(()=>rm(directory,{recursive:true,force:true}));return directory;};

let players=0;
async function ask(port,fields,{old=false}={}){
 const socket=new WebSocket('ws://127.0.0.1:'+port+'/heavymp');
 try{
  const message=once(socket,'message');
  await once(socket,'open');
  socket.send(JSON.stringify({type:'join',protocol:PROTOCOL,gameVersion:GAME_VERSION,room:'HeavyMP',name:'Player '+(++players),identity:token(),capabilities:{traffic:6,...(old?{}:{serverPassword:1})},...fields})+'\n');
  return JSON.parse(String((await message)[0]).split('\n')[0]);
 }finally{socket.terminate();}
}
const answer=async(...args)=>{const reply=await ask(...args);return reply.code??reply.type;};
async function serve(t,options={}){
 const logs=[],relay=await createRelay({host:'127.0.0.1',port:0,log:line=>logs.push(line),...options});
 t.after(()=>relay.close());
 const json=async path=>(await fetch('http://127.0.0.1:'+relay.address.port+path)).json();
 return {relay,logs,json,port:relay.address.port};
}

test('without a password or a list everybody joins as before',async t=>{
 const {port,json}=await serve(t);
 assert.equal(await answer(port,{}),'welcome');
 assert.equal(await answer(port,{},{old:true}),'welcome');
 assert.equal(await answer(port,{password:'not needed'}),'welcome');
 assert.equal((await json('/health')).passwordRequired,false);
 assert.equal((await json('/servers')).servers[0].passwordRequired,false);
});

test('right, wrong, missing and odd-typed passwords get their own answers',async t=>{
 const {port,json,logs}=await serve(t,{admission:createAdmission({password:PASSWORD})});
 assert.equal(await answer(port,{password:PASSWORD}),'welcome');
 assert.equal(await answer(port,{password:PASSWORD.normalize('NFD')}),'welcome');
 for(const password of ['wrong-password',PASSWORD.toLowerCase(),PASSWORD+' ',PASSWORD.slice(0,-1),'x'.repeat(60000),PASSWORD_MASK])assert.equal(await answer(port,{password}),'password_wrong');
 for(const password of [undefined,null,'',0,42,true,[PASSWORD],{value:PASSWORD}])assert.equal(await answer(port,{password}),'password_required');
 const health=await json('/health'),servers=await json('/servers');
 assert.equal(health.passwordRequired,true);
 assert.equal(servers.servers[0].passwordRequired,true);
 assert(!JSON.stringify([health,servers,await json('/players'),logs]).includes(PASSWORD));
});

test('a client that predates the password gets a refusal it already stops on',async t=>{
 const listed=token();
 const locked=await serve(t,{admission:createAdmission({password:PASSWORD,players:identityHash(listed)})});
 const invited=await serve(t,{admission:createAdmission({players:identityHash(listed)})});
 // Both codes were final before this feature. An unknown one would be retried for ever.
 assert.equal(await answer(locked.port,{},{old:true}),'update_required');
 assert.equal(await answer(locked.port,{capabilities:undefined}),'update_required');
 assert.equal(await answer(invited.port,{},{old:true}),'access_denied');
 assert.equal(await answer(locked.port,{identity:listed},{old:true}),'welcome');
 assert.equal(await answer(invited.port,{identity:listed},{old:true}),'welcome');
});

test('listed players and staff join without the password, and only staff get staff powers',async t=>{
 const listed=token(),staff=token(),banned=token();
 const {port,relay}=await serve(t,{
  localStaff:[identityHash(staff)],admission:createAdmission({password:PASSWORD,players:[listed,banned].map(identityHash).join(',')}),
  managerRules:[{identity:identityHash(banned),kind:'ban',until:Date.now()+60000,reason:'Test'}],
 });
 const roles=[];
 relay.sessions.set=function(id,session){roles.push(session.staff);return Map.prototype.set.call(this,id,session);};
 assert.equal(await answer(port,{identity:listed}),'welcome');
 assert.equal(await answer(port,{identity:staff}),'welcome');
 assert.deepEqual(roles,[false,true]);
 assert.equal(await answer(port,{identity:banned}),'banned');
 // Knowing a fingerprint is not enough: the client sends the private token behind it.
 assert.equal(await answer(port,{identity:identityHash(listed)}),'password_required');
 assert.equal(await answer(port,{identity:token(),password:PASSWORD}),'welcome');
});

test('a list without a password admits only listed players and staff',async t=>{
 const listed=token(),staff=token(),stranger=token();
 const {port,json}=await serve(t,{localStaff:[identityHash(staff)],admission:createAdmission({players:identityHash(listed)})});
 assert.equal(await answer(port,{identity:listed}),'welcome');
 assert.equal(await answer(port,{identity:staff}),'welcome');
 const refused=await ask(port,{identity:stranger,password:'anything'});
 assert.deepEqual([refused.code,refused.reason],['not_listed',identityHash(stranger)]);
 assert.equal(await answer(port,{identity:undefined}),'not_listed');
 assert.equal((await json('/health')).passwordRequired,false);
});

test('staff-only access still refuses everybody else, whatever they send',async t=>{
 const listed=token(),staff=token();
 const {port,json}=await serve(t,{staffOnly:true,localStaff:[identityHash(staff)],admission:createAdmission({password:PASSWORD,players:identityHash(listed)})});
 assert.equal(await answer(port,{password:PASSWORD}),'staff_only');
 assert.equal(await answer(port,{identity:listed}),'staff_only');
 assert.equal(await answer(port,{identity:staff}),'welcome');
 assert.equal((await json('/health')).passwordRequired,false);
});

test('wrong attempts are limited without locking out players who already joined',()=>{
 let time=0;
 const listed=identityHash(token()),admission=createAdmission({password:PASSWORD,players:listed,now:()=>time});
 const join=(password,identity=identityHash(token()))=>admission.refuse({password,capabilities:{serverPassword:1}},identity)?.code??'welcome';
 const regular=identityHash(token());
 assert.equal(join(PASSWORD,regular),'welcome');
 for(let n=0;n<60;n++)assert.equal(join('guess-'+n),'password_wrong');
 assert.equal(join('guess-60'),'password_attempts');
 assert.equal(join(PASSWORD),'password_attempts');
 assert.equal(join(undefined),'password_required');
 assert.equal(join(PASSWORD,regular),'welcome');
 assert.equal(join(undefined,listed),'welcome');
 time+=999;assert.equal(join(PASSWORD),'password_attempts');
 time+=1;assert.equal(join(PASSWORD),'welcome');
 assert.equal(join('guess-61'),'password_wrong');
 assert.equal(join('guess-62'),'password_attempts');
 time+=3600000;for(let n=0;n<60;n++)assert.equal(join('later-'+n),'password_wrong');
 assert.equal(join('later-60'),'password_attempts');
});

test('the client sends its password, stops on a refusal and waits while attempts are limited',async t=>{
 let time=0;
 const admission=createAdmission({password:PASSWORD,now:()=>time}),{port,relay,logs}=await serve(t,{admission});
 const connect=async(name,password)=>{
  const client=await createClient({host:'127.0.0.1',port,localWebsocket:true,name,password,telemetryPort:0,monitorPort:false});
  t.after(()=>client.close());
  return client;
 };
 const right=await connect('Right',PASSWORD);
 await waitFor(()=>right.status.connected);
 assert(!JSON.stringify(right.status).includes(PASSWORD));
 const wrong=await connect('Wrong','wrong-password'),missing=await connect('Missing','');
 await waitFor(()=>wrong.status.refusal&&missing.status.refusal);
 assert.equal(wrong.status.refusal.code,'password_wrong');
 assert.match(wrong.status.error,/Wrong server password/);
 assert.equal(missing.status.refusal.code,'password_required');
 const received=relay.metrics.incomingMessages;
 await pause(1500);
 assert(relay.metrics.incomingMessages-received<=2,'a refused client must not join again');
 await assert.rejects(createClient({host:'127.0.0.1',port,localWebsocket:true,name:'Odd',password:42,telemetryPort:0,monitorPort:false}),/Invalid server password/);
 for(let n=0;n<60;n++)admission.refuse({password:'guess-'+n},null);
 const waiting=await connect('Waiting',PASSWORD);
 await waitFor(()=>/Too many wrong passwords/.test(waiting.status.error));
 assert.equal(waiting.status.refusal,undefined);
 assert(logs.some(line=>/too many wrong attempts/.test(line)));
 time+=60000;
 await waitFor(()=>waiting.status.connected);
 for(const code of ['password_required','password_wrong','not_listed'])assert(FATAL_REFUSALS.has(code));
 assert(!FATAL_REFUSALS.has('password_attempts'));
 for(const code of ['password_required','password_wrong','password_attempts','not_listed'])assert.notEqual(describeRefusal({code}),describeRefusal({code:'unknown'}).replace('unknown',code));
 const fingerprint=identityHash(token());
 assert(refusalNotice({code:'not_listed',reason:fingerprint}).endsWith(fingerprint));
});

test('settings are checked at startup and errors do not repeat the password',async t=>{
 assert.equal(serverPassword(),'');
 assert.equal(serverPassword(' '+PASSWORD+' '),PASSWORD);
 for(const value of ['short','x'.repeat(65),'has space','has#hash',"it's-quoted",'back\\slash','line\nbreak',PASSWORD_MASK])assert.throws(()=>serverPassword(value),error=>/SERVER_PASSWORD must/.test(error.message)&&!error.message.includes(value));
 const one='A'.repeat(64),two='b'.repeat(64);
 assert.deepEqual(allowedPlayers(one+', '+two+'\n'+two),['a'.repeat(64),two]);
 assert.throws(()=>allowedPlayers('not-a-fingerprint'),/ALLOWED_PLAYERS/);
 assert.throws(()=>allowedPlayers(Array.from({length:201},token).join()),/up to 200/);
 const directory=await temporary(t),env={DATA_DIR:join(directory,'data'),MAP_MANIFEST:'none',NO_COLLISION_ZONES_ENABLED:'false',SERVER_PASSWORD:PASSWORD};
 const lines=[],options=await prepareServer(env,line=>lines.push(line));
 assert.equal(options.admission.passwordRequired,true);
 assert(!JSON.stringify([options,lines]).includes(PASSWORD));
 await assert.rejects(prepareServer({...env,SERVER_PASSWORD:'short'},()=>{}),/SERVER_PASSWORD must/);
 assert.equal((await prepareServer({...env,SERVER_PASSWORD:undefined},()=>{})).admission.passwordRequired,false);
 const output=[],log=createServerLogger({env:{LOG_COLORS:'false'},write:line=>output.push(line),timers:false});
 log('SERVER_PASSWORD='+PASSWORD);log(JSON.stringify({password:PASSWORD}));
 assert.equal(output.length,2);assert(!output.join().includes(PASSWORD));
});

test('the Manager replaces and removes the password without ever returning it',async t=>{
 const directory=await temporary(t),envFile=join(directory,'.env'),logDirectory=join(directory,'logs');
 await writeFile(envFile,'# mine\nSERVER_PASSWORD='+PASSWORD+'\n');
 const logs=new ManagerLogs({directory:logDirectory});await logs.open();
 const env=parseEnv(await readFile(envFile,'utf8')),supervisor={env:{...env}};
 const store=new ManagerSettings({directory,env,envFile,logs,supervisor});
 const field=(data,key='SERVER_PASSWORD')=>data.fields.find(item=>item.key===key);
 const save=async changes=>store.save({revision:(await store.get()).revision,changes},'76561198000000001');
 const before=await store.get();
 assert.deepEqual([field(before).value,field(before).effective,before.restartRequired],[PASSWORD_MASK,PASSWORD_MASK,false]);
 const next='Another$one&more',replaced=await save({SERVER_PASSWORD:next});
 assert.equal(parseEnv(await readFile(envFile,'utf8')).SERVER_PASSWORD,next);
 assert.equal(field(replaced).value,PASSWORD_MASK);
 assert.equal(replaced.restartRequired,true);
 for(const value of [PASSWORD_MASK,'short','has space','a\nTICK_HZ=60',{},null])await assert.rejects(save({SERVER_PASSWORD:value}),/invalid_setting/);
 const backup=await store.backupValues();
 assert(!Object.hasOwn(backup,'SERVER_PASSWORD'));
 assert((await store.restoreBackupText(backup)).includes('SERVER_PASSWORD='+next));
 await assert.rejects(store.restoreBackupText({SERVER_PASSWORD:'from-a-pack'}),/invalid_backup/);
 await store.prepareStart();store.markApplied();
 assert.equal(supervisor.env.SERVER_PASSWORD,next);
 const removed=await save({SERVER_PASSWORD:''});
 assert.deepEqual([field(removed).value,field(removed).effective,removed.restartRequired],['',PASSWORD_MASK,true]);
 await store.prepareStart();store.markApplied();
 assert.equal(createAdmission({password:supervisor.env.SERVER_PASSWORD}).passwordRequired,false);
 const one=identityHash(token()),two=identityHash(token()),listed=await save({ALLOWED_PLAYERS:one.toUpperCase()+'\n'+two});
 assert.equal(field(listed,'ALLOWED_PLAYERS').value,one+','+two);
 await assert.rejects(save({ALLOWED_PLAYERS:'somebody'}),/invalid_setting/);
 const esc=value=>String(value),markup=settingsMarkup({data:replaced,draft:{},selected:'Access',query:'',esc});
 await logs.close();
 const audit=await readFile(join(logDirectory,'audit.jsonl'),'utf8');
 assert.match(audit,/SERVER_PASSWORD/);
 for(const secret of [PASSWORD,next])assert(!JSON.stringify([before,replaced,removed,listed,backup,logs.items,markup,audit]).includes(secret));
 const stored=new Map(),drafts=new LocalDrafts('test',{getItem:key=>stored.get(key)??null,setItem:(key,value)=>stored.set(key,value),removeItem:key=>stored.delete(key)});
 assert.equal(drafts.write('settings',{revision:'r',changes:{SERVER_PASSWORD:next}}),false);
 assert.equal(stored.size,0);
});

test('discovery tells launchers a password is needed, and nothing else',async t=>{
 const describe=env=>describeInstance({state:'stopped',env},{id:'test',name:'Test'},env);
 assert.equal(describe({}).passwordRequired,false);
 assert.equal(describe({SERVER_PASSWORD:''}).passwordRequired,false);
 assert.equal(describe({SERVER_PASSWORD:PASSWORD}).passwordRequired,true);
 assert.equal(describe({SERVER_PASSWORD:PASSWORD,STAFF_ONLY:'true'}).passwordRequired,false);

 const directory=await temporary(t),probe=createServer();
 probe.listen(0,'127.0.0.1');await once(probe,'listening');
 const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
 const origin='http://127.0.0.1:'+port,logDirectory=join(directory,'logs');
 await mkdir(join(directory,'addons'));
 const manager=await startServerManager({
  SERVER_ID:'test-club',SERVER_NAME:'Test Club',HOST:'127.0.0.1',PORT:String(port),MANAGER_PUBLIC_URL:origin,MANAGER_ADMIN_STEAM_IDS:'76561198000000001',
  DATA_DIR:join(directory,'data'),LOG_DIR:logDirectory,ADDONS_DIR:join(directory,'addons'),MAP_MANIFEST:'none',NO_COLLISION_ZONES_ENABLED:'false',
  LOG_COLORS:'false',LOG_LEVEL:'debug',SERVER_PASSWORD:PASSWORD,
 },{manageInstances:false,envFile:join(directory,'.env')});
 let closed=false;t.after(()=>closed?undefined:manager.close());
 assert.equal((await discoverCommunityServer(origin)).passwordRequired,true);
 const ready=once(manager.supervisor,'ready');
 await manager.web.power('start','test');await ready;
 assert.equal((await discoverCommunityServer(origin)).passwordRequired,true);
 assert.equal(await answer(port,{password:'wrong-password'}),'password_wrong');
 assert.equal(await answer(port,{password:PASSWORD}),'welcome');
 const pages=await Promise.all([DISCOVERY_PATH,'/health','/servers','/players','/content/manifest'].map(async path=>(await fetch(origin+path)).text()));
 const status=JSON.stringify(manager.supervisor.status());
 assert(manager.logs.items.some(item=>/Password required/.test(item.text)));
 await manager.close();closed=true;
 const files=await Promise.all((await readdir(logDirectory)).map(name=>readFile(join(logDirectory,name),'utf8')));
 assert(files.length>0);
 assert(![...pages,...files,status,JSON.stringify(manager.logs.items)].some(text=>text.includes(PASSWORD)));
});
