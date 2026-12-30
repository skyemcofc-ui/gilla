// Entrada de gente: botões segurados de qualquer jeito, sem tempo nem ângulo exatos.
import test from 'node:test';
import assert from 'node:assert/strict';
import { World } from '../src/collision.js';
import { createMoveState, stepMovement } from '../src/movement.js';
import { v3 } from '../src/vec.js';

const DT = 1 / 60, FACE = 5;                 // o obstáculo começa a 5 m da origem
const hand = (held) => ({ held, dragX: 0, dragY: 0 });
const input = (yaw, pitch, forward, held) => ({
  forward, strafe: 0, yaw, pitch, jumpPressed: false, jumpHeld: false, autoBhop: false, hands: [hand(held), hand(held)],
});
const SIDES = [[0, 0, -1], [Math.PI / 2, -1, 0], [Math.PI, 0, 1], [-Math.PI / 2, 1, 0]];   // yaw e direção

/** Segundos até estar de pé no topo, ou null. `walkAt`: quando o W entra, com os dois botões já segurados. */
function climb({ bottom, top, side, start, pitch, walkAt }) {
  const [yaw, x, z] = side, w = new World();
  w.addBox(-60, -1, -60, 60, 0, 60);
  const a = [x * FACE, z * FACE], b = [x * (FACE + 4), z * (FACE + 4)], wide = [x ? 0 : 3, z ? 0 : 3];
  w.addBox(Math.min(a[0], b[0]) - wide[0], bottom, Math.min(a[1], b[1]) - wide[1], Math.max(a[0], b[0]) + wide[0], top, Math.max(a[1], b[1]) + wide[1]);
  const s = createMoveState(v3(x * (FACE - start), 0, z * (FACE - start)), yaw);
  for (let t = 0; t < 5; t += DT) {
    stepMovement(s, input(yaw, pitch, t >= walkAt ? 1 : 0, s.pos.y < top - 0.2), w, DT);
    s.events.length = 0;
    if (s.onGround && s.pos.y > top - 0.05) return t;
  }
  return null;
}

function everyWay(shape, starts, pitches) {
  const failed = [];
  for (const side of SIDES) for (const start of starts) for (const pitch of pitches) for (const walkAt of [0, 0.4]) {
    if (climb({ ...shape, side, start, pitch, walkAt }) === null) failed.push({ yaw: side[0], start, pitch, walkAt });
  }
  assert.deepEqual(failed, []);
}

test('parede de 4 m e caixa: segurar os dois botões e W sobe de qualquer distância', () => {
  everyWay({ bottom: 0, top: 4 }, [0.5, 1.2, 2.5, 4], [0, 0.25, 0.5]);
  everyWay({ bottom: 0, top: 1.2 }, [0.5, 1.2, 2.5, 4], [0, 0.25, 0.5]);
});

test('mezanino: olhar para cima e chegar segurando os dois botões sobe pela borda', () => {
  everyWay({ bottom: 2.2, top: 2.4 }, [2.5, 4], [0.25, 0.5, 0.8]);
});
