// Texturas pintadas em canvas (baixa resolução de propósito) e os dois tipos de material do jogo:
//   surface(): paredes e pisos, com a luz das lâmpadas pré-calculada por vértice
//   lit():     objetos que se movem, com a luz das lâmpadas amostrada na posição deles
import * as THREE from 'three';
import { makeRng } from '../vec.js';

function paint(size, seed, draw, { repeat = true, normal = 0, nearest = true, data = false } = {}) {
  const c = document.createElement('canvas');
  c.width = Array.isArray(size) ? size[0] : size;
  c.height = Array.isArray(size) ? size[1] : size;
  const g = c.getContext('2d', { willReadFrequently: true });
  draw(g, c.width, c.height, makeRng(seed));
  const setup = (canvas, srgb) => {
    const t = new THREE.CanvasTexture(canvas);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    if (nearest) t.magFilter = THREE.NearestFilter;
    t.anisotropy = 4;
    return t;
  };
  return { map: setup(c, !data), normalMap: normal ? setup(normalFrom(g, c.width, c.height, normal), false) : null };
}

/** Relevo a partir do brilho da própria textura. */
function normalFrom(g, w, h, k) {
  const src = g.getImageData(0, 0, w, h).data, out = document.createElement('canvas');
  out.width = w; out.height = h;
  const og = out.getContext('2d'), img = og.createImageData(w, h);
  const at = (x, y) => { const i = (((y + h) % h) * w + ((x + w) % w)) * 4; return src[i] + src[i + 1] + src[i + 2]; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    img.data[i] = 128 + (at(x - 1, y) - at(x + 1, y)) * k;
    img.data[i + 1] = 128 + (at(x, y + 1) - at(x, y - 1)) * k;
    img.data[i + 2] = 255; img.data[i + 3] = 255;
  }
  og.putImageData(img, 0, 0);
  return out;
}

const rgb = (r, g, b, a = 1) => `rgba(${r | 0},${g | 0},${b | 0},${a})`;

function speckle(g, w, h, rng, n, lo, hi, a, size = 2, warm = 1) {
  for (let i = 0; i < n; i++) {
    const v = lo + rng() * (hi - lo);
    g.fillStyle = rgb(v, v * (1 - 0.02 * warm), v * (1 - 0.07 * warm), a * rng());
    g.fillRect(rng() * w | 0, rng() * h | 0, 1 + rng() * size, 1 + rng() * size);
  }
}

export function makeTextures() {
  return {
    wall: paint(256, 1, (g, w, h, rng) => {              // concreto em placas de 2 m, faixa pintada embaixo
      g.fillStyle = '#8b877c'; g.fillRect(0, 0, w, h);
      speckle(g, w, h, rng, 5200, 70, 175, 0.35, 5);
      g.fillStyle = 'rgba(62,74,66,.75)'; g.fillRect(0, h * 0.68, w, h * 0.32);
      speckle(g, w, h, rng, 1500, 60, 130, 0.4, 3);
      for (let i = 0; i < 26; i++) {                     // escorridos
        const x = rng() * w, l = 30 + rng() * 150;
        const gr = g.createLinearGradient(0, 0, 0, l);
        gr.addColorStop(0, 'rgba(40,30,20,.45)'); gr.addColorStop(1, 'rgba(40,30,20,0)');
        g.fillStyle = gr; g.fillRect(x, 0, 2 + rng() * 6, l);
      }
      g.fillStyle = '#2e2c28'; g.fillRect(0, 0, w, 3); g.fillRect(0, 0, 3, h); g.fillRect(0, h * 0.68, w, 2);
      g.fillStyle = 'rgba(255,255,255,.14)'; g.fillRect(3, 3, w, 2); g.fillRect(3, 3, 2, h);
      for (const [x, y] of [[22, 22], [w - 22, 22], [22, 150], [w - 22, 150]]) { g.fillStyle = '#26241f'; g.fillRect(x - 3, y - 3, 6, 6); }
    }, { normal: 0.35 }),
    floor: paint(256, 2, (g, w, h, rng) => {             // ladrilho de 1 m gasto
      for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
        const v = 82 + rng() * 26;
        g.fillStyle = rgb(v, v * 0.97, v * 0.9); g.fillRect(x * 128, y * 128, 128, 128);
      }
      speckle(g, w, h, rng, 6000, 40, 130, 0.35, 4);
      for (let i = 0; i < 9; i++) { g.fillStyle = 'rgba(24,20,14,.22)'; g.beginPath(); g.ellipse(rng() * w, rng() * h, 12 + rng() * 34, 8 + rng() * 22, rng() * 3, 0, 7); g.fill(); }
      g.fillStyle = '#23211d'; for (const p of [0, 128]) { g.fillRect(p, 0, 3, h); g.fillRect(0, p, w, 3); }
    }, { normal: 0.3 }),
    ceiling: paint(128, 3, (g, w, h, rng) => {
      g.fillStyle = '#5f5c55'; g.fillRect(0, 0, w, h);
      speckle(g, w, h, rng, 1600, 40, 120, 0.4, 5);
      g.fillStyle = '#2a2824'; g.fillRect(0, 0, w, 3); g.fillRect(0, 0, 3, h);
    }),
    rock: paint(256, 4, (g, w, h, rng) => {
      g.fillStyle = '#4a5450'; g.fillRect(0, 0, w, h);
      for (let i = 0; i < 520; i++) {
        const v = 38 + rng() * 80;
        g.fillStyle = rgb(v * 0.9, v * 1.02, v * 0.96, 0.5); g.beginPath();
        const x = rng() * w, y = rng() * h, s = 6 + rng() * 26;
        for (let k = 0; k < 6; k++) g.lineTo(x + Math.cos(k + rng()) * s, y + Math.sin(k + rng()) * s * 0.7);
        g.fill();
      }
      speckle(g, w, h, rng, 2600, 30, 130, 0.4, 3);
    }, { normal: 0.35 }),
    hazard: paint(128, 5, (g, w, h, rng) => {
      g.fillStyle = '#c98a1c'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#1d1a16';
      for (let i = -4; i < 8; i += 2) { g.beginPath(); g.moveTo(i * 32, h); g.lineTo(i * 32 + 32, h); g.lineTo(i * 32 + 32 + h, 0); g.lineTo(i * 32 + h, 0); g.fill(); }
      speckle(g, w, h, rng, 2600, 40, 110, 0.55, 5);
    }),
    metal: paint(128, 6, (g, w, h, rng) => {
      g.fillStyle = '#6b7174'; g.fillRect(0, 0, w, h);
      speckle(g, w, h, rng, 1800, 60, 160, 0.3, 4);
      for (let i = 0; i < 60; i++) { g.fillStyle = `rgba(110,56,22,${rng() * 0.35})`; g.fillRect(rng() * w, rng() * h, 2 + rng() * 14, 2 + rng() * 9); }
    }),
    fur: paint(128, 7, (g, w, h, rng) => {               // pelo ondulado, como areia ao vento; a cor vem do material
      const img = g.createImageData(w, h), T = Math.PI * 2;
      const ph = Array.from({ length: 6 }, () => rng() * T);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const u = x / w, v = y / h;                      // só frequências inteiras: repete sem emenda
        const bend = Math.sin(T * u * 2 + ph[0]) * 0.055 + Math.sin(T * (u * 3 + v) + ph[1]) * 0.035 + Math.sin(T * (u - v * 2) + ph[2]) * 0.04
          + Math.sin(T * (u * 7 + v * 3) + ph[3]) * 0.012;
        const wave = Math.sin(T * (v + bend) * 11);
        const ridge = Math.sign(wave) * Math.abs(wave) ** 0.6;
        const patch = Math.sin(T * (u + v) + ph[4]) * Math.sin(T * (u * 2 - v) + ph[5]);
        const c = 158 + ridge * 62 + patch * 20 + (rng() - 0.5) * 46, i = (y * w + x) * 4;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = c; img.data[i + 3] = 255;
      }
      g.putImageData(img, 0, 0);
    }, { normal: 0.2 }),
    skin: paint(128, 8, (g, w, h, rng) => {              // rosto e peito: cinza áspero, sem tom de cor
      g.fillStyle = '#9d9d9d'; g.fillRect(0, 0, w, h);
      speckle(g, w, h, rng, 4200, 85, 215, 0.55, 4, 0);
    }),
    hide: paint(128, 9, (g, w, h, rng) => {              // couro do monstro: veias
      g.fillStyle = '#9a9494'; g.fillRect(0, 0, w, h);
      speckle(g, w, h, rng, 1500, 50, 190, 0.4, 5);
      for (let i = 0; i < 24; i++) {
        let x = rng() * w, y = rng() * h, a = rng() * 6;
        g.strokeStyle = `rgba(150,30,30,${0.3 + rng() * 0.4})`; g.lineWidth = 1 + rng() * 1.5; g.beginPath(); g.moveTo(x, y);
        for (let k = 0; k < 9; k++) { a += (rng() - 0.5) * 1.4; x += Math.cos(a) * 7; y += Math.sin(a) * 7; g.lineTo(x, y); }
        g.stroke();
      }
    }),
    // Pegador do modo Tag: brasa rachada por cima do pelo. R = racha, G = ordem em que o pelo queima, B = calor em volta.
    ember: paint(128, 15, (g, w, h, rng) => {
      const img = g.createImageData(w, h), cells = Array.from({ length: 26 }, () => [rng(), rng(), rng()]), T = Math.PI * 2;
      const near = (d) => d - Math.round(d);              // distância no plano que se repete
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const u = x / w + Math.sin(T * y / h * 3) * 0.018, v = y / h + Math.sin(T * x / w * 4) * 0.014;
        let a = 9, b = 9, who = 0;
        for (const [cx, cy, k] of cells) { const d = Math.hypot(near(u - cx), near(v - cy)); if (d < a) { b = a; a = d; who = k; } else if (d < b) b = d; }
        const gap = b - a, i = (y * w + x) * 4;
        img.data[i] = 255 * Math.max(0, 1 - gap / 0.026);
        img.data[i + 1] = 255 * Math.min(1, Math.max(0, who * 0.7 + rng() * 0.12 + gap * 0.9));
        img.data[i + 2] = 255 * Math.max(0, 1 - gap / 0.12); img.data[i + 3] = 255;
      }
      g.putImageData(img, 0, 0);
    }, { data: true }),
    ripples: paint(128, 10, (g, w, h, rng) => {
      g.fillStyle = '#808080'; g.fillRect(0, 0, w, h);
      for (let i = 0; i < 130; i++) {
        const x = rng() * w, y = rng() * h, r = 5 + rng() * 20, v = rng() < 0.5 ? 255 : 0;
        for (const ox of [0, w, -w]) for (const oy of [0, h, -h]) {
          const gr = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
          gr.addColorStop(0, rgb(v, v, v, 0.22)); gr.addColorStop(1, rgb(v, v, v, 0));
          g.fillStyle = gr; g.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
        }
      }
    }, { normal: 0.22, nearest: false }),
    door: doorTexture('PERIGO', '#7d2a1c', 11),
    lockedDoor: doorTexture('RESTRITO', '#2d3a44', 12),
    glass: paint(128, 13, (g, w, h, rng) => {
      g.fillStyle = 'rgba(150,185,185,.2)'; g.fillRect(0, 0, w, h);
      for (let i = 0; i < 500; i++) { g.fillStyle = rgb(120, 125, 112, rng() * 0.28); g.fillRect(rng() * w, rng() * h, 1 + rng() * 7, 1 + rng() * 5); }
      g.strokeStyle = 'rgba(230,245,245,.55)'; g.lineWidth = 1;
      for (let i = 0; i < 5; i++) { g.beginPath(); g.moveTo(88, 40); g.lineTo(88 + (rng() - 0.5) * 90, 40 + (rng() - 0.5) * 90); g.stroke(); }
    }, { repeat: false }).map,
    glow: paint(64, 14, (g, w) => {
      const gr = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
      gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.3, 'rgba(255,255,255,.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, w, w);
    }, { repeat: false, nearest: false }).map,
  };
}

function doorTexture(word, color, seed) {
  return paint([256, 332], seed, (g, w, h, rng) => {
    g.fillStyle = color; g.fillRect(0, 0, w, h);
    speckle(g, w, h, rng, 2600, 30, 150, 0.3, 5);
    for (const y of [0, h - 46]) {
      g.save(); g.beginPath(); g.rect(0, y, w, 46); g.clip();
      g.fillStyle = '#d49a22'; g.fillRect(0, y, w, 46); g.fillStyle = '#1b1814';
      for (let i = -2; i < 14; i += 2) { g.beginPath(); g.moveTo(i * 24, y + 46); g.lineTo(i * 24 + 24, y + 46); g.lineTo(i * 24 + 70, y); g.lineTo(i * 24 + 46, y); g.fill(); }
      g.restore();
    }
    g.strokeStyle = 'rgba(0,0,0,.5)'; g.lineWidth = 4; g.strokeRect(14, 62, w - 28, h - 124);
    g.fillStyle = '#e6dcc2'; g.textAlign = 'center'; g.font = '800 44px "Arial Narrow", Arial, sans-serif';
    g.fillText(word, w / 2, 190, w - 44);
    g.beginPath(); g.moveTo(w / 2, 88); g.lineTo(w / 2 + 34, 144); g.lineTo(w / 2 - 34, 144); g.closePath(); g.fill();
    g.fillStyle = color; g.fillRect(w / 2 - 4, 106, 8, 20); g.fillRect(w / 2 - 4, 131, 8, 7);
    for (let i = 0; i < 90; i++) { g.fillStyle = `rgba(90,44,16,${rng() * 0.45})`; g.fillRect(rng() * w, rng() * h, 2 + rng() * 12, 1 + rng() * 7); }
  }, { repeat: false }).map;
}

// ---------------------------------------------------------------- luz

/** Uniformes compartilhados: lâmpadas que piscam, onda do sonar e relógio. */
export const shared = {
  uFlick: { value: 1 }, uTime: { value: 0 },
  uSonarPos: { value: new THREE.Vector3() }, uSonarR: { value: -10 },
};

const FIXED = {                              // luz pronta: a das lâmpadas e a das que piscam
  head: 'attribute vec3 baked;\nattribute vec3 bakedFlick;\nuniform float uFlick;',
  light: 'baked + bakedFlick * uFlick',
};
const FIELD = {                              // mapas em malha: lâmpadas (raiz quadrada, até 2), céu e sol separados
  head: 'attribute vec4 baked;\nattribute float sunlit;\nuniform float uLamp;\nuniform vec3 uSky;\nuniform vec3 uSun;',
  light: 'baked.rgb * baked.rgb * 2.0 * uLamp + baked.a * uSky + sunlit * uSun',
};

/** field: uniformes uLamp, uSky e uSun dos mapas em malha; sem ele, a luz vem pronta nos vértices. */
export function surface(params, field = null) {
  const src = field ? FIELD : FIXED;
  const m = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0, ...params });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, shared, field);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\n${src.head}\nvarying vec3 vBaked;\nvarying vec3 vWorldP;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvBaked = ${src.light};\nvWorldP = (modelMatrix * vec4(position, 1.0)).xyz;`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBaked;\nvarying vec3 vWorldP;\nuniform vec3 uSonarPos;\nuniform float uSonarR;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * vBaked;
        float ring = uSonarR - distance(vWorldP, uSonarPos);
        if (uSonarR > 0.0 && ring > 0.0) totalEmissiveRadiance += vec3(0.16, 0.62, 0.56) * (exp(-ring * 0.9) + 0.25 * exp(-ring * 0.12)) * exp(-uSonarR * 0.022);`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        vec3 got = reflectedLight.directDiffuse / max(diffuseColor.rgb, vec3(0.003));      // de perto a lanterna não vira um disco branco
        reflectedLight.directDiffuse *= 1.7 / (1.7 + max(got.r, max(got.g, got.b)));`);
  };
  m.customProgramCacheKey = () => (field ? 'surface-field' : 'surface');      // são dois shaders: não podem dividir o mesmo programa
  return m;
}

/**
 * Luz de um personagem ou objeto solto, compartilhada por todas as peças dele:
 *   value  cor das lâmpadas no lugar onde ele está
 *   limit  teto da luz direta: de perto a lanterna não estoura a cor do pelo
 *   fade   0 inteiro .. 1 sumiu, em pontilhado (sem trocar de shader nem ordenar transparência)
 *   ember  0 pelo .. 1 brasa (pegador do modo Tag)
 */
export const makeLight = (level = 0.1, limit = 2.4) => ({ value: new THREE.Color(level, level, level), limit: { value: limit }, fade: { value: 0 }, ember: { value: 0 }, ice: { value: 0 } });

const NO_LIMIT = { value: 1e3 }, NONE = { value: 0 }, GREY = { value: 0.85 };

/** grey: a peça continua cinza mesmo sob lâmpada alaranjada. ember: textura de brasa, só no pelo. */
export function lit(params, light, { swim = false, grey = false, ember = null } = {}) {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0, ...params });
  m.onBeforeCompile = (s) => {
    s.uniforms.uLight = light; s.uniforms.uTime = shared.uTime;
    s.uniforms.uLimit = light.limit ?? NO_LIMIT; s.uniforms.uFade = light.fade ?? NONE;
    s.uniforms.uGrey = grey ? GREY : NONE; s.uniforms.uIce = light.ice ?? NONE;
    if (ember) { s.uniforms.uEmber = light.ember ?? NONE; s.uniforms.uLava = { value: ember }; }
    if (swim) {
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nfloat tail = smoothstep(0.9, -1.6, position.z);\ntransformed.x += sin(uTime * 7.0 + position.z * 1.7) * 0.3 * tail * tail;');
    }
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform vec3 uLight; uniform float uLimit; uniform float uFade; uniform float uGrey; uniform float uIce;
        vec3 toGrey(vec3 c) { return mix(c, vec3(dot(c, vec3(0.33, 0.45, 0.22))), uGrey); }`)
      .replace('#include <map_fragment>', `if (uFade > 0.0 && fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy / 2.0), vec2(0.06711056, 0.00583715)))) < uFade) discard;
        #include <map_fragment>`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        if (uIce > 0.0) {                                 // estátua do modo Congela: a cor vira gelo, com o relevo da pessoa por baixo
          float lum = dot(diffuseColor.rgb, vec3(0.33, 0.45, 0.22));
          diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.16, 0.42, 0.62), vec3(0.8, 0.95, 1.0), smoothstep(0.0, 0.35, lum)) * 0.8 + diffuseColor.rgb * 0.3, uIce);
          roughnessFactor = mix(roughnessFactor, 0.16, uIce);
        }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        if (uIce > 0.0) {
          float rim = pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 2.2);
          totalEmissiveRadiance += uIce * (vec3(0.015, 0.05, 0.075) + vec3(0.2, 0.5, 0.62) * rim);
        }
        vec3 upV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
        totalEmissiveRadiance += diffuseColor.rgb * toGrey(uLight) * (0.6 + 0.4 * dot(normal, upV));`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        vec3 got = toGrey(reflectedLight.directDiffuse / max(diffuseColor.rgb, vec3(0.003)));
        float soft = uLimit / (uLimit + max(got.r, max(got.g, got.b)));
        reflectedLight.directDiffuse = got * soft * diffuseColor.rgb;
        reflectedLight.directSpecular *= soft * soft;`);
    if (ember) {
      s.fragmentShader = s.fragmentShader
        .replace('uniform vec3 uLight;', 'uniform vec3 uLight; uniform float uEmber; uniform float uTime; uniform sampler2D uLava;')
        .replace('#include <map_fragment>', `#include <map_fragment>
          vec3 lava = texture2D(uLava, vMapUv * 0.8).rgb;
          float burn = smoothstep(lava.g - 0.12, lava.g + 0.12, uEmber * 1.24 - 0.12);
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.1 + vec3(0.012, 0.009, 0.009), burn);`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          totalEmissiveRadiance += burn * (vec3(1.0, 0.17, 0.01) * lava.r * lava.r * 1.5 + vec3(0.5, 0.03, 0.0) * lava.b * lava.b * 0.3) * (0.8 + 0.2 * sin(uTime * 2.6 + lava.g * 9.0))
            + vec3(1.0, 0.3, 0.04) * burn * (1.0 - burn) * 4.0;
          float away = smoothstep(4.0, 15.0, length(vViewPosition));      // de longe as rachaduras somem na textura: a brasa inteira acende
          totalEmissiveRadiance += burn * away * (totalEmissiveRadiance * 0.7 + vec3(0.2, 0.022, 0.0));`);
    }
  };
  m.customProgramCacheKey = () => (swim ? 'lit-swim' : ember ? 'lit-fur' : 'lit');
  return m;
}
