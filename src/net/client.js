// Lado do cliente: prevê o próprio corpo, corrige com o que o servidor calculou e interpola os outros.
// Não desenha nem lê teclado, então os testes usam esta mesma classe em Node.
import { GAME } from '../../config/game.js';
import { createMap } from '../meshmap.js';
import { createMoveState, stepMovement } from '../movement.js';
import { packInput, unpackInput, applyMove } from './protocol.js';
import { aimedPart, findPrey } from '../monster.js';
import { v3, lerp, wrapAngle, dist, yawOf, sub } from '../vec.js';

const DT = GAME.fixedStep;
const MAX_EVENTS = 60;
const MAX_DELAY = 0.35;                    // teto do atraso de interpolação em rede ruim (s)

export class NetClient {
  /** transport: { send(texto), onmessage, onclose } */
  constructor(transport) {
    this.transport = transport;
    transport.onmessage = (text) => this.#receive(JSON.parse(text));
    this.id = 0; this.room = '';
    this.info = null; this.map = null;
    this.phase = 'lobby'; this.time = 0;
    this.sonarNext = 0; this.sonarActive = 0;
    this.hold = null;                      // presa na mão do monstro: { prey, hand, part, pull, effort, firm }
    this.move = createMoveState(v3());     // corpo previsto
    this.prev = v3();                      // posição do passo anterior, para desenhar entre passos
    this.alive = false;
    this.seq = 0; this.unacked = []; this.outbox = [];
    this.acc = 0; this.clock = 0;
    this.snaps = []; this.offset = null;   // relógio do servidor - relógio local
    this.smooth = v3();                    // correção ainda não mostrada na câmera
    this.thaw = null;                      // s até o servidor descongelar este corpo, quando ele sabe
    this.bodies = [];                      // os outros, como o mapa previsto precisa (portas, plataformas)
    this.late = 0;                         // quanto os retratos têm atrasado além do melhor caso (s)
    this.delay = GAME.net.interpolationDelay;
    this.stats = { corrections: 0, maxError: 0, lastError: 0, rtt: 0 };
    this.events = [];                      // do servidor; a tela e o som consomem
    this.localEvents = [];                 // da previsão (passos, agarradas): resposta imediata
    this.signals = [];                     // bilhetes da voz que chegaram; voice.js consome
    this.lan = '';                         // endereço da máquina na rede local, se o servidor atende por ela
    this.onfull = null; this.pingAt = 0; this.heardAt = 0;
  }

  send(o) { this.transport.send(JSON.stringify(o)); }
  vote(i) { this.send({ t: 'vote', i }); }
  /** Só o anfitrião: escolhe o modo na sala ('monster', 'tag' ou 'freeze') e começa. */
  setMode(mode) { this.send({ t: 'mode', mode }); }
  start(mode) { this.send({ t: 'start', mode }); }
  /** Só o anfitrião: { map } fixa o mapa (null = votação) e { hunter } quem começa caçando (0 = sorteio). */
  choose(pick) { this.send({ t: 'pick', ...pick }); }
  /** Voz: 0 fora, 1 só ouvindo, 2 microfone ligado. */
  setVoice(on) { this.send({ t: 'voice', on }); }
  /** Bilhete da voz para outro jogador; link é a conexão dele, para não cair em quem entrou no lugar. */
  signal(to, link, d) { this.send({ t: 'rtc', to, link, d }); }
  get mode() { return this.info?.mode ?? 'monster'; }
  /** Brincadeira de pegar: Tag ou Congela. */
  get isTag() { return this.mode !== 'monster'; }
  get isFreeze() { return this.mode === 'freeze'; }
  /** Modo Congela: este jogador é uma estátua agora. */
  get isIced() { return !!((this.snaps.at(-1)?.players.get(this.id)?.[1] ?? 0) & 256); }
  /** Este jogador é caçador agora: o monstro ou um pegador do Tag e do Congela. */
  get isHunter() { return !!((this.snaps.at(-1)?.players.get(this.id)?.[1] ?? 0) & 128); }
  /** Quem a câmera de espectador acompanha. */
  get watchId() { return this.info?.first ?? 0; }
  get me() { return this.info?.roster.find((p) => p.id === this.id) ?? null; }
  get isMonster() { return !!this.info && this.info.monster === this.id; }
  get isHost() { return !!this.info && this.info.host === this.id; }
  get playing() { return this.map !== null && ['reveal', 'hunt', 'result'].includes(this.phase); }
  get controlling() { return this.playing && this.alive; }
  /** O monstro está segurando este jogador agora. */
  get isHeld() { return this.hold?.prey === this.id; }
  /** Segundos sem ouvir o servidor, que fala 30 vezes por segundo em todas as fases. */
  get silence() { return this.clock - this.heardAt; }
  /** Monstro: id de quem dá para agarrar com F agora, na mesma conta do servidor; 0 se ninguém. */
  get preyInReach() {
    if (!this.controlling || !this.isMonster || this.phase !== 'hunt' || this.hold || this.move.frozen) return 0;
    const others = this.sampleWorld().players.map((p) => ({ id: p.id, alive: p.alive, move: { pos: p.pos } }));
    return findPrey({ id: this.id, move: this.move }, others, this.map.world)?.id ?? 0;
  }
  /** Parte na mira de quem segura, sem esperar o servidor (1 braço esquerdo, 2 direito, 3 cabeça). */
  get aimedPart() {
    if (!this.hold || !this.isMonster) return this.hold?.part ?? 0;
    if (this.hold.pull > 0) return this.hold.part;
    const p = this.snaps.at(-1)?.players.get(this.hold.prey);
    return p ? aimedPart(this.move.pos, this.look?.yaw ?? this.move.yaw, this.look?.pitch ?? this.move.pitch, v3(p[2], p[3], p[4]), (p[1] >> 4) & 7) : 0;
  }

  // ---------------------------------------------------------------- receber

  #receive(m) {
    this.heardAt = this.clock;
    if (m.t === 'hi') { this.id = m.id; this.room = m.room; }
    else if (m.t === 'full') this.onfull?.(m.why ?? 'room');
    else if (m.t === 'lan') this.lan = m.url;
    else if (m.t === 'info') this.#applyInfo(m);
    else if (m.t === 'snap') this.#applySnap(m);
    else if (m.t === 'rtc') { if (this.signals.length < 200) this.signals.push(m); }
    else if (m.t === 'pong') this.stats.rtt = this.clock - m.at;
  }

  #applyInfo(m) {
    const old = this.info;
    this.info = m;
    if (!m.map) this.map = null;
    else if (!this.map || old?.map !== m.map || old?.round !== m.round) {
      this.map = createMap(m.map, { dry: m.mode !== 'monster' });
      this.snaps = []; this.unacked = []; this.smooth = v3();
      this.move = createMoveState(v3());
    }
    if (!this.map) return;
    this.map.windows.forEach((w, i) => { if (m.broken[i] && !w.broken) this.map.applyBroken(w); });
    this.map.items.forEach((it, i) => {
      const p = m.items[i];
      it.state = p ? 'world' : 'gone';
      if (p) it.pos = v3(p[0], p[1], p[2]);
    });
    if (this.map.hatch) this.map.setHatch(m.hatch);
  }

  #applySnap(m) {
    this.phase = m.ph; this.time = m.tm; this.sonarNext = m.sn; this.sonarActive = m.sa;
    this.hold = m.hd ? { prey: m.hd[0], hand: m.hd[1], part: m.hd[2], pull: m.hd[3], effort: m.hd[4], firm: !!m.hd[5] } : null;
    if (m.ev) {
      this.events.push(...m.ev);
      if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);   // aba em segundo plano
    }

    const at = m.k * DT;
    const off = at - this.clock;
    // Segue o retrato mais "adiantado" e cede devagar: absorve variação de latência.
    this.offset = this.offset === null || Math.abs(off - this.offset) > 1 ? off : Math.max(off, this.offset - 0.0005);
    this.late = Math.max(this.offset - off, this.late * 0.995);
    this.snaps.push({ at, players: new Map(m.pl.map((a) => [a[0], a])), mako: m.mk });
    while (this.snaps.length > 2 && this.snaps[1].at < at - 1) this.snaps.shift();

    if (!this.map) return;
    this.#restoreWorld(m);
    const wasAlive = this.alive;
    this.alive = !!m.me;
    if (m.me) this.#reconcile(m, !wasAlive);
  }

  /** Mapa como o servidor o tinha neste retrato; o que a previsão adiantou é refeito em #predict. */
  #restoreWorld(m) {
    const { map, info } = this;
    map.platforms.forEach((p, i) => map.placePlatform(p, m.pf[i] ?? 0));
    map.doors.forEach((d, i) => { d.t = m.dt[i] ?? 0; d.open = !!(info.doors[i] & 1); d.locked = !!(info.doors[i] & 2); map.placeDoor(d); });
    map.windows.forEach((w, i) => { if (w.broken && !info.broken[i]) { w.broken = false; w.box.solid = true; } });
    if (map.hatch) { map.setHatch(info.hatch); map.hatch.hold = info.hatch ? 1 : 0; }
    this.bodies = m.pl.filter((p) => p[0] !== this.id && p[1] & 1).map((p) => {
      const pos = v3(p[2], p[3], p[4]);
      const under = p[1] & 2 && map.platforms.find((f) => Math.abs(f.pos.x - pos.x) < 1.1 && Math.abs(f.pos.z - pos.z) < 1.1 && Math.abs(f.box.max.y - pos.y) < 0.1);
      return { alive: true, move: { pos, groundBox: under ? under.box : null } };
    });
  }

  /** Um passo previsto, na mesma ordem do servidor: o corpo e depois portas e plataformas. */
  #predict(input) {
    const s = this.move;
    if (s.frozen && this.thaw !== null) {
      if (this.thaw < 1e-6) { s.frozen = false; this.thaw = null; } else this.thaw -= DT;
    }
    stepMovement(s, input, this.map.world, DT);
    for (const e of s.events) if (e.type === 'break') e.window = this.map.breakWindow(e.box)?.id ?? -1;
    if (input.use && !s.frozen) {              // a própria porta abre na hora; item e máquina esperam o servidor
      const who = { id: this.id, move: s, carrying: this.me?.carrying ?? [], hasCard: !!this.me?.card, isMonster: this.isHunter };
      const t = this.map.findInteractable(who);
      if (t?.kind === 'door') this.map.toggleDoor(t.ref, who);
    }
    this.map.step(DT, [{ alive: true, move: s }, ...this.bodies]);
  }

  /** Volta ao estado do servidor e refaz os comandos que ele ainda não viu. */
  #reconcile(m, fresh) {
    const before = { ...this.move.pos }, step = this.move.stepOffset;
    applyMove(this.move, m.me, this.map.world);
    this.thaw = m.fz ?? null;
    this.unacked = this.playing ? this.unacked.filter((i) => i.seq > m.ack) : [];
    for (const i of this.unacked) { this.#predict(i); this.move.events.length = 0; }   // refeito não toca som de novo
    this.move.stepOffset = step;            // nem somam o mesmo degrau duas vezes na câmera

    const e = dist(before, this.move.pos);
    // Nasceu, foi levado para longe ou a rodada acabou: não há o que suavizar.
    if (fresh || e > 2.5 || !this.playing) { this.prev = { ...this.move.pos }; this.smooth = v3(); return; }
    this.stats.lastError = e;
    // Na mão do monstro quem move o corpo é ele: não há o que prever.
    if (e > 0.01 && !this.isHeld) { this.stats.corrections++; this.stats.maxError = Math.max(this.stats.maxError, e); }
    const dx = this.move.pos.x - before.x, dy = this.move.pos.y - before.y, dz = this.move.pos.z - before.z;
    this.prev.x += dx; this.prev.y += dy; this.prev.z += dz;
    this.smooth.x -= dx; this.smooth.y -= dy; this.smooth.z -= dz;
  }

  // ---------------------------------------------------------------- avançar

  /** sample() devolve a intenção do jogador para um passo; é chamado uma vez por passo fixo. */
  update(elapsed, sample) {
    this.clock += elapsed;
    if (this.clock - this.pingAt > 1) { this.pingAt = this.clock; this.send({ t: 'ping', at: this.clock }); }
    this.acc = Math.min(this.acc + elapsed, 0.25);
    while (this.acc >= DT) { this.acc -= DT; this.#step(sample); }
    if (this.outbox.length) { this.send({ t: 'in', c: this.outbox }); this.outbox = []; }
    const target = Math.min(MAX_DELAY, Math.max(GAME.net.interpolationDelay, this.late + 0.05));
    this.delay += Math.max(-0.05 * elapsed, Math.min(0.25 * elapsed, target - this.delay));   // muda devagar: sem salto
    // Correção pequena some logo; a grande (o monstro para ao agarrar) desliza, sem tranco na câmera.
    const k = Math.exp(-elapsed * (Math.hypot(this.smooth.x, this.smooth.y, this.smooth.z) > 0.25 ? 8 : 14));
    this.smooth.x *= k; this.smooth.y *= k; this.smooth.z *= k;
  }

  #step(sample) {
    if (!this.controlling) { sample(); return; }
    const packed = packInput(++this.seq, sample());
    const input = unpackInput(packed);
    this.outbox.push(packed);
    this.unacked.push(input);
    if (this.unacked.length > 120) this.unacked.shift();
    this.prev = { ...this.move.pos };
    this.#predict(input);
    for (const e of this.move.events) {
      if (e.type !== 'break') this.localEvents.push(e);
      else if (e.window >= 0) this.localEvents.push({ type: 'glass', window: e.window, pos: e.point });
    }
    this.move.events.length = 0;
  }

  /** Posição dos pés para desenhar agora. */
  viewPosition() {
    const t = this.acc / DT, a = this.prev, b = this.move.pos, s = this.smooth;
    return v3(lerp(a.x, b.x, t) + s.x, lerp(a.y, b.y, t) + s.y, lerp(a.z, b.z, t) + s.z);
  }

  /** Outros jogadores e Mako, interpolados um pouco no passado para o movimento ficar contínuo. */
  sampleWorld() {
    const t = this.clock + (this.offset ?? 0) - this.delay;
    let a = this.snaps[0], b = a;
    for (const s of this.snaps) { if (s.at <= t) a = b = s; else { b = s; break; } }
    if (!a) return { players: [], mako: null };
    const k = b.at > a.at ? Math.max(0, Math.min(1, (t - a.at) / (b.at - a.at))) : 0;
    const players = [];
    for (const [id, p] of a.players) {
      const q = b.players.get(id) ?? p;
      const jump = Math.hypot(q[2] - p[2], q[3] - p[3], q[4] - p[4]) > 3;   // renasceu: não desliza
      const f = jump ? 1 : k, hand = (i) => (Array.isArray(q[i]) ? v3(q[i][0], q[i][1], q[i][2]) : Array.isArray(p[i]) ? q[i] : lerp(p[i], q[i], f));
      players.push({
        id, alive: !!(q[1] & 1), onGround: !!(q[1] & 2), swimming: !!(q[1] & 4), climbing: !!(q[1] & 8),
        lost: (q[1] >> 4) & 7, hunter: !!(q[1] & 128), ice: !!(q[1] & 256), heldBy: 0, holding: null,
        pos: v3(lerp(p[2], q[2], f), lerp(p[3], q[3], f), lerp(p[4], q[4], f)),
        vel: v3(q[5], q[6], q[7]), yaw: p[8] + wrapAngle(q[8] - p[8]) * f, pitch: lerp(p[9], q[9], f),
        hands: [hand(10), hand(11)],
      });
    }
    // Presa na mão: fica de frente para o monstro, e cada um sabe com quem está.
    const prey = this.hold && players.find((p) => p.id === this.hold.prey), monster = prey && players.find((p) => p.id === this.info?.monster);
    if (monster) {
      prey.heldBy = monster.id; monster.holding = this.hold;
      prey.yaw = yawOf(sub(monster.id === this.id ? this.move.pos : monster.pos, prey.pos));
    }
    let mako = null;
    if (a.mako && b.mako) {
      const [m, n] = [a.mako, b.mako];
      mako = { pos: v3(lerp(m[0], n[0], k), lerp(m[1], n[1], k), lerp(m[2], n[2], k)), yaw: m[3] + wrapAngle(n[3] - m[3]) * k, target: n[4] };
    }
    return { players, mako };
  }
}
