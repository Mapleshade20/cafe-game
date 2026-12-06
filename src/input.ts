import type { PlayerInput } from './sim/players';

// Raw window listeners rather than Phaser's keyboard plugin: we need key *codes* (layout
// independent), taps shorter than one simulation tick, and one shared state across scene restarts.

export const KEYMAP = [
  { left: 'KeyA', right: 'KeyD', throw: 'KeyW', hook: 'KeyS', cycle: 'KeyQ' },
  { left: 'ArrowLeft', right: 'ArrowRight', throw: 'ArrowUp', hook: 'ArrowDown', cycle: 'Slash' },
] as const;

const GAME_KEYS = new Set<string>(['Space', 'Enter', 'Escape', 'KeyP', 'KeyH', 'KeyR', 'KeyM', ...KEYMAP.flatMap((k) => Object.values(k))]);

const held = new Set<string>();
/** Keys pressed since the last tick consumed them (edge-triggered actions). */
const pressed = new Set<string>();
const listeners = new Set<(code: string) => void>();

window.addEventListener('keydown', (e) => {
  if (!GAME_KEYS.has(e.code) && e.code !== 'Backquote') return;
  if (GAME_KEYS.has(e.code)) e.preventDefault();
  if (e.repeat) return;
  held.add(e.code);
  pressed.add(e.code);
  for (const fn of listeners) fn(e.code);
});
window.addEventListener('keyup', (e) => held.delete(e.code));
window.addEventListener('blur', () => held.clear());

/** Subscribe to key presses (screen-level actions like Space / R). Returns an unsubscribe. */
export function onKey(fn: (code: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function isHeld(code: string): boolean {
  return held.has(code);
}

/** Consumes this tick's presses. */
export function readInputs(): [PlayerInput, PlayerInput] {
  const inputs = KEYMAP.map((k) => ({
    turn: (held.has(k.right) ? 1 : 0) - (held.has(k.left) ? 1 : 0),
    // A tap shorter than one tick still registers as a (minimum-strength) throw.
    throwHeld: held.has(k.throw) || pressed.has(k.throw),
    hook: pressed.has(k.hook),
    cycle: pressed.has(k.cycle),
  })) as [PlayerInput, PlayerInput];
  pressed.clear();
  return inputs;
}
