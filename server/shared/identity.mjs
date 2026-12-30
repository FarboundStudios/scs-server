import {createHash,createPrivateKey,createPublicKey,generateKeyPairSync,sign,verify} from 'node:crypto';

/** Response header of the WebSocket upgrade: a random text the player signs, new for every connection. */
export const IDENTITY_HEADER='x-heavymp-identity';
export const validNonce=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const hex=(value,length)=>typeof value==='string'&&value.length===length&&/^[a-f0-9]+$/.test(value);
const base64url=value=>Buffer.from(value,'hex').toString('base64url');
// The prefix keeps a public key from ever having the fingerprint of an old token.
/** How servers up to 1.1.4 know a player. The same as identityHash in server/system/vtc.mjs. */
export const tokenFingerprint=token=>createHash('sha256').update(token).digest('hex');
export const keyFingerprint=key=>createHash('sha256').update('heavymp-identity-key:'+key).digest('hex');
// The address is signed too, so an answer given to one server is worth nothing in another.
const text=({nonce,address,previous})=>Buffer.from(['HeavyMP identity v1',nonce,address,previous??''].join('\n'));

export function createIdentityKey(){
 const {d,x}=generateKeyPairSync('ed25519').privateKey.export({format:'jwk'});
 return {key:Buffer.from(x,'base64url').toString('hex'),secret:Buffer.from(d,'base64url').toString('hex')};
}
export function signIdentity({key,secret},{nonce,address,previous=null}){
 const privateKey=createPrivateKey({key:{kty:'OKP',crv:'Ed25519',x:base64url(key),d:base64url(secret)},format:'jwk'});
 return {key,address,previous,signature:sign(null,text({nonce,address,previous}),privateKey).toString('hex')};
}
/** @returns {{fingerprint:string,address:string,previous:string|null}|null} null unless the player signed this very connection. */
export function verifyIdentity(proof,nonce){
 if(!validNonce(nonce)||!proof||typeof proof!=='object'||!hex(proof.key,64)||!hex(proof.signature,128)||(proof.previous!==null&&!hex(proof.previous,64)))return null;
 const {key,address,previous}=proof;if(typeof address!=='string'||address.length>300)return null;
 try{
  if(new URL(address).origin!==address)return null;
  if(!verify(null,text({nonce,address,previous}),createPublicKey({key:{kty:'OKP',crv:'Ed25519',x:base64url(key)},format:'jwk'}),Buffer.from(proof.signature,'hex')))return null;
 }catch{return null;}
 return {fingerprint:keyFingerprint(key),address,previous};
}
