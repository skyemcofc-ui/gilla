// O que todo mapa desenhado tem, venha de planta ou de malha: peças soltas, itens e água.
import * as THREE from 'three';
import { v3 } from '../vec.js';

export class MapScene {
  constructor(map, assets) {
    this.map = map; this.assets = assets;
    this.group = new THREE.Group();
    this.owned = [];                      // geometrias e materiais desta partida, para liberar depois
    this.lamps = []; this.items = [];
  }

  dispose() {
    this.group.removeFromParent();
    for (const o of this.owned) o.dispose();
  }
  own(x) { this.owned.push(x); return x; }

  place(name, pos, light = null) {
    const l = light ?? { value: this.sample(v3(pos.x, pos.y + 0.8, pos.z), new THREE.Color()) };
    const o = this.assets.instance(name, l, this.owned);
    o.position.set(pos.x, pos.y, pos.z);
    this.group.add(o);
    return o;
  }

  addItems() {
    const NAMES = { gold: 'Ouro', diamond: 'Diamante', card: 'Cartao' };
    const HALO = { gold: 0xffa52e, diamond: 0x59d0ff, card: 0xff4a2b };
    this.items = this.map.items.map((it, i) => {
      const light = { value: this.sample(v3(it.pos.x, it.pos.y + 0.4, it.pos.z), new THREE.Color()).addScalar(0.12) };
      const o = this.place(NAMES[it.kind], it.pos, light);
      o.scale.setScalar(it.kind === 'card' ? 1.7 : 1.45);
      const halo = new THREE.Sprite(this.own(new THREE.SpriteMaterial({ map: this.assets.textures.glow, color: HALO[it.kind], transparent: true, opacity: 0.32, blending: THREE.AdditiveBlending, depthWrite: false })));
      halo.scale.setScalar(0.75); halo.position.y = 0.08; o.add(halo);
      return { it, o, light, phase: i * 1.7 };
    });
  }

  /** Lâmina de água na altura de cada volume. */
  addWater() {
    const tx = this.assets.textures;
    this.waterMat = this.own(new THREE.MeshStandardMaterial({
      color: 0x0e3a38, emissive: 0x06201f, emissiveIntensity: 0.9, transparent: true, opacity: 0.8, roughness: 0.16, metalness: 0.2,
      normalMap: tx.ripples.normalMap.clone(), side: THREE.DoubleSide,
    }));
    this.own(this.waterMat.normalMap);
    this.waterMat.normalMap.repeat.set(0.3, 0.3);
    for (const w of this.map.water) {
      const sx = w.max.x - w.min.x, sz = w.max.z - w.min.z;
      const g = this.own(new THREE.PlaneGeometry(sx, sz).rotateX(-Math.PI / 2));
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * sx, uv.getY(i) * sz);
      const m = new THREE.Mesh(g, this.waterMat);
      m.position.set((w.min.x + w.max.x) / 2, w.max.y, (w.min.z + w.max.z) / 2);
      this.group.add(m);
    }
  }

  update(t) {
    for (const { it, o, phase } of this.items) {
      o.visible = it.state === 'world';
      o.position.set(it.pos.x, it.pos.y + 0.3 + Math.sin(t * 2 + phase) * 0.05, it.pos.z);
      o.rotation.y = t * 0.9 + phase;
    }
    this.waterMat?.normalMap.offset.set(t * 0.012, t * 0.019);
  }
}
