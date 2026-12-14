import test from 'node:test';
import assert from 'node:assert/strict';
import {devToolsSetting,devToolsAllowed,devToolsPacket} from '../server/shared/dev-tools.mjs';

test('console and developer keys are blocked unless the server allows them',()=>{
 assert.equal(devToolsSetting(undefined),'off');
 assert.equal(devToolsAllowed('off',true),false);
 assert.equal(devToolsAllowed('staff',false),false);
 assert.equal(devToolsAllowed('staff',true),true);
 assert.equal(devToolsAllowed(devToolsSetting(' ALL '),false),true);
 assert.throws(()=>devToolsSetting('yes'),/DEV_TOOLS/);
});

test('the plugin packet distinguishes no server, allowed and blocked',()=>{
 for(const [allowed,mode] of [[null,0],[true,1],[false,2]]){
  const b=devToolsPacket(allowed,7);
  assert.equal(b.length,16);assert.equal(b.toString('latin1',0,4),'HMK1');
  assert.equal(b.readUInt32LE(4),1);assert.equal(b.readUInt32LE(8),mode);assert.equal(b.readUInt32LE(12),7);
 }
});
