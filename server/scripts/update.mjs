// Update an installation from the latest GitHub release: npm run update [-- --check]
// Only files shipped in the release are written. Operator data is never touched.
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import net from 'node:net';
import {spawnSync} from 'node:child_process';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {inflateRawSync} from 'node:zlib';

const REPOSITORY='FarboundStudios/scs-server';
const KEEP=[/^\.env(?!\.example$)/i,/^(data|addons|logs|node_modules|\.git)(\/|$)/i,/^client\/config\.json$/i,/(^|\/)player-identity\.json$/i];
const MAX_DOWNLOAD=100*1024*1024,MAX_UNPACKED=300*1024*1024;

const numbers=text=>/(\d+)\.(\d+)\.(\d+)/.exec(text??'')?.slice(1).map(Number);
export function isNewer(candidate,current){
 const a=numbers(candidate),b=numbers(current);
 if(!a||!b)return false;
 for(let i=0;i<3;i++)if(a[i]!==b[i])return a[i]>b[i];
 return false;
}

// Minimal zip reader (stored and deflate entries). Returns Map<path, Buffer> without the top folder.
export function readZip(buffer){
 let end=-1;
 for(let i=buffer.length-22;i>=Math.max(0,buffer.length-65557);i--)if(buffer.readUInt32LE(i)===0x06054b50){end=i;break;}
 if(end<0)throw Error('Not a zip archive.');
 const files=new Map();
 let offset=buffer.readUInt32LE(end+16),total=0;
 for(let n=buffer.readUInt16LE(end+10);n>0;n--){
  if(buffer.readUInt32LE(offset)!==0x02014b50)throw Error('Damaged zip archive.');
  const method=buffer.readUInt16LE(offset+10),packed=buffer.readUInt32LE(offset+20),size=buffer.readUInt32LE(offset+24);
  const nameLength=buffer.readUInt16LE(offset+28),skip=buffer.readUInt16LE(offset+30)+buffer.readUInt16LE(offset+32),local=buffer.readUInt32LE(offset+42);
  const name=buffer.toString('utf8',offset+46,offset+46+nameLength);
  offset+=46+nameLength+skip;
  if(name.endsWith('/'))continue;
  const parts=name.split('/').slice(1);
  if(!parts.length||name.includes('\\')||parts.some(part=>!part||part==='.'||part==='..'||part.includes(':')))throw Error('Unsafe path in archive: '+name);
  total+=size;
  if(total>MAX_UNPACKED)throw Error('Archive too large.');
  const start=local+30+buffer.readUInt16LE(local+26)+buffer.readUInt16LE(local+28),data=buffer.subarray(start,start+packed);
  if(method!==0&&method!==8)throw Error('Unsupported compression: '+name);
  const content=method===8?inflateRawSync(data,{maxOutputLength:size||1}):Buffer.from(data);
  if(content.length!==size)throw Error('Damaged zip entry: '+name);
  files.set(parts.join('/'),content);
 }
 return files;
}

const readOptional=async path=>{try{return await readFile(path);}catch(error){if(error.code==='ENOENT')return null;throw error;}};
const dependencies=lock=>{
 if(!lock)return '';
 const {packages={}}=JSON.parse(lock.toString('utf8'));
 return JSON.stringify(Object.entries(packages).map(([name,p])=>name?[name,p.version,p.integrity]:['',p.dependencies]));
};

export async function update({root,checkOnly=false,fetchImpl=fetch,log=console.log}){
 const current=JSON.parse(await readFile(join(root,'package.json'),'utf8')).version;
 const headers={'User-Agent':'heavymp-server-update',Accept:'application/vnd.github+json'};
 const response=await fetchImpl(`https://api.github.com/repos/${REPOSITORY}/releases/latest`,{headers,signal:AbortSignal.timeout(15000)});
 if(!response.ok)throw Error('GitHub answered HTTP '+response.status+'.');
 const release=await response.json(),version=numbers(release.tag_name)?.join('.');
 if(!isNewer(release.tag_name,current)){log('Already up to date ('+current+').');return {status:'current',version:current};}
 log('Version '+version+' is available (installed: '+current+').');
 if(checkOnly)return {status:'available',version};

 const asset=release.assets?.find(a=>a.name===`heavymp-scs-server-${version}.zip`);
 if(!asset)throw Error('The release has no heavymp-scs-server-'+version+'.zip file.');
 const digest=/^sha256:([a-f0-9]{64})$/.exec(asset.digest??'')?.[1];
 if(!digest||!(asset.size<=MAX_DOWNLOAD))throw Error('The release file cannot be verified.');
 const download=await fetchImpl(asset.browser_download_url,{headers:{'User-Agent':headers['User-Agent']},signal:AbortSignal.timeout(300000)});
 if(!download.ok)throw Error('Download failed: HTTP '+download.status+'.');
 const archive=Buffer.from(await download.arrayBuffer());
 if(createHash('sha256').update(archive).digest('hex')!==digest)throw Error('The downloaded file does not match its checksum.');

 const files=readZip(archive),manifest=files.get('package.json');
 const info=manifest&&JSON.parse(manifest.toString('utf8'));
 if(info?.name!=='heavymp-server'||info.version!==version)throw Error('The archive is not HeavyMP Server '+version+'.');

 const changes=[];
 for(const [path,content] of files){
  if(KEEP.some(rule=>rule.test(path)))continue;
  const previous=await readOptional(join(root,path));
  if(!previous||!previous.equals(content))changes.push({path,content,previous});
 }
 // package.json carries the version: write it last, so an interrupted update is run again.
 changes.sort((a,b)=>(a.path==='package.json')-(b.path==='package.json'));
 const lock=changes.find(c=>c.path==='package-lock.json');
 const install=!existsSync(join(root,'node_modules'))||Boolean(lock&&dependencies(lock.previous)!==dependencies(lock.content));

 const backup=join(root,'data','updates',current+'-'+new Date().toISOString().replace(/[:.]/g,'-'));
 for(const {path,previous} of changes)if(previous){await mkdir(dirname(join(backup,path)),{recursive:true});await writeFile(join(backup,path),previous);}
 const written=[];
 try{
  for(const change of changes){
   await mkdir(dirname(join(root,change.path)),{recursive:true});
   written.push(change);
   await writeFile(join(root,change.path),change.content);
  }
 }catch(error){
  for(const {path,previous} of written)await (previous?writeFile(join(root,path),previous):rm(join(root,path),{force:true})).catch(()=>{});
  throw error;
 }
 log(changes.length+' files updated. Replaced files are saved in '+backup);
 return {status:'updated',version,changed:changes.map(c=>c.path),backup,install};
}

const listening=port=>new Promise(done=>{
 const socket=net.connect(port,'127.0.0.1');
 const finish=value=>{socket.destroy();done(value);};
 socket.once('connect',()=>finish(true));socket.once('error',()=>finish(false));socket.setTimeout(1000,()=>finish(false));
});

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const root=resolve(dirname(fileURLToPath(import.meta.url)),'..','..'),checkOnly=process.argv.includes('--check');
 try{
  if(!checkOnly){
   if(existsSync(join(root,'.git')))throw Error('This is a Git checkout: update it with "git pull", then "npm ci".');
   if(existsSync('/.dockerenv'))throw Error('In Docker, rebuild the image from the new release instead.');
   if(await listening(Number(process.env.PORT??process.env.SERVER_PORT??30007)))throw Error('Stop the server before updating.');
  }
  const result=await update({root,checkOnly});
  if(result.install){
   console.log('Installing dependencies...');
   if(spawnSync('npm ci',{cwd:root,shell:true,stdio:'inherit'}).status!==0)throw Error('Files are updated but "npm ci" failed: run it before starting.');
  }
  if(result.status==='updated')console.log('Update to '+result.version+' complete. Start the server again.');
 }catch(error){console.error('Update failed: '+error.message);process.exitCode=1;}
}
