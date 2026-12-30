// Presa na mão do monstro: escolher a parte, arrancar, soltar e o que cada perda causa.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME } from '../config/game.js';
import { MOVEMENT } from '../config/movement.js';
import { Match } from '../src/round.js';
import { aimedPart, partPosition, findTagged, canMove } from '../src/monster.js';
import { LOST } from '../src/movement.js';
import { packInput, unpackInput, packSnapshot } from '../src/net/protocol.js';
import { v3, yawOf, sub, distH, copy } from '../src/vec.js';

const DT = GAME.fixedStep;
const idle = (o = {}) => ({
  forward: 0, strafe: 0, yaw: 0, pitch: 0, jumpPressed: false, jumpHeld: false, autoBhop: false, use: false, part: 0,
  hands: [{ held: false, dragX: 0, dragY: 0 }, { held: false, dragX: 0, dragY: 0 }], ...o,
});
const hands = (left, right) => [{ held: left, dragX: 0, dragY: 0 }, { held: right, dragX: 0, dragY: 0 }];

/** Caçada com um humano monstro diante de uma presa humana, em um corredor livre. */
function scene() {
  const m = new Match(5), a = m.addHuman('Monstro'), b = m.addHuman('Presa');
  m.start();
  while (m.phase !== 'reveal') m.step(DT);
  m.monster = a;
  const n = m.map.nav.list.find((x) => x.level === 0 && x.kind === 'floor' && !x.door && !x.window
    && [1, 2].every((k) => { const y = m.map.nav.at(0, x.c + k, x.r); return y?.kind === 'floor' && !y.door && !y.window; }));
  for (const p of m.players) { p.spawn(v3(1e3 + p.id * 9, 0, 1e3), 0, false); if (p.isBot) p.brain.think = () => idle(); }
  a.spawn(copy(n.pos), 0, true); b.spawn(v3(n.pos.x + 1.2, 0, n.pos.z), 0, false);
  while (m.phase !== 'hunt') m.step(DT);
  m.events.length = 0;
  const yaw = () => yawOf(sub(b.move.pos, a.move.pos));
  const run = (seconds, o, prey = {}) => {
    for (let t = 0; t < seconds; t += DT) { m.stepHuman(a, idle({ yaw: yaw(), ...o }), DT); m.stepHuman(b, idle(prey), DT); m.step(DT); }
  };
  const grab = () => { for (let i = 0; i < 40 && !m.hold; i++) run(DT / 2, { hands: hands(false, true) }); assert.ok(m.hold, 'agarrou'); };
  const types = () => m.events.map((e) => e.type);
  return { m, a, b, run, grab, types, yaw };
}

test('o monstro só pega com a mão, e a presa segurada não anda', () => {
  const { m, a, b, run, grab, types } = scene();
  run(0.3, {});
  assert.equal(m.hold, null, 'encostado sem esticar o braço não pega');
  assert.equal(findTagged(a, m.players, m.map.world), null);
  grab();
  assert.equal(m.hold.prey, b); assert.equal(m.hold.hand, 1);
  assert.ok(types().includes('grab')); assert.equal(b.alive, true);
  run(0.5, { hands: hands(false, true) }, { forward: 1, yaw: 2 });
  assert.ok(distH(a.move.pos, b.move.pos) < GAME.hold.distance + 0.3);
  assert.equal(b.move.frozen, true); assert.equal(a.move.frozen, true);
});

test('soltar o botão ou demorar demais deixa a presa escapar inteira', () => {
  for (const letGo of [true, false]) {
    const { m, b, run, grab, types } = scene();
    grab();
    if (letGo) run(0.1, {}); else run(GAME.hold.maxTime + 0.1, { hands: hands(false, true) });
    assert.equal(m.hold, null); assert.ok(types().includes('drop'));
    assert.equal(b.alive, true); assert.equal(b.move.lost, 0); assert.equal(b.move.frozen, false);
  }
});

test('arrancar um braço: a mão some, a outra continua; os dois: vivo, mas imóvel', () => {
  const { m, a, b, run, grab, types } = scene();
  grab();
  run(0.1, { hands: hands(false, true) });
  run(GAME.hold.tearArm + 0.1, { hands: hands(false, true), part: 1 });
  assert.equal(b.move.lost, LOST.armL); assert.equal(b.alive, true);
  assert.equal(m.hold.prey, b, 'com um braço só, continua na mão');
  run(0.5, { hands: hands(false, true), part: 1 });
  assert.equal(b.move.lost, LOST.armL, 'a próxima parte pede um puxão novo');

  run(0.1, { hands: hands(false, true) });
  run(GAME.hold.tearArm + 0.1, { hands: hands(false, true), part: 2 });
  assert.equal(b.move.lost, LOST.arms); assert.equal(b.alive, true); assert.equal(canMove(b), false);
  assert.equal(m.hold, null); assert.equal(a.catches, 1);
  assert.equal(types().filter((t) => t === 'tear').length, 2); assert.ok(!types().includes('caught'));
  const at = copy(b.move.pos);
  run(1, {}, { forward: 1, jumpPressed: true, hands: hands(true, true) });
  assert.ok(distH(at, b.move.pos) < 0.05, 'sem braços não se mexe'); assert.equal(b.move.hands[0].extend, 0);
});

test('com um braço, só a mão que sobrou estica', () => {
  const { b, m } = scene();
  b.move.lost = LOST.armL;
  for (let i = 0; i < 6; i++) m.stepHuman(b, idle({ hands: hands(true, true) }), DT);
  assert.equal(b.move.hands[0].extend, 0); assert.equal(b.move.hands[0].gripping, false);
  assert.ok(b.move.hands[1].extend > 0.5 || b.move.hands[1].gripping);
});

test('arrancar a cabeça elimina; a mira e a outra mão escolhem a parte', () => {
  const { m, a, b, run, grab, types } = scene();
  grab();
  const eye = v3(a.move.pos.x, a.move.pos.y + MOVEMENT.eyeHeight, a.move.pos.z);
  for (const part of [1, 2, 3]) {
    const to = sub(partPosition(a.move.pos, b.move.pos, part), eye);
    assert.equal(aimedPart(a.move.pos, yawOf(to), Math.atan2(to.y, Math.hypot(to.x, to.z)), b.move.pos, 0), part);
  }
  run(0.1, { hands: hands(false, true), pitch: 0.1 });
  run(GAME.hold.tearHead + 0.1, { hands: hands(true, true), pitch: 0.1 });
  assert.equal(b.alive, false); assert.equal(m.hold, null); assert.equal(a.catches, 1);
  assert.deepEqual(m.events.filter((e) => e.type === 'tear').map((e) => [e.part, e.target]), [['head', b.id]]);
  assert.ok(types().includes('caught'));
});

test('a caçada termina quando nenhuma presa consegue mais se mover', () => {
  const { m, b, run } = scene();
  for (const p of m.players) if (p !== m.monster && p !== b) p.move.lost = LOST.arms;
  run(0.1, {});
  assert.equal(m.phase, 'hunt');
  b.move.lost = LOST.arms; run(0.1, {});
  assert.equal(m.phase, 'result'); assert.equal(m.result.winner, 'monster');
});

test('rede: a parte escolhida e a presa na mão atravessam o protocolo', () => {
  for (const part of [0, 1, 2, 3]) assert.equal(unpackInput(packInput(1, idle({ part, hands: hands(true, false) }))).part, part);
  const { m, b, grab } = scene();
  assert.equal(packSnapshot(m).hd, null);
  grab(); b.move.lost = LOST.armR;
  const s = packSnapshot(m);
  assert.equal(s.hd[0], b.id); assert.equal(s.hd[1], 1);
  assert.equal(s.pl.find((x) => x[0] === b.id)[1] >> 4, LOST.armR);
});
