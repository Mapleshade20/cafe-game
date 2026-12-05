import Phaser from 'phaser';
import type { Item } from '../sim/items';
import type { Base } from '../sim/recipes';
import { ART, snap } from './pixel';
import { COLORS } from './theme';

export const FOOD_FILE: Record<Base, string> = {
  grass: 'grass',
  banana: 'banana',
  potato: 'potato',
  grassJuice: 'grass-juice',
  bananaMash: 'banana-mash',
  potatoMash: 'potato-mash',
  greenShake: 'green-shake',
  grassPotato: 'grassy-mash',
  sweetMash: 'sweet-mash',
  goop: 'goop',
};

export const foodKey = (base: Base) => `food-${base}`;
export const miniFoodKey = (base: Base) => `food-mini-${base}`;

/**
 * One dish on screen: plate (temperature) + owner ring + food icon + temperature badge, plus a
 * shadow and a "wanted" halo. The same sprite follows an item through hand → field → hook →
 * blender → animal, so pops and squashes carry across those hand-offs.
 */
export class ItemSprite extends Phaser.GameObjects.Container {
  readonly shadow: Phaser.GameObjects.Image;
  readonly halo: Phaser.GameObjects.Image;
  private readonly inner: Phaser.GameObjects.Container;
  private readonly plate: Phaser.GameObjects.Image;
  private readonly ringA: Phaser.GameObjects.Image;
  private readonly ringB: Phaser.GameObjects.Image;
  private readonly food: Phaser.GameObjects.Image;
  private readonly badge: Phaser.GameObjects.Image;
  private look = '';

  /** 0..1, decays; set on impacts. */
  squash = 0;
  squashX = true;
  /** Extra scale kick (temperature change, catch, eject), decays to 0. */
  pop = 0;
  /** Base scale (e.g. smaller inside the blender). */
  size = 1;
  /** Hop height in px drawn by lifting the sprite above its shadow. */
  lift = 0;
  /** An animal in line ordered exactly this; reset every frame. */
  wanted = false;
  /** Despawn blink progress 0..1, or null; reset every frame. */
  blink: number | null = null;
  seen = true;

  constructor(scene: Phaser.Scene) {
    super(scene, 0, 0);
    this.shadow = scene.add.image(0, 12, 'shadow').setScale(ART).setAlpha(0.18);
    this.halo = scene.add.image(0, 0, 'halo').setScale(ART).setTint(COLORS.gold).setVisible(false);
    this.plate = scene.add.image(0, 0, 'plate-plain').setScale(ART);
    this.ringA = scene.add.image(0, 0, 'owner-ring').setScale(ART);
    this.ringB = scene.add.image(0, 0, 'owner-ring-right').setScale(ART).setVisible(false);
    this.food = scene.add.image(0, -1 * ART, 'food-grass').setScale(ART);
    this.badge = scene.add.image(7 * ART, -7 * ART, 'badge-iced').setScale(ART).setVisible(false);
    this.inner = scene.add.container(0, 0, [this.plate, this.ringA, this.ringB, this.food, this.badge]);
    this.add([this.shadow, this.halo, this.inner]);
  }

  /** Re-skin if base / temperature / owner changed since the last frame. */
  sync(item: Item): void {
    const look = `${item.base}|${item.temp}|${item.owner}`;
    if (look === this.look) return;
    this.look = look;
    this.plate.setTexture(`plate-${item.temp}`);
    this.food.setTexture(foodKey(item.base));
    this.badge.setVisible(item.temp !== 'plain');
    if (item.temp !== 'plain') this.badge.setTexture(`badge-${item.temp}`);
    if (item.owner === 'shared') {
      this.ringA.setTexture('owner-ring-left').setTint(COLORS.players[0]);
      this.ringB.setVisible(true).setTint(COLORS.players[1]);
    } else {
      this.ringA.setTexture('owner-ring').setTint(COLORS.players[item.owner]);
      this.ringB.setVisible(false);
    }
  }

  hit(normalX: number, normalY: number, strength: number): void {
    this.squash = Math.min(1, Math.max(this.squash, strength));
    this.squashX = Math.abs(normalX) > Math.abs(normalY);
  }

  /** Per-frame animation; `dt` in seconds. */
  animate(dt: number, time: number): void {
    const { wanted, blink } = this;
    this.squash = Math.max(0, this.squash - dt * 7);
    this.pop = Math.max(0, this.pop - dt * 5);
    const s = this.squash;
    const k = this.size * (1 + this.pop * 0.45);
    const along = 1 - 0.35 * s;
    const across = 1 + 0.2 * s;
    this.inner.setScale(k * (this.squashX ? along : across), k * (this.squashX ? across : along));
    this.inner.y = -snap(this.lift);
    this.shadow.setScale(ART * this.size * (1 - Math.min(0.4, this.lift / 60)), ART * this.size);

    this.halo.setVisible(wanted);
    if (wanted) {
      const pulse = (Math.sin(time * 8) + 1) / 2;
      this.halo.setScale(ART * this.size * (1 + pulse * 0.12)).setAlpha(0.6 + pulse * 0.4);
      this.halo.rotation = 0;
    }
    // Despawn warning: blink faster as the end approaches.
    this.setAlpha(blink === null ? 1 : Math.sin(time * (10 + blink * 30)) > 0 ? 1 : 0.25);
  }
}

/** Tracks one ItemSprite per visible Item; anything not touched in a frame is destroyed. */
export class ItemSprites {
  private map = new Map<Item, ItemSprite>();

  constructor(private scene: Phaser.Scene) {}

  get(item: Item): ItemSprite {
    let s = this.map.get(item);
    if (!s) {
      s = new ItemSprite(this.scene);
      this.scene.add.existing(s);
      this.map.set(item, s);
    }
    s.seen = true;
    s.sync(item);
    return s;
  }

  peek(item: Item): ItemSprite | undefined {
    return this.map.get(item);
  }

  /** Place an item sprite this frame. */
  place(item: Item, x: number, y: number, depth: number, size = 1): ItemSprite {
    const s = this.get(item);
    s.setPosition(snap(x), snap(y)).setDepth(depth);
    s.size = size;
    return s;
  }

  beginFrame(): void {
    for (const s of this.map.values()) {
      s.seen = false;
      s.wanted = false;
      s.blink = null;
    }
  }

  /** Animates everything placed this frame and drops sprites for items that left the screen. */
  endFrame(dt: number, time: number): void {
    for (const [item, s] of this.map) {
      if (!s.seen) {
        s.destroy();
        this.map.delete(item);
      } else {
        s.animate(dt, time);
      }
    }
  }

  forEach(fn: (s: ItemSprite, item: Item) => void): void {
    this.map.forEach(fn);
  }
}
