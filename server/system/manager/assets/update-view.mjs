// "Server updates" card on the owner's overview page.
import {confirmAction} from './admin-ui.mjs';

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const reasons={
 git:'This installation is a Git checkout: update it with your deployment tool or "git pull".',
 docker:'This installation runs in Docker: rebuild the image from the new release.',
 unavailable:'Run "npm run update" from the server folder.',
};

export function createUpdateCard({api,notice,redraw}){
 let data=null,loading=false,installing=false;
 async function load(){
  if(loading)return;
  loading=true;
  try{data=await api('update');}catch{data={error:'update_check_failed'};}
  finally{loading=false;redraw();}
 }
 function markup(){
  if(!data)void load();
  const text=installing?'Installing the update. The Manager restarts on its own; this page reloads shortly.'
   :!data?'Checking for updates…'
   :data.error?'Could not check GitHub for updates. Try again later.'
   :!data.available?'This server is up to date.'
   :data.blocked?reasons[data.blocked]
   :'Connected players will be disconnected while the server restarts. Running servers start again afterwards.';
  const title=data?.available?'Version '+esc(data.latest)+' is available':'Server updates';
  const action=data?.available&&!data.blocked&&!installing?'<button class="button small primary" data-update="install">Update now</button>'
   :!installing&&data?'<button class="button small" data-update="check">Check again</button>':'';
  return `<div class="callout${data?.available?' warning':''}"><strong>${title}</strong><span>${data?.current?'Installed: '+esc(data.current)+'. ':''}${esc(text)}</span> ${action}</div>`;
 }
 async function click(action){
  if(action==='check'){data=null;redraw();return;}
  if(!await confirmAction('Update to '+data.latest+'?','The Server Manager and its game servers restart. Connected players will be disconnected.'))return;
  installing=true;redraw();
  try{
   const result=await api('update',{confirm:true});
   if(result.status==='restarting'){setTimeout(()=>location.reload(),15000);return;}
   data=null;
  }catch{notice('The update failed. Your current version is still running; see the logs.');}
  installing=false;redraw();
 }
 return {markup,click};
}
