import {createServer} from 'node:http';
import {createHash,randomBytes} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const PASS=/^[\w.-]{1,80}$/;
/** The pass one server gave this player after a Steam sign-in. Each server has its own file and only ever receives its own pass. */
export async function steamPass(directory,server,identity){
 const folder=directory&&join(directory,'steam-passes'),file=folder&&join(folder,createHash('sha256').update(server+'\n'+identity).digest('hex').slice(0,32)+'.json');
 let pass=null;
 if(file)try{const saved=JSON.parse(await readFile(file,'utf8')).pass;if(PASS.test(saved))pass=saved;}catch{/* No usable pass: the server asks for a sign-in. */}
 return {
  get:()=>pass,
  async save(value){
   if(typeof value!=='string'||!PASS.test(value))return;pass=value;
   if(file)try{await mkdir(folder,{recursive:true});await writeFile(file,JSON.stringify({server,pass})+'\n',{mode:0o600});}catch(error){console.error('Steam pass not saved: '+error.message);}
  },
 };
}

/**
 * Steam sign-in for the client without a launcher. Steam sends the player back to an address of this PC that is open
 * only for this sign-in, and that names the server the answer is for.
 * @returns {Promise<Record<string,string>>} What Steam signed. Only the server can tell whether it is true.
 */
export function steamSignIn(server,{open,timeoutMs=180000}){
 return new Promise((resolve,reject)=>{
  const state=randomBytes(16).toString('hex');let returnTo;
  const listener=createServer((request,response)=>{
   const url=URL.parse(request.url,returnTo),answer=url&&Object.fromEntries(url.searchParams);
   const valid=request.method==='GET'&&url?.pathname==='/callback'&&answer.state===state&&answer['openid.return_to']===returnTo;
   response.writeHead(valid?200:404,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'});
   response.end(valid?'You can close this page and go back to the game.':'Not found.');
   if(valid)finish(()=>answer['openid.mode']==='id_res'?resolve(answer):reject(Error('Steam sign-in cancelled.')));
  });
  const finish=done=>{clearTimeout(timer);listener.close();listener.closeIdleConnections();done();};
  const timer=setTimeout(()=>finish(()=>reject(Error('Steam sign-in timed out.'))),timeoutMs);
  listener.on('error',error=>finish(()=>reject(error)));
  listener.listen(0,'127.0.0.1',()=>{
   const realm='http://127.0.0.1:'+listener.address().port,ns='http://specs.openid.net/auth/2.0';
   returnTo=realm+'/callback?'+new URLSearchParams({state,server});
   open('https://steamcommunity.com/openid/login?'+new URLSearchParams({'openid.ns':ns,'openid.mode':'checkid_setup','openid.return_to':returnTo,'openid.realm':realm,'openid.identity':ns+'/identifier_select','openid.claimed_id':ns+'/identifier_select'}));
  });
 });
}
