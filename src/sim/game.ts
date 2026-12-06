import Matter from 'matter-js';
import { Blender } from './blender';
import { BLENDER, CUSTOMER, ITEM, PHYSICS, ROUND, STAFF } from './config';
import { computeTip, Customers, isRushHour, type Customer } from './customers';
import type { GameEvent, Surface } from './events';
import { ItemField, type Item, type PlayerId } from './items';
import { Player, type PlayerContext, type PlayerInput } from './players';
import { dishMatches, type Temp } from './recipes';
import { BRITTLE_MIN_SPEED, classicLevel, type Level } from './level';
import { createWorld, pointBlocked, removeObstacle, type World } from './world';

const { Engine, Events } = Matter;

export type Screen = 'title' | 'countdown' | 'play' | 'results';

/** One round of play plus the screen it's on. A fresh instance is built for every round. */
export class Game {
  readonly world: World;
  readonly items: ItemField;
  /** One Blender per level blender, same order as `world.level.blenders`. */
  readonly blenders: Blender[];
  readonly customers: Customers;
  readonly players: [Player, Player];
  /** Filled during `tick`, drained by the view (`drainEvents`). */
  events: GameEvent[] = [];

  screen: Screen;
  /** Seconds since the round's play phase started. */
  elapsed = 0;
  countdown: number = ROUND.countdownSeconds;
  /** Monotonic simulation clock (includes countdown), used for item rest timers. */
  now = 0;

  private deferred: (() => void)[] = [];
  private playerCtx: PlayerContext;

  constructor(
    readonly round: number,
    screen: Screen,
    level: Level = classicLevel(),
    orderRng: () => number = Math.random,
  ) {
    this.customers = new Customers(orderRng);
    this.screen = screen;
    this.world = createWorld(level);
    this.blenders = level.blenders.map(() => new Blender());
    this.items = new ItemField(this.world.engine);
    // Sides swap every round so neither player keeps the closer processing zone.
    const slots = round % 2 === 0 ? [0, 1] : [1, 0];
    this.players = [new Player(0, STAFF.slots[slots[0]].anchor), new Player(1, STAFF.slots[slots[1]].anchor)];

    this.playerCtx = {
      items: this.items,
      isBlocked: (p) => pointBlocked(this.world, p),
      onThrow: (p, item, power) =>
        this.emit({ type: 'throw', player: p.id, item, at: { ...item.body!.position }, power }),
      onHookFire: (p) => this.emit({ type: 'hookFire', player: p.id }),
      onHookCatch: (p, item, at) => this.emit({ type: 'hookCatch', player: p.id, item, stolen: item.owner === 1 - p.id, at }),
      onHookBlocked: (p, at) => this.emit({ type: 'hookBlocked', player: p.id, at }),
      onHookReturn: (p, caught) => this.emit({ type: 'hookReturn', player: p.id, caught }),
      onRestock: (p) => this.emit({ type: 'restock', player: p.id }),
      onCycle: (p) => this.emit({ type: 'cycle', player: p.id }),
    };

    Events.on(this.world.engine, 'collisionStart', (e) => {
      for (const pair of e.pairs) this.onContact(pair.bodyA, pair.bodyB, pair.collision.normal);
    });
  }

  get timeLeft(): number {
    return Math.max(0, ROUND.seconds - this.elapsed);
  }

  get rushHour(): boolean {
    return this.screen === 'play' && isRushHour(this.elapsed);
  }

  get winner(): PlayerId | null {
    const [a, b] = this.players;
    if (a.money === b.money) return null;
    return a.money > b.money ? 0 : 1;
  }

  /** The animal (if any) still waiting for exactly this item. */
  orderFor(item: Item): Customer | undefined {
    return this.customers.active.find((c) => dishMatches(c.dish, item.base, item.temp));
  }

  drainEvents(): GameEvent[] {
    const out = this.events;
    this.events = [];
    return out;
  }

  private emit(e: GameEvent): void {
    this.events.push(e);
  }

  tick(dt: number, inputs: [PlayerInput, PlayerInput]): void {
    if (this.screen === 'countdown') {
      const before = Math.ceil(this.countdown);
      if (before === ROUND.countdownSeconds && this.countdown === ROUND.countdownSeconds) {
        this.emit({ type: 'countdown', n: before });
      }
      this.countdown -= dt;
      if (this.countdown <= 0) {
        this.screen = 'play';
        this.emit({ type: 'go' });
      } else if (Math.ceil(this.countdown) !== before) {
        this.emit({ type: 'countdown', n: Math.ceil(this.countdown) });
      }
      return;
    }
    if (this.screen !== 'play') return;

    this.now += dt;
    const wasRush = this.rushHour;
    this.elapsed += dt;
    if (!wasRush && this.rushHour) this.emit({ type: 'rushHour' });

    this.players.forEach((p, i) => p.update(dt, inputs[i], this.playerCtx));

    const subMs = PHYSICS.stepMs / PHYSICS.substeps;
    for (let i = 0; i < PHYSICS.substeps; i++) {
      Engine.update(this.world.engine, subMs);
      this.flushDeferred();
    }
    for (const { item, at } of this.items.update(this.now)) this.emit({ type: 'despawn', item, at });

    this.blenders.forEach((blender, i) => {
      const wasBlending = blender.state === 'blending';
      const out = blender.update(dt);
      if (out) this.eject(i, out, wasBlending);
    });

    this.customers.update(dt, this.elapsed, this.items.list, {
      onClaim: (c, item) => this.emit({ type: 'claim', customer: c, item }),
      onServe: (c, item) => this.serve(item, c),
      onAngry: (c) => this.onAngry(c),
    });

    if (this.elapsed >= ROUND.seconds) {
      this.screen = 'results';
      this.emit({ type: 'timeUp' });
    }
  }

  private flushDeferred(): void {
    const jobs = this.deferred;
    this.deferred = [];
    for (const job of jobs) job();
  }

  private onContact(a: Matter.Body, b: Matter.Body, normal: Matter.Vector): void {
    const itemA = this.items.fromBody(a);
    const itemB = this.items.fromBody(b);
    const item = itemA ?? itemB;
    if (!item) return; // foam vs wall etc.
    const other = itemA ? b : a;
    const w = this.world;

    const zone = w.zones.find((z) => z.body === other);
    if (zone) return this.setTemp(item, zone.kind === 'freeze' ? 'iced' : 'grilled');
    const intake = w.blenderIntakes.indexOf(other);
    if (intake >= 0) {
      this.deferred.push(() => this.absorb(intake, item));
      return;
    }
    // collisionStart fires before the solver, so this is the impact speed.
    const speed = Matter.Body.getSpeed(item.body!);
    const obstacle = w.obstacles.find((o) => o.body === other);
    const surface: Surface = itemA && itemB ? 'item' : obstacle ? 'foam' : w.blenderBodies.includes(other) ? 'blender' : 'wall';
    const at = { ...item.body!.position };
    this.emit({ type: 'hit', item, at, normal: { x: normal.x, y: normal.y }, speed, surface, bodyId: other.id, obstacle: obstacle?.kind });
    if (obstacle && obstacle.kind === 'brittle' && speed >= BRITTLE_MIN_SPEED && --obstacle.hitsLeft <= 0) {
      this.deferred.push(() => {
        if (!w.obstacles.includes(obstacle)) return;
        const pos = { ...obstacle.body.position };
        removeObstacle(w, obstacle.body);
        this.emit({ type: 'shatter', bodyId: obstacle.body.id, at: pos });
      });
    }
  }

  private setTemp(item: Item, temp: Temp & ('iced' | 'grilled')): void {
    if (item.temp === temp) return;
    item.temp = temp;
    this.emit({ type: 'temp', item, temp, at: { ...item.body!.position } });
  }

  private absorb(index: number, item: Item): void {
    const blender = this.blenders[index];
    if (!item.body || !blender.canAccept) return; // full: the solid shell bounces it away
    const at = { ...item.body.position };
    this.items.remove(item);
    blender.insert(item);
    this.emit({ type: 'absorb', item, at, blender: index });
  }

  private eject(index: number, item: Item, blended: boolean): void {
    // Slide out toward the staff stations, starting just outside the intake ring so the product
    // isn't sucked straight back in.
    const center = this.world.level.blenders[index];
    const radius = this.world.level.blenderRadius;
    const { intakeMargin } = BLENDER;
    const [a, b] = STAFF.slots.map((s) => s.anchor);
    const dx = (a.x + b.x) / 2 - center.x;
    const dy = (a.y + b.y) / 2 - center.y;
    const len = Math.hypot(dx, dy);
    const off = radius + intakeMargin + ITEM.radius + 2;
    const pos = { x: center.x + (dx / len) * off, y: center.y + (dy / len) * off };
    this.items.add(item, pos, { x: (dx / len) * BLENDER.ejectSpeed, y: (dy / len) * BLENDER.ejectSpeed });
    this.emit({ type: 'eject', item, at: pos, blended, blender: index });
  }

  /** Called by the customer the moment it reaches the dish it walked over to. */
  private serve(item: Item, c: Customer): void {
    const tip = computeTip(c.dish.stars, this.customers.patienceFraction(c), item.owner, this.rushHour);
    const at = { ...item.body!.position };
    this.items.remove(item);
    tip.split.forEach((amount, id) => {
      if (amount <= 0) return;
      const p = this.players[id];
      p.money += amount;
      p.serves += 1;
    });
    this.emit({ type: 'serve', customer: c, item, tip, at });
  }

  private onAngry(c: Customer): void {
    for (const p of this.players) p.money -= CUSTOMER.angryPenalty;
    this.emit({ type: 'angry', customer: c });
  }
}
