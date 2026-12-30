import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {randomBytes} from 'node:crypto';
import {createRelay} from '../server/system/server.mjs';
import {readLines,send,GAME_VERSION} from '../server/shared/protocol.mjs';

const pause=ms=>new Promise(r=>setTimeout(r,ms));
const joinMessage=name=>({type:'join',protocol:1,name,gameVersion:GAME_VERSION,room:'HeavyMP',identity:randomBytes(32).toString('hex'),capabilities:{vehicleConfiguration:1,trailerConfiguration:1}});
async function join(relay,name){
 const socket=net.connect(relay.address.port,'127.0.0.1'),messages=[];socket.on('error',()=>{});
 let closed=false;socket.on('close',()=>{closed=true;});
 const first=new Promise(resolve=>readLines(socket,m=>{messages.push(m);resolve(m);}));
 socket.on('connect',()=>send(socket,joinMessage(name)));
 assert.equal((await first).type,'welcome');
 return {socket,messages,get closed(){return closed;}};
}

test('a malformed vehicle configuration only ends the connection of whoever sent it',async t=>{
 const relay=await createRelay({host:'127.0.0.1',port:0,plaintext:true,log:()=>{}});t.after(()=>relay.close());
 const other=await join(relay,'Other');t.after(()=>other.socket.destroy());
 let n=0;
 for(const type of ['vehicle_config_part','trailer_config_part'])for(const revision of [{toString:1},{toString:1,valueOf:1},7,['a'.repeat(64)]]){
  const player=await join(relay,'Odd'+n++);
  send(player.socket,{type,revision,index:0,total:1,data:'AAAA'});
  for(let i=0;i<100&&!player.closed;i++)await pause(10);
  assert.equal(player.closed,true);
 }
 for(let i=0;i<100&&relay.sessions.size>1;i++)await pause(10);
 assert.equal(relay.sessions.size,1);assert.equal(other.closed,false);
 send(other.socket,{type:'ping',echo:5});for(let i=0;i<100&&!other.messages.some(m=>m.type==='pong');i++)await pause(10);
 assert.ok(other.messages.some(m=>m.type==='pong'&&m.echo===5));
});

test('an unexpected failure while handling a message leaves no ghost player behind',async t=>{
 const lines=[],relay=await createRelay({host:'127.0.0.1',port:0,plaintext:true,log:line=>lines.push(line)});t.after(()=>relay.close());
 const player=await join(relay,'Alice'),session=[...relay.sessions.values()][0];
 Object.defineProperty(session,'lastSeen',{set(){throw Error('boom\u001b[31m');},get(){return performance.now();}});
 send(player.socket,{type:'ping',echo:1});
 for(let i=0;i<100&&relay.sessions.size;i++)await pause(10);
 assert.equal(relay.sessions.size,0);assert.ok(lines.some(l=>l.includes('boom')&&!l.includes('\u001b')));
 assert.equal((await join(relay,'Alice')).closed,false);
});
