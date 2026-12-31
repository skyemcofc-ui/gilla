// Gera assets/audio/ambience/*.ogg por síntese (sem amostras externas). Mesmo código, mesmos arquivos.
//   node tools/audio/ambience.mjs               tudo
//   node tools/audio/ambience.mjs growl drone   só o que começa com esses nomes
//   node tools/audio/ambience.mjs --check       decodifica os arquivos e confere nível, pico e emenda
// Precisa de ffmpeg com libvorbis. Nomes e durações dos loops vêm de src/sounds/ambience.js.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AMBIENCE, IMPULSES } from '../../src/sounds/ambience.js';

const SR = 48000, TAU = Math.PI * 2;
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const { sin, cos, exp, abs, min, max, floor, round, PI, tanh, sqrt } = Math;

// ================================================================ ferramentas

function rngOf(text) {
  let s = 2166136261;
  for (const c of text) s = Math.imul(s ^ c.charCodeAt(0), 16777619) >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.range = (a, b) => a + (b - a) * next();
  next.log = (a, b) => a * (b / a) ** next();
  next.gauss = () => sqrt(-2 * Math.log(1 - next())) * cos(TAU * next());
  next.pick = (list) => list[floor(next() * list.length)];
  return next;
}

const secs = (t) => round(t * SR);
const buf = (t) => new Float64Array(secs(t));
const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
const smooth = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };
const ramp = (t, a, b) => smooth((t - a) / (b - a));
const lerp = (a, b, k) => a + (b - a) * k;
const db = (x) => 10 ** (x / 20);
/** Curva por pontos [[t, v], ...] com passagem suave. */
const curve = (pts) => (t) => {
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (t < pts[i][0]) return lerp(pts[i - 1][1], pts[i][1], smooth((t - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0])));
  return pts.at(-1)[1];
};

/** Soma src em dst; em loops o que passa do fim volta para o começo. */
function mix(dst, src, at, gain = 1, wrap = false) {
  const o = secs(at), N = dst.length;
  for (let i = 0; i < src.length; i++) {
    let j = o + i;
    if (wrap) j = ((j % N) + N) % N; else if (j < 0 || j >= N) continue;
    dst[j] += src[i] * gain;
  }
  return dst;
}
const each = (x, fn) => { for (let i = 0; i < x.length; i++) x[i] = fn(x[i], i / SR, i); return x; };
const sum = (...parts) => { const y = new Float64Array(max(...parts.map((p) => p.length))); for (const p of parts) for (let i = 0; i < p.length; i++) y[i] += p[i]; return y; };
const drive = (x, g) => each(x, (v) => tanh(v * g) / tanh(g));
/** Saturação torta: cria também harmônicos pares, que fazem um grave aparecer em alto-falante pequeno. */
const warm = (x, g, bias = 0.45) => each(x, (v) => tanh(v * g + bias) - tanh(bias));
function peakOf(x) { let p = 0; for (const v of x) p = max(p, abs(v)); return p; }
function rmsOf(x) { let e = 0; for (const v of x) e += v * v; return sqrt(e / x.length); }
const unit = (x) => { const k = 1 / (peakOf(x) || 1); return each(x, (v) => v * k); };
const level = (x, rms) => { const k = rms / (rmsOf(x) || 1); return each(x, (v) => v * k); };

function white(n, rng) { const y = new Float64Array(n); for (let i = 0; i < n; i++) y[i] = rng() * 2 - 1; return y; }

// Filtros. Com loop = true o estado inicial vem do fim do sinal, então a saída é periódica.
function biquad(type, f, q = Math.SQRT1_2, gain = 0) {
  const w = TAU * min(f, SR * 0.49) / SR, c = cos(w), a = sin(w) / (2 * q), A = 10 ** (gain / 40);
  let b;
  if (type === 'lp') b = [(1 - c) / 2, 1 - c, (1 - c) / 2, 1 + a, -2 * c, 1 - a];
  else if (type === 'hp') b = [(1 + c) / 2, -1 - c, (1 + c) / 2, 1 + a, -2 * c, 1 - a];
  else if (type === 'bp') b = [a, 0, -a, 1 + a, -2 * c, 1 - a];
  else if (type === 'peak') b = [1 + a * A, -2 * c, 1 - a * A, 1 + a / A, -2 * c, 1 - a / A];
  else { // prateleira de graves (ls) ou agudos (hs)
    const s = type === 'ls' ? 1 : -1, r = 2 * sqrt(A) * a;
    b = [A * (A + 1 - s * (A - 1) * c + r), s * 2 * A * (A - 1 - s * (A + 1) * c), A * (A + 1 - s * (A - 1) * c - r),
      A + 1 + s * (A - 1) * c + r, -s * 2 * (A - 1 + s * (A + 1) * c), A + 1 + s * (A - 1) * c - r];
  }
  return b.map((v) => v / b[3]);
}
function filter(x, coefs, loop = false) {
  const n = x.length, y = Float64Array.from(x);
  for (const [b0, b1, b2, , a1, a2] of Array.isArray(coefs[0]) ? coefs : [coefs]) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    const run = (from, write) => {
      for (let i = from; i < n; i++) {
        const v = y[i], o = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1; x1 = v; y2 = y1; y1 = o;
        if (write) y[i] = o;
      }
    };
    if (loop) run(max(0, n - SR * 8), false);
    run(0, true);
  }
  return y;
}
const onePole = (f) => { const a = exp(-TAU * f / SR); return [1 - a, 0, 0, 1, -a, 0]; };      // 6 dB por oitava
const lp = (x, f, loop, q) => filter(x, biquad('lp', f, q), loop);
const hp = (x, f, loop, q) => filter(x, biquad('hp', f, q), loop);
const bp = (x, f, q, loop) => filter(x, biquad('bp', f, q), loop);

/** Filtro de estado variável com frequência que muda no tempo: f(t) em Hz. */
function sweep(x, f, q, mode = 'bp', loop = false) {
  const n = x.length, y = new Float64Array(n), k = 1 / q;
  let s1 = 0, s2 = 0, g = 0, a1 = 0;
  const run = (from, write) => {
    for (let i = from; i < n; i++) {
      if (i % 16 === 0 || i === from) { g = Math.tan(PI * min(f(i / SR), SR * 0.45) / SR); a1 = 1 / (1 + g * (g + k)); }
      const v3 = x[i] - s2, v1 = a1 * (s1 + g * v3), v2 = s2 + g * v1;
      s1 = 2 * v1 - s1; s2 = 2 * v2 - s2;
      if (write) y[i] = mode === 'lp' ? v2 : mode === 'hp' ? x[i] - k * v1 - v2 : v1 * k;
    }
  };
  if (loop) run(max(0, n - SR * 4), false);
  run(0, true);
  return y;
}
/** Ruído com inclinação: 'pink' cai 3 dB por oitava, 'brown' 6 dB. */
function noise(n, rng, color = 'white', loop = false) {
  const w = white(n, rng);
  if (color === 'white') return w;
  if (color === 'brown') return level(filter(w, [onePole(20), biquad('hp', 14)], loop), 0.25);
  return level(filter(w, [biquad('hs', 60, 0.5, -9), biquad('hs', 480, 0.5, -9), biquad('hs', 3800, 0.5, -9)], loop), 0.25);
}
/** Ondulação lenta entre -1 e 1; em loops todos os ciclos são inteiros. */
function wander(T, rng, lo, hi, parts = 6) {
  const p = Array.from({ length: parts }, () => ({ k: max(1, round(rng.log(lo, hi) * T)), ph: rng() * TAU, a: rng.range(0.5, 1) }));
  const norm = p.reduce((s, x) => s + x.a, 0) * 0.62;
  const n = Math.ceil(T * 500), table = Float64Array.from({ length: n + 2 }, (_, i) => { let v = 0; for (const x of p) v += x.a * sin(TAU * x.k * i / n + x.ph); return clamp(v / norm, -1, 1); });
  return (t) => { const x = (t / T - floor(t / T)) * n, i = x | 0; return table[i] + (table[i + 1] - table[i]) * (x - i); };
}

// ---------------------------------------------------------------- FFT e reverberação

const twiddles = new Map();
function fft(re, im, inverse = false) {
  const n = re.length;
  if (!twiddles.has(n)) {
    const c = new Float64Array(n / 2), s = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { c[i] = cos(TAU * i / n); s[i] = -sin(TAU * i / n); }
    twiddles.set(n, [c, s]);
  }
  const [c, s] = twiddles.get(n), sign = inverse ? -1 : 1;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let size = 2; size <= n; size *= 2) {
    const h = size / 2, step = n / size;
    for (let i = 0; i < n; i += size) for (let j = 0, k = 0; j < h; j++, k += step) {
      const a = i + j, b = a + h, wr = c[k], wi = s[k] * sign;
      const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
      re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
/** Convolui um sinal mono com uma resposta estéreo; as duas saídas saem de uma só FFT inversa. */
function convolve(x, [l, r]) {
  const len = x.length + l.length - 1, n = 2 ** Math.ceil(Math.log2(len));
  const xr = new Float64Array(n), xi = new Float64Array(n), hr = new Float64Array(n), hi = new Float64Array(n);
  xr.set(x); hr.set(l); hi.set(r);
  fft(xr, xi); fft(hr, hi);
  for (let i = 0; i < n; i++) { const a = xr[i] * hr[i] - xi[i] * hi[i]; xi[i] = xr[i] * hi[i] + xi[i] * hr[i]; xr[i] = a; }
  fft(xr, xi, true);
  return [xr.subarray(0, len), xi.subarray(0, len)];
}
/** Soma a sala ao sinal. Em loops a cauda dá a volta e entra no começo. */
function room(x, ir, { dry = 1, wet = 0.5, tail = 1, loop = false }) {
  const stereo = Array.isArray(x), src = stereo ? x : loop ? [x, x] : [x], N = src[0].length;
  if (!loop) src.forEach((c) => fades(c, 0, 0.08));
  const mono = stereo ? each(sum(...x), (v) => v / 2) : x;
  const w = convolve(mono, ir), n = loop ? N : N + secs(tail);
  return w.map((ch, c) => {
    const y = new Float64Array(n);
    for (let i = 0; i < ch.length; i++) { if (loop) y[i % N] += ch[i] * wet; else if (i < n) y[i] += ch[i] * wet; }
    const d = src[c] ?? src[0];
    for (let i = 0; i < N; i++) y[i] += d[i] * dry;
    return loop ? y : fades(y, 0, min(0.6, tail * 0.6));
  });
}
function fades(x, a, b) {
  const na = secs(a), nb = secs(b), n = x.length;
  for (let i = 0; i < na; i++) x[i] *= smooth(i / na);
  for (let i = 0; i < nb; i++) x[n - 1 - i] *= smooth(i / nb);
  return x;
}

/**
 * Resposta de uma sala de concreto: reflexões iniciais pelo método das imagens (caixa L x W x H)
 * e cauda difusa em bandas, cada uma com o próprio tempo de queda (o concreto segura os graves).
 */
function impulse({ name, size, from, to, seconds, rt, late, mixAt }) {
  const rng = rngOf(name), [L, W, H] = size, reach = 90;
  const bands = [[0, 250, rt[0]], [250, 1000, rt[1]], [1000, 4000, rt[2]], [4000, 20000, rt[3]]];
  const out = [0, 1].map((ear) => {
    const early = [buf(seconds), buf(seconds), buf(seconds)];
    const ex = to[0], ey = to[1] + (ear ? 0.09 : -0.09), ez = to[2];
    const R = (len) => Math.ceil(reach / (2 * len));
    for (let i = -R(L); i <= R(L); i++) for (let j = -R(W); j <= R(W); j++) for (let k = -min(6, R(H)); k <= min(6, R(H)); k++) for (let m = 0; m < 8; m++) {
      const px = m & 1, py = m >> 1 & 1, pz = m >> 2 & 1;
      const dx = 2 * i * L + (px ? -from[0] : from[0]) - ex, dy = 2 * j * W + (py ? -from[1] : from[1]) - ey, dz = 2 * k * H + (pz ? -from[2] : from[2]) - ez;
      const d = Math.hypot(dx, dy, dz), n = abs(2 * i - px) + abs(2 * j - py) + abs(2 * k - pz);
      if (d > reach) continue;
      const at = d / 343 * SR + (n ? rng.range(-6, 6) : 0), o = floor(at), fr = at - o, sign = n % 2 && rng() < 0.3 ? -1 : 1;
      if (o < 0 || o + 1 >= early[0].length) continue;
      [0.97, 0.94, 0.86].forEach((keep, b) => {
        const g = sign * keep ** n / max(d, 1) * exp(-d * [0, 0.002, 0.012][b]);
        early[b][o] += g * (1 - fr); early[b][o + 1] += g * fr;
      });
    }
    const y = sum(lp(early[0], 300), filter(early[1], [biquad('hp', 300), biquad('lp', 3200)]), filter(early[2], [biquad('hp', 3200), biquad('lp', 12000)]));
    const cut = secs(reach / 343);
    for (let i = 0; i < y.length; i++) y[i] *= i < cut ? 1 - ramp(i, cut * 0.6, cut) : 0;
    const tail = buf(seconds);
    for (const [lo, hi, t60] of bands) {
      let n = white(tail.length, rng);
      if (lo) n = hp(n, lo); n = lp(n, hi);
      level(n, [0.11, 0.085, 0.05, 0.022][bands.findIndex((b) => b[0] === lo)]);
      for (let i = 0; i < tail.length; i++) tail[i] += n[i] * exp(-6.91 * i / SR / t60);
    }
    for (let i = 0; i < tail.length; i++) y[i] += tail[i] * late * ramp(i / SR, mixAt * 0.15, mixAt);
    return fades(hp(y, 45), 0, seconds * 0.25);
  });
  const e = sqrt((out[0].reduce((s, v) => s + v * v, 0) + out[1].reduce((s, v) => s + v * v, 0)) / 2);
  return out.map((y) => each(y, (v) => v / e));
}

const cache = new Map();
const once = (key, make) => { if (!cache.has(key)) cache.set(key, make()); return cache.get(key); };
const corridor = () => once('corridor', () => impulse({
  name: 'corridor', size: [38, 4, 4.2], from: [16, 1.4, 0.9], to: [21, 2.3, 1.1], seconds: 1.9, rt: [1.7, 1.5, 1.05, 0.5], late: 0.5, mixAt: 0.16,
}));
const hall = () => once('hall', () => impulse({
  name: 'hall', size: [34, 22, 9], from: [12, 8, 1.2], to: [21, 13, 1.1], seconds: 3.6, rt: [3.6, 3.1, 2, 0.8], late: 0.8, mixAt: 0.12,
}));

// ---------------------------------------------------------------- corpos que soam

/** Impacto em um corpo ressonante: soma de modos {f, t60, a}. */
function modal(modes, seconds, rng, { attack = 0.0006, bend = 0 } = {}) {
  const y = buf(seconds);
  for (const { f, t60, a } of modes) {
    if (f > 18000) continue;
    const d = 6.91 / t60, ph0 = rng() * 0.6;
    let ph = ph0;
    for (let i = 0; i < y.length; i++) {
      const t = i / SR, e = exp(-d * t);
      if (e < 1e-4) break;
      ph += TAU * f * (1 + bend * exp(-t * 30)) / SR;
      y[i] += a * e * (1 - exp(-t / attack)) * sin(ph);
    }
  }
  return fades(y, 0, min(0.05, seconds * 0.2));
}
const BAR = [1, 2.756, 5.404, 8.933, 13.34, 18.64];
const PLATE = [1, 1.59, 2.14, 2.3, 2.65, 2.92, 3.16, 3.5, 3.6, 4.06, 4.15, 4.6, 5.13, 5.4, 6.3, 7.1, 8.2, 9.4];
const metal = (f0, ratios, rng, { t60 = 1, tilt = 0.6, spread = 0.02 } = {}) => ratios.map((r) => ({
  f: f0 * r * rng.range(1 - spread, 1 + spread), t60: t60 * rng.range(0.6, 1.2) / r ** 0.55, a: rng.range(0.4, 1) / r ** tilt,
}));

/** Pancada grave: seno que cai de f0 para f1, com estalo de ar. */
function thump(f0, f1, decay, seconds, { drop = 0.03, click = 0, rng } = {}) {
  let ph = 0;
  const y = each(buf(seconds), (_, t) => { ph += TAU * (f1 + (f0 - f1) * exp(-t / drop)) / SR; return sin(ph) * exp(-t / decay) * (1 - exp(-t / 0.0015)); });
  if (click) mix(y, each(lp(noise(secs(0.05), rng), 900), (v, t) => v * exp(-t / 0.008)), 0, click);
  return fades(y, 0, min(0.05, seconds * 0.2));
}
/** Rajada de ruído com envelope exponencial. */
const burst = (rng, seconds, decay, coefs, attack = 0.001) => each(filter(white(secs(seconds), rng), coefs), (v, t) => v * exp(-t / decay) * (1 - exp(-t / attack)));

/** Bolha de ar (van den Doel): o tom sobe enquanto ela encolhe. Raio em mm. */
function bubble(dst, at, r, amp, rise, wrap) {
  const f = 3000 / r, d = 130 / r + 0.0072 * (r / 1000) ** -1.5, n = min(secs(6 / d), SR), o = secs(at), N = dst.length;
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += TAU * f * (1 + rise * d * t) / SR;
    const j = o + i;
    if (!wrap && j >= N) break;
    dst[j % N] += amp * sin(ph) * exp(-d * t) * min(1, i / 24);
  }
}
function drop(rng, { r = 2.2, splash = 0.25, seconds = 0.5 } = {}) {
  const y = buf(seconds);
  mix(y, burst(rng, 0.03, 0.003, [biquad('hp', 2500), biquad('lp', 9000)]), 0, splash);
  bubble(y, rng.range(0.018, 0.04), r, 1, 0.09, false);
  if (rng() < 0.7) bubble(y, rng.range(0.05, 0.11), r * rng.range(0.5, 0.8), 0.35, 0.12, false);
  if (rng() < 0.4) bubble(y, rng.range(0.1, 0.2), r * rng.range(0.4, 1.3), 0.18, 0.1, false);
  return y;
}
/** Água corrente: muitas bolhas; density(t) por segundo. */
function water(T, rng, { density, radius = [1.2, 7], amp = 1, loop = true }) {
  const y = buf(T);
  let t = 0;
  while (t < T) {
    const d = max(1, density(t));
    t += -Math.log(1 - rng()) / d;
    if (t >= T) break;
    const r = rng.log(radius[0], radius[1]);
    bubble(y, t, r, amp * rng() ** 3 * (r / radius[1]) ** 0.35, rng() < 0.5 ? 0 : rng.range(0.02, 0.1), loop);
  }
  return loop ? y : fades(y, 0, 0.12);
}

function sawAt(ph, inc) {
  let v = 2 * ph - 1;
  if (ph < inc) { const x = ph / inc; v -= x + x - x * x - 1; } else if (ph > 1 - inc) { const x = (ph - 1) / inc; v -= x * x + x + x + 1; }
  return v;
}
/** Naipe de cordas graves: serras desafinadas, corpo de madeira e chiado de arco. */
function strings(freq, seconds, rng, { voices = 6, spread = 0.006, bright = 1200, env, trem = 0, bow = 0.05 }) {
  const y = buf(seconds);
  for (let v = 0; v < voices; v++) {
    let ph = rng();
    const det = 1 + spread * rng.range(-1, 1), vr = rng.range(4.6, 6.1), vp = rng() * TAU, tr = rng.range(9, 13), tp = rng() * TAU;
    for (let i = 0; i < y.length; i++) {
      const t = i / SR, inc = (typeof freq === 'function' ? freq(t) : freq) * det * (1 + 0.0035 * sin(TAU * vr * t + vp)) / SR;
      ph += inc; if (ph >= 1) ph -= 1;
      y[i] += sawAt(ph, inc) * (1 - trem * (0.5 + 0.5 * sin(TAU * tr * t + tp)));
    }
  }
  const air = bp(white(y.length, rng), 2600, 0.7);
  each(y, (s, t, i) => (s / sqrt(voices) + air[i] * bow) * env(t));
  let out = sweep(y, (t) => 160 + bright * env(t), 0.8, 'lp');
  out = filter(out, [biquad('peak', 240, 1.6, 4), biquad('peak', 480, 2, 3), biquad('peak', 1250, 1.4, -3), biquad('hp', 38)]);
  return out;
}

// ---------------------------------------------------------------- garganta

/** Forma do trato vocal: 0 = boca quase fechada (rosnado), 1 = escancarada (rugido). x vai da glote aos lábios. */
function throat(x, open) {
  const closed = x < 0.1 ? 0.7 + x * 6 : x < 0.8 ? 1.5 - 0.35 * sin(PI * (x - 0.1) / 0.7) : lerp(1.5, 0.62, (x - 0.8) / 0.2);
  const wide = x < 0.1 ? 0.7 + x * 3 : x < 0.42 ? 0.95 : lerp(0.95, 3, smooth((x - 0.42) / 0.3));
  return lerp(closed, wide, open);
}

/**
 * Voz de criatura: pulso glotal (modelo LF) soprando em um tubo de n seções (guia de onda Kelly-Lochbaum).
 * n maior = garganta mais comprida = bicho maior (44 seria uma pessoa a 48 kHz).
 * Todos os controles são funções do tempo. rough desregula os ciclos (sub-harmônicos e caos).
 */
function voice({ seconds, n = 78, f0, loud, open, tense = () => 0.7, rough = () => 0.4, breath = () => 0.2, rng }) {
  const y = buf(seconds), R = new Float64Array(n), L = new Float64Array(n), jr = new Float64Array(n + 1), jl = new Float64Array(n + 1), k = new Float64Array(n + 1);
  const air = filter(white(y.length, rng), [biquad('hp', 300, 0.6), biquad('lp', 5200, 0.6)]);
  let ph = 1, period = 1, amp = 1, cycle = 0, w = null;
  const newCycle = (t) => {
    const r = rough(t);
    cycle++;
    const odd = cycle % 2 ? 1 : 0, third = cycle % 3 === 0 ? 1 : 0;
    period = SR / max(12, f0(t)) * (1 + r * (0.05 * rng.gauss() + 0.09 * odd - 0.045) + (rng() < r * 0.12 ? rng.range(-0.3, 0.5) : 0));
    amp = max(0.05, 1 + r * (0.22 * rng.gauss() - 0.45 * odd - 0.25 * third));
    const Rd = clamp(3 * (1 - tense(t)), 0.5, 2.7), Ra = -0.01 + 0.048 * Rd, Rk = 0.224 + 0.118 * Rd, Rg = Rk / 4 * (0.5 + 1.2 * Rk) / (0.11 * Rd - Ra * (0.5 + 1.2 * Rk));
    const Tp = 1 / (2 * Rg), Te = Tp + Tp * Rk, eps = 1 / Ra, shift = exp(-eps * (1 - Te)), delta = 1 - shift;
    const upper = (Te - Tp) / 2 - ((1 / eps) * (shift - 1) + (1 - Te) * shift) / delta, om = PI / Tp, s = sin(om * Te);
    const alpha = Math.log(-PI * s * upper / (Tp * 2)) / (Tp / 2 - Te);
    w = { Te, eps, shift, delta, om, alpha, E0: -1 / (s * exp(alpha * Te)) };
  };
  for (let i = 0; i < y.length; i++) {
    const t = i / SR;
    if (i % 24 === 0) {
      const o = open(t);
      let prev = throat(0, o) ** 2;
      for (let j = 1; j < n; j++) { const a = throat(j / (n - 1), o) ** 2; k[j] = (prev - a) / (prev + a); prev = a; }
    }
    ph += 1 / period;
    if (ph >= 1) { ph -= 1; newCycle(t); }
    const g = ph > w.Te ? (-exp(-w.eps * (ph - w.Te)) + w.shift) / w.delta : w.E0 * exp(w.alpha * ph) * sin(w.om * ph);
    const lv = loud(t), src = lv * (g * amp * (1 - breath(t)) + air[i] * breath(t) * (0.55 + 0.45 * sin(TAU * ph)) * 3);
    let o = 0;
    for (let s = 0; s < 2; s++) {
      jr[0] = L[0] * 0.72 + src;
      jl[n] = R[n - 1] * -0.84;
      for (let j = 1; j < n; j++) { const q = k[j] * (R[j - 1] + L[j]); jr[j] = R[j - 1] - q; jl[j] = L[j] + q; }
      for (let j = 0; j < n; j++) { R[j] = jr[j] * 0.9985; L[j] = jl[j + 1] * 0.9985; }
      o += R[n - 1];
    }
    y[i] = o / 2;
  }
  return hp(y, 28);
}

// ================================================================ camadas contínuas

/** Dois canais com o mesmo desenho e ruídos diferentes; `width` 0 = mono, 1 = independentes. */
function stereo(name, make, width = 0.8) {
  const l = make(rngOf(`${name}.l`)), r = make(rngOf(`${name}.r`));
  const a = (1 + width) / 2, b = (1 - width) / 2;
  return [l.map((v, i) => v * a + r[i] * b), r.map((v, i) => v * a + l[i] * b)];
}

/** Ventilação distante: ar no duto, pás do exaustor e rede elétrica de 60 Hz. */
function ventilation(T, rng, { air = 420, ducts, fan = 14.5, blades = 5, hum = 0.05, fanGain = 0.09 }) {
  const n = secs(T), q = (f) => round(f * T) / T;
  const slow = wander(T, rng, 0.06, 0.4), flutter = wander(T, rng, 1.5, 6);
  const base = lp(noise(n, rng, 'pink', true), air, true, 0.6);
  const y = level(base, 0.1);
  for (const [f, Q, g] of ducts) { const d = level(bp(noise(n, rng, 'white', true), f, Q, true), g), w = wander(T, rng, 0.1, 0.7); each(d, (v, t) => v * (0.75 + 0.35 * w(t))); for (let i = 0; i < n; i++) y[i] += d[i]; }
  const wow = wander(T, rng, 0.05, 0.3), ph = [1, 2, 3, 4].map(() => rng() * TAU), hp0 = [1, 2, 3, 5].map(() => rng() * TAU), bf = q(fan * blades);
  return each(y, (v, t) => {
    let s = v * (1 + 0.22 * slow(t) + 0.08 * flutter(t));
    for (let h = 0; h < 4; h++) s += fanGain * sin(TAU * bf * (h + 1) * t + ph[h] + 0.9 * (h + 1) * wow(t)) / (h + 1) ** 1.4 * (0.7 + 0.3 * slow(t));
    [1, 2, 3, 5].forEach((h, i) => { s += hum * sin(TAU * 120 * h * t + hp0[i]) / h ** 1.2; });
    return s;
  });
}

const LAYERS = {
  room_floresta(T) {
    // Vento nas copas, que vem em ondas, e grilos espalhados longe, cada um no seu ritmo.
    const dry = stereo('room_floresta', (rng) => {
      const n = secs(T), w = wander(T, rng, 0.05, 0.2), fast = wander(T, rng, 0.6, 2.4), swell = (t) => 0.3 + 0.7 * clamp(0.5 + 0.6 * w(t % T)) ** 1.5;
      const low = level(lp(noise(n, rng, 'pink', true), 420, true), 0.09), leaves = level(bp(noise(n, rng, 'white', true), 3200, 0.7, true), 0.05);
      const y = each(low, (v, t, i) => v * swell(t) + leaves[i] * swell(t) ** 2 * (0.75 + 0.25 * fast(t)));
      for (let k = 0; k < 5; k++) {
        const f = rng.range(3900, 5200), every = T / round(T / rng.range(0.7, 1.4)), at = rng() * every, g = rng.range(0.0012, 0.004), on = wander(T, rng, 0.04, 0.12);
        for (let i = 0; i < n; i++) {
          const t = i / SR, u = (t + at) % every, pulse = u < 0.21 ? max(0, sin(PI * ((u / 0.035) % 1))) ** 2 : 0;      // seis batidas curtas e uma pausa
          if (pulse) y[i] += g * pulse * clamp(0.6 + on(t)) * sin(TAU * f * t);
        }
      }
      return y;
    }, 0.9);
    return dry;
  },
  room_backrooms(T) {
    // Escritório vazio: zumbido de reator de lâmpada por cima do ar-condicionado.
    const dry = stereo('room_backrooms', (rng) => {
      const y = ventilation(T, rng, { air: 300, ducts: [[96, 10, 0.025], [178, 16, 0.014]], fan: 9.1, blades: 5, hum: 0.03, fanGain: 0.014 });
      const w = wander(T, rng, 0.05, 0.25), ph = [0, 1, 2, 3, 4].map(() => rng() * TAU), buzz = level(bp(noise(y.length, rng, 'white', true), 5400, 3, true), 0.004);
      return each(y, (v, t, i) => {
        let s = 0; [4, 6, 8, 14, 20].forEach((h, k) => { s += sin(TAU * 60 * h * t + ph[k]) / (k + 1.5); });
        return v + (0.016 * s + buzz[i] * abs(sin(TAU * 60 * t))) * (0.8 + 0.3 * w(t));
      });
    }, 0.9);
    const rng = rngOf('room_backrooms.fx'), far = buf(T);
    for (let i = 0; i < 5; i++) mix(far, modal(metal(rng.log(300, 900), PLATE.slice(0, 7), rng, { t60: 0.18 }), 0.3, rng), rng() * T, rng.range(0.015, 0.04), true);      // reator estalando
    const wet = room(lp(far, 2400, true), hall(), { dry: 0.3, wet: 1.2, loop: true });
    return dry.map((d, c) => sum(d, wet[c]));
  },
  room_base(T) {
    const dry = stereo('room_base', (rng) => ventilation(T, rng, { air: 380, ducts: [[88, 9, 0.035], [131, 12, 0.03], [212, 14, 0.02], [342, 16, 0.012]], fan: 11.7, blades: 5, hum: 0.012, fanGain: 0.035 }));
    const rng = rngOf('room_base.fx'), far = buf(T);
    // Duto estalando com a temperatura.
    for (let i = 0; i < 7; i++) mix(far, modal(metal(rng.log(240, 700), PLATE.slice(0, 9), rng, { t60: 0.35 }), 0.5, rng), rng() * T, rng.range(0.02, 0.06), true);
    const wet = room(lp(far, 1500, true), hall(), { dry: 0.15, wet: 2, loop: true });
    return dry.map((d, c) => sum(d, wet[c]));
  },
  room_estacao(T) {
    // Mais oca e úmida: vento em galeria e um fio d'água ao longe.
    const dry = stereo('room_estacao', (rng) => {
      const y = ventilation(T, rng, { air: 260, ducts: [[63, 8, 0.05], [98, 14, 0.04], [147, 22, 0.03], [247, 26, 0.014]], fan: 7.3, blades: 6, hum: 0.006, fanGain: 0.018 });
      const w = wander(T, rng, 0.05, 0.25), gust = sweep(noise(y.length, rng, 'pink', true), (t) => 300 + 130 * w(t % T), 5, 'bp', true);
      return each(y, (v, t, i) => v + gust[i] * 0.55 * (0.5 + 0.5 * w(t)));
    }, 0.9);
    const rng = rngOf('room_estacao.fx'), w = wander(T, rng, 0.1, 0.5), far = water(T, rng, { density: (t) => 55 + 30 * w(t), radius: [1.1, 4.5], amp: 0.05 });
    for (let i = 0; i < 9; i++) mix(far, drop(rng, { r: rng.log(1.6, 4.5) }), rng() * T, rng.range(0.03, 0.1), true);
    const wet = room(lp(far, 3000, true), hall(), { dry: 0.1, wet: 1.1, loop: true });
    return dry.map((d, c) => sum(d, wet[c]));
  },
  room_reciclagem(T) {
    // Galpão com maquinário que ninguém desligou: motor, esteira batendo e corrente.
    const dry = stereo('room_reciclagem', (rng) => ventilation(T, rng, { air: 520, ducts: [[74, 7, 0.04], [118, 10, 0.035], [236, 18, 0.018]], fan: 14.8, blades: 4, hum: 0.022, fanGain: 0.05 }));
    const rng = rngOf('room_reciclagem.fx'), far = buf(T), beats = 16;
    for (let i = 0; i < beats; i++) {
      const at = (i + 0.02 * rng.gauss()) * T / beats, g = rng.range(0.7, 1);
      mix(far, thump(118, 74, 0.08, 0.5, { rng, click: 1 }), at, 0.13 * g, true);
      mix(far, modal(metal(310, PLATE.slice(0, 10), rng, { t60: 0.25, spread: 0.004 }), 0.4, rng), at + 0.03, 0.05 * g, true);
      for (let k = 0; k < 9; k++) mix(far, modal(metal(rng.log(900, 2600), BAR.slice(0, 3), rng, { t60: 0.07 }), 0.12, rng), at + 0.5 + k * 0.075 + rng() * 0.03, 0.05 * rng(), true);
    }
    const wet = room(lp(far, 1700, true), hall(), { dry: 0.2, wet: 0.9, loop: true });
    return dry.map((d, c) => sum(d, wet[c]));
  },

  drone(T) {
    const q = (f) => round(f * T) / T;
    const tones = [[36.71, 0.5], [36.98, 0.4], [55, 0.34], [73.42, 0.3], [73.9, 0.26], [77.78, 0.2], [110, 0.13], [116.5, 0.1], [155.6, 0.07], [207.6, 0.04]];
    const body = stereo('drone', (rng) => {
      const parts = tones.map(([f, a]) => ({ f: q(f), a, w: wander(T, rng, 0.04, 0.16, 4), ph: rng() * TAU }));
      const y = each(buf(T), (_, t) => { let s = 0; for (const p of parts) { const x = TAU * p.f * t + p.ph; s += p.a * (0.55 + 0.45 * p.w(t)) * (sin(x) + 0.3 * sin(2 * x) + 0.12 * sin(3 * x)); } return tanh(s * 0.9); });
      // Metal arcado: ruído por ressonadores de Q altíssimo, aparecendo e sumindo.
      const src = noise(y.length, rng, 'white', true);
      for (const f of [146.8, 220.5, 311.1, 466.2, 659.3, 932]) { const w = wander(T, rng, 0.05, 0.2, 4), d = level(bp(src, f * rng.range(0.995, 1.005), 90, true), 0.055 * (147 / f) ** 0.5); for (let i = 0; i < y.length; i++) y[i] += d[i] * max(0, w(i / SR)) ** 1.5 * 2.2; }
      const low = lp(noise(y.length, rng, 'brown', true), 90, true), w = wander(T, rng, 0.06, 0.2);
      return each(y, (v, t, i) => v * 0.5 + low[i] * 0.5 * (0.6 + 0.4 * w(t)));
    }, 0.6);
    return room(body, hall(), { dry: 0.75, wet: 0.5, loop: true });
  },

  flooded(T) {
    // Água batendo na borda, gorgolejo e pingos, tudo dentro do corredor de concreto.
    const dry = stereo('flooded', (rng) => {
      const lap = wander(T, rng, 0.18, 0.5), chop = wander(T, rng, 0.8, 2.2), swell = (t) => clamp(0.35 + 0.5 * lap(t) + 0.25 * chop(t)) ** 1.6;
      const y = water(T, rng, { density: (t) => 50 + 460 * swell(t), radius: [0.9, 8], amp: 0.42 });
      const wash = sweep(noise(y.length, rng, 'pink', true), (t) => 420 + 520 * swell(t % T), 0.8, 'bp', true), low = lp(noise(y.length, rng, 'brown', true), 160, true);
      const spray = filter(noise(y.length, rng, 'white', true), [biquad('hp', 1800), biquad('lp', 6500)], true);
      return each(y, (v, t, i) => v * 0.8 + wash[i] * (0.1 + 0.6 * swell(t)) + spray[i] * 0.035 * swell(t) ** 2 + low[i] * 0.16);
    }, 0.85);
    const rng = rngOf('flooded.fx'), drips = buf(T);
    for (let i = 0; i < 17; i++) mix(drips, drop(rng, { r: rng.log(1.5, 5), splash: 0.3 }), rng() * T, rng.range(0.08, 0.4), true);
    const a = room(dry, corridor(), { dry: 0.7, wet: 0.5, loop: true }), b = room(drips, corridor(), { dry: 0.35, wet: 0.9, loop: true });
    return a.map((x, c) => sum(x, b[c]));
  },

  underwater(T) {
    return stereo('underwater', (rng) => {
      const n = secs(T), q = (f) => round(f * T) / T, swell = wander(T, rng, 0.08, 0.35), slow = wander(T, rng, 0.06, 0.2);
      const rumble = sweep(noise(n, rng, 'brown', true), (t) => 210 + 90 * swell(t % T), 0.7, 'lp', true);
      const flow = sweep(noise(n, rng, 'pink', true), (t) => 330 + 150 * slow(t % T), 2.2, 'bp', true);
      const y = each(rumble, (v, t, i) => v * (0.8 + 0.3 * swell(t)) + flow[i] * 0.45 * (0.6 + 0.4 * slow(t)) + 0.05 * sin(TAU * q(47) * t + swell(t)) + 0.03 * sin(TAU * q(94.5) * t));
      // Grupos de bolhas subindo.
      for (let g = 0; g < 6; g++) {
        const at = rng() * T, count = floor(rng.range(6, 22));
        const b = buf(1.6);
        let t = 0;
        for (let i = 0; i < count; i++) { bubble(b, t, rng.log(3.5, 13), rng.range(0.03, 0.12), rng.range(0.01, 0.05), false); t += rng.range(0.02, 0.11); if (t > 1.4) break; }
        mix(y, lp(b, 1100), at, 1, true);
      }
      return lp(y, 1400, true);
    }, 0.75);
  },

  // -------------------------------------------------------------- música: 128 bpm, 8 compassos = 15 s

  tension(T) {
    const beat = T / 32, rng = rngOf('tension'), low = buf(T), str = [buf(T), buf(T)], tick = buf(T);
    // Pulso surdo em colcheias, com o tempo forte marcado.
    for (let i = 0; i < 64; i++) {
      if (i % 8 === 7) continue;
      const g = i % 8 === 0 ? 1 : i % 2 === 0 ? 0.62 : 0.4;
      mix(low, thump(82, 46, 0.085, 0.4, { drop: 0.02, rng, click: 0.25 }), i * beat / 2, 0.5 * g, true);
    }
    // Cordas em trêmulo: segundas e trítonos em volta do ré.
    const chords = [[146.8, 155.6, 220], [146.8, 155.6, 207.7], [138.6, 155.6, 220], [146.8, 164.8, 233.1]];
    chords.forEach((c, k) => c.forEach((f, v) => [0, 1].forEach((ch) => {
      const len = beat * 8, r = rngOf(`tension.${k}.${v}.${ch}`), env = (t) => ramp(t, 0, len * 0.55) * (1 - ramp(t, len * 0.85, len * 1.15));
      mix(str[ch], strings(f, len * 1.2, r, { voices: 5, bright: 900, env, trem: 0.75, bow: 0.1 }), k * len, 0.2, true);
    })));
    for (let i = 0; i < 64; i++) mix(tick, modal(metal(2350, BAR.slice(0, 3), rng, { t60: 0.05 }), 0.12, rng, { attack: 0.0003 }), (i + (i % 2 ? 0.06 : 0)) * beat / 2, i % 4 === 2 ? 0.05 : 0.022, true);
    const s = room(str, hall(), { dry: 0.6, wet: 0.5, loop: true }), l = room(low, corridor(), { dry: 1, wet: 0.16, loop: true }), k = room(tick, hall(), { dry: 0.6, wet: 0.8, loop: true });
    return s.map((x, c) => sum(x, l[c], k[c]));
  },

  chase(T) {
    const beat = T / 32, s16 = beat / 4, rng = rngOf('chase'), drums = buf(T), hits = buf(T), str = [buf(T), buf(T)], scream = [buf(T), buf(T)];
    const skin = (f, g, at) => {
      mix(drums, sum(thump(f * 2.1, f, 0.1, 0.6, { drop: 0.02, rng, click: 1.4 }), each(modal([1.59, 2.14, 2.65].map((r) => ({ f: f * r, t60: 0.22, a: 0.3 })), 0.4, rng), (v) => v)), at, g, true);
      mix(drums, burst(rng, 0.09, 0.012, [biquad('bp', 1700, 0.7)]), at, g * 1.6, true);
    };
    const groove = 'X..x..X.x..xX.x.', fill = 'X.xXx.XxX.xXXxXX';
    for (let bar = 0; bar < 8; bar++) for (let i = 0; i < 16; i++) {
      const c = (bar % 4 === 3 ? fill : groove)[i];
      if (c !== '.') skin(c === 'X' ? 62 : 88 + (i % 3) * 9, (c === 'X' ? 0.8 : 0.45) * rng.range(0.88, 1.05), (bar * 16 + i) * s16);
    }
    // Baixo de cordas em colcheias.
    const D = 73.42, line = [D, D, D, 77.78, D, D, 103.83, 98, D, D, D, 77.78, 69.3, 69.3, 77.78, 82.41];
    for (let i = 0; i < 64; i++) [0, 1].forEach((ch) => {
      const r = rngOf(`chase.${i % 16}.${ch}`), acc = i % 8 === 0 || i % 8 === 3 || i % 8 === 6 ? 1 : 0.7;
      mix(str[ch], strings(line[i % 16], 0.42, r, { voices: 4, bright: 2300 * acc, env: (t) => (1 - exp(-t / 0.006)) * exp(-t / 0.13), bow: 0.35 }), i * beat / 2, 0.5 * acc, true);
    });
    // Chapa de aço no compasso e guincho de arco subindo no fim da frase.
    for (const [bar, g] of [[0, 1], [2, 0.6], [4, 1], [6, 0.6], [7.5, 0.7], [7.75, 0.8]]) mix(hits, modal(metal(171, PLATE, rng, { t60: 1.5, tilt: 0.35 }), 1.8, rng), bar * beat * 4, 0.075 * g, true);
    for (const [bar, f] of [[2, 622], [6, 740]]) [0, 1].forEach((ch) => {
      const len = beat * 8, r = rngOf(`chase.scream.${bar}.${ch}`);
      for (const m of [1, 1.059, 1.414]) mix(scream[ch], strings((t) => f * m * 2 ** (0.5 * (t / len) ** 2), len, r, { voices: 3, spread: 0.012, bright: 3600, env: (t) => ramp(t, 0, len * 0.9) ** 1.6 * (1 - ramp(t, len * 0.96, len)), trem: 0.6, bow: 0.25 }), bar * beat * 4, 0.1, true);
    });
    // Volume de cada naipe dentro da mistura.
    level(drive(drums, 1.5), 0.2); level(hits, 0.05); str.forEach((x) => level(x, 0.15)); scream.forEach((x) => level(x, 0.045));
    const a = room(drums, corridor(), { dry: 0.9, wet: 0.2, loop: true }), b = room(str, corridor(), { dry: 0.55, wet: 0.16, loop: true });
    const c = room(hits, hall(), { dry: 0.8, wet: 0.7, loop: true }), d = room(scream, hall(), { dry: 0.6, wet: 0.5, loop: true });
    return a.map((x, i) => sum(x, b[i], c[i], d[i]));
  },

  /**
   * Mako: ritmo de Risset. Quatro andamentos em oitavas dobram de velocidade ao longo do loop enquanto
   * trocam de volume, então ele acelera sem parar e mesmo assim emenda no começo.
   */
  makoTheme(T) {
    const M = 8, low = buf(T), str = [buf(T), buf(T)], rng = rngOf('mako');
    for (const k of [-1, 0, 1, 2]) {
      const total = 2 ** k * M;
      for (let n = 0; n < total; n++) {
        const t = T * Math.log2(1 + n / total), pos = (k + 1 + t / T) / 4, g = sin(PI * pos) ** 2, strong = n % 2 === 0;
        if (g < 0.01) continue;
        const speed = 2 ** (k + t / T), len = clamp(0.62 / speed, 0.16, 0.8);
        mix(low, thump(strong ? 118 : 92, strong ? 49 : 41, 0.05 + 0.1 * len, 0.9, { drop: 0.018, rng, click: 0.7 }), t, g * (strong ? 0.9 : 0.6), true);
        [0, 1].forEach((ch) => {
          const r = rngOf(`mako.${k}.${n}.${ch}`), env = (x) => (1 - exp(-x / 0.012)) * exp(-x / (0.45 * len));
          for (const m of [1, 2, 2.03]) mix(str[ch], strings((strong ? 73.42 : 51.91) * m, len * 2.4, r, { voices: 4, bright: 1300, env, bow: 0.3 }), t, g * 0.34 / m ** 0.6, true);
        });
      }
    }
    // Massa d'água crescendo por baixo e um glissando de Shepard lento.
    const bed = stereo('mako.bed', (r) => {
      const w = wander(T, r, 0.2, 0.6), n = lp(noise(secs(T), r, 'brown', true), 120, true), turns = round(32.7 * T / Math.LN2);      // voltas inteiras: cada oitava termina onde a seguinte começa
      return each(n, (v, t) => {
        let s = v * (0.35 + 0.25 * w(t));
        for (let o = 0; o < 5; o++) { const p = (o + t / T) / 5; s += 0.045 * sin(PI * p) ** 2 * sin(TAU * turns * 2 ** o * (2 ** (t / T) - 1)); }
        return s;
      });
    }, 0.5);
    level(drive(low, 1.6), 0.2); str.forEach((x) => level(x, 0.17));
    const a = room(low, corridor(), { dry: 0.9, wet: 0.22, loop: true }), b = room(str, hall(), { dry: 0.7, wet: 0.35, loop: true });
    return a.map((x, c) => sum(x, b[c], bed[c]));
  },

  monsterBreath(T) {
    const y = buf(T), rng = rngOf('breath');
    for (let c = 0; c < 3; c++) {
      const at = c * T / 3, inn = rng.range(1.05, 1.25), out = rng.range(1.5, 1.8), len = 3.4, start = inn + 0.12;
      const loud = (t) => 0.55 * ramp(t, 0, inn * 0.7) * (1 - ramp(t, inn * 0.75, inn)) + ramp(t, start, start + 0.22) * (1 - ramp(t, start + out * 0.35, start + out)) * (1 + 0.12 * sin(TAU * 7 * t));
      const v = voice({
        seconds: len, n: 84, rng, loud,
        f0: (t) => (t < start ? 40 : 46 - 12 * ramp(t, start, start + out)),
        open: (t) => (t < start ? 0.18 + 0.12 * ramp(t, 0, inn) : 0.5 - 0.3 * ramp(t, start, start + out)),
        breath: (t) => (t < start ? 0.985 : 0.8 + 0.12 * ramp(t, start + 0.3, start + out)),
        tense: () => 0.55, rough: () => 0.8,
      });
      mix(y, v, at, 1, true);
    }
    return [filter(drive(unit(filter(y, [biquad('peak', 190, 0.8, 7)], true)), 1.8), [biquad('hs', 1300, 0.6, -13), biquad('lp', 7000)], true)];
  },
};

// ================================================================ sons curtos

function growl(i) {
  const rng = rngOf(`growl.${i}`), T = [2.3, 1.7, 2.9][i], peak = [0.35, 0.22, 0.6][i], base = [47, 58, 40][i];
  const loud = (t) => ramp(t, 0, peak * T) ** 1.3 * (1 - ramp(t, T * 0.62, T * 0.97)), wob = wander(T, rng, 1.2, 4), surge = (t) => loud(t) * (0.78 + 0.32 * wob(t));
  const main = voice({
    seconds: T, n: 80, rng, loud: surge, tense: (t) => 0.42 + 0.25 * surge(t), rough: (t) => 0.75 + 0.15 * wob(t), breath: (t) => 0.16 + 0.2 * ramp(t, T * 0.55, T),
    f0: (t) => base * (0.8 + 0.42 * loud(t) + 0.12 * wob(t)), open: (t) => clamp(0.1 + 0.42 * loud(t) + 0.16 * wob(t)),
  });
  const under = voice({ seconds: T, n: 96, rng, loud: surge, tense: () => 0.4, rough: () => 0.95, breath: () => 0.35, f0: (t) => base * 0.52 * (0.9 + 0.25 * loud(t)), open: (t) => 0.1 + 0.3 * loud(t) });
  const y = sum(level(main, 0.2), level(under, 0.13));
  // Pregas falsas: tremor grosso por cima dos dois.
  let ph = 0;
  each(y, (v, t) => { ph += (24 + 7 * wob(t) + 5 * loud(t)) * TAU / SR; return v * (1 - 0.45 * (0.5 + 0.5 * cos(ph)) ** 2); });
  const out = drive(unit(filter(y, [biquad('ls', 130, 0.7, 4), biquad('peak', 420, 1, 3)])), 2.4);
  return fades(filter(out, [biquad('hs', 1500, 0.6, -13), biquad('lp', 8000)]), 0.01, 0.12);
}

function roar(i) {
  const rng = rngOf(`roar.${i}`), T = [2.7, 2.2][i], top = [138, 168][i];
  const f0 = curve(i ? [[0, 82], [0.25, top], [0.9, top * 0.92], [1.5, 96], [T, 52]] : [[0, 62], [0.35, top * 0.8], [0.8, top], [1.7, 104], [T, 44]]);
  const loud = curve([[0, 0], [0.07, 0.5], [0.4, 1], [T * 0.6, 0.85], [T * 0.97, 0]]), open = curve([[0, 0.1], [0.35, 0.95], [T * 0.6, 0.85], [T, 0.15]]);
  const wob = wander(T, rng, 3, 9);
  const make = (mult, n, rough, breath) => voice({ seconds: T, n, rng, loud, open, f0: (t) => f0(t) * mult * (1 + 0.035 * wob(t)), tense: () => 0.82, rough: () => rough, breath: () => breath });
  const y = sum(level(make(1, 74, 0.34, 0.12), 0.24), level(make(0.5, 88, 0.85, 0.2), 0.17), level(make(1.27, 64, 0.7, 0.18), 0.08));
  const blast = sweep(white(y.length, rng), (t) => 500 + 1500 * open(t), 0.7);
  let ph = 0;
  each(y, (v, t, k) => { ph += (31 + 6 * wob(t)) * TAU / SR; return (v + blast[k] * 0.06 * loud(t)) * (1 - 0.35 * (0.5 + 0.5 * cos(ph)) ** 2); });
  const hot = drive(unit(filter(y, [biquad('ls', 120, 0.7, 5), biquad('peak', 700, 0.9, 4), biquad('peak', 2300, 1.2, 3)])), 3.2);
  return room(filter(hot, [biquad('hs', 2200, 0.6, -9), biquad('lp', 9500)]), corridor(), { dry: 1, wet: 0.16, tail: 0.9 }).reduce((a, b) => each(a, (v, _, k) => (v + b[k]) / 2));
}

function monsterStep(i) {
  const rng = rngOf(`step.${i}`), y = buf(0.62), f = [50, 46, 54, 48][i];
  mix(y, thump(f * 2.1, f, 0.085, 0.5, { drop: 0.016, rng, click: 1 }), 0, 0.9);
  mix(y, burst(rng, 0.25, 0.04, [biquad('lp', 380), biquad('hp', 90)], 0.002), 0, 3);
  mix(y, burst(rng, 0.06, 0.009, [biquad('bp', rng.range(700, 1300), 0.8)]), 0.002, 2.2);        // palma no concreto
  mix(y, thump(f * 1.5, f * 0.9, 0.06, 0.4, { drop: 0.02, rng, click: 0.4 }), rng.range(0.045, 0.075), 0.45);   // nós dos dedos
  for (let k = 0; k < 26; k++) mix(y, burst(rng, 0.012, 0.0022, [biquad('bp', rng.log(2200, 6500), 2.5)]), 0.01 + rng() ** 1.7 * 0.2, 0.16 * rng());   // areia
  return fades(warm(unit(y), 2.2), 0, 0.08);
}

/** Estrutura rangendo ao longe: atrito em soluços que, às vezes, engata em um tom e geme. */
function groan(i) {
  const rng = rngOf(`groan.${i}`), T = [3.4, 2.6, 4.2, 3][i], n = secs(T), src = new Float64Array(n), moan = wander(T, rng, 0.3, 1.2, 4), grip = wander(T, rng, 0.6, 2.5, 5);
  const force = curve([[0, 0], [T * rng.range(0.2, 0.45), 1], [T * 0.75, 0.6], [T, 0]]), pitch = [92, 138, 64, 178][i];
  let ph = 0, amp = 1;
  for (let k = 0; k < n; k++) {
    const t = k / SR, lock = smooth(0.5 + 1.1 * grip(t)), rate = lerp(rng.range(15, 34), pitch * 2 ** (0.42 * moan(t) + 0.3 * force(t) - 0.2), lock);
    ph += rate / SR;
    if (ph >= 1) { ph -= 1; amp = rng.range(0.35, 1); src[k] += 3 * amp * force(t) * (1 - 0.6 * lock); }
    src[k] += (ph * 2 - 1) * 0.28 * amp * lock * force(t) + (rng() - 0.5) * 0.05 * force(t);
  }
  const y = new Float64Array(n);
  for (const m of metal(pitch * 1.02, PLATE.slice(0, 14), rng, { t60: 1, tilt: 0.45, spread: 0.05 })) mix(y, bp(src, m.f, m.f * m.t60 / 12), 0, m.a);
  mix(unit(y), unit(filter(src, [biquad('lp', pitch * 7, 0.7), biquad('hp', pitch * 0.8)])), 0, 0.7);        // o gemido em si, que escorrega de tom
  return room(lp(unit(y), 2100), hall(), { dry: 0.25, wet: 0.9, tail: 2.4 }).reduce((a, b) => each(a, (v, _, k) => (v + b[k]) / 2));
}

function pipe(i) {
  const rng = rngOf(`pipe.${i}`), y = buf(2.2), f = [212, 318, 171][i], times = [[0, 0.31, 0.45], [0, 0.16], [0, 0.52, 0.71, 1.18]][i];
  const modes = metal(f, BAR, rng, { t60: 0.85, tilt: 0.5, spread: 0.015 });
  for (const t of times) {
    const hard = rng.range(0.55, 1);
    mix(y, lp(modal(modes.map((m) => ({ ...m, a: m.a * rng.range(0.6, 1.1) })), 1.4, rng, { attack: 0.0008 }), 1400 + 2200 * hard), t, hard);
    mix(y, thump(150, 95, 0.03, 0.15, { rng, click: 0.6 }), t, hard * 0.6);
  }
  return room(lp(y, 2600), hall(), { dry: 0.8, wet: 0.4, tail: 1.8 }).reduce((a, b) => each(a, (v, _, k) => (v + b[k]) / 2));
}

function drip(i) {
  const rng = rngOf(`drip.${i}`);
  return room(drop(rng, { r: [1.7, 2.4, 3.3, 2, 4.4][i], splash: 0.35 }), corridor(), { dry: 0.7, wet: 0.45, tail: 1 }).reduce((a, b) => each(a, (v, _, k) => (v + b[k]) / 2));
}

/** Lâmpada morrendo: arco em 120 Hz que corta e volta, com o tinido do vidro a cada partida. */
function lamp(i) {
  const rng = rngOf(`lamp.${i}`), T = [1.5, 2.3, 1.1][i], n = secs(T), gate = new Float64Array(n), y = buf(T);
  let t = 0.02, on = true;
  while (t < T - 0.15) {
    const len = on ? rng.log(0.04, i === 1 ? 0.9 : 0.3) : rng.log(0.02, 0.22);
    if (on) {
      mix(gate, new Float64Array(secs(len)).fill(rng.range(0.6, 1)), t);
      mix(y, modal([{ f: 2140, t60: 0.09, a: 0.5 }, { f: 3710, t60: 0.06, a: 0.4 }, { f: 5330, t60: 0.05, a: 0.3 }, { f: 7900, t60: 0.03, a: 0.2 }], 0.15, rng, { attack: 0.0002 }), t, rng.range(0.15, 0.4));
    }
    t += len; on = !on;
  }
  let g = 0;
  const hiss = hp(white(n, rng), 1800);
  const buzz = each(buf(T), (_, s, k) => {
    g += (gate[k] - g) * 0.012;
    const w = sin(TAU * 60 * s), arc = abs(w) ** 6;
    return g * (0.55 * tanh(9 * w) * (1 - 0.7 * abs(w)) + 0.4 * arc * hiss[k] + 0.25 * sin(TAU * 120 * s));
  });
  const y2 = sum(y, filter(buzz, [biquad('hp', 110), biquad('peak', 1150, 1.5, 6), biquad('lp', 6500)]));
  return fades(y2, 0.004, 0.08);
}

const SHOTS = {
  growl, roar, monsterStep, groan, pipe, drip, lamp,

  /** Pega-pega: a palmada e, em seguida, a brasa que toma conta de quem foi pego. */
  tagged(i) {
    const T = 1.5, rng = rngOf(`tagged.${i}`), y = buf(T), lit = 0.07, flame = wander(T, rng, 6, 18);
    mix(y, burst(rng, 0.12, 0.011, [biquad('bp', [1250, 1050][i], 0.7)]), 0, 2.6);
    mix(y, burst(rng, 0.2, 0.03, [biquad('lp', 420), biquad('hp', 90)]), 0, 2.4);
    mix(y, thump(170, 78, 0.05, 0.25, { rng, click: 1 }), 0, 0.8);
    const env = (t) => (1 - exp(-max(0, t - lit) / 0.09)) * exp(-max(0, t - lit) / 0.33);
    const whoosh = sweep(noise(secs(T), rng, 'pink'), (t) => 260 + 2100 * exp(-(((t - lit - 0.2) / 0.22) ** 2)) + 200 * flame(t), 1.1);
    const body = lp(noise(secs(T), rng, 'brown'), 300);
    each(y, (v, t, k) => v + env(t) * (1 + 0.35 * flame(t)) * (whoosh[k] * 1.5 + body[k] * 0.9));
    for (let k = 0; k < 46; k++) { const t = lit + 0.05 + rng() ** 1.5 * 1.1; mix(y, burst(rng, 0.02, rng.log(0.0006, 0.004), [biquad('bp', rng.log(1500, 7500), 1.6)]), t, 1.6 * rng() ** 2 * exp(-(t - lit) / 0.6)); }
    return fades(warm(unit(y), 1.7, 0.2), 0, 0.25);
  },

  heartbeat() {
    const rng = rngOf('heart'), y = buf(0.62);
    mix(y, thump(74, 43, 0.075, 0.4, { drop: 0.03, rng, click: 0.5 }), 0, 1);
    mix(y, burst(rng, 0.14, 0.03, [biquad('bp', 135, 1.1)], 0.004), 0, 5);
    mix(y, thump(86, 52, 0.05, 0.3, { drop: 0.022, rng, click: 0.35 }), 0.235, 0.66);
    mix(y, burst(rng, 0.1, 0.02, [biquad('bp', 180, 1.2)], 0.003), 0.235, 3.2);
    // A saturação cria harmônicos: sem eles o coração some em alto-falante de notebook.
    return fades(filter(warm(unit(y), 3.4, 0.6), [biquad('peak', 170, 0.8, 5), biquad('lp', 900)]), 0, 0.12);
  },

  sonar() {
    const T = 6.5, rng = rngOf('sonar'), y = buf(T), ping = (f, dec, g, at, cut) => {
      let ph = 0, pm = 0;
      const p = each(buf(T), (_, t) => {
        ph += TAU * f * (1 - 0.018 * (1 - exp(-t * 1.6))) / SR; pm += TAU * f * 2.003 / SR;
        const e = exp(-t / dec) * (1 - exp(-t / 0.006));
        return e * (sin(ph + 0.9 * exp(-t * 5) * sin(pm)) + 0.35 * exp(-t * 1.4) * sin(2.005 * ph) + 0.13 * exp(-t * 3) * sin(3.01 * ph));
      });
      mix(y, lp(p, cut), at, g);
    };
    ping(311, 1.5, 0.62, 0, 6000); ping(311, 1, 0.24, 0.62, 1500); ping(311, 0.9, 0.13, 1.31, 900); ping(311, 0.8, 0.07, 2.1, 650);
    ping(155.5, 1.9, 0.3, 0, 2000);
    mix(y, thump(96, 36, 0.62, 2.6, { drop: 0.07, rng, click: 0.5 }), 0, 0.75);
    mix(y, each(sweep(white(secs(2.6), rng), (t) => 180 + 2600 * exp(-t * 2.4), 1.8), (v, t) => v * ramp(t, 0, 0.12) * exp(-t / 0.7)), 0.02, 0.5);
    return room(y, hall(), { dry: 0.75, wet: 0.3, tail: 0.6 });
  },

  omen() {
    // O sorteio do monstro: metal engolido de trás para a frente até uma batida funda.
    const T = 2.4, rng = rngOf('omen'), sw = modal(metal(117, PLATE, rng, { t60: 3.4, tilt: 0.3 }), 1.5, rng).reverse(), y = buf(T);
    mix(y, each(lp(sw, 3800), (v, t) => v * ramp(t, 0, 1.4)), 0, 0.3);
    mix(y, thump(120, 34, 0.55, 0.9, { drop: 0.05, rng, click: 1 }), 1.5, 1.2);
    mix(y, modal(metal(58, PLATE, rng, { t60: 1.8, tilt: 0.7 }), 0.9, rng), 1.5, 0.22);
    const s = strings(77.78, 0.9, rng, { bright: 700, env: (t) => (1 - exp(-t / 0.03)) * exp(-t / 0.5) });
    mix(y, s, 1.5, 0.35);
    return room(y, hall(), { dry: 1, wet: 0.32, tail: 2 });
  },

  makoWake() {
    const T = 2.4, rng = rngOf('makoWake'), y = buf(T);
    for (const m of [1, 1.059, 1.5, 2.12]) mix(y, strings((t) => 55 * m * (1 + 0.06 * ramp(t, 0, 1.1)), T, rng, { voices: 5, bright: 1500, env: (t) => ramp(t, 0, 1.05) ** 2 * exp(-max(0, t - 1.05) / 0.35), bow: 0.2 }), 0, 0.3);
    mix(y, each(sweep(noise(secs(T), rng, 'pink'), (t) => 150 + 900 * ramp(t, 0, 1.1), 1, 'lp'), (v, t) => v * ramp(t, 0, 1.05) ** 2 * exp(-max(0, t - 1.05) / 0.4)), 0, 1.3);
    mix(y, thump(110, 34, 0.5, 1.2, { drop: 0.05, rng, click: 0.8 }), 1.08, 1);
    mix(y, water(1.1, rng, { density: () => 170, radius: [3, 14], amp: 0.3, loop: false }), 1.1, 1);
    return room(drive(y, 1.2), corridor(), { dry: 0.85, wet: 0.25, tail: 1 });
  },

  makoHit() {
    const rng = rngOf('makoHit'), y = buf(1.9);
    mix(y, thump(150, 36, 0.24, 1.2, { drop: 0.035, rng, click: 1 }), 0, 1.1);
    mix(y, each(sweep(white(secs(1.6), rng), (t) => 260 + 5200 * exp(-t * 7), 0.7, 'lp'), (v, t) => v * (1 - exp(-t / 0.004)) * exp(-t / 0.26)), 0, 0.75);
    // Mandíbula: duas mordidas de estalos secos.
    for (const at of [0.035, 0.2]) {
      mix(y, modal(metal(640, [1, 1.7, 2.6, 3.9, 5.2], rng, { t60: 0.05, tilt: 0.3 }), 0.12, rng, { attack: 0.0003 }), at, 0.42);
      for (let k = 0; k < 9; k++) mix(y, burst(rng, 0.02, 0.003, [biquad('bp', rng.log(700, 3800), 2)]), at + rng() * 0.05, rng.range(0.4, 1));
    }
    mix(y, voice({ seconds: 1.3, n: 104, rng, f0: (t) => 52 - 16 * t, loud: (t) => ramp(t, 0, 0.08) * exp(-t / 0.4) * (1 - ramp(t, 0.9, 1.28)), open: (t) => 0.7 - 0.4 * t, tense: () => 0.75, rough: () => 0.95, breath: () => 0.3 }), 0.03, 0.35);
    mix(y, water(1.3, rng, { density: (t) => 420 * exp(-t * 2), radius: [2, 13], amp: 0.5, loop: false }), 0.2, 0.9);
    return fades(drive(unit(y), 1.9), 0, 0.3);
  },
};

// ================================================================ masterização e arquivos

const K1 = [1.53512485958697, -2.69169618940638, 1.19839281085285, 1, -1.69065929318241, 0.73248077421585];
const K2 = [1, -2, 1, 1, -1.99004745483398, 0.99007225036621];
/** Volume percebido (BS.1770): integrado com corte para loops, maior trecho de 400 ms para sons curtos. */
function loudness(chs, momentary) {
  const w = chs.map((c) => filter(c.length < SR * 0.4 ? sum(c, buf(0.4)) : c, [K1, K2])), n = w[0].length, B = secs(0.4), H = secs(0.1), e = [];
  for (let o = 0; o + B <= n; o += H) { let s = 0; for (const c of w) for (let i = o; i < o + B; i++) s += c[i] * c[i]; e.push(s / B); }
  if (chs.length === 1) e.forEach((_, i) => { e[i] *= 2; });         // mono sai pelos dois lados
  const L = (x) => -0.691 + 10 * Math.log10(x + 1e-12), avg = (a) => a.reduce((s, x) => s + x, 0) / (a.length || 1);
  if (momentary) return L(max(...e));
  const g1 = e.filter((x) => L(x) > -70), gate = L(avg(g1)) - 10;
  return L(avg(g1.filter((x) => L(x) > gate)));
}
/** Limitador com antecipação de 3 ms; circular nos loops. */
function limit(chs, ceiling, loop) {
  const n = chs[0].length, W = 145, need = new Float64Array(n);
  for (let i = 0; i < n; i++) { let p = 0; for (const c of chs) p = max(p, abs(c[i])); need[i] = p > ceiling ? ceiling / p : 1; }
  if (!need.some((v) => v < 1)) return;
  const at = (i) => (loop ? need[(i % n + n) % n] : need[clamp(i, 0, n - 1)]), low = new Float64Array(n + 2 * W), q = [];
  for (let i = -2 * W; i < n + 2 * W; i++) {                         // mínimo móvel
    while (q.length && at(q.at(-1)) >= at(i)) q.pop();
    q.push(i);
    while (q[0] <= i - W) q.shift();
    if (i >= -W && i < n + W) low[i + W] = at(q[0]);
  }
  let s = 0;
  for (let i = 0; i < W; i++) s += low[i + 1];
  for (let i = 0; i < n; i++) {                                      // média do mínimo: ganho sem degrau
    const g = s / W;
    for (const c of chs) c[i] *= g;
    s += low[i + 1 + W] - low[i + 1];
  }
}
function master(chs, { lufs, peak = -1.5, loop }) {
  chs = chs.map((c) => hp(c, 22, loop));
  for (let pass = 0; pass < 2; pass++) {
    const k = db(lufs - loudness(chs, !loop));
    chs.forEach((c) => each(c, (v) => v * k));
    limit(chs, db(peak), loop);
  }
  return chs;
}

const tmp = mkdtempSync(join(tmpdir(), 'gilla-amb-'));
function encode(path, chs, quality) {
  const n = chs[0].length, c = chs.length, wav = Buffer.alloc(44 + n * c * 4);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * c * 4, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(3, 20); wav.writeUInt16LE(c, 22);
  wav.writeUInt32LE(SR, 24); wav.writeUInt32LE(SR * c * 4, 28); wav.writeUInt16LE(c * 4, 32); wav.writeUInt16LE(32, 34); wav.write('data', 36); wav.writeUInt32LE(n * c * 4, 40);
  for (let i = 0; i < n; i++) for (let k = 0; k < c; k++) wav.writeFloatLE(chs[k][i], 44 + (i * c + k) * 4);
  const file = join(tmp, 'x.wav');
  writeFileSync(file, wav);
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-map_metadata', '-1', '-c:a', 'libvorbis', '-q:a', String(quality), '-fflags', '+bitexact', '-flags:a', '+bitexact', join(ROOT, path)]);
  if (r.status !== 0) throw new Error(`ffmpeg: ${r.stderr || r.error}`);
}
function decode(path) {
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=channels', '-of', 'csv=p=0', join(ROOT, path)]);
  const c = Number(probe.stdout.toString()), r = spawnSync('ffmpeg', ['-v', 'error', '-i', join(ROOT, path), '-f', 'f32le', '-'], { maxBuffer: 1 << 28 });
  const f = new Float32Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.length >> 2), n = f.length / c;
  return Array.from({ length: c }, (_, k) => Float64Array.from({ length: n }, (_, i) => f[i * c + k]));
}

// Volume de cada um, em LUFS; o equilíbrio final fica no gain da tabela.
const LUFS = { room_floresta: -26, room_backrooms: -26, room_base: -26, room_estacao: -26, room_reciclagem: -26, drone: -24, flooded: -24, underwater: -23, tension: -20, chase: -17, makoTheme: -17, monsterBreath: -22,
  monsterStep: -18, growl: -15, roar: -12, tagged: -15, makoWake: -15, makoHit: -13, sonar: -15, heartbeat: -19, omen: -15, groan: -20, pipe: -21, drip: -25, lamp: -24 };
const QUALITY = { room_floresta: 3, room_backrooms: 3, room_base: 2, room_estacao: 3, room_reciclagem: 3, drone: 2, flooded: 4, underwater: 2, tension: 4, chase: 5, makoTheme: 4 };

const MUSIC = new Set(['tension', 'chase', 'makoTheme']);

function render(name) {
  const def = AMBIENCE[name];
  if (def.loop) {
    const [start, end] = def.loop, chs = master(LAYERS[name](end - start), { lufs: LUFS[name], loop: true });
    const pad = secs(start), n = chs[0].length;
    // O ruído do codec pode diferir dos dois lados da emenda. Nas camadas sem compasso dá para girar
    // o loop até a emenda cair em um ponto limpo.
    for (const turn of MUSIC.has(name) ? [0] : [0, 0.31, 0.57, 0.13, 0.79, 0.43, 0.91]) {
      const shift = round(turn * n);
      // A sobra de cada lado é a continuação do próprio loop.
      encode(def.files[0], chs.map((c) => Float64Array.from({ length: n + 2 * pad }, (_, i) => c[(i - pad + shift + n) % n])), QUALITY[name] ?? 4);
      if (decode(def.files[0]).every((c) => { const s = seam(c, def.loop); return s.mismatch < -60 || s.percentile < 85; })) break;
    }
    return;
  }
  def.files.forEach((path, i) => {
    const y = SHOTS[name](i);
    encode(path, master(Array.isArray(y) ? y : [y], { lufs: LUFS[name], loop: false }), 4);
  });
}

/** Salto na emenda comparado com os saltos normais do próprio som (percentil da 2ª diferença). */
function seam(x, [start, end]) {
  const a = secs(start), n = secs(end) - a, at = (i) => x[a + (i % n + n) % n], d2 = (i) => abs(at(i + 1) - 2 * at(i) + at(i - 1));
  const here = max(d2(-1), d2(0), d2(1)), all = Float64Array.from({ length: n }, (_, i) => d2(i)).sort();
  let k = 0;
  while (k < n && all[k] < here) k++;
  let drift = 0, e = 0;
  for (let i = 0; i < secs(0.05); i++) { drift += (x[a + i] - x[a + n + i]) ** 2; e += x[a + i] ** 2; }
  return { percentile: 100 * k / n, mismatch: 10 * Math.log10(drift / (e || 1) + 1e-12) };
}

function check() {
  let total = 0;
  const row = (path, loop) => {
    const chs = decode(path), size = statSync(join(ROOT, path)).size, pk = 20 * Math.log10(max(...chs.map(peakOf)));
    total += size;
    let text = `${basename(path).padEnd(22)} ${(chs[0].length / SR).toFixed(3).padStart(7)} s ${chs.length}ch ${(size / 1024).toFixed(0).padStart(4)} KB  ${loudness(chs, !loop).toFixed(1).padStart(6)} LUFS  pico ${pk.toFixed(1).padStart(5)} dB`;
    if (loop) { const s = chs.map((c) => seam(c, loop)); text += `  emenda: percentil ${s.map((v) => v.percentile.toFixed(0)).join('/')}, diferença ${max(...s.map((v) => v.mismatch)).toFixed(0)} dB`; }
    console.log(text);
  };
  for (const def of Object.values(AMBIENCE)) for (const f of def.files) row(f, def.loop);
  for (const f of Object.values(IMPULSES)) row(f);
  console.log(`total ${(total / 1048576).toFixed(2)} MB`);
}

const args = process.argv.slice(2), only = args.filter((a) => !a.startsWith('--'));
try {
  if (args.includes('--check')) check();
  else {
    mkdirSync(join(ROOT, 'assets/audio/ambience'), { recursive: true });
    const wanted = (n) => !only.length || only.some((o) => n.startsWith(o));
    for (const name of Object.keys(AMBIENCE)) if (wanted(name)) { const t = performance.now(); render(name); console.log(name, `${((performance.now() - t) / 1000).toFixed(1)} s`); }
    if (wanted('ir')) for (const [name, path] of Object.entries(IMPULSES)) {
      const ir = (name === 'hall' ? hall : corridor)(), k = 0.9 / max(...ir.map(peakOf));      // o mesmo ganho nos dois lados
      encode(path, ir.map((c) => c.map((v) => v * k)), 4);
    }
  }
} finally { rmSync(tmp, { recursive: true, force: true }); }
