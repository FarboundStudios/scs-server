export function staffOnlySetting(value=false){
 if(typeof value==='boolean')return value;
 if(typeof value==='string'){
  const normalized=value.trim().toLowerCase();
  if(normalized==='true'||normalized==='1')return true;
  if(normalized==='false'||normalized==='0')return false;
 }
 throw Error('STAFF_ONLY must be true or false (1 or 0).');
}

// Who may use a chat command such as /time, /weather or /fix.
// all: every player (default), staff: local staff only, off: nobody.
export function commandSetting(value,key){
 const v=String(value??'all').trim().toLowerCase();
 if(v==='off'||v==='staff'||v==='all')return v;
 throw Error(key+' must be off, staff or all.');
}

export function staffIdentities(value=''){
 const list=value.split(',').map(token=>token.trim().toLowerCase()).filter(Boolean);
 if(list.length>100||list.some(token=>!/^[a-f0-9]{64}$/.test(token)))throw Error('STAFF_IDENTITIES must contain up to 100 client fingerprints.');
 return [...new Set(list)];
}
