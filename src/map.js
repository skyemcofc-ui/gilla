// Base: transforma a planta em colisores, portas, janelas, itens, água e plataformas.
// Não desenha nada (isso fica em render/mapView.js), então roda igual no servidor e no cliente.
import { GAME } from '../config/game.js';
import { MOVEMENT } from '../config/movement.js';
import { World } from './collision.js';
import { CELL, mapById } from './mapdata.js';
import { NavGraph } from './nav.js';
import { v3, dist, distH, dot, lookDir, clamp, norm, sub } from './vec.js';

export const LEVEL = {
  ceiling: 4.2, opening: 2.6, slab: 0.4, mezzTop: 2.4, mezzBottom: 2.2,
  lower: -5, waterTop: -5.35, waterFloor: -8.2, stairStep: 0.25,
};
const DOOR_TIME = 0.45;

export class GameMap {
  constructor(id, { dry = false } = {}) {
    this.def = mapById(id);
    this.id = this.def.id;
    this.dry = dry;              // sem água (modo Tag); só os mapas em malha usam
    this.doors = []; this.windows = []; this.platforms = []; this.items = []; this.crates = [];
    this.mezz = []; this.stairs = []; this.hides = []; this.water = [];
    this.spawns = { prey: [], monster: [] };
    this.hatch = null; this.recycler = null; this.recyclerCells = [];
    this.version = 0;            // muda quando porta, janela ou item muda (o servidor reenvia)
    this.build();
  }

  get isMesh() { return false; }

  up(c, r) { return this.def.upper[r]?.[c] ?? '#'; }
  low(c, r) { return this.def.lower[r]?.[c] ?? '#'; }
  center(c, r, y = 0) { return v3((c + 0.5) * CELL, y, (r + 0.5) * CELL); }
  cellOf(p) { return [Math.floor(p.x / CELL), Math.floor(p.z / CELL)]; }

  build() {
    const W = this.W = this.def.upper[0].length, H = this.H = this.def.upper.length, world = this.world = new World();
    const L = LEVEL;
    const box = (c0, r0, c1, r1, y0, y1, props) =>
      world.addBox(c0 * CELL, y0, r0 * CELL, (c1 + 1) * CELL, y1, (r1 + 1) * CELL, props);

    // Estruturas grandes: retângulos fundidos para ter poucas caixas.
    const isHole = (c, r) => /[1-5O]/.test(this.up(c, r));
    mergeCells(W, H, (c, r) => !isHole(c, r), (...q) => box(...q, -L.slab, 0, { tag: 'floor' }));
    mergeCells(W, H, (c, r) => this.up(c, r) === '#', (...q) => box(...q, 0, L.ceiling, { tag: 'wall' }));
    mergeCells(W, H, (c, r) => this.up(c, r) === 'm', (...q) => box(...q, L.mezzBottom, L.mezzTop, { tag: 'mezz' }));
    box(0, 0, W - 1, H - 1, L.ceiling, L.ceiling + 0.5, { tag: 'ceiling' });

    const isWater = (c, r) => /[~=]/.test(this.low(c, r));
    mergeCells(W, H, (c, r) => this.low(c, r) === '#' && this.#nearLower(c, r), (...q) => box(...q, L.waterFloor - 0.4, -L.slab, { tag: 'rock' }));
    mergeCells(W, H, (c, r) => /[.gdO]/.test(this.low(c, r)), (...q) => box(...q, L.waterFloor - 0.4, L.lower, { tag: 'lowerFloor' }));
    mergeCells(W, H, isWater, (c0, r0, c1, r1) => {
      box(c0, r0, c1, r1, L.waterFloor - 0.4, L.waterFloor, { tag: 'waterFloor' });
      const w = { min: v3(c0 * CELL, L.waterFloor, r0 * CELL), max: v3((c1 + 1) * CELL, L.waterTop, (r1 + 1) * CELL) };
      this.water.push(w); world.waters.push(w);
    });

    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
      this.#upperCell(this.up(c, r), c, r, box);
      this.#lowerCell(this.low(c, r), c, r);
    }

    // A máquina fica no meio da zona R.
    const mid = this.recyclerCells[Math.floor(this.recyclerCells.length / 2)];
    const p = this.center(...mid);
    this.recycler = { pos: p, cell: mid, box: world.addBox(p.x - 0.9, 0, p.z - 0.8, p.x + 0.9, 2, p.z + 0.8, { tag: 'recycler' }) };
    this.nav = new NavGraph(this);
  }

  /** Pontos de rota encostados na máquina. */
  recyclerNodes() {
    return this.recyclerCells.map(([c, r]) => this.nav.at(0, c, r)).filter((n) => n && distH(n.pos, this.recycler.pos) < 2.1);
  }

  #nearLower(c, r) {
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) if (this.low(c + x, r + y) !== '#') return true;
    return false;
  }

  #upperCell(ch, c, r, box) {
    const L = LEVEL, p = this.center(c, r);
    if (/[DLW]/.test(ch)) {
      box(c, r, c, r, L.opening, L.ceiling, { tag: 'lintel' });
      const alongX = this.up(c - 1, r) === '#' && this.up(c + 1, r) === '#';   // painel atravessa X
      const t = ch === 'W' ? 0.05 : 0.14;
      const hx = alongX ? CELL / 2 : t, hz = alongX ? t : CELL / 2;
      const b = this.world.addBox(p.x - hx, 0, p.z - hz, p.x + hx, L.opening, p.z + hz,
        ch === 'W' ? { tag: 'window', breakable: true, transparent: true } : { tag: 'door', moving: false });
      if (ch === 'W') this.windows.push({ id: this.windows.length, pos: p, cell: [c, r], alongX, box: b, broken: false });
      else this.doors.push({ id: this.doors.length, pos: p, cell: [c, r], alongX, box: b, locked: ch === 'L', needsCard: ch === 'L', open: false, t: 0 });
    }
    if (ch === 'c') {
      const s = 0.75;
      this.crates.push({ pos: p, box: this.world.addBox(p.x - s, 0, p.z - s, p.x + s, 1.2, p.z + s, { tag: 'crate' }) });
    }
    if (ch === 'm') this.mezz.push([c, r]);
    if (ch === 'R') this.recyclerCells.push([c, r]);
    if (ch === 'h') this.hides.push(p);
    if (ch === 'P') this.spawns.prey.push(p);
    if (ch === 'M') this.spawns.monster.push(p);
    if (ch === 'g') this.#item('gold', p);
    if (ch === 'd') this.#item('diamond', p);
    if (ch === 'K') this.#item('card', p);
    if (ch === 'O') {
      this.hatch = {
        pos: p, cell: [c, r], open: false, t: 0, hold: 0,
        box: this.world.addBox(p.x - CELL / 2, -0.2, p.z - CELL / 2, p.x + CELL / 2, 0, p.z + CELL / 2, { tag: 'hatch' }),
      };
    }
  }

  #lowerCell(ch, c, r) {
    const L = LEVEL, p = this.center(c, r, L.lower);
    if (ch === 'g') this.#item('gold', p);
    if (ch === 'd') this.#item('diamond', p);
    if (ch === '=') {
      const s = 0.8;
      this.platforms.push({
        id: this.platforms.length, pos: p, cell: [c, r], sink: 0,
        box: this.world.addBox(p.x - s, L.lower - 0.25, p.z - s, p.x + s, L.lower, p.z + s, { tag: 'platform', moving: true }),
      });
    }
    if (/[1-5]/.test(ch)) {
      const k = Number(ch), next = String(k + 1), prev = String(k - 1);
      // Direção da descida: do degrau anterior para o próximo.
      const find = (n) => [[1, 0], [-1, 0], [0, 1], [0, -1]].find(([x, y]) => this.low(c + x, r + y) === n);
      const d = find(next) ?? find(prev).map((v) => -v);
      for (let i = 0; i < 4; i++) {
        const top = -(k - 1) - (i + 1) * L.stairStep, a = i * 0.5, b = a + 0.5;
        const x0 = d[0] ? (d[0] > 0 ? c * CELL + a : (c + 1) * CELL - b) : c * CELL;
        const z0 = d[1] ? (d[1] > 0 ? r * CELL + a : (r + 1) * CELL - b) : r * CELL;
        this.stairs.push(this.world.addBox(x0, L.lower - 0.4, z0, x0 + (d[0] ? 0.5 : CELL), top, z0 + (d[1] ? 0.5 : CELL), { tag: 'stair' }));
      }
    }
  }

  #item(kind, p) {
    this.items.push({ id: this.items.length, kind, pos: v3(p.x, p.y, p.z), state: 'world', by: null });
  }

  // ---------------------------------------------------------------- simulação

  step(dt, players) {
    for (const d of this.doors) {
      const target = d.open ? 1 : 0;
      if (d.t === target) continue;
      if (!d.open && this.#blocked(d, players)) continue;   // não esmaga ninguém ao fechar
      d.t = clamp(d.t + Math.sign(target - d.t) * dt / DOOR_TIME, 0, 1);
      this.placeDoor(d);
    }
    this.#stepHatch(dt, players);
    for (const pf of this.platforms) {
      const loaded = players.some((p) => p.alive && p.move.groundBox === pf.box);
      const rate = loaded ? GAME.platformSinkSpeed : -GAME.platformRiseSpeed;
      this.placePlatform(pf, clamp(pf.sink + rate * dt, 0, GAME.platformSinkDepth));
    }
  }

  placeDoor(d) {
    const lift = d.t * (LEVEL.opening - 0.12);
    d.box.min.y = lift; d.box.max.y = LEVEL.opening + lift;
  }

  placePlatform(pf, sink) {
    pf.sink = sink;
    pf.box.max.y = LEVEL.lower - sink; pf.box.min.y = pf.box.max.y - 0.25;
  }

  setHatch(open) {
    this.hatch.open = open;
    this.hatch.box.solid = !open;
  }

  /** Escotilha do poço: abre sozinha só para quem vem de baixo. */
  #stepHatch(dt, players) {
    const h = this.hatch;
    if (!h) return;
    const near = (p, y0, y1) => p.alive && distH(p.move.pos, h.pos) < 1.35 && p.move.pos.y > y0 && p.move.pos.y < y1;
    if (players.some((p) => near(p, -4, -0.3))) h.hold = 2.5;
    h.hold = Math.max(0, h.hold - dt);
    const open = h.hold > 0 || (h.open && players.some((p) => near(p, -1.5, 0.1)));
    if (open !== h.open) { this.setHatch(open); this.version++; }
  }

  #blocked(d, players) {
    return players.some((p) => p.alive && distH(p.move.pos, d.pos) < 1.4 && Math.abs(p.move.pos.y - d.pos.y) < 2);
  }

  toggleDoor(d, player) {
    if (d.locked) {
      if (!player.hasCard) return { type: 'locked', pos: d.pos, by: player.id };
      d.locked = false; d.open = true; this.version++;
      return { type: 'unlock', pos: d.pos, by: player.id };
    }
    if (d.needsCard) return null;            // destrancada, fica aberta até o fim da rodada
    d.open = !d.open; this.version++;
    return { type: d.open ? 'doorOpen' : 'doorClose', pos: d.pos, by: player.id };
  }

  breakWindow(box) {
    const w = this.windows.find((x) => x.box === box);
    if (!w || w.broken) return null;
    this.applyBroken(w);
    this.version++;
    return w;
  }

  applyBroken(w) { w.broken = true; w.box.solid = false; }

  dropItem(item, pos) {
    item.state = 'world'; item.by = null; item.pos = v3(pos.x, pos.y, pos.z);
    this.version++;
  }

  /** O que a tecla E faria agora, ou null. */
  findInteractable(player) {
    const s = player.move, eye = v3(s.pos.x, s.pos.y + MOVEMENT.eyeHeight, s.pos.z);
    const look = lookDir(s.yaw, s.pitch);
    let best = null, bestScore = Infinity;
    const consider = (kind, ref, pos, reach) => {
      const d = dist(eye, pos);
      if (d > reach) return;
      const facing = dot(norm(sub(pos, eye)), look);
      if (d > 1.3 && facing < 0.35) return;
      const score = d - facing * 1.5;
      if (score < bestScore) { bestScore = score; best = { kind, ref }; }
    };
    const reach = GAME.interactReach;
    for (const it of this.items) {
      if (it.state !== 'world' || player.isMonster) continue;
      if (it.kind !== 'card' && player.carrying.length >= GAME.carryLimit) continue;
      consider('item', it, v3(it.pos.x, it.pos.y + 0.3, it.pos.z), reach);
    }
    for (const d of this.doors) {
      if (!(d.needsCard && !d.locked)) consider('door', d, v3(d.pos.x, clamp(eye.y, 0.3, 2.2), d.pos.z), reach);
    }
    if (player.carrying.length && !player.isMonster) consider('recycler', this.recycler, v3(this.recycler.pos.x, 1, this.recycler.pos.z), reach + 0.9);
    return best;
  }
}

/** Funde células iguais em retângulos e chama emit(c0, r0, c1, r1). */
export function mergeCells(W, H, test, emit) {
  const used = new Uint8Array(W * H);
  const free = (c, r) => c < W && r < H && !used[r * W + c] && test(c, r);
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    if (!free(c, r)) continue;
    let c1 = c, r1 = r;
    while (free(c1 + 1, r)) c1++;
    grow: while (r1 + 1 < H) {
      for (let x = c; x <= c1; x++) if (!free(x, r1 + 1)) break grow;
      r1++;
    }
    for (let y = r; y <= r1; y++) for (let x = c; x <= c1; x++) used[y * W + x] = 1;
    emit(c, r, c1, r1);
  }
}
