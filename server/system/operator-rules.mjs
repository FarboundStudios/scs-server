import {randomUUID} from 'node:crypto';
import {ManagerModeration} from './manager/moderation.mjs';
import {SerialStore} from './manager/storage.mjs';

// Bans and mutes have one owner at a time, so nobody overwrites them: the
// Manager while it runs this game, and the game process itself without it. Both
// use the same code and the same file, so the rules survive changing from one
// to the other. Each owner offers list() and change().
export async function gameKeepsRules({file,relay}){
 const store=new ManagerModeration({file,lock:new SerialStore(),logs:{audit:async()=>{}},
  supervisor:{state:'running',command:async(name,{rules})=>relay.managerApplyRules(rules)}});
 await store.open();
 return {list:async()=>store.get().rules,change:data=>store.change(data)};
}

// The Manager answers after telling this game about the change, which has its
// own limit of eight seconds.
export function managerKeepsRules({channel=process,timeoutMs=10000}={}){
 const pending=new Map();
 const settle=(id,done)=>{const request=pending.get(id);if(!request)return;pending.delete(id);clearTimeout(request.timer);done(request);};
 channel.on('message',message=>{
  if(message?.type==='manager-rules-reply')settle(message.id,request=>message.error?request.reject(Error(message.error)):request.resolve(message.result));
 });
 const ask=change=>new Promise((resolve,reject)=>{
  if(!channel.connected)throw Error('rules_unavailable');
  const id=randomUUID(),fail=()=>settle(id,request=>request.reject(Error('rules_unavailable')));
  pending.set(id,{resolve,reject,timer:setTimeout(fail,timeoutMs)});
  channel.send({type:'manager-rules',id,change},error=>{if(error)fail();});
 });
 return {list:async()=>(await ask(null)).rules,change:ask};
}
