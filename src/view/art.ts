import Phaser from 'phaser';
import { CANVAS, FIELD } from '../sim/config';
import type { Door, Garden } from '../sim/garden';
import { edgePlanes, obstacleBounds, obstacleHull, type Level, type Obstacle, type ObstacleKind, type ZoneKind } from '../sim/level';
import type { Vec } from '../sim/world';
import { ANIMAL_FEET } from './chars';
import { ART, makeTexture, Painter } from './pixel';

// Procedural pixel textures for everything that is specific to this game (stations, plates,
// particles). Sizes are in art pixels; every image is shown at ART scale.

export const PAL = {
  outline: '#3b2a20',
  woodDark: '#7a4a2a',
  wood: '#a86a3c',
  woodMid: '#bf7f4a',
  woodLight: '#d89a5c',
  woodHi: '#e8b479',

  grassDark: '#4d8a36',
  grass: '#6aa846',
  grassLight: '#8cc659',
  dirtDark: '#a87c4c',
  dirt: '#c79c63',
  dirtLight: '#dcb57c',

  iceDeep: '#3f8fd0',
  ice: '#7cc0ee',
  iceLight: '#b8e2fb',
  iceWhite: '#eaf8ff',

  ironDark: '#231e21',
  iron: '#3d3438',
  ironLight: '#5e5157',
  coalHot: '#ffd04a',
  coal: '#ff7a2a',
  coalDeep: '#b8301a',

  hayDark: '#a8742a',
  hay: '#e0b245',
  hayLight: '#f5d673',
  twine: '#8a4b2a',

  cream: '#fff4dc',
  creamEdge: '#c9a77a',
  white: '#ffffff',
  gold: '#ffcc3a',
  goldDark: '#c98a1a',
  red: '#e0483c',
  green: '#5cc25c',
};

/** Art-pixel size of a world rect. */
const A = (v: number) => Math.round(v / 2);

export function buildTextures(scene: Phaser.Scene): void {
  buildFloor(scene);
  buildBlender(scene);
  buildPlates(scene);
  buildParticles(scene);
  buildUiBits(scene);
}

// ------------------------------------------------------------------ floor + strip

/** Deterministic hash noise so procedural tiles look the same every load. */
function hash(x: number, y: number, seed = 0): number {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function buildFloor(scene: Phaser.Scene): void {
  const w = A(FIELD.w);
  const h = A(FIELD.h);
  makeTexture(scene, 'floor', w, h, (p) => {
    // Warm wooden planks, 8 px tall rows with staggered seams, like a cozy farmhouse kitchen.
    const plankH = 8;
    for (let row = 0; row * plankH < h; row++) {
      const y = row * plankH;
      let x = -Math.floor(hash(row, 1) * 40);
      let n = 0;
      while (x < w) {
        const len = 28 + Math.floor(hash(row, n, 3) * 30);
        const tone = hash(row, n, 7);
        const base = tone < 0.33 ? PAL.woodMid : tone < 0.66 ? PAL.woodLight : '#cc8c51';
        p.rect(x, y, len, plankH, base);
        p.rect(x, y, len, 1, PAL.woodHi); // top highlight
        p.rect(x, y + plankH - 1, len, 1, PAL.wood); // bottom shade
        p.rect(x + len - 1, y, 1, plankH, PAL.woodDark); // seam
        // Grain flecks.
        for (let k = 0; k < len / 6; k++) {
          const gx = x + Math.floor(hash(row, n * 31 + k, 11) * len);
          const gy = y + 2 + Math.floor(hash(row, n * 17 + k, 13) * (plankH - 4));
          p.rect(gx, gy, 2 + Math.floor(hash(gx, gy) * 3), 1, PAL.wood);
        }
        // Nail heads at plank ends.
        p.px(x + 1, y + 2, PAL.woodDark).px(x + 1, y + plankH - 3, PAL.woodDark);
        x += len;
        n++;
      }
    }
  });
}

/** Grass palettes for the garden: everyday green, and golden autumn for the rush-hour finale. */
export const GARDEN_PALETTES = {
  day: {
    grass: PAL.grass, grassDark: PAL.grassDark, grassLight: PAL.grassLight,
    dirt: PAL.dirt, dirtDark: PAL.dirtDark, dirtLight: PAL.dirtLight,
    flowers: ['#ff6b8a', '#ffe066', '#ffffff', '#b48cff'],
  },
  rush: {
    grass: '#d9902e', grassDark: '#b0621f', grassLight: '#f4c04e',
    dirt: '#b9824a', dirtDark: '#8e5a2e', dirtLight: '#d8a868',
    flowers: ['#e0483c', '#ffd04a', '#ff8a3a', '#9c2f2a'],
  },
};
export type GardenPalette = (typeof GARDEN_PALETTES)['day'];

/** Min distance (screen px) from every art pixel's center to a set of polylines, within `reach`. */
function distanceField(paths: Vec[][], reach: number, w: number, h: number): Float32Array {
  const field = new Float32Array(w * h).fill(Infinity);
  for (const pts of paths) {
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy || 1;
      const x0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - reach) / 2));
      const x1 = Math.min(w - 1, Math.ceil((Math.max(a.x, b.x) + reach) / 2));
      const y0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - reach) / 2));
      const y1 = Math.min(h - 1, Math.ceil((Math.max(a.y, b.y) + reach) / 2));
      for (let ay = y0; ay <= y1; ay++) {
        for (let ax = x0; ax <= x1; ax++) {
          const px = ax * 2 + 1;
          const py = ay * 2 + 1;
          const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len2));
          const d = Math.hypot(a.x + dx * t - px, a.y + dy * t - py);
          const k = ay * w + ax;
          if (d < field[k]) field[k] = d;
        }
      }
    }
  }
  return field;
}

/**
 * The garden (the customers' order area) as one full-canvas texture: grass exactly where a dish
 * counts as delivered, dirt paths under the animals' feet, flowers and a stone kerb along the edge,
 * and holes for the burrows.
 */
export function buildGardenTexture(scene: Phaser.Scene, garden: Garden, key: string, pal: GardenPalette): void {
  const w = CANVAS.w / 2;
  const h = CANVAS.h / 2;
  const { reach } = garden;
  const ribbons = garden.ribbons[1] === garden.ribbons[-1] ? [garden.ribbons[1]] : [garden.ribbons[1], garden.ribbons[-1]];
  const ribbon = distanceField(ribbons.map((r) => r.points), reach, w, h);
  // Feet are drawn ANIMAL_FEET below the body centers the lanes describe.
  const feet = distanceField([1, -1].map((d) => garden.lanes[d as 1 | -1].points.map((p) => ({ x: p.x, y: p.y + ANIMAL_FEET }))), 12, w, h);
  const rgb = (hex: string) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
  const C = {
    grass: rgb(pal.grass), dark: rgb(pal.grassDark), light: rgb(pal.grassLight),
    dirt: rgb(pal.dirt), dirtDark: rgb(pal.dirtDark), dirtLight: rgb(pal.dirtLight),
    kerb: rgb('#9a9488'), kerbLight: rgb('#c4beb2'), kerbDark: rgb('#6e695f'),
    flowers: pal.flowers.map(rgb), gold: rgb(PAL.gold),
  };
  makeTexture(scene, key, w, h, (p) => {
    const img = p.ctx.createImageData(w, h);
    const put = (x: number, y: number, c: number[]) => {
      if (x < 0 || y < 0 || x >= w || y >= h || ribbon[y * w + x] > reach - 4) return;
      const i = (y * w + x) * 4;
      img.data.set(c, i);
      img.data[i + 3] = 255;
    };
    for (let ay = 0; ay < h; ay++) {
      for (let ax = 0; ax < w; ax++) {
        const d = ribbon[ay * w + ax];
        if (d > reach) continue;
        let c: number[];
        if (d > reach - 4) {
          // Stone kerb where the garden meets the kitchen floor.
          const edge = (ax + ay) % 6 === 0;
          c = d > reach - 1.5 ? C.kerbDark : edge ? C.kerbDark : d < reach - 3 ? C.kerbLight : C.kerb;
        } else {
          const f = feet[ay * w + ax];
          const wob = hash(ax >> 2, ay >> 2, 21) * 2;
          if (f < 8 + wob) {
            c = f > 6.5 + wob ? C.dirtDark : f < 2 && hash(ax, ay, 31) < 0.3 ? C.dirtLight : C.dirt;
            const r = hash(ax, ay, 32);
            if (r < 0.05) c = C.dirtDark;
            else if (r < 0.1) c = C.dirtLight;
          } else {
            const r = hash(ax, ay, 5);
            c = r < 0.06 ? C.dark : r < 0.1 ? C.light : C.grass;
          }
        }
        const i = (ay * w + ax) * 4;
        img.data.set(c, i);
        img.data[i + 3] = 255;
      }
    }
    // Grass tufts and flowers, scattered on grass only.
    for (let i = 0; i < 1400; i++) {
      const x = Math.floor(hash(i, 9) * w);
      const y = Math.floor(hash(i, 10) * h);
      const d = ribbon[y * w + x];
      if (d > reach - 7 || feet[y * w + x] < 12) continue;
      if (i % 4 === 0 && d > reach - 22) {
        const c = C.flowers[i % C.flowers.length];
        put(x, y - 1, c); put(x - 1, y, c); put(x + 1, y, c); put(x, y + 1, c); put(x, y, C.gold);
      } else {
        put(x, y, C.light); put(x - 1, y + 1, C.light); put(x + 1, y + 1, C.light);
      }
    }
    // Burrows: a dark hole with a dirt mound, where the animals' feet go in.
    for (const door of garden.doors) {
      if (door.kind !== 'burrow') continue;
      const cx = (door.at.x) / 2;
      const cy = (door.at.y + ANIMAL_FEET) / 2;
      for (let y = Math.floor(cy - 10); y <= cy + 10; y++) {
        for (let x = Math.floor(cx - 18); x <= cx + 18; x++) {
          const e = ((x + 0.5 - cx) / 16) ** 2 + ((y + 0.5 - cy) / 8) ** 2;
          const rim = ((x + 0.5 - cx) / 19) ** 2 + ((y + 0.5 - cy) / 10.5) ** 2;
          if (e <= 1) put(x, y, e < 0.45 ? [20, 12, 8] : y < cy ? [46, 30, 20] : [72, 48, 30]);
          else if (rim <= 1) put(x, y, hash(x, y, 77) < 0.3 ? C.dirtDark : y < cy ? C.dirtLight : C.dirt);
        }
      }
    }
    p.ctx.putImageData(img, 0, 0);
  });
}

// ------------------------------------------------------------------ zones

/** Zone texture for one size (built on first use). Grill has two frames for flickering coals. */
export function zoneKey(scene: Phaser.Scene, kind: ZoneKind, ww: number, wh: number, frame = 0): string {
  const w = A(ww);
  const h = A(wh);
  const key = `zone-${kind}-${w}x${h}-${frame}`;
  if (scene.textures.exists(key)) return key;
  if (kind === 'freeze') {
    makeTexture(scene, key, w, h, (p) => {
      p.rrect(0, 0, w, h, 3, PAL.iceDeep);
      p.rrect(1, 1, w - 2, h - 2, 3, PAL.ice);
      p.rrect(2, 2, w - 4, h - 4, 2, PAL.iceLight);
      for (let x = 12; x < w - 4; x += 12) p.rect(x, 3, 1, h - 6, PAL.ice);
      for (let y = 12; y < h - 4; y += 12) p.rect(3, y, w - 6, 1, PAL.ice);
      for (let i = 0; i < (w * h) / 60; i++) {
        const x = 3 + Math.floor(hash(i, 50) * (w - 6));
        const y = 3 + Math.floor(hash(i, 51) * (h - 6));
        p.px(x, y, hash(i, 52) < 0.5 ? PAL.iceWhite : PAL.ice);
      }
      for (let x = 2; x < w - 2; x += 3) {
        p.rect(x, 0, 3, 2, PAL.iceWhite);
        p.rect(x, h - 2, 3, 2, PAL.iceWhite);
      }
    });
  } else {
    makeTexture(scene, key, w, h, (p) => {
      p.rrect(0, 0, w, h, 3, PAL.outline);
      p.rrect(1, 1, w - 2, h - 2, 3, PAL.ironLight);
      p.rrect(2, 2, w - 4, h - 4, 2, PAL.ironDark);
      for (let y = 4; y < h - 4; y++) {
        for (let x = 4; x < w - 4; x++) {
          const r = hash(x >> 1, y >> 1, 60 + frame);
          p.px(x, y, r < 0.25 ? PAL.coalHot : r < 0.65 ? PAL.coal : PAL.coalDeep);
        }
      }
      for (let x = 5; x < w - 4; x += 5) {
        p.rect(x, 3, 2, h - 6, PAL.iron);
        p.rect(x, 3, 1, h - 6, PAL.ironLight);
      }
      p.rect(3, 3, w - 6, 1, PAL.ironLight);
      p.rect(3, h - 4, w - 6, 1, PAL.iron);
    });
  }
  return key;
}

/** Bake the fixed orientation onto the art grid; reuse texture slots across random rounds. */
export function obstacleKey(scene: Phaser.Scene, o: Obstacle, index: number): string {
  const key = `obstacle-${index}`;
  const material = document.createElement('canvas');
  material.width = A(o.w);
  material.height = A(o.h);
  paintObstacle(new Painter(material.getContext('2d')!), o.kind, material.width, material.height);
  const bounds = obstacleBounds(o);
  const w = 2 * Math.ceil(bounds.w / (2 * ART)), h = 2 * Math.ceil(bounds.h / (2 * ART));
  const faces = edgePlanes(obstacleHull(o));
  makeTexture(scene, key, w, h, (p) => {
    p.ctx.save();
    p.ctx.translate(w / 2, h / 2);
    p.ctx.rotate(o.angle ?? 0);
    p.ctx.drawImage(material, -o.w / (2 * ART), -o.h / (2 * ART), o.w / ART, o.h / ART);
    p.ctx.restore();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const dx = (x + 0.5 - w / 2) * ART, dy = (y + 0.5 - h / 2) * ART;
      const inset = Math.min(...faces.map(({ n, c }) => n.x * dx + n.y * dy - c));
      if (inset < 0) p.ctx.clearRect(x, y, 1, 1);
      else if (inset < ART) p.px(x, y, PAL.outline);
      else if (inset < ART * 2) p.px(x, y, dy < 0 ? '#ffffff55' : '#321c1944');
    }
  });
  return key;
}

function paintObstacle(p: Painter, kind: ObstacleKind, w: number, h: number): void {
  if (kind === 'foam') return paintHay(p, w, h);
  if (kind === 'light') {
    // Puffy pink cushion with a button tuft.
    p.rrect(0, 0, w, h, 3, '#a8506a');
    p.rrect(1, 1, w - 2, h - 2, 3, '#ff9fbd');
    p.rect(3, 2, w - 6, 1, '#ffd0de');
    p.rect(3, h - 3, w - 6, 1, '#e77c9c');
    for (let x = Math.floor(w / 4); x < w - 2; x += Math.floor(w / 4)) p.px(x, Math.floor(h / 2), '#c45a7a');
    return;
  }
  if (kind === 'heavy') {
    // Dark iron-banded crate: reads as "won't budge".
    p.rrect(0, 0, w, h, 1, PAL.outline);
    p.rect(1, 1, w - 2, h - 2, '#5a3a22');
    for (let y = 3; y < h - 2; y += 4) p.rect(2, y, w - 4, 1, '#4a2e1a');
    p.rect(1, 1, w - 2, 2, '#6e6e78').rect(1, h - 3, w - 2, 2, '#6e6e78');
    p.rect(1, 1, 2, h - 2, '#6e6e78').rect(w - 3, 1, 2, h - 2, '#6e6e78');
    for (const [x, y] of [[2, 2], [w - 3, 2], [2, h - 3], [w - 3, h - 3]]) p.px(x, y, '#c8c8d0');
    p.rect(3, 3, w - 6, 1, '#7a5230');
    return;
  }
  // Brittle: terracotta block with cracks — one good hit shatters it.
  p.rrect(0, 0, w, h, 2, PAL.outline);
  p.rrect(1, 1, w - 2, h - 2, 2, '#d9774a');
  p.rect(2, 1, w - 4, 1, '#f29a6a');
  p.rect(2, h - 2, w - 4, 1, '#a8502a');
  let x = Math.floor(w * 0.3);
  for (let y = 2; y < h - 2; y++) {
    p.px(x, y, '#6a2a12');
    x += hash(x, y, 77) < 0.5 ? 1 : -1;
  }
  x = Math.floor(w * 0.7);
  for (let y = h - 3; y > h / 2; y--) {
    p.px(x, y, '#6a2a12');
    x += hash(x, y, 78) < 0.5 ? 1 : -1;
  }
}

/**
 * Everything outside the level's convex outline: a dark stone surround with a wooden trim along
 * the walls. Drawn above the animals so they can walk in from under the side walls.
 */
export function buildLevelWalls(scene: Phaser.Scene, level: Level, doors: Door[], key: string): void {
  const w = CANVAS.w / 2;
  const h = CANVAS.h / 2;
  const cx = level.shape.reduce((s, q) => s + q.x, 0) / level.shape.length;
  const cy = level.shape.reduce((s, q) => s + q.y, 0) / level.shape.length;
  const planes = level.shape.map((a, i) => {
    const b = level.shape[(i + 1) % level.shape.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    let n = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
    if (n.x * (cx - a.x) + n.y * (cy - a.y) < 0) n = { x: -n.x, y: -n.y };
    return { n, c: n.x * a.x + n.y * a.y };
  });
  // Gates: a dark doorway through the wall, `open` px either side of where the lane crosses it.
  const open = 40;
  const gates = doors
    .filter((d) => d.kind === 'gate' && d.at.y > FIELD.y + 1)
    .map((d) => {
      const wall = planes.reduce((best, q) => (Math.abs(q.n.x * d.at.x + q.n.y * d.at.y - q.c) < Math.abs(best.n.x * d.at.x + best.n.y * d.at.y - best.c) ? q : best));
      return { at: d.at, t: { x: -wall.n.y, y: wall.n.x } };
    });
  const rgb = (hex: string) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
  const tunnel = rgb('#1a120e');
  const tunnelMid = rgb('#2a1d16');
  const stoneA = rgb('#4a3f3a');
  const stoneB = rgb('#3e3430');
  const mortar = rgb('#2c2421');
  const trimDark = rgb(PAL.outline);
  const trim = rgb(PAL.wood);
  const trimLight = rgb(PAL.woodLight);
  makeTexture(scene, key, w, h, (p) => {
    const img = p.ctx.createImageData(w, h);
    for (let ay = 0; ay < h; ay++) {
      for (let ax = 0; ax < w; ax++) {
        const x = ax * 2 + 1;
        const y = ay * 2 + 1;
        let d = -Infinity; // signed distance outside the polygon (px)
        for (const { n, c } of planes) d = Math.max(d, c - (n.x * x + n.y * y));
        if (d <= 0 || y < FIELD.y) continue;
        let col: number[];
        const along = d > 16 ? Infinity : gates.reduce((m, g) => Math.min(m, Math.abs((x - g.at.x) * g.t.x + (y - g.at.y) * g.t.y)), Infinity);
        if (along <= open) {
          // A dark gap in the trim; past it the animals walk on under the stones.
          col = d <= 13 ? (d <= 3 ? tunnelMid : tunnel) : mortar;
        } else if (along <= open + 6) {
          col = d <= 2 ? trimLight : d <= 14 ? trim : trimDark; // wooden door posts
        } else if (d <= 2) col = trimLight;
        else if (d <= 8) col = trim;
        else if (d <= 11) col = trimDark;
        else {
          // Staggered stone bricks.
          const row = Math.floor(ay / 6);
          const off = row % 2 ? 6 : 0;
          const edge = ay % 6 === 0 || (ax + off) % 12 === 0;
          col = edge ? mortar : hash(Math.floor((ax + off) / 12), row, 9) < 0.5 ? stoneA : stoneB;
        }
        const i = (ay * w + ax) * 4;
        img.data[i] = col[0];
        img.data[i + 1] = col[1];
        img.data[i + 2] = col[2];
        img.data[i + 3] = 255;
      }
    }
    p.ctx.putImageData(img, 0, 0);
  });
}

function paintHay(p: Painter, w: number, h: number): void {
  p.rrect(0, 0, w, h, 2, PAL.outline);
  p.rrect(1, 1, w - 2, h - 2, 2, PAL.hay);
  p.rect(2, 1, w - 4, 1, PAL.hayLight);
  p.rect(2, h - 2, w - 4, 1, PAL.hayDark);
  // Straw strands.
  for (let i = 0; i < w * 1.2; i++) {
    const x = 2 + Math.floor(hash(i, 70) * (w - 4));
    const y = 2 + Math.floor(hash(i, 71) * (h - 4));
    p.rect(x, y, 2 + Math.floor(hash(i, 72) * 3), 1, hash(i, 73) < 0.5 ? PAL.hayLight : PAL.hayDark);
  }
  // Twine bands.
  for (const bx of [Math.floor(w * 0.28), Math.floor(w * 0.68)]) {
    p.rect(bx, 1, 2, h - 2, PAL.twine);
    p.rect(bx, 1, 1, h - 2, '#b06a3a');
  }
}

// ------------------------------------------------------------------ blender

function buildBlender(scene: Phaser.Scene): void {
  // Top-down: wooden base ring, steel collar, glass jar.
  makeTexture(scene, 'blender-base', 40, 40, (p) => {
    p.disc(20, 20, 20, PAL.outline);
    p.disc(20, 20, 19, PAL.woodDark);
    p.disc(20, 20, 18, PAL.wood);
    p.ring(20, 20, 18, 1, PAL.woodMid);
    p.disc(20, 20, 15, PAL.outline);
    p.disc(20, 20, 14, '#9aa6ad');
    p.ring(20, 20, 14, 1, '#cfd8dc');
    p.disc(20, 20, 12, '#2c3a44');
    // Control knob.
    p.rect(18, 36, 4, 3, PAL.red).px(19, 36, '#ff8a80');
  });
  makeTexture(scene, 'blender-glass', 24, 24, (p) => {
    p.ring(12, 12, 12, 1, '#dff3ff');
    // Glare.
    p.rect(6, 5, 3, 1, PAL.white).rect(5, 6, 1, 3, PAL.white).px(7, 7, PAL.white);
  });
  for (const frame of [0, 1]) {
    makeTexture(scene, `blender-blades-${frame}`, 15, 15, (p) => {
      const c = '#e7edf0';
      const d = '#9aa6ad';
      if (frame === 0) {
        p.rect(1, 7, 13, 1, c).rect(7, 1, 1, 13, c).rect(1, 8, 13, 1, d).rect(8, 1, 1, 13, d);
      } else {
        for (let i = 2; i < 13; i++) {
          p.px(i, i, c).px(14 - i, i, c).px(i + 1, i, d).px(15 - i, i, d);
        }
      }
      p.disc(7.5, 7.5, 2, '#5e6a70').px(7, 7, PAL.white);
    });
  }
  makeTexture(scene, 'blender-liquid', 24, 24, (p) => {
    p.disc(12, 12, 11, PAL.white);
    // Swirl highlight so rotation reads as spinning liquid.
    for (let a = 0; a < 5; a += 0.08) {
      const r = 2 + a * 1.6;
      p.px(12 + Math.cos(a * 1.6) * r, 12 + Math.sin(a * 1.6) * r, '#d8d8d8');
    }
  });
}

// ------------------------------------------------------------------ plates (item backing)

function buildPlates(scene: Phaser.Scene): void {
  // Item disc 20×20 art px: fill = temperature, rim drawn separately in the owner's color.
  makeTexture(scene, 'plate-plain', 20, 20, (p) => {
    p.disc(10, 10, 9, PAL.creamEdge);
    p.disc(10, 10, 8, PAL.cream);
    p.ring(10, 10, 6, 1, '#f1e2c2');
  });
  makeTexture(scene, 'plate-iced', 20, 20, (p) => {
    p.disc(10, 10, 9, PAL.iceDeep);
    p.disc(10, 10, 8, PAL.iceLight);
    p.ring(10, 10, 8, 1, PAL.ice);
    for (const [x, y] of [[4, 6], [14, 5], [15, 13], [5, 14], [10, 3], [3, 10], [17, 9], [10, 17]]) p.px(x, y, PAL.white);
  });
  makeTexture(scene, 'plate-grilled', 20, 20, (p) => {
    p.disc(10, 10, 9, '#8a3d12');
    p.disc(10, 10, 8, '#f2953e');
    p.ring(10, 10, 8, 1, '#d46a22');
    // Diagonal grill marks.
    for (let k = -12; k <= 12; k += 4) {
      for (let i = 0; i < 20; i++) {
        const x = i;
        const y = i + k;
        const dx = x + 0.5 - 10;
        const dy = y + 0.5 - 10;
        if (dx * dx + dy * dy <= 7.5 * 7.5) p.px(x, y, '#6a2a0c');
      }
    }
  });
  // White rings tinted per owner; halves for shared dishes.
  makeTexture(scene, 'owner-ring', 24, 24, (p) => p.ring(12, 12, 12, 2, PAL.white));
  makeTexture(scene, 'owner-ring-left', 24, 24, (p) => {
    p.ring(12, 12, 12, 2, PAL.white);
    p.ctx.clearRect(12, 0, 12, 24);
  });
  makeTexture(scene, 'owner-ring-right', 24, 24, (p) => {
    p.ring(12, 12, 12, 2, PAL.white);
    p.ctx.clearRect(0, 0, 12, 24);
  });
  // "Someone ordered this!" halo: dashed gold ring.
  makeTexture(scene, 'halo', 32, 32, (p) => {
    for (let a = 0; a < Math.PI * 2; a += 0.05) {
      const seg = Math.floor((a / (Math.PI * 2)) * 16);
      if (seg % 2) continue;
      p.px(16 + Math.cos(a) * 15 - 0.5, 16 + Math.sin(a) * 15 - 0.5, PAL.white);
      p.px(16 + Math.cos(a) * 14 - 0.5, 16 + Math.sin(a) * 14 - 0.5, PAL.white);
    }
  });
  makeTexture(scene, 'shadow', 16, 6, (p) => {
    p.rrect(0, 0, 16, 6, 2, '#000000');
  });
  makeTexture(scene, 'shadow-big', 28, 8, (p) => {
    p.rrect(0, 0, 28, 8, 3, '#000000');
  });
  // Temperature badges.
  makeTexture(scene, 'badge-iced', 9, 9, (p) => {
    p.disc(4.5, 4.5, 4.5, PAL.iceDeep);
    p.rect(4, 1, 1, 7, PAL.white).rect(1, 4, 7, 1, PAL.white).px(2, 2, PAL.white).px(6, 2, PAL.white).px(2, 6, PAL.white).px(6, 6, PAL.white);
  });
  makeTexture(scene, 'badge-grilled', 9, 9, (p) => {
    p.disc(4.5, 4.5, 4.5, '#b8301a');
    p.map(2, 1, ['..o..', '.oo..', '.ooo.', 'oyyoo', 'oyyyo', '.ooo.'], { o: '#ff8a2a', y: PAL.coalHot });
  });
}

// ------------------------------------------------------------------ particles

function buildParticles(scene: Phaser.Scene): void {
  makeTexture(scene, 'p-px', 1, 1, (p) => p.px(0, 0, PAL.white));
  makeTexture(scene, 'p-sparkle', 7, 7, (p) =>
    p.rect(3, 0, 1, 7, PAL.white).rect(0, 3, 7, 1, PAL.white).rect(2, 2, 3, 3, PAL.white),
  );
  makeTexture(scene, 'p-puff', 8, 8, (p) => p.disc(4, 4, 4, PAL.white));
  makeTexture(scene, 'p-snow', 5, 5, (p) =>
    p.px(2, 0, PAL.white).px(2, 4, PAL.white).px(0, 2, PAL.white).px(4, 2, PAL.white).px(2, 2, PAL.white).px(1, 1, PAL.white).px(3, 3, PAL.white).px(1, 3, PAL.white).px(3, 1, PAL.white),
  );
  makeTexture(scene, 'p-flame', 5, 7, (p) =>
    p.map(0, 0, ['..w..', '.ww..', '.www.', 'wwwww', 'wwwww', 'wwwww', '.www.'], { w: PAL.white }),
  );
  makeTexture(scene, 'p-heart', 7, 6, (p) =>
    p.map(0, 0, ['.r.r.', 'rrrrr', 'rrrrr', '.rrr.', '..r..'].map((r) => ` ${r} `.slice(0, 7)), { r: PAL.white }),
  );
  makeTexture(scene, 'p-coin', 8, 8, (p) => {
    p.disc(4, 4, 4, PAL.goldDark);
    p.disc(4, 4, 3, PAL.gold);
    p.rect(3, 2, 1, 4, '#fff3a8');
    p.rect(4, 2, 1, 4, PAL.goldDark);
  });
  makeTexture(scene, 'p-steam', 6, 6, (p) => p.disc(3, 3, 3, PAL.white));
}

// ------------------------------------------------------------------ small UI bits

function buildUiBits(scene: Phaser.Scene): void {
  makeTexture(scene, 'ui-star', 7, 7, (p) =>
    p.map(0, 0, ['...y...', '..yyy..', 'yyyyyyy', '.yyyyy.', '..yyy..', '.yy.yy.', 'y.....y'], { y: PAL.gold }),
  );
  makeTexture(scene, 'ui-star-empty', 7, 7, (p) =>
    p.map(0, 0, ['...y...', '..yyy..', 'yyyyyyy', '.yyyyy.', '..yyy..', '.yy.yy.', 'y.....y'], { y: '#c9b89a' }),
  );
  makeTexture(scene, 'ui-arrow', 5, 5, (p) => p.map(0, 0, ['..w..', '...w.', 'wwwww', '...w.', '..w..'], { w: PAL.outline }));
  makeTexture(scene, 'ui-plus', 5, 5, (p) => p.map(0, 0, ['..w..', '..w..', 'wwwww', '..w..', '..w..'], { w: PAL.outline }));
  makeTexture(scene, 'claw', 9, 9, (p) =>
    p.map(0, 0, ['o.......o', 'oo.....oo', '.oo...oo.', '..osssso.', '...sss...', '...sss...', '...sss...', '....s....', '.........'], {
      o: '#5e6a70',
      s: '#cfd8dc',
    }),
  );

  // Keycaps in the Ninja Adventure key style; the glyph is drawn as text on top.
  for (const [key, w] of [['keycap', 13], ['keycap-wide', 27]] as const) {
    makeTexture(scene, key, w, 13, (p) => {
      p.rrect(0, 0, w, 13, 2, '#131b1b');
      p.rrect(1, 1, w - 2, 11, 1, '#56634d');
      p.rrect(1, 1, w - 2, 9, 1, '#8d977f');
    });
  }
  makeTexture(scene, 'player-marker', 24, 8, (p) => {
    p.rrect(0, 0, 24, 8, 3, PAL.white);
    p.rrect(2, 2, 20, 4, 2, '#00000000');
    p.ctx.clearRect(3, 2, 18, 4);
  });
  makeTexture(scene, 'select-arrow', 7, 5, (p) => p.map(0, 0, ['ooooooo', '.wwwww.', '..www..', '...w...', '.......'], { o: PAL.outline, w: PAL.white }));
  makeTexture(scene, 'crate', 22, 14, (p) => {
    p.rrect(0, 0, 22, 14, 1, PAL.outline);
    p.rect(1, 1, 20, 12, PAL.wood);
    p.rect(1, 1, 20, 3, PAL.woodDark); // open top: shadowy inside
    p.rect(1, 5, 20, 1, PAL.woodLight);
    p.rect(1, 9, 20, 1, PAL.woodLight);
    p.rect(1, 12, 20, 1, PAL.woodDark);
    p.rect(3, 4, 1, 9, PAL.woodDark).rect(18, 4, 1, 9, PAL.woodDark);
  });
  // Speech bubble: 64×24 body + 4 px tail, plus a fatter outline used as a gold "wanted" glow.
  const bw = 64;
  const bh = 24;
  makeTexture(scene, 'bubble', bw, bh + 4, (p) => {
    p.rrect(0, 0, bw, bh, 3, PAL.outline);
    p.rrect(1, 1, bw - 2, bh - 2, 3, '#fffaf0');
    p.rect(2, bh - 3, bw - 4, 1, '#eadfc8');
    p.map(bw / 2 - 4, bh - 1, ['oowwwoo', '.owwo..', '..oo...', '..o....'], { o: PAL.outline, w: '#fffaf0' });
  });
  makeTexture(scene, 'bubble-glow', bw + 4, bh + 8, (p) => {
    p.rrect(0, 0, bw + 4, bh + 4, 4, PAL.white);
    p.ctx.clearRect(3, 3, bw - 2, bh - 2);
  });
}

/** 8×8 versions of the food icons for recipe hints (box-filtered, then alpha-thresholded). */
export function buildMiniIcons(scene: Phaser.Scene, keys: { from: string; to: string }[]): void {
  for (const { from, to } of keys) {
    const src = scene.textures.get(from).getSourceImage() as HTMLImageElement;
    makeTexture(scene, to, 8, 8, (p) => {
      p.ctx.imageSmoothingEnabled = true;
      p.ctx.imageSmoothingQuality = 'high';
      p.ctx.drawImage(src, 0, 0, src.width, src.height, 0, 0, 8, 8);
      const img = p.ctx.getImageData(0, 0, 8, 8);
      for (let i = 3; i < img.data.length; i += 4) img.data[i] = img.data[i] > 100 ? 255 : 0;
      p.ctx.putImageData(img, 0, 0);
    });
  }
}
