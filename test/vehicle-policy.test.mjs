import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deflateSync} from 'node:zlib';
import {cityHash64,pathHash,HashFsArchive} from '../server/shared/hashfs.mjs';
import {vehiclePolicySetting,unknownVehiclePath,vehicleAllowed,isHeavyMpVehicle} from '../server/shared/vehicle-policy.mjs';
import {buildVehiclePolicy,loadStockVehicles} from '../server/system/vehicle-index.mjs';
import {addonVehiclePaths} from '../server/system/addon-inspection.mjs';
import {describeRefusal,FATAL_REFUSALS} from '../server/shared/refusals.mjs';

const part=paths=>({plate:'X',accessories:paths.map(path=>({kind:1,path}))});
const stock=new Set(['/def/vehicle/truck/scania.s_2016/data.sii','/def/vehicle/trailer_owned/scs.box/data.sii']);

test('setting accepts kick, replace and off only',()=>{
 assert.equal(vehiclePolicySetting(undefined),'kick');assert.equal(vehiclePolicySetting(' OFF '),'off');assert.equal(vehiclePolicySetting('Replace'),'replace');
 assert.throws(()=>vehiclePolicySetting('white'),/MOD_VEHICLE_POLICY/);
});
test('unknown vehicle definitions are found in the truck, the trailer and chained trailers',()=>{
 const allowed=vehicleAllowed(stock,new Set(['/def/vehicle/trailer_owned/mod.box/data.sii']));
 assert.equal(unknownVehiclePath(part(['/def/vehicle/truck/Scania.S_2016/data.sii']),allowed),null);
 assert.equal(unknownVehiclePath(part(['/def/vehicle/trailer_owned/mod.box/data.sii']),allowed),null);
 assert.equal(unknownVehiclePath(part(['/def/vehicle/trailer_owned/tfm.st3/data.sii']),allowed),'/def/vehicle/trailer_owned/tfm.st3/data.sii');
 const chain={...part(['/def/vehicle/trailer_owned/scs.box/data.sii']),children:[part(['/def/vehicle/trailer_owned/evil/data.sii'])]};
 assert.equal(unknownVehiclePath(chain,allowed),'/def/vehicle/trailer_owned/evil/data.sii');
});
test('HeavyMP own vehicles are accepted, look-alikes are not',()=>{
 assert.ok(isHeavyMpVehicle('/def/vehicle/truck/heavymp.megane/engine/sound_engine.sii'));
 assert.ok(isHeavyMpVehicle('/def/vehicle/f_wheel/heavymp_escort.sii'));
 assert.ok(!isHeavyMpVehicle('/def/vehicle/trailer_owned/heavymp.evil/data.sii'));
});
test('CityHash64 keeps its published empty-string value and is deterministic for every length class',()=>{
 assert.equal(cityHash64(Buffer.alloc(0)),0x9ae16a3b2f90404fn);
 const seen=new Set();for(const n of [1,3,4,8,9,16,17,32,33,64,65,200]){const h=pathHash('a'.repeat(n));assert.equal(h,pathHash('a'.repeat(n)));seen.add(h);}
 assert.equal(seen.size,12);
});
function buildHashFs(tree){ // minimal HashFS v2: directories only plus empty files
 const entries=[],meta=[],data=[];let dataAt=0x100;
 const add=(path,listing)=>{
  const raw=Buffer.concat([Buffer.from(Uint32Array.of(listing.length).buffer),Buffer.from(listing.map(n=>Buffer.byteLength(n))),Buffer.from(listing.join(''))]);
  const packed=deflateSync(raw),m=Buffer.alloc(20);m.writeUInt32LE(((129<<24)|(meta.length*5))>>>0,0);m.writeUInt32LE(packed.length|0x10000000,4);m.writeUInt32LE(raw.length,8);m.writeUInt32LE(dataAt/16,16);
  entries.push({hash:pathHash(path),metadata:meta.length*5,flags:5});meta.push(m);data.push(packed);dataAt+=Math.ceil(packed.length/16)*16;
 };
 for(const [path,names] of Object.entries(tree))add(path,names);
 entries.sort((a,b)=>a.hash<b.hash?-1:1);
 const table=Buffer.alloc(entries.length*16);entries.forEach((e,i)=>{table.writeBigUInt64LE(e.hash,i*16);table.writeUInt32LE(e.metadata,i*16+8);table.writeUInt16LE(1,i*16+12);table.writeUInt16LE(e.flags,i*16+14);});
 const compressedEntries=deflateSync(table),compressedMeta=deflateSync(Buffer.concat(meta));
 const header=Buffer.alloc(0x100);header.write('SCS#',0,'ascii');header.writeUInt16LE(2,4);header.write('CITY',8,'ascii');header.writeUInt32LE(entries.length,12);header.writeUInt32LE(compressedEntries.length,16);header.writeUInt32LE(meta.length,20);header.writeUInt32LE(compressedMeta.length,24);
 let at=dataAt;header.writeBigUInt64LE(BigInt(at),28);at+=compressedEntries.length;header.writeBigUInt64LE(BigInt(at),36);
 const body=Buffer.alloc(dataAt-0x100);let offset=0x100;data.forEach(d=>{d.copy(body,offset-0x100);offset+=Math.ceil(d.length/16)*16;});
 return Buffer.concat([header,body,compressedEntries,compressedMeta]);
}
test('HashFS directory listing is read and vehicle files are enumerated',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'hvmp-hfs-')),file=join(directory,'mod.scs');
 try{
  await writeFile(file,buildHashFs({'':['/def'],'def':['/vehicle'],'def/vehicle':['/trailer_owned','vehicle.sii'],'def/vehicle/trailer_owned':['tfm.st3.sii']}));
  const archive=await HashFsArchive.open(file);
  try{assert.deepEqual((await archive.files('def/vehicle')).sort(),['def/vehicle/trailer_owned/tfm.st3.sii','def/vehicle/vehicle.sii']);assert.ok(archive.has('def'));assert.ok(!archive.has('nope'));}finally{await archive.close();}
  const indexed=await addonVehiclePaths([{path:file}]);
  assert.equal(indexed.complete,true);assert.ok(indexed.paths.has('/def/vehicle/trailer_owned/tfm.st3.sii'));
 }finally{await rm(directory,{recursive:true,force:true});}
});
test('policy built from the official list, add-ons and settings',async()=>{
 const lines=[],base={mode:'kick',game:'ets2',addons:{paths:new Set(),complete:true},log:m=>lines.push(m)};
 assert.equal(await buildVehiclePolicy({...base,mode:'off'}),null);
 assert.equal(await buildVehiclePolicy({...base,optionalMods:true}),null);
 assert.equal(await buildVehiclePolicy({...base,addons:{paths:new Set(),complete:false}}),null);
 const policy=await buildVehiclePolicy(base);
 assert.ok(policy);assert.equal(policy.unknown(part(['/def/vehicle/trailer_owned/tfm.st3/data.sii'])),'/def/vehicle/trailer_owned/tfm.st3/data.sii');
 const official=[...(await loadStockVehicles('ets2'))].find(p=>p.endsWith('/data.sii'));
 assert.equal(policy.unknown(part([official])),null);
 assert.ok((await loadStockVehicles('ats')).size>10000);
});
test('refusal is fatal and explains what to do',()=>{
 assert.ok(FATAL_REFUSALS.has('vehicle_not_allowed'));
 assert.match(describeRefusal({code:'vehicle_not_allowed',reason:'tfm.st3/data.sii'}),/mod this server does not provide.*tfm\.st3/);
});
import {noticePacket} from '../server/shared/notice.mjs';
import {refusalNotice} from '../server/shared/refusals.mjs';
test('in-game notice packet frames a short sanitized message',()=>{
 const packet=noticePacket('Kicked <b>now</b> é',7);
 assert.equal(packet.subarray(0,4).toString(),'HMN1');assert.equal(packet.readUInt32LE(4),1);assert.equal(packet.readUInt32LE(8),7);
 assert.equal(packet.readUInt32LE(12),packet.length-16);assert.equal(packet.subarray(16).toString('utf8'),'Kicked b now /b é');
 assert.equal(noticePacket('   '),null);
 assert.ok(noticePacket('x'.repeat(2000)).length<=16+256);
 const text=refusalNotice({code:'vehicle_not_allowed',reason:'/def/vehicle/trailer_owned/tfm.st3/data.sii'});
 assert.match(text,/removed from the server.*mod this server does not provide \(tfm\.st3\/data\.sii\)/);assert.ok(text.length<=200);
});
import net from 'node:net';
import {randomBytes} from 'node:crypto';
import {GAME_VERSION,readLines,send} from '../server/shared/protocol.mjs';
import {createRelay} from '../server/system/server.mjs';
import {appearanceChunks} from '../server/shared/appearance.mjs';

const truck=model=>({plate:'HVMP',accessories:[
 ...['data.sii','chassis/a.sii','cabin/a.sii','interior/a.sii','engine/a.sii','transmission/a.sii'].map(p=>({kind:1,path:`/def/vehicle/truck/${model}/${p}`})),
 {kind:4,path:`/def/vehicle/truck/${model}/paint_job/a.sii`,colors:Array(18).fill(0)}]});
async function sendTruck(port,mode,model){
 const roomKey=randomBytes(32).toString('hex');
 const policy={mode,unknown:a=>a.accessories.some(i=>i.path.includes('/modded.'))?'/def/vehicle/truck/modded.x/data.sii':null};
 const relay=await createRelay({host:'127.0.0.1',port:0,plaintext:true,roomKey,vehiclePolicy:policy,log:()=>{}});
 const socket=net.connect(relay.address.port,'127.0.0.1');socket.on('error',()=>{});
 const received=[];let welcomed;const ready=new Promise(r=>welcomed=r);
 readLines(socket,m=>{received.push(m);if(m.type==='welcome')welcomed();});
 socket.on('connect',()=>send(socket,{type:'join',protocol:1,name:'Mod'+Math.floor(Math.random()*1e6),gameVersion:GAME_VERSION,room:'HeavyMP',roomKey,capabilities:{vehicleConfiguration:1}}));
 await ready;for(const part of appearanceChunks(truck(model)))send(socket,part);
 await new Promise(r=>setTimeout(r,300));
 const alive=!socket.destroyed&&!socket.writableEnded;socket.destroy();await relay.close();
 return {received,alive};
}
test('kick removes a player whose truck is unknown, replace keeps the player and tells them',async()=>{
 const kicked=await sendTruck(0,'kick','modded.x');
 assert.ok(kicked.received.some(m=>m.type==='error'&&m.code==='vehicle_not_allowed'));
 const replaced=await sendTruck(0,'replace','modded.x');
 assert.ok(!replaced.received.some(m=>m.type==='error'));
 assert.ok(replaced.received.some(m=>m.type==='chat_message'&&/stock truck/.test(JSON.stringify(m))));
 const normal=await sendTruck(0,'kick','scania.s_2016');
 assert.ok(!normal.received.some(m=>m.type==='error'));
});
