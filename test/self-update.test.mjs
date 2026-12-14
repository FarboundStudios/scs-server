import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ManagerUpdater} from '../server/system/manager/self-update.mjs';
import {restartEnv,superviseRestarts} from '../server/system/restart.mjs';
import {canUseManagerRoute,managerAccess} from '../server/system/manager/members.mjs';

const logs={audit:async()=>{},record(){}};
async function folder(t){
 const root=await mkdtemp(join(tmpdir(),'hvmp-self-update-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 await writeFile(join(root,'package.json'),JSON.stringify({version:'1.0.0'}));
 return root;
}

test('only owners may see or start an update',()=>{
 for(const method of ['GET','POST']){
  assert.equal(canUseManagerRoute(managerAccess('owner'),method,'update'),true);
  for(const role of ['admin','moderator','viewer'])assert(!canUseManagerRoute(managerAccess(role),method,'update'),role);
 }
});

test('Git checkouts are reported but never overwritten',async t=>{
 const root=await folder(t);await mkdir(join(root,'.git'));
 const updater=new ManagerUpdater({root,logs,restart(){},updateImpl:async()=>({status:'available',version:'2.0.0'})});
 const status=await updater.status();
 assert.deepEqual([status.blocked,status.available,status.latest],['git',true,'2.0.0']);
 await assert.rejects(updater.apply('owner'),/update_unsupported/);
});

test('an installed update restarts the Manager once, with the servers that were running',async t=>{
 const root=await folder(t);let resumed,release;const restarted=new Promise(done=>release=done);
 const updater=new ManagerUpdater({root,logs,running:()=>['main','second'],restart:ids=>{resumed=ids;release();},
  updateImpl:async()=>({status:'updated',version:'2.0.0',install:false,changed:[],backup:root})});
 assert.deepEqual(await updater.apply('owner'),{status:'restarting',version:'2.0.0'});
 await assert.rejects(updater.apply('owner'),/update_busy/);
 await restarted;assert.deepEqual(resumed,['main','second']);
});

test('failed dependency installation restores the previous files and does not restart',async t=>{
 const root=await folder(t),backup=join(root,'data','backup');await mkdir(backup,{recursive:true});
 await writeFile(join(backup,'package.json'),'old');await writeFile(join(root,'added.mjs'),'new');
 let installs=0;
 const updater=new ManagerUpdater({root,logs,restart:()=>assert.fail('restarted'),
  updateImpl:async()=>({status:'updated',version:'2.0.0',install:true,changed:['package.json','added.mjs'],backup}),
  installImpl:async()=>{if(++installs===1)throw Error('npm ci failed');}});
 await assert.rejects(updater.apply('owner'),/update_failed/);
 assert.equal(await readFile(join(root,'package.json'),'utf8'),'old');
 assert(!existsSync(join(root,'added.mjs')));assert.equal(updater.busy,false);assert.equal(installs,2);
});

test('.env values are reread after a restart, values from the host are kept',()=>{
 assert.deepEqual(restartEnv({TICK_HZ:'20',PORT:'9',PATH:'x'},{TICK_HZ:'20',PORT:'1'},['a']),
  {PORT:'9',PATH:'x',HVMP_SHIM:'1',HVMP_RESUME:'["a"]'});
});

test('the parent process respawns on restart requests and keeps the running list',async t=>{
 const root=await folder(t),script=join(root,'child.mjs'),seen=join(root,'seen.txt');
 await writeFile(script,`
  import {appendFileSync,readFileSync,existsSync} from 'node:fs';
  const file=${JSON.stringify(seen)},runs=existsSync(file)?readFileSync(file,'utf8').trim().split('\\n').length:0;
  appendFileSync(file,process.env.HVMP_RESUME+'\\n');
  if(runs===0)process.send({type:'hvmp-restart',resume:['again']},()=>process.exit(75));
  else process.exit(3);
 `);
 assert.equal(await superviseRestarts({script,fileEnv:{},resume:['first'],execArgv:[]}),3);
 assert.deepEqual((await readFile(seen,'utf8')).trim().split('\n'),['["first"]','["again"]']);
});

test('every role can read the changelog, shipped with the release notes of this version',async()=>{
 for(const role of ['owner','administrator','operator','moderator','viewer'])assert.equal(canUseManagerRoute(managerAccess(role),'GET','changelog'),true,role);
 const {changelogMarkup}=await import('../server/system/manager/assets/changelog-view.mjs');
 const [markdown,manifest]=await Promise.all(['../CHANGELOG.md','../package.json'].map(path=>readFile(new URL(path,import.meta.url),'utf8')));
 const {version}=JSON.parse(manifest),html=changelogMarkup(markdown,version);
 assert(markdown.includes('## '+version+' '));assert(html.includes('Installed on this server'));assert(!html.includes('<script'));
});
