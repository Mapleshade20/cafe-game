import Matter from 'matter-js';
import { describe, expect, it } from 'vitest';
import { BLENDER, FIELD, ITEM, QUEUE, ROUND, STAFF, THROW, ZONES } from './config';
import { Garden } from './garden';
import { computeTip, maxStarsAt, spawnIntervalAt, type Customer } from './customers';
import { Game } from './game';
import { makeItem, type Item } from './items';
import type { PlayerInput } from './players';
import { ANIMALS, blend, ingredientsOf, type Dish } from './recipes';
import { Bot, type Difficulty } from './ai';
import { GARDEN_NAMES, classicLevel, generateLevel, insideConvex, mulberry32, obstacleBounds, obstacleHull, rectDistance, type Level } from './level';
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

/** A generated level using the named garden template (first seed that draws it). */
function levelWithGarden(name: string): Level {
  for (let seed = 1; seed < 5000; seed++) {
    const level = generateLevel(seed);
    if (level.garden.name === name) return level;
  }
  throw new Error(`no seed draws ${name}`);
}

function clearFoam(game: Game): void {
  // Park them in the lower-left corner, away from P1's lanes and the staff slots.
  game.world.foams.forEach((f, i) => Matter.Body.setPosition(f, { x: 80 + i * 110, y: 600 }));
}

function pos(item: Item) {
  return item.body!.position;
}

/** The classic garden: a ribbon along the top wall, centered 94 px below it with a 96 px reach. */
const GARDEN = { top: FIELD.y, bottom: FIELD.y + 94 + 96 };

function expectOnLane(game: Game, c: Customer): void {
  const p = game.world.garden.lanes[c.dir].at(c.s);
  expect(c.x).toBeCloseTo(p.x, 6);
  expect(c.y).toBeCloseTo(p.y, 6);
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

  it('spits a product clear of a wall right in front of it instead of swallowing it again', () => {
    // A heavy block in the staff direction used to bounce the product straight back into the intake.
    const toStaff = Math.atan2(STAFF.slots[0].anchor.y - center.y, (STAFF.slots[0].anchor.x + STAFF.slots[1].anchor.x) / 2 - center.x);
    const wall = { kind: 'heavy' as const, x: center.x + Math.cos(toStaff) * 105, y: center.y + Math.sin(toStaff) * 105, w: 120, h: 40, angle: toStaff + Math.PI / 2 };
    const game = new Game(0, 'play', { ...classicLevel(), obstacles: [wall] });
    (game.customers as unknown as { spawnTimer: number }).spawnTimer = 1e9;
    const a = makeItem('potato', 'plain', 1);
    shootAtBlender(game, a, -Math.PI / 2);
    run(game, 0.4 + BLENDER.singleWaitSeconds + 6);
    const absorbs = game.drainEvents().filter((e) => e.type === 'absorb');
    expect(absorbs).toHaveLength(1);
    expect(game.blenders[0].contents).toEqual([]);
    expect(game.items.list).toEqual([a]);
    expect(a.stoppedAt).not.toBeNull();
    expect(Math.hypot(pos(a).x - center.x, pos(a).y - center.y)).toBeGreaterThan(radius + BLENDER.intakeMargin + ITEM.radius);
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
    game.items.add(item, { x: 640, y: GARDEN.bottom + 20 }, { x: 0, y: -10 });
    let minY = Infinity;
    for (let i = 0; i < 60; i++) {
      game.tick(DT, [IDLE, IDLE]);
      minY = Math.min(minY, pos(item).y);
    }
    expect(minY).toBeLessThan(GARDEN.top + ITEM.radius + 4);
  });

  it('a dish landing in the area draws only the animal that ordered it, who walks over and takes it', () => {
    const game = new Game(0, 'play');
    const [monkey, penguin] = lineUp(game, MONKEY_1, PENGUIN_1);
    const dish = dishAt(game, MONKEY_1, 900, GARDEN.top + 60);
    run(game, DT);
    expect(monkey.state).toBe('fetch');
    expect(penguin.state).toBe('queue');
    run(game, 5);
    expect(game.items.list).not.toContain(dish);
    expect(monkey).toMatchObject({ state: 'leaving', mood: 'happy', carrying: dish });
    expect(game.players[1].money).toBe(7.5); // 1-star, served with more than half patience left
    expect(game.players[1].serves).toBe(1);
    expect(penguin.state).toBe('queue');
    expectOnLane(game, penguin);
  });

  it('ignores wrong dishes in the area and matching dishes outside it', () => {
    const game = new Game(0, 'play');
    const [monkey] = lineUp(game, MONKEY_1);
    dishAt(game, PENGUIN_1, 640, GARDEN.top + 60);
    dishAt(game, MONKEY_1, 640, GARDEN.bottom + 30);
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
    const dish = dishAt(game, MONKEY_1, 1100, GARDEN.top + 60);
    run(game, 0.2);
    expect(monkey.state).toBe('fetch');
    Matter.Body.setPosition(dish.body!, { x: 1100, y: 420 });
    run(game, 1.5);
    expect(monkey.state).toBe('queue');
    expectOnLane(game, monkey);
    expect(game.items.list).toContain(dish);
  });

  it('when two animals want the same dish, only the nearer one goes for it', () => {
    const game = new Game(0, 'play');
    const [a, b] = lineUp(game, MONKEY_1, MONKEY_1);
    const nearB = b.x < a.x ? b.x : a.x;
    dishAt(game, MONKEY_1, nearB, GARDEN.top + 40);
    run(game, DT);
    const [near, far] = b.x < a.x ? [b, a] : [a, b];
    expect(near.state).toBe('fetch');
    expect(far.state).toBe('queue');
  });

  it('animals come in on both lanes, walk them toward the head of the line and keep their spacing', () => {
    const game = new Game(0, 'play');
    const garden = game.world.garden;
    let maxActive = 0;
    let minGap = Infinity;
    for (let i = 0; i < 60 * 40; i++) {
      game.tick(DT, [IDLE, IDLE]);
      for (const d of [1, -1] as const) {
        const ss = game.customers.list.filter((c) => c.state === 'queue' && c.dir === d).map((c) => c.s).sort((p, q) => p - q);
        for (let k = 1; k < ss.length; k++) minGap = Math.min(minGap, ss[k] - ss[k - 1]);
      }
      maxActive = Math.max(maxActive, game.customers.active.length);
    }
    expect(maxActive).toBeGreaterThanOrEqual(3);
    expect(maxActive).toBeLessThanOrEqual(QUEUE.max);
    expect(minGap).toBeGreaterThan(QUEUE.spacing - 2);
    const active = game.customers.active;
    // Spawns alternate lanes, so both are used and each animal stands on its own lane.
    expect(new Set(active.map((c) => c.dir)).size).toBe(2);
    for (const c of active) {
      expectOnLane(game, c);
      expect(c.s).toBeGreaterThan(0);
      expect(c.s).toBeLessThanOrEqual(garden.front[c.dir]);
    }
    // Classic lanes run straight along the top in opposite directions.
    expect(garden.lanes[1].at(0).x).toBeLessThan(FIELD.x);
    expect(garden.lanes[-1].at(0).x).toBeGreaterThan(FIELD.x + FIELD.w);
    expect(Math.max(...active.filter((c) => c.dir === 1).map((c) => c.s))).toBeGreaterThan(900);
  });

  it('on a winding lane, a served animal rejoins its lane and leaves through its exit', () => {
    // Sinkhole: in from the top, out through a burrow in the middle of the room.
    const level = levelWithGarden('Sinkhole');
    const game = new Game(0, 'play', level);
    const garden = game.world.garden;
    expect(garden.doors.some((d) => d.kind === 'burrow')).toBe(true);
    const [monkey] = lineUp(game, MONKEY_1);
    (game.customers as unknown as { spawnTimer: number }).spawnTimer = 1e9;
    for (let i = 0; i < 60 * 20 && monkey.s < garden.front[monkey.dir]; i++) game.tick(DT, [IDLE, IDLE]);
    expectOnLane(game, monkey);
    expect(monkey.s).toBeCloseTo(garden.front[monkey.dir], 0);
    // Deliver beside the lane, a little behind the animal.
    const lane = garden.lanes[monkey.dir];
    const spot = lane.at(monkey.s - 60);
    const t = lane.tangent(monkey.s - 60);
    const dish = dishAt(game, MONKEY_1, spot.x - t.y * 40, spot.y + t.x * 40);
    expect(garden.contains(pos(dish), 0, monkey.dir)).toBe(true);
    run(game, 3);
    expect(monkey).toMatchObject({ state: 'leaving', carrying: dish });
    run(game, 3);
    expect(game.customers.list).not.toContain(monkey);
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
    game.items.add(dish, { x: animal.x + 60, y: GARDEN.top + 60 }, { x: 0, y: 0 });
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
    const gardens = new Set<string>();
    const profiles = new Set<string>();
    const angles = new Set<number>();
    let moving = 0;
    for (const seed of seeds) {
      const level = generateLevel(seed);
      kinds.add(level.name.split(' ')[0]);
      gardens.add(level.garden.name);
      const garden = new Garden(level.garden);
      for (const s of STAFF.slots) expect(insideConvex(level.shape, s.anchor, 30)).toBe(true);
      for (const d of [1, -1] as const) {
        // Heads of the line stand inside the walls, with bubbles below the HUD.
        const head = garden.lanes[d].at(garden.front[d]);
        expect(insideConvex(level.shape, head, 30)).toBe(true);
        expect(head.y).toBeGreaterThan(FIELD.y + 99);
        expect(garden.front[d]).toBeGreaterThan(QUEUE.spacing + 120);
      }
      for (const door of garden.doors) {
        if (door.kind === 'burrow') expect(insideConvex(level.shape, door.at, 59)).toBe(true);
        // A gate sits on the outline: just inside one step back, outside one step on.
        else expect(insideConvex(level.shape, { x: door.at.x - door.out.x * 4, y: door.at.y - door.out.y * 4 })).toBe(true);
      }
      // The order area is mirror-symmetric.
      for (const p of garden.ribbons[1].points.filter((_, i) => i % 5 === 0)) {
        expect(garden.ribbons[-1].nearest({ x: 1280 - p.x, y: p.y }).d).toBeLessThan(1);
      }
      expect(level.zones.some((z) => z.kind === 'freeze')).toBe(true);
      expect(level.zones.some((z) => z.kind === 'grill')).toBe(true);
      expect(level.blenders.length).toBeGreaterThanOrEqual(1);
      if ([...level.zones, ...level.blenders].some((x) => x.track)) moving++;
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
      // Everything a station can sweep along its track, plus the obstacles.
      const sweep = (r: { x: number; y: number; w: number; h: number }, t?: { dx: number; dy: number }) => {
        const mx = Math.abs(t?.dx ?? 0);
        const my = Math.abs(t?.dy ?? 0);
        return { x: r.x - mx, y: r.y - my, w: r.w + 2 * mx, h: r.h + 2 * my, dx: t?.dx ?? 0 };
      };
      const boxes = [
        ...level.zones.map((z) => sweep(z.rect, z.track)),
        ...level.obstacles.map((o) => ({ ...obstacleBounds(o), dx: 0 })),
        ...level.blenders.map((b) => sweep({ x: b.x - level.blenderRadius, y: b.y - level.blenderRadius, w: level.blenderRadius * 2, h: level.blenderRadius * 2 }, b.track)),
      ];
      const ribbon = [...garden.ribbons[1].points, ...garden.ribbons[-1].points];
      for (const b of boxes) {
        // Nothing on the garden, and nothing inside the walls' 24 px margin.
        expect(Math.min(...ribbon.map((p) => rectDistance(b, p)))).toBeGreaterThan(garden.reach);
        for (const c of [{ x: b.x, y: b.y }, { x: b.x + b.w, y: b.y }, { x: b.x, y: b.y + b.h }, { x: b.x + b.w, y: b.y + b.h }]) {
          expect(insideConvex(level.shape, c, 23.99)).toBe(true);
        }
        // Mirror symmetry: every box has a twin reflected across the center line, moving mirrored.
        const mx = 2 * 640 - b.x - b.w;
        expect(boxes.some((o) => Math.abs(o.x - mx) < 0.01 && Math.abs(o.y - b.y) < 0.01 && o.w === b.w && o.dx === -b.dx)).toBe(true);
      }
      for (let i = 0; i < boxes.length; i++)
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i];
          const b = boxes[j];
          expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
        }
    }
    expect(kinds.size).toBeGreaterThanOrEqual(9);
    expect([...gardens].sort()).toEqual([...GARDEN_NAMES].sort());
    expect(moving).toBeGreaterThan(seeds.length * 0.15);
    expect(moving).toBeLessThan(seeds.length * 0.6);
    expect(profiles.size).toBe(4);
    expect(angles.size).toBeGreaterThan(4);
  });

  it('a sliding grill cooks a resting dish it passes over, and the aim preview follows a sliding blender', () => {
    const base = classicLevel();
    const track = { dx: 120, dy: 0, period: 4, phase: 0 };
    const level: Level = {
      ...base,
      zones: base.zones.map((z) => (z.kind === 'grill' ? { ...z, track } : z)),
      blenders: [{ ...base.blenders[0], track: { dx: 0, dy: -80, period: 4, phase: 0 } }],
    };
    const game = new Game(0, 'play', level);
    (game.customers as unknown as { spawnTimer: number }).spawnTimer = 1e9;
    const grill = ZONES.grill;
    const item = makeItem('potato', 'plain', 0);
    game.items.add(item, { x: grill.x + grill.w + 60, y: grill.y + grill.h / 2 }, { x: 0, y: 0 });
    run(game, 1);
    expect(item.temp).toBe('grilled');
    expect(pos(item).x).toBeCloseTo(grill.x + grill.w + 60);
    // A quarter period in, the blender sits 80 px higher: the preview and the hook see it there.
    const { center } = BLENDER;
    expect(pointBlocked(game.world, { x: center.x, y: center.y - 80 })).toBe(true);
    expect(pointBlocked(game.world, center)).toBe(false);
    const [, hit] = tracePath(game.world, { x: center.x - 200, y: center.y - 80 }, { x: 1, y: 0 }, 10, 0);
    expect(hit.x).toBeCloseTo(center.x - BLENDER.radius - ITEM.radius, 0);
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
