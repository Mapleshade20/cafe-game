import { CUSTOMER, FIELD, QUEUE, ROUND, type WalkDir } from './config';
import type { Garden } from './garden';
import type { Item, Owner } from './items';
import { ANIMALS, ANIMAL_KINDS, dishMatches, type AnimalKind, type Dish, type Stars } from './recipes';

/**
 * queue:   shuffling slowly along its lane toward the head of the line
 * fetch:   left the line to walk over and grab a matching dish on its ribbon
 * leaving: served (carrying the dish) or out of patience, following the lane to its exit
 */
export type CustomerState = 'queue' | 'fetch' | 'leaving';

export interface Customer {
  id: number;
  animal: AnimalKind;
  /** Which of the garden's two lanes this animal walks. */
  dir: WalkDir;
  /** Place in line: arc position along its lane. Frozen while fetching. */
  s: number;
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

  constructor(
    readonly garden: Garden,
    private rng: () => number = Math.random,
  ) {}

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
      const lane = this.garden.lanes[c.dir];
      if (c.state === 'leaving') {
        // Back onto the lane, then along it and out through its exit.
        c.s = Math.min(lane.length, c.s + QUEUE.leaveSpeed * dt);
        const p = lane.at(c.s);
        stepToward(c, p.x, p.y, QUEUE.leaveSpeed * 1.5 * dt);
        if (c.s >= lane.length && c.x === p.x && c.y === p.y) this.list.splice(this.list.indexOf(c), 1);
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
        // Stop short of the top wall so the head stays below the HUD.
        stepToward(c, p.x, Math.max(p.y, FIELD.y + 44), QUEUE.fetchSpeed * dt);
        if (Math.hypot(p.x - c.x, p.y - c.y) <= QUEUE.pickupRadius) {
          const item = c.target;
          this.leave(c, 'happy');
          c.carrying = item;
          events.onServe(c, item);
        }
        continue;
      }

      // In line: shuffle toward the head, keeping a gap behind whoever is ahead on this lane.
      const ahead = this.list
        .filter((o) => o !== c && o.state === 'queue' && o.dir === c.dir && isAhead(o, c))
        .reduce<Customer | null>((best, o) => (!best || o.s < best.s ? o : best), null);
      const goal = Math.min(this.garden.front[c.dir], ahead ? ahead.s - QUEUE.spacing : Infinity);
      const ds = goal - c.s;
      c.s += Math.sign(ds) * Math.min(Math.abs(ds), QUEUE.walkSpeed * dt);
      // Back from a fetch: walk to the spot in line first.
      const p = lane.at(c.s);
      stepToward(c, p.x, p.y, QUEUE.fetchSpeed * dt);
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
      if (!item.body || !this.garden.contains(item.body.position)) continue;
      const { x, y } = item.body.position;
      for (const c of active) {
        // Each animal only fetches from its own ribbon.
        if (!dishMatches(c.dish, item.base, item.temp) || !this.garden.contains(item.body.position, 0, c.dir)) continue;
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
    // Rejoin the lane level with where it stands, never back toward the entrance.
    c.s = Math.max(c.s, this.garden.lanes[c.dir].nearest(c).s);
    c.state = 'leaving';
    c.mood = mood;
    c.target = null;
  }

  private entranceClear(d: WalkDir): boolean {
    return !this.list.some((c) => c.state === 'queue' && c.dir === d && c.s < QUEUE.spacing);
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
    const start = this.garden.lanes[dir].at(0);
    this.list.push({
      id: nextId++,
      animal,
      dish,
      state: 'queue',
      mood: null,
      dir,
      s: 0,
      x: start.x,
      y: start.y,
      patience,
      patienceMax: patience,
      target: null,
      carrying: null,
    });
  }
}

/** Line order within one lane: further along it is ahead; ties go to whoever arrived first. */
function isAhead(o: Customer, c: Customer): boolean {
  return o.s > c.s || (o.s === c.s && o.id < c.id);
}
