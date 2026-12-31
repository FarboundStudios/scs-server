import {atomicJson,readJson,revision} from './storage.mjs';
import {STEAM_ID} from './config.mjs';
const fingerprint=/^[a-f0-9]{64}$/;
// A rule names a client fingerprint, a Steam account or both. It applies to a player who matches either.
const is=(pattern,value)=>typeof value==='string'&&pattern.test(value);
const validTarget=({identity,steamId})=>(identity!=null||steamId!=null)&&(identity==null||is(fingerprint,identity))&&(steamId==null||is(STEAM_ID,steamId));
export const MAX_RULE_MS=3650*86400000;
export function validRules(value){if(value?.schema!==1||!Array.isArray(value.rules)||value.rules.length>1000||value.rules.some(r=>!r||!validTarget(r)||!['ban','mute'].includes(r.kind)||!Number.isFinite(r.until)||typeof r.reason!=='string'||r.reason.length>160))throw Error('invalid_moderation_file');return value.rules;}
export async function loadManagerRules(file){return validRules(await readJson(file,{schema:1,rules:[]}));}
export class ManagerModeration{
 constructor({file,supervisor,logs,lock,now=Date.now}){Object.assign(this,{file,supervisor,logs,lock,now});}
 async open(){this.rules=await loadManagerRules(this.file);}
 get(){return {rules:this.rules.filter(r=>r.until>this.now()),revision:revision(this.rules),scope:'this server only'};}
 // Reading the file again before a change keeps what somebody else saved in it,
 // and an unreadable file is never replaced.
 async apply(data,actor){return this.lock.run(async()=>{
  await this.open();
  if(data.revision!==revision(this.rules))throw Error('revision_conflict');const {action,reason='',minutes=60}=data,identity=data.identity||null,steamId=data.steamId||null;
  if(!validTarget({identity,steamId})||!['warn','kick','ban','mute','unban','unmute'].includes(action)||typeof reason!=='string'||reason.length>160||/[\x00-\x1f\x7f]/.test(reason))throw Error('invalid_moderation');
  if(['warn','kick','ban','mute'].includes(action)&&!reason.trim())throw Error('reason_required');if(['ban','mute'].includes(action)&&(!Number.isInteger(minutes)||minutes<1||minutes>43200))throw Error('invalid_duration');
  await this.logs.audit(actor,'moderation.'+action,{target:identity??steamId,...(identity&&steamId?{steamId}:{}),reason,minutes});
  if(['warn','kick'].includes(action))return {result:await this.supervisor.command('moderate',{identity,steamId,action,reason}),...this.get()};
  const lift=action.startsWith('un');
  // A new rule replaces the one for the same target. Lifting removes every rule that names the fingerprint or the account.
  const same=r=>lift?identity&&r.identity===identity||steamId&&r.steamId===steamId:(r.identity??null)===identity&&(r.steamId??null)===steamId;
  return this.replace(action.includes('ban')?'ban':'mute',same,lift?null:{...(identity?{identity}:{}),...(steamId?{steamId}:{}),until:this.now()+minutes*60000,reason,actor});
 });}
 // For the operator API: it names an end instead of a duration, and null lifts the rule. Its rules go by fingerprint, and
 // also cover the Steam account when it is known: the one given here, or the one of the rule this replaces.
 async change({identity,steamId=null,kind,until,reason=''},actor='operator-api'){return this.lock.run(async()=>{
  await this.open();const now=this.now(),lift=until===null;
  if(!identity||!validTarget({identity,steamId})||!['ban','mute'].includes(kind)||!lift&&(!Number.isSafeInteger(until)||until<=now||until>now+MAX_RULE_MS||typeof reason!=='string'||!reason.trim()||reason.length>160||/[\x00-\x1f\x7f]/.test(reason)))throw Error('invalid_moderation');
  const same=r=>r.identity===identity,current=this.rules.filter(r=>same(r)&&r.kind===kind&&r.until>now);
  if(lift&&!current.length)return {changed:false,applied:true};
  steamId??=current.find(r=>r.steamId)?.steamId??null;
  await this.logs.audit(actor,'moderation.'+(lift?'un':'')+kind,{target:identity,...(steamId?{steamId}:{}),...(lift?{}:{reason,until})});
  const {rules,applied}=await this.replace(kind,same,lift?null:{identity,...(steamId?{steamId}:{}),until,reason,actor});
  return {changed:true,applied,rule:rules.find(r=>same(r)&&r.kind===kind)??null};
 });}
 // The caller holds the lock. `same` tells which rules of that kind the new one replaces.
 async replace(kind,same,rule){
  const previous=this.rules;this.rules=this.rules.filter(r=>r.until>this.now()&&!(r.kind===kind&&same(r)));if(rule)this.rules.push({...rule,kind,createdAt:new Date(this.now()).toISOString()});if(this.rules.length>1000){this.rules=previous;throw Error('moderation_limit');}
  try{await atomicJson(this.file,{schema:1,rules:this.rules});}catch(e){this.rules=previous;throw e;}
  let applied=this.supervisor.state!=='running';if(!applied)try{await this.supervisor.command('rules',{rules:this.rules});applied=true;}catch{}
  return {...this.get(),applied,note:applied?'Saved and applied.':'Saved; worker update pending. Restart the game server to apply.'};
 }
}
