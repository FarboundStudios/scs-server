import {DatabaseSync} from 'node:sqlite';
import {send} from '../shared/protocol.mjs';
import {dispatchJob} from '../shared/dispatch.mjs';
import {playerKey} from './dispatch.mjs';

export const MAX_JOB_REPORTS=50000;
export const MAX_DAILY_JOB_REPORTS=200;
const DAY=86400000,MAX_AGE_SECONDS=30*86400;

export function jobReportsSetting(value=false){
 if(typeof value==='boolean')return value;
 const v=String(value).trim().toLowerCase();
 if(v==='true'||v==='1')return true;
 if(v==='false'||v==='0')return false;
 throw Error('JOB_REPORTS must be true or false (1 or 0).');
}

// Every job a player finishes, one row per player and SDK event. The figures come
// from the player's own PC: they are checked and bounded, never proof of a delivery.
export function createJobReports({enabled=false,database=':memory:',missionFor=()=>null,log=()=>{},now=Date.now,limit=MAX_JOB_REPORTS,dailyLimit=MAX_DAILY_JOB_REPORTS}={}){
 if(!enabled)return {fromMission(){},handle:(s,msg)=>msg.type==='job_report',list:()=>({enabled:false,jobs:[],next:0,more:false}),close(){}};
 const db=new DatabaseSync(database);db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS job_reports(id INTEGER PRIMARY KEY AUTOINCREMENT,player TEXT NOT NULL,event TEXT NOT NULL,name TEXT NOT NULL,result TEXT NOT NULL,mission TEXT,
  cargo TEXT NOT NULL,source TEXT NOT NULL,destination TEXT NOT NULL,distance_km REAL,driven_km REAL,damage REAL,income REAL,revenue REAL,mass_kg REAL,truck_brand TEXT,truck_model TEXT,
  ended INTEGER NOT NULL,received INTEGER NOT NULL,UNIQUE(player,event));
 CREATE INDEX IF NOT EXISTS job_report_player ON job_reports(player,received);`);
 const q=s=>db.prepare(s);
 // Returns false when this player has to wait; storing the same job again changes nothing.
 function store(who,name,job,mission,ended){
  const at=now(),known=q('SELECT id,mission FROM job_reports WHERE player=? AND event=?').get(who,job.eventId);
  if(known){if(mission&&!known.mission)q('UPDATE job_reports SET mission=? WHERE id=?').run(mission,known.id);return true;}
  if(q('SELECT COUNT(*) n FROM job_reports WHERE player=? AND received>?').get(who,at-DAY).n>=dailyLimit)return false;
  const {lastInsertRowid:id}=q('INSERT INTO job_reports(player,event,name,result,mission,cargo,source,destination,distance_km,driven_km,damage,income,revenue,mass_kg,truck_brand,truck_model,ended,received) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
   .run(who,job.eventId,name,job.event==='job.delivered'?'delivered':'cancelled',mission,job.cargo,job.source,job.destination,job.distanceKm??null,job.drivenKm??null,job.cargoDamage??null,job.income??null,job.revenue??null,job.massKg??null,job.vehicle?.brand||null,job.vehicle?.model||null,ended,at);
  if(id>limit)q('DELETE FROM job_reports WHERE id<=?').run(Number(id)-limit);
  return true;
 }
 function report(s,msg){
  const at=now();s.jobRate??={at,tokens:5};s.jobRate.tokens=Math.min(5,s.jobRate.tokens+Math.max(0,at-s.jobRate.at)/2000);s.jobRate.at=at;
  if(s.jobRate.tokens<1)return {ok:false,retryAfterMs:2000};
  s.jobRate.tokens--;
  let job;const who=playerKey(s),age=msg.ageSeconds;
  try{job=dispatchJob(msg.job);}catch{return {ok:false};}
  if(!who||!job.event||!job.eventId||!Number.isFinite(age)||age<0||age>MAX_AGE_SECONDS)return {ok:false};
  try{return store(who,s.name,job,missionFor(s,job),Math.round(at-age*1000))?{ok:true}:{ok:false,retryAfterMs:3600000};}
  catch(error){log('Job reports: Could not save a finished job: '+error.message);return {ok:false,retryAfterMs:60000};}
 }
 return {
  // Missions already deliver their job, also from clients which cannot send reports.
  fromMission(s,job,mission){if(!job.eventId)return;try{store(playerKey(s),s.name,job,mission,now());}catch(error){log('Job reports: Could not save a finished mission: '+error.message);}},
  handle(s,msg){
   if(msg.type!=='job_report')return false;
   const id=msg.job?.eventId;send(s.socket,{type:'job_report_reply',id:typeof id==='string'?id.slice(0,80):null,...report(s,msg)});return true;
  },
  // Oldest first. Pass the previous "next" as "after" to continue; without it, the latest jobs.
  list({after,limit:size=100}={}){
   const count=Number.isInteger(size)?Math.max(1,Math.min(500,size)):100,from=Number.isSafeInteger(after)&&after>=0?after:null;
   const rows=from===null?q('SELECT * FROM job_reports ORDER BY id DESC LIMIT ?').all(count).reverse():q('SELECT * FROM job_reports WHERE id>? ORDER BY id LIMIT ?').all(from,count+1);
   const more=rows.length>count;if(more)rows.pop();
   return {enabled:true,source:'client-sdk',verifiedByServer:false,jobs:rows.map(r=>({id:r.id,player:r.player,name:r.name,result:r.result,missionId:r.mission,cargo:r.cargo,source:r.source,destination:r.destination,
    distanceKm:r.distance_km,drivenKm:r.driven_km,cargoDamage:r.damage,income:r.income,revenue:r.revenue,massKg:r.mass_kg,truck:r.truck_brand||r.truck_model?{brand:r.truck_brand??'',model:r.truck_model??''}:null,endedAt:r.ended,receivedAt:r.received})),
    next:rows.at(-1)?.id??from??0,more};
  },
  close(){db.close();},
 };
}
