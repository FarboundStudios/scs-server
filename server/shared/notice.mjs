// Loopback packet for the game plugin: a short message shown by the stock HUD (HMN1).
// Layout: "HMN1", u32 version 1, u32 sequence, u32 UTF-8 byte length (1..256), text.
export const NOTICE_MAX_BYTES=256;
export function noticePacket(text,sequence=0){
 let value=String(text??'').replace(/[\u0000-\u001f\u007f<>]/g,' ').replace(/\s+/g,' ').trim();
 while(Buffer.byteLength(value,'utf8')>NOTICE_MAX_BYTES)value=value.slice(0,-2)+'…';
 const body=Buffer.from(value,'utf8');if(!body.length)return null;
 const b=Buffer.alloc(16+body.length);b.write('HMN1');b.writeUInt32LE(1,4);b.writeUInt32LE(sequence>>>0,8);b.writeUInt32LE(body.length,12);body.copy(b,16);
 return b;
}
