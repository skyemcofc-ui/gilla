// Um bot de verdade faz um único trecho de rota. Usado para conferir os mapas e nos testes.
import { v3, distH, sub, yawOf } from '../../src/vec.js';

const DT = 1 / 60;

/** Começa perto do ponto de partida, virado mais ou menos para o fim; `attempt` varia a posição. Devolve se chegou. */
export function driveEdge(Match, map, from, edge, attempt = 0) {
  const m = new Match(attempt + 1), [p, monster] = m.players, a = attempt * 1.7 + from.id, off = 0.12 * attempt, to = edge.to.pos;
  m.map = map; m.monster = monster; m.phase = 'x';
  monster.spawn(v3(1e3, 0, 1e3), 0, true); monster.alive = false;
  p.spawn(v3(from.pos.x + Math.cos(a) * off, from.pos.y, from.pos.z + Math.sin(a) * off), yawOf(sub(to, from.pos)) + Math.sin(a) * 0.25 * attempt, false);
  p.brain.reset(); p.brain.path = [{ node: edge.to, kind: edge.kind, from }]; p.brain.decide = 1e9; p.brain.mode = 'x';      // só segue o trecho
  for (let t = 0; t < 9 && p.brain.path.length; t += DT) p.step(p.brain.think(p, m, DT), map.world, DT);
  return !p.brain.path.length && !p.brain.bad.size && distH(p.move.pos, to) < 1.4 && Math.abs(p.move.pos.y - to.y) < 1;
}
