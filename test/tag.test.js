// Modo Tag: quem é tocado vira pegador, e vence quem sobrar por último.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME } from '../config/game.js';
import { Match } from '../src/round.js';
import { packInfo, packSnapshot } from '../src/net/protocol.js';
import { v3, yawOf, sub, copy } from '../src/vec.js';
import { playOn } from './helpers.js';

const DT = GAME.fixedStep;
const idle = (o = {}) => ({
  forward: 0, strafe: 0, yaw: 0, pitch: 0, jumpPressed: false, jumpHeld: false, autoBhop: false, use: false, part: 0,
  hands: [{ held: false, dragX: 0, dragY: 0 }, { held: false, dragX: 0, dragY: 0 }], ...o,
});
const reach = { hands: [{ held: false, dragX: 0, dragY: 0 }, { held: true, dragX: 0, dragY: 0 }] };

/** Rodada de Tag com um humano pegador ao lado de outro humano; bots parados longe. */
function scene() {
  const m = playOn(new Match(8), 'base'), a = m.addHuman('Pegador'), b = m.addHuman('Ana');
  m.start('tag');
  while (m.phase !== 'reveal') m.step(DT);
  const nav = m.map.nav, flat = (n) => n?.kind === 'floor' && !n.door && !n.window;
  const n = nav.list.find((x) => x.level === 0 && flat(x) && flat(nav.at(0, x.c + 1, x.r)));
  for (const p of m.players) { p.spawn(v3(1e3 + p.id * 9, 0, 1e3), 0, false); if (p.isBot) p.brain.think = () => idle(); }
  m.monster = a; a.spawn(copy(n.pos), 0, true); b.spawn(v3(n.pos.x + 1.2, 0, n.pos.z), 0, false);
  while (m.phase !== 'hunt') m.step(DT);
  m.events.length = 0;
  const run = (seconds, o = {}) => {
    for (let t = 0; t < seconds; t += DT) {
      m.stepHuman(a, idle({ yaw: yawOf(sub(b.move.pos, a.move.pos)), ...o }), DT); m.stepHuman(b, idle(), DT); m.step(DT);
    }
  };
  return { m, a, b, run };
}

test('Tag: só a mão esticada pega; quem é pego vira pegador, inteiro e vivo', () => {
  const { m, a, b, run } = scene();
  run(0.3);
  assert.equal(b.isMonster, false, 'estar perto não basta');
  run(0.3, reach);
  assert.equal(b.isMonster, true); assert.equal(b.alive, true); assert.equal(b.move.lost, 0); assert.equal(m.hold, null);
  assert.equal(a.isMonster, true, 'quem pegou continua pegador');
  assert.equal(a.score, GAME.tag.pointsTag);
  assert.deepEqual(m.events.filter((e) => e.type === 'tagged').map((e) => [e.by, e.target]), [[a.id, b.id]]);
  assert.equal(b.move.frozen, true); run(GAME.tag.stun); assert.equal(b.move.frozen, false);
  assert.equal(m.phase, 'hunt', 'ainda há dois fugindo');
});

test('Tag: a rodada acaba quando sobra um, e ele ganha os pontos', () => {
  const { m, a, b, run } = scene();
  const [, last] = m.players.filter((p) => p.isBot);
  for (const p of m.players) if (p !== b && p !== last) p.isMonster = true;
  run(0.4, reach);
  assert.equal(m.phase, 'result'); assert.deepEqual(m.result.survivors, [last.id]);
  assert.equal(last.score, GAME.tag.pointsLast); assert.equal(a.score, GAME.tag.pointsTag);
  assert.equal(b.move.frozen, false, 'o último pego não fica travado na tela de resultado');
});

test('Tag: sem itens, sem Mako e sem sonar; o tempo esgotado premia todos os que fugiram', () => {
  const { m, b, run } = scene();
  assert.equal(m.mako, null);
  assert.ok(m.map.items.every((i) => i.state !== 'world'));
  m.time = 0.05; run(0.2);
  assert.equal(m.phase, 'result'); assert.equal(m.result.survivors.length, 3); assert.equal(b.score, GAME.tag.pointsLast);
  assert.ok(!m.events.some((e) => e.type === 'sonar'));
});

test('Tag: o dono da sala escolhe quem começa pegando', () => {
  for (let seed = 1; seed <= 4; seed++) {
    const m = new Match(seed), p = m.addHuman('Ana');
    m.setMode('tag'); m.choose({ map: 0, hunter: p.id }); m.start();
    while (m.phase !== 'hunt') m.step(DT);
    assert.equal(m.monster, p); assert.deepEqual(m.players.filter((x) => x.isMonster), [p]);
  }
});

test('Tag: modo só muda entre partidas e chega aos clientes', () => {
  const m = new Match(2);
  m.setMode('tag'); m.setMode('inventado');
  assert.equal(m.mode, 'tag'); assert.equal(packInfo(m).mode, 'tag'); assert.equal(packInfo(m).rounds, GAME.tag.rounds);
  m.start(); m.setMode('monster');
  assert.equal(m.mode, 'tag');
  while (m.phase !== 'hunt') m.step(DT);
  assert.equal(packInfo(m).monster, 0, 'ninguém aparece como monstro');
  assert.deepEqual(packSnapshot(m).pl.filter((p) => p[1] & 128).map((p) => p[0]), [m.monster.id]);
});

test('Tag: partida inteira só com bots termina e distribui toques', (t) => {
  const { huntTime } = GAME.tag;
  GAME.tag.huntTime = 60; t.after(() => { GAME.tag.huntTime = huntTime; });      // metade do tempo: a suíte fica rápida
  const m = new Match(11);
  m.start('tag');
  let tags = 0, rounds = 0;
  for (let s = 0; s < 900 && m.phase !== 'end'; s += DT) {
    m.step(DT);
    for (const e of m.events.splice(0)) { if (e.type === 'tagged') tags++; if (e.type === 'result') rounds++; }
  }
  assert.equal(m.phase, 'end'); assert.equal(rounds, GAME.tag.rounds);
  assert.ok(tags >= 3, `${tags} toques`);
});
