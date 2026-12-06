// Movement defaults live in feel.json; these mutable objects are also used for live tuning.
import feel from './feel.json';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const CANVAS = { w: 1280, h: 720 };

/** Inner play area; the visible outer wall is drawn around it. */
export const FIELD: Rect = { x: 16, y: 56, w: 1248, h: 648 };

export const ROUND = {
  seconds: 120,
  countdownSeconds: 3,
  rushSeconds: 30,
  rushTipMultiplier: 2,
  rushSpawnRate: 2,
};

export const PHYSICS = {
  stepMs: 1000 / 60,
  substeps: 2,
  wallThickness: 80,
};

export const ITEM = {
  ...feel.ITEM,
  radius: 16,
  friction: 0.05,
  density: 0.001,
  restSeconds: 10,
  blinkSeconds: 2,
  maxCount: 40,
};

export const THROW = {
  ...feel.THROW,
  /** Bounces shown by the aim preview. */
  previewBounces: 2,
};

export const AIM = {
  ...feel.AIM,
  rangeDeg: 160,
};

export const PLAYER = {
  radius: 22,
};

export const HOOK = {
  ...feel.HOOK,
  tipRadius: 8,
  sampleStep: 6, // px between hit tests along the hook path each tick
};

export const FOAM = {
  ...feel.FOAM,
  /** Centers + sizes. Kept small so most of the field stays open for bank shots. */
  blocks: [
    { x: 640, y: 330, w: 90, h: 24 },
    { x: 400, y: 500, w: 90, h: 24 },
    { x: 880, y: 500, w: 90, h: 24 },
  ] as Rect[],
};

export const ZONES = {
  freeze: { x: 225, y: 290, w: 150, h: 80 } as Rect,
  grill: { x: 905, y: 290, w: 150, h: 80 } as Rect,
};

export const BLENDER = {
  ...feel.BLENDER,
  center: { x: 1180, y: 480 },
  radius: 30,
  /** Intake reach beyond the shell: items touching this ring from any side get sucked in. */
  intakeMargin: 12,
  capacity: 2,
  blendSeconds: 3,
  singleWaitSeconds: 10,
};

const QUEUE_RECT: Rect = { x: FIELD.x, y: FIELD.y, w: FIELD.w, h: 170 };

/** Animals walk in from both sides (fair to both stations): dir 1 = left → right, -1 = right → left. */
export type WalkDir = 1 | -1;

export const QUEUE = {
  ...feel.QUEUE,
  /** Order area: no collision at all. Dishes that land here attract the animal that ordered them. */
  rect: QUEUE_RECT,
  /** Animal positions are body centers; the view draws feet ~24 px lower. One lane per direction. */
  laneY: { 1: QUEUE_RECT.y + 140, [-1]: QUEUE_RECT.y + 114 } as Record<WalkDir, number>,
  /** Where each direction enters, stops at the head of its line, and leaves. */
  entranceX: { 1: FIELD.x - 40, [-1]: FIELD.x + FIELD.w + 40 } as Record<WalkDir, number>,
  frontX: { 1: FIELD.x + FIELD.w - 60, [-1]: FIELD.x + 60 } as Record<WalkDir, number>,
  exitX: { 1: FIELD.x + FIELD.w + 50, [-1]: FIELD.x - 50 } as Record<WalkDir, number>,
  spacing: 140,
  pickupRadius: 40, // fetchers stay a bit below the top wall, so they need some reach
  max: 4,
};

export const STAFF = {
  /** Both stations sit on the bottom edge, close to the center line. */
  slots: [
    { rect: { x: 300, y: 626, w: 280, h: 78 } as Rect, anchor: { x: 540, y: 668 } },
    { rect: { x: 700, y: 626, w: 280, h: 78 } as Rect, anchor: { x: 740, y: 668 } },
  ],
};

export const CUSTOMER = {
  patienceSeconds: { 1: 30, 2: 40, 3: 50 } as Record<number, number>,
  tips: { 1: 5, 2: 10, 3: 15 } as Record<number, number>,
  fastBonus: 0.5,
  fastThreshold: 0.5, // patience fraction remaining
  angryPenalty: 3,
  spawnIntervalStart: 8,
  spawnIntervalEnd: 5,
  /** [elapsed seconds threshold, max stars allowed before it] */
  starSchedule: [
    [30, 1],
    [70, 2],
  ] as [number, number][],
};
