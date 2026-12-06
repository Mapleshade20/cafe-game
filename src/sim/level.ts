import { BLENDER, FIELD, FOAM, QUEUE, STAFF, ZONES, type Rect, type WalkDir } from './config';
import { GATE_OVERHANG, Garden, mirrorPoints, offsetPath, smoothPath, type DoorKind, type GardenSpec } from './garden';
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

/** Slow back-and-forth slide of a station: offset = (dx, dy) · sin(2πt / period + phase). */
export interface Track {
  dx: number;
  dy: number;
  period: number;
  phase: number;
}

export function trackOffset(track: Track | undefined, t: number): Vec {
  if (!track) return { x: 0, y: 0 };
  const k = Math.sin((2 * Math.PI * t) / track.period + track.phase);
  return { x: track.dx * k, y: track.dy * k };
}

export interface Zone {
  kind: ZoneKind;
  /** Rest rect; a moving zone slides around it along `track`. */
  rect: Rect;
  track?: Track;
}

/** Blender rest position; a moving blender slides around it along `track`. */
export type BlenderSpot = Vec & { track?: Track };

export interface Level {
  name: string;
  /** Convex field outline, in order. The garden's lanes run inside it. */
  shape: Vec[];
  garden: GardenSpec;
  zones: Zone[];
  blenders: BlenderSpot[];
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
const CX = (L + R) / 2;
/** Both staff rugs must fit on the bottom edge. */
const MIN_BOTTOM_HALF = 350;
/** Nothing may sit in front of the staff: their own throwing lanes stay clear. */
const KEEP_OUT: Rect = { x: CX - 280, y: B - 230, w: 560, h: 230 };
/** Lane points where animals wait must be this far below the field top, so bubbles clear the HUD. */
const BUBBLE_CLEARANCE = 100;

function rectShape(): Vec[] {
  return [
    { x: L, y: T },
    { x: R, y: T },
    { x: R, y: B },
    { x: L, y: B },
  ];
}

function byDir<V>(one: V, other: V): Record<WalkDir, V> {
  return { 1: one, [-1]: other } as Record<WalkDir, V>;
}

/** One ribbon walked both ways, each direction keeping to its own side. `center` runs left to right. */
function sharedGarden(name: string, center: Vec[], reach: number, offsets: [number, number], ends: DoorKind): GardenSpec {
  const taper = ends === 'burrow' ? 90 : 0;
  return {
    name,
    reach,
    ribbons: byDir(center, center),
    lanes: byDir(
      { points: offsetPath(center, offsets[0], taper), from: ends, to: ends },
      { points: offsetPath(center, offsets[1], taper).reverse(), from: ends, to: ends },
    ),
  };
}

/** Two mirrored ribbons: dir 1 walks `lane` (entrance → exit), dir -1 its mirror image. */
function pairGarden(name: string, lane: Vec[], reach: number, from: DoorKind, to: DoorKind): GardenSpec {
  const mirror = mirrorPoints(lane, CX);
  return { name, reach, ribbons: byDir(lane, mirror), lanes: byDir({ points: lane, from, to }, { points: mirror, from, to }) };
}

/** The MVP's straight garden along the top wall; tests rely on its exact lanes. */
export function classicGarden(): GardenSpec {
  const y = T + 94;
  const center = smoothPath([{ x: L - GATE_OVERHANG, y }, { x: R + GATE_OVERHANG, y }]);
  return sharedGarden('Boardwalk', center, 96, [46, 20], 'gate');
}

/** The hand-tuned MVP layout; tests run on this so their geometry stays fixed. */
export function classicLevel(): Level {
  return {
    name: 'Classic',
    shape: rectShape(),
    garden: classicGarden(),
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

/** Where a ray from a point inside the polygon crosses its outline, or null if it starts outside. */
export function wallExit(shape: Vec[], from: Vec, dir: Vec): Vec | null {
  let t = Infinity;
  for (const { n, c } of edgePlanes(shape)) {
    const nd = n.x * dir.x + n.y * dir.y;
    const depth = n.x * from.x + n.y * from.y - c;
    if (depth < 0) return null;
    if (nd < 0) t = Math.min(t, depth / -nd);
  }
  return Number.isFinite(t) ? { x: from.x + dir.x * t, y: from.y + dir.y * t } : null;
}

export function rectDistance(r: Rect, p: Vec): number {
  return Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.w), Math.max(r.y - p.y, 0, p.y - r.y - r.h));
}

const UP = { x: 0, y: -1 };
const LEFT = { x: -1, y: 0 };
const RIGHT = { x: 1, y: 0 };

/**
 * Spline through `ctrl`. A gate end (a direction) crosses the wall that way and runs straight on
 * for GATE_OVERHANG px, so the lane meets the wall exactly GATE_OVERHANG px from its end.
 */
function buildLane(shape: Vec[], ctrl: Vec[], start: Vec | null, end: Vec | null): Vec[] | null {
  const outside = (g: Vec, dir: Vec): Vec[] => {
    const n = Math.round(GATE_OVERHANG / 6);
    return Array.from({ length: n }, (_, i) => ({ x: g.x + (dir.x * GATE_OVERHANG * (n - i)) / n, y: g.y + (dir.y * GATE_OVERHANG * (n - i)) / n }));
  };
  const pts = [...ctrl];
  let before: Vec[] = [];
  let after: Vec[] = [];
  if (start) {
    const g = wallExit(shape, ctrl[0], start);
    if (!g) return null;
    pts.unshift(g);
    before = outside(g, start);
  }
  if (end) {
    const g = wallExit(shape, ctrl[ctrl.length - 1], end);
    if (!g) return null;
    pts.push(g);
    after = outside(g, end).reverse();
  }
  return [...before, ...smoothPath(pts), ...after];
}

interface Tools {
  j: (a: number, b: number) => number;
  shape: Vec[];
  /** x at fraction `f` across the field's width at height `y` (f = 0: left wall). */
  xAt: (y: number, f: number) => number;
}

const mirrorX = (p: Vec): Vec => ({ x: 2 * CX - p.x, y: p.y });

/**
 * Customer area templates. Shared ribbons are mirror-symmetric curves walked both ways; pairs give
 * each direction its own ribbon, mirrored, so both stations always face the same layout.
 */
const GARDENS: ((t: Tools) => GardenSpec | null)[] = [
  // Straight along the top, the classic, with an optional sag.
  ({ j, shape, xAt }) => {
    const y = T + 94 + j(0, 16);
    const a = { x: xAt(y, 0.1), y };
    const lane = buildLane(shape, [a, { x: CX, y: y + j(0, 50) }, mirrorX(a)], LEFT, RIGHT);
    return lane && sharedGarden('Boardwalk', lane, 94, [46, 20], 'gate');
  },
  // Smile: dips down to the middle of the room.
  ({ j, shape, xAt }) => {
    const y0 = j(170, 230);
    const y2 = j(320, 370);
    const y1 = (y0 + y2) / 2 + 25;
    const a = { x: xAt(y0, 0.08), y: y0 };
    const b = { x: xAt(y1, 0.27), y: y1 };
    const lane = buildLane(shape, [a, b, { x: CX, y: y2 }, mirrorX(b), mirrorX(a)], LEFT, RIGHT);
    return lane && sharedGarden('Smile', lane, 80, [20, -6], 'gate');
  },
  // Arch: comes in low on both sides and peaks near the top.
  ({ j, shape, xAt }) => {
    const y0 = j(360, 420);
    const y2 = j(175, 215);
    const a = { x: xAt(y0, 0.08), y: y0 };
    const b = { x: xAt(y2 + 50, 0.22), y: y2 + 50 };
    const lane = buildLane(shape, [a, b, { x: CX, y: y2 }, mirrorX(b), mirrorX(a)], LEFT, RIGHT);
    return lane && sharedGarden('Arch', lane, 80, [20, -6], 'gate');
  },
  // Wave: a symmetric M across the room.
  ({ j, shape, xAt }) => {
    const mid = j(240, 300);
    const amp = j(45, 75);
    const ctrl = [0.08, 0.22, 0.36].map((f, i) => ({ x: xAt(mid, f), y: i === 0 ? mid : i === 1 ? mid - amp : mid + amp }));
    const lane = buildLane(shape, [...ctrl, { x: CX, y: mid - amp }, ...ctrl.reverse().map(mirrorX)], LEFT, RIGHT);
    return lane && sharedGarden('Wave', lane, 78, [20, -6], 'gate');
  },
  // Midline: straight through the middle, leaving the top wall free for bank shots.
  ({ j, shape, xAt }) => {
    const y = j(280, 340);
    const a = { x: xAt(y, 0.08), y };
    const lane = buildLane(shape, [a, { x: CX, y: y + j(-30, 30) }, mirrorX(a)], LEFT, RIGHT);
    return lane && sharedGarden('Midline', lane, 80, [20, -6], 'gate');
  },
  // Molehills: a floating ribbon from one burrow to another, touching no wall.
  ({ j, xAt }) => {
    const y = j(250, 350);
    const fe = j(0.16, 0.3);
    const w = j(-45, 45);
    const a = { x: xAt(y, fe), y };
    const b = { x: xAt(y, (fe + 0.5) / 2), y: y + w };
    const lane = smoothPath([a, b, { x: CX, y: y - w }, mirrorX(b), mirrorX(a)]);
    return sharedGarden('Molehills', lane, 80, [20, -6], 'burrow');
  },
  // Crossroads: corner to opposite side; with its mirror twin it makes an X.
  ({ j, shape, xAt }) => {
    const a0 = { x: xAt(T + 90, j(0.12, 0.25)), y: T + 90 };
    const y1 = j(380, 440);
    const ctrl = [a0, { x: CX - j(110, 170), y: j(210, 260) }, { x: CX + j(130, 190), y: j(300, 350) }, { x: xAt(y1, 0.92), y: y1 }];
    const lane = buildLane(shape, ctrl, UP, RIGHT);
    return lane && pairGarden('Crossroads', lane, 72, 'gate', 'gate');
  },
  // Sinkhole: in from the top, down into a shared burrow in the middle of the room.
  ({ j, shape, xAt }) => {
    const yb = j(320, 380);
    const a0 = { x: xAt(T + 90, j(0.12, 0.28)), y: T + 90 };
    const ctrl = [a0, { x: CX - j(260, 330), y: (T + 90 + yb) / 2 + 20 }, { x: CX - 160, y: yb }, { x: CX, y: yb }];
    const lane = buildLane(shape, ctrl, UP, null);
    return lane && pairGarden('Sinkhole', lane, 74, 'gate', 'burrow');
  },
  // Fountain: animals pop out of a burrow in the middle and head for the side walls.
  ({ j, shape, xAt }) => {
    const yb = j(190, 240);
    const y1 = j(320, 400);
    const ctrl = [{ x: CX, y: yb }, { x: CX - 130, y: yb + 30 }, { x: CX - j(300, 360), y: j(290, 340) }, { x: xAt(y1, 0.08), y: y1 }];
    const lane = buildLane(shape, ctrl, null, LEFT);
    return lane && pairGarden('Fountain', lane, 74, 'burrow', 'gate');
  },
  // Streams: two winding columns down the sides, each ending in its own burrow.
  ({ j, shape, xAt }) => {
    const a0 = { x: xAt(T + 80, j(0.1, 0.18)), y: T + 80 };
    const ctrl = [a0, { x: a0.x + j(30, 90), y: j(220, 270) }, { x: a0.x + j(-20, 30), y: j(330, 380) }, { x: a0.x + j(0, 50), y: j(430, 470) }];
    const lane = buildLane(shape, ctrl, UP, null);
    return lane && pairGarden('Streams', lane, 74, 'gate', 'burrow');
  },
  // Zigzag: in through a side wall, zigzagging toward a burrow near the middle.
  ({ j, shape, xAt }) => {
    const y0 = j(170, 220);
    const ctrl = [
      { x: xAt(y0, 0.07), y: y0 },
      { x: xAt(y0, 0.2), y: y0 + j(90, 130) },
      { x: xAt(y0, 0.3), y: y0 + j(0, 30) },
      { x: CX - j(100, 140), y: y0 + j(110, 150) },
    ];
    const lane = buildLane(shape, ctrl, LEFT, null);
    return lane && pairGarden('Zigzag', lane, 72, 'gate', 'burrow');
  },
];

export const GARDEN_NAMES = ['Boardwalk', 'Smile', 'Arch', 'Wave', 'Midline', 'Molehills', 'Crossroads', 'Sinkhole', 'Fountain', 'Streams', 'Zigzag'];

/** Lanes inside the walls, room for a line, bubbles below the HUD, staff lanes left clear. */
function gardenFits(shape: Vec[], spec: GardenSpec): boolean {
  const g = new Garden(spec);
  const forbidden = [KEEP_OUT, ...STAFF.slots.map((s) => s.rect)];
  for (const d of [1, -1] as WalkDir[]) {
    const lane = g.lanes[d];
    const { from, to } = spec.lanes[d];
    const s0 = from === 'gate' ? GATE_OVERHANG + 50 : 0;
    const s1 = to === 'gate' ? lane.length - GATE_OVERHANG - 50 : lane.length;
    // Room for two in line, plus a third coming through the door.
    if (g.front[d] - s0 < QUEUE.spacing + 120) return false;
    for (let s = s0; s <= s1; s += 8) if (!insideConvex(shape, lane.at(s), 30)) return false;
    for (let s = g.front[d] - QUEUE.spacing; s <= g.front[d]; s += 8) if (lane.at(s).y < T + BUBBLE_CLEARANCE) return false;
    for (const p of g.ribbons[d].points) if (forbidden.some((r) => rectDistance(r, p) < spec.reach + 8)) return false;
  }
  if (g.doors.some((door) => door.kind === 'burrow' && !insideConvex(shape, door.at, 60))) return false;
  const a = g.lanes[1].at(g.front[1]);
  const b = g.lanes[-1].at(g.front[-1]);
  return Math.hypot(a.x - b.x, a.y - b.y) >= 130;
}

const SHAPE_KINDS = ['Box', 'Bowl', 'Funnel', 'Shield', 'Hexagon', 'Triangle', 'House', 'Tent', 'Octagon', 'Honeycomb'] as const;
type ShapeKind = (typeof SHAPE_KINDS)[number];

function makeShape(kind: ShapeKind, between: (a: number, b: number) => number): Vec[] {
  const half = CX - L;
  switch (kind) {
    case 'Box':
      return rectShape();
    case 'Triangle':
      return [{ x: CX, y: T }, { x: R, y: B }, { x: L, y: B }];
    case 'House': {
      const eave = T + between(200, 300);
      return [{ x: CX, y: T }, { x: R, y: eave }, { x: R, y: B }, { x: L, y: B }, { x: L, y: eave }];
    }
    case 'Tent': {
      const top = between(220, 360);
      return [{ x: CX - top, y: T }, { x: CX + top, y: T }, { x: R, y: B }, { x: L, y: B }];
    }
    case 'Octagon': {
      const c1 = between(140, 240);
      const c2 = between(100, 220);
      return [
        { x: L + c1, y: T }, { x: R - c1, y: T }, { x: R, y: T + c1 * 0.8 }, { x: R, y: B - c2 },
        { x: R - c2, y: B }, { x: L + c2, y: B }, { x: L, y: B - c2 }, { x: L, y: T + c1 * 0.8 },
      ];
    }
    case 'Honeycomb': {
      const a = between(120, 220);
      const a2 = between(120, half - MIN_BOTTOM_HALF);
      const mid = between(330, 420);
      return [{ x: L + a, y: T }, { x: R - a, y: T }, { x: R, y: mid }, { x: R - a2, y: B }, { x: L + a2, y: B }, { x: L, y: mid }];
    }
    default: {
      // Sides drop straight to `knee`, then slant in to a narrower bottom edge.
      const knee = kind === 'Funnel' ? T + 220 : kind === 'Bowl' ? between(420, 560) : kind === 'Shield' ? between(300, 380) : between(360, 440);
      const bottomHalf = kind === 'Bowl' ? between(440, 520) : between(MIN_BOTTOM_HALF, 420);
      const shape = [
        { x: L, y: T },
        { x: R, y: T },
        { x: R, y: knee },
        { x: CX + bottomHalf, y: B },
        { x: CX - bottomHalf, y: B },
        { x: L, y: knee },
      ];
      if (kind === 'Hexagon') {
        // Pinch the bottom corners a second time for a rounder, six-plus-sided room.
        const mid = (knee + B) / 2;
        const midHalf = Math.min(half, bottomHalf + (half - bottomHalf) * 0.75);
        shape.splice(3, 0, { x: CX + midHalf, y: mid });
        shape.splice(shape.length - 1, 0, { x: CX - midHalf, y: mid });
      }
      return shape;
    }
  }
}

/**
 * Random, mirror-symmetric level: symmetric so neither side is favoured (sides also swap every
 * round). A field shape, a customer garden that fits it, then stations and obstacles in the floor
 * that is left. Some levels set the stations sliding on slow tracks.
 */
export function generateLevel(seed: number): Level {
  const rng = mulberry32(seed);
  for (let attempt = 0; attempt < 10; attempt++) {
    // Stay with one room shape for a while, so cramped ones (Triangle) come up as often as roomy ones.
    const kind = SHAPE_KINDS[Math.floor(rng() * SHAPE_KINDS.length)];
    for (let retry = 0; retry < 12; retry++) {
      const level = tryLevel(rng, kind);
      if (level) return level;
    }
  }
  return { ...classicLevel(), name: 'Box Boardwalk' };
}

function tryLevel(rng: () => number, shapeKind: ShapeKind): Level | null {
  const between = (a: number, b: number) => a + (b - a) * rng();
  const pick = <V>(xs: readonly V[]): V => xs[Math.floor(rng() * xs.length)];

  const shape = makeShape(shapeKind, between);
  const xAt = (y: number, f: number) => {
    const left = wallExit(shape, { x: CX, y }, LEFT);
    return left ? left.x + f * 2 * (CX - left.x) : CX;
  };
  let garden: GardenSpec | null = null;
  for (let i = 0; i < 12 && !garden; i++) {
    const g = pick(GARDENS)({ j: between, shape, xAt });
    if (g && gardenFits(shape, g)) garden = g;
  }
  if (!garden) return null;

  const inside = (p: Vec, margin: number) => insideConvex(shape, p, margin);
  // The order area (sampled every ~18 px) plus the staff keep-out: stations stay off both.
  const ribbonSamples = [garden.ribbons[1], garden.ribbons[-1]].flatMap((r) => r.filter((_, i) => i % 3 === 0));
  const placed: Rect[] = [KEEP_OUT, ...STAFF.slots.map((s) => s.rect)];
  // The keep-out is a margin already: no extra padding against it.
  const free = (r: Rect, pad: number) =>
    placed.every((o) => {
      const p = o === KEEP_OUT ? 4 : pad;
      return r.x + r.w + p < o.x || o.x + o.w + p < r.x || r.y + r.h + p < o.y || o.y + o.h + p < r.y;
    }) &&
    ribbonSamples.every((q) => rectDistance(r, q) >= garden.reach + Math.min(pad, 24));
  const corners = (r: Rect) => [
    { x: r.x, y: r.y },
    { x: r.x + r.w, y: r.y },
    { x: r.x, y: r.y + r.h },
    { x: r.x + r.w, y: r.y + r.h },
  ];
  const yMin = T + 30;
  const yMax = B - 100; // the keep-out already guards the staff's own lanes
  /** Try to place a mirrored pair (or a single on-axis piece); returns the left rect. */
  const place = (w: number, h: number, onAxis: boolean, pad = 36): Rect | null => {
    for (let tries = 0; tries < 80; tries++) {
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
  // A moving station reserves the whole box it sweeps, then rests in the middle of it.
  const moving = rng() < 0.6;
  const makeTrack = (onAxis: boolean): Track | undefined => {
    if (!moving || rng() < 0.25) return undefined;
    const dirKind = onAxis ? 'v' : pick(['h', 'v', 'd'] as const);
    const a = between(50, 100);
    return {
      dx: Math.round(dirKind === 'v' ? 0 : dirKind === 'd' ? a * 0.7 : a),
      dy: Math.round(dirKind === 'h' ? 0 : dirKind === 'd' ? a * 0.7 : a * 0.7),
      period: between(9, 14),
      phase: rng() * Math.PI * 2,
    };
  };
  /** Places a station with its track, or without one if the sweep doesn't fit. */
  const placeMoving = (w: number, h: number, onAxis: boolean, pad: number, track: Track | undefined): { r: Rect; track?: Track } | null => {
    if (track) {
      const mx = Math.abs(track.dx);
      const my = Math.abs(track.dy);
      const r = place(w + 2 * mx, h + 2 * my, onAxis, pad);
      if (r) return { r: { x: r.x + mx, y: r.y + my, w, h }, track };
    }
    const r = place(w, h, onAxis, pad);
    return r && { r };
  };
  const mirrorTrack = (t: Track | undefined) => t && { ...t, dx: -t.dx };

  // Blenders first (fewest valid spots): one on the axis or a mirrored pair.
  const blenderRadius = Math.round(between(24, 30));
  const blenders: BlenderSpot[] = [];
  const box = blenderRadius * 2 + 24;
  let twoBlenders = rng() < 0.45;
  let spot = placeMoving(box, box, !twoBlenders, 50, makeTrack(!twoBlenders));
  if (!spot) {
    // The garden may leave no room on the axis (or for a pair): try the other layout.
    twoBlenders = !twoBlenders;
    spot = placeMoving(box, box, !twoBlenders, 50, makeTrack(!twoBlenders));
  }
  if (!spot) return null;
  const { r: b, track: blenderTrack } = spot;
  blenders.push({ x: b.x + box / 2, y: b.y + box / 2, ...(blenderTrack && { track: blenderTrack }) });
  if (twoBlenders) blenders.push({ x: 2 * CX - b.x - box / 2, y: b.y + box / 2, ...(blenderTrack && { track: mirrorTrack(blenderTrack) }) });

  // Zones: 1–2 mirrored pairs. Each pair is one freeze + one grill, so both sides get both.
  const zones: Zone[] = [];
  const pairs = rng() < 0.4 ? 2 : 1;
  for (let i = 0; i < pairs; i++) {
    const w = Math.round(between(80, 130) / 2) * 2;
    const h = Math.round(between(44, 70) / 2) * 2;
    const spot = placeMoving(w, h, false, 36, makeTrack(false));
    if (!spot) continue;
    const { r, track } = spot;
    const leftKind: ZoneKind = rng() < 0.5 ? 'freeze' : 'grill';
    const other: ZoneKind = leftKind === 'freeze' ? 'grill' : 'freeze';
    zones.push(
      { kind: leftKind, rect: r, ...(track && { track }) },
      { kind: other, rect: { ...r, x: 2 * CX - r.x - r.w }, ...(track && { track: mirrorTrack(track) }) },
    );
  }
  if (!zones.length) return null; // every dish must stay makeable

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

  return { name: `${shapeKind} ${garden.name}`, shape, garden, zones, blenders, blenderRadius, obstacles };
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
