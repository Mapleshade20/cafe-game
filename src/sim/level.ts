import { BLENDER, FIELD, FOAM, QUEUE, ZONES, type Rect } from './config';
import type { Vec } from './world';

export type ObstacleKind = 'light' | 'foam' | 'heavy' | 'brittle';
export type ZoneKind = 'freeze' | 'grill';
export type ObstacleShape = 'bar' | 'diamond' | 'hex' | 'octagon';

export interface Obstacle {
  kind: ObstacleKind;
  /** Center, unrotated dimensions and fixed orientation (radians). */
  x: number;
  y: number;
  w: number;
  h: number;
  shape?: ObstacleShape;
  angle?: number;
}

// Centrally symmetric convex profiles: Matter's center of mass is the layout/sprite origin.
const PROFILES: Record<ObstacleShape, number[][]> = {
  bar: [[-1,-1],[1,-1],[1,1],[-1,1]],
  diamond: [[0,-1],[1,0],[0,1],[-1,0]],
  hex: [[-0.55,-1],[0.55,-1],[1,0],[0.55,1],[-0.55,1],[-1,0]],
  octagon: [[-0.42,-1],[0.42,-1],[1,-0.42],[1,0.42],[0.42,1],[-0.42,1],[-1,0.42],[-1,-0.42]],
};

/** Rotated vertices relative to the center, shared by placement, physics and pixel art. */
export function obstacleHull(o: Obstacle): Vec[] {
  const c = Math.cos(o.angle ?? 0), s = Math.sin(o.angle ?? 0);
  return PROFILES[o.shape ?? 'bar'].map(([u, v]) => {
    const x = u * o.w / 2, y = v * o.h / 2;
    return { x: x * c - y * s, y: x * s + y * c };
  });
}

export function obstacleBounds(o: Obstacle): Rect {
  const hull = obstacleHull(o);
  const hw = Math.max(...hull.map(p => p.x)), hh = Math.max(...hull.map(p => p.y));
  return { x: o.x - hw, y: o.y - hh, w: hw * 2, h: hh * 2 };
}

export interface Zone {
  kind: ZoneKind;
  rect: Rect;
}

export interface Level {
  name: string;
  /** Convex field outline, in order. The garden band (QUEUE.rect) is always fully inside it. */
  shape: Vec[];
  zones: Zone[];
  blenders: Vec[];
  blenderRadius: number;
  obstacles: Obstacle[];
}

/**
 * Per-kind physics, as a multiple of one food item's mass. `foam` reads FOAM so the tuning panel
 * keeps working; `brittle` shatters after `hits` real impacts.
 */
export const OBSTACLE: Record<ObstacleKind, { massRatio: number; frictionAir: number; restitution: number; hits?: number }> = {
  light: { massRatio: 1.5, frictionAir: 0.05, restitution: 0.5 },
  get foam() {
    return { massRatio: FOAM.massRatio, frictionAir: FOAM.frictionAir, restitution: FOAM.restitution };
  },
  heavy: { massRatio: 60, frictionAir: 0.3, restitution: 0.1 },
  brittle: { massRatio: 5, frictionAir: 0.12, restitution: 0.2, hits: 1 },
};

/** Minimum impact speed (px per 1/60 s) that counts as a hit on a brittle block. */
export const BRITTLE_MIN_SPEED = 4;

const L = FIELD.x;
const R = FIELD.x + FIELD.w;
const T = FIELD.y;
const B = FIELD.y + FIELD.h;
const GARDEN_BOTTOM = QUEUE.rect.y + QUEUE.rect.h;
/** Both staff rugs must fit on the bottom edge. */
const MIN_BOTTOM_HALF = 350;

function rectShape(): Vec[] {
  return [
    { x: L, y: T },
    { x: R, y: T },
    { x: R, y: B },
    { x: L, y: B },
  ];
}

/** The hand-tuned MVP layout; tests run on this so their geometry stays fixed. */
export function classicLevel(): Level {
  return {
    name: 'Classic',
    shape: rectShape(),
    zones: [
      { kind: 'freeze', rect: { ...ZONES.freeze } },
      { kind: 'grill', rect: { ...ZONES.grill } },
    ],
    blenders: [{ ...BLENDER.center }],
    blenderRadius: BLENDER.radius,
    obstacles: FOAM.blocks.map((b) => ({ kind: 'foam' as const, ...b })),
  };
}

/** Small deterministic PRNG so a level can be replayed from its seed. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CX = (L + R) / 2;

/**
 * Random, mirror-symmetric level: symmetric so neither side is favoured (sides also swap every
 * round). Stations and obstacles are kept small relative to the field so most of it stays open
 * for bank shots.
 */
export function generateLevel(seed: number): Level {
  const rng = mulberry32(seed);
  const between = (a: number, b: number) => a + (b - a) * rng();
  const pick = <T>(xs: T[]): T => xs[Math.floor(rng() * xs.length)];

  const shapeKind = pick(['Box', 'Bowl', 'Funnel', 'Shield', 'Hexagon']);
  const half = CX - L;
  let shape: Vec[];
  if (shapeKind === 'Box') {
    shape = rectShape();
  } else {
    // Sides drop straight to `knee`, then slant in to a narrower bottom edge.
    const knee = shapeKind === 'Funnel' ? GARDEN_BOTTOM : shapeKind === 'Bowl' ? between(420, 560) : shapeKind === 'Shield' ? between(300, 380) : between(360, 440);
    const bottomHalf = shapeKind === 'Bowl' ? between(440, 520) : between(MIN_BOTTOM_HALF, 420);
    shape = [
      { x: L, y: T },
      { x: R, y: T },
      { x: R, y: knee },
      { x: CX + bottomHalf, y: B },
      { x: CX - bottomHalf, y: B },
      { x: L, y: knee },
    ];
    if (shapeKind === 'Hexagon') {
      // Pinch the bottom corners a second time for a rounder, six-plus-sided room.
      const mid = (knee + B) / 2;
      const midHalf = Math.min(half, bottomHalf + (half - bottomHalf) * 0.75);
      shape.splice(3, 0, { x: CX + midHalf, y: mid });
      shape.splice(shape.length - 1, 0, { x: CX - midHalf, y: mid });
    }
  }

  const inside = (p: Vec, margin: number) => insideConvex(shape, p, margin);
  // Keep-out in front of the staff: nothing may block the players' own throwing lanes.
  const placed: Rect[] = [{ x: CX - 280, y: B - 230, w: 560, h: 230 }];
  const free = (r: Rect, pad: number) =>
    placed.every((o) => r.x + r.w + pad < o.x || o.x + o.w + pad < r.x || r.y + r.h + pad < o.y || o.y + o.h + pad < r.y);
  const corners = (r: Rect) => [
    { x: r.x, y: r.y },
    { x: r.x + r.w, y: r.y },
    { x: r.x, y: r.y + r.h },
    { x: r.x + r.w, y: r.y + r.h },
  ];
  const yMin = GARDEN_BOTTOM + 40;
  const yMax = B - 150; // keep the lane in front of the staff clear
  /** Try to place a mirrored pair (or a single on-axis piece); returns the left rect. */
  const place = (w: number, h: number, onAxis: boolean, pad = 36): Rect | null => {
    for (let tries = 0; tries < 60; tries++) {
      const y = between(yMin, yMax - h);
      const x = onAxis ? CX - w / 2 : between(L + 30, CX - w - 50);
      const r = { x, y, w, h };
      const mirror = { x: 2 * CX - x - w, y, w, h };
      const rects = onAxis ? [r] : [r, mirror];
      if (rects.every((q) => corners(q).every((c) => inside(c, 24)) && free(q, pad))) {
        placed.push(...rects);
        return r;
      }
    }
    return null;
  };

  // Blenders first (fewest valid spots): one on the axis or a mirrored pair.
  const blenderRadius = Math.round(between(24, 30));
  const blenders: Vec[] = [];
  const box = blenderRadius * 2 + 24;
  const twoBlenders = rng() < 0.45;
  const b = place(box, box, !twoBlenders, 50);
  if (b) {
    blenders.push({ x: b.x + box / 2, y: b.y + box / 2 });
    if (twoBlenders) blenders.push({ x: 2 * CX - b.x - box / 2, y: b.y + box / 2 });
  }

  // Zones: 1–2 mirrored pairs. Each pair is one freeze + one grill, so both sides get both.
  const zones: Zone[] = [];
  const pairs = rng() < 0.4 ? 2 : 1;
  for (let i = 0; i < pairs; i++) {
    const w = Math.round(between(80, 130) / 2) * 2;
    const h = Math.round(between(44, 70) / 2) * 2;
    const r = place(w, h, false);
    if (!r) continue;
    const leftKind: ZoneKind = rng() < 0.5 ? 'freeze' : 'grill';
    zones.push({ kind: leftKind, rect: r }, { kind: leftKind === 'freeze' ? 'grill' : 'freeze', rect: { ...r, x: 2 * CX - r.x - r.w } });
  }
  if (!zones.some((z) => z.kind === 'freeze')) {
    // Degenerate placement: fall back to the classic pair so every dish stays makeable.
    zones.push({ kind: 'freeze', rect: { x: 250, y: 300, w: 100, h: 56 } }, { kind: 'grill', rect: { x: 930, y: 300, w: 100, h: 56 } });
  }

  // Obstacles: a random mix of kinds and sizes, mostly mirrored, sometimes one on the axis.
  const obstacles: Obstacle[] = [];
  const count = 2 + Math.floor(rng() * 3); // mirrored pairs
  const SIZES: Record<ObstacleKind, [number, number, number, number]> = {
    light: [44, 64, 18, 22],
    foam: [70, 96, 20, 26],
    heavy: [50, 70, 40, 56],
    brittle: [40, 56, 24, 32],
  };
  const kinds: ObstacleKind[] = ['light', 'foam', 'foam', 'heavy', 'brittle', 'brittle'];
  let shapes: ObstacleShape[] = [];
  for (let i = 0; i < count + 1; i++) {
    const kind = pick(kinds);
    const [w0, w1, h0, h1] = SIZES[kind];
    const w = Math.round(between(w0, w1) / 2) * 2;
    if (!shapes.length) shapes = ['bar', 'diamond', 'hex', 'octagon'];
    const profile = pick(shapes);
    const h = profile === 'bar' ? Math.round(between(h0, h1)) : Math.round(w * between(0.6, 1.05));
    const onAxis = i === count; // the last one goes on the center line, if it fits
    const angle = (onAxis ? pick([0, 6]) : Math.floor(rng() * 12)) * Math.PI / 12;
    const piece: Obstacle = { kind, x: 0, y: 0, w, h, shape: profile, angle };
    const bounds = obstacleBounds(piece);
    const r = place(bounds.w, bounds.h, onAxis, 30);
    if (!r) continue;
    shapes = shapes.filter(shape => shape !== profile);
    piece.x = r.x + r.w / 2;
    piece.y = r.y + r.h / 2;
    obstacles.push(piece);
    if (!onAxis) obstacles.push({ ...piece, x: 2 * CX - piece.x, angle: -angle });
  }

  return { name: shapeKind, shape, zones, blenders, blenderRadius, obstacles };
}

/** Inward unit normals and offsets of a convex polygon's edges: inside ⇔ n·p ≥ c for all edges. */
export function edgePlanes(shape: Vec[]): { n: Vec; c: number; a: Vec; b: Vec }[] {
  const cx = shape.reduce((s, p) => s + p.x, 0) / shape.length;
  const cy = shape.reduce((s, p) => s + p.y, 0) / shape.length;
  return shape.map((a, i) => {
    const b = shape[(i + 1) % shape.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    let n = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
    if (n.x * (cx - a.x) + n.y * (cy - a.y) < 0) n = { x: -n.x, y: -n.y };
    return { n, c: n.x * a.x + n.y * a.y, a, b };
  });
}

export function insideConvex(shape: Vec[], p: Vec, margin = 0): boolean {
  return edgePlanes(shape).every(({ n, c }) => n.x * p.x + n.y * p.y >= c + margin);
}
