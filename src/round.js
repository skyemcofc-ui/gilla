// Partida: lobby -> [voto -> revelação -> caçada -> resultado] x rodadas -> fim.
// Três modos: 'monster' (um monstro caça e arranca partes), 'tag' (quem é tocado vira pegador) e 'freeze'
// (Congela: quem é tocado vira estátua até um amigo encostar).
// Pura simulação. Quem chama fornece os comandos dos humanos (stepHuman) e o relógio (step).
import { GAME } from '../config/game.js';
import { MAPS } from './mapdata.js';
import { createMap } from './meshmap.js';
import { Player } from './player.js';
import { MonsterBag, Sonar, Mako, findTagged, findPrey, touching, aimedPart, partGone, partBit, canMove, PARTS } from './monster.js';
import { LOST } from './movement.js';
import { BotBrain } from './bots.js';
import { makeRng, v3, copy, dist, yawOf, sub } from './vec.js';

// Mapas em que os bots votam: os principais ou, quando nenhum está marcado, todos.
const MAIN = MAPS.some((m) => m.main) ? MAPS.flatMap((m, i) => (m.main ? [i] : [])) : MAPS.map((_, i) => i);
export const MODES = ['monster', 'tag', 'freeze'];
const BOT_NAMES = ['Tião', 'Bugre', 'Nara', 'Zeca', 'Moema', 'Faísca', 'Cotia'];

export class Match {
  constructor(seed = (Math.random() * 2 ** 32) >>> 0) {
    this.rng = makeRng(seed);
    this.players = [];
    this.nextId = 1;
    this.phase = 'lobby'; this.time = 0; this.round = 0;
    this.mode = 'monster';
    this.map = null; this.mako = null; this.monster = null;
    this.hold = null;            // presa na mão do monstro: { prey, hand, firm, time, part, pull, ready, clicks, effort }
    this.sonar = new Sonar();
    this.votes = new Map(); this.voteWinner = null;
    this.choice = { map: null, hunter: 0 };      // do dono da sala: índice do mapa (null = votação) e id de quem caça (0 = sorteio)
    this.bag = new MonsterBag(this.rng);
    this.result = null;
    this.events = [];            // esvaziado por quem transmite/desenha
    this.fillBots();
  }

  emit(type, data = {}) { this.events.push({ type, ...data }); }
  player(id) { return this.players.find((p) => p.id === id); }
  get humans() { return this.players.filter((p) => !p.isBot); }

  // ---------------------------------------------------------------- vagas

  #newPlayer(name, isBot) {
    let seat = 0;
    while (this.players.some((p) => p.seat === seat)) seat++;
    const p = new Player({ id: this.nextId++, name, isBot, seat });
    if (isBot) p.brain = new BotBrain(this.rng);
    this.players.push(p);
    return p;
  }

  /** Mantém matchSize participantes: cria bots nas vagas livres e tira os que sobram. */
  fillBots() {
    while (this.players.length < GAME.matchSize) {
      const used = new Set(this.players.map((p) => p.name));
      this.#newPlayer(BOT_NAMES.find((n) => !used.has(n)) ?? 'Bot', true);
    }
    while (this.players.length > GAME.matchSize) {
      const i = this.players.findLastIndex((p) => p.isBot);
      if (i < 0) break;
      this.players.splice(i, 1);
    }
  }

  /** Humano entra: assume o corpo de um bot (de preferência vivo) ou ganha uma vaga nova. */
  addHuman(name) {
    if (this.humans.length >= GAME.maxHumans) return null;
    const bots = this.players.filter((p) => p.isBot);
    const bot = bots.find((p) => p.alive && !p.isMonster && !p.ice) ?? bots.find((p) => !p.isMonster) ?? bots[0];
    let p = bot;
    if (bot) { this.#unchoose(bot); bot.isBot = false; bot.brain = null; bot.name = name; bot.resetMatch(); }
    else p = this.#newPlayer(name, false);     // entra assistindo até a próxima rodada
    this.emit('joined', { by: p.id, name });
    return p;
  }

  /** Quem voltou para a sala retoma o corpo que um bot guardou. */
  returnHuman(p, name) {
    this.#unchoose(p);
    p.isBot = false; p.brain = null; p.name = name;
    this.emit('joined', { by: p.id, name });
  }

  /** O corpo trocou de dono: a escolha era para a pessoa (ou o bot) de antes. */
  #unchoose(p) { if (this.choice.hunter === p.id) this.choice.hunter = 0; }

  /** Humano sai: um bot assume o corpo no mesmo lugar. */
  removeHuman(p) {
    this.emit('left', { by: p.id, name: p.name });
    this.#unchoose(p);
    if (this.players.length > GAME.matchSize && !p.alive) { this.players.splice(this.players.indexOf(p), 1); return; }
    const used = new Set(this.players.map((x) => x.name));
    p.isBot = true; p.name = BOT_NAMES.find((n) => !used.has(n)) ?? 'Bot';
    p.brain = new BotBrain(this.rng);
  }

  // ---------------------------------------------------------------- fases

  /** Brincadeira de pegar (Tag ou Congela): só perseguição e toque, sem itens, sonar, Mako nem poderes. */
  get isTag() { return this.mode !== 'monster'; }
  get isFreeze() { return this.mode === 'freeze'; }
  /** Números do modo atual; no modo monstro eles ficam soltos em GAME. */
  get rules() { return this.isTag ? GAME[this.mode] : GAME; }
  get rounds() { return this.rules.rounds; }

  /** Só entre partidas. */
  setMode(mode) {
    if (MODES.includes(mode) && (this.phase === 'lobby' || this.phase === 'end')) this.mode = mode;
  }

  /** Escolha do dono da sala, para esta votação e as próximas rodadas. O que não vier fica como está. */
  choose({ map, hunter }) {
    if (map === null || (Number.isInteger(map) && MAPS[map])) this.choice.map = map;
    if (hunter === 0 || this.player(hunter)) this.choice.hunter = hunter;
    if (this.#mapChosen && this.phase === 'vote' && this.voteWinner === null) this.time = Math.min(this.time, GAME.chosenTime);
  }
  get #mapChosen() { return this.choice.map !== null; }
  get chosenHunter() { return this.player(this.choice.hunter) ?? null; }

  /** Caçador vivo mais perto de p: de quem uma presa foge. */
  threatTo(p) {
    let best = this.monster, bd = Infinity;
    for (const x of this.players) {
      const d = x.isMonster && x.alive && x !== p ? dist(x.move.pos, p.move.pos) : Infinity;
      if (d < bd) { bd = d; best = x; }
    }
    return best;
  }

  start(mode = this.mode) {
    if (this.phase !== 'lobby' && this.phase !== 'end') return;
    this.setMode(mode);
    this.round = 0;
    for (const p of this.players) p.resetMatch();
    this.#beginVote();
  }

  #beginVote() {
    this.phase = 'vote'; this.time = this.#mapChosen ? GAME.chosenTime : GAME.voteTime;
    this.votes = new Map(); this.voteWinner = null; this.result = null;
    this.botVotes = this.players.filter((p) => p.isBot).map((p) => ({ p, at: GAME.voteTime - 1 - this.rng() * 4 }));
    for (const p of this.players) p.move.frozen = true;
    this.emit('vote');
  }

  vote(p, index) {
    if (this.phase !== 'vote' || this.voteWinner !== null || this.#mapChosen || !MAPS[index]) return;
    this.votes.set(p.id, index);
  }

  tally() {
    const people = this.humans.filter((p) => this.votes.has(p.id)).map((p) => this.votes.get(p.id));      // voto de bot só vale se ninguém votou
    const cast = people.length ? people : [...this.votes.values()], n = MAPS.map((_, i) => cast.filter((v) => v === i).length);
    const top = Math.max(...n), tied = top ? n.map((v, i) => (v === top ? i : -1)).filter((i) => i >= 0) : MAIN;
    return tied[Math.floor(this.rng() * tied.length)];
  }

  #beginReveal() {
    this.round++;
    this.fillBots();
    this.map = createMap(MAPS[this.voteWinner].id, { dry: this.isTag });
    this.mako = this.isTag || !this.map.water.length ? null : new Mako(this.map, this.round);
    if (this.isTag) for (const it of this.map.items) it.state = 'done';
    this.sonar.reset(); this.hold = null; this.pause = 0;
    this.monster = this.bag.pick(this.players, this.chosenHunter);
    const hunters = [this.monster];
    if (this.isFreeze && this.players.length >= GAME.freeze.twoHuntersAt) hunters.push(this.bag.pick(this.players.filter((p) => p !== this.monster)));
    const { prey, monster } = this.map.spawns;
    let i = 0;
    for (const p of this.players) {
      const isM = hunters.includes(p), n = isM ? hunters.indexOf(p) : i++, spots = isM ? monster : prey;
      const base = spots[n % spots.length];
      const pos = this.#beside(base, Math.floor(n / spots.length) * 0.8);     // mais gente que pontos: abre espaço
      const c = v3(this.map.W, 0, this.map.H);
      p.spawn(pos, yawOf(sub(c, pos)), isM);
      if (this.isTag) { p.move.speedMult = isM ? this.rules.speedMult : 1; p.move.beast = false; }      // os poderes são só do monstro
      p.move.frozen = isM;
      p.brain?.reset();
    }
    this.phase = 'reveal'; this.time = this.rules.revealTime;
    this.emit('reveal', { by: this.monster.id, hunters: hunters.map((p) => p.id) });
  }

  /** Ponto ao lado de `base`, a `off` metros, para o lado em que couber um corpo. */
  #beside(base, off) {
    const at = (x, z) => v3(base.x + x, base.y + 0.02, base.z + z), ways = [at(off, 0), at(-off, 0), at(0, off), at(0, -off)];
    return ways.find((p) => !this.map.world.bodyOverlaps(p, 0.32, 1.3)) ?? at(0, 0);
  }

  #beginHunt() {
    this.phase = 'hunt'; this.time = this.rules.huntTime;
    this.#updateFrozen();
    this.emit('hunt');
  }

  #endHunt(winner) {
    this.phase = 'result'; this.time = GAME.resultTime;
    this.hold = null; this.pause = 0;
    for (const p of this.players) p.stun = 0;
    const ids = (test) => this.players.filter((p) => p.alive && test(p)).map((p) => p.id);
    this.result = { winner, survivors: ids((p) => !p.isMonster && !p.ice), hunters: ids((p) => p.isMonster) };
    const { pointsLast = 0, pointsFree = pointsLast, pointsAll = 0 } = this.rules;
    for (const id of this.result.survivors) this.player(id).score += pointsFree;
    if (winner === 'monster') for (const id of this.result.hunters) this.player(id).score += pointsAll;
    else for (const p of this.players) p.ice = 0;          // acabou o tempo: todos voltam a se mexer
    this.#updateFrozen();
    this.emit('result', { winner });
  }

  // ---------------------------------------------------------------- passo

  /** Um comando de um humano (o servidor chama uma vez por comando recebido). */
  stepHuman(p, input, dt) {
    if (this.playing && p.alive) this.#stepPlayer(p, input, dt);
  }

  get playing() { return this.map !== null && (this.phase === 'reveal' || this.phase === 'hunt' || this.phase === 'result'); }

  #stepPlayer(p, input, dt) {
    for (const e of p.step(input, this.map.world, dt)) {
      if (e.type === 'break') {
        const w = this.map.breakWindow(e.box);
        if (w) { p.noise = 24; this.emit('glass', { pos: copy(e.point), window: w.id, by: p.id }); }
      } else if (e.type === 'roar') this.#roar(p);
      else if (e.type !== 'release') {
        this.emit(e.type, { by: p.id, pos: copy(p.move.pos), speed: e.speed ?? 0 });
      }
    }
    if (this.map.isMesh) {                 // escapou por uma fresta da malha: volta para onde pisou por último
      if (p.move.onGround) p.safe = copy(p.move.pos);
      else if (p.move.pos.y < this.map.data.bottom && p.safe) { p.move.pos = copy(p.safe); p.move.vel = v3(); }
    }
    if (input.talk) p.noise = Math.max(p.noise, GAME.voice.noise);      // o caçador bot também escuta quem fala
    if (input.use && !p.move.frozen) this.interact(p);
    if (this.phase !== 'hunt' || this.isTag) return;
    if (p === this.monster) {
      p.grabWish = input.grab ? GAME.hold.buffer : Math.max(0, p.grabWish - dt);
      if (this.hold) this.#stepHold(input, dt);
    } else if (this.hold?.prey === p) this.hold.clicks = Math.min(2, this.hold.clicks + (input.clicks ?? 0));
  }

  /** O rugido assusta quem está perto: a tela treme e a pessoa fica mais lenta. Parede não segura som. */
  #roar(p) {
    const hit = this.phase === 'hunt' ? this.players.filter((x) => !x.isMonster && canMove(x) && dist(x.move.pos, p.move.pos) < GAME.roar.range) : [];
    for (const x of hit) x.move.scare = GAME.roar.scareTime;
    this.emit('roar', { by: p.id, pos: copy(p.move.pos), hit: hit.map((x) => x.id) });
  }

  // ---------------------------------------------------------------- presa na mão

  #grab(prey) {
    this.monster.grabWish = 0;
    this.hold = { prey, hand: 1, firm: false, time: 0, part: 0, pull: 0, ready: false, clicks: 0, effort: 0 };
    prey.move.vel = v3();
    this.#updateFrozen();
    this.emit('grab', { by: this.monster.id, target: prey.id, pos: copy(prey.move.pos) });
  }

  /**
   * Depois do F, o monstro segura a presa com o botão do mouse que apertar primeiro. A outra mão puxa
   * a parte que está na mira (ou a das teclas 1/2/3) até ela sair. Soltou ou se afastou: a presa escapa.
   */
  #stepHold(input, dt) {
    const h = this.hold, cfg = GAME.hold, m = this.monster.move, s = h.prey.move;
    const dx = s.pos.x - m.pos.x, dz = s.pos.z - m.pos.z, d = Math.hypot(dx, dz) || 0.01;
    h.time += dt;
    if (!h.prey.alive) { this.hold = null; this.#updateFrozen(); return; }
    if (!input.hands[h.hand].held) {
      // No começo dá tempo de achar o botão, ou de trocar de mão para quem chegou correndo com os braços.
      if (h.time > cfg.graspTime) { this.#drop(cfg.dropPause); return; }
      const other = 1 - h.hand;
      h.firm = input.hands[other].held;
      if (h.firm) h.hand = other;
    } else h.firm = true;
    if (d > cfg.breakDistance || (h.time > cfg.liftTime && Math.abs(s.pos.y - m.pos.y) > cfg.maxRise + 0.2)) { this.#drop(cfg.dropPause); return; }

    // Traz a presa para a frente do corpo e para a mesma altura, sem atravessar parede. Se ele cai ou desliza, ela vai junto.
    const want = (cfg.distance - d) / d, k = Math.min(1, dt * 8);
    s.vel = v3();
    this.map.world.moveBody(s, dx * want * k + m.vel.x * dt, (m.pos.y - s.pos.y) * k + m.vel.y * dt, dz * want * k + m.vel.z * dt, 0);

    const pulling = h.firm && (input.part > 0 || input.hands[1 - h.hand].held);
    if (!pulling) { h.ready = true; h.pull = 0; }          // cada parte pede um puxão novo
    if (!pulling || h.pull === 0) h.part = input.part && !partGone(s.lost, input.part) ? input.part : aimedPart(m.pos, m.yaw, m.pitch, s.pos, s.lost);
    if (!pulling || !h.ready) return;
    h.pull += dt / (h.part === 3 ? cfg.tearHead : cfg.tearArm);
    if (h.pull >= 1) this.#tear(h);
  }

  #tear(h) {
    const p = h.prey, s = p.move;
    s.lost |= partBit(h.part);
    this.emit('tear', { by: this.monster.id, target: p.id, part: PARTS[h.part], pos: copy(s.pos) });
    h.pull = 0; h.ready = false;
    if (h.part === 3) this.eliminate(p, 'monster');
    else if (!canMove(p)) { this.monster.catches++; this.#dropItems(p); } else return;      // com um braço só, continua na mão
    this.hold = null; this.pause = GAME.catchPause;
    this.#updateFrozen();
  }

  /** A presa se debate: cada clique enche o esforço, que esvazia sozinho. Cheio, ela escapa. */
  #struggle(dt) {
    const h = this.hold, cfg = GAME.hold, n = Math.min(h.clicks, cfg.clickRate * dt);
    h.clicks -= n;
    h.effort = Math.max(0, h.effort + n * cfg.clickGain - cfg.clickDecay * dt);
    if (h.effort >= 1) this.#drop(cfg.escapePause, true);
  }

  #drop(pause, escaped = false) {
    const p = this.hold.prey;
    this.hold = null; this.pause = pause; this.monster.grabWish = 0;
    this.#updateFrozen();
    this.emit('drop', { by: this.monster.id, target: p.id, escaped, pos: copy(p.move.pos) });
  }

  #updateFrozen() {
    for (const p of this.players) {
      if (!p.alive) continue;
      p.move.frozen = p.isMonster ? this.hold !== null || this.pause > 0 || p.stun > 0 : this.hold?.prey === p || p.ice > 0 || !canMove(p);
    }
  }

  interact(p) {
    const t = this.map.findInteractable(p);
    if (!t) return;
    if (t.kind === 'item') {
      const it = t.ref;
      it.state = 'carried'; it.by = p.id; this.map.version++;
      if (it.kind === 'card') p.hasCard = true; else p.carrying.push(it);
      this.emit('pickup', { by: p.id, item: it.kind, pos: copy(it.pos) });
    } else if (t.kind === 'door') this.useDoor(p, t.ref);
    else if (t.kind === 'recycler') this.recycle(p);
  }

  useDoor(p, door) {
    const e = this.map.toggleDoor(door, p);
    if (!e) return;
    if (e.type !== 'locked') p.noise = 20;                // porta de perigo faz barulho
    this.emit(e.type, { ...e, door: door.id });
  }

  recycle(p) {
    if (!p.carrying.length) return;
    let points = 0;
    for (const it of p.carrying) {
      it.state = 'done'; points += GAME.itemValue[it.kind];
      if (it.kind === 'gold') p.gold++; else p.diamonds++;
    }
    p.carrying = []; p.score += points; this.map.version++;
    this.emit('recycled', { by: p.id, points, pos: copy(this.map.recycler.pos) });
  }

  #dropItems(p) {
    const s = p.move, y = s.waterDepth > 0 ? s.pos.y + s.waterDepth + 0.05 : s.pos.y;      // na água, boia
    for (const it of p.carrying) this.map.dropItem(it, v3(s.pos.x + this.rng() - 0.5, y, s.pos.z + this.rng() - 0.5));
    const card = p.hasCard && this.map.items.find((i) => i.kind === 'card' && i.by === p.id);
    if (card) this.map.dropItem(card, v3(s.pos.x, y, s.pos.z));
    p.carrying = []; p.hasCard = false;
  }

  eliminate(p, cause) {
    if (cause === 'monster' && canMove(p)) this.monster.catches++;      // sem os braços já tinha contado
    p.alive = false;
    this.#dropItems(p);
    this.emit('caught', { by: p.id, cause, pos: copy(p.move.pos) });
  }

  step(dt) {
    if (this.phase === 'lobby') return;
    this.time = Math.max(0, this.time - dt);
    if (this.phase === 'vote') this.#stepVote();
    else if (this.playing) {
      this.map.step(dt, this.players);
      for (const p of this.players) {
        p.tagCooldown = Math.max(0, p.tagCooldown - dt);
        if (p.isBot && p.alive) this.#stepPlayer(p, p.brain.think(p, this, dt), dt);
      }
      if (this.phase === 'hunt') { if (this.isFreeze) this.#stepFreeze(dt); else if (this.isTag) this.#stepTag(dt); else this.#stepHunt(dt); }
      else if (this.phase === 'reveal' && this.time === 0) this.#beginHunt();
      else if (this.phase === 'result' && this.time === 0) {
        if (this.round >= this.rounds) { this.phase = 'end'; this.time = GAME.endTime; this.emit('end'); } else this.#beginVote();
      }
    } else if (this.phase === 'end' && this.time === 0) { this.phase = 'lobby'; this.map = null; }
  }

  #stepVote() {
    if (this.voteWinner !== null) { if (this.time === 0) this.#beginReveal(); return; }
    if (this.#mapChosen) {                                 // já está na tela qual é: não precisa mostrar o vencedor
      if (this.time > 0) return;
      this.voteWinner = this.choice.map;
      this.emit('voted', { map: MAPS[this.voteWinner].id });
      return;
    }
    for (const v of this.botVotes) if (this.time <= v.at) { this.vote(v.p, MAIN[Math.floor(this.rng() * MAIN.length)]); v.at = -1; }      // bots ficam nos mapas principais
    const all = this.players.every((p) => this.votes.has(p.id));
    if (this.time > 0 && !all) return;
    this.voteWinner = this.tally(); this.time = 1.8;       // mostra o vencedor antes de carregar
    this.emit('voted', { map: MAPS[this.voteWinner].id });
  }

  /** Modo Tag: qualquer pegador que encosta a mão passa a vez adiante, e continua pegador. */
  #stepTag(dt) {
    for (const p of this.players) p.stun = Math.max(0, p.stun - dt);
    this.#updateFrozen();
    const runners = () => this.players.filter((p) => p.alive && !p.isMonster);
    for (const by of this.players.filter((p) => p.alive && p.isMonster && p.stun === 0)) {
      const free = runners();
      if (free.length < 2) break;
      const hit = findTagged(by, free, this.map.world);
      if (!hit) continue;
      const p = hit.prey;
      p.isMonster = true; p.stun = GAME.tag.stun; p.move.speedMult = GAME.tag.speedMult;
      p.brain?.reset();
      by.tagCooldown = GAME.tag.cooldown; by.catches++; by.score += GAME.tag.pointsTag;
      this.emit('tagged', { by: by.id, target: p.id, pos: copy(p.move.pos) });
      this.#updateFrozen();
    }
    if (runners().length < 2 || this.time === 0) this.#endHunt('prey');
  }

  /** Modo Congela: o toque do pegador faz estátua, e o de quem está livre desfaz. Todos no gelo: os pegadores vencem. */
  #stepFreeze(dt) {
    const cfg = GAME.freeze, world = this.map.world, runners = this.players.filter((p) => p.alive && !p.isMonster), free = () => runners.filter((p) => !p.ice);
    for (const p of runners) { p.shield = Math.max(0, p.shield - dt); if (p.ice) p.ice += dt; }
    for (const by of this.players.filter((p) => p.alive && p.isMonster)) {
      const p = findTagged(by, free().filter((x) => x.shield === 0), world)?.prey;
      if (!p) continue;
      p.ice = dt; p.brain?.reset();
      by.tagCooldown = cfg.cooldown; by.catches++; by.score += cfg.pointsFreeze;
      this.emit('frozen', { by: by.id, target: p.id, pos: copy(p.move.pos) });
    }
    for (const by of free()) {
      const iced = runners.filter((p) => p.ice > cfg.minIce);
      const p = iced.find((x) => touching(by, x, world, cfg.thawReach)) ?? findTagged(by, iced, world)?.prey;
      if (!p) continue;
      p.ice = 0; p.shield = cfg.shield;
      by.catches++; by.score += cfg.pointsThaw;
      this.emit('thawed', { by: by.id, target: p.id, pos: copy(p.move.pos) });
    }
    this.#updateFrozen();
    if (!free().length) this.#endHunt('monster'); else if (this.time === 0) this.#endHunt('prey');
  }

  #stepHunt(dt) {
    if (this.sonar.step(dt)) this.emit('sonar', { pos: copy(this.monster.move.pos) });

    const mako = this.mako?.step(dt, this.players);
    if (mako?.started) this.emit('mako', { by: mako.started.id });
    if (mako?.caught) this.eliminate(mako.caught, 'mako');

    if (this.pause > 0) {
      this.pause -= dt;
      if (this.pause <= 0) this.#updateFrozen();
    } else if (this.hold) this.#struggle(dt);
    else if (this.monster.grabWish > 0) {
      const prey = findPrey(this.monster, this.players, this.map.world, GAME.hold.slack);
      if (prey) this.#grab(prey);
    }

    if (!this.players.some((p) => !p.isMonster && canMove(p))) this.#endHunt('monster');
    else if (this.time === 0) this.#endHunt('prey');
  }
}
