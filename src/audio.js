// Motor de som (WebAudio). main.js usa só: unlock(), toggle(), play(tipo, evento, próprio), update(dt, cena).
//
//   fonte -> ganho -> abafamento -> HRTF -> barramento (efeitos, criaturas, ambiente) -> filtro d'água -+
//                         \-> envio -> reverberação (corredor | galpão) -------------------^           |
//   música, avisos e o que está "dentro da cabeça" pulam o filtro d'água -> compressor -> limitador -> saída
//
// Os arquivos vêm de sounds/effects.js e sounds/ambience.js. Faltando um nome ou arquivo, só não toca.
import { EFFECTS } from './sounds/effects.js';
import { AMBIENCE, IMPULSES } from './sounds/ambience.js';
import { GAME } from '../config/game.js';
import { levelOf } from './voice.js';
import { clamp, dist, distH } from './vec.js';

const ROOT = new URL('../', import.meta.url);
const LIBRARY = { ...EFFECTS, ...AMBIENCE };
const UI = new Set(['roundWin', 'roundLose', 'vote', 'uiClick']);      // estes tocam mesmo sem cena

const MAX_VOICES = 28;            // sons curtos ao mesmo tempo
const MAX_HRTF = 14;              // acima disto, os novos usam panorâmica simples
const MAX_SAME = 5;
const RAYS_PER_FRAME = 3;         // oclusão
const EAR = 1.1, CHEST = 0.75;    // altura do ouvido e das fontes acima dos pés
const STEP = 1.35;                // m entre apoios de quem corre sem usar as mãos
const METAL = new Set(['door', 'recycler', 'hatch', 'mezz', 'platform']);

const smooth = (x, a, b) => { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
const between = (a, b) => a + (b - a) * Math.random();
const speedOf = (v) => Math.hypot(v.x, v.z);
/** Volume pela distância: cai rápido perto e chega a zero exatamente em `range`. */
const rolloff = (d, range) => (d >= range ? 0 : (1 - (d / range) ** 2) / (1 + 10 * Math.max(0, d - 1.5) / range));

export class Sound {
  constructor() {
    this.ctx = null; this.muted = false;
    this.bank = new Map();        // nome -> { def, buffers, last }
    this.queue = []; this.loading = 0;
    this.voices = []; this.layers = new Map(); this.turn = 0;
    this.people = new Map();      // id -> voz de um jogador (microfone dele)
    this.scene = null; this.live = false; this.wet = false;
    this.ear = { x: 0, y: 0, z: 0 };
    this.walkers = new Map();     // passos e água de cada jogador
    this.now = 0; this.map = null; this.omenAt = null; this.quietSince = 0; this.rays = 0;
    this.#resetRound();
  }

  #resetRound() {
    this.fear = 0; this.beatAt = 0; this.growlAt = this.now + 7; this.roarAt = 0;
    this.scatterAt = this.now + 4; this.scatterLast = ''; this.waterNear = Infinity; this.probeAt = 0;
    this.open = 0.3; this.openSet = -1; this.probe = new Float32Array(8).fill(5); this.probeTurn = 0;
    this.walkers.clear(); this.hands = [false, false]; this.held = [false, false]; this.swingAt = 0; this.stride = [false, false];
    this.pull = null;
  }

  // ---------------------------------------------------------------- ligar e desligar

  /** Chamar dentro de um gesto do usuário: antes disso o navegador não deixa tocar nada. */
  unlock() {
    if (this.ctx) { this.#resume(); return; }
    const Ctx = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!Ctx) return;
    // 48 kHz é a taxa dos arquivos: sem reamostragem, a emenda dos loops é exata.
    try { this.ctx = new Ctx({ latencyHint: 'interactive', sampleRate: 48000 }); } catch { this.ctx = new Ctx(); }
    this.#build();
    this.#resume();
    const again = () => { this.#resume(); if (this.ctx.state === 'running') for (const t of ['pointerdown', 'keydown']) removeEventListener(t, again); };
    for (const t of ['pointerdown', 'keydown']) addEventListener(t, again);
    // Aba escondida não desenha nem chama update(): o som sai junto com a imagem.
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.#setLive(false); });
    for (const name of Object.keys(EFFECTS)) this.#entry(name);
    for (const [name, def] of Object.entries(AMBIENCE)) if (!def.lazy) this.#entry(name);
  }

  #resume() { if (this.ctx.state !== 'running' && this.ctx.state !== 'closed') this.ctx.resume().catch(() => {}); }

  toggle() {
    this.muted = !this.muted;
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : 1, this.ctx.currentTime, 0.03);
    return this.muted;
  }

  #gain(value, ...to) {
    const g = this.ctx.createGain();
    g.gain.value = value;
    for (const t of to) g.connect(t);
    return g;
  }

  #build() {
    const c = this.ctx;
    this.master = this.#gain(this.muted ? 0 : 1, c.destination);
    const limiter = c.createDynamicsCompressor();
    limiter.threshold.value = -5; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.001; limiter.release.value = 0.09;
    limiter.connect(this.#gain(0.82, this.master));            // desfaz o ganho automático do nó e deixa folga
    const glue = c.createDynamicsCompressor();
    glue.threshold.value = -20; glue.knee.value = 14; glue.ratio.value = 2.5; glue.attack.value = 0.012; glue.release.value = 0.25;
    glue.connect(this.#gain(0.6, limiter));

    this.world = this.#gain(0, glue);                          // tudo que some no menu e na pausa
    this.water = c.createBiquadFilter();
    this.water.type = 'lowpass'; this.water.frequency.value = 20000; this.water.Q.value = 0.4;
    this.water.connect(this.world);
    this.bus = {
      effects: this.#gain(0.9, this.water), creatures: this.#gain(1, this.water), ambience: this.#gain(0.8, this.water),
      music: this.#gain(0.8, this.world), direct: this.#gain(1, this.world), ui: this.#gain(0.8, glue),
      people: this.#gain(1, this.water), talk: this.#gain(0.9, glue),      // voz de gente: na rodada, no mundo; fora dela, direto
    };

    this.reverb = this.#gain(1);
    this.rooms = {};
    for (const [name, file] of Object.entries(IMPULSES)) {
      const conv = c.createConvolver(), back = this.#gain(name === 'corridor' ? 1.1 : 0, this.water);
      this.reverb.connect(conv).connect(back);
      this.rooms[name] = back;
      this.queue.push({ file, done: (b) => { conv.buffer = b; } });
    }
    this.#pump();
  }

  // ---------------------------------------------------------------- arquivos

  /** Registro de um som; na primeira vez, põe os arquivos na fila de carga. */
  #entry(name) {
    let e = this.bank.get(name);
    if (e) return e;
    e = { def: LIBRARY[name] ?? null, buffers: [], last: null };
    this.bank.set(name, e);
    for (const file of e.def?.files ?? []) this.queue.push({ file, done: (b) => e.buffers.push(b) });
    this.#pump();
    return e;
  }

  #pump() {
    while (this.loading < 4 && this.queue.length) {
      const job = this.queue.shift();
      this.loading++;
      this.#fetch(job.file).then((b) => { if (b) job.done(b); }).catch(() => {}).finally(() => { this.loading--; this.#pump(); });
    }
  }

  async #fetch(file) {
    const r = await fetch(new URL(file, ROOT));
    return r.ok ? this.ctx.decodeAudioData(await r.arrayBuffer()) : null;
  }

  /** Sorteia uma variação diferente da última. */
  #pick(e) {
    const n = e.buffers.length;
    if (n < 2) return e.buffers[0];
    let b = e.buffers[Math.floor(Math.random() * n)];
    if (b === e.last) b = e.buffers[(e.buffers.indexOf(b) + 1 + Math.floor(Math.random() * (n - 1))) % n];
    e.last = b;
    return b;
  }

  // ---------------------------------------------------------------- vozes

  /**
   * Toca um som curto. Com `pos` ele fica no mundo (distância, direção, paredes); sem, toca direto.
   * opt: gain, rate, pan, delay, range, occlude, skip (m que a fonte avança para fora do próprio objeto).
   */
  #shot(name, pos = null, opt = {}) {
    const e = this.ctx && this.#entry(name), ui = UI.has(name);
    if (!e?.buffers.length || (!ui && !this.live)) return null;
    const range = opt.range ?? e.def.range ?? 25, d = pos ? this.#distance(pos) : 0;
    if (pos && d >= range) return null;
    if (!this.#room(name, rolloff(d, range))) return null;
    const v = this.#chain(name, ui ? this.bus.ui : this.bus[name === 'hunt' ? 'music' : e.def.bus] ?? this.bus.effects, pos, range, opt);
    const src = v.src = this.ctx.createBufferSource(), spread = e.def.pitch ?? 0;
    src.buffer = this.#pick(e);
    src.playbackRate.value = (opt.rate ?? 1) * between(1 - spread, 1 + spread);
    src.connect(v.head);
    v.level = e.def.gain * (opt.gain ?? 1) * between(0.92, 1);
    this.#place(v, true);
    src.onended = () => this.#drop(v);
    src.start(this.ctx.currentTime + (opt.delay ?? 0));
    this.voices.push(v);
    return v;
  }

  /** Abre vaga se for preciso, calando a voz menos importante. */
  #room(name, loudness) {
    let same = 0, weak = null;
    for (const v of this.voices) {
      if (v.name === name) same++;
      if (!weak || v.near * v.level < weak.near * weak.level) weak = v;
    }
    if (same >= MAX_SAME) return false;
    if (this.voices.length < MAX_VOICES) return true;
    if (weak.near * weak.level > loudness) return false;
    this.#stop(weak, 0.02);
    return true;
  }

  #chain(name, bus, pos, range, { pan = 0, occlude = true, skip = 0.4 } = {}) {
    const c = this.ctx, v = { name, src: null, pos: pos && { x: pos.x, y: pos.y, z: pos.z }, range, skip, occlude, dry: bus !== this.bus.effects && bus !== this.bus.creatures, level: 1, near: 1, blocked: null, nodes: [] };
    v.head = this.#gain(0);
    v.send = this.#gain(0, this.reverb);
    let out = v.head;
    const then = (node) => { out.connect(node); v.nodes.push(node); out = node; };
    if (pos) {
      v.lp = c.createBiquadFilter(); v.lp.type = 'lowpass'; v.lp.Q.value = 0.3; v.lp.frequency.value = 18000;
      then(v.lp);
      v.panner = c.createPanner();
      v.panner.panningModel = this.voices.length < MAX_HRTF ? 'HRTF' : 'equalpower';
      v.panner.rolloffFactor = 0;                              // a distância é calculada aqui, junto com as paredes
      out.connect(v.send);
      then(v.panner);
    } else {
      out.connect(v.send);
      if (pan) { const p = c.createStereoPanner(); p.pan.value = pan; then(p); }
    }
    out.connect(bus);
    v.nodes.push(v.head, v.send);
    return v;
  }

  #distance(p) { const e = this.ear; return Math.hypot(p.x - e.x, p.y + CHEST - e.y, p.z - e.z); }

  /** Posição, distância e paredes de uma voz. `now` aplica na hora; senão, desliza. */
  #place(v, now = false) {
    const t = this.ctx.currentTime, set = (param, x, tau = 0.07) => { if (now) param.value = x; else param.setTargetAtTime(x, t, tau); };
    if (!v.pos) { set(v.head.gain, v.level); if (now) v.send.gain.value = v.dry ? 0 : 0.12; return; }
    const d = this.#distance(v.pos), near = v.near = rolloff(d, v.range);
    if (v.occlude && (this.rays > 0 || v.blocked === null)) v.blocked = this.rays-- > 0 ? this.#behindWall(v, d) : d > 9;
    const p = v.panner;
    if (p.positionX) { p.positionX.value = v.pos.x; p.positionY.value = v.pos.y + CHEST; p.positionZ.value = v.pos.z; } else p.setPosition(v.pos.x, v.pos.y + CHEST, v.pos.z);
    set(v.head.gain, v.level * near * (v.blocked ? 0.6 : 1), 0.1);
    set(v.lp.frequency, v.blocked ? 480 + 1500 * Math.exp(-d / 6) : 2500 + 15500 * Math.exp(-d / 30), 0.12);
    set(v.send.gain, clamp(0.22 + d / 18, 0, 0.95));           // longe, sobra mais sala do que som direto
  }

  #behindWall(v, d) {
    const w = this.scene?.map?.world;
    if (!w || d < 1) return false;
    const e = this.ear, k = Math.max(0, d - v.skip) / d;
    return !w.lineOfSight(e, { x: e.x + (v.pos.x - e.x) * k, y: e.y + (v.pos.y + CHEST - e.y) * k, z: e.z + (v.pos.z - e.z) * k });
  }

  #stop(v, fade = 0.04) {
    const t = this.ctx.currentTime, i = this.voices.indexOf(v);
    if (i >= 0) this.voices.splice(i, 1);
    v.head.gain.cancelScheduledValues(t);
    v.head.gain.setTargetAtTime(0, t, fade / 4);
    try { v.src.stop(t + fade * 1.5); } catch { /* já tinha parado */ }
  }

  #drop(v) {
    const i = this.voices.indexOf(v);
    if (i >= 0) this.voices.splice(i, 1);
    for (const n of v.nodes) n.disconnect();
  }

  // ---------------------------------------------------------------- camadas contínuas

  /**
   * Leva uma camada ao volume `target` (0 a 1). Ela só existe enquanto se ouve: parada por alguns
   * segundos, a fonte é desligada. `sync` começa no mesmo compasso da outra camada.
   */
  #layer(name, target, { tau = 0.8, rate = 1, pos = null, sync = null, fromStart = false } = {}) {
    let l = this.layers.get(name);
    if (!l) {
      if (target < 0.01) return null;
      const e = this.#entry(name);
      if (!e.buffers.length) return null;
      l = this.#chain(name, this.bus[e.def.bus], pos, e.def.range ?? 25, {});
      const [a, b] = e.def.loop, src = l.src = this.ctx.createBufferSource(), other = sync && this.layers.get(sync), t = this.ctx.currentTime + 0.01;
      const phase = other ? (t - other.startedAt) % (b - a) : fromStart ? 0 : Math.random() * (b - a);
      src.buffer = e.buffers[0]; src.loop = true; src.loopStart = a; src.loopEnd = b;
      src.connect(l.head);
      src.start(t, a + phase);
      Object.assign(l, { startedAt: t - phase, full: e.def.gain, target: 0, rate: 1, quietAt: Infinity, level: 0 });
      this.layers.set(name, l);
    }
    const t = this.ctx.currentTime;
    if (Math.abs(target - l.target) > 0.015 || (target === 0 && l.target !== 0)) {
      l.target = target; l.level = target * l.full;
      l.quietAt = target === 0 ? this.now + Math.max(2, tau * 6) : Infinity;
      if (!pos) l.head.gain.setTargetAtTime(l.level, t, tau);
    }
    if (Math.abs(rate - l.rate) > 0.01) { l.rate = rate; l.src.playbackRate.setTargetAtTime(rate, t, 0.4); }
    if (pos) { l.pos.x = pos.x; l.pos.y = pos.y; l.pos.z = pos.z; }
    if (this.now > l.quietAt) this.#endLayer(name, l);
    return l;
  }

  #endLayer(name, l) {
    this.layers.delete(name);
    l.src.stop();
    for (const n of l.nodes) n.disconnect();
  }

  // ---------------------------------------------------------------- eventos do jogo

  play(type, e = {}, own = false) {
    if (!this.ctx) return;
    const self = this.scene?.selfId, mine = own || (self !== undefined && (e.by === self || e.target === self)), at = mine ? null : e.pos ?? null;
    switch (type) {
      case 'jump': this.#shot('jump', at, { gain: 0.8 }); break;
      case 'land': this.#land(e, at); break;
      case 'grip': this.#grip(e, at); break;
      case 'mantle': this.#shot('handStep', at, { rate: 0.85 }); this.#shot('swing', at, { gain: 0.5, delay: 0.05 }); break;
      case 'glass': this.#shot('glass', at, { gain: mine ? 0.9 : 1 }); break;
      case 'doorOpen': case 'doorClose': case 'locked': this.#shot(type, at, { skip: 1.2 }); break;
      case 'unlock': this.#shot('unlock', at, { skip: 1.2 }); this.#shot('doorOpen', at, { skip: 1.2, delay: 0.25 }); break;
      case 'pickup': this.#shot({ gold: 'pickupGold', diamond: 'pickupDiamond', card: 'pickupCard' }[e.item], at); break;
      case 'recycled': this.#shot('recycled', at, { skip: 1.6 }); break;
      case 'grab': this.#shot('grab', at); this.#shot('growl', mine ? null : this.#monster()?.pos ?? at, { delay: 0.12 }); this.growlAt = this.now + 8; break;
      case 'tear': this.#tear(e, at); break;
      case 'drop': this.#endPull(); this.#shot('drop', at); this.#shot('growl', at, { gain: 0.8, delay: 0.3, rate: 1.08 }); break;
      case 'caught': this.#caught(e, at); break;
      case 'tagged': this.#shot('tagged', at); this.#shot('grab', at, { gain: 0.35 }); if (e.target === self) this.#shot('omen', null, { gain: 0.5, rate: 1.15 }); break;
      case 'frozen': this.#shot('freeze', at); if (e.target === self) this.#shot('omen', null, { gain: 0.35, rate: 1.3 }); break;
      case 'thawed': this.#shot('thaw', at); break;
      case 'sonar': this.#shot('sonar'); break;
      case 'mako': this.#shot('makoWake', null, { gain: mine ? 1 : this.ear.y < -2 ? 0.5 : 0.15 }); break;
      case 'reveal': this.omenAt = this.now; break;                    // chega antes da primeira cena: toca em update()
      case 'hunt': this.#shot('hunt'); this.#roar(0.9); break;
      case 'roar': this.#shot('roar', at, { gain: mine ? 0.75 : 1 }); this.roarAt = this.now + 12; this.growlAt = this.now + 9; break;
      case 'dash': this.#shot('swing', at, { gain: 1.4, rate: 0.8, range: 26 }); this.#shot('growl', at, { gain: mine ? 0.5 : 1, rate: 1.25 }); this.growlAt = this.now + 6; break;
      case 'result': this.#shot(this.#won(e.winner) ? 'roundWin' : 'roundLose'); break;
      case 'vote': this.#shot('vote'); break;
      case 'voted': this.#shot('uiClick'); break;
      case 'end': this.#shot('roundWin', null, { gain: 0.7 }); break;
      default:
    }
  }

  #monster() { return this.scene?.players.find((p) => p.monster && p.alive); }
  #player(id) { return this.scene?.players.find((p) => p.id === id); }

  #won(winner) {
    const hunter = !!(this.scene?.isMonster || this.#player(this.scene?.selfId)?.hunter);
    return (winner === 'monster') === hunter;
  }

  #land(e, at) {
    const speed = e.speed ?? 4, hard = speed > 8.2;
    this.#shot(hard ? 'landHard' : 'land', at, { gain: clamp(speed / 7, 0.35, 1) });
    if (at && this.#player(e.by)?.monster) this.#shot('monsterStep', at, { rate: 0.9 });
  }

  /** Mão que toca algo. Correndo, cada passada é uma agarrada no chão: som de apoio, leve e variado. */
  #grip(e, at) {
    const p = at ? this.#player(e.by) : this.scene?.move, side = e.hand === 0 ? -0.22 : e.hand === 1 ? 0.22 : 0;
    const speed = p?.vel ? speedOf(p.vel) : 0, tag = e.box?.tag;
    const floor = at ? !p?.climbing && Math.abs(p?.vel?.y ?? 0) < 3 : e.point && p ? e.point.y < p.pos.y + 0.3 : false;
    if (floor && speed > 1.2) {
      const w = this.#walker(at ? e.by : 'me');
      w.strideAt = this.now;
      if (at === null && e.hand !== undefined) this.stride[e.hand] = true;
      this.#footfall(at, at ? p.monster : this.scene.isMonster, clamp(0.32 + speed / 12, 0.4, 0.85) * between(0.8, 1), side);
      if (METAL.has(tag)) this.#shot('gripMetal', at, { gain: 0.25, pan: side });
      return;
    }
    if (at === null && e.hand !== undefined) this.stride[e.hand] = false;
    this.#shot(METAL.has(tag) ? 'gripMetal' : 'grip', at, { gain: 0.8, pan: side });
  }

  #tear(e, at) {
    this.#endPull();
    this.#shot(e.part === 'head' ? 'tearHead' : 'tearArm', at);
    this.#shot('growl', at, { gain: 0.7, delay: 0.55 });
    // Sem o segundo braço o corpo desaba.
    const lost = (this.#player(e.target)?.lost ?? 0) | (e.part === 'armL' ? 1 : e.part === 'armR' ? 2 : 0);
    if (e.part !== 'head' && (lost & 3) === 3) this.#shot('bodyFall', at, { delay: 0.5 });
  }

  #caught(e, at) {
    if (e.cause === 'mako') { this.#shot('makoHit', at); this.#shot('waterSplash', at, { gain: 0.8, delay: 0.05 }); } else this.#shot('bodyFall', at, { delay: 0.35 });
    this.#shot('caught', at);
  }

  #roar(gain = 1) {
    const m = this.#monster();
    if (!m) return;
    this.roarAt = this.now + 26; this.growlAt = this.now + 9;
    this.#shot('roar', m.id === this.scene.selfId ? null : m.pos, { gain });
  }

  // ---------------------------------------------------------------- quadro a quadro

  update(dt, scene) {
    this.now += dt;
    if (!this.ctx) return;
    this.rays = RAYS_PER_FRAME;
    this.#setLive(!!scene);
    this.scene = scene;
    if (!scene) { this.#silence(); this.#speech(dt); return; }
    if (scene.map !== this.map) { this.map = scene.map; this.#resetRound(); }
    if (this.omenAt !== null) { if (this.now - this.omenAt < 3) this.#shot('omen'); this.omenAt = null; }
    this.#listen(scene);
    this.#space(scene);
    const self = scene.players.find((p) => p.id === scene.selfId);
    this.#tension(dt, scene, self);
    this.#creatures(scene);
    this.#bodies(dt, scene);
    this.#ownHands(scene);
    this.#hold(scene);
    this.#scatter(scene);
    this.#follow();
    this.#speech(dt);
  }

  // ---------------------------------------------------------------- voz dos jogadores

  addVoice(id, stream) {
    this.dropVoice(id);
    if (!this.ctx) return;
    // O Chrome só entrega o som da rede ao WebAudio se um elemento também estiver tocando; por isso o mudo.
    const tag = new Audio();
    tag.srcObject = stream; tag.muted = true; tag.play().catch(() => {});
    const v = this.#chain('people', this.bus.people, { x: 0, y: -99, z: 0 }, GAME.voice.range, {});
    Object.assign(v, { tag, level: 0, quiet: 9, loud: 0, flat: this.#gain(0, this.bus.talk), plain: false });
    try {
      v.src = this.ctx.createMediaStreamSource(stream);
      v.meter = this.ctx.createAnalyser(); v.meter.fftSize = 1024; v.buffer = new Float32Array(1024);
      for (const n of [v.head, v.flat, v.meter]) v.src.connect(n);
    } catch { v.plain = true; tag.muted = false; }          // navegador que não deixa misturar: toca pelo elemento, só com o volume
    this.people.set(id, v);
  }

  dropVoice(id) {
    const v = this.people.get(id);
    if (!v) return;
    this.people.delete(id);
    v.tag.pause(); v.tag.srcObject = null;
    for (const n of [...v.nodes, v.flat, v.src, v.meter]) n?.disconnect();
  }

  /** Quem está falando e dá para ouvir daqui. */
  get talkers() { return [...this.people].filter(([, v]) => v.quiet < 0.3 && v.loud > 0.02).map(([id]) => id); }

  /**
   * Na rodada a voz sai de onde a pessoa está. Quem morreu só é ouvido por quem também morreu, para não entregar
   * ninguém; na sala, na votação e no resultado todos se ouvem.
   */
  #speech(dt) {
    const { scene } = this, t = this.ctx.currentTime;
    this.rays = this.people.size;
    for (const [id, v] of this.people) {
      const p = scene?.players.find((x) => x.id === id), round = !!scene && scene.phase !== 'result';
      const near = round && !!p?.alive, flat = !round || (!p?.alive && !scene.controlling);
      if (near) { v.pos.x = p.pos.x; v.pos.y = p.pos.y; v.pos.z = p.pos.z; v.level = 1.9; this.#place(v); } else v.head.gain.setTargetAtTime(0, t, 0.05);
      v.flat.gain.setTargetAtTime(flat ? 1 : 0, t, 0.08);
      v.loud = flat ? 1 : near ? v.near : 0;
      if (v.plain) { v.tag.volume = clamp(v.loud * 1.3, 0, 1) * (this.muted ? 0 : 1); v.quiet = 9; continue; }
      v.quiet = levelOf(v.meter, v.buffer) > 0.008 ? 0 : v.quiet + dt;
    }
  }

  /** Mundo ligado ou desligado (menu e pausa). */
  #setLive(on) {
    if (!this.ctx || on === this.live) return;
    this.live = on;
    this.world.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, on ? 0.25 : 0.12);
    this.quietSince = this.now;
  }

  #silence() {
    if (this.now - this.quietSince < 1.2) return;              // espera o volume chegar a zero
    for (const [name, l] of this.layers) this.#endLayer(name, l);
    for (const v of [...this.voices]) if (!UI.has(v.name)) this.#stop(v);
    this.pull = null;
  }

  #listen(scene) {
    const { ear, yaw } = scene, L = this.ctx.listener, fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    this.ear.x = ear.x; this.ear.y = ear.y + EAR; this.ear.z = ear.z;
    if (L.positionX) {
      L.positionX.value = ear.x; L.positionY.value = ear.y + EAR; L.positionZ.value = ear.z;
      L.forwardX.value = fx; L.forwardY.value = 0; L.forwardZ.value = fz;
    } else { L.setPosition(ear.x, ear.y + EAR, ear.z); L.setOrientation(fx, 0, fz, 0, 1, 0); }
    if (scene.underwater === this.wet) return;
    this.wet = scene.underwater;
    this.water.frequency.setTargetAtTime(this.wet ? 420 : 20000, this.ctx.currentTime, this.wet ? 0.04 : 0.12);
  }

  /** Sala em volta: fundo do mapa, água por perto e se o eco é de corredor ou de galpão. */
  #space(scene) {
    const { map, ear } = scene, below = clamp((-1 - ear.y) / 3, 0, 1);
    if (this.now >= this.probeAt) {
      this.probeAt = this.now + 0.1;
      const a = this.probeTurn * Math.PI / 4;
      this.probe[this.probeTurn] = map.world.raycast(this.ear, { x: Math.sin(a), y: 0, z: Math.cos(a) }, 24)?.dist ?? 24;
      this.probeTurn = (this.probeTurn + 1) % 8;
      let sum = 0; for (const d of this.probe) sum += d;
      this.open = smooth(sum / 8, 3.5, 10);
      if (Math.abs(this.open - this.openSet) > 0.04) {
        this.openSet = this.open;
        const t = this.ctx.currentTime;
        this.rooms.corridor.gain.setTargetAtTime(1.1 * (1 - 0.7 * this.open), t, 0.6);
        this.rooms.hall.gain.setTargetAtTime(0.16 + 0.7 * this.open, t, 0.6);
      }
      let near = Infinity;
      for (const w of map.water) near = Math.min(near, Math.hypot(Math.max(w.min.x - ear.x, 0, ear.x - w.max.x), Math.max(w.min.z - ear.z, 0, ear.z - w.max.z)));
      this.waterNear = near;
    }
    const wet = this.wet;
    this.#layer(`room_${map.id}`, wet ? 0.25 : 1 - 0.45 * below, { tau: 1 });
    this.#layer('flooded', wet ? 0.3 : clamp(1 - this.waterNear / 16, 0, 1) * (0.08 + 0.92 * below), { tau: 0.5 });
    this.#layer('underwater', wet ? 1 : 0, { tau: wet ? 0.05 : 0.12 });
    this.#layer('drone', scene.phase === 'reveal' ? 1 : 0.7, { tau: 2 });
  }

  /** Medo: sobe depressa com o caçador perto e desce devagar. Comanda o coração e a música. */
  #tension(dt, scene, self) {
    const hunting = scene.phase === 'hunt', hunter = scene.isMonster || !!self?.hunter, held = scene.hold && scene.hold.prey === scene.selfId;
    const want = !hunting ? 0 : held ? 1 : clamp(1 - (scene.danger - 3) / 22, 0, 1);
    this.fear += (want - this.fear) * Math.min(1, dt * (want > this.fear ? 1.6 : 0.3));
    const f = this.fear;

    if (f > 0.06 && this.now >= this.beatAt) {
      this.beatAt = this.now + 1.12 - 0.7 * f;
      this.#shot('heartbeat', null, { gain: 0.2 + 0.8 * f, rate: 0.96 + 0.1 * f });
    }
    const mako = scene.mako, prey = mako && mako.target === scene.selfId && scene.controlling, near = mako ? clamp(1 - dist(mako.pos, scene.ear) / 26, 0, 1) : 0;
    const shark = prey ? 0.45 + 0.55 * near : mako?.target && scene.ear.y < -3.5 ? 0.35 * near : 0;
    this.#layer('makoTheme', hunting ? shark : 0, { tau: prey ? 0.35 : 1, rate: 0.92 + 0.36 * near * (prey ? 1 : 0.5), fromStart: true });

    // Quem caça tem só o fundo; o fim do tempo aperta para todos. O Mako toma o lugar da música.
    const late = hunting && scene.time < 20 ? 0.55 : 0, room = 1 - 0.8 * shark;
    const low = hunting ? Math.max(hunter ? 0.35 : smooth(f, 0.08, 0.85), late) * room : 0, high = hunting && !hunter ? smooth(f, 0.5, 0.88) * room : 0;
    this.#layer('tension', high > 0 ? Math.max(low, 0.02) : low, { tau: 0.9, sync: 'chase' });
    this.#layer('chase', high, { tau: high > (this.layers.get('chase')?.target ?? 0) ? 0.5 : 2.2, sync: 'tension' });
  }

  /** Voz do monstro: respiração presa ao corpo e rosnados, também ao dar de cara. O rugido é só do poder e do começo da caçada. */
  #creatures(scene) {
    const m = this.#monster(), self = m && m.id === scene.selfId, on = m && scene.phase !== 'result';
    if (!m || self) { if (this.layers.has('monsterBreath')) this.#layer('monsterBreath', 0, { pos: this.layers.get('monsterBreath').pos, tau: 0.3 }); }
    if (!on || self) return;
    const breath = this.#layer('monsterBreath', 1, { pos: m.pos, rate: 1 + 0.18 * clamp(speedOf(m.vel) / 6, 0, 1) });
    for (const v of this.voices) if (v.pos && (v.name === 'growl' || v.name === 'roar')) { v.pos.x = m.pos.x; v.pos.y = m.pos.y; v.pos.z = m.pos.z; }   // a voz anda com ele
    if (scene.phase !== 'hunt') return;
    const d = this.#distance(m.pos), sees = breath && breath.blocked === false && scene.controlling;
    if (sees && d < 11 && this.now > this.roarAt) { this.roarAt = this.now + 26; this.growlAt = this.now + 9; this.#shot('growl', m.pos, { gain: 1.2, rate: 0.9 }); }
    else if (this.now > this.growlAt && d < 30) { this.growlAt = this.now + between(8, 17) * (0.6 + d / 40); this.#shot('growl', m.pos, { gain: between(0.65, 1) }); }
  }

  #walker(id) {
    let w = this.walkers.get(id);
    if (!w) this.walkers.set(id, w = { walked: 0, strideAt: -9, stroke: 0, wet: null });
    return w;
  }

  /** Passos, nado e entrada na água de cada um, pelo movimento. */
  #bodies(dt, scene) {
    if (scene.controlling) this.#body(dt, 'me', scene.move, null, scene.isMonster, scene.move.waterDepth > 0.3);
    for (const p of scene.players) {
      if (!p.alive || (p.id === scene.selfId && scene.controlling) || distH(p.pos, scene.ear) > 34) continue;
      this.#body(dt, p.id, p, p.pos, p.monster, p.swimming);
    }
  }

  #body(dt, id, p, at, monster, wet) {
    const w = this.#walker(id), speed = speedOf(p.vel);
    if (w.wet !== null && wet !== w.wet) this.#shot(wet ? 'waterSplash' : 'waterExit', at, { gain: wet ? clamp(0.45 + Math.abs(p.vel.y) / 9, 0.45, 1) : 0.8 });
    w.wet = wet;
    if (wet) {
      w.stroke += dt * clamp(speed / 3, 0, 1.3);
      if (w.stroke > 0.8) { w.stroke = Math.random() * 0.12; this.#shot('swimStroke', at, { gain: 0.8 }); }
      return;
    }
    // Com as mãos no chão o som vem de cada agarrada, então aqui não conta.
    if (!p.onGround || speed < 0.9 || this.now - w.strideAt < 0.7) { w.walked = STEP * 0.6; return; }
    w.walked += speed * dt;
    const stride = monster ? STEP * 1.3 : STEP;
    if (w.walked < stride) return;
    w.walked %= stride;
    w.left = !w.left;
    this.#footfall(at, monster, clamp(0.25 + speed / 12, 0.3, 0.8), at ? 0 : w.left ? -0.15 : 0.15);
  }

  /** Um apoio no chão. O do monstro tem peso; para ele mesmo, bem mais baixo, senão cansa. */
  #footfall(at, monster, gain, pan) {
    if (monster) this.#shot('monsterStep', at, { gain: at ? gain * 1.2 : gain * 0.35, pan });
    if (!monster || !at) this.#shot('handStep', at, { gain, rate: between(0.95, 1.06) * (monster ? 0.85 : 1), pan });
  }

  /** Braço esticando e mão soltando, só do próprio jogador (os outros não se ouvem de longe). */
  #ownHands(scene) {
    if (!scene.controlling) return;
    for (let i = 0; i < 2; i++) {
      const h = scene.move.hands[i], pan = i ? 0.25 : -0.25;
      if (h.held && !this.held[i] && !h.gripping && this.now > this.swingAt) { this.swingAt = this.now + 0.3; this.#shot('swing', null, { gain: 0.7, pan }); }
      if (this.hands[i] && !h.gripping && !this.stride[i]) this.#shot('gripRelease', null, { gain: 0.8, pan });
      this.held[i] = h.held; this.hands[i] = h.gripping;
    }
  }

  /** Puxão na presa: um esforço que cresce e é cortado quando a parte sai ou a mão solta. */
  #hold(scene) {
    const h = scene.hold;
    if (!h || !(h.pull > 0)) { this.#endPull(); return; }
    if (this.pull) return;
    const mine = scene.isMonster || h.prey === scene.selfId;
    this.pull = this.#shot('tearPull', mine ? null : this.#player(h.prey)?.pos ?? null, { rate: h.part === 3 ? 1 : 1.25 }) ?? { done: true };
  }

  #endPull() {
    const v = this.pull;
    this.pull = null;
    if (v?.src && this.voices.includes(v)) this.#stop(v, 0.04);
  }

  /** De vez em quando, algo no prédio: estrutura, cano, pingo ou lâmpada. */
  #scatter(scene) {
    if (this.now < this.scatterAt) return;
    this.scatterAt = this.now + between(4, 13);
    if (this.wet) return;
    const below = scene.ear.y < -2, r = Math.random();
    let name = r < 0.28 ? 'groan' : r < 0.52 ? 'pipe' : r < (below ? 1 : 0.72) ? 'drip' : 'lamp';
    if (name === this.scatterLast) name = name === 'drip' ? 'pipe' : 'drip';
    this.scatterLast = name;
    const a = Math.random() * Math.PI * 2, d = name === 'lamp' ? between(4, 9) : name === 'drip' ? between(3, 10) : between(10, 22), e = this.ear;
    this.#shot(name, { x: e.x + Math.cos(a) * d, y: e.y + between(0, 1.6), z: e.z + Math.sin(a) * d }, { occlude: false, gain: between(0.6, 1) });
  }

  /** Atualiza quem ainda está tocando: a respiração todo quadro e as outras vozes em rodízio. */
  #follow() {
    const breath = this.layers.get('monsterBreath');
    if (breath?.pos) this.#place(breath);
    for (let k = 0, n = this.voices.length; k < 3 && k < n; k++) {
      const v = this.voices[this.turn++ % n];
      if (v.pos) this.#place(v);
    }
  }
}
