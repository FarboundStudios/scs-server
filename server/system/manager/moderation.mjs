import {atomicJson,readJson,revision} from './storage.mjs';
import {STEAM_ID} from './config.mjs';
const fingerprint=/^[a-f0-9]{64}$/;
// A rule names a client fingerprint, a Steam account or both. It applies to a player who matches either.
const is=(pattern,value)=>typeof value==='string'&&pattern.test(value);
const validTarget=({identity,steamId})=>(identity!=null||steamId!=null)&&(identity==null||is(fingerprint,identity))&&(steamId==null||is(STEAM_ID,steamId));
export function validRules(value){if(value?.schema!==1||!Array.isArray(value.rules)||value.rules.length>1000||value.rules.some(r=>!r||!validTarget(r)||!['ban','mute'].includes(r.kind)||!Number.isFinite(r.until)||typeof r.reason!=='string'||r.reason.length>160))throw Error('invalid_moderation_file');return value.rules;}
export async function loadManagerRules(file){return validRules(await readJson(file,{schema:1,rules:[]}));}
export class ManagerModeration{
 constructor({file,supervisor,logs,lock,now=Date.now}){Object.assign(this,{file,supervisor,logs,lock,now});}
 async open(){this.rules=await loadManagerRules(this.file);}
 get(){return {rules:this.rules.filter(r=>r.until>this.now()),revision:revision(this.rules),scope:'this server only'};}
 async apply(data,actor){return this.lock.run(async()=>{
  if(data.revision!==revision(this.rules))throw Error('revision_conflict');const {action,reason='',minutes=60}=data,identity=data.identity||null,steamId=data.steamId||null;
  if(!validTarget({identity,steamId})||!['warn','kick','ban','mute','unban','unmute'].includes(action)||typeof reason!=='string'||reason.length>160||/[\x00-\x1f\x7f]/.test(reason))throw Error('invalid_moderation');
  if(['warn','kick','ban','mute'].includes(action)&&!reason.trim())throw Error('reason_required');if(['ban','mute'].includes(action)&&(!Number.isInteger(minutes)||minutes<1||minutes>43200))throw Error('invalid_duration');
  await this.logs.audit(actor,'moderation.'+action,{target:identity??steamId,...(identity&&steamId?{steamId}:{}),reason,minutes});
  if(['warn','kick'].includes(action))return {result:await this.supervisor.command('moderate',{identity,steamId,action,reason}),...this.get()};
  const kind=action.includes('ban')?'ban':'mute',previous=this.rules,lift=action.startsWith('un');
  // A new rule replaces the one for the same target. Lifting removes every rule that names the fingerprint or the account.
  const same=r=>lift?identity&&r.identity===identity||steamId&&r.steamId===steamId:(r.identity??null)===identity&&(r.steamId??null)===steamId;
  this.rules=this.rules.filter(r=>r.until>this.now()&&!(r.kind===kind&&same(r)));if(!lift)this.rules.push({...(identity?{identity}:{}),...(steamId?{steamId}:{}),kind,until:this.now()+minutes*60000,reason,actor,createdAt:new Date(this.now()).toISOString()});if(this.rules.length>1000){this.rules=previous;throw Error('moderation_limit');}
  try{await atomicJson(this.file,{schema:1,rules:this.rules});}catch(e){this.rules=previous;throw e;}
  let applied=this.supervisor.state!=='running';if(!applied)try{await this.supervisor.command('rules',{rules:this.rules});applied=true;}catch{}
  return {...this.get(),applied,note:applied?'Saved and applied.':'Saved; worker update pending. Restart the game server to apply.'};
 });}
}
