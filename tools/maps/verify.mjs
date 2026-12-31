// Etapa 3 do mapa: bots de verdade percorrem cada subida e queda do arquivo pronto. O trecho que nenhum
// consegue fazer em quatro tentativas sai da rota, desde que nada fique isolado por causa disso.
//   node tools/maps/verify.mjs <floresta|backrooms> [processos]
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { createMap } from '../../src/meshmap.js';
import { Match } from '../../src/round.js';
import { driveEdge } from './drive.mjs';
import { components } from './nav.mjs';

const KINDS = ['walk', 'drop', 'climb'];

if (!isMainThread) {
  const { id, part, parts } = workerData, map = createMap(id, { dry: true }), bad = [];
  let k = 0;
  for (const from of map.nav.list) for (const edge of from.edges) {
    if (edge.kind === 'walk' || k++ % parts !== part) continue;
    if (![0, 1, 2, 3].some((n) => driveEdge(Match, map, from, edge, n))) bad.push([from.id, edge.to.id, edge.kind]);
  }
  parentPort.postMessage(bad);
} else {
  const [id, parts = 4] = process.argv.slice(2), n = +parts;
  const bad = (await Promise.all(Array.from({ length: n }, (_, part) => new Promise((ok, no) => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: { id, part, parts: n } }); w.on('message', ok); w.on('error', no);
  })))).flat();

  const path = fileURLToPath(new URL(`../../assets/maps/${id}.sim.bin.gz`, import.meta.url)), raw = new Uint8Array(gunzipSync(readFileSync(path)));
  const size = new DataView(raw.buffer).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(raw.subarray(4, 4 + size))), base = 4 + size;
  const [, off, count] = head.arrays.navEdge, edges = new Uint16Array(raw.buffer.slice(base + off, base + off + count * 2));
  const list = Array.from({ length: count / 3 }, (_, i) => [...edges.subarray(i * 3, i * 3 + 3)]);
  const total = head.arrays.navPos[2] / 3, whole = (all) => {
    const nodes = Array.from({ length: total }, (_, i) => ({ id: i, edges: [] }));
    for (const [a, b] of all) nodes[a].edges.push({ to: b });
    return components(nodes).list.length === 1;
  };
  let kept = list, cut = 0, needed = 0;
  for (const [a, b, kind] of bad) {
    const next = kept.filter((e) => !(e[0] === a && e[1] === b && KINDS[e[2] & 3] === kind));
    if (whole(next)) { kept = next; cut++; } else needed++;
  }
  // Tamanho novo só no fim da tabela: as outras partes do arquivo ficam onde estavam.
  head.arrays.navEdge = ['u16', off, kept.length * 3];
  raw.set(new Uint8Array(Uint16Array.from(kept.flat()).buffer), base + off);
  const text = Buffer.from(JSON.stringify(head).padEnd(size));
  if (text.length !== size) throw new Error('cabeçalho mudou de tamanho');
  raw.set(text, 4);
  writeFileSync(path, gzipSync(raw, { level: 9 }));
  console.log(id, 'trechos impossíveis', bad.length, 'retirados', cut, 'mantidos por serem o único caminho', needed);
}
