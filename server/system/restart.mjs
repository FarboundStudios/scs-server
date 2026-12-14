// Restart the Manager on the files now on disk. The first process stays behind as
// a thin parent, so the hosting panel, systemd or the terminal keeps one stable PID.
import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';

export const RESTART_CODE=75;

export function startupEnvFile(path='.env'){
 try{return parseEnv(readFileSync(path,'utf8'));}catch{return {};}
}

// Values that came from .env are removed so the new process reads the file again,
// including settings saved since startup. Values set by the host are kept.
export function restartEnv(env,fileEnv,resume){
 const next={...env};
 for(const [key,value]of Object.entries(fileEnv))if(next[key]===value)delete next[key];
 next.HVMP_SHIM='1';
 next.HVMP_RESUME=JSON.stringify(resume);
 return next;
}

export async function superviseRestarts({script,fileEnv,resume=[],env=process.env,execArgv=process.execArgv,spawnImpl=spawn,signals=process}){
 for(;;){
  const child=spawnImpl(process.execPath,[...execArgv,script],{stdio:['inherit','inherit','inherit','ipc'],env:restartEnv(env,fileEnv,resume)});
  const forward=signal=>child.kill(signal);
  signals.on('SIGINT',forward);signals.on('SIGTERM',forward);
  child.on('message',message=>{if(message?.type==='hvmp-restart')resume=message.resume;});
  const code=await new Promise(done=>{child.once('error',()=>done(1));child.once('exit',value=>done(value??1));});
  signals.off('SIGINT',forward);signals.off('SIGTERM',forward);
  if(code!==RESTART_CODE)return code;
 }
}
