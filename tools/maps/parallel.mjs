import { Worker } from 'node:worker_threads';

/** Testa pares [de, para] em vários processos. */
export async function testPairs(job, pairs, g, solid, boxes = [], workers = 4) {
  const chunk = 200, queue = [], out = [];
  for (let i = 0; i < pairs.length; i += chunk) queue.push(pairs.slice(i, i + chunk).map(([a, b]) => [a, b, g.nodes[a].pos, g.nodes[b].pos]));
  await Promise.all(Array.from({ length: workers }, () => new Promise((ok, bad) => {
    const w = new Worker(new URL('./worker.mjs', import.meta.url), { workerData: { pos: solid.data, idx: solid.index, boxes } });
    const next = () => { const items = queue.shift(); if (items) w.postMessage({ job, items }); else w.terminate().then(ok); };
    w.on('message', (r) => { out.push(...r); next(); });
    w.on('error', bad);
    next();
  })));
  return out.sort((p, q) => p[0] - q[0] || p[1] - q[1]);      // a ordem não depende de qual processo acabou antes
}
