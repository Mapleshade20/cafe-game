import Phaser from 'phaser';
import { CANVAS } from '../sim/config';
import type { Game } from '../sim/game';
import { PAL } from './art';
import { fmtMoney } from './hud';
import { ART, artImage, makeTexture, snap } from './pixel';
import { DIFFICULTIES, settings } from './settings';
import { COLORS, DEPTH, FONT, css } from './theme';

const CX = CANVAS.w / 2;
const CY = CANVAS.h / 2;
const INK = '#5a3a22';

function text(scene: Phaser.Scene, x: number, y: number, s: string, size: number, color = '#fff4dc', font = FONT.pixel) {
  return scene.add
    .text(snap(x), snap(y), s, { fontFamily: font, fontSize: `${size}px`, color, align: 'center' })
    .setOrigin(0.5)
    .setShadow(ART, ART, '#3b2a20', 0, false, true);
}

function plain(scene: Phaser.Scene, x: number, y: number, s: string, color = INK, size = 16, originX = 0.5) {
  return scene.add.text(snap(x), snap(y), s, { fontFamily: FONT.pixel, fontSize: `${size}px`, color }).setOrigin(originX, 0.5);
}

/** Wooden panel built at the exact size (pixel-perfect, no scaling seams). */
function panel(scene: Phaser.Scene, key: string, w: number, h: number): void {
  if (scene.textures.exists(key)) return;
  makeTexture(scene, key, w, h, (p) => {
    p.rrect(0, 0, w, h, 4, PAL.outline);
    p.rrect(1, 1, w - 2, h - 2, 4, PAL.woodDark);
    p.rrect(3, 3, w - 6, h - 6, 3, PAL.wood);
    p.rrect(5, 5, w - 10, h - 10, 2, '#f6e7c8');
    p.rect(6, 5, w - 12, 1, '#fffaf0');
    for (const [x, y] of [[2, 2], [w - 3, 2], [2, h - 3], [w - 3, h - 3]]) p.px(x, y, PAL.woodHi);
  });
}

function keycap(scene: Phaser.Scene, x: number, y: number, label: string): Phaser.GameObjects.GameObject[] {
  const img = artImage(scene, x, y, label.length > 1 ? 'keycap-wide' : 'keycap');
  const t = scene.add.text(snap(x), snap(y - 2), label, { fontFamily: FONT.pixel, fontSize: '16px', color: '#ffffff' }).setOrigin(0.5);
  return [img, t];
}

/** Both modes use the same bindings; in solo either column controls the player. */
function controls(scene: Phaser.Scene, solo: boolean): Phaser.GameObjects.GameObject[] {
  const left = CX - 288;
  const columns = [CX + 36, CX + 202];
  const parts: Phaser.GameObjects.GameObject[] = [
    scene.add.rectangle(CX, 248, 592, 32, 0x24474a),
    plain(scene, left + 16, 246, 'ACTION', '#fff4dc', 16, 0),
    plain(scene, columns[0], 246, solo ? 'LETTER KEYS' : 'PLAYER 1', '#fff4dc'),
    plain(scene, columns[1], 246, solo ? 'ARROW KEYS' : 'PLAYER 2', '#fff4dc'),
  ];
  const rows: [string, string[], string[]][] = [
    ['Aim', ['A', 'D'], ['←', '→']],
    ['Hold, release to throw', ['W'], ['↑']],
    ['Cast hook', ['S'], ['↓']],
    ['Swap ingredient', ['Q'], ['/']],
  ];
  rows.forEach(([action, first, second], i) => {
    const y = 282 + i * 34;
    if (i % 2 === 0) parts.push(scene.add.rectangle(CX, y, 592, 34, 0xead7b4));
    parts.push(plain(scene, left + 16, y - 2, action, INK, 16, 0));
    [first, second].forEach((keys, col) => {
      keys.forEach((k, n) => parts.push(...keycap(scene, columns[col] + (n - (keys.length - 1) / 2) * 32, y, k)));
    });
  });
  return parts;
}

export type MenuAction = 'move' | 'start' | null;

export class Overlays {
  private title: Phaser.GameObjects.Container;
  private results: Phaser.GameObjects.Container | null = null;
  private pause: Phaser.GameObjects.Container;
  private dim: Phaser.GameObjects.Rectangle;
  private countdownText: Phaser.GameObjects.Text;
  private menuRows: { t: Phaser.GameObjects.Text; mode: '1p' | '2p' }[] = [];
  private diffText!: Phaser.GameObjects.Text;
  private selection!: Phaser.GameObjects.Rectangle;
  private hint: Phaser.GameObjects.Text;
  private paused = false;

  constructor(
    private scene: Phaser.Scene,
    private game: Game,
    private solo: boolean,
    private onShortcut: (key: 'Enter' | 'KeyP') => void,
  ) {
    this.dim = scene.add.rectangle(CX, CY, CANVAS.w, CANVAS.h, 0x1a1210, 0.6).setDepth(DEPTH.overlay);
    this.title = this.buildTitle();
    this.refreshMenu();
    this.countdownText = text(scene, CX, CY - 20, '', 128, '#fff4dc', FONT.pixel).setDepth(DEPTH.overlay + 2).setVisible(false);
    this.pause = this.buildPause();
    // Always-visible reminder on the bottom wall.
    this.hint = plain(scene, CX, CANVAS.h - 8, 'P / ESC: pause & controls    M: mute', '#e8d2a8').setDepth(DEPTH.hud);
  }

  private buildTitle(): Phaser.GameObjects.Container {
    const s = this.scene;
    const x = 222;
    panel(s, 'attract-card', 206, 202);
    const parts: Phaser.GameObjects.GameObject[] = [artImage(s, x, 408, 'attract-card')];
    parts.push(plain(s, x, 226, 'LIVE DEMO   /   BOT vs BOT', '#31534c'));
    parts.push(text(s, x, 260, 'ZOO CAFE', 64, INK, FONT.title).setShadow(ART, ART, '#dfb878'));
    parts.push(plain(s, x, 310, 'THROW KITCHEN', '#31534c', 32));
    parts.push(plain(s, x, 344, 'Throw through ice or fire to cook.'));
    parts.push(plain(s, x, 364, 'Land their order in the garden for tips.'));
    this.selection = s.add.rectangle(x, 404, 360, 38, 0x613519);
    parts.push(this.selection);
    const solo = text(s, x, 400, '', 32, INK, FONT.title).setShadow(0, 0);
    this.diffText = plain(s, x, 432, '');
    const duo = text(s, x, 462, '', 32, INK, FONT.title).setShadow(0, 0);
    this.menuRows = [{ t: solo, mode: '1p' }, { t: duo, mode: '2p' }];
    parts.push(solo, this.diffText, duo);
    parts.push(plain(s, x, 500, 'W/S: players     A/D: bot difficulty'));
    parts.push(s.add.rectangle(x, 548, 350, 48, COLORS.hud).setInteractive({ useHandCursor: true }).on('pointerdown', () => this.onShortcut('Enter')));
    parts.push(text(s, x, 546, 'SPACE / ENTER: PLAY', 32, '#fff4dc', FONT.title));
    parts.push(plain(s, x, 584, 'Hold W: charge   S: hook   P: controls', '#31534c'));
    return s.add.container(0, 0, parts).setDepth(DEPTH.overlay + 1);
  }

  private buildPause(): Phaser.GameObjects.Container {
    const s = this.scene;
    panel(s, 'pause-panel', 328, 244);
    const parts: Phaser.GameObjects.GameObject[] = [artImage(s, CX, CY, 'pause-panel')];
    parts.push(plain(s, CX, 140, 'ZOO CAFE   /   SHIFT BREAK', '#31534c'));
    parts.push(text(s, CX, 170, 'PAUSED', 64, INK, FONT.title).setShadow(ART, ART, '#dfb878'));
    parts.push(plain(s, CX, 212, this.solo ? 'SOLO   /   USE EITHER KEY SET' : 'TWO PLAYERS   /   LOCAL MATCH', '#31534c'));
    parts.push(...controls(s, this.solo));
    parts.push(plain(s, CX, 428, 'Freeze, grill or blend. Land the order in the garden for tips.'));
    parts.push(plain(s, CX, 452, 'Cushions fly. Hay slides. Iron holds. Clay shatters.'));
    parts.push(s.add.rectangle(CX, 516, 358, 48, COLORS.hud).setInteractive({ useHandCursor: true }).on('pointerdown', () => this.onShortcut('KeyP')));
    parts.push(text(s, CX, 514, 'P / ESC: RESUME', 32, '#fff4dc', FONT.title));
    parts.push(plain(s, CX, 562, 'R: Restart round      H: Home', INK));
    return s.add.container(0, 0, parts).setDepth(DEPTH.overlay + 3).setVisible(false);
  }

  setPaused(on: boolean): void {
    this.paused = on;
    this.pause.setVisible(on);
    if (on) {
      this.pause.setScale(0.9).setAlpha(0);
      this.pause.setPosition(CX * 0.1, CY * 0.1);
      this.scene.tweens.add({ targets: this.pause, scale: 1, x: 0, y: 0, alpha: 1, duration: 140, ease: 'Back.out' });
    }
  }

  /** Home-screen navigation. */
  menuKey(code: string): MenuAction {
    const up = code === 'KeyW' || code === 'ArrowUp';
    const down = code === 'KeyS' || code === 'ArrowDown';
    const left = code === 'KeyA' || code === 'ArrowLeft';
    const right = code === 'KeyD' || code === 'ArrowRight';
    if (up || down) {
      settings.mode = settings.mode === '1p' ? '2p' : '1p';
      this.refreshMenu();
      return 'move';
    }
    if ((left || right) && settings.mode === '1p') {
      const i = DIFFICULTIES.indexOf(settings.difficulty);
      settings.difficulty = DIFFICULTIES[(i + (right ? 1 : DIFFICULTIES.length - 1)) % DIFFICULTIES.length];
      this.refreshMenu();
      return 'move';
    }
    if (code === 'Space' || code === 'Enter') return 'start';
    return null;
  }

  /** Countdown number: big punchy pop per beat. */
  beat(label: string): void {
    const t = this.countdownText.setText(label).setVisible(true).setScale(2.2).setAlpha(1).setAngle(label === 'GO!' ? -6 : 0);
    t.setColor(label === 'GO!' ? '#ffcc3a' : '#fff4dc');
    this.scene.tweens.killTweensOf(t);
    this.scene.tweens.add({ targets: t, scale: 1, duration: 260, ease: 'Back.out' });
    this.scene.tweens.add({ targets: t, alpha: 0, delay: label === 'GO!' ? 500 : 700, duration: 250 });
  }

  /** Big winner reveal: sunburst, slammed headline, crown drop, money count-up. `onSlam` = impact juice. */
  showResults(onSlam: () => void): void {
    if (this.results) return;
    const s = this.scene;
    const g = this.game;
    const w = g.winner;
    const name = (id: number) => (this.solo ? (id === 0 ? 'YOU' : `BOT (${settings.difficulty.toUpperCase()})`) : `P${id + 1}`);
    const winColor = w === null ? COLORS.gold : COLORS.players[w];
    const parts: Phaser.GameObjects.GameObject[] = [];

    buildRays(s);
    const rays = artImage(s, CX, 300, 'rays').setTint(winColor).setAlpha(0).setScale(0.2);
    parts.push(rays);
    s.tweens.add({ targets: rays, alpha: 0.5, scale: ART * 1.3, duration: 700, ease: 'Cubic.out' });
    s.tweens.add({ targets: rays, angle: 360, duration: 18000, repeat: -1 });

    const ids = w === null ? [0, 1] : [w, 1 - w];
    ids.forEach((id, n) => {
      const tie = w === null;
      const isWinner = w === id;
      const x = tie ? CX + (n === 0 ? -180 : 180) : isWinner ? CX : CX + (g.players[0] === g.players[id] ? -400 : 400);
      const y = isWinner || tie ? 300 : 440;
      const scale = isWinner ? ART * 2 : tie ? ART * 1.5 : ART;
      const face = artImage(s, x, y, `face-${id}`).setScale(0);
      s.tweens.add({ targets: face, scale, duration: 450, delay: isWinner ? 450 : 200, ease: 'Back.out' });
      if (!isWinner && !tie) face.setTint(0x8a8a8a);
      parts.push(face);
      const dy = isWinner ? 104 : tie ? 80 : 60;
      parts.push(text(s, x, y + dy, name(id), isWinner ? 32 : 16, css(COLORS.players[id])));
      const money = text(s, x, y + dy + (isWinner ? 40 : 30), '$0', isWinner ? 64 : 32, '#fff4dc');
      parts.push(money);
      parts.push(plain(s, x, y + dy + (isWinner ? 84 : 58), `${g.players[id].serves} dishes served`, '#e8d2a8'));
      const counter = { v: 0 };
      s.tweens.add({ targets: counter, v: g.players[id].money, duration: 1400, delay: 600, ease: 'Cubic.out', onUpdate: () => money.setText(fmtMoney(counter.v)) });
      if (isWinner) {
        const crown = artImage(s, x, -80, 'crown').setScale(ART * 3);
        parts.push(crown);
        s.tweens.add({ targets: crown, y: y - 96, duration: 700, delay: 1000, ease: 'Bounce.out' });
        s.tweens.add({ targets: crown, angle: { from: -6, to: 6 }, duration: 700, yoyo: true, repeat: -1, delay: 1700, ease: 'Sine.inOut' });
      } else if (!tie) {
        parts.push(artImage(s, x + 48, y - 44, 'emote-angry'));
      }
    });

    const headline = w === null ? "IT'S A TIE!" : this.solo ? (w === 0 ? 'YOU WIN!' : 'BOT WINS!') : `P${w + 1} WINS!`;
    const head = text(s, CX, 110, headline, 64, css(winColor), FONT.title).setScale(5).setAlpha(0);
    parts.push(head);
    s.tweens.add({
      targets: head,
      scale: 1.3,
      alpha: 1,
      duration: 280,
      delay: 250,
      ease: 'Quad.in',
      onComplete: () => {
        onSlam();
        s.tweens.add({ targets: head, scale: 1.4, duration: 480, yoyo: true, repeat: -1, ease: 'Sine.inOut' });
      },
    });
    parts.push(text(s, CX, 604, 'R  next round (sides swap)        H  home', 16, '#ffcc3a'));
    this.results = s.add.container(0, 0, parts).setDepth(DEPTH.overlay + 2);
  }

  update(onTitle: boolean): void {
    const screen = this.game.screen;
    this.title.setVisible(onTitle);
    this.dim.setVisible(onTitle || screen === 'results' || screen === 'countdown' || this.paused);
    this.dim.setAlpha(this.paused ? 1 : screen === 'countdown' ? 0.25 : 1);
    this.dim.fillAlpha = onTitle ? 0.12 : screen === 'results' ? 0.82 : 0.6;
    this.hint.setVisible(!onTitle && (screen === 'play' || screen === 'countdown'));
  }

  private refreshMenu(): void {
    for (const row of this.menuRows) {
      const sel = row.mode === settings.mode;
      const label = row.mode === '1p' ? '1 PLAYER  vs  BOT' : '2 PLAYERS';
      row.t.setText(sel ? `▶ ${label} ◀` : label).setColor(sel ? '#fff1bb' : INK);
      if (sel) this.selection.setY(row.t.y + 4);
    }
    const d = settings.difficulty;
    this.diffText.setVisible(settings.mode === '1p').setText(`◀  BOT: ${d.toUpperCase()}  ▶`);
    this.diffText.setColor(d === 'hard' ? '#8a3227' : d === 'easy' ? '#315f31' : INK);
  }
}

function buildRays(scene: Phaser.Scene): void {
  if (scene.textures.exists('rays')) return;
  const n = 240;
  makeTexture(scene, 'rays', n, n, (p) => {
    const c = n / 2;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const dx = x + 0.5 - c;
        const dy = y + 0.5 - c;
        const r = Math.hypot(dx, dy);
        if (r > c || r < 14) continue;
        const a = Math.atan2(dy, dx);
        if (Math.floor(((a + Math.PI) / (Math.PI * 2)) * 24) % 2) continue;
        // Stepped fade toward the rim (pixel-art friendly).
        p.px(x, y, r < c * 0.5 ? '#ffffffff' : r < c * 0.75 ? '#ffffffaa' : '#ffffff55');
      }
    }
  });
}
