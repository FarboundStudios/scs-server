// One-click update from the Server Manager, on top of server/scripts/update.mjs.
import {existsSync} from 'node:fs';
import {copyFile,readFile,rm} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {update} from '../../scripts/update.mjs';

const installDependencies=root=>new Promise((done,fail)=>{
 const child=spawn('npm ci --omit=dev',{cwd:root,shell:true,stdio:'inherit'});
 child.once('error',fail);
 child.once('exit',code=>code===0?done():fail(Error('npm ci failed')));
});

export class ManagerUpdater{
 constructor({root,logs,running=()=>[],restart=null,updateImpl=update,installImpl=installDependencies,exists=existsSync}){
  Object.assign(this,{root,logs,running,restart,updateImpl,installImpl,exists,busy:false});
 }
 // Git checkouts and containers are updated by their own tooling.
 blocked(){
  if(this.exists(join(this.root,'.git')))return 'git';
  if(this.exists('/.dockerenv'))return 'docker';
  return this.restart?null:'unavailable';
 }
 async status(){
  const current=JSON.parse(await readFile(join(this.root,'package.json'),'utf8')).version;
  const result={current,latest:null,available:false,blocked:this.blocked(),busy:this.busy,error:null};
  try{
   const found=await this.updateImpl({root:this.root,checkOnly:true,log:()=>{}});
   result.latest=found.version;result.available=found.status==='available';
  }catch{result.error='update_check_failed';}
  return result;
 }
 async apply(actor){
  if(this.busy)throw Error('update_busy');
  if(this.blocked())throw Error('update_unsupported');
  this.busy=true;
  try{
   await this.logs.audit(actor,'manager.update');
   const result=await this.updateImpl({root:this.root,log:line=>this.logs.record(line,'info','manager')});
   if(result.status!=='updated'){this.busy=false;return {status:result.status,version:result.version};}
   if(result.install){
    try{await this.installImpl(this.root);}
    catch(error){await this.rollback(result);await this.installImpl(this.root).catch(()=>{});throw error;}
   }
   const resume=this.running();
   this.logs.record('Update to '+result.version+' installed. Restarting the Server Manager.','info','manager');
   // Leave time for the answer to reach the browser.
   setTimeout(()=>this.restart(resume),750);
   return {status:'restarting',version:result.version};
  }catch(error){
   this.busy=false;
   this.logs.record('Update failed: '+error.message,'error','manager');
   throw error.message==='update_busy'?error:Error('update_failed');
  }
 }
 async rollback({backup,changed}){
  for(const path of changed){
   const saved=join(backup,path),target=join(this.root,path);
   await (this.exists(saved)?copyFile(saved,target):rm(target,{force:true}));
  }
 }
}
