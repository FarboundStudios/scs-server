import {normalizeAnnouncement} from './announcements.mjs';
import {MAX_RULE_MS} from './manager/moderation.mjs';

// Local API for a hosting panel or a bot on the same machine. The contract is
// docs/operator-api.md: inside /v1/, add fields and routes but never change one.
const MAX_BODY=4096,PER_SECOND=20,BURST=40;
const fingerprintFormat=/^[a-f0-9]{64}$/,sessionFormat=/^[a-f0-9-]{36}$/;
const ERRORS={
 origin_refused:[403,'Web pages cannot use this API.'],
 unauthorized:[401,'Send the token of this server as "Authorization: Bearer <token>".'],
 not_found:[404,'There is no such request.'],
 method_not_allowed:[405,'This request uses another method. See the Allow header.'],
 rate_limited:[429,'Too many requests. Wait a second.'],
 body_too_large:[413,`The body is limited to ${MAX_BODY} bytes.`],
 invalid_json:[400,'The body must be a JSON object in UTF-8.'],
 invalid_message:[400,'"message" must have 1 to 240 characters, without control characters.'],
 invalid_reason:[400,'"reason" must have 1 to 160 characters, without control characters.'],
 invalid_player:[400,'"player" must be the id or the fingerprint of a player.'],
 invalid_fingerprint:[400,'The fingerprint must have 64 lowercase hexadecimal characters.'],
 invalid_until:[400,'"until" must be a future time in milliseconds since 1970, at most ten years ahead.'],
 invalid_limit:[400,'"limit" is out of range.'],
 invalid_offset:[400,'"offset" is out of range.'],
 invalid_cursor:[400,'"after" must be a "next" value from an earlier reply.'],
 cursor_lost:[410,'The deliveries were replaced since that "next" value. Read them again without "after".'],
 player_not_found:[404,'That player is not connected.'],
 rules_full:[409,'This server already has 1000 bans and mutes.'],
 busy:[409,'The Manager is busy with another operation. Try again shortly.'],
 rules_unavailable:[503,'Bans and mutes cannot be read or saved now. See the server log.'],
 internal_error:[500,'The request failed. See the server log.'],
};
const refuse=code=>{throw Object.assign(Error(code),{refusal:code});};

export function operatorSettings(env=process.env){
 const token=env.OPERATOR_API_TOKEN?.trim()||undefined,port=Number(env.OPERATOR_API_PORT?.trim()||0);
 if(token!==undefined&&!fingerprintFormat.test(token))throw Error('OPERATOR_API_TOKEN must have 64 lowercase hexadecimal characters, such as the output of "openssl rand -hex 32".');
 if(!Number.isInteger(port)||port<0||port>65535)throw Error('OPERATOR_API_PORT must be a port number, or 0 for any free port.');
 return {token,port};
}

function readBody(req){return new Promise((resolve,reject)=>{
 const chunks=[];let size=0;
 req.on('data',chunk=>{size+=chunk.length;if(size>MAX_BODY)reject(Object.assign(Error('body_too_large'),{refusal:'body_too_large'}));else chunks.push(chunk);});
 req.on('end',()=>resolve(Buffer.concat(chunks)));req.on('error',reject);
});}
async function readObject(req){
 if(Number(req.headers['content-length']??0)>MAX_BODY)refuse('body_too_large');
 const bytes=await readBody(req);let data;
 try{data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{refuse('invalid_json');}
 if(!data||typeof data!=='object'||Array.isArray(data))refuse('invalid_json');
 return data;
}
function wholeNumber(query,name,fallback,min,max){
 const value=query.get(name);if(value===null)return fallback;
 if(!/^\d{1,9}$/.test(value)||Number(value)<min||Number(value)>max)refuse('invalid_'+name);
 return Number(value);
}
function readReason({reason}){
 if(typeof reason!=='string'||/[\u0000-\u001f\u007f]/.test(reason))refuse('invalid_reason');
 const text=reason.normalize('NFC').trim();if(!text||text.length>160)refuse('invalid_reason');
 return text;
}

// `rules` is the owner of bans and mutes (operator-rules.mjs), or null.
export function createOperatorApi(relay,{rules=null,server={},log=()=>{},now=Date.now}={}){
 const note=log.info??log,complain=log.error??log;
 let tokens=BURST,filledAt=performance.now(),changes=Promise.resolve();
 function takeToken(){const at=performance.now();tokens=Math.min(BURST,tokens+(at-filledAt)*PER_SECOND/1000);filledAt=at;if(tokens<1)refuse('rate_limited');tokens--;}

 function status(){
  const {health}=relay.managerSnapshot({includePlayers:false});
  return {
   server:{id:server.id??null,name:server.name??null,version:health.version,game:health.game,gameVersion:health.gameVersion,protocol:health.protocol,startedAt:server.startedAt??null,managed:server.managed===true},
   map:health.map,players:health.players,maxPlayers:health.maxPlayers,staffOnly:health.staffOnly,
   load:{tickHz:health.tickHz,tickMs:Math.round(health.metrics.lastTickMs*100)/100,eventLoopP95Ms:health.metrics.eventLoopP95Ms},
  };
 }
 function players(query){
  const offset=wholeNumber(query,'offset',0,0,100000),limit=wholeNumber(query,'limit',100,1,500),all=relay.managerSnapshot().players,time=now();
  return {count:all.length,offset,limit,players:all.slice(offset,offset+limit).map(p=>({
   id:p.id,fingerprint:p.identity,steamId:p.steamId??null,name:p.name,pingMs:p.pingMs,inGame:p.inGame,position:p.position,
   truck:p.truck?.brand||p.truck?.model?{brand:p.truck.brand,model:p.truck.model,plate:p.truck.plate}:null,
   trailers:p.trailerCount,connectedAt:p.connectedAt,mutedUntil:p.mutedUntil>time?p.mutedUntil:null,
  }))};
 }
 function deliveries(query){return relay.deliveries({after:query.get('after')??'',limit:wholeNumber(query,'limit',100,1,200)});}
 function announce({message}){
  const text=normalizeAnnouncement(message)??refuse('invalid_message'),result=relay.announce(text);
  note('Operator API: announcement sent.');
  return {recipients:result.recipients};
 }
 const moderate=action=>data=>{
  const {player}=data,byFingerprint=fingerprintFormat.test(player);
  if(typeof player!=='string'||!byFingerprint&&!sessionFormat.test(player))refuse('invalid_player');
  const reason=readReason(data),result=relay.managerModerate({...(byFingerprint?{identity:player}:{playerId:player}),action,reason});
  if(!result.ok)refuse('player_not_found');
  note(`Operator API: ${action} ${player.slice(0,8)} (${reason})`);
  return {};
 };

 async function askRules(work){
  if(!rules)refuse('rules_unavailable');
  try{return await work();}catch(error){
   const known={operation_busy:'busy',moderation_limit:'rules_full'}[error.message];
   if(!known)complain('Operator API: bans and mutes unavailable: '+error.message);
   refuse(known??'rules_unavailable');
  }
 }
 // Requests that arrive together wait for each other. Only another operation in
 // the Manager can make one answer "busy".
 function change(data){const result=changes.then(()=>askRules(()=>rules.change(data)));changes=result.catch(()=>{});return result;}
 const view=rule=>({fingerprint:rule.identity??null,steamId:rule.steamId??null,until:rule.until,reason:rule.reason,createdAt:rule.createdAt?Date.parse(rule.createdAt):null,by:rule.actor??null});
 const list=kind=>async()=>({[kind+'s']:(await askRules(()=>rules.list())).filter(rule=>rule.kind===kind).map(view)});
 const add=kind=>async data=>{
  const {fingerprint,until}=data,time=now();
  if(typeof fingerprint!=='string'||!fingerprintFormat.test(fingerprint))refuse('invalid_fingerprint');
  if(!Number.isSafeInteger(until)||until<=time||until>time+MAX_RULE_MS)refuse('invalid_until');
  // Where players sign in with Steam, a rule for a connected player also covers their account.
  const steamId=relay.managerSnapshot().players.find(p=>p.identity===fingerprint)?.steamId??null;
  const reason=readReason(data),result=await change({identity:fingerprint,steamId,kind,until,reason});
  note(`Operator API: ${kind} ${fingerprint.slice(0,8)} until ${new Date(until).toISOString()} (${reason})`);
  return {[kind]:view(result.rule),applied:result.applied};
 };
 const lift=(kind,fingerprint)=>async()=>{
  if(!fingerprintFormat.test(fingerprint))refuse('invalid_fingerprint');
  const result=await change({identity:fingerprint,kind,until:null});
  if(result.changed)note(`Operator API: ${kind} lifted ${fingerprint.slice(0,8)}`);
  return {removed:result.changed,applied:result.applied};
 };

 const routes={
  '/v1/status':{GET:status},'/v1/players':{GET:players},'/v1/deliveries':{GET:deliveries},
  '/v1/announce':{POST:announce},'/v1/warn':{POST:moderate('warn')},'/v1/kick':{POST:moderate('kick')},
  '/v1/bans':{GET:list('ban'),POST:add('ban')},'/v1/mutes':{GET:list('mute'),POST:add('mute')},
 };
 function route(path){
  const rule=/^\/v1\/(ban|mute)s\/([^/]+)$/.exec(path);
  return rule?{DELETE:lift(rule[1],rule[2])}:Object.hasOwn(routes,path)?routes[path]:refuse('not_found');
 }

 // The caller has compared the token: `authorized` is the outcome.
 return async function handle(req,res,authorized){
  const headers={'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'};
  let code=200,body;
  try{
   if(req.headers.origin!==undefined)refuse('origin_refused');
   if(!authorized)refuse('unauthorized');
   takeToken();
   const at=req.url.indexOf('?'),methods=route(at<0?req.url:req.url.slice(0,at));
   if(!Object.hasOwn(methods,req.method)){headers.allow=Object.keys(methods).join(', ');refuse('method_not_allowed');}
   const input=req.method==='POST'?await readObject(req):new URLSearchParams(at<0?'':req.url.slice(at+1));
   body={ok:true,...await methods[req.method](input)};
  }catch(error){
   if(res.destroyed)return;
   const name=Object.hasOwn(ERRORS,error.refusal??'')?error.refusal:'internal_error';
   if(name==='internal_error')complain('Operator API: '+error.message);
   if(name==='rate_limited')headers['retry-after']='1';
   if(name==='body_too_large')headers.connection='close';
   code=ERRORS[name][0];body={ok:false,error:name,message:ERRORS[name][1]};
  }
  req.resume();
  res.writeHead(code,headers);res.end(JSON.stringify(body));
 };
}
