// Braço com mão, usado por todos os personagens (primeira e terceira pessoa) e pelos braços arrancados.
// É um tubo só, de seção quase quadrada, recalculado a cada quadro do ombro ao pulso: dobra no cotovelo
// e estica sem abrir emenda.
import * as THREE from 'three';

const SIDES = 12, ROW = SIDES + 1;
const NATURAL = 0.95;                     // comprimento em que o braço tem a grossura do modelo (m)

/** Barra de uma camada de pelo em k: por fora raio r, recortada em dentes; por baixo o braço continua com raio q. */
const hem = (k, r, q, cut) => [{ k, r, cut }, { k, r, cut, face: 1 }, { k, r: q, face: 1 }, { k, r: q }];
const smooth = (rows) => rows.map(([k, r]) => ({ k, r }));
const sampled = (rows, n) => Array.from({ length: n }, (_, j) => {
  const k = j / (n - 1), b = Math.max(1, rows.findIndex((row) => k <= row[0])), [a, r] = rows[b - 1], [c, q] = rows[b];
  return { k, r: r + (q - r) * (k - a) / (c - a) };
});

/** Anéis do ombro (k = 0) ao pulso (k = 1): raio, recorte da barra (m) e se o anel é a face de baixo de uma camada. */
const RINGS = {
  gorila: [
    ...smooth([[0, 0.112], [0.05, 0.138], [0.13, 0.15]]), ...hem(0.25, 0.148, 0.108, 0.04),
    ...smooth([[0.33, 0.109], [0.4, 0.101], [0.45, 0.094], [0.49, 0.091], [0.53, 0.097], [0.57, 0.11], [0.63, 0.13]]), ...hem(0.74, 0.143, 0.112, 0.036),
    ...smooth([[0.8, 0.119]]), ...hem(0.9, 0.117, 0.083, 0.03), ...smooth([[1, 0.08]]),
  ],
  monstro: sampled([[0, 0.085], [0.12, 0.078], [0.42, 0.05], [0.52, 0.056], [0.68, 0.066], [0.9, 0.044], [1, 0.042]], 15),
};
for (const rows of Object.values(RINGS)) {      // as pontas fecham o tubo
  rows.unshift({ k: 0, r: 0, end: -0.05 });
  rows.push({ k: 1, r: 0, end: 0.035 });
}

/** Seção quase quadrada: posição e normal de cada canto em um círculo de raio 1. */
const SECTION = Array.from({ length: ROW }, (_, i) => {
  const a = (i / SIDES) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), e = 0.5;
  const p = (v, k) => Math.sign(v) * Math.abs(v) ** k, l = Math.hypot(p(c, 1.5), p(s, 1.5));
  return [p(c, e), p(s, e), p(c, 1.5) / l, p(s, 1.5) / l];
});

function tube(rings) {
  const uv = [], idx = [];
  for (const { k, face } of rings) for (let i = 0; i < ROW; i++) uv.push(i / SIDES, k * 1.5 + (face ? 0.02 : 0));
  for (let j = 0; j < rings.length - 1; j++) for (let i = 0; i < SIDES; i++) {
    const a = j * ROW + i, b = a + ROW;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const g = new THREE.BufferGeometry();
  for (const k of ['position', 'normal']) {
    g.setAttribute(k, new THREE.BufferAttribute(new Float32Array(rings.length * ROW * 3), 3).setUsage(THREE.DynamicDrawUsage));
  }
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/** Tubo curto e reto ao longo de +Y: rows = [raio, altura]; jag recorta a última borda, como pano rasgado. */
export function squareTube(rows, jag = 0) {
  const pos = [], nor = [], uv = [], idx = [];
  rows.forEach(([r, h], j) => SECTION.forEach(([u, v, nu, nv], i) => {
    const cut = jag && j === rows.length - 1 ? ((i % SIDES) * 7 % 5) / 4 * jag : 0;
    pos.push(u * r, h - cut, v * r); nor.push(nu, 0, nv); uv.push(i / SIDES, h * 1.6);
  }));
  for (let j = 0; j < rows.length - 1; j++) for (let i = 0; i < SIDES; i++) {
    const a = j * ROW + i, b = a + ROW;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

const V = () => new THREE.Vector3();
const x = V(), y = V(), z = V(), p1 = V(), p2 = V(), side = V(), t = V(), n = V(), b = V(), basis = new THREE.Matrix4();

export class Arm {
  /** look: { kind, armMaterial, light, tint } */
  constructor(assets, which, look, owned) {
    this.side = which;                    // -1 esquerda, 1 direita
    this.rings = RINGS[look.kind];
    this.slim = 1;                        // primeira pessoa: braço mais fino, para não tapar a tela
    this.group = new THREE.Group();
    this.geometry = tube(this.rings);
    owned.push(this.geometry);
    this.skin = new THREE.Mesh(this.geometry, look.armMaterial);
    this.skin.castShadow = this.skin.receiveShadow = true;
    this.skin.frustumCulled = false;      // a malha muda de lugar todo quadro
    this.hand = assets.instance(look.kind === 'monstro' ? 'Monstro_Mao' : 'Gorila_Mao', look.light, owned, { tint: look.tint });
    this.hand.matrixAutoUpdate = false;
    this.group.add(this.skin, this.hand);
    this.shoulder = V(); this.wrist = V();
    this.fingers = new THREE.Vector3(0, 0, 1);
    this.back = new THREE.Vector3(0, 1, 0);
    this.out = V();                       // para que lado o cotovelo abre
    this.taut = 0;                        // 1 = puxado: reto mesmo com folga
    this.twist = 0;
    this.ready = false;
  }

  /** target: pulso; fingers: para onde apontam os dedos; back: direção das costas da mão. */
  pose(shoulder, target, fingers, back, rate) {
    if (!this.ready) { this.wrist.copy(target); this.fingers.copy(fingers); this.back.copy(back); this.ready = true; }
    this.shoulder.copy(shoulder);
    this.wrist.lerp(target, rate);
    this.fingers.lerp(fingers, rate).normalize();
    this.back.lerp(back, rate).normalize();

    z.copy(this.fingers);
    y.copy(this.back).addScaledVector(z, -z.dot(this.back)).normalize();
    x.crossVectors(y, z).multiplyScalar(this.side);
    basis.makeBasis(x, y, z).setPosition(this.wrist);
    this.hand.matrix.copy(basis);
    this.hand.matrixWorldNeedsUpdate = true;
    this.#sweep(x, rate);
  }

  /** Refaz o tubo. O cotovelo só existe com folga: esticado de verdade, o braço fica reto. */
  #sweep(handSide, rate) {
    const s = this.shoulder, w = this.wrist;
    const d = Math.max(0.05, s.distanceTo(w)), l = Math.max(0.5, d * 0.505);
    x.subVectors(w, s).normalize();
    y.set(this.out.x, -0.75, this.out.z);
    y.addScaledVector(x, -y.dot(x));
    if (y.lengthSq() < 1e-6) y.set(this.out.x, 0, this.out.z).addScaledVector(x, -(this.out.x * x.x + this.out.z * x.z));
    y.normalize();
    const bend = Math.sqrt(Math.max(0, l * l - (d / 2) ** 2)) * (1 - this.taut);
    // Curva de Bézier com os dois controles perto do cotovelo: dobra redonda, sem quina.
    p1.copy(s).addScaledVector(x, d * 0.46).addScaledVector(y, bend * 1.05);
    p2.copy(s).addScaledVector(x, d * 0.54).addScaledVector(y, bend * 1.05);
    side.crossVectors(x, y);              // constante ao longo da curva, então o tubo não torce sozinho

    // Perto do pulso a seção gira até alinhar com a mão (é quadrada: basta o quarto de volta mais próximo).
    t.subVectors(w, p2).normalize(); n.crossVectors(side, t);
    const quarter = Math.PI / 2, a = Math.atan2(handSide.dot(n), handSide.dot(side));
    this.twist += (a - Math.round(a / quarter) * quarter - this.twist) * rate;

    const thick = this.slim * Math.min(1.06, Math.max(0.84, (NATURAL / d) ** 0.3));
    const P = this.geometry.attributes.position, N = this.geometry.attributes.normal, pos = P.array, nor = N.array;
    let o = 0;
    for (const { k, r: radius, cut = 0, face = 0, end = 0 } of this.rings) {
      const m = 1 - k;
      const ka = m * m * m, kb = 3 * m * m * k, kc = 3 * m * k * k, kd = k * k * k;
      b.set(0, 0, 0).addScaledVector(s, ka).addScaledVector(p1, kb).addScaledVector(p2, kc).addScaledVector(w, kd);
      t.set(0, 0, 0).addScaledVector(s, -m * m).addScaledVector(p1, m * m - 2 * m * k).addScaledVector(p2, 2 * m * k - k * k).addScaledVector(w, k * k);
      if (t.lengthSq() < 1e-8) t.copy(x);
      t.normalize();
      if (end) b.addScaledVector(t, end);
      n.crossVectors(side, t);
      const turn = this.twist * Math.max(0, k * 2.2 - 1.2), c = Math.cos(turn), q = Math.sin(turn), r = radius * thick;
      const ax = side.x * c + n.x * q, ay = side.y * c + n.y * q, az = side.z * c + n.z * q;
      const bx = n.x * c - side.x * q, by = n.y * c - side.y * q, bz = n.z * c - side.z * q;
      for (let i = 0; i < ROW; i++, o += 3) {
        const [u, v, nu, nv] = SECTION[i], up = i % 2 ? -cut : 0;                  // dente sim, dente não
        pos[o] = b.x + (ax * u + bx * v) * r + t.x * up; pos[o + 1] = b.y + (ay * u + by * v) * r + t.y * up; pos[o + 2] = b.z + (az * u + bz * v) * r + t.z * up;
        if (face) { nor[o] = t.x; nor[o + 1] = t.y; nor[o + 2] = t.z; continue; }
        nor[o] = ax * nu + bx * nv; nor[o + 1] = ay * nu + by * nv; nor[o + 2] = az * nu + bz * nv;
      }
    }
    P.needsUpdate = N.needsUpdate = true;
  }
}
