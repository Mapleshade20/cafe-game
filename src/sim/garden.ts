import type { WalkDir } from './config';
import type { Vec } from './world';

/** How far a lane runs on past a wall gate, so animals appear from under the wall art. */
export const GATE_OVERHANG = 56;
/** Where the line stops before its exit: inside the field, clear of the wall or the burrow. */
const FRONT_GAP = { gate: 60, burrow: 75 };

export type DoorKind = 'gate' | 'burrow';

/** One walking direction: a dense polyline from where animals appear to where they leave. */
export interface LaneSpec {
  points: Vec[];
  from: DoorKind;
  to: DoorKind;
}

/**
 * The customer area as plain level data. Each walking direction has its own lane and its own
 * ribbon centerline (two directions may share one ribbon). The order area is everything within
 * `reach` of a ribbon centerline.
 */
export interface GardenSpec {
  name: string;
  reach: number;
  ribbons: Record<WalkDir, Vec[]>;
  lanes: Record<WalkDir, LaneSpec>;
}

export interface Door {
  kind: DoorKind;
  /** Gates: where the lane crosses the wall. Burrows: the hole's center. */
  at: Vec;
  /** Unit direction along the lane, pointing out of the field (gates) or into the hole (burrows). */
  out: Vec;
}

/** Polyline with arc-length lookup. */
export class Path {
  readonly lengths: number[] = [0];
  readonly length: number;
  private min: Vec;
  private max: Vec;

  constructor(readonly points: Vec[]) {
    for (let i = 1; i < points.length; i++) {
      this.lengths.push(this.lengths[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
    }
    this.length = this.lengths[this.lengths.length - 1];
    this.min = { x: Math.min(...points.map((p) => p.x)), y: Math.min(...points.map((p) => p.y)) };
    this.max = { x: Math.max(...points.map((p) => p.x)), y: Math.max(...points.map((p) => p.y)) };
  }

  at(s: number): Vec {
    const { points, lengths } = this;
    if (s <= 0) return { ...points[0] };
    if (s >= this.length) return { ...points[points.length - 1] };
    let lo = 0;
    let hi = lengths.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (lengths[mid] <= s) lo = mid;
      else hi = mid;
    }
    const t = (s - lengths[lo]) / (lengths[hi] - lengths[lo] || 1);
    return { x: points[lo].x + (points[hi].x - points[lo].x) * t, y: points[lo].y + (points[hi].y - points[lo].y) * t };
  }

  /** Unit tangent at arc position `s`. */
  tangent(s: number): Vec {
    const a = this.at(s - 4);
    const b = this.at(s + 4);
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  }

  /** Closest point on the polyline: its arc position and distance. */
  nearest(p: Vec): { s: number; d: number } {
    let best = { s: 0, d: Infinity };
    const { points, lengths } = this;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
      const d = Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
      if (d < best.d) best = { s: lengths[i - 1] + t * (lengths[i] - lengths[i - 1]), d };
    }
    return best;
  }

  /** True if `p` is within `r` of the polyline (cheap bounding-box rejection first). */
  within(p: Vec, r: number): boolean {
    if (p.x < this.min.x - r || p.x > this.max.x + r || p.y < this.min.y - r || p.y > this.max.y + r) return false;
    return this.nearest(p).d <= r;
  }
}

/** Runtime view of a `GardenSpec`: lane geometry for walking and the order-area test. */
export class Garden {
  readonly lanes: Record<WalkDir, Path>;
  readonly ribbons: Record<WalkDir, Path>;
  /** Arc position on each lane where the head of the line waits. */
  readonly front: Record<WalkDir, number>;
  readonly doors: Door[];

  constructor(readonly spec: GardenSpec) {
    const lane = (d: WalkDir) => new Path(spec.lanes[d].points);
    this.lanes = { 1: lane(1), [-1]: lane(-1) } as Record<WalkDir, Path>;
    const r1 = new Path(spec.ribbons[1]);
    this.ribbons = { 1: r1, [-1]: spec.ribbons[-1] === spec.ribbons[1] ? r1 : new Path(spec.ribbons[-1]) } as Record<WalkDir, Path>;
    this.front = { 1: 0, [-1]: 0 } as Record<WalkDir, number>;
    this.doors = [];
    for (const d of [1, -1] as WalkDir[]) {
      const { from, to } = spec.lanes[d];
      this.front[d] = this.lanes[d].length - FRONT_GAP[to] - (to === 'gate' ? GATE_OVERHANG : 0);
      // Doors sit on the ribbon's centerline, which runs the same way as lane 1 (or is lane -1's own).
      if (d === -1 && this.ribbons[-1] === this.ribbons[1]) continue;
      const path = this.ribbons[d];
      this.addDoor(from, from === 'gate' ? GATE_OVERHANG : 0, path, -1);
      this.addDoor(to, to === 'gate' ? path.length - GATE_OVERHANG : path.length, path, 1);
    }
  }

  private addDoor(kind: DoorKind, s: number, path: Path, sign: 1 | -1): void {
    const at = path.at(s);
    if (this.doors.some((o) => o.kind === kind && Math.hypot(o.at.x - at.x, o.at.y - at.y) < 24)) return;
    const t = path.tangent(s);
    this.doors.push({ kind, at, out: { x: t.x * sign, y: t.y * sign } });
  }

  get reach(): number {
    return this.spec.reach;
  }

  /** Inside the order area (of lane `dir` only, if given), at least `margin` px from its edge. */
  contains(p: Vec, margin = 0, dir?: WalkDir): boolean {
    const r = this.reach - margin;
    if (dir !== undefined) return this.ribbons[dir].within(p, r);
    return this.ribbons[1].within(p, r) || this.ribbons[-1].within(p, r);
  }
}

// ------------------------------------------------------------------ curve building

/** Catmull-Rom spline through the control points, resampled every `step` px. */
export function smoothPath(ctrl: Vec[], step = 6): Vec[] {
  const dense: Vec[] = [];
  for (let i = 0; i < ctrl.length - 1; i++) {
    const p0 = ctrl[Math.max(0, i - 1)];
    const p1 = ctrl[i];
    const p2 = ctrl[i + 1];
    const p3 = ctrl[Math.min(ctrl.length - 1, i + 2)];
    const n = Math.max(2, Math.ceil(Math.hypot(p2.x - p1.x, p2.y - p1.y) / 2));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      dense.push({ x: f(p0.x, p1.x, p2.x, p3.x), y: f(p0.y, p1.y, p2.y, p3.y) });
    }
  }
  dense.push({ ...ctrl[ctrl.length - 1] });
  const path = new Path(dense);
  const out: Vec[] = [];
  const n = Math.max(1, Math.round(path.length / step));
  for (let i = 0; i <= n; i++) out.push(path.at((path.length * i) / n));
  return out;
}

/**
 * Shift every point sideways by `k` px along the normal (-t.y, t.x): downward for a left-to-right
 * path. With `taper`, the shift eases to zero over that many px at both ends (lanes that share a
 * burrow must start and end in the hole itself).
 */
export function offsetPath(points: Vec[], k: number, taper = 0): Vec[] {
  if (k === 0) return points.map((p) => ({ ...p }));
  const { lengths, length } = new Path(points);
  return points.map((p, i) => {
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(points.length - 1, i + 1)];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const kk = taper > 0 ? k * Math.min(1, lengths[i] / taper, (length - lengths[i]) / taper) : k;
    return { x: p.x - ((b.y - a.y) / len) * kk, y: p.y + ((b.x - a.x) / len) * kk };
  });
}

export function mirrorPoints(points: Vec[], cx: number): Vec[] {
  return points.map((p) => ({ x: 2 * cx - p.x, y: p.y }));
}
