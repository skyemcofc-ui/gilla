import test from 'node:test';
import assert from 'node:assert/strict';
import { MOVEMENT as M } from '../config/movement.js';
import { World } from '../src/collision.js';
import {
  airAccelerate, applyArmImpulse, bestStrafeOffset, computeArmReach, createMoveState, dragToBodyDelta, findGrab,
  shoulderPosition, stepMovement,
} from '../src/movement.js';
import { v3, lenH, dist, yawOf, len } from '../src/vec.js';

const DT = 1 / 60;
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} deveria ser ~${b}`);
const hand = (o = {}) => ({ held: false, dragX: 0, dragY: 0, ...o });
const input = (o = {}) => ({
  forward: 0, strafe: 0, yaw: 0, pitch: 0, jumpPressed: false, jumpHeld: false, autoBhop: false,
  hands: [hand(), hand()], ...o,
});
function flat() {
  const w = new World();
  w.addBox(-200, -1, -200, 200, 0, 200);
  return w;
}
function standing(world, pos = v3(0, 0, 0)) {
  const s = createMoveState(pos);
  for (let i = 0; i < 5; i++) stepMovement(s, input(), world, DT);
  assert.equal(s.onGround, true);
  return s;
}

// ---------------------------------------------------------------- bhop

test('bhop: strafe perpendicular à velocidade aumenta o módulo', () => {
  const vel = v3(0, 0, -6);
  const used = airAccelerate(vel, v3(1, 0, 0), M.runSpeed, DT);
  assert.ok(lenH(vel) > 6);
  near(used, lenH(vel) - 6);
});

test('bhop: segurar só para a frente, já em velocidade, não acelera no ar', () => {
  const vel = v3(0, 0, -6);
  assert.equal(airAccelerate(vel, v3(0, 0, -1), M.runSpeed, DT), 0);
  assert.deepEqual(vel, v3(0, 0, -6));
});

test('bhop: o ganho nunca passa do limite por pulo', () => {
  const vel = v3(0, 0, -6);
  let used = 0;
  for (let i = 0; i < 600; i++) {            // 10 s de strafe perfeito em um único "pulo"
    const l = lenH(vel);
    used = airAccelerate(vel, v3(-vel.z / l, 0, vel.x / l), M.runSpeed, DT, used);
  }
  near(used, M.maxGainPerJump, 1e-6);
  near(lenH(vel), 6 + M.maxGainPerJump, 1e-6);
});

test('bhop: strafe não passa do teto absoluto', () => {
  const vel = v3(0, 0, -(M.maxBhopSpeed - 0.1));
  airAccelerate(vel, v3(1, 0, 0), M.runSpeed, 0.5, 0);
  assert.ok(lenH(vel) <= M.maxBhopSpeed + 1e-9);
});

test('bhop: pular ao tocar o chão preserva a velocidade; atrasar o pulo perde', () => {
  const run = (delaySteps) => {
    const world = flat(), s = standing(world);
    s.vel = v3(0, 0, -9);
    stepMovement(s, input({ jumpPressed: true }), world, DT);
    while (!s.onGround) stepMovement(s, input(), world, DT);
    for (let i = 0; i < delaySteps; i++) stepMovement(s, input(), world, DT);
    stepMovement(s, input({ jumpPressed: true }), world, DT);
    assert.equal(s.onGround, false, 'deveria ter pulado');
    return lenH(s.vel);
  };
  near(run(0), 9, 1e-6);
  assert.ok(run(20) < 4, 'um terço de segundo no chão gasta a velocidade');
});

test('bhop: sequência com strafe e câmera ganha velocidade a cada pulo, dentro do limite', () => {
  const world = flat(), s = standing(world);
  s.vel = v3(0, 0, -M.runSpeed);
  let side = 1, last = M.runSpeed, jumps = 0;
  for (let i = 0; i < 60 * 6; i++) {
    // A câmera acompanha a curva: vira para o lado do strafe conforme a velocidade gira.
    const yaw = yawOf(s.vel) + side * bestStrafeOffset(lenH(s.vel), M.runSpeed, DT);
    stepMovement(s, input({ yaw, strafe: side, jumpHeld: true, autoBhop: true }), world, DT);
    for (const e of s.events.splice(0)) if (e.type === 'jump') {
      assert.ok(e.speed <= last + M.maxGainPerJump + 1e-6, `ganhou ${e.speed - last} em um pulo`);
      last = e.speed; jumps++; side = -side;
    }
  }
  assert.ok(jumps >= 6);
  assert.ok(lenH(s.vel) > M.runSpeed * 1.3, `velocidade final ${lenH(s.vel)}`);
  assert.ok(lenH(s.vel) <= M.maxBhopSpeed + 1e-6);
});

/** Parado há um tempo: quem acabou de pousar ainda está no ritmo do bhop, e aí o pulo não carrega. */
const settled = (world) => { const s = standing(world); for (let i = 0; i < 30; i++) stepMovement(s, input(), world, DT); return s; };

test('pulo carregado: segurar enche, soltar cheio pula de 3 a 4 vezes mais alto', () => {
  const jump = (heldFor, { autoBhop = false, world = flat(), drop = false } = {}) => {
    const s = settled(world); let top = 0, left = null;
    for (let i = 0; i < 240; i++) {
      const t = i * DT, held = t < heldFor;
      stepMovement(s, input({ jumpPressed: i === 0, jumpHeld: held, autoBhop: autoBhop || (drop && !held) }), world, DT);
      top = Math.max(top, s.pos.y);
      if (!s.onGround) left ??= t;
      if (left !== null && s.onGround) break;
    }
    return { top, left };
  };
  const tap = jump(0.07), full = jump(1.1);
  assert.ok(tap.top > 0.9 && tap.top < 1.05, `toque: ${tap.top}`);
  assert.ok(full.top > 3 * tap.top && full.top < 4 * tap.top, `carregado: ${full.top}`);
  assert.ok(full.left >= 1.1 - DT && full.left < 1.1 + 2 * DT, 'só sai do chão ao soltar');
  near(jump(0.9).top, tap.top);                            // soltou antes de encher: pulo normal
  assert.equal(jump(9).left, null, 'segurando, cheio, espera');
  assert.equal(jump(1.1, { drop: true }).left, null, 'largar o controle (Esc) não vira pulo');
  near(jump(0.5, { autoBhop: true }).top, tap.top);
  const low = flat(); low.addBox(-5, 2, -5, 5, 3, 5);      // teto a 2 m: bate a cabeça e desce
  assert.ok(jump(1.1, { world: low }).top <= 2 - M.height + 1e-3);
});

test('pulo carregado: apertar no ritmo do bhop pula na hora, sem esperar soltar', () => {
  const world = flat(), s = standing(world);
  s.vel = v3(0, 0, -9);
  stepMovement(s, input({ jumpPressed: true }), world, DT);
  while (s.pos.y > 0.2 || s.vel.y > 0) stepMovement(s, input(), world, DT);
  s.events.length = 0;
  for (let i = 0; i < 8; i++) stepMovement(s, input({ jumpPressed: i === 0, jumpHeld: true }), world, DT);
  assert.ok(s.events.some((e) => e.type === 'jump') && !s.onGround);
  near(lenH(s.vel), 9, 1e-6);
});

test('pulo carregado: enche e pula também correndo com os braços, pendurado e no ar', () => {
  const launch = (world, s, hands, after = hands) => {                    // segura 1,1 s e solta: velocidade e espera do pulo
    let i = 0;
    for (; i < 60; i++) stepMovement(s, input(hands(i)), world, DT);
    for (let k = 0; k < 66; k++, i++) stepMovement(s, input({ ...hands(i), jumpPressed: k === 0, jumpHeld: true }), world, DT);
    near(s.jumpCharge, M.jumpChargeTime);
    s.events.length = 0;
    for (let k = 0; k < 40; k++, i++) {
      stepMovement(s, input({ ...after(i), jumpPressed: false }), world, DT);
      if (s.events.splice(0).some((e) => e.type === 'jump')) return { up: s.vel.y, wait: k * DT };
    }
    return { up: 0, wait: Infinity };
  };
  const strides = (i) => ({ hands: [hand({ held: i % 30 < 15 }), hand({ held: i % 30 >= 15 })] });
  for (const hands of [strides, () => ({ hands: [hand({ held: true }), hand({ held: true })] })]) {
    const world = flat(), r = launch(world, standing(world), hands);
    assert.ok(r.up > 10 && r.wait < 0.3, `correndo com os braços: ${JSON.stringify(r)}`);
  }
  const wall = flat(); wall.addBox(-3, 0, -4, 3, 9, -1);
  const hung = standing(wall, v3(0, 0, -0.3)), up = launch(wall, hung, () => ({ pitch: 0.2, hands: [hand({ held: true }), hand({ held: true })] }));
  assert.ok(up.up > 10 && up.wait < DT, `da parede: ${JSON.stringify(up)}`);
  assert.ok(hung.hands.every((h) => !h.gripping));
});

test('pulo carregado: solto cheio no ar espera tocar o chão; longe do chão, não pula', () => {
  for (const [height, jumps] of [[0.6, 1], [9, 0]]) {
    const world = flat(), s = createMoveState(v3(0, height, 0));
    s.jumpCharge = M.jumpChargeTime; s.airTime = 1;        // já caindo há um tempo
    let n = 0;
    for (let i = 0; i < 90; i++) {
      stepMovement(s, input(), world, DT);
      for (const e of s.events.splice(0)) if (e.type === 'jump') { n++; assert.ok(s.vel.y > 10 && s.pos.y < 0.5); }
    }
    assert.equal(n, jumps, `de ${height} m`);
  }
});

test('pulo carregado: no bhop, cada toque dá um pulo só', () => {
  const world = flat(), s = settled(world); let jumps = 0;
  stepMovement(s, input({ jumpPressed: true }), world, DT); s.events.length = 0;
  while (!(s.vel.y < 0 && s.pos.y < 0.2)) stepMovement(s, input(), world, DT);
  for (let i = 0; i < 100; i++) {
    stepMovement(s, input({ jumpPressed: i === 0, jumpHeld: i < 5 }), world, DT);
    jumps += s.events.splice(0).filter((e) => e.type === 'jump').length;
  }
  assert.equal(jumps, 1);
});

test('auto-bhop: segurar espaço só repete o pulo com a opção ligada', () => {
  const jumps = (autoBhop) => {
    const world = flat(), s = settled(world);
    let n = 0;
    for (let i = 0; i < 180; i++) {
      stepMovement(s, input({ jumpPressed: i === 0, jumpHeld: true, autoBhop }), world, DT);
      n += s.events.splice(0).filter((e) => e.type === 'jump').length;
    }
    return n;
  };
  assert.equal(jumps(false), 0);                           // segurando, só carrega
  assert.ok(jumps(true) >= 3);
});

// ---------------------------------------------------------------- braços

test('alcance do braço: dentro, no limite e fora', () => {
  const o = v3(1, 2, 3);
  const inside = computeArmReach(o, v3(1, 2, 3 - M.armReach / 2));
  assert.equal(inside.inReach, true);
  near(inside.distance, M.armReach / 2);
  assert.equal(computeArmReach(o, v3(1 + M.armReach, 2, 3)).inReach, true);

  const far = computeArmReach(o, v3(1, 2 + M.armReach * 3, 3));
  assert.equal(far.inReach, false);
  near(far.distance, M.armReach * 3);
  near(dist(o, far.point), M.armReach);      // a mão para no fim do braço, na mesma direção
  near(far.point.x, 1); near(far.point.z, 3);
});

test('alcance do braço: a mão agarra a parede só quando ela está ao alcance', () => {
  const at = (z) => {
    const w = new World();
    w.addBox(-5, -5, z - 1, 5, 5, z);        // parede à frente (-Z)
    return findGrab(w, createMoveState(v3()), 0);
  };
  const hit = at(-1.5);
  assert.ok(hit);
  near(hit.point.z, -1.5); assert.equal(hit.normal.z, 1);
  assert.ok(dist(shoulderPosition(createMoveState(v3()), 0), hit.point) <= M.armReach);
  assert.equal(at(-(M.armReach + 0.5)), null);
});

test('cada botão estica o seu braço, e a mão agarra o que tocar no caminho', () => {
  for (const side of [0, 1]) {
    const world = flat(), s = standing(world);
    world.addBox(-5, 0, -2.5, 5, 4, -1.5);
    const hold = input({ hands: [hand({ held: side === 0 }), hand({ held: side === 1 })] });
    stepMovement(s, hold, world, DT);
    const arm = s.hands[side], other = s.hands[1 - side];
    assert.equal(arm.gripping, false, 'ainda está esticando');
    assert.ok(arm.extend > 0 && arm.extend < 1);
    let steps = 1;
    for (; steps < 30 && !arm.gripping; steps++) stepMovement(s, hold, world, DT);
    near(steps * DT, 1.5 / M.armExtendSpeed, 0.05);
    near(arm.anchor.z, -1.5, 1e-6);
    assert.equal(other.extend, 0); assert.equal(other.gripping, false);
    for (let i = 0; i < 20; i++) stepMovement(s, input(), world, DT);
    assert.equal(arm.gripping, false); assert.equal(arm.extend, 0);
  }
});

test('esticar sem alcançar nada não agarra; chegar perto com o botão segurado agarra', () => {
  const world = flat(), s = standing(world);
  world.addBox(-5, 0.5, -7, 5, 9, -5);
  s.pos.y = 2.6;                              // no ar, longe do chão
  const hold = input({ pitch: 0.3, hands: [hand(), hand({ held: true })] });
  s.vel = v3(0, 4, -8); s.onGround = false;
  stepMovement(s, hold, world, DT);
  for (let i = 0; i < 12; i++) stepMovement(s, hold, world, DT);
  assert.equal(s.hands[1].gripping, false);
  near(s.hands[1].extend, M.armReach);
  for (let i = 0; i < 40 && !s.hands[1].gripping; i++) stepMovement(s, hold, world, DT);
  assert.equal(s.hands[1].gripping, true);
  near(s.hands[1].anchor.z, -5, 1e-6);
});

// ---------------------------------------------------------------- andar com os braços

const drive = (world, s, seconds, fn) => { for (let i = 0; i < seconds * 60; i++) stepMovement(s, fn(i * DT, s), world, DT); return s; };
const arms = (left, right, o = {}) => input({ hands: [hand({ held: left }), hand({ held: right })], ...o });
const alternate = (t, o) => arms(t % 0.7 < 0.4, t % 0.7 >= 0.35 || t % 0.7 < 0.05, o);

test('só com os braços: alternar ou segurar as duas mãos corre para onde se olha', () => {
  for (const pitch of [0, 0.4, -0.5]) for (const yaw of [0, 2]) for (const both of [true, false]) {
    const world = flat(), s = standing(world);
    drive(world, s, 3, (t) => (both ? arms(true, true, { yaw, pitch }) : alternate(t, { yaw, pitch })));
    const ahead = -s.pos.x * Math.sin(yaw) - s.pos.z * Math.cos(yaw);
    assert.ok(ahead > 12, `andou ${ahead.toFixed(1)} m (pitch ${pitch}, yaw ${yaw}, duas ${both})`);
    near(s.pos.x * Math.cos(yaw) - s.pos.z * Math.sin(yaw), 0, 0.05);
    assert.ok(lenH(s.vel) <= M.armWalkSpeed + 0.01);
  }
});

test('só com os braços: uma mão também anda, e soltar para', () => {
  const world = flat(), s = standing(world);
  drive(world, s, 3, () => arms(false, true));
  assert.ok(s.pos.z < -10);
  drive(world, s, 1.2, () => input());
  near(lenH(s.vel), 0, 1e-6);
});

test('só com os braços: sobe parede alta, mezanino e caixa sem apertar W', () => {
  const wall = flat(); wall.addBox(-3, 0, -4, 3, 4, -1);
  for (const plan of [(t) => alternate(t, { pitch: 0.9 }), () => arms(true, true, { pitch: 0.6 })]) {
    const s = standing(wall, v3(0, 0, -0.3));
    near(drive(wall, s, 3, plan).pos.y, 4, 1e-3);
  }
  for (const pitch of [0.4, 0.6, 1]) for (const z of [-0.3, 0.2]) {
    const loft = flat(); loft.addBox(-3, 2.2, -12, 3, 2.4, -1);
    const s = standing(loft, v3(0, 0, z));
    let top = 0;
    drive(loft, s, 2.5, () => { top = Math.max(top, s.onGround ? s.pos.y : 0); return arms(false, true, { pitch }); });
    near(top, 2.4, 1e-3);
  }
  const crate = flat(); crate.addBox(-3, 0, -4, 3, 1, -2);
  const s = standing(crate, v3(0, 0, 1));
  drive(crate, s, 3, () => arms(true, true));
  assert.ok(s.pos.z < -4, 'passou por cima da caixa');
});

test('só com os braços: no teto, alternar as mãos avança pendurado', () => {
  const world = flat(); world.addBox(-3, 2.3, -30, 3, 3, 5);
  const s = standing(world);
  drive(world, s, 4, (t) => arms(t % 0.9 < 0.5, t % 0.9 >= 0.45 || t % 0.9 < 0.05, { pitch: 0.75 }));
  assert.ok(s.pos.z < -3 && s.pos.y > 0.5, `z ${s.pos.z} y ${s.pos.y}`);
});

test('a mão larga a porta que se abre', () => {
  const world = flat(), door = world.addBox(-1, 0, -1.2, 1, 2.5, -1), s = standing(world);
  for (let i = 0; i < 20; i++) stepMovement(s, arms(true, false), world, DT);
  assert.equal(s.hands[0].box, door);
  world.removeBox?.(door); door.min.y = 2.45; door.max.y = 4.95; world.insertBox?.(door);
  stepMovement(s, arms(true, false), world, DT);
  assert.equal(s.hands[0].box === door && s.hands[0].gripping, false);
});

test('no chão, W/A/S/D andam para os quatro lados e na diagonal, na mesma velocidade', () => {
  const walk = (o) => { const w = flat(), s = standing(w); for (let i = 0; i < 40; i++) stepMovement(s, input(o), w, DT); return s; };
  for (const yaw of [0, 1.1, -2.4]) for (const [forward, strafe] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1]]) {
    const s = walk({ forward, strafe, yaw }), k = Math.hypot(forward, strafe);
    near(lenH(s.vel), M.runSpeed, 0.05);
    near(s.vel.x / lenH(s.vel), (-Math.sin(yaw) * forward + Math.cos(yaw) * strafe) / k, 1e-3);
    near(s.vel.z / lenH(s.vel), (-Math.cos(yaw) * forward - Math.sin(yaw) * strafe) / k, 1e-3);
  }
});

test('a passada de braço no chão vai para onde se olha', () => {
  const push = dragToBodyDelta(80, 100, v3(0, 1, 0), 0);
  near(push.x, 0); assert.ok(push.z < 0, 'o puxão no chão também leva para a frente');
  assert.equal(len(dragToBodyDelta(80, -100, v3(0, 1, 0), 0)), 0, 'empurrar o chão não anda para trás');
});

test('arrastar o mouse empurra o corpo no sentido oposto', () => {
  const wall = v3(0, 0, 1);
  assert.ok(dragToBodyDelta(0, 100, wall, 0).y > 0, 'puxar para baixo na parede sobe');
  assert.ok(dragToBodyDelta(100, 0, wall, 0).x < 0, 'puxar para a direita vai para a esquerda');
  const floor = dragToBodyDelta(0, 100, v3(0, 1, 0), 0);
  assert.ok(floor.z < 0 && floor.y > 0, 'puxar o chão para trás lança para a frente e para cima');
});

test('impulso do braço: orçamento por agarrada e teto de velocidade', () => {
  const h = { impulse: 0, sincePush: 9 }, vel = v3();
  for (let i = 0; i < 100; i++) applyArmImpulse(vel, h, v3(0, 0.05, 0));
  near(h.impulse, M.maxImpulsePerGrip, 1e-6);
  near(len(vel), M.maxImpulsePerGrip, 1e-6);
  const fast = v3(0, 0, -M.maxArmSpeed);
  applyArmImpulse(fast, { impulse: 0, sincePush: 9 }, v3(0, 0, -1));
  near(len(fast), M.maxArmSpeed, 1e-6);
});

test('soltar mantém a velocidade com amortecimento, e a mão espera o cooldown', () => {
  const world = flat(), s = standing(world);
  const grab = (dragY = 0) => input({ hands: [hand({ held: true, dragY }), hand({ dragY })] });
  for (let i = 0; i < 20 && !s.hands[0].gripping; i++) stepMovement(s, grab(), world, DT);
  assert.equal(s.hands[0].gripping, true);
  for (let i = 0; i < 6; i++) stepMovement(s, grab(25), world, DT);
  const launched = lenH(s.vel);
  assert.ok(launched > 3, `impulso ${launched}`);

  stepMovement(s, input(), world, DT);
  assert.equal(s.hands[0].gripping, false);
  for (let i = 0; i < 8; i++) stepMovement(s, input(), world, DT);
  assert.equal(s.onGround, false);
  assert.ok(lenH(s.vel) < launched && lenH(s.vel) > launched * 0.85, 'perde um pouco, não tudo');

  const again = createMoveState(v3(0, 0, 0));
  again.hands[0].cooldown = M.handCooldown;
  stepMovement(again, grab(), world, DT);
  assert.equal(again.hands[0].gripping, false, 'em cooldown não agarra');
});

test('escalar: duas mãos na parede e W sobem e passam por cima da borda', () => {
  const world = flat();
  world.addBox(-3, 0, -4, 3, 4, -1);         // bloco de 4 m
  const s = standing(world, v3(0, 0, -0.55));
  const both = input({ forward: 1, pitch: 0.2, hands: [hand({ held: true }), hand({ held: true })] });
  let i = 0;
  for (; i < 60 * 5 && !(s.onGround && s.pos.y > 3.9); i++) {
    stepMovement(s, s.pos.y > 3.9 ? input({ forward: 1 }) : both, world, DT);
  }
  near(s.pos.y, 4, 1e-3);
  assert.ok(s.pos.z < -1);
  assert.ok(i > 60, 'subir 4 m leva mais de um segundo');
});

test('WebXR: delta e raio por mão movem o corpo pela mesma física', () => {
  const world = flat(), s = standing(world);
  const ray = { origin: v3(-0.3, 0.9, 0), dir: v3(0, -1, 0) };
  const xr = (delta) => input({ hands: [{ held: true, dragX: 0, dragY: 0, delta, ray }, hand()] });
  stepMovement(s, xr(v3()), world, DT);
  assert.equal(s.hands[0].gripping, true);
  for (let i = 0; i < 5; i++) stepMovement(s, xr(v3(0, -0.04, 0.06)), world, DT);
  assert.ok(s.vel.z < -1 && s.vel.y > 0, 'mão para trás e para baixo lança para a frente e para cima');
});
