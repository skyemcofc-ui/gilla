// Desenha um GameMap: malhas estáticas com luz pré-calculada e as peças que mudam (portas, vidros…).
import * as THREE from 'three';
import { CELL } from '../mapdata.js';
import { LEVEL } from '../map.js';
import { makeRng, v3 } from '../vec.js';
import { surface, lit } from './materials.js';

const L = LEVEL;

export class MapView {
  constructor(map, assets) {
    this.map = map; this.assets = assets;
    this.group = new THREE.Group();
    this.owned = [];                      // geometrias e materiais desta partida, para liberar depois
    this.lamps = placeLamps(map);
    this.#statics();
    this.#props();
    this.#water();
  }

  dispose() {
    this.group.removeFromParent();
    for (const o of this.owned) o.dispose();
  }
  #own(x) { this.owned.push(x); return x; }

  // ---------------------------------------------------------------- luz das lâmpadas

  /** Luz em um ponto, somando lâmpadas não bloqueadas. n = normal ou null (objeto solto). */
  lightAt(p, n, out, flick) {
    out.setRGB(0, 0, 0); flick.setRGB(0, 0, 0);
    for (const l of this.lamps) {
      if (!l.on) continue;
      const dx = l.pos.x - p.x, dy = l.pos.y - p.y, dz = l.pos.z - p.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > l.range * l.range) continue;
      const d = Math.sqrt(d2) || 0.01;
      const dir = { x: dx / d, y: dy / d, z: dz / d };
      const cos = n ? dir.x * n.x + dir.y * n.y + dir.z * n.z : 0.75;
      if (cos <= 0.01) continue;
      const fade = 1 - d2 / (l.range * l.range);
      const k = (l.power * cos * fade * fade) / (0.6 + d2 * 0.22);
      if (k < 0.004) continue;
      if (this.map.world.raycast(p, dir, d - 0.15, solidForLight)) continue;
      const t = l.flicker ? flick : out;
      t.r += l.color.r * k; t.g += l.color.g * k; t.b += l.color.b * k;
    }
  }

  sample(p, out) {
    this._a ??= new THREE.Color(); this._b ??= new THREE.Color();
    this.lightAt(p, null, this._a, this._b);
    return out.copy(this._a).add(this._b);
  }

  // ---------------------------------------------------------------- superfícies

  #statics() {
    const { map } = this, tx = this.assets.textures;
    const mats = {
      wall: surface({ map: tx.wall.map, normalMap: tx.wall.normalMap }),
      floor: surface({ map: tx.floor.map, normalMap: tx.floor.normalMap, roughness: 0.75 }),
      ceiling: surface({ map: tx.ceiling.map }),
      rock: surface({ map: tx.rock.map, normalMap: tx.rock.normalMap, roughness: 0.7 }),
      hazard: surface({ map: tx.hazard.map, roughness: 0.8 }),
      metal: surface({ map: tx.metal.map, roughness: 0.55, metalness: 0.35 }),
    };
    const cache = new Map(), a = new THREE.Color(), b = new THREE.Color();
    const bake = (x, y, z, n) => {
      const k = `${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)},${n.x},${n.y},${n.z}`;
      let v = cache.get(k);
      if (!v) {
        this.lightAt(v3(x + n.x * 0.04, y + n.y * 0.04, z + n.z * 0.04), n, a, b);
        const amb = y < -0.45 ? [0.02, 0.034, 0.032] : [0.03, 0.03, 0.031];
        v = [a.r + amb[0], a.g + amb[1], a.b + amb[2], b.r, b.g, b.b];
        cache.set(k, v);
      }
      return v;
    };
    const sets = Object.fromEntries(Object.keys(mats).map((k) => [k, { p: [], n: [], u: [], b: [], f: [], i: [] }]));

    /** Retângulo com canto em o, lados U e V, dividido em quadros de ~1 m para a luz ter degradê. */
    const quad = (mat, o, U, V, n, uv) => {
      const s = sets[mat], lu = Math.hypot(...U), lv = Math.hypot(...V);
      const nu = Math.max(1, Math.round(lu)), nv = Math.max(1, Math.round(lv)), base = s.p.length / 3;
      for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
        const x = o[0] + (U[0] * i) / nu + (V[0] * j) / nv, y = o[1] + (U[1] * i) / nu + (V[1] * j) / nv, z = o[2] + (U[2] * i) / nu + (V[2] * j) / nv;
        // Puxa a amostra um pouco para dentro: cantos encostados em parede ficariam pretos.
        const ti = i === 0 ? 0.12 / lu : i === nu ? -0.12 / lu : 0, tj = j === 0 ? 0.12 / lv : j === nv ? -0.12 / lv : 0;
        const l = bake(x + U[0] * ti + V[0] * tj, y + U[1] * ti + V[1] * tj, z + U[2] * ti + V[2] * tj, n);
        const edge = Math.abs(n.y) < 0.5 && (j === 0 || j === nv) ? 0.68 : 1;     // sombra de contato
        s.p.push(x, y, z); s.n.push(n.x, n.y, n.z); s.u.push(...uv(x, y, z));
        s.b.push(l[0] * edge, l[1] * edge, l[2] * edge); s.f.push(l[3] * edge, l[4] * edge, l[5] * edge);
      }
      // Sentido dos triângulos conforme a normal pedida.
      const c = [U[1] * V[2] - U[2] * V[1], U[2] * V[0] - U[0] * V[2], U[0] * V[1] - U[1] * V[0]];
      const flip = c[0] * n.x + c[1] * n.y + c[2] * n.z < 0;
      for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
        const q = base + j * (nu + 1) + i, r = q + nu + 1;
        s.i.push(...(flip ? [q, r, q + 1, q + 1, r, r + 1] : [q, q + 1, r, q + 1, r + 1, r]));
      }
    };
    const flat = (mat, c, r, y, up) => quad(mat, [c * CELL, y, r * CELL], [CELL, 0, 0], [0, 0, CELL], v3(0, up ? 1 : -1, 0), (x, _, z) => [x / 2, z / 2]);
    const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    /** Face vertical na borda da célula, virada para dentro dela. */
    const side = (mat, c, r, [dx, dz], y0, y1, v0 = 0) => {
      const n = v3(-dx, 0, -dz);
      const o = [(c + (dx > 0 ? 1 : 0)) * CELL, y0, (r + (dz > 0 ? 1 : 0)) * CELL];
      const U = dx ? [0, 0, CELL] : [CELL, 0, 0];
      quad(mat, o, U, [0, y1 - y0, 0], n, (x, y, z) => [(dx ? z : x) / 2, (y - v0) / 2.1]);
    };
    const block = (mat, x0, y0, z0, x1, y1, z1, skipBottom = true) => {
      const uvs = (x, y, z) => [(x + z) / 2, (y - z * 0.5) / 2];
      const [w, h, d] = [x1 - x0, y1 - y0, z1 - z0];
      quad(mat, [x0, y1, z0], [w, 0, 0], [0, 0, d], v3(0, 1, 0), (x, _, z) => [x / 2, z / 2]);
      if (!skipBottom) quad(mat, [x0, y0, z0], [w, 0, 0], [0, 0, d], v3(0, -1, 0), (x, _, z) => [x / 2, z / 2]);
      quad(mat, [x0, y0, z1], [w, 0, 0], [0, h, 0], v3(0, 0, 1), uvs); quad(mat, [x0, y0, z0], [w, 0, 0], [0, h, 0], v3(0, 0, -1), uvs);
      quad(mat, [x1, y0, z0], [0, 0, d], [0, h, 0], v3(1, 0, 0), uvs); quad(mat, [x0, y0, z0], [0, 0, d], [0, h, 0], v3(-1, 0, 0), uvs);
    };

    const hole = (ch) => /[1-5O]/.test(ch), gate = (ch) => /[DLW]/.test(ch);
    for (let r = 0; r < map.H; r++) for (let c = 0; c < map.W; c++) {
      const u = map.up(c, r), l = map.low(c, r);
      if (u !== '#') {
        if (!hole(u)) flat(u === 'R' ? 'hazard' : 'floor', c, r, 0, true);
        const top = gate(u) ? L.opening : L.ceiling;
        flat('ceiling', c, r, top, false);
        for (const s of SIDES) {
          const nb = map.up(c + s[0], r + s[1]);
          if (nb === '#') side('wall', c, r, s, 0, top);
          else if (gate(nb) && !gate(u)) side('wall', c, r, s, L.opening, L.ceiling);
          if (hole(u) && !hole(nb)) side('metal', c, r, s, -L.slab, 0);
          if (u === 'm' && nb !== 'm') block('metal', ...slabEdge(c, r, s));
        }
        if (u === 'm') { flat('metal', c, r, L.mezzTop, true); flat('metal', c, r, L.mezzBottom, false); }
      }
      if (l !== '#') {
        const wet = l === '~' || l === '=', floor = wet ? L.waterFloor : L.lower;
        if (!/[1-5]/.test(l)) flat(wet ? 'rock' : 'floor', c, r, floor, true);
        if (!hole(u)) flat('rock', c, r, -L.slab, false);
        for (const s of SIDES) {
          const nb = map.low(c + s[0], r + s[1]);
          if (nb === '#') side('rock', c, r, s, floor, -L.slab, floor);
          else if (wet && nb !== '~' && nb !== '=') side('rock', c, r, s, L.waterFloor, L.lower, L.waterFloor);
        }
      }
    }
    for (const s of map.stairs) block('floor', s.min.x, s.min.y, s.min.z, s.max.x, s.max.y, s.max.z);

    for (const [k, s] of Object.entries(sets)) {
      if (!s.i.length) continue;
      const g = this.#own(new THREE.BufferGeometry());
      g.setAttribute('position', new THREE.Float32BufferAttribute(s.p, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(s.n, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(s.u, 2));
      g.setAttribute('baked', new THREE.Float32BufferAttribute(s.b, 3));
      g.setAttribute('bakedFlick', new THREE.Float32BufferAttribute(s.f, 3));
      g.setIndex(s.i);
      const m = new THREE.Mesh(g, this.#own(mats[k]));
      m.receiveShadow = true; m.castShadow = k !== 'ceiling';
      this.group.add(m);
    }
  }

  // ---------------------------------------------------------------- peças soltas

  /** Clona um modelo do Blender já com a luz do lugar. */
  #place(name, pos, light = null) {
    const l = light ?? { value: this.sample(v3(pos.x, pos.y + 0.8, pos.z), new THREE.Color()) };
    const o = this.assets.instance(name, l, this.owned);
    o.position.set(pos.x, pos.y, pos.z);
    this.group.add(o);
    return o;
  }

  #props() {
    const { map, assets } = this, tx = assets.textures;
    for (const l of this.lamps) {
      const o = this.#place('Luminaria', { x: l.pos.x, y: l.pos.y + 0.12, z: l.pos.z }, { value: new THREE.Color(0.1, 0.1, 0.1) });
      o.rotation.y = l.turn ? Math.PI / 2 : 0;
      o.traverse((m) => { if (m.material?.name === 'GL_LuzLampada') { m.material.emissive.copy(l.color); m.material.emissiveIntensity = l.on ? 5 : 0; m.castShadow = false; l.bulb = m.material; } });
    }
    for (const c of map.crates) this.#place('Caixa', c.pos).rotation.y = (Math.round(c.pos.x * 7) % 4) * Math.PI / 2;
    this.#place('Recicladora', map.recycler.pos);

    const doorGeo = this.#own(new THREE.BoxGeometry(CELL, L.opening, 0.28));
    this.doors = map.doors.map((d) => {
      const light = { value: this.sample(v3(d.pos.x + (d.alongX ? 0 : 1.3), 1.4, d.pos.z + (d.alongX ? 1.3 : 0)), new THREE.Color()) };
      const face = this.#own(lit({ map: d.needsCard ? tx.lockedDoor : tx.door, roughness: 0.6, metalness: 0.2 }, light));
      const m = new THREE.Mesh(doorGeo, face);
      m.rotation.y = d.alongX ? 0 : Math.PI / 2;
      m.position.set(d.pos.x, L.opening / 2, d.pos.z);
      m.castShadow = m.receiveShadow = true;
      const led = new THREE.Mesh(this.#own(new THREE.BoxGeometry(0.22, 0.09, 0.34)), this.#own(new THREE.MeshBasicMaterial()));
      led.position.set(0.72, 0.1, 0);
      m.add(led); this.group.add(m);
      return { d, m, led: led.material };
    });

    const pane = this.#own(new THREE.PlaneGeometry(CELL, L.opening));
    const bar = this.#own(new THREE.BoxGeometry(1, 1, 1));
    const glass = this.#own(new THREE.MeshStandardMaterial({ map: tx.glass, transparent: true, roughness: 0.12, metalness: 0.1, side: THREE.DoubleSide, depthWrite: false }));
    this.windows = map.windows.map((w) => {
      const g = new THREE.Group();
      g.position.set(w.pos.x, 0, w.pos.z); g.rotation.y = w.alongX ? 0 : Math.PI / 2;
      const frame = this.#own(lit({ map: tx.metal.map }, { value: this.sample(v3(w.pos.x + (w.alongX ? 0 : 1.2), 1.4, w.pos.z + (w.alongX ? 1.2 : 0)), new THREE.Color()) }));
      for (const [x, y, sx, sy] of [[0, 0.04, 2, 0.08], [0, 2.56, 2, 0.08], [-0.96, 1.3, 0.08, 2.6], [0.96, 1.3, 0.08, 2.6]]) {
        const b = new THREE.Mesh(bar, frame); b.position.set(x, y, 0); b.scale.set(sx, sy, 0.16); g.add(b);
      }
      const p = new THREE.Mesh(pane, glass); p.position.y = L.opening / 2; g.add(p);
      this.group.add(g);
      return { w, p };
    });

    this.platforms = map.platforms.map((pf) => ({ pf, o: this.#place('Plataforma', { x: pf.pos.x, y: L.lower, z: pf.pos.z }) }));

    if (map.hatch) {
      const m = new THREE.Mesh(this.#own(new THREE.BoxGeometry(CELL, 0.12, CELL)), this.#own(lit({ map: tx.hazard.map }, { value: this.sample(v3(map.hatch.pos.x, 1, map.hatch.pos.z), new THREE.Color()) })));
      m.position.set(map.hatch.pos.x, -0.06, map.hatch.pos.z); m.castShadow = m.receiveShadow = true;
      this.group.add(m); this.hatch = m;
    }

    const NAMES = { gold: 'Ouro', diamond: 'Diamante', card: 'Cartao' };
    const HALO = { gold: 0xffa52e, diamond: 0x59d0ff, card: 0xff4a2b };
    this.items = map.items.map((it, i) => {
      const light = { value: this.sample(v3(it.pos.x, it.pos.y + 0.4, it.pos.z), new THREE.Color()).addScalar(0.12) };
      const o = this.#place(NAMES[it.kind], it.pos, light);
      o.scale.setScalar(it.kind === 'card' ? 1.7 : 1.45);
      const halo = new THREE.Sprite(this.#own(new THREE.SpriteMaterial({ map: tx.glow, color: HALO[it.kind], transparent: true, opacity: 0.32, blending: THREE.AdditiveBlending, depthWrite: false })));
      halo.scale.setScalar(0.75); halo.position.y = 0.08; o.add(halo);
      return { it, o, phase: i * 1.7 };
    });

    // Canos no alto dos corredores compridos (só enfeite, fora do alcance do raio da mão).
    const pipe = this.#own(new THREE.CylinderGeometry(0.07, 0.07, 1, 8).rotateZ(Math.PI / 2));
    const pipeMat = this.#own(lit({ map: tx.metal.map, metalness: 0.4, roughness: 0.5 }, { value: new THREE.Color(0.16, 0.15, 0.14) }));
    for (let r = 1; r < map.H; r++) for (let c = 0, run = 0; c <= map.W; c++) {
      if (/[.hgdPM]/.test(map.up(c, r)) && map.up(c, r - 1) === '#') { run++; continue; }
      if (run >= 5) for (const k of [0, 1]) {
        const p = new THREE.Mesh(pipe, pipeMat);
        p.scale.x = run * CELL; p.position.set((c - run / 2) * CELL, 3.98 - k * 0.2, r * CELL + 0.12 + k * 0.03);
        this.group.add(p);
      }
      run = 0;
    }
  }

  #water() {
    const tx = this.assets.textures;
    this.waterMat = this.#own(new THREE.MeshStandardMaterial({
      color: 0x0e3a38, emissive: 0x06201f, emissiveIntensity: 0.9, transparent: true, opacity: 0.8, roughness: 0.16, metalness: 0.2,
      normalMap: tx.ripples.normalMap.clone(), side: THREE.DoubleSide,
    }));
    this.#own(this.waterMat.normalMap);
    this.waterMat.normalMap.repeat.set(0.3, 0.3);
    for (const w of this.map.water) {
      const sx = w.max.x - w.min.x, sz = w.max.z - w.min.z;
      const g = this.#own(new THREE.PlaneGeometry(sx, sz).rotateX(-Math.PI / 2));
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * sx, uv.getY(i) * sz);
      const m = new THREE.Mesh(g, this.waterMat);
      m.position.set((w.min.x + w.max.x) / 2, L.waterTop, (w.min.z + w.max.z) / 2);
      this.group.add(m);
    }
  }

  update(t, dt, flick) {
    for (const { d, m, led } of this.doors) {
      m.position.y = (d.box.min.y + d.box.max.y) / 2;
      led.color.setHex(d.locked ? 0xff2a12 : d.open ? 0x35ff7a : 0xffb020);
    }
    for (const { w, p } of this.windows) p.visible = !w.broken;
    for (const { pf, o } of this.platforms) o.position.y = pf.box.max.y;
    for (const { it, o, phase } of this.items) {
      o.visible = it.state === 'world';
      o.position.set(it.pos.x, it.pos.y + 0.3 + Math.sin(t * 2 + phase) * 0.05, it.pos.z);
      o.rotation.y = t * 0.9 + phase;
    }
    if (this.hatch) this.hatch.position.y += ((this.map.hatch.open ? 3.9 : -0.06) - this.hatch.position.y) * Math.min(1, dt * 9);
    for (const l of this.lamps) if (l.flicker && l.bulb) l.bulb.emissiveIntensity = 5 * flick;
    this.waterMat.normalMap.offset.set(t * 0.012, t * 0.019);
  }
}

const solidForLight = (b) => !b.transparent && b.tag !== 'door' && b.tag !== 'hatch' && b.tag !== 'platform';

function slabEdge(c, r, [dx, dz]) {              // bordas do mezanino: vigas finas
  const x0 = c * CELL, z0 = r * CELL, t = 0.06;
  const a = dx > 0 ? x0 + CELL - t : x0, b = dx < 0 ? x0 + t : x0 + CELL;
  const e = dz > 0 ? z0 + CELL - t : z0, f = dz < 0 ? z0 + t : z0 + CELL;
  return [a, L.mezzBottom, e, b, L.mezzTop, f, false];
}

/** Lâmpadas em uma malha espaçada: sempre as mesmas para o mesmo mapa. Algumas queimadas, outras piscando. */
function placeLamps(map) {
  const rng = makeRng([...map.id].reduce((a, c) => a * 31 + c.charCodeAt(0), 7)), out = [];
  const color = new THREE.Color(map.def.lamp), low = new THREE.Color(0x7fd8c4);
  const add = (c, r, y, lower) => {
    const p = map.center(c, r, y - 0.12);
    if (out.some((l) => Math.abs(l.pos.y - p.y) < 1 && Math.hypot(l.pos.x - p.x, l.pos.z - p.z) < 5.5)) return;
    const roll = rng();
    out.push({ pos: p, color: lower ? low : color, on: roll > 0.2, flicker: roll > 0.86, power: lower ? 1.5 : 1.9, range: lower ? 10 : 11, turn: rng() < 0.5 });
  };
  for (let r = 1; r < map.H; r += 2) for (let c = 2; c < map.W; c += 3) {
    if (/[.gdPKR]/.test(map.up(c, r))) add(c, r, L.ceiling, false);
    if (/[.gd~=]/.test(map.low(c, r))) add(c, r, -L.slab, true);
  }
  const rp = map.center(...map.recyclerCells[0], L.ceiling - 0.12);
  out.push({ pos: v3(rp.x + 1, rp.y, rp.z + 1), color: new THREE.Color(map.def.accent), on: true, flicker: false, power: 2.4, range: 11, turn: false });
  return out;
}
