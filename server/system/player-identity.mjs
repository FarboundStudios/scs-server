import {DatabaseSync} from 'node:sqlite';
import {identityHash} from './vtc.mjs';
import {verifyIdentity} from '../shared/identity.mjs';

export function signedIdentitiesSetting(value='false'){
 const normalized=String(value).trim().toLowerCase();
 if(['true','1'].includes(normalized))return true;if(['false','0',''].includes(normalized))return false;
 throw Error('REQUIRE_SIGNED_IDENTITIES must be true or false (1 or 0).');
}
const local=url=>['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);
/** Addresses players use, when the owner has set them. An empty list means that they are not known. */
export function publicAddresses(env,host,port){
 const list=[];for(const value of [env.MANAGER_PUBLIC_URL,host&&`https://${host.includes(':')?`[${host}]`:host}:${port}`]){
  try{const {origin}=new URL(value);if(!local(origin))list.push(origin);}catch{/* Not set. */}
 }
 return [...new Set(list)];
}

/**
 * Tells who a player is. Current clients sign every connection and never send a secret. Older ones send a token,
 * which any server they join could use in their name. The first time a player signs, the old fingerprint is linked
 * to the key, so staff, bans, missions and VTCs stay the same, and from then on the token alone is refused.
 */
export function createPlayerIdentities({database=':memory:',addresses=[],requireSigned=false,maxLinks=100000,now=Date.now}={}){
 const db=new DatabaseSync(database);db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS identity_links(previous TEXT PRIMARY KEY,fingerprint TEXT NOT NULL UNIQUE,at INTEGER NOT NULL);`);
 const byPrevious=db.prepare('SELECT fingerprint FROM identity_links WHERE previous=?'),byKey=db.prepare('SELECT previous FROM identity_links WHERE fingerprint=?');
 const insert=db.prepare('INSERT INTO identity_links VALUES(?,?,?)');let links=db.prepare('SELECT COUNT(*) n FROM identity_links').get().n;
 return {
  /** @returns {{code:string}|{ask:true}|{identity:string|null,key:string|null,previous:string|null,address:string|null,addressKnown:boolean}} */
  resolve(msg,nonce){
   if(msg.identityProof===undefined){
    const identity=identityHash(msg.identity);
    if(requireSigned||identity&&byPrevious.get(identity))return {code:'update_required'};
    return {identity,key:null,previous:null,address:null,addressKnown:true};
   }
   const proof=verifyIdentity(msg.identityProof,nonce);if(!proof)return {code:'identity_invalid'};
   const {fingerprint,previous,address}=proof;let identity=byKey.get(fingerprint)?.previous;
   // Links are never dropped to make room: without its link, an old token would work again.
   if(!identity&&previous&&!requireSigned&&links<maxLinks&&!byPrevious.get(previous)){
    if(msg.identity===undefined)return {ask:true};
    if(identityHash(msg.identity)!==previous)return {code:'identity_invalid'};
    insert.run(previous,fingerprint,now());links++;identity=previous;
   }
   return {identity:identity??fingerprint,key:fingerprint,previous,address,addressKnown:!addresses.length||local(address)||addresses.includes(address)};
  },
  close(){db.close();},
 };
}
