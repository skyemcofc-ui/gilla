// Teclado e mouse -> intenção. É o único arquivo que sabe de dispositivos de entrada.
// Para WebXR: criar um XRInput com o mesmo sample(), preenchendo hands[i].delta e hands[i].ray.
import { GAME } from '../config/game.js';
import { MOVEMENT } from '../config/movement.js';
import { wrapAngle, clamp } from './vec.js';

export class KeyboardMouseInput {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();
    this.buttons = [false, false];
    this.dx = 0; this.dy = 0;
    this.yaw = 0; this.pitch = 0;
    this.jumpPressed = false; this.use = false; this.grab = false;
    this.talking = false;              // main.js informa: o microfone está ouvindo a pessoa falar
    this.roar = false; this.dash = false;      // poderes do monstro
    this.clicks = 0;                   // cliques desde o último passo: a presa se debate com eles
    this.autoBhop = false;
    this.dropJump = false;             // largou o controle: a carga do pulo se perde, em vez de virar pulo
    this.engaged = false;              // o jogador está no controle (clicou e não apertou Esc)
    this.gripping = () => false;       // main.js informa: com a mão presa o arrasto também empurra
    this.onchange = () => {};
    this.onkey = () => {};

    addEventListener('keydown', (e) => this.#key(e, true));
    addEventListener('keyup', (e) => this.#key(e, false));
    addEventListener('mousemove', (e) => { if (this.engaged) this.#look(e.movementX, e.movementY); });
    addEventListener('mousedown', (e) => { if (this.engaged) this.#button(e, true); });
    addEventListener('mouseup', (e) => this.#button(e, false));
    addEventListener('blur', () => this.release());
    addEventListener('contextmenu', (e) => { if (this.engaged || e.target === canvas) e.preventDefault(); });
    document.addEventListener('pointerlockchange', () => {
      if (!document.pointerLockElement && this.engaged) this.release();
    });
  }

  engage() {
    this.engaged = true;
    // Sem captura do ponteiro (navegador embutido, por exemplo) o jogo segue com o mouse solto.
    try { this.canvas.requestPointerLock()?.catch?.(() => {}); } catch { /* segue sem captura */ }
    this.onchange();
  }

  release() {
    if (!this.engaged) return;
    this.engaged = false; this.dropJump = true;
    this.keys.clear(); this.buttons = [false, false];
    this.dx = this.dy = 0; this.jumpPressed = this.use = this.grab = this.roar = this.dash = false; this.clicks = 0;
    if (document.pointerLockElement) document.exitPointerLock();
    this.onchange();
  }

  #key(e, down) {
    if (!this.engaged) return;
    if (e.code === 'Escape') { this.release(); return; }
    if (['Tab', 'Space', 'KeyE'].includes(e.code)) e.preventDefault();
    if (down && !e.repeat) {
      if (e.code === 'Space') this.jumpPressed = true;
      if (e.code === 'KeyE') this.use = true;
      if (e.code === 'KeyF') this.grab = true;
      if (e.code === 'KeyQ') this.roar = true;
      if (e.code === 'KeyR') this.dash = true;
      if (e.code === 'Tab') this.autoBhop = !this.autoBhop;
      this.onkey(e.code);
    }
    if (down) this.keys.add(e.code); else this.keys.delete(e.code);
  }

  #button(e, down) {
    if (e.button === 0) this.buttons[0] = down;
    else if (e.button === 2) this.buttons[1] = down;
    else return;
    if (down) this.clicks++;
    if (this.engaged) e.preventDefault();
  }

  #look(mx, my) {
    this.dx += mx; this.dy += my;
    const k = GAME.mouseSensitivity;
    this.yaw = wrapAngle(this.yaw - mx * k);
    this.pitch = clamp(this.pitch - my * k * (this.gripping() ? MOVEMENT.lookWhileGripping : 1), -1.5, 1.5);
  }

  /** Intenção de um passo de física. O arrasto acumulado vai inteiro para o primeiro passo do quadro. */
  sample() {
    const k = (c) => (this.keys.has(c) ? 1 : 0);
    const hand = (i) => ({ held: this.buttons[i], dragX: this.dx, dragY: this.dy });
    const out = {
      forward: k('KeyW') - k('KeyS'), strafe: k('KeyD') - k('KeyA'),
      yaw: this.yaw, pitch: this.pitch,
      jumpPressed: this.jumpPressed, jumpHeld: this.keys.has('Space'), autoBhop: this.autoBhop || this.dropJump, use: this.use,
      roar: this.roar, dash: this.dash, talk: this.talking,
      grab: this.grab, clicks: Math.min(3, this.clicks),                  // monstro agarra; presa se debate
      part: k('Digit1') ? 1 : k('Digit2') ? 2 : k('Digit3') ? 3 : 0,      // monstro com a presa na mão
      hands: [hand(0), hand(1)],
    };
    this.jumpPressed = this.use = this.grab = this.roar = this.dash = this.dropJump = false; this.clicks = 0;
    this.dx = this.dy = 0;
    return out;
  }
}
