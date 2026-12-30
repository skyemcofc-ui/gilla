// Gera as rotas dos bots para um mapa em malha, testando cada ligação com a física do jogo.
import { v3 } from '../../src/vec.js';
import { MOVEMENT } from '../../config/movement.js';
import { createMoveState, stepMovement } from '../../src/movement.js';
import { newClimb, climbControl, climbInput } from '../../src/climb.js';

export const STEP = 1.2;
const HALF = MOVEMENT.halfWidth, TALL = MOVEMENT.height, DOWN = v3(0, -1, 0);

/** Pisos em cada célula de STEP metros: o ponto mais folgado de cada um. */
export function floors(world, size, { top, bottom }) {
  const W = Math.ceil(size[0] / STEP), H = Math.ceil(size[2] / STEP), nodes = [];
  const offs = [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75], [0.5, 0.2], [0.5, 0.8], [0.2, 0.5], [0.8, 0.5]];
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    const found = [];
    for (const [ox, oz] of offs) {
      const x = (c + ox) * STEP, z = (r + oz) * STEP;
      for (let y = top, guard = 0; y > bottom && guard < 40; guard++) {
        const h = world.raycast(v3(x, y, z), DOWN, y - bottom);
        if (!h) break;
        y = h.point.y - 0.02;
        if (!h.front || h.normal.y < 0.7) continue;
        const pos = v3(x, h.point.y + 0.03, z);
        const body = { pos, half: HALF, height: TALL };
        world.moveBody(body, 0, 0.001, 0, 0);
        if (Math.hypot(pos.x - x, pos.z - z) > 0.25 || world.bodyOverlaps(pos, 0.24, TALL - 0.06, pos.y + 0.03)) continue;
        let room = 1;
        for (let k = 0; k < 8; k++) {
          const a = (k * Math.PI) / 4, hit = world.raycast(v3(pos.x, pos.y + 0.6, pos.z), v3(Math.cos(a), 0, Math.sin(a)), 1);
          if (hit) room = Math.min(room, hit.dist);
        }
        const score = room - Math.hypot(ox - 0.5, oz - 0.5) * 0.3;
        const same = found.find((f) => Math.abs(f.pos.y - pos.y) < 0.5);
        if (!same) found.push({ pos, score, room }); else if (score > same.score) Object.assign(same, { pos, score, room });
      }
    }
    for (const f of found) nodes.push({ id: nodes.length, c, r, pos: f.pos, room: f.room, edges: [] });
  }
  return { W, H, nodes };
}

/** Anda em linha reta de a até b com o corpo de verdade: 'walk', { drop: posição } ou null. */
export function tryWalk(world, a, b) {
  const pos = v3(a.x, a.y + 0.02, a.z), body = { pos, half: HALF, height: TALL };
  let falling = 0, best = Infinity, idle = 0;
  for (let i = 0; i < 90; i++) {
    const dx = b.x - pos.x, dz = b.z - pos.z, d = Math.hypot(dx, dz);
    if (d < 0.2) return Math.abs(pos.y - b.y) < 0.45 ? 'walk' : falling ? fall(world, body) : null;
    if (d < best - 0.02) { best = d; idle = 0; } else if (++idle > 8) return null;
    const s = Math.min(0.09, d) / d;
    const y = pos.y, res = world.moveBody(body, dx * s, falling ? -0.12 : -0.005, dz * s, MOVEMENT.stepHeight);
    if (!res.ground && !falling) {
      const keep = { ...pos };
      if (!world.moveBody(body, 0, -MOVEMENT.stepHeight, 0, 0).ground) { Object.assign(pos, keep); falling = y; }
    } else if (res.ground && falling) return falling - pos.y > 0.5 ? { drop: pos } : null;
  }
  return falling ? fall(world, body) : null;
}
function fall(world, body) {
  for (let i = 0; i < 160; i++) if (world.moveBody(body, 0, -0.12, 0, 0).ground) return { drop: body.pos };
  return null;
}

/** Índice por célula: near(c, r) e closest(p). */
export function index(g) {
  const at = new Map();
  for (const n of g.nodes) { const k = n.r * g.W + n.c; if (!at.has(k)) at.set(k, []); at.get(k).push(n); }
  const near = g.near = (c, r) => (c < 0 || r < 0 || c >= g.W || r >= g.H ? [] : at.get(r * g.W + c) ?? []);
  g.closest = (p, reach = 1.6, dy = 0.7) => {
    const c = Math.floor(p.x / STEP), r = Math.floor(p.z / STEP);
    let best = null, bd = reach;
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) for (const n of near(c + x, r + y)) {
      const d = Math.hypot(n.pos.x - p.x, n.pos.z - p.z);
      if (Math.abs(n.pos.y - p.y) < dy && d < bd) { bd = d; best = n; }
    }
    return best;
  };
  return g;
}

export function walkPairs(g) {
  const out = [];
  for (const n of g.nodes) for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
    if (x || y) for (const b of g.near(n.c + x, n.r + y)) if (b.pos.y - n.pos.y < 2 && n.pos.y - b.pos.y < 14) out.push([n.id, b.id]);
  }
  return out;
}

export function applyWalk(g, results) {
  for (const [i, j, r] of results) if (r === 'walk') g.nodes[i].edges.push({ to: j, kind: 'walk' });
  for (const [i, , r] of results) {
    if (r === 'walk') continue;
    const land = g.closest(r);
    if (land && land.id !== i && !g.nodes[i].edges.some((e) => e.to === land.id)) g.nodes[i].edges.push({ to: land.id, kind: 'drop' });
  }
}

/** Componentes ligados nos dois sentidos (Tarjan sem recursão). */
export function components(nodes) {
  const n = nodes.length, idx = new Int32Array(n).fill(-1), low = new Int32Array(n), on = new Uint8Array(n), comp = new Int32Array(n).fill(-1);
  const st = [], out = []; let t = 0;
  for (let s = 0; s < n; s++) {
    if (idx[s] >= 0) continue;
    const call = [[s, 0]];
    while (call.length) {
      const f = call.at(-1), v = f[0];
      if (f[1] === 0) { idx[v] = low[v] = t++; st.push(v); on[v] = 1; }
      if (f[1] < nodes[v].edges.length) {
        const w = nodes[v].edges[f[1]++].to;
        if (idx[w] < 0) call.push([w, 0]); else if (on[w]) low[v] = Math.min(low[v], idx[w]);
        if (idx[w] < 0) continue;
      } else {
        if (low[v] === idx[v]) { const c = []; let w; do { w = st.pop(); on[w] = 0; comp[w] = out.length; c.push(w); } while (w !== v); out.push(c); }
        call.pop();
        if (call.length) low[call.at(-1)[0]] = Math.min(low[call.at(-1)[0]], low[v]);
      }
    }
  }
  return { comp, list: out };
}

// ---------------------------------------------------------------- escaladas

/** Um bot de verdade consegue subir de a até b? Devolve o tempo gasto ou 0. */
export function tryClimb(world, a, b, wobble = 0) {
  const s = createMoveState(v3(a.x, a.y + 0.02, a.z), Math.atan2(-(b.x - a.x), -(b.z - a.z)) + wobble), st = newClimb();
  for (let t = 0; t < 9.5; t += 1 / 60) {
    const o = climbControl(st, s, a, b, 1 / 60);
    if (o.done) return t;
    if (o.fail || s.pos.y < a.y - 3) return 0;
    stepMovement(s, climbInput(o), world, 1 / 60);
  }
  return 0;
}

/** Pares (baixo, alto) que valem o teste, já sem os que se fazem andando. */
export function climbPairs(world, g, { reach = 3.4, maxRise = 9 } = {}) {
  const near = new Map(), pairs = [];
  const walkable = (from, to, depth = 7) => {      // poucos passos a pé?
    let edge = [from]; const seen = new Set(edge);
    for (let k = 0; k < depth && edge.length; k++) {
      const next = [];
      for (const i of edge) for (const e of g.nodes[i].edges) if (e.kind === 'walk' && !seen.has(e.to)) { if (e.to === to) return true; seen.add(e.to); next.push(e.to); }
      edge = next;
    }
    return false;
  };
  const span = Math.ceil(reach / STEP);
  for (const b of g.nodes) {
    if ((b.c + b.r) % 2) continue;                   // um ponto sim, outro não: os vizinhos se alcançam a pé
    const cand = [];
    for (let y = -span; y <= span; y++) for (let x = -span; x <= span; x++) for (const a of g.near(b.c + x, b.r + y)) {
      const rise = b.pos.y - a.pos.y, d = Math.hypot(b.pos.x - a.pos.x, b.pos.z - a.pos.z);
      if (rise < 0.5 || rise > maxRise || d > reach) continue;
      cand.push({ a, d: d + rise * 0.15 });
    }
    cand.sort((p, q) => p.d - q.d);
    const used = [];
    for (const { a } of cand) {
      if (used.length >= 3) break;
      const ang = Math.atan2(b.pos.z - a.pos.z, b.pos.x - a.pos.x);
      if (used.some((u) => Math.abs(Math.atan2(Math.sin(u - ang), Math.cos(u - ang))) < 0.5)) continue;
      const hit = world.raycast(v3(a.pos.x, a.pos.y + 1, a.pos.z), v3(Math.cos(ang), 0, Math.sin(ang)), 2.6)
        ?? world.raycast(v3(a.pos.x, a.pos.y + 1, a.pos.z), v3(Math.cos(ang) * 0.6, 0.8, Math.sin(ang) * 0.6), 2.6);
      if (!hit || walkable(a.id, b.id)) continue;    // nada em que se agarrar
      used.push(ang); pairs.push([a.id, b.id]);
    }
  }
  return pairs;
}
