import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import {createRelay} from '../server/system/server.mjs';
import {clientAddress,createConnectionLimits} from '../server/system/connection-limits.mjs';

const pause=ms=>new Promise(r=>setTimeout(r,ms));

test('the visitor address comes from the nearest trusted proxy, never from the visitor',()=>{
 assert.equal(clientAddress('203.0.113.9'),'203.0.113.9');
 assert.equal(clientAddress('::ffff:203.0.113.9'),'203.0.113.9');
 assert.equal(clientAddress('203.0.113.9','198.51.100.1'),'203.0.113.9');
 assert.equal(clientAddress('127.0.0.1','198.51.100.1'),'198.51.100.1');
 assert.equal(clientAddress('127.0.0.1','192.0.2.66, 198.51.100.1'),'198.51.100.1');
 assert.equal(clientAddress('127.0.0.1','192.0.2.66, 198.51.100.1, 127.0.0.1'),'198.51.100.1');
 assert.equal(clientAddress('172.18.0.2','198.51.100.1'),'198.51.100.1');
 assert.equal(clientAddress('2001:db8:1:2:3::4'),clientAddress('2001:db8:1:2:ffff::9'));
 assert.notEqual(clientAddress('2001:db8:1:2::4'),clientAddress('2001:db8:1:3::4'));
 for(const [peer,forwarded] of [['127.0.0.1'],['192.168.1.20'],['127.0.0.1','nonsense'],['127.0.0.1','198.51.100.1, nonsense'],[undefined]])assert.equal(clientAddress(peer,forwarded),null);
});

test('connections per address are limited in number and in pace',()=>{
 let at=0;const limits=createConnectionLimits({limit:3,burst:5,refillMs:1000,now:()=>at});
 const open=[1,2,3].map(()=>limits.open('a'));assert.ok(open.every(Boolean));assert.equal(limits.open('a'),null);assert.ok(limits.open('b'));
 open[0]();open[0]();assert.ok(limits.open('a'));assert.equal(limits.open('a'),null);
 open[1]();const last=limits.open('a');assert.ok(last);last();assert.equal(limits.open('a'),null,'five in a burst');
 at=1000;assert.ok(limits.open('a'));
 for(let i=0;i<50;i++)assert.ok(limits.open(null));
 const off=createConnectionLimits({limit:0});for(let i=0;i<50;i++)assert.ok(off.open('a'));
 const many=createConnectionLimits({now:()=>at});for(let i=0;i<6000;i++)many.open('x'+i)();at+=60000;many.open('y');assert.ok(many.size<10);
});

test('one address behind a proxy cannot take every place on the server',async t=>{
 const relay=await createRelay({host:'127.0.0.1',port:0,maxPlayers:8,maxConnectionsPerAddress:3,log:()=>{}});t.after(()=>relay.close());
 const connect=address=>new Promise(resolve=>{const ws=new WebSocket('ws://127.0.0.1:'+relay.address.port+'/heavymp',{headers:address?{'X-Forwarded-For':address}:{}});ws.on('error',()=>{});ws.on('open',()=>resolve({ws,status:101}));ws.on('unexpected-response',(request,response)=>{resolve({ws,status:response.statusCode});request.destroy();});});
 const all=[];t.after(()=>all.forEach(c=>c.ws.terminate()));
 for(let i=0;i<5;i++)all.push(await connect('198.51.100.1'));
 assert.deepEqual(all.map(c=>c.status),[101,101,101,429,429]);assert.equal(relay.metrics.refusedConnections,2);
 all.push(await connect('198.51.100.2'));assert.equal(all.at(-1).status,101);
 all[0].ws.close();await pause(200);all.push(await connect('198.51.100.1'));assert.equal(all.at(-1).status,101);
 for(let i=0;i<5;i++){all.push(await connect());assert.equal(all.at(-1).status,101,'a proxy that does not say who it is for');}
});
