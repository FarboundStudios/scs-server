// Builds the VEHICLE_POLICY check: official game definitions + definitions of the enabled server add-ons.
import {readFile} from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import {vehicleAllowed,unknownVehiclePath} from '../shared/vehicle-policy.mjs';

export async function loadStockVehicles(game){
 const file=new URL('./assets/vehicles/'+game+'.paths.gz',import.meta.url);
 return new Set(gunzipSync(await readFile(file)).toString('utf8').split('\n').filter(Boolean));
}
/**
 * @returns {Promise<{mode:string,unknown:(appearance:object)=>string|null}|null>} null when the policy is not enforced.
 */
export async function buildVehiclePolicy({mode,game,addons,optionalMods=false,log=()=>{}}){
 if(mode==='off')return null;
 if(optionalMods){log('Vehicle policy: not enforced because ALLOW_OPTIONAL_MODS is enabled (player mods cannot be listed).');return null;}
 let stock;try{stock=await loadStockVehicles(game);}catch{log('Vehicle policy: no official vehicle list for '+game+'; not enforced.');return null;}
 if(!addons.complete){log('Vehicle policy: an add-on archive could not be indexed; not enforced.');return null;}
 const allowed=vehicleAllowed(stock,addons.paths);
log('Vehicle policy ('+mode+'): '+(mode==='replace'?'a truck or trailer missing from the game and server add-ons is not sent to other players (they see the stock fallback) (':'players with a truck or trailer missing from the game and server add-ons are refused (')+stock.size+' official + '+addons.paths.size+' add-on definitions).');
 return {mode,unknown:appearance=>unknownVehiclePath(appearance,allowed)};
}
