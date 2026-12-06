import { AIM, BLENDER, ITEM, PLAYER, QUEUE, THROW } from './config';
import { inOrderArea, type Customer } from './customers';
import type { Game } from './game';
import { isRawPlain, type Item, type PlayerId } from './items';
import type { Player, PlayerInput } from './players';
import { ingredientsOf, isRawBase, type Base, type RawBase, type Temp } from './recipes';
import { pointBlocked, tracePath, type Vec } from './world';

export type Difficulty = 'easy' | 'normal' | 'hard';

interface Profile {
  /** Seconds of "thinking" between actions (reaction time). */
  think: number;
  /** Maximum error in the chosen angle (rad) and charge (0..1). */
  aimNoise: number;
  chargeNoise: number;
  /** Candidate throws per search (one charge per angle, not an angle × charge grid). */
  samples: number;
  blends: boolean;
}

export const PROFILES: Record<Difficulty, Profile> = {
  easy: { think: 2.8, aimNoise: 0.38, chargeNoise: 0.32, samples: 6, blends: false },
  normal: { think: 1.65, aimNoise: 0.19, chargeNoise: 0.2, samples: 14, blends: true },
  hard: { think: 0.75, aimNoise: 0.062, chargeNoise: 0.09, samples: 32, blends: true },
};

const AIM_CENTER = -Math.PI / 2;
const AIM_HALF = ((AIM.rangeDeg / 2) * Math.PI) / 180;
const CHARGES = [0.05, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95];

type Plan =
  | { kind: 'select'; base: RawBase; then: Plan }
  | { kind: 'throw'; angle: number; charge: number }
  | { kind: 'hook'; angle: number }
  | { kind: 'wait'; seconds: number };

type Goal =
  /** End in the garden with this temperature. */
  | { kind: 'serve'; temp: Temp }
  /** Get absorbed by this blender. */
  | { kind: 'blend'; blender: number };

/**
 * Drives one player through the same PlayerInput a human produces. It plans with the analytic
 * aim preview (`tracePath`), so it only knows what a human could see on screen.
 */
export class Bot {
  private plan: Plan | null = null;
  private cooldown = 0.6;
  private holding = false;
  private readonly p: Profile;

  constructor(
    private game: Game,
    readonly id: PlayerId,
    readonly difficulty: Difficulty,
    private rng: () => number = Math.random,
  ) {
    this.p = PROFILES[difficulty];
  }

  private get me(): Player {
    return this.game.players[this.id];
  }

  input(dt: number): PlayerInput {
    const idle: PlayerInput = { turn: 0, throwHeld: false, hook: false, cycle: false };
    const me = this.me;
    if (this.game.screen !== 'play' || me.hook) return idle;

    if (this.cooldown > 0) {
      this.cooldown -= dt;
      return idle;
    }
    this.plan ??= this.decide();
    const plan = this.plan;
    if (!plan) {
      this.cooldown = 0.3;
      return idle;
    }

    switch (plan.kind) {
      case 'wait':
        this.plan = null;
        this.cooldown = plan.seconds;
        return idle;
      case 'select':
        if (me.selected === plan.base || me.hand === null || !isRawPlain(me.hand)) {
          this.plan = plan.then;
          return idle;
        }
        return { ...idle, cycle: true };
      case 'hook': {
        const turn = steer(me.angle, plan.angle);
        if (turn !== 0) return { ...idle, turn };
        this.done();
        return { ...idle, hook: me.canHook };
      }
      case 'throw': {
        if (!me.hand) {
          this.done();
          return idle;
        }
        const turn = steer(me.angle, plan.angle);
        if (turn !== 0 && !this.holding) return { ...idle, turn };
        // Hold until the charge reaches the target, then release (throwHeld false).
        if (!this.holding || (me.charge ?? 0) < plan.charge) {
          this.holding = true;
          return { ...idle, throwHeld: true };
        }
        this.holding = false;
        this.done();
        return idle;
      }
    }
  }

  private done(): void {
    this.plan = null;
    this.cooldown = this.p.think * (this.game.rushHour ? 0.75 : 1) * (0.7 + this.rng() * 0.6);
  }

  // ------------------------------------------------------------------ decisions

  private decide(): Plan | null {
    const me = this.me;
    const g = this.game;
    const orders = g.customers.list.filter((c) => c.state === 'queue');
    const hand = me.hand;

    // A processed dish in hand must be thrown (the hook is locked): deliver it if anyone wants it.
    if (hand && !isRawPlain(hand)) {
      const c = orders.find((o) => o.dish.base === hand.base);
      const shot = c && this.findShot(hand, { kind: 'serve', temp: c.dish.temp });
      if (shot) return shot;
      // No delivery line in sight: lob it out of the way, toward the garden corners.
      return this.noisy({ kind: 'throw', angle: AIM_CENTER + (this.rng() < 0.5 ? -1 : 1) * AIM_HALF * 0.9, charge: 0.4 });
    }

    // Grab a useful dish lying on the field (e.g. fresh out of the blender).
    if (me.canHook && this.p.blends) {
      const hook = this.findHook(orders);
      if (hook) return hook;
    }
    // An empty-handed cook can read the restock countdown. Wake for the next
    // ingredient; bots that use the hook still check for dishes in the meantime.
    if (!hand) return { kind: 'wait', seconds: this.p.blends ? Math.min(me.restock, this.p.think) : me.restock };

    // In a rush, chase quick orders rather than always working on the priciest blend.
    const quick = g.rushHour || orders.some((c) => c.patience < 6) || this.rng() < 0.35;
    const candidates = orders.sort((a, b) => this.orderValue(b, quick) - this.orderValue(a, quick));
    for (const c of candidates) {
      const base = c.dish.base;
      if (isRawBase(base)) {
        const item = { ...hand, base } as Item;
        const shot = this.findShot(item, { kind: 'serve', temp: c.dish.temp });
        if (shot) return me.selected === base ? shot : { kind: 'select', base, then: shot };
        continue;
      }
      if (!this.p.blends) continue;
      const step = this.blendStep(base);
      if (step) return step;
    }
    // No preview lined up: try cooking the right ingredient by eye. Even a short
    // throw can leave a useful dish for a hook, rather than waiting for a perfect bank.
    const simple = candidates.find((c) => isRawBase(c.dish.base));
    if (simple && isRawBase(simple.dish.base)) {
      const zone = g.world.level.zones.find((z) => z.kind === (simple.dish.temp === 'iced' ? 'freeze' : 'grill'));
      if (zone) {
        const { x, y, w, h } = zone.rect;
        const angle = Math.atan2(y + h / 2 - me.anchor.y, x + w / 2 - me.anchor.x);
        const shot = this.noisy({ kind: 'throw', angle, charge: 0.45 + this.rng() * 0.45 });
        return me.selected === simple.dish.base ? shot : { kind: 'select', base: simple.dish.base, then: shot };
      }
    }
    return { kind: 'wait', seconds: this.p.think };
  }

  private orderValue(c: Customer, quick: boolean): number {
    const urgency = 1 - this.game.customers.patienceFraction(c);
    return (quick ? -2 : 2) * c.dish.stars + urgency;
  }

  /** Next ingredient for a blended dish: put it into a blender that can still make it. */
  private blendStep(base: Base): Plan | null {
    const parts = ingredientsOf(base);
    const g = this.game;
    for (let i = 0; i < g.blenders.length; i++) {
      const b = g.blenders[i];
      if (!b.canAccept) continue;
      const inside = b.contents.map((c) => c.base);
      const need = [...parts];
      if (!inside.every((x) => need.includes(x as RawBase) && need.splice(need.indexOf(x as RawBase), 1))) continue;
      const next = need[0];
      if (!next) continue;
      const item = { ...this.me.hand!, base: next } as Item;
      const shot = this.findShot(item, { kind: 'blend', blender: i });
      if (shot) return this.me.selected === next ? shot : { kind: 'select', base: next, then: shot };
    }
    return null;
  }

  private findHook(orders: Customer[]): Plan | null {
    const me = this.me;
    const rival = this.game.players[1 - this.id];
    const chaseSteal = this.game.rushHour && me.money < rival.money;
    for (const item of this.game.items.list) {
      const pos = item.body!.position;
      if (isRawPlain(item)) continue;
      // Only settled dishes: never yank back something still flying toward the garden.
      if (item.stoppedAt === null) continue;
      if (inOrderArea(pos)) {
        // Behind in the final rush: risk a hook racing the customer to a rival's delivery.
        if (!chaseSteal || item.owner !== rival.id || !this.game.customers.list.some((c) => c.target === item)) continue;
      } else if (!orders.some((c) => c.dish.base === item.base)) continue;
      const dx = pos.x - me.anchor.x;
      const dy = pos.y - me.anchor.y;
      const angle = Math.atan2(dy, dx);
      if (Math.abs(angleDiff(angle, AIM_CENTER)) > AIM_HALF) continue;
      if (!this.hookLineClear(item, angle, Math.hypot(dx, dy))) continue;
      return { kind: 'hook', angle };
    }
    return null;
  }

  private hookLineClear(target: Item, angle: number, dist: number): boolean {
    const a = this.me.anchor;
    const d = { x: Math.cos(angle), y: Math.sin(angle) };
    for (let s = 30; s < dist - ITEM.radius; s += 8) {
      const p = { x: a.x + d.x * s, y: a.y + d.y * s };
      if (pointBlocked(this.game.world, p)) return false;
      for (const other of this.game.items.list) {
        if (other === target) continue;
        const o = other.body!.position;
        if (Math.hypot(o.x - p.x, o.y - p.y) < ITEM.radius + 10) return false;
      }
    }
    return true;
  }

  /** Scan a handful of preview lines at guessed charges; take a plausible shot, not
   * the mathematical centre of a cluster of successful trajectories. */
  private findShot(item: Item, goal: Goal): Plan | null {
    const n = this.p.samples;
    const offset = this.rng();
    const start = Math.floor(this.rng() * n);
    for (let i = 0; i < n; i++) {
      const t = (((start + i) % n) + offset) / n;
      const angle = AIM_CENTER + (2 * t - 1) * AIM_HALF;
      const charge = CHARGES[Math.floor(this.rng() * CHARGES.length)];
      if (this.meets(item, goal, angle, charge)) return this.noisy({ kind: 'throw', angle, charge });
    }
    return null;
  }

  private noisy(plan: Plan & { kind: 'throw' }): Plan {
    const error = () => this.rng() * 2 - 1;
    const angle = clampAim(plan.angle + error() * this.p.aimNoise);
    const charge = Math.min(1, Math.max(0, plan.charge + error() * this.p.chargeNoise));
    return { kind: 'throw', angle, charge };
  }

  private meets(item: Item, goal: Goal, angle: number, charge: number): boolean {
    const me = this.me;
    const dir = { x: Math.cos(angle), y: Math.sin(angle) };
    const off = PLAYER.radius + ITEM.radius + 2; // same as Player.muzzle
    const muzzle = { x: me.anchor.x + dir.x * off, y: me.anchor.y + dir.y * off };
    const speed = THROW.minSpeed + (THROW.maxSpeed - THROW.minSpeed) * charge;
    const path = tracePath(this.game.world, muzzle, dir, speed, THROW.previewBounces);
    const level = this.game.world.level;
    const intake = level.blenderRadius + BLENDER.intakeMargin + ITEM.radius;

    let temp = item.temp;
    for (let k = 1; k < path.length; k++) {
      const a = path[k - 1];
      const b = path[k];
      // Passing a blender's intake ring swallows the item.
      const hitBlender = level.blenders.findIndex((c) => segDist(a, b, c) < intake + 4);
      if (hitBlender >= 0) return goal.kind === 'blend' && goal.blender === hitBlender && this.game.blenders[hitBlender].canAccept;
      // Zones crossed along the way, in order: the last one wins.
      const crossed = level.zones
        .map((z) => ({ z, t: segRectEntry(a, b, z.rect, ITEM.radius * 0.6) }))
        .filter((x) => x.t !== null)
        .sort((x, y) => x.t! - y.t!);
      for (const { z } of crossed) temp = z.kind === 'freeze' ? 'iced' : 'grilled';
    }
    if (goal.kind === 'blend') return false;
    const end = path[path.length - 1];
    const r = QUEUE.rect;
    return temp === goal.temp && end.y > r.y + 24 && end.y < r.y + r.h - 24 && end.x > r.x + 60 && end.x < r.x + r.w - 60;
  }
}

function steer(current: number, target: number): number {
  const d = angleDiff(target, current);
  // One tick of turning moves turnSpeed/60 rad, so anything finer would oscillate forever.
  return Math.abs(d) < (AIM.turnSpeed / 60) * 0.55 ? 0 : Math.sign(d);
}

function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

function clampAim(a: number): number {
  return Math.max(AIM_CENTER - AIM_HALF, Math.min(AIM_CENTER + AIM_HALF, a));
}

function segDist(a: Vec, b: Vec, p: Vec): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
}

/** Parameter (0..1) where segment ab first enters the rect grown by `pad`, or null. */
function segRectEntry(a: Vec, b: Vec, r: { x: number; y: number; w: number; h: number }, pad: number): number | null {
  let t0 = 0;
  let t1 = 1;
  const d = { x: b.x - a.x, y: b.y - a.y };
  for (const axis of ['x', 'y'] as const) {
    const lo = (axis === 'x' ? r.x : r.y) - pad;
    const hi = (axis === 'x' ? r.x + r.w : r.y + r.h) + pad;
    if (Math.abs(d[axis]) < 1e-9) {
      if (a[axis] < lo || a[axis] > hi) return null;
      continue;
    }
    let ta = (lo - a[axis]) / d[axis];
    let tb = (hi - a[axis]) / d[axis];
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta);
    t1 = Math.min(t1, tb);
    if (t0 > t1) return null;
  }
  return t0;
}
