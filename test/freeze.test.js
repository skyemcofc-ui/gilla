// Modo Congela: o toque do pegador faz estátua, e o de um amigo desfaz.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME } from '../config/game.js';
import { Match } from '../src/round.js';
import { Room } from '../src/net/room.js';
import { NetClient } from '../src/net/client.js';
import { packInfo, packSnapshot } from '../src/net/protocol.js';
import { v3, yawOf, sub, copy, distH } from '../src/vec.js';
import { playOn } from './helpers.js';

const DT = GAME.fixedStep, F = GAME.freeze;
const hands = (r = false) => [{ held: false, dragX: 0, dragY: 0 }, { held: r, dragX: 0, dragY: 0 }];
const idle = (o = {}) => ({ forward: 0, strafe: 0, yaw: 0, pitch: 0, jumpPressed: false, jumpHeld: false, autoBhop: false, use: false, part: 0, hands: hands(), ...o });
const reach = { hands: hands(true) };

/** Pegador a, presas b e c (humanos) em um corredor livre, e um bot parado longe. */
function scene() {
  const m = playOn(new Match(8), 'base'), a = m.addHuman('Pegador'), b = m.addHuman('Ana'), c = m.addHuman('Caio');
  m.setMode('freeze'); m.choose({ map: null, hunter: a.id }); m.start();
  while (m.phase !== 'hunt') m.step(DT);
  const nav = m.map.nav, flat = (n) => n?.kind === 'floor' && !n.door && !n.window;
  const n = nav.list.find((x) => x.level === 0 && [0, 1, 2, 3].every((k) => flat(nav.at(0, x.c + k, x.r))));
  for (const p of m.players) { if (p.isBot) { p.brain.think = () => idle(); p.spawn(v3(1e3, 0, 1e3), 0, false); } }
  const at = (k) => v3(n.pos.x + k, n.pos.y, n.pos.z);
  a.spawn(at(0), 0, true); a.move.beast = false; b.spawn(at(1.2), 0, false); c.spawn(at(5), 0, false);
  m.events.length = 0;
  /** who: { a, b, c } com a intenção de cada um; quem não vem fica parado. */
  const run = (seconds, who = {}) => {
    for (let t = 0; t < seconds; t += DT) {
      for (const [k, p, to] of [['a', a, b], ['b', b, a], ['c', c, b]]) m.stepHuman(p, idle({ yaw: yawOf(sub(to.move.pos, p.move.pos)), ...who[k] }), DT);
      m.step(DT);
    }
  };
  const types = () => m.events.map((e) => e.type).filter((t) => t === 'frozen' || t === 'thawed');
  return { m, a, b, c, at, run, types };
}

test('Congela: quem é tocado vira estátua, continua presa e não anda mais', () => {
  const { m, a, b, run, types } = scene();
  run(0.4); assert.equal(b.ice, 0, 'estar perto não basta');
  run(0.4, { a: reach });
  assert.ok(b.ice > 0); assert.equal(b.isMonster, false); assert.equal(b.alive, true); assert.equal(b.move.frozen, true);
  assert.equal(a.score, F.pointsFreeze); assert.deepEqual(types(), ['frozen']);
  const from = copy(b.move.pos);
  run(1, { b: { forward: 1, ...reach } });
  assert.ok(distH(from, b.move.pos) < 0.2, 'estátua não anda');
  assert.equal(packSnapshot(m).pl.find((p) => p[0] === b.id)[1] & 256, 256); assert.equal(m.phase, 'hunt');
});

test('Congela: um amigo encosta e salva; quem foi salvo ganha um tempo sem poder ser congelado', () => {
  const { m, a, b, c, at, run, types } = scene();
  run(0.4, { a: reach }); assert.ok(b.ice > 0);
  a.move.pos = at(-6);
  c.move.pos = v3(b.move.pos.x + F.thawReach - 0.1, b.move.pos.y, b.move.pos.z);
  run(0.5); assert.ok(b.ice > 0, 'logo depois do toque o gelo ainda não solta');
  run(F.minIce); assert.equal(b.ice, 0); assert.equal(b.move.frozen, false); assert.equal(c.score, F.pointsThaw);
  assert.deepEqual(types(), ['frozen', 'thawed']);
  c.move.pos = at(-12);
  a.move.pos = v3(b.move.pos.x - 1.2, b.move.pos.y, b.move.pos.z);
  const left = b.shield; assert.ok(left > 0.5);
  run(left - 0.1, { a: reach }); assert.equal(b.ice, 0, 'protegida');
  run(0.5, { a: reach }); assert.ok(b.ice > 0, 'e depois vale de novo');
});

test('Congela: a mão esticada também salva, e parede no meio não deixa', () => {
  const { m, a, b, c, run } = scene();
  run(0.4, { a: reach }); a.move.pos = v3(a.move.pos.x - 8, a.move.pos.y, a.move.pos.z); b.ice = F.minIce;
  c.move.pos = v3(b.move.pos.x + 1.5, b.move.pos.y, b.move.pos.z);
  run(0.3); assert.ok(b.ice > 0, 'longe demais para o corpo encostar');
  const see = m.map.world.raycast; m.map.world.raycast = function (o, d, far, f) { return f ? see.call(this, o, d, far, f) : { dist: 0.1, normal: v3(1, 0, 0) }; };
  run(0.3, { c: reach }); assert.ok(b.ice > 0, 'parede');
  m.map.world.raycast = see;
  run(0.3, { c: reach }); assert.equal(b.ice, 0);
});

test('Congela: todos no gelo acabam a rodada com vitória dos pegadores', () => {
  const { m, a, b, c, run } = scene(), bot = m.players.find((p) => p.isBot);
  c.ice = bot.ice = 1; run(0.4, { a: reach });
  assert.equal(m.phase, 'result'); assert.equal(m.result.winner, 'monster'); assert.deepEqual(m.result.survivors, []); assert.deepEqual(m.result.hunters, [a.id]);
  assert.equal(a.score, F.pointsFreeze + F.pointsAll); assert.ok(b.ice > 0 && b.move.frozen, 'continuam estátuas na tela do resultado');
});

test('Congela: acabou o tempo, quem está livre pontua e todos voltam a se mexer', () => {
  const { m, a, b, c, run } = scene();
  run(0.4, { a: reach }); m.time = 0.05; run(0.1);
  assert.equal(m.phase, 'result'); assert.equal(m.result.winner, 'prey');
  assert.ok(!m.result.survivors.includes(b.id) && m.result.survivors.includes(c.id));
  assert.equal(c.score, F.pointsFree); assert.equal(b.score, 0); assert.equal(b.move.frozen, false);
});

test('Congela: com seis ou mais são dois pegadores, em lugares diferentes, e nunca o monstro', () => {
  for (const people of [4, 6, 8]) for (const map of ['base', 'floresta', 'backrooms']) {
    const m = playOn(new Match(people), map);
    for (let i = 0; i < people; i++) m.addHuman(`P${i}`);
    m.start('freeze'); while (m.phase !== 'reveal') m.step(DT);
    const h = m.players.filter((p) => p.isMonster);
    assert.equal(h.length, people >= F.twoHuntersAt ? 2 : 1, `${people} pessoas`);
    assert.deepEqual(m.events.find((e) => e.type === 'reveal').hunters.slice().sort(), h.map((p) => p.id).sort());
    if (h[1]) assert.ok(distH(h[0].move.pos, h[1].move.pos) > 0.6, 'um ao lado do outro');
    assert.ok(h.every((p) => p.move.frozen && !p.move.beast)); assert.equal(m.mako, null); assert.equal(packInfo(m).monster, 0);
    while (m.phase === 'reveal') m.step(DT);
    assert.ok(h.every((p) => !p.move.frozen));
  }
});

test('Congela: a tela de quem foi pego sabe que virou estátua e quando foi salva', () => {
  const room = new Room('GELO', 4), m = playOn(room.match, 'base'), q = [];
  const server = room.join({ send: (t) => q.push(t) }, 'Ana'), client = new NetClient({ send: (t) => room.receive(server, t) });
  const run = (seconds) => { for (let t = 0; t < seconds; t += DT) { room.step(); for (const t2 of q.splice(0)) client.transport.onmessage(t2); client.update(DT, () => idle({ forward: 1, yaw: t })); } };
  m.setMode('freeze'); m.choose({ map: null, hunter: m.players.find((p) => p.isBot).id }); m.start();
  while (m.phase !== 'hunt') run(DT);
  for (const p of m.players) if (p.isBot) { p.brain.think = () => idle(); p.move.pos = v3(1e3 + p.id * 5, 0, 1e3); }
  run(0.3); assert.equal(client.isFreeze, true); assert.equal(client.isIced, false); assert.equal(client.map.dry, true);
  server.player.ice = 1; run(0.5); assert.equal(client.isIced, true); assert.equal(client.move.frozen, true); assert.equal(client.controlling, true);
  server.player.ice = 0; run(0.5); assert.equal(client.isIced, false); assert.equal(client.move.frozen, false);
});

test('Congela: partida inteira só com bots termina, com toques e salvamentos', (t) => {
  const { huntTime } = F;
  F.huntTime = 60; t.after(() => { F.huntTime = huntTime; });
  let froze = 0, saved = 0, rounds = 0;
  const m = playOn(new Match(3), 'floresta');
  m.start('freeze');
  for (let s = 0; s < 900 && m.phase !== 'end'; s += DT) {
    m.step(DT);
    for (const e of m.events.splice(0)) { if (e.type === 'frozen') froze++; if (e.type === 'thawed') saved++; if (e.type === 'result') rounds++; }
  }
  assert.equal(m.phase, 'end'); assert.equal(rounds, F.rounds);
  assert.ok(froze >= 3 && saved >= 1, `${froze} congelados, ${saved} salvos`);
});
