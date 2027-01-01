// Sala: a partida autoritativa e quem está conectado nela. Não sabe nada de WebSocket:
// recebe objetos {send(texto)}, então roda no servidor Node e também dentro do navegador (solo).
import { GAME } from '../../config/game.js';
import { Match } from '../round.js';
import { unpackInput, rayNearBody, packInfo, packMove, applyMove, packSnapshot, cleanName, cleanSignal } from './protocol.js';

const DT = GAME.fixedStep;
const MAX_CUSHION = 8;               // comandos em espera, no máximo, para cobrir falhas da rede (~130 ms)
const MAX_BACKLOG = 45;              // fila acima disto só viraria atraso permanente
const IDLE_HANDS = () => [{ held: false, dragX: 0, dragY: 0 }, { held: false, dragX: 0, dragY: 0 }];

export class Room {
  constructor(code, seed) {
    this.code = code;
    this.match = new Match(seed);
    this.clients = new Map();        // playerId -> cliente
    this.acc = 0; this.tick = 0; this.links = 0;
    this.gone = new Map();           // chave da aba -> corpo que ela deixou, para quem recarrega a página
    this.pending = [];               // eventos desde o último retrato
  }

  get empty() { return this.clients.size === 0; }
  get hostId() { return this.clients.keys().next().value ?? 0; }

  /** socket: { send(texto) }, que devolve false quando descartou. key identifica a aba, para ela poder voltar. */
  join(socket, name, key = '') {
    name = this.#freeName(cleanName(name));
    const p = this.#comeBack(key, name) ?? this.match.addHuman(name);
    if (!p) { socket.send(JSON.stringify({ t: 'full' })); return null; }
    const c = { socket, player: p, key, queue: [], ack: 0, budget: GAME.net.maxInputBurst, silent: 0, cushion: 0, info: '',
      link: ++this.links, voice: 0 };      // link: número desta conexão (o corpo pode trocar de dono); voice: 0 fora, 1 só ouvindo, 2 microfone ligado
    this.clients.set(p.id, c);
    socket.send(JSON.stringify({ t: 'hi', id: p.id, room: this.code }));
    return c;
  }

  leave(c) {
    if (this.clients.get(c.player.id) !== c) return;
    this.clients.delete(c.player.id);
    this.match.removeHuman(c.player);
    if (!c.key) return;
    this.gone.delete(c.key); this.gone.set(c.key, c.player);
    if (this.gone.size > 16) this.gone.delete(this.gone.keys().next().value);
  }

  /** Quem caiu ou recarregou retoma o mesmo corpo e os pontos, se o bot que assumiu ainda está nele. */
  #comeBack(key, name) {
    const p = key && this.gone.get(key);
    if (!p || !p.isBot || !this.match.players.includes(p)) return null;
    this.gone.delete(key);
    this.match.returnHuman(p, name);
    return p;
  }

  /** Dois "Ana" na mesma sala: o segundo vira "Ana 2". */
  #freeName(name) {
    const used = new Set([...this.clients.values()].map((c) => c.player.name));
    let free = name;
    for (let n = 2; used.has(free); n++) free = `${[...name].slice(0, 12).join('').trim()} ${n}`;
    return free;
  }

  receive(c, text) {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'in' && Array.isArray(m.c)) {
      for (const raw of m.c.slice(0, 60)) {
        const i = unpackInput(raw);
        if (i && i.seq > c.ack && c.queue.length < 120 && i.seq > (c.queue.at(-1)?.seq ?? 0)) c.queue.push(i);
      }
    } else if (m.t === 'vote' && Number.isInteger(m.i)) this.match.vote(c.player, m.i);
    else if (m.t === 'mode' && c.player.id === this.hostId) this.match.setMode(m.mode);
    else if (m.t === 'pick' && c.player.id === this.hostId) this.match.choose(m);
    else if (m.t === 'start' && c.player.id === this.hostId) this.match.start(m.mode);
    else if (m.t === 'voice' && [0, 1, 2].includes(m.on)) c.voice = m.on;
    else if (m.t === 'rtc') this.#relay(c, m);
    else if (m.t === 'ping' && Number.isFinite(m.at)) c.socket.send(JSON.stringify({ t: 'pong', at: m.at }));
  }

  /** Entrega um bilhete da voz, só entre dois que escolheram entrar nela. */
  #relay(c, m) {
    const to = this.clients.get(m.to), d = cleanSignal(m.d);
    if (!d || !to || to === c || to.link !== m.link || !c.voice || !to.voice) return;
    to.socket.send(JSON.stringify({ t: 'rtc', from: c.player.id, link: c.link, d }));
  }

  /** Avança o relógio real. Quem chama passa quanto tempo passou. */
  update(elapsed) {
    this.acc = Math.min(this.acc + elapsed, 0.25);
    while (this.acc >= DT) { this.acc -= DT; this.step(); }
  }

  step() {
    this.tick++;
    for (const c of this.clients.values()) this.#runCommands(c);
    this.match.step(DT);
    this.pending.push(...this.match.events);
    this.match.events.length = 0;
    if (this.tick % GAME.net.snapshotEvery === 0) this.broadcast();
  }

  /**
   * Cada comando vale um passo de física do dono. O saldo cresce no ritmo do relógio do servidor,
   * então mandar comandos mais rápido que o tempo real não faz ninguém correr mais.
   */
  #runCommands(c) {
    c.budget = Math.min(c.budget + 1, GAME.net.maxInputBurst);
    if (c.queue.length) {
      // A rede entrega em rajadas. Uma pequena reserva deixa gastar um comando por passo, e os outros
      // veem este corpo andar liso; o que passar da reserva é recuperado aos poucos.
      // Cada falta soma à reserva: rajadas regulares de 5 só param de faltar com 4 guardados, não com 1.
      if (c.queue.length > 1 && c.silent <= GAME.net.silenceSteps) c.cushion = Math.min(MAX_CUSHION, c.cushion + c.silent);
      c.cushion = Math.max(0, c.cushion - 1 / 180);
      const extra = c.queue.length - 1 - Math.ceil(c.cushion);
      let run = Math.min(Math.floor(c.budget), extra > 0 ? 1 + Math.ceil(extra / 4) : 1);
      while (run-- > 0) {
        const i = c.queue.shift();
        c.ack = i.seq; c.budget--;
        this.match.stepHuman(c.player, rayNearBody(i, c.player.move), DT);
      }
      // Sem saldo para recuperar (o servidor engasgou, ou o cliente corre demais): descarta o atraso.
      if (c.queue.length > MAX_BACKLOG) c.ack = c.queue.splice(0, c.queue.length - MAX_CUSHION).at(-1).seq;
      c.silent = 0;
      return;
    }
    if (!this.match.playing || !c.player.alive) { c.silent = 0; return; }      // sem corpo não há o que mandar
    c.silent++;
    if (c.silent > GAME.net.silenceSteps) {      // conexão muda: a gravidade continua valendo
      const s = c.player.move;
      this.match.stepHuman(c.player, { forward: 0, strafe: 0, yaw: s.yaw, pitch: s.pitch, jumpHeld: s.jumpCharge > 0, hands: IDLE_HANDS() }, DT);     // carregando: o silêncio não solta o pulo
      c.budget = Math.max(0, c.budget - 1);
    }
  }

  /** Segundos até este corpo ser descongelado, quando já dá para saber: o cliente prevê a soltura. */
  #thawTime(p) {
    const m = this.match;
    if (!p.move.frozen) return 0;
    if (p.isMonster && m.phase === 'reveal') return m.time;
    if (m.isTag) return p.stun;                  // acabou de virar pegador; no Congela ninguém sabe quando será salvo
    return p.isMonster && m.phase === 'hunt' && !m.hold ? m.pause : 0;      // a presa só sai quando o esforço encher
  }

  broadcast() {
    const info = JSON.stringify({ t: 'info', ...packInfo(this.match), host: this.hostId, room: this.code,
      voice: [...this.clients.values()].filter((c) => c.voice).map((c) => [c.player.id, c.link, c.voice]) });
    for (const c of this.clients.values()) if (c.info !== info && c.socket.send(info) !== false) c.info = info;
    const snap = packSnapshot(this.match);
    snap.t = 'snap'; snap.k = this.tick;
    if (this.pending.length) { snap.ev = this.pending.map(slimEvent); this.pending = []; }
    const shared = JSON.stringify(snap).slice(0, -1);
    for (const c of this.clients.values()) {
      if (c.info !== info) continue;             // conexão entupida: retrato sem o estado da sala não serve
      const s = c.player.move, thaw = this.#thawTime(c.player);
      let own = '';
      if (c.player.alive) {
        const packed = packMove(s);
        // O servidor segue do mesmo estado arredondado que mandou: um cronômetro que zera um passo antes
        // de um lado só (mão, borda, pulo) já bastaria para a previsão errar.
        if (this.match.map) applyMove(s, packed, this.match.map.world);
        own = `,"me":${JSON.stringify(packed)}`;
      }
      c.socket.send(`${shared},"ack":${c.ack}${own}${thaw > 0 ? `,"fz":${thaw.toFixed(4)}` : ''}}`);
    }
  }
}

function slimEvent(e) {
  if (!e.pos) return e;
  const r = (x) => Math.round(x * 100) / 100;
  return { ...e, pos: { x: r(e.pos.x), y: r(e.pos.y), z: r(e.pos.z) } };
}
