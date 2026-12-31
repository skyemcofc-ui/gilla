// Toda subida, salto e queda do grafo dos bots tem de ser possível com a física de verdade.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME } from '../config/game.js';
import { Match } from '../src/round.js';
import { GameMap } from '../src/map.js';
import { PLAN_MAPS } from './helpers.js';
import { v3, copy } from '../src/vec.js';

const DT = GAME.fixedStep;
const LIMIT = 8;                             // s para completar um trecho

/** Põe um bot no nó `from` com um único trecho pela frente. Devolve se ele chegou. */
function drive(mapId, seed, from, edge) {
  const m = new Match(seed), [p, monster] = m.players;
  m.map = new GameMap(mapId); m.monster = monster; m.phase = 'x';
  monster.spawn(v3(1e3, 0, 1e3), 0, true); monster.alive = false;
  p.spawn(copy(from.pos), 0, false);
  p.brain.reset();
  p.brain.path = [{ node: m.map.nav.nodes[edge.to.id], kind: edge.kind }];
  p.brain.decide = 1e9; p.brain.mode = 'x';  // sem outras tarefas: só segue o trecho
  for (let t = 0; t < LIMIT; t += DT) {
    m.map.step(DT, [p]);
    p.step(p.brain.think(p, m, DT), m.map.world, DT);
    if (!p.brain.path.length) return Math.abs(p.move.pos.y - edge.to.pos.y) < 1;
  }
  return false;
}

for (const def of PLAN_MAPS) {
  test(`rotas ${def.id}: um bot completa cada subida, salto e queda`, () => {
    const failed = [], count = { climb: 0, jump: 0, drop: 0 };
    let seed = 0;
    for (const from of new GameMap(def.id).nav.list) for (const edge of from.edges) {
      if (!(edge.kind in count)) continue;
      count[edge.kind]++;
      if (!drive(def.id, ++seed, from, edge)) failed.push(`${edge.kind} ${from.level}:${from.c},${from.r} -> ${edge.to.level}:${edge.to.c},${edge.to.r}`);
    }
    assert.deepEqual(failed, []);
    for (const kind in count) assert.ok(count[kind] > 0, `nenhum trecho do tipo ${kind}`);
  });
}

test('nó mais próximo: em cima da escotilha é o piso em volta; em cima da máquina, a própria máquina', () => {
  for (const def of PLAN_MAPS) {
    const map = new GameMap(def.id), near = (p, y) => map.nav.nearest(v3(p.x, y, p.z));
    assert.equal(near(map.hatch.pos, 0).level, 0, def.id);
    assert.equal(near(map.hatch.pos, -5).kind, 'shaft', def.id);
    assert.equal(near(map.recycler.pos, 2).kind, 'top', def.id);
  }
});
