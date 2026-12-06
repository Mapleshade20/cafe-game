import Matter from 'matter-js';
import { BLENDER, ITEM, PHYSICS, QUEUE, STAFF, type Rect } from './config';
import { OBSTACLE, classicLevel, edgePlanes, type Level, type ObstacleKind, type ZoneKind } from './level';

const { Bodies, Body, Composite, Engine } = Matter;

export const CATEGORY = {
  item: 0x0001,
  wall: 0x0002, // outer walls + blender body: stop items and foam
  foam: 0x0004,
  foamOnlyWall: 0x0008, // invisible walls around staff slots and the queue strip (foam only)
  sensor: 0x0010,
};

export const MASK = {
  item: CATEGORY.item | CATEGORY.wall | CATEGORY.foam | CATEGORY.sensor,
  wall: CATEGORY.item | CATEGORY.foam,
  foam: CATEGORY.item | CATEGORY.wall | CATEGORY.foam | CATEGORY.foamOnlyWall,
  foamOnlyWall: CATEGORY.foam,
  sensor: CATEGORY.item,
};

export interface ObstacleBody {
  body: Matter.Body;
  kind: ObstacleKind;
  /** Hits left before a brittle block shatters (Infinity for the others). */
  hitsLeft: number;
}

export interface World {
  engine: Matter.Engine;
  level: Level;
  planes: ReturnType<typeof edgePlanes>;
  obstacles: ObstacleBody[];
  /** Live obstacle bodies (what the hook and aim preview test against). */
  foams: Matter.Body[];
  zones: { kind: ZoneKind; body: Matter.Body }[];
  blenderBodies: Matter.Body[];
  blenderIntakes: Matter.Body[];
}

export const ITEM_MASS = Math.PI * ITEM.radius * ITEM.radius * ITEM.density;

/** Re-applies per-kind weight/damping to live bodies (the tuning panel edits FOAM at runtime). */
export function applyFoamTuning(world: World): void {
  for (const o of world.obstacles) {
    const k = OBSTACLE[o.kind];
    Body.setMass(o.body, ITEM_MASS * k.massRatio);
    o.body.frictionAir = k.frictionAir;
  }
}

/** Takes a shattered block out of the world and out of every raycast. */
export function removeObstacle(world: World, body: Matter.Body): void {
  Composite.remove(world.engine.world, body);
  world.obstacles = world.obstacles.filter((o) => o.body !== body);
  world.foams = world.foams.filter((b) => b !== body);
}

function rectBody(r: Rect, options: Matter.IChamferableBodyDefinition): Matter.Body {
  return Bodies.rectangle(r.x + r.w / 2, r.y + r.h / 2, r.w, r.h, options);
}

export function createWorld(level: Level = classicLevel()): World {
  const engine = Engine.create({ gravity: { x: 0, y: 0, scale: 0 } });
  const t = PHYSICS.wallThickness;
  const wallOpts = {
    isStatic: true,
    // Matter uses the max of both bodies, so 0 here means "the item's own restitution decides".
    restitution: 0,
    friction: 0,
    collisionFilter: { category: CATEGORY.wall, mask: MASK.wall },
  };
  // One thick slab per polygon edge, pushed outward so its inner face lies on the edge.
  const planes = edgePlanes(level.shape);
  const walls = planes.map(({ n, a, b }) => {
    const len = Math.hypot(b.x - a.x, b.y - a.y) + 2 * t;
    const mx = (a.x + b.x) / 2 - (n.x * t) / 2;
    const my = (a.y + b.y) / 2 - (n.y * t) / 2;
    return Bodies.rectangle(mx, my, len, t, { ...wallOpts, angle: Math.atan2(b.y - a.y, b.x - a.x) });
  });

  const foamOnlyOpts = {
    isStatic: true,
    collisionFilter: { category: CATEGORY.foamOnlyWall, mask: MASK.foamOnlyWall },
  };
  const invisibleWalls = [QUEUE.rect, ...STAFF.slots.map((s) => s.rect)].map((r) => rectBody(r, foamOnlyOpts));

  const obstacles: ObstacleBody[] = level.obstacles.map((o) => ({
    kind: o.kind,
    hitsLeft: OBSTACLE[o.kind].hits ?? Infinity,
    body: Bodies.rectangle(o.x, o.y, o.w, o.h, {
      frictionAir: OBSTACLE[o.kind].frictionAir,
      restitution: OBSTACLE[o.kind].restitution,
      friction: 0,
      inertia: Infinity, // stays axis-aligned: simpler to read, and lets raycasts use AABBs
      chamfer: { radius: Math.min(8, o.h / 3) },
      collisionFilter: { category: CATEGORY.foam, mask: MASK.foam },
    }),
  }));

  const sensorOpts = {
    isStatic: true,
    isSensor: true,
    collisionFilter: { category: CATEGORY.sensor, mask: MASK.sensor },
  };
  const zones = level.zones.map((z) => ({ kind: z.kind, body: rectBody(z.rect, sensorOpts) }));

  const blenderBodies = level.blenders.map((c) => Bodies.circle(c.x, c.y, level.blenderRadius, wallOpts));
  const blenderIntakes = level.blenders.map((c) => Bodies.circle(c.x, c.y, level.blenderRadius + BLENDER.intakeMargin, sensorOpts));

  Composite.add(engine.world, [
    ...walls,
    ...invisibleWalls,
    ...obstacles.map((o) => o.body),
    ...zones.map((z) => z.body),
    ...blenderBodies,
    ...blenderIntakes,
  ]);

  const world: World = {
    engine,
    level,
    planes,
    obstacles,
    foams: obstacles.map((o) => o.body),
    zones,
    blenderBodies,
    blenderIntakes,
  };
  applyFoamTuning(world);
  return world;
}

export interface Vec {
  x: number;
  y: number;
}

interface RayHit {
  t: number;
  normal: Vec;
}

/** Where a unit ray enters an AABB, or null. Origin inside counts as no hit. */
function rayEnterBox(o: Vec, d: Vec, minX: number, minY: number, maxX: number, maxY: number): RayHit | null {
  let tMin = -Infinity;
  let tMax = Infinity;
  let normal: Vec = { x: 0, y: 0 };
  for (const axis of ['x', 'y'] as const) {
    const lo = axis === 'x' ? minX : minY;
    const hi = axis === 'x' ? maxX : maxY;
    if (Math.abs(d[axis]) < 1e-9) {
      if (o[axis] < lo || o[axis] > hi) return null;
      continue;
    }
    const t1 = (lo - o[axis]) / d[axis];
    const t2 = (hi - o[axis]) / d[axis];
    const near = Math.min(t1, t2);
    if (near > tMin) {
      tMin = near;
      const sign = d[axis] > 0 ? -1 : 1;
      normal = axis === 'x' ? { x: sign, y: 0 } : { x: 0, y: sign };
    }
    tMax = Math.min(tMax, Math.max(t1, t2));
  }
  if (tMax < tMin || tMin < 0) return null;
  return { t: tMin, normal };
}

function rayEnterCircle(o: Vec, d: Vec, c: Vec, r: number): RayHit | null {
  const fx = o.x - c.x;
  const fy = o.y - c.y;
  const b = fx * d.x + fy * d.y;
  const cc = fx * fx + fy * fy - r * r;
  if (cc < 0) return null; // inside
  const disc = b * b - cc;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  if (t < 0) return null;
  const hx = o.x + d.x * t - c.x;
  const hy = o.y + d.y * t - c.y;
  return { t, normal: { x: hx / r, y: hy / r } };
}

/** Where a unit ray from inside the field makes a circle of `radius` touch the outer wall. */
function rayExitField(world: World, o: Vec, d: Vec, radius: number): RayHit {
  let best: RayHit = { t: Infinity, normal: { x: 0, y: -1 } };
  for (const { n, c } of world.planes) {
    const nd = n.x * d.x + n.y * d.y;
    if (nd >= 0) continue; // moving away from (or along) this wall
    const t = (c + radius - (n.x * o.x + n.y * o.y)) / nd;
    if (t < best.t) best = { t: Math.max(0, t), normal: n };
  }
  return best;
}

/** First thing a thrown circle would bounce off: outer wall, foam block or blender shell. */
function castRay(world: World, o: Vec, d: Vec, radius: number): RayHit {
  let best = rayExitField(world, o, d, radius);
  for (const body of world.foams) {
    const b = body.bounds;
    const hit = rayEnterBox(o, d, b.min.x - radius, b.min.y - radius, b.max.x + radius, b.max.y + radius);
    if (hit && hit.t < best.t) best = hit;
  }
  for (const c of world.level.blenders) {
    const hit = rayEnterCircle(o, d, c, world.level.blenderRadius + radius);
    if (hit && hit.t < best.t) best = hit;
  }
  return best;
}

/**
 * Predicted path of a thrown item: straight segments with mirror bounces. Distance budget is the
 * exponential-damping reach (speed / frictionAir), scaled by restitution at each bounce.
 */
export function tracePath(world: World, from: Vec, dir: Vec, speed: number, bounces: number): Vec[] {
  const points = [from];
  let o = from;
  let d = dir;
  let budget = speed / ITEM.frictionAir;
  for (let i = 0; i <= bounces && budget > 1; i++) {
    const hit = castRay(world, o, d, ITEM.radius);
    if (hit.t >= budget) {
      points.push({ x: o.x + d.x * budget, y: o.y + d.y * budget });
      break;
    }
    o = { x: o.x + d.x * hit.t, y: o.y + d.y * hit.t };
    points.push(o);
    const dot = d.x * hit.normal.x + d.y * hit.normal.y;
    d = { x: d.x - 2 * dot * hit.normal.x, y: d.y - 2 * dot * hit.normal.y };
    // Nudge off the surface so the next cast doesn't re-hit at t = 0.
    o = { x: o.x + d.x * 0.5, y: o.y + d.y * 0.5 };
    budget = (budget - hit.t) * ITEM.restitution;
  }
  return points;
}

/** True if a point is inside something that stops the hook (walls, foam, blender). */
export function pointBlocked(world: World, p: Vec): boolean {
  if (world.planes.some(({ n, c }) => n.x * p.x + n.y * p.y < c)) return true;
  if (world.level.blenders.some((c) => Math.hypot(p.x - c.x, p.y - c.y) < world.level.blenderRadius)) return true;
  return world.foams.some((b) => Matter.Bounds.contains(b.bounds, p));
}
