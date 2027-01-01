// Cena, câmera e luzes. Lê o NetClient e desenha; não altera a simulação.
//
// Preparado para WebXR: a câmera fica dentro de `rig` (que segue os pés do jogador) e o laço usa
// setAnimationLoop. Falta ligar renderer.xr.enabled e um XRInput que preencha delta/ray por mão.
import * as THREE from 'three';
import { GAME } from '../../config/game.js';
import { MOVEMENT } from '../../config/movement.js';
import { LOST } from '../movement.js';
import { COLORS } from '../player.js';
import { createMap } from '../meshmap.js';
import { MAPS } from '../mapdata.js';
import { lookDir, v3, yawOf, sub, wrapAngle, clamp } from '../vec.js';
import { Assets } from './assets.js';
import { MapView } from './mapView.js';
import { MeshMapView, loadLook } from './meshMapView.js';
import { Actor, MakoView } from './actors.js';
import { Grip, LIFT } from './grip.js';
import { Pieces } from './pieces.js';
import { shared } from './materials.js';

const SHARDS = 72;
const REMAINS = 8;                        // s que o corpo sem cabeça fica no chão
const FALL = 1.5;                         // s de queda e escuro antes da câmera do monstro
/** Ar de cada mapa; o que `map.def.air` trouxer entra por cima. */
const AIR = { density: 0.032, torch: 46, ambient: 0.14, sky: 0x9fb4c0, ground: 0x3a3028, far: 120 };
const DOWN = v3(0, -1, 0);
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const eyeV = new THREE.Vector3(), push = new THREE.Vector3(), neckV = new THREE.Vector3();

export class View {
  constructor(canvas) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.35;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x0b0d10, 0.032);
    this.scene.background = new THREE.Color(0x0b0d10);
    this.camera = new THREE.PerspectiveCamera(80, 1, 0.04, 120);
    this.camera.rotation.order = 'YXZ';
    this.rig = new THREE.Group();
    this.rig.add(this.camera);
    this.scene.add(this.rig);

    this.ambient = new THREE.HemisphereLight(0x9fb4c0, 0x3a3028, 0.12);
    this.scene.add(this.ambient);
    this.torch = new THREE.SpotLight(0xffe9c8, 0, 34, 0.52, 0.65, 1.25);
    this.torch.position.set(0.22, -0.18, 0.05);
    this.torch.target.position.set(0, -0.05, -6);
    this.torch.castShadow = true;
    this.torch.shadow.mapSize.set(1024, 1024);
    this.torch.shadow.camera.near = 0.25;
    this.torch.shadow.bias = -0.0008; this.torch.shadow.normalBias = 0.03;
    this.camera.add(this.torch, this.torch.target);

    // Uma luz só para o brilho do monstro, sempre na cena: ligar e desligar luzes recompilaria os materiais.
    this.glow = new THREE.PointLight(0xff2a10, 0, 6, 1.6);
    this.scene.add(this.glow);

    this.actors = new Map();          // id -> { actor, key, wait, lost, alive, dead }
    this.mapView = null; this.map = null;
    this.t = 0; this.step = 0; this.fov = 80; this.bob = 0;
    this.underwater = false;
    this.grip = new Grip();
    this.held = 0; this.slump = 0; this.peek = 0; this.heldYaw = 0;    // 0..1: câmera de quem está na mão do monstro, e de quem caiu
    this.fall = null;                 // a cabeça do jogador rolando, antes de assistir pelo monstro
    this.blackout = 0;                // 0..1, o HUD escurece a tela
    this.quake = 0;                   // 0..1, tremor do rugido
    this.sample = (p, light) => { this.mapView.sample(v3(p.x, p.y + 0.15, p.z), light.value).addScalar(0.035); };
    this.#makeShards();
    addEventListener('resize', () => this.resize());
    this.resize();
  }

  async init() {
    this.assets = new Assets();
    await this.assets.load();
    this.mako = new MakoView(this.assets);
    this.scene.add(this.mako.object);
    this.pieces = new Pieces(this.scene, this.assets);
  }

  resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }

  setMap(map) {
    if (this.map === map) return;
    this.mapView?.dispose();
    this.map = map;
    const def = map.dry && map.def.day ? { ...map.def, ...map.def.day } : map.def;      // no Tag e no Congela, os mapas em malha ficam claros
    this.mapView = map.isMesh ? new MeshMapView(map, this.assets, def.light) : new MapView(map, this.assets);
    this.scene.add(this.mapView.group);
    this.air = { ...AIR, ...def.air };
    this.scene.fog.color.setHex(def.fog); this.scene.background.setHex(def.fog);
    this.ambient.groundColor.setHex(this.air.ground);
    this.camera.far = this.air.far; this.camera.updateProjectionMatrix();
    this.vista = map.def.vista ?? findVista(map);           // { pos (no chão), yaw }: de onde o menu olha
    this.sonarOff();
    for (const s of this.shards) s.life = 0;
    this.pieces.clear(); this.pieces.world = map.world;
    for (const a of this.actors.values()) a.dead = Infinity;
    this.fall = null; this.held = this.slump = 0;
    this.cold = true;
  }

  // ---------------------------------------------------------------- quadro

  render(client, dt) {
    this.t += dt;
    const n = Math.sin(this.t * 23) + Math.sin(this.t * 7.3) * 1.4 + Math.sin(this.t * 61);
    const flick = n > -1.1 ? 1 : 0.15;
    shared.uTime.value = this.t; shared.uFlick.value = flick;
    if (shared.uSonarR.value > 0) { shared.uSonarR.value += dt * 24; if (shared.uSonarR.value > 110) this.sonarOff(); }

    if (client?.map) this.setMap(client.map);
    else if (!this.map) {
      this.setMap(createMap('backrooms'));
      for (const m of MAPS) if (m.main) loadLook(m.id).catch(() => {});      // adianta os principais enquanto a pessoa está no menu
    }

    const live = client?.playing;
    if (live) this.#play(client, dt); else this.#idle(client, dt);
    this.mapView.update(this.t, dt, flick);
    this.#stepShards(dt);
    this.pieces.update(live ? dt : 0, this.sample);
    if (this.cold) {                                        // primeiro quadro do mapa: desenha uma vez o que aparece de surpresa
      this.pieces.warm(true); this.shardMesh.visible = true;
      this.renderer.render(this.scene, this.camera);
      this.pieces.warm(false); this.shardMesh.visible = false; this.cold = false;
    }
    this.renderer.render(this.scene, this.camera);
  }

  #play(client, dt) {
    const world = client.sampleWorld(), info = client.info, me = client.controlling;
    this.#dropMenuActors();
    this.#setGrip(client, world, dt);
    const seen = new Set(), tag = client.isTag, beast = info.monster, rescuer = client.isFreeze && me && !client.isHunter && !client.isIced;
    this.glow.intensity = 0; this.blackout = 0;
    let watched = null;
    for (const p of world.players) {
      const r = info.roster.find((x) => x.id === p.id);
      if (!r) continue;
      const mine = p.id === client.id && me, monster = beast === p.id;
      const a = this.#actor(p.id, { kind: monster ? 'monstro' : 'gorila', color: COLORS[r.seat % COLORS.length], name: r.name, seat: r.seat });
      seen.add(p.id);
      const hunter = mine ? client.isHunter : p.hunter;
      a.actor.setEmber(tag && hunter, dt, !a.alive);
      if (tag && hunter && !mine && a.alive && !a.hunter && client.phase === 'hunt') this.pieces.sparks(neckV.set(p.pos.x, p.pos.y + 0.8, p.pos.z), 44);
      a.hunter = hunter;
      const ice = mine ? client.isIced : p.ice;
      if (ice !== a.ice && a.alive && !mine) this.pieces.chips(neckV.set(p.pos.x, p.pos.y + 0.7, p.pos.z), ice ? 26 : 50);
      a.ice = ice; a.actor.setIce(ice, dt);
      this.#changes(client, a, p, mine ? client.move.lost : p.lost, dt);
      a.actor.group.visible = p.alive || a.dead < REMAINS;
      if (!a.actor.group.visible) continue;
      if (!p.alive) {                                       // boneco sem cabeça, largado no chão
        a.actor.setFirstPerson(false); a.actor.setGhost(0);
        a.actor.light.fade.value = Math.max(0, a.dead - REMAINS + 1);
        a.actor.update(p, dt, this.map.world, null, null, true);
        this.#light(a, p.pos, dt);
        continue;
      }
      a.actor.light.fade.value = 0;
      if (!me && p.id === client.watchId) { watched = { p, a }; continue; }
      a.actor.setFirstPerson(mine);
      if (mine) this.#firstPerson(client, a, dt);
      else a.actor.update(p, dt, this.map.world, null, this.#gripOf(p.id));
      if (!mine && (monster || (tag && hunter))) this.#glowAt(p, tag);
      this.#light(a, mine ? client.move.pos : p.pos, dt);
      a.actor.setGhost(mine ? 0 : rescuer && ice ? 0.3 + 0.1 * Math.sin(this.t * 3) : this.#pulse(client));      // quem está livre acha as estátuas através das paredes
    }
    if (watched) this.#watch(client, watched, dt);
    for (const [id, a] of this.actors) if (!seen.has(id)) { a.actor.dispose(); this.actors.delete(id); }
    this.mako.update(world.mako, dt);

    // O monstro enxerga no escuro, sem lanterna; todos os outros, pegadores inclusive, usam a lanterna.
    const dark = tag || (me ? !client.isMonster : this.fall !== null);
    this.torch.intensity = dark && !this.fall ? this.air.torch : 0;
    this.ambient.intensity = dark ? Math.max(this.air.ambient, this.fall ? 0.5 : 0) : 1.5;
    this.ambient.color.setHex(dark ? this.air.sky : 0xff8a72);
  }

  /** Há um brilho só na cena: fica com o monstro ou, no Tag e no Congela, com o pegador mais perto da câmera. */
  #glowAt(p, tag = false) {
    const eye = this.rig.position, d = Math.hypot(p.pos.x - eye.x, p.pos.y - eye.y, p.pos.z - eye.z);
    if (tag && this.glow.intensity > 0 && d > this.glowNear) return;
    this.glowNear = d; this.glow.color.setHex(tag ? 0xff6a1a : 0xff2a10);
    this.glow.position.set(p.pos.x - Math.sin(p.yaw) * 0.5, p.pos.y + 1.25, p.pos.z - Math.cos(p.yaw) * 0.5);
    this.glow.intensity = 1.6;
  }
  #pulse(client) { return client.sonarActive > 0 ? Math.min(1, client.sonarActive / 0.7) * (0.75 + 0.25 * Math.sin(this.t * 9)) : 0; }

  // ---------------------------------------------------------------- presa na mão e partes arrancadas

  #setGrip(client, world, dt) {
    const h = client.hold, m = h && world.players.find((p) => p.id === client.info.monster), y = h && world.players.find((p) => p.id === h.prey);
    const where = (p) => (p.id === client.id && client.controlling ? client.viewPosition() : p.pos);
    if (m?.alive && y?.alive) this.grip.set(h, client.aimedPart || h.part || 3, m.id, where(m), where(y), this.t, dt);
    else this.grip.set(null);
  }
  #gripOf(id) { return this.grip.active && (id === this.grip.prey || id === this.grip.monster) ? this.grip : null; }

  /** Compara com o quadro anterior: o que acabou de ser arrancado vira peça solta. */
  #changes(client, a, p, lost, dt) {
    const fresh = lost & ~a.lost, was = a.alive, { actor } = a;
    if (fresh && was) {
      const m = client.info.monster === client.id ? client.move.pos : client.sampleWorld().players.find((x) => x.id === client.info.monster)?.pos;
      push.set(0, 0, 0);
      if (m) push.set(m.x - p.pos.x, 0, m.z - p.pos.z).normalize();
      for (let i = 0; i < 2; i++) if (fresh & (1 << i)) {
        this.pieces.burst(actor.arms[i].shoulder, actor.look.color, 34, this.sample);
        // Sai para o lado do corpo, para não tapar a câmera do monstro.
        neckV.copy(actor.arms[i].wrist).sub(actor.arms[i].shoulder).setY(0).normalize().multiplyScalar(1.9).addScaledVector(push, 0.3);
        this.pieces.arm(actor, i, neckV.setY(2.4 + Math.random() * 0.5), this.sample);
      }
      if (fresh & LOST.head) {
        actor.head.getWorldPosition(neckV);
        this.pieces.burst(neckV, actor.look.color, 46, this.sample);
        const head = this.pieces.head(actor, eyeV.copy(push).multiplyScalar(-0.9).add(neckV.set((Math.random() - 0.5) * 1.2, 3.1, (Math.random() - 0.5) * 1.2)), this.sample);
        if (p.id === client.id) this.fall = { t: 0, head, yaw: this.camera.rotation.y, roll: 0 };
      }
    } else if (was && !p.alive && actor.group.visible && client.phase === 'hunt') {      // engolido pelo Mako
      this.pieces.burst(neckV.set(p.pos.x, p.pos.y + 0.6, p.pos.z), actor.look.color, 40, this.sample);
    }
    a.lost = lost; a.alive = p.alive;
    if (p.alive) a.dead = 0;
    else if (was && lost & LOST.head) a.dead = 0;
    else a.dead += lost & LOST.head ? dt : Infinity;
    actor.setLost(lost);
  }

  #firstPerson(client, a, dt) {
    const m = client.move, pos = client.viewPosition(), look = client.look, grip = this.#gripOf(client.id), prey = client.isHeld && grip;
    this.fall = null;
    this.step += m.stepOffset; m.stepOffset = 0;            // degraus viram rampa na câmera
    this.step *= Math.exp(-dt * 12);
    const speed = Math.hypot(m.vel.x, m.vel.z);
    this.bob += dt * speed * 1.7;
    const sway = m.onGround ? Math.min(1, speed / 5) : 0;
    const eye = v3(pos.x, pos.y + MOVEMENT.eyeHeight - this.step + Math.sin(this.bob * 2) * 0.022 * sway, pos.z);

    // Na mão do monstro a câmera sobe com o corpo e se vira para ele; o mouse ainda espia para os lados.
    this.held += ((prey ? 1 : 0) - this.held) * (1 - Math.exp(-dt * 9));
    if (prey) this.heldYaw = Math.atan2(grip.dir.x, grip.dir.z);
    const tugged = prey && grip.pull > 0 && grip.part < 3 ? (grip.part === 1 ? 1 : -1) : 0;
    this.peek += (tugged - this.peek) * (1 - Math.exp(-dt * 7));       // o puxão vira o rosto para o braço
    let { yaw, pitch } = look, roll = 0;
    if (this.held > 0.002) {
      const to = this.heldYaw + this.peek * 0.6 + clamp(wrapAngle(look.yaw - this.heldYaw), -0.55, 0.55) * (1 - Math.abs(this.peek) * 0.7);
      pitch = clamp(pitch - (0.1 + Math.abs(this.peek) * 0.12) * this.held, -1.5, 1.5);
      yaw += wrapAngle(to - yaw) * this.held;
      const shake = calm.matches ? 0 : grip ? grip.pull : 0;
      eye.y += LIFT * this.held + Math.sin(this.t * 43) * 0.014 * shake; eye.x += Math.sin(this.t * 37) * 0.012 * shake;
      roll = (Math.sin(this.t * 2.3) * 0.03 + this.peek * 0.1 * shake) * this.held;
    }
    this.quake = Math.max(0, this.quake - dt / 1.3);
    if (this.quake > 0 && !calm.matches) {
      const q = this.quake * this.quake, t = this.t;
      eye.x += Math.sin(t * 51) * 0.045 * q; eye.y += Math.sin(t * 67) * 0.055 * q; eye.z += Math.sin(t * 58 + 1) * 0.045 * q;
      pitch = clamp(pitch + Math.sin(t * 43) * 0.03 * q, -1.5, 1.5); roll += Math.sin(t * 37) * 0.045 * q;
    }
    const hands = m.hands.map((h) => (h.gripping ? h.anchor : h.extend));
    const state = { pos, vel: m.vel, yaw, pitch, onGround: m.onGround, swimming: m.swimming, hands };
    a.actor.update(state, dt, this.map.world, eye, grip);

    // Sem os dois braços: a câmera cai junto com o corpo e fica no chão, na altura da cabeça.
    const down = (m.lost & LOST.arms) === LOST.arms && !prey;
    this.slump = down ? Math.min(1, this.slump + dt * 2.4) : 0;
    if (down) {
      const k = this.slump * this.slump * (3 - 2 * this.slump), e = a.actor.fallenEye(eyeV);
      eye.x += (e.x - eye.x) * k; eye.y += (Math.max(e.y, pos.y + 0.3) - eye.y) * k; eye.z += (e.z - eye.z) * k;
      roll = 0.24 * k;
    }
    this.#aim(eye, yaw, pitch, dt, 80 + Math.min(12, Math.max(0, speed - 5.5) * 2) + (grip && !prey ? 6 : 0), roll);
  }

  /** Quem está fora da rodada vê pelos olhos do monstro; se perdeu a cabeça agora, antes ela rola. */
  #watch(client, { p, a }, dt) {
    const f = this.fall;
    if (f && (f.t += dt) < FALL && !f.head.gone) {
      a.actor.setFirstPerson(false);
      a.actor.update(p, dt, this.map.world, null, this.#gripOf(p.id));
      a.actor.setGhost(0);
      this.#light(a, p.pos, dt); this.#glowAt(p);
      const o = f.head.group.position, k = calm.matches ? 0 : 1;
      f.roll += (1.35 * k - f.roll) * (1 - Math.exp(-dt * 3.2));
      this.#aim(v3(o.x, Math.max(o.y, p.pos.y - 4), o.z), f.yaw, -0.12 + Math.sin(f.t * 7) * 0.25 * Math.exp(-f.t * 2) * k, dt, 80, f.roll);
      f.head.group.visible = false;                         // a câmera está dentro dela
      this.blackout = clamp((f.t - FALL * 0.55) / (FALL * 0.35), 0, 1);
      return;
    }
    if (f) { f.head.group.visible = true; this.reveal = 0.45; this.fall = null; }
    this.reveal = Math.max(0, (this.reveal ?? 0) - dt);
    this.blackout = this.reveal / 0.45;
    a.actor.setFirstPerson(true);
    const eye = v3(p.pos.x, p.pos.y + MOVEMENT.eyeHeight, p.pos.z);
    this.#aim(eye, p.yaw, p.pitch, dt, 86);
    a.actor.update(p, dt, this.map.world, eye, this.#gripOf(p.id));
    this.#light(a, p.pos, dt);
    a.actor.setGhost(0);
  }

  #aim(eye, yaw, pitch, dt, fov, roll = 0) {
    this.rig.position.set(eye.x, eye.y - MOVEMENT.eyeHeight, eye.z);
    this.camera.position.set(0, MOVEMENT.eyeHeight, 0);
    this.camera.rotation.set(pitch, yaw, roll);
    this.fov += (fov - this.fov) * Math.min(1, dt * 7);
    if (Math.abs(this.fov - this.camera.fov) > 0.05) { this.camera.fov = this.fov; this.camera.updateProjectionMatrix(); }
    this.underwater = this.map.world.waterDepth(eye) > 0;
    this.scene.fog.density = this.underwater ? 0.16 : this.air.density;
  }

  /** Menu, sala e votação: câmera parada em um corredor, com os gorilas à direita. */
  #idle(client, dt) {
    const { pos, yaw } = this.vista;
    this.glow.intensity = 0; this.blackout = 0; this.fall = null; this.held = this.slump = 0; this.pieces.clear();
    const sway = Math.sin(this.t * 0.25) * 0.05;
    this.#aim(v3(pos.x, pos.y + 1.25, pos.z), yaw + 0.16 + sway, -0.03, dt, 62);
    this.torch.intensity = this.air.torch * 0.74; this.ambient.intensity = Math.max(0.5, this.air.ambient); this.ambient.color.setHex(this.air.sky);
    this.mako.update(null, dt);
    for (const [id, a] of this.actors) if (typeof id === 'number') { a.actor.dispose(); this.actors.delete(id); }
    const crew = client?.info?.roster ?? [{ seat: 0, name: 'AZUL' }, { seat: 1, name: 'BALDE' }, { seat: 2, name: 'FESTA' }];
    const spots = [[0.35, 3.1], [1.35, 3.5], [-0.75, 3.9], [2.35, 4.3], [0.6, 5.2], [1.7, 5.6], [-0.6, 6], [2.6, 6.4]];
    const f = lookDir(yaw, 0), r = v3(Math.cos(yaw), 0, -Math.sin(yaw)), keep = new Set();
    crew.slice(0, spots.length).forEach((p, i) => {
      const [x, z] = spots[i], at = v3(pos.x + f.x * z + r.x * x, pos.y + 1.4, pos.z + f.z * z + r.z * x);
      const floor = this.map.world.raycast(at, DOWN, 3)?.dist;
      if (floor === undefined) return;                      // sem chão: fora do mapa ou beirada
      at.y -= floor;
      if (this.map.world.bodyOverlaps(v3(at.x, at.y + 0.05, at.z), 0.3, 1)) return;
      const id = `menu${i}`; keep.add(id);
      const a = this.#actor(id, { kind: 'gorila', color: COLORS[p.seat % COLORS.length], name: p.name, seat: p.seat });
      const face = yawOf(sub(pos, at)) + Math.sin(this.t * 0.4 + i * 2) * 0.15;
      a.actor.group.visible = true; a.actor.setFirstPerson(false); a.actor.setGhost(0);
      a.actor.update({ pos: at, vel: v3(), yaw: face, pitch: Math.sin(this.t * 0.6 + i) * 0.1, onGround: true, swimming: false, hands: [0, 0] }, dt, this.map.world);
      this.#light(a, at, dt);
    });
    for (const [id, a] of this.actors) if (!keep.has(id)) { a.actor.dispose(); this.actors.delete(id); }
  }

  #dropMenuActors() {
    for (const [id, a] of this.actors) if (typeof id === 'string') { a.actor.dispose(); this.actors.delete(id); }
  }

  #actor(id, look) {
    const key = `${look.kind}|${look.name}|${look.seat}`;
    let a = this.actors.get(id);
    if (a?.key !== key) {
      a?.actor.dispose();
      a = { actor: new Actor(this.assets, look), key, wait: 0, lost: 0, alive: false, dead: Infinity, hunter: false, ice: false };
      this.actors.set(id, a);
      this.scene.add(a.actor.group);
    }
    return a;
  }

  #light(a, pos, dt) {
    a.wait -= dt;
    if (a.wait > 0) return;
    a.wait = 0.15;
    this.mapView.sample(v3(pos.x, pos.y + 0.9, pos.z), a.actor.light.value).addScalar(0.035);
  }

  // ---------------------------------------------------------------- efeitos

  /** Alguém rugiu: a pose dele e o tremor de quem está perto. Sem `pos`, foi o próprio jogador. */
  roar(id, pos = null) {
    this.actors.get(id)?.actor.roar();
    const p = this.rig.position, k = pos ? 1 - Math.hypot(pos.x - p.x, pos.y - p.y, pos.z - p.z) / (GAME.roar.range * 1.3) : 0.45;
    this.quake = Math.max(this.quake, clamp(k * 1.5, 0, 1));
  }

  sonar(pos) { shared.uSonarPos.value.set(pos.x, pos.y + 1, pos.z); shared.uSonarR.value = 0.1; }
  sonarOff() { shared.uSonarR.value = -10; }

  #makeShards() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-0.09, -0.05, 0, 0.1, -0.02, 0, 0.01, 0.12, 0], 3));
    g.computeVertexNormals();
    this.shardMesh = new THREE.InstancedMesh(g, new THREE.MeshStandardMaterial({ color: 0xbfe0de, roughness: 0.1, metalness: 0.2, side: THREE.DoubleSide, emissive: 0x1d3331 }), SHARDS);
    this.shardMesh.frustumCulled = false; this.shardMesh.visible = false;
    this.scene.add(this.shardMesh);
    this.shards = Array.from({ length: SHARDS }, () => ({ life: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), e: new THREE.Euler(), s: 1 }));
  }

  breakGlass(windowId) {
    const w = this.map?.windows?.[windowId];
    if (!w) return;
    this.shardFloor = w.pos.y + 0.02;
    this.shards.forEach((s) => {
      const a = (Math.random() - 0.5) * 1.8;
      s.life = 3.5; s.s = 0.5 + Math.random() * 1.3;
      s.p.set(w.pos.x + (w.alongX ? a : 0), w.pos.y + Math.random() * 2.5, w.pos.z + (w.alongX ? 0 : a));
      const n = (Math.random() - 0.5) * 5;
      s.v.set((w.alongX ? 0 : n) + Math.random() - 0.5, Math.random() * 2.5, (w.alongX ? n : 0) + Math.random() - 0.5);
      s.e.set(Math.random() * 6, Math.random() * 6, 0);
    });
  }

  #stepShards(dt) {
    let alive = false;
    const o = (this._o ??= new THREE.Object3D());
    this.shards.forEach((s, i) => {
      s.life -= dt;
      if (s.life > 0) {
        alive = true;
        if (s.p.y > this.shardFloor) { s.v.y -= 14 * dt; s.p.addScaledVector(s.v, dt); s.e.x += dt * 8; s.e.y += dt * 5; } else s.e.x = Math.PI / 2;
      }
      o.position.copy(s.p); o.rotation.copy(s.e); o.scale.setScalar(s.life > 0 ? s.s * Math.min(1, s.life) : 0);
      o.updateMatrix(); this.shardMesh.setMatrixAt(i, o.matrix);
    });
    this.shardMesh.visible = alive;
    if (alive) this.shardMesh.instanceMatrix.needsUpdate = true;
  }
}

/** Ponto com a vista mais longa e espaço livre à frente. Nos mapas de malha, procura a partir de onde se nasce. */
function findVista(map) {
  let best = { pos: map.spawns.prey[0], yaw: 0 }, score = 0;
  const spots = map.isMesh ? [...map.spawns.prey, ...map.spawns.monster]
    : map.nav.list.filter((n) => n.level === 0 && n.kind === 'floor' && !n.door && !n.window).map((n) => n.pos);
  const turns = map.isMesh ? 16 : 4;
  for (const pos of spots) {
    for (let i = 0; i < turns; i++) {
      const yaw = (i * Math.PI * 2) / turns, d = lookDir(yaw, 0), o = v3(pos.x, pos.y + 1.25, pos.z);
      const far = map.world.raycast(o, d, 60)?.dist ?? (map.isMesh ? 60 : 0);        // ao ar livre pode não haver parede
      const right = map.world.raycast(v3(o.x + d.x * 3.5, o.y, o.z + d.z * 3.5), v3(Math.cos(yaw), 0, -Math.sin(yaw)), 8)?.dist ?? (map.isMesh ? 8 : 0);
      const s = Math.min(far, 26) + Math.min(right, 3.4) * 7;
      if (far > 8 && s > score) { score = s; best = { pos, yaw }; }
    }
  }
  return best;
}
