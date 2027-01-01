// Personagens na tela: gorilas, monstro e Mako. Só lê estado; nunca altera a simulação.
import * as THREE from 'three';
import { MOVEMENT } from '../../config/movement.js';
import { forwardH, rightH, lookDir, v3 } from '../vec.js';
import { armPath, LOST } from '../movement.js';
import { makeLight } from './materials.js';
import { Arm, squareTube } from './arm.js';
import { LIFT, NECK, SHOULDER } from './grip.js';
import { ARM_STUMP, furMaterial, makeStump } from './pieces.js';

const HATS = [null, 'Chapeu_Balde', 'Chapeu_Festa', null, null, 'Chapeu_Balde', null, 'Chapeu_Festa'];
const V = () => new THREE.Vector3();
const moved = V(), shoulder = V(), wrist = V(), fingers = V(), back = V(), up = V(), tmp = V();
const lying = new THREE.Quaternion(), looking = new THREE.Quaternion(), euler = new THREE.Euler(0, 0, 0, 'YXZ');
const tint = new THREE.Color(), white = new THREE.Color(1, 1, 1);
const TWO_ARMS = LOST.armL | LOST.armR;
const ease = (from, to, dt, rate) => from + (to - from) * (1 - Math.exp(-dt * rate));

let neckShape = null;

export class Actor {
  /** look: { kind: 'gorila'|'monstro', color, name, seat } */
  constructor(assets, look) {
    this.assets = assets; this.look = look; this.owned = [];
    this.light = makeLight();
    this.group = new THREE.Group();
    this.body = new THREE.Group();                    // some em primeira pessoa; os braços ficam
    this.group.add(this.body);

    const monster = look.kind === 'monstro';
    const flip = new THREE.Group();
    flip.rotation.y = Math.PI;                        // a frente do GLB é +Z; a do jogo, -Z
    this.body.add(flip);
    this.torso = assets.instance(monster ? 'Monstro_Corpo' : 'Gorila_Corpo', this.light, this.owned, { tint: look.color });
    this.head = this.makeHead(this.light, this.owned);
    flip.add(this.torso, this.head);
    if (!monster) this.torso.add(this.#nameTag(look.name));

    this.fur = furMaterial(assets, look, this.light);
    this.owned.push(this.fur);
    const arm = { kind: look.kind, armMaterial: this.fur, light: this.light, tint: look.color };
    this.arms = [new Arm(assets, -1, arm, this.owned), new Arm(assets, 1, arm, this.owned)];
    for (const a of this.arms) this.group.add(a.group);
    this.neck = new THREE.Mesh(neckShape ??= squareTube([[0.1, -0.06], [0.092, 0.5], [0.1, 1.05]]), this.fur);
    this.neck.position.set(0, NECK, 0.02); this.neck.visible = false; this.neck.castShadow = true;
    this.torso.add(this.neck);
    this.#makeGhosts(monster ? 0xff3a1c : 0x6fe0d2);

    this.phase = 0; this.time = 0; this.normals = [null, null]; this.last = V(); this.moving = false;
    this.lost = 0; this.stumps = [null, null, null];
    this.sway = 0; this.held = 0; this.limp = 0; this.limpYaw = null;   // 0..1: pendurado na mão, caído no chão
    this.firstPerson = false;
    this.iced = false; this.iceAt = null;
    this.howl = 0;                                    // 1..0: rugindo, peito aberto e cabeça para cima
  }

  roar() { this.howl = 1; }

  /** Modo Congela: gelo por cima do pelo, rápido para entrar e mais devagar para sair; a pose para no instante do toque. */
  setIce(on, dt) {
    const e = this.light.ice;
    e.value = on ? Math.min(1, e.value + dt * 6) : Math.max(0, e.value - dt * 0.9);
    this.iced = on;
  }

  /** Cabeça com chapéu; também usada quando ela é arrancada. */
  makeHead(light, owned) {
    const { kind, color, seat } = this.look, monster = kind === 'monstro';
    const head = this.assets.instance(monster ? 'Monstro_Cabeca' : 'Gorila_Cabeca', light, owned, { tint: color });
    const hat = !monster && HATS[seat % HATS.length];
    if (hat) head.add(this.assets.instance(hat, light, owned));
    return head;
  }

  /** Nome escrito no peito, em letra de poucos pixels. */
  #nameTag(name) {
    const c = document.createElement('canvas');
    c.width = 128; c.height = 20;
    const g = c.getContext('2d');
    g.font = '700 15px ui-monospace, "DejaVu Sans Mono", Consolas, monospace';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineWidth = 4; g.strokeStyle = '#111'; g.fillStyle = '#fff';
    g.strokeText(name, 64, 11, 122); g.fillText(name, 64, 11, 122);
    const t = new THREE.CanvasTexture(c);
    t.magFilter = THREE.NearestFilter; t.colorSpace = THREE.SRGBColorSpace;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.066), new THREE.MeshBasicMaterial({ map: t, transparent: true, color: 0xb0b0b0 }));
    m.position.set(0, 0.745, 0.224);                     // em cima da placa do peito
    m.userData.noGhost = true;
    this.tag = m;
    this.owned.push(t, m.geometry, m.material);
    return m;
  }

  /** Silhuetas do sonar: as mesmas malhas, desenhadas por cima de tudo. */
  #makeGhosts(color) {
    this.ghostMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthTest: false, depthWrite: false, fog: false });
    this.owned.push(this.ghostMat);
    const meshes = [];
    this.group.traverse((m) => { if (m.isMesh && !m.userData.noGhost) meshes.push(m); });
    this.ghosts = meshes.map((m) => {
      const g = new THREE.Mesh(m.geometry, this.ghostMat);
      g.renderOrder = 50; g.visible = false; g.frustumCulled = false;
      m.add(g);
      return g;
    });
  }

  setGhost(k) {
    this.ghostMat.opacity = k * 0.5;
    for (const g of this.ghosts) g.visible = k > 0.01;
  }

  /** Em primeira pessoa só os braços aparecem, e a lanterna colada neles não estoura a cor nem faz sombra. */
  setFirstPerson(on) {
    if (on === this.firstPerson) return;
    this.firstPerson = on;
    this.light.limit.value = on ? 0.62 : 2.4;
    for (const a of this.arms) { a.slim = on ? 0.86 : 1; a.group.traverse((m) => { if (m.isMesh) m.castShadow = !on; }); }
  }

  /** Partes que faltam (bits de LOST): somem e deixam a ponta à mostra. */
  setLost(bits) {
    if (bits === this.lost) return;
    this.lost = bits;
    [LOST.armL, LOST.armR, LOST.head].forEach((bit, i) => {
      const gone = (bits & bit) !== 0;
      if (gone && !this.stumps[i]) {
        const s = makeStump(this.assets, this.look, this.light, this.owned, this.fur);
        if (i === 2) { s.position.set(0, NECK - 0.015, 0.03); s.scale.set(1, 0.7, 1); } else {
          const k = i ? -1 : 1;                             // no espaço do modelo, a esquerda é +X
          s.position.set(k * (SHOULDER.side - 0.05), SHOULDER.up - 0.02, 0.01); s.scale.setScalar(ARM_STUMP);
          s.quaternion.setFromUnitVectors(up.set(0, 1, 0), tmp.set(k, -0.12, 0.04).normalize());
        }
        this.torso.add(s); this.stumps[i] = s;
      }
      if (this.stumps[i]) this.stumps[i].visible = gone;
    });
    this.arms.forEach((a, i) => { a.group.visible = !(bits & (1 << i)); a.ready &&= a.group.visible; });
    if (!bits) { this.limp = this.held = 0; this.limpYaw = null; }
  }

  /** Pegador do Tag e do Congela: o pelo vira brasa, em uma onda rápida; instant para quem já chega pegador. */
  setEmber(on, dt, instant = false) {
    const e = this.light.ember, to = on ? 1 : 0;
    if (e.value === to) return;
    e.value = instant ? to : on ? Math.min(1, e.value + dt * 1.15) : 0;
    this.tag?.material.color.setHex(0xb0b0b0).lerp(tint.setHex(this.look.color).lerp(white, 0.35), e.value);     // a cor da pessoa fica no nome
  }

  /** Lado para onde o corpo mole cai: de costas para onde houver mais espaço. */
  #fallYaw(s, world) {
    let best = s.yaw, score = -1;
    for (let i = 0; i < 8; i++) {
      const yaw = s.yaw + i * Math.PI / 4, f = forwardH(yaw), o = v3(s.pos.x, s.pos.y + 0.3, s.pos.z);
      const room = Math.min(world.raycast(o, f, 0.6)?.dist ?? 0.6, 0.6) + Math.min(world.raycast(o, v3(-f.x, 0, -f.z), 0.95)?.dist ?? 0.95, 0.95) - i * 0.001;
      if (room > score + 0.05) { score = room; best = yaw; }
    }
    return best;
  }

  /**
   * s: { pos, vel, yaw, pitch, onGround, swimming, hands }. hands[i] é quanto o braço está esticado (m)
   * ou o ponto agarrado. `eye` só vem em primeira pessoa: os braços partem da câmera. `grip` vem quando
   * este personagem segura ou está preso; `dead` é o corpo que ficou sem cabeça.
   */
  update(s, dt, world, eye = null, grip = null, dead = false) {
    if (this.iced && this.moving) {                        // estátua: o boneco inteiro anda junto se ela cair, sem mudar de pose
      const o = this.iceAt ??= { x: s.pos.x, y: s.pos.y, z: s.pos.z };
      this.group.position.set(s.pos.x - o.x, s.pos.y - o.y, s.pos.z - o.z);
      return;
    }
    if (this.iceAt) { this.iceAt = null; this.group.position.set(0, 0, 0); for (const a of this.arms) a.ready = false; }
    const monster = this.look.kind === 'monstro';
    const prey = grip !== null && !monster, holding = grip !== null && monster;
    this.time += dt;
    this.held = ease(this.held, prey ? 1 : 0, dt, 12);
    this.howl = Math.max(0, this.howl - dt / 1.2);
    const howl = Math.min(1, this.howl * 1.7, (1 - this.howl) * 9);
    const fallen = dead || ((this.lost & TWO_ARMS) === TWO_ARMS && !prey);
    if (fallen && this.limpYaw === null) this.limpYaw = this.#fallYaw(s, world);
    this.limp = fallen ? Math.min(1, this.limp + dt * 2.6) : 0;
    const fall = this.limp * this.limp * (3 - 2 * this.limp), held = this.held;

    const f = forwardH(s.yaw), r = rightH(s.yaw), aim = lookDir(s.yaw, s.pitch);
    const speed = Math.hypot(s.vel.x, s.vel.z), run = fallen || prey ? 0 : Math.min(1, speed / 5);
    if (run > 0.05) this.phase += dt * (3 + speed * 1.9);
    // Correndo com as mãos, o sobe e desce é da física; o corpo só gira para o lado da mão apoiada.
    const planted = (typeof s.hands[1] === 'object') - (typeof s.hands[0] === 'object'), pulled = typeof s.hands[0] === 'object' || typeof s.hands[1] === 'object';
    this.sway = ease(this.sway, planted * run, dt, 9);
    const hop = s.onGround && !eye && !pulled ? Math.abs(Math.sin(this.phase)) * 0.07 * run : 0;
    const pull = prey ? grip.pull : 0, tug = pull && grip.part < 3 ? (grip.part === 1 ? 1 : -1) * pull : 0;
    const swing = Math.sin(this.time * 2.3) * 0.05 * held;

    // Corpo: inclinado para a frente, apoiado nos punhos; pendurado, na vertical; caído, de costas no chão.
    let lean = s.swimming ? 0.7 : 0.16 + run * 0.32;
    lean += (-0.3 - lean) * howl;
    lean += (-0.07 - lean) * held;
    lean += (-1.32 - lean) * fall;
    const lift = hop + LIFT * held + fall * 0.16, yaw = fallen ? this.limpYaw : s.yaw, slide = fall * 0.42;
    this.body.position.set(s.pos.x - Math.sin(yaw) * slide, s.pos.y + lift, s.pos.z - Math.cos(yaw) * slide);
    this.body.rotation.set(0, yaw, 0);
    this.torso.rotation.set(lean, this.sway * 0.16, swing + this.sway * 0.09 + tug * 0.16 + fall * 0.14);

    // Cabeça: segue o olhar; no corpo caído, só até onde o pescoço deixa.
    this.head.position.set(0, NECK, 0).applyEuler(this.torso.rotation); this.head.position.z += 0.03 * (1 - fall);
    const pitch = Math.max(-0.8, Math.min(0.8, s.pitch)) * (1 - howl) + (0.5 + Math.sin(this.time * 55) * 0.05) * howl;
    if (fall > 0) {
      const d = s.yaw - yaw, turn = Math.max(-1.1, Math.min(1.1, Math.atan2(Math.sin(d), Math.cos(d))));
      lying.setFromEuler(this.torso.rotation);
      looking.setFromEuler(euler.set(-pitch - 0.5, turn, 0, 'YXZ'));
      this.head.quaternion.setFromEuler(euler.set(-pitch, 0, 0, 'YXZ')).slerp(lying.slerp(looking, 0.62), fall);
    } else this.head.rotation.set(-pitch, Math.sin(this.time * 31) * 0.05 * pull, swing * 1.6 + (pull && grip.part === 3 ? 0.2 * pull * (grip.hand ? 1 : -1) : 0));
    const stretched = prey && grip.part === 3 && pull > 0;
    this.neck.visible = stretched && !(this.lost & LOST.head);
    if (stretched) {
      const c = Math.cos(yaw), q = Math.sin(yaw), n = grip.neck;     // do mundo para o espaço do modelo
      this.head.position.x += -(n.x * c - n.z * q); this.head.position.y += n.y; this.head.position.z += -(n.x * q + n.z * c);
      this.neck.scale.set(1 - pull * 0.18, Math.max(0.05, n.y + 0.04), 1 - pull * 0.18);
    }
    // Primeira pessoa: caído sem os braços, dá para ver o próprio tronco.
    this.body.visible = !this.firstPerson || fallen;
    this.head.visible = !this.firstPerson && !(this.lost & LOST.head);
    if (this.tag) this.tag.visible = !this.firstPerson;

    const out = Math.sin(lean) * 0.8;
    const ax = eye ? eye.x : s.pos.x + f.x * out, ay = eye ? eye.y : s.pos.y + lift + 0.24 + Math.cos(lean) * SHOULDER.up, az = eye ? eye.z : s.pos.z + f.z * out;
    up.set(-f.x * Math.sin(s.pitch), Math.cos(s.pitch), -f.z * Math.sin(s.pitch));
    if (fallen) this.body.updateMatrixWorld(true);
    for (let i = 0; i < 2; i++) {
      const arm = this.arms[i];
      if (!arm.group.visible) continue;
      const k = arm.side, h = s.hands[i];
      const side = (d) => { wrist.x += r.x * d * k; wrist.z += r.z * d * k; };
      if (fallen) this.torso.localToWorld(shoulder.set(-k * SHOULDER.side, SHOULDER.up, 0));
      else {
        shoulder.set(ax + r.x * SHOULDER.side * k, ay - 0.24, az + r.z * SHOULDER.side * k);
        if (eye) shoulder.addScaledVector(f, -0.16);
      }
      arm.out.set(r.x * k * 0.8 - f.x * 0.5, 0, r.z * k * 0.8 - f.z * 0.5);        // cotovelo para fora e para trás
      fingers.set(aim.x, aim.y, aim.z); back.copy(up);
      let rate = 17;
      arm.taut = 0;

      if (fallen) {                                        // jogados no chão, ao lado do corpo
        wrist.set(shoulder.x + r.x * k * 0.5 + f.x * 0.45, s.pos.y + 0.07, shoulder.z + r.z * k * 0.5 + f.z * 0.45);
        fingers.set(f.x + r.x * k * 0.7, 0, f.z + r.z * k * 0.7).normalize(); back.set(0, 1, 0);
        rate = 9;
      } else if (holding) {
        const p = i === grip.hand ? grip.clamp : grip.other;
        wrist.copy(p.at); fingers.copy(p.fingers); back.copy(p.back);
        rate = 26;
      } else if (prey && grip.pull > 0 && grip.part === i + 1) {   // puxado pelo pulso
        wrist.copy(grip.wrist); arm.taut = 1;
        fingers.subVectors(wrist, shoulder).normalize(); back.set(0, 1, 0);
        rate = 40;
      } else if (prey) {                                   // pendurado, se debatendo
        const kick = Math.sin(this.time * 7 + i * 2.2);
        wrist.set(shoulder.x + f.x * (0.16 + kick * 0.1), shoulder.y - 0.6 + Math.max(0, kick) * 0.1, shoulder.z + f.z * (0.16 + kick * 0.1));
        side(0.2);
        fingers.set(f.x * 0.45, -0.8, f.z * 0.45).normalize(); back.set(r.x * k, 0.3, r.z * k).normalize();
      } else if (h && typeof h === 'object') {             // agarrada em h
        const n = this.#normalAt(i, h, shoulder, world);
        back.set(n.x, n.y, n.z);
        if (Math.abs(n.y) > 0.5) fingers.set(f.x, 0, f.z); else fingers.set(f.x * 0.4, 1, f.z * 0.4).normalize();
        wrist.set(h.x, h.y, h.z).addScaledVector(back, 0.055).addScaledVector(fingers, -0.1);
        rate = 34;
      } else if (h > 0.05) {                               // esticando: segue o mesmo caminho da física
        this.normals[i] = null;
        const path = armPath(world, s, i);
        fingers.set(path.dir.x, path.dir.y, path.dir.z);
        wrist.copy(shoulder).addScaledVector(fingers, Math.max(0.3, Math.min(h, path.distance) - 0.18));
        back.set(0, 1, 0);
        if (Math.abs(fingers.y) > 0.9) back.set(-f.x, 0, -f.z);
        rate = 34;
      } else if (howl > 0.15) {                            // rugindo: braços abertos
        this.normals[i] = null;
        wrist.copy(shoulder).addScaledVector(eye ? fingers : f, eye ? 0.5 : 0.2); side(eye ? 0.28 : 0.55); wrist.y += Math.sin(this.time * 55 + i) * 0.015;
        fingers.set(f.x * 0.5 + r.x * k * 0.5, 0.6, f.z * 0.5 + r.z * k * 0.5).normalize(); back.set(-f.x, 0, -f.z);
      } else {
        this.normals[i] = null;
        const step = this.phase + (i ? Math.PI : 0), g = Math.sin(step);
        if (eye) {
          wrist.set(ax, ay, az).addScaledVector(fingers, 0.56 + g * 0.1 * run).addScaledVector(back, -0.4 + Math.max(0, g) * 0.07 * run);
          side(0.36);
          fingers.lerp(back, 0.18).normalize();
        } else if (s.onGround) {                           // caminha com as mãos no chão
          const fw = 0.34 + run * 0.12 + g * 0.42 * run;
          wrist.set(s.pos.x + f.x * fw, s.pos.y + 0.075 + Math.max(0, Math.cos(step)) * 0.24 * run, s.pos.z + f.z * fw);
          side(0.43);
          fingers.set(f.x, 0, f.z); back.set(0, 1, 0);
        } else {                                           // no ar ou nadando: braços abertos
          const fw = 0.1 + (s.swimming ? Math.sin(step * 0.7) * 0.4 : 0);
          wrist.set(s.pos.x + f.x * fw, s.pos.y + 0.72 - s.vel.y * 0.045, s.pos.z + f.z * fw);
          side(0.62);
          fingers.set(f.x * 0.6 + r.x * k * 0.6, -0.4, f.z * 0.6 + r.z * k * 0.6).normalize(); back.set(0, 1, 0);
        }
      }
      // A mão solta viaja com o corpo; só o gesto é suavizado. Salto grande é renascimento: não suaviza.
      moved.set(ax, ay, az).sub(this.last);
      if (this.moving && moved.lengthSq() > 2.2) arm.ready = false;
      else if (arm.ready && this.moving && !fallen && grip === null && typeof h !== 'object') arm.wrist.add(moved);
      arm.pose(shoulder, wrist, fingers, back, 1 - Math.exp(-dt * rate));
    }
    this.last.set(ax, ay, az); this.moving = true;
  }

  /** Onde estão os olhos do corpo caído (a câmera de quem perdeu os dois braços). */
  fallenEye(out) {
    this.body.updateMatrixWorld(true);
    return this.head.localToWorld(out.set(0, 0.17, 0.12));
  }

  /** Normal da superfície agarrada (a rede só manda o ponto). */
  #normalAt(i, p, from, world) {
    const c = this.normals[i];
    if (c && Math.abs(c.p.x - p.x) + Math.abs(c.p.y - p.y) + Math.abs(c.p.z - p.z) < 0.05) return c.n;
    const d = v3(p.x - from.x, p.y - from.y, p.z - from.z), l = Math.hypot(d.x, d.y, d.z) || 1;
    d.x /= l; d.y /= l; d.z /= l;
    const n = world.raycast(from, d, MOVEMENT.armReach * 1.3, (b) => b.grab)?.normal ?? v3(0, 1, 0);
    this.normals[i] = { p: { x: p.x, y: p.y, z: p.z }, n };
    return n;
  }

  dispose() {
    this.group.removeFromParent();
    for (const o of this.owned) o.dispose();
  }
}

export class MakoView {
  constructor(assets) {
    this.owned = [];
    this.light = { value: new THREE.Color(0.1, 0.13, 0.13) };
    this.object = assets.instance('Mako', this.light, this.owned, { swim: true });
    this.object.scale.setScalar(1.12);
  }

  update(m, dt) {
    const o = this.object;
    o.visible = !!m;
    if (!m) return;
    o.position.set(m.pos.x, m.pos.y + 0.12, m.pos.z);
    const d = m.yaw + Math.PI - o.rotation.y;
    o.rotation.y += Math.atan2(Math.sin(d), Math.cos(d)) * Math.min(1, dt * 6);
  }

  dispose() {
    this.object.removeFromParent();
    for (const x of this.owned) x.dispose();
  }
}
