// Voz por proximidade: o que passa pelo servidor (quem está na voz e os bilhetes) e o que o caçador bot escuta.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME } from '../config/game.js';
import { Room } from '../src/net/room.js';
import { NetClient } from '../src/net/client.js';
import { Match } from '../src/round.js';
import { cleanSignal, packInput, unpackInput } from '../src/net/protocol.js';
import { v3, copy } from '../src/vec.js';
import { playOn } from './helpers.js';

const DT = GAME.fixedStep;
const idle = (o = {}) => ({ forward: 0, strafe: 0, yaw: 0, pitch: 0, jumpPressed: false, jumpHeld: false, autoBhop: false, hands: [{ held: false, dragX: 0, dragY: 0 }, { held: false, dragX: 0, dragY: 0 }], ...o });
const offer = { k: 'offer', sdp: 'v=0' };

/** Sala com clientes de verdade ligados sem atraso. */
function room(...names) {
  const r = new Room('VOZ', 1), people = names.map((name) => {
    const q = [], server = r.join({ send: (t) => q.push(t) }, name), client = new NetClient({ send: (t) => r.receive(server, t) });
    return { server, client, pump: () => { for (const t of q.splice(0)) client.transport.onmessage(t); } };
  });
  const step = () => { r.step(); r.step(); for (const p of people) p.pump(); };
  step();
  return { r, people, step };
}

test('voz: todos sabem quem entrou, quem só ouve e quem saiu', () => {
  const { r, people: [a, b, c], step } = room('Ana', 'Beto', 'Caio');
  assert.deepEqual(c.client.info.voice, [], 'ninguém entra sem querer');
  a.client.setVoice(2); b.client.setVoice(1); step();
  assert.deepEqual(c.client.info.voice.map(([id, , on]) => [id, on]), [[a.client.id, 2], [b.client.id, 1]]);
  for (const bad of [3, -1, '2', null, { a: 1 }]) a.client.setVoice(bad);
  step(); assert.equal(c.client.info.voice[0][2], 2);
  a.client.setVoice(0); r.leave(b.server); step();
  assert.deepEqual(c.client.info.voice, []);
});

test('voz: o bilhete só chega ao destino, e só entre quem está na voz', () => {
  const { people: [a, b, c], step } = room('Ana', 'Beto', 'Caio'), link = (p) => p.server.link;
  const got = (p) => { step(); return p.client.signals.splice(0).map((s) => [s.from, s.link, s.d]); };
  a.client.setVoice(2);
  a.client.signal(b.client.id, link(b), offer); assert.deepEqual(got(b), [], 'Beto não entrou na voz');
  b.client.setVoice(1); a.client.signal(b.client.id, link(b), offer);
  assert.deepEqual(got(b), [[a.client.id, link(a), offer]]); assert.deepEqual(got(c), []);
  c.client.signal(b.client.id, link(b), offer); assert.deepEqual(got(b), [], 'Caio não entrou na voz');
  a.client.signal(a.client.id, link(a), offer); a.client.signal(999, 1, offer); a.client.signal(b.client.id, link(b) + 9, offer);
  assert.deepEqual([...got(a), ...got(b)], [], 'para si mesmo, para ninguém e para uma conexão antiga');
});

test('voz: quem volta ao mesmo corpo é outra conexão, e o bilhete antigo não serve', () => {
  const r = new Room('VOZ', 1), quiet = { send() {} }, a = r.join(quiet, 'Ana', 'chave-da-aba-1');
  const old = a.link; r.leave(a);
  const back = r.join(quiet, 'Ana', 'chave-da-aba-1');
  assert.equal(back.player, a.player); assert.notEqual(back.link, old); assert.equal(back.voice, 0, 'volta fora da voz');
});

test('voz: bilhete estranho ou grande demais é recusado, e campo a mais não passa', () => {
  assert.deepEqual(cleanSignal({ ...offer, extra: 1 }), offer);
  assert.deepEqual(cleanSignal({ k: 'ice', candidate: 'c', mid: '0', line: 0, x: {} }), { k: 'ice', candidate: 'c', mid: '0', line: 0 });
  assert.deepEqual(cleanSignal({ k: 'ice', candidate: 'c', mid: {}, line: 'a' }), { k: 'ice', candidate: 'c', mid: null, line: null });
  for (const d of [null, 1, 'x', [], {}, { k: 'offer' }, { k: 'offer', sdp: {} }, { k: 'offer', sdp: 'x'.repeat(12001) }, { k: 'ice', candidate: 'x'.repeat(1001) }, { k: 'bye', sdp: 'x' }]) assert.equal(cleanSignal(d), null);
});

test('voz: falar faz barulho, e o monstro bot vai atrás de quem ele não vê', () => {
  assert.equal(unpackInput(packInput(1, idle({ talk: true }))).talk, true); assert.equal(unpackInput(packInput(1, idle())).talk, false);
  const sense = (talk) => {
    const m = playOn(new Match(4), 'base'), p = m.addHuman('Ana'), monster = m.players.find((x) => x.isBot);
    m.choose({ map: null, hunter: monster.id }); m.start(); while (m.phase !== 'hunt') m.step(DT);
    for (const x of m.players) if (x.isBot && x !== monster) { x.alive = false; }
    // Parede sempre no meio: só dá para ouvir.
    m.map.world.lineOfSight = () => false;
    const at = monster.move.pos;
    p.move.pos = v3(at.x + 14, at.y, at.z); p.noise = 0;      // longe do alcance de passos e pulos (13 m)
    const from = copy(p.move.pos); monster.brain.known.set(p.id, { pos: v3(from.x - 40, 0, from.z), age: 0 });
    m.stepHuman(p, idle({ talk }), DT); p.move.pos = copy(from);
    monster.brain.think(monster, m, DT);
    return monster.brain.known.get(p.id).age;
  };
  assert.equal(sense(true), 0, 'ouviu agora'); assert.ok(sense(false) > 0, 'calada, não');
});
