import Phaser from 'phaser';

/** Screen pixels per art pixel. The world is laid out in screen pixels (1280×720). */
export const ART = 2;

/** Snap a world coordinate to the art-pixel grid so sprites never sit between art pixels. */
export function snap(v: number): number {
  return Math.round(v / ART) * ART;
}

type Color = number | string;

function fill(c: Color): string {
  return typeof c === 'number' ? `#${c.toString(16).padStart(6, '0')}` : c;
}

/**
 * Tiny immediate-mode painter for procedural pixel textures. Coordinates are art pixels and every
 * primitive is built from whole-pixel rects, so nothing is ever anti-aliased.
 */
export class Painter {
  constructor(readonly ctx: CanvasRenderingContext2D) {}

  px(x: number, y: number, c: Color): this {
    this.ctx.fillStyle = fill(c);
    this.ctx.fillRect(Math.floor(x), Math.floor(y), 1, 1);
    return this;
  }

  rect(x: number, y: number, w: number, h: number, c: Color): this {
    this.ctx.fillStyle = fill(c);
    this.ctx.fillRect(Math.floor(x), Math.floor(y), Math.floor(w), Math.floor(h));
    return this;
  }

  /** Filled disc centered on (cx, cy) using the pixel-center test. Use .5 centers for even sizes. */
  disc(cx: number, cy: number, r: number, c: Color): this {
    this.ctx.fillStyle = fill(c);
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        if (dx * dx + dy * dy <= r * r) this.ctx.fillRect(x, y, 1, 1);
      }
    }
    return this;
  }

  /** Ring between r - thickness and r. */
  ring(cx: number, cy: number, r: number, thickness: number, c: Color): this {
    this.ctx.fillStyle = fill(c);
    const inner = r - thickness;
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        const d2 = dx * dx + dy * dy;
        if (d2 <= r * r && d2 > inner * inner) this.ctx.fillRect(x, y, 1, 1);
      }
    }
    return this;
  }

  /** Rect with corners cut by `r` pixels (pixel-art rounded corners). */
  rrect(x: number, y: number, w: number, h: number, r: number, c: Color): this {
    this.ctx.fillStyle = fill(c);
    for (let row = 0; row < h; row++) {
      const fromEdge = Math.min(row, h - 1 - row);
      const inset = fromEdge < r ? cornerInset(r, fromEdge) : 0;
      this.ctx.fillRect(x + inset, y + row, w - inset * 2, 1);
    }
    return this;
  }

  /** Paint from a string map, one char per pixel; '.' and ' ' are transparent. */
  map(x: number, y: number, rows: string[], palette: Record<string, Color>): this {
    rows.forEach((row, j) => {
      [...row].forEach((ch, i) => {
        const c = palette[ch];
        if (c !== undefined) this.px(x + i, y + j, c);
      });
    });
    return this;
  }
}

function cornerInset(r: number, row: number): number {
  // Classic stepped corner: r=1 → [1], r=2 → [2,1], r=3 → [3,1,1], r=4 → [4,2,1,1].
  const table: Record<number, number[]> = { 1: [1], 2: [2, 1], 3: [3, 1, 1], 4: [4, 2, 1, 1], 5: [5, 3, 2, 1, 1] };
  return (table[r] ?? table[5])[row] ?? 0;
}

/** Create (or replace) a canvas texture of w×h art pixels and paint it. */
export function makeTexture(scene: Phaser.Scene, key: string, w: number, h: number, paint: (p: Painter) => void): void {
  if (scene.textures.exists(key)) scene.textures.remove(key);
  const tex = scene.textures.createCanvas(key, w, h)!;
  const ctx = tex.getContext();
  ctx.imageSmoothingEnabled = false;
  paint(new Painter(ctx));
  tex.refresh();
}

/** Add an image drawn at art scale (each texture pixel becomes ART×ART screen pixels). */
export function artImage(scene: Phaser.Scene, x: number, y: number, key: string, frame?: string | number): Phaser.GameObjects.Image {
  return scene.add.image(snap(x), snap(y), key, frame).setScale(ART);
}

export function artSprite(scene: Phaser.Scene, x: number, y: number, key: string, frame?: string | number): Phaser.GameObjects.Sprite {
  return scene.add.sprite(snap(x), snap(y), key, frame).setScale(ART);
}

/**
 * Draws "pixel lines" into a Graphics object: square dots on the art grid, so ropes and aim lines
 * match the sprites instead of looking like thin vector strokes.
 */
export function pixelLine(g: Phaser.GameObjects.Graphics, x0: number, y0: number, x1: number, y1: number, color: number, alpha = 1, size = ART): void {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / ART));
  g.fillStyle(color, alpha);
  let lastX = NaN;
  let lastY = NaN;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = snap(x0 + (x1 - x0) * t);
    const y = snap(y0 + (y1 - y0) * t);
    if (x === lastX && y === lastY) continue;
    lastX = x;
    lastY = y;
    g.fillRect(x - size / 2, y - size / 2, size, size);
  }
}

/** Pixel-grid arc (for timers/charge rings), clockwise from 12 o'clock, `frac` 0..1. */
export function pixelArc(g: Phaser.GameObjects.Graphics, cx: number, cy: number, r: number, frac: number, color: number, alpha = 1, size = ART): void {
  if (frac <= 0) return;
  const circumference = 2 * Math.PI * r;
  const steps = Math.ceil((circumference * frac) / ART);
  g.fillStyle(color, alpha);
  const seen = new Set<number>();
  for (let i = 0; i <= steps; i++) {
    const a = -Math.PI / 2 + (i / steps) * frac * Math.PI * 2;
    const x = snap(cx + Math.cos(a) * r);
    const y = snap(cy + Math.sin(a) * r);
    const k = x * 4096 + y;
    if (seen.has(k)) continue;
    seen.add(k);
    g.fillRect(x - size / 2, y - size / 2, size, size);
  }
}
