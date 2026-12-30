// Mundo de colisão feito só de caixas alinhadas aos eixos, com grade espacial em XZ.
// Portas e plataformas se movem apenas em Y, então nunca precisam trocar de célula.
const CELL = 4;
const EPS = 1e-5;
const key = (cx, cz) => cx * 73856093 + cz;

export class World {
  constructor() {
    this.grid = new Map();
    this.boxes = new Set();
    this.waters = [];        // volumes {min,max}; max.y é a superfície
    this.stamp = 0;
    this.byId = [];          // a ordem de construção é a mesma no servidor e no cliente
  }

  addBox(minX, minY, minZ, maxX, maxY, maxZ, props = {}) {
    const box = {
      min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ },
      solid: true, grab: true, moving: false, stamp: 0, id: this.byId.length, ...props,
    };
    this.byId.push(box);
    this.boxes.add(box);
    this.#cells(box, (k) => {
      if (!this.grid.has(k)) this.grid.set(k, []);
      this.grid.get(k).push(box);
    });
    return box;
  }

  removeBox(box) {
    if (!this.boxes.delete(box)) return;
    this.#cells(box, (k) => {
      const list = this.grid.get(k);
      list.splice(list.indexOf(box), 1);
    });
  }

  #cells(b, fn) {
    for (let x = Math.floor(b.min.x / CELL); x <= Math.floor(b.max.x / CELL); x++)
      for (let z = Math.floor(b.min.z / CELL); z <= Math.floor(b.max.z / CELL); z++) fn(key(x, z));
  }

  /** Chama fn(box) para cada caixa sólida que cruza a região. */
  overlap(minX, minY, minZ, maxX, maxY, maxZ, fn) {
    const id = ++this.stamp;
    for (let x = Math.floor(minX / CELL); x <= Math.floor(maxX / CELL); x++) {
      for (let z = Math.floor(minZ / CELL); z <= Math.floor(maxZ / CELL); z++) {
        const list = this.grid.get(key(x, z));
        if (!list) continue;
        for (const b of list) {
          if (b.stamp === id || !b.solid) continue;
          b.stamp = id;
          if (b.min.x < maxX - EPS && b.max.x > minX + EPS && b.min.z < maxZ - EPS && b.max.z > minZ + EPS
            && b.min.y < maxY - EPS && b.max.y > minY + EPS) fn(b);
        }
      }
    }
  }

  bodyOverlaps(pos, half, height, y = pos.y) {
    let hit = null;
    this.overlap(pos.x - half, y, pos.z - half, pos.x + half, y + height, pos.z + half, (b) => { hit = b; });
    return hit;
  }

  /** Raio contra as caixas sólidas. Devolve o impacto mais próximo ou null. */
  raycast(o, d, maxDist, filter = null) {
    const id = ++this.stamp;
    let best = null, bestT = maxDist;
    let cx = Math.floor(o.x / CELL), cz = Math.floor(o.z / CELL);
    const sx = Math.sign(d.x), sz = Math.sign(d.z);
    const next = (p, c, dir, s) => (s === 0 ? Infinity : ((s > 0 ? c + 1 : c) * CELL - p) / dir);
    let tx = next(o.x, cx, d.x, sx), tz = next(o.z, cz, d.z, sz);
    const dx = sx ? CELL / Math.abs(d.x) : Infinity, dz = sz ? CELL / Math.abs(d.z) : Infinity;
    let enter = 0;
    while (enter <= bestT) {
      const list = this.grid.get(key(cx, cz));
      if (list) for (const b of list) {
        if (b.stamp === id || !b.solid || (filter && !filter(b))) continue;
        b.stamp = id;
        const h = rayBox(o, d, b);
        if (h && h.t < bestT) { bestT = h.t; best = { box: b, dist: h.t, axis: h.axis, sign: h.sign }; }
      }
      if (tx < tz) { enter = tx; tx += dx; cx += sx; } else { enter = tz; tz += dz; cz += sz; }
      if (enter === Infinity) break;
    }
    if (!best) return null;
    const normal = { x: 0, y: 0, z: 0 };
    normal[best.axis] = best.sign;
    return {
      box: best.box, dist: best.dist, normal,
      point: { x: o.x + d.x * best.dist, y: o.y + d.y * best.dist, z: o.z + d.z * best.dist },
    };
  }

  lineOfSight(a, b) {
    const d = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
    const l = Math.hypot(d.x, d.y, d.z);
    if (l < 1e-6) return true;
    d.x /= l; d.y /= l; d.z /= l;
    return !this.raycast(a, d, l, (x) => !x.transparent);
  }

  /** Profundidade dos pés abaixo da superfície (0 = seco). */
  waterDepth(pos) {
    for (const w of this.waters) {
      if (pos.x > w.min.x && pos.x < w.max.x && pos.z > w.min.z && pos.z < w.max.z
        && pos.y < w.max.y && pos.y > w.min.y - 1) return w.max.y - pos.y;
    }
    return 0;
  }

  /**
   * Move um corpo {pos, half, height} resolvendo eixo por eixo, em passos curtos para não
   * atravessar paredes. Devolve quais eixos bateram e a caixa que serve de chão.
   */
  moveBody(body, dx, dy, dz, stepHeight) {
    const res = { hitX: false, hitZ: false, hitUp: false, ground: null, stepped: 0 };
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / 0.15));
    for (let i = 0; i < n; i++) {
      if (!res.hitX && dx) res.hitX = this.#slide(body, 'x', dx / n, stepHeight, res);
      if (!res.hitZ && dz) res.hitZ = this.#slide(body, 'z', dz / n, stepHeight, res);
      if (!res.ground && !res.hitUp && dy) this.#fall(body, dy / n, res);
    }
    return res;
  }

  #slide(body, axis, d, stepHeight, res) {
    const { pos, half, height } = body;
    const before = pos[axis];
    pos[axis] += d;
    let limit = null, stepTop = -Infinity;
    this.overlap(pos.x - half, pos.y, pos.z - half, pos.x + half, pos.y + height, pos.z + half, (b) => {
      if (stepHeight > 0 && b.max.y - pos.y <= stepHeight) { stepTop = Math.max(stepTop, b.max.y); return; }
      const face = d > 0 ? b.min[axis] - half : b.max[axis] + half;
      if (limit === null || (d > 0 ? face < limit : face > limit)) limit = face;
    });
    if (limit === null && stepTop > -Infinity) {
      if (!this.bodyOverlaps(pos, half, height, stepTop)) { res.stepped += stepTop - pos.y; pos.y = stepTop; return false; }
      pos[axis] = before;
      return true;
    }
    if (limit === null) return false;
    // Nunca recua além de onde estava: evita ser cuspido por uma caixa que já o encobria.
    pos[axis] = d > 0 ? Math.max(before, limit) : Math.min(before, limit);
    return true;
  }

  #fall(body, d, res) {
    const { pos, half, height } = body;
    pos.y += d;
    let limit = null, hit = null;
    this.overlap(pos.x - half, pos.y, pos.z - half, pos.x + half, pos.y + height, pos.z + half, (b) => {
      const face = d > 0 ? b.min.y - height : b.max.y;
      if (limit === null || (d > 0 ? face < limit : face > limit)) { limit = face; hit = b; }
    });
    if (hit) {
      pos.y = limit;
      if (d > 0) res.hitUp = true; else res.ground = hit;
    }
  }

  /** Plataforma subindo por baixo dos pés: levanta o corpo junto. */
  liftOutOfMoving(body) {
    const { pos, half, height } = body;
    let top = null;
    this.overlap(pos.x - half, pos.y, pos.z - half, pos.x + half, pos.y + height, pos.z + half, (b) => {
      if (b.moving && b.max.y - pos.y < 0.4) top = Math.max(top ?? -Infinity, b.max.y);
    });
    if (top !== null) pos.y = top;
  }
}

function rayBox(o, d, b) {
  let t0 = -Infinity, t1 = Infinity, axis = null, sign = 0;
  for (const a of ['x', 'y', 'z']) {
    if (Math.abs(d[a]) < 1e-9) {
      if (o[a] <= b.min[a] || o[a] >= b.max[a]) return null;
      continue;
    }
    const inv = 1 / d[a];
    let n = (b.min[a] - o[a]) * inv, f = (b.max[a] - o[a]) * inv, s = -1;
    if (n > f) { [n, f] = [f, n]; s = 1; }
    if (n > t0) { t0 = n; axis = a; sign = s; }
    if (f < t1) t1 = f;
    if (t0 > t1) return null;
  }
  return t0 >= 0 ? { t: t0, axis, sign } : null;
}
