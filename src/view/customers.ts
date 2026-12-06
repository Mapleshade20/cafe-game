import Phaser from 'phaser';
import { FIELD } from '../sim/config';
import type { Customer } from '../sim/customers';
import { edgePlanes } from '../sim/level';
import type { Game } from '../sim/game';
import { ingredientsOf, isRawBase, type Base } from '../sim/recipes';
import { ANIMAL_FEET, ANIMAL_SHEETS } from './chars';
import type { ItemSprites } from './items';
import { foodKey, miniFoodKey } from './items';
import { ART, snap } from './pixel';
import { COLORS, DEPTH } from './theme';

/** Bubble geometry in screen px, relative to the bubble's top-left. */
export const BUBBLE = { w: 128, h: 48, tail: 8 };
const HEAD = ANIMAL_FEET - 32 * ART;

class CustomerSprite {
  readonly root: Phaser.GameObjects.Container;
  readonly animal: Phaser.GameObjects.Sprite;
  readonly shadow: Phaser.GameObjects.Image;
  readonly bubble: Phaser.GameObjects.Container;
  readonly bubbleBg: Phaser.GameObjects.Image;
  readonly bubbleGlow: Phaser.GameObjects.Image;
  readonly patience: Phaser.GameObjects.Graphics;
  readonly bang: Phaser.GameObjects.Image;
  lastX: number;
  hop = 0;
  bangPop = 0;
  seen = true;
  /** Small happy/angry hop when leaving. */
  mood: Customer['mood'] = null;

  constructor(
    scene: Phaser.Scene,
    readonly c: Customer,
  ) {
    const sheet = ANIMAL_SHEETS[c.animal];
    this.shadow = scene.add.image(0, ANIMAL_FEET - 4, 'shadow-big').setScale(ART).setAlpha(0.2);
    this.animal = scene.add.sprite(0, ANIMAL_FEET, sheet.key, 0).setScale(ART).setOrigin(0.5, 1);
    this.animal.play(`${c.animal}-idle`);
    this.animal.anims.setProgress(Math.random());
    this.bang = scene.add.image(0, HEAD, 'emote-bang').setScale(ART).setVisible(false).setOrigin(0.5, 1);
    this.root = scene.add.container(snap(c.x), snap(c.y), [this.shadow, this.animal, this.bang]).setDepth(DEPTH.customers);

    // Order bubble: dish (as it will look when served) + recipe + stars + patience bar.
    this.bubbleGlow = scene.add.image(-2 * ART, -2 * ART, 'bubble-glow').setScale(ART).setOrigin(0).setTint(COLORS.gold).setVisible(false);
    this.bubbleBg = scene.add.image(0, 0, 'bubble').setScale(ART).setOrigin(0);
    const parts: Phaser.GameObjects.GameObject[] = [this.bubbleGlow, this.bubbleBg];
    const dish = c.dish;
    parts.push(scene.add.image(26, 24, `plate-${dish.temp}`).setScale(ART));
    parts.push(scene.add.image(26, 22, foodKey(dish.base)).setScale(ART));
    if (dish.temp !== 'plain') parts.push(scene.add.image(42, 8, `badge-${dish.temp}`).setScale(ART));
    parts.push(...recipeIcons(scene, dish.base, dish.temp, 52, 12));
    for (let i = 0; i < 3; i++) {
      parts.push(scene.add.image(60 + i * 16, 28, i < dish.stars ? 'ui-star' : 'ui-star-empty').setScale(ART));
    }
    this.patience = scene.add.graphics();
    parts.push(this.patience);
    this.bubble = scene.add.container(0, 0, parts).setDepth(DEPTH.bubbles);
    this.lastX = c.x;
  }

  destroy(): void {
    this.root.destroy();
    this.bubble.destroy();
  }
}

/** Mini recipe: [a] (+ [b]) → temperature. Raw dishes show [a] → temp. */
function recipeIcons(scene: Phaser.Scene, base: Base, temp: string, x: number, y: number): Phaser.GameObjects.Image[] {
  const out: Phaser.GameObjects.Image[] = [];
  const parts = isRawBase(base) ? [base] : ingredientsOf(base);
  let cx = x;
  parts.forEach((b, i) => {
    if (i > 0) {
      out.push(scene.add.image(cx + 5, y, 'ui-plus').setScale(ART));
      cx += 10;
    }
    out.push(scene.add.image(cx + 8, y, miniFoodKey(b)).setScale(ART));
    cx += 16;
  });
  if (temp !== 'plain') {
    out.push(scene.add.image(cx + 6, y, 'ui-arrow').setScale(ART));
    cx += 12;
    out.push(scene.add.image(cx + 9, y, `badge-${temp}`).setScale(ART));
  }
  return out;
}

export class CustomerViews {
  private map = new Map<Customer, CustomerSprite>();
  private planes: ReturnType<typeof edgePlanes> | null = null;
  private lines: Phaser.GameObjects.Graphics;

  constructor(private scene: Phaser.Scene) {
    this.lines = scene.add.graphics().setDepth(DEPTH.customers - 1);
  }

  /** Nudge a bubble's top-left so the whole bubble stays inside the walls and below the HUD. */
  private fitBubble(game: Game, x: number, y: number): { x: number; y: number } {
    this.planes ??= edgePlanes(game.world.level.shape);
    const p = { x, y: Math.max(FIELD.y + 4, y) };
    for (let pass = 0; pass < 2; pass++) {
      for (const { n, c } of this.planes) {
        const corners = [[0, 0], [BUBBLE.w, 0], [0, BUBBLE.h], [BUBBLE.w, BUBBLE.h]];
        const depth = Math.min(...corners.map(([dx, dy]) => n.x * (p.x + dx) + n.y * (p.y + dy) - c)) - 4;
        if (depth < 0) {
          p.x -= n.x * depth;
          p.y -= n.y * depth;
        }
      }
    }
    return p;
  }

  sprite(c: Customer): CustomerSprite | undefined {
    return this.map.get(c);
  }

  onClaim(c: Customer): void {
    const s = this.map.get(c);
    if (s) s.bangPop = 1;
  }

  update(dt: number, time: number, game: Game, items: ItemSprites, lerp: (c: Customer) => { x: number; y: number }): void {
    for (const s of this.map.values()) s.seen = false;
    const g = this.lines.clear();
    // Dishes some animal in line is waiting for (on the field or in a hand): their bubbles glow.
    const available = [...game.items.list, ...game.players.map((p) => p.hand).filter((h) => h !== null)];
    const burrows = game.world.garden.doors.filter((d) => d.kind === 'burrow').map((d) => d.at);

    for (const c of game.customers.list) {
      let s = this.map.get(c);
      if (!s) {
        s = new CustomerSprite(this.scene, c);
        this.map.set(c, s);
      }
      s.seen = true;
      const pos = lerp(c);
      const moving = Math.abs(pos.x - s.lastX) > 0.05 || c.state === 'fetch';
      const dx = pos.x - s.lastX;
      s.lastX = pos.x;
      const sheet = ANIMAL_SHEETS[c.animal];

      // Walk = a little hop cycle, since the sheets only have idle frames.
      const speed = c.state === 'queue' ? 6 : 14;
      s.hop = moving ? Math.abs(Math.sin(time * speed + c.id)) : Math.max(0, s.hop - dt * 6);
      const hopPx = snap(s.hop * (c.state === 'queue' ? 4 : 8));
      s.root.setPosition(snap(pos.x), snap(pos.y));
      // Popping out of / dropping into a burrow: shrink toward the hole.
      // Two pixel-exact steps (full size, then half size) keep the sprite crisp.
      const sink = Math.min(1, ...burrows.map((b) => Math.hypot(pos.x - b.x, pos.y - b.y) / 48));
      s.animal.setScale(sink > 0.66 ? ART : ART / 2).setVisible(sink > 0.25);
      s.shadow.setVisible(sink > 0.5);
      s.animal.setY(ANIMAL_FEET - hopPx * sink);
      if (Math.abs(dx) > 0.01) s.animal.setFlipX(sheet.facesRight ? dx < 0 : dx > 0);
      s.shadow.setScale(ART * (1 - s.hop * 0.15), ART);
      s.root.setDepth(DEPTH.customers + pos.y / 1000);

      // Leaving: tinted by mood, carrying the dish overhead.
      if (c.state === 'leaving') {
        s.bubble.setVisible(false);
        // Reuse the "!" slot for a mood emote that floats over the head on the way out.
        s.bang.setTexture(c.mood === 'angry' ? 'emote-angry' : 'emote-heart').setVisible(sink > 0.66).setScale(ART).setY(HEAD - hopPx - (c.carrying ? 34 : 0));
        if (c.mood === 'angry') {
          s.animal.setTint(Math.floor(time * 10) % 2 ? 0xff8080 : 0xffffff);
          s.animal.setX(Math.floor(time * 30) % 2 ? ART : -ART);
        } else {
          s.animal.clearTint();
          if (c.carrying && sink > 0.25) {
            items.place(c.carrying, pos.x, pos.y + HEAD - 18 - hopPx, DEPTH.customers + 1);
          }
        }
        continue;
      }

      // Fetching: "!" + dotted line to the dish.
      s.bangPop = Math.max(0, s.bangPop - dt * 4);
      if (c.state === 'fetch' && c.target?.body) {
        s.bubble.setVisible(false);
        s.bang.setVisible(true).setScale(ART * (1 + s.bangPop * 0.6)).setY(HEAD - hopPx);
        const t = c.target.body.position;
        const from = { x: pos.x, y: pos.y - 16 };
        g.fillStyle(COLORS.gold, 1);
        const len = Math.hypot(t.x - from.x, t.y - from.y);
        const step = 12;
        for (let d = (time * 40) % step; d < len - 16; d += step) {
          g.fillRect(snap(from.x + ((t.x - from.x) * d) / len) - 2, snap(from.y + ((t.y - from.y) * d) / len) - 2, ART * 2, ART * 2);
        }
        continue;
      }

      s.bang.setVisible(false);
      s.animal.clearTint().setX(0);
      // Still under the wall at a gate, or deep in a burrow: no bubble yet.
      this.planes ??= edgePlanes(game.world.level.shape);
      const indoors = this.planes.every(({ n, c }) => n.x * pos.x + n.y * pos.y >= c + 8);
      s.bubble.setVisible(indoors && sink > 0.6);
      const frac = game.customers.patienceFraction(c);
      const b = this.fitBubble(game, pos.x - BUBBLE.w / 2, pos.y + HEAD - BUBBLE.h - BUBBLE.tail + 4);
      // Impatient animals' bubbles tremble.
      const tremble = frac < 0.25 ? (Math.floor(time * 20) % 2 ? ART : 0) : 0;
      s.bubble.setPosition(snap(b.x + tremble), snap(b.y));

      const wanted = available.some((i) => i.base === c.dish.base && i.temp === c.dish.temp);
      s.bubbleGlow.setVisible(wanted).setAlpha(0.6 + 0.4 * Math.sin(time * 8));

      const pg = s.patience.clear();
      const barX = 52;
      const barW = BUBBLE.w - barX - 8;
      const col = frac > 0.5 ? COLORS.good : frac > 0.25 ? COLORS.mid : COLORS.bad;
      pg.fillStyle(0x3b2a20, 1).fillRect(barX, 36, barW, 8);
      pg.fillStyle(0xe8dcc4, 1).fillRect(barX + 2, 38, barW - 4, 4);
      pg.fillStyle(col, 1).fillRect(barX + 2, 38, snap((barW - 4) * frac), 4);
    }

    for (const [c, s] of this.map) {
      if (!s.seen) {
        s.destroy();
        this.map.delete(c);
      }
    }
  }
}
