import {open} from 'node:fs/promises';

// Tuiles de la carte du Manager : un fichier par jeu (server/system/assets/maps/<jeu>.tiles).
// Format : "HVTL" | u32 nombre | entrées de 13 octets (z u8, x u16, y u16, offset u32, longueur u32) | images PNG.
const GAMES=new Set(['ets2','ats']),indexes=new Map();
async function load(game){
 if(indexes.has(game))return indexes.get(game);
 const promise=(async()=>{
  const file=new URL('../assets/maps/'+game+'.tiles',import.meta.url);let handle;
  try{
   handle=await open(file,'r');const head=Buffer.alloc(8);await handle.read(head,0,8,0);
   if(head.toString('ascii',0,4)!=='HVTL')throw Error('invalid_tiles');
   const count=head.readUInt32LE(4);if(count>200000)throw Error('invalid_tiles');
   const index=Buffer.alloc(count*13);await handle.read(index,0,index.length,8);const entries=new Map();
   for(let i=0;i<count;i++){const at=i*13;entries.set(index[at]+'/'+index.readUInt16LE(at+1)+'/'+index.readUInt16LE(at+3),{offset:index.readUInt32LE(at+5),length:index.readUInt32LE(at+9)});}
   return {handle,entries};
  }catch{await handle?.close();return null;}
 })();
 indexes.set(game,promise);return promise;
}
/** PNG de la tuile demandée, ou null (jeu inconnu, fichier absent, tuile vide). */
export async function mapTile(game,z,x,y){
 if(!GAMES.has(game)||![z,x,y].every(n=>Number.isInteger(n)&&n>=0&&n<=4096))return null;
 const source=await load(game),entry=source?.entries.get(z+'/'+x+'/'+y);if(!entry||entry.length>262144)return null;
 const data=Buffer.alloc(entry.length);await source.handle.read(data,0,entry.length,entry.offset);return data;
}
