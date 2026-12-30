// Checks an answer of the Steam sign-in (OpenID 2.0) and has Steam itself confirm it.
// The Manager uses it for its administrators and the game server for its players.
export const PROVIDER='https://steamcommunity.com/openid/login',NS='http://specs.openid.net/auth/2.0';
const WINDOW_MS=600000,MAX_NONCES=2048;
const SIGNED=['op_endpoint','claimed_id','identity','return_to','response_nonce','assoc_handle'];
/**
 * @param {URLSearchParams} p What Steam added to the return address.
 * @param {{acceptsReturnTo:(address:string)=>boolean,nonces:Map<string,number>,now?:()=>number,fetchImpl?:typeof fetch}} options
 *   `nonces` remembers the answers already used, with the time they expire. The caller removes the expired ones.
 * @returns {Promise<string>} The SteamID64 confirmed by Steam.
 */
export async function confirmSteamAnswer(p,{acceptsReturnTo,nonces,now=Date.now,fetchImpl=fetch}){
 for(const k of p.keys())if(p.getAll(k).length!==1)throw Error('invalid_assertion');
 const claim=p.get('openid.claimed_id'),identity=p.get('openid.identity'),id=/^https:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/.exec(claim??'')?.[1];
 const signed=new Set((p.get('openid.signed')??'').split(','));
 if(p.get('openid.ns')!==NS||p.get('openid.mode')!=='id_res'||p.get('openid.op_endpoint')!==PROVIDER||!id||identity!==claim||!acceptsReturnTo(p.get('openid.return_to')??'')||!SIGNED.every(k=>signed.has(k)))throw Error('invalid_assertion');
 const nonce=p.get('openid.response_nonce')??'',stamp=Date.parse(nonce.slice(0,20));if(nonce.length>255||!Number.isFinite(stamp)||Math.abs(now()-stamp)>WINDOW_MS||nonces.has(nonce))throw Error('invalid_nonce');
 const body=new URLSearchParams();for(const [k,v]of p)if(k.startsWith('openid.')){if(v.length>2048)throw Error('invalid_assertion');body.set(k,v);}body.set('openid.mode','check_authentication');if(body.toString().length>16384)throw Error('invalid_assertion');
 if(nonces.size>=MAX_NONCES)throw Error('auth_busy');
 // Taken before asking, so the same answer cannot be used twice at once, and released if Steam does not confirm it.
 nonces.set(nonce,stamp+WINDOW_MS);let confirmed=false;
 try{
  const response=await fetchImpl(PROVIDER,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),headers:{'content-type':'application/x-www-form-urlencoded'},body:body.toString()});
  if(!response.ok){await response.body?.cancel();throw Error('steam_unavailable');}
  let text='';for await(const b of response.body){text+=Buffer.from(b).toString('utf8');if(text.length>4096)throw Error('invalid_assertion');}if(!/^is_valid:true\r?$/m.test(text))throw Error('invalid_assertion');
  confirmed=true;return id;
 }finally{if(!confirmed)nonces.delete(nonce);}
}
