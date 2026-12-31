// Presa na mão do monstro: os pontos em que as duas figuras se encontram. As duas leem o mesmo objeto,
// então a mão do monstro e a parte puxada ficam sempre no mesmo lugar, em qualquer câmera.
import * as THREE from 'three';

export const LIFT = 0.15;                 // quanto a presa sai do chão (m)
export const NECK = 0.97;                 // altura do pescoço no modelo
export const SHOULDER = { side: 0.285, up: 0.83 };

const V = () => new THREE.Vector3();
const wide = V();

export class Grip {
  constructor() {
    this.active = false; this.monster = 0; this.prey = 0; this.hand = 0; this.part = 0;
    this.pull = 0;                        // 0..1, suavizado
    this.dir = V(); this.right = V();     // do monstro para a presa, e a direita do monstro
    this.clamp = { at: V(), fingers: V(), back: V() };      // mão que segura, no ombro
    this.other = { at: V(), fingers: V(), back: V() };      // mão que escolhe e puxa
    this.wrist = V();                     // pulso da presa, no braço puxado
    this.neck = V();                      // deslocamento da cabeça puxada
  }

  /** hold: { prey, hand, part, pull }; part é a parte na mira. Sem hold, desliga. */
  set(hold, part, monster, monsterPos, preyPos, t, dt) {
    this.active = !!hold;
    if (!hold) { this.pull = 0; this.monster = this.prey = 0; return; }
    this.monster = monster; this.prey = hold.prey; this.hand = hold.hand; this.part = part;
    this.pull = hold.pull > 0 ? this.pull + (hold.pull - this.pull) * Math.min(1, dt * 18) : 0;
    const { dir, right, pull: k } = this, pulling = hold.pull > 0;
    dir.set(preyPos.x - monsterPos.x, 0, preyPos.z - monsterPos.z);
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
    dir.normalize(); right.set(-dir.z, 0, dir.x);
    const y = preyPos.y + LIFT, s = hold.hand ? 1 : -1;
    const from = (o, side, up, near) => o.set(preyPos.x, y + up, preyPos.z).addScaledVector(right, side).addScaledVector(dir, -near);

    from(this.clamp.at, 0.17 * s, 1.0, 0.14);
    this.clamp.fingers.copy(dir).addScaledVector(right, -0.12 * s).setY(-0.32).normalize();
    this.clamp.back.set(0, 1, 0);

    const a = 0.008 + 0.028 * k, shake = (f) => (pulling ? Math.sin(t * f) * a : 0);
    this.neck.set(0, 0, 0); this.wrist.set(0, 0, 0);
    if (part === 3) {                                       // palma na lateral da cabeça, puxando para cima
      if (pulling) this.neck.set(right.x * -s * 0.07 * k + shake(47), 0.03 + 0.24 * k + shake(61), right.z * -s * 0.07 * k + shake(53));
      from(this.other.at, -s * (pulling ? 0.225 : 0.36), NECK + 0.17, pulling ? 0.1 : 0.34).add(this.neck);
      this.other.fingers.copy(dir).addScaledVector(right, s * 0.12).normalize();
      this.other.back.copy(right).multiplyScalar(-s).setY(0.35).normalize();
    } else {                                                // braço esquerdo da presa fica à direita do monstro
      const o = part === 1 ? 1 : -1;
      from(this.wrist, o * (SHOULDER.side + 0.16 + 0.27 * k), SHOULDER.up - 0.34 + 0.36 * k, 0.28 + 0.14 * k);
      if (pulling) this.wrist.add(wide.set(shake(47), shake(61), shake(53)));
      this.other.at.copy(this.wrist).addScaledVector(dir, pulling ? -0.17 : -0.3).addScaledVector(right, o * 0.02);
      if (!pulling) this.other.at.y += 0.06;
      this.other.at.y += 0.035;
      this.other.fingers.copy(dir).addScaledVector(right, -o * 0.25).normalize();
      this.other.back.set(0, 1, 0).addScaledVector(right, o * 0.4).normalize();
    }
  }
}
