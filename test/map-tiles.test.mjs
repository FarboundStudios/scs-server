import test from 'node:test';
import assert from 'node:assert/strict';
import {GAME_MAPS,validateMap,tilePlan} from '../server/system/manager/assets/map-coordinates.mjs';
import {managerMap} from '../server/system/manager/map-config.mjs';
import {mapTile} from '../server/system/manager/map-tiles.mjs';

test('chaque jeu a sa carte, servie par le Manager', async () => {
  for (const game of ['ets2', 'ats']) {
    const map = validateMap(GAME_MAPS[game]);
    assert.equal(map.game, game);
    assert.match(map.tiles, /^\/manager\/api\/map-tiles\//);
    assert.deepEqual(await managerMap(null, game), map);
    assert.ok(tilePlan({ x: 0, z: 0, scale: 0.01 }, 800, 600, map).length > 0);
  }
});

test('une tuile existante est un PNG, une tuile inconnue ou un jeu inconnu non', async () => {
  for (const game of ['ets2', 'ats']) {
    const png = await mapTile(game, 2, 1, 1) ?? await mapTile(game, 2, 2, 1) ?? await mapTile(game, 2, 1, 2) ?? await mapTile(game, 2, 2, 2);
    assert.ok(png && png.subarray(1, 4).toString() === 'PNG', game + ' tile');
    assert.equal(await mapTile(game, 6, 9999 % 4096, 1), null);
  }
  assert.equal(await mapTile('../x', 2, 1, 1), null);
  assert.equal(await mapTile('farming', 2, 1, 1), null);
});

test('une carte distante en HTTPS reste acceptée, pas un chemin local arbitraire', () => {
  assert.ok(validateMap({ tiles: 'https://exemple.fr/{z}/{x}/{y}.png' }));
  assert.throws(() => validateMap({ tiles: '/etc/{z}/{x}/{y}.png' }), /invalid_map_config|Invalid URL/);
});

test('un membre de la page carte peut lire les tuiles, pas les autres', async () => {
  const { canUseManagerRoute } = await import('../server/system/manager/members.mjs');
  const path = 'map-tiles/ats/3/1/2.png';
  assert.equal(canUseManagerRoute({ role: 'viewer', pages: ['map'] }, 'GET', path), true);
  assert.equal(canUseManagerRoute({ role: 'viewer', pages: ['overview'] }, 'GET', path), false);
  assert.equal(canUseManagerRoute({ role: 'viewer', pages: ['map'] }, 'GET', 'map-tiles/../x.png'), null);
});
