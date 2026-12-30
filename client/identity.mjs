import {mkdir,readFile,writeFile,rename,readdir,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {createIdentityKey,keyFingerprint,signIdentity,tokenFingerprint} from '../server/shared/identity.mjs';

const FILE='player-identity.json',secret=value=>/^[a-f0-9]{64}$/.test(value);
const folder=text=>createHash('sha256').update(text).digest('hex').slice(0,32);
async function read(file){
 let value;try{value=JSON.parse(await readFile(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}
 if(!secret(value?.token)||value.version===2&&(!secret(value.key)||!secret(value.secret)))throw Error('Invalid local HeavyMP identity.');
 return value;
}
// Older versions kept one token for every player name, so a new name was a new player.
// The one of the current name is kept, or else the latest, unless another account already has it.
async function olderToken(root,name){
 const found=[],taken=new Set();
 for(const entry of await readdir(root)){
  const file=join(root,entry,FILE),value=await read(file).catch(()=>null);if(!value)continue;
  if(value.version===2)taken.add(value.token);else found.push({token:value.token,mine:entry===folder(name.normalize('NFC').toLowerCase()),at:(await stat(file)).mtimeMs});
 }
 return found.filter(item=>!taken.has(item.token)).sort((a,b)=>b.mine-a.mine||b.at-a.at)[0]?.token??null;
}
async function load(directory,name,account){
 const root=join(directory,'identities'),own=join(root,folder('account:'+account)),file=join(own,FILE);await mkdir(root,{recursive:true});
 const current=await read(file);if(current)return {file,value:current};
 // The first account to sign in keeps the identity made before the launcher gave one.
 if(account&&await read(join(root,folder('account:'),FILE))){
  await rename(join(root,folder('account:')),own).catch(error=>{if(!['ENOENT','EEXIST','ENOTEMPTY','EPERM'].includes(error.code))throw error;});
  const moved=await read(file);if(moved)return {file,value:moved};
 }
 const token=await olderToken(root,name),value={version:2,...createIdentityKey(),token:token??randomBytes(32).toString('hex'),tokenUsed:token!==null};
 await mkdir(own,{recursive:true});
 try{await writeFile(file,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});return {file,value};}
 catch(error){if(error.code!=='EEXIST')throw error;return {file,value:await read(file)};}
}
/**
 * The identity of the player on this computer: one for each account, whatever name they use. `account` is any text
 * that doesn't change, such as a SteamID; without it, everybody on this computer is the same player.
 */
export async function playerIdentity(directory,name='default',account=''){
 const {file,value}=directory?await load(directory,name,String(account??'')):{value:{...createIdentityKey(),token:randomBytes(32).toString('hex'),tokenUsed:false}};
 const previous=tokenFingerprint(value.token),known=address=>value.tokenUsed||value.tokenSentTo?.includes(address)===true;
 return {
  fingerprint:keyFingerprint(value.key),previous,
  /**
   * For servers that ask for a signature. It mentions the old fingerprint only if this server may know it: the player
   * is from before keys, or joined there with the token. Any other server would take them for somebody else.
   */
  prove:(nonce,address)=>signIdentity(value,{nonce,address,previous:known(address)?previous:null}),
  /** For older servers, and once for each updated server that has to link the old fingerprint. */
  token(address){
   if(!known(address)){value.tokenSentTo=[...value.tokenSentTo??[],address].slice(-1000);if(file)void writeFile(file,JSON.stringify(value)+'\n',{mode:0o600}).catch(error=>console.error('Player identity: '+error.message));}
   return value.token;
  },
 };
}
