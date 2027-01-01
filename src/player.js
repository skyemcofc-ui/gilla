// Um participante da partida. Humano e bot são o mesmo objeto; só muda quem produz a intenção.
import { MOVEMENT } from '../config/movement.js';
import { createMoveState, stepMovement } from './movement.js';
import { v3, lenH } from './vec.js';

// Cores do pelo por vaga: sólidas e bem distintas entre si.
export const COLORS = [0x2638e0, 0x35353c, 0xd9a514, 0xc42a1c, 0x2f9e44, 0x8a3fd1, 0x18b4c6, 0xd9d4c8];

export class Player {
  constructor({ id, name, isBot, seat }) {
    this.id = id; this.name = name; this.isBot = isBot; this.seat = seat;
    this.brain = null;
    this.move = createMoveState(v3());
    this.alive = false;
    this.isMonster = false;      // é caçador: o monstro ou, no Tag e no Congela, qualquer pegador
    this.carrying = []; this.hasCard = false;
    this.score = 0; this.gold = 0; this.diamonds = 0; this.catches = 0;
    this.noise = 0;              // raio (m) em que um bot caçador consegue ouvi-lo agora
    this.tagCooldown = 0;
    this.stun = 0;               // s parado depois de virar pegador
    this.ice = 0;                // modo Congela: s como estátua (0 = livre)
    this.shield = 0;             // s em que não pode ser congelado de novo
  }

  resetMatch() { this.score = this.gold = this.diamonds = this.catches = 0; }

  spawn(pos, yaw, isMonster) {
    this.move = createMoveState(pos, yaw);
    this.move.speedMult = isMonster ? MOVEMENT.monsterSpeedMult : 1;
    this.move.beast = isMonster;
    this.isMonster = isMonster; this.alive = true;
    this.carrying = []; this.hasCard = false; this.noise = 0; this.tagCooldown = 0; this.stun = this.ice = this.shield = 0; this.safe = null; this.grabWish = 0;
  }

  step(input, world, dt) {
    const s = this.move;
    stepMovement(s, input, world, dt);
    const events = s.events;
    s.events = [];
    let loud = lenH(s.vel) > 3 ? 9 : 2.5;
    if (events.some((e) => e.type === 'land' || e.type === 'jump' || e.type === 'grip')) loud = 13;
    this.noise = Math.max(loud, this.noise - 14 * dt);
    return events;
  }
}
