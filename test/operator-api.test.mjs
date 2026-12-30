import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {fork} from 'node:child_process';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import WebSocket from 'ws';
import {createConsoleControl,readControl} from '../server/system/console-control.mjs';
import {createOperatorApi,operatorSettings} from '../server/system/operator-api.mjs';
import {gameKeepsRules,managerKeepsRules} from '../server/system/operator-rules.mjs';
import {createDispatcher} from '../server/system/dispatch.mjs';
import {createRelay} from '../server/system/server.mjs';
import {startServerManager} from '../server/system/manager/main.mjs';
import {GameSupervisor} from '../server/system/manager/supervisor.mjs';
import {ManagerModeration} from '../server/system/manager/moderation.mjs';
import {SerialStore} from '../server/system/manager/storage.mjs';
import {identityHash} from '../server/system/vtc.mjs';
import {PROTOCOL,GAME_VERSION} from '../server/shared/protocol.mjs';

const HOUR=3600000,secret='a'.repeat(64),alice=identityHash(secret),stranger='b'.repeat(64);
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(check,what='condition'){for(let i=0;i<750;i++){const value=await check();if(value)return value;await pause(20);}throw Error('Timed out: '+what);}
// Last opened, first closed: a folder can only go once nothing uses it any more.
const cleanups=new WeakMap();
function after(t,work){let list=cleanups.get(t);if(!list){cleanups.set(t,list=[]);t.after(async()=>{for(const step of list.reverse())await step();});}list.push(work);}
async function folder(t){const directory=await mkdtemp(join(tmpdir(),'heavymp-operator-'));after(t,()=>rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return directory;}
function caller({port,token}){
 return async(method,path,body,headers={})=>{
  const response=await fetch(`http://127.0.0.1:${port}${path}`,{method,headers:{authorization:'Bearer '+token,...headers},body:body===undefined||typeof body==='string'?body:JSON.stringify(body)});
  return {status:response.status,headers:response.headers,body:await response.json()};
 };
}
async function enterGame(port,{name='Alice',identity=secret}={}){
 const ws=new WebSocket('ws://127.0.0.1:'+port+'/heavymp'),messages=[];
 ws.on('message',data=>{for(const line of data.toString().trim().split('\n'))messages.push(JSON.parse(line));});ws.on('error',()=>{});
 await new Promise((done,fail)=>{ws.once('open',done);ws.once('error',fail);});
 ws.send(JSON.stringify({type:'join',protocol:PROTOCOL,gameVersion:GAME_VERSION,room:'HeavyMP',name,identity,capabilities:{chat:1,missions:1}})+'\n');
 return {ws,messages,find:test=>until(()=>messages.find(test),'message for '+name)};
}
async function fixture(t,{relay:options={},rules}={}){
 const directory=await folder(t),relay=await createRelay({host:'127.0.0.1',port:0,log:()=>{},...options}),lines=[];
 const file=join(directory,'manager','moderation.json');
 const api=createOperatorApi(relay,{rules:rules===undefined?await gameKeepsRules({file,relay}):rules,log:line=>lines.push(line),server:{id:'eu1',name:'Test server',startedAt:1000,managed:false}});
 const control=await createConsoleControl(relay,{directory,api});
 after(t,async()=>{await control.close();await relay.close();});
 const descriptor=await readControl(directory);
 return {directory,relay,file,lines,descriptor,call:caller(descriptor),enter:async who=>{const player=await enterGame(relay.address.port,who);after(t,()=>player.ws.terminate());return player;}};
}

test('status describes the running server',async t=>{
 const f=await fixture(t,{relay:{maxPlayers:40}});
 const {status,body,headers}=await f.call('GET','/v1/status');
 assert.equal(status,200);assert.equal(headers.get('cache-control'),'no-store');assert.equal(headers.get('access-control-allow-origin'),null);
 assert.equal(body.ok,true);assert.deepEqual([body.server.id,body.server.name,body.server.game,body.server.gameVersion,body.server.startedAt,body.server.managed],['eu1','Test server','ets2',GAME_VERSION,1000,false]);
 assert.deepEqual([body.players,body.maxPlayers,body.staffOnly,body.map],[0,40,false,null]);assert.ok(Number.isFinite(body.load.tickMs));
});

test('players are listed with everything a panel shows, in pages',async t=>{
 const f=await fixture(t),a=await f.enter();await a.find(m=>m.type==='welcome');
 let {body}=await f.call('GET','/v1/players');
 assert.equal(body.count,1);assert.deepEqual([body.players[0].name,body.players[0].fingerprint,body.players[0].position,body.players[0].truck,body.players[0].trailers,body.players[0].mutedUntil],['Alice',alice,null,null,0,null]);
 assert.ok(Math.abs(Date.now()-body.players[0].connectedAt)<60000);
 const pose={y:1,heading:.25,pitch:0,roll:0},wheel={rotation:0,velocity:0,steering:0,suspension:0,lift:0};
 const trailer={x:1,z:2,...pose,connected:true,wheels:[wheel]},controls={engine:true,parkingBrake:false,wipers:false,rpm:900,gear:1,brake:0,throttle:0,steering:0};
 a.ws.send(JSON.stringify({type:'state',seq:1,state:{x:10,z:20,...pose,speed:0,paused:false,truck:{wheels:[wheel],lights:0,controls,identity:{brand:'scania',model:'s_2016',plate:'AB 12'}},trailers:[trailer,trailer]}})+'\n');
 const player=await until(async()=>(await f.call('GET','/v1/players')).body.players?.find(p=>p.inGame));
 assert.deepEqual(player.position,{x:10,y:1,z:20,heading:.25});assert.deepEqual(player.truck,{brand:'scania',model:'s_2016',plate:'AB 12'});assert.equal(player.trailers,2);
 const b=await f.enter({name:'Bob',identity:'c'.repeat(64)});await b.find(m=>m.type==='welcome');
 ({body}=await f.call('GET','/v1/players?offset=1&limit=1'));assert.deepEqual([body.count,body.offset,body.limit,body.players.map(p=>p.name)],[2,1,1,['Bob']]);
 for(const query of ['limit=0','limit=501','limit=1e2','limit=-1','limit='])assert.deepEqual([(await f.call('GET','/v1/players?'+query)).body.error],['invalid_limit'],query);
 assert.equal((await f.call('GET','/v1/players?offset=x')).body.error,'invalid_offset');
});

test('announce, warn and kick reach the player',async t=>{
 const f=await fixture(t),a=await f.enter(),{id}=await a.find(m=>m.type==='welcome');
 assert.deepEqual((await f.call('POST','/v1/announce',{message:'Convoy at eight'})).body,{ok:true,recipients:1});
 await a.find(m=>m.message?.text==='[Annonce] Convoy at eight');
 assert.equal((await f.call('POST','/v1/warn',{player:id,reason:'Slow down'})).status,200);await a.find(m=>m.message?.text==='Warning: Slow down');
 assert.equal((await f.call('POST','/v1/warn',{player:alice,reason:'Lights on'})).status,200);await a.find(m=>m.message?.text==='Warning: Lights on');
 assert.deepEqual((await f.call('POST','/v1/kick',{player:id,reason:'Ramming'})).body,{ok:true});assert.equal((await a.find(m=>m.code==='kicked')).reason,'Ramming');
 await until(()=>!f.relay.sessions.size);assert.deepEqual([(await f.call('POST','/v1/kick',{player:id,reason:'Again'})).status,(await f.call('POST','/v1/warn',{player:alice,reason:'Again'})).body.error],[404,'player_not_found']);
 for(const message of ['',' ','x'.repeat(241),'a\nb',5,null,undefined])assert.equal((await f.call('POST','/v1/announce',{message})).body.error,'invalid_message');
 for(const reason of ['',' ','x'.repeat(161),'a\u0007',5,null,undefined,['x']])assert.equal((await f.call('POST','/v1/kick',{player:id,reason})).body.error,'invalid_reason');
 for(const player of ['Alice','',5,null,undefined,[alice],{},'__proto__'])assert.equal((await f.call('POST','/v1/kick',{player,reason:'x'})).body.error,'invalid_player');
});

test('bans and mutes take effect at once, can be listed, replaced and lifted',async t=>{
 const f=await fixture(t),a=await f.enter();await a.find(m=>m.type==='welcome');const end=Date.now()+HOUR;
 const muted=(await f.call('POST','/v1/mutes',{fingerprint:alice,until:end,reason:'Spam'})).body;
 assert.equal(muted.applied,true);assert.deepEqual([muted.mute.fingerprint,muted.mute.until,muted.mute.reason,muted.mute.by],[alice,end,'Spam','operator-api']);assert.ok(Math.abs(Date.now()-muted.mute.createdAt)<60000);
 assert.equal((await f.call('GET','/v1/players')).body.players[0].mutedUntil,end);
 await f.call('POST','/v1/mutes',{fingerprint:alice,until:end+1,reason:'Longer'});assert.deepEqual((await f.call('GET','/v1/mutes')).body.mutes.map(m=>[m.until,m.reason]),[[end+1,'Longer']]);
 assert.deepEqual((await f.call('GET','/v1/bans')).body,{ok:true,bans:[]});
 await f.call('POST','/v1/bans',{fingerprint:alice,until:end,reason:'Ramming'});assert.equal((await a.find(m=>m.code==='banned')).reason,'Ramming');
 assert.equal((await (await f.enter()).find(m=>m.type==='error'||m.type==='welcome')).code,'banned');
 assert.deepEqual((await f.call('DELETE','/v1/bans/'+alice)).body,{ok:true,removed:true,applied:true});assert.deepEqual((await f.call('DELETE','/v1/bans/'+alice)).body,{ok:true,removed:false,applied:true});
 assert.equal((await f.call('GET','/v1/mutes')).body.mutes.length,1,'lifting a ban leaves the mute');
 await until(()=>!f.relay.sessions.size);await (await f.enter()).find(m=>m.type==='welcome');
 // Together, not one after another: none may get lost.
 const many=Array.from({length:12},()=>randomBytes(32).toString('hex'));
 assert.deepEqual([...new Set((await Promise.all(many.map(fingerprint=>f.call('POST','/v1/bans',{fingerprint,until:end,reason:'Batch'})))).map(r=>r.status))],[200]);
 assert.deepEqual((await f.call('GET','/v1/bans')).body.bans.map(b=>b.fingerprint).sort(),many.sort());
});

test('odd rules are refused and nothing is saved',async t=>{
 const f=await fixture(t),good={fingerprint:stranger,until:Date.now()+HOUR,reason:'x'};
 for(const fingerprint of ['B'.repeat(64),'b'.repeat(63),'',7,null,undefined,[stranger],'76561198000000001'])assert.equal((await f.call('POST','/v1/bans',{...good,fingerprint})).body.error,'invalid_fingerprint');
 for(const end of [0,-1,Date.now()-1,1.5,String(good.until),null,undefined,8.7e15,Date.now()+3651*86400000])assert.equal((await f.call('POST','/v1/mutes',{...good,until:end})).body.error,'invalid_until',String(end));
 assert.equal((await f.call('POST','/v1/bans',{...good,reason:''})).body.error,'invalid_reason');assert.equal((await f.call('DELETE','/v1/bans/nobody')).body.error,'invalid_fingerprint');
 await assert.rejects(readFile(f.file),{code:'ENOENT'});
});

test('only the token opens the API, and never for a web page',async t=>{
 const f=await fixture(t),url=`http://127.0.0.1:${f.descriptor.port}/v1/`;
 for(const authorization of [undefined,'',f.descriptor.token,'Bearer ','Bearer '+'0'.repeat(64),'Bearer '+f.descriptor.token+'0','Basic '+f.descriptor.token])for(const [method,path]of [['GET','status'],['GET','players'],['GET','deliveries'],['GET','bans'],['GET','mutes'],['POST','announce'],['POST','kick'],['DELETE','bans/'+alice],['GET','nothing']]){
  const response=await fetch(url+path,{method,headers:authorization===undefined?{}:{authorization}});assert.deepEqual([response.status,(await response.json()).error],[401,'unauthorized'],method+' '+path);
 }
 for(const origin of ['https://example.org','null',`http://127.0.0.1:${f.descriptor.port}`])assert.deepEqual((await f.call('GET','/v1/status',undefined,{origin})).body.error,'origin_refused');
 const preflight=await fetch(url+'status',{method:'OPTIONS',headers:{origin:'https://example.org','access-control-request-method':'GET'}});assert.equal(preflight.status,403);assert.equal(preflight.headers.get('access-control-allow-origin'),null);
 assert.equal((await f.call('GET','/v1/status')).status,200,'refused requests do not use up the allowance');
 assert.equal(JSON.stringify(f.lines).includes(f.descriptor.token),false);
});

test('unknown requests, wrong methods and bad bodies have their own errors',async t=>{
 const f=await fixture(t);
 for(const path of ['/v1/','/v1/nothing','/v1/status/','/v1/__proto__','/v1/bans/','/v1/bans/a/b','/v1//status'])assert.deepEqual([(await f.call('GET',path)).status,(await f.call('GET',path)).body.error],[404,'not_found'],path);
 const wrong=await f.call('GET','/v1/announce');assert.deepEqual([wrong.status,wrong.body.error,wrong.headers.get('allow')],[405,'method_not_allowed','POST']);
 assert.equal((await f.call('PUT','/v1/bans',{})).headers.get('allow'),'GET, POST');
 for(const body of ['','no','[]','null','"text"','{"message":'])assert.equal((await f.call('POST','/v1/announce',body)).body.error,'invalid_json',body);
 assert.equal((await f.call('POST','/v1/announce',{message:'x',padding:'x'.repeat(5000)})).status,413);
 // In pieces and without a length.
 const chunked=await new Promise((done,fail)=>{const request=http.request({host:'127.0.0.1',port:f.descriptor.port,path:'/v1/announce',method:'POST',headers:{authorization:'Bearer '+f.descriptor.token}},response=>{response.resume();done(response.statusCode);});request.on('error',fail);for(let i=0;i<20;i++)request.write('x'.repeat(1000));request.end();});assert.equal(chunked,413);
 // A caller that hangs up half way is nothing to report.
 await new Promise(done=>{const socket=net.connect(f.descriptor.port,'127.0.0.1',()=>{socket.write(`POST /v1/announce HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${f.descriptor.token}\r\nContent-Length: 50\r\n\r\n{"mess`);setTimeout(()=>{socket.destroy();done();},50);});});
 await pause(50);assert.deepEqual(f.lines,[]);assert.equal((await f.call('GET','/v1/status')).status,200);
});

test('too many requests are told to wait',async t=>{
 const f=await fixture(t),replies=await Promise.all(Array.from({length:120},()=>f.call('GET','/v1/status')));
 const slow=replies.find(r=>r.status===429);assert.equal(slow.body.error,'rate_limited');assert.equal(slow.headers.get('retry-after'),'1');assert.ok(replies.filter(r=>r.status===200).length>=40);
 await pause(300);assert.equal((await f.call('GET','/v1/status')).status,200);
});

test('the console paths stay as they were',async t=>{
 const f=await fixture(t);
 assert.deepEqual((await f.call('GET','/health')).body,{ok:true});assert.equal((await f.call('POST','/announce',{message:'Hello'})).body.ok,true);
 assert.deepEqual((await f.call('GET','/announce')).body,{ok:false,error:'Not found'});
 const control=await createConsoleControl(f.relay,{directory:await folder(t)});after(t,()=>control.close());
});

const spec={title:'Evening convoy',source:'euroacres.erfurt',destination:'sellplan.lodz',cargo:'cargo.pears',trailerDefinition:'trailer_def.schmitz.sko.single_3.reefer',unitsCount:33,distanceKm:646,visibility:'public'};
const driver=name=>({id:randomUUID(),name,identityHash:identityHash(randomBytes(32).toString('hex')),supportsMissions:true,socket:{writable:true,destroyed:false,write:()=>{}}});
function deliver(dispatcher,who,{title=spec.title,event='job.delivered',...job}={}){
 who.dispatchRate=undefined;const send=(action,data)=>dispatcher.request(who,action,{...data,requestId:randomUUID()});
 let m=send('create',{spec:{...spec,title}});m=send('prepared',{id:m.id,revision:m.revision,saveHash:'a'.repeat(64)});
 const telemetry={cargo:'pears',source:spec.source,destination:spec.destination,...job};
 m=send('telemetry',{id:m.id,revision:m.revision,job:telemetry});send('telemetry',{id:m.id,revision:m.revision,job:{...telemetry,event}});return m.id;
}

test('finished deliveries are read once each, also after a restart',async t=>{
 const directory=await folder(t),database=join(directory,'missions.sqlite'),bob=driver('Bob'),sessions=new Map([[bob.id,bob]]);
 let dispatcher=createDispatcher({database,sessions});after(t,()=>dispatcher.close());const f=await fixture(t);f.relay.deliveries=query=>dispatcher.deliveries(query);
 const read=async(after,limit=2)=>(await f.call('GET',`/v1/deliveries?limit=${limit}`+(after?'&after='+after:''))).body;
 assert.deepEqual(await read(),{ok:true,deliveries:[],next:null,more:false});
 const mission=deliver(dispatcher,bob,{title:'One',drivenKm:650.5,cargoDamage:.02,revenue:12000,xp:300,vehicle:{brand:'scania',model:'s_2016',plate:'AB 12'}});
 deliver(dispatcher,bob,{title:'Two',event:'job.cancelled'});deliver(dispatcher,bob,{title:'Three'});
 const first=await read();assert.equal(first.more,true);const [one,two]=first.deliveries;
 assert.deepEqual({...one,id:null,at:null},{id:null,kind:'mission',state:'delivered',at:null,driver:{fingerprint:bob.identityHash,name:'Bob'},mission:{id:mission,title:'One'},cargo:'pears',source:spec.source,destination:spec.destination,distanceKm:646,drivenKm:650.5,massKg:null,cargoDamage:.02,revenue:12000,xp:300,truck:{brand:'scania',model:'s_2016',plate:'AB 12'},verified:false});
 assert.equal(two.state,'cancelled');
 const second=await read(first.next);assert.deepEqual(second.deliveries.map(d=>d.mission.title),['Three']);
 assert.deepEqual(await read(second.next),{ok:true,deliveries:[],next:second.next,more:false});
 dispatcher.close();dispatcher=createDispatcher({database,sessions});deliver(dispatcher,bob,{title:'Four'});
 const third=await read(second.next);assert.deepEqual(third.deliveries.map(d=>d.mission.title),['Four']);
 for(const after of ['0','x','1-','1-zzzzzzzz','-1-aaaaaaaa',"1'--",'1'.repeat(40)])assert.equal((await read(encodeURIComponent(after))).error,'invalid_cursor',after);
 assert.equal((await read(null,201)).error,'invalid_limit');
 // Old events that were cleaned up do not matter to a reader who is past them, or in the middle of them.
 const db=new DatabaseSync(database);db.exec('DELETE FROM dispatch_outbox WHERE rowid<=(SELECT MAX(rowid)-4 FROM dispatch_outbox)');db.close();
 assert.deepEqual((await read(second.next)).deliveries.map(d=>d.mission.title),['Four']);
 // Another database: the same place in it means something else.
 dispatcher.close();dispatcher=createDispatcher({database:join(directory,'other.sqlite'),sessions});assert.deepEqual([(await f.call('GET','/v1/deliveries?after='+third.next)).status,(await read(third.next)).error],[410,'cursor_lost']);
 for(let i=0;i<5;i++)deliver(dispatcher,bob);assert.equal((await read(third.next)).error,'cursor_lost');
});

test('a delivery made by a connected player arrives',async t=>{
 const f=await fixture(t),a=await f.enter();await a.find(m=>m.type==='welcome');
 const ask=async(action,data)=>{const id=randomUUID();a.ws.send(JSON.stringify({type:'dispatch_request',id,action,data:{...data,requestId:randomUUID()}})+'\n');const reply=await a.find(m=>m.type==='dispatch_reply'&&m.id===id);assert.equal(reply.ok,true,reply.error);return reply.result;};
 let m=await ask('create',{spec});m=await ask('prepared',{id:m.id,revision:m.revision,saveHash:'a'.repeat(64)});
 await ask('telemetry',{id:m.id,revision:m.revision,job:{cargo:'pears',source:spec.source,destination:spec.destination,event:'job.delivered',revenue:500}});
 const {body}=await f.call('GET','/v1/deliveries');assert.deepEqual(body.deliveries.map(d=>[d.state,d.driver.name,d.driver.fingerprint,d.mission.id,d.revenue]),[['delivered','Alice',alice,m.id,500]]);
 assert.deepEqual((await f.call('GET','/v1/deliveries?after='+body.next)).body.deliveries,[]);
});

test('a long history without deliveries is crossed in several short reads',()=>{
 const bob=driver('Bob'),dispatcher=createDispatcher({sessions:new Map([[bob.id,bob]])});
 try{
  for(let i=0;i<400;i++){bob.dispatchRate=undefined;const m=dispatcher.request(bob,'create',{spec,requestId:randomUUID()});let p=m;for(let n=0;n<2;n++)p=dispatcher.request(bob,'prepared',{id:m.id,revision:p.revision,saveHash:'a'.repeat(64),requestId:randomUUID()});dispatcher.request(bob,'cancel',{id:m.id,revision:p.revision,requestId:randomUUID()});}
  deliver(dispatcher,bob,{title:'At last'});
  const first=dispatcher.deliveries();assert.deepEqual([first.deliveries.length,first.more],[0,true]);const second=dispatcher.deliveries({after:first.next});assert.deepEqual([second.deliveries.map(d=>d.mission.title),second.more],[['At last'],false]);
 }finally{dispatcher.close();}
});

test('without an owner, or when it fails, rules answer 503 and the rest keeps working',async t=>{
 const f=await fixture(t,{rules:null});assert.deepEqual([(await f.call('GET','/v1/bans')).status,(await f.call('POST','/v1/bans',{fingerprint:alice,until:Date.now()+HOUR,reason:'x'})).body.error],[503,'rules_unavailable']);assert.equal((await f.call('GET','/v1/status')).status,200);
 const failing=message=>({list:async()=>{throw Error(message);},change:async()=>{throw Error(message);}});
 for(const [message,status,error]of [['operation_busy',409,'busy'],['moderation_limit',409,'rules_full'],['ENOSPC: no space left',503,'rules_unavailable']]){
  const g=await fixture(t,{rules:failing(message)}),reply=await g.call('POST','/v1/bans',{fingerprint:alice,until:Date.now()+HOUR,reason:'x'});assert.deepEqual([reply.status,reply.body.error],[status,error]);assert.equal(JSON.stringify(reply.body).includes('ENOSPC'),false);
 }
});

test('an owner that stopped answering is noticed',async()=>{
 const listeners=[],sent=[],channel={connected:true,on:(_,f)=>listeners.push(f),send:(message,done)=>{sent.push(message);done(null);}},rules=managerKeepsRules({channel,timeoutMs:50});
 await assert.rejects(rules.list(),/rules_unavailable/);const reply=rules.change({kind:'ban'});for(const f of listeners)f({type:'manager-rules-reply',id:sent[1].id,result:{changed:true}});assert.deepEqual(await reply,{changed:true});
 channel.connected=false;await assert.rejects(rules.list(),/rules_unavailable/);
});

test('a Manager that cannot keep rules says so to its game',async()=>{
 const sent=[],child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),connected:true,send:message=>sent.push(message)});
 const supervisor=new GameSupervisor({env:{},logs:{record(){}},forkImpl:()=>child});supervisor.start();
 child.emit('message',{type:'manager-rules',id:'one',change:null});assert.deepEqual(sent,[{type:'manager-rules-reply',id:'one',error:'rules_unavailable'}]);
 supervisor.on('rules',(change,reply)=>reply({result:change}));child.emit('message',{type:'manager-rules',id:'two',change:{kind:'ban'}});assert.deepEqual(sent[1],{type:'manager-rules-reply',id:'two',result:{kind:'ban'}});
 child.connected=false;child.emit('message',{type:'manager-rules',id:'three',change:null});assert.equal(sent.length,2);
});

test('a change keeps what somebody else saved, and never replaces a file it cannot read',async t=>{
 const file=join(await folder(t),'moderation.json'),make=async()=>{const store=new ManagerModeration({file,lock:new SerialStore(),logs:{audit:async()=>{}},supervisor:{state:'stopped'}});await store.open();return store;};
 const a=await make(),b=await make(),end=Date.now()+HOUR;
 await a.change({identity:alice,kind:'ban',until:end,reason:'a'});await b.change({identity:stranger,kind:'ban',until:end,reason:'b'});
 assert.deepEqual((await make()).get().rules.map(r=>r.reason),['a','b']);
 await assert.rejects(a.apply({revision:a.get().revision,identity:alice,action:'unban'},'owner'),/revision_conflict/);assert.equal((await a.apply({revision:a.get().revision,identity:alice,action:'unban'},'owner')).rules.length,1);
 await writeFile(file,'{"schema":1,"rules":');await assert.rejects(a.change({identity:alice,kind:'ban',until:end,reason:'a'}));assert.equal(await readFile(file,'utf8'),'{"schema":1,"rules":');
});

test('the token and the port can come from the environment, and a bad one says so without repeating it',async t=>{
 const token=randomBytes(32).toString('hex');
 assert.deepEqual(operatorSettings({}),{token:undefined,port:0});assert.deepEqual(operatorSettings({OPERATOR_API_TOKEN:' '+token+' ',OPERATOR_API_PORT:'30100'}),{token,port:30100});
 for(const bad of ['short-secret','A'.repeat(64),token+'0'])assert.throws(()=>operatorSettings({OPERATOR_API_TOKEN:bad}),error=>/OPERATOR_API_TOKEN must/.test(error.message)&&!error.message.includes(bad));
 for(const bad of ['x','-1','65536','1.5'])assert.throws(()=>operatorSettings({OPERATOR_API_PORT:bad}),/OPERATOR_API_PORT must/);
 const relay=await createRelay({host:'127.0.0.1',port:0,plaintext:true,log:()=>{}}),directory=await folder(t),control=await createConsoleControl(relay,{directory,token,api:createOperatorApi(relay)});after(t,async()=>{await control.close();await relay.close();});
 assert.equal((await caller({port:control.address.port,token})('GET','/v1/status')).status,200);assert.equal((await readControl(directory)).token,token);
});

// The real processes: a rule given through the API holds after a restart, whoever
// runs the game, and one kind of server finds what the other one saved.
async function freePort(){const probe=net.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const {port}=probe.address();await new Promise(r=>probe.close(r));return port;}
async function environment(t,extra={}){
 const directory=await folder(t),port=await freePort();await mkdir(join(directory,'scripts'));
 return {directory,port,env:{...process.env,SERVER_ID:'eu1',SERVER_NAME:'Test server',DATA_DIR:directory,LOG_DIR:join(directory,'logs'),ADDONS_DIR:join(directory,'addons'),INSTANCE_SCRIPTS_DIR:join(directory,'scripts'),MAP_MANIFEST:'none',ROOM:'HeavyMP',HOST:'127.0.0.1',PORT:String(port),PUBLIC_HOST:'eu1.example.org',PUBLIC_PORT:'443',MAX_PLAYERS:'32',PHONE_HUB_URL:'',TRAFFIC_ENABLED:'false',NO_COLLISION_ZONES_ENABLED:'false',LOG_COLORS:'false',MANAGER_ADMIN_STEAM_IDS:'76561198000000001',MANAGER_PUBLIC_URL:'http://127.0.0.1:'+port,...extra}};
}
async function startAlone(t,f){
 const child=fork(resolve('server/system/main.mjs'),[],{env:{...f.env,MANAGER_ENABLED:'false'},stdio:['pipe','pipe','pipe','ipc'],windowsHide:true}),output=[];
 for(const stream of [child.stdout,child.stderr])stream.on('data',data=>output.push(String(data)));
 const ended=new Promise(r=>child.once('exit',r)),stop=async()=>{child.kill();await ended;};after(t,stop);
 await until(()=>{if(child.exitCode!==null)throw Error(output.join(''));return output.join('').includes('READY');},'the game to start');
 return {stop,output,call:caller(await readControl(f.directory))};
}
async function startManaged(t,f){
 const manager=await startServerManager(f.env),stop=()=>manager.close();after(t,stop);
 const power=async()=>{await manager.supervisor.power(manager.supervisor.child?'restart':'start');await until(()=>manager.supervisor.state==='running','the managed game to start');return caller(await readControl(f.directory));};
 return {manager,stop,power,call:await power()};
}
const banned=async f=>{const player=await enterGame(f.port),answer=await player.find(m=>m.type==='error'||m.type==='welcome');player.ws.terminate();return answer.code==='banned';};
const listed=async call=>({bans:(await call('GET','/v1/bans')).body.bans.map(b=>[b.fingerprint,b.reason]),mutes:(await call('GET','/v1/mutes')).body.mutes.map(m=>[m.fingerprint,m.reason])});

test('without the Manager, bans and mutes survive a restart and the Manager finds them',{timeout:90000},async t=>{
 const token=randomBytes(32).toString('hex'),f=await environment(t,{OPERATOR_API_TOKEN:token}),end=Date.now()+HOUR,expected={bans:[[alice,'Ramming']],mutes:[[stranger,'Spam']]};
 let game=await startAlone(t,f);const status=(await game.call('GET','/v1/status')).body.server;assert.deepEqual([status.id,status.name,status.managed],['eu1','Test server',false]);
 await game.call('POST','/v1/bans',{fingerprint:alice,until:end,reason:'Ramming'});await game.call('POST','/v1/mutes',{fingerprint:stranger,until:end,reason:'Spam'});assert.equal(await banned(f),true);
 assert.equal((await caller({port:(await readControl(f.directory)).port,token})('GET','/v1/status')).status,200);await game.stop();
 game=await startAlone(t,f);assert.deepEqual(await listed(game.call),expected);assert.equal(await banned(f),true);assert.equal(game.output.join('').includes(token),false);await game.stop();
 const managed=await startManaged(t,f);assert.deepEqual(await listed(managed.call),expected);assert.equal(await banned(f),true);
});

test('with the Manager, its rules and those of the API are the same list, before and after a restart',{timeout:90000},async t=>{
 const f=await environment(t),end=Date.now()+HOUR,m=await startManaged(t,f);let {call}=m;
 assert.equal((await call('GET','/v1/status')).body.server.managed,true);
 assert.equal((await call('POST','/v1/bans',{fingerprint:alice,until:end,reason:'Ramming'})).body.applied,true);assert.equal(await banned(f),true);
 // A sanction given on the Manager's own page joins the same list.
 const owner='76561198000000001',session=randomBytes(32).toString('hex'),csrf=randomBytes(32).toString('hex'),origin='http://127.0.0.1:'+f.port;
 m.manager.auth.sessions.set(createHash('sha256').update(session).digest('hex'),{profile:{steamId:owner},csrf,expires:end,lastAt:Date.now()});
 const page=async body=>(await fetch(origin+'/manager/api/moderation',{method:body?'POST':'GET',headers:{cookie:'hvmp_manager='+session,origin,'content-type':'application/json','x-hvmp-csrf':csrf},body:body&&JSON.stringify(body)})).json();
 const shown=await page();assert.deepEqual(shown.rules.map(r=>[r.identity,r.reason]),[[alice,'Ramming']]);assert.equal((await page({revision:shown.revision,identity:stranger,action:'mute',reason:'Spam',minutes:30})).applied,true);
 assert.deepEqual((await call('GET','/v1/mutes')).body.mutes.map(r=>[r.fingerprint,r.reason,r.by]),[[stranger,'Spam',owner]]);
 const saved=JSON.parse(await readFile(join(f.directory,'manager','moderation.json'),'utf8')).rules;assert.deepEqual(saved.map(r=>[r.identity,r.kind,r.actor]),[[alice,'ban','operator-api'],[stranger,'mute',owner]]);
 const audit=await readFile(join(f.env.LOG_DIR,'audit.jsonl'),'utf8');assert.match(audit,/"actor":"operator-api","action":"moderation\.ban"/);
 call=await m.power();assert.deepEqual(await listed(call),{bans:[[alice,'Ramming']],mutes:[[stranger,'Spam']]});assert.equal(await banned(f),true);
 assert.equal((await call('DELETE','/v1/bans/'+alice)).body.removed,true);assert.equal(await banned(f),false);await m.stop();
 const game=await startAlone(t,f);assert.deepEqual(await listed(game.call),{bans:[],mutes:[[stranger,'Spam']]});assert.equal(await banned(f),false);
});

test('a rules file that cannot be read does not stop a server without the Manager, and is left alone',{timeout:60000},async t=>{
 const f=await environment(t),file=join(f.directory,'manager','moderation.json');await mkdir(join(f.directory,'manager'));await writeFile(file,'broken');
 const game=await startAlone(t,f);assert.match(game.output.join(''),/bans and mutes are not in force/);
 assert.equal((await game.call('POST','/v1/bans',{fingerprint:alice,until:Date.now()+HOUR,reason:'x'})).body.error,'rules_unavailable');assert.equal(await readFile(file,'utf8'),'broken');
});

test.after(()=>{if(!process.stdin.listenerCount('data'))process.stdin.pause();});
