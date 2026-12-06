import Phaser from 'phaser';
import { ITEM, PLAYER, STAFF, THROW } from '../sim/config';
import type { Game } from '../sim/game';
import type { Player } from '../sim/players';
import { RAW_BASES, type RawBase } from '../sim/recipes';
import { tracePath } from '../sim/world';
import { CHAR, charFrame, type Facing } from './chars';
import { foodKey, type ItemSprites } from './items';
import { ART, artImage, pixelArc, pixelLine, snap } from './pixel';
import { COLORS, DEPTH, FONT, css } from './theme';

const CYCLE_KEY = ['Q', '/'];

/** A staff member: character, aim preview, charge ring, hook rope, and the produce crates. */
export class PlayerView {
  private body: Phaser.GameObjects.Sprite;

  private gfx: Phaser.GameObjects.Graphics;
  private claw: Phaser.GameObjects.Image;
  private crates: { base: RawBase; img: Phaser.GameObjects.Image; food: Phaser.GameObjects.Image; x: number; y: number }[] = [];
  private arrow: Phaser.GameObjects.Image;
  private keycap: Phaser.GameObjects.Text;
  private restockLabel: Phaser.GameObjects.Text;
  private hookIcon: Phaser.GameObjects.Image;
  private hookGfx: Phaser.GameObjects.Graphics;
  private ringGfx: Phaser.GameObjects.Graphics;

  /** Set by events; decays. */
  private throwKick = 0;
  private cratePop = 0;
  private stepTime = 0;

  constructor(
    scene: Phaser.Scene,
    private player: Player,
  ) {
    const { anchor } = player;
    const id = player.id;
    const color = COLORS.players[id];
    const slot = STAFF.slots.find((s) => s.anchor === player.anchor)!;

    this.gfx = scene.add.graphics().setDepth(DEPTH.aim);
    this.hookGfx = scene.add.graphics().setDepth(DEPTH.hook);
    this.ringGfx = scene.add.graphics().setDepth(DEPTH.players + 3);
    artImage(scene, anchor.x, anchor.y + 14, 'player-marker').setTint(color).setDepth(DEPTH.players - 1);
    this.body = scene.add.sprite(snap(anchor.x), snap(anchor.y), CHAR.key(id), charFrame('up', 0)).setScale(ART * CHAR.worldScale).setDepth(DEPTH.players);
    scene.add
      .text(snap(anchor.x - outerSide(slot, anchor) * 44), snap(anchor.y - 16), `P${id + 1}`, { fontFamily: FONT.pixel, fontSize: '16px', color: css(color) })
      .setOrigin(0.5)
      .setShadow(ART, ART, '#3b2a20', 0, false, true)
      .setDepth(DEPTH.players + 2);
    this.claw = artImage(scene, anchor.x, anchor.y, 'claw').setDepth(DEPTH.hook + 1).setVisible(false);

    // Produce crates on the outer side of the rug, ordered left→right on screen.
    const outer = outerSide(slot, anchor);
    const xs = RAW_BASES.map((_, i) => anchor.x + outer * (72 + i * 46));
    const sorted = [...xs].sort((a, b) => a - b);
    this.restockLabel = scene.add.text(snap(sorted[1]), snap(anchor.y - 58), '', {
      fontFamily: FONT.pixel, fontSize: '16px', color: '#fff4dc', backgroundColor: '#3b2a20', padding: { x: 6, y: 4 },
    }).setOrigin(0.5).setDepth(DEPTH.players + 3).setVisible(false);
    RAW_BASES.forEach((base, i) => {
      const x = sorted[i];
      const y = anchor.y + 12;
      const img = artImage(scene, x, y, 'crate').setDepth(DEPTH.stations + 1);
      const food = artImage(scene, x, y - 10, foodKey(base)).setDepth(DEPTH.stations + 2);
      this.crates.push({ base, img, food, x, y });
    });
    this.arrow = artImage(scene, 0, 0, 'select-arrow').setTint(color).setDepth(DEPTH.stations + 3);
    const keyX = outer < 0 ? sorted[0] - 34 : sorted[2] + 34;
    this.keycap = scene.add
      .text(snap(keyX), snap(anchor.y + 8), CYCLE_KEY[id], { fontFamily: FONT.pixel, fontSize: '16px', color: '#3b2a20' })
      .setOrigin(0.5)
      .setDepth(DEPTH.stations + 3);
    artImage(scene, keyX, anchor.y + 8, 'keycap').setDepth(DEPTH.stations + 2);
    // Hook readiness lives on the inner side, next to the character.
    this.hookIcon = artImage(scene, anchor.x - outer * 44, anchor.y + 16, 'claw').setDepth(DEPTH.stations + 3);
  }

  onThrow(power: number): void {
    this.throwKick = 0.6 + power * 0.4;
  }

  onCycle(): void {
    this.cratePop = 1;
  }

  update(dt: number, time: number, game: Game, items: ItemSprites, aimAngle: number, hookLength: number | null): void {
    const p = this.player;
    const { anchor } = p;
    this.throwKick = Math.max(0, this.throwKick - dt * 5);
    this.cratePop = Math.max(0, this.cratePop - dt * 5);
    const dir = { x: Math.cos(aimAngle), y: Math.sin(aimAngle) };

    // ---- character
    const facing = facingFor(aimAngle);
    const charging = p.charge !== null;
    if (charging) this.stepTime += dt * (4 + 10 * p.charge!);
    const frame = this.throwKick > 0.3 ? charFrame(facing, 'action') : charging ? charFrame(facing, Math.floor(this.stepTime) % CHAR.walkFrames) : charFrame(facing, 0);
    this.body.setFrame(frame);
    const breathe = Math.sin(time * 3) > 0.6 ? ART : 0;
    const full = charging && p.charge! >= 1;
    const jitter = full ? (Math.random() < 0.5 ? -ART : ART) : 0;
    const squat = charging ? 0.1 * p.charge! : 0;
    const stretch = this.throwKick * 0.2;
    this.body.setPosition(snap(anchor.x + jitter - dir.x * this.throwKick * 6), snap(anchor.y + 4 - breathe * (charging ? 0 : 1) - dir.y * this.throwKick * 6));
    this.body.setScale(ART * CHAR.worldScale * (1 + squat - stretch * 0.5), ART * CHAR.worldScale * (1 - squat + stretch));

    // ---- aim preview: marching pixel dots along the predicted bounce path
    const g = this.gfx.clear();
    const color = COLORS.players[p.id];
    const canAim = p.hand !== null && !p.hook;
    if (canAim) {
      const path = tracePath(game.world, p.muzzle, dir, p.throwSpeed, THROW.previewBounces);
      const total = path.reduce((acc, pt, i) => (i ? acc + Math.hypot(pt.x - path[i - 1].x, pt.y - path[i - 1].y) : 0), 0);
      const spacing = 14;
      const offset = (time * 60) % spacing;
      let walked = 0;
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1];
        const b = path[i];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        for (let d = (spacing - ((walked - offset) % spacing)) % spacing; d < len; d += spacing) {
          const t = (walked + d) / total;
          const x = a.x + ((b.x - a.x) * d) / len;
          const y = a.y + ((b.y - a.y) * d) / len;
          const size = (charging ? ART * 3 : ART * 2) * (t < 0.85 ? 1 : 0.5);
          g.fillStyle(0x3b2a20, 0.35 * (charging ? 1 : 0.6));
          g.fillRect(snap(x) - size / 2 + ART, snap(y) - size / 2 + ART, size, size);
          g.fillStyle(charging ? color : 0xffffff, (charging ? 1 : 0.7) * (1 - t * 0.6));
          g.fillRect(snap(x) - size / 2, snap(y) - size / 2, size, size);
        }
        walked += len;
      }
      const end = path[path.length - 1];
      const r = ITEM.radius;
      g.lineStyle(ART, charging ? color : 0xffffff, charging ? 0.9 : 0.5);
      g.strokeRect(snap(end.x - r), snap(end.y - r), r * 2, r * 2);
    }

    // ---- charge ring around the character (above it, so it reads even behind the hand item)
    const rg = this.ringGfx.clear();
    if (charging) {
      const c = p.charge!;
      const ringColor = full ? (Math.floor(time * 12) % 2 ? 0xffffff : COLORS.bad) : Phaser.Display.Color.GetColor(255, Math.round(204 - 150 * c), Math.round(58 - 40 * c));
      pixelArc(rg, anchor.x, anchor.y, PLAYER.radius + 12, 1, 0x3b2a20, 0.45, ART * 2);
      pixelArc(rg, anchor.x, anchor.y, PLAYER.radius + 12, c, ringColor, 1, ART * 2);
    }

    // ---- hand item, pulled back while charging
    if (p.hand) {
      const pull = charging ? p.charge! * 10 : 0;
      const m = p.muzzle;
      const s = items.place(p.hand, m.x - dir.x * pull, m.y - dir.y * pull, DEPTH.players + 1);
      s.lift = 0;
    }

    // ---- hook rope + claw
    const h = this.hookGfx.clear();
    if (p.hook && hookLength !== null) {
      const tipX = anchor.x + Math.cos(p.hook.angle) * hookLength;
      const tipY = anchor.y + Math.sin(p.hook.angle) * hookLength;
      pixelLine(h, anchor.x + ART, anchor.y + ART, tipX + ART, tipY + ART, 0x3b2a20, 0.35);
      pixelLine(h, anchor.x, anchor.y, tipX, tipY, 0xcfd8dc);
      // Chain links: darker every few pixels so the rope reads as moving.
      const n = Math.floor(hookLength / 12);
      for (let i = 1; i < n; i++) {
        const d = i * 12 - ((time * 200) % 12);
        h.fillStyle(0x5e6a70, 1);
        h.fillRect(snap(anchor.x + Math.cos(p.hook.angle) * d) - 1, snap(anchor.y + Math.sin(p.hook.angle) * d) - 1, ART, ART);
      }
      this.claw.setVisible(true).setPosition(snap(tipX), snap(tipY)).setRotation(p.hook.angle + Math.PI / 2);
      if (p.hook.item) items.place(p.hook.item, tipX, tipY, DEPTH.hook + 2);
    } else {
      this.claw.setVisible(false);
    }

    // ---- hook readiness icon
    if (p.hookLocked) this.hookIcon.setTint(0x777777).setAlpha(0.6);
    else if (p.hook || p.hookCooldown > 0) this.hookIcon.setTint(0x999999).setAlpha(0.8);
    else this.hookIcon.clearTint().setAlpha(1);
    if (!p.hook && p.hookCooldown > 0 && !p.hookLocked) {
      pixelArc(h, this.hookIcon.x, this.hookIcon.y, 14, 1 - p.hookCooldown, 0xffffff, 0.9);
    }

    // ---- crates + selection arrow
    const waiting = game.screen === 'play' && p.hand === null && p.restock > 0;
    this.restockLabel.setVisible(waiting);
    if (waiting) this.restockLabel.setText(`RESTOCK ${(Math.ceil(p.restock * 10) / 10).toFixed(1)}s`);
    for (const c of this.crates) {
      const sel = c.base === p.selected;
      const bump = sel ? -snap(4 + this.cratePop * 8) : 0;
      c.food.setY(snap(c.y - 10 + bump));
      c.img.setTint(sel ? 0xffffff : 0xb8a890);
      c.food.setAlpha(sel ? 1 : 0.6);
      if (sel) this.arrow.setPosition(snap(c.x), snap(c.y - 40 + bump + (Math.sin(time * 6) > 0 ? 0 : ART)));
    }
    this.keycap.setAlpha(1);
  }
}

function outerSide(slot: { rect: { x: number; w: number } }, anchor: { x: number }): number {
  return Math.sign(slot.rect.x + slot.rect.w / 2 - anchor.x) || 1;
}

function facingFor(angle: number): Facing {
  const deg = Phaser.Math.RadToDeg(angle); // -90 is straight up
  if (deg > -60 && deg < 60) return 'right';
  if (deg < -120 || deg > 120) return 'left';
  return 'up';
}
