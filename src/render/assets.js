// Carrega o GLB feito no Blender e entrega cópias com os materiais do jogo.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { makeTextures, lit } from './materials.js';

const TEXTURE_OF = { GL_Pelo: 'fur', GL_PeloSombra: 'fur', GL_Pele: 'skin', GL_MonstroPele: 'hide', GL_MonstroCarne: 'hide' };

export class Assets {
  async load() {
    this.textures = makeTextures();
    const gltf = await new GLTFLoader().loadAsync('./assets/models/gilla.glb');
    this.models = new Map();
    for (const o of gltf.scene.children) { o.position.set(0, 0, 0); this.models.set(o.name, o); }
  }

  /** Cópia de um modelo com materiais próprios, iluminada por `light` (ver makeLight). tint pinta o pelo. */
  instance(name, light, owned, { tint = null, swim = false } = {}) {
    const src = this.models.get(name);
    if (!src) throw new Error(`Modelo ausente no GLB: ${name}`);
    const o = src.clone(true), made = new Map();
    o.traverse((m) => {
      if (!m.isMesh) return;
      const a = m.material;
      if (!made.has(a)) {
        const t = this.textures[TEXTURE_OF[a.name]];
        const n = lit({
          color: a.color, roughness: a.roughness, metalness: a.metalness,
          emissive: a.emissive, emissiveIntensity: a.emissiveIntensity,
          map: t?.map ?? null, normalMap: t?.normalMap ?? null,
        }, light, { swim, grey: a.name === 'GL_Pele', ember: a.name === 'GL_Pelo' ? this.textures.ember.map : null });
        n.name = a.name;
        if (a.name === 'GL_Pelo' && tint !== null) n.color = new THREE.Color(tint);
        else if (a.name === 'GL_PeloSombra' && tint !== null) n.color = new THREE.Color(tint).multiplyScalar(0.22);
        else if (a.name === 'GL_Pele') n.color = new THREE.Color(0.56, 0.565, 0.575);
        else if (t) n.color = a.color.clone().multiplyScalar(1.7);     // a textura escurece a cor
        made.set(a, n); owned.push(n);
      }
      m.material = made.get(a);
      m.castShadow = m.receiveShadow = true;
    });
    return o;
  }
}
