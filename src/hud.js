// Tudo que é DOM: cronômetro, monstro, placar, sonar, avisos, votação, sala e resultado.
// Nomes de jogadores entram sempre por textContent.
import { GAME } from '../config/game.js';
import { MOVEMENT } from '../config/movement.js';
import { MAPS } from './mapdata.js';
import { COLORS } from './player.js';
import { findGrab, LOST } from './movement.js';
import { partGone } from './monster.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const css = (seat) => `#${COLORS[seat % COLORS.length].toString(16).padStart(6, '0')}`;
const clock = (t) => { const s = Math.ceil(t); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const ITEM = { gold: 'uma barra de ouro', diamond: 'um diamante', card: 'o cartão' };
const TAKE = { gold: 'pegar barra de ouro', diamond: 'pegar diamante', card: 'pegar chave-cartão' };
const PART = ['', 'braço esquerdo', 'braço direito', 'cabeça'];          // índices de client.hold.part
const PART_OF = { armL: 1, armR: 2, head: 3 };
const the = (part) => (part === 3 ? 'a cabeça' : `o ${PART[part]}`);
/** Partes que faltam a alguém, pelo último retrato. */
const lostOf = (client, id) => ((client.snaps.at(-1)?.players.get(id)?.[1] ?? 0) >> 4) & 7;
const list = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} e ${names.at(-1)}`);

/** Planta do mapa em miniatura; quem não tem planta nem foto fica só com o fundo. */
function drawPlan(m) {
  const paint = { '.': '#6f6a60', D: '#d98a14', W: '#8fd0d6', L: '#ff4a2b', R: '#4fae62', K: '#ff4a2b', m: '#8d8677', c: '#7a5a36', O: '#2fb0a4', '#': '#1c1a17' };
  const c = el('canvas', { width: (m.upper?.[0].length ?? 1) * 4, height: (m.upper?.length ?? 1) * 4 }), g = c.getContext('2d');
  m.upper?.forEach((row, y) => [...row].forEach((ch, x) => {
    g.fillStyle = paint[ch] ?? (/[1-5]/.test(ch) ? '#2a5c58' : ch === 'g' ? '#f0c040' : ch === 'd' ? '#9fe6ff' : '#6f6a60');
    g.fillRect(x * 4, y * 4, 4, 4);
  }));
  return c;
}

export class Hud {
  constructor({ onVote, onPick }) {
    this.onVote = onVote; this.onPick = onPick;
    this.talkers = new Set();
    this.last = {}; this.alertUntil = this.alertAt = 0;
    this.#buildVote();
    this.parts = [1, 2, 3].map((i) => {
      const bar = el('i'), li = el('li', {}, el('kbd', { textContent: i }), el('span', { textContent: PART[i][0].toUpperCase() + PART[i].slice(1) }), bar);
      $('hold-parts').append(li);
      return { li, bar };
    });
  }

  /** Só mexe no DOM quando o valor muda. */
  #set(key, value, apply) {
    if (this.last[key] === value) return;
    this.last[key] = value; apply(value);
  }
  #text(id, value) { this.#set(id, value, (v) => { $(id).textContent = v; }); }
  #show(id, on) { this.#set(`${id}?`, on, (v) => { $(id).hidden = !v; }); }

  name(client, id) { return id === client.id ? 'Você' : client.info?.roster.find((p) => p.id === id)?.name ?? 'Alguém'; }

  // ---------------------------------------------------------------- por quadro

  update(client, input, view, now) {
    const playing = client?.playing ?? false;
    this.#set('black', Math.round(view.blackout * 50) / 50, (v) => { $('black').style.opacity = v; });
    this.#show('hud', playing);
    this.#show('vote', client?.phase === 'vote');
    this.#show('result', client?.phase === 'result' || client?.phase === 'end');
    if (!client?.info) return;
    if (client.phase === 'vote') this.#vote(client);
    if (client.phase === 'result' || client.phase === 'end') this.#result(client);
    if (!playing) return;

    const { info, phase } = client, hunt = phase === 'hunt', tag = client.isTag;
    const watched = info.roster.find((p) => p.id === client.watchId)?.name ?? '';
    this.#text('time', clock(client.time));
    this.#set('low', hunt && client.time < 20, (v) => $('time').classList.toggle('low', v));
    this.#text('phase', `Rodada ${info.round} de ${info.rounds}`);
    this.#set('phasenow', phase, (v) => {
      $('hud').dataset.phase = v; $('hud').dataset.mode = client.mode;
      if (this.alertAt < now) this.alertUntil = 0;          // aviso da fase anterior não invade esta
    });

    const live = client.sonarActive > 0;
    this.#text('sonar-text', phase === 'reveal' ? `O ${tag ? 'pegador' : 'monstro'} acorda em ${Math.ceil(client.time)} s` : !hunt || tag ? '' : live ? 'SONAR: todos visíveis' : `Sonar em ${Math.ceil(client.sonarNext)} s`);
    this.#set('sonarlive', live, (v) => $('sonar').classList.toggle('live', v));
    const k = !hunt ? 0 : live ? client.sonarActive / GAME.sonarDuration : 1 - client.sonarNext / GAME.sonarInterval;
    this.#set('sonarbar', Math.max(0, Math.min(1, k)).toFixed(2), (v) => $('sonar-bar').style.setProperty('--k', v));

    if (tag) this.#whoTag(client); else this.#who(client);
    this.#score(client);
    this.#hands(client, now);
    this.#bag(client);
    this.#powers(client);
    this.#hold(client);

    const speed = Math.hypot(client.move.vel.x, client.move.vel.z);
    this.#text('speed-num', client.controlling ? speed.toFixed(1).replace('.', ',') : '');
    this.#show('speed', client.controlling);
    $('speed-bar').firstElementChild.style.transform = `scaleX(${Math.min(1, speed / MOVEMENT.maxBhopSpeed).toFixed(3)})`;
    this.#text('bhop', input.autoBhop ? 'auto-bhop' : '');

    this.#show('spectate', !client.controlling && !view.fall);
    this.#show('loading', view.mapView?.ready === false);
    if (!client.controlling) {
      const dead = this.last.wasAlive === info.round;
      this.#text('spectate', `${dead ? 'Você está fora desta rodada.' : 'Você entra na próxima rodada.'} Assistindo pela câmera ${tag ? 'de' : 'do monstro:'} ${watched}`);
    } else this.last.wasAlive = info.round;
    this.#set('watching', !client.controlling, (v) => $('hud').classList.toggle('watching', v));

    const g = $('grime').classList;
    g.toggle('monster', !tag && (client.isMonster || (!client.controlling && !view.fall)));
    g.toggle('ice', client.controlling && client.isIced);
    g.toggle('sonar', live); g.toggle('water', view.underwater);
    if (now > this.alertUntil) this.#set('alerton', false, () => $('alert').classList.remove('on'));
  }

  #who(client) {
    const { info, phase } = client, m = info.roster.find((p) => p.id === info.monster), self = info.monster === client.id, playing = client.controlling;
    this.#set('who', `${info.monster}|${m?.name}|${client.id}|${phase}|${playing}`, () => {
      $('who').className = self ? 'self' : '';
      $('who').replaceChildren(self ? 'Você é o monstro' : `Monstro: ${m?.name ?? '?'}`,
        el('small', { textContent: self ? (phase === 'reveal' ? 'Preso até a caçada começar.' : 'Chegue perto e aperte F para agarrar.') : playing ? 'Fuja, esconda-se, recicle.' : '' }));
    });
  }

  #whoTag(client) {
    const self = client.isHunter, runners = [...(client.snaps.at(-1)?.players.values() ?? [])].filter((p) => p[1] & 1 && !(p[1] & 128));
    const iced = runners.filter((p) => p[1] & 256).length, left = runners.length - iced, watching = !client.controlling, freeze = client.isFreeze, stuck = client.isIced;
    this.#set('who', `${client.mode}|${self}|${left}|${iced}|${stuck}|${watching}|${client.phase}`, () => {
      const count = freeze ? `Livres: ${left}. Congelados: ${iced}.` : left === 1 ? 'Só um ainda foge.' : `Ainda fogem: ${left}`;
      $('who').className = self ? 'self' : '';
      $('who').replaceChildren(watching ? (freeze ? 'Congela' : 'Pega-pega') : self ? 'Você é pegador' : stuck ? 'Você virou estátua' : 'Fuja dos pegadores',
        el('small', { textContent: self && client.phase === 'reveal' ? 'Preso até a caçada começar.' : freeze && !self && !stuck && iced ? `${count} Encoste para salvar.` : count }));
    });
  }

  #score(client) {
    const { info } = client, tag = client.isTag, now = [...(client.snaps.at(-1)?.players.values() ?? [])];
    const alive = new Set(now.filter((p) => p[1] & 1).map((p) => p[0])), hunters = new Set(now.filter((p) => p[1] & 128).map((p) => p[0])), iced = new Set(now.filter((p) => p[1] & 256).map((p) => p[0]));
    const cols = tag ? ['Toques', 'Pontos'] : ['Ouro', 'Diam.', 'Pontos'], values = (p) => (tag ? [p.catches, p.score] : [p.gold, p.diamonds, p.score]);
    const rows = [...info.roster].sort((a, b) => b.score - a.score || a.id - b.id);
    this.#set('score', rows.map((p) => `${p.id}:${p.name}:${values(p)}:${alive.has(p.id)}:${hunters.has(p.id)}:${iced.has(p.id)}:${this.talkers.has(p.id)}`).join() + tag, () => {
      const t = el('table', {}, el('tr', {}, ...['Placar', ...cols].map((x) => el('th', { textContent: x }))));
      for (const p of rows) {
        const chip = el('span', { className: 'chip' });
        chip.style.background = css(p.seat);
        t.append(el('tr', { className: `${p.id === client.id ? 'me ' : ''}${hunters.has(p.id) ? 'mon ' : iced.has(p.id) ? 'ice ' : ''}${this.talkers.has(p.id) ? 'talk ' : ''}${alive.has(p.id) ? '' : 'out'}` },
          el('td', {}, chip, p.name + (p.bot ? ' (bot)' : '')), ...values(p).map((x) => el('td', { textContent: x }))));
      }
      $('score').replaceChildren(t);
    });
  }

  #hands(client, now) {
    this.#show('cross', client.controlling);
    if (!client.controlling) { this.#key('', ''); return; }
    const m = client.move;
    if (now > (this.reachAt ?? 0)) {                       // 12x por segundo basta
      this.reachAt = now + 0.08;
      this.reach = [0, 1].map((i) => !(m.lost & (1 << i)) && !!findGrab(client.map.world, m, i));
      const t = client.hold && (client.isHeld || client.isMonster) ? null : client.map.findInteractable({ move: m, carrying: client.me?.carrying ?? [], isMonster: client.isMonster });
      const prey = client.preyInReach;
      if (prey) this.#key('F', `agarrar ${this.name(client, prey)}`, true); else this.#prompt(client, t);
    }
    const fill = Math.min(1, m.jumpCharge / MOVEMENT.jumpChargeTime);
    this.#show('charge', m.jumpCharge > 0.15);             // um toque não chega a piscar o círculo
    this.#set('charge', Math.round(fill * 100) / 100, (v) => { $('charge').style.setProperty('--fill', v); $('charge').className = v >= 1 ? 'full' : ''; });
    ['hand-l', 'hand-r'].forEach((id, i) => {
      const h = m.hands[i];
      this.#set(id, m.lost & (1 << i) ? 'gone' : h.gripping ? 'grip' : h.cooldown > 0 ? 'cool' : this.reach[i] ? 'reach' : '', (v) => { $(id).className = v; });
    });
  }

  #prompt(client, t) {
    let text = '';
    if (t?.kind === 'item') text = TAKE[t.ref.kind];
    else if (t?.kind === 'recycler') text = 'reciclar o que você carrega';
    else if (t?.kind === 'door') {
      const d = t.ref;
      text = d.locked ? (client.me?.card ? 'abrir com a chave-cartão' : 'trancada: precisa da chave-cartão') : d.open ? 'fechar porta de perigo' : 'abrir porta de perigo';
    }
    this.#key('E', text);
  }

  /** Tecla que serve para alguma coisa agora. strong: o aviso grande de agarrar. */
  #key(key, text, strong = false) {
    this.#set('prompt', text && `${key}|${text}`, (v) => {
      $('prompt').replaceChildren(...(v ? [el('kbd', { textContent: key }), text] : []));
      $('prompt').className = strong ? 'strong' : '';
    });
  }

  /** Presa na mão: a escolha do monstro, o aviso de quem está preso e o que ficou faltando depois. */
  #hold(client) {
    const h = client.hold, mine = client.controlling && client.isHeld, on = !!h && client.controlling && (mine || client.isMonster);
    const lost = client.controlling ? client.move.lost & LOST.arms : 0;
    const ice = client.controlling && client.isIced && client.phase === 'hunt';
    this.#show('wound', (lost > 0 && !on) || ice);
    this.#set('woundice', ice, (v) => $('wound').classList.toggle('ice', v));
    this.#text('wound', ice ? 'Congelado: espere um amigo encostar' : lost === LOST.arms ? 'Sem braços: você não se mexe mais' : lost ? `Você perdeu ${the(lost)}` : '');
    this.#show('hold', on);
    this.#set('hudmode', `${on}${lost}${ice}`, () => {
      const c = $('hud').classList;
      c.toggle('holding', on); c.toggle('wounded', lost > 0 || ice); c.toggle('armless', lost === LOST.arms);
    });
    if (!on) return;
    const aim = client.aimedPart, gone = mine ? client.move.lost : lostOf(client, h.prey);
    this.#set('holdwho', `${mine}${h.prey}`, () => { $('hold').className = mine ? 'prey' : ''; });
    this.#text('hold-title', mine ? 'O monstro está segurando você' : `${this.name(client, h.prey)} na sua mão`);
    const pulling = h.pull > 0 ? `Ele está puxando ${h.part === 3 ? 'sua cabeça' : `seu ${PART[h.part]}`}` : 'Ele está escolhendo o que arrancar';
    this.#text('hold-left', mine ? pulling : h.effort > 0.02 ? 'tentando escapar' : '');
    this.#set('effort', h.effort.toFixed(2), (v) => { $('hold-effort').firstElementChild.style.transform = `scaleX(${v})`; });
    const [grab, pull] = h.hand ? ['direito', 'esquerdo'] : ['esquerdo', 'direito'];
    this.#text('hold-hint', mine ? 'Clique sem parar, o mais rápido que puder, para escapar!'
      : !h.firm ? 'Segure um botão do mouse agora, senão ela cai da sua mão!' : `Segure o botão ${grab}, mire a parte e puxe com o ${pull} (ou 1, 2, 3).`);
    this.parts.forEach(({ li, bar }, i) => {
      const part = i + 1, target = aim === part && (!mine || h.pull > 0);
      this.#set(`part${part}`, partGone(gone, part) ? 'gone' : target ? 'aim' : '', (v) => { li.className = v; });
      this.#set(`pull${part}`, target ? h.pull.toFixed(2) : '0', (v) => { bar.style.transform = `scaleX(${v})`; });
    });
  }

  #bag(client) {
    const me = client.me, show = client.controlling && !client.isMonster && !!me && !client.isTag;
    this.#show('bag', show);
    if (!show) return;
    this.#set('bag', me.carrying.join() + me.card, () => {
      const slots = Array.from({ length: GAME.carryLimit }, (_, i) => el('i', { className: me.carrying[i] ?? '' }));
      $('bag').replaceChildren(...(me.card ? [el('div', { className: 'card', textContent: 'Chave-cartão' })] : []), el('div', {}, 'Carregando', ...slots));
    });
  }

  /** Rugido e investida: quanto falta para poder usar de novo, pela previsão da própria tela. */
  #powers(client) {
    const on = client.controlling && client.isMonster;
    this.#show('powers', on);
    if (!on) return;
    for (const [id, wait, full] of [['power-roar', client.move.roarWait, MOVEMENT.roarCooldown], ['power-dash', client.move.dashWait, MOVEMENT.dashCooldown]]) {
      this.#set(id, Math.round(wait * 10), () => {
        const [, , left, bar] = $(id).children;
        $(id).className = wait > 0 ? '' : 'ready';
        left.textContent = wait > 0 ? `${Math.ceil(wait)} s` : '';
        bar.style.transform = `scaleX(${1 - wait / full})`;
      });
    }
  }

  /** Voz: o estado do microfone, na rodada e na sala, e quem está falando por perto. */
  voice(client, voice, talkers, solo) {
    if (!client?.info) return;
    const { state, talking } = voice, others = (client.info.voice ?? []).filter(([id]) => id !== client.id);
    this.talkers = new Set(talking ? [...talkers, client.id] : talkers);
    this.#set('mic', `${state}${talking}${others.length}${solo}`, () => {
      $('mic').className = talking ? 'talk' : state;
      $('mic-text').textContent = { asking: 'permita o microfone no navegador', mic: talking ? 'falando' : 'microfone ligado', muted: 'mudo', listen: 'só ouvindo' }[state]
        ?? (solo ? 'falar (o caçador escuta)' : others.length ? `entrar na voz (${others.length})` : 'entrar na voz');
      $('lobby-voice').className = voice.joined ? 'on' : '';
      $('lobby-voice').textContent = { asking: 'Permita o microfone no navegador…', mic: 'Microfone ligado (V deixa mudo)', muted: 'Mudo (V liga o microfone)', listen: 'Só ouvindo (tentar o microfone)' }[state] ?? 'Entrar na voz';
    });
    this.#set('voicestate', state, () => {
      if (state === 'off') $('voice-note').textContent = solo ? 'Falando alto, o caçador bot escuta você.'
        : 'Na rodada, todos se ouvem só de perto. Use fone para não dar eco. A voz vai direto entre os computadores: quem entrar nela pode ver seu endereço IP.';
      else if (state === 'mic') $('voice-note').textContent = '';
    });
    for (const [id, link] of others) {                     // chama quem está de fora, uma vez por pessoa
      if (this.#greeted.has(link)) continue;
      this.#greeted.add(link);
      if (client.playing) this.feed(`${this.name(client, id)} entrou na voz${voice.joined ? '' : '. Aperte V para ouvir e falar'}`);
    }
  }
  #greeted = new Set();

  // ---------------------------------------------------------------- avisos

  alert(text, kind, seconds, now) {
    $('alert').textContent = text;
    $('alert').className = `${kind} on`;
    this.last.alerton = true; this.alertAt = now; this.alertUntil = now + seconds;
  }

  feed(text) {
    const li = el('li', { textContent: text });
    $('feed').append(li);
    li.addEventListener('animationend', () => li.remove());
    while ($('feed').children.length > 5) $('feed').firstElementChild.remove();
  }

  event(e, client, now) {
    const who = this.name(client, e.by), me = e.by === client.id, tag = client.isTag, role = tag ? 'o pegador' : 'o monstro';
    if (e.type === 'reveal') {
      const two = e.hunters.length > 1, mine = e.hunters.includes(client.id);
      this.alert(mine ? (two ? 'Você é pegador' : `Você é ${role}`) : two ? `${list(e.hunters.map((id) => this.name(client, id)))} são os pegadores. Corra!` : `${who} é ${role}. Corra!`, 'danger', 2.6, now);
    } else if (e.type === 'hunt') this.alert(client.isHunter ? (client.isFreeze ? 'Congele os outros' : tag ? 'Pegue os outros' : 'Cace os outros') : tag ? 'O pegador está solto' : 'A caçada começou', 'danger', 1.3, now);
    else if (e.type === 'frozen' || e.type === 'thawed') {
      const other = this.name(client, e.target), hit = e.type === 'frozen';
      if (e.target === client.id) this.alert(hit ? `${who} congelou você` : `${who} salvou você. Corra!`, hit ? 'ice' : 'sonar', 1.8, now);
      else this.feed(`${who} ${hit ? 'congelou' : 'salvou'} ${other}`);
    }
    else if (e.type === 'tagged') {
      const prey = this.name(client, e.target);
      if (e.target !== client.id) { this.feed(`${who} pegou ${prey}`); return; }
      this.alert(`${who} pegou você, agora você é pegador`, 'danger', 1.8, now);
      const g = $('grime').classList; g.remove('burnt'); void $('grime').offsetWidth; g.add('burnt');      // reinicia o clarão
    }
    else if (e.type === 'sonar') this.alert('Pulso de sonar', 'sonar', 1.1, now);
    else if (e.type === 'roar') {
      if (e.hit.includes(client.id)) this.alert('O rugido deixou você mais lento', 'danger', 1.4, now);
      else if (me && client.phase === 'hunt') this.feed(e.hit.length ? `Seu rugido assustou ${list(e.hit.map((id) => this.name(client, id)))}` : 'Ninguém perto para assustar');
    }
    else if (e.type === 'mako') { if (me) this.alert('O Mako está atrás de você. Saia da água!', 'danger', 2.2, now); else this.feed(`O Mako persegue ${who}`); }
    else if (e.type === 'grab' || e.type === 'tear' || e.type === 'drop') this.#holdEvent(e, client, now);
    else if (e.type === 'caught') {
      if (e.cause === 'monster') { if (me) this.alert('Você perdeu a cabeça', 'danger', 1.6, now); }      // os outros já leram no "tear"
      else if (me) this.alert('O Mako pegou você', 'danger', 2, now);
      else this.feed(`${who} foi pego pelo Mako`);
    } else if (e.type === 'pickup' && !me) this.feed(`${who} pegou ${ITEM[e.item]}`);
    else if (e.type === 'recycled') this.feed(`${who} reciclou: +${e.points} ${e.points === 1 ? 'ponto' : 'pontos'}`);
    else if (e.type === 'unlock') this.feed(`${who} abriu a área inferior`);
    else if (e.type === 'joined' && !me) this.feed(`${e.name} entrou`);
    else if (e.type === 'left') this.feed(`${e.name} saiu, um bot assumiu`);
  }

  /** grab, tear e drop. Quem está preso lê no painel; os outros, na lista de acontecimentos. */
  #holdEvent(e, client, now) {
    const who = this.name(client, e.by), prey = this.name(client, e.target), me = e.target === client.id;
    if (e.type === 'grab') {
      if (me) this.alert('Clique rápido para escapar!', 'danger', 1.6, now); else if (e.by !== client.id) this.feed(`${who} agarrou ${prey}`);
      return;
    }
    if (e.type === 'drop') {
      if (me) this.alert((client.move.lost & LOST.arms) === LOST.arms ? 'O monstro soltou você' : e.escaped ? 'Você escapou. Corra!' : 'Ele soltou você. Corra!', 'sonar', 1.3, now); else this.feed(e.escaped ? `${prey} escapou` : `${who} soltou ${prey}`);
      return;
    }
    const part = PART_OF[e.part], arms = lostOf(client, e.target) & LOST.arms;
    if (me) { if (part < 3) this.alert(arms === LOST.arms ? 'Você ficou sem braços' : `Você perdeu ${the(part)}`, 'danger', 1.5, now); } else {
      this.feed(`${who} arrancou ${the(part)} de ${prey}`);
      if (part < 3 && arms === LOST.arms) this.feed(`${prey} ficou sem braços`);
    }
  }

  // ---------------------------------------------------------------- votação e resultado

  /** Mapas principais em cartões grandes; os outros, menores, embaixo. */
  #buildVote() {
    const box = $('vote-cards'), main = MAPS.some((m) => m.main), rows = new Map();
    const row = (m) => {
      const key = main ? !!m.main : null;
      if (!rows.has(key)) {
        const cards = el('div', { className: `cards ${key === false ? 'minor' : 'major'}` });
        if (key !== null) box.append(el('h3', { textContent: key ? 'Principais' : 'Outros mapas' }));
        box.append(cards); rows.set(key, cards);
      }
      return rows.get(key);
    };
    this.cards = MAPS.map((m, i) => {
      const votes = el('em');
      const b = el('button', { type: 'button', className: 'card-map' }, m.thumb ? el('img', { src: m.thumb, alt: '' }) : drawPlan(m),
        el('strong', { textContent: `${i + 1}. ${m.name}` }), el('span', { textContent: m.blurb ?? '' }), votes);
      b.addEventListener('click', () => this.onVote(i));
      row(m).append(b);
      return { b, votes };
    });
  }

  /** O dono da sala fixa o mapa e quem começa caçando; os outros veem o que ele escolheu. */
  #picks(id, client) {
    const { info } = client, host = client.isHost, box = $(id);
    this.#set(id, JSON.stringify([info.pick, info.mode, client.id, host, info.roster.map((p) => [p.id, p.name, p.bot])]), () => {
      const focus = box.contains(document.activeElement) ? document.activeElement.dataset.key : null;
      const row = (title, field, options) => {
        const name = `${id}-${field}`;
        return el('div', { role: 'group', ariaLabel: title }, el('span', { textContent: title }), ...options.map(([value, text]) => {
          const on = info.pick[field] === value, b = el('button', { type: 'button', textContent: text, disabled: !host, ariaPressed: String(on) });
          b.dataset.key = `${name}-${value}`;
          b.addEventListener('click', () => this.onPick({ [field]: value }));
          return b;
        }));
      };
      box.replaceChildren(
        row('Mapa', 'map', [[null, 'Votação'], ...MAPS.map((m, i) => [i, m.name])]),
        row(info.mode === 'monster' ? 'Monstro' : 'Começa pegando', 'hunter', [[0, 'Sorteio'], ...info.roster.map((p) => [p.id, p.name + (p.id === client.id ? ' (você)' : p.bot ? ' (bot)' : '')])]),
      );
      if (focus) [...box.querySelectorAll('button')].find((b) => b.dataset.key === focus)?.focus();
    });
  }

  #vote(client) {
    const { info } = client, mine = info.votes.find(([id]) => id === client.id)?.[1], fixed = info.pick.map, left = `${Math.ceil(client.time)} s`;
    const chosen = fixed === null ? '' : `${client.isHost ? 'Você' : 'O dono da sala'} escolheu ${MAPS[fixed].name}.`;
    this.#text('vote-info', chosen ? `${chosen} ${left}` : info.winner !== null ? `Venceu: ${MAPS[info.winner].name}` : `Clique em um mapa ou aperte um número de 1 a ${MAPS.length}. ${left}`);
    this.#show('vote-picks', client.isHost);
    if (client.isHost) this.#picks('vote-picks', client);
    this.#set('votes', JSON.stringify([info.votes, info.winner, mine, fixed, client.isHost]), () => this.cards.forEach(({ b, votes }, i) => {
      b.className = `card-map${mine === i && fixed === null ? ' mine' : ''}${(fixed ?? info.winner) === i ? ' won' : ''}`;
      b.disabled = fixed !== null && !client.isHost;
      votes.replaceChildren(...info.votes.filter(([, v]) => v === i).map(([id]) => {
        const p = info.roster.find((x) => x.id === id), dot = el('i', { title: p?.name ?? '' });
        dot.style.background = css(p?.seat ?? 0);
        return dot;
      }));
    }));
  }

  #result(client) {
    const { info, phase } = client;
    this.#set('resulttext', `${phase}${info.round}${client.mode}${JSON.stringify(info.result)}`, () => {
      const rows = [...info.roster].sort((a, b) => b.score - a.score), tag = client.isTag;
      const [title, text] = phase === 'end'
        ? ['Fim da partida', this.#champions(rows)]
        : (client.isFreeze ? this.#freezeResult : tag ? this.#tagResult : this.#huntResult).call(this, client);
      const kids = [el('h2', { textContent: title }), el('p', { textContent: text })];
      if (phase === 'end') {
        const t = el('table'), what = tag ? ['toque', 'toques'] : ['captura', 'capturas'];
        for (const p of rows) t.append(el('tr', {}, el('td', { textContent: p.name }), el('td', { textContent: `${p.score} ${p.score === 1 ? 'ponto' : 'pontos'}` }), el('td', { textContent: `${p.catches} ${what[p.catches === 1 ? 0 : 1]}` })));
        kids.push(t);
      }
      $('result').replaceChildren(...kids);
    });
  }

  /** Primeira linha do placar final; empate cita todos os que dividem o topo. */
  #champions(rows) {
    const top = rows[0].score, names = rows.filter((p) => p.score === top).map((p) => p.name);
    if (top === 0) return 'Ninguém pontuou.';
    return `${names.length > 1 ? 'Empate' : 'Venceu'}: ${list(names)}, com ${top} ${top === 1 ? 'ponto' : 'pontos'}`;
  }

  #huntResult(client) {
    const { info } = client;
    if (info.result?.winner === 'monster') return ['O monstro venceu', `${this.name(client, info.monster)} pegou todo mundo.`];
    return ['As presas escaparam', `Sobreviveram: ${this.#names(client)}`];
  }

  #tagResult(client) {
    const ids = client.info.result?.survivors ?? [];
    if (ids.length === 1) return [`${this.name(client, ids[0])} foi o último a sobrar`, `Mais ${GAME.tag.pointsLast} pontos.`];
    return ['Tempo esgotado', ids.length ? `Escaparam: ${this.#names(client)}` : 'Ninguém escapou.'];
  }

  #freezeResult(client) {
    const r = client.info.result, hunters = (r?.hunters ?? []).map((id) => this.name(client, id));
    if (r?.winner === 'monster') return ['Todos congelados', `${list(hunters)} ${hunters.length > 1 ? 'congelaram' : 'congelou'} todo mundo.`];
    return ['Tempo esgotado', `Livres até o fim: ${this.#names(client)}`];
  }

  #names(client) { return list((client.info.result?.survivors ?? []).map((id) => this.name(client, id))); }

  lobby(client, solo) {
    const { info } = client;
    this.#picks('lobby-picks', client);
    const talk = new Map((info.voice ?? []).map(([id, , on]) => [id, on === 2 ? 'na voz' : 'só ouvindo']));
    this.#set('lobby', JSON.stringify([info.roster, info.host, client.id, solo, info.voice]), () => {
      $('room-code').textContent = solo ? '' : client.room;
      if (solo) $('room-link').textContent = '';          // o convite da sala vem de main.js, que sabe o endereço da rede
      $('copy').hidden = solo;
      $('room-list').replaceChildren(...info.roster.map((p) => el('li', {}, p.name + (p.id === client.id ? ' (você)' : ''), el('span', { textContent: [p.bot ? 'bot' : p.id === info.host ? 'dono da sala' : 'pronto', talk.get(p.id)].filter(Boolean).join(', ') }))));
      $('begin').hidden = !client.isHost;
      $('lobby-note').textContent = client.isHost ? '' : 'Esperando o dono da sala começar.';
    });
  }
}
