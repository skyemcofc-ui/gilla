// Mundo de colisão com malha de triângulos (mapas modelados) além das caixas de collision.js.
// O corpo vira uma cápsula: sobe rampas, desliza em pedra inclinada e pisa em degraus baixos.
import { World } from './collision.js';

const WALK = 0.6;            // componente vertical mínima da face para servir de chão (~53°)
const LEAF = 4;
const SLIM = 0.27;           // raio da cápsula: um pouco menor que a caixa, para passar nas aberturas modeladas

/** Triângulos em uma árvore de volumes (BVH). Imutável: a mesma malha serve a várias partidas. */
export class TriMesh {
  constructor(pos, idx) {
    const n = idx.length / 3;
    const tri = this.tri = new Float32Array(n * 9), nor = this.nor = new Float32Array(n * 3);
    const order = new Uint32Array(n), cen = new Float32Array(n * 3), box = new Float32Array(n * 6);
    for (let i = 0; i < n; i++) {
      order[i] = i;
      for (let a = 0; a < 3; a++) {
        const x = pos[idx[i * 3] * 3 + a], y = pos[idx[i * 3 + 1] * 3 + a], z = pos[idx[i * 3 + 2] * 3 + a];
        box[i * 6 + a] = Math.min(x, y, z); box[i * 6 + 3 + a] = Math.max(x, y, z);
        cen[i * 3 + a] = (box[i * 6 + a] + box[i * 6 + 3 + a]) / 2;
      }
    }
    const nodes = this.nodes = [];           // [minx,miny,minz,maxx,maxy,maxz, esquerda|início, contagem]
    const build = (from, to) => {
      const at = nodes.length, b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      const c = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (let k = from; k < to; k++) for (let a = 0; a < 3; a++) {
        const i = order[k];
        b[a] = Math.min(b[a], box[i * 6 + a]); b[a + 3] = Math.max(b[a + 3], box[i * 6 + 3 + a]);
        c[a] = Math.min(c[a], cen[i * 3 + a]); c[a + 3] = Math.max(c[a + 3], cen[i * 3 + a]);
      }
      for (const v of b) nodes.push(v);
      nodes.push(from, to - from);
      if (to - from <= LEAF) return;
      let axis = 0;
      for (let a = 1; a < 3; a++) if (c[a + 3] - c[a] > c[axis + 3] - c[axis]) axis = a;
      let mid = from;
      const cut = (c[axis] + c[axis + 3]) / 2;
      for (let k = from; k < to; k++) if (cen[order[k] * 3 + axis] < cut) { const t = order[k]; order[k] = order[mid]; order[mid++] = t; }
      if (mid - from < (to - from) * 0.05 || to - mid < (to - from) * 0.05) {
        order.subarray(from, to).sort((p, q) => cen[p * 3 + axis] - cen[q * 3 + axis] || p - q);
        mid = (from + to) >> 1;
      }
      build(from, mid);
      nodes[at + 6] = nodes.length; nodes[at + 7] = 0;      // o filho esquerdo vem logo depois; aqui fica o direito
      build(mid, to);
    };
    build(0, n);
    this.nodes = new Float64Array(nodes);
    for (let k = 0; k < n; k++) {
      const i = order[k];
      for (let v = 0; v < 3; v++) for (let a = 0; a < 3; a++) tri[k * 9 + v * 3 + a] = pos[idx[i * 3 + v] * 3 + a];
      const e = k * 9, ux = tri[e + 3] - tri[e], uy = tri[e + 4] - tri[e + 1], uz = tri[e + 5] - tri[e + 2];
      const vx = tri[e + 6] - tri[e], vy = tri[e + 7] - tri[e + 1], vz = tri[e + 8] - tri[e + 2];
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.hypot(x, y, z) || 1;
      nor[k * 3] = x / l; nor[k * 3 + 1] = y / l; nor[k * 3 + 2] = z / l;
    }
    this.count = n;
    this.stack = new Int32Array(128);
    this.near = [];
  }

  /** Impacto mais próximo: escreve em this.hitT / this.hitTri e devolve se houve. */
  raycast(ox, oy, oz, dx, dy, dz, maxT) {
    const { nodes, tri, stack } = this;
    const ix = 1 / (dx || 1e-12), iy = 1 / (dy || 1e-12), iz = 1 / (dz || 1e-12);
    let best = maxT, hit = -1, sp = 0;
    stack[sp++] = 0;
    while (sp) {
      const n = stack[--sp];
      let a = (nodes[n] - ox) * ix, b = (nodes[n + 3] - ox) * ix, t0 = Math.min(a, b), t1 = Math.max(a, b);
      a = (nodes[n + 1] - oy) * iy; b = (nodes[n + 4] - oy) * iy; t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
      a = (nodes[n + 2] - oz) * iz; b = (nodes[n + 5] - oz) * iz; t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
      if (t1 < Math.max(t0, 0) - 1e-6 || t0 > best) continue;
      const count = nodes[n + 7];
      if (!count) { stack[sp++] = nodes[n + 6]; stack[sp++] = n + 8; continue; }
      for (let k = nodes[n + 6], end = k + count; k < end; k++) {        // Möller-Trumbore, dos dois lados
        const e = k * 9, x0 = tri[e], y0 = tri[e + 1], z0 = tri[e + 2];
        const ux = tri[e + 3] - x0, uy = tri[e + 4] - y0, uz = tri[e + 5] - z0, vx = tri[e + 6] - x0, vy = tri[e + 7] - y0, vz = tri[e + 8] - z0;
        const px = dy * vz - dz * vy, py = dz * vx - dx * vz, pz = dx * vy - dy * vx, det = ux * px + uy * py + uz * pz;
        if (det > -1e-10 && det < 1e-10) continue;
        const inv = 1 / det, sx = ox - x0, sy = oy - y0, sz = oz - z0, u = (sx * px + sy * py + sz * pz) * inv;
        if (u < -1e-6 || u > 1 + 1e-6) continue;
        const qx = sy * uz - sz * uy, qy = sz * ux - sx * uz, qz = sx * uy - sy * ux, v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < -1e-6 || u + v > 1 + 1e-6) continue;
        const t = (vx * qx + vy * qy + vz * qz) * inv;
        if (t >= 0 && t < best) { best = t; hit = k; }
      }
    }
    this.hitT = best; this.hitTri = hit;
    return hit >= 0;
  }

  /** Índices dos triângulos cuja caixa cruza a região (a lista é reaproveitada). */
  query(x0, y0, z0, x1, y1, z1) {
    const { nodes, stack, tri, near } = this;
    near.length = 0;
    let sp = 0;
    stack[sp++] = 0;
    while (sp) {
      const n = stack[--sp];
      if (nodes[n] > x1 || nodes[n + 3] < x0 || nodes[n + 1] > y1 || nodes[n + 4] < y0 || nodes[n + 2] > z1 || nodes[n + 5] < z0) continue;
      const count = nodes[n + 7];
      if (!count) { stack[sp++] = nodes[n + 6]; stack[sp++] = n + 8; continue; }
      for (let k = nodes[n + 6], end = k + count; k < end; k++) {
        const e = k * 9;
        if (Math.min(tri[e], tri[e + 3], tri[e + 6]) > x1 || Math.max(tri[e], tri[e + 3], tri[e + 6]) < x0
          || Math.min(tri[e + 1], tri[e + 4], tri[e + 7]) > y1 || Math.max(tri[e + 1], tri[e + 4], tri[e + 7]) < y0
          || Math.min(tri[e + 2], tri[e + 5], tri[e + 8]) > z1 || Math.max(tri[e + 2], tri[e + 5], tri[e + 8]) < z0) continue;
        near.push(k);
      }
    }
    return near;
  }

  /** Ponto do triângulo k mais perto de (x,y,z), em Q (Ericson, Real-Time Collision Detection). */
  closest(k, x, y, z) {
    const t = this.tri, e = k * 9, ax = t[e], ay = t[e + 1], az = t[e + 2];
    const abx = t[e + 3] - ax, aby = t[e + 4] - ay, abz = t[e + 5] - az, acx = t[e + 6] - ax, acy = t[e + 7] - ay, acz = t[e + 8] - az;
    const apx = x - ax, apy = y - ay, apz = z - az, d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) return setQ(ax, ay, az);
    const bpx = apx - abx, bpy = apy - aby, bpz = apz - abz, d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) return setQ(ax + abx, ay + aby, az + abz);
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return setQ(ax + abx * v, ay + aby * v, az + abz * v); }
    const cpx = apx - acx, cpy = apy - acy, cpz = apz - acz, d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) return setQ(ax + acx, ay + acy, az + acz);
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return setQ(ax + acx * w, ay + acy * w, az + acz * w); }
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
      const w = (d4 - d3) / (d4 - d3 + d5 - d6);
      return setQ(ax + abx + (acx - abx) * w, ay + aby + (acy - aby) * w, az + abz + (acz - abz) * w);
    }
    const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
    return setQ(ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w);
  }
}

const Q = { x: 0, y: 0, z: 0 };
const setQ = (x, y, z) => { Q.x = x; Q.y = y; Q.z = z; };

export class MeshWorld extends World {
  constructor(mesh) {
    super();
    this.mesh = mesh;
    // Uma "caixa" só representa a malha inteira nas agarradas e no protocolo de rede.
    this.meshBox = {
      min: { x: -1e6, y: -1e6, z: -1e6 }, max: { x: 1e6, y: 1e6, z: 1e6 },
      solid: true, grab: true, moving: false, isMesh: true, tag: 'mesh', stamp: 0, id: 0,
    };
    this.byId.push(this.meshBox); this.boxes.add(this.meshBox);
  }

  raycast(o, d, maxDist, filter = null) {
    const best = super.raycast(o, d, maxDist, filter);
    if (filter && !filter(this.meshBox)) return best;
    const m = this.mesh;
    if (!m.raycast(o.x, o.y, o.z, d.x, d.y, d.z, best ? best.dist : maxDist)) return best;
    const t = m.hitT, k = m.hitTri * 3;
    let x = m.nor[k], y = m.nor[k + 1], z = m.nor[k + 2];
    const front = x * d.x + y * d.y + z * d.z < 0;
    if (!front) { x = -x; y = -y; z = -z; }
    return { box: this.meshBox, dist: t, front, normal: { x, y, z }, point: { x: o.x + d.x * t, y: o.y + d.y * t, z: o.z + d.z * t } };
  }

  /** Altura do topo logo atrás de uma face lateral, ou Infinity se não houver onde subir até maxY. */
  topOf(hit, maxY) {
    if (!hit.box.isMesh) return hit.box.max.y;
    const l = Math.hypot(hit.normal.x, hit.normal.z) || 1, x = hit.point.x - (hit.normal.x / l) * 0.15, z = hit.point.z - (hit.normal.z / l) * 0.15;
    const m = this.mesh, y = maxY + 0.05;
    if (y <= hit.point.y || !m.raycast(x, y, z, 0, -1, 0, y - hit.point.y + 0.05)) return Infinity;
    return m.nor[m.hitTri * 3 + 1] > 0.5 ? y - m.hitT : Infinity;
  }

  bodyOverlaps(pos, half, height, y = pos.y) {
    return super.bodyOverlaps(pos, half, height, y) ?? (this.#depth(pos.x, y, pos.z, half, height) > 0.01 ? this.meshBox : null);
  }

  #depth(x, y, z, half, height) {
    const m = this.mesh, r = Math.min(half, height / 2, SLIM);
    let worst = 0;
    for (const k of m.query(x - r, y, z - r, x + r, y + height, z + r)) {
      for (const h of [r, height / 2, height - r]) {
        m.closest(k, x, y + h, z);
        worst = Math.max(worst, r - Math.hypot(x - Q.x, y + h - Q.y, z - Q.z));
      }
    }
    return worst;
  }

  moveBody(body, dx, dy, dz, stepHeight) {
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / 0.12));
    const res = { hitX: false, hitZ: false, hitUp: false, ground: null, stepped: 0, contacts: [] };
    const { pos } = body;
    for (let i = 0; i < n; i++) {
      const x = pos.x, y = pos.y, z = pos.z;
      const r = super.moveBody(body, res.hitX ? 0 : dx / n, res.ground || res.hitUp ? 0 : dy / n, res.hitZ ? 0 : dz / n, stepHeight);
      res.hitX ||= r.hitX; res.hitZ ||= r.hitZ; res.hitUp ||= r.hitUp; res.ground ??= r.ground; res.stepped += r.stepped;
      this.#push(body, stepHeight, dy <= 0, res, x, y, z);
    }
    return res;
  }

  /** Tira a cápsula de dentro da malha. Chão levanta só na vertical; o resto empurra para fora. */
  #push(body, stepHeight, falling, res, ox, oy, oz) {
    const m = this.mesh, { pos, height } = body, r = Math.min(body.half, SLIM), step = Math.max(stepHeight, 0.14);   // mais que um subpasso de queda
    const near = m.query(pos.x - r - 0.1, pos.y - 0.05, pos.z - r - 0.1, pos.x + r + 0.1, pos.y + height + 0.45, pos.z + r + 0.1);
    if (!near.length) return;
    const first = res.contacts.length;
    let ground = false, left = 0;
    for (let it = 0; it < 5; it++) {
      left = 0;
      let lift = 0;
      for (const k of near) {
        const cy = pos.y + r;
        m.closest(k, pos.x, cy, pos.z);
        const x = pos.x - Q.x, y = cy - Q.y, z = pos.z - Q.z, d = Math.hypot(x, y, z);
        if (d >= r - 1e-4 || Q.y - pos.y > step) continue;
        let ny = m.nor[k * 3 + 1];
        const side = x * m.nor[k * 3] + y * ny + z * m.nor[k * 3 + 2];
        if (side < 0) ny = -ny;
        if (ny < WALK && !(d > 1e-4 && y / d > 0.75)) continue;
        const flat = d > 1e-4 && Math.abs(side) / d > 0.999 && ny >= WALK;
        lift = Math.max(lift, flat ? (r - d) / ny : Math.sqrt(Math.max(0, r * r - x * x - z * z)) - y);
      }
      if (lift > 0) { pos.y += Math.min(lift, 0.36); ground = true; if (lift > 2e-3) left = lift; }
      for (const k of near) for (let s = 0; s < 3; s++) {
        const h = s === 0 ? r : s === 1 ? height / 2 : height - r;
        m.closest(k, pos.x, pos.y + h, pos.z);
        const x = pos.x - Q.x, y = pos.y + h - Q.y, z = pos.z - Q.z, d = Math.hypot(x, y, z);
        if (d >= r - 1e-4 || d < 1e-6) continue;
        if (s === 0 && y / d > 0.75) continue;             // o chão já foi resolvido acima
        const p = r - d;
        pos.x += (x / d) * p; pos.y += (y / d) * p; pos.z += (z / d) * p;
        left = Math.max(left, p);
        if (it < 2) res.contacts.push({ x: x / d, y: y / d, z: z / d });
      }
      if (left < 2e-3) break;
    }
    // Espaço apertado demais (chão e teto brigando): fica onde estava.
    if (left > 0.06 && this.#depth(ox, oy, oz, r - 0.03, height - 0.06) < this.#depth(pos.x, pos.y, pos.z, r - 0.03, height - 0.06)) {
      const l = Math.hypot(pos.x - ox, pos.z - oz) || 1;
      res.contacts.push({ x: (ox - pos.x) / l, y: 0, z: (oz - pos.z) / l });
      pos.x = ox; pos.y = oy; pos.z = oz; ground = true;
    }
    if (!ground && falling && res.contacts.length - first > 1) {      // calçado entre duas faces íngremes: apoia
      let x = 0, y = 0, z = 0;
      for (let i = first; i < res.contacts.length; i++) { const c = res.contacts[i]; x += c.x; y += c.y; z += c.z; }
      ground = y > 0.2 && y / Math.hypot(x, y, z) > 0.75;
    }
    if (ground && falling) res.ground = this.meshBox;
  }
}
