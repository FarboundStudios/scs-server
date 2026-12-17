// Games HeavyMP knows about. Shared by the server, the Manager and the launcher.
// `available` is true once the game can really be played in multiplayer (the native bridge exists for it).

export const DEFAULT_GAME='ets2';
export const ETS2_VERSION='1.62.4.2';
export const ATS_VERSION='1.62.3.2';

export const GAMES=Object.freeze({
 ets2:Object.freeze({
  id:'ets2',name:'Euro Truck Simulator 2',short:'ETS2',
  sdkId:'eut2',steamAppId:'227300',executable:'eurotrucks2.exe',process:'eurotrucks2',documents:'Euro Truck Simulator 2',
  version:ETS2_VERSION,defaultModule:'europe',available:true,experimental:false,reason:null,
 }),
 ats:Object.freeze({
  id:'ats',name:'American Truck Simulator',short:'ATS',
  sdkId:'ats',steamAppId:'270880',executable:'amtrucks.exe',process:'amtrucks',documents:'American Truck Simulator',
  version:ATS_VERSION,defaultModule:'usa',available:true,experimental:true,reason:null,
 }),
});

export const gameById=id=>typeof id==='string'&&Object.hasOwn(GAMES,id)?GAMES[id]:null;

/** Game selected by the GAME environment variable (default ETS2). Throws for an unknown or unavailable game. */
export function gameFromEnv(env={}){
 const value=String(env.GAME??'').trim().toLowerCase()||DEFAULT_GAME;
 const game=gameById(value);
 if(!game)throw Error('GAME must be one of: '+Object.keys(GAMES).join(', ')+'.');
 if(!game.available)throw Error(game.name+' is not supported yet ('+game.reason+').');
 return game;
}

/** Same lookup for display only: never throws, falls back to ETS2. */
export const gameIdFromEnv=env=>gameById(String(env?.GAME??'').trim().toLowerCase())?.id??DEFAULT_GAME;

export const publicGames=()=>Object.values(GAMES).map(({id,name,short,available,experimental,reason})=>({id,name,short,available,experimental,reason}));

/** Version and base map module of the game selected by GAME (module level: one game per process). */
export const gameVersionOf=id=>(gameById(id)??GAMES[DEFAULT_GAME]).version;
export const defaultModuleOf=id=>(gameById(id)??GAMES[DEFAULT_GAME]).defaultModule;
