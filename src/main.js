// Entrada da página: liga menu, rede, simulação prevista, desenho, HUD e som.
import { View } from './render/view.js';
import { Hud } from './hud.js';
import { Sound } from './audio.js';
import { VoiceChat } from './voice.js';
import { KeyboardMouseInput } from './input.js';
import { NetClient } from './net/client.js';
import { connectRoom, openSolo } from './net/transport.js';
import { cleanRoom, cleanName } from './net/protocol.js';
import { MAPS } from './mapdata.js';
import { distH, yawOf, sub } from './vec.js';

const $ = (id) => document.getElementById(id);
const canvas = $('view');
const view = new View(canvas);
const input = new KeyboardMouseInput(canvas);
const sound = new Sound();
const voice = new VoiceChat(sound);
const hud = new Hud({ onVote: vote, onPick: (pick) => client?.choose(pick) });

let client = null, transport = null, solo = false, now = 0, spawnKey = '';
let attempt = 0;                    // só a última tentativa de entrar vale (clique duplo, "Jogar sozinho" no meio)
let wasPlaying = false, resume = false;

// ---------------------------------------------------------------- menu e sala

$('name').value = load('nome', sessionStorage) ?? load('nome') ?? '';      // duas abas no mesmo navegador: cada uma com o seu
const invited = cleanRoom(new URLSearchParams(location.search).get('sala'));
if (invited) { $('code').value = invited; $('code').focus(); }
if (invited && invited === load('sala', sessionStorage)) $('menu-error').textContent = `Você estava na sala ${invited}. Clique em Entrar para voltar.`;

function load(k, where = localStorage) { try { return where.getItem(`gilla.${k}`); } catch { return null; } }
function save(k, v, where = localStorage) { try { where.setItem(`gilla.${k}`, v); } catch { /* sem armazenamento, sem problema */ } }
function myName() {
  save('nome', $('name').value.trim()); save('nome', $('name').value.trim(), sessionStorage);
  return cleanName($('name').value);
}

// Modo de jogo: 'monster', 'tag' ou 'freeze'. No menu vale para o solo e para a sala criada; na sala, o anfitrião troca.
const radios = (name) => [...document.querySelectorAll(`input[name="${name}"]`)];
for (const r of radios('mode')) r.checked = r.value === (load('modo') ?? 'monster');
const menuMode = () => radios('mode').find((r) => r.checked)?.value ?? 'monster';
addEventListener('change', (e) => {
  if (e.target.name !== 'mode' && e.target.name !== 'lobby-mode') return;
  save('modo', e.target.value);
  if (e.target.name === 'lobby-mode') client?.setMode(e.target.value);
});

/** Deixa a sala no endereço da página: recarregar traz o código de volta. */
function showRoom(code) {
  const u = new URL(location.href);
  if (code) u.searchParams.set('sala', code); else u.searchParams.delete('sala');
  history.replaceState(null, '', u);
  save('sala', code, sessionStorage);
}

function begin(t, isSolo) {
  $('menu').hidden = true; $('menu-error').textContent = '';
  // Uma conexão por aba: a anterior, se houver, sai da sala e não derruba a nova quando fechar.
  const old = transport;
  transport = t; solo = isSolo;
  old?.close();
  client = new NetClient(t);
  client.look = input;
  voice.attach(client, isSolo);
  client.onfull = (why) => { showRoom(''); quit(why === 'server' ? 'O servidor já tem salas demais abertas. Tente daqui a pouco.' : 'Esta sala já tem 8 jogadores.'); };
  t.onclose = () => { if (transport === t) quit(`A conexão com a sala caiu. ${BACK}`); };
  t.flush();
  sound.unlock();
}

const BACK = 'Clique em Entrar para tentar voltar.';

function quit(message = '') {
  const t = transport;
  if (client && !solo) { $('code').value = client.room || $('code').value; if (!message) showRoom(''); }
  client = null; transport = null; spawnKey = ''; resume = false;
  voice.leave();
  t?.close();
  input.release();
  $('menu').hidden = false; $('lobby').hidden = true; $('pause').hidden = true;
  $('grime').className = '';
  $('menu-error').textContent = message;
}

/** mode: só quando este jogador está criando a sala. */
async function enter(code, mode = null) {
  if (code.length < 3) { $('menu-error').textContent = 'O código da sala tem de 3 a 6 letras ou números.'; return; }
  $('menu-error').textContent = 'Conectando…';
  const mine = ++attempt;
  try {
    const t = await connectRoom(code, myName());
    if (mine !== attempt) { t.close(); return; }
    showRoom(code);
    begin(t, false);
    if (mode) client?.setMode(mode);
  } catch (e) { if (mine === attempt) $('menu-error').textContent = e.message; }
}

$('solo').addEventListener('click', () => { attempt++; showRoom(''); begin(openSolo(myName(), menuMode()), true); });
$('create').addEventListener('click', () => {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', r = crypto.getRandomValues(new Uint8Array(5));
  enter([...r].map((x) => abc[x % abc.length]).join(''), menuMode());
});
$('join').addEventListener('submit', (e) => { e.preventDefault(); enter(cleanRoom($('code').value)); });
$('begin').addEventListener('click', () => client?.start());
$('lobby-leave').addEventListener('click', () => quit());
$('leave').addEventListener('click', () => quit());
$('resume').addEventListener('click', () => input.engage());
$('copy').addEventListener('click', async () => {
  $('copy').textContent = await copyText($('room-link')) ? 'Link copiado' : 'Selecione o link acima e copie';
  setTimeout(() => { $('copy').textContent = 'Copiar link'; }, 2000);
});

/** Fora de https e de localhost (a rede local) não há navigator.clipboard: seleciona o texto e copia. */
async function copyText(el) {
  try { await navigator.clipboard.writeText(el.textContent); return true; } catch { /* tenta pela seleção */ }
  getSelection().selectAllChildren(el);
  try { return document.execCommand('copy'); } catch { return false; }
}

// ---------------------------------------------------------------- jogo

canvas.addEventListener('mousedown', () => { if (client?.playing && !(input.engaged && document.pointerLockElement)) input.engage(); });
input.gripping = () => !!client?.controlling && client.move.hands.some((h) => h.gripping);
input.onkey = (code) => {
  if (code === 'KeyM') hud.feed(sound.toggle() ? 'Som desligado' : 'Som ligado');
};
voice.onproblem = (text) => { hud.feed(text); $('voice-note').textContent = text; };
$('lobby-voice').addEventListener('click', () => voice.toggle());
addEventListener('keydown', (e) => {
  if (e.code === 'KeyV' && client && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target instanceof HTMLInputElement && e.target.type === 'text')) voice.toggle();
});
addEventListener('keydown', (e) => {
  const i = Number(/^(?:Digit|Numpad)([1-9])$/.exec(e.code)?.[1] ?? 0) - 1;
  if (i >= 0 && i < MAPS.length && client?.phase === 'vote' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) vote(i);
});

function vote(i) {
  if (client?.isHost && client.info.pick.map !== null) client.choose({ map: i });      // mapa já escolhido por ele: troca a escolha
  else client?.vote(i);
  if (!input.engaged) input.engage();      // aproveita o gesto para capturar o mouse
}

const LOCAL = new Set(['jump', 'land', 'grip', 'glass', 'roar', 'dash']);
const BEFORE_MAP = new Set(['vote', 'voted']);           // a primeira votação acontece antes de haver mapa

function handleEvents() {
  for (const e of client.localEvents.splice(0)) {
    if (!LOCAL.has(e.type) || (e.type === 'land' && e.speed < 2)) continue;
    sound.play(e.type, { ...e, by: client.id }, true);
    if (e.type === 'glass') view.breakGlass(e.window);
    if (e.type === 'roar') view.roar(client.id);
  }
  for (const e of client.events.splice(0)) {
    hud.event(e, client, now);
    if (LOCAL.has(e.type) && e.by === client.id) continue;   // o próprio som já tocou na previsão
    if (e.type === 'land' && e.speed < 2) continue;
    sound.play(e.type, e, e.by === client.id);
    if (e.type === 'glass') view.breakGlass(e.window);
    if (e.type === 'sonar') view.sonar(e.pos);
    if (e.type === 'roar') view.roar(e.by, e.pos);
  }
}

/** O que o som precisa saber neste quadro; null no menu e na pausa. */
function soundScene() {
  if (!client?.playing || (solo && !input.engaged)) return null;
  const world = client.sampleWorld();
  const ear = client.controlling ? client.move.pos : view.rig.position;
  const threatened = client.controlling && !client.isHunter && client.phase === 'hunt';
  const hunters = threatened ? world.players.filter((p) => p.hunter && p.alive && p.id !== client.id) : [];
  return {
    ear, yaw: view.camera.rotation.y, underwater: view.underwater, phase: client.phase, time: client.time, map: client.map,
    selfId: client.id, isMonster: client.isMonster, controlling: client.controlling, move: client.move,
    players: world.players.map((p) => ({ ...p, monster: p.id === client.info.monster, hunter: p.hunter })), mako: world.mako,
    sonarActive: client.sonarActive, hold: client.hold,
    danger: Math.min(Infinity, ...hunters.map((p) => distH(p.pos, ear) + Math.abs(p.pos.y - ear.y) * 2)),
  };
}

/** Ao nascer, a câmera olha para o centro do mapa, e não para onde estava na rodada anterior. */
function faceSpawn() {
  const key = client.controlling ? `${client.info.round}` : spawnKey;
  if (key === spawnKey) return;
  spawnKey = key;
  const c = { x: client.map.W, y: 0, z: client.map.H };
  input.yaw = yawOf(sub(c, client.move.pos)); input.pitch = 0;
}

/** Votação, resultado final e sala pedem cursor; a rodada pede o mouse de volta. Zera teclas e botões entre rodadas. */
function mouseForPhase() {
  const playing = client?.playing ?? false;
  if (playing === wasPlaying) return;
  wasPlaying = playing;
  if (!playing) { resume = !!client && input.engaged; input.release(); }
  else {
    document.activeElement?.blur?.();         // espaço não pode clicar no botão que ficou com o foco
    if (resume && document.hasFocus()) input.engage();
  }
}

const LOCAL_HOST = /^(localhost|127\.|\[::1\]|.*\.localhost$)/.test(location.hostname);

/** O convite usa o endereço da rede local quando o servidor atende por ela: "localhost" não serve aos outros. */
function invite() {
  const link = `${LOCAL_HOST && client.lan ? client.lan : location.origin}/?sala=${client.room}`;
  if ($('room-link').textContent !== link) $('room-link').textContent = link;
  const note = $('lobby-note');
  if (LOCAL_HOST && !client.lan && note.textContent === '') note.textContent = 'Este link só abre neste computador. Para chamar quem está na mesma rede, feche o servidor e rode npm run lan.';
}

let lobbyMode = '';
/** Os botões de modo da sala mostram o que o servidor decidiu; só o anfitrião mexe. */
function syncMode() {
  const key = `${client.mode}|${client.isHost}`;
  if (key === lobbyMode) return;
  lobbyMode = key;
  for (const r of radios('lobby-mode')) { r.checked = r.value === client.mode; r.disabled = !client.isHost; }
}

function panels() {
  const playing = client?.playing ?? false, lobby = !!client?.info && client.phase === 'lobby';
  $('lobby').hidden = !lobby;
  if (lobby) { hud.lobby(client, solo); syncMode(); if (!solo) invite(); } else lobbyMode = '';
  // Na sala, o resultado da rodada fica à vista mesmo com o mouse solto; no solo o jogo está parado e precisa dizer.
  $('pause').hidden = !(playing && !input.engaged && (solo || client.phase !== 'result'));
  if (playing && !input.engaged) {
    $('pause-title').textContent = solo ? 'Pausado' : 'Clique para jogar';
    $('pause-text').textContent = solo ? 'A partida está parada. O mouse será capturado; Esc solta.' : 'A partida continua enquanto você está aqui. Esc solta o mouse.';
  }
}

function frame(dt) {
  now += dt;
  if (client) {
    const paused = solo && client.playing && !input.engaged;
    if (!paused) {
      transport.update?.(dt);
      client?.update(dt, () => input.sample());
    }
    if (client && !solo && client.silence > 8) quit(`O servidor parou de responder. ${BACK}`);
  }
  voice.update(dt);
  input.talking = voice.talking;
  mouseForPhase();
  if (client) {
    faceSpawn();
    if (client.map) handleEvents();
    else for (const e of client.events.splice(0)) if (BEFORE_MAP.has(e.type)) sound.play(e.type, e);
  }
  sound.update(dt, soundScene());
  panels();
  view.render(client, dt);
  hud.update(client, input, view, now);
  hud.voice(client, voice, sound.talkers, solo);
}

await view.init();
let last = performance.now(), broken = '';
view.renderer.setAnimationLoop((t) => {
  const gap = (t - last) / 1000;
  last = t;
  if (gap > 2 && client) client.events.length = 0;         // voltou de outra aba: avisos velhos não interessam
  try { frame(Math.min(0.1, Math.max(0, gap))); } catch (e) {
    if (broken !== e.message) console.error(e);             // um quadro com defeito não derruba a conexão
    broken = e.message;
  }
});

// ?debug expõe o estado para inspeção no console; nada no jogo depende disso.
if (new URLSearchParams(location.search).has('debug')) window.gilla = { get client() { return client; }, get transport() { return transport; }, view, input, voice, sound, frame };
