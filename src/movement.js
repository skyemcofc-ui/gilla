// Física de movimento: braços, escalada, bhop e nado.
// Sem Three.js nem DOM: a mesma função move humano, bots e monstro, e roda nos testes em Node.
//
// Intenção (input) que stepMovement espera:
//   { forward, strafe: -1..1, yaw, pitch, jumpPressed, jumpHeld, autoBhop,
//     hands: [{ held, dragX, dragY, delta?, ray? }, {…}] }     0 = esquerda, 1 = direita
// Teclado/mouse preenche dragX/dragY (pixels). Um controle WebXR preencheria `delta` (metros que a
// mão andou no mundo) e `ray` ({origin, dir}), e o resto da física não muda.
import { MOVEMENT } from '../config/movement.js';
import {
  v3, copy, add, addScaled, scale, dot, len, lenH, dist, norm, clamp, forwardH, rightH, lookDir,
} from './vec.js';

const createHand = () => ({
  gripping: false, anchor: v3(), normal: v3(0, 1, 0), box: null,
  cooldown: 0, held: false,
  extend: 0,                               // quanto o braço está esticado agora (m)
  impulse: 0, sincePush: 9, swing: 0,
});

/** Bits de `lost`. Sem os dois braços o corpo não se move; sem a cabeça, está fora da rodada. */
export const LOST = { armL: 1, armR: 2, arms: 3, head: 4 };

export function createMoveState(pos, yaw = 0) {
  return {
    pos: copy(pos), vel: v3(), yaw, pitch: 0,
    half: MOVEMENT.halfWidth, height: MOVEMENT.height,
    onGround: false, groundTime: 0, airTime: 0, groundBox: null,
    airGain: 0, jumpBuffer: 0, launched: false,
    jumpCharge: 0,               // s segurando o espaço
    jumpFull: false,             // o pulo pedido é o carregado
    jumpTap: false,              // este aperto do espaço ainda não virou pulo
    climbing: false, swapTimer: 0, nextSwap: 0,
    mantle: 0, mantleX: 0, mantleZ: 0,   // passando por cima de uma borda
    waterDepth: 0, swimming: false,
    speedMult: 1, frozen: false,
    beast: false,                // é o monstro: tem rugido e investida
    roarWait: 0, dashWait: 0,    // s até poder usar cada um de novo
    dash: 0, dashX: 0, dashZ: 0, // investida: s que faltam e para onde
    scare: 0,                    // s de susto depois do rugido: mais lento
    lost: 0,                     // partes arrancadas (ver LOST): a mão perdida não obedece mais
    stepOffset: 0,               // quanto subiu em degraus; a câmera usa para suavizar
    hands: [createHand(), createHand()],
    events: [],                  // {type:'jump'|'land'|'grip'|'release'|'break'|'mantle', …}
  };
}

// ---------------------------------------------------------------- chão e ar

export function applyFriction(vel, dt, cfg = MOVEMENT) {
  const speed = lenH(vel);
  if (speed < 0.01) { vel.x = 0; vel.z = 0; return; }
  const drop = Math.max(speed, cfg.stopSpeed) * cfg.friction * dt;
  const k = Math.max(speed - drop, 0) / speed;
  vel.x *= k; vel.z *= k;
}

export function groundAccelerate(vel, wishDir, wishSpeed, dt, cfg = MOVEMENT) {
  const addSpeed = wishSpeed - (vel.x * wishDir.x + vel.z * wishDir.z);
  if (addSpeed <= 0) return;
  const a = Math.min(cfg.groundAccel * wishSpeed * dt, addSpeed);
  vel.x += wishDir.x * a; vel.z += wishDir.z * a;
}

/**
 * Aceleração no ar estilo Source: só limita a *projeção* da velocidade na direção desejada, então
 * strafe perpendicular à velocidade aumenta o módulo. `gainUsed` é quanto este pulo já ganhou;
 * devolve o novo total, nunca acima de cfg.maxGainPerJump.
 */
export function airAccelerate(vel, wishDir, wishSpeed, dt, gainUsed = 0, cfg = MOVEMENT) {
  const capped = Math.min(wishSpeed, cfg.airSpeedCap);
  const addSpeed = capped - (vel.x * wishDir.x + vel.z * wishDir.z);
  if (addSpeed <= 0) return gainUsed;
  const before = lenH(vel);
  const a = Math.min(cfg.airAccel * wishSpeed * dt, addSpeed);
  vel.x += wishDir.x * a; vel.z += wishDir.z * a;

  const after = lenH(vel);
  const gain = after - before;
  if (gain <= 0) return gainUsed;
  const room = Math.max(0, Math.min(cfg.maxGainPerJump - gainUsed, cfg.maxBhopSpeed - before));
  if (gain > room) {                       // mantém a curva, corta só o excesso de módulo
    const k = (before + room) / after;
    vel.x *= k; vel.z *= k;
    return gainUsed + room;
  }
  return gainUsed + gain;
}

/**
 * Quanto a câmera deve ficar "atrás" da velocidade (rad) para o strafe render o máximo: a direção
 * desejada fica um pouco à frente da perpendicular. Usado pelos bots e pelos testes.
 */
export function bestStrafeOffset(speed, wishSpeed, dt, cfg = MOVEMENT) {
  const a = cfg.airAccel * wishSpeed * dt;
  return Math.asin(clamp((cfg.airSpeedCap - a) / Math.max(speed, 0.01), 0, 1));
}

// ---------------------------------------------------------------- braços

export function eyePosition(s, cfg = MOVEMENT) {
  return v3(s.pos.x, s.pos.y + cfg.eyeHeight, s.pos.z);
}

export function shoulderPosition(s, hand, cfg = MOVEMENT) {
  const r = rightH(s.yaw), side = hand === 0 ? -1 : 1;
  const e = eyePosition(s, cfg);
  return v3(e.x + r.x * cfg.shoulderWidth * side, e.y - cfg.shoulderDrop, e.z + r.z * cfg.shoulderWidth * side);
}

/** Alcance: distância ombro->ponto, se está ao alcance e onde a mão para quando não está. */
export function computeArmReach(shoulder, target, cfg = MOVEMENT) {
  const d = dist(shoulder, target);
  if (d <= cfg.armReach) return { distance: d, inReach: true, point: copy(target) };
  const k = cfg.armReach / d;
  return {
    distance: d, inReach: false,
    point: v3(
      shoulder.x + (target.x - shoulder.x) * k,
      shoulder.y + (target.y - shoulder.y) * k,
      shoulder.z + (target.z - shoulder.z) * k,
    ),
  };
}

const canGrab = (b) => b.grab;
const PROBES = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0]];   // [direita, cima, frente] em volta da mão

/**
 * Por onde o braço estica e o que ele toca no caminho: { from, dir, hit, distance }.
 * Primeiro o que está na mira; sem nada ao alcance, o braço cai um pouco (armDroop), o que encontra o
 * chão à frente quando se olha para o horizonte. No fim do braço, vale também o que encostar na mão.
 */
export function armPath(world, s, hand, input = null, cfg = MOVEMENT, extend = cfg.armReach) {
  const from = shoulderPosition(s, hand, cfg), ray = input?.ray;
  const aim = world.raycast(ray?.origin ?? eyePosition(s, cfg), ray?.dir ?? lookDir(s.yaw, s.pitch), cfg.armReach + 0.4, canGrab);
  if (aim) {
    const r = computeArmReach(from, aim.point, cfg);
    // Mirar embaixo de uma laje com a borda por perto: quem olha dali quer subir nela.
    const edge = !ray && s.pitch > cfg.ledgeLook && aim.normal.y < -0.5 && findLedge(world, s, from, cfg);
    if (edge) return edge;
    if (r.inReach) return { from, dir: norm(v3(aim.point.x - from.x, aim.point.y - from.y, aim.point.z - from.z)), hit: aim, distance: r.distance };
  }
  if (ray) return { from, dir: ray.dir, hit: null, distance: Infinity };   // em VR a mão real decide, sem ajuda
  const ledge = s.pitch > cfg.ledgeLook && findLedge(world, s, from, cfg);
  if (ledge) return ledge;
  let dir = lookDir(s.yaw, Math.max(-1.5, s.pitch - cfg.armDroop));
  let hit = world.raycast(from, dir, cfg.armReach, canGrab);
  if (!hit && s.pitch > 0 && s.pitch < cfg.floorLook) {      // olhando um pouco para cima, ainda acha o chão
    const low = lookDir(s.yaw, -cfg.armDroop);
    hit = world.raycast(from, low, cfg.armReach, canGrab);
    if (hit) dir = low;
  }
  if (hit) return { from, dir, hit, distance: hit.dist };
  const palm = addScaled(from, dir, extend), r = rightH(s.yaw);
  let near = cfg.handRadius;
  for (const [x, y] of PROBES) {
    const h = world.raycast(palm, v3(r.x * x, y, r.z * x), near, canGrab);
    if (h) { hit = h; near = h.dist; }
  }
  return { from, dir, hit, distance: hit ? extend : Infinity };
}

/** Olhando para cima perto de uma laje fina, a mão acha a borda mesmo sem mira exata. */
function findLedge(world, s, from, cfg) {
  const eye = eyePosition(s, cfg), far = cfg.armReach + 0.4;
  let near = !!world.mesh;                 // uma consulta barata evita a varredura quando não há borda por perto
  if (!near) world.overlap(eye.x - far, eye.y, eye.z - far, eye.x + far, eye.y + far, eye.z + far, (b) => { near ||= b.grab && b.max.y - from.y <= cfg.armReach; });
  if (!near) return null;
  for (let k = 1; k <= 34; k++) {
    const pitch = s.pitch + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.07;      // alterna: acima, abaixo, mais acima…
    if (pitch < 0.1 || pitch > 1.4) continue;
    const hit = world.raycast(eye, lookDir(s.yaw, pitch), far, canGrab);
    if (!hit || Math.abs(hit.normal.y) > 0.5 || hit.box.breakable) continue;
    if ((world.topOf?.(hit, from.y + cfg.armReach) ?? hit.box.max.y) - from.y > cfg.armReach) continue;
    const r = computeArmReach(from, hit.point, cfg);
    if (r.inReach) return { from, dir: norm(v3(hit.point.x - from.x, hit.point.y - from.y, hit.point.z - from.z)), hit, distance: r.distance, ledge: true };
  }
  return null;
}

/** Superfície que a mão alcançaria com o braço todo esticado (o HUD usa para avisar). */
export function findGrab(world, s, hand, input = null, cfg = MOVEMENT) {
  return armPath(world, s, hand, input, cfg).hit;
}

/**
 * Arrasto do mouse (px) -> deslocamento do CORPO em metros, oposto ao da mão.
 * No chão só conta o puxão, e ele leva sempre para onde se olha. Na parede puxar para baixo sobe (com
 * um pouco de frente quando ela está de lado) e puxar para um lado empurra para o outro.
 */
export function dragToBodyDelta(dragX, dragY, normal, yaw, cfg = MOVEMENT) {
  const f = forwardH(yaw), r = rightH(yaw), m = cfg.mouseToMeters;
  if (normal.y > 0.5) {
    const pull = Math.max(0, dragY) * m;
    return v3(f.x * pull, cfg.floorLift * pull, f.z * pull);
  }
  let pull = f;                            // teto: pendurado, puxar leva para a frente
  if (Math.abs(normal.y) <= 0.5) {
    const facing = Math.abs(dot(f, normal));
    pull = norm(v3(f.x * (1 - facing), Math.max(facing, 0.55), f.z * (1 - facing)));
  }
  return v3((pull.x * dragY - r.x * dragX) * m, pull.y * dragY * m, (pull.z * dragY - r.z * dragX) * m);
}

/** Soma um empurrão ao corpo respeitando o orçamento da agarrada e o teto de velocidade. */
export function applyArmImpulse(vel, hand, bodyDelta, share = 1, cfg = MOVEMENT) {
  let dv = scale(bodyDelta, cfg.pushStrength * share);
  const want = len(dv);
  if (want < 1e-6) return 0;
  const room = Math.max(0, cfg.maxImpulsePerGrip - hand.impulse);
  if (want > room) dv = scale(dv, room / want);
  const before = len(vel);
  add3(vel, dv);
  const after = len(vel), cap = Math.max(cfg.maxArmSpeed, before);
  if (after > cap) { const k = cap / after; vel.x *= k; vel.y *= k; vel.z *= k; }
  const used = Math.min(want, room);
  hand.impulse += used;
  hand.sincePush = 0;
  return used;
}
const add3 = (o, d) => { o.x += d.x; o.y += d.y; o.z += d.z; };

export function releaseHand(s, i, cfg = MOVEMENT) {
  const h = s.hands[i];
  if (!h.gripping) return;
  h.gripping = false; h.box = null;
  h.cooldown = cfg.handCooldown;
  h.extend = 0;                            // para agarrar de novo o braço precisa esticar outra vez
  if (!s.onGround) s.launched = true;      // passa a valer o amortecimento do impulso
  s.events.push({ type: 'release', hand: i });
}

// ---------------------------------------------------------------- a mão puxa o corpo

/** É chão para este corpo? Em rampa vale a altura do plano embaixo dos pés, não a do ponto tocado. */
const onFloor = (s, n, p) => n.y > 0.5 && p.y + (n.x * (p.x - s.pos.x) + n.z * (p.z - s.pos.z)) / n.y < s.pos.y + 0.45;

/** Quanto a mão presa no chão ainda está à frente do corpo (m); -Infinity se não está no chão. */
function aheadOf(s, h) {
  if (!h.gripping || !onFloor(s, h.normal, h.anchor)) return -Infinity;
  const f = forwardH(s.yaw);
  return (h.anchor.x - s.pos.x) * f.x + (h.anchor.z - s.pos.z) * f.z;
}

/**
 * Puxão automático de quem segura o botão. Devolve 'stroke' (passada no chão), 'hang' (pendurado: o
 * braço sustenta o peso) ou null. Em VR não age: lá quem puxa é o braço de verdade.
 */
function stepArmPull(s, input, world, dt, cfg) {
  const f = forwardH(s.yaw);
  const grips = [0, 1].filter((i) => s.hands[i].gripping && !input.hands[i].ray);
  if (!grips.length) return null;

  // Pendurado: vale a mão mais alta na parede, ou a que está mais à frente no teto.
  const up = grips.filter((i) => !onFloor(s, s.hands[i].normal, s.hands[i].anchor));
  if (up.length) {
    const score = ({ anchor: a, normal: n }) => (n.y < -0.5 ? a.x * f.x + a.z * f.z : a.y);
    const i = up.reduce((a, b) => (score(s.hands[b]) > score(s.hands[a]) ? b : a));
    const h = s.hands[i], n = h.normal, sh = shoulderPosition(s, i, cfg);
    if (h.sincePush < 0.12) return null;                   // o arrasto do mouse manda
    const top = cfg.armPullSpeed, k = 1 - Math.exp(-cfg.climbAccel * dt), to = v3(h.anchor.x - sh.x, 0, h.anchor.z - sh.z);
    let vx, vy, vz;
    if (n.y > 0.5) {                                       // beirada: sobe até os pés passarem e entra
      const above = s.pos.y > h.anchor.y - 0.02, d = lenH(to);
      if (above && d < 0.4) { releaseHand(s, i, cfg); return null; }
      const v = (above ? 4 : 1.2) / Math.max(d, 0.1);
      vx = to.x * v; vz = to.z * v; vy = above ? 0.4 : top;
    } else if (n.y < -0.5) {                               // teto: vai até ficar embaixo da mão
      const v = Math.min(5, top / Math.max(lenH(to), 0.01));
      vx = to.x * v; vz = to.z * v; vy = clamp((h.anchor.y - cfg.hangBelow - sh.y) * 6, -1.5, top);
    } else {                                               // parede: sobe rente a ela
      const gap = (s.pos.x - h.anchor.x) * n.x + (s.pos.z - h.anchor.z) * n.z;
      const hug = clamp((s.half + 0.03 - gap) * 10, -top, top), along = clamp((to.x * -n.z + to.z * n.x) * 5, -3, 3);
      vx = n.x * hug - n.z * along; vz = n.z * hug + n.x * along;
      vy = clamp((h.anchor.y + cfg.hangAbove - sh.y) * 6, -1.5, top);
      if (sh.y > h.anchor.y + 0.08 && f.x * -n.x + f.z * -n.z > 0.3 && tryMantle(s, scale(n, -1), h.anchor.y, world, cfg)) return null;
    }
    s.vel.x += (vx - s.vel.x) * k; s.vel.y += (vy - s.vel.y) * k; s.vel.z += (vz - s.vel.z) * k;
    return 'hang';
  }

  // Passada: empurra o chão para trás, sempre para onde se olha.
  let stroke = false;
  for (const i of grips) {
    const h = s.hands[i];
    if (aheadOf(s, h) < -cfg.strokeBehind) { releaseHand(s, i, cfg); continue; }
    if (h.impulse === 0 && s.onGround && s.vel.y <= 0) { s.vel.y = cfg.strokeLift; h.impulse = 1e-3; }   // só no começo da passada
    stroke = true;
    // Subindo em uma beirada: chega em cima devagar, sem ser arremessado.
    if (h.sincePush > 0.12 && h.anchor.y > s.pos.y - 0.5) s.vel.y = Math.min(s.vel.y, Math.max(cfg.strokeLift, (h.anchor.y + 0.08 - s.pos.y) * 10));
  }
  if (!stroke) return null;
  const now = s.vel.x * f.x + s.vel.z * f.z;
  const next = now + clamp(cfg.armWalkSpeed * paceOf(s, cfg) - now, 0, cfg.armPullAccel * dt), keep = Math.exp(-cfg.strokeGrip * dt);
  s.vel.x = f.x * next + (s.vel.x - f.x * now) * keep;
  s.vel.z = f.z * next + (s.vel.z - f.z * now) * keep;
  return 'stroke';
}

/** Ombro acima da borda e caminho livre à frente: solta as mãos e passa por cima. */
function tryMantle(s, into, edgeY, world, cfg) {
  const sh = addScaled(eyePosition(s, cfg), v3(0, 1, 0), -cfg.shoulderDrop);
  if (sh.y <= edgeY || world.raycast(sh, into, 0.9, canGrab)) return false;
  releaseHand(s, 0, cfg); releaseHand(s, 1, cfg);
  s.vel.y = cfg.mantleUp;
  // Os pés ainda estão abaixo da borda: a direção fica guardada e vale até o corpo passar.
  s.mantle = cfg.mantleTime; s.mantleX = into.x; s.mantleZ = into.z;
  s.climbing = false; s.launched = false;
  s.events.push({ type: 'mantle' });
  return true;
}

function stepHands(s, input, world, dt, cfg) {
  const smooth = 1 - Math.exp(-dt / cfg.handSwingSmoothing);
  for (let i = 0; i < 2; i++) {
    const h = s.hands[i], inp = input.hands[i];
    h.cooldown = Math.max(0, h.cooldown - dt);
    h.sincePush += dt;
    const moved = inp.delta ? len(inp.delta) : Math.hypot(inp.dragX, inp.dragY) * cfg.mouseToMeters;
    h.swing += (moved / dt - h.swing) * smooth;
    h.held = inp.held && !s.frozen && !(s.lost & (1 << i));

    if (h.held && inp.ray) h.extend = cfg.armReach;      // VR: o braço de verdade já está lá
    else if (!h.held) h.extend = Math.max(0, h.extend - cfg.armRetractSpeed * dt);
    else if (!h.gripping && h.cooldown === 0) h.extend = Math.min(cfg.armReach, h.extend + cfg.armExtendSpeed * dt);

    if (!h.held) { releaseHand(s, i, cfg); continue; }

    const aim = lookDir(s.yaw, s.pitch);
    const handSpeed = h.swing + Math.max(0, dot(s.vel, aim));

    if (h.gripping) {
      const gone = !h.box.moving && (h.anchor.y < h.box.min.y - 0.02 || h.anchor.y > h.box.max.y + 0.02);   // a porta subiu
      if (gone || !h.box.solid || !world.boxes.has(h.box)) { releaseHand(s, i, cfg); continue; }
      if (!inp.ray && onFloor(s, h.normal, h.anchor)) {      // chegou na parede ou na beirada: a mão sai do chão e vai para ela
        const wall = armPath(world, s, i, inp, cfg);
        if (wall.hit && Math.abs(wall.hit.normal.y) < 0.5 && !wall.hit.box.breakable && (wall.ledge || wall.distance < cfg.regripWall)) {
          Object.assign(h, { anchor: wall.hit.point, normal: wall.hit.normal, box: wall.hit.box, impulse: 0, sincePush: 9 });
          s.events.push({ type: 'grip', hand: i, point: copy(h.anchor), box: h.box });
          continue;
        }
      }
      if (h.box.breakable && handSpeed >= cfg.breakHandSpeed) {
        s.events.push({ type: 'break', box: h.box, point: copy(h.anchor), speed: handSpeed });
        releaseHand(s, i, cfg);
      }
      continue;
    }

    // Esticada: o que ela tocar primeiro, ela agarra. Vidro tocado em alta velocidade quebra.
    if (h.cooldown > 0) continue;
    const path = armPath(world, s, i, inp, cfg, h.extend);
    if (!path.hit || path.distance > h.extend) continue;
    const { hit } = path;
    // Passadas alternadas: com as duas seguradas, esta espera a outra chegar embaixo do corpo.
    if (!inp.ray && onFloor(s, hit.normal, hit.point) && aheadOf(s, s.hands[1 - i]) > 0.1) continue;
    if (hit.box.breakable && handSpeed >= cfg.breakHandSpeed) {
      s.events.push({ type: 'break', box: hit.box, point: hit.point, speed: handSpeed });
      h.cooldown = cfg.handCooldown; h.extend = 0;
      continue;
    }
    Object.assign(h, { gripping: true, anchor: hit.point, normal: hit.normal, box: hit.box, impulse: 0, sincePush: 9 });
    s.events.push({ type: 'grip', hand: i, point: copy(hit.point), box: hit.box });
  }

  // Empurrões. O mouse é um só: com as duas mãos presas, cada uma faz metade.
  const grips = s.hands.filter((h) => h.gripping).length;
  for (let i = 0; i < 2 && grips; i++) {
    const h = s.hands[i], inp = input.hands[i];
    if (!h.gripping) continue;
    if (inp.delta) applyArmImpulse(s.vel, h, scale(inp.delta, -1), 1 / grips, cfg);
    else if (inp.dragX || inp.dragY) {
      applyArmImpulse(s.vel, h, dragToBodyDelta(inp.dragX, inp.dragY, h.normal, s.yaw, cfg), 1 / grips, cfg);
    }
    if (h.box.moving) h.anchor.y = clamp(h.anchor.y, h.box.min.y, h.box.max.y);
  }
}

/** Braço esticado: segura o corpo ou, se ele sai rápido, solta a mão. */
function constrainArms(s, cfg) {
  for (let i = 0; i < 2; i++) {
    const h = s.hands[i];
    if (!h.gripping) continue;
    const sh = shoulderPosition(s, i, cfg);
    const d = dist(sh, h.anchor);
    if (d <= cfg.armReach) continue;
    const out = scale(v3(sh.x - h.anchor.x, sh.y - h.anchor.y, sh.z - h.anchor.z), 1 / d);
    const vr = dot(s.vel, out);
    if (vr > cfg.tautReleaseSpeed || d > cfg.armReach * 1.25) { releaseHand(s, i, cfg); continue; }
    const pull = Math.max(0, vr) + (d - cfg.armReach) * 8;
    s.vel.x -= out.x * pull; s.vel.y -= out.y * pull; s.vel.z -= out.z * pull;
  }
}

function stepClimb(s, input, world, dt, cfg) {
  const [a, b] = s.hands;
  // Uma mão na borda e outra embaixo da laje: vale a borda, senão o corpo iria para baixo dela.
  const sides = s.hands.filter((h) => Math.abs(h.normal.y) < 0.5), hold = sides[0] ?? a;
  const n = sides.length === 1 ? sides[0].normal : norm(add(a.normal, b.normal));
  const r = rightH(s.yaw);
  const pushing = Math.min(a.sincePush, b.sincePush) < 0.12;
  const k = 1 - Math.exp(-cfg.climbAccel * dt);
  const ceiling = n.y < -0.5;
  const f = forwardH(s.yaw);
  if (!pushing && ceiling) {               // no teto, W/A/S/D andam pendurado
    const v = cfg.climbSpeed * 0.8;
    const rise = Math.max(a.anchor.y, b.anchor.y) - cfg.hangBelow - (s.pos.y + cfg.eyeHeight - cfg.shoulderDrop);
    s.vel.y += (clamp(rise * 6, -1.5, cfg.armPullSpeed) - s.vel.y) * k;
    s.vel.x += ((f.x * input.forward + r.x * input.strafe) * v - s.vel.x) * k;
    s.vel.z += ((f.z * input.forward + r.z * input.strafe) * v - s.vel.z) * k;
  } else if (!pushing) {                   // o arrasto manda; sem arrasto, W/S/A/D escalam
    // Fica rente à face agarrada, sem entrar embaixo quando ela é só a borda de uma laje.
    const gap = (s.pos.x - hold.anchor.x) * hold.normal.x + (s.pos.z - hold.anchor.z) * hold.normal.z;
    const hug = clamp((s.half + 0.03 - gap) * 8, -1.5, 1.5);
    s.vel.y += (input.forward * cfg.climbSpeed - s.vel.y) * k;
    s.vel.x += (r.x * input.strafe * cfg.climbSpeed * 0.6 + n.x * hug - s.vel.x) * k;
    s.vel.z += (r.z * input.strafe * cfg.climbSpeed * 0.6 + n.z * hug - s.vel.z) * k;
  }
  const into = scale(n, -1);
  if (!ceiling && input.forward > 0 && tryMantle(s, into, Math.max(a.anchor.y, b.anchor.y), world, cfg)) return;

  // Mão sobre mão: a que ficou para trás procura apoio novo adiante.
  s.swapTimer -= dt;
  const dir = ceiling ? scale(f, input.forward) : v3(0, Math.sign(input.forward), 0);
  add3(dir, scale(r, input.strafe * 0.7));
  if (s.swapTimer <= 0 && len(dir) > 0) {
    const h = s.hands[s.nextSwap], from = shoulderPosition(s, s.nextSwap, cfg);
    if (dot(v3(h.anchor.x - from.x, h.anchor.y - from.y, h.anchor.z - from.z), dir) < 0.35) {
      const hit = world.raycast(addScaled(from, dir, 0.85), into, ceiling ? cfg.armReach : 1.4, canGrab);
      if (hit && computeArmReach(from, hit.point, cfg).inReach) {
        h.anchor = hit.point; h.normal = hit.normal; h.box = hit.box;
        s.events.push({ type: 'grip', hand: s.nextSwap, point: copy(hit.point), box: hit.box });
      }
    }
    s.nextSwap = 1 - s.nextSwap;
    s.swapTimer = cfg.handOverHandTime;
  }
}

// ---------------------------------------------------------------- passo completo

const IDLE = {
  forward: 0, strafe: 0, jumpPressed: false, jumpHeld: false, autoBhop: false,
  hands: [{ held: false, dragX: 0, dragY: 0 }, { held: false, dragX: 0, dragY: 0 }],
};

/**
 * Espaço. Segurar enche a carga em qualquer situação: parado, correndo com os braços, no ar ou pendurado.
 * Soltar cheio pede o pulo carregado; soltar antes, no chão, o normal.
 * Quem aperta no ar ou logo ao pousar está no ritmo do bhop: pula na hora, e a carga segue enchendo.
 */
function stepJumpKey(s, input, grounded, dt, cfg) {
  const off = s.frozen || s.swimming || input.autoBhop;
  s.jumpBuffer = Math.max(0, s.jumpBuffer - dt);
  if (s.jumpBuffer === 0) s.jumpFull = false;
  if (input.jumpPressed) {
    const still = s.onGround && s.groundTime >= cfg.bhopGrace;
    s.jumpBuffer = still && input.jumpHeld && !off ? 0 : cfg.jumpBuffer;
    s.jumpTap = true; s.jumpFull = false; s.jumpCharge = 0;
  }
  if (off) { s.jumpCharge = 0; s.jumpTap = false; return; }
  if (input.jumpHeld) s.jumpCharge = Math.min(cfg.jumpChargeTime, s.jumpCharge + dt);
  else if (s.jumpCharge > 0) {
    s.jumpFull = s.jumpCharge >= cfg.jumpChargeTime;
    if (s.jumpFull) s.jumpBuffer = cfg.jumpChargedWait;
    else if (s.jumpTap && grounded) s.jumpBuffer = cfg.jumpBuffer;
    s.jumpCharge = 0; s.jumpTap = false;
  }
}

/** Fração da velocidade normal: a do papel (monstro, pegador) e a do susto. */
const paceOf = (s, cfg) => s.speedMult * (s.scare > 0 ? cfg.scareSpeed : 1);

/**
 * Poderes do monstro. Ficam no movimento, e não na partida, para a tela de quem usa responder na hora;
 * o efeito do rugido nos outros é da partida. A investida vale do chão, do ar ou pendurado.
 */
function stepPowers(s, input, dt, cfg) {
  s.scare = Math.max(0, s.scare - dt);
  if (!s.beast) return;
  s.roarWait = Math.max(0, s.roarWait - dt); s.dashWait = Math.max(0, s.dashWait - dt);
  if (s.dash > 0) {
    s.dash = s.frozen || s.swimming ? 0 : Math.max(0, s.dash - dt);
    const v = lenH(s.vel);
    if (s.dash === 0 && v > cfg.dashExit) { s.vel.x *= cfg.dashExit / v; s.vel.z *= cfg.dashExit / v; }
  }
  if (input.roar && s.roarWait === 0) { s.roarWait = cfg.roarCooldown; s.events.push({ type: 'roar' }); }
  if (!input.dash || s.dashWait > 0 || s.swimming) return;
  const f = forwardH(s.yaw);
  for (const i of [0, 1]) releaseHand(s, i, cfg);
  s.dash = cfg.dashTime; s.dashX = f.x; s.dashZ = f.z; s.dashWait = cfg.dashCooldown;
  s.vel.y = Math.max(s.vel.y, cfg.dashLift); s.mantle = 0;
  s.events.push({ type: 'dash' });
}

export function stepMovement(s, input, world, dt, cfg = MOVEMENT) {
  s.yaw = input.yaw; s.pitch = input.pitch;
  if (s.frozen) input = { ...IDLE, yaw: s.yaw, pitch: s.pitch };

  world.liftOutOfMoving(s);
  s.waterDepth = world.waterDepth(s.pos);
  s.swimming = s.waterDepth > s.height * 0.55;

  stepPowers(s, input, dt, cfg);
  if (s.dash > 0) input = { ...input, hands: IDLE.hands };      // no meio da investida as mãos não agarram nada
  stepHands(s, input, world, dt, cfg);
  const [h0, h1] = s.hands;
  const grounded = s.onGround || (s.airTime < cfg.coyoteTime && s.vel.y <= 0);
  stepJumpKey(s, input, grounded, dt, cfg);
  const charged = s.jumpFull && !s.swimming && !s.frozen && (grounded || h0.gripping || h1.gripping);
  if (charged) for (const i of [0, 1]) releaseHand(s, i, cfg);      // vale também no meio da passada e pendurado
  const holding = h0.gripping || h1.gripping;
  const hanging = [h0, h1].filter((h) => h.gripping && h.normal.y < 0.5).length;
  let pushing = holding && Math.min(h0.gripping ? h0.sincePush : 9, h1.gripping ? h1.sincePush : 9) < 0.12;
  s.climbing = hanging === 2;
  s.mantle = hanging ? 0 : Math.max(0, s.mantle - dt);

  const f = forwardH(s.yaw), r = rightH(s.yaw);
  // W/A/S/D andam para todos os lados, relativos à câmera; as passadas de braço vão para onde se olha.
  const wantsJump = s.jumpBuffer > 0 || (input.autoBhop && input.jumpHeld);
  const wish = v3(f.x * input.forward + r.x * input.strafe, 0, f.z * input.forward + r.z * input.strafe);
  const wishLen = Math.min(1, lenH(wish)), wishDir = norm(wish);
  const run = cfg.runSpeed * paceOf(s, cfg) * wishLen;

  // Duas mãos na parede: W/A/S/D escalam, e olhar para cima vale como W. No resto, o próprio braço puxa.
  if (s.climbing && !input.forward && !input.strafe && s.pitch > cfg.climbLook && !input.hands[0].ray) input = { ...input, forward: 1 };
  const keys = s.climbing && (input.forward !== 0 || input.strafe !== 0);
  const pull = keys ? null : stepArmPull(s, input, world, dt, cfg);
  if (pull === 'stroke') pushing = true;

  let gravity = cfg.gravity, jumped = false;
  if (pull === 'hang') gravity = 0;
  else if (s.climbing) {
    stepClimb(s, input, world, dt, cfg);
    if (s.climbing) gravity = 0;
  } else if (s.swimming) {
    const drag = Math.exp(-cfg.waterDrag * dt);
    s.vel.x *= drag; s.vel.y *= drag; s.vel.z *= drag;
    const cur = s.vel.x * wishDir.x + s.vel.z * wishDir.z;
    const a = clamp(cfg.swimSpeed * wishLen - cur, 0, cfg.swimAccel * dt);
    s.vel.x += wishDir.x * a; s.vel.z += wishDir.z * a;
    gravity *= 0.12;
    if (input.jumpHeld || s.jumpBuffer > 0) {
      const atSurface = s.waterDepth < s.height * 0.85;
      s.vel.y = atSurface ? cfg.waterExitJump : Math.max(s.vel.y, cfg.swimUpSpeed);
    }
  } else {
    if (charged || (grounded && wantsJump && !hanging)) {
      s.vel.y = charged ? cfg.jumpChargedSpeed : cfg.jumpSpeed;
      s.jumpBuffer = 0; s.jumpFull = s.jumpTap = false; s.airGain = 0; s.launched = false;
      for (const i of [0, 1]) if (s.hands[i].gripping) releaseHand(s, i, cfg);      // o pulo vence a passada
      s.airTime = cfg.coyoteTime; s.onGround = false; jumped = true;
      s.events.push({ type: 'jump', speed: lenH(s.vel) });
    }
    if (s.onGround && !pushing) {
      s.groundTime += dt;
      const reaching = s.hands.some((h) => h.held && !h.gripping) && lenH(s.vel) <= cfg.armWalkSpeed * 1.05;
      if (s.groundTime > cfg.bhopGrace) applyFriction(s.vel, reaching ? dt * cfg.reachFriction : dt, cfg);
      groundAccelerate(s.vel, wishDir, run, dt, cfg);
    } else {
      s.airGain = airAccelerate(s.vel, wishDir, run, dt, s.airGain, cfg);
      if (s.launched) {
        const k = Math.exp(-cfg.launchDamping * dt);
        s.vel.x *= k; s.vel.z *= k;
      }
      if (hanging && !pushing) {
        const k = Math.exp(-cfg.gripDamping * dt);
        s.vel.x *= k; s.vel.y *= k; s.vel.z *= k;
      }
    }
    if (hanging || pushing) gravity *= cfg.gripGravityOneHand;   // o braço sustenta parte do peso
  }
  s.vel.y -= gravity * dt;
  if (s.mantle > 0) { s.vel.x = s.mantleX * cfg.mantleForward; s.vel.z = s.mantleZ * cfg.mantleForward; }
  if (s.dash > 0) { s.vel.x = s.dashX * cfg.dashSpeed; s.vel.z = s.dashZ * cfg.dashSpeed; }
  const fast = s.scare > 0 ? cfg.armWalkSpeed * paceOf(s, cfg) / lenH(s.vel) : 1;
  if (fast < 1) { const k = Math.max(fast, Math.exp(-cfg.scareDrag * dt)); s.vel.x *= k; s.vel.z *= k; }      // assustado: o embalo também some
  constrainArms(s, cfg);

  // Integração e contato
  const wasGround = s.onGround, fallSpeed = -s.vel.y;
  const res = world.moveBody(s, s.vel.x * dt, s.vel.y * dt, s.vel.z * dt, holding && pull !== 'stroke' ? 0 : cfg.stepHeight);
  if (res.hitX) s.vel.x = 0;
  if (res.hitZ) s.vel.z = 0;
  if (res.hitUp && s.vel.y > 0) s.vel.y = 0;
  for (const n of res.contacts ?? []) {    // malha inclinada: perde só a velocidade que entra na face
    const vn = dot(s.vel, n);
    if (vn < 0) { s.vel.x -= n.x * vn; s.vel.y -= n.y * vn; s.vel.z -= n.z * vn; }
  }

  let ground = res.ground;
  if (!ground && wasGround && !jumped && !holding && !s.swimming && s.vel.y <= 0) {
    const { x, y, z } = s.pos;             // desce degraus e acompanha plataformas que afundam
    ground = world.moveBody(s, 0, -cfg.stepHeight, 0, 0).ground;
    if (!ground) { s.pos.x = x; s.pos.y = y; s.pos.z = z; } else if (!ground.isMesh) res.stepped -= y - s.pos.y;   // rampa já é suave
  }
  s.stepOffset += res.stepped;
  s.groundBox = ground;
  if (ground) {
    s.vel.y = 0;
    if (!wasGround) {
      s.groundTime = 0; s.airGain = 0; s.launched = false;
      s.events.push({ type: 'land', speed: fallSpeed });
    }
    s.onGround = true; s.airTime = 0; s.mantle = 0;
  } else {
    s.onGround = false; s.airTime += dt;
  }
  return s;
}
