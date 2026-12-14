// The server owns who may use the ETS2 console and developer keys in game.
// off: nobody (default), staff: local staff only, all: every player.
export function devToolsSetting(value='off') {
 const v=String(value??'off').trim().toLowerCase();
 if(v==='off'||v==='staff'||v==='all')return v;
 throw new Error('DEV_TOOLS must be off, staff or all.');
}
export const devToolsAllowed=(setting,staff)=>setting==='all'||(setting==='staff'&&staff===true);
// Loopback packet for the game plugin. null means "not on a server": the plugin
// then restores the player's own settings.
export function devToolsPacket(allowed, sequence) {
 const b=Buffer.alloc(16);b.write('HMK1');b.writeUInt32LE(1,4);
 b.writeUInt32LE(allowed===null?0:allowed===true?1:2,8);b.writeUInt32LE(sequence>>>0,12);
 return b;
}
