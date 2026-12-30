import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseEnv} from 'node:util';
import {performance} from 'node:perf_hooks';
import {create as createClassicChat} from '../scripts/classic-chat/index.mjs';
import {createChat as createPhoneChat} from '../scripts/phone/index.mjs';
import {commandSetting} from '../server/system/access.mjs';
import {prepareServer} from '../server/system/bootstrap.mjs';
import {createServerMessages} from '../server/system/messages.mjs';
import {createModulesRuntime,readModules} from '../server/system/modules.mjs';
import {createRelay} from '../server/system/server.mjs';
import {settingsMarkup} from '../server/system/manager/assets/settings-view.mjs';
import {SETTINGS} from '../server/system/manager/settings.mjs';
import {GAME_VERSION,PROTOCOL,sendSerialized} from '../server/shared/protocol.mjs';

const pause=ms=>new Promise(r=>setTimeout(r,ms));
const FULL_HELP='/g message · /l message · /v message · /vtc info · /time HH:MM · /weather clear|rain|dynamic · /fix';

test('the settings accept off, staff and all, and default to all',()=>{
 for(const value of [undefined,null,'all',' ALL '])assert.equal(commandSetting(value,'FIX_COMMAND'),'all');
 assert.equal(commandSetting('Staff','FIX_COMMAND'),'staff');
 assert.equal(commandSetting('off','FIX_COMMAND'),'off');
 for(const value of ['','none','true',1])assert.throws(()=>commandSetting(value,'TIME_WEATHER_COMMANDS'),/TIME_WEATHER_COMMANDS must be off, staff or all/);
});

// One chat with a player and a staff member, both driving.
function chatWith(create,settings){
 const sessions=new Map(),changes=[],join=(id,staff)=>{
  const lines=[],s={id,name:id,staff,supportsChat:true,supportsChannels:true,lastState:{x:0,y:0,z:0},stateAt:performance.now(),lines,
   socket:{writable:true,destroyed:false,write:line=>{lines.push(JSON.parse(line));return true;},on(){}}};
  sessions.set(id,s);return s;
 };
 const player=join('Player',false),staff=join('Staff',true);
 const world={setTime:minutes=>changes.push(minutes),setWeather:mode=>changes.push(mode),settings:()=>({})};
 const chat=create({sessions,world,messages:createServerMessages({sessions}),sendSerialized,...settings});
 return {player,staff,changes,say(s,text){
  s.chatAt=0;s.lines.length=0;chat.handle(s,{type:'chat',text});
  return {replies:s.lines.filter(m=>m.type==='chat_message').map(m=>m.message.text),actions:s.lines.filter(m=>m.type==='action').map(m=>m.action)};
 }};
}

for(const [label,create]of [['classic chat',createClassicChat],['phone chat',createPhoneChat]]){
 test(label+': without settings every player keeps the commands and the same help',()=>{
  const {player,changes,say}=chatWith(create,{});
  assert.deepEqual(say(player,'/help').replies,[FULL_HELP]);
  assert.deepEqual(say(player,'/time 08:30').replies,['Player sets the time to 08:30.']);
  assert.deepEqual(changes,[510]);
  assert.deepEqual(say(player,'/fix').actions,['repair']);
 });

 for(const setting of ['all','staff','off'])test(label+': TIME_WEATHER_COMMANDS='+setting,()=>{
  for(const role of ['player','staff'])for(const [command,change]of [['/time 08:30',510],['/WEATHER rain','rain']]){
   const f=chatWith(create,{worldCommands:setting}),s=f[role],allowed=setting==='all'||(setting==='staff'&&role==='staff');
   const {replies}=f.say(s,command),name=command.split(' ')[0].toLowerCase();
   assert.deepEqual(f.changes,allowed?[change]:[]);
   if(!allowed)assert.deepEqual(replies,[setting==='staff'?'Only staff can use '+name+' on this server.':name+' is turned off on this server.']);
   const help=f.say(s,'/help').replies[0];
   assert.equal(help,allowed?FULL_HELP:FULL_HELP.replace(' · /time HH:MM · /weather clear|rain|dynamic',''));
   assert.deepEqual(f.say(s,'/fix').actions,['repair'],'/fix has its own setting');
  }
 });

 for(const setting of ['all','staff','off'])test(label+': FIX_COMMAND='+setting,()=>{
  for(const role of ['player','staff']){
   const f=chatWith(create,{fixCommand:setting}),s=f[role],allowed=setting==='all'||(setting==='staff'&&role==='staff');
   const {replies,actions}=f.say(s,'/fix');
   assert.deepEqual(actions,allowed?['repair']:[]);
   assert.deepEqual(replies,[allowed?'Repair requested…':setting==='staff'?'Only staff can use /fix on this server.':'/fix is turned off on this server.']);
   assert.equal(f.say(s,'/help').replies[0],allowed?FULL_HELP:FULL_HELP.replace(' · /fix',''));
   f.say(s,'/time 08:30');
   assert.deepEqual(f.changes,[510],'/time has its own setting');
  }
 });
}

test('a refused command explains the setting before anything else and does not start the shared cooldown',()=>{
 const {player,staff,changes,say}=chatWith(createClassicChat,{worldCommands:'staff',fixCommand:'staff'});
 assert.deepEqual(say(player,'/time nonsense').replies,['Only staff can use /time on this server.']);
 player.lastState=null;
 assert.deepEqual(say(player,'/fix').replies,['Only staff can use /fix on this server.']);
 say(staff,'/weather clear');
 assert.deepEqual(changes,['clear']);
});

async function relayPlayer(t,relay,name,token){
 const socket=net.connect(relay.address.port,'127.0.0.1'),lines=[];let text='';
 t.after(()=>socket.destroy());socket.on('error',()=>{});
 socket.on('data',chunk=>{text+=chunk;const parts=text.split('\n');text=parts.pop();for(const part of parts)if(part)lines.push(JSON.parse(part));});
 const send=message=>socket.write(JSON.stringify(message)+'\n');
 const until=async read=>{for(let i=0;i<200;i++){const value=lines.map(read).find(Boolean);if(value)return value;await pause(10);}throw Error('Timed out: '+name);};
 send({type:'join',protocol:PROTOCOL,room:'HeavyMP',name,identity:token,gameVersion:GAME_VERSION,capabilities:{chat:1,chatChannels:1}});
 await until(m=>m.type==='welcome');
 return {lines,send,until,reply:pattern=>until(m=>m.type==='chat_message'&&pattern.test(m.message.text)&&m.message.text)};
}

for(const [label,disabled]of [['classic chat','phone'],['phone chat','classic-chat']])test('a real server applies both settings to the '+label,async t=>{
 const configuration=await readModules(null);
 configuration.modules.find(module=>module.id===disabled).enabled=false;
 const modules=createModulesRuntime(configuration,()=>{}),token='a'.repeat(64);
 const relay=await createRelay({host:'127.0.0.1',port:0,plaintext:true,modules,log:()=>{},world:{weather:'clear'},
  localStaff:[createHash('sha256').update(token).digest('hex')],worldCommands:'staff',fixCommand:'off'});
 t.after(async()=>{await relay.close();await modules.close();});
 const player=await relayPlayer(t,relay,'Driver','b'.repeat(64)),staff=await relayPlayer(t,relay,'Helper',token);
 player.send({type:'chat',text:'/weather rain'});
 await player.reply(/^Only staff can use \/weather on this server\.$/);
 staff.send({type:'chat',text:'/weather rain'});
 await player.reply(/^Helper sets the weather to rain\.$/);
 await pause(820);
 staff.send({type:'chat',text:'/fix'});
 await staff.reply(/^\/fix is turned off on this server\.$/);
 player.send({type:'chat',text:'/help'});
 assert.equal(await player.reply(/^\/g message/),'/g message · /l message · /v message · /vtc info');
 assert(!staff.lines.some(m=>m.type==='action'));
});

test('the server file, the Manager and the example file know both settings',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'hvmp-chat-permissions-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const env={DATA_DIR:directory,MAP_MANIFEST:'none',MOD_VEHICLE_POLICY:'off',NO_COLLISION_ZONES_ENABLED:'false'};
 const read=async values=>{const {worldCommands,fixCommand}=await prepareServer({...env,...values},()=>{});return [worldCommands,fixCommand];};
 assert.deepEqual(await read({}),['all','all']);
 assert.deepEqual(await read({TIME_WEATHER_COMMANDS:'staff',FIX_COMMAND:'off'}),['staff','off']);
 await assert.rejects(read({FIX_COMMAND:'players'}),/FIX_COMMAND must be off, staff or all/);
 await assert.rejects(createRelay({host:'127.0.0.1',port:0,plaintext:true,log:()=>{},worldCommands:'players'}),/TIME_WEATHER_COMMANDS must be off, staff or all/);
 const example=parseEnv(await readFile(new URL('../.env.example',import.meta.url),'utf8'));
 for(const key of ['TIME_WEATHER_COMMANDS','FIX_COMMAND']){
  const field=SETTINGS.find(s=>s.key===key);
  assert.deepEqual([field.options,field.default],[['off','staff','all'],'all']);
  assert.equal(example[key],'all');
  const html=settingsMarkup({data:{fields:[{...field,value:'all',effective:'all'}]},draft:{},selected:'Chat',query:'',esc:String});
  assert(!html.includes('Configure this option for your server.'),key+' has its own help text');
 }
});
