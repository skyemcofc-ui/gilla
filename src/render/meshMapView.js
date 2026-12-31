// Desenha um MeshMap: malha do arquivo, com a luz já calculada em cada vértice (tools/maps/bake.mjs).
import * as THREE from 'three';
import { fetchGz, unpack } from '../meshdata.js';
import { MapScene } from './mapScene.js';
import { surface } from './materials.js';

const files = new Map();                  // id -> promessa: cada mapa é baixado uma vez só
const ready = new Map();                  // id -> o mapa já montado, para a rodada seguinte aparecer no primeiro quadro
const BASE = new URL('../../assets/maps/', import.meta.url);

/** Baixa e monta as geometrias de um mapa. Chamar antes, durante o menu, evita esperar na partida. */
export function loadLook(id) {
  if (!files.has(id)) {
    const p = fetchGz(new URL(`${id}.view.bin.gz`, BASE)).then((b) => { const f = build(id, unpack(b)); ready.set(id, f); return f; });
    p.catch(() => files.delete(id));      // falhou: tenta de novo na próxima
    files.set(id, p);
  }
  return files.get(id);
}

function build(id, { head, arrays: a }) {
  const loader = new THREE.TextureLoader(), textures = {}, pieces = [];
  for (const m of Object.values(head.materials)) {
    if (!m.map || textures[m.map]) continue;
    const t = textures[m.map] = loader.load(new URL(`${id}/${m.map}`, BASE).href);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    if (m.pixel) t.magFilter = THREE.NearestFilter;
  }
  let v = 0, f = 0;
  const k = head.span / 65535;
  for (const [material, verts, tris, u0, v0, su, sv] of head.chunks) {
    const pos = new Float32Array(verts * 3), uv = new Float32Array(verts * 2);
    for (let i = 0; i < verts * 3; i++) pos[i] = a.pos[v * 3 + i] * k + head.low;
    for (let i = 0; i < verts; i++) { uv[i * 2] = u0 + (a.uv[(v + i) * 2] / 65535) * su; uv[i * 2 + 1] = v0 + (a.uv[(v + i) * 2 + 1] / 65535) * sv; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(a.nrm.slice(v * 3, (v + verts) * 3), 3, true));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('baked', new THREE.BufferAttribute(a.light.slice(v * 4, (v + verts) * 4), 4, true));
    g.setAttribute('sunlit', new THREE.BufferAttribute(a.sun.slice(v, v + verts), 1, true));
    g.setIndex(new THREE.BufferAttribute(a.idx.slice(f, f + tris * 3), 1));
    g.computeBoundingSphere();
    pieces.push([material, g]);
    v += verts; f += tris * 3;
  }
  // Malhas e materiais duram a sessão inteira: refazê-los a cada rodada travaria a tela para compilar de novo.
  const field = { uLamp: { value: 1 }, uSky: { value: new THREE.Color() }, uSun: { value: new THREE.Color() } }, mats = {}, group = new THREE.Group();
  for (const [name, m] of Object.entries(head.materials)) {
    const color = new THREE.Color(...m.color);
    mats[name] = surface({
      color, map: m.map ? textures[m.map] : null, roughness: m.rough,
      ...(m.glow ? { emissive: color, emissiveIntensity: m.glow } : {}),
      ...(m.cut ? { alphaTest: 0.5, side: THREE.DoubleSide } : {}),
    }, field);
  }
  for (const [material, g] of pieces) {
    const o = new THREE.Mesh(g, mats[material]), m = head.materials[material];
    o.castShadow = !m.cut && !m.glow; o.receiveShadow = !m.glow;
    o.matrixAutoUpdate = false;
    group.add(o);
  }
  return { group, field, nodeLight: a.nodeLight, nodeSun: a.nodeSun };
}

export class MeshMapView extends MapScene {
  /** look: { lamp, sky, sun }, quanto vale cada parte da luz (dia ou noite). `ready` diz se a malha já chegou. */
  constructor(map, assets, look) {
    super(map, assets);
    this.look = look;
    this.ready = false; this.gone = false;
    this.machine = { value: new THREE.Color(0.12, 0.12, 0.12) };
    this.place('Recicladora', map.recycler.pos, this.machine);
    this.addItems(); this.addWater();
    if (ready.has(map.id)) this.#show(ready.get(map.id));
    else this.#wait();
  }

  /** Ainda baixando: o HUD avisa enquanto `ready` for falso. Se a conexão falhar, tenta de novo. */
  #wait() {
    loadLook(this.map.id).then((file) => { if (!this.gone) this.#show(file); }, (e) => {
      console.warn(`Mapa ${this.map.id} não carregou, tentando de novo:`, e.message);
      setTimeout(() => { if (!this.gone) this.#wait(); }, 2000);
    });
  }

  dispose() { this.gone = true; super.dispose(); }

  #show(file) {
    this.file = file;
    const { uLamp, uSky, uSun } = file.field, { lamp, sky, sun } = this.look;
    uLamp.value = lamp; uSky.value.setRGB(...sky); uSun.value.setRGB(...sun);
    this.group.add(file.group);           // o mapa antigo sai da cena junto com o grupo dele
    // Itens e máquina foram criados sem luz: agora dá para saber quanto há em cada lugar.
    for (const { it, light } of this.items) this.sample(it.pos, light.value).addScalar(0.12);
    this.sample(this.map.recycler.pos, this.machine.value).addScalar(0.06);
    this.ready = true;
  }

  /** Luz para um corpo solto: a do ponto de rota mais próximo. */
  sample(p, out) {
    const n = this.file && this.map.nav.nearest(p);
    if (!n) return out.setRGB(0.12, 0.12, 0.12);
    const { nodeLight: l, nodeSun } = this.file, i = n.id * 4, sky = l[i + 3] / 255, sun = nodeSun[n.id] / 255, k = this.look;
    const at = (j) => (l[i + j] / 255) ** 2 * 2 * k.lamp + sky * k.sky[j] + sun * k.sun[j];
    return out.setRGB(at(0), at(1), at(2));
  }
}
