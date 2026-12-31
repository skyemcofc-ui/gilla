import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME } from '../config/game.js';
import { Match } from '../src/round.js';
import { GameMap } from '../src/map.js';
import { MAPS } from '../src/mapdata.js';
import { playOn, PLAN_MAPS } from './helpers.js';
import { Mako } from '../src/monster.js';
import { v3, lenH } from '../src/vec.js';
import { MOVEMENT } from '../config/movement.js';

const DT = 1 / 60;
const idle = (o = {}) => ({
  forward: 0, strafe: 0, yaw: 0, pitch: 0, jumpPressed: false, jumpHeld: false, autoBhop: false, use: false,
  hands: [{ held: false, dragX: 0, dragY: 0 }, { held: false, dragX: 0, dragY: 0 }], ...o,
});
function until(m, phase, limit = 200) {
  for (let t = 0; t < limit && m.phase !== phase; t += DT) m.step(DT);
  assert.equal(m.phase, phase);
}

test('partida só de bots roda 7 rodadas, com voto e monstro, sem ninguém sair do mapa', (t) => {
  const m = playOn(new Match(11), 'base'), seen = { reveal: 0, result: 0, voted: 0 }, { huntTime } = GAME;
  GAME.huntTime = 60; t.after(() => { GAME.huntTime = huntTime; });      // metade do tempo: a suíte fica rápida
  m.start();
  for (let s = 0; s < 7 * 160 && m.phase !== 'end'; s += DT) {
    m.step(DT);
    for (const e of m.events.splice(0)) if (e.type in seen) seen[e.type]++;
    if (m.phase !== 'hunt') continue;
    for (const p of m.players) if (p.alive) {
      assert.ok(Number.isFinite(p.move.pos.x) && p.move.pos.y > -9 && p.move.pos.y < 5, `${p.name} em ${JSON.stringify(p.move.pos)}`);
      assert.ok(lenH(p.move.vel) <= MOVEMENT.maxBhopSpeed + 0.01);
    }
  }
  assert.deepEqual(seen, { reveal: 7, result: 7, voted: 7 });
});

test('humano entra no lugar de um bot e, ao sair, o bot volta', () => {
  const m = new Match(1);
  const p = m.addHuman('Ana');
  assert.equal(m.players.length, GAME.matchSize);
  assert.equal(m.humans.length, 1);
  m.removeHuman(p);
  assert.equal(m.players.length, GAME.matchSize);
  assert.equal(m.humans.length, 0);
  for (let i = 0; i < 6; i++) m.addHuman(`P${i}`);
  assert.equal(m.players.length, 6);
  assert.equal(m.players.filter((x) => x.isBot).length, 0);
});

test('o voto de uma pessoa vence os dos bots; sem voto de gente, os bots decidem', () => {
  for (let seed = 1; seed <= 8; seed++) {
    const m = new Match(seed), p = m.addHuman('Ana');
    m.start(); m.vote(p, 3); until(m, 'reveal');
    assert.equal(m.votes.size, GAME.matchSize, 'os bots também votaram');
    assert.equal(m.map.id, MAPS[3].id);
    const other = new Match(seed); other.addHuman('Ana');
    other.start(); until(other, 'reveal');
    assert.ok(other.map.def.main);
  }
});

test('o dono da sala fixa o mapa e o monstro, e pode voltar para votação e sorteio', () => {
  const m = new Match(4), p = m.addHuman('Ana'), q = m.addHuman('Beto'), i = MAPS.findIndex((x) => x.id === 'base');
  for (const bad of [{ map: -1 }, { map: 99 }, { map: 'length' }, { map: 1.5 }, { hunter: 99 }, { hunter: 'x' }, {}]) m.choose(bad);
  assert.deepEqual(m.choice, { map: null, hunter: 0 });
  m.choose({ map: i }); m.choose({ hunter: q.id });
  assert.deepEqual(m.choice, { map: i, hunter: q.id }, 'um campo não apaga o outro');
  m.start(); m.vote(p, (i + 1) % MAPS.length);
  assert.equal(m.votes.size, 0, 'com o mapa escolhido não há votação');
  assert.ok(m.time <= GAME.chosenTime);
  const nextRound = () => { m.time = 0; until(m, 'result'); m.time = 0; until(m, 'reveal'); };
  until(m, 'reveal');
  assert.equal(m.map.id, 'base'); assert.equal(m.monster, q);
  until(m, 'hunt'); nextRound();
  assert.equal(m.map.id, 'base'); assert.equal(m.monster, q, 'vale para as rodadas seguintes');

  // Durante a votação, escolher encurta a espera; desfazer devolve a decisão aos votos e ao sorteio.
  m.choose({ map: null, hunter: 0 });
  until(m, 'hunt'); m.time = 0; until(m, 'result'); m.time = 0; until(m, 'vote');
  m.vote(p, 3); m.vote(q, 3); until(m, 'reveal');
  assert.equal(m.map.id, MAPS[3].id); assert.notEqual(m.monster, q, 'quem já foi monstro sai do sorteio');
  until(m, 'hunt'); m.time = 0; until(m, 'result'); m.time = 0; until(m, 'vote');
  m.choose({ map: i, hunter: p.id }); assert.ok(m.time <= GAME.chosenTime);
  until(m, 'reveal'); assert.equal(m.map.id, 'base'); assert.equal(m.monster, p);
  m.removeHuman(p); assert.equal(m.choice.hunter, 0, 'quem saiu não continua escolhido no corpo do bot');
});

test('coletar, reciclar, cartão, porta trancada e janela', () => {
  const m = playOn(new Match(3), 'reciclagem'), p = m.addHuman('Ana');
  m.start(); until(m, 'hunt');
  p.spawn(v3(1, 0, 1), 0, false);
  if (m.monster === p) m.monster = m.players.find((x) => x !== p);
  const { map } = m;
  const goTo = (pos) => { p.move.pos = v3(pos.x, pos.y, pos.z + 0.9); };
  const use = () => m.stepHuman(p, idle({ pitch: -0.6, use: true }), DT);

  const gold = map.items.find((i) => i.kind === 'gold' && i.pos.y === 0 && i.state === 'world');
  goTo(gold.pos); use();
  assert.equal(p.carrying.length, 1);
  const r = map.recycler.pos;
  p.move.pos = v3(r.x, 0, r.z + 1.3); use();
  assert.equal(p.carrying.length, 0);
  assert.equal(p.score, GAME.itemValue.gold);

  const door = map.doors.find((d) => d.needsCard);
  m.useDoor(p, door);
  assert.equal(door.open, false, 'sem cartão não abre');
  goTo(map.items.find((i) => i.kind === 'card').pos); use();
  assert.equal(p.hasCard, true);
  m.useDoor(p, door);
  assert.equal(door.open, true);

  const w = map.windows.find((x) => x.alongX);
  const hit = (dragX) => {
    p.move.pos = v3(w.pos.x, 0, w.pos.z + 1); p.move.vel = v3();
    const punch = idle({ hands: [{ held: true, dragX, dragY: 0 }, { held: false, dragX, dragY: 0 }] });
    for (let i = 0; i < 15; i++) m.stepHuman(p, punch, DT);      // o braço leva um instante para chegar
    for (let i = 0; i < 20; i++) m.stepHuman(p, idle(), DT);     // solta e espera o cooldown
  };
  hit(0);
  assert.equal(w.broken, false, 'encostar devagar não quebra');
  hit(80);
  assert.equal(w.broken, true, 'mão rápida quebra');
});

test('plataforma afunda sob os pés, molha e chama o Mako', () => {
  const m = playOn(new Match(4), 'base'), p = m.addHuman('Ana');
  m.start(); until(m, 'hunt');
  if (m.monster === p) m.monster = m.players.find((x) => x !== p);
  const pf = m.map.platforms[0];
  p.spawn(v3(pf.pos.x, -5, pf.pos.z), 0, false);
  m.events.length = 0;
  let wetAt = 0;
  for (let t = 0; t < 3 && !wetAt; t += DT) {
    m.stepHuman(p, idle(), DT); m.step(DT);
    if (m.events.some((e) => e.type === 'mako' && e.by === p.id)) wetAt = t;
  }
  assert.ok(pf.sink > 0.3);
  assert.ok(wetAt > 0.3 && wetAt < 1.5, `molhou em ${wetAt}s`);
});

test('bot carregado vai até encostado na máquina e recicla', () => {
  for (const def of PLAN_MAPS) {
    const m = new Match(9);
    m.start(); until(m, 'hunt');
    m.map = new GameMap(def.id); m.mako = new Mako(m.map, 1);
    const p = m.players.find((x) => !x.isMonster), { nav, items, recycler } = m.map;
    for (const q of m.players) q.alive = q === p || q.isMonster;
    m.monster.spawn(v3(1e3, 0, 1e3), 0, true); m.monster.brain.think = () => idle();     // longe: a presa fica tranquila
    const far = nav.list.find((n) => n.level === 0 && n.kind === 'floor' && !n.door && !n.window && Math.hypot(n.pos.x - recycler.pos.x, n.pos.z - recycler.pos.z) > 8);
    p.spawn(v3(far.pos.x, 0, far.pos.z), 0, false); p.brain.reset();
    p.carrying = items.filter((i) => i.kind === 'gold').slice(0, 2);
    for (const i of items) i.state = p.carrying.includes(i) ? 'carried' : 'done';
    for (let t = 0; t < 40 && !p.score; t += DT) m.step(DT);
    assert.equal(p.score, 2 * GAME.itemValue.gold, def.id);
  }
});
