// Etapa 2 do mapa: junta malha e rotas nos arquivos que o jogo lê.
//   node tools/maps/bake.mjs <floresta|backrooms> <pasta do extract.py> <pasta das texturas> [processos]
// Saída em assets/maps/: <id>.sim.bin.gz (colisão, rotas, itens), <id>.view.bin.gz (o que se vê) e <id>/ (texturas).
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TriMesh, MeshWorld } from '../../src/meshworld.js';
import { makeRng, v3 } from '../../src/vec.js';
import { readRaw } from './rawmap.mjs';
import { STEP } from './nav.mjs';
import { PLACES } from './places.mjs';
import { material } from './materials.mjs';

const [id, dir, texDir, workers = 5] = process.argv.slice(2), place = PLACES[id], raw = readRaw(dir, id), { head, solid } = raw;
raw.chunks = raw.chunks.flatMap(split);
const OUT = fileURLToPath(new URL('../../assets/maps/', import.meta.url));
const nav = JSON.parse(readFileSync(join(dir, `${id}.nav.json`), 'utf8'));
const world = new MeshWorld(new TriMesh(solid.data, solid.index)), rng = makeRng(41);

/** Índices de 16 bits: um pedaço com vértices demais vira vários. */
function split(c) {
  if (c.verts <= 65535) return [c];
  const out = [];
  for (let t = 0; t < c.index.length;) {
    const at = new Map(), data = [], index = [];
    for (; t < c.index.length && at.size < 65530; t += 3) for (let k = 0; k < 3; k++) {
      const i = c.index[t + k];
      if (!at.has(i)) { at.set(i, at.size); for (let j = 0; j < 12; j++) data.push(c.data[i * 12 + j]); }
      index.push(at.get(i));
    }
    out.push({ ...c, verts: at.size, tris: index.length / 3, data: Float32Array.from(data), index: Uint32Array.from(index) });
  }
  return out;
}
const r2 = (x) => Math.round(x * 100) / 100;

// ---------------------------------------------------------------- lugares

const distTo = (n, [x, y, z]) => Math.hypot(n.pos[0] - x, (n.pos[1] - y) * 2, n.pos[2] - z);
/** Ponto de rota mais perto do desejado, com folga em volta e chão plano. */
function spot(want, room = 0.95) {
  const flat = (n) => n.edges.filter((e) => e[1] === 'walk' && Math.abs(nav.nodes[e[0]].pos[1] - n.pos[1]) < 0.12).length >= 7;
  return nav.nodes.filter((n) => n.room >= room && flat(n)).reduce((a, b) => (distTo(b, want) < distTo(a, want) ? b : a));
}
const rec = spot(place.recycler), [rx, ry, rz] = rec.pos;
// A máquina ocupa lugar: sai da rota o que passa por dentro dela.
const inside = (p) => Math.abs(p[0] - rx) < 0.9 + 0.36 && Math.abs(p[2] - rz) < 0.8 + 0.36 && p[1] > ry - 1.3 && p[1] < ry + 2.1;
const crosses = (a, b) => [0, 0.25, 0.5, 0.75, 1].some((t) => inside(a.map((x, i) => x + (b[i] - x) * t)));
const keep = nav.nodes.map((n) => !inside(n.pos)), number = []; let count = 0;
nav.nodes.forEach((n, i) => { number[i] = keep[i] ? count++ : -1; });
const nodes = nav.nodes.filter((_, i) => keep[i]).map((n) => ({ ...n, edges: n.edges.filter((e) => keep[e[0]] && !crosses(n.pos, nav.nodes[e[0]].pos)).map((e) => [number[e[0]], e[1], e[2]]) }));

/** Distância pela rota a partir de um ponto. */
function walkFrom(start) {
  const D = new Float64Array(nodes.length).fill(Infinity), open = [[0, start]]; D[start] = 0;
  while (open.length) {
    let m = 0; for (let i = 1; i < open.length; i++) if (open[i][0] < open[m][0]) m = i;
    const [d, i] = open.splice(m, 1)[0]; if (d > D[i]) continue;
    for (const [j, , t] of nodes[i].edges) { const k = d + Math.hypot(...nodes[j].pos.map((x, a) => x - nodes[i].pos[a])) + t * 3; if (k < D[j] - 1e-6) { D[j] = k; open.push([k, j]); } }
  }
  return D;
}
const near = (want) => nodes.reduce((b, n, i) => (distTo(n, want) < distTo(nodes[b], want) ? i : b), 0);
const fromRec = walkFrom(near([rx + 1.6, ry, rz])), fromPrey = walkFrom(near(place.prey));
/** Espalha pontos: cada um o mais longe possível dos já escolhidos. */
function spread(cands, count, taken) {
  const out = [];
  while (out.length < count && cands.length) {
    const score = (n) => Math.min(...[...taken, ...out].map((t) => Math.hypot(n.pos[0] - t[0], (n.pos[1] - t[1]) * 1.5, n.pos[2] - t[2]))) * (0.75 + rng() * 0.25);
    const best = cands.map((n) => [score(n), n]).reduce((a, b) => (b[0] > a[0] ? b : a))[1];
    out.push(best.pos.map(r2)); cands = cands.filter((n) => n !== best);
  }
  return out;
}
const pool = (where, max) => nodes.filter((n, i) => n.room > 0.5 && fromRec[i] > 7 && fromRec[i] < max && where(n.pos[1]));
const gold = spread(pool(place.gold.where, 48), place.gold.count, [rec.pos]);
const diamond = spread(pool(place.diamond.where, 75), place.diamond.count, [rec.pos, ...gold]);
const items = [...gold.map((p) => ['gold', ...p]), ...diamond.map((p) => ['diamond', ...p])];
const prey = spread(nodes.filter((n, i) => n.room > 0.8 && fromPrey[i] < 13 && Math.abs(n.pos[1] - place.prey[1]) < 2.5), 8, [place.prey]);
const monster = [spot(place.monster, 0.8).pos.map(r2)];

const hide = (n) => {                                   // cantos fechados: bons para se esconder
  let hits = 0;
  for (let k = 0; k < 8; k++) if (world.raycast(v3(n.pos[0], n.pos[1] + 0.7, n.pos[2]), v3(Math.cos(k * Math.PI / 4), 0, Math.sin(k * Math.PI / 4)), 2.2)) hits++;
  return hits >= 5 ? 1 : 0;
};

// ---------------------------------------------------------------- arquivos

function pack(name, info, arrays) {
  const parts = [], table = {}, KIND = new Map([[Float32Array, 'f32'], [Uint32Array, 'u32'], [Uint16Array, 'u16'], [Int16Array, 'i16'], [Uint8Array, 'u8'], [Int8Array, 'i8']]);
  let off = 0;
  for (const [k, a] of Object.entries(arrays)) {
    table[k] = [KIND.get(a.constructor), off, a.length];
    const b = Buffer.from(a.buffer, a.byteOffset, a.byteLength), pad = Buffer.alloc(-b.length & 3);
    parts.push(b, pad); off += b.length + pad.length;
  }
  let text = Buffer.from(JSON.stringify({ ...info, arrays: table }));
  text = Buffer.concat([text, Buffer.alloc(-text.length & 3, 32)]);
  const size = Buffer.alloc(4); size.writeUInt32LE(text.length);
  const file = gzipSync(Buffer.concat([size, text, ...parts]), { level: 9 });
  writeFileSync(join(OUT, name), file);
  return `${name} ${(file.length / 1e6).toFixed(2)} MB`;
}

const KINDS = { walk: 0, drop: 1, climb: 2 }, edges = [];
nodes.forEach((n, i) => { for (const [j, k, t] of n.edges) edges.push(i, j, KINDS[k] | (Math.min(200, Math.round(t * 10)) << 2)); });
const lamps = [];
for (const l of head.lamps) lamps.push({ pos: l.pos, color: [1, 0.72, 0.42], power: 2.6, range: 17, size: 0.9 });
for (const [k, [a, b]] of Object.entries(head.marks)) {       // cristais iluminam a caverna com a própria cor
  if (!/^crystal/i.test(k)) continue;
  const c = a.map((x, i) => r2((x + b[i]) / 2)), size = Math.hypot(...a.map((x, i) => b[i] - x)) / 2;
  lamps.push({ pos: c, color: [[0.35, 0.9, 1], [1, 0.4, 0.75], [0.7, 0.42, 1]][Math.floor(rng() * 3)], power: 0.8, range: 9, size: Math.min(1.6, size + 0.2) });
}
mkdirSync(join(OUT, id), { recursive: true });
const log = [pack(`${id}.sim.bin.gz`, {
  id, size: head.size, bottom: place.bottom - 4, limits: place.limits(head.size), water: place.water, makoHome: place.makoHome ?? null,
  recycler: rec.pos.map(r2), items, spawns: { prey, monster }, nav: { step: STEP, W: nav.W, H: nav.H },
  lamps: [],
}, {
  pos: solid.data, idx: solid.index,
  navPos: Float32Array.from(nodes.flatMap((n) => n.pos)), navFlag: Uint8Array.from(nodes.map(hide)), navEdge: Uint16Array.from(edges),
})];

// ---------------------------------------------------------------- luz

const total = raw.chunks.reduce((s, c) => s + c.verts, 0), looks = raw.chunks.map((c) => material(id, c.material, head.materials[c.material]));
const pts = new Float32Array((total + nodes.length) * 7);
let at = 0;
raw.chunks.forEach((c, k) => { for (let i = 0; i < c.verts; i++, at++) { pts.set(c.data.subarray(i * 12, i * 12 + 6), at * 7); pts[at * 7 + 6] = looks[k].loose ? 1 : 0; } });
for (const n of nodes) { pts.set([n.pos[0], n.pos[1] + 0.8, n.pos[2], 0, 1, 0, 1], at * 7); at++; }
const lit = new Float32Array((total + nodes.length) * 5);
if (place.sun) {
  const queue = []; for (let i = 0; i < at; i += 4000) queue.push(i);
  await Promise.all(Array.from({ length: +workers }, () => new Promise((ok, bad) => {
    const w = new Worker(new URL('./light.worker.mjs', import.meta.url), { workerData: { pos: solid.data, idx: solid.index, lamps, sun: place.sun } });
    const next = () => { const i = queue.shift(); if (i === undefined) w.terminate().then(ok); else w.postMessage({ at: i, points: pts.slice(i * 7, Math.min(at, i + 4000) * 7) }); };
    w.on('message', (m) => { lit.set(m.out, m.at * 5); next(); }); w.on('error', bad); next();
  })));
} else {                                                 // o arquivo já traz a luz na cor dos vértices
  const cell = new Map();
  at = 0;
  for (const c of raw.chunks) for (let i = 0; i < c.verts; i++, at++) {
    const p = c.data.subarray(i * 12, i * 12 + 12);
    lit.set(p.subarray(8, 11), at * 5);
    const k = `${Math.floor(p[0] / 2.4)},${Math.floor(p[1] / 2)},${Math.floor(p[2] / 2.4)}`, s = cell.get(k) ?? [0, 0, 0, 0];
    for (let j = 0; j < 3; j++) s[j] += p[8 + j]; s[3]++; cell.set(k, s);
  }
  for (const n of nodes) {                               // personagens: média do que está em volta
    const s = [0, 0, 0, 0];
    for (let x = -1; x <= 1; x++) for (let y = 0; y <= 1; y++) for (let z = -1; z <= 1; z++) {
      const v = cell.get(`${Math.floor(n.pos[0] / 2.4) + x},${Math.floor((n.pos[1] + 0.5) / 2) + y},${Math.floor(n.pos[2] / 2.4) + z}`);
      if (v) for (let j = 0; j < 4; j++) s[j] += v[j];
    }
    lit.set(s.slice(0, 3).map((v) => (v / (s[3] || 1)) * 1.25), at * 5); at++;
  }
}
/** Lâmpadas em raiz quadrada (0 a 2), céu e sol de 0 a 1. */
const code = (i, a, b) => { for (let j = 0; j < 3; j++) a.push(Math.round(255 * Math.sqrt(Math.min(1, lit[i * 5 + j] / 2)))); a.push(Math.round(255 * Math.min(1, lit[i * 5 + 3]))); b.push(Math.round(255 * Math.min(1, lit[i * 5 + 4]))); };

// ---------------------------------------------------------------- o que se vê

const q = { pos: [], nrm: [], uv: [], light: [], sun: [], idx: [] }, chunks = [], span = head.size.map(Math.ceil).reduce((a, b) => Math.max(a, b)) + 60, LOW = -40;
let base = 0;
raw.chunks.forEach((c, k) => {
  const d = c.data; let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  for (let i = 0; i < c.verts; i++) { const u = d[i * 12 + 6], v = d[i * 12 + 7]; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
  const su = Math.max(1e-6, u1 - u0), sv = Math.max(1e-6, v1 - v0), fu = Math.floor(u0), fv = Math.floor(v0);
  for (let i = 0; i < c.verts; i++) {
    for (let j = 0; j < 3; j++) { q.pos.push(Math.round(((d[i * 12 + j] - LOW) / span) * 65535)); q.nrm.push(Math.round(d[i * 12 + 3 + j] * 127)); }
    q.uv.push(Math.round(((d[i * 12 + 6] - u0) / su) * 65535), Math.round(((d[i * 12 + 7] - v0) / sv) * 65535));
    code(base + i, q.light, q.sun);
  }
  if (c.verts > 65535) throw new Error(`Pedaço grande demais: ${c.material}`);
  for (const i of c.index) q.idx.push(i);
  chunks.push([c.material, c.verts, c.tris, r2(u0 - fu), r2(v0 - fv), +su.toFixed(5), +sv.toFixed(5)]);
  base += c.verts;
});
const nodeLight = [], nodeSun = []; nodes.forEach((_, i) => code(total + i, nodeLight, nodeSun));
const files = Object.fromEntries(readdirSync(texDir).map((f) => [parse(f).name.toLowerCase().replace(/_\d+$/, ''), f])), mats = {};
for (const [k, c] of raw.chunks.entries()) {
  if (mats[c.material]) continue;
  const { loose, image, ...m } = looks[k], src = image && files[image.toLowerCase().replace(/_\d+$/, '')];
  if (image && !src) console.log('textura ausente:', c.material, image);
  if (src) {
    const small = id === 'floresta', name = `${parse(src).name.replace(/[^\w-]/g, '')}.${small ? 'png' : 'jpg'}`;
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', join(texDir, src), ...(small ? [] : ['-vf', "scale='min(1024,iw)':-1", '-q:v', '5']), join(OUT, id, name)]);
    m.map = name;
  }
  mats[c.material] = m;
}
log.push(pack(`${id}.view.bin.gz`, { id, span, low: LOW, chunks, materials: mats }, {
  pos: Uint16Array.from(q.pos), nrm: Int8Array.from(q.nrm), uv: Uint16Array.from(q.uv), light: Uint8Array.from(q.light), sun: Uint8Array.from(q.sun), idx: Uint16Array.from(q.idx),
  nodeLight: Uint8Array.from(nodeLight), nodeSun: Uint8Array.from(nodeSun),
}));
console.log(log.join(' | '), '| pontos', nodes.length, 'reciclagem', rec.pos.map(r2).join(' '), 'ouro', gold.length, 'diamante', diamond.length, 'monstro', monster.join(' '), 'presas', prey.length, 'céu médio', (lit.reduce((s, x, i) => (i % 5 === 3 ? s + x : s), 0) / at).toFixed(2));
