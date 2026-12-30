import {atomicJson,readJson,revision} from './storage.mjs';
const fingerprint=/^[a-f0-9]{64}$/;
export const MAX_RULE_MS=3650*86400000;
export function validRules(value){if(value?.schema!==1||!Array.isArray(value.rules)||value.rules.length>1000||value.rules.some(r=>!r||!(fingerprint.test(r.identity??'')||(r.identity==null&&/^\d{17}$/.test(r.steamId??'')))||!['ban','mute'].includes(r.kind)||!Number.isFinite(r.until)||typeof r.reason!=='string'||r.reason.length>160))throw Error('invalid_moderation_file');return value.rules;}
export async function loadManagerRules(file){return validRules(await readJson(file,{schema:1,rules:[]}));}
export class ManagerModeration{
 constructor({file,supervisor,logs,lock,now=Date.now}){Object.assign(this,{file,supervisor,logs,lock,now});}
 async open(){this.rules=await loadManagerRules(this.file);}
 get(){return {rules:this.rules.filter(r=>r.identity&&r.until>this.now()),revision:revision(this.rules),scope:'this server only'};}
 // Reading the file again before a change keeps what somebody else saved in it,
 // and an unreadable file is never replaced.
 async apply(data,actor){return this.lock.run(async()=>{
  await this.open();
  if(data.revision!==revision(this.rules))throw Error('revision_conflict');const {identity,action,reason='',minutes=60}=data;
  if(!fingerprint.test(identity??'')||!['warn','kick','ban','mute','unban','unmute'].includes(action)||typeof reason!=='string'||reason.length>160||/[\x00-\x1f\x7f]/.test(reason))throw Error('invalid_moderation');
  if(['warn','kick','ban','mute'].includes(action)&&!reason.trim())throw Error('reason_required');if(['ban','mute'].includes(action)&&(!Number.isInteger(minutes)||minutes<1||minutes>43200))throw Error('invalid_duration');
  await this.logs.audit(actor,'moderation.'+action,{target:identity,reason,minutes});
  if(['warn','kick'].includes(action))return {result:await this.supervisor.command('moderate',{identity,action,reason}),...this.get()};
  return this.replace(identity,action.includes('ban')?'ban':'mute',action.startsWith('un')?null:{until:this.now()+minutes*60000,reason,actor});
 });}
 // For the operator API: it names an end instead of a duration, and null lifts the rule.
 async change({identity,kind,until,reason=''},actor='operator-api'){return this.lock.run(async()=>{
  await this.open();const now=this.now(),lift=until===null;
  if(!fingerprint.test(identity??'')||!['ban','mute'].includes(kind)||!lift&&(!Number.isSafeInteger(until)||until<=now||until>now+MAX_RULE_MS||typeof reason!=='string'||!reason.trim()||reason.length>160||/[\x00-\x1f\x7f]/.test(reason)))throw Error('invalid_moderation');
  if(lift&&!this.rules.some(r=>r.identity===identity&&r.kind===kind&&r.until>now))return {changed:false,applied:true};
  await this.logs.audit(actor,'moderation.'+(lift?'un':'')+kind,{target:identity,...(lift?{}:{reason,until})});
  const {rules,applied}=await this.replace(identity,kind,lift?null:{until,reason,actor});
  return {changed:true,applied,rule:rules.find(r=>r.identity===identity&&r.kind===kind)??null};
 });}
 // The caller holds the lock.
 async replace(identity,kind,rule){
  const previous=this.rules;this.rules=this.rules.filter(r=>r.until>this.now()&&!(r.identity===identity&&r.kind===kind));if(rule)this.rules.push({identity,kind,...rule,createdAt:new Date(this.now()).toISOString()});if(this.rules.length>1000){this.rules=previous;throw Error('moderation_limit');}
  try{await atomicJson(this.file,{schema:1,rules:this.rules});}catch(e){this.rules=previous;throw e;}
  let applied=this.supervisor.state!=='running';if(!applied)try{await this.supervisor.command('rules',{rules:this.rules});applied=true;}catch{}
  return {...this.get(),applied,note:applied?'Saved and applied.':'Saved; worker update pending. Restart the game server to apply.'};
 }
}
