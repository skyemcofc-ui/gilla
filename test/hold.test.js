// Presa na mão do monstro: escolher a parte, arrancar, soltar e o que cada perda causa.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME } from '../config/game.js';
import { MOVEMENT } from '../config/movement.js';
import { Match } from '../src/round.js';
import { aimedPart, partPosition, findPrey, canMove } from '../src/monster.js';
import { LOST } from '../src/movement.js';
import { packInput, unpackInput, packSnapshot } from '../src/net/protocol.js';
import { v3, yawOf, sub, distH, copy } from '../src/vec.js';
import { playOn } from './helpers.js';

const DT = GAME.fixedStep;
const idle = (o = {}) => ({
  forward: 0, strafe: 0, yaw: 0, pitch: 0, jumpPressed: false, jumpHeld: false, autoBhop: false, use: false, grab: false, clicks: 0, part: 0,
  hands: [{ held: false, dragX: 0, dragY: 0 }, { held: false, dragX: 0, dragY: 0 }], ...o,
});
const hands = (left, right) => [{ held: left, dragX: 0, dragY: 0 }, { held: right, dragX: 0, dragY: 0 }];

/** Caçada com um humano monstro diante de uma presa humana, em um corredor livre. */
function scene() {
  const m = playOn(new Match(5), 'base'), a = m.addHuman('Monstro'), b = m.addHuman('Presa');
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
  const grab = () => { run(DT / 2, { grab: true, hands: hands(false, true) }); run(DT / 2, { hands: hands(false, true) }); assert.ok(m.hold?.firm, 'agarrou'); };
  /** A presa clica `rate` vezes por segundo enquanto o monstro segura. Devolve quanto tempo levou para escapar. */
  const struggle = (rate, seconds) => {
    let t = 0, next = 0;
    for (; t < seconds && m.hold; t += DT) {
      let clicks = 0;
      while (next <= t) { clicks++; next += 1 / rate; }
      run(DT / 2, { hands: hands(false, true) }, { clicks: Math.min(3, clicks) });
    }
    return m.hold ? Infinity : t;
  };
  const types = () => m.events.map((e) => e.type);
  return { m, a, b, run, grab, struggle, types, yaw };
}

test('o monstro agarra com F quando está perto, e a presa segurada não anda', () => {
  const { m, a, b, run, grab, types } = scene();
  run(0.5, { hands: hands(true, true) });
  assert.equal(m.hold, null, 'encostar a mão não agarra: é o F');
  assert.equal(findPrey(a, m.players, m.map.world), b);
  run(1, {});                                    // para de deslizar antes de medir distâncias
  const at = copy(b.move.pos);
  b.move.pos = v3(a.move.pos.x + GAME.hold.reach + GAME.hold.slack + 0.6, at.y, at.z);
  assert.equal(findPrey(a, m.players, m.map.world, GAME.hold.slack), null, 'longe demais');
  run(0.1, { grab: true }); run(0.5, {});
  assert.equal(m.hold, null, 'F longe da presa não faz nada, nem fica guardado');
  b.move.pos = at;
  grab();
  assert.equal(m.hold.prey, b); assert.equal(m.hold.hand, 1);
  assert.ok(types().includes('grab')); assert.equal(b.alive, true);
  run(0.5, { hands: hands(false, true) }, { forward: 1, yaw: 2 });
  assert.ok(distH(a.move.pos, b.move.pos) < GAME.hold.distance + 0.3);
  assert.equal(b.move.frozen, true); assert.equal(a.move.frozen, true);
});

const G = GAME.hold;
const dropped = ({ m, b, types }, escaped) => {
  assert.equal(m.hold, null); assert.ok(types().includes('drop'));
  assert.equal(m.events.find((e) => e.type === 'drop').escaped, escaped);
  assert.equal(b.alive, true); assert.equal(b.move.lost, 0); assert.equal(b.move.frozen, false);
};

test('depois do F é preciso segurar um botão do mouse; soltar deixa a presa ir', () => {
  let s = scene();
  s.run(DT / 2, { grab: true }); s.run(G.graspTime - 0.2, {});
  assert.ok(s.m.hold && !s.m.hold.firm, 'ainda dá tempo de achar o botão');
  s.run(0.3, {}); dropped(s, false);

  s = scene(); s.grab();
  s.run(G.graspTime, { hands: hands(false, true) }); assert.ok(s.m.hold);
  s.run(0.1, {}); dropped(s, false);

  s = scene();                                  // chegou correndo com os braços: a troca de mão logo depois do F não derruba
  s.run(DT / 2, { grab: true, hands: hands(true, false) }); s.run(0.1, {}); s.run(G.graspTime + 0.5, { hands: hands(true, false) });
  assert.equal(s.m.hold.prey, s.b); assert.equal(s.m.hold.hand, 0);
});

test('não há relógio: sem clicar a presa fica presa; clicando muito rápido escapa em 2 a 3 s', () => {
  const s = scene(); s.grab();
  s.run(12, { hands: hands(false, true) });
  assert.equal(s.m.hold?.prey, s.b, 'doze segundos depois, ainda na mão');
  const time = (rate) => { const x = scene(); x.grab(); const t = x.struggle(rate, 12); if (t < 12) dropped(x, true); return t; };
  const [slow, fast, faster, macro] = [3, 7, 9, 60].map(time);
  assert.equal(slow, Infinity, 'clique calmo não adianta');
  assert.ok(fast > 2 && fast < 3.1, `7 cliques por segundo: ${fast.toFixed(2)} s`);
  assert.ok(faster >= 1.9 && faster < fast, `9 por segundo: ${faster.toFixed(2)} s`);
  assert.ok(macro >= 1.8, `nem um clicador automático passa do limite: ${macro.toFixed(2)} s`);
});

test('quem escapa ganha vantagem: o monstro fica parado e não agarra de novo na hora', () => {
  const s = scene(); s.grab(); s.struggle(8, 5);
  s.run(G.escapePause - 0.2, { forward: 1, grab: true });
  assert.equal(s.m.hold, null); assert.equal(s.a.move.frozen, true);
  s.run(0.4, { grab: true }); assert.equal(s.m.hold?.prey, s.b);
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
  run(G.tearHead + 0.1, { hands: hands(true, true), pitch: 0.1 });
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
  for (const clicks of [0, 1, 3]) for (const grab of [true, false]) {
    const o = unpackInput(packInput(1, idle({ part: 2, clicks, grab }))); assert.deepEqual([o.part, o.clicks, o.grab], [2, clicks, grab]);
  }
  const { m, b, grab } = scene();
  assert.equal(packSnapshot(m).hd, null);
  grab(); b.move.lost = LOST.armR;
  const s = packSnapshot(m);
  assert.equal(s.hd[0], b.id); assert.equal(s.hd[1], 1); assert.equal(s.hd[5], 1);
  assert.equal(s.pl.find((x) => x[0] === b.id)[1] >> 4, LOST.armR);
});
