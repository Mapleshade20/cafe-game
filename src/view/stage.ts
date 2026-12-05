import Phaser from 'phaser';
import { BLENDER, CANVAS, FIELD, QUEUE, STAFF, ZONES } from '../sim/config';
import type { Game } from '../sim/game';
import type { RawBase } from '../sim/recipes';
import { PAL, hayKey } from './art';
import { ART, artImage, makeTexture, pixelArc, snap } from './pixel';
import { COLORS, DEPTH, FONT, css } from './theme';

export const LIQUID: Record<RawBase, number> = { grass: 0x6cc04a, banana: 0xffd84a, potato: 0xd9b98a };

/** Everything that isn't an item, a player or an animal: room, zones, hay bales, blender. */
export class Stage {
  private grill: Phaser.GameObjects.Image;
  private hay: Phaser.GameObjects.Image[] = [];
  private hayKick = new Map<number, number>();
  private blender: Phaser.GameObjects.Container;
  private blenderLiquid: Phaser.GameObjects.Image;
  private blenderBlades: Phaser.GameObjects.Image;
  private blenderGfx: Phaser.GameObjects.Graphics;
  private bladeAngle = 0;
  private blenderKick = 0;
  private motor: Phaser.Sound.BaseSound | null = null;

  constructor(
    private scene: Phaser.Scene,
    private game: Game,
    motor: Phaser.Sound.BaseSound,
  ) {
    this.motor = motor;
    buildFrameTextures(scene);

    artImage(scene, FIELD.x, FIELD.y, 'floor').setOrigin(0).setDepth(DEPTH.floor);
    artImage(scene, QUEUE.rect.x, QUEUE.rect.y, 'strip').setOrigin(0).setDepth(DEPTH.floor + 1);

    // Frame: walls drawn above animals so they walk in from under the left wall and out on the right.
    artImage(scene, 0, 0, 'wall-left').setOrigin(0).setDepth(DEPTH.walls);
    artImage(scene, CANVAS.w - FIELD.x, 0, 'wall-right').setOrigin(0).setDepth(DEPTH.walls);
    artImage(scene, 0, FIELD.y + FIELD.h, 'wall-bottom').setOrigin(0).setDepth(DEPTH.walls);

    // Stations.
    STAFF.slots.forEach((slot, i) => {
      artImage(scene, slot.rect.x, slot.rect.y + 4, `rug-${i}`).setOrigin(0).setDepth(DEPTH.stations);
    });

    // Freeze / grill.
    const fz = ZONES.freeze;
    artImage(scene, fz.x, fz.y, 'zone-freeze').setOrigin(0).setDepth(DEPTH.zones);
    this.plaque(fz.x + fz.w / 2, fz.y - 2, 'FREEZE', COLORS.iceDeep);
    scene.add
      .particles(0, 0, 'p-snow', {
        emitZone: { type: 'random', source: new Phaser.Geom.Rectangle(fz.x + 6, fz.y + 6, fz.w - 12, fz.h - 12) } as never,
        frequency: 160,
        lifespan: 1400,
        speedY: { min: 6, max: 18 },
        speedX: { min: -8, max: 8 },
        scale: ART,
        alpha: { start: 0.9, end: 0 },
        tint: [0xffffff, 0xeaf8ff],
      })
      .setDepth(DEPTH.zones + 1);

    const gr = ZONES.grill;
    this.grill = artImage(scene, gr.x, gr.y, 'zone-grill-0').setOrigin(0).setDepth(DEPTH.zones);
    this.plaque(gr.x + gr.w / 2, gr.y - 2, 'GRILL', COLORS.fire);
    scene.add
      .particles(0, 0, 'p-px', {
        emitZone: { type: 'random', source: new Phaser.Geom.Rectangle(gr.x + 8, gr.y + 8, gr.w - 16, gr.h - 16) } as never,
        frequency: 70,
        lifespan: { min: 500, max: 1000 },
        speedY: { min: -60, max: -25 },
        speedX: { min: -10, max: 10 },
        scale: { start: ART, end: ART * 0.5 },
        color: [0xfff1a8, 0xffd04a, 0xff7a2a, 0xb8301a],
        alpha: { start: 1, end: 0 },
      })
      .setDepth(DEPTH.zones + 1);
    scene.time.addEvent({
      delay: 140,
      loop: true,
      callback: () => this.grill.setTexture(this.grill.texture.key === 'zone-grill-0' ? 'zone-grill-1' : 'zone-grill-0'),
    });

    // Hay bales (the soft, pushable "foam" blocks).
    for (const body of game.world.foams) {
      const w = body.bounds.max.x - body.bounds.min.x;
      const h = body.bounds.max.y - body.bounds.min.y;
      const img = artImage(scene, body.position.x, body.position.y, hayKey(w, h)).setDepth(DEPTH.foams);
      img.setData('bodyId', body.id);
      this.hay.push(img);
    }

    // Blender.
    const { center } = BLENDER;
    const base = scene.add.image(0, 0, 'blender-base').setScale(ART);
    this.blenderLiquid = scene.add.image(0, 0, 'blender-liquid').setScale(ART).setVisible(false);
    this.blenderBlades = scene.add.image(0, 0, 'blender-blades-0').setScale(ART);
    const glass = scene.add.image(0, 0, 'blender-glass').setScale(ART);
    this.blender = scene.add.container(snap(center.x), snap(center.y), [base, this.blenderLiquid, this.blenderBlades, glass]).setDepth(DEPTH.blender);
    this.blenderGfx = scene.add.graphics().setDepth(DEPTH.blender + 1);
    this.plaque(center.x, center.y - 54, 'BLENDER', 0x56a35a);
  }

  private plaque(x: number, y: number, text: string, color: number): void {
    const t = this.scene.add
      .text(snap(x), snap(y), text, { fontFamily: FONT.pixel, fontSize: '16px', color: '#ffffff' })
      .setOrigin(0.5)
      .setDepth(DEPTH.zones + 3);
    const w = Math.ceil(t.width / ART) + 8;
    const key = `plaque-${text}`;
    makeTexture(this.scene, key, w, 11, (p) => {
      p.rrect(0, 0, w, 11, 2, PAL.outline);
      p.rrect(1, 1, w - 2, 9, 2, css(color));
      p.rect(2, 1, w - 4, 1, '#ffffff55');
    });
    artImage(this.scene, x, y, key).setDepth(DEPTH.zones + 2);
  }

  kickHay(bodyId: number, strength: number): void {
    this.hayKick.set(bodyId, Math.max(this.hayKick.get(bodyId) ?? 0, strength));
  }

  kickBlender(strength: number): void {
    this.blenderKick = Math.max(this.blenderKick, strength);
  }

  update(dt: number, time: number, lerpBody: (id: number, x: number, y: number) => { x: number; y: number }): void {
    // Hay bales follow their (interpolated) bodies and wobble when hit.
    for (const img of this.hay) {
      const id = img.getData('bodyId') as number;
      const body = this.game.world.foams.find((b) => b.id === id)!;
      const p = lerpBody(id, body.position.x, body.position.y);
      img.setPosition(snap(p.x), snap(p.y));
      const k = Math.max(0, (this.hayKick.get(id) ?? 0) - dt * 4);
      this.hayKick.set(id, k);
      const wob = Math.sin(time * 40) * k;
      img.setScale(ART * (1 + 0.12 * wob), ART * (1 - 0.18 * wob));
    }

    // Blender.
    const b = this.game.blender;
    const state = b.state;
    this.blenderKick = Math.max(0, this.blenderKick - dt * 4);
    const spin = state === 'blending' ? 40 : state === 'waiting' ? 6 : 1.5;
    this.bladeAngle += spin * dt;
    this.blenderBlades.setTexture(`blender-blades-${Math.floor(this.bladeAngle) % 2}`);
    const shake = state === 'blending' ? ART : 0;
    const kick = Math.sin(time * 50) * this.blenderKick * 4;
    this.blender.setPosition(
      snap(BLENDER.center.x + (shake ? (Math.random() < 0.5 ? -shake : shake) : 0)),
      snap(BLENDER.center.y + kick),
    );
    this.blender.setScale(1 + this.blenderKick * 0.15);

    if (b.contents.length > 0) {
      const colors = b.contents.map((i) => LIQUID[(i.base as RawBase)] ?? 0x9c8b6a);
      const mixed = colors.length === 2 && state === 'blending' ? mixColor(colors[0], colors[1], b.progress ?? 0) : colors[0];
      this.blenderLiquid.setVisible(true).setTint(mixed);
      this.blenderLiquid.rotation += (state === 'blending' ? 14 : 1) * dt;
      // Rotation of pixel art is ok here: it reads as liquid swirling, and it's under the glass.
    } else {
      this.blenderLiquid.setVisible(false);
    }

    if (this.motor) {
      if (state === 'blending' && !this.motor.isPlaying) this.motor.play();
      if (state !== 'blending' && this.motor.isPlaying) this.motor.stop();
    }

    const g = this.blenderGfx.clear();
    const { center, radius, intakeMargin } = BLENDER;
    const r = radius + intakeMargin + 2;
    if (b.canAccept) {
      // Rotating dashed intake ring: "throw it in from anywhere".
      const n = 16;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + time * 0.8;
        if (i % 2) continue;
        for (let k = 0; k < 3; k++) {
          const aa = a + k * 0.06;
          g.fillStyle(COLORS.blend, 0.55 + 0.25 * Math.sin(time * 4));
          g.fillRect(snap(center.x + Math.cos(aa) * r) - 1, snap(center.y + Math.sin(aa) * r) - 1, ART, ART);
        }
      }
    }
    if (state === 'blending') {
      pixelArc(g, center.x, center.y, r + 4, b.progress ?? 0, COLORS.blend, 1, ART * 2);
    } else if (state === 'waiting') {
      // Time left before the lone ingredient gets spat back out.
      pixelArc(g, center.x, center.y, r + 4, b.timer / 10, 0xffffff, 0.6, ART);
    }
  }

  destroy(): void {
    this.motor?.stop();
  }
}

function mixColor(a: number, b: number, t: number): number {
  const m = Phaser.Display.Color.Interpolate.ColorWithColor(
    Phaser.Display.Color.ValueToColor(a),
    Phaser.Display.Color.ValueToColor(b),
    100,
    Math.round(t * 100),
  );
  return Phaser.Display.Color.GetColor(m.r, m.g, m.b);
}

function buildFrameTextures(scene: Phaser.Scene): void {
  if (scene.textures.exists('wall-left')) return;
  const wallW = FIELD.x / ART;
  const h = CANVAS.h / ART;
  const paintPost = (p: Parameters<Parameters<typeof makeTexture>[4]>[0], w: number, hh: number) => {
    p.rect(0, 0, w, hh, PAL.outline);
    p.rect(1, 0, w - 2, hh, PAL.woodDark);
    p.rect(2, 0, w - 4, hh, PAL.wood);
    for (let y = 0; y < hh; y += 24) {
      p.rect(1, y, w - 2, 1, PAL.outline);
      p.rect(2, y + 1, w - 4, 1, PAL.woodLight);
    }
  };
  makeTexture(scene, 'wall-left', wallW, h, (p) => paintPost(p, wallW, h));
  makeTexture(scene, 'wall-right', wallW, h, (p) => paintPost(p, wallW, h));
  const bw = CANVAS.w / ART;
  const bh = (CANVAS.h - FIELD.y - FIELD.h) / ART;
  makeTexture(scene, 'wall-bottom', bw, bh, (p) => {
    p.rect(0, 0, bw, bh, PAL.outline);
    p.rect(0, 1, bw, bh - 1, PAL.woodDark);
    p.rect(0, 2, bw, bh - 3, PAL.wood);
    p.rect(0, 2, bw, 1, PAL.woodLight);
    for (let x = 0; x < bw; x += 24) p.rect(x, 1, 1, bh - 1, PAL.outline);
  });
  STAFF.slots.forEach((slot, i) => {
    const w = slot.rect.w / ART;
    const hh = (slot.rect.h - 4) / ART;
    const c = css(COLORS.players[i]);
    const cl = css(COLORS.playersLight[i]);
    const cd = css(COLORS.playersDark[i]);
    makeTexture(scene, `rug-${i}`, w, hh, (p) => {
      p.rrect(0, 0, w, hh, 3, cd);
      p.rrect(1, 1, w - 2, hh - 2, 3, c);
      p.rrect(3, 3, w - 6, hh - 6, 2, cl);
      // Woven stripes.
      for (let y = 5; y < hh - 5; y += 4) {
        for (let x = 5; x < w - 5; x++) if ((x + y) % 6 < 3) p.px(x, y, c);
      }
      // Fringe on the short sides.
      for (let y = 2; y < hh - 2; y += 2) p.px(0, y, cl).px(w - 1, y, cl);
    });
  });
}
