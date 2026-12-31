import {createHash,timingSafeEqual} from 'node:crypto';

export function staffOnlySetting(value=false,name='STAFF_ONLY'){
 if(typeof value==='boolean')return value;
 if(typeof value==='string'){
  const normalized=value.trim().toLowerCase();
  if(normalized==='true'||normalized==='1')return true;
  if(normalized==='false'||normalized==='0')return false;
 }
 throw Error(name+' must be true or false (1 or 0).');
}

// Who may use a chat command such as /time, /weather or /fix.
// all: every player (default), staff: local staff only, off: nobody.
export function commandSetting(value,key){
 const v=String(value??'all').trim().toLowerCase();
 if(v==='off'||v==='staff'||v==='all')return v;
 throw Error(key+' must be off, staff or all.');
}

function fingerprints(value,key,limit){
 const list=value.split(/[\s,]+/).map(token=>token.toLowerCase()).filter(Boolean);
 if(list.length>limit||list.some(token=>!/^[a-f0-9]{64}$/.test(token)))throw Error(key+' must contain up to '+limit+' client fingerprints.');
 return [...new Set(list)];
}
export const staffIdentities=(value='')=>fingerprints(value,'STAFF_IDENTITIES',100);
export const allowedPlayers=(value='')=>fingerprints(value,'ALLOWED_PLAYERS',200);

// What the Manager shows instead of the password. It can never be a password itself.
export const PASSWORD_MASK='••••••••';
export function serverPassword(value=''){
 const password=value.trim().normalize('NFC');
 // Characters with a meaning in a .env file are refused so the saved line needs no quoting.
 if(password&&!/^[^\s\p{Cc}'"`#\\•]{6,64}$/u.test(password))throw Error('SERVER_PASSWORD must have 6 to 64 characters, without spaces, quotes, # or \\.');
 return password;
}

const digest=text=>createHash('sha256').update(text.normalize('NFC')).digest();
const MAX_WRONG_PASSWORDS=60,MAX_KNOWN_PLAYERS=5000;
/**
 * Decides who may join, apart from staff, who always may. With neither a password nor a list, everybody may.
 * Otherwise a player needs one of them: a place on the list, or the password.
 */
export function createAdmission({password='',players='',now=()=>performance.now()}={}){
 const secret=serverPassword(password),expected=secret?digest(secret):null;
 const listed=new Set(allowedPlayers(players)),known=new Set();
 let attempts=MAX_WRONG_PASSWORDS,at=now();
 return {
  passwordRequired:expected!==null,
  listOnly:expected===null&&listed.size>0,
  /**
   * @param {(string|null)[]} [proven] Every fingerprint that is proven to be the player's, for the list.
   * @returns {{code:string,reason?:string}|null} null when the player may join.
   */
  refuse(msg,identity,proven=[identity]){
   if((!expected&&!listed.size)||proven.some(id=>listed.has(id)))return null;
   // Clients that predate these codes would retry them for ever, so they get one they already stop on.
   const informed=msg.capabilities?.serverPassword===1;
   if(!expected)return informed?{code:'not_listed',reason:identity??undefined}:{code:'access_denied'};
   if(typeof msg.password!=='string'||!msg.password)return {code:informed?'password_required':'update_required'};
   // One budget for the whole server: behind a reverse proxy every player has the same address.
   // Players who already gave the right password keep joining while somebody else uses it up.
   const trusted=known.has(identity),time=now();
   attempts=Math.min(MAX_WRONG_PASSWORDS,attempts+(time-at)/1000);at=time;
   if(!trusted&&attempts<1)return {code:'password_attempts'};
   if(!timingSafeEqual(digest(msg.password),expected)){if(!trusted)attempts--;return {code:'password_wrong'};}
   if(identity&&!trusted){if(known.size>=MAX_KNOWN_PLAYERS)known.delete(known.values().next().value);known.add(identity);}
   return null;
  },
 };
}
