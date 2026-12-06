import Matter from 'matter-js';
import { BLENDER, ITEM, PHYSICS, STAFF, type Rect } from './config';
import { Garden } from './garden';
import { OBSTACLE, classicLevel, edgePlanes, obstacleHull, trackOffset, type Level, type ObstacleKind, type ZoneKind } from './level';

const { Bodies, Body, Composite, Engine } = Matter;

export const CATEGORY = {
  item: 0x0001,
  wall: 0x0002, // outer walls + blender body: stop items and foam
  foam: 0x0004,
  foamOnlyWall: 0x0008, // invisible walls around staff slots and the garden ribbons (foam only)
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
  /** Fixed orientation: only subtract the body's live translation for local ray tests. */
  faces: ReturnType<typeof edgePlanes>;
  kind: ObstacleKind;
  /** Hits left before a brittle block shatters (Infinity for the others). */
  hitsLeft: number;
}

export interface World {
  engine: Matter.Engine;
  level: Level;
  planes: ReturnType<typeof edgePlanes>;
  garden: Garden;
  obstacles: ObstacleBody[];
  /** Live obstacle bodies (what the hook and aim preview test against). */
  foams: Matter.Body[];
  /** `rect` is the live position: zones on a track slide around their level rect. */
  zones: { kind: ZoneKind; body: Matter.Body; rect: Rect }[];
  /** Live blender centers, same order as `level.blenders`. */
  blenderCenters: Vec[];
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
  const garden = new Garden(level.garden);
  const invisibleWalls = [...STAFF.slots.map((s) => rectBody(s.rect, foamOnlyOpts)), ...ribbonWalls(garden, foamOnlyOpts)];

  const obstacles: ObstacleBody[] = level.obstacles.map((o) => {
    const hull = obstacleHull(o);
    const body = Bodies.fromVertices(o.x, o.y, [hull], {
      frictionAir: OBSTACLE[o.kind].frictionAir,
      restitution: OBSTACLE[o.kind].restitution,
      friction: 0,
      inertia: Infinity,
      collisionFilter: { category: CATEGORY.foam, mask: MASK.foam },
    });
    return { kind: o.kind, hitsLeft: OBSTACLE[o.kind].hits ?? Infinity, body, faces: edgePlanes(hull) };
  });

  const sensorOpts = {
    isStatic: true,
    isSensor: true,
    collisionFilter: { category: CATEGORY.sensor, mask: MASK.sensor },
  };
  const zones = level.zones.map((z) => ({ kind: z.kind, body: rectBody(z.rect, sensorOpts), rect: { ...z.rect } }));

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
    garden,
    obstacles,
    foams: obstacles.map((o) => o.body),
    zones,
    blenderCenters: level.blenders.map((c) => ({ x: c.x, y: c.y })),
    blenderBodies,
    blenderIntakes,
  };
  applyFoamTuning(world);
  return world;
}

/** Capsule chain over each ribbon so pushed obstacles can't slide into the order area. */
function ribbonWalls(garden: Garden, options: Matter.IChamferableBodyDefinition): Matter.Body[] {
  const ribbons = garden.ribbons[1] === garden.ribbons[-1] ? [garden.ribbons[1]] : [garden.ribbons[1], garden.ribbons[-1]];
  const r = garden.reach;
  const bodies: Matter.Body[] = [];
  for (const path of ribbons) {
    const n = Math.max(1, Math.ceil(path.length / 40));
    let a = path.at(0);
    bodies.push(Bodies.circle(a.x, a.y, r, options));
    for (let i = 1; i <= n; i++) {
      const b = path.at((path.length * i) / n);
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      bodies.push(Bodies.rectangle((a.x + b.x) / 2, (a.y + b.y) / 2, len, r * 2, { ...options, angle: Math.atan2(b.y - a.y, b.x - a.x) }));
      bodies.push(Bodies.circle(b.x, b.y, r, options));
      a = b;
    }
  }
  return bodies;
}

/** Slides stations that have a track to where they are at sim time `t`. */
export function moveStations(world: World, t: number): void {
  const { level } = world;
  level.zones.forEach((z, i) => {
    if (!z.track) return;
    const o = trackOffset(z.track, t);
    const live = world.zones[i];
    live.rect = { ...z.rect, x: z.rect.x + o.x, y: z.rect.y + o.y };
    Body.setPosition(live.body, { x: live.rect.x + live.rect.w / 2, y: live.rect.y + live.rect.h / 2 });
  });
  level.blenders.forEach((c, i) => {
    if (!c.track) return;
    const o = trackOffset(c.track, t);
    const p = { x: c.x + o.x, y: c.y + o.y };
    world.blenderCenters[i] = p;
    Body.setPosition(world.blenderBodies[i], p);
    Body.setPosition(world.blenderIntakes[i], p);
  });
}

export interface Vec {
  x: number;
  y: number;
}

interface RayHit {
  t: number;
  normal: Vec;
}

/** Sweep a food circle against the flat faces and rounded corners of the expanded hull. */
function rayObstacle(o: Vec, d: Vec, obstacle: ObstacleBody, r: number, limit: number): RayHit | null {
  const { bounds, position } = obstacle.body;
  const ex = o.x + d.x * limit, ey = o.y + d.y * limit;
  if (Math.max(o.x, ex) < bounds.min.x - r || Math.min(o.x, ex) > bounds.max.x + r ||
      Math.max(o.y, ey) < bounds.min.y - r || Math.min(o.y, ey) > bounds.max.y + r) return null;
  const p = { x: o.x - position.x, y: o.y - position.y };
  for (const { n, c, a, b } of obstacle.faces) {
    const toward = d.x * n.x + d.y * n.y;
    if (toward <= 1e-9) continue;
    const t = (c - r - p.x * n.x - p.y * n.y) / toward;
    if (t < 0 || t > limit) continue;
    const dx = b.x - a.x, dy = b.y - a.y;
    const along = (p.x + d.x * t - a.x) * dx + (p.y + d.y * t - a.y) * dy;
    if (along >= 0 && along <= dx * dx + dy * dy) return { t, normal: n };
  }
  let best: RayHit | null = null;
  for (const { a } of obstacle.faces) {
    const hit = rayEnterCircle(p, d, a, r);
    if (hit && hit.t <= limit && (!best || hit.t < best.t)) best = hit;
  }
  return best;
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
  for (const obstacle of world.obstacles) {
    const hit = rayObstacle(o, d, obstacle, radius, best.t);
    if (hit && hit.t < best.t) best = hit;
  }
  for (const c of world.blenderCenters) {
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
  if (world.blenderCenters.some((c) => Math.hypot(p.x - c.x, p.y - c.y) < world.level.blenderRadius)) return true;
  return world.foams.some((b) => Matter.Bounds.contains(b.bounds, p) && Matter.Vertices.contains(b.vertices, p));
}
