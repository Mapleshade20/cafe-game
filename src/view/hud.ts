import Phaser from 'phaser';
import { CANVAS, ROUND } from '../sim/config';
import type { Game } from '../sim/game';
import type { PlayerId } from '../sim/items';
import { PAL } from './art';
import { CHAR, charFrame } from './chars';
import { ART, artImage, makeTexture, snap } from './pixel';
import { COLORS, DEPTH, FONT, css } from './theme';

interface Side {
  money: Phaser.GameObjects.Text;
  serves: Phaser.GameObjects.Text;
  crown: Phaser.GameObjects.Image;
  portrait: Phaser.GameObjects.Image;
  coin: Phaser.GameObjects.Image;
  shown: number;
  punch: number;
  hurt: number;
}

/** Top bar: both players' tips, the clock, and the coin "landing pads" for flying coins. */
export class Hud {
  private sides: Side[] = [];
  private clock: Phaser.GameObjects.Text;
  private rush: Phaser.GameObjects.Container;
  private clockPunch = 0;
  private lastSecond = -1;
  /** Money still flying toward each side as coins; the counter catches up as they land. */
  private inFlight: [number, number] = [0, 0];

  constructor(
    scene: Phaser.Scene,
    private game: Game,
    private onTick: (secondsLeft: number) => void,
    mode: 'demo' | 'solo' | 'duo',
  ) {
    buildHudTextures(scene);
    artImage(scene, 0, 0, 'hud-board').setOrigin(0).setDepth(DEPTH.hud);

    for (const id of [0, 1] as PlayerId[]) {
      const left = id === 0;
      const x0 = left ? 40 : CANVAS.w - 40;
      const sx = left ? 1 : -1;
      const color = COLORS.players[id];
      artImage(scene, x0, 28, 'portrait-frame').setTint(color).setDepth(DEPTH.hud + 1);
      const portrait = scene.add.image(snap(x0), snap(28), CHAR.key(id), charFrame('down', 0)).setScale(ART * CHAR.scale).setDepth(DEPTH.hud + 2);
      const crown = artImage(scene, x0, 6, 'crown').setDepth(DEPTH.hud + 3).setVisible(false);
      scene.add
        .text(snap(x0 + sx * 34), 18, mode === 'solo' ? (id === 0 ? 'YOU' : 'BOT') : `${mode === 'demo' ? 'BOT ' : 'P'}${id + 1}`, { fontFamily: FONT.pixel, fontSize: '16px', color: css(color) })
        .setOrigin(left ? 0 : 1, 0.5)
        .setShadow(ART, ART, '#3b2a20', 0, false, true)
        .setDepth(DEPTH.hud + 1);
      const coin = artImage(scene, x0 + sx * 44, 40, 'p-coin').setDepth(DEPTH.hud + 1);
      const money = scene.add
        .text(snap(x0 + sx * 58), 40, '$0', { fontFamily: FONT.pixel, fontSize: '32px', color: '#fff4dc' })
        .setOrigin(left ? 0 : 1, 0.5)
        .setShadow(ART, ART, '#3b2a20', 0, false, true)
        .setDepth(DEPTH.hud + 1);
      const serves = scene.add
        .text(snap(x0 + sx * 200), 40, '', { fontFamily: FONT.pixel, fontSize: '16px', color: '#e8d2a8' })
        .setOrigin(left ? 0 : 1, 0.5)
        .setDepth(DEPTH.hud + 1);
      this.sides.push({ money, serves, crown, portrait, coin, shown: 0, punch: 0, hurt: 0 });
    }

    const badge = (x: number, label: string) => scene.add.text(x, 28, label, {
      fontFamily: FONT.title, fontSize: '32px', color: '#ffdf77', backgroundColor: '#722b28', padding: { x: 10, y: 4 },
    }).setOrigin(0.5);
    const rim = scene.add.rectangle(CANVAS.w / 2, CANVAS.h / 2, CANVAS.w - 4, CANVAS.h - 4).setStrokeStyle(4, 0xe04d37);
    this.rush = scene.add.container(0, 0, [rim, badge(470, 'RUSH HOUR'), badge(808, `${ROUND.rushTipMultiplier}X TIPS!`)])
      .setDepth(DEPTH.hud + 1).setVisible(false);
    artImage(scene, CANVAS.w / 2, 28, 'clock-panel').setDepth(DEPTH.hud + 1);
    this.clock = scene.add
      .text(CANVAS.w / 2, 28, '', { fontFamily: FONT.pixel, fontSize: '32px', color: '#fff4dc' })
      .setOrigin(0.5)
      .setShadow(ART, ART, '#3b2a20', 0, false, true)
      .setDepth(DEPTH.hud + 2);
  }

  /** Where flying coins for this player should land. */
  coinTarget(id: PlayerId): { x: number; y: number } {
    const c = this.sides[id].coin;
    return { x: c.x, y: c.y };
  }

  addInFlight(id: PlayerId, amount: number): void {
    this.inFlight[id] += amount;
  }

  landCoin(id: PlayerId, amount: number): void {
    this.inFlight[id] = Math.max(0, this.inFlight[id] - amount);
    this.sides[id].punch = 1;
  }

  hurt(id: PlayerId): void {
    this.sides[id].hurt = 1;
  }

  update(dt: number, time: number): void {
    const g = this.game;
    g.players.forEach((p, id) => {
      const s = this.sides[id];
      const target = p.money - this.inFlight[id];
      // Count toward the target so tips tick up instead of jumping.
      s.shown += (target - s.shown) * Math.min(1, dt * 12);
      if (Math.abs(target - s.shown) < 0.05) s.shown = target;
      s.punch = Math.max(0, s.punch - dt * 5);
      s.hurt = Math.max(0, s.hurt - dt * 2);
      s.money.setText(fmtMoney(s.shown)).setScale(1 + s.punch * 0.35);
      s.money.setColor(s.hurt > 0 ? (Math.floor(time * 16) % 2 ? '#ff6a5a' : '#fff4dc') : s.shown < 0 ? '#ff9a8a' : '#fff4dc');
      s.coin.setScale(ART * (1 + s.punch * 0.5));
      s.serves.setText(p.serves ? `${p.serves} served` : '');
      const other = g.players[1 - id];
      s.crown.setVisible(p.money > other.money).setY(snap(6 + (Math.sin(time * 4) > 0 ? 0 : ART)));
    });

    const left = g.screen === 'title' || g.screen === 'countdown' ? ROUND.seconds : g.timeLeft;
    const secs = Math.ceil(left);
    this.rush.setVisible(g.rushHour).setAlpha(0.88 + 0.12 * Math.cos(left * Math.PI * 2));
    const m = Math.floor(secs / 60);
    this.clock.setText(`${m}:${String(secs % 60).padStart(2, '0')}`);
    if (g.screen === 'play' && secs !== this.lastSecond) {
      if (g.rushHour && this.lastSecond !== -1) {
        this.clockPunch = secs <= 10 ? 1 : 0.55;
        if (secs <= 10) this.onTick(secs);
      }
      this.lastSecond = secs;
    }
    this.clockPunch = Math.max(0, this.clockPunch - dt * 3);
    this.clock.setScale(1 + this.clockPunch * 0.4);
    this.clock.setColor(secs <= 10 && g.screen === 'play' ? '#ff6a5a' : '#fff4dc');
  }
}

export function fmtMoney(v: number): string {
  const r = Math.round(v * 2) / 2;
  const s = Number.isInteger(r) ? String(Math.abs(r)) : Math.abs(r).toFixed(1);
  return `${r < 0 ? '-' : ''}$${s}`;
}

function buildHudTextures(scene: Phaser.Scene): void {
  if (scene.textures.exists('hud-board')) return;
  const w = CANVAS.w / ART;
  const h = 28;
  makeTexture(scene, 'hud-board', w, h, (p) => {
    p.rect(0, 0, w, h, PAL.outline);
    // Two horizontal planks.
    p.rect(0, 0, w, 13, PAL.woodDark);
    p.rect(0, 1, w, 11, '#8e5a33');
    p.rect(0, 14, w, 13, PAL.woodDark);
    p.rect(0, 15, w, 11, '#8e5a33');
    p.rect(0, 1, w, 1, PAL.wood);
    p.rect(0, 15, w, 1, PAL.wood);
    for (let x = 0; x < w; x += 7) {
      p.px(x + ((x * 7) % 5), 5 + ((x * 3) % 5), PAL.woodDark);
      p.px(x + ((x * 5) % 6), 19 + ((x * 11) % 5), PAL.woodDark);
    }
    p.rect(0, h - 1, w, 1, PAL.outline);
  });
  makeTexture(scene, 'portrait-frame', 24, 24, (p) => {
    p.rrect(0, 0, 24, 24, 3, PAL.outline);
    p.rrect(1, 1, 22, 22, 3, PAL.white);
    p.rrect(3, 3, 18, 18, 2, '#f4e4c4');
  });
  makeTexture(scene, 'clock-panel', 52, 24, (p) => {
    p.rrect(0, 0, 52, 24, 4, PAL.outline);
    p.rrect(1, 1, 50, 22, 4, PAL.woodLight);
    p.rrect(3, 3, 46, 18, 3, '#5a3a22');
  });
  makeTexture(scene, 'crown', 11, 7, (p) =>
    p.map(0, 0, ['o...o...o..', 'yo.oyo.oy..', 'yyoyyyoyy..', 'yyyyyyyyy..', 'yryyyyyry..', 'yyyyyyyyy..', 'ooooooooo..'], {
      o: PAL.goldDark,
      y: PAL.gold,
      r: PAL.red,
    }),
  );
}
