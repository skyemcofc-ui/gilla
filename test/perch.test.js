// Presa parada em um lugar alto não pode ficar a salvo do caçador bot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME } from '../config/game.js';
import { Match } from '../src/round.js';
import { GameMap } from '../src/map.js';
import { v3, copy } from '../src/vec.js';

const DT = GAME.fixedStep;
const hands = (held) => [{ held, dragX: 0, dragY: 0 }, { held, dragX: 0, dragY: 0 }];
const input = (o = {}) => ({
  forward: 0, strafe: 0, yaw: 0, pitch: 0, jumpPressed: false, jumpHeld: false, autoBhop: false, use: false, part: 0, hands: hands(false), ...o,
});

/** Caçador bot a uns 4 m de uma presa humana parada em `pos`. Devolve se ele a agarrou em 12 s. */
function caught(pos, hang = false) {
  const m = new Match(7), prey = m.addHuman('Ana');
  m.start();
  while (m.phase !== 'reveal') m.step(DT);
  m.map = new GameMap('estacao');
  m.monster = m.players.find((p) => p !== prey);
  for (const p of m.players) p.alive = false;
  const { nav } = m.map, floor = nav.list.filter((n) => n.level === 0 && n.kind === 'floor' && !n.door && !n.window);
  const from = floor.filter((n) => Math.hypot(n.pos.x - pos.x, n.pos.z - pos.z) > 3.5)
    .reduce((a, b) => (Math.hypot(b.pos.x - pos.x, b.pos.z - pos.z) < Math.hypot(a.pos.x - pos.x, a.pos.z - pos.z) ? b : a));
  m.monster.spawn(copy(from.pos), 0, true); m.monster.brain.reset();
  prey.spawn(copy(pos), 0, false);
  const hold = hang ? { pitch: 0.2, hands: hands(true) } : {};
  if (hang) for (let i = 0; i < 150; i++) prey.step(input({ forward: 1, ...hold }), m.map.world, DT);
  if (hang) assert.ok(prey.move.pos.y > 2, `pendurada a ${prey.move.pos.y} m`);
  m.phase = 'hunt'; m.time = 100; m.hold = null;
  for (let t = 0; t < 12; t += DT) {
    m.stepHuman(prey, input(hold), DT); m.step(DT);
    if (m.hold) return true;
  }
  return false;
}

test('o caçador bot alcança a presa em cima de caixa, máquina e escotilha', () => {
  const map = new GameMap('estacao'), at = (p, y) => v3(p.x, y, p.z);
  const spots = [...map.crates.map((c) => at(c.pos, 1.21)), at(map.recycler.pos, 2.01), at(map.hatch.pos, 0.01)];
  assert.deepEqual(spots.filter((p) => !caught(p)), []);
});

test('o caçador bot sobe atrás da presa pendurada na parede', () => {
  for (const [c, r] of [[1, 1], [11, 1], [16, 9]]) assert.ok(caught(v3(c * 2 + 1, 0.01, r * 2 + 0.4), true), `célula ${c},${r}`);
});
