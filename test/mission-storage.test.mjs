import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createDispatcher} from '../server/system/dispatch.mjs';

const spec={title:'Convoy',source:'a.b',destination:'c.d',cargo:'cargo.pears',trailerDefinition:'trailer_def.box',unitsCount:1,distanceKm:10,visibility:'public'};
const driver=name=>({id:randomUUID(),name,identityHash:name,supportsMissions:true,socket:{destroyed:true}});

test('full mission storage makes room instead of refusing everybody',()=>{
 let at=1e12;const a=driver('a'),b=driver('b'),sessions=new Map([a,b].map(s=>[s.id,s])),d=createDispatcher({sessions,now:()=>at,maxMissions:10,maxEvents:20,maxRequests:15});
 const ask=(s,action,data)=>{at+=1000;return d.request(s,action,{...data,requestId:randomUUID()});};
 try{
  let driven=ask(a,'create',{spec});driven=ask(a,'prepared',{id:driven.id,revision:driven.revision,saveHash:'a'.repeat(64)});
  const gone=ask(a,'create',{spec});ask(a,'cancel',{id:gone.id,revision:gone.revision});
  const first=ask(a,'create',{spec});
  for(let i=0;i<7;i++)ask(a,'create',{spec});
  ask(b,'create',{spec});assert.throws(()=>d.request(a,'get',{id:gone.id}),/not found/);
  assert.equal(d.request(a,'get',{id:first.id}).id,first.id,'cancelled missions go first');
  for(let i=0;i<15;i++)ask(b,'create',{spec});
  assert.throws(()=>d.request(a,'get',{id:first.id}),/not found/);
  assert.equal(d.request(a,'get',{id:driven.id}).membership,'prepared','a delivery under way is kept');
  assert.ok(d.request(a,'list').outboxPending<=20);
 }finally{d.close();}
});
