// Rotas dos bots nos mapas em malha: pontos e ligações já testados na física por tools/maps/bake.mjs.
import { Graph } from './nav.js';
import { v3 } from './vec.js';

const KINDS = ['walk', 'drop', 'climb'];

export class MeshNav extends Graph {
  constructor(map, d) {
    super(map);
    const { step, W, H } = d.nav, n = d.navPos.length / 3;
    this.step = step; this.w = W; this.h = H; this.cells = new Map();
    for (let i = 0; i < n; i++) {
      const pos = v3(d.navPos[i * 3], d.navPos[i * 3 + 1], d.navPos[i * 3 + 2]);
      const wet = map.water.some((w) => pos.x > w.min.x && pos.x < w.max.x && pos.z > w.min.z && pos.z < w.max.z && pos.y < w.max.y && pos.y > w.min.y - 1);      // molhar o pé já chama o Mako
      const node = { id: i, level: 0, pos, edges: [], kind: wet ? 'water' : 'floor', hide: d.navFlag[i] === 1 };
      this.nodes.push(node); this.list.push(node);
      const k = this.#key(Math.floor(pos.x / step), Math.floor(pos.z / step));
      if (!this.cells.has(k)) this.cells.set(k, []);
      this.cells.get(k).push(node);
    }
    for (let i = 0; i < d.navEdge.length; i += 3) {
      const a = this.nodes[d.navEdge[i]], b = this.nodes[d.navEdge[i + 1]], v = d.navEdge[i + 2], kind = KINDS[v & 3];
      const dist = Math.hypot(b.pos.x - a.pos.x, b.pos.y - a.pos.y, b.pos.z - a.pos.z);
      if (b.kind === 'water') a.edges.push({ to: b, kind: 'swim', cost: dist });          // andando ou caindo, é água
      else if (kind === 'walk') a.edges.push({ to: b, kind, cost: dist });
      else if (kind === 'drop') a.edges.push({ to: b, kind, cost: dist + 0.8 });
      else a.edges.push({ to: b, kind, cost: dist + (v >> 2) * 0.55 });        // v >> 2 = décimos de segundo da subida / 1
    }
  }

  #key(c, r) { return r * this.w + c; }

  nearest(pos) {
    const c = Math.floor(pos.x / this.step), r = Math.floor(pos.z / this.step);
    let best = null, bd = Infinity;
    for (let ring = 0; ring <= 8 && bd > (ring - 1) * this.step; ring++) {
      for (let y = -ring; y <= ring; y++) for (let x = -ring; x <= ring; x++) {
        if (Math.max(Math.abs(x), Math.abs(y)) !== ring) continue;
        for (const n of this.cells.get(this.#key(c + x, r + y)) ?? []) {
          const d = Math.hypot(n.pos.x - pos.x, (n.pos.y - pos.y) * (n.pos.y > pos.y + 0.4 ? 4 : 2), n.pos.z - pos.z);
          if (d < bd) { bd = d; best = n; }
        }
      }
    }
    return best;
  }

  /** Reta livre e com chão: dois raios na largura do corpo e um ponto de rota por perto em todo o trecho. */
  clearLine(a, b) {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, l = Math.hypot(dx, dy, dz);
    if (l < 0.01) return true;
    const steps = Math.ceil(l / 0.6);
    for (let i = 0; i <= steps; i++) {
      const x = a.x + (dx * i) / steps, y = a.y + (dy * i) / steps, z = a.z + (dz * i) / steps;
      const cell = this.cells.get(this.#key(Math.floor(x / this.step), Math.floor(z / this.step)));
      if (!cell?.some((n) => Math.abs(n.pos.y - y) < 0.55 && n.kind === 'floor')) return false;
    }
    const h = Math.hypot(dx, dz) || 1, ox = (-dz / h) * 0.27, oz = (dx / h) * 0.27, d = v3(dx / l, dy / l, dz / l);
    for (const s of [-1, 1]) for (const up of [0.4, 1.1]) if (this.map.world.raycast(v3(a.x + ox * s, a.y + up, a.z + oz * s), d, l)) return false;
    return true;
  }
}
