import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {isIP} from 'node:net';
import {join} from 'node:path';
import {confirmSteamAnswer} from './steam-openid.mjs';
import {managerOrigin} from './manager/config.mjs';

export const PASS_DAYS=30;
const PASS=/^1\.(\d{17})\.(\d{10})\.([A-Za-z0-9_-]{43})$/;
// Questions this server may send to Steam: a burst, then a steady rate. Passes need none.
const ASK_BURST=30,ASK_PER_SECOND=2;

/**
 * Knows which Steam account a player owns, and only from a proof checked here:
 * - an answer: what Steam signed after the player signed in with it in a browser. It names this server and counts once.
 * - a pass: what this server gives in exchange, so the player can come back without the browser. It is tied to the player's
 *   local identity and expires after PASS_DAYS.
 * @param {{origins:string[],key:Buffer,now?:()=>number,fetchImpl?:typeof fetch,log?:(text:string)=>void}} options
 */
export function createSteamAccounts({origins,key,now=Date.now,fetchImpl=fetch,log=()=>{}}){
 const nonces=new Map();let questions=ASK_BURST,refilledAt=now(),reportedAt=-Infinity;
 const seal=(steamId,expires,identity)=>createHmac('sha256',key).update(steamId+'.'+expires+'.'+identity).digest();
 // The launcher receives the answer on the player's own PC and names there the server it is for. Steam signs that address.
 function acceptsReturnTo(address){
  const url=URL.parse(address);
  if(url?.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.pathname!=='/callback')return false;
  const named=url.searchParams.getAll('server');
  if(named.length===1&&origins.includes(named[0]))return true;
  const other=URL.parse(named[0]??'')?.origin;
  if(other&&now()-reportedAt>60000){reportedAt=now();log('Steam sign-in failed: the player connected to '+other.slice(0,200)+', but the address of this server is '+origins.join(' or ')+'. Check MANAGER_PUBLIC_URL and PUBLIC_HOST.');}
  return false;
 }
 function ask(url,options){
  const time=now();questions=Math.min(ASK_BURST,questions+Math.max(0,time-refilledAt)/1000*ASK_PER_SECOND);refilledAt=time;
  if(questions<1)throw Error('auth_busy');questions--;
  return fetchImpl(url,options);
 }
 return {
  pass(steamId,identity){const expires=Math.floor(now()/1000)+PASS_DAYS*86400;return '1.'+steamId+'.'+expires+'.'+seal(steamId,expires,identity).toString('base64url');},
  /** @returns {string|null} The SteamID64 of a valid pass. */
  read(pass,identity){
   const match=identity&&typeof pass==='string'&&pass.length<=80?PASS.exec(pass):null;
   if(!match||!timingSafeEqual(Buffer.from(match[3],'base64url'),seal(match[1],match[2],identity)))return null;
   return Number(match[2])*1000>now()?match[1]:null;
  },
  /** @returns {Promise<{steamId:string}|{code:string}>} The account, or the reason to refuse the player. */
  async confirm(answer){
   for(const [nonce,expires]of nonces)if(expires<now())nonces.delete(nonce);
   try{
    const fields=answer&&typeof answer==='object'&&!Array.isArray(answer)?Object.entries(answer).filter(([name])=>name.startsWith('openid.')):[];
    if(fields.length>20||fields.some(([,value])=>typeof value!=='string'))throw Error('invalid_assertion');
    return {steamId:await confirmSteamAnswer(new URLSearchParams(fields),{acceptsReturnTo,nonces,now,fetchImpl:ask})};
   }catch(error){
    return {code:error.message==='auth_busy'?'server_busy':['invalid_assertion','invalid_nonce'].includes(error.message)?'steam_refused':'steam_unavailable'};
   }
  },
 };
}

/** Addresses players may use for this server. An answer Steam signed for any other address is refused. */
export function steamOrigins({MANAGER_PUBLIC_URL:manager},host,port){
 const list=[];
 if(manager)list.push(managerOrigin(manager));
 if(host!=='localhost')list.push(new URL('https://'+(isIP(host)===6?'['+host+']':host)+':'+port).origin);
 if(!list.length)throw Error('STEAM_REQUIRED needs the public address of this server in MANAGER_PUBLIC_URL or PUBLIC_HOST.');
 return [...new Set(list)];
}

/** Seals the passes. It stays in the data folder of this server and is not part of its backups. */
export async function steamPassKey(directory){
 const file=join(directory,'steam-pass.key');
 await writeFile(file,randomBytes(32).toString('hex')+'\n',{flag:'wx',mode:0o600}).catch(error=>{if(error.code!=='EEXIST')throw error;});
 const key=(await readFile(file,'utf8')).trim();
 if(!/^[a-f0-9]{64}$/.test(key))throw Error('steam-pass.key is damaged. Delete it and start again: players will sign in with Steam once more.');
 return Buffer.from(key,'hex');
}
