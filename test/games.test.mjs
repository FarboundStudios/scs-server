import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import {randomBytes} from 'node:crypto';
import {DEFAULT_GAME,GAMES,gameById,gameFromEnv,gameIdFromEnv,publicGames} from '../server/shared/games.mjs';
import {GAME_VERSION,readLines,send} from '../server/shared/protocol.mjs';
import {createRelay} from '../server/system/server.mjs';
import {describeInstance} from '../server/system/manager/discovery.mjs';

test('the game list knows ETS2 and ATS (beta), each with its version and base map module',()=>{
  assert.equal(DEFAULT_GAME,'ets2');
  assert.equal(gameById('ets2').steamAppId,'227300');
  assert.equal(gameById('ats').steamAppId,'270880');
  assert.equal(gameById('ets2').available,true);
  assert.equal(gameById('ats').available,true);
  assert.equal(gameById('ats').experimental,true);
  assert.equal(gameById('ats').version,'1.62.3.2');
  assert.equal(gameById('ets2').defaultModule,'europe');
  assert.equal(gameById('ats').defaultModule,'usa');
  assert.equal(gameById('toString'),null);
  assert.equal(gameById(undefined),null);
  assert.ok(Object.isFrozen(GAMES.ets2));
  assert.deepEqual(publicGames().map(game=>game.id),['ets2','ats']);
});

test('GAME selects the game and refuses an unknown one',()=>{
  assert.equal(gameFromEnv({}).id,'ets2');
  assert.equal(gameFromEnv({GAME:' ETS2 '}).id,'ets2');
  assert.equal(gameFromEnv({GAME:'ats'}).id,'ats');
  assert.throws(()=>gameFromEnv({GAME:'farming'}),/GAME must be one of/);
  assert.equal(gameIdFromEnv({GAME:'ats'}),'ats');
  assert.equal(gameIdFromEnv({GAME:'farming'}),'ets2');
});

test('discovery names the game',()=>{
  const supervisor={state:'stopped',meta:null,snapshot:null,env:{}};
  const info=describeInstance(supervisor,{id:'community',name:'Community'},{});
  assert.equal(info.game,'ets2');
});

async function join(port,extra={}){
  const socket=net.connect(port,'127.0.0.1');
  socket.on('error',()=>{});
  const message=await new Promise(resolve=>{
    readLines(socket,m=>{if(m.type==='welcome'||m.type==='error')resolve(m);});
    socket.on('connect',()=>send(socket,{type:'join',protocol:1,name:'Alice'+Math.floor(Math.random()*1e6),gameVersion:GAME_VERSION,room:'HeavyMP',roomKey,...extra}));
  });
  socket.destroy();
  return message;
}
const roomKey=randomBytes(32).toString('hex');

test('a server only admits players of its own game',async t=>{
  const relay=await createRelay({host:'127.0.0.1',port:0,plaintext:true,roomKey,log:()=>{}});
  t.after(()=>relay.close());
  const port=relay.address.port;
  assert.equal((await join(port)).game,'ets2');
  assert.equal((await join(port,{game:'ets2'})).type,'welcome');
  const refused=await join(port,{game:'ats'});
  assert.equal(refused.type,'error');
  assert.equal(refused.code,'wrong_game');
});

test('an ATS process speaks the ATS game version and base module',async()=>{
  const {execFile}=await import('node:child_process');
  const run=game=>new Promise((resolve,reject)=>execFile(process.execPath,['--input-type=module','-e',"import {GAME_VERSION,DEFAULT_MODULE} from './server/shared/protocol.mjs';console.log(GAME_VERSION+' '+DEFAULT_MODULE)"],{cwd:new URL('..',import.meta.url),env:{...process.env,GAME:game}},(error,out)=>error?reject(error):resolve(out.trim())));
  assert.equal(await run('ets2'),'1.62.4.2 europe');
  assert.equal(await run('ats'),'1.62.3.2 usa');
});
