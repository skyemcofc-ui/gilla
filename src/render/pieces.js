// Boneco desmontado: a parte arrancada cai, quica e some, com tufos de pelo e de enchimento no ar.
// Tudo aqui é só enfeite; a simulação não sabe que existe.
import * as THREE from 'three';
import { lit, makeLight } from './materials.js';
import { Arm, squareTube } from './arm.js';

const LIFE = 9, FADE = 1.1, MAX = 8, TUFTS = 150;
const V = () => new THREE.Vector3();
const a = V(), b = V(), c = V(), q = new THREE.Quaternion(), IDENTITY = new THREE.Quaternion(), UP = new THREE.Vector3(0, 1, 0);
const DOWN = { x: 0, y: -1, z: 0 };

export const furMaterial = (assets, look, light) => {
  const monster = look.kind === 'monstro', t = assets.textures[monster ? 'hide' : 'fur'];
  return lit({ map: t.map, normalMap: t.normalMap, color: monster ? 0x4a3f42 : look.color, roughness: monster ? 0.55 : 0.9 }, light, { ember: monster ? null : assets.textures.ember.map });
};

export const ARM_STUMP = 1.22;              // o toco nasce na medida do pescoço; no ombro ele é maior
let shapes = null;
const shape = () => (shapes ??= {
  sleeve: squareTube([[0.104, -0.09], [0.108, 0], [0.104, 0.075]], 0.035),
  cap: squareTube([[0.098, 0], [0.094, 0.03], [0.07, 0.042], [0, 0.044]]),
  joint: new THREE.IcosahedronGeometry(0.052, 1).translate(0, 0.05, 0),
  puff: new THREE.IcosahedronGeometry(1, 0),
});

/** Ponta de onde saiu uma parte, virada para +Y: pano rasgado, tampa cinza, junta e enchimento à mostra. */
export function makeStump(assets, look, light, owned, fur) {
  const s = shape(), g = new THREE.Group(), skin = assets.textures.skin;
  const grey = lit({ map: skin.map, normalMap: skin.normalMap, color: new THREE.Color(0.42, 0.424, 0.43), side: THREE.DoubleSide }, light, { grey: true });
  const cloth = fur.clone(); cloth.side = THREE.DoubleSide;
  cloth.onBeforeCompile = fur.onBeforeCompile; cloth.customProgramCacheKey = fur.customProgramCacheKey;
  const stuffing = lit({ color: 0xcabf9f, roughness: 1 }, light);
  owned.push(grey, cloth, stuffing);
  g.add(new THREE.Mesh(s.sleeve, cloth), new THREE.Mesh(s.cap, grey), new THREE.Mesh(s.joint, grey));
  for (let i = 0; i < 6; i++) {
    const p = new THREE.Mesh(s.puff, stuffing), t = i * 1.05 + 0.4, r = 0.062 + (i % 3) * 0.008;
    p.position.set(Math.cos(t) * r, 0.045 + (i % 2) * 0.016, Math.sin(t) * r);
    p.scale.set(0.022 + (i % 3) * 0.007, 0.018 + (i % 2) * 0.012, 0.024); p.rotation.set(i, i * 2, 0);
    g.add(p);
  }
  g.traverse((m) => { if (m.isMesh) m.castShadow = m.receiveShadow = true; });
  return g;
}

export class Pieces {
  constructor(scene, assets) {
    this.scene = scene; this.assets = assets;
    this.list = [];
    this.world = null;                                    // colisão do mapa atual; quem troca de mapa avisa
    this.light = makeLight();
    this.mesh = new THREE.InstancedMesh(new THREE.TetrahedronGeometry(0.034, 1).scale(1, 0.45, 0.7), lit({ roughness: 1 }, this.light), TUFTS);
    this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.mesh.setColorAt(0, new THREE.Color(1, 1, 1));       // cria a cor por tufo antes do primeiro quadro
    scene.add(this.mesh);
    this.tufts = Array.from({ length: TUFTS }, () => ({ life: 0, done: false, p: V(), v: V(), spin: 1, turn: 0, floor: 0, s: 1 }));
    this.next = 0;
    this.dummy = new THREE.Object3D();
    // Um toco escondido segura os shaders compilados: sem ele, o primeiro braço arrancado travava o quadro.
    const look = { kind: 'gorila', color: 0x808080 }, light = makeLight(), kept = [], fur = furMaterial(assets, look, light);
    this.spare = makeStump(assets, look, light, kept, fur);
    this.spare.traverse((m) => { m.frustumCulled = false; });
    this.spare.position.y = -80; this.spare.visible = false;
    scene.add(this.spare);
  }

  /** Mostra (ou esconde) tudo o que só aparece quando algo é arrancado, para a placa de vídeo já conhecer. */
  warm(on) { this.spare.visible = on; this.mesh.visible = on; }

  /** Nuvem de tufos: metade pelo da cor do dono, metade enchimento (ou a outra cor pedida). */
  burst(at, color, count, sample, other = 0xcabf9f) {
    sample?.(at, this.light);
    const fur = new THREE.Color(color), fill = new THREE.Color(other);
    const floor = at.y - (this.world?.raycast(at, DOWN, 6)?.dist ?? 6) + 0.012;
    for (let i = 0; i < count; i++) {
      const k = this.next; this.next = (this.next + 1) % TUFTS;
      const t = this.tufts[k];
      t.life = 1.6 + Math.random() * 2.6; t.s = 0.5 + Math.random() * 1.1; t.spin = Math.random() * 6 - 3; t.floor = floor;
      t.p.set(at.x + (Math.random() - 0.5) * 0.16, at.y + (Math.random() - 0.5) * 0.16, at.z + (Math.random() - 0.5) * 0.16);
      t.v.set(Math.random() - 0.5, Math.random() * 0.8 - 0.1, Math.random() - 0.5).normalize().multiplyScalar(1 + Math.random() * 3.2);
      this.mesh.setColorAt(k, i % 2 ? fur : fill);
    }
    this.mesh.instanceColor.needsUpdate = true;
  }

  /** Fagulhas de quem acabou de virar pegador. */
  sparks(at, count) {
    this.light.value.setRGB(2.6, 1.5, 0.6);
    this.burst(at, 0xff7a1c, count, null, 0xd02a08);
  }

  /** Lascas de gelo de quem acabou de ser congelado ou salvo. */
  chips(at, count) {
    this.light.value.setRGB(1.1, 1.5, 1.7);
    this.burst(at, 0xbfe9ff, count, null, 0xffffff);
  }

  /** Solta o braço i do personagem, a partir da pose em que ele está agora. */
  arm(actor, i, push, sample) {
    const src = actor.arms[i], owned = [], light = makeLight(), look = actor.look, fur = furMaterial(this.assets, look, light);
    owned.push(fur);
    const arm = new Arm(this.assets, src.side, { kind: look.kind, armMaterial: fur, light, tint: look.color }, owned);
    a.subVectors(src.wrist, src.shoulder); if (a.lengthSq() < 1e-4) a.set(0, -1, 0);
    a.normalize();                                        // volta ao tamanho natural na hora em que solta
    const half = 0.4, group = new THREE.Group();
    group.position.copy(src.wrist).addScaledVector(a, -half);
    arm.out.copy(src.out);
    arm.pose(b.copy(a).multiplyScalar(-half), c.copy(a).multiplyScalar(half), src.fingers, src.back, 1);
    const end = makeStump(this.assets, look, light, owned, fur);
    end.position.copy(a).multiplyScalar(-half - 0.02); end.quaternion.setFromUnitVectors(UP, b.copy(a).negate());
    end.scale.setScalar(ARM_STUMP);
    group.add(arm.group, end);
    return this.#release({ group, owned, light, axis: a.clone(), radius: 0.1 }, push, sample);
  }

  /** Solta a cabeça (com o chapéu). */
  head(actor, push, sample) {
    const owned = [], light = makeLight(), look = actor.look, fur = furMaterial(this.assets, look, light), group = new THREE.Group();
    owned.push(fur);
    actor.head.updateWorldMatrix(true, false);
    actor.head.matrixWorld.decompose(group.position, group.quaternion, a);
    const inner = actor.makeHead(light, owned), end = makeStump(this.assets, look, light, owned, fur);
    end.rotation.x = Math.PI; end.position.y = -0.01; end.scale.set(0.95, 0.7, 0.95);
    inner.add(end); inner.position.y = -0.17;
    group.position.addScaledVector(b.set(0, 1, 0).applyQuaternion(group.quaternion), 0.17);
    group.add(inner);
    return this.#release({ group, owned, light, axis: null, radius: 0.17 }, push, sample);
  }

  #release(piece, push, sample) {
    Object.assign(piece, { life: LIFE, v: push.clone(), w: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(7), wait: 0, rest: false });
    piece.group.traverse((m) => { if (m.isMesh) m.frustumCulled = false; });
    sample?.(piece.group.position, piece.light);
    this.scene.add(piece.group);
    this.list.push(piece);
    if (this.list.length > MAX) this.#drop(0);
    return piece;
  }

  #drop(i) {
    const [p] = this.list.splice(i, 1);
    p.gone = true;
    p.group.removeFromParent();
    for (const o of p.owned) o.dispose();
  }

  clear() {
    while (this.list.length) this.#drop(0);
    for (const t of this.tufts) t.life = 0;
  }

  update(dt, sample) {
    const { world } = this;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const p = this.list[i];
      p.life -= dt;
      if (p.life <= 0) { this.#drop(i); continue; }
      p.light.fade.value = Math.max(0, 1 - p.life / FADE);
      if (!p.rest) this.#tumble(p, dt, world);
      p.wait -= dt;
      if (p.wait <= 0 && !p.rest) { p.wait = 0.2; sample(p.group.position, p.light); }
    }
    this.#stepTufts(dt);
  }

  #tumble(p, dt, world) {
    const o = p.group.position, wet = world.waterDepth(o) > 0;
    p.v.y -= (wet ? -0.6 : 13) * dt;                       // na água boia devagar
    if (wet) { p.v.multiplyScalar(Math.exp(-dt * 2.5)); p.w.multiplyScalar(Math.exp(-dt * 2)); }
    const speed = p.v.length(), step = speed * dt;
    if (step > 1e-5) {
      const hit = world.raycast(o, a.copy(p.v).divideScalar(speed), step + p.radius);
      if (hit && hit.dist < step + p.radius) {
        const n = b.set(hit.normal.x, hit.normal.y, hit.normal.z), into = p.v.dot(n);
        if (into < 0) { p.v.addScaledVector(n, -into * 1.38).multiplyScalar(0.78); p.w.multiplyScalar(0.6); }
        else o.addScaledVector(p.v, dt);
      } else o.addScaledVector(p.v, dt);
    }
    const floor = world.raycast(o, DOWN, p.radius + 0.03);
    if (floor) {
      if (floor.dist < p.radius) o.y += p.radius - floor.dist;
      const k = Math.exp(-dt * 5);
      p.v.x *= k; p.v.z *= k; p.w.multiplyScalar(k);
      if (p.axis) {                                        // o braço termina deitado
        a.copy(p.axis).applyQuaternion(p.group.quaternion); b.copy(a).setY(0);
        if (b.lengthSq() > 1e-4) p.group.quaternion.premultiply(q.setFromUnitVectors(a, b.normalize()).slerp(IDENTITY, Math.exp(-dt * 9)));
        if (Math.abs(a.y) < 0.02 && p.v.lengthSq() < 0.02 && p.w.lengthSq() < 0.05) p.rest = true;
      } else if (p.v.lengthSq() < 0.02 && p.w.lengthSq() < 0.05) p.rest = true;
    }
    const w = p.w.length();
    if (w > 1e-3) p.group.quaternion.premultiply(q.setFromAxisAngle(c.copy(p.w).divideScalar(w), w * dt));
  }

  #stepTufts(dt) {
    let alive = false;
    const d = this.dummy;
    for (let i = 0; i < TUFTS; i++) {
      const t = this.tufts[i];
      if (t.life <= 0 && t.done) continue;
      t.life -= dt; t.done = t.life <= 0;
      if (!t.done) {
        alive = true;
        if (t.p.y > t.floor) {                             // leve: freia no ar e desce balançando
          t.v.multiplyScalar(Math.exp(-dt * 3.4)); t.v.y -= 2.8 * dt;
          t.p.addScaledVector(t.v, dt);
          t.p.x += Math.sin(t.life * 5 + i) * 0.12 * dt;
          t.turn = t.life * t.spin;
        }
      }
      d.position.copy(t.p); d.rotation.set(t.turn, i, t.turn * 0.7);
      d.scale.setScalar(t.done ? 0 : t.s * Math.min(1, t.life * 1.6));
      d.updateMatrix(); this.mesh.setMatrixAt(i, d.matrix);
    }
    this.mesh.visible = alive;
    if (alive) this.mesh.instanceMatrix.needsUpdate = true;
  }
}
