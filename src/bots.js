// Cérebro dos bots. Só produz intenção (as mesmas teclas de um humano); quem move é stepMovement,
// com as mesmas constantes. Nenhum bot altera posição ou velocidade diretamente.

import { GAME } from '../config/game.js';
import { MOVEMENT } from '../config/movement.js';
import { bestStrafeOffset } from './movement.js';
import { newClimb, climbControl } from './climb.js';
import { strikeRange, eyeOf, canMove, partGone, partPosition } from './monster.js';
import { v3, dist, distH, lenH, sub, yawOf, wrapAngle, clamp, addScaled, norm } from './vec.js';

const DEG = Math.PI / 180;

export class BotBrain {
  constructor(rng) {
    this.rng = rng;
    this.turnRate = (420 + rng() * 260) * DEG;     // rad/s
    this.bhopSkill = 0.55 + rng() * 0.45;          // chance de usar bhop em cada reta
    this.reaction = GAME.botReaction[0] + rng() * (GAME.botReaction[1] - GAME.botReaction[0]);
    this.reset();
  }

  reset() {
    this.path = []; this.goal = null; this.repath = 0; this.decide = this.rng() * 0.3;
    this.mode = 'explorar'; this.strafeSide = 1; this.hopping = false;
    this.climb = 0; this.stuckT = 0; this.stuckPos = null; this.unstick = 0;
    this.known = new Map();                        // presa -> {pos, age} que o caçador lembra
    this.bad = new Map();                          // nós onde travou há pouco: evita por um tempo
    this.waited = 0; this.useCooldown = 0; this.lost = 0; this.threat = null;
    this.friend = null; this.friendFor = 0;        // modo Congela: a estátua que vai salvar, e há quanto tempo tenta
  }

  think(p, match, dt) {
    const inp = this.inp = {
      forward: 0, strafe: 0, yaw: p.move.yaw, pitch: p.move.pitch * 0.85,
      jumpPressed: false, jumpHeld: false, autoBhop: false, use: false,
      hands: [{ held: false, dragX: 0, dragY: 0 }, { held: false, dragX: 0, dragY: 0 }],
    };
    if (p.isMonster && match.hold) { this.#tear(p, match.hold, dt); return inp; }
    this.choice = null;
    if (p.move.frozen || p.move.lost !== this.lost) { this.path = []; this.climb = 0; this.lost = p.move.lost; }
    if (match.hold?.prey === p) this.#struggle(match.hold, dt);
    if (p.move.frozen || match.phase === 'result') return inp;
    this.repath -= dt; this.decide -= dt; this.useCooldown -= dt;
    for (const [id, t] of this.bad) { if (t <= dt) this.bad.delete(id); else this.bad.set(id, t - dt); }
    if (p.isMonster) this.#hunt(p, match, dt); else this.#survive(p, match, dt);
    return inp;
  }

  // ---------------------------------------------------------------- caçador

  /** Presa na mão: decide se arranca a cabeça ou os braços e puxa. */
  #tear(p, hold, dt) {
    const s = hold.prey.move, lost = s.lost;
    if (!this.choice) { const k = this.rng(); this.choice = k < 0.5 ? [3] : k < 0.85 ? [1, 2] : [2, 3]; }
    const part = this.choice.find((x) => !partGone(lost, x)) ?? 3;
    this.inp.hands[hold.hand].held = true;
    const at = partPosition(p.move.pos, s.pos, part), eye = eyeOf(p);
    this.#turn(p, yawOf(sub(at, eye)), dt);
    this.inp.pitch = p.move.pitch + (Math.atan2(at.y - eye.y, distH(at, eye)) - p.move.pitch) * Math.min(1, dt * 8);
    if (hold.time > 0.35 && hold.ready) this.inp.part = part;
  }

  /** Preso na mão do monstro: clica num ritmo sorteado a cada vez, com um instante de susto antes. */
  #struggle(hold, dt) {
    const [a, b] = GAME.hold.botClicks;
    if (this.heldIn !== hold) { this.heldIn = hold; this.clickRate = a + this.rng() * (b - a); this.nextClick = 0.35; }
    this.nextClick -= dt;
    if (this.nextClick <= 0) { this.nextClick += 1 / this.clickRate; this.inp.clicks = 1; }
  }

  #hunt(p, match, dt) {
    const world = match.map.world, eye = eyeOf(p);
    const prey = match.players.filter((x) => !x.isMonster && canMove(x) && !x.ice && x.shield < 0.6);      // quem não se mexe pode esperar
    let target = null, best = Infinity;
    for (const x of prey) {
      let k = this.known.get(x.id);
      if (!k) this.known.set(x.id, k = { pos: { ...x.move.pos }, age: 0 });
      const d = dist(p.move.pos, x.move.pos);
      const off = Math.abs(wrapAngle(yawOf(sub(x.move.pos, p.move.pos)) - p.move.yaw));
      const inView = d < 30 && (off < 1.25 || d < 4) && world.lineOfSight(eye, eyeOf(x));
      const sensed = match.sonar.active > 0 || d < x.noise || inView;
      k.age = sensed ? 0 : k.age + dt;
      if (sensed) k.pos = { ...x.move.pos };
      else if (k.age > 9) {                        // pista vaga: não fica perdido nem vê através de tudo
        k.pos = v3(x.move.pos.x + (this.rng() - 0.5) * 12, x.move.pos.y, x.move.pos.z + (this.rng() - 0.5) * 12);
        k.age = 0.5;
      }
      const score = dist(p.move.pos, k.pos);
      if (score < best) { best = score; target = x; }
    }
    if (!target) return;
    const real = dist(eye, v3(target.move.pos.x, target.move.pos.y + 0.75, target.move.pos.z));
    const visible = real < 12 && world.lineOfSight(eye, eyeOf(target));
    const nav = match.map.nav;

    if (this.repath <= 0 || !this.path.length) {
      const at = { ...this.known.get(target.id).pos };
      if (visible && !target.move.onGround) at.y -= world.raycast(at, v3(0, -1, 0), 9)?.dist ?? 0;     // vale o chão embaixo dela
      this.#goTo(p, match, nav.nearest(at));
      this.repath = visible ? 0.25 : 0.7;
    }
    if (!visible && !this.path.length) {           // chegou na pista e não há ninguém: logo procura outra
      const k = this.known.get(target.id);
      k.age = Math.max(k.age, 6.5);
    }
    // Perto e à vista: vai direto, antecipando para onde a presa corre.
    if (visible && real < 7 && Math.abs(target.move.pos.y - p.move.pos.y) < 0.9
      && nav.clearLine(p.move.pos, target.move.pos, 0) && (match.map.isMesh || p.move.pos.y > -1)) {
      const lead = addScaled(target.move.pos, target.move.vel, clamp(real / 9, 0, 0.45));
      this.#steer(p, lead, dt, real > 5);
    } else if (visible && !this.path.length) {     // em cima de caixa não há nó: encosta
      this.#steer(p, target.move.pos, dt, false);
      const up = distH(p.move.pos, target.move.pos) < 1.4 && target.move.pos.y - p.move.pos.y > 1.3;
      if (up) { this.inp.pitch = 0.5; this.inp.hands[0].held = this.inp.hands[1].held = true; }           // pendurada na parede: sobe atrás
    } else this.#follow(p, match, dt);

    if (visible && p.move.beast) this.#powers(p, match, target, real);
    if (visible && real < strikeRange() * 1.25) {
      const to = sub(target.move.pos, p.move.pos);
      this.#turn(p, yawOf(to), dt);
      this.inp.pitch = Math.atan2(target.move.pos.y + 0.75 - eye.y, Math.hypot(to.x, to.z));
      this.waited += dt;
      if (this.waited > this.reaction) { if (match.isTag) this.inp.hands[1].held = true; else this.inp.grab = real < strikeRange(); }
    } else this.waited = 0;
  }

  /** Monstro com a presa à vista: ruge quando ela foge por perto e investe quando o caminho até ela é reto. */
  #powers(p, match, target, real) {
    const s = p.move, to = target.move.pos, off = Math.abs(wrapAngle(yawOf(sub(to, s.pos)) - this.inp.yaw));
    if (s.roarWait === 0 && real > 3 && real < GAME.roar.range * 0.7 && this.rng() < 0.01) this.inp.roar = true;
    if (s.dashWait === 0 && real > 3 && real < 5.5 && off < 0.14 && Math.abs(to.y - s.pos.y) < 0.6 && this.rng() < 0.015
      && match.map.nav.clearLine(s.pos, to, 0)) this.inp.dash = true;
  }

  // ---------------------------------------------------------------- presa

  #survive(p, match, dt) {
    const m = match.threatTo(p), map = match.map, nav = map.nav;
    this.threat = m;
    const d = dist(p.move.pos, m.move.pos);
    const sees = d < 26 && map.world.lineOfSight(eyeOf(p), eyeOf(m));
    const danger = d < GAME.botFearRadius || (sees && d < 26);
    if (match.isFreeze && this.#rescue(p, match, d, sees, dt)) return;

    if (danger && this.mode !== 'fugir') { this.mode = 'fugir'; this.decide = 0; }
    if (this.decide <= 0) {
      this.decide = danger ? 0.55 : 1.4;
      if (danger) this.#pickEscape(p, match);
      else if (this.mode === 'fugir' || this.mode === 'esconder' || this.mode === 'salvar') {
        // Escapou: fica escondida enquanto o monstro rondar por perto.
        const there = this.goal && distH(p.move.pos, this.goal.pos) < 1;
        this.mode = d < 24 && this.rng() > 0.12 ? 'esconder' : 'explorar';
        if (this.mode === 'esconder' && !there && !this.goal?.hide) this.#pickEscape(p, match);
      }
      if (this.mode === 'explorar') this.#pickErrand(p, match);
    }

    if (this.mode === 'explorar' && this.useCooldown <= 0) {
      const t = map.findInteractable(p);
      const wants = t && ((t.kind === 'item' && t.ref.kind !== 'card') || t.kind === 'recycler');
      if (wants) { this.inp.use = true; this.useCooldown = 0.5; this.decide = Math.min(this.decide, 0.1); }
      else if (this.itemNear) this.#lookAt(p, this.itemNear, dt);
    }
    this.#follow(p, match, dt);
    if (this.mode === 'esconder' && !this.path.length) this.#turn(p, yawOf(sub(m.move.pos, p.move.pos)), dt * 0.3);
  }

  /** Congela: vai encostar na estátua que dá para alcançar com folga antes do pegador. Devolve se está indo. */
  #rescue(p, match, near, sees, dt) {
    const iced = match.players.filter((x) => x.ice && x !== p);
    if (this.friend && (!this.friend.ice || this.friendFor > 14)) { if (this.friend.ice) this.avoided = this.friend; this.friend = null; }
    if (!iced.length || near < (sees ? 7 : 4)) { this.friend = null; return false; }
    if (!this.friend || this.repath <= 0) {
      let best = null, bs = 1;
      for (const x of iced) {
        const guard = dist(match.threatTo(x).move.pos, x.move.pos), score = guard - dist(p.move.pos, x.move.pos) * 0.55 - (x === this.avoided ? 12 : 0);
        if (guard > 5 && score > bs) { bs = score; best = x; }
      }
      if (best !== this.friend) { this.friend = best; this.friendFor = 0; this.path = []; }
      if (!best) { this.avoided = null; this.repath = 0.5; return false; }
      this.#goTo(p, match, match.map.nav.nearest(best.move.pos), true);
      this.repath = 0.6;
    }
    this.mode = 'salvar'; this.decide = 0; this.friendFor += dt;
    const to = this.friend.move.pos, close = distH(p.move.pos, to) < 3 && Math.abs(to.y - p.move.pos.y) < 1.2 && match.map.world.lineOfSight(eyeOf(p), eyeOf(this.friend));
    if (close || !this.path.length) this.#steer(p, to, dt, false); else this.#follow(p, match, dt);
    return true;
  }

  /** Lugar que a presa alcança antes do monstro, longe dele e de preferência escondido. */
  #pickEscape(p, match) {
    const nav = match.map.nav, m = this.threat;
    const mesh = match.map.isMesh, limit = mesh ? 62 : Infinity;      // mapa grande: só interessa o que está ao alcance
    const from = nav.nearest(p.move.pos), mine = nav.distances(from, false, null, limit);
    const theirs = nav.distances(nav.nearest(m.move.pos), true, null, limit);
    const pool = mesh ? nav.list.filter((n) => mine[n.id] < 60) : nav.list;
    if (!pool.length) return;
    const mEye = eyeOf(m);
    let best = null, bs = -Infinity;
    for (let i = 0; i < 110; i++) {
      const n = pool[Math.floor(this.rng() * pool.length)];
      if (mine[n.id] > 60 || n.kind !== 'floor' || n.door || n.window || (p.move.lost && n.level === 1)) continue;
      const lead = Math.min(theirs[n.id], 60) - mine[n.id];
      if (!mesh && n.pos.y < -1 && lead < 6) continue;
      let s = lead + Math.min(theirs[n.id], 45) * 0.8;
      if (n.hide) s += 9;
      if (n.edges.length <= 3 && !n.hide) s -= 6;      // canto sem saída
      if (!match.map.world.lineOfSight(mEye, v3(n.pos.x, n.pos.y + 0.8, n.pos.z))) s += 8;
      if (lead < 0) s -= 25;
      if (s > bs) { bs = s; best = n; }
    }
    if (best) this.#goTo(p, match, best, true);
  }

  #pickErrand(p, match) {
    const map = match.map, nav = map.nav, from = nav.nearest(p.move.pos);
    const D = nav.distances(from, false);
    this.itemNear = null;
    if (p.carrying.length >= 2) {
      const cell = map.recyclerNodes()
        .reduce((a, b) => (D[b.id] < D[a.id] ? b : a));
      this.#goTo(p, match, cell);
      this.itemNear = map.recycler.pos;
      return;
    }
    let best = null, bd = 90;
    for (const it of map.items) {
      if (it.state !== 'world' || it.kind === 'card') continue;
      const n = nav.nearest(it.pos), d = n && !(p.move.lost && n.level === 1) ? D[n.id] - (it.kind === 'diamond' ? 8 : 0) : Infinity;
      if (d < bd) { bd = d; best = { n, it }; }
    }
    if (best) { this.#goTo(p, match, best.n); this.itemNear = best.it.pos; }
    else if (!this.path.length) {                      // nada para pegar: passeia, sem entrar na água
      const n = nav.list[Math.floor(this.rng() * nav.list.length)];
      if (n.kind !== 'water') this.#goTo(p, match, n);
    }
  }

  // ---------------------------------------------------------------- caminho

  #goTo(p, match, node, avoidMonster = false) {
    if (!node) return;
    const nav = match.map.nav, m = this.threat;
    // Na água, o nó mais próximo dos pés; durante uma escalada não troca de ideia.
    if (this.climb > 0) return;
    const avoid = (n, kind) => (this.bad.has(n.id) ? 14 : 0) + (p.move.lost && (kind === 'climb' || n.level === 1) ? 500 : 0)   // um braço só não escala
      + (avoidMonster ? Math.max(0, 9 - distH(n.pos, m.move.pos)) * 3 : 0);
    const path = nav.path(nav.nearest(p.move.pos), node, p.isMonster, avoid);
    if (path) { this.path = path; this.goal = node; }
  }

  #follow(p, match, dt) {
    const map = match.map, nav = map.nav, s = p.move, inp = this.inp;
    if (this.#detectStuck(p, dt)) return;
    while (this.path.length) {
      const w = this.path[0], dy = Math.abs(w.node.pos.y - s.pos.y);
      if (w.kind === 'climb' && map.isMesh && !(s.onGround && dy < 0.5 && distH(s.pos, w.node.pos) < 0.8)) break;      // a subida decide quando acabou
      const near = w.kind === 'jump' ? 0.75 : 0.55;
      if (distH(s.pos, w.node.pos) < near && (dy < 0.9 || w.node.kind === 'water')) { this.path.shift(); this.climb = 0; continue; }
      const nx = this.path[1];                     // corta cantos quando dá para ir reto
      if (nx && w.kind === 'walk' && nx.kind === 'walk' && nx.node.level === w.node.level && w.node.level < 3
        && !w.node.door && !w.node.window && w.node.kind === 'floor' && nx.node.kind === 'floor'
        && dy < 0.6 && nav.clearLine(s.pos, nx.node.pos, w.node.level)) { this.path.shift(); continue; }
      break;
    }
    if (!this.path.length) return;
    const { node, kind } = this.path[0];
    const d = distH(s.pos, node.pos);

    if (node.door && !node.door.open && d < 2.4) {
      this.#turn(p, yawOf(sub(node.pos, s.pos)), dt);
      if (this.useCooldown <= 0) { match.useDoor(p, node.door); this.useCooldown = 0.6; }
      inp.forward = d > 1.5 ? 0.6 : 0;
      return;
    }
    if (node.window && !node.window.broken && d < 1.9) {   // mesma regra do humano: mão rápida
      this.#turn(p, yawOf(sub(node.pos, s.pos)), dt);
      inp.pitch = 0;
      inp.hands[s.lost & 2 ? 0 : 1] = { held: true, dragX: 45, dragY: 0 };
      inp.forward = d > 1.2 ? 1 : 0;
      return;
    }
    if (kind === 'climb') return map.isMesh ? this.#climbMesh(p, this.path[0], dt) : this.#climbTo(p, node, dt);
    if (s.swimming || kind === 'swim' || node.kind === 'water') {
      this.#steer(p, node.pos, dt, false);
      inp.jumpHeld = s.swimming && (node.kind !== 'water' || s.waterDepth > 1.1);
      return;
    }
    if (kind === 'jump') {
      this.#steer(p, node.pos, dt, false);
      const ahead = addScaled(s.pos, norm(v3(s.vel.x, 0, s.vel.z)), 0.45);
      const edge = !map.world.bodyOverlaps(v3(ahead.x, s.pos.y - 0.4, ahead.z), 0.1, 0.35);
      if (s.onGround && edge && lenH(s.vel) > 2.5 && d > 1.2) inp.jumpPressed = true;
      return;
    }
    this.#steer(p, node.pos, dt, true);
  }

  /** Subida em mapa de malha: o mesmo controle com que a rota foi testada. */
  #climbMesh(p, { node, from }, dt) {
    if (this.climb === 0) this.climbing = newClimb();
    this.climb += dt;
    const o = climbControl(this.climbing, p.move, from.pos, node.pos, dt), inp = this.inp;
    if (o.fail) { this.bad.set(node.id, 20); this.path = []; this.climb = 0; this.repath = 0; return; }
    this.#turn(p, o.yaw, dt);
    inp.pitch = o.pitch; inp.forward = o.forward; inp.jumpPressed = o.jump;
    inp.hands[0].held = inp.hands[1].held = o.hold;
  }

  /** Para diante da borda, estica as duas mãos até ela e sobe com W, como um humano faria. */
  #climbTo(p, node, dt) {
    const s = p.move, inp = this.inp;
    const [c, r] = [Math.floor(s.pos.x / 2), Math.floor(s.pos.z / 2)];
    if (this.climb === 0) { this.climbFrom = v3((c + 0.5) * 2, s.pos.y, (r + 0.5) * 2); this.climbReady = false; }
    const dir = norm(v3(node.pos.x - this.climbFrom.x, 0, node.pos.z - this.climbFrom.z));
    const base = addScaled(this.climbFrom, dir, 0.5);
    this.climb += dt;
    if (this.climb > 7) { this.bad.set(node.id, 20); this.path = []; this.climb = 0; this.repath = 0; return; }
    const yaw = yawOf(dir);
    if (distH(s.pos, base) < 0.16 || this.climb > 1.5) this.climbReady = true;
    if (!this.climbReady && s.onGround) {
      const to = yawOf(sub(base, s.pos));           // no chão só se anda para a frente: vira e vai
      this.#turn(p, to, dt);
      if (Math.abs(wrapAngle(inp.yaw - to)) < 0.4) inp.forward = clamp(distH(s.pos, base) * 1.6, 0.2, 0.8);
      return;
    }
    this.#turn(p, yaw, dt);
    if (Math.abs(wrapAngle(inp.yaw - yaw)) > 0.25) return;
    // Mira a lateral da laje: distância real até a face, que fica a 1 m do centro da célula.
    const rise = node.pos.y - 0.1 - (s.pos.y + MOVEMENT.eyeHeight);
    const along = (s.pos.x - this.climbFrom.x) * dir.x + (s.pos.z - this.climbFrom.z) * dir.z;
    inp.pitch = node.level === 1 ? clamp(Math.atan2(rise, Math.max(0.1, 1 - along)), -0.3, 1.45) : 0.2;
    const above = s.pos.y > node.pos.y - 0.15;
    // Embaixo da laje não anda enquanto o braço estica; se ele esticou todo e não achou nada, chega mais perto.
    const reached = s.climbing || s.mantle > 0 || above || node.level !== 1;
    inp.forward = reached ? 1 : along < 0.65 && s.hands[0].extend >= MOVEMENT.armReach ? 0.3 : 0;
    const hold = !above && s.mantle === 0;
    inp.hands[0].held = hold; inp.hands[1].held = hold;
    if (hold && !s.climbing && s.onGround && along > 0.9) { this.climb = 0; this.path = []; this.repath = 0; }   // passou por baixo: refaz
  }

  #detectStuck(p, dt) {
    if (this.unstick > 0) {
      this.unstick -= dt;
      this.#turn(p, this.unstickYaw, dt);
      this.inp.forward = 1;
      this.inp.jumpHeld = true; this.inp.autoBhop = true;
      return true;
    }
    if (!this.path.length || this.climb > 0) { this.stuckT = 0; this.stuckPos = null; return false; }
    if (!this.stuckPos || dist(this.stuckPos, p.move.pos) > 0.7) { this.stuckPos = { ...p.move.pos }; this.stuckT = 0; return false; }
    this.stuckT += dt;
    if (this.stuckT < 1.1) return false;
    this.bad.set(this.path[0].node.id, 8);
    this.path = []; this.repath = 0; this.decide = Math.min(this.decide, 0.3);
    this.unstick = 0.45; this.unstickYaw = p.move.yaw + (this.rng() < 0.5 ? -1 : 1) * (1.2 + this.rng());
    this.stuckT = 0; this.stuckPos = null;
    return true;
  }

  // ---------------------------------------------------------------- volante

  #turn(p, yaw, dt) {
    const d = wrapAngle(yaw - p.move.yaw);
    this.inp.yaw = wrapAngle(p.move.yaw + clamp(d, -this.turnRate * dt, this.turnRate * dt));
  }
  #lookAt(p, pos, dt) {
    if (dist(p.move.pos, pos) > 2.2) return;
    this.lookYaw = yawOf(sub(pos, p.move.pos));
    this.#turn(p, this.lookYaw, dt);
    this.inp.pitch = -0.5;
  }

  /** Corre até o ponto; em retas longas faz bhop com strafe alternado, dentro da mesma física. */
  #steer(p, to, dt, allowHop) {
    const s = p.move, inp = this.inp, dir = sub(to, s.pos), d = Math.hypot(dir.x, dir.z);
    const want = yawOf(dir), speed = lenH(s.vel);
    const straight = d > (this.hopping ? 4 : 7);
    if (!straight || !allowHop) this.hopping = false;
    else if (!this.hopping && s.onGround && speed > 4.5) {
      const err = Math.abs(wrapAngle(yawOf(s.vel) - want));
      if (err < 0.3 && this.rng() < this.bhopSkill * dt * 6) this.hopping = true;
    }
    if (this.hopping) {
      inp.jumpHeld = true; inp.autoBhop = true;
      if (!s.onGround && speed > 3) {
        const vYaw = yawOf(s.vel), err = wrapAngle(want - vYaw);
        // yaw positivo gira para a esquerda; strafe para o lado em que falta virar.
        if (Math.abs(err) > 5 * DEG) this.strafeSide = err > 0 ? -1 : 1;
        this.#turn(p, vYaw + this.strafeSide * bestStrafeOffset(speed, MOVEMENT.runSpeed, dt), dt);
        inp.strafe = this.strafeSide;
        return;
      }
    }
    this.#turn(p, want, dt);
    // Anda para o alvo mesmo enquanto o corpo ainda está virando.
    const off = wrapAngle(want - inp.yaw);
    const k = d < 0.8 ? 0.7 : 1;
    inp.forward = Math.cos(off) * k; inp.strafe = -Math.sin(off) * k;
  }
}
