// Dados de simulação dos mapas em malha (colisão, rotas, itens), gerados por tools/maps/bake.mjs.
// Carregam antes de qualquer partida: o import espera por eles, igual no servidor, nos testes e na página.
import { TriMesh } from './meshworld.js';

export const MESH_IDS = ['floresta', 'backrooms'];
const inNode = typeof process !== 'undefined' && !!process.versions?.node;

async function read(id) {
  const url = new URL(`../assets/maps/${id}.sim.bin.gz`, import.meta.url);
  if (!inNode) return fetchGz(url);
  const [{ readFile }, { gunzipSync }] = await Promise.all([import('node:fs/promises'), import('node:zlib')]);
  const b = gunzipSync(await readFile(url));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
}

/** Baixa e descompacta. */
export async function fetchGz(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Arquivo de mapa ${url}: ${res.status}`);
  return new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

/** Arquivo = tamanho do cabeçalho, cabeçalho JSON e vetores; cada vetor é [tipo, início, quantidade]. */
export function unpack(buf) {
  const n = new Uint32Array(buf, 0, 1)[0], head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)));
  const base = 4 + n, T = { f32: Float32Array, u32: Uint32Array, u16: Uint16Array, i16: Int16Array, u8: Uint8Array, i8: Int8Array };
  const arrays = {};
  for (const [k, [type, off, count]] of Object.entries(head.arrays)) arrays[k] = new T[type](buf, base + off, count);
  return { head, arrays };
}

const DATA = Object.fromEntries(await Promise.all(MESH_IDS.map(async (id) => [id, unpack(await read(id))])));
const meshes = new Map();

export function meshData(id) {
  const d = DATA[id];
  if (!meshes.has(id)) meshes.set(id, new TriMesh(d.arrays.pos, d.arrays.idx));       // montada uma vez só
  return { ...d.head, ...d.arrays, mesh: meshes.get(id) };
}
