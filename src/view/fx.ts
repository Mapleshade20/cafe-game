import Phaser from 'phaser';
import type { Vec } from '../sim/world';
import { ART, snap } from './pixel';
import { DEPTH, FONT, css } from './theme';

type Emitter = Phaser.GameObjects.Particles.ParticleEmitter;

/** Pooled particle emitters + floating text + screen juice for one PlayScene. */
export class Fx {
  readonly dust: Emitter;
  readonly sparks: Emitter;
  readonly snow: Emitter;
  readonly flames: Emitter;
  readonly confetti: Emitter;
  readonly hearts: Emitter;
  readonly steam: Emitter;
  readonly sparkle: Emitter;
  readonly trail: Emitter;
  readonly juice: Emitter;
  private headline: Phaser.GameObjects.Text;

  constructor(private scene: Phaser.Scene) {
    const add = (tex: string, cfg: Phaser.Types.GameObjects.Particles.ParticleEmitterConfig, depth = DEPTH.fx) =>
      scene.add.particles(0, 0, tex, { emitting: false, ...cfg }).setDepth(depth);

    this.dust = add('p-puff', {
      lifespan: { min: 250, max: 450 },
      speed: { min: 20, max: 70 },
      scale: { start: ART * 0.9, end: 0 },
      alpha: { start: 0.8, end: 0 },
      tint: [0xf3e6cc, 0xe2cfa8, 0xffffff],
    });
    this.sparks = add('p-px', {
      lifespan: { min: 250, max: 600 },
      speed: { min: 60, max: 220 },
      scale: { start: ART * 1.5, end: ART * 0.5 },
      gravityY: 260,
      tint: [0xffd04a, 0xff7a2a, 0xfff1a8],
    });
    this.snow = add('p-snow', {
      lifespan: { min: 350, max: 700 },
      speed: { min: 40, max: 160 },
      scale: ART,
      alpha: { start: 1, end: 0 },
      rotate: { min: 0, max: 0 },
      tint: [0xffffff, 0xbfe6ff, 0x7cc0ee],
    });
    this.flames = add('p-flame', {
      lifespan: { min: 300, max: 600 },
      speedY: { min: -120, max: -60 },
      speedX: { min: -30, max: 30 },
      scale: { start: ART, end: ART * 0.3 },
      color: [0xfff1a8, 0xffd04a, 0xff7a2a, 0xb8301a],
      alpha: { start: 1, end: 0.2 },
    });
    this.confetti = add(
      'p-px',
      {
        lifespan: { min: 600, max: 1100 },
        speed: { min: 120, max: 320 },
        angle: { min: 200, max: 340 },
        gravityY: 520,
        scale: { min: ART, max: ART * 2 },
        tint: [0xf0506e, 0x3d82f5, 0xffcc3a, 0x5cc25c, 0xb48cff, 0xffffff],
        rotate: { min: 0, max: 360 },
      },
      DEPTH.overlay + 5,
    );
    this.hearts = add('p-heart', {
      lifespan: { min: 700, max: 1000 },
      speedY: { min: -90, max: -50 },
      speedX: { min: -40, max: 40 },
      scale: { start: ART, end: ART * 0.6 },
      alpha: { start: 1, end: 0 },
      tint: [0xff6b8a, 0xff8fb0],
    });
    this.steam = add('p-steam', {
      lifespan: { min: 500, max: 900 },
      speedY: { min: -80, max: -40 },
      speedX: { min: -50, max: 50 },
      scale: { start: ART * 0.8, end: ART * 1.6 },
      alpha: { start: 0.9, end: 0 },
      tint: [0xdddddd, 0xbbbbbb, 0xffffff],
    });
    this.sparkle = add('p-sparkle', {
      lifespan: { min: 300, max: 600 },
      speed: { min: 30, max: 120 },
      scale: { start: ART, end: 0 },
      tint: [0xffcc3a, 0xffffff],
    });
    this.trail = add(
      'p-px',
      {
        lifespan: 220,
        speed: 0,
        scale: { start: ART * 2, end: 0 },
        alpha: { start: 0.55, end: 0 },
      },
      DEPTH.items - 1,
    );
    this.juice = add('p-px', {
      lifespan: { min: 300, max: 600 },
      speed: { min: 60, max: 200 },
      gravityY: 300,
      scale: { start: ART * 1.5, end: ART * 0.5 },
    });
    this.headline = scene.add.text(640, 252, '', {
      fontFamily: FONT.title, fontSize: '32px', backgroundColor: '#3b2524', padding: { x: 14, y: 6 },
    }).setOrigin(0.5).setDepth(DEPTH.floats).setVisible(false);
  }

  /** One announcer slot: consecutive plays replace each other instead of piling up. */
  callout(line: string, color: string): void {
    const t = this.headline;
    this.scene.tweens.killTweensOf(t);
    t.setText(line).setColor(color).setVisible(true).setAlpha(1).setY(252);
    this.scene.tweens.add({ targets: t, y: 240, alpha: 0, delay: 1000, duration: 220, onComplete: () => t.setVisible(false) });
  }

  burst(e: Emitter, at: Vec, count: number, tint?: number | number[]): void {
    if (tint !== undefined) e.setParticleTint(Array.isArray(tint) ? tint[Math.floor(Math.random() * tint.length)] : tint);
    e.explode(count, at.x, at.y);
  }

  /** Pixel-font popup that hops up, hangs, then fades. */
  float(x: number, y: number, text: string, color: number, opts: { size?: number; delay?: number; rise?: number } = {}): void {
    const size = opts.size ?? 16;
    const t = this.scene.add
      .text(snap(x), snap(y), text, {
        fontFamily: FONT.pixel,
        fontSize: `${size}px`,
        color: css(color),
      })
      .setOrigin(0.5)
      .setShadow(ART, ART, '#3b2a20', 0, false, true)
      .setDepth(DEPTH.floats)
      .setScale(0)
      .setAlpha(1);
    this.scene.tweens.chain({
      targets: t,
      delay: opts.delay ?? 0,
      tweens: [
        { scale: 1.4, y: snap(y - 18), duration: 140, ease: 'Back.out' },
        { scale: 1, duration: 120 },
        { y: snap(y - 18 - (opts.rise ?? 26)), alpha: 0, duration: 700, delay: 350, ease: 'Quad.in' },
      ],
      onComplete: () => t.destroy(),
    });
  }

  shake(intensity: number, duration = 120): void {
    this.scene.cameras.main.shake(duration, intensity / 1000, true);
  }

  /** Brief full-screen tint, used sparingly (serve, GO!). */
  flash(color = 0xffffff, alpha = 0.3, duration = 160): void {
    const r = this.scene.add.rectangle(640, 360, 1280, 720, color, alpha).setDepth(DEPTH.overlay - 1);
    this.scene.tweens.add({ targets: r, alpha: 0, duration, onComplete: () => r.destroy() });
  }
}
