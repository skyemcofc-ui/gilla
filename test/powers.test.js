// Poderes do monstro: a investida e o rugido, parado, andando e correndo com os braços.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME } from '../config/game.js';
import { MOVEMENT as M } from '../config/movement.js';
import { World } from '../src/collision.js';
import { createMoveState, stepMovement } from '../src/movement.js';
import { Match } from '../src/round.js';
import { Room } from '../src/net/room.js';
import { NetClient } from '../src/net/client.js';
import { packInput, unpackInput } from '../src/net/protocol.js';
import { v3, lenH, distH, dist, copy, lookDir } from '../src/vec.js';
import { playOn } from './helpers.js';

const DT = GAME.fixedStep;
const hands = (l = false, r = false) => [{ held: l, dragX: 0, dragY: 0 }, { held: r, dragX: 0, dragY: 0 }];
const input = (o = {}) => ({ forward: 0, strafe: 0, yaw: 0, pitch: 0, jumpPressed: false, jumpHeld: false, autoBhop: false, hands: hands(), ...o });
const ways = { parado: () => ({}), andando: () => ({ forward: 1 }), 'correndo com os braços': () => ({ hands: hands(true, true) }) };
function flat(...walls) {
  const w = new World();
  w.addBox(-200, -1, -200, 200, 0, 200);
  for (const b of walls) w.addBox(...b);
  return w;
}
function body(world, way, beast = true, seconds = 1.5) {
  const s = createMoveState(v3(0, 0, 0));
  s.beast = beast;
  for (let t = 0; t < seconds; t += DT) { stepMovement(s, input(way()), world, DT); s.events.length = 0; }
  return s;
}

for (const [name, way] of Object.entries(ways)) test(`investida: arranca uns 5 m para a frente, ${name}, e não repete antes da hora`, () => {
  const world = flat(), s = body(world, way), from = copy(s.pos);
  stepMovement(s, input({ ...way(), dash: true }), world, DT);
  assert.ok(s.events.some((e) => e.type === 'dash')); s.events.length = 0;
  let top = 0, t = 0;
  for (; s.dash > 0; t += DT) { stepMovement(s, input({ ...way(), yaw: 1.5, dash: true }), world, DT); top = Math.max(top, lenH(s.vel)); }
  const far = from.z - s.pos.z;
  assert.ok(far > 4.5 && far < 6, `andou ${far.toFixed(2)} m`);
  assert.ok(Math.abs(s.pos.x - from.x) < 0.3, 'virar no meio não muda a direção');
  assert.ok(lenH(s.vel) <= M.dashExit + 0.3, `saiu a ${lenH(s.vel).toFixed(1)} m/s`);
  assert.ok(!s.events.some((e) => e.type === 'dash'), 'só uma por vez');
  for (; t < M.dashCooldown - 0.1; t += DT) { stepMovement(s, input({ dash: true }), world, DT); assert.equal(s.dash, 0); }
  for (let i = 0; i < 12 && !s.dash; i++) stepMovement(s, input({ dash: true }), world, DT);
  assert.ok(s.dash > 0, 'volta a valer depois do tempo');
});

test('investida: também sai no ar, e a parede segura', () => {
  const world = flat([-5, 0, -3.2, 5, 4, -3]), s = body(world, ways.parado);
  s.pos.y = 2; s.onGround = false; s.airTime = 1;
  stepMovement(s, input({ dash: true }), world, DT);
  while (s.dash > 0) stepMovement(s, input(), world, DT);
  assert.ok(s.pos.z > -3 && s.pos.z < -2.5, `parou em ${s.pos.z.toFixed(2)}`);
});

test('poderes: quem não é o monstro não tem, e preso ninguém usa', () => {
  const world = flat(), prey = body(world, ways.andando, false), held = body(world, ways.parado);
  held.frozen = true;
  for (const s of [prey, held]) {
    stepMovement(s, input({ dash: true, roar: true }), world, DT);
    assert.equal(s.dash, 0); assert.equal(s.roarWait, 0); assert.ok(!s.events.some((e) => e.type === 'dash' || e.type === 'roar'));
  }
});

for (const [name, way] of Object.entries(ways)) if (name !== 'parado') test(`susto do rugido: deixa mais lento ${name}, e passa`, () => {
  const world = flat(), s = body(world, way, false, 3), before = lenH(s.vel);
  const over = (seconds) => { const a = copy(s.pos); for (let t = 0; t < seconds; t += DT) stepMovement(s, input(way()), world, DT); return distH(a, s.pos) / seconds; };
  s.scare = GAME.roar.scareTime;
  over(0.4);
  const slow = over(0.9);
  assert.ok(slow < before * (M.scareSpeed + 0.12), `${slow.toFixed(1)} m/s contra ${before.toFixed(1)}`);
  over(1);
  assert.equal(s.scare, 0); assert.ok(over(1) > before * 0.9, 'volta ao normal');
});

test('rugido: assusta só as presas por perto, mesmo atrás de parede, e avisa quem foi', () => {
  const m = playOn(new Match(5), 'base'), a = m.addHuman('Monstro');
  m.start(); while (m.phase !== 'hunt') { m.step(DT); m.monster ??= a; }
  const [b, c, d] = m.players.filter((p) => p !== a);
  for (const p of m.players) { p.isMonster = p === a; p.move.beast = p === a; if (p.isBot) p.brain.think = () => input(); }
  m.monster = a; a.move.frozen = false;
  const at = a.move.pos;
  b.move.pos = v3(at.x + GAME.roar.range - 1, at.y, at.z); c.move.pos = v3(at.x + GAME.roar.range + 1, at.y, at.z); d.move.pos = v3(at.x, at.y, at.z + 3); d.alive = false;
  m.events.length = 0;
  m.stepHuman(a, input({ roar: true }), DT);
  assert.deepEqual(m.events.filter((e) => e.type === 'roar').map((e) => [e.by, e.hit]), [[a.id, [b.id]]]);
  assert.ok(b.move.scare > 0); assert.equal(c.move.scare, 0); assert.equal(a.move.scare, 0);
  m.stepHuman(a, input({ roar: true }), DT);
  assert.equal(m.events.filter((e) => e.type === 'roar').length, 1, 'precisa esperar para rugir de novo');
});

test('Tag: pegador não tem os poderes do monstro', () => {
  const m = new Match(3); m.start('tag'); while (m.phase !== 'hunt') m.step(DT);
  assert.ok(m.players.every((p) => !p.move.beast));
});

test('poderes atravessam a rede, e a tela do monstro prevê a investida sem tranco', () => {
  const i = unpackInput(JSON.parse(JSON.stringify(packInput(1, input({ roar: true, part: 2, clicks: 3 })))));
  assert.deepEqual([i.roar, i.dash, i.part, i.clicks, i.grab], [true, false, 2, 3, false]);

  const room = new Room('PODER', 4), m = playOn(room.match, 'backrooms'), up = [], down = [];
  let now = 0, t = 0;
  const server = room.join({ send: (text) => down.push({ at: now + 0.09, text }) }, 'Ana');
  const transport = { send: (text) => up.push({ at: now + 0.09, text }) }, client = new NetClient(transport);
  const run = (seconds, make) => {
    for (const end = t + seconds; t < end; t += DT) {
      now += DT;
      while (up[0]?.at <= now) room.receive(server, up.shift().text);
      while (down[0]?.at <= now) transport.onmessage(down.shift().text);
      room.step(); client.update(DT, make);
    }
  };
  m.choose({ map: null, hunter: server.player.id }); m.start();
  while (m.phase !== 'hunt') run(DT, () => input());
  for (const p of m.players) if (p.isBot) p.brain.think = () => input();
  const eye = v3(server.player.move.pos.x, server.player.move.pos.y + 0.8, server.player.move.pos.z);
  const free = (a) => m.map.world.raycast(eye, lookDir(a, 0), 30)?.dist ?? 30, yaw = [0, 1, 2, 3, 4, 5, 6].reduce((a, b) => (free(b) > free(a) ? b : a));      // o lado mais livre
  run(0.5, () => input({ yaw, hands: hands(true, true) }));
  assert.equal(client.isMonster, true);
  client.stats.corrections = 0; client.localEvents.length = client.events.length = 0;
  let first = true; const from = copy(server.player.move.pos);
  run(1.2, () => { const o = input({ yaw, hands: hands(true, true), dash: first, roar: first }); first = false; return o; });
  assert.ok(dist(from, server.player.move.pos) > 4, 'o servidor também investiu');
  assert.deepEqual(client.localEvents.filter((e) => e.type === 'dash' || e.type === 'roar').map((e) => e.type), ['roar', 'dash'], 'a tela responde na hora');
  assert.ok(client.events.some((e) => e.type === 'roar' && Array.isArray(e.hit)));
  assert.equal(client.stats.corrections, 0, `maior erro ${client.stats.maxError}`);
});
