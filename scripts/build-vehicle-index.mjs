// Builds the stock vehicle definition index of a game installation.
// Usage: node scripts/build-vehicle-index.mjs <ets2|ats> "<game folder>"
// Result: server/system/assets/vehicles/<game>.paths.gz (lower-case /def/vehicle/... paths of every official archive).
import {readdir, mkdir, writeFile} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import {HashFsArchive} from '../server/shared/hashfs.mjs';
import {GAMES} from '../server/shared/games.mjs';

const [game, folder] = process.argv.slice(2);
if (!GAMES[game] || !folder) { console.error('Usage: node scripts/build-vehicle-index.mjs <ets2|ats> "<game folder>"'); process.exit(1); }
const paths = new Set(), used = [];
for (const name of (await readdir(folder)).filter(n => /\.scs$/i.test(n)).sort()) {
  let archive;
  try { archive = await HashFsArchive.open(join(folder, name)); } catch { continue; }
  try {
    const files = await archive.files('def/vehicle');
    if (files.length) used.push(`${name}:${files.length}`);
    for (const file of files) paths.add('/' + file.toLowerCase());
  } finally { await archive.close(); }
}
const output = join(dirname(fileURLToPath(import.meta.url)), '..', 'server', 'system', 'assets', 'vehicles');
await mkdir(output, {recursive: true});
const list = [...paths].sort();
await writeFile(join(output, `${game}.paths.gz`), gzipSync(Buffer.from(list.join('\n')), {level: 9}));
console.log(`${game}: ${list.length} paths from ${used.length} archives`);
