import { AIM, HOOK, ITEM, PLAYER, THROW } from './config';
import { isRawPlain, makeItem, type Item, type ItemField, type PlayerId } from './items';
import { RAW_BASES, type RawBase } from './recipes';
import type { Vec } from './world';

export interface Hook {
  angle: number;
  length: number;
  phase: 'out' | 'back';
  item: Item | null;
}

export interface PlayerInput {
  turn: number; // -1, 0, 1
  throwHeld: boolean; // level: hold to charge, release to throw
  hook: boolean; // edge-triggered
  cycle: boolean; // edge-triggered
}

export interface PlayerContext {
  items: ItemField;
  isBlocked(p: Vec): boolean;
  /** `power` is the 0..1 charge the item left with. */
  onThrow(player: Player, item: Item, power: number): void;
  onHookFire(player: Player): void;
  onHookCatch(player: Player, item: Item, at: Vec): void;
  onHookBlocked(player: Player, at: Vec): void;
  onHookReturn(player: Player, caught: boolean): void;
  onRestock(player: Player): void;
  onCycle(player: Player): void;
}

const AIM_CENTER = -Math.PI / 2; // straight up, into the field
const AIM_HALF = ((AIM.rangeDeg / 2) * Math.PI) / 180;

export class Player {
  angle: number;
  selected: RawBase = 'grass';
  hand: Item | null;
  restock = 0;
  hook: Hook | null = null;
  hookCooldown = 0;
  /** 0..1 while the throw key is held with something in hand, null otherwise. */
  charge: number | null = null;
  money = 0;
  serves = 0;

  constructor(
    readonly id: PlayerId,
    readonly anchor: Vec,
  ) {
    this.angle = AIM_CENTER;
    this.hand = makeItem(this.selected, 'plain', id);
  }

  get dir(): Vec {
    return { x: Math.cos(this.angle), y: Math.sin(this.angle) };
  }

  /** Where a thrown item starts: just outside the player's circle. */
  get muzzle(): Vec {
    const d = this.dir;
    const off = PLAYER.radius + ITEM.radius + 2;
    return { x: this.anchor.x + d.x * off, y: this.anchor.y + d.y * off };
  }

  /** Holding a processed dish locks the hook so one stray press can't drop it. */
  get hookLocked(): boolean {
    return this.hand !== null && !isRawPlain(this.hand);
  }

  get canHook(): boolean {
    return !this.hook && this.hookCooldown <= 0 && !this.hookLocked;
  }

  /** Launch speed for the current charge (tap strength when not charging). */
  get throwSpeed(): number {
    return THROW.minSpeed + (THROW.maxSpeed - THROW.minSpeed) * (this.charge ?? 0);
  }

  hookTip(): Vec | null {
    if (!this.hook) return null;
    const { angle, length } = this.hook;
    return { x: this.anchor.x + Math.cos(angle) * length, y: this.anchor.y + Math.sin(angle) * length };
  }

  update(dt: number, input: PlayerInput, ctx: PlayerContext): void {
    this.angle = clamp(this.angle + input.turn * AIM.turnSpeed * dt, AIM_CENTER - AIM_HALF, AIM_CENTER + AIM_HALF);

    if (input.cycle && this.cycleRaw()) ctx.onCycle(this);

    if (this.hand === null && this.restock > 0) {
      this.restock -= dt;
      if (this.restock <= 0) {
        this.hand = makeItem(this.selected, 'plain', this.id);
        ctx.onRestock(this);
      }
    }

    if (this.hook) this.updateHook(dt, ctx);
    else if (this.hookCooldown > 0) this.hookCooldown -= dt;

    if (input.hook && this.canHook) {
      this.charge = null;
      this.hook = { angle: this.angle, length: PLAYER.radius, phase: 'out', item: null };
      ctx.onHookFire(this);
      return;
    }

    const canThrow = !this.hook && this.hand !== null;
    if (input.throwHeld && canThrow) {
      this.charge = Math.min(1, (this.charge ?? 0) + dt / THROW.chargeSeconds);
    } else if (!input.throwHeld && this.charge !== null && canThrow) {
      this.release(ctx);
    } else if (!canThrow) {
      this.charge = null;
    }
  }

  private release(ctx: PlayerContext): void {
    const item = this.hand!;
    item.owner = this.id;
    const d = this.dir;
    const speed = this.throwSpeed;
    const power = this.charge ?? 0;
    ctx.items.add(item, this.muzzle, { x: d.x * speed, y: d.y * speed });
    this.hand = null;
    this.charge = null;
    this.restock = THROW.restockSeconds;
    ctx.onThrow(this, item, power);
  }

  /** Returns false when a processed dish is in hand (it can't be swapped away). */
  private cycleRaw(): boolean {
    const next = RAW_BASES[(RAW_BASES.indexOf(this.selected) + 1) % RAW_BASES.length];
    if (this.hand === null) {
      this.selected = next; // applies to the pending restock
    } else if (isRawPlain(this.hand)) {
      this.selected = next;
      this.hand = makeItem(next, 'plain', this.id);
    } else {
      return false;
    }
    return true;
  }

  private updateHook(dt: number, ctx: PlayerContext): void {
    const hook = this.hook!;
    if (hook.phase === 'out') {
      const target = hook.length + HOOK.speed * dt;
      // Sweep in small steps so fast hooks can't skip over items or thin foam.
      while (hook.length < target) {
        hook.length = Math.min(hook.length + HOOK.sampleStep, target);
        const tip = this.hookTip()!;
        const caught = nearestItem(ctx.items.list, tip, ITEM.radius + HOOK.tipRadius);
        if (caught) {
          ctx.items.remove(caught);
          hook.item = caught;
          hook.phase = 'back';
          ctx.onHookCatch(this, caught, tip);
          return;
        }
        if (ctx.isBlocked(tip)) {
          hook.phase = 'back';
          ctx.onHookBlocked(this, tip);
          return;
        }
      }
      return;
    }

    hook.length -= HOOK.speed * dt;
    if (hook.length > PLAYER.radius) return;
    if (hook.item) {
      // Whatever raw item was in hand goes back to the infinite stock.
      hook.item.owner = this.id;
      this.hand = hook.item;
      this.restock = 0;
    }
    this.hook = null;
    this.hookCooldown = HOOK.cooldownSeconds;
    ctx.onHookReturn(this, hook.item !== null);
  }
}

function nearestItem(items: Item[], p: Vec, reach: number): Item | null {
  let best: Item | null = null;
  let bestD = reach;
  for (const item of items) {
    const b = item.body!;
    const d = Math.hypot(b.position.x - p.x, b.position.y - p.y);
    if (d <= bestD) {
      bestD = d;
      best = item;
    }
  }
  return best;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
