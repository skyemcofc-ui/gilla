// Mensagens entre cliente e servidor (JSON). Tudo que chega do cliente passa por sanitize*.
import { MOVEMENT } from '../../config/movement.js';
import { GAME } from '../../config/game.js';
import { createMoveState } from '../movement.js';
import { clamp } from '../vec.js';

const r4 = (x) => Math.round(x * 1e4) / 1e4;
const num = (x, a, b) => (Number.isFinite(x) ? clamp(x, a, b) : 0);

// ---------------------------------------------------------------- comandos (cliente -> servidor)
// [seq, frente, lado, yaw, pitch, bits, dragX, dragY, xr?]   bits: ver FLAGS
const FLAGS = { jumpPressed: 1, jumpHeld: 2, autoBhop: 4, use: 8, left: 16, right: 32, grab: 256, roar: 2048, dash: 4096, talk: 8192 };
const PART_SHIFT = 6, CLICK_SHIFT = 9;          // 2 bits cada: parte escolhida e cliques desde o último comando

/**
 * O cliente arredonda ANTES de simular (packInput + unpackInput), para prever com exatamente os
 * mesmos números que o servidor vai usar.
 */
export function packInput(seq, i) {
  let bits = 0;
  if (i.jumpPressed) bits |= FLAGS.jumpPressed;
  if (i.jumpHeld) bits |= FLAGS.jumpHeld;
  if (i.autoBhop) bits |= FLAGS.autoBhop;
  if (i.use) bits |= FLAGS.use;
  if (i.hands[0].held) bits |= FLAGS.left;
  if (i.hands[1].held) bits |= FLAGS.right;
  if (i.grab) bits |= FLAGS.grab;
  if (i.roar) bits |= FLAGS.roar;
  if (i.dash) bits |= FLAGS.dash;
  if (i.talk) bits |= FLAGS.talk;
  bits |= ((i.part ?? 0) & 3) << PART_SHIFT;            // monstro: parte escolhida por tecla
  bits |= Math.min(3, i.clicks ?? 0) << CLICK_SHIFT;     // presa se debatendo
  const m = [seq, r4(i.forward), r4(i.strafe), r4(i.yaw), r4(i.pitch), bits, r4(i.hands[0].dragX || 0), r4(i.hands[0].dragY || 0)];
  // WebXR: cada mão manda o próprio deslocamento e raio, em vez do arrasto único do mouse.
  if (i.hands.some((h) => h.delta || h.ray)) {
    m.push(i.hands.map((h) => [...vec(h.delta), ...vec(h.ray?.origin), ...vec(h.ray?.dir)].map(r4)));
  }
  return m;
}
const vec = (v) => (v ? [v.x, v.y, v.z] : [0, 0, 0]);

/** Converte e limita um comando. Devolve null se o formato não for o esperado. */
export function unpackInput(m) {
  if (!Array.isArray(m) || m.length < 8 || !Number.isSafeInteger(m[0]) || !Number.isInteger(m[5])) return null;
  const bits = m[5] | 0, dragX = num(m[6], -600, 600), dragY = num(m[7], -600, 600);
  const hands = [
    { held: !!(bits & FLAGS.left), dragX, dragY },
    { held: !!(bits & FLAGS.right), dragX, dragY },
  ];
  if (Array.isArray(m[8]) && m[8].length === 2) {
    for (let k = 0; k < 2; k++) {
      const a = m[8][k];
      if (!Array.isArray(a) || a.length !== 9) return null;
      const v = a.map((x) => num(x, -1000, 1000));
      const l = Math.hypot(v[6], v[7], v[8]);
      hands[k].dragX = hands[k].dragY = 0;
      hands[k].delta = { x: clamp(v[0], -0.5, 0.5), y: clamp(v[1], -0.5, 0.5), z: clamp(v[2], -0.5, 0.5) };
      if (l > 0.5) hands[k].ray = { origin: { x: v[3], y: v[4], z: v[5] }, dir: { x: v[6] / l, y: v[7] / l, z: v[8] / l } };
    }
  }
  return {
    seq: m[0], forward: num(m[1], -1, 1), strafe: num(m[2], -1, 1),
    yaw: num(m[3], -10, 10), pitch: num(m[4], -1.56, 1.56),
    jumpPressed: !!(bits & FLAGS.jumpPressed), jumpHeld: !!(bits & FLAGS.jumpHeld),
    autoBhop: !!(bits & FLAGS.autoBhop), use: !!(bits & FLAGS.use), grab: !!(bits & FLAGS.grab),
    roar: !!(bits & FLAGS.roar), dash: !!(bits & FLAGS.dash), talk: !!(bits & FLAGS.talk),
    part: (bits >> PART_SHIFT) & 3, clicks: (bits >> CLICK_SHIFT) & 3, hands,
  };
}

/** O raio de VR não pode nascer longe do corpo: o servidor confere contra a posição real. */
export function rayNearBody(input, s) {
  for (const h of input.hands) {
    const o = h.ray?.origin;
    if (o && Math.hypot(o.x - s.pos.x, o.y - s.pos.y - 1, o.z - s.pos.z) > MOVEMENT.armReach) delete h.ray;
  }
  return input;
}

// Corta por caractere, não por unidade UTF-16: um emoji no limite não vira meio emoji.
export const cleanName = (s) => [...String(s ?? '').replace(/[\p{C}<>]/gu, '').trim()].slice(0, 14).join('').trim() || 'Jogador';
export const cleanKey = (s) => (/^[\w-]{8,40}$/.test(s ?? '') ? s : '');
export const cleanRoom = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);

/** Bilhete de apresentação da voz (WebRTC), que o servidor repassa sem entender. Refeito campo a campo; null se não servir. */
export function cleanSignal(d) {
  const text = (x, max) => typeof x === 'string' && x.length <= max;
  if (!d || typeof d !== 'object') return null;
  if ((d.k === 'offer' || d.k === 'answer') && text(d.sdp, 12000)) return { k: d.k, sdp: d.sdp };
  if (d.k !== 'ice' || !text(d.candidate, 1000)) return null;
  return { k: 'ice', candidate: d.candidate, mid: text(d.mid, 32) ? d.mid : null, line: Number.isInteger(d.line) ? d.line : null };
}

// ---------------------------------------------------------------- estado de movimento completo
// Enviado só ao dono do corpo, para ele refazer a previsão a partir do que o servidor calculou.

// A lista de campos sai do próprio estado: um campo novo na física entra na rede sem mexer aqui.

const LOCAL_ONLY = ['half', 'height', 'stepOffset'];       // constantes do corpo e suavização da câmera
const fields = (o, type) => Object.keys(o).filter((k) => typeof o[k] === type && !LOCAL_ONLY.includes(k));
const MODEL = createMoveState({ x: 0, y: 0, z: 0 });
const SCALARS = fields(MODEL, 'number'), BOOLS = fields(MODEL, 'boolean');
const HAND_SCALARS = fields(MODEL.hands[0], 'number'), HAND_BOOLS = fields(MODEL.hands[0], 'boolean');

export function packMove(s) {
  let bits = 0;
  BOOLS.forEach((k, i) => { if (s[k]) bits |= 1 << i; });
  return [
    [...[s.pos.x, s.pos.y, s.pos.z].map(r9), ...[s.vel.x, s.vel.y, s.vel.z].map(r5)],
    SCALARS.map((k) => r5(s[k])), bits, s.groundBox?.id ?? -1,
    ...s.hands.map((h) => [
      HAND_BOOLS.reduce((n, k, i) => n | (h[k] ? 1 << i : 0), 0), h.box?.id ?? -1,
      ...[h.anchor.x, h.anchor.y, h.anchor.z, h.normal.x, h.normal.y, h.normal.z].map(r5),
      ...HAND_SCALARS.map((k) => r5(h[k])),
    ]),
  ];
}
const r5 = (x) => Math.round(x * 1e5) / 1e5;
// Posição com mais casas: a colisão tolera 1e-5 m, e arredondar nessa casa enfiaria o corpo na parede.
const r9 = (x) => Math.round(x * 1e9) / 1e9;

export function applyMove(s, m, world) {
  const [p, sc, bits, ground, ...hands] = m;
  s.pos.x = p[0]; s.pos.y = p[1]; s.pos.z = p[2]; s.vel.x = p[3]; s.vel.y = p[4]; s.vel.z = p[5];
  SCALARS.forEach((k, i) => { s[k] = sc[i]; });
  BOOLS.forEach((k, i) => { s[k] = !!(bits & (1 << i)); });
  s.groundBox = world.byId[ground] ?? null;
  hands.forEach((a, i) => {
    const h = s.hands[i];
    HAND_BOOLS.forEach((k, j) => { h[k] = !!(a[0] & (1 << j)); });
    h.box = world.byId[a[1]] ?? null;
    h.anchor = { x: a[2], y: a[3], z: a[4] }; h.normal = { x: a[5], y: a[6], z: a[7] };
    HAND_SCALARS.forEach((k, j) => { h[k] = a[8 + j]; });
    if (h.gripping && !h.box) h.gripping = false;
  });
}

// ---------------------------------------------------------------- retratos (servidor -> cliente)

const r3 = (x) => Math.round(x * 1e3) / 1e3;

/** O que todos veem de cada jogador, ~30 vezes por segundo. */
export function packPlayer(p) {
  const s = p.move;
  return [
    p.id, (p.alive ? 1 : 0) | (s.onGround ? 2 : 0) | (s.swimming ? 4 : 0) | (s.climbing ? 8 : 0) | (s.lost << 4) | (p.isMonster ? 128 : 0) | (p.ice ? 256 : 0),
    r3(s.pos.x), r3(s.pos.y), r3(s.pos.z), r3(s.vel.x), r3(s.vel.y), r3(s.vel.z), r3(s.yaw), r3(s.pitch),
    ...s.hands.map((h) => (h.gripping ? [r3(h.anchor.x), r3(h.anchor.y), r3(h.anchor.z)] : r3(h.extend))),
  ];
}

export function packSnapshot(match) {
  const m = match.map, h = match.hold;
  return {
    hd: h ? [h.prey.id, h.hand, h.part, r3(h.pull), r3(h.effort), h.firm ? 1 : 0] : null,
    ph: match.phase, tm: r3(match.time), sn: r3(match.sonar.next), sa: r3(match.sonar.active),
    pl: match.players.map(packPlayer),
    pf: m ? m.platforms.map((p) => r5(p.sink)) : [],
    dt: m ? m.doors.map((d) => r5(d.t)) : [],
    mk: match.mako ? [r3(match.mako.pos.x), r3(match.mako.pos.y), r3(match.mako.pos.z), r3(match.mako.yaw), match.mako.target?.id ?? 0] : null,
  };
}

/** O que muda pouco: reenviado inteiro só quando muda. */
export function packInfo(match) {
  const m = match.map;
  return {
    round: match.round, map: m?.id ?? null, monster: match.isTag ? 0 : match.monster?.id ?? 0,
    mode: match.mode, rounds: match.rounds, first: match.monster?.id ?? 0,
    votes: [...match.votes], winner: match.voteWinner, result: match.result,
    pick: { map: match.choice.map, hunter: match.chosenHunter?.id ?? 0 },
    roster: match.players.map((p) => ({
      id: p.id, name: p.name, bot: p.isBot, seat: p.seat, score: p.score, gold: p.gold, diamonds: p.diamonds,
      catches: p.catches, carrying: p.carrying.map((i) => i.kind), card: p.hasCard,
    })),
    items: m ? m.items.map((i) => (i.state === 'world' ? [r3(i.pos.x), r3(i.pos.y), r3(i.pos.z)] : 0)) : [],
    doors: m ? m.doors.map((d) => (d.open ? 1 : 0) | (d.locked ? 2 : 0)) : [],
    broken: m ? m.windows.map((w) => (w.broken ? 1 : 0)) : [],
    hatch: !!m?.hatch?.open,
  };
}
