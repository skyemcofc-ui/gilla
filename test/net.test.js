import test from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import WebSocket from 'ws';
import { startServer } from '../server.js';
import { Room } from '../src/net/room.js';
import { NetClient } from '../src/net/client.js';
import { packInput, unpackInput, packMove, applyMove, cleanName } from '../src/net/protocol.js';
import { createMoveState, stepMovement, LOST } from '../src/movement.js';
import { GameMap } from '../src/map.js';
import { GAME } from '../config/game.js';
import { makeRng, dist, distH, copy, v3 } from '../src/vec.js';
import { playOn } from './helpers.js';

const DT = 1 / 60;
const base = () => ({
  forward: 0, strafe: 0, yaw: 0, pitch: 0, jumpPressed: false, jumpHeld: false, autoBhop: false, use: false,
  hands: [{ held: false, dragX: 0, dragY: 0 }, { held: false, dragX: 0, dragY: 0 }],
});

/** Liga um NetClient a uma Room com atraso simulado (s) nos dois sentidos, sem perder a ordem. */
function link(room, name, latency, jitter, rng) {
  let now = 0;
  const up = [], down = [];
  const push = (q, text) => { q.push({ at: Math.max(q.at(-1)?.at ?? 0, now + latency + rng() * jitter), text }); };
  const server = room.join({ send: (s) => push(down, s) }, name);
  const transport = { send: (s) => push(up, s) };
  const client = new NetClient(transport);
  return {
    client, server,
    pump() {
      now += DT;
      while (up[0]?.at <= now) room.receive(server, up.shift().text);
      while (down[0]?.at <= now) transport.onmessage(down.shift().text);
    },
  };
}

test('comando sobrevive a pack/unpack e lixo é recusado ou limitado', () => {
  const i = { ...base(), forward: 1, strafe: -1, yaw: 1.23456, jumpHeld: true, use: true };
  i.hands[1].held = true; i.hands[0].dragX = i.hands[1].dragX = 12;
  const o = unpackInput(JSON.parse(JSON.stringify(packInput(7, i))));
  assert.equal(o.seq, 7); assert.equal(o.yaw, 1.2346); assert.equal(o.use, true);
  assert.equal(o.hands[1].held, true); assert.equal(o.hands[0].held, false); assert.equal(o.hands[0].dragX, 12);
  assert.equal(unpackInput('x'), null);
  assert.equal(unpackInput([1, 2]), null);
  const bad = unpackInput([1, 99, 'a', null, 1e9, 0, 1e9, NaN]);
  assert.equal(bad.forward, 1); assert.equal(bad.strafe, 0); assert.equal(bad.hands[0].dragX, 600);
  assert.equal(unpackInput([1, 0, 0, 0, 0, { valueOf: 1, toString: 1 }, 0, 0]), null, 'objeto no lugar dos bits');
  assert.equal(unpackInput([1e300, 0, 0, 0, 0, 0, 0, 0]), null);
  assert.equal(cleanName('  <b>Ana</b>\u0000  '), 'bAna/b');
  assert.equal(cleanName('abcdefghijklm🦍🦍'), 'abcdefghijklm🦍', 'não corta um emoji ao meio');
});

test('o estado do corpo atravessa a rede inteiro', () => {
  const map = new GameMap('base'), rng = makeRng(4), s = createMoveState(copy(map.spawns.prey[0]));
  for (let t = 0; t < 20; t += DT) {
    const i = base();
    i.forward = 1; i.yaw = Math.sin(t) * 3; i.pitch = Math.sin(t * 1.7); i.jumpPressed = rng() < 0.05; i.jumpHeld = t % 2 < 1.2;
    i.hands.forEach((h, n) => { h.held = (t + n * 0.5) % 1 < 0.6; });
    stepMovement(s, i, map.world, DT); s.events.length = 0;
    if (Math.round(t / DT) % 20) continue;
    s.lost = Math.floor(rng() * 4);
    const wire = JSON.parse(JSON.stringify(packMove(s))), other = createMoveState(v3());
    applyMove(other, wire, map.world);
    assert.deepEqual(packMove(other), wire);
    // Campo novo na física que não seja número nem sim/não aparece aqui como diferença.
    for (const k of Object.keys(s)) {
      if (['hands', 'events', 'pos', 'vel', 'stepOffset'].includes(k)) continue;
      if (typeof s[k] === 'number') assert.ok(Math.abs(s[k] - other[k]) < 1e-5, k); else assert.equal(other[k], s[k], k);
    }
    for (const n of [0, 1]) for (const k of Object.keys(s.hands[n])) {
      const a = s.hands[n][k], b = other.hands[n][k];
      if (typeof a === 'number') assert.ok(Math.abs(a - b) < 1e-5, `mão ${k}`);
      else if (k === 'anchor' || k === 'normal') assert.ok(dist(a, b) < 1e-4, `mão ${k}`);
      else assert.equal(b, a, `mão ${k}`);
    }
  }
});

for (const id of ['base', 'floresta', 'backrooms']) test(`previsão acompanha o servidor com 80 ms de atraso e variação (${id})`, () => {
  const rng = makeRng(9), room = new Room('AAA', 21);
  playOn(room.match, id);
  const a = link(room, 'Ana', 0.08, 0.03, rng), b = link(room, 'Beto', 0.05, 0.02, rng);
  room.match.start();
  let t = 0, gap = 0, samples = 0, moved = 0, last = null, charged = 0;
  const drive = (c, phase) => () => {
    const i = base(), k = t + phase;
    i.forward = 1; i.strafe = Math.sin(k * 2) > 0 ? 1 : -1; i.yaw = Math.sin(k * 0.7) * 3;
    i.jumpHeld = k % 4 > 2; i.autoBhop = k % 8 > 4.5; i.jumpPressed = !i.autoBhop && k % 1 < DT;      // repetindo, e carregado
    i.pitch = Math.sin(k) * 0.8;
    const grab = k % 1.5 < 0.6;
    i.hands.forEach((h, n) => { h.held = grab && (n === 0 || k % 3 < 1.5); h.dragX = grab ? 6 : 0; h.dragY = grab ? 14 : 0; });
    return i;
  };
  const errors = [];
  for (; t < 60; t += DT) {
    a.pump(); b.pump(); room.step();
    a.client.update(DT, drive(a.client, 0)); b.client.update(DT, drive(b.client, 1.3));
    if (a.client.controlling) {
      errors.push(a.client.stats.lastError);
      if (last) moved += dist(last, a.client.move.pos);
      last = { ...a.client.move.pos };
      if (a.client.move.vel.y > 9) charged++;
    }
    // Beto vê Ana perto de onde o servidor diz que ela está (atraso de rede + interpolação).
    const seen = b.client.sampleWorld().players.find((p) => p.id === a.client.id);
    if (seen?.alive && a.server.player.alive && room.match.phase === 'hunt') { gap = Math.max(gap, dist(seen.pos, a.server.player.move.pos)); samples++; }
  }
  assert.ok(errors.length > 300, `controlou por ${errors.length} passos`);
  assert.ok(moved > 20, `andou ${moved} m`);
  assert.ok(charged > 0, 'deu algum pulo carregado');
  const sorted = errors.sort((x, y) => x - y), p95 = sorted[Math.floor(sorted.length * 0.95)];
  assert.ok(p95 < 0.01, `correção p95 = ${p95.toFixed(3)} m`);
  assert.ok(a.client.stats.corrections < 25, `${a.client.stats.corrections} correções em um minuto`);
  assert.ok(samples > 60 && gap < 5, `maior distância vista ${gap.toFixed(2)} m`);
});

test('mandar comandos em excesso não acelera o jogador', () => {
  const room = new Room('BBB', 2), c = room.join({ send() {} }, 'X'), m = room.match;
  m.start();
  while (m.phase !== 'reveal') room.step();
  while (m.monster === c.player) { m.phase = 'lobby'; m.start(); while (m.phase !== 'reveal') room.step(); }
  let seq = 0, ran = 0;
  const original = m.stepHuman.bind(m);
  m.stepHuman = (...args) => { ran++; original(...args); };
  for (let i = 0; i < 120; i++) {
    room.receive(c, JSON.stringify({ t: 'in', c: Array.from({ length: 10 }, () => packInput(++seq, { ...base(), forward: 1 })) }));
    room.step();
  }
  assert.ok(ran <= 120 + 21, `rodou ${ran} passos em 120`);
});

test('comandos em rajada são gastos um por passo, e um atraso grande não fica para sempre', () => {
  const room = new Room('RAJ', 2), c = room.join({ send() {} }, 'X'), m = room.match;
  m.start(); while (m.phase !== 'reveal') room.step();
  let seq = 0, ran = 0;
  const original = m.stepHuman.bind(m), send = (n) => room.receive(c, JSON.stringify({ t: 'in', c: Array.from({ length: n }, () => packInput(++seq, base())) }));
  m.stepHuman = (...args) => { ran++; original(...args); };
  const perStep = [];
  for (let i = 0; i < 300; i++) { if (i % 5 === 0) send(5); ran = 0; room.step(); if (i >= 60) perStep.push(ran); }
  // A reserva encolhe devagar para testar se ainda precisa dela: uma falta de vez em quando é esperada.
  assert.ok(perStep.filter((n) => n !== 1).length <= 6, `passos por vez: ${perStep.join('')}`);
  send(60); send(60);                                     // o servidor engasgou por 2 s
  for (let i = 0; i < 90; i++) { send(1); room.step(); }
  assert.ok(seq - c.ack < 50, `ainda ${seq - c.ack} comandos atrás`);
});

/** Caçada com a (monstro) de frente para b, os bots parados longe, e o tempo da fase no fim da revelação. */
function face(m, a, b) {
  playOn(m, 'base');
  for (let i = 0; i < 2000 && m.phase !== 'reveal'; i++) { m.time = Math.min(m.time, 0.1); m.step(DT); }
  const at = m.map.nav.list.find((x) => x.level === 0 && x.kind === 'floor' && !x.door && !x.window
    && [1, 2].every((k) => { const y = m.map.nav.at(0, x.c + k, x.r); return y?.kind === 'floor' && !y.door && !y.window; })).pos;
  for (const p of m.players) { p.spawn(copy(m.map.spawns.prey.at(-1)), 0, false); if (p.isBot) p.brain.think = () => base(); }
  m.monster = a;
  a.spawn(copy(at), -Math.PI / 2, true); b.spawn(v3(at.x + 1.25, 0, at.z), Math.PI / 2, false);
  a.move.frozen = true; m.time = 0.3;
}

test('presa na mão com atraso: soltar e arrancar não dão tranco em ninguém', () => {
  const rng = makeRng(3), room = new Room('MAO', 5), m = room.match;
  const a = link(room, 'Monstro', 0.08, 0.03, rng), b = link(room, 'Presa', 0.08, 0.03, rng);
  m.start(); face(m, a.server.player, b.server.player);
  let hold = false, part = 0, walk = 0, grab = false, seen = 0;
  const run = (seconds, until = () => false) => {
    for (let t = 0; t < seconds && !until(); t += DT) {
      a.pump(); b.pump(); room.step();
      a.client.update(DT, () => { const i = { ...base(), yaw: -Math.PI / 2, part, grab, forward: walk }; i.hands[1].held = hold; return i; });
      b.client.update(DT, () => ({ ...base(), yaw: Math.PI / 2, forward: walk }));
    }
  };
  run(0.6, () => { seen = a.client.preyInReach; return false; });
  assert.equal(seen, b.client.id, 'o aviso do F aparece na tela do monstro');
  hold = grab = true; run(0.05); grab = false;
  run(1.5, () => a.client.hold && b.client.isHeld);
  assert.ok(b.client.isHeld && a.client.move.frozen && b.client.move.frozen, 'os dois sabem da agarrada');
  part = 1; run(2.5, () => b.client.move.lost === LOST.armL);
  assert.equal(b.client.move.lost, LOST.armL);
  part = 0; run(1);
  // Solta e os dois saem andando: o cliente do monstro sabe quando volta a se mover.
  for (const c of [a, b]) { c.client.stats.corrections = 0; c.client.stats.maxError = 0; }
  hold = false; walk = 1;
  let top = 0;
  run(2, () => { const v = b.server.player.move.vel; top = Math.max(top, Math.hypot(v.x, v.z)); return false; });
  assert.equal(a.client.hold, null); assert.equal(a.client.move.frozen, false);
  assert.ok(distH(a.client.move.pos, a.server.player.move.pos) < 1.2);
  assert.ok(a.client.stats.maxError < 0.15, `monstro: ${a.client.stats.maxError.toFixed(3)} m ao ser solto`);
  // A presa não tem como adivinhar que o monstro abriu a mão: uma correção só, do tamanho do que se anda numa ida e volta.
  const trip = 2 * (0.08 + 0.03) + GAME.net.snapshotEvery * DT;
  assert.ok(b.client.stats.corrections <= 1, `presa: ${b.client.stats.corrections} correções ao escapar`);
  assert.ok(b.client.stats.maxError < trip * top, `presa: ${b.client.stats.maxError.toFixed(3)} m ao escapar`);
});

test('modo de jogo: só o anfitrião, só valores válidos e só entre partidas', () => {
  const room = new Room('MOD', 1), sent = [], host = room.join({ send: (s) => sent.push(s) }, 'A'), guest = room.join({ send() {} }, 'B'), m = room.match;
  const say = (c, o) => room.receive(c, JSON.stringify(o));
  say(guest, { t: 'mode', mode: 'tag' }); assert.equal(m.mode, 'monster');
  for (const mode of ['x', 'constructor', null, 5, ['tag'], { a: 1 }]) { say(host, { t: 'mode', mode }); assert.equal(m.mode, 'monster'); }
  say(host, { t: 'mode', mode: 'tag' }); assert.equal(m.mode, 'tag');
  room.step(); room.step(); assert.equal(JSON.parse(sent.filter((x) => x.includes('"info"')).at(-1)).mode, 'tag');
  say(guest, { t: 'start', mode: 'monster' }); assert.equal(m.phase, 'lobby');
  say(host, { t: 'start' }); assert.equal(m.phase, 'vote'); assert.equal(m.mode, 'tag');
  say(host, { t: 'mode', mode: 'monster' }); say(host, { t: 'start', mode: 'monster' });
  assert.equal(m.mode, 'tag', 'não muda no meio da partida');
  room.leave(host); assert.equal(room.hostId, guest.player.id); assert.equal(m.mode, 'tag', 'troca de anfitrião mantém o modo');
});

test('escolher mapa e monstro: só o dono da sala, e todos ficam sabendo', () => {
  const room = new Room('DON', 1), sent = [], host = room.join({ send() {} }, 'A', 'chave-da-aba-1'), guest = room.join({ send: (s) => sent.push(s) }, 'B', 'chave-da-aba-2'), m = room.match;
  const say = (c, o) => room.receive(c, JSON.stringify(o)), info = () => { room.step(); room.step(); return JSON.parse(sent.filter((x) => x.includes('"info"')).at(-1)); };
  say(guest, { t: 'pick', map: 1, hunter: guest.player.id }); assert.deepEqual(m.choice, { map: null, hunter: 0 });
  say(host, { t: 'pick', map: 1 }); say(host, { t: 'pick', hunter: guest.player.id });
  assert.deepEqual(info().pick, { map: 1, hunter: guest.player.id });
  for (const map of ['1', [1], {}, true, -1, 1e9]) { say(host, { t: 'pick', map, hunter: map }); assert.deepEqual(m.choice, { map: 1, hunter: guest.player.id }); }
  room.leave(guest); assert.equal(m.choice.hunter, 0);
  say(host, { t: 'pick', hunter: guest.player.id });
  const back = room.join({ send() {} }, 'B', 'chave-da-aba-2');
  assert.equal(back.player, guest.player); assert.equal(m.choice.hunter, 0, 'a escolha era do bot, não de quem voltou');
});

test('quem recarrega a página volta para o mesmo corpo; nomes iguais ganham número', () => {
  const room = new Room('VOL', 1), quiet = { send() {} }, a = room.join(quiet, 'Ana', 'chave-da-aba-1'), b = room.join(quiet, 'Ana', 'chave-da-aba-2');
  assert.equal(b.player.name, 'Ana 2');
  a.player.score = 4; room.match.start('tag'); a.player.score = 4;
  room.leave(a); assert.equal(a.player.isBot, true); assert.equal(room.hostId, b.player.id);
  const other = room.join(quiet, 'Caio', 'chave-da-aba-3'), back = other.player === a.player ? null : room.join(quiet, 'Ana', 'chave-da-aba-1');
  if (back) { assert.equal(back.player, a.player); assert.equal(back.player.score, 4); assert.equal(back.player.isBot, false); }
  // A mesma chave ao mesmo tempo (aba duplicada) é outra pessoa.
  assert.notEqual(room.join(quiet, 'Beto', 'chave-da-aba-2').player, b.player);
});

/** Cliente de verdade, por WebSocket. */
const open = (srv, room, name, key = '') => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?sala=${room}&nome=${encodeURIComponent(name)}&chave=${key}`);
  const t = { send: (s) => ws.readyState === 1 && ws.send(s) }, client = new NetClient(t);
  client.onfull = (why) => { client.full = why; };
  ws.on('message', (d) => t.onmessage(d.toString()));
  ws.on('open', () => resolve({ ws, client })); ws.on('error', reject);
});
/** Avança os clientes no tempo real até a condição valer. */
const play = (list, ms, until = () => false) => new Promise((resolve) => {
  const t0 = performance.now(); let last = t0;
  const id = setInterval(() => {
    const now = performance.now(), dt = (now - last) / 1000; last = now;
    for (const c of list) c.client.update(dt, () => ({ ...base(), forward: 1, yaw: now / 700, ...c.want }));
    if (now - t0 > ms || until()) { clearInterval(id); resolve(); }
  }, 8);
});

test('servidor real: dois clientes na mesma sala veem um ao outro e jogam', async () => {
  const srv = await startServer({ port: 0 });
  try {
    const a = await open(srv, 'TESTE', 'Ana'), b = await open(srv, 'TESTE', 'Beto'), all = [a, b];
    await play(all, 3000, () => a.client.info?.roster.filter((p) => !p.bot).length === 2 && b.client.info);
    assert.deepEqual(a.client.info.roster.filter((p) => !p.bot).map((p) => p.name).sort(), ['Ana', 'Beto']);
    assert.equal(a.client.info.roster.length, 4);
    assert.equal(a.client.isHost, true); assert.equal(b.client.isHost, false);

    b.client.start(); await play(all, 150);
    assert.equal(a.client.phase, 'lobby', 'só o anfitrião começa');
    a.client.start();
    await play(all, 2000, () => b.client.phase === 'vote');
    a.client.vote(1); b.client.vote(1);
    await play(all, 1000, () => b.client.info.votes.length >= 2);
    const match = srv.rooms.get('TESTE').match, hurry = setInterval(() => { if (match.phase === 'vote') match.time = Math.min(match.time, 0.1); }, 20);
    await play(all, 5000, () => a.client.controlling && b.client.controlling);
    clearInterval(hurry);
    assert.ok(a.client.map && a.client.map.id === b.client.map.id);
    assert.equal(a.client.info.monster, b.client.info.monster);
    await play(all, 1200);
    const real = match.player(a.client.id).move.pos;
    assert.ok(dist(real, a.client.move.pos) < 1.2, 'previsão perto do servidor');
    const seen = b.client.sampleWorld().players.find((p) => p.id === a.client.id);
    assert.ok(dist(seen.pos, real) < 2, 'Beto vê Ana');

    a.ws.close();
    await play([b], 1500, () => b.client.isHost);
    assert.equal(b.client.info.roster.filter((p) => !p.bot).length, 1);
    assert.equal(b.client.info.roster.length, 4, 'um bot assumiu a vaga');
    assert.equal(b.client.isHost, true, 'o próximo vira anfitrião');
  } finally { await srv.close(); }
});

test('servidor real: o monstro agarra, arranca e elimina, e as duas telas concordam', async () => {
  const srv = await startServer({ port: 0 });
  try {
    const a = await open(srv, 'GARRA', 'Monstro'), b = await open(srv, 'GARRA', 'Presa'), all = [a, b];
    const still = (o = {}) => ({ forward: 0, yaw: -Math.PI / 2, ...o }), right = () => { const h = base().hands; h[1].held = true; return h; };
    a.want = still(); b.want = still({ yaw: Math.PI / 2 });
    await play(all, 2000, () => a.client.info && b.client.info);
    a.client.start(); await play(all, 2000, () => a.client.phase === 'vote');
    const m = srv.rooms.get('GARRA').match, A = m.player(a.client.id), B = m.player(b.client.id);
    face(m, A, B);
    await play(all, 1500, () => a.client.phase === 'hunt' && b.client.controlling);
    a.want = still({ grab: true, hands: right() });
    await play(all, 2000, () => a.client.hold && b.client.isHeld);
    a.want = still({ hands: right() });
    assert.equal(a.client.hold.prey, b.client.id); assert.equal(b.client.isHeld, true);
    a.want = still({ hands: right(), part: 2 });
    await play(all, 3000, () => b.client.move.lost === LOST.armR);
    const seen = () => a.client.sampleWorld().players.find((p) => p.id === b.client.id);
    await play(all, 400, () => seen().lost === LOST.armR);
    assert.equal(b.client.move.lost, LOST.armR); assert.equal(seen().lost, LOST.armR);
    a.want = still({ hands: right() }); await play(all, 150);
    a.want = still({ hands: right(), part: 3 });
    await play(all, 4500, () => !b.client.alive);
    assert.equal(b.client.alive, false); assert.equal(b.client.controlling, false); assert.equal(B.alive, false);
    for (const c of all) {
      const types = c.client.events.map((e) => e.type);
      for (const t of ['grab', 'tear', 'caught']) assert.ok(types.includes(t), `${t} chegou`);
      assert.deepEqual(c.client.events.filter((e) => e.type === 'tear').map((e) => e.part), ['armR', 'head']);
    }
    await play(all, 300, () => a.client.hold === null);
    assert.equal(a.client.hold, null); assert.equal(a.client.info.roster.find((p) => p.id === a.client.id).catches, 1);
  } finally { await srv.close(); }
});

test('servidor real: lixo, excesso, sala cheia e salas vazias não derrubam ninguém', async () => {
  const srv = await startServer({ port: 0, keepEmpty: 0.3 }), at = `127.0.0.1:${srv.port}`;
  const raw = (text) => new Promise((resolve) => {
    const s = connect(srv.port, '127.0.0.1', () => s.write(text));
    let got = ''; s.on('data', (d) => { got += d; if (got.includes('\r\n')) s.destroy(); }); s.on('close', () => resolve(got)); s.on('error', () => resolve(got));
  });
  try {
    const up = ' HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n';
    for (const path of ['//[', '/ws?sala=ab', '/outra?sala=ABCD']) assert.match(await raw(`GET ${path}${up}`), /^HTTP\/1\.1 400/, path);
    const good = await open(srv, 'LIXO', 'Boa'), big = await open(srv, 'LIXO', 'Grande'), flood = await open(srv, 'LIXO', 'Enxurrada');
    good.client.start(); await play([good], 1000, () => good.client.phase === 'vote');
    for (const x of ['', 'null', '[]', '{', '{"t":"in","c":[null,{},[1]]}', '{"t":"in","c":[[1,0,0,0,0,{"valueOf":1,"toString":1},0,0]]}', '{"t":"ping","at":{"toString":1,"valueOf":1}}', '{"t":"vote","i":-1}', '['.repeat(30000)]) good.ws.send(x);
    big.ws.send('x'.repeat(40 * 1024));
    for (let i = 0; i < 6000; i++) flood.ws.send('{"t":"in","c":[]}');
    await play([good], 1500, () => big.ws.readyState > 1 && flood.ws.readyState > 1);
    assert.ok(big.ws.readyState > 1, 'mensagem gigante desliga quem mandou');
    assert.ok(flood.ws.readyState > 1, 'enxurrada desliga quem mandou');
    assert.equal(good.ws.readyState, 1); assert.equal((await fetch(`http://${at}/`)).status, 200);

    const many = await Promise.all(Array.from({ length: 10 }, (_, i) => open(srv, 'CHEIA', `N${i}`)));
    await play(many, 300, () => many.filter((c) => c.client.full).length === 2);
    assert.equal(many.filter((c) => c.client.full === 'room').length, 2);
    assert.equal(srv.rooms.get('CHEIA').clients.size, 8);
    for (const c of [...many, good]) c.ws.terminate();
    await play([], 2000, () => srv.rooms.size === 0);
    assert.equal(srv.rooms.size, 0, 'salas vazias somem');
  } finally { await srv.close(); }
});

test('servidor real: não entrega arquivos internos nem aceita outra origem', async () => {
  const srv = await startServer({ port: 0 }), at = `127.0.0.1:${srv.port}`;
  try {
    assert.equal((await fetch(`http://${at}/config/movement.js`)).status, 200);
    for (const p of ['server.js', 'package.json', '.claude/launch.json', '%2e%2e/%2e%2e/etc/passwd']) {
      assert.equal((await fetch(`http://${at}/${p}`)).status, 404, p);
    }
    const refused = await new Promise((resolve) => {
      const ws = new WebSocket(`ws://${at}/ws?sala=ABCD`, { origin: 'http://outro.example' });
      ws.on('open', () => resolve(false)); ws.on('error', () => resolve(true));
    });
    assert.ok(refused);
  } finally { await srv.close(); }
});
