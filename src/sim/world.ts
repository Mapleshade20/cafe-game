import Matter from 'matter-js';
import { BLENDER, FIELD, FOAM, ITEM, PHYSICS, QUEUE, STAFF, ZONES, type Rect } from './config';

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

export interface World {
  engine: Matter.Engine;
  foams: Matter.Body[];
  freezeSensor: Matter.Body;
  grillSensor: Matter.Body;
  blenderBody: Matter.Body;
  blenderIntake: Matter.Body;
}

export const ITEM_MASS = Math.PI * ITEM.radius * ITEM.radius * ITEM.density;

/** Re-applies FOAM weight/damping to live bodies (the tuning panel edits FOAM at runtime). */
export function applyFoamTuning(world: World): void {
  for (const body of world.foams) {
    Body.setMass(body, ITEM_MASS * FOAM.massRatio);
    body.frictionAir = FOAM.frictionAir;
  }
}

function rectBody(r: Rect, options: Matter.IChamferableBodyDefinition): Matter.Body {
  return Bodies.rectangle(r.x + r.w / 2, r.y + r.h / 2, r.w, r.h, options);
}

export function createWorld(): World {
  const engine = Engine.create({ gravity: { x: 0, y: 0, scale: 0 } });
  const t = PHYSICS.wallThickness;
  const wallOpts = {
    isStatic: true,
    // Matter uses the max of both bodies, so 0 here means "the item's own restitution decides".
    restitution: 0,
    friction: 0,
    collisionFilter: { category: CATEGORY.wall, mask: MASK.wall },
  };
  const { x, y, w, h } = FIELD;
  const walls = [
    rectBody({ x: x - t, y: y - t, w: w + 2 * t, h: t }, wallOpts),
    rectBody({ x: x - t, y: y + h, w: w + 2 * t, h: t }, wallOpts),
    rectBody({ x: x - t, y: y - t, w: t, h: h + 2 * t }, wallOpts),
    rectBody({ x: x + w, y: y - t, w: t, h: h + 2 * t }, wallOpts),
  ];

  const foamOnlyOpts = {
    isStatic: true,
    collisionFilter: { category: CATEGORY.foamOnlyWall, mask: MASK.foamOnlyWall },
  };
  const invisibleWalls = [QUEUE.rect, ...STAFF.slots.map((s) => s.rect)].map((r) => rectBody(r, foamOnlyOpts));

  const foams = FOAM.blocks.map((b) =>
    Bodies.rectangle(b.x, b.y, b.w, b.h, {
      frictionAir: FOAM.frictionAir,
      restitution: FOAM.restitution,
      friction: 0,
      inertia: Infinity, // stays axis-aligned: simpler to read, and lets raycasts use AABBs
      chamfer: { radius: 8 },
      collisionFilter: { category: CATEGORY.foam, mask: MASK.foam },
    }),
  );

  const sensorOpts = {
    isStatic: true,
    isSensor: true,
    collisionFilter: { category: CATEGORY.sensor, mask: MASK.sensor },
  };
  const freezeSensor = rectBody(ZONES.freeze, sensorOpts);
  const grillSensor = rectBody(ZONES.grill, sensorOpts);

  const { center, radius, intakeMargin } = BLENDER;
  const blenderBody = Bodies.circle(center.x, center.y, radius, wallOpts);
  const blenderIntake = Bodies.circle(center.x, center.y, radius + intakeMargin, sensorOpts);

  Composite.add(engine.world, [
    ...walls,
    ...invisibleWalls,
    ...foams,
    freezeSensor,
    grillSensor,
    blenderBody,
    blenderIntake,
  ]);

  const world = { engine, foams, freezeSensor, grillSensor, blenderBody, blenderIntake };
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
function rayExitField(o: Vec, d: Vec, radius: number): RayHit {
  const minX = FIELD.x + radius;
  const maxX = FIELD.x + FIELD.w - radius;
  const minY = FIELD.y + radius;
  const maxY = FIELD.y + FIELD.h - radius;
  const tx = d.x > 0 ? (maxX - o.x) / d.x : d.x < 0 ? (minX - o.x) / d.x : Infinity;
  const ty = d.y > 0 ? (maxY - o.y) / d.y : d.y < 0 ? (minY - o.y) / d.y : Infinity;
  if (tx < ty) return { t: Math.max(0, tx), normal: { x: d.x > 0 ? -1 : 1, y: 0 } };
  return { t: Math.max(0, ty), normal: { x: 0, y: d.y > 0 ? -1 : 1 } };
}

/** First thing a thrown circle would bounce off: outer wall, foam block or blender shell. */
function castRay(world: World, o: Vec, d: Vec, radius: number): RayHit {
  let best = rayExitField(o, d, radius);
  for (const body of world.foams) {
    const b = body.bounds;
    const hit = rayEnterBox(o, d, b.min.x - radius, b.min.y - radius, b.max.x + radius, b.max.y + radius);
    if (hit && hit.t < best.t) best = hit;
  }
  const hit = rayEnterCircle(o, d, BLENDER.center, BLENDER.radius + radius);
  if (hit && hit.t < best.t) best = hit;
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
  if (p.x < FIELD.x || p.x > FIELD.x + FIELD.w || p.y < FIELD.y || p.y > FIELD.y + FIELD.h) return true;
  if (Math.hypot(p.x - BLENDER.center.x, p.y - BLENDER.center.y) < BLENDER.radius) return true;
  return world.foams.some((b) => Matter.Bounds.contains(b.bounds, p));
}
