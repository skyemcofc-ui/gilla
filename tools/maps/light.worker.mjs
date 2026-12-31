// Luz por vértice: céu e sol visíveis (raios contra a colisão) e lâmpadas com sombra.
import { parentPort, workerData } from 'node:worker_threads';
import { TriMesh, MeshWorld } from '../../src/meshworld.js';
import { v3 } from '../../src/vec.js';

const world = new MeshWorld(new TriMesh(workerData.pos, workerData.idx)), { lamps, sun } = workerData;
const RAYS = 14, FAR = 45, GOLD = Math.PI * (3 - Math.sqrt(5));
const dirs = Array.from({ length: RAYS }, (_, i) => { const r = Math.sqrt((i + 0.5) / RAYS), a = i * GOLD; return [r * Math.cos(a), Math.sqrt(1 - r * r), r * Math.sin(a)]; });
const sunN = sun && Math.hypot(...sun), S = sun && v3(sun[0] / sunN, sun[1] / sunN, sun[2] / sunN);

/** p, n -> [r, g, b, céu, sol]. n nulo: objeto solto (personagens, folhas). */
function light(px, py, pz, nx, ny, nz, loose) {
  const up = loose ? [0, 1, 0] : [nx, ny, nz], o = v3(px + up[0] * 0.05, py + up[1] * 0.05, pz + up[2] * 0.05);
  const out = [0, 0, 0, 0, 0];
  if (sun) {
    const [a, b, c] = up, t = Math.abs(b) < 0.9 ? [c, 0, -a] : [0, -c, b], tl = Math.hypot(...t), tx = t.map((x) => x / tl);
    const bt = [b * tx[2] - c * tx[1], c * tx[0] - a * tx[2], a * tx[1] - b * tx[0]];
    let open = 0;
    for (const [x, y, z] of dirs) {
      const d = v3(tx[0] * x + a * y + bt[0] * z, tx[1] * x + b * y + bt[1] * z, tx[2] * x + c * y + bt[2] * z);
      if (d.y > -0.05 && !world.raycast(o, d, FAR)) open += 0.45 + 0.55 * Math.max(0, d.y);
    }
    out[3] = open / RAYS;
    const cos = loose ? 0.6 : S.x * nx + S.y * ny + S.z * nz;
    if (cos > 0 && !world.raycast(o, S, 70)) out[4] = cos;
  }
  for (const l of lamps) {
    const dx = l.pos[0] - o.x, dy = l.pos[1] - o.y, dz = l.pos[2] - o.z, d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > l.range * l.range) continue;
    const d = Math.sqrt(d2) || 0.01, dir = v3(dx / d, dy / d, dz / d), cos = loose ? 0.7 : dir.x * nx + dir.y * ny + dir.z * nz;
    const f = 1 - d2 / (l.range * l.range), k = (l.power * (cos * 0.85 + 0.15) * f * f) / (0.7 + d2 * 0.16);
    if (cos <= -0.1 || k < 0.004 || (d > l.size && world.raycast(o, dir, d - l.size))) continue;
    for (let i = 0; i < 3; i++) out[i] += l.color[i] * k;
  }
  return out;
}

parentPort.on('message', ({ at, points }) => {            // points: 7 números por ponto
  const n = points.length / 7, out = new Float32Array(n * 5);
  for (let i = 0; i < n; i++) out.set(light(...points.subarray(i * 7, i * 7 + 7)), i * 5);
  parentPort.postMessage({ at, out }, [out.buffer]);
});
