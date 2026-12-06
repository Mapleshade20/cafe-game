import Matter from 'matter-js';
import { describe, expect, it } from 'vitest';
import { BLENDER, FIELD, ITEM, QUEUE, ROUND, STAFF, THROW, ZONES } from './config';
import { computeTip, maxStarsAt, spawnIntervalAt, type Customer } from './customers';
import { Game } from './game';
import { makeItem, type Item } from './items';
import type { PlayerInput } from './players';
import { ANIMALS, blend, ingredientsOf, type Dish } from './recipes';
import { Bot, type Difficulty } from './ai';
import { classicLevel, generateLevel, insideConvex, mulberry32, obstacleBounds, obstacleHull } from './level';
import { pointBlocked, tracePath } from './world';

const IDLE: PlayerInput = { turn: 0, throwHeld: false, hook: false, cycle: false };
const DT = 1 / 60;

function run(game: Game, seconds: number, inputs: [PlayerInput, PlayerInput] = [IDLE, IDLE]): void {
  for (let i = 0; i < Math.round(seconds / DT); i++) game.tick(DT, i === 0 ? inputs : [IDLE, IDLE]);
}

/** Holds P1's throw key for `seconds`, then releases. */
function chargeAndThrow(game: Game, seconds: number): Item {
  const hold: [PlayerInput, PlayerInput] = [{ ...IDLE, throwHeld: true }, IDLE];
  for (let i = 0; i < Math.max(1, Math.round(seconds / DT)); i++) game.tick(DT, hold);
  game.tick(DT, [IDLE, IDLE]);
  return game.items.list.at(-1)!;
}

/** A game in the play phase with no customers unless a test wants them. */
function quietGame(): Game {
  const game = new Game(0, 'play');
  (game.customers as unknown as { spawnTimer: number }).spawnTimer = 1e9;
  return game;
}

function clearFoam(game: Game): void {
  // Park them in the lower-left corner, away from P1's lanes and the staff slots.
  game.world.foams.forEach((f, i) => Matter.Body.setPosition(f, { x: 80 + i * 110, y: 600 }));
}

function pos(item: Item) {
  return item.body!.position;
}

describe('recipes', () => {
  it('blends order-independently and turns off-table combos into goop', () => {
    expect(blend('banana', 'grass')).toBe('greenShake');
    expect(blend('grass', 'banana')).toBe('greenShake');
    expect(blend('potato', 'potato')).toBe('potatoMash');
    expect(blend('greenShake', 'grass')).toBe('goop');
  });

  it('every menu dish has a recipe made of raw ingredients', () => {
    for (const animal of Object.values(ANIMALS)) {
      for (const d of animal.menu) {
        const parts = ingredientsOf(d.base);
        expect(parts.length).toBeGreaterThan(0);
        expect(parts.length === 1 ? parts[0] : blend(parts[0], parts[1])).toBe(d.base);
      }
    }
  });
});

describe('tips and pacing', () => {
  it('adds the fast bonus only above half patience and splits shared dishes', () => {
    expect(computeTip(1, 0.8, 0)).toEqual({ total: 7.5, fast: true, split: [7.5, 0] });
    expect(computeTip(2, 0.4, 1)).toEqual({ total: 10, fast: false, split: [0, 10] });
    expect(computeTip(3, 0.9, 'shared').split).toEqual([11.25, 11.25]);
  });

  it('unlocks stars at 30s / 70s and ramps spawn interval 8s → 5s', () => {
    expect([maxStarsAt(0), maxStarsAt(29.9), maxStarsAt(30), maxStarsAt(70)]).toEqual([1, 1, 2, 3]);
    expect(spawnIntervalAt(0)).toBe(8);
    expect(spawnIntervalAt(ROUND.seconds)).toBe(5);
  });

  it('rush hour speeds up incoming customers without waiting for the next spawn', () => {
    const activeAfter = (start: number) => {
      const game = new Game(0, 'play');
      game.elapsed = start;
      run(game, 3.1);
      return game.customers.active.length;
    };
    expect(activeAfter(80)).toBe(1);
    expect(activeAfter(89.9)).toBe(2); // the first customer started the timer before rush hour
  });
});

describe('charged throw', () => {
  it('a tap throws at min speed and a full charge at max speed', () => {
    const game = quietGame();
    const tap = chargeAndThrow(game, DT);
    expect(Matter.Body.getSpeed(tap.body!)).toBeCloseTo(THROW.minSpeed, 0);
    run(game, THROW.restockSeconds + 0.1);
    const full = chargeAndThrow(game, THROW.chargeSeconds + 0.2);
    expect(Matter.Body.getSpeed(full.body!)).toBeGreaterThan(THROW.maxSpeed * 0.9);
    expect(full.owner).toBe(0);
  });

  it('restocks the selected raw food only after the configured delay', () => {
    const game = quietGame();
    const p = game.players[1];
    run(game, DT, [IDLE, { ...IDLE, cycle: true }]); // grass → banana
    run(game, DT, [IDLE, { ...IDLE, throwHeld: true }]);
    run(game, DT);
    expect(p.hand).toBeNull();
    expect(game.items.list.at(-1)).toMatchObject({ base: 'banana', owner: 1 });
    run(game, THROW.restockSeconds - DT);
    expect(p.hand).toBeNull();
    run(game, 2 * DT);
    expect(p.hand).toMatchObject({ base: 'banana', temp: 'plain', owner: 1 });
  });

  it.each([
    ['a short straight shot', 0.1],
    ['a long shot that bounces off the top wall', 0.5],
  ])('the aim preview predicts where %s comes to rest', (_name, hold) => {
    const game = quietGame();
    clearFoam(game);
    const p = game.players[0];
    p.angle = -Math.PI / 2; // straight up the left side
    const holdTicks = Math.round(hold / DT);
    for (let i = 0; i < holdTicks; i++) game.tick(DT, [{ ...IDLE, throwHeld: true }, IDLE]);
    const path = tracePath(game.world, p.muzzle, p.dir, p.throwSpeed, THROW.previewBounces);
    const predicted = path[path.length - 1];
    game.tick(DT, [IDLE, IDLE]);
    const item = game.items.list.at(-1)!;
    run(game, 6);
    expect(item.stoppedAt).not.toBeNull();
    expect(Math.hypot(pos(item).x - predicted.x, pos(item).y - predicted.y)).toBeLessThan(30);
  });
});

describe('item lifetime', () => {
  it('a resting item blinks, then despawns after rest + blink seconds', () => {
    const game = quietGame();
    const item = makeItem('potato', 'plain', 0);
    game.items.add(item, { x: 640, y: 520 }, { x: 0, y: 0 });
    run(game, ITEM.restSeconds + 0.5);
    expect(game.items.blinkPhase(item, game.now)).not.toBeNull();
    expect(game.items.list).toContain(item);
    run(game, ITEM.blinkSeconds);
    expect(game.items.list).not.toContain(item);
  });

  it('caps the field at 40 items by removing the earliest-rested one', () => {
    const game = quietGame();
    const first = makeItem('grass', 'plain', 0);
    game.items.add(first, { x: 60, y: 200 }, { x: 0, y: 0 });
    run(game, 0.1);
    for (let i = 0; i < 40; i++) {
      game.items.add(makeItem('grass', 'plain', 0), { x: 80 + (i % 20) * 40, y: 570 + Math.floor(i / 20) * 36 }, { x: 0, y: 0 });
    }
    run(game, 0.1);
    expect(game.items.list.length).toBe(40);
    expect(game.items.list).not.toContain(first);
  });
});

describe('foam blocks', () => {
  it('a full-power hit shoves a foam block a short, visible distance, and it stays axis-aligned', () => {
    const game = quietGame();
    const foam = game.world.foams[0];
    const start = { ...foam.position };
    game.items.add(makeItem('potato', 'plain', 0), { x: start.x, y: start.y + 120 }, { x: 0, y: -THROW.maxSpeed });
    run(game, 3);
    const moved = start.y - foam.position.y;
    expect(moved).toBeGreaterThan(30);
    expect(moved).toBeLessThan(150);
    expect(foam.angle).toBe(0);
  });
});

describe('processing zones', () => {
  it('sliding through the grill then the freezer leaves the item iced (last zone wins)', () => {
    const game = quietGame();
    const item = makeItem('banana', 'plain', 0);
    const y = ZONES.grill.y + ZONES.grill.h / 2;
    game.items.add(item, { x: ZONES.grill.x + ZONES.grill.w + 40, y }, { x: -8, y: 0 });
    run(game, 0.3);
    expect(item.temp).toBe('grilled');
    Matter.Body.setPosition(item.body!, { x: ZONES.freeze.x - 40, y });
    Matter.Body.setVelocity(item.body!, { x: 8, y: 0 });
    run(game, 0.3);
    expect(item.temp).toBe('iced');
  });
});

describe('blender', () => {
  const { center, radius } = BLENDER;
  /** Launch an item at the blender from `angle` (radians, 0 = from the right). */
  function shootAtBlender(game: Game, item: Item, angle: number) {
    const dist = radius + 60;
    const from = { x: center.x + Math.cos(angle) * dist, y: center.y + Math.sin(angle) * dist };
    game.items.add(item, from, { x: -Math.cos(angle) * 6, y: -Math.sin(angle) * 6 });
  }

  it('accepts items from any open side and blends them into a shared, plain product slid toward the staff', () => {
    const game = quietGame();
    shootAtBlender(game, makeItem('grass', 'iced', 0), -Math.PI / 2); // from above
    shootAtBlender(game, makeItem('banana', 'grilled', 1), Math.PI / 2); // from below
    run(game, 0.4);
    expect(game.blenders[0].contents).toHaveLength(2);
    expect(game.items.list).toHaveLength(0);
    run(game, BLENDER.blendSeconds);
    expect(game.items.list).toHaveLength(1);
    const out = game.items.list[0];
    expect(out).toMatchObject({ base: 'greenShake', temp: 'plain', owner: 'shared' });
    run(game, 4);
    expect(out.stoppedAt).not.toBeNull();
    const staff = { x: (STAFF.slots[0].anchor.x + STAFF.slots[1].anchor.x) / 2, y: STAFF.slots[0].anchor.y };
    const fromBlender = Math.hypot(pos(out).x - center.x, pos(out).y - center.y);
    expect(fromBlender).toBeGreaterThan(radius + BLENDER.intakeMargin + 60);
    expect(Math.hypot(pos(out).x - staff.x, pos(out).y - staff.y)).toBeLessThan(Math.hypot(center.x - staff.x, center.y - staff.y));
  });

  it('a lone item is returned unchanged after 10s', () => {
    const game = quietGame();
    const a = makeItem('potato', 'grilled', 1);
    shootAtBlender(game, a, Math.PI);
    run(game, 0.4);
    expect(game.blenders[0].contents).toEqual([a]);
    run(game, BLENDER.singleWaitSeconds);
    expect(game.items.list).toEqual([a]);
    expect(a).toMatchObject({ base: 'potato', temp: 'grilled', owner: 1 });
  });

  it('bounces a third item off the shell while blending', () => {
    const game = quietGame();
    shootAtBlender(game, makeItem('grass', 'plain', 0), Math.PI);
    shootAtBlender(game, makeItem('grass', 'plain', 0), Math.PI / 2);
    run(game, 0.4);
    const third = makeItem('potato', 'plain', 1);
    shootAtBlender(game, third, -Math.PI / 2); // from above
    run(game, 0.5);
    expect(game.blenders[0].contents).not.toContain(third);
    expect(pos(third).y).toBeLessThan(center.y - radius);
  });
});

describe('hook', () => {
  it('pulls a resting item into the hand, takes ownership, then locks while holding a dish', () => {
    const game = quietGame();
    const p = game.players[0];
    const dish = makeItem('bananaMash', 'iced', 1);
    const d = p.dir;
    game.items.add(dish, { x: p.anchor.x + d.x * 300, y: p.anchor.y + d.y * 300 }, { x: 0, y: 0 });
    run(game, DT, [{ ...IDLE, hook: true }, IDLE]);
    expect(p.hook).not.toBeNull();
    run(game, 1);
    expect(p.hand).toBe(dish);
    expect(dish.owner).toBe(0);
    expect(game.drainEvents().find(e => e.type === 'hookCatch')).toMatchObject({ player: 0, stolen: true });
    expect(p.hookLocked).toBe(true);
    run(game, 1.2);
    run(game, DT, [{ ...IDLE, hook: true }, IDLE]);
    expect(p.hook).toBeNull();
  });

  it('has no length limit: reaches an item ~880px away in the far corner', () => {
    const game = quietGame();
    clearFoam(game);
    const p = game.players[0];
    p.angle = -0.71; // toward the top-right corner
    const d = p.dir;
    const far = makeItem('potato', 'grilled', 1);
    game.items.add(far, { x: p.anchor.x + d.x * 880, y: p.anchor.y + d.y * 880 }, { x: 0, y: 0 });
    run(game, DT, [{ ...IDLE, hook: true }, IDLE]);
    run(game, 2);
    expect(p.hand).toBe(far);
  });

  it('stops at a wall and comes back empty', () => {
    const game = quietGame();
    clearFoam(game);
    const p = game.players[0];
    p.angle = -Math.PI / 2;
    run(game, DT, [{ ...IDLE, hook: true }, IDLE]);
    let maxLen = 0;
    for (let i = 0; i < 90; i++) {
      game.tick(DT, [IDLE, IDLE]);
      maxLen = Math.max(maxLen, p.hook?.length ?? 0);
    }
    expect(maxLen).toBeGreaterThan(p.anchor.y - FIELD.y - 10);
    expect(maxLen).toBeLessThan(p.anchor.y - FIELD.y + 10);
    expect(p.hook).toBeNull();
    expect(p.hand?.base).toBe('grass');
  });

  it.each([0, 'shared'] as const)('does not announce a steal for owner %s', owner => {
    const game = quietGame();
    const p = game.players[0];
    game.items.add(makeItem('bananaMash', 'iced', owner), { x: p.anchor.x, y: p.anchor.y - 70 }, { x: 0, y: 0 });
    run(game, 0.5, [{ ...IDLE, hook: true }, IDLE]);
    expect(game.drainEvents().find(e => e.type === 'hookCatch')).toMatchObject({ stolen: false });
  });

  it('snatches an item that is still flying', () => {
    const game = quietGame();
    const p = game.players[0];
    const d = p.dir;
    const cross = { x: p.anchor.x + d.x * 360, y: p.anchor.y + d.y * 360 };
    const flying = makeItem('grass', 'grilled', 1);
    game.items.add(flying, { x: cross.x + 35, y: cross.y }, { x: -3, y: 0 });
    run(game, 0.15, [{ ...IDLE, hook: true }, IDLE]);
    run(game, 1.5);
    expect(p.hand).toBe(flying);
  });
});

describe('order area', () => {
  const MONKEY_1 = ANIMALS.monkey.menu[0]; // grilled banana
  const PENGUIN_1 = ANIMALS.penguin.menu[0]; // iced grass

  /** Runs until `n` animals are in line, then gives them known orders. */
  function lineUp(game: Game, ...dishes: Dish[]): Customer[] {
    for (let i = 0; i < 60 * 30 && game.customers.active.length < dishes.length; i++) game.tick(DT, [IDLE, IDLE]);
    const line = game.customers.active;
    expect(line).toHaveLength(dishes.length);
    line.forEach((c, i) => (c.dish = dishes[i]));
    return line;
  }

  function dishAt(game: Game, d: Dish, x: number, y: number, owner: 0 | 1 = 1): Item {
    const item = makeItem(d.base, d.temp, owner);
    game.items.add(item, { x, y }, { x: 0, y: 0 });
    return item;
  }

  it('has no collision: a throw flies straight through the area to the top wall', () => {
    const game = quietGame();
    const item = makeItem('grass', 'plain', 0);
    game.items.add(item, { x: 640, y: QUEUE.rect.y + QUEUE.rect.h + 20 }, { x: 0, y: -10 });
    let minY = Infinity;
    for (let i = 0; i < 60; i++) {
      game.tick(DT, [IDLE, IDLE]);
      minY = Math.min(minY, pos(item).y);
    }
    expect(minY).toBeLessThan(QUEUE.rect.y + ITEM.radius + 4);
  });

  it('a dish landing in the area draws only the animal that ordered it, who walks over and takes it', () => {
    const game = new Game(0, 'play');
    const [monkey, penguin] = lineUp(game, MONKEY_1, PENGUIN_1);
    const dish = dishAt(game, MONKEY_1, 900, QUEUE.rect.y + 60);
    run(game, DT);
    expect(monkey.state).toBe('fetch');
    expect(penguin.state).toBe('queue');
    run(game, 5);
    expect(game.items.list).not.toContain(dish);
    expect(monkey).toMatchObject({ state: 'leaving', mood: 'happy', carrying: dish });
    expect(game.players[1].money).toBe(7.5); // 1-star, served with more than half patience left
    expect(game.players[1].serves).toBe(1);
    expect(penguin.state).toBe('queue');
    expect(penguin.y).toBe(QUEUE.laneY[penguin.dir]);
  });

  it('ignores wrong dishes in the area and matching dishes outside it', () => {
    const game = new Game(0, 'play');
    const [monkey] = lineUp(game, MONKEY_1);
    dishAt(game, PENGUIN_1, 640, QUEUE.rect.y + 60);
    dishAt(game, MONKEY_1, 640, QUEUE.rect.y + QUEUE.rect.h + 60);
    run(game, 2);
    expect(monkey.state).toBe('queue');
    expect(game.players.map((p) => p.money)).toEqual([0, 0]);
  });

  it('switches mid-fetch to a closer delivery and frees the old dish for another customer', () => {
    const game = new Game(0, 'play');
    const [a, b] = lineUp(game, MONKEY_1, MONKEY_1);
    a.x = 300;
    b.x = 850;
    const far = dishAt(game, MONKEY_1, 520, a.y, 1);
    run(game, DT);
    expect(a.target).toBe(far);
    expect(b.target).toBeNull();
    game.drainEvents();

    const near = dishAt(game, MONKEY_1, 400, a.y, 0);
    run(game, DT);
    expect(a.target).toBe(near);
    expect(b.target).toBe(far);
    run(game, 0.6);
    expect(a.carrying).toBe(near);
    expect(b.target).toBe(far);
    expect(game.players.map((p) => p.serves)).toEqual([1, 0]);
    expect(game.drainEvents().filter((e) => e.type === 'claim')).toHaveLength(2);
  });

  it('announces rush once and doubles the actual shared payout including the speedy bonus', () => {
    const game = new Game(0, 'play');
    const [animal] = lineUp(game, MONKEY_1);
    animal.x = 640;
    game.elapsed = ROUND.seconds - ROUND.rushSeconds - DT / 2;
    expect(game.rushHour).toBe(false);
    const dish = makeItem(animal.dish.base, animal.dish.temp, 'shared');
    game.items.add(dish, { x: animal.x, y: animal.y }, { x: 0, y: 0 });
    run(game, 1);
    expect(game.rushHour).toBe(true);
    const events = game.drainEvents();
    expect(events.filter(e => e.type === 'rushHour')).toHaveLength(1);
    expect(events.find(e => e.type === 'serve')).toMatchObject({ tip: { total: 15, split: [7.5, 7.5] } });
    expect(game.players.map(p => p.money)).toEqual([7.5, 7.5]);
  });

  it('gives up and rejoins the line when the dish is knocked out of the area', () => {
    const game = new Game(0, 'play');
    const [monkey] = lineUp(game, MONKEY_1);
    const dish = dishAt(game, MONKEY_1, 1100, QUEUE.rect.y + 60);
    run(game, 0.2);
    expect(monkey.state).toBe('fetch');
    Matter.Body.setPosition(dish.body!, { x: 1100, y: 420 });
    run(game, 1.5);
    expect(monkey.state).toBe('queue');
    expect(monkey.y).toBe(QUEUE.laneY[monkey.dir]);
    expect(game.items.list).toContain(dish);
  });

  it('when two animals want the same dish, only the nearer one goes for it', () => {
    const game = new Game(0, 'play');
    const [a, b] = lineUp(game, MONKEY_1, MONKEY_1);
    const nearB = b.x < a.x ? b.x : a.x;
    dishAt(game, MONKEY_1, nearB, QUEUE.rect.y + 40);
    run(game, DT);
    const [near, far] = b.x < a.x ? [b, a] : [a, b];
    expect(near.state).toBe('fetch');
    expect(far.state).toBe('queue');
  });

  it('animals come in from both sides, walk their own lane toward the far end and keep their spacing', () => {
    const game = new Game(0, 'play');
    let maxActive = 0;
    let minGap = Infinity;
    for (let i = 0; i < 60 * 40; i++) {
      game.tick(DT, [IDLE, IDLE]);
      for (const d of [1, -1] as const) {
        const xs = game.customers.list.filter((c) => c.state === 'queue' && c.dir === d).map((c) => c.x).sort((p, q) => p - q);
        for (let k = 1; k < xs.length; k++) minGap = Math.min(minGap, xs[k] - xs[k - 1]);
      }
      maxActive = Math.max(maxActive, game.customers.active.length);
    }
    expect(maxActive).toBeGreaterThanOrEqual(3);
    expect(maxActive).toBeLessThanOrEqual(QUEUE.max);
    expect(minGap).toBeGreaterThan(QUEUE.spacing - 2);
    const active = game.customers.active;
    // Spawns alternate sides, so both lanes are used and each animal sits on its own lane.
    expect(new Set(active.map((c) => c.dir)).size).toBe(2);
    for (const c of active) {
      expect(c.y).toBe(QUEUE.laneY[c.dir]);
      expect((c.x - QUEUE.entranceX[c.dir]) * c.dir).toBeGreaterThan(0);
      expect((QUEUE.frontX[c.dir] - c.x) * c.dir).toBeGreaterThanOrEqual(0);
    }
    const leftToRight = active.filter((c) => c.dir === 1).map((c) => c.x);
    expect(Math.max(...leftToRight)).toBeGreaterThan(QUEUE.entranceX[1] + 900);
  });

  it('an animal that runs out of patience leaves and costs both players $3', () => {
    const game = new Game(0, 'play');
    const [c] = lineUp(game, MONKEY_1);
    run(game, c.patience + 0.1);
    expect(c).toMatchObject({ state: 'leaving', mood: 'angry' });
    expect(game.players.map((p) => p.money)).toEqual([-3, -3]);
  });

  it('round ends on the clock and swaps sides next round', () => {
    const game = quietGame();
    run(game, ROUND.seconds + 0.1);
    expect(game.screen).toBe('results');
    const next = new Game(1, 'play');
    expect(next.players[0].anchor.x).toBeGreaterThan(next.players[1].anchor.x);
  });
});

describe('events for the view', () => {
  const types = (game: Game) => game.drainEvents().map((e) => e.type);

  it('counts down 3, 2, 1 then GO, and ends with timeUp', () => {
    const game = new Game(0, 'countdown');
    const seen: string[] = [];
    for (let i = 0; i < 60 * 4; i++) {
      game.tick(DT, [IDLE, IDLE]);
      for (const e of game.drainEvents()) seen.push(e.type === 'countdown' ? String(e.n) : e.type);
    }
    expect(seen.filter((s) => s !== 'restock')).toEqual(['3', '2', '1', 'go']);
    game.elapsed = ROUND.seconds - DT / 2;
    game.tick(DT, [IDLE, IDLE]);
    expect(types(game)).toContain('timeUp');
  });

  it('a full-charge throw reports its power, then a wall hit with the impact speed', () => {
    const game = quietGame();
    clearFoam(game);
    const item = chargeAndThrow(game, THROW.chargeSeconds + 0.1);
    const thrown = game.drainEvents().find((e) => e.type === 'throw');
    expect(thrown).toMatchObject({ type: 'throw', player: 0, item, power: 1 });
    run(game, 1.5);
    const hit = game.drainEvents().find((e) => e.type === 'hit');
    expect(hit).toMatchObject({ type: 'hit', item, surface: 'wall' });
    expect(hit && hit.type === 'hit' && hit.speed).toBeGreaterThan(5);
  });

  it('two items in the blender: two absorbs, then a blended eject', () => {
    const game = quietGame();
    const { center, radius, intakeMargin } = BLENDER;
    for (const base of ['grass', 'banana'] as const) {
      game.items.add(makeItem(base, 'plain', 0), { x: center.x, y: center.y - radius - intakeMargin - ITEM.radius - 4 }, { x: 0, y: 4 });
      run(game, 0.5);
    }
    expect(types(game).filter((t) => t === 'absorb')).toHaveLength(2);
    run(game, BLENDER.blendSeconds + 0.1);
    const eject = game.drainEvents().find((e) => e.type === 'eject');
    expect(eject).toMatchObject({ type: 'eject', blended: true, item: { base: 'greenShake' } });
  });

  it('a served dish reports claim then serve, with the same tip that was paid', () => {
    const game = new Game(0, 'play');
    for (let i = 0; i < 60 * 30 && game.customers.active.length < 1; i++) game.tick(DT, [IDLE, IDLE]);
    const [animal] = game.customers.active;
    animal.dish = ANIMALS.monkey.menu[0];
    game.drainEvents();
    const dish = makeItem(animal.dish.base, animal.dish.temp, 0);
    game.items.add(dish, { x: animal.x + 60, y: QUEUE.rect.y + 60 }, { x: 0, y: 0 });
    run(game, 3);
    const events = game.drainEvents().filter((e) => e.type === 'claim' || e.type === 'serve');
    expect(events.map((e) => e.type)).toEqual(['claim', 'serve']);
    const serve = events[1];
    expect(serve.type === 'serve' && serve.tip.split[0]).toBe(game.players[0].money);
    expect(game.players[0].money).toBeGreaterThan(0);
  });

  it('a resting item that times out reports a despawn at its last position', () => {
    const game = quietGame();
    const item = makeItem('potato', 'plain', 1);
    game.items.add(item, { x: 640, y: 420 }, { x: 0, y: 0 });
    run(game, ITEM.restSeconds + ITEM.blinkSeconds + 0.2);
    const gone = game.drainEvents().find((e) => e.type === 'despawn');
    expect(gone).toMatchObject({ type: 'despawn', item, at: { x: 640, y: 420 } });
  });
});

describe('random levels', () => {
  const seeds = Array.from({ length: 200 }, (_, i) => i * 7919 + 1);

  it('every generated level is playable, mirror-symmetric and leaves the garden and stations clear', () => {
    const kinds = new Set<string>();
    const profiles = new Set<string>();
    const angles = new Set<number>();
    for (const seed of seeds) {
      const level = generateLevel(seed);
      kinds.add(level.name);
      const r = QUEUE.rect;
      for (const p of [{ x: r.x, y: r.y + r.h }, { x: r.x + r.w, y: r.y + r.h }]) expect(insideConvex(level.shape, p, -0.01)).toBe(true);
      for (const s of STAFF.slots) expect(insideConvex(level.shape, s.anchor, 30)).toBe(true);
      expect(level.zones.some((z) => z.kind === 'freeze')).toBe(true);
      expect(level.zones.some((z) => z.kind === 'grill')).toBe(true);
      expect(level.blenders.length).toBeGreaterThanOrEqual(1);
      for (const o of level.obstacles) {
        profiles.add(o.shape!);
        angles.add(Math.abs(o.angle!));
        const twin = level.obstacles.find(t => Math.abs(t.x + o.x - 1280) < 0.01 && t.y === o.y)!;
        expect(twin.kind).toBe(o.kind);
        const mirror = obstacleHull(twin);
        for (const p of obstacleHull(o)) {
          expect(mirror.some(q => Math.hypot(p.x + q.x, p.y - q.y) < 0.01)).toBe(true);
          expect(insideConvex(level.shape, { x: o.x + p.x, y: o.y + p.y }, 23.99)).toBe(true);
        }
      }
      const boxes = [
        ...level.zones.map((z) => z.rect),
        ...level.obstacles.map(obstacleBounds),
        ...level.blenders.map((b) => ({ x: b.x - level.blenderRadius, y: b.y - level.blenderRadius, w: level.blenderRadius * 2, h: level.blenderRadius * 2 })),
      ];
      for (const b of boxes) {
        expect(b.y).toBeGreaterThan(r.y + r.h); // nothing in the garden
        // Mirror symmetry: every box has a twin reflected across the center line.
        const mx = 2 * 640 - b.x - b.w;
        expect(boxes.some((o) => Math.abs(o.x - mx) < 0.01 && Math.abs(o.y - b.y) < 0.01 && o.w === b.w)).toBe(true);
      }
      for (let i = 0; i < boxes.length; i++)
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i];
          const b = boxes[j];
          expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
        }
    }
    expect(kinds.size).toBeGreaterThanOrEqual(4);
    expect(profiles.size).toBe(4);
    expect(angles.size).toBeGreaterThan(4);
  });

  it('the hook and aim preview follow a moved, tilted obstacle instead of its bounding box', () => {
    const obstacle = { kind: 'heavy' as const, x: 400, y: 400, w: 96, h: 20, angle: Math.PI / 4 };
    const game = new Game(0, 'play', { ...classicLevel(), obstacles: [obstacle], zones: [], blenders: [] });
    Matter.Body.setPosition(game.world.foams[0], { x: 640, y: 400 });
    expect(pointBlocked(game.world, { x: 400, y: 400 })).toBe(false);
    expect(pointBlocked(game.world, { x: 670, y: 430 })).toBe(true);
    expect(pointBlocked(game.world, { x: 610, y: 430 })).toBe(false);

    const from = { x: 640, y: 550 };
    const [, hit, reflected] = tracePath(game.world, from, { x: 0, y: -1 }, 10, 1);
    expect(hit.y).toBeCloseTo(400 + Math.SQRT2 * (10 + ITEM.radius));
    expect(reflected.x).toBeLessThan(hit.x - 100);
    expect(reflected.y).toBeCloseTo(hit.y);
    const item = makeItem('grass', 'plain', 0);
    game.items.add(item, from, { x: 0, y: -10 });
    for (let i = 0; i < 60; i++) {
      game.tick(DT, [IDLE, IDLE]);
      if (Matter.Body.getVelocity(item.body!).x < -1) break;
    }
    expect(Matter.Body.getVelocity(item.body!).x).toBeLessThan(-1);
    expect(Math.hypot(pos(item).x - hit.x, pos(item).y - hit.y)).toBeLessThan(10);
  });

  it('the aim preview still predicts bounces off slanted walls', () => {
    const level = { ...generateLevel(3), obstacles: [], blenders: [{ x: 640, y: 300 }], name: 'test' };
    level.shape = [
      { x: 16, y: 56 },
      { x: 1264, y: 56 },
      { x: 1264, y: 300 },
      { x: 1000, y: 704 },
      { x: 280, y: 704 },
      { x: 16, y: 300 },
    ];
    const game = new Game(0, 'play', level);
    (game.customers as unknown as { spawnTimer: number }).spawnTimer = 1e9;
    const p = game.players[0];
    p.angle = -Math.PI / 2 - 1.3; // nearly flat to the left, into the slanted lower-left wall
    const path = tracePath(game.world, p.muzzle, p.dir, 12, 2);
    const item = makeItem('grass', 'plain', 0);
    game.items.add(item, p.muzzle, { x: p.dir.x * 12, y: p.dir.y * 12 });
    run(game, 6);
    const end = path[path.length - 1];
    expect(path.length).toBeGreaterThan(2); // it really bounced
    expect(Math.hypot(pos(item).x - end.x, pos(item).y - end.y)).toBeLessThan(40);
  });

  it('a throw grazing a diamond tip reflects off its rounded food-radius offset', () => {
    const obstacle = { kind: 'heavy' as const, shape: 'diamond' as const, x: 640, y: 400, w: 100, h: 80 };
    const game = new Game(0, 'play', { ...classicLevel(), obstacles: [obstacle], blenders: [] });
    const tipY = obstacle.y - obstacle.h / 2;
    const y = tipY - ITEM.radius + 1;
    const [, contact, next] = tracePath(game.world, { x: 520, y }, { x: 1, y: 0 }, 8, 1);
    expect(contact.x).toBeCloseTo(640 - Math.sqrt(ITEM.radius ** 2 - (tipY - y) ** 2));
    expect(next.x).toBeGreaterThan(contact.x);
    expect(next.y).toBeLessThan(y);
  });

  it('a brittle block shatters on a real hit and stops blocking', () => {
    const level = { ...generateLevel(5), obstacles: [{ kind: 'brittle' as const, x: 640, y: 400, w: 50, h: 28 }], zones: [], blenders: [] };
    const game = new Game(0, 'play', level);
    (game.customers as unknown as { spawnTimer: number }).spawnTimer = 1e9;
    game.items.add(makeItem('potato', 'plain', 0), { x: 640, y: 600 }, { x: 0, y: -15 });
    run(game, 1);
    expect(game.drainEvents().some((e) => e.type === 'shatter')).toBe(true);
    expect(game.world.foams).toHaveLength(0);
  });
});

describe('bot', () => {
  it.each([
    { rush: true, behind: true, owner: 0, steal: true },
    { rush: false, behind: true, owner: 0, steal: false },
    { rush: true, behind: false, owner: 0, steal: false },
    { rush: true, behind: true, owner: 1, steal: false },
  ] as const)('races for a settled garden dish only as a comeback play: %o', ({ rush, behind, owner, steal }) => {
    const game = new Game(0, 'play');
    clearFoam(game);
    run(game, DT);
    const [c] = game.customers.active;
    c.dish = ANIMALS.monkey.menu[0];
    const rivalDish = makeItem(c.dish.base, c.dish.temp, owner);
    game.items.add(rivalDish, { x: game.players[1].anchor.x, y: c.y }, { x: 0, y: 0 });
    if (rush) game.elapsed = ROUND.seconds - ROUND.rushSeconds;
    game.players[0].money = behind ? 5 : 0;
    run(game, DT);
    expect(c.target).toBe(rivalDish);
    const bot = new Bot(game, 1, 'normal', mulberry32(1));
    for (let i = 0; i < 120; i++) game.tick(DT, [IDLE, bot.input(DT)]);
    const catches = game.drainEvents().filter(e => e.type === 'hookCatch');
    if (steal) expect(catches).toMatchObject([{ item: rivalDish, stolen: true }]);
    else {
      expect(catches).toEqual([]);
      expect(c.target).toBe(rivalDish);
    }
  });

  function play(d: Difficulty, seed: number): Game {
    // Compare the two bots on the same layout and customer draw, not two random menus.
    const game = new Game(0, 'play', generateLevel(seed), mulberry32(seed));
    const bot = new Bot(game, 1, d, mulberry32(seed));
    for (let i = 0; i < 60 * ROUND.seconds; i++) game.tick(DT, [IDLE, bot.input(DT)]);
    return game;
  }

  it('plays real rounds: normal sits between playable easy and challenging hard', () => {
    const seeds = [2, 3, 4, 5, 6, 7];
    const total = (d: Difficulty) => seeds.reduce((s, seed) => s + play(d, seed).players[1].serves, 0);
    const easy = total('easy');
    const normal = total('normal');
    const hard = total('hard');
    expect(easy).toBeGreaterThanOrEqual(seeds.length * 2);
    expect(normal).toBeGreaterThan(easy);
    expect(normal).toBeLessThan(hard);
    expect(hard).toBeGreaterThan(easy * 1.5);
  });
});
