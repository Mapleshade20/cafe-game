import { CUSTOMER, QUEUE, ROUND, type WalkDir } from './config';
import type { Item, Owner } from './items';
import { ANIMALS, ANIMAL_KINDS, dishMatches, type AnimalKind, type Dish, type Stars } from './recipes';
import type { Vec } from './world';

/**
 * queue:   shuffling slowly along the line toward the exit end
 * fetch:   left the line to walk over and grab a matching dish in the order area
 * leaving: served (carrying the dish) or out of patience, heading for the exit
 */
export type CustomerState = 'queue' | 'fetch' | 'leaving';

export interface Customer {
  id: number;
  animal: AnimalKind;
  /** Walking direction along the garden: 1 = left → right, -1 = right → left. */
  dir: WalkDir;
  dish: Dish;
  state: CustomerState;
  mood: 'happy' | 'angry' | null;
  x: number;
  y: number;
  patience: number;
  patienceMax: number;
  /** The dish this animal is walking toward while fetching. */
  target: Item | null;
  /** The dish it picked up, kept for drawing it on the way out. */
  carrying: Item | null;
}

export interface CustomerEvents {
  onClaim(c: Customer, item: Item): void;
  onServe(c: Customer, item: Item): void;
  onAngry(c: Customer): void;
}

export function maxStarsAt(elapsed: number): Stars {
  for (const [until, stars] of CUSTOMER.starSchedule) if (elapsed < until) return stars as Stars;
  return 3;
}

/** Linear ramp from start to end interval over the round. */
export function spawnIntervalAt(elapsed: number): number {
  const t = Math.min(1, Math.max(0, elapsed / ROUND.seconds));
  return CUSTOMER.spawnIntervalStart + (CUSTOMER.spawnIntervalEnd - CUSTOMER.spawnIntervalStart) * t;
}

export interface Tip {
  total: number;
  fast: boolean;
  /** Per-player share, indexed by player id. */
  split: [number, number];
}

export function isRushHour(elapsed: number): boolean {
  return elapsed >= ROUND.seconds - ROUND.rushSeconds;
}

export function computeTip(stars: Stars, patienceFraction: number, owner: Owner, rush = false): Tip {
  const fast = patienceFraction > CUSTOMER.fastThreshold;
  const total = CUSTOMER.tips[stars] * (fast ? 1 + CUSTOMER.fastBonus : 1) * (rush ? ROUND.rushTipMultiplier : 1);
  const split: [number, number] = owner === 'shared' ? [total / 2, total / 2] : owner === 0 ? [total, 0] : [0, total];
  return { total, fast, split };
}

export function inOrderArea(p: Vec): boolean {
  const r = QUEUE.rect;
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

function stepToward(c: Customer, tx: number, ty: number, maxStep: number): number {
  const dx = tx - c.x;
  const dy = ty - c.y;
  const d = Math.hypot(dx, dy);
  if (d <= maxStep) {
    c.x = tx;
    c.y = ty;
    return 0;
  }
  c.x += (dx / d) * maxStep;
  c.y += (dy / d) * maxStep;
  return d - maxStep;
}

let nextId = 1;

export class Customers {
  list: Customer[] = [];
  private spawnTimer = 0;
  private nextDir: WalkDir = 1;

  constructor(private rng: () => number = Math.random) {}

  get active(): Customer[] {
    return this.list.filter((c) => c.state !== 'leaving');
  }

  /** Remaining patience as 0..1. */
  patienceFraction(c: Customer): number {
    return c.patience / c.patienceMax;
  }

  /** `items` are the dishes currently on the field (rigid bodies). */
  update(dt: number, elapsed: number, items: Item[], events: CustomerEvents): void {
    this.spawnTimer -= dt * (isRushHour(elapsed) ? ROUND.rushSpawnRate : 1);
    const dir = this.spawnTimer <= 0 && this.active.length < QUEUE.max ? this.pickDir() : null;
    if (dir !== null) {
      this.spawn(elapsed, dir);
      this.spawnTimer = spawnIntervalAt(elapsed);
    }

    this.assignTargets(items, events);

    for (const c of [...this.list]) {
      if (c.state === 'leaving') {
        stepToward(c, QUEUE.exitX[c.dir], QUEUE.laneY[c.dir], QUEUE.leaveSpeed * dt);
        if ((c.x - QUEUE.exitX[c.dir]) * c.dir >= 0) this.list.splice(this.list.indexOf(c), 1);
        continue;
      }

      c.patience -= dt;
      if (c.patience <= 0) {
        this.leave(c, 'angry');
        events.onAngry(c);
        continue;
      }

      if (c.state === 'fetch' && c.target?.body) {
        const p = c.target.body.position;
        const r = QUEUE.rect;
        const tx = Math.min(Math.max(p.x, r.x + 20), r.x + r.w - 20);
        const ty = Math.min(Math.max(p.y, r.y + 44), r.y + r.h - 20);
        stepToward(c, tx, ty, QUEUE.fetchSpeed * dt);
        if (Math.hypot(p.x - c.x, p.y - c.y) <= QUEUE.pickupRadius) {
          const item = c.target;
          this.leave(c, 'happy');
          c.carrying = item;
          events.onServe(c, item);
        }
        continue;
      }

      // In line: shuffle toward the front, keeping a gap behind whoever is ahead in this lane.
      const d = c.dir;
      const ahead = this.list
        .filter((o) => o !== c && o.state === 'queue' && o.dir === d && isAhead(o, c))
        .reduce<Customer | null>((best, o) => (!best || o.x * d < best.x * d ? o : best), null);
      // Positions measured along the walking direction, so one rule serves both lanes.
      const goal = Math.min(QUEUE.frontX[d] * d, ahead ? ahead.x * d - QUEUE.spacing : Infinity);
      const dx = goal * d - c.x;
      c.x += Math.sign(dx) * Math.min(Math.abs(dx), QUEUE.walkSpeed * dt);
      const dy = QUEUE.laneY[d] - c.y;
      c.y += Math.sign(dy) * Math.min(Math.abs(dy), QUEUE.fetchSpeed * dt);
    }
  }

  clear(): void {
    this.list = [];
    this.spawnTimer = 0;
  }

  /** Re-match closest pairs first every tick, so a better delivery can intercept a fetch. */
  private assignTargets(items: Item[], events: CustomerEvents): void {
    const active = this.active;
    const pairs: { c: Customer; item: Item; distanceSq: number }[] = [];
    for (const item of items) {
      if (!item.body || !inOrderArea(item.body.position)) continue;
      const { x, y } = item.body.position;
      for (const c of active) {
        if (!dishMatches(c.dish, item.base, item.temp)) continue;
        pairs.push({ c, item, distanceSq: (c.x - x) ** 2 + (c.y - y) ** 2 });
      }
    }
    // At equal distances keep an existing claim instead of announcing a gratuitous swap.
    pairs.sort((a, b) => a.distanceSq - b.distanceSq || Number(b.c.target === b.item) - Number(a.c.target === a.item));
    const targets = new Map<Customer, Item>();
    const claimed = new Set<Item>();
    for (const { c, item } of pairs) {
      if (targets.has(c) || claimed.has(item)) continue;
      targets.set(c, item);
      claimed.add(item);
    }
    for (const c of active) {
      const target = targets.get(c) ?? null;
      if (target === c.target) continue;
      c.target = target;
      c.state = target ? 'fetch' : 'queue';
      if (target) events.onClaim(c, target);
    }
  }

  private leave(c: Customer, mood: 'happy' | 'angry'): void {
    c.state = 'leaving';
    c.mood = mood;
    c.target = null;
  }

  private entranceClear(d: WalkDir): boolean {
    return !this.list.some((c) => c.state === 'queue' && c.dir === d && (c.x - QUEUE.entranceX[d]) * d < QUEUE.spacing);
  }

  /** Alternate sides; if the preferred entrance is crowded, use the other one. */
  private pickDir(): WalkDir | null {
    const order: WalkDir[] = this.nextDir === 1 ? [1, -1] : [-1, 1];
    return order.find((d) => this.entranceClear(d)) ?? null;
  }

  private spawn(elapsed: number, dir: WalkDir): void {
    this.nextDir = dir === 1 ? -1 : 1;
    const animal = ANIMAL_KINDS[Math.floor(this.rng() * ANIMAL_KINDS.length)];
    const maxStars = maxStarsAt(elapsed);
    const menu = ANIMALS[animal].menu.filter((d) => d.stars <= maxStars);
    const dish = menu[Math.floor(this.rng() * menu.length)];
    const patience = CUSTOMER.patienceSeconds[dish.stars];
    this.list.push({
      id: nextId++,
      animal,
      dish,
      state: 'queue',
      mood: null,
      dir,
      x: QUEUE.entranceX[dir],
      y: QUEUE.laneY[dir],
      patience,
      patienceMax: patience,
      target: null,
      carrying: null,
    });
  }
}

/** Line order within one lane: further along the walking direction is ahead; ties go to whoever arrived first. */
function isAhead(o: Customer, c: Customer): boolean {
  return o.x * c.dir > c.x * c.dir || (o.x === c.x && o.id < c.id);
}
