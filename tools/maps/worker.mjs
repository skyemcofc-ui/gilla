// Divide o teste das ligações entre processos: recebe um pedaço e devolve as que funcionam.
import { parentPort, workerData } from 'node:worker_threads';
import { TriMesh, MeshWorld } from '../../src/meshworld.js';
import { tryWalk, tryClimb } from './nav.mjs';

const world = new MeshWorld(new TriMesh(workerData.pos, workerData.idx));
for (const b of workerData.boxes ?? []) world.addBox(...b, { grab: false, transparent: true });
parentPort.on('message', ({ job, items }) => {
  const out = [];
  for (const [i, j, a, b] of items) {
    if (job === 'walk') {
      const r = tryWalk(world, a, b);
      if (r) out.push([i, j, r === 'walk' ? 'walk' : r.drop]);
    } else {
      // Exige que dê certo também chegando um pouco torto.
      const t = tryClimb(world, a, b);
      if (t && (tryClimb(world, a, b, 0.25) || tryClimb(world, a, b, -0.25))) out.push([i, j, t]);
    }
  }
  parentPort.postMessage(out);
});
