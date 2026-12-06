import { AIM, BLENDER, FOAM, HOOK, ITEM, QUEUE, THROW } from './sim/config';
import feelDefaults from './sim/feel.json';
import type { Game } from './sim/game';
import { applyFoamTuning } from './sim/world';

// Live feel-tuning panel (toggle with `). Edits the config objects in place, so new bodies and
// later rounds pick the values up; `apply` pushes them onto bodies that already exist.

interface Param {
  label: string;
  target: Record<string, unknown>;
  key: string;
  min: number;
  max: number;
  step: number;
  apply?: (game: Game) => void;
}

function applyItemBodies(game: Game): void {
  for (const item of game.items.list) {
    item.body!.frictionAir = ITEM.frictionAir;
    item.body!.restitution = ITEM.restitution;
  }
}

const PARAMS: Param[] = [
  { label: 'Aim rotation (rad/s)', target: AIM, key: 'turnSpeed', min: 0.4, max: 6, step: 0.05 },
  { label: 'Animal fetch speed (px/s)', target: QUEUE, key: 'fetchSpeed', min: 50, max: 500, step: 5 },
  { label: 'Hay bale weight (× food)', target: FOAM, key: 'massRatio', min: 1, max: 30, step: 0.5, apply: (g) => applyFoamTuning(g.world) },
  { label: 'Hay bale slide damping', target: FOAM, key: 'frictionAir', min: 0.01, max: 0.3, step: 0.005, apply: (g) => applyFoamTuning(g.world) },
  { label: 'Food damping', target: ITEM, key: 'frictionAir', min: 0.005, max: 0.06, step: 0.001, apply: applyItemBodies },
  { label: 'Food bounciness', target: ITEM, key: 'restitution', min: 0.3, max: 1, step: 0.01, apply: applyItemBodies },
  { label: 'Food rest before blink (s)', target: ITEM, key: 'restSeconds', min: 1, max: 20, step: 0.5 },
  { label: 'Food blink before removal (s)', target: ITEM, key: 'blinkSeconds', min: 0.5, max: 5, step: 0.5 },
  { label: 'Tap throw speed', target: THROW, key: 'minSpeed', min: 2, max: 15, step: 0.1 },
  { label: 'Full-charge throw speed', target: THROW, key: 'maxSpeed', min: 10, max: ITEM.maxSpeed, step: 0.5 },
  { label: 'Charge time (s)', target: THROW, key: 'chargeSeconds', min: 0.2, max: 2, step: 0.05 },
  { label: 'Restock after throw (s)', target: THROW, key: 'restockSeconds', min: 0.2, max: 2, step: 0.05 },
  { label: 'Hook speed (px/s)', target: HOOK, key: 'speed', min: 500, max: 3000, step: 50 },
];

export function createTuningPanel(getGame: () => Game): { toggle(): void } {
  const defaults = PARAMS.map((p) => p.target[p.key] as number);
  const panel = document.createElement('div');
  panel.style.cssText =
    'position:fixed;top:12px;right:12px;z-index:10;display:none;width:300px;max-height:90vh;overflow:auto;padding:12px 14px;border-radius:12px;' +
    'background:rgba(251,249,244,.96);box-shadow:0 6px 24px rgba(0,0,0,.3);font:13px system-ui,sans-serif;color:#2b2a27';
  panel.innerHTML = '<div style="font-weight:800;margin-bottom:8px">Feel tuning <span style="font-weight:500;color:#6d6a62">(` to close)</span></div>';

  const readouts: HTMLSpanElement[] = [];
  const inputs: HTMLInputElement[] = [];
  PARAMS.forEach((p) => {
    const row = document.createElement('label');
    row.style.cssText = 'display:block;margin:6px 0';
    const head = document.createElement('div');
    head.style.cssText = 'display:flex;justify-content:space-between';
    const value = document.createElement('span');
    value.style.fontVariantNumeric = 'tabular-nums';
    head.append(p.label, value);
    const input = document.createElement('input');
    input.type = 'range';
    Object.assign(input, { min: p.min, max: p.max, step: p.step, value: String(p.target[p.key]) });
    input.style.width = '100%';
    input.addEventListener('input', () => {
      p.target[p.key] = Number(input.value);
      value.textContent = input.value;
      p.apply?.(getGame());
    });
    // Return keyboard focus to the game so arrow keys keep steering P2.
    input.addEventListener('change', () => input.blur());
    value.textContent = input.value;
    readouts.push(value);
    inputs.push(input);
    row.append(head, input);
    panel.append(row);
  });

  const buttons = document.createElement('div');
  buttons.style.cssText = 'display:flex;gap:8px;margin-top:10px';
  const button = (label: string, onClick: () => void) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'flex:1;padding:6px;border:1px solid #c2bfb2;border-radius:8px;background:#fff;cursor:pointer';
    b.addEventListener('click', () => {
      onClick();
      b.blur();
    });
    buttons.append(b);
    return b;
  };
  button('Reset', () => {
    PARAMS.forEach((p, i) => {
      p.target[p.key] = defaults[i];
      inputs[i].value = String(defaults[i]);
      readouts[i].textContent = inputs[i].value;
      p.apply?.(getGame());
    });
  });
  const copy = button('Copy values', () => {
    const groups: Record<keyof typeof feelDefaults, Record<string, unknown>> = { AIM, BLENDER, FOAM, HOOK, ITEM, QUEUE, THROW };
    const out = Object.fromEntries(Object.entries(feelDefaults).map(([name, defaults]) => [
      name, Object.fromEntries(Object.keys(defaults).map((k) => [k, groups[name as keyof typeof groups][k]])),
    ]));
    const json = JSON.stringify(out, null, 2);
    console.info(json);
    void navigator.clipboard?.writeText(json).then(() => {
      copy.textContent = 'Copied ✓';
      setTimeout(() => (copy.textContent = 'Copy values'), 1200);
    });
  });
  panel.append(buttons);
  document.body.append(panel);

  return {
    toggle() {
      panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
    },
  };
}
