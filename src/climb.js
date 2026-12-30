// Escalada dos bots em mapas de malha: as mesmas teclas de um humano (segurar as duas mãos olhando para
// cima). O gerador de rotas usa este mesmo controle para testar cada subida antes de oferecê-la aos bots.
import { distH, yawOf, sub, wrapAngle } from './vec.js';

export const newClimb = () => ({ t: 0, best: -Infinity, idle: 0, over: 0 });

/** Devolve { yaw, pitch, forward, hold, jump, done, fail } para levar o corpo `s` de `from` até `to`. */
export function climbControl(st, s, from, to, dt) {
  st.t += dt;
  const out = { yaw: s.yaw, pitch: 0.95, forward: 0, hold: true, jump: false, done: false, fail: false };
  const d = distH(s.pos, to), rise = to.y - s.pos.y;
  if (s.onGround && d < 0.8 && Math.abs(rise) < 0.5) { out.done = true; return out; }
  if (s.pos.y > st.best + 0.05) { st.best = s.pos.y; st.idle = 0; } else st.idle += dt;
  if (st.t > 9 || st.idle > 2.2) { out.fail = true; return out; }

  const dir = distH(from, to) > 0.35 ? sub(to, from) : sub(to, s.pos);
  if (rise < 0.2) {                                  // já passou da borda: solta e entra
    out.yaw = yawOf(d > 0.15 ? sub(to, s.pos) : dir);
    out.hold = false; out.forward = 1; out.pitch = 0.1;
    return out;
  }
  out.yaw = yawOf(dir);
  if (s.mantle > 0) { out.hold = false; out.forward = 1; return out; }
  const gripping = s.hands.some((h) => h.gripping);
  if (gripping) out.forward = s.climbing ? 1 : 0;
  else out.forward = Math.abs(wrapAngle(out.yaw - s.yaw)) < 0.5 ? 0.7 : 0;
  // Embaixo de uma laje a varredura da mão procura a borda; olhar mais para trás ajuda a achá-la.
  if (st.idle > 0.9) out.pitch = st.idle > 1.5 ? 0.5 : 1.25;
  if (st.idle > 1.1 && s.onGround && !gripping) out.jump = true;
  return out;
}

/** O controle como comando de stepMovement. */
export const climbInput = (o, yaw = o.yaw) => ({
  forward: o.forward, strafe: 0, yaw, pitch: o.pitch, jumpPressed: o.jump, jumpHeld: false, autoBhop: false, use: false, part: 0,
  hands: [{ held: o.hold, dragX: 0, dragY: 0 }, { held: o.hold, dragX: 0, dragY: 0 }],
});
