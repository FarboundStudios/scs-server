import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {deflateRawSync} from 'node:zlib';
import {isNewer,readZip,update} from '../server/scripts/update.mjs';

function zip(entries){
 const locals=[],central=[];let offset=0;
 for(const [path,text] of Object.entries(entries)){
  const name=Buffer.from('release/'+path),raw=Buffer.from(text),data=deflateRawSync(raw);
  const local=Buffer.alloc(30),head=Buffer.alloc(46);
  local.writeUInt32LE(0x04034b50);local.writeUInt16LE(8,8);local.writeUInt16LE(name.length,26);
  head.writeUInt32LE(0x02014b50);head.writeUInt16LE(8,10);head.writeUInt32LE(data.length,20);head.writeUInt32LE(raw.length,24);head.writeUInt16LE(name.length,28);head.writeUInt32LE(offset,42);
  locals.push(local,name,data);central.push(head,name);offset+=30+name.length+data.length;
 }
 const directory=Buffer.concat(central),end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(central.length/2,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...locals,directory,end]);
}
const manifest=version=>JSON.stringify({name:'heavymp-server',version});
const github=(archive,digest=createHash('sha256').update(archive).digest('hex'))=>async url=>url.includes('api.github.com')
 ?Response.json({tag_name:'v1.2.0',assets:[{name:'heavymp-scs-server-1.2.0.zip',size:archive.length,digest:'sha256:'+digest,browser_download_url:'https://example.test/file.zip'}]})
 :new Response(archive);

async function installation(t){
 const root=await mkdtemp(join(tmpdir(),'hmp-update-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 for(const [path,text] of Object.entries({'package.json':manifest('1.1.0'),'server/a.mjs':'old','.env':'SECRET=1','data/users.json':'mine','scripts/custom/index.mjs':'custom'})){
  await mkdir(dirname(join(root,path)),{recursive:true});await writeFile(join(root,path),text);
 }
 return {root,read:path=>readFile(join(root,path),'utf8')};
}

test('versions are compared as numbers',()=>{
 assert.ok(isNewer('v1.1.10','1.1.9'));
 assert.ok(!isNewer('v1.1.0','1.1.0'));
 assert.ok(!isNewer('1.0.2-heavy-fix','1.1.0'));
});

test('an update replaces release files, keeps operator files and saves a backup',async t=>{
 const {root,read}=await installation(t);
 const archive=zip({'package.json':manifest('1.2.0'),'server/a.mjs':'new','server/b.mjs':'added','.env':'SECRET=0','data/users.json':'theirs','.env.example':'X=1'});
 const result=await update({root,fetchImpl:github(archive),log:()=>{}});
 assert.equal(result.status,'updated');
 assert.equal(await read('server/a.mjs'),'new');
 assert.equal(await read('server/b.mjs'),'added');
 assert.equal(await read('.env.example'),'X=1');
 assert.equal(await read('.env'),'SECRET=1');
 assert.equal(await read('data/users.json'),'mine');
 assert.equal(await read('scripts/custom/index.mjs'),'custom');
 assert.equal(await readFile(join(result.backup,'server','a.mjs'),'utf8'),'old');
});

test('a wrong checksum or an unsafe path changes nothing',async t=>{
 const {root,read}=await installation(t);
 const archive=zip({'package.json':manifest('1.2.0'),'server/a.mjs':'new'});
 await assert.rejects(update({root,fetchImpl:github(archive,'0'.repeat(64)),log:()=>{}}),/checksum/);
 assert.throws(()=>readZip(zip({'../outside':'x'})),/Unsafe path/);
 assert.equal(await read('server/a.mjs'),'old');
});
