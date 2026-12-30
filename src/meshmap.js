// Mapas em malha (Floresta e Backrooms): mesma interface do GameMap, com colisão por triângulos.
import { GameMap } from './map.js';
import { MeshWorld } from './meshworld.js';
import { MeshNav } from './meshnav.js';
import { meshData } from './meshdata.js';
import { v3, distH } from './vec.js';

export class MeshMap extends GameMap {
  get isMesh() { return true; }

  build() {
    const d = this.data = meshData(this.id), world = this.world = new MeshWorld(d.mesh);
    // O jogo usa (W, H) como centro do mapa em metros.
    this.W = d.size[0] / 2; this.H = d.size[2] / 2;
    const wall = (...b) => world.addBox(...b, { tag: 'limit', grab: false, transparent: true });
    for (const b of d.limits) wall(...b);
    const [rx, ry, rz] = d.recycler;
    this.recycler = { pos: v3(rx, ry, rz), cell: [0, 0], box: world.addBox(rx - 0.9, ry - 0.3, rz - 0.8, rx + 0.9, ry + 2, rz + 0.8, { tag: 'recycler' }) };
    for (const [kind, x, y, z] of d.items) this.items.push({ id: this.items.length, kind, pos: v3(x, y, z), state: 'world', by: null });
    for (const k of ['prey', 'monster']) this.spawns[k] = d.spawns[k].map(([x, y, z]) => v3(x, y, z));
    this.lamps = d.lamps;
    // A água só existe no modo monstro: no Tag o salão fica seco.
    if (!this.dry) for (const [x0, y0, z0, x1, y1, z1] of d.water) {
      const w = { min: v3(x0, y0, z0), max: v3(x1, y1, z1) };
      this.water.push(w); world.waters.push(w);
    }
    this.nav = new MeshNav(this, d);
  }

  recyclerNodes() {
    const p = this.recycler.pos;
    return this.nav.list.filter((n) => distH(n.pos, p) < 2.3 && Math.abs(n.pos.y - p.y) < 0.8);
  }
}

export const createMap = (id, { dry = false } = {}) => {
  const Kind = MESH_MAPS.has(id) ? MeshMap : GameMap;
  return new Kind(id, { dry });
};
const MESH_MAPS = new Set(['floresta', 'backrooms']);
