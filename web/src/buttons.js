/*
 * The keyboard and game controllers, as one set of PS1 buttons (PAD, from scope.js).
 */
import { PAD } from './scope.js';

const KEYS = {
  arrowleft: PAD.LEFT, arrowright: PAD.RIGHT, arrowup: PAD.UP, arrowdown: PAD.DOWN,
  s: PAD.SQUARE, t: PAD.TRIANGLE, c: PAD.CIRCLE, x: PAD.CROSS,
  ' ': PAD.START, h: PAD.SELECT, p: PAD.L1, n: PAD.R1, j: PAD.L2, l: PAD.R2,
};

// in the order browsers use for a standard controller
const CONTROLLER = [
  PAD.CROSS, PAD.CIRCLE, PAD.SQUARE, PAD.TRIANGLE, PAD.L1, PAD.R1, PAD.L2, PAD.R2,
  PAD.SELECT, PAD.START, 0, 0, PAD.UP, PAD.DOWN, PAD.LEFT, PAD.RIGHT,
];

// these control the player. The rest go to the effects.
const PLAYER = [PAD.START, PAD.SELECT, PAD.L1, PAD.R1, PAD.L2, PAD.R2];

export class Buttons {
  /** onPress(button) runs when one of the player's buttons is pressed. */
  constructor(onPress) {
    this.onPress = onPress;
    this.held = new Set(); // keys being held
    this.tapped = 0; // pressed since the last read(), in case they've already been let go
    this.controllers = 0;
    addEventListener('keydown', (event) => this.keyDown(event));
    addEventListener('keyup', (event) => this.held.delete(event.key.toLowerCase()));
    addEventListener('blur', () => this.held.clear());
  }

  keyDown(event) {
    const key = event.key.toLowerCase();
    const button = KEYS[key];
    if (!button || event.metaKey || event.ctrlKey || event.altKey) return;
    // when you use Tab to reach a control, it keeps the keys it needs
    if (key.startsWith('arrow') && event.target.type === 'range') return;
    if (key === ' ' && event.target.closest('button, summary, [type=checkbox]')) return;
    event.preventDefault();
    if (event.repeat) return;
    this.held.add(key);
    // the player's buttons act straight away, because browsers only allow sound from a key press
    if (PLAYER.includes(button)) this.onPress(button);
    else this.tapped |= button;
  }

  /** The buttons held now. Call this once per frame. */
  read() {
    let controllers = 0;
    for (const controller of navigator.getGamepads?.() ?? []) {
      if (controller?.mapping !== 'standard') continue;
      CONTROLLER.forEach((button, i) => {
        if (controller.buttons[i]?.pressed) controllers |= button;
      });
    }
    const pressed = controllers & ~this.controllers;
    this.controllers = controllers;
    for (const button of PLAYER) if (pressed & button) this.onPress(button);

    let pad = controllers | this.tapped;
    this.tapped = 0;
    for (const key of this.held) pad |= KEYS[key];
    return pad;
  }
}
