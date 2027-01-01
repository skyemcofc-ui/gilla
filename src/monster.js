// Modo monstro: quem é, golpe, sonar e o Mako do corredor alagado.
import { GAME } from '../config/game.js';
import { MOVEMENT } from '../config/movement.js';
import { eyePosition, LOST } from './movement.js';
import { v3, dist, distH, dot, lookDir, norm, sub, clamp, yawOf, copy } from './vec.js';

/** Sorteio sem repetição: ninguém é monstro de novo antes de todos terem sido. */
export class MonsterBag {
  constructor(rng) { this.rng = rng; this.done = new Set(); }
  /** chosen: quem o dono da sala escolheu; também sai do sorteio até todos terem sido. */
  pick(players, chosen = null) {
    if (chosen) { this.done.add(chosen.id); return chosen; }
    let pool = players.filter((p) => !this.done.has(p.id));
    if (!pool.length) { this.done.clear(); pool = players; }
    const p = pool[Math.floor(this.rng() * pool.length)];
    this.done.add(p.id);
    return p;
  }
}

const chest = (p) => v3(p.move.pos.x, p.move.pos.y + 0.75, p.move.pos.z);

// ---------------------------------------------------------------- presa na mão

/** Partes que o monstro pode arrancar. O índice é o que vai na rede e nas teclas 1, 2 e 3. */
export const PARTS = [null, 'armL', 'armR', 'head'];
const PART_BIT = [0, LOST.armL, LOST.armR, LOST.head];
export const partGone = (lost, part) => (lost & PART_BIT[part]) !== 0;
export const partBit = (part) => PART_BIT[part];
export const canMove = (p) => p.alive && (p.move.lost & LOST.arms) !== LOST.arms;

/**
 * Onde está cada parte da presa segurada. Ela é virada de frente para o monstro, então o braço
 * esquerdo dela fica à direita de quem olha.
 */
export function partPosition(monsterPos, preyPos, part) {
  const d = norm(v3(preyPos.x - monsterPos.x, 0, preyPos.z - monsterPos.z));
  const side = part === 1 ? 0.42 : part === 2 ? -0.42 : 0;
  return v3(preyPos.x - d.z * side, preyPos.y + (part === 3 ? 1.12 : 0.62), preyPos.z + d.x * side);
}

/** Parte mais perto da mira do monstro, entre as que ainda existem. */
export function aimedPart(monsterPos, yaw, pitch, preyPos, lost) {
  const eye = v3(monsterPos.x, monsterPos.y + MOVEMENT.eyeHeight, monsterPos.z), look = lookDir(yaw, pitch);
  let best = 3, bd = -Infinity;
  for (const part of [1, 2, 3]) {
    if (partGone(lost, part)) continue;
    const k = dot(norm(sub(partPosition(monsterPos, preyPos, part), eye)), look);
    if (k > bd) { bd = k; best = part; }
  }
  return best;
}

// ---------------------------------------------------------------- golpe

/** Tag e Congela: quem alguma mão estendida do pegador alcança neste passo: { prey, hand } ou null. */
export function findTagged(monster, players, world) {
  const eye = eyePosition(monster.move);
  // O golpe só alcança até onde a mão já esticou (ou onde ela está agarrada, ao lado da presa).
  const reach = monster.tagCooldown > 0 ? 0 : Math.max(...monster.move.hands.map((h) => (h.gripping ? GAME.tagReach : h.held ? h.extend + 0.35 : 0)));
  const look = lookDir(monster.move.yaw, monster.move.pitch);
  if (reach === 0) return null;
  const clear = (c, d) => { const u = norm(sub(c, eye)); return !world.raycast(eye, u, d - 0.05); };      // vidro inteiro também barra
  const hand = monster.move.hands[1].held && (monster.move.hands[1].extend >= monster.move.hands[0].extend || !monster.move.hands[0].held) ? 1 : 0;
  let best = null, bd = Infinity;
  for (const p of players) {
    if (!p.alive || p === monster) continue;
    const c = chest(p), d = dist(eye, c);
    const touching = distH(monster.move.pos, p.move.pos) < GAME.tagBodyDistance && Math.abs(monster.move.pos.y - p.move.pos.y) < 1.2;
    const hit = d < Math.min(reach, GAME.tagReach) && dot(norm(sub(c, eye)), look) > GAME.tagCone;
    if ((touching || hit) && d < bd && Math.abs(monster.move.pos.y - p.move.pos.y) < GAME.hold.maxRise && clear(c, d)) { best = p; bd = d; }
  }
  return best && { prey: best, hand };
}

/** Os corpos se encostam, sem parede no meio? */
export function touching(a, b, world, reach) {
  const p = a.move.pos, q = b.move.pos;
  return distH(p, q) < reach && Math.abs(p.y - q.y) < 1.3 && world.lineOfSight(chest(a), chest(b));
}

/** Presa que o monstro pode agarrar com F agora: perto, mais ou menos à frente e sem parede no meio. */
export function findPrey(monster, players, world, slack = 0) {
  const cfg = GAME.hold, m = monster.move, eye = eyePosition(m), look = lookDir(m.yaw, m.pitch);
  let best = null, bd = cfg.reach + slack;
  for (const p of players) {
    if (!p.alive || p.id === monster.id || Math.abs(m.pos.y - p.move.pos.y) > cfg.maxRise) continue;
    const c = chest(p), d = dist(eye, c), u = norm(sub(c, eye));
    const close = distH(m.pos, p.move.pos) < GAME.tagBodyDistance;
    if (d < bd && (close || dot(u, look) > cfg.cone) && !world.raycast(eye, u, d - 0.05)) { best = p; bd = d; }
  }
  return best;
}

export class Sonar {
  constructor() { this.reset(); }
  reset() { this.next = GAME.sonarInterval; this.active = 0; }
  /** Devolve true no instante do pulso. */
  step(dt) {
    this.active = Math.max(0, this.active - dt);
    this.next -= dt;
    if (this.next > 0) return false;
    this.next += GAME.sonarInterval;
    this.active = GAME.sonarDuration;
    return true;
  }
}

// ---------------------------------------------------------------- Mako

const makoRound = (round) => clamp(Math.floor(round), 1, GAME.mako.maxRound) - 1;
/** Velocidade máxima do Mako na rodada (cresce até a 7ª). */
export const makoSpeed = (round) => GAME.mako.baseSpeed + GAME.mako.speedPerRound * makoRound(round);
/** Aceleração até chegar na velocidade máxima; também cresce por rodada. */
export const makoAcceleration = (round) => GAME.mako.baseAccel + GAME.mako.accelPerRound * makoRound(round);

export class Mako {
  constructor(map, round) {
    this.map = map;
    this.maxSpeed = makoSpeed(round); this.accel = makoAcceleration(round);
    const w = map.water[0];
    this.low = map.isMesh ? w.min.y + 0.5 : -7.6; this.high = map.isMesh ? w.max.y - 0.4 : -5.75;
    this.home = map.isMesh ? v3(...map.data.makoHome) : this.#den(map);
    this.pos = copy(this.home); this.yaw = 0; this.speed = 0;
    this.target = null; this.dry = 0;
  }

  /** Toca no fundo do trecho mais distante da escada. */
  #den(map) {
    const cells = map.nav.list.filter((n) => n.kind === 'water');
    const stair = map.nav.list.find((n) => n.kind === 'stair' && map.low(n.c, n.r) === '5');
    const far = cells.reduce((a, b) => (distH(b.pos, stair.pos) > distH(a.pos, stair.pos) ? b : a));
    return v3(far.pos.x, -7.3, far.pos.z);
  }

  get chasing() { return this.target !== null; }

  /** Devolve { started } quando começa a perseguir e { caught } quando alcança. */
  step(dt, players) {
    const wet = players.filter((p) => p.alive && !p.isMonster && p.move.waterDepth > 0.02);
    let started = null;
    if (!this.target && wet.length) {
      this.target = wet.reduce((a, b) => (dist(b.move.pos, this.pos) < dist(a.move.pos, this.pos) ? b : a));
      this.dry = 0; started = this.target;
    }
    let goal = this.home, top = 1.6;
    if (this.target) {
      const t = this.target;
      this.dry = t.move.waterDepth > 0.02 ? 0 : this.dry + dt;
      if (!t.alive || this.dry > GAME.mako.loseInterest) this.target = null;
      else { goal = v3(t.move.pos.x, t.move.pos.y + 0.2, t.move.pos.z); top = this.maxSpeed; }
    }
    this.#swim(goal, top, dt);
    const t = this.target;
    if (t && t.move.waterDepth > 0.02 && dist(this.pos, v3(t.move.pos.x, this.pos.y, t.move.pos.z)) < GAME.mako.catchDistance
      && Math.abs(this.pos.y - t.move.pos.y) < 1.4) {
      this.target = null;
      return { started, caught: t };
    }
    return { started, caught: null };
  }

  #swim(goal, top, dt) {
    const to = sub(goal, this.pos), d = Math.hypot(to.x, to.y, to.z);
    const want = d < 0.3 ? 0 : Math.min(top, d * 4);
    this.speed += clamp(want - this.speed, -this.accel * 2 * dt, this.accel * dt);
    if (d < 0.05) return;
    const step = Math.min(this.speed * dt, d) / d;
    const next = v3(this.pos.x + to.x * step, clamp(this.pos.y + to.y * step, this.low, this.high), this.pos.z + to.z * step);
    // Só existe dentro d'água; desliza pela margem em vez de sair.
    if (this.#wet(next.x, this.pos.z)) this.pos.x = next.x;
    if (this.#wet(this.pos.x, next.z)) this.pos.z = next.z;
    this.pos.y = next.y;
    if (Math.hypot(to.x, to.z) > 0.2) this.yaw = yawOf(to);
  }
  #wet(x, z) {
    const m = 0.35;
    return this.map.water.some((w) => x > w.min.x + m && x < w.max.x - m && z > w.min.z + m && z < w.max.z - m);
  }
}

/** Distância em que um bot caçador bate ou agarra. */
export const strikeRange = () => GAME.tagReach * 0.92;
export const eyeOf = (p) => v3(p.move.pos.x, p.move.pos.y + MOVEMENT.eyeHeight, p.move.pos.z);
