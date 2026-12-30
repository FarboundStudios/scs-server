import {createHash,randomUUID} from 'node:crypto';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {dispatchJob} from '../server/shared/dispatch.mjs';
const LIMIT=64;

// Finished jobs for servers which keep them. A job waits on disk until the server
// confirms it, and the server stores each eventId once, so a resend is harmless.
export function createJobReports({send,isConnected,directory,scope,log=()=>{},now=Date.now,replyTimeoutMs=20000}){
 const file=directory?join(directory,'job-reports-'+createHash('sha256').update(scope).digest('hex').slice(0,16)+'.json'):null;
 let pending=[],seen=[],offered=false,nextSendAt=0,closed=false,tail=Promise.resolve();
 const ready=file?readFile(file,'utf8').then(text=>{
  const saved=JSON.parse(text);if(saved?.schema!==1||!Array.isArray(saved.pending))throw Error('Unknown format.');
  for(const item of saved.pending.slice(-LIMIT))try{if(Number.isFinite(item.at))pending.push({at:item.at,job:dispatchJob(item.job)});}catch{/* Skip an unreadable entry. */}
  seen=pending.map(item=>item.job.eventId);
 }).catch(error=>{if(error.code!=='ENOENT')log('Job reports: pending jobs could not be read: '+error.message);}):Promise.resolve();
 function persist(){
  if(!file)return Promise.resolve();
  const body=JSON.stringify({schema:1,pending});
  tail=tail.then(async()=>{await mkdir(directory,{recursive:true});const temp=file+'.'+randomUUID()+'.tmp';await writeFile(temp,body,{flag:'wx',mode:0o600});await rename(temp,file);})
   .catch(error=>log('Job reports: pending jobs could not be saved: '+error.message));
  return tail;
 }
 function flush(){
  if(closed||!offered||!pending.length||!isConnected()||performance.now()<nextSendAt)return;
  const {at,job}=pending[0];
  if(send({type:'job_report',ageSeconds:Math.max(0,Math.round((now()-at)/1000)),job}))nextSendAt=performance.now()+replyTimeoutMs;
 }
 const timer=setInterval(flush,1000);timer.unref?.();
 return {
  // Kept after a disconnection: a job finished meanwhile still belongs to this server.
  capabilities(c){offered=c?.jobReports===1;nextSendAt=0;},
  async observe(job){
   if(!job.event||!job.eventId)return;
   await ready;if(closed||seen.includes(job.eventId))return;
   seen=[...seen,job.eventId].slice(-LIMIT);if(!offered)return;
   pending=[...pending,{at:now(),job}].slice(-LIMIT);await persist();flush();
  },
  receive(m){
   if(m.type!=='job_report_reply')return false;
   if(!pending.length||m.id!==pending[0].job.eventId)return true;
   if(m.ok!==true&&Number.isFinite(m.retryAfterMs)){nextSendAt=performance.now()+Math.max(1000,Math.min(3600000,m.retryAfterMs));return true;}
   if(m.ok!==true)log('Job reports: the server did not accept a finished job.');
   pending=pending.slice(1);nextSendAt=0;void persist();flush();return true;
  },
  async close(){closed=true;clearInterval(timer);await ready;await tail;}
 };
}
