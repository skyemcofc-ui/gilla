import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME } from '../config/game.js';
import { MOVEMENT } from '../config/movement.js';
import { Mako, MonsterBag, Sonar, findTagged, makoAcceleration, makoSpeed } from '../src/monster.js';
import { GameMap } from '../src/map.js';
import { PLAN_MAPS } from './helpers.js';
import { Player } from '../src/player.js';
import { makeRng, v3 } from '../src/vec.js';

test('Mako: velocidade e aceleração crescem em toda rodada até a 7', () => {
  for (let r = 2; r <= 7; r++) {
    assert.ok(makoSpeed(r) > makoSpeed(r - 1), `velocidade na rodada ${r}`);
    assert.ok(makoAcceleration(r) > makoAcceleration(r - 1), `aceleração na rodada ${r}`);
    assert.ok(Math.abs(makoSpeed(r) - makoSpeed(r - 1) - GAME.mako.speedPerRound) < 1e-9);
  }
});

test('Mako: depois da 7 não acelera mais; antes da 1 vale a 1', () => {
  assert.equal(makoSpeed(8), makoSpeed(7));
  assert.equal(makoSpeed(99), makoSpeed(7));
  assert.equal(makoSpeed(0), makoSpeed(1));
  assert.equal(makoAcceleration(8), makoAcceleration(7));
});

test('Mako: começa mais lento que o nado e termina mais rápido', () => {
  assert.ok(makoSpeed(1) < MOVEMENT.swimSpeed);
  assert.ok(makoSpeed(7) > MOVEMENT.swimSpeed * 1.5);
});

/** Presa parada na água, longe da toca: segundos até ser pega. */
function timeToCatch(round) {
  const map = new GameMap('base'), mako = new Mako(map, round);
  const p = new Player({ id: 1, name: 'x', isBot: true, seat: 0 });
  const cells = map.nav.list.filter((n) => n.kind === 'water');
  const far = cells.reduce((a, b) => (Math.hypot(b.pos.x - mako.pos.x, b.pos.z - mako.pos.z) > Math.hypot(a.pos.x - mako.pos.x, a.pos.z - mako.pos.z) ? b : a));
  p.spawn(v3(far.pos.x, -6, far.pos.z), 0, false);
  p.move.waterDepth = map.world.waterDepth(p.move.pos);
  let started = 0;
  for (let t = 0; t < 60; t += 1 / 60) {
    const r = mako.step(1 / 60, [p]);
    if (r.started) started++;
    if (r.caught) { assert.equal(started, 1); assert.equal(r.caught, p); return t; }
  }
  return Infinity;
}

test('Mako: tocar a água inicia a perseguição e cada rodada pega mais rápido', () => {
  const t = [1, 3, 5, 7].map(timeToCatch);
  assert.ok(t[0] < 60, 'alcança na rodada 1');
  for (let i = 1; i < t.length; i++) assert.ok(t[i] < t[i - 1], `tempos ${t}`);
});

test('Mako: ignora quem está seco e desiste de quem sai da água', () => {
  const map = new GameMap('base'), mako = new Mako(map, 1);
  const p = new Player({ id: 1, name: 'x', isBot: true, seat: 0 });
  p.spawn(v3(20, -5, 42), 0, false);
  mako.step(1 / 60, [p]);
  assert.equal(mako.chasing, false);
  p.move.waterDepth = 0.5; mako.step(1 / 60, [p]);
  assert.equal(mako.chasing, true);
  p.move.waterDepth = 0;
  for (let t = 0; t < GAME.mako.loseInterest + 0.2; t += 1 / 60) mako.step(1 / 60, [p]);
  assert.equal(mako.chasing, false);
});

test('o golpe não atravessa vidro inteiro, só janela quebrada', () => {
  const map = new GameMap('base'), w = map.windows[0], side = w.alongX ? v3(0, 0, 0.8) : v3(0.8, 0, 0);
  const [monster, prey] = [1, 2].map((id) => new Player({ id, name: 'x', isBot: true, seat: id }));
  monster.spawn(v3(w.pos.x + side.x, 0, w.pos.z + side.z), w.alongX ? 0 : Math.PI / 2, true);      // de frente para a janela
  prey.spawn(v3(w.pos.x - side.x, 0, w.pos.z - side.z), 0, false);
  Object.assign(monster.move.hands[1], { held: true, extend: 1.6 });
  assert.equal(findTagged(monster, [monster, prey], map.world), null);
  map.applyBroken(w);
  assert.equal(findTagged(monster, [monster, prey], map.world)?.prey, prey);
});

test('sonar: pulsa a cada 45 s e revela por alguns segundos', () => {
  const s = new Sonar(), pulses = [];
  for (let i = 1; i <= 120 * 60; i++) if (s.step(1 / 60)) { pulses.push(Math.round(i / 60)); assert.ok(s.active > 0); }
  assert.deepEqual(pulses, [45, 90]);
  assert.equal(s.active, 0);
});

test('sorteio do monstro não repete antes de todos passarem', () => {
  const players = [1, 2, 3, 4].map((id) => ({ id })), bag = new MonsterBag(makeRng(5));
  const first = new Set([0, 0, 0, 0].map(() => bag.pick(players).id));
  assert.equal(first.size, 4);
});

for (const def of PLAN_MAPS) {
  test(`mapa ${def.id}: planta coerente, tudo alcançável e área inferior trancada`, () => {
    const w = def.upper[0].length;
    assert.equal(def.upper.length, def.lower.length);
    for (const row of [...def.upper, ...def.lower]) assert.equal(row.length, w);
    const m = new GameMap(def.id), nav = m.nav, start = nav.nearest(m.spawns.prey[0]);
    for (const k of ['card', 'gold', 'diamond']) assert.ok(m.items.some((i) => i.kind === k), k);
    assert.ok(m.windows.length && m.platforms.length && m.hatch && m.recyclerCells.length);
    const locked = nav.distances(start, false);
    assert.ok(nav.list.filter((n) => n.level === 2).every((n) => locked[n.id] === Infinity));
    m.doors.forEach((d) => { d.locked = false; });
    const open = nav.distances(start, false);
    assert.deepEqual(nav.list.filter((n) => open[n.id] === Infinity).map((n) => [n.level, n.c, n.r]), []);
  });
}
