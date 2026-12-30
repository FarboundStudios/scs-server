import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import {EventEmitter} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {createRelay} from '../server/system/server.mjs';
import {createDispatcher} from '../server/system/dispatch.mjs';
import {createJobReports as createStore,jobReportsSetting} from '../server/system/job-reports.mjs';
import {createClient} from '../client/client.mjs';
import {createJobReports as createSender} from '../client/job-reports.mjs';
import {ManagerOperations} from '../server/system/manager/operations.mjs';
import {canUseManagerRoute,managerAccess} from '../server/system/manager/members.mjs';
import {SETTINGS} from '../server/system/manager/settings.mjs';
import {PROTOCOL} from '../server/shared/protocol.mjs';

const spec={title:'Evening convoy',source:'euroacres.erfurt',destination:'sellplan.lodz',cargo:'cargo.pears',trailerDefinition:'trailer_def.schmitz.sko.single_3.reefer',unitsCount:33,distanceKm:646,visibility:'public'};
const finished=(eventId,patch={})=>({supported:true,active:false,cargo:'pears',source:spec.source,destination:spec.destination,event:'job.delivered',eventId,distanceKm:646,drivenKm:655.5,cargoDamage:.02,income:21000,revenue:20500,massKg:18000,...patch});
const settle=async(check,ms=5000)=>{const end=Date.now()+ms;while(!await check()){if(Date.now()>end)throw Error('Timed out');await new Promise(r=>setTimeout(r,10));}};
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function temporary(t){const dir=await mkdtemp(join(tmpdir(),'job-reports-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir;}
function player(name,steamId){const sent=[];return {id:randomUUID(),name,steamId,supportsMissions:true,sent,socket:{writable:true,destroyed:false,write:line=>{sent.push(JSON.parse(line));}}};}
const report=(store,s,job,ageSeconds=0)=>{assert.equal(store.handle(s,{type:'job_report',ageSeconds,job}),true);return s.sent.at(-1);};

test('delivered and cancelled jobs are stored once per player and event, with a cursor to read them',()=>{
 let now=1_800_000_000_000;const store=createStore({enabled:true,now:()=>now}),a=player('Alice','76561198000000001'),b=player('Bob','76561198000000002');
 try{
  assert.deepEqual(report(store,a,finished('event-1',{vehicle:{brand:'scania',model:'s_2016',plate:'AB 123'}}),90),{type:'job_report_reply',id:'event-1',ok:true});
  assert.equal(report(store,a,finished('event-1',{drivenKm:9999})).ok,true);
  assert.equal(report(store,a,{cargo:'milk',source:spec.source,destination:spec.destination,event:'job.cancelled',eventId:'event-2'}).ok,true);
  assert.equal(report(store,b,finished('event-1')).ok,true);
  const all=store.list({after:0});assert.equal(all.verifiedByServer,false);assert.deepEqual(all.jobs.map(j=>[j.name,j.result]),[['Alice','delivered'],['Alice','cancelled'],['Bob','delivered']]);
  assert.deepEqual(all.jobs[0],{id:1,player:'steam:76561198000000001',name:'Alice',result:'delivered',missionId:null,cargo:'pears',source:spec.source,destination:spec.destination,distanceKm:646,drivenKm:655.5,cargoDamage:.02,income:21000,revenue:20500,massKg:18000,truck:{brand:'scania',model:'s_2016'},endedAt:now-90000,receivedAt:now});
  assert.equal(all.jobs[1].drivenKm,null);assert.equal(all.jobs[1].truck,null);
  const first=store.list({after:0,limit:2});assert.equal(first.more,true);assert.equal(first.next,2);
  const rest=store.list({after:first.next,limit:2});assert.deepEqual(rest.jobs.map(j=>j.name),['Bob']);assert.equal(rest.more,false);
  assert.deepEqual(store.list({after:rest.next}),{enabled:true,source:'client-sdk',verifiedByServer:false,jobs:[],next:3,more:false});
  assert.deepEqual(store.list({limit:1}).jobs.map(j=>j.name),['Bob']);
 }finally{store.close();}
});

test('odd values, unfinished jobs and players without an identity are refused for good and nothing is stored',()=>{
 let now=1_800_000_000_000;const store=createStore({enabled:true,now:()=>now}),a=player('Alice','76561198000000001');
 try{
  const bad=[null,'job',finished('x',{event:''}),finished('x',{event:'reward.me'}),finished(''),finished('bad id'),finished('x'.repeat(81)),finished('x',{cargo:'../../etc'}),finished('x',{drivenKm:-1}),finished('x',{drivenKm:'655'}),finished('x',{income:1e300}),finished('x',{cargoDamage:2}),finished('x',{vehicle:{brand:'a\nb'}})];
  for(const job of bad){now+=2000;const reply=report(store,a,job);assert.equal(reply.ok,false,JSON.stringify(job));assert.equal(reply.retryAfterMs,undefined);}
  for(const age of [null,-1,NaN,'5',31*86400]){now+=2000;assert.equal(report(store,a,finished('x'),age).ok,false);}
  now+=2000;assert.equal(report(store,player('Ghost',null),finished('x')).ok,false);
  assert.equal(store.list().jobs.length,0);
  now+=2000;assert.equal(report(store,a,finished('x',{secret:'discard'})).ok,true);assert(!JSON.stringify(store.list()).includes('discard'));
 }finally{store.close();}
});

test('reports are limited by rate and by day, and a full store drops the oldest jobs',()=>{
 let now=1_800_000_000_000;const store=createStore({enabled:true,now:()=>now,dailyLimit:6}),small=createStore({enabled:true,now:()=>now,limit:4}),a=player('Alice','76561198000000001'),b=player('Bob','76561198000000002');
 try{
  for(let i=0;i<5;i++)assert.equal(report(store,a,finished('a-'+i)).ok,true);
  assert.deepEqual(report(store,a,finished('a-5')),{type:'job_report_reply',id:'a-5',ok:false,retryAfterMs:2000});
  now+=2000;assert.equal(report(store,a,finished('a-5')).ok,true);
  now+=2000;assert.equal(report(store,a,finished('a-6')).retryAfterMs,3600000);
  now+=2000;assert.equal(report(store,a,finished('a-5')).ok,true);
  assert.equal(report(store,b,finished('b-0')).ok,true);
  now+=86400000;assert.equal(report(store,a,finished('a-6')).ok,true);
  assert.equal(store.list().jobs.length,8);
  for(let i=0;i<7;i++){now+=2000;assert.equal(report(small,a,finished('a-'+i)).ok,true);}
  assert.deepEqual(small.list({after:0}).jobs.map(j=>j.id),[4,5,6,7]);
 }finally{store.close();small.close();}
});

test('the job of a mission is one record marked with the mission, whichever message arrives first',()=>{
 const a=player('Alice','76561198000000001'),sessions=new Map([[a.id,a]]);let dispatcher;
 const store=createStore({enabled:true,missionFor:(s,job)=>dispatcher.missionFor(s,job)});dispatcher=createDispatcher({sessions,onFinish:store.fromMission});
 const drive=stop=>{let m=dispatcher.request(a,'create',{spec,requestId:randomUUID()});if(stop==='accepted')return m;
  m=dispatcher.request(a,'prepared',{id:m.id,revision:m.revision,method:'live',proofHash:'a'.repeat(64),requestId:randomUUID()});
  return dispatcher.request(a,'telemetry',{id:m.id,revision:m.revision,job:{...finished(''),event:'',active:true},requestId:randomUUID()});};
 const finish=(m,eventId)=>dispatcher.request(a,'telemetry',{id:m.id,revision:m.revision,job:finished(eventId),requestId:randomUUID()});
 try{
  const first=drive();finish(first,'one');assert.equal(report(store,a,finished('one')).ok,true);
  const second=drive();assert.equal(report(store,a,finished('two')).ok,true);assert.equal(store.list().jobs[1].missionId,second.id);finish(second,'two');
  // Offline from the start: the report overtakes the "prepared" message.
  let third=drive('accepted');assert.equal(report(store,a,finished('three')).ok,true);assert.equal(store.list().jobs[2].missionId,null);
  third=dispatcher.request(a,'prepared',{id:third.id,revision:third.revision,method:'live',proofHash:'a'.repeat(64),requestId:randomUUID()});finish(third,'three');
  assert.equal(report(store,a,finished('four')).ok,true);
  const other=drive();assert.equal(report(store,a,finished('five',{cargo:'milk'})).ok,true);assert(other.id);
  assert.deepEqual(store.list().jobs.map(j=>j.missionId),[first.id,second.id,third.id,null,null]);
 }finally{dispatcher.close();store.close();}
});

test('stored jobs survive a restart and turning the setting off keeps nothing new',async t=>{
 const database=join(await temporary(t),'missions.sqlite'),a=player('Alice','76561198000000001');
 let store=createStore({enabled:true,database});report(store,a,finished('one'));store.close();
 store=createStore({enabled:false,database});assert.equal(store.handle(a,{type:'job_report',job:finished('two')}),true);store.fromMission(a,finished('two'),randomUUID());
 assert.deepEqual(store.list(),{enabled:false,jobs:[],next:0,more:false});store.close();
 store=createStore({enabled:true,database});assert.deepEqual(store.list().jobs.map(j=>j.cargo),['pears']);assert.equal(store.handle(a,{type:'chat'}),false);store.close();
 assert.equal(jobReportsSetting(undefined),false);assert.equal(jobReportsSetting(' TRUE '),true);assert.throws(()=>jobReportsSetting('yes'),/JOB_REPORTS/);
 assert.equal(SETTINGS.find(s=>s.key==='JOB_REPORTS').default,'false');
});

test('the client keeps a job until the server confirms it, across a disconnection and a restart',async t=>{
 const directory=await temporary(t),sent=[];let connected=true,now=1_000_000;
 const options={directory,scope:'server:443:alice',now:()=>now,isConnected:()=>connected,send:m=>{sent.push(m);return true;}};
 const saved=async()=>{const file=(await readdir(directory)).find(n=>n.endsWith('.json'));return file?JSON.parse(await readFile(join(directory,file),'utf8')).pending.length:0;};
 let sender=createSender(options);
 await sender.observe(finished('before'));assert.equal(sent.length,0);assert.equal(await saved(),0);
 sender.capabilities({jobReports:1});await sender.observe(finished('before'));assert.equal(sent.length,0);
 await sender.observe({...finished(''),event:'',active:true});assert.equal(sent.length,0);
 await Promise.all([sender.observe(finished('one')),sender.observe(finished('one'))]);assert.equal(sent.length,1);assert.equal(await saved(),1);
 connected=false;await sender.observe(finished('two',{event:'job.cancelled'}));await sender.close();assert.equal(sent.length,1);
 now+=60000;connected=true;sender=createSender(options);sender.capabilities({jobReports:1});
 await settle(()=>sent.length===2);assert.equal(sent[1].job.eventId,'one');assert.equal(sent[1].ageSeconds,60);
 assert.equal(sender.receive({type:'job_report_reply',id:'other',ok:true}),true);assert.equal(await saved(),2);
 sender.receive({type:'job_report_reply',id:'one',ok:true});assert.equal(sent[2].job.eventId,'two');
 sender.receive({type:'job_report_reply',id:'two',ok:false,retryAfterMs:1000});assert.equal(sent.length,3);await settle(()=>sent.length===4);
 sender.receive({type:'job_report_reply',id:'two',ok:false});await sender.observe(finished('one'));await sender.close();
 assert.equal(await saved(),0);assert.equal(sent.length,4);assert.equal(sender.receive({type:'chat_message'}),false);
});

test('a server without the capability receives nothing and a damaged file does not stop the client',async t=>{
 const directory=await temporary(t),sent=[],lines=[];const options={directory,scope:'s',isConnected:()=>true,send:m=>{sent.push(m);return true;},log:l=>lines.push(l)};
 let sender=createSender(options);sender.capabilities({missions:1});await sender.observe(finished('one'));await sender.close();
 assert.equal(sent.length,0);assert.deepEqual(await readdir(directory),[]);
 sender=createSender(options);sender.capabilities({jobReports:1});await sender.observe(finished('two'));await sender.close();
 const [file]=await readdir(directory);await writeFile(join(directory,file),'{broken');
 sender=createSender(options);sender.capabilities({jobReports:1});await sender.observe(finished('three'));await sender.close();
 assert.equal(sent.at(-1).job.eventId,'three');assert.equal(lines.length,1);
});

test('a real client reports an ordinary job once to a real server, and to none that has it off',async t=>{
 const directory=await temporary(t),socket=dgram.createSocket('udp4');t.after(()=>new Promise(r=>socket.close(r)));
 const play=async(relay,jobs)=>{
  const client=await createClient({host:'127.0.0.1',port:relay.address.port,plaintext:true,telemetryPort:0,monitorPort:false,vehiclePort:false,identityDirectory:directory,name:'Driver'});
  try{await settle(()=>client.status.connected);
   for(const job of jobs)socket.send(JSON.stringify({protocol:PROTOCOL,gameId:'eut2',type:'dispatch_job',job}),client.telemetryAddress.port,'127.0.0.1');
   await pause(400);assert.equal(client.status.connected,true);
  }finally{await client.close();}
 };
 const jobs=[{...finished(''),event:'',active:true},finished('event-1'),finished('event-1'),finished('event-2',{event:'job.cancelled'})];
 const plain={host:'127.0.0.1',port:0,plaintext:true,log:()=>{}},off=await createRelay(plain);
 try{await play(off,jobs);assert.equal(off.jobs.list().enabled,false);}finally{await off.close();}
 const on=await createRelay({...plain,jobReports:true});
 try{await play(on,jobs);const {jobs:stored}=on.jobs.list({after:0});assert.deepEqual(stored.map(j=>[j.name,j.result,j.drivenKm]),[['Driver','delivered',655.5],['Driver','cancelled',655.5]]);assert.match(stored[0].player,/^dev:[a-f0-9]{64}$/);}finally{await on.close();}
});

test('the Manager reads the list from the running game and only owners and administrators may see it',async()=>{
 const calls=[],supervisor=Object.assign(new EventEmitter(),{state:'stopped',command:async(command,args)=>{calls.push([command,args]);return {enabled:true,jobs:[{id:1}]};}});
 const operations=new ManagerOperations({directory:'unused',env:{},supervisor});
 assert.deepEqual(await operations.jobs(),{running:false,enabled:false,jobs:[]});supervisor.state='running';
 assert.deepEqual(await operations.jobs(),{running:true,enabled:true,jobs:[{id:1}]});assert.deepEqual(calls,[['jobs',{limit:200}]]);
 for(const [role,allowed]of [['owner',true],['administrator',true],['operator',false],['moderator',false],['viewer',false]])assert.equal(canUseManagerRoute(managerAccess(role),'GET','jobs'),allowed);
});
