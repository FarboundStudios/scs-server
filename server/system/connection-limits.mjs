// How many connections one address may have open, and how fast it may open them.
import {isIP,BlockList} from 'node:net';

const nearby=new BlockList();
for(const [net,bits] of [['127.0.0.0',8],['10.0.0.0',8],['172.16.0.0',12],['192.168.0.0',16],['169.254.0.0',16]])nearby.addSubnet(net,bits,'ipv4');
for(const [net,bits] of [['::1',128],['fc00::',7],['fe80::',10]])nearby.addSubnet(net,bits,'ipv6');
const plain=value=>{const text=String(value??'').trim().replace(/%.*$/,'');return /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(text)?text.slice(7):text;};

// One home has a whole /64 of IPv6 addresses, so they count as one.
function groups(address){
 const [head,tail]=address.split('::'),left=head?head.split(':'):[],right=tail?tail.split(':'):[];
 return [...left,...(tail===undefined?[]:Array(Math.max(0,8-left.length-right.length)).fill('0')),...right].slice(0,4).map(g=>parseInt(g,16).toString(16)).join(':')+'::/64';
}

/**
 * Who a request comes from, or null when that cannot be told apart. The
 * X-Forwarded-For header is only believed from a proxy on this machine or its
 * private network. It is read from the end, where proxies write, up to the
 * first public address: what comes before it is the visitor's own word.
 */
export function clientAddress(peerAddress,forwardedFor){
 const chain=[...String(forwardedFor??'').split(',').filter(Boolean),peerAddress];
 while(chain.length){
  const address=plain(chain.pop()),family=isIP(address);
  if(!family)return null;
  if(!nearby.check(address,family===6?'ipv6':'ipv4'))return family===6?groups(address):address;
 }
 return null;
}

/** limit: open connections per address, 0 for no limits at all. */
export function createConnectionLimits({limit=10,burst=20,refillMs=2000,now=()=>performance.now()}={}){
 const entries=new Map();let sweptAt=-Infinity;
 function refill(entry,at){entry.tokens=Math.min(burst,entry.tokens+(at-entry.at)/refillMs);entry.at=at;}
 function sweep(at){
  if(entries.size<5000||at-sweptAt<1000)return;sweptAt=at;
  for(const [address,entry] of entries){refill(entry,at);if(!entry.open&&entry.tokens>=burst)entries.delete(address);}
 }
 return {
  /** Returns a function to call once the connection has closed, or null if it is refused. */
  open(address){
   if(!limit||address===null)return ()=>{};
   const at=now();sweep(at);
   let entry=entries.get(address);if(!entry)entries.set(address,entry={open:0,tokens:burst,at});
   refill(entry,at);if(entry.open>=limit||entry.tokens<1)return null;
   entry.tokens--;entry.open++;let released=false;
   return ()=>{if(!released){released=true;entry.open--;}};
  },
  get size(){return entries.size;},
 };
}
