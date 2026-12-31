// Floresta e Backrooms: arquivos, lugares, rotas na física de verdade e partidas de bots nos dois modos.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { GAME } from '../config/game.js';
import { MAPS } from '../src/mapdata.js';
import { createMap } from '../src/meshmap.js';
import { unpack } from '../src/meshdata.js';
import { Match } from '../src/round.js';
import { v3, copy, dist, distH, sub, yawOf } from '../src/vec.js';
import { driveEdge } from '../tools/maps/drive.mjs';
import { playOn, MESH_MAPS } from './helpers.js';

const DT = GAME.fixedStep, file = (path) => new URL(`../${path}`, import.meta.url);
const idle = (o = {}) => ({
  forward: 0, strafe: 0, yaw: 0, pitch: 0, jumpPressed: false, jumpHeld: false, autoBhop: false, use: false, grab: false, clicks: 0, part: 0,
  hands: [{ held: false, dragX: 0, dragY: 0 }, { held: false, dragX: 0, dragY: 0 }], ...o,
});

test('os mapas principais vêm primeiro, e os bots só votam neles', () => {
  assert.deepEqual(MAPS.filter((m) => m.main).map((m) => m.id), ['floresta', 'backrooms']);
  assert.deepEqual(MESH_MAPS.map((m) => m.id), ['floresta', 'backrooms']);
  for (let seed = 1; seed <= 12; seed++) {
    const m = new Match(seed);
    m.start(); while (m.phase !== 'reveal') m.step(DT);
    assert.ok(m.map.def.main, m.map.id);
  }
});

for (const def of MESH_MAPS) {
  test(`${def.id}: tudo o que o desenho pede existe no disco e bate com as contas do arquivo`, () => {
    const { head, arrays: a } = unpack(new Uint8Array(gunzipSync(readFileSync(file(`assets/maps/${def.id}.view.bin.gz`)))).buffer);
    assert.ok(existsSync(file(def.thumb)), def.thumb);
    let verts = 0, tris = 0;
    for (const [material, v, t] of head.chunks) {
      assert.ok(head.materials[material], material); assert.ok(v <= 65535);
      verts += v; tris += t;
    }
    assert.equal(a.pos.length, verts * 3); assert.equal(a.light.length, verts * 4); assert.equal(a.idx.length, tris * 3);
    for (const m of Object.values(head.materials)) if (m.map) assert.ok(existsSync(file(`assets/maps/${def.id}/${m.map}`)), m.map);
    assert.equal(a.nodeLight.length, createMap(def.id).nav.nodes.length * 4, 'uma luz por ponto de rota');
  });

  test(`${def.id}: dá para ir de qualquer lugar a qualquer outro, e tudo fica no chão`, () => {
    const map = createMap(def.id), { nav, items, spawns, recycler } = map;
    assert.ok(items.filter((i) => i.kind === 'gold').length >= 10 && items.some((i) => i.kind === 'diamond'));
    assert.ok(spawns.prey.length >= 8 && spawns.monster.length >= 1 && map.recyclerNodes().length > 0);
    const from = nav.distances(nav.nearest(spawns.prey[0]), false);
    assert.equal(nav.list.filter((n) => from[n.id] === Infinity).length, 0);
    for (const p of [...spawns.prey, ...spawns.monster, ...items.map((i) => i.pos)]) {
      const ground = map.world.raycast(v3(p.x, p.y + 0.8, p.z), v3(0, -1, 0), 2);
      assert.ok(ground && Math.abs(ground.dist - 0.8) < 0.5, `solto no ar: ${JSON.stringify(p)}`);
    }
    for (const m of spawns.monster) for (const p of spawns.prey) assert.ok(dist(m, p) > 9, 'presa nasce longe do monstro');
    assert.ok(distH(recycler.pos, spawns.monster[0]) > 5);
    assert.equal(createMap(def.id, { dry: true }).water.length, 0, 'no Tag não há água');
  });

  test(`${def.id}: na física de verdade, bots completam os trechos de rota`, () => {
    const map = createMap(def.id), kinds = { climb: [], drop: [], walk: [] };
    for (const from of map.nav.list) for (const edge of from.edges) kinds[edge.kind]?.push([from, edge]);
    // Terreno irregular: um bot que não consegue tenta de novo ou muda de rota. Conta o trecho que funciona em até 4 tentativas.
    for (const [kind, least] of [['walk', 0.98], ['drop', 0.9], ['climb', 0.9]]) {
      const all = kinds[kind], n = 60, failed = [];
      for (let i = 0; i < n; i++) {
        const [from, edge] = all[Math.floor((i + 0.5) * all.length / n)];
        if (![0, 1, 2, 3].some((k) => driveEdge(Match, map, from, edge, k))) failed.push(`${from.id} -> ${edge.to.id}`);
      }
      assert.ok(1 - failed.length / n >= least, `${kind}: ${failed.length} de ${n} falharam: ${failed.join(', ')}`);
    }
  });

  for (const mode of ['monster', 'tag']) test(`${def.id}: rodada de bots no modo ${mode} sem ninguém sair do mapa`, (t) => {
    const cfg = mode === 'tag' ? GAME.tag : GAME, { huntTime } = cfg;
    cfg.huntTime = 100; t.after(() => { cfg.huntTime = huntTime; });
    const m = playOn(new Match(17), def.id), seen = {};
    m.start(mode);
    for (let s = 0; s < 130 && m.phase !== 'result'; s += DT) {
      m.step(DT);
      for (const e of m.events.splice(0)) seen[e.type] = (seen[e.type] ?? 0) + 1;
      if (m.phase !== 'hunt') continue;
      assert.equal(m.map.id, def.id);
      for (const p of m.players) if (p.alive) {
        const { x, y, z } = p.move.pos;
        assert.ok(y > m.map.data.bottom && x > -3 && z > -3 && x < m.map.W * 2 + 3 && z < m.map.H * 2 + 3, `${p.name} em ${JSON.stringify(p.move.pos)}`);
      }
    }
    assert.equal(m.phase, 'result');
    assert.ok(seen[mode === 'tag' ? 'tagged' : 'grab'] > 0, `aconteceu: ${JSON.stringify(seen)}`);
  });
}

test('floresta: o monstro agarra e segura a presa em terreno inclinado', () => {
  const m = playOn(new Match(5), 'floresta'), a = m.addHuman('Monstro'), b = m.addHuman('Presa');
  m.start(); while (m.phase !== 'hunt') m.step(DT);
  m.monster = a;
  for (const p of m.players) if (p.isBot) p.brain.think = () => idle();
  const slopes = m.map.nav.list.flatMap((n) => n.edges.filter((e) => e.kind === 'walk' && Math.abs(e.to.pos.y - n.pos.y) > 0.45 && distH(e.to.pos, n.pos) < 1.6).map((e) => [n.pos, e.to.pos]));
  assert.ok(slopes.length > 50);
  let held = 0;
  for (let i = 0; i < 20; i++) {
    const [p, q] = slopes[Math.floor((i + 0.5) * slopes.length / 20)];
    a.spawn(copy(p), 0, true); b.spawn(copy(q), 0, false); m.hold = null; m.time = 60;
    const run = (seconds, o) => { for (let t = 0; t < seconds; t += DT) { m.stepHuman(a, idle({ yaw: yawOf(sub(b.move.pos, a.move.pos)), ...o }), DT); m.stepHuman(b, idle(), DT); m.step(DT); } };
    const hands = idle().hands; hands[1].held = true;
    run(DT / 2, { grab: true, hands }); run(1.5, { hands });
    if (m.hold?.firm) held++;
  }
  assert.ok(held >= 18, `segurou em ${held} de 20 ladeiras`);
});
