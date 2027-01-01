// Gera os efeitos curtos do Gilla por síntese pura (nenhuma amostra gravada) e a tabela src/sounds/effects.js.
//   node tools/audio/effects.mjs                 todos os sons
//   node tools/audio/effects.mjs grip glass      só alguns
//   --tmp pasta                                  onde ficam os WAV intermediários
// A semente é fixa por arquivo: rodar de novo dá o mesmo som. Precisa do ffmpeg com libmp3lame.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = 'assets/audio/effects';
const SR = 48000, TAU = Math.PI * 2;
const CEILING = 10 ** (-2.2 / 20);      // folga para o MP3 não passar de -1 dBFS

// ------------------------------------------------------------------ acaso com semente

let rnd = Math.random;
function seed(text) {
  let a = 2166136261;
  for (const ch of text) a = Math.imul(a ^ ch.charCodeAt(0), 16777619);
  rnd = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < 8; i++) rnd();
}
const U = (a, b) => a + (b - a) * rnd();
const J = (x, k) => x * (1 + k * (2 * rnd() - 1));

// ------------------------------------------------------------------ sinais e envelopes

const buf = (d) => new Float64Array(Math.max(1, Math.ceil(d * SR)));
const fill = (d, fn) => { const b = buf(d); for (let i = 0; i < b.length; i++) b[i] = fn(i / SR); return b; };
const white = (d) => fill(d, () => rnd() * 2 - 1);

function pink(d) {
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  return fill(d, () => {
    const w = rnd() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
    const v = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
    return v * 0.2;
  });
}

/** Pontos [t, valor] com interpolação linear, ou em escala logarítmica para frequências. */
function line(points, log = false) {
  let k = 0;
  return (t) => {
    if (t < points[k][0]) k = 0;
    while (k < points.length - 1 && t >= points[k + 1][0]) k++;
    const p = points[k], q = points[k + 1];
    if (!q || t <= p[0]) return p[1];
    const x = (t - p[0]) / (q[0] - p[0]);
    return log ? p[1] * (q[1] / p[1]) ** x : p[1] + (q[1] - p[1]) * x;
  };
}
const glide = (...points) => line(points, true);
const ad = (attack, t60) => (t) => (t < attack ? t / attack : 10 ** (-3 * (t - attack) / t60));
/** Variação lenta e aleatória entre lo e 1: tira a cara de ruído parado. */
function wobble(d, rate, lo = 0.2) {
  const n = Math.ceil(d * rate) + 3, v = Array.from({ length: n }, () => U(lo, 1));
  return (t) => { const x = t * rate, i = Math.min(n - 2, Math.floor(x)), f = (1 - Math.cos(Math.PI * Math.min(1, x - i))) / 2; return v[i] * (1 - f) + v[i + 1] * f; };
}

const by = (b, ...envs) => { for (let i = 0; i < b.length; i++) for (const e of envs) b[i] *= e(i / SR); return b; };
const peakOf = (b) => { let p = 0; for (const x of b) p = Math.max(p, Math.abs(x)); return p; };
/** Cada camada entra com pico 1: os pesos da mistura passam a ser comparáveis. */
const nz = (b) => { const p = peakOf(b) || 1; for (let i = 0; i < b.length; i++) b[i] /= p; return b; };
const sat = (b, drive) => { nz(b); const k = Math.tanh(drive); for (let i = 0; i < b.length; i++) b[i] = Math.tanh(b[i] * drive) / k; return b; };
function add(dst, src, at = 0, g = 1) {
  const o = Math.round(at * SR), n = Math.min(src.length, dst.length - o);
  for (let i = Math.max(0, -o); i < n; i++) dst[o + i] += src[i] * g;
  return dst;
}
/** mix(duração, [camada, instante, peso], ...) */
const mix = (d, ...layers) => layers.reduce((b, [src, at, g]) => add(b, nz(src), at, g), buf(d));

// ------------------------------------------------------------------ filtros

function bq(b, type, f, q = 0.7071, db = 0) {
  const w = TAU * Math.min(f, SR * 0.46) / SR, c = Math.cos(w), al = Math.sin(w) / (2 * q), A = 10 ** (db / 40);
  let B, a0, a1 = -2 * c, a2;
  if (type === 'lp') { B = [(1 - c) / 2, 1 - c, (1 - c) / 2]; a0 = 1 + al; a2 = 1 - al; }
  else if (type === 'hp') { B = [(1 + c) / 2, -1 - c, (1 + c) / 2]; a0 = 1 + al; a2 = 1 - al; }
  else if (type === 'bp') { B = [al, 0, -al]; a0 = 1 + al; a2 = 1 - al; }
  else if (type === 'pk') { B = [1 + al * A, -2 * c, 1 - al * A]; a0 = 1 + al / A; a2 = 1 - al / A; }
  else {                                  // 'ls' e 'hs': prateleiras
    const k = 2 * Math.sqrt(A) * al, s = type === 'ls' ? 1 : -1, u = A + 1, v = (A - 1) * s;
    B = [A * (u - v * c + k), 2 * A * s * ((A - 1) - (A + 1) * c * s), A * (u - v * c - k)];
    a0 = u + v * c + k; a1 = -2 * s * ((A - 1) + (A + 1) * c * s); a2 = u + v * c - k;
  }
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < b.length; i++) {
    const x = b[i], y = (B[0] * x + B[1] * x1 + B[2] * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x; y2 = y1; y1 = y; b[i] = y;
  }
  return b;
}
const band = (b, lo, hi) => bq(bq(b, 'hp', lo), 'lp', hi);

/** Filtro de estado variável: aceita frequência que muda no tempo. */
function svf(src, mode, f, q = 0.8) {
  const out = new Float64Array(src.length), move = typeof f === 'function', k = 1 / q;
  let s1 = 0, s2 = 0, a1 = 0, a2 = 0, a3 = 0;
  for (let i = 0; i < src.length; i++) {
    if (i === 0 || (move && i % 16 === 0)) {
      const g = Math.tan(Math.PI * Math.min(move ? f(i / SR) : f, SR * 0.45) / SR);
      a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2;
    }
    const v3 = src[i] - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + a3 * v3;
    s1 = 2 * v1 - s1; s2 = 2 * v2 - s2;
    out[i] = mode === 'lp' ? v2 : mode === 'bp' ? k * v1 : src[i] - k * v1 - v2;
  }
  return out;
}

// ------------------------------------------------------------------ síntese modal (metal, vidro, madeira, cordas)

/** Força de contato: quanto mais curta, mais brilhante a batida. */
function strike(tc, rough = 0.3) {
  const b = fill(tc, (t) => Math.sin(Math.PI * t / tc) ** 2 * (1 + rough * (rnd() * 2 - 1)));
  const s = b.reduce((a, x) => a + x, 0);
  return b.map((x) => x / s);
}

/** modes: [frequência, tempo de queda de 60 dB, amplitude] excitados pelo sinal exc. */
function modal(exc, modes, d) {
  const out = buf(d);
  for (const [f, t60, a] of modes) {
    if (f > 19000 || f < 20) continue;
    const r = 10 ** (-3 / (t60 * SR)), w = TAU * f / SR, c1 = 2 * r * Math.cos(w), c2 = -r * r, g = a * Math.sin(w);
    let y1 = 0, y2 = 0;
    for (let i = 0; i < out.length; i++) {
      const y = (i < exc.length ? g * exc[i] : 0) + c1 * y1 + c2 * y2;
      y2 = y1; y1 = y; out[i] += y;
    }
  }
  return out;
}

/** Modos de uma chapa retangular batida num ponto qualquer; agudos morrem antes dos graves. */
function plate(f0, { ratio = U(1.25, 1.7), n = 24, t60 = 0.5, roll = 2500, tilt = 0.5, jitter = 0.02 } = {}) {
  const px = U(0.13, 0.46), py = U(0.13, 0.46), out = [];
  for (let m = 1; m <= 12; m++) for (let k = 1; k <= 12; k++) {
    const f = J(f0 * (m * m + ratio * ratio * k * k) / (1 + ratio * ratio), jitter);
    const a = Math.abs(Math.sin(m * Math.PI * px) * Math.sin(k * Math.PI * py)) ** 0.6 * (f / f0) ** -tilt;
    out.push([f, t60 / (1 + (f / roll) ** 1.2), a]);
  }
  const main = out.sort((a, b) => a[0] - b[0]).slice(0, n);
  return main.concat(main.map(([f, t, a]) => [f * (1 + U(0.0015, 0.006)), t * 0.9, a * 0.6]));      // par desafinado: batimento
}

const BAR = [1, 1.62, 2.756, 3.9, 5.404, 7.2, 8.933, 11.4, 13.34];
const bar = (f0, t60, roll) => BAR.flatMap((k, i) => {
  const f = J(f0 * k, 0.025), t = t60 / (1 + (f / roll) ** 1.3), a = (i ? U(0.6, 1) : 0.45) / (1 + i * 0.16);
  return [[f, t, a], [f * (1 + U(0.004, 0.012)), t * 0.8, a * 0.75]];
});
const GOBLET = [1, 2.32, 4.25, 6.63, 9.38];
const crystal = (f0, t60) => GOBLET.flatMap((k, i) => {
  const f = J(f0 * k, 0.012), t = t60 / (1 + i * 0.7), a = 1 / (1 + i * 0.45);
  return [[f, t, a], [f * (1 + U(0.001, 0.004)), t * 0.85, a * 0.7]];
});

function ring(f0, tc, d, opts) { return modal(strike(tc), plate(f0, opts), d); }

/** Corda grossa percutida, tipo piano velho. */
function string(f0, t60, d) {
  const modes = [], p = U(0.11, 0.16);
  for (let n = 1; n <= 26; n++) {
    const f = n * f0 * Math.sqrt(1 + 0.00035 * n * n), a = Math.abs(Math.sin(n * Math.PI * p)) / n ** 0.75;
    for (const det of [1, 1 + U(0.0008, 0.0022), 1 - U(0.0008, 0.0022)]) modes.push([f * det, t60 / (1 + n * 0.22), a * U(0.7, 1)]);
  }
  return mix(d, [modal(strike(0.0022), modes, d), 0, 1], [by(bq(white(0.03), 'lp', 1800), ad(0.001, 0.03)), 0, 0.16]);
}

// ------------------------------------------------------------------ blocos físicos

/** Corpo grave: seno que despenca de f0 a f1, com massa de ruído junto para não soar como tom puro. */
function thump(f0, f1, t60, { fall = 0.028, drive = 1.8, mass = 0.5, attack = 0.0015 } = {}) {
  const d = t60 * 1.15 + 0.02, am = wobble(d, 38, 0.75);
  let ph = 0;
  const tone = fill(d, (t) => { ph += TAU * (f1 + (f0 - f1) * Math.exp(-t / fall)) / SR; return Math.sin(ph); });
  by(tone, ad(attack, t60), am);
  const noise = by(bq(white(d), 'lp', f0 * 3), ad(attack, t60 * 0.6));
  const knock = by(svf(white(d), 'bp', f0 * 5, 0.8), ad(0.0007, 0.03 + t60 * 0.2));      // é o que sobra do peso em caixinha de notebook
  return nz(mix(d, [sat(tone, drive), 0, 1], [noise, 0, mass], [knock, 0, 0.8]));
}

/** Tapa de mão: vários contatos quase juntos (palma e dedos). */
function slap({ f = 1200, t60 = 0.05, n = 4, spread = 0.008, tick = 0.4 } = {}) {
  const b = buf(spread + t60 * 1.6 + 0.01);
  for (let i = 0; i < n; i++) {
    const at = i ? U(0.0008, spread) : 0, fi = J(f, 0.35);
    add(b, nz(svf(by(white(t60 * 1.5), ad(0.0004, J(t60, 0.3))), 'bp', fi, 0.75)), at, i ? U(0.3, 0.75) : 1);
    add(b, nz(by(bq(white(0.007), 'hp', 3200), ad(0.0002, 0.006))), at, tick * (i ? U(0.2, 0.7) : 1));
  }
  return b;
}

/** Eventos sorteados com taxa variável (por segundo). */
function scatter(d, rate, fn) {
  for (let t = 0; t < d;) {
    const r = Math.max(0.5, typeof rate === 'function' ? rate(t) : rate);
    t += -Math.log(1 - rnd()) / r;
    if (t < d) fn(t);
  }
}

/** Grãos ressonantes e curtos: poeira, areia, caquinhos, fios. */
function grit(d, rate, { f = [1800, 7000], t60 = [0.003, 0.014], env = () => 1, noisy = 0.6 } = {}) {
  const b = buf(d + 0.03);
  scatter(d, rate, (t) => {
    const fi = f[0] * (f[1] / f[0]) ** rnd(), tau = U(...t60) / 6.9, g = U(0.1, 1) ** 2 * env(t), ph = U(0, TAU);
    const o = Math.floor(t * SR), n = Math.min(b.length - o, Math.ceil(tau * 7 * SR));
    for (let i = 0; i < n; i++) b[o + i] += g * Math.exp(-i / SR / tau) * Math.sin(ph + TAU * fi * i / SR) * (1 - noisy + noisy * (rnd() * 2 - 1));
  });
  return b;
}

const fur = (d, lo = 700, hi = 4200, rate = 34) => by(band(pink(d), lo, hi), wobble(d, rate, 0.05));

/** Ar deslocado: duas faixas de ruído seguindo a mesma curva. */
function whoosh(d, f, env, q = 1.3) {
  const high = (t) => f(t) * 2.3;
  return by(mix(d, [svf(pink(d), 'bp', f, q), 0, 1], [svf(white(d), 'bp', high, 0.9), 0, 0.28]), env, wobble(d, 26, 0.6));
}

/** Prende e solta: pulsos irregulares, base de rangido, corda esticando e tecido rasgando. */
function pulses(d, rate, jitter = 0.1, len = 0.0012) {
  const b = buf(d);
  for (let t = 0.0005; t < d - len;) { add(b, strike(len, 0.8), t, U(0.45, 1)); t += J(1 / rate(t), jitter); }
  return b;
}
const creak = (d, rate, bands, jitter) => {
  const p = pulses(d, rate, jitter);
  return mix(d, ...bands.map(([f, q, g]) => [svf(p, 'bp', f, q), 0, g]));
};

/** Tecido rasgando: cada fio que parte é um estalinho de ruído. */
function rip(d, rate, f, env) {
  const b = buf(d + 0.02);
  for (let t = 0; t < d;) {
    const n = U(0.0015, 0.005);
    add(b, by(white(n * 2), ad(0.0002, n * 1.6)), t, U(0.15, 1) ** 1.6 * env(t));
    t += J(1 / rate(t), 0.65);
  }
  return mix(d + 0.02, [svf(b, 'bp', f, 1.1), 0, 1], [svf(b, 'bp', (t) => f(t) * 2.6, 1), 0, 0.55], [bq(Float64Array.from(b), 'bp', 420, 0.9), 0, 0.5]);
}

/** Junta de boneco soltando: estalo duplo e um "ploc" oco. */
function jointPop(f, t60 = 0.07) {
  const hollow = svf(by(white(t60 * 2), ad(0.0006, t60)), 'bp', glide([0, f * 0.8], [0.03, f * 1.7]), 5);
  const click = by(bq(white(0.012), 'hp', 1500), ad(0.0002, 0.009));
  return mix(t60 * 2.2 + 0.04, [thump(f * 0.75, f * 0.32, t60 * 1.2, { fall: 0.014 }), 0, 1], [hollow, 0, 0.75], [click, 0, 0.6], [click, U(0.009, 0.014), 0.45]);
}

/** Enchimento de pelúcia saindo: sopro macio, sem ataque. */
const puff = (d, f0 = 3200) => by(svf(pink(d), 'lp', glide([0, f0], [d, f0 / 6]), 0.7), ad(0.012, d * 0.8), wobble(d, 45, 0.3));

/** Peça de metal pesada encaixando. */
function clunk(f0, t60, weight = 0.8) {
  return mix(t60 + 0.15, [ring(f0, 0.0007, t60 + 0.1, { n: 40, t60, roll: 2400, tilt: 0.25 }), 0, 1], [thump(f0 * 0.6, f0 * 0.3, 0.1), 0, weight],
    [by(bq(white(0.01), 'hp', 2200), ad(0.0002, 0.008)), 0, 0.3]);
}

/** Bolha (raio em mm): seno curto que sobe um pouco, com o amortecimento real da água. */
function bubble(b, at, r, g) {
  const m = r / 1000, f = 3.26 / m, damp = 0.13 / m + 0.0072 * m ** -1.5, up = U(0, 0.09), n = Math.min(b.length - Math.floor(at * SR), Math.ceil(7 / damp * SR));
  let ph = 0;
  for (let i = 0, o = Math.floor(at * SR); i < n; i++) {
    const t = i / SR;
    ph += TAU * f * (1 + up * damp * t) / SR;
    b[o + i] += g * Math.min(1, t * f * 1.5) * Math.exp(-damp * t) * Math.sin(ph);
  }
}
function bubbles(d, rate, [r0, r1], env = () => 1) {
  const b = buf(d);
  scatter(d - 0.02, rate, (t) => { const r = r0 * (r1 / r0) ** (rnd() ** 1.6); bubble(b, t, r, U(0.2, 1) * (r / r1) ** 0.8 * env(t)); });
  return b;
}

/** Vozes dente de serra desafinadas (sem serrilhado digital): metais e cordas graves. */
function saws(d, f, { voices = 5, detune = 0.007 } = {}) {
  const out = buf(d), at = typeof f === 'function' ? f : () => f;
  for (let v = 0; v < voices; v++) {
    const det = 1 + detune * (voices > 1 ? (2 * v / (voices - 1) - 1) : 0) * U(0.7, 1.2), lfo = U(3.5, 6), dep = U(0.001, 0.003), p0 = U(0, TAU);
    let ph = rnd();
    for (let i = 0; i < out.length; i++) {
      const t = i / SR, dt = at(t) * det * (1 + dep * Math.sin(TAU * lfo * t + p0)) / SR;
      ph += dt; if (ph >= 1) ph -= 1;
      let y = 2 * ph - 1;
      if (ph < dt) { const x = ph / dt; y -= x + x - x * x - 1; } else if (ph > 1 - dt) { const x = (ph - 1) / dt; y -= x * x + x + x + 1; }
      out[i] += y;
    }
  }
  return nz(out);
}
const chord = (d, notes, opts) => mix(d, ...notes.map(([f, g]) => [saws(d, f, opts), 0, g]));

// ------------------------------------------------------------------ salas (convolução com respostas sintéticas)

function fft(re, im, inv) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const h = len >> 1, cs = new Float64Array(h), sn = new Float64Array(h);
    for (let k = 0; k < h; k++) { cs[k] = Math.cos(TAU * k / len); sn[k] = Math.sin(TAU * k / len) * (inv ? 1 : -1); }
    for (let i = 0; i < n; i += len) for (let k = 0; k < h; k++) {
      const a = i + k, b = a + h, xr = re[b] * cs[k] - im[b] * sn[k], xi = re[b] * sn[k] + im[b] * cs[k];
      re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
    }
  }
}
function convolve(x, h) {
  let n = 1;
  while (n < x.length + h.length) n <<= 1;
  const ar = new Float64Array(n), ai = new Float64Array(n), br = new Float64Array(n), bi = new Float64Array(n);
  ar.set(x); br.set(h);
  fft(ar, ai); fft(br, bi);
  for (let i = 0; i < n; i++) { const r = ar[i] * br[i] - ai[i] * bi[i]; ai[i] = ar[i] * bi[i] + ai[i] * br[i]; ar[i] = r; }
  fft(ar, ai, true);
  return ar.subarray(0, x.length + h.length).map((v) => v / n);
}

const ROOMS = {      // reflexões: quantas e até quando; queda por faixa (s): grave, média, aguda, brilho
  close: { taps: 9, until: 0.032, tail: 0.25, t60: [0.3, 0.24, 0.16, 0.09] },
  base: { taps: 14, until: 0.06, tail: 0.5, t60: [0.9, 0.75, 0.5, 0.25] },
  hall: { taps: 16, until: 0.09, tail: 1.2, t60: [2.4, 2.0, 1.2, 0.5] },
};
const roomCache = new Map();
function impulse(kind, ch) {
  const key = kind + ch;
  if (!roomCache.has(key)) {
    const keep = rnd, c = ROOMS[kind], d = c.t60[0] * 0.9;
    seed('sala' + key);
    const h = buf(d), bands = [[40, 300, 1], [300, 1500, 0.9], [1500, 5000, 0.6], [5000, 12000, 0.3]];
    bands.forEach(([lo, hi, g], i) => add(h, by(band(white(d), lo, hi), (t) => (t < 0.004 ? 0 : Math.min(1, (t - 0.004) / c.until)) * 10 ** (-3 * t / c.t60[i])), 0, g * c.tail / Math.sqrt(hi - lo) * 12));
    for (let i = 0; i < c.taps; i++) {
      const at = 0.0035 + (c.until - 0.0035) * ((i + rnd()) / c.taps) ** 1.4;
      add(h, bq(fill(0.004, (t) => (t === 0 ? 1 : 0)), 'lp', 7000 / (1 + i * 0.35)), at, (rnd() < 0.5 ? -1 : 1) * 2.2 / (1 + at * 90));
    }
    const e = Math.sqrt(h.reduce((a, x) => a + x * x, 0));
    roomCache.set(key, h.map((x) => x / e));
    rnd = keep;
  }
  return roomCache.get(key);
}
/** Som seco mais a sala; amount é a energia do eco em relação ao seco. */
function wet(b, kind, amount, d = 0, ch = 0) {
  const c = convolve(b, impulse(kind, ch)), out = new Float64Array(d ? Math.ceil(d * SR) : c.length);
  add(out, b); add(out, c, 0, amount);
  return out;
}
const stereo = (left, right, kind, amount, d) => [wet(left, kind, amount, d, 0), wet(right, kind, amount, d, 1)];

// ------------------------------------------------------------------ receitas

/** Caco de vidro: chapinha minúscula que quica. */
function shard(b, at, g, bounces) {
  const modes = plate(U(1500, 6200), { n: 7, t60: U(0.05, 0.32), roll: 9000, tilt: 0.25, jitter: 0.07 });
  let gap = U(0.03, 0.1);
  for (let i = 0; i <= bounces; i++) {
    add(b, modal(strike(U(0.00008, 0.0003)), modes.map(([f, t, a]) => [f, t, a * U(0.4, 1)]), 0.3), at, g * 0.45 ** i);
    at += gap; gap *= U(0.5, 0.7);
  }
}

const DOOR = { n: 80, ratio: 1.45, roll: 1500, tilt: 0.2 };
/** Porta correndo no trilho: rolamentos batendo, chapa arrastando e um gemido por baixo. */
function doorSlide(d, f, env) {
  const knocks = modal(pulses(d, (t) => 30 + 14 * t / d, 0.3, 0.002), plate(120, { n: 34, t60: 0.09, roll: 1500 }), d);
  const scrape = modal(by(white(d), wobble(d, 55, 0.1)), plate(260, { n: 40, t60: 0.035, roll: 4000, tilt: 0.1 }), d);
  const groan = creak(d, glide([0, 62], [d, 104]), [[f, 7, 1], [(t) => f(t) * 2.1, 8, 0.6], [(t) => f(t) * 3.7, 9, 0.35]], 0.05);
  const rumble = by(band(pink(d), 45, 240), wobble(d, 20, 0.4));
  return by(mix(d, [knocks, 0, 0.8], [scrape, 0, 0.5], [groan, 0, 0.45], [rumble, 0, 0.8]), env);
}

/** Batente e ferragens: chapa menor e brilhante, com um tremelique logo depois. */
function frame(f0, t60) {
  const modes = plate(f0, { n: 90, t60, roll: 4200, tilt: -0.1 }), b = modal(strike(0.0004, 0.8), modes, t60 + 0.15);
  let at = 0.03;
  for (let i = 0; i < 5; i++) { add(b, modal(strike(0.0004, 0.8), modes.map(([f, t, a]) => [f, t * 0.4, a * U(0.2, 1)]), 0.2), at, 0.4 * 0.7 ** i); at += U(0.018, 0.038); }
  return b;
}

const coin = (f0) => modal(strike(0.00025), [1, 1.69, 2.3, 2.94, 3.87, 4.6].flatMap((k, i) => [[J(f0 * k, 0.02), 0.3 / (1 + i * 0.5), 1 / (1 + i * 0.4)], [f0 * k * 1.005, 0.22 / (1 + i * 0.5), 0.6 / (1 + i * 0.4)]]), 0.35);

const RECIPES = {
  jump() {
    const push = by(svf(pink(0.2), 'bp', glide([0, 480], [0.12, 1300]), 0.9), ad(0.003, 0.17), wobble(0.2, 90, 0.15));
    return wet(mix(0.38, [thump(J(125, 0.08), 66, 0.13), 0, 0.61], [push, 0, 0.75], [slap({ f: 700, t60: 0.03, n: 3, spread: 0.012, tick: 0.2 }), 0.003, 0.4],
      [whoosh(0.26, glide([0, 260], [0.2, 760]), line([[0, 0], [0.05, 1], [0.26, 0]])), 0.02, 0.2], [grit(0.12, 260, { env: ad(0.002, 0.14) }), 0.004, 0.2]), 'close', 0.32);
  },

  land() {
    const second = U(0.018, 0.04);
    return wet(mix(0.45, [thump(J(108, 0.1), 47, 0.24, { drive: 2.2, mass: 0.7 }), 0, 0.68], [slap({ f: J(820, 0.15), t60: 0.05, spread: 0.012 }), 0, 0.6],
      [thump(J(90, 0.1), 52, 0.13), second, 0.31], [slap({ f: 1300, t60: 0.03, n: 2 }), second, 0.28],
      [grit(0.22, 420, { f: [900, 6500], env: ad(0.002, 0.24) }), 0.004, 0.32], [by(fur(0.25), ad(0.01, 0.25)), 0.01, 0.16]), 'close', 0.42);
  },

  landHard() {
    const crunch = grit(0.16, 1500, { f: [320, 4800], t60: [0.006, 0.03], env: ad(0.001, 0.15) });
    const debris = grit(0.65, glide([0, 260], [0.65, 14]), { f: [700, 5200], t60: [0.004, 0.022], env: ad(0.02, 0.8) });
    return wet(mix(0.95, [thump(J(98, 0.06), 33, 0.52, { drive: 3, mass: 0.8, fall: 0.035 }), 0, 0.68], [slap({ f: 640, t60: 0.08, n: 5, spread: 0.016 }), 0, 0.6],
      [crunch, 0, 0.7], [thump(74, 40, 0.24, { drive: 2 }), U(0.028, 0.05), 0.37], [debris, 0.05, 0.26], [by(fur(0.3), ad(0.01, 0.3)), 0.02, 0.14]), 'base', 0.42);
  },

  grip() {
    const drag = by(svf(pink(0.09), 'bp', glide([0, 1900], [0.09, 3200]), 1), ad(0.008, 0.09), wobble(0.09, 160, 0.05));
    return wet(mix(0.28, [slap({ f: J(1150, 0.2), t60: J(0.045, 0.15), spread: 0.009, tick: 0.45 }), 0, 0.85], [thump(J(190, 0.12), 88, 0.1, { drive: 2, mass: 0.8 }), 0, 0.61],
      [by(band(white(0.08), 180, 620), ad(0.001, 0.07)), 0, 0.45], [grit(0.1, 330, { env: ad(0.003, 0.11) }), 0.006, 0.26], [drag, U(0.016, 0.03), 0.15]), 'close', 0.4);
  },

  gripMetal() {
    const f0 = U(118, 188), sheet = plate(f0, { n: 80, t60: 0.5, roll: 3000, tilt: 0 }), rattle = plate(f0 * 2.7, { n: 16, t60: 0.09, roll: 3500 });
    const d2 = U(0.045, 0.08);
    return wet(mix(0.6, [modal(strike(0.0011, 0.6), sheet, 0.6), 0, 1], [slap({ f: J(1300, 0.15), t60: 0.035, tick: 0.4 }), 0, 0.6], [thump(165, 84, 0.1), 0, 0.41],
      [modal(strike(0.0006), rattle, 0.2), d2, 0.2], [modal(strike(0.0006), rattle, 0.2), d2 * 1.55, 0.1]), 'base', 0.26);
  },

  gripRelease() {
    const peel = by(svf(pink(0.13), 'bp', glide([0, 750], [0.1, J(2300, 0.15)]), 1.1), line([[0, 0.3], [0.03, 1], [0.06, 0.5], [0.13, 0]]), wobble(0.13, 140, 0.1));
    return wet(mix(0.22, [peel, 0, 0.9], [grit(0.09, 170, { f: [1200, 5200], env: line([[0, 0.5], [0.05, 1], [0.09, 0.2]]) }), 0, 0.4],
      [by(fur(0.16, 500, 3000), ad(0.02, 0.16)), 0.01, 0.4], [thump(150, 95, 0.05), 0.002, 0.2]), 'close', 0.25);
  },

  handStep() {
    return wet(mix(0.26, [thump(J(142, 0.1), 72, 0.11, { mass: 0.9, attack: 0.003 }), 0, 0.68], [slap({ f: J(620, 0.2), t60: 0.032, n: 3, spread: 0.01, tick: 0.12 }), 0, 0.5],
      [grit(0.1, 210, { f: [1300, 5200], env: ad(0.004, 0.11) }), 0.005, 0.18], [by(fur(0.14, 400, 2400), ad(0.012, 0.14)), 0.008, 0.18]), 'close', 0.3);
  },

  swing() {
    const top = J(1050, 0.18), d = U(0.27, 0.33);
    const stretch = creak(0.2, glide([0, 42], [0.2, 96]), [[glide([0, 300], [0.2, 620]), 4, 1], [glide([0, 820], [0.2, 1500]), 5, 0.5]], 0.15);
    return wet(mix(d + 0.02, [whoosh(d, glide([0, 330], [d * 0.4, top], [d, 380]), line([[0, 0.3], [d * 0.36, 1], [d * 0.6, 0.45], [d, 0]])), 0, 1],
      [by(stretch, line([[0, 0.5], [0.08, 1], [0.2, 0]])), 0, 0.22], [by(fur(d, 900, 5000, 60), line([[0, 0], [d * 0.35, 1], [d, 0]])), 0, 0.22]), 'close', 0.15);
  },

  glass() {
    const early = buf(0.7), late = buf(1.35);
    for (let i = 0; i < 46; i++) shard(early, -Math.log(1 - rnd()) * 0.045, U(0.15, 1) ** 1.5, 0);
    for (let i = 0; i < 44; i++) { const t = 0.26 - Math.log(1 - rnd()) * 0.2; shard(late, t, U(0.1, 1) ** 1.6 * Math.exp(-(t - 0.26) * 1.6), Math.floor(U(0, 3))); }
    const crack = by(bq(white(0.09), 'hp', 1700), ad(0.0002, 0.06));
    const dust = grit(1.1, glide([0, 1500], [0.4, 420], [1.1, 20]), { f: [4200, 13000], t60: [0.004, 0.03], noisy: 0.35, env: ad(0.004, 1.3) });
    return wet(mix(1.45, [crack, 0, 0.8], [ring(J(390, 0.12), 0.0003, 0.4, { n: 70, t60: 0.2, roll: 5000, tilt: 0.1 }), 0, 0.85], [thump(185, 82, 0.1), 0, 0.41],
      [by(band(white(0.12), 350, 1600), ad(0.0008, 0.1)), 0, 0.4], [early, 0.002, 0.75], [late, 0, 0.45], [dust, 0.006, 0.28]), 'base', 0.24);
  },

  doorOpen() {
    const slide = doorSlide(0.43, glide([0, 230], [0.43, 390]), line([[0, 0.1], [0.05, 0.9], [0.32, 1], [0.43, 0.5]]));
    return wet(mix(1.35, [clunk(J(215, 0.05), 0.16), 0, 0.7], [clunk(J(330, 0.05), 0.09, 0.4), U(0.036, 0.05), 0.4], [slide, 0.045, 0.4],
      [ring(J(92, 0.04), 0.0012, 0.85, { ...DOOR, t60: 0.85 }), 0.455, 0.7], [frame(J(290, 0.06), 0.35), 0.455, 0.6], [thump(88, 43, 0.28, { drive: 2.4 }), 0.455, 0.54], [clunk(260, 0.12, 0.3), U(0.52, 0.55), 0.22]), 'base', 0.36);
  },

  doorClose() {
    const slide = doorSlide(0.43, glide([0, 350], [0.43, 210]), line([[0, 0.55], [0.3, 0.9], [0.43, 1]]));
    const slam = by(band(white(0.2), 120, 3800), ad(0.0006, 0.16));
    return wet(mix(1.9, [clunk(J(300, 0.05), 0.08, 0.3), 0, 0.26], [slide, 0.004, 0.2], [thump(82, 31, 0.6, { drive: 3.2, mass: 0.9, fall: 0.04 }), 0.44, 0.68],
      [ring(J(58, 0.04), 0.0009, 1.4, { ...DOOR, n: 120, t60: 1.5 }), 0.44, 0.85], [frame(J(235, 0.06), 0.6), 0.44, 0.75], [slam, 0.44, 0.6], [clunk(J(240, 0.06), 0.18), U(0.56, 0.59), 0.42], [clunk(J(310, 0.06), 0.14), U(0.65, 0.69), 0.28]), 'hall', 0.32, 2.1);
  },

  locked() {
    const f = J(235, 0.08), bar1 = () => clunk(J(f, 0.03), 0.075, 0.9);
    const sheet = plate(300, { n: 16, t60: 0.028, roll: 2600 });
    const relay = by(modal(pulses(0.27, () => 120, 0.012, 0.0016), sheet, 0.27), line([[0, 0], [0.006, 1], [0.24, 0.85], [0.27, 0]]));
    return wet(mix(0.75, [bar1(), 0, 1], [bar1(), J(0.088, 0.1), 0.72], [frame(J(520, 0.05), 0.1), 0.001, 0.6], [frame(J(560, 0.05), 0.08), J(0.09, 0.05), 0.45], [bar1(), J(0.19, 0.08), 0.42],
      [relay, 0.215, 0.36], [thump(120, 60, 0.12), 0, 0.34]), 'base', 0.24);
  },

  unlock() {
    const beep = (f, d) => bq(bq(sat(by(mix(d, [fill(d, (t) => Math.sin(TAU * f * t + 1.6 * Math.sin(TAU * f * 2.01 * t))), 0, 1], [white(d), 0, 0.12]), line([[0, 0], [0.004, 1], [d - 0.02, 0.8], [d, 0]])), 1.6), 'hp', 900), 'lp', 4200);
    const motor = by(mix(0.27, [svf(saws(0.27, glide([0, 74], [0.09, 168], [0.27, 150]), { voices: 2 }), 'bp', 640, 1.2), 0, 1], [by(band(pink(0.27), 700, 3600), wobble(0.27, 130, 0.05)), 0, 0.5]), line([[0, 0], [0.03, 1], [0.24, 0.9], [0.27, 0]]));
    return wet(mix(1.05, [clunk(900, 0.025, 0.2), 0, 0.3], [beep(1180, 0.06), 0.012, 0.2], [beep(1570, 0.085), 0.084, 0.2], [clunk(620, 0.04, 0.3), 0.19, 0.35], [motor, 0.2, 0.2],
      [clunk(J(168, 0.04), 0.34, 1), 0.47, 1], [thump(98, 46, 0.22, { drive: 2.4 }), 0.47, 0.48], [frame(J(430, 0.05), 0.2), 0.47, 0.4], [clunk(J(250, 0.04), 0.2, 0.6), 0.535, 0.45]), 'base', 0.32);
  },

  pickupGold() {
    const f0 = U(560, 700), modes = bar(f0, 0.36, 3200), other = bar(f0 * U(1.12, 1.24), 0.3, 3200);
    const b = mix(0.72, [modal(strike(0.0005, 0.6), modes, 0.6), 0, 1], [modal(strike(0.0006), other, 0.5), U(0.045, 0.065), 0.6], [modal(strike(0.0008), modes, 0.4), U(0.1, 0.13), 0.3],
      [thump(200, 105, 0.09, { mass: 0.8 }), 0, 0.51], [slap({ f: 900, t60: 0.03, tick: 0.3 }), 0, 0.3], [modal(by(white(0.1), ad(0.01, 0.1)), modes, 0.25), 0.02, 0.2]);
    for (let i = 0; i < 4; i++) add(b, nz(coin(U(3400, 5200))), 0.09 + i * U(0.035, 0.05), 0.09);
    return wet(b, 'base', 0.24);
  },

  pickupDiamond() {
    const f0 = U(1350, 1600), b = buf(0.95);
    [1, 1.189, 1.498, 2.0].forEach((k, i) => add(b, nz(modal(strike(0.0002), crystal(f0 * k, 0.62 - i * 0.07), 0.8)), i * J(0.052, 0.15), 0.62 - i * 0.09));
    const sparkle = grit(0.5, glide([0, 130], [0.5, 30]), { f: [5200, 12500], t60: [0.02, 0.09], noisy: 0.1, env: ad(0.03, 0.6) });
    return wet(mix(0.95, [b, 0, 1], [sparkle, 0.02, 0.24], [by(bq(white(0.012), 'hp', 2600), ad(0.0002, 0.01)), 0, 0.4], [thump(230, 130, 0.05), 0, 0.29], [by(fur(0.12), ad(0.01, 0.12)), 0, 0.12]), 'base', 0.34);
  },

  /** Gelo crescendo: estalos que aceleram, cristais que sobem de tom e um sopro frio. */
  freeze() {
    const d = 0.62, f0 = U(980, 1180), rise = buf(1.3);
    [1, 1.26, 1.5, 1.89, 2.38].forEach((k, i) => add(rise, nz(modal(strike(0.0003), crystal(f0 * k, 0.8 - i * 0.08), 1)), i * J(0.075, 0.2), 0.5 + i * 0.1));
    const crackle = grit(d, glide([0, 60], [d * 0.75, 900], [d, 200]), { f: [2600, 11000], t60: [0.004, 0.03], noisy: 0.4, env: line([[0, 0.3], [d * 0.7, 1], [d, 0.3]]) });
    const snap = by(bq(white(0.06), 'hp', 1500), ad(0.0002, 0.045)), air = by(svf(white(0.9), 'bp', glide([0, 2200], [0.5, 6800], [0.9, 4200]), 1.1), line([[0, 0], [0.42, 1], [0.9, 0]]), wobble(0.9, 30, 0.5));
    return wet(mix(1.5, [rise, 0.05, 0.75], [crackle, 0, 0.6], [snap, d * 0.8, 0.6], [thump(210, 96, 0.13), d * 0.8, 0.4], [ring(J(620, 0.1), 0.0004, 0.5, { n: 40, t60: 0.3, roll: 6000, tilt: 0.1 }), d * 0.8, 0.4], [air, 0, 0.16]), 'base', 0.34);
  },

  /** Gelo quebrando por cima de alguém: racha, solta cascas e termina leve. */
  thaw() {
    const early = buf(0.6), late = buf(1.1), f0 = U(1250, 1450), chime = buf(1.1);
    for (let i = 0; i < 30; i++) shard(early, -Math.log(1 - rnd()) * 0.05, U(0.15, 1) ** 1.5, 0);
    for (let i = 0; i < 26; i++) { const t = 0.2 - Math.log(1 - rnd()) * 0.16; shard(late, t, U(0.1, 1) ** 1.6 * Math.exp(-(t - 0.2) * 2), Math.floor(U(0, 3))); }
    [1, 1.335, 2].forEach((k, i) => add(chime, nz(modal(strike(0.0003), crystal(f0 * k, 0.6), 0.9)), 0.06 + i * 0.07, 0.6));
    const crack = by(bq(white(0.07), 'hp', 1300), ad(0.0002, 0.05)), water = grit(0.8, glide([0, 20], [0.3, 160], [0.8, 30]), { f: [700, 2400], t60: [0.02, 0.06], noisy: 0.05, env: ad(0.1, 0.9) });
    return wet(mix(1.3, [crack, 0, 0.9], [thump(170, 78, 0.12), 0, 0.5], [by(band(white(0.14), 300, 1500), ad(0.0008, 0.11)), 0, 0.5], [early, 0.002, 0.6], [late, 0, 0.35], [chime, 0, 0.3], [water, 0.1, 0.22]), 'base', 0.28);
  },

  pickupCard() {
    const flick = (f) => mix(0.1, [ring(f, 0.0005, 0.1, { n: 16, t60: 0.04, roll: 3200, tilt: 0.15 }), 0, 1], [by(band(white(0.03), 1500, 9000), ad(0.0002, 0.018)), 0, 0.65]);
    const slide = by(svf(pink(0.1), 'bp', glide([0, 2200], [0.1, 4600]), 1.2), line([[0, 0.3], [0.06, 1], [0.1, 0]]), wobble(0.1, 200, 0.2));
    return wet(mix(0.34, [flick(J(420, 0.1)), 0, 0.75], [slide, 0.008, 0.4], [flick(J(560, 0.1)), J(0.095, 0.1), 1], [thump(210, 120, 0.05), 0.095, 0.31], [flick(760), J(0.118, 0.05), 0.35]), 'close', 0.34);
  },

  recycled() {
    const drops = buf(0.5);
    for (const [t, g] of [[0, 1], [0.055, 0.7], [0.12, 0.8], [0.17, 0.4]]) { add(drops, nz(modal(strike(0.0006), bar(U(480, 900), 0.3, 2400), 0.3)), t, g * 0.6); add(drops, clunk(U(150, 230), 0.14), t, g * 0.6); }
    const load = wobble(1, 9, 0.55);
    const motor = by(bq(sat(mix(1, [saws(1, (t) => 58 - 13 * load(t), { voices: 3, detune: 0.012 }), 0, 1], [band(pink(1), 60, 500), 0, 0.5]), 2.4), 'lp', 850), (t) => 0.65 + 0.35 * Math.sin(TAU * 23 * t));
    const teeth = modal(pulses(1, () => 44, 0.55, 0.0011), plate(205, { n: 46, t60: 0.05, roll: 3000, tilt: 0.12 }), 1);
    const crush = grit(1, 620, { f: [500, 5600], t60: [0.004, 0.026], env: wobble(1, 13, 0.02) });
    const grind = by(mix(1, [motor, 0, 0.85], [teeth, 0, 0.75], [crush, 0, 0.7]), line([[0, 0.2], [0.12, 1], [0.78, 0.95], [0.92, 0.1], [1, 0]]));
    const coins = buf(0.75), bell = buf(1);
    for (let i = 0; i < 9; i++) { const f = U(2700, 4700), t = 0.02 + i * J(0.043, 0.35), g = U(0.4, 1); add(coins, coin(f), t, g); add(coins, coin(f), t + U(0.05, 0.08), g * 0.35); }
    [587.3, 880, 1174.7].forEach((f, i) => add(bell, nz(modal(strike(0.0009), [[f, 0.8, 1], [f * 1.003, 0.7, 0.6], [f * 2.02, 0.5, 0.5], [f * 2.74, 0.34, 0.4], [f * 4.1, 0.2, 0.3], [f * 5.4, 0.13, 0.2]], 0.9)), i * 0.075, 1 - i * 0.12));
    return wet(mix(2.05, [drops, 0, 0.75], [grind, 0.13, 0.55], [clunk(130, 0.3, 1), 1.02, 0.9], [thump(92, 42, 0.28, { drive: 2.6 }), 1.02, 0.54], [coins, 1.09, 0.34], [bell, 1.1, 0.34]), 'base', 0.28);
  },

  grab() {
    const squeeze = by(fur(0.4, 350, 3600, 48), line([[0, 0.5], [0.05, 1], [0.22, 0.5], [0.4, 0]]));
    const strain = by(creak(0.32, glide([0, 38], [0.32, 74]), [[glide([0, 260], [0.32, 430]), 5, 1], [glide([0, 760], [0.32, 1200]), 6, 0.6]], 0.2), line([[0, 0], [0.07, 1], [0.32, 0]]));
    const k = J(1, 0.03), sting = sat(by(svf(chord(0.95, [[73.4 * k, 1], [146.8 * k, 0.8], [155.6 * k, 0.8], [220 * k, 0.4], [311.1 * k, 0.28], [329.6 * k, 0.3]], { voices: 3, detune: 0.009 }), 'lp', glide([0, 3600], [0.16, 1100], [0.95, 240]), 0.9), ad(0.004, 0.95)), 1.6);
    const scrape = modal(by(white(0.2), ad(0.002, 0.16)), plate(1250, { n: 26, t60: 0.5, roll: 5200, tilt: 0 }), 0.6);
    return wet(mix(1.05, [thump(J(150, 0.07), 52, 0.27, { drive: 2.8, mass: 0.9 }), 0, 0.68], [slap({ f: J(720, 0.12), t60: 0.07, n: 5, spread: 0.018 }), 0, 0.75], [squeeze, 0.004, 0.6],
      [strain, 0.05, 0.3], [sting, 0.004, 0.52], [scrape, 0.004, 0.26]), 'base', 0.42);
  },

  tearPull() {
    const d = 2.1, up = line([[0, 0.42], [0.8, 0.68], [1.5, 0.9], [1.98, 1], [2.1, 0]]), k = J(1, 0.08);
    const rope = creak(d, glide([0, 17 * k], [0.8, 34 * k], [2.1, 88 * k]), [[glide([0, 250 * k], [2.1, 540 * k]), 6, 1], [glide([0, 610 * k], [2.1, 1300 * k]), 7, 0.75], [glide([0, 1450], [2.1, 2900]), 7, 0.4]], 0.22);
    const cloth = by(svf(pink(d), 'bp', glide([0, 620], [2.1, 2300]), 1.1), wobble(d, 24, 0.08), line([[0, 0.35], [2.1, 1]]));
    const threads = buf(d);
    scatter(1.98, glide([0, 5], [0.8, 13], [2, 60]), (t) => {
      const f = U(700, 2600) * (1 + t * 0.25), n = U(0.012, 0.03);
      add(threads, nz(mix(n * 2, [by(white(n), ad(0.0002, n * 0.4)), 0, 0.8], [svf(by(white(n * 2), ad(0.0004, n * 1.5)), 'bp', f, 9), 0, 1])), t, U(0.2, 1) ** 1.4);
    });
    const shake = (t) => 0.7 + 0.3 * Math.sin(TAU * (8 + 3 * t) * t);
    const pull = by(bq(sat(saws(d, glide([0, 58], [2.1, 104]), { voices: 3, detune: 0.014 }), 2), 'lp', 360), shake, line([[0, 0.3], [2.1, 1]]));
    return wet(by(mix(d, [rope, 0, 1], [cloth, 0, 0.5], [threads, 0, 0.55], [pull, 0, 0.27], [slap({ f: 600, t60: 0.05, tick: 0.2 }), 0, 0.3]), up), 'close', 0.3);
  },

  // O jogo avisa quando a parte já saiu: o rasgo antes do estalo é curto, e os últimos fios partem depois.
  tearArm() {
    const at = J(0.1, 0.12), end = J(0.2, 0.15);
    const first = rip(at, glide([0, 260], [at, 640]), glide([0, 1000], [at, J(2500, 0.12)]), line([[0, 0.6], [at, 1]]));
    const last = rip(end, glide([0, 460], [end, 70]), glide([0, J(2300, 0.12)], [end, 1100]), line([[0, 0.8], [end * 0.4, 0.5], [end, 0.1]]));
    const loose = grit(0.35, glide([0, 90], [0.35, 10]), { f: [900, 4600], t60: [0.004, 0.016], env: ad(0.003, 0.4) });
    return wet(mix(0.85, [first, 0, 0.7], [last, at + 0.008, 0.5], [creak(at, glide([0, 90], [at, 170]), [[glide([0, 420], [at, 820]), 5, 1]], 0.2), 0, 0.28], [jointPop(J(330, 0.1), 0.08), at - 0.012, 1],
      [thump(120, 52, 0.2, { drive: 2.2 }), at - 0.012, 0.6], [puff(0.36), at + 0.004, 0.36], [loose, at + 0.05, 0.24]), 'base', 0.3);
  },

  tearHead() {
    const at = J(0.19, 0.08), end = J(0.34, 0.1);
    const wide = rip(at, glide([0, 170], [at, 640]), glide([0, 600], [at, 1900]), line([[0, 0.6], [at * 0.4, 0.75], [at * 0.55, 0.5], [at, 1]]));
    const fine = rip(at * 0.6, glide([0, 300], [at * 0.6, 800]), glide([0, 1600], [at * 0.6, 3400]), line([[0, 0.3], [at * 0.6, 1]]));
    const last = rip(end, glide([0, 420], [end, 45]), glide([0, 1800], [end, 800]), line([[0, 0.8], [end * 0.4, 0.45], [end, 0.08]]));
    const loose = grit(0.6, glide([0, 120], [0.6, 8]), { f: [700, 4200], t60: [0.004, 0.02], env: ad(0.003, 0.7) });
    return wet(mix(1.5, [wide, 0, 0.62], [fine, at * 0.4, 0.34], [last, at + 0.01, 0.42], [creak(at, glide([0, 50], [at, 140]), [[glide([0, 260], [at, 560]), 5, 1], [glide([0, 700], [at, 1400]), 6, 0.5]], 0.2), 0, 0.32],
      [jointPop(J(215, 0.08), 0.12), at - 0.014, 1], [jointPop(400, 0.05), at + 0.035, 0.34], [thump(78, 29, 1, { drive: 2.6, mass: 0.6, fall: 0.06 }), at - 0.01, 0.75], [puff(0.6, 2600), at + 0.004, 0.36], [loose, at + 0.06, 0.22]), 'hall', 0.34, 1.9);
  },

  drop() {
    const at = J(0.17, 0.08), d = 0.3;
    const air = whoosh(d, glide([0, 380], [at, 1500], [d, 520]), line([[0, 0.3], [at * 0.8, 1], [d, 0]]));
    const slip = by(fur(0.2, 700, 5200, 70), line([[0, 0.8], [0.08, 1], [0.2, 0]]));
    return wet(mix(0.6, [air, 0, 0.75], [slip, 0, 0.5], [slap({ f: J(1050, 0.12), t60: 0.055, n: 5, spread: 0.014 }), at, 0.85], [thump(J(135, 0.08), 62, 0.15, { mass: 0.8 }), at, 0.58],
      [slap({ f: 700, t60: 0.03, n: 2 }), at + 0.1, 0.25], [thump(120, 70, 0.09), at + 0.1, 0.2], [grit(0.2, 240, { env: ad(0.003, 0.2) }), at, 0.2]), 'close', 0.4);
  },

  caught() {
    const k = J(1, 0.025), d = 1.75;
    const brass = sat(by(svf(chord(d, [[36.7 * k, 0.9], [73.4 * k, 1], [77.8 * k, 0.7], [103.8 * k, 0.6], [146.8 * k, 0.45], [155.6 * k, 0.35]], { voices: 4, detune: 0.011 }), 'lp', glide([0, 2600], [0.12, 1500], [0.7, 520], [d, 150]), 1.1), ad(0.006, 1.7)), 2);
    const shriek = by(svf(chord(0.9, [622, 659, 932].map((f) => [glide([0, f * k], [0.9, f * k * 0.62]), 0.7]), { voices: 3, detune: 0.012 }), 'bp', glide([0, 2600], [0.9, 900]), 1), ad(0.003, 0.75));
    const smash = by(band(white(0.35), 160, 9000), ad(0.0006, 0.24));
    return wet(mix(1.8, [thump(96, 29, 1.15, { drive: 3.4, mass: 0.8, fall: 0.05 }), 0, 0.68], [smash, 0, 0.62], [ring(J(66, 0.05), 0.0008, 1.6, { ...DOOR, n: 120, t60: 1.5, roll: 2000, tilt: 0.1 }), 0, 0.62], [slap({ f: 900, t60: 0.06, n: 5, spread: 0.02 }), 0, 0.5],
      [brass, 0.01, 0.62], [shriek, 0.004, 0.17], [thump(60, 33, 0.5, { drive: 2 }), 0.13, 0.31]), 'hall', 0.42, 2.2);
  },

  hunt() {
    const d = 2.7, f = glide([0, 104], [0.35, 190], [1.25, 392], [1.6, 398], [2.7, 236]);
    // Sirene de rotor: duas fileiras de furos (6:5) cortando o ar, com o sopro picotado junto.
    const rotor = (k) => {
      let ph = rnd() * TAU;
      const air = pink(d);
      return fill(d, (t) => {
        const w = f(t) * k * (1 + 0.004 * Math.sin(TAU * 5.3 * t)); ph += TAU * w / SR;
        let y = 0;
        for (let h = 1; h <= 14 && h * w < 7000; h++) y += Math.sin(h * ph + h * h * 0.4) / h ** 0.85;
        return y * 0.3 + air[Math.min(air.length - 1, Math.floor(t * SR))] * (0.5 + 0.5 * Math.sin(ph)) ** 2 * 0.7;
      });
    };
    const horn = (b) => bq(bq(bq(bq(sat(b, 1.8), 'hp', 260), 'pk', 780, 1.1, 8), 'pk', 1650, 1.4, 5), 'lp', 3300);
    const level = line([[0, 0.25], [0.5, 0.75], [1.2, 1], [1.7, 0.9], [2.7, 0]]);
    const siren = by(horn(mix(d, [rotor(1), 0, 1], [rotor(1.2), 0, 0.8])), level);
    const boom = [thump(88, 26, 1.7, { drive: 3.2, mass: 0.7, fall: 0.07 }), 0, 0.68], hit = [ring(47, 0.0011, 2.2, { ...DOOR, n: 130, t60: 2.1 }), 0, 0.5], crack = [by(band(white(0.3), 140, 4200), ad(0.0008, 0.22)), 0, 0.42];
    const side = () => by(sat(svf(chord(d, [[36.7, 1], [73.4, 0.9], [77.8, 0.55], [110, 0.4]], { voices: 4, detune: 0.012 }), 'lp', glide([0, 1700], [0.5, 480], [d, 140]), 0.9), 1.8), ad(0.01, 2.6));
    const half = (delay) => mix(2.75, boom, hit, crack, [side(), 0.005, 0.5], [siren, 0.02 + delay, 0.62]);
    return stereo(half(0), half(0.011), 'hall', 0.42, 3.1);
  },

  roundWin() {
    const d = 2.7, D = 73.42, at = 0.5, notes = [[0, 2], [0.13, 3], [0.26, 4], [0.38, 4.757]];      // ré, lá, ré, fá
    const half = (side) => {
      const b = buf(d);
      notes.forEach(([t, k], i) => add(b, nz(string(D * k, 1.5, 1.7)), t, 0.4 + 0.05 * i + (i % 2 === side ? 0.1 : 0)));
      const brass = by(svf(chord(2.1, [[D, 1], [D * 1.5, 0.8], [D * 2, 0.7], [D * 2.52, 0.55], [D * 3, 0.5], [D * 4, 0.25]], { voices: 4, detune: 0.008 }), 'lp', glide([0, 500], [0.16, 2800], [0.8, 1200], [2.1, 300]), 0.8), line([[0, 0], [0.03, 0.8], [0.2, 1], [0.7, 0.7], [2.1, 0]]));
      const bell = nz(modal(strike(0.0012), [[D * 8, 1.6, 1], [D * 8.02, 1.4, 0.7], [D * 16.2, 0.9, 0.4], [D * 22, 0.5, 0.35], [D * 10.08, 1.2, 0.4], [D * 33, 0.3, 0.2]], 1.9));
      return mix(d, [b, 0, 0.75], [thump(D * 1.1, D / 2, 0.5, { drive: 2 }), 0, 0.34], [thump(D * 1.3, D / 2, 1.1, { drive: 2.6 }), at, 0.58], [by(band(white(0.3), 200, 5000), ad(0.001, 0.25)), at, 0.22], [brass, at, 0.62], [bell, at, 0.3]);
    };
    return stereo(half(0), half(1), 'hall', 0.5, 3.1);
  },

  roundLose() {
    const d = 2.9, at = 0.6, notes = [[0, 220], [0.2, 207.7], [0.4, 174.6]], sink = (f) => glide([0, f], [0.5, f], [2.2, f * 0.88]);
    const half = (side) => {
      const b = buf(d);
      notes.forEach(([t, f], i) => { add(b, nz(string(f, 1.4, 1.6)), t, 0.6); add(b, nz(string(f / 2, 1.6, 1.8)), t + 0.004, i % 2 === side ? 0.5 : 0.35); });
      const low = by(sat(svf(chord(2.25, [[sink(36.7), 1], [sink(73.4), 1], [sink(77.8), 0.6], [sink(103.8), 0.7], [sink(146.8), 0.4]], { voices: 4, detune: 0.013 }), 'lp', glide([0, 2600], [0.4, 900], [2.2, 170]), 1), 1.7), line([[0, 0], [0.015, 1], [0.6, 0.75], [2.25, 0]]));
      const bow = by(svf(chord(2, [[sink(311.1), 1], [sink(329.6), 0.9]], { voices: 3, detune: 0.01 }), 'bp', 1150, 1), wobble(2, 11, 0.4), line([[0, 0], [0.5, 1], [2, 0]]));
      return mix(d, [b, 0, 0.7], [thump(70, 33, 0.5), 0, 0.29], [thump(92, 27, 1.5, { drive: 3, fall: 0.07 }), at, 0.65], [ring(52, 0.0014, 1.9, { ...DOOR, n: 110, t60: 1.8 }), at, 0.35], [low, at, 0.66], [bow, at, 0.2]);
    };
    return stereo(half(0), half(1), 'hall', 0.55, 3.3);
  },

  vote() {
    const f = U(560, 640);
    return wet(mix(0.16, [ring(f, 0.0007, 0.12, { n: 12, t60: 0.045, roll: 3200, tilt: 0.3 }), 0, 1], [by(band(white(0.012), 1800, 9000), ad(0.0002, 0.009)), 0, 0.5], [thump(250, 150, 0.045), 0, 0.41],
      [ring(f * 1.5, 0.0005, 0.08, { n: 8, t60: 0.035, roll: 3800 }), 0.036, 0.4]), 'close', 0.2);
  },

  uiClick() {
    const f = U(820, 960);
    return wet(mix(0.11, [ring(f, 0.0005, 0.07, { n: 10, t60: 0.022, roll: 3800, tilt: 0.2 }), 0, 1], [by(band(white(0.008), 2200, 9500), ad(0.0002, 0.006)), 0, 0.6], [thump(300, 190, 0.028), 0, 0.34],
      [ring(f * 1.35, 0.0004, 0.05, { n: 8, t60: 0.016, roll: 4200 }), 0.03, 0.32]), 'close', 0.14);
  },

  bodyFall() {
    const knock = (g, at) => [ring(U(560, 820), 0.0008, 0.12, { n: 9, t60: 0.05, roll: 2200 }), at, g];
    const t1 = U(0.16, 0.21), t2 = t1 + U(0.09, 0.12);
    return wet(mix(0.72, [thump(J(122, 0.1), 54, 0.17, { mass: 1, attack: 0.003 }), 0, 0.68], [by(band(white(0.14), 110, 950), ad(0.0015, 0.11)), 0, 0.7], [by(fur(0.3, 500, 3200, 50), ad(0.004, 0.28)), 0, 0.42],
      [thump(J(135, 0.1), 66, 0.11, { mass: 1 }), t1, 0.29], [by(band(white(0.1), 140, 1100), ad(0.001, 0.08)), t1, 0.32], [thump(140, 76, 0.07), t2, 0.12], knock(0.26, 0.003), knock(0.16, t1), knock(0.1, t2), knock(0.07, t2 + 0.06)), 'close', 0.4);
  },

  waterSplash() {
    const d = 1.35;
    const sheet = by(svf(white(d), 'lp', glide([0, 6500], [0.12, 4200], [0.7, 1300], [d, 600]), 0.7), line([[0, 0.7], [0.03, 1], [0.12, 0.62], [0.35, 0.25], [0.8, 0.06], [d, 0]]), wobble(d, 30, 0.35));
    const glug = buf(0.6);
    for (let i = 0; i < 11; i++) bubble(glug, 0.05 + rnd() ** 1.3 * 0.34, U(9, 26), U(0.4, 1));
    const drops = grit(0.85, glide([0, 150], [0.85, 25]), { f: [2400, 9000], t60: [0.004, 0.02], noisy: 0.4, env: line([[0, 0], [0.12, 1], [0.85, 0.15]]) });
    return wet(mix(d, [slap({ f: 1000, t60: 0.06, n: 5, spread: 0.02, tick: 0.35 }), 0, 0.55], [thump(J(140, 0.08), 52, 0.2, { mass: 1 }), 0, 0.54], [bq(sheet, 'hp', 160), 0, 0.85], [glug, 0, 0.45],
      [bubbles(1.2, glide([0, 1300], [0.3, 600], [1.2, 30]), [0.8, 7], ad(0.03, 1.1)), 0.03, 0.6], [drops, 0.32, 0.2]), 'base', 0.36);
  },

  waterExit() {
    const d = 1.2;
    const pour = by(svf(white(d), 'bp', glide([0, 520], [0.14, 1900], [0.6, 2600], [d, 1700]), 0.6), line([[0, 0.25], [0.08, 1], [0.2, 0.6], [0.5, 0.2], [d, 0]]), wobble(d, 28, 0.2));
    const drips = bubbles(d, glide([0, 420], [0.3, 160], [d, 14]), [1, 8], line([[0, 0.4], [0.1, 1], [d, 0.45]]));
    const drops = grit(1, glide([0, 180], [1, 14]), { f: [2000, 8000], t60: [0.004, 0.018], noisy: 0.4, env: ad(0.05, 1.3) });
    return wet(mix(d, [pour, 0, 0.85], [drips, 0.02, 0.8], [drops, 0.08, 0.26], [by(band(pink(0.4), 120, 520), line([[0, 0.3], [0.07, 1], [0.4, 0]])), 0, 0.6]), 'base', 0.34);
  },

  swimStroke() {
    const d = 0.62, top = J(620, 0.15);
    const push = by(svf(pink(d), 'bp', glide([0, 230], [0.16, top], [d, 240]), 0.8), line([[0, 0.25], [0.13, 1], [0.3, 0.5], [d, 0]]), wobble(d, 22, 0.45));
    return wet(bq(mix(d, [push, 0, 1], [bubbles(d, glide([0, 60], [0.15, 170], [d, 20]), [2, 14], line([[0, 0.4], [0.15, 1], [d, 0.2]])), 0.01, 0.55], [by(band(white(d), 900, 2600), line([[0, 0.1], [0.12, 1], [0.35, 0]])), 0, 0.2]), 'lp', 3200), 'close', 0.28);
  },
};

// n: variações; tone: equilíbrio em TONES; lufs: volume do arquivo (janela de 400 ms); gain, pitch e range vão para a tabela do jogo.
const SPEC = {
  jump: { n: 3, tone: 'body', lufs: -21, gain: 0.5, pitch: 0.06, range: 18 },
  land: { n: 4, tone: 'body', lufs: -19, gain: 0.8, pitch: 0.06, range: 22 },
  landHard: { n: 3, tone: 'heavy', lufs: -16, gain: 1.15, pitch: 0.04, range: 32 },
  grip: { n: 4, tone: 'hand', lufs: -24, gain: 1, pitch: 0.07, range: 22 },
  gripMetal: { n: 4, tone: 'metal', lufs: -18, gain: 0.7, pitch: 0.06, range: 28 },
  gripRelease: { n: 3, lufs: -24, gain: 0.35, pitch: 0.08, range: 10 },
  handStep: { n: 4, tone: 'soft', lufs: -24, gain: 0.6, pitch: 0.08, range: 18 },
  swing: { n: 4, lufs: -22, gain: 0.45, pitch: 0.08, range: 12 },
  glass: { n: 3, tone: 'glass', lufs: -16, gain: 1.2, pitch: 0.04, range: 42 },
  doorOpen: { n: 2, tone: 'heavy', lufs: -15, gain: 0.85, pitch: 0.03, range: 36 },
  doorClose: { n: 2, tone: 'heavy', lufs: -13, gain: 1, pitch: 0.03, range: 40 },
  locked: { n: 2, tone: 'metal', lufs: -17, gain: 0.7, pitch: 0.03, range: 20 },
  unlock: { n: 2, tone: 'body', lufs: -16, gain: 0.8, pitch: 0.02, range: 28 },
  pickupGold: { n: 3, tone: 'metal', lufs: -18, gain: 0.65, pitch: 0.04, range: 18 },
  pickupDiamond: { n: 3, lufs: -18, gain: 0.55, pitch: 0.03, range: 18 },
  freeze: { n: 2, tone: 'glass', lufs: -16, gain: 1, pitch: 0.03, range: 40 },
  thaw: { n: 2, tone: 'glass', lufs: -16, gain: 1, pitch: 0.04, range: 40 },
  pickupCard: { n: 2, lufs: -21, gain: 0.65, pitch: 0.04, range: 14 },
  recycled: { n: 2, tone: 'body', lufs: -15, gain: 0.9, pitch: 0.02, range: 38 },
  grab: { n: 3, tone: 'body', lufs: -14, gain: 1, pitch: 0.03, range: 36 },
  tearPull: { n: 2, lufs: -17, gain: 0.8, pitch: 0.03, range: 26 },
  tearArm: { n: 3, tone: 'rip', lufs: -14, gain: 1, pitch: 0.04, range: 36 },
  tearHead: { n: 2, tone: 'heavy', lufs: -13, gain: 1.1, pitch: 0.03, range: 44 },
  drop: { n: 2, lufs: -17, gain: 0.8, pitch: 0.05, range: 26 },
  caught: { n: 2, tone: 'heavy', lufs: -13, gain: 1, pitch: 0.02, range: 60 },
  hunt: { n: 1, tone: 'heavy', lufs: -13, gain: 0.95, pitch: 0, range: 200 },
  roundWin: { n: 1, tone: 'music', lufs: -14, gain: 0.85, pitch: 0, range: 200 },
  roundLose: { n: 1, tone: 'music', lufs: -14, gain: 0.85, pitch: 0, range: 200 },
  vote: { n: 2, lufs: -24, gain: 0.8, pitch: 0.02, range: 200 },
  uiClick: { n: 2, lufs: -26, gain: 0.8, pitch: 0.02, range: 200 },
  bodyFall: { n: 3, tone: 'body', lufs: -18, gain: 0.75, pitch: 0.06, range: 24 },
  waterSplash: { n: 3, tone: 'water', lufs: -15, gain: 0.9, pitch: 0.05, range: 32 },
  waterExit: { n: 2, lufs: -18, gain: 0.65, pitch: 0.05, range: 22 },
  swimStroke: { n: 4, lufs: -20, gain: 0.55, pitch: 0.07, range: 18 },
};

// ------------------------------------------------------------------ acabamento

// Equilíbrio desejado (dB de energia) nas faixas até 80, 250, 1000, 3000, 8000 Hz e acima: aproxima as variações entre si.
const EDGES = [80, 250, 1000, 3000, 8000, SR / 2];
const TONES = {
  heavy: [-6, -5, -5, -9, -15, -23],
  body: [-9, -5, -4, -8, -14, -21],
  hand: [-17, -7, -4, -6, -10, -16],
  soft: [-14, -5, -3, -9, -16, -24],
  metal: [-14, -7, -4, -6, -12, -19],
  glass: [-20, -10, -9, -7, -4, -8],
  water: [-16, -7, -5, -6, -8, -14],
  rip: [-9, -7, -5, -6, -8, -13],
  music: [-8, -5, -4, -10, -17, -28],
};
function bandLevels(chs) {
  let n = 1;
  while (n < chs[0].length) n <<= 1;
  const e = new Float64Array(6);
  for (const c of chs) {
    const re = new Float64Array(n), im = new Float64Array(n);
    re.set(c); fft(re, im);
    for (let k = 1, b = 0; k < n / 2; k++) { while (k * SR / n > EDGES[b]) b++; e[b] += re[k] ** 2 + im[k] ** 2; }
  }
  const sum = e.reduce((a, x) => a + x, 0);
  return Array.from(e, (x) => 10 * Math.log10(x / sum + 1e-9));
}
function balance(chs, tone) {
  const want = TONES[tone], total = 10 * Math.log10(want.reduce((a, x) => a + 10 ** (x / 10), 0)), done = new Array(6).fill(0);
  for (let pass = 0; pass < 3; pass++) {
    const now = bandLevels(chs), mid = want.map((w, i) => w - total - now[i]);
    mid.forEach((gap, i) => {
      const g = Math.max(-9 - done[i], Math.min([3, 6, 9, 9, 7, 6][i] - done[i], gap * 0.7));      // não inventa grave nem chiado que a receita não tem
      done[i] += g;
      for (const c of chs) bq(c, i === 0 ? 'ls' : i === 5 ? 'hs' : 'pk', [75, 145, 500, 1750, 4900, 9000][i], [0.7, 0.85, 0.7, 0.85, 0.9, 0.7][i], g);
    });
  }
  return done;
}

function loudness(chs) {
  const n = chs[0].length, sum = new Float64Array(n + 1), W = 0.4 * SR;
  for (const ch of chs) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, u1 = 0, u2 = 0, v1 = 0, v2 = 0;      // ponderação K (BS.1770)
    for (let i = 0; i < n; i++) {
      const x = ch[i], y = 1.53512485958697 * x - 2.69169618940638 * x1 + 1.19839281085285 * x2 + 1.69065929318241 * y1 - 0.73248077421585 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      const v = y - 2 * u1 + u2 + 1.99004745483398 * v1 - 0.99007225036621 * v2;
      u2 = u1; u1 = y; v2 = v1; v1 = v; sum[i + 1] += v * v;
    }
  }
  for (let i = 0; i < n; i++) sum[i + 1] += sum[i];
  let best = 1e-12;
  for (let i = 480; i <= n + 480; i += 480) best = Math.max(best, sum[Math.min(n, i)] - sum[Math.max(0, Math.min(n, i) - W)]);
  return -0.691 + 10 * Math.log10(best / W);
}

/** Teto suave: arredonda só a ponta dos transientes e engrossa o impacto. */
function clip(chs, c) {
  const a = c * 0.6;
  for (const ch of chs) for (let i = 0; i < ch.length; i++) { const x = Math.abs(ch[i]); if (x > a) ch[i] = Math.sign(ch[i]) * (a + (c - a) * Math.tanh((x - a) / (c - a))); }
}

/** Limitador com antecipação de 1,5 ms; devolve quantos dB precisou segurar. */
function limit(chs, ceiling) {
  const n = chs[0].length, L = 72, m = new Float64Array(n).fill(1);
  let deepest = 1, g = 1, acc = 0;
  for (let i = 0; i < n; i++) { let p = 0; for (const c of chs) p = Math.max(p, Math.abs(c[i])); if (p > ceiling) { const k = ceiling / p; for (let j = Math.max(0, i - L); j <= i; j++) m[j] = Math.min(m[j], k); deepest = Math.min(deepest, k); } }
  const rel = 1 - Math.exp(-1 / (0.05 * SR)), held = new Float64Array(n);
  for (let i = 0; i < n; i++) { g = Math.min(m[i], g + (1 - g) * rel); held[i] = g; }
  acc = L * held[0];
  for (let i = 0; i < n; i++) { acc += held[i] - held[Math.max(0, i - L)]; for (const c of chs) c[i] *= acc / L; }
  return 20 * Math.log10(deepest);
}

function master(made, target, tone) {
  let chs = Array.isArray(made) ? made : [made];
  for (const c of chs) { bq(c, 'hp', 24); bq(c, 'hp', 20); }
  const eq = tone ? balance(chs, tone) : [];
  const n = chs[0].length, top = Math.max(...chs.map(peakOf));
  let a = 0, z = n - 1;
  while (a < n && chs.every((c) => Math.abs(c[a]) < top * 0.004)) a++;
  while (z > a && chs.every((c) => Math.abs(c[z]) < top * 0.0012)) z--;
  a = Math.max(0, a - 24);
  chs = chs.map((c) => Float64Array.from(c.subarray(a, Math.min(n, z + 1))));
  const len = chs[0].length, fin = 24, fout = Math.min(len * 0.25, 0.06 * SR);
  for (const c of chs) {
    for (let i = 0; i < fin; i++) c[i] *= i / fin;
    for (let i = 0; i < fout; i++) c[len - 1 - i] *= (0.5 - 0.5 * Math.cos(Math.PI * i / fout));
  }
  let held = 0;
  for (let pass = 0; pass < 3; pass++) {
    const g = 10 ** ((target - loudness(chs)) / 20);
    for (const c of chs) for (let i = 0; i < len; i++) c[i] *= g;
    held += limit(chs, CEILING * 2);
    clip(chs, CEILING);
  }
  return { chs, held, eq };
}

function writeWav(path, chs) {
  const n = chs[0].length, c = chs.length, b = Buffer.alloc(44 + n * c * 4);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * c * 4, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(3, 20); b.writeUInt16LE(c, 22);
  b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * c * 4, 28); b.writeUInt16LE(c * 4, 32); b.writeUInt16LE(32, 34); b.write('data', 36); b.writeUInt32LE(n * c * 4, 40);
  for (let i = 0; i < n; i++) for (let k = 0; k < c; k++) b.writeFloatLE(chs[k][i], 44 + (i * c + k) * 4);
  writeFileSync(path, b);
}

function ffmpeg(args) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-threads', '1', ...args], { maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`ffmpeg falhou: ${r.stderr ?? r.error}`);
  return r.stdout;
}

/** Codifica e confere o pico real (4x) já decodificado: o MP3 pode passar do original. */
function encode(wav, mp3, chs) {
  for (let cut = 0; ; cut -= 0.5) {
    ffmpeg(['-i', wav, '-af', `volume=${cut}dB`, '-map_metadata', '-1', '-id3v2_version', '0', '-fflags', '+bitexact', '-c:a', 'libmp3lame', '-b:a', chs.length > 1 ? '160k' : '128k', '-compression_level', '0', mp3]);
    const raw = ffmpeg(['-i', mp3, '-ar', String(SR * 4), '-f', 'f32le', '-']), f = new Float32Array(raw.buffer, raw.byteOffset, raw.length >> 2);
    const p = 20 * Math.log10(peakOf(f));
    if (p <= -1.2 || cut < -4) return { peak: p, cut };
  }
}

const pathOf = (name, i) => `${OUT}/${name}_${i}.mp3`;
function writeTable() {
  const rows = Object.entries(SPEC).map(([name, s]) => {
    const files = Array.from({ length: s.n }, (_, i) => `'${pathOf(name, i + 1)}'`).join(', ');
    return `  ${name}: { files: [${files}], gain: ${s.gain}, pitch: ${s.pitch}, range: ${s.range} },`;
  });
  writeFileSync(join(ROOT, 'src/sounds/effects.js'), `// Efeitos curtos: gain = volume na mistura, pitch = variação aleatória de velocidade, range = alcance em metros.
// Gerado por tools/audio/effects.mjs; para mudar um valor, mude lá (SPEC) e rode de novo.
export const EFFECTS = {
${rows.join('\n')}
};
`);
}

const args = process.argv.slice(2), ti = args.indexOf('--tmp');
const TMP = ti >= 0 ? args.splice(ti, 2)[1] : join(tmpdir(), 'gilla-efeitos');
const names = args.length ? args : Object.keys(SPEC);
mkdirSync(TMP, { recursive: true });
mkdirSync(join(ROOT, OUT), { recursive: true });
let bytes = 0;
for (const name of names) {
  if (!SPEC[name]) { console.error(`Som desconhecido: ${name}`); process.exitCode = 1; continue; }
  for (let i = 1; i <= SPEC[name].n; i++) {
    seed(`${name}#${i}`);
    const { chs, held, eq } = master(RECIPES[name](), SPEC[name].lufs, SPEC[name].tone), wav = join(TMP, `${name}_${i}.wav`), mp3 = join(ROOT, pathOf(name, i));
    writeWav(wav, chs);
    const { peak, cut } = encode(wav, mp3, chs), size = readFileSync(mp3).length;
    bytes += size;
    console.log(`${`${name}_${i}`.padEnd(17)} ${(chs[0].length / SR).toFixed(2)} s  ${loudness(chs).toFixed(1).padStart(6)} LUFS  pico ${peak.toFixed(1)} dB  limitador ${held.toFixed(1)} dB${cut ? `  corte ${cut} dB` : ''}  ${(size / 1024).toFixed(0)} KB${eq.length ? `  eq ${eq.map((x) => x.toFixed(0)).join(' ')}` : ''}`);
  }
}
writeTable();
console.log(`${(bytes / 1024 / 1024).toFixed(2)} MB em ${names.length} sons`);
