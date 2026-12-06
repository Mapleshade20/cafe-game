import Phaser from 'phaser';
import { BLENDER, FIELD, STAFF, type Rect } from '../sim/config';
import type { Game } from '../sim/game';
import type { RawBase } from '../sim/recipes';
import { trackOffset, type Track, type ZoneKind } from '../sim/level';
import type { Vec } from '../sim/world';
import { GARDEN_PALETTES, PAL, buildGardenTexture, buildLevelWalls, obstacleKey, zoneKey } from './art';
import { ART, artImage, makeTexture, pixelArc, pixelLine, snap } from './pixel';
import { COLORS, DEPTH, FONT, css } from './theme';

export const LIQUID: Record<RawBase, number> = { grass: 0x6cc04a, banana: 0xffd84a, potato: 0xd9b98a };

interface BlenderView {
  root: Phaser.GameObjects.Container;
  liquid: Phaser.GameObjects.Image;
  blades: Phaser.GameObjects.Image;
  angle: number;
  kick: number;
  plaque: Rider[];
}

type Transformable = Phaser.GameObjects.GameObject & Phaser.GameObjects.Components.Transform;

/** A decoration that rides along with a sliding station, offset from where it was created. */
interface Rider {
  obj: Transformable;
  home: Vec;
}

function riders(objs: Transformable[]): Rider[] {
  return objs.map((obj) => ({ obj, home: { x: obj.x, y: obj.y } }));
}

/** Everything that isn't an item, a player or an animal: room, zones, obstacles, blenders. */
export class Stage {
  private grills: { img: Phaser.GameObjects.Image; kind: ZoneKind; rect: Rect; track?: Track; parts: Rider[] }[] = [];
  /** Interpolated blender centers for this frame (stations may slide on tracks). */
  readonly blenderCenters: Vec[] = [];
  private rushLayers: Phaser.GameObjects.GameObject[] = [];
  private leaves: Phaser.GameObjects.Particles.ParticleEmitter;
  private obstacles = new Map<number, Phaser.GameObjects.Image>();
  private kicks = new Map<number, number>();
  private blenders: BlenderView[] = [];
  private gfx: Phaser.GameObjects.Graphics;
  private motor: Phaser.Sound.BaseSound | null = null;

  constructor(
    private scene: Phaser.Scene,
    private game: Game,
    motor: Phaser.Sound.BaseSound,
  ) {
    this.motor = motor;
    const level = game.world.level;
    buildRugTextures(scene);

    const garden = game.world.garden;
    artImage(scene, FIELD.x, FIELD.y, 'floor').setOrigin(0).setDepth(DEPTH.floor);
    // Rush hour: the floor warms to a sunset glow and the garden turns autumn gold.
    const sunset = scene.add.rectangle(FIELD.x, FIELD.y, FIELD.w, FIELD.h, 0xff8a2a).setOrigin(0).setDepth(DEPTH.floor + 0.5).setAlpha(0);
    buildGardenTexture(scene, garden, 'garden', GARDEN_PALETTES.day);
    buildGardenTexture(scene, garden, 'garden-rush', GARDEN_PALETTES.rush);
    artImage(scene, 0, 0, 'garden').setOrigin(0).setDepth(DEPTH.floor + 1);
    const rushGarden = artImage(scene, 0, 0, 'garden-rush').setOrigin(0).setDepth(DEPTH.floor + 1.5).setAlpha(0);
    this.rushLayers = [sunset, rushGarden];
    this.leaves = scene.add
      .particles(0, 0, 'p-px', {
        emitting: false,
        frequency: 90,
        lifespan: 9000,
        x: { min: FIELD.x, max: FIELD.x + FIELD.w },
        y: FIELD.y - 4,
        speedY: { min: 40, max: 80 },
        speedX: { min: -30, max: 30 },
        scale: { min: ART, max: ART * 2 },
        color: [0xe0483c, 0xffb02e, 0xd9732a, 0xffd04a],
        alpha: { start: 1, end: 0.6 },
      })
      .setDepth(DEPTH.shadows);
    // Everything outside the level outline. Above the animals, so they walk in from under the walls.
    buildLevelWalls(scene, level, garden.doors, 'level-walls');
    artImage(scene, 0, 0, 'level-walls').setOrigin(0).setDepth(DEPTH.walls);

    // Rails under stations that slide back and forth.
    const rails = scene.add.graphics().setDepth(DEPTH.floor + 2);
    const rail = (c: Vec, t: Track | undefined) => {
      if (!t) return;
      pixelLine(rails, c.x - t.dx, c.y - t.dy, c.x + t.dx, c.y + t.dy, 0x7a4a2a, 0.55, ART * 3);
      pixelLine(rails, c.x - t.dx, c.y - t.dy, c.x + t.dx, c.y + t.dy, 0xd89a5c, 0.6, ART);
    };
    for (const z of level.zones) rail({ x: z.rect.x + z.rect.w / 2, y: z.rect.y + z.rect.h / 2 }, z.track);
    for (const b of level.blenders) rail(b, b.track);

    STAFF.slots.forEach((slot, i) => {
      artImage(scene, slot.rect.x, slot.rect.y + 4, `rug-${i}`).setOrigin(0).setDepth(DEPTH.stations);
    });

    for (const z of level.zones) {
      const r = z.rect;
      const img = artImage(scene, r.x, r.y, zoneKey(scene, z.kind, r.w, r.h)).setOrigin(0).setDepth(DEPTH.zones);
      if (z.kind === 'grill') zoneKey(scene, 'grill', r.w, r.h, 1);
      const parts = this.plaque(r.x + r.w / 2, r.y - 2, z.kind === 'freeze' ? 'FREEZE' : 'GRILL', z.kind === 'freeze' ? COLORS.iceDeep : COLORS.fire);
      const zoneRect = new Phaser.Geom.Rectangle(r.x + 6, r.y + 6, r.w - 12, r.h - 12);
      const cfg: Phaser.Types.GameObjects.Particles.ParticleEmitterConfig =
        z.kind === 'freeze'
          ? { frequency: 220, lifespan: 1400, speedY: { min: 6, max: 18 }, speedX: { min: -8, max: 8 }, scale: ART, alpha: { start: 0.9, end: 0 }, tint: [0xffffff, 0xeaf8ff] }
          : { frequency: 90, lifespan: { min: 500, max: 1000 }, speedY: { min: -60, max: -25 }, speedX: { min: -10, max: 10 }, scale: { start: ART, end: ART * 0.5 }, color: [0xfff1a8, 0xffd04a, 0xff7a2a, 0xb8301a], alpha: { start: 1, end: 0 } };
      const emitter = scene.add
        .particles(0, 0, z.kind === 'freeze' ? 'p-snow' : 'p-px', { ...cfg, emitZone: { type: 'random', source: zoneRect } as never })
        .setDepth(DEPTH.zones + 1);
      this.grills.push({ img, kind: z.kind, rect: r, track: z.track, parts: riders([...parts, emitter]) });
    }
    scene.time.addEvent({
      delay: 140,
      loop: true,
      callback: () => {
        for (const g of this.grills) {
          if (g.kind !== 'grill') continue;
          const k0 = zoneKey(scene, 'grill', g.rect.w, g.rect.h, 0);
          g.img.setTexture(g.img.texture.key === k0 ? zoneKey(scene, 'grill', g.rect.w, g.rect.h, 1) : k0);
        }
      },
    });

    for (const [i, o] of game.world.obstacles.entries()) {
      const img = artImage(scene, o.body.position.x, o.body.position.y, obstacleKey(scene, level.obstacles[i], i)).setDepth(DEPTH.foams);
      this.obstacles.set(o.body.id, img);
    }

    level.blenders.forEach((c) => {
      this.blenderCenters.push({ x: c.x, y: c.y });
      const s = level.blenderRadius / BLENDER.radius; // art is drawn for the default size
      const base = scene.add.image(0, 0, 'blender-base').setScale(ART);
      const liquid = scene.add.image(0, 0, 'blender-liquid').setScale(ART).setVisible(false);
      const blades = scene.add.image(0, 0, 'blender-blades-0').setScale(ART);
      const glass = scene.add.image(0, 0, 'blender-glass').setScale(ART);
      const root = scene.add.container(snap(c.x), snap(c.y), [base, liquid, blades, glass]).setDepth(DEPTH.blender).setScale(s);
      const plaque = riders(this.plaque(c.x, c.y - level.blenderRadius - 24, 'BLENDER', 0x56a35a));
      this.blenders.push({ root, liquid, blades, angle: 0, kick: 0, plaque });
    });
    this.gfx = scene.add.graphics().setDepth(DEPTH.blender + 1);
  }

  /** Returns the plaque's parts so a moving station can carry it along. */
  private plaque(x: number, y: number, text: string, color: number): Transformable[] {
    const t = this.scene.add
      .text(snap(x), snap(y), text, { fontFamily: FONT.pixel, fontSize: '16px', color: '#ffffff' })
      .setOrigin(0.5)
      .setDepth(DEPTH.zones + 3);
    const w = Math.ceil(t.width / ART) + 8;
    const key = `plaque-${text}`;
    if (!this.scene.textures.exists(key)) {
      makeTexture(this.scene, key, w, 11, (p) => {
        p.rrect(0, 0, w, 11, 2, PAL.outline);
        p.rrect(1, 1, w - 2, 9, 2, css(color));
        p.rect(2, 1, w - 4, 1, '#ffffff55');
      });
    }
    return [t, artImage(this.scene, x, y, key).setDepth(DEPTH.zones + 2)];
  }

  /** Rush hour: fade in the sunset floor and autumn garden, and let the leaves fall. */
  setRush(): void {
    this.scene.tweens.add({ targets: this.rushLayers[0], alpha: 0.14, duration: 1500 });
    this.scene.tweens.add({ targets: this.rushLayers[1], alpha: 1, duration: 1500 });
    this.leaves.start();
  }

  kickHay(bodyId: number, strength: number): void {
    this.kicks.set(bodyId, Math.max(this.kicks.get(bodyId) ?? 0, strength));
  }

  kickBlender(index: number, strength: number): void {
    const b = this.blenders[index];
    if (b) b.kick = Math.max(b.kick, strength);
  }

  /** A brittle block broke: drop its sprite. Returns its last position for the debris burst. */
  shatter(bodyId: number): void {
    this.obstacles.get(bodyId)?.destroy();
    this.obstacles.delete(bodyId);
  }

  /** `simTime` is the interpolated sim clock, which drives the stations' tracks. */
  update(dt: number, time: number, simTime: number, lerpBody: (id: number, x: number, y: number) => { x: number; y: number }): void {
    for (const g of this.grills) {
      if (!g.track) continue;
      const o = trackOffset(g.track, simTime);
      const sx = snap(o.x);
      const sy = snap(o.y);
      g.img.setPosition(snap(g.rect.x) + sx, snap(g.rect.y) + sy);
      for (const r of g.parts) r.obj.setPosition(r.home.x + sx, r.home.y + sy);
    }
    this.game.world.level.blenders.forEach((c, i) => {
      const o = trackOffset(c.track, simTime);
      this.blenderCenters[i] = { x: c.x + o.x, y: c.y + o.y };
      for (const r of this.blenders[i].plaque) r.obj.setPosition(r.home.x + snap(o.x), r.home.y + snap(o.y));
    });

    // Obstacles follow their (interpolated) bodies and wobble when hit.
    for (const o of this.game.world.obstacles) {
      const img = this.obstacles.get(o.body.id);
      if (!img) continue;
      const id = o.body.id;
      const p = lerpBody(id, o.body.position.x, o.body.position.y);
      img.setPosition(snap(p.x), snap(p.y));
      const k = Math.max(0, (this.kicks.get(id) ?? 0) - dt * 4);
      this.kicks.set(id, k);
      const wob = Math.sin(time * 40) * k * (o.kind === 'heavy' ? 0.3 : 1);
      img.setScale(ART * (1 + 0.12 * wob), ART * (1 - 0.18 * wob));
    }

    const g = this.gfx.clear();
    const level = this.game.world.level;
    let anyBlending = false;
    this.game.blenders.forEach((b, i) => {
      const v = this.blenders[i];
      const center = this.blenderCenters[i];
      const state = b.state;
      anyBlending ||= state === 'blending';
      v.kick = Math.max(0, v.kick - dt * 4);
      v.angle += (state === 'blending' ? 40 : state === 'waiting' ? 6 : 1.5) * dt;
      v.blades.setTexture(`blender-blades-${Math.floor(v.angle) % 2}`);
      const shake = state === 'blending' ? ART : 0;
      v.root.setPosition(snap(center.x + (shake ? (Math.random() < 0.5 ? -shake : shake) : 0)), snap(center.y + Math.sin(time * 50) * v.kick * 4));
      v.root.setScale((level.blenderRadius / BLENDER.radius) * (1 + v.kick * 0.15));
      if (b.contents.length > 0) {
        const colors = b.contents.map((it) => LIQUID[it.base as RawBase] ?? 0x9c8b6a);
        const mixed = colors.length === 2 && state === 'blending' ? mixColor(colors[0], colors[1], b.progress ?? 0) : colors[0];
        v.liquid.setVisible(true).setTint(mixed);
        v.liquid.rotation += (state === 'blending' ? 14 : 1) * dt;
      } else {
        v.liquid.setVisible(false);
      }

      const r = level.blenderRadius + BLENDER.intakeMargin + 2;
      if (b.canAccept) {
        // Rotating dashed intake ring: "throw it in from anywhere".
        for (let k = 0; k < 16; k += 2) {
          for (let m = 0; m < 3; m++) {
            const aa = (k / 16) * Math.PI * 2 + time * 0.8 + m * 0.06;
            g.fillStyle(COLORS.blend, 0.55 + 0.25 * Math.sin(time * 4));
            g.fillRect(snap(center.x + Math.cos(aa) * r) - 1, snap(center.y + Math.sin(aa) * r) - 1, ART, ART);
          }
        }
      }
      if (state === 'blending') pixelArc(g, center.x, center.y, r + 4, b.progress ?? 0, COLORS.blend, 1, ART * 2);
      else if (state === 'waiting') pixelArc(g, center.x, center.y, r + 4, b.timer / BLENDER.singleWaitSeconds, 0xffffff, 0.6, ART);
    });

    if (this.motor) {
      if (anyBlending && !this.motor.isPlaying) this.motor.play();
      if (!anyBlending && this.motor.isPlaying) this.motor.stop();
    }
  }

  destroy(): void {
    this.motor?.destroy();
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

function buildRugTextures(scene: Phaser.Scene): void {
  if (scene.textures.exists('rug-0')) return;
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
