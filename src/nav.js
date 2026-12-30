// Grafo de navegação dos bots, gerado da mesma planta do mapa.
// Camadas: 0 = andar de cima, 1 = mezaninos, 2 = andar de baixo (com escada, água e plataformas).
import { CELL } from './mapdata.js';
import { v3, dist } from './vec.js';

const ORTH = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

/** Nós, ligações e busca de caminho, sem saber de onde o mapa veio. */
export class Graph {
  constructor(map) { this.map = map; this.nodes = []; this.list = []; }

  edgeCost(e, monster) {
    const n = e.to;
    let k = e.cost;
    if (n.door) { if (n.door.locked) return Infinity; if (!n.door.open) k += 1.5; }
    if (n.window && !n.window.broken) k += monster ? 5 : 9;
    if (e.kind === 'swim') k *= monster ? 2 : 40;     // presa só nada se não houver outro jeito
    if (e.kind === 'jump') k *= 1.4;
    return k;
  }

  /** Distâncias a partir de um nó (Dijkstra). Usado pelas presas para comparar com o monstro. */
  distances(from, monster, avoid = null, limit = Infinity) {
    const D = new Float32Array(this.nodes.length).fill(Infinity);
    if (from) this.#search(from, monster, D, null, null, () => 0, avoid, limit);
    return D;
  }

  /** Caminho A*: [{node, kind}], sem o nó inicial. null se não houver. `avoid(nó, tipo)` é custo extra. */
  path(from, to, monster, avoid = null) {
    if (!from || !to) return null;
    if (from === to) return [];
    const D = new Float32Array(this.nodes.length).fill(Infinity);
    const prev = new Map();
    const h = (n) => Math.hypot(n.pos.x - to.pos.x, n.pos.z - to.pos.z);
    if (!this.#search(from, monster, D, prev, to, h, avoid)) return null;
    const out = [];
    for (let n = to; n !== from;) { const p = prev.get(n.id); out.push({ node: n, kind: p.kind, from: p.from }); n = p.from; }
    return out.reverse();
  }

  #search(from, monster, D, prev, goal, h, avoid, limit = Infinity) {
    const heap = [[h(from), from]];
    const done = new Uint8Array(this.nodes.length);
    D[from.id] = 0;
    while (heap.length) {
      const [, n] = pop(heap);
      if (done[n.id]) continue;
      done[n.id] = 1;
      if (n === goal) return true;
      if (D[n.id] > limit) return false;
      for (const e of n.edges) {
        let k = this.edgeCost(e, monster);
        if (avoid) k += avoid(e.to, e.kind);
        const d = D[n.id] + k;
        if (d < D[e.to.id]) { D[e.to.id] = d; prev?.set(e.to.id, { from: n, kind: e.kind }); push(heap, [d + h(e.to), e.to]); }
      }
    }
    return false;
  }
}

export class NavGraph extends Graph {
  constructor(map) {
    super(map);
    this.size = map.W * map.H;
    this.nodes = new Array(this.size * 3).fill(null);
    this.#build();
  }

  id(level, c, r) { return level * this.size + r * this.map.W + c; }
  at(level, c, r) {
    if (c < 0 || r < 0 || c >= this.map.W || r >= this.map.H) return null;
    return this.nodes[this.id(level, c, r)];
  }

  #add(level, c, r, y, extra) {
    const n = { id: this.id(level, c, r), level, c, r, pos: this.map.center(c, r, y), edges: [], kind: 'floor', ...extra };
    this.nodes[n.id] = n; this.list.push(n);
    return n;
  }
  #link(a, b, kind, cost) { a.edges.push({ to: b, kind, cost: cost ?? dist(a.pos, b.pos) }); }

  #build() {
    const m = this.map;
    const doorAt = (c, r) => m.doors.find((d) => d.cell[0] === c && d.cell[1] === r);
    const winAt = (c, r) => m.windows.find((d) => d.cell[0] === c && d.cell[1] === r);
    for (let r = 0; r < m.H; r++) for (let c = 0; c < m.W; c++) {
      const u = m.up(c, r), l = m.low(c, r);
      const machine = m.recycler.cell[0] === c && m.recycler.cell[1] === r;
      if (!/[#c1-5O]/.test(u) && !machine) this.#add(0, c, r, 0, { door: doorAt(c, r), window: winAt(c, r), hide: u === 'h' || u === 'm' });
      if (u === 'm') this.#add(1, c, r, 2.4, { hide: true });
      if (machine) this.#add(1, c, r, 2, { kind: 'top' });      // dá para subir na máquina: o caçador precisa saber
      if (/[1-5]/.test(l)) this.#add(2, c, r, -(Number(l) - 0.5), { kind: 'stair' });
      else if (l === '~') this.#add(2, c, r, -5.9, { kind: 'water' });
      else if (l === '=') this.#add(2, c, r, -5, { kind: 'platform', platform: m.platforms.find((p) => p.cell[0] === c && p.cell[1] === r) });
      else if (l !== '#') this.#add(2, c, r, -5, { kind: l === 'O' ? 'shaft' : 'floor' });
    }
    for (const n of this.list) this.#edges(n);
  }

  #edges(n) {
    const { c, r, level } = n;
    const plain = (x) => x && !x.door && !x.window && x.kind !== 'water' && x.kind !== 'platform';
    if (level === 1) {
      for (const [x, y] of ORTH) {
        const same = this.at(1, c + x, r + y), below = this.at(0, c + x, r + y);
        if (same) this.#link(n, same, 'walk');
        else if (plain(below)) this.#link(n, below, 'drop', 2.5);
      }
      return;
    }
    if (n.kind === 'water' || n.kind === 'platform') return this.#wetEdges(n);

    for (const [x, y] of ORTH) {
      const b = this.at(level, c + x, r + y);
      if (b && b.kind === 'water') this.#link(n, b, 'swim');
      else if (b && b.kind !== 'platform') this.#link(n, b, 'walk');
      if (level === 0 && plain(n)) {
        const up = this.at(1, c + x, r + y);
        if (up && !this.at(1, c, r)) this.#link(n, up, 'climb', 6);
        const stair = this.at(2, c + x, r + y);
        if (stair?.kind === 'stair' && this.map.low(c + x, r + y) === '1') { this.#link(n, stair, 'walk'); }
      }
      if (level === 0 && n.door?.needsCard) {
        const stair = this.at(2, c + x, r + y);
        if (stair?.kind === 'stair' && this.map.low(c + x, r + y) === '1') {
          this.#link(n, stair, 'walk'); this.#link(stair, n, 'walk');
        }
      }
      if (n.kind === 'shaft' && this.map.low(c + x, r + y) === '#') {
        const top = this.at(0, c + x, r + y);
        if (plain(top)) this.#link(n, top, 'climb', 9);
      }
    }
    if (plain(n) && n.kind === 'floor') {
      for (const [x, y] of DIAG) {
        const b = this.at(level, c + x, r + y);
        if (plain(b) && b.kind === 'floor' && plain(this.at(level, c + x, r)) && plain(this.at(level, c, r + y))
          && this.at(level, c + x, r).kind === 'floor' && this.at(level, c, r + y).kind === 'floor') this.#link(n, b, 'walk');
      }
    }
  }

  #wetEdges(n) {
    const { c, r } = n;
    if (n.kind === 'water') {
      for (const [x, y] of ORTH) {
        const b = this.at(2, c + x, r + y);
        if (b && b.kind !== 'platform') this.#link(n, b, 'swim');
      }
      return;
    }
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) {
      const d = Math.hypot(x, y), b = this.at(2, c + x, r + y);
      if (!b || d === 0 || !this.#openBetween(c, r, x, y)) continue;
      if (b.kind === 'platform' && d < 2.9) { this.#link(n, b, 'jump'); }
      else if (b.kind === 'floor' && d <= 2.3) { this.#link(n, b, 'jump'); this.#link(b, n, 'jump'); }
      else if (b.kind === 'water' && d === 1) this.#link(b, n, 'swim', 9);
    }
  }

  /** Nenhuma parede entre duas células do andar de baixo (para saltos). */
  #openBetween(c, r, x, y) {
    for (let i = 1; i < 8; i++) {
      if (!this.at(2, Math.round(c + (x * i) / 8), Math.round(r + (y * i) / 8))) return false;
    }
    return true;
  }

  /**
   * Nó mais próximo de uma posição. A altura pesa mais: quem está sobre a escotilha fica perto do piso
   * em volta, não do poço embaixo. Para quando nenhum anel de fora poderia ganhar.
   */
  nearest(pos) {
    const [c, r] = this.map.cellOf(pos);
    let best = null, bd = Infinity;
    for (let ring = 0; ring <= 3 && bd > ring * 2 - 1; ring++) {
      for (let y = -ring; y <= ring; y++) for (let x = -ring; x <= ring; x++) {
        if (Math.max(Math.abs(x), Math.abs(y)) !== ring) continue;
        for (let level = 0; level < 3; level++) {
          const n = this.at(level, c + x, r + y);
          if (!n) continue;
          const d = Math.hypot(n.pos.x - pos.x, (n.pos.y - pos.y) * 2.5, n.pos.z - pos.z);
          if (d < bd) { bd = d; best = n; }
        }
      }
    }
    return best;
  }

  /** Dá para andar em linha reta (com a largura do corpo) sem porta, janela ou obstáculo? */
  clearLine(a, b, level) {
    const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz);
    if (l < 0.01) return true;
    const ox = (-dz / l) * 0.42, oz = (dx / l) * 0.42;
    const steps = Math.ceil(l / 0.4);
    for (let i = 0; i <= steps; i++) {
      const x = a.x + (dx * i) / steps, z = a.z + (dz * i) / steps;
      for (const s of [-1, 0, 1]) {
        const n = this.at(level, Math.floor((x + ox * s) / CELL), Math.floor((z + oz * s) / CELL));
        if (!n || n.kind !== 'floor' || (n.window && !n.window.broken) || (n.door && !n.door.open)) return false;
      }
    }
    return true;
  }
}

function push(h, x) {
  h.push(x);
  let i = h.length - 1;
  while (i) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; }
}
function pop(h) {
  const top = h[0], last = h.pop();
  if (h.length) {
    h[0] = last;
    let i = 0;
    for (;;) {
      let m = i; const l = 2 * i + 1;
      if (l < h.length && h[l][0] < h[m][0]) m = l;
      if (l + 1 < h.length && h[l + 1][0] < h[m][0]) m = l + 1;
      if (m === i) break;
      [h[m], h[i]] = [h[i], h[m]]; i = m;
    }
  }
  return top;
}
