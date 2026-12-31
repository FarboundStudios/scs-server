import {readFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {cleanName} from '../server/shared/protocol.mjs';
import {playerIdentity} from './identity.mjs';

try {
  const path = resolve(process.argv[2] ?? 'client/config.json');
  const config = JSON.parse((await readFile(path,'utf8')).replace(/^\uFEFF/,''));
  if (!cleanName(config.name)) throw Error('Invalid player name.');
  const identity=await playerIdentity(dirname(path),config.name,config.identityAccount);
  console.log(identity.fingerprint);
  console.error('Servers up to 1.1.4 know this client as '+identity.previous);
} catch (error) {
  console.error('Could not read the client fingerprint: '+error.message);
  process.exitCode = 1;
}
