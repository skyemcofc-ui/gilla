// Etapa 1 do mapa: descobre os pisos e testa cada ligação (andar, cair, escalar) com a física do jogo.
//   node tools/maps/routes.mjs <floresta|backrooms> <pasta do extract.py> [processos]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TriMesh, MeshWorld } from '../../src/meshworld.js';
import { readRaw } from './rawmap.mjs';
import { floors, index, walkPairs, applyWalk, climbPairs, components } from './nav.mjs';
import { testPairs } from './parallel.mjs';
import { PLACES } from './places.mjs';

const [id, dir, workers = 4] = process.argv.slice(2), place = PLACES[id], { head, solid } = readRaw(dir, id);
const world = new MeshWorld(new TriMesh(solid.data, solid.index));
for (const b of place.limits(head.size)) world.addBox(...b, { grab: false, transparent: true });
const g = index(floors(world, head.size, { top: place.top, bottom: place.bottom }));
applyWalk(g, await testPairs('walk', walkPairs(g), g, solid, place.limits(head.size), +workers));
const climbs = await testPairs('climb', climbPairs(world, g), g, solid, place.limits(head.size), +workers);
for (const [i, j, t] of climbs) g.nodes[i].edges.push({ to: j, kind: 'climb', time: t });

// Fica só o maior conjunto em que se vai e volta de qualquer ponto a qualquer outro.
const { comp, list } = components(g.nodes), sizes = list.map((c) => c.length), main = sizes.indexOf(Math.max(...sizes));
const keep = g.nodes.filter((n) => comp[n.id] === main), number = new Map(keep.map((n, i) => [n.id, i]));
const nodes = keep.map((n) => ({ pos: [n.pos.x, n.pos.y, n.pos.z], room: n.room, edges: n.edges.filter((e) => number.has(e.to)).map((e) => [number.get(e.to), e.kind, e.time ?? 0]) }));
writeFileSync(join(dir, `${id}.nav.json`), JSON.stringify({ W: g.W, H: g.H, nodes }));
const n = (k) => nodes.reduce((s, x) => s + x.edges.filter((e) => e[1] === k).length, 0);
console.log(id, 'pontos', g.nodes.length, 'ligados', nodes.length, 'andar', n('walk'), 'cair', n('drop'), 'escalar', n('climb'), 'outros grupos', sizes.filter((x, i) => i !== main && x > 3).sort((a, b) => b - a).slice(0, 8).join(' '));
