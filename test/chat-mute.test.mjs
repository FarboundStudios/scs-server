import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import WebSocket,{WebSocketServer} from 'ws';
import {createPhoneHub} from '../scripts/phone/phone-hub.mjs';
import {createPhoneHubClient} from '../scripts/phone/phone-hub-client.mjs';
import {createPhoneNetwork} from '../server/system/phone.mjs';
import {createRelay} from '../server/system/server.mjs';
import {GAME_VERSION,PROTOCOL,send} from '../server/shared/protocol.mjs';

const pause=ms=>new Promise(r=>setTimeout(r,ms));
const MUTED='Text messages muted by this server administrator.';
const until=async read=>{for(let i=0;i<200;i++){const value=read();if(value)return value;await pause(10);}throw Error('Expected a phone update.');};
const phonePlayer=name=>{const frames=[];return {id:randomUUID(),identityHash:randomBytes(32).toString('hex'),name,supportsPhone:true,frames,
 socket:{writable:true,destroyed:false,write:line=>{frames.push(JSON.parse(line));return true;}}};};
const texts=s=>s.frames.filter(f=>f.event?.kind==='sms'&&f.event.message.sender!==s.phone.number).map(f=>f.event.message.text);
// Sends a phone request; the reply is found by its ID.
const ask=(network,s,action,data,id=randomUUID())=>{network.handle(s,{type:'phone_request',id,action,data});return ()=>s.frames.findLast(f=>f.type==='phone_reply'&&f.id===id);};

test('a mute stops outgoing text messages until it ends, and nothing else on the phone',t=>{
 let now=1_000_000;const network=createPhoneNetwork({ice:[],now:()=>now});t.after(()=>network.close());
 const a=phonePlayer('Muted'),b=phonePlayer('Friend');network.join(a);network.join(b);
 const sms=(s,peer,text,id)=>{now+=5000;return ask(network,s,'sms',{number:peer.phone.number,text},id)();};
 const delivered=randomUUID();
 assert.equal(sms(a,b,'before',delivered).ok,true);
 a.managerMutedUntil=now+60000;
 const refused=sms(a,b,'during');
 assert.deepEqual([refused.ok,refused.error],[false,MUTED]);
 assert.deepEqual(texts(b),['before']);
 assert.equal(network.snapshot(b).messages.length,1,'a refused message is not stored either');
 assert.equal(sms(a,b,'before',delivered).ok,true,'a retry of a delivered message is still confirmed');
 assert.deepEqual(texts(b),['before']);
 assert.equal(sms(b,a,'reply').ok,true,'others can still write to the muted player');
 assert.deepEqual(texts(a),['reply']);
 assert.equal(ask(network,a,'contact-save',{number:b.phone.number,name:'Friend'})().ok,true);
 now+=5000;assert.equal(ask(network,a,'call',{number:b.phone.number})().ok,true,'calls stay as they were');
 now=a.managerMutedUntil;
 assert.equal(sms(a,b,'after').ok,true);
 assert.deepEqual(texts(b),['before','after']);
});

test('a mute also stops text messages sent through a shared phone hub',async t=>{
 const key=randomBytes(32).toString('hex'),hub=await createPhoneHub({port:0,keys:{club:key},send,WebSocket,WebSocketServer,ice:[]});
 const network=createPhoneHubClient({url:'ws://127.0.0.1:'+hub.address.port+'/phone-hub',serverId:'club',key,send,WebSocket});
 t.after(async()=>{network.close();await hub.close();});
 const a=phonePlayer('Muted'),b=phonePlayer('Friend');network.join(a);network.join(b);
 await until(()=>a.phone&&b.phone);
 a.managerMutedUntil=Date.now()+60000;
 const refused=ask(network,a,'sms',{number:b.phone.number,text:'during'})();
 assert.deepEqual([refused?.ok,refused?.error],[false,MUTED]);
 assert.equal((await until(ask(network,a,'sync'))).ok,true,'other phone requests still reach the hub');
 a.managerMutedUntil=0;
 assert.equal((await until(ask(network,a,'sms',{number:b.phone.number,text:'after'}))).ok,true);
 await until(()=>texts(b).length);
 assert.deepEqual(texts(b),['after']);
});

async function join(t,relay,name,token){
 const socket=net.connect(relay.address.port,'127.0.0.1'),lines=[];let rest='';
 t.after(()=>socket.destroy());socket.on('error',()=>{});
 socket.on('data',chunk=>{rest+=chunk;const parts=rest.split('\n');rest=parts.pop();for(const part of parts)if(part)lines.push(JSON.parse(part));});
 const write=message=>socket.write(JSON.stringify(message)+'\n');
 write({type:'join',protocol:PROTOCOL,room:'HeavyMP',name,identity:token,gameVersion:GAME_VERSION,capabilities:{chat:1,chatChannels:1,phone:1}});
 const state=await until(()=>lines.find(m=>m.type==='phone_state')?.state);
 return {number:state.number,write,
  heard:()=>lines.filter(m=>m.type==='chat_message').map(m=>m.message.text),
  texts:()=>lines.filter(m=>m.event?.kind==='sms').map(m=>m.event.message.text),
  async sms(number,text){const id=randomUUID();write({type:'phone_request',id,action:'sms',data:{number,text}});return until(()=>lines.find(m=>m.type==='phone_reply'&&m.id===id));}};
}

test('a mute set in the Manager covers chat, chat commands and text messages, and lifting it restores them',async t=>{
 const token='a'.repeat(64),relay=await createRelay({host:'127.0.0.1',port:0,plaintext:true,log:()=>{},world:{weather:'clear'}});
 t.after(()=>relay.close());
 const muted=await join(t,relay,'Muted',token),friend=await join(t,relay,'Friend','b'.repeat(64));
 const identity=createHash('sha256').update(token).digest('hex');
 relay.managerApplyRules([{identity,kind:'mute',until:Date.now()+60000,reason:'Spam'}]);
 // None of these may reach anybody: channels, shared world commands and scripts.
 for(const text of ['hello','/g hello','/l hello','/v hello','/weather rain','/script hello']){
  const before=muted.heard().length;muted.write({type:'chat',text});
  await until(()=>muted.heard().length>before);
  assert.equal(muted.heard().at(-1),'Chat muted by this server administrator.',text);
  await pause(820);
 }
 assert.deepEqual(friend.heard(),[]);
 const refused=await muted.sms(friend.number,'during');
 assert.deepEqual([refused.ok,refused.error],[false,MUTED]);
 relay.managerApplyRules([]);
 assert.equal((await muted.sms(friend.number,'after')).ok,true);
 muted.write({type:'chat',text:'back'});
 await until(()=>friend.heard().includes('back'));
 assert.deepEqual(friend.texts(),['after']);
});
